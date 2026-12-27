// A Google mail account: connected with OAuth (same client and same return address as Drive, without touching Drive),
// limited to sending, sends through the Gmail API. With a fake Google: no network call.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, beforeEach, test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-mail-google-'));

/** The fake Google: tokens, account address, sending, revocation. Each call is recorded. */
type Call = { url: string; method: string; headers: Record<string, string>; body: string };
const calls: Call[] = [];
const google = {
  email: 'moi@gmail.com',
  scope: 'https://www.googleapis.com/auth/gmail.send openid https://www.googleapis.com/auth/userinfo.email',
  token: { status: 200, body: {} as Record<string, unknown> },
  send: { status: 200, body: { id: 'gmail-1' } as Record<string, unknown> },
};
globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  const body = init.body instanceof Uint8Array ? Buffer.from(init.body).toString('utf8') : String(init.body ?? '');
  calls.push({ url, method: init.method ?? 'GET', headers: Object.fromEntries(new Headers(init.headers).entries()), body });
  const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  if (url.startsWith('https://oauth2.googleapis.com/token')) {
    return google.token.status === 200
      ? json(200, { access_token: 'acces-mail', expires_in: 3600, refresh_token: 'jeton-mail', scope: google.scope, ...google.token.body })
      : json(google.token.status, google.token.body);
  }
  if (url.startsWith('https://openidconnect.googleapis.com/v1/userinfo')) return json(200, { email: google.email });
  if (url.startsWith('https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send')) return json(google.send.status, google.send.body);
  if (url.startsWith('https://oauth2.googleapis.com/revoke')) return json(200, {});
  throw new Error(`aucun autre appel réseau dans ce test : ${url}`);
}) as typeof fetch;

const { default: Fastify } = await import('fastify');
const { setSecret, getSecret } = await import('../src/core/vault.ts');
const { authorizationUrl, handleCallback } = await import('../src/tools/google-drive.ts');
const { checkOutgoing, connectGoogleMailAccount, createMailAccount, listMailAccounts, sendMail, sendTestMail } = await import('../src/core/mail.ts');
const { registerMailApi } = await import('../src/api-mail.ts');
const { registerToolsApi } = await import('../src/api-tools.ts');
const { loadAgents } = await import('../src/core/registry.ts');
const { db } = await import('../src/core/db.ts');

const app = Fastify();
app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => reply.status(error.statusCode ?? 500).send({ error: error.message }));
await registerMailApi(app);
await registerToolsApi(app);

const stateOf = (url: string) => new URL(url).searchParams.get('state')!;
const reset = () => {
  calls.length = 0;
  google.email = 'moi@gmail.com';
  google.scope = 'https://www.googleapis.com/auth/gmail.send openid https://www.googleapis.com/auth/userinfo.email';
  google.token = { status: 200, body: {} };
  google.send = { status: 200, body: { id: 'gmail-1' } };
};

before(async () => {
  await loadAgents();
  // Drive is already connected, with this OAuth client.
  setSecret('google.client_id', 'id-client');
  setSecret('google.client_secret', 'secret-client');
  setSecret('google.refresh_token', 'jeton-drive');
  setSecret('google.account', 'moi@gmail.com');
  // An old SMTP account on the same address (from before the Google account): it must never be mistaken for it.
  createMailAccount({
    label: 'Ancien SMTP',
    fromAddress: 'moi@gmail.com',
    host: 'smtp.gmail.com',
    port: 465,
    security: 'ssl',
    username: 'moi@gmail.com',
    password: 'mot-de-passe-application',
    dailyLimit: 20,
  });
});
const googleAccount = () => listMailAccounts().find((a) => a.provider === 'google')!;
beforeEach(reset);

test('the mail authorization: sending only, choice of account, without the Drive permissions; the Drive one does not change', () => {
  const mail = new URL(authorizationUrl('mail')).searchParams;
  assert.deepEqual(mail.get('scope')!.split(' '), ['https://www.googleapis.com/auth/gmail.send', 'openid', 'email']);
  assert.equal(mail.get('prompt'), 'consent select_account');
  assert.equal(mail.get('include_granted_scopes'), null, 'the mail token does not inherit from Drive');
  assert.equal(mail.get('redirect_uri'), 'http://localhost:5173/api/oauth/google/callback', 'the same return address as Drive');
  assert.equal(mail.get('login_hint'), null);
  assert.equal(new URL(authorizationUrl('mail', 'moi@gmail.com')).searchParams.get('login_hint'), 'moi@gmail.com', '“Reconnect” suggests the address');
  const drive = new URL(authorizationUrl()).searchParams;
  assert.match(drive.get('scope')!, /drive\.readonly/);
  assert.deepEqual([drive.get('prompt'), drive.get('include_granted_scopes')], ['consent', 'true']);
});

test('the “mail” return adds the account without touching Drive; the same address reconnects, without a duplicate', async () => {
  const response = await app.inject({ url: `/api/oauth/google/callback?code=code-1&state=${stateOf(authorizationUrl('mail'))}` });
  assert.equal(response.statusCode, 302);
  assert.equal(response.headers.location, `http://localhost:5173/#/tools/mail-ok/${encodeURIComponent('Google account added: moi@gmail.com.')}`);
  assert.deepEqual([getSecret('google.refresh_token'), getSecret('google.account')], ['jeton-drive', 'moi@gmail.com'], 'Drive unchanged');
  const account = googleAccount();
  assert.deepEqual(
    [account.provider, account.label, account.from_address, account.hasPassword],
    ['google', 'Gmail', 'moi@gmail.com', true],
  );
  assert.equal(getSecret(`mail.${account!.id}.google`), 'jeton-mail');

  google.token.body = { refresh_token: 'jeton-mail-2' };
  const again = await app.inject({ url: `/api/oauth/google/callback?code=code-2&state=${stateOf(authorizationUrl('mail'))}` });
  assert.match(decodeURIComponent(again.headers.location as string), /The Google account moi@gmail\.com is reconnected\./);
  assert.equal(listMailAccounts().length, 2, 'the old SMTP and the Google account, without a duplicate');
  assert.equal(getSecret(`mail.${account!.id}.google`), 'jeton-mail-2');
  // “Reconnect”: Google suggests the account's address.
  const reconnect = await app.inject({ url: `/api/oauth/google/mail/start?account=${account.id}` });
  assert.equal(new URL(reconnect.headers.location as string).searchParams.get('login_hint'), 'moi@gmail.com');

  // An unknown state, or sending unticked at Google: refused, nothing is added.
  await assert.rejects(handleCallback('code', 'etat-inconnu'), /expired or unknown/);
  google.scope = 'openid email';
  await assert.rejects(handleCallback('code', stateOf(authorizationUrl('mail'))), /did not grant permission to send emails/);
  assert.equal(listMailAccounts().length, 2);
});

test('an account is chosen by its name first: the Google account, not the old SMTP with the same address', () => {
  assert.equal(checkOutgoing({ account: 'Gmail' }, null).account.provider, 'google');
  assert.equal(checkOutgoing({ account: 'Ancien SMTP' }, null).account.provider, 'smtp');
  // Named after its address, it is still chosen by its name, even if the old SMTP has the same address and comes before
  // it.
  db().prepare("UPDATE mail_accounts SET label = 'moi@gmail.com' WHERE provider = 'google'").run();
  assert.equal(checkOutgoing({ account: 'moi@gmail.com' }, null).account.provider, 'google');
  db().prepare("UPDATE mail_accounts SET label = 'Gmail' WHERE provider = 'google'").run();
});

test('sending goes through the Gmail API: the full message (blind copy included), a token kept for one hour', async () => {
  const { id } = googleAccount();
  db().prepare('UPDATE mail_accounts SET from_name = ? WHERE id = ?').run('Prénom Nom', id);
  const sent = await sendMail(
    {
      account: 'Gmail',
      to: ['rh@entreprise.fr'],
      cc: ['copie@entreprise.fr'],
      bcc: ['cache@exemple.fr'],
      subject: 'Candidature',
      text: 'Bonjour,\n\nCi-joint.',
      attachments: [{ nom: 'notes.md', contenu: '# Notes' }],
    },
    null,
  );
  assert.equal(sent.messageId, 'gmail-1');
  const send = calls.find((c) => c.url.includes('/messages/send'))!;
  assert.equal(send.url, 'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media');
  assert.deepEqual([send.method, send.headers['content-type'], send.headers.authorization], ['POST', 'message/rfc822', 'Bearer acces-mail']);
  assert.match(send.body, /^From: =\?UTF-8\?Q\?Pr=C3=A9nom_Nom\?= <moi@gmail\.com>\r$/m, 'the display name, encoded (é)');
  assert.match(send.body, /^To: rh@entreprise\.fr\r$/m);
  assert.match(send.body, /^Cc: copie@entreprise\.fr\r$/m);
  assert.match(send.body, /^Bcc: cache@exemple\.fr\r$/m, 'Gmail reads the Bcc then removes it');
  assert.match(send.body, /^Subject: Candidature\r$/m);
  assert.match(send.body, /filename=notes\.md/);

  // The access token is used for the next email: no new request to Google.
  calls.length = 0;
  assert.deepEqual(await sendTestMail(id), { ok: true, message: 'Test email sent to moi@gmail.com.' });
  assert.equal(calls.filter((c) => c.url.includes('oauth2.googleapis.com/token')).length, 0);
});

test('Google’s errors say what to do: API not enabled, access withdrawn', async () => {
  const { id } = googleAccount();
  google.send = {
    status: 403,
    body: { error: { code: 403, message: 'Gmail API has not been used in project 123 before or it is disabled.', status: 'PERMISSION_DENIED', errors: [{ reason: 'accessNotConfigured' }] } },
  };
  assert.deepEqual(await sendTestMail(id), {
    ok: false,
    message: 'The Gmail API is not enabled in your Google Cloud project (the one used for Google Drive): enable it, wait a minute, then try again.',
  });
  // A 401: a new access token and a single retry, then “reconnect”.
  google.send = { status: 401, body: { error: { code: 401, message: 'Invalid Credentials' } } };
  calls.length = 0;
  assert.match((await sendTestMail(id)).message, /Google access for “Gmail” was removed or has expired: reconnect this account/);
  assert.equal(calls.filter((c) => c.url.includes('/messages/send')).length, 2);
  assert.equal(calls.filter((c) => c.url.includes('oauth2.googleapis.com/token')).length, 1, 'the cached token, then a new one');
  // The refresh token itself refused (access withdrawn, or application in test mode after 7 days).
  google.token = { status: 400, body: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } };
  await assert.rejects(sendMail({ account: 'Gmail', to: ['x@y.fr'], subject: 'o', text: 't' }, null), /was removed or has expired: reconnect this account/);
});

test('a Google account is edited without a server or a password', async () => {
  const { id } = googleAccount();
  const response = await app.inject({ method: 'PUT', url: `/api/mail/accounts/${id}`, payload: { label: 'Gmail', fromName: 'Moi', dailyLimit: 50 } });
  assert.equal(response.statusCode, 200, response.body);
  const account = response.json().accounts.find((a: { id: number }) => a.id === id);
  assert.deepEqual(
    [account.label, account.from_name, account.daily_limit, account.from_address, account.provider],
    ['Gmail', 'Moi', 50, 'moi@gmail.com', 'google'],
  );
  assert.equal(response.json().googleReady, true);
});

test('deleting: the authorization is withdrawn at Google, except for the Drive address; and Drive does not revoke an address that sends', async () => {
  // Same address as Drive: nothing is revoked, and the interface says so.
  const { id } = googleAccount();
  const same = await app.inject({ method: 'DELETE', url: `/api/mail/accounts/${id}` });
  assert.match(same.json().notice, /Drive uses the same address/);
  assert.equal(calls.filter((c) => c.url.includes('/revoke')).length, 0);
  assert.equal(getSecret(`mail.${id}.google`), undefined);

  // Another address: revoked.
  google.email = 'pro@gmail.com';
  const other = connectGoogleMailAccount('pro@gmail.com', 'jeton-pro').account;
  const removed = await app.inject({ method: 'DELETE', url: `/api/mail/accounts/${other.id}` });
  assert.equal(removed.json().notice, undefined);
  assert.deepEqual(
    calls.filter((c) => c.url.includes('/revoke')).map((c) => new URL(c.url).searchParams.get('token')),
    ['jeton-pro'],
  );

  // Drive disconnected while a mail account has its address: the Drive token is forgotten, without revocation.
  connectGoogleMailAccount('moi@gmail.com', 'jeton-mail');
  calls.length = 0;
  await app.inject({ method: 'POST', url: '/api/google/disconnect' });
  assert.equal(getSecret('google.refresh_token'), undefined);
  assert.equal(calls.filter((c) => c.url.includes('/revoke')).length, 0);
  assert.equal(getSecret(`mail.${googleAccount().id}.google`), 'jeton-mail', 'sending stays connected');
});

test('the “drive” return connects Drive as before, without creating a mail account', async () => {
  const before = listMailAccounts().length;
  google.email = 'drive@gmail.com';
  google.token.body = { refresh_token: 'jeton-drive-2' };
  const response = await app.inject({ url: `/api/oauth/google/callback?code=code-drive&state=${stateOf(authorizationUrl())}` });
  assert.equal(response.headers.location, 'http://localhost:5173/#/tools/google-ok');
  assert.deepEqual([getSecret('google.refresh_token'), getSecret('google.account')], ['jeton-drive-2', 'drive@gmail.com']);
  assert.equal(listMailAccounts().length, before);
});
