// Reading emails (Gmail and IMAP) and the calendar, for the accounts allowed to: with a fake Google and a fake IMAP
// server. No network call outside this machine.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-mail-read-'));

const base64url = (text: string | Buffer) => Buffer.from(text).toString('base64url');
const SCOPES = { send: 'https://www.googleapis.com/auth/gmail.send', read: 'https://www.googleapis.com/auth/gmail.readonly', calendar: 'https://www.googleapis.com/auth/calendar.readonly', events: 'https://www.googleapis.com/auth/calendar.events' };

/** The fake Google: each call is recorded. */
const calls: URL[] = [];
const google = { email: 'camille@example.com', scope: '', failing: '' };
const gmailMessages: Record<string, unknown> = {
  m1: {
    id: 'm1',
    labelIds: ['INBOX', 'UNREAD'],
    snippet: 'Bonjour, voici l&#39;ordre du jour',
    internalDate: String(Date.parse('2026-12-20T08:30:00Z')),
    payload: {
      mimeType: 'multipart/mixed',
      headers: [
        { name: 'From', value: 'Élodie Exemple <elodie@example.org>' },
        { name: 'To', value: 'camille@example.com' },
        { name: 'Subject', value: 'Réunion de lundi' },
      ],
      parts: [
        {
          mimeType: 'multipart/alternative',
          parts: [
            { mimeType: 'text/plain', headers: [{ name: 'Content-Type', value: 'text/plain; charset="ISO-8859-1"' }], body: { size: 30, data: base64url('Bonjour, voici l’ordre du jour.') } },
            { mimeType: 'text/html', body: { size: 30, data: base64url('<p>Bonjour</p>') } },
          ],
        },
        { mimeType: 'application/pdf', filename: 'ordre-du-jour.pdf', body: { size: 1234 } },
      ],
    },
  },
  m2: { id: 'm2', labelIds: ['SENT'], internalDate: String(Date.parse('2026-12-21T08:30:00Z')), payload: { headers: [{ name: 'Subject', value: 'Envoyé par moi' }] } },
  m3: { id: 'm3', labelIds: ['INBOX', 'SENT'], internalDate: String(Date.parse('2026-12-19T08:30:00Z')), payload: { headers: [{ name: 'Subject', value: 'Note à moi-même' }] } },
};
const events: Record<string, unknown[]> = {
  'camille@example.com': [
    {
      summary: 'Dentiste',
      start: { dateTime: '2026-12-28T14:00:00Z' },
      end: { dateTime: '2026-12-28T15:00:00Z' },
      location: '1 rue des Exemples',
      organizer: { email: 'camille@example.com' },
    },
    { summary: 'Vacances', start: { date: '2026-12-29' }, end: { date: '2027-01-02' } },
  ],
  equipe: [
    {
      summary: 'Point d’équipe',
      description: '<b>Ordre du jour</b><br>Budget',
      start: { dateTime: '2026-12-28T08:00:00Z' },
      end: { dateTime: '2026-12-28T09:00:00Z' },
      recurringEventId: 'r1',
      organizer: { displayName: 'Élodie Exemple' },
      attendees: [{ email: 'camille@example.com', self: true, responseStatus: 'tentative' }, { displayName: 'Élodie Exemple' }, { email: 'salle@example.org', resource: true }],
    },
  ],
};
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  calls.push(url);
  const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  if (url.host === 'oauth2.googleapis.com') return json(200, { access_token: 'acces', expires_in: 3600, refresh_token: 'jeton', scope: `${google.scope} openid email` });
  if (url.host === 'openidconnect.googleapis.com') return json(200, { email: google.email });
  if (google.failing && url.host === google.failing) return json(403, { error: { message: 'API has not been used in project 1 before or it is disabled.', errors: [{ reason: 'accessNotConfigured' }] } });
  if (url.host === 'gmail.googleapis.com') {
    const id = /\/messages\/(\w+)$/.exec(url.pathname)?.[1];
    if (!id) return json(200, { messages: [{ id: 'm2' }, { id: 'm1' }, { id: 'm3' }] });
    return gmailMessages[id] ? json(200, gmailMessages[id]) : json(404, { error: { message: 'Not Found' } });
  }
  if (url.host === 'www.googleapis.com') {
    if (url.pathname.endsWith('/calendarList')) {
      return json(200, { items: [{ id: 'camille@example.com', summary: 'Camille', primary: true }, { id: 'equipe', summary: 'Équipe', selected: true }, { id: 'feries', summary: 'Jours fériés' }] });
    }
    const id = decodeURIComponent(/\/calendars\/([^/]+)\/events$/.exec(url.pathname)![1]!);
    return json(200, { items: events[id] });
  }
  throw new Error(`no other network call in this test: ${url}`);
}) as typeof fetch;

/** The fake IMAP server: what it received, and the emails of its inbox. */
const received: string[] = [];
const imapMail = [
  'From: =?ISO-8859-1?Q?Mairie_d=27Exempleville?= <mairie@example.org>',
  'To: camille@example.net',
  'Subject: =?UTF-8?B?UmFwcGVsIDogw6ljaMOpYW5jZQ==?=',
  ' =?UTF-8?Q?_de_janvier?=',
  'Date: Mon, 21 Dec 2026 10:00:00 +0100',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="=_a(1)"',
  '',
  'This part is ignored.',
  '--=_a(1)',
  'Content-Type: text/html; charset=windows-1252',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  '<html><head><style>p { color: red }</style></head><body><p>Votre dossier est =E0 compl=E9ter&nbsp;:</p><ul><li>avant le 15</li></ul>=',
  '<a href=3D"https://example.org/dossier">Ouvrir</a></body></html>',
  '--=_a(1)',
  "Content-Type: application/pdf; name*=UTF-8''r%C3%A9capitulatif.pdf",
  'Content-Transfer-Encoding: base64',
  'Content-Disposition: attachment',
  '',
  Buffer.from('%PDF-1.4 faux').toString('base64'),
  '--=_a(1)--',
  '',
].join('\r\n');
const imapServer = net.createServer((socket) => {
  socket.write('* OK [CAPABILITY IMAP4rev1] ready {not a literal\r\n');
  let pending = '';
  socket.on('data', (chunk) => {
    pending += chunk.toString('utf8');
    for (;;) {
      const literal = /^[^\r\n]*\{(\d+)\}\r\n/.exec(pending);
      const line = literal ? '' : /^([^\r\n]*)\r\n/.exec(pending)?.[1];
      if (literal) {
        // The server asks for the text, then the line goes on.
        const start = literal[0].length;
        const size = Number(literal[1]);
        if (Buffer.byteLength(pending.slice(start)) === 0) {
          socket.write('+ go\r\n');
          return;
        }
        const text = Buffer.from(pending.slice(start)).subarray(0, size).toString('utf8');
        pending = `${literal[0].replace(/\{\d+\}\r\n$/, '')}<${text}>${pending.slice(start + text.length)}`;
        continue;
      }
      if (line === undefined) return;
      pending = pending.slice(line.length + 2);
      received.push(line);
      answer(line);
    }
  });
  const answer = (line: string) => {
    const [tag, ...rest] = line.split(' ');
    const command = rest.join(' ');
    if (command.startsWith('LOGIN')) return socket.write(command.includes('"bon-mot-de-passe"') ? `${tag} OK\r\n` : `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
    if (command.startsWith('EXAMINE')) return socket.write(`* 2 EXISTS\r\n* OK [UIDVALIDITY 77] UIDs valid\r\n${tag} OK [READ-ONLY] done\r\n`);
    if (command.startsWith('UID SEARCH')) return socket.write(`* SEARCH 4 9\r\n${tag} OK\r\n`);
    if (command.includes('HEADER.FIELDS')) {
      const headers = imapMail.slice(0, imapMail.indexOf('Date:')) + '\r\n';
      return socket.write(
        `* 1 FETCH (UID 4 FLAGS (\\Seen) INTERNALDATE "01-Dec-2026 09:00:00 +0100" BODY[HEADER.FIELDS (FROM TO SUBJECT)] "Subject: Ancien\r\n")\r\n`.replace('Ancien\r\n', 'Ancien') +
          `* 2 FETCH (UID 9 FLAGS () INTERNALDATE "21-Dec-2026 10:00:05 +0100" BODY[HEADER.FIELDS (FROM TO SUBJECT)] {${Buffer.byteLength(headers)}}\r\n${headers})\r\n${tag} OK\r\n`,
      );
    }
    if (command.startsWith('UID FETCH 9 ')) {
      // In two pieces, cut in the middle of the email.
      const text = `* 2 FETCH (UID 9 INTERNALDATE "21-Dec-2026 10:00:05 +0100" RFC822.SIZE ${imapMail.length} BODY[]<0> {${imapMail.length}}\r\n${imapMail})\r\n${tag} OK\r\n`;
      socket.write(text.slice(0, 300));
      setTimeout(() => socket.write(text.slice(300)), 20);
      return;
    }
    if (command.startsWith('UID FETCH')) return socket.write(`${tag} OK\r\n`);
    if (command === 'LOGOUT') return socket.end(`* BYE\r\n${tag} OK\r\n`);
    socket.write(`${tag} BAD\r\n`);
  };
});

const { default: Fastify } = await import('fastify');
const { setSecret } = await import('../src/core/vault.ts');
const { setImapConnection } = await import('../src/core/imap.ts');
const { startOfDay, localTime } = await import('../src/core/days.ts');
const { registerMailApi } = await import('../src/api-mail.ts');
const { registerToolsApi } = await import('../src/api-tools.ts');
const { authorizationUrl } = await import('../src/tools/google-drive.ts');
const { loadAgents } = await import('../src/core/registry.ts');
const { checkOutgoing, listMailAccounts } = await import('../src/core/mail.ts');
const { mailRead, mailSearch, mailAccounts } = await import('../src/tools/mail.ts');
const { calendarRead } = await import('../src/tools/calendar.ts');
const { htmlText, parseMessage, textOf } = await import('../src/core/mime.ts');
type ToolContext = import('../src/core/types.ts').ToolContext;

const app = Fastify();
app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => reply.status(error.statusCode ?? 500).send({ error: error.message }));
await registerMailApi(app);
await registerToolsApi(app);
const ctx = {} as ToolContext;

interface Found {
  messages: Array<Record<string, unknown>>;
  erreurs?: string[];
}
const search = async (input: Record<string, unknown> = {}) => (await mailSearch.run(mailSearch.input.parse(input), ctx)) as Found;
const read = async (id: string) => (await mailRead.run({ id }, ctx)) as Record<string, unknown>;
const calendar = async (input: Record<string, unknown> = {}) =>
  (await calendarRead.run(calendarRead.input.parse(input), ctx)) as { du: string; au: string; evenements: Array<Record<string, unknown>>; erreurs?: string[] };

/** Goes through Google and back, as the browser does. Returns where Ava sends it next. */
async function connect(query: string, granted: Array<keyof typeof SCOPES>): Promise<string> {
  const start = await app.inject({ url: `/api/oauth/google/mail/start?${query}` });
  return comeBack(start.headers.location as string, granted);
}
async function comeBack(location: string, granted: Array<keyof typeof SCOPES>): Promise<string> {
  google.scope = granted.map((right) => SCOPES[right]).join(' ');
  const response = await app.inject({ url: `/api/oauth/google/callback?code=c&state=${new URL(location).searchParams.get('state')}` });
  return response.headers.location as string;
}
const scopesOf = (location: string) => new URL(location).searchParams.get('scope')!.split(' ');
const rights = () => listMailAccounts().find((a) => a.provider === 'google')!.rights;
const smtp = {
  label: 'Association',
  fromAddress: 'camille@example.net',
  host: 'smtp.example.net',
  port: 465,
  security: 'ssl',
  username: 'camille@example.net',
  password: 'bon-mot-de-passe',
  dailyLimit: 20,
};

before(async () => {
  await loadAgents();
  setSecret('google.client_id', 'id-client');
  setSecret('google.client_secret', 'secret-client');
  await new Promise<void>((resolve) => imapServer.listen(0, '127.0.0.1', resolve));
  setImapConnection(() => net.connect((imapServer.address() as net.AddressInfo).port, '127.0.0.1'));
});
after(() => imapServer.close());
beforeEach(() => {
  calls.length = 0;
  received.length = 0;
  google.failing = '';
});

test('the rights: what is ticked is asked of Google, and what Google grants is what the account gets', async () => {
  await assert.rejects(search(), /No mail account configured|No mail account that Ava may read/);
  await assert.rejects(calendar(), /No calendar connected/);

  const start = await app.inject({ url: '/api/oauth/google/mail/start?rights=read,calendar' });
  assert.deepEqual(scopesOf(start.headers.location as string), [SCOPES.read, SCOPES.calendar, 'openid', 'email']);
  const unknown = await app.inject({ url: '/api/oauth/google/mail/start?rights=delete' });
  assert.notEqual(unknown.statusCode, 302, 'a right that does not exist is refused');

  // The calendar unticked on Google's screen: the account is added without it, and Ava says so.
  assert.match(decodeURIComponent(await comeBack(start.headers.location as string, ['read'])), /Google account added: camille@example\.com\. Not granted at Google: read the calendar\./);
  assert.deepEqual(rights(), { send: false, read: true, calendar: false, events: false });
  assert.throws(() => checkOutgoing({}, null), /No mail account configured/, 'an account that only reads does not send');
  // Everything unticked: nothing changes.
  assert.match(decodeURIComponent(await connect('rights=read,calendar', [])), /did not grant any permission/);
  assert.deepEqual(rights(), { send: false, read: true, calendar: false, events: false });
});

test('adding again an address that is already there never takes away its rights; “Access” does what is ticked', async () => {
  // From Tools → Google Calendar, only the calendar is asked: Google is asked again, for both.
  const again = await connect('rights=calendar', ['calendar']);
  assert.match(again, /^https:\/\/accounts\.google\.com\//);
  assert.deepEqual(scopesOf(again), [SCOPES.read, SCOPES.calendar, 'openid', 'email']);
  assert.equal(new URL(again).searchParams.get('login_hint'), 'camille@example.com');
  assert.deepEqual(rights(), { send: false, read: true, calendar: false, events: false }, 'unchanged until Google has granted both');
  assert.match(decodeURIComponent(await comeBack(again, ['read', 'calendar'])), /is reconnected\.$/);
  assert.deepEqual(rights(), { send: false, read: true, calendar: true, events: false });

  // From the account itself: a right can be taken away. Without rights in the address, those it has.
  const { id } = listMailAccounts()[0]!;
  const same = await app.inject({ url: `/api/oauth/google/mail/start?account=${id}` });
  assert.deepEqual(scopesOf(same.headers.location as string), [SCOPES.read, SCOPES.calendar, 'openid', 'email']);
  await connect(`account=${id}&rights=calendar`, ['calendar']);
  assert.deepEqual(rights(), { send: false, read: false, calendar: true, events: false });
  await assert.rejects(search(), /No mail account that Ava may read/);
  await assert.rejects(read(`${id}-m1`), /may not read the emails of “Gmail”/);

  // Adding and changing events goes with the calendar: alone, it is as if it had not been granted.
  await connect(`account=${id}&rights=read,calendar,events`, ['read', 'calendar', 'events']);
  assert.deepEqual(rights(), { send: false, read: true, calendar: true, events: true });
  assert.match(decodeURIComponent(await connect(`account=${id}&rights=calendar,events`, ['events'])), /did not grant any permission/);
  assert.deepEqual(rights(), { send: false, read: true, calendar: true, events: true }, 'unchanged');
  assert.match(decodeURIComponent(await connect(`account=${id}&rights=read,calendar,events`, ['read', 'events'])), /Not granted at Google: read the calendar, add and change events\./);
  assert.match(decodeURIComponent(await connect(`account=${id}&rights=calendar,events`, ['calendar'])), /Not granted at Google: add and change events\./);
  assert.deepEqual(rights(), { send: false, read: false, calendar: true, events: false });
  await connect(`account=${id}&rights=send,read,calendar`, ['send', 'read', 'calendar']);
});

test('Gmail: the search, without the emails you sent, and an email in full with the names of its attachments', async () => {
  const { id } = listMailAccounts()[0]!;
  const { messages } = await search({ texte: 'ordre (jour)', de: 'elodie', depuis: '2026-12-01', non_lus: true });
  const query = calls.find((url) => url.pathname.endsWith('/messages'))!.searchParams.get('q');
  assert.equal(query, `-in:drafts ordre jour from:(elodie) after:${Date.parse('2026-11-30T23:00:00Z') / 1000 - 1} is:unread`);
  assert.deepEqual(messages[0], {
    id: `${id}-m1`,
    compte: 'Gmail',
    date: '2026-12-20 09:30',
    de: 'Élodie Exemple <elodie@example.org>',
    a: 'camille@example.com',
    objet: 'Réunion de lundi',
    non_lu: true,
    extrait: 'Bonjour, voici l\'ordre du jour',
  });
  assert.deepEqual(messages.map((m) => m.objet), ['Réunion de lundi', 'Note à moi-même'], 'one sent to yourself stays');

  const mail = await read(`${id}-m1`);
  assert.equal(mail.texte, 'Bonjour, voici l’ordre du jour.');
  assert.deepEqual(mail.pieces_jointes, [{ nom: 'ordre-du-jour.pdf', type: 'application/pdf', octets: 1234 }]);
  await assert.rejects(read(`${id}-inconnu`), /no longer exists/);
  await assert.rejects(read('99-m1'), /Unknown email/);
  await assert.rejects(search({ depuis: '2026-02-31' }), /Invalid date/);
  assert.ok(calls.every((url) => !/modify|trash|batch/.test(url.pathname)), 'nothing is changed');
});

test('IMAP: an SMTP account reads with its own server, inbox read-only; accents, charsets and attachments', async () => {
  const created = (await app.inject({ method: 'POST', url: '/api/mail/accounts', payload: { ...smtp, imapHost: 'imap.example.net' } })).json();
  const account = created.accounts.find((a: { label: string }) => a.label === 'Association');
  assert.deepEqual([account.rights, account.imap_host, account.imap_port], [{ send: true, read: true, calendar: false, events: false }, 'imap.example.net', 993]);

  const { messages } = await search({ compte: 'association', texte: 'échéance "janvier"', depuis: '2026-12-10' });
  assert.deepEqual(messages, [
    {
      id: `${account.id}-77-9`,
      compte: 'Association',
      date: '2026-12-21 10:00',
      de: "Mairie d'Exempleville <mairie@example.org>",
      a: 'camille@example.net',
      objet: 'Rappel : échéance de janvier',
      non_lu: true,
      extrait: undefined,
    },
  ]);
  assert.match(received.join('\n'), /EXAMINE INBOX/);
  assert.match(received.join('\n'), /UID SEARCH CHARSET UTF-8 UNDELETED SINCE 09-Dec-2026 TEXT <échéance> TEXT "janvier"/);
  assert.match(received.join('\n'), /BODY\.PEEK\[HEADER/);

  const mail = await read(messages[0]!.id as string);
  assert.equal(mail.texte, 'Votre dossier est à compléter :\n\n- avant le 15\nOuvrir (https://example.org/dossier)');
  assert.deepEqual(mail.pieces_jointes, [{ nom: 'récapitulatif.pdf', type: 'application/pdf', octets: 13 }]);
  assert.ok(!received.some((line) => /STORE|SELECT|BODY\[/.test(line)), 'nothing marks the email as read');
  await assert.rejects(read(`${account.id}-76-9`), /no longer exists/, 'the inbox was rebuilt: its numbers mean nothing any more');
});

test('all accounts together, the most recent first; one that fails does not hide the others', async () => {
  const both = await search({ limite: 2 });
  assert.deepEqual(both.messages.map((m) => [m.compte, m.date]), [['Association', '2026-12-21 10:00'], ['Gmail', '2026-12-20 09:30']]);
  assert.equal(both.erreurs, undefined);

  const account = listMailAccounts().find((a) => a.label === 'Association')!;
  await app.inject({ method: 'PUT', url: `/api/mail/accounts/${account.id}`, payload: { ...smtp, password: 'mauvais', imapHost: 'imap.example.net' } });
  const partial = await search();
  assert.deepEqual(partial.messages.map((m) => m.compte), ['Gmail', 'Gmail']);
  assert.match(partial.erreurs!.join(), /imap\.example\.net refuses the username or password of “Association” for reading.*Invalid credentials/);
  await assert.rejects(search({ compte: 'Association' }), /refuses the username or password/);
  assert.deepEqual((await app.inject({ method: 'POST', url: `/api/mail/accounts/${account.id}/test-reading` })).json().ok, false);

  // Without its reading server, the account only sends.
  await app.inject({ method: 'PUT', url: `/api/mail/accounts/${account.id}`, payload: { ...smtp, imapHost: null } });
  const { comptes } = (await mailAccounts.run({}, ctx)) as { comptes: Array<Record<string, unknown>> };
  assert.deepEqual(comptes.map((a) => [a.nom, a.envoi, a.lecture]), [['Gmail', true, true], ['Association', true, false]]);
});

test('the calendar: the calendars shown, in your time zone, whole days with their real last day', async () => {
  const { du, au, evenements } = await calendar({ du: '2026-12-28', au: '2026-12-31' });
  assert.deepEqual([du, au], ['2026-12-28', '2026-12-31']);
  const clean = evenements.map((event) => JSON.parse(JSON.stringify(event)));
  assert.deepEqual(clean, [
    {
      titre: 'Point d’équipe',
      jour: 'Monday',
      debut: '2026-12-28 09:00',
      fin: '2026-12-28 10:00',
      agenda: 'Équipe',
      compte: 'Gmail',
      description: 'Ordre du jour\nBudget',
      organisateur: 'Élodie Exemple',
      participants: ['Élodie Exemple'],
      reponse: 'tentative',
      recurrent: true,
    },
    { titre: 'Dentiste', jour: 'Monday', debut: '2026-12-28 15:00', fin: '2026-12-28 16:00', agenda: 'Camille', compte: 'Gmail', lieu: '1 rue des Exemples' },
    { titre: 'Vacances', jour: 'Tuesday', debut: '2026-12-29', fin: '2027-01-01', journee_entiere: true, agenda: 'Camille', compte: 'Gmail' },
  ]);
  const asked = calls.filter((url) => url.pathname.endsWith('/events'));
  assert.equal(asked.length, 2, 'not the calendar hidden in Google Calendar');
  assert.deepEqual([asked[0]!.searchParams.get('timeMin'), asked[0]!.searchParams.get('timeMax')], ['2026-12-27T23:00:00.000Z', '2026-12-31T23:00:00.000Z']);

  const { id } = listMailAccounts()[0]!;
  const tested = (await app.inject({ method: 'POST', url: `/api/mail/accounts/${id}/test-reading` })).json();
  assert.deepEqual(tested, { ok: true, message: 'Emails: reading works, the latest one is from 2026-12-20 09:30. Calendar: reading works, 2 calendars shown.' });
  await assert.rejects(calendar({ du: '2026-12-28', au: '2026-12-01' }), /is before the first one/);
  await assert.rejects(calendar({ du: '2026-01-01', au: '2027-12-01' }), /One year at most/);
  google.failing = 'www.googleapis.com';
  await assert.rejects(calendar(), /The Google Calendar API is not enabled/);
});

test('what others wrote is outside content: the reading tools trigger the protection, and are read-only', () => {
  for (const tool of [mailSearch, mailRead, calendarRead]) assert.deepEqual([tool.external, tool.access], [true, 'lecture'], tool.name);
  // The mail authorization without anything else still only asks for sending.
  assert.deepEqual(scopesOf(authorizationUrl('mail')), [SCOPES.send, 'openid', 'email']);
});

test('days: the time zone, and the days when the clocks change', () => {
  assert.equal(startOfDay('2026-07-01').toISOString(), '2026-06-30T22:00:00.000Z');
  assert.equal(startOfDay('2026-03-29').toISOString(), '2026-03-28T23:00:00.000Z');
  assert.equal(startOfDay('2026-03-30').toISOString(), '2026-03-29T22:00:00.000Z');
  assert.equal(startOfDay('2026-10-25').toISOString(), '2026-10-24T22:00:00.000Z');
  assert.equal(startOfDay('2026-10-26').toISOString(), '2026-10-25T23:00:00.000Z');
  assert.equal(localTime(startOfDay('2026-10-26')), '2026-10-26 00:00');
});

test('odd emails give what can be read, without an error', () => {
  const text = (raw: string) => textOf(parseMessage(Buffer.from(raw, 'latin1')).part);
  assert.equal(text(''), '');
  assert.equal(text('Subject: only headers'), '');
  assert.equal(text('Content-Type: text/plain; charset=unknown\n\nCaf\xe9'), 'Café');
  assert.equal(text('Content-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\n\r\nCut'), 'Cut', 'the end is missing');
  assert.equal(text('Content-Type: multipart/mixed\r\n\r\nNo boundary'), 'No boundary');
  assert.equal(htmlText('<title>x</title><p>5 &lt; 6 &eacute;&#8364;&unknown;</p><script>alert(1)</script>'), '5 < 6 é€&unknown;');
});
