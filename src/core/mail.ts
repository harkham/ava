// Sending emails: your accounts (Tools → Mail) and the sending itself (mail_envoyer tool, src/tools/mail.ts). An
// account is SMTP (server and password) or Google (connected with OAuth, limited to sending, sent through the Gmail API
// over HTTPS). Attachments come from the run (a file produced by a step, or added at launch), from Ava's shared folder,
// or are written on the spot. An account's password (or its Google token) is stored in the vault; neither it nor the
// text of the emails is kept anywhere else. Safeguards: a number of emails per 24 hours and per account, 10 MB of
// attachments per email; the tool is never “read-only” (nothing is sent in a simulation) and asks for your approval by
// default.
import { createTransport } from 'nodemailer';
import { db, now, parseJson } from './db.ts';
import { readVisibleFile } from './run-files.ts';
import { readShared, mediaTypeOf } from './shared-files.ts';
import { deleteSecret, getSecret, setSecret } from './vault.ts';
import { googleAccessToken, googleStatus, revokeGoogleToken } from '../tools/google-drive.ts';
import { t } from './language.ts';

export type Security = 'ssl' | 'starttls';
export type Provider = 'smtp' | 'google';

export interface MailAccount {
  id: number;
  label: string;
  from_address: string;
  from_name: string | null;
  host: string;
  port: number;
  security: Security;
  username: string;
  daily_limit: number;
  created_at: string;
  /** smtp, or google (connected with OAuth: its SMTP columns are not used). */
  provider: Provider;
}

export interface MailAccountInput {
  label: string;
  fromAddress: string;
  fromName?: string | null;
  host: string;
  port: number;
  security: Security;
  username: string;
  /** Missing in an update: the saved password stays. */
  password?: string;
  dailyLimit: number;
}

/**
 * An attachment: a file, by its name (a file of the run, otherwise a path in the shared folder), or a file the agent
 * writes on the spot (name and text content).
 */
export type AttachmentInput = { fichier: string } | { nom: string; contenu: string };

export interface OutgoingMail {
  account?: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string;
  subject: string;
  text: string;
  attachments?: AttachmentInput[];
}

export const MAX_ATTACHMENTS_BYTES = 10 * 1024 * 1024;

const passwordKey = (id: number) => `mail.${id}.password`;
const googleKey = (id: number) => `mail.${id}.google`;
/** What makes sending possible: the SMTP password, or the Google refresh token. */
const credentialKey = (account: Pick<MailAccount, 'id' | 'provider'>) => (account.provider === 'google' ? googleKey(account.id) : passwordKey(account.id));

// ---- The real sending: replaceable (the tests pass a fake one, nothing goes out).
interface Message {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string;
  subject: string;
  text: string;
  attachments: Array<{ filename: string; content: Buffer; contentType: string }>;
}
export type MailSender = (account: MailAccount, password: string, message: Message) => Promise<{ messageId: string | null }>;

const smtpSender: MailSender = async (account, password, message) => {
  const transport = createTransport({
    host: account.host,
    port: account.port,
    secure: account.security === 'ssl',
    requireTLS: account.security === 'starttls',
    auth: { user: account.username, pass: password },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  });
  try {
    const info = await transport.sendMail(message);
    return { messageId: info.messageId ?? null };
  } finally {
    transport.close();
  }
};

let sender: MailSender = smtpSender;
/** The tests replace the SMTP sending. */
export function setMailSender(next: MailSender): void {
  sender = next;
}

// ---- Sending through the Gmail API (Google account): nodemailer builds the message, which is then sent as is.
const GMAIL_SEND_URL = 'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media';
const googleTokens = new Map<number, { value: string; expiresAt: number }>();

/** An error from the Gmail API, with what is needed to explain it (explain). */
class GmailError extends Error {
  readonly status: number;
  readonly reason: string;
  constructor(message: string, status: number, reason: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

const gmailSender: MailSender = async (account, refreshToken, message) => {
  // The “stream” transport keeps the Bcc header: Gmail uses it for blind copies, then removes it from the message.
  const built = await createTransport({ streamTransport: true, buffer: true, newline: 'windows' }).sendMail(message);
  const body = new Uint8Array(built.message as Buffer);
  // An access token refused (401): a new one, and only one more try before concluding that access was revoked.
  for (let attempt = 1; ; attempt++) {
    let token = googleTokens.get(account.id);
    if (!token || token.expiresAt <= Date.now()) {
      token = await googleAccessToken(refreshToken);
      googleTokens.set(account.id, token);
    }
    const response = await fetch(GMAIL_SEND_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${token.value}`, 'content-type': 'message/rfc822' },
      body,
      // Up to 10 MB of attachments (about 14 MB to send), from a server at home.
      signal: AbortSignal.timeout(5 * 60_000),
    });
    const data = (await response.json().catch(() => ({}))) as {
      id?: string;
      error?: { code?: number; message?: string; status?: string; errors?: Array<{ reason?: string }>; details?: Array<{ reason?: string }> };
    };
    if (response.ok) return { messageId: data.id ?? null };
    if (response.status === 401) {
      googleTokens.delete(account.id);
      if (attempt === 1) continue;
    }
    const reason = data.error?.errors?.[0]?.reason ?? data.error?.details?.find((d) => d.reason)?.reason ?? data.error?.status ?? '';
    throw new GmailError(data.error?.message ?? t('Error {status}', { status: response.status }), response.status, reason);
  }
};

/** How an account sends: Gmail for a Google account, otherwise SMTP (replaceable by the tests). */
const sendWith = (account: MailAccount): MailSender => (account.provider === 'google' ? gmailSender : sender);

// ---- The accounts

/** hasPassword: the account can send (its password, or its token for Google, is in the vault). */
export function listMailAccounts(): Array<MailAccount & { hasPassword: boolean; sentLastDay: number }> {
  return (db().prepare('SELECT * FROM mail_accounts ORDER BY id').all() as unknown as MailAccount[]).map((account) => ({
    ...account,
    hasPassword: !!getSecret(credentialKey(account)),
    sentLastDay: sentLastDay(account.id),
  }));
}

export function getMailAccount(id: number): MailAccount | undefined {
  return db().prepare('SELECT * FROM mail_accounts WHERE id = ?').get(id) as unknown as MailAccount | undefined;
}

export function createMailAccount(input: MailAccountInput): MailAccount {
  if (!input.password) throw Object.assign(new Error(t('The password is required.')), { statusCode: 400 });
  const { lastInsertRowid } = db()
    .prepare(
      `INSERT INTO mail_accounts (label, from_address, from_name, host, port, security, username, daily_limit, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(input.label, input.fromAddress, input.fromName || null, input.host, input.port, input.security, input.username, input.dailyLimit, now());
  const id = Number(lastInsertRowid);
  setSecret(passwordKey(id), input.password);
  return getMailAccount(id)!;
}

export function updateMailAccount(id: number, input: MailAccountInput): MailAccount {
  if (getMailAccount(id)?.provider === 'google') throw Object.assign(new Error(t('A Google account is edited without a server or a password.')), { statusCode: 400 });
  const { changes } = db()
    .prepare(
      `UPDATE mail_accounts SET label = ?, from_address = ?, from_name = ?, host = ?, port = ?, security = ?, username = ?, daily_limit = ?
       WHERE id = ? AND provider = 'smtp'`,
    )
    .run(input.label, input.fromAddress, input.fromName || null, input.host, input.port, input.security, input.username, input.dailyLimit, id);
  if (changes === 0) throw Object.assign(new Error(t('Mail account #{id} not found', { id })), { statusCode: 404 });
  if (input.password) setSecret(passwordKey(id), input.password);
  return getMailAccount(id)!;
}

/**
 * A Google account, after consent was given at Google: added, or reconnected if its address is already there (no
 * duplicate). The sending address is that of the Google account. Its initial name is “Gmail” (the address if that is
 * taken); it can be changed afterwards.
 */
export function connectGoogleMailAccount(email: string, refreshToken: string): { account: MailAccount; reconnected: boolean } {
  const existing = db().prepare("SELECT * FROM mail_accounts WHERE provider = 'google' AND lower(from_address) = lower(?)").get(email) as
    | MailAccount
    | undefined;
  if (existing) {
    setSecret(googleKey(existing.id), refreshToken);
    googleTokens.delete(existing.id);
    return { account: existing, reconnected: true };
  }
  const taken = db().prepare('SELECT 1 FROM mail_accounts WHERE lower(label) = ?').get('gmail');
  const { lastInsertRowid } = db()
    .prepare(
      `INSERT INTO mail_accounts (label, from_address, from_name, host, port, security, username, daily_limit, created_at, provider)
       VALUES (?, ?, NULL, 'gmail.googleapis.com', 443, 'ssl', ?, 20, ?, 'google')`,
    )
    .run(taken ? email : 'Gmail', email, email, now());
  const id = Number(lastInsertRowid);
  setSecret(googleKey(id), refreshToken);
  return { account: getMailAccount(id)!, reconnected: false };
}

/** For a Google account, only its name, its display name and its limit can be set (the address is Google's). */
export function updateGoogleMailAccount(id: number, input: { label: string; fromName?: string | null; dailyLimit: number }): MailAccount {
  const { changes } = db()
    .prepare("UPDATE mail_accounts SET label = ?, from_name = ?, daily_limit = ? WHERE id = ? AND provider = 'google'")
    .run(input.label, input.fromName || null, input.dailyLimit, id);
  if (changes === 0) throw Object.assign(new Error(t('Google account #{id} not found', { id })), { statusCode: 404 });
  return getMailAccount(id)!;
}

/**
 * The addresses of the Google mail accounts (Drive does not revoke access for an address that is also used for
 * sending).
 */
export function googleMailAddresses(): string[] {
  return (db().prepare("SELECT from_address FROM mail_accounts WHERE provider = 'google'").all() as Array<{ from_address: string }>).map((r) =>
    r.from_address.toLowerCase(),
  );
}

/**
 * Deletes an account. For a Google account, the authorization is also removed at Google, unless Drive is connected with
 * the same address: revoking could cut off Drive too. The access then remains visible in the authorizations of the
 * Google account (returned: revokeSkipped).
 */
export async function deleteMailAccount(id: number): Promise<{ revokeSkipped: boolean }> {
  const account = getMailAccount(id);
  let revokeSkipped = false;
  if (account?.provider === 'google') {
    const token = getSecret(googleKey(id));
    const driveAccount = googleStatus().account?.toLowerCase();
    revokeSkipped = !!token && driveAccount === account.from_address.toLowerCase();
    if (token && !revokeSkipped) await revokeGoogleToken(token);
    googleTokens.delete(id);
  }
  db().prepare('DELETE FROM mail_accounts WHERE id = ?').run(id);
  deleteSecret(passwordKey(id));
  deleteSecret(googleKey(id));
  return { revokeSkipped };
}

function sentLastDay(accountId: number): number {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  return (db().prepare('SELECT count(*) AS n FROM mail_sent WHERE account_id = ? AND sent_at >= ?').get(accountId, since) as { n: number }).n;
}

/** The account asked for (by its name or its address), or the first one if none is asked for. */
function findAccount(wanted: string | undefined): MailAccount {
  const accounts = db().prepare('SELECT * FROM mail_accounts ORDER BY id').all() as unknown as MailAccount[];
  if (accounts.length === 0) throw new Error(t('No mail account configured: add one in Tools → Mail.'));
  if (!wanted) return accounts[0]!;
  const key = wanted.trim().toLowerCase();
  // The name first: a Google account and an old SMTP account can have the same address.
  const found = accounts.find((a) => a.label.toLowerCase() === key) ?? accounts.find((a) => a.from_address.toLowerCase() === key);
  if (!found) throw new Error(t('Unknown mail account: {wanted}. Accounts: {accounts}.', { wanted, accounts: accounts.map((a) => `${a.label} (${a.from_address})`).join(', ') }));
  return found;
}

const TEXT_TYPES: Record<string, string> = {
  csv: 'text/csv',
  md: 'text/markdown',
  txt: 'text/plain',
  json: 'application/json',
  html: 'text/html',
  xml: 'application/xml',
  ics: 'text/calendar',
};

/** A file by its name: first those of the run, then Ava's shared folder. */
function findFile(name: string, runId: number | null): { filename: string; content: Buffer; contentType: string } {
  let fromRun: Error | null = null;
  if (runId !== null) {
    try {
      const file = readVisibleFile(runId, name);
      return { filename: file.name, content: file.data, contentType: file.media_type };
    } catch (error) {
      fromRun = error as Error;
      // Deleted: no point in looking elsewhere, this is the file that is missing.
      if ((fromRun as { code?: string }).code === 'fichier_efface') throw fromRun;
    }
  }
  try {
    const file = readShared(name);
    return { filename: file.name, content: file.data, contentType: mediaTypeOf(file.name) };
  } catch {
    throw new Error(t('{message} Neither in the run nor in Ava’s shared folder.', { message: fromRun ? fromRun.message : t('Unknown file: {name}.', { name }) }));
  }
}

/** The attachments, ready to go: a file (run, shared folder), or a file written on the spot. */
function buildAttachments(inputs: AttachmentInput[], runId: number | null): Message['attachments'] {
  const attachments: Message['attachments'] = [];
  for (const input of inputs) {
    if ('fichier' in input) {
      attachments.push(findFile(input.fichier, runId));
    } else {
      const extension = input.nom.split('.').pop()?.toLowerCase() ?? '';
      attachments.push({ filename: input.nom, content: Buffer.from(input.contenu, 'utf8'), contentType: `${TEXT_TYPES[extension] ?? 'text/plain'}; charset=utf-8` });
    }
  }
  const total = attachments.reduce((sum, a) => sum + a.content.length, 0);
  if (total > MAX_ATTACHMENTS_BYTES) throw new Error(t('Attachments too large: {total} MB, for 10 MB at most per email.', { total: (total / 1024 / 1024).toFixed(1) }));
  return attachments;
}

/** An understandable SMTP error message (the most common: a password refused). */
function explain(error: unknown, account: MailAccount): Error {
  const e = error as { code?: string; responseCode?: number; message?: string };
  if (account.provider === 'google') return explainGoogle(error, account);
  if (e.code === 'EAUTH' || e.responseCode === 535) {
    return new Error(
      t('The server {host} refuses the username or password of “{label}”. For Gmail, you need an app password (with two-step verification), not the account password; or add it as a Google account instead.', { host: account.host, label: account.label }),
    );
  }
  if (e.code === 'ETIMEDOUT' || e.code === 'ECONNECTION' || e.code === 'ESOCKET' || e.code === 'ECONNREFUSED' || e.code === 'EDNS') {
    return new Error(t('Cannot reach {host}:{port} ({code}): check the server, the port and the security setting.', { host: account.host, port: account.port, code: e.code }));
  }
  return new Error(t('Sending refused by {host}: {message}', { host: account.host, message: e.message ?? String(error) }));
}

/** The errors of a Google account: access revoked or expired, Gmail API not enabled, quota. */
function explainGoogle(error: unknown, account: MailAccount): Error {
  const e = error as { code?: string; status?: number; reason?: string; message?: string; name?: string };
  const message = e.message ?? String(error);
  if (e.code === 'invalid_grant' || e.status === 401) {
    return new Error(
      t('Google access for “{label}” was removed or has expired: reconnect this account (Tools → Mail, “Reconnect”). If this happens every week, move the Google app to production (docs/installation.md, “Google Drive”).', { label: account.label }),
    );
  }
  if (e.status === 403 && /accessNotConfigured|SERVICE_DISABLED|has not been used|is disabled/i.test(`${e.reason} ${message}`)) {
    return new Error(t('The Gmail API is not enabled in your Google Cloud project (the one used for Google Drive): enable it, wait a minute, then try again.'));
  }
  if (e.status === 403 && /insufficient|scope/i.test(`${e.reason} ${message}`)) {
    return new Error(t('Google does not allow sending for “{label}”: reconnect this account and accept sending emails.', { label: account.label }));
  }
  if (e.status === 429 || /rateLimitExceeded|userRateLimitExceeded|dailyLimitExceeded/.test(e.reason ?? '')) {
    return new Error(t('Gmail is limiting sends from “{label}” for now: try again later. ({message})', { label: account.label, message }));
  }
  if (e.name === 'TimeoutError' || e.name === 'TypeError') return new Error(t('Cannot reach Gmail ({message}): check the server’s connection.', { message }));
  return new Error(t('Sending refused by Gmail for “{label}”: {message}', { label: account.label, message }));
}

const fromOf = (account: MailAccount) => (account.from_name ? `"${account.from_name.replaceAll('"', '')}" <${account.from_address}>` : account.from_address);

/**
 * Checks an email before proposing it (preview in “Approvals”): the sending account exists, and so do the files to
 * attach. An error goes back to the agent right away, rather than after your approval.
 */
export function checkOutgoing(mail: Pick<OutgoingMail, 'account' | 'attachments'>, runId: number | null): { account: MailAccount; attachments: string[] } {
  const account = findAccount(mail.account);
  return { account, attachments: buildAttachments(mail.attachments ?? [], runId).map((a) => a.filename) };
}

const missingCredential = (account: MailAccount) =>
  account.provider === 'google'
    ? t('The Google account “{label}” is no longer connected: reconnect it (Tools → Mail).', { label: account.label })
    : t('The account “{label}” has no saved password (Tools → Mail).', { label: account.label });

/** Sends an email, and records it (for the daily limit). */
export async function sendMail(mail: OutgoingMail, runId: number | null): Promise<{ account: MailAccount; messageId: string | null; attachments: string[] }> {
  const account = findAccount(mail.account);
  const password = getSecret(credentialKey(account));
  if (!password) throw new Error(missingCredential(account));
  const used = sentLastDay(account.id);
  if (used >= account.daily_limit) {
    throw new Error(t('Limit reached for “{label}”: {daily_limit} emails in 24 hours. You can change it in Tools → Mail.', { label: account.label, daily_limit: account.daily_limit }));
  }
  const attachments = buildAttachments(mail.attachments ?? [], runId);
  let messageId: string | null;
  try {
    ({ messageId } = await sendWith(account)(account, password, {
      from: fromOf(account),
      to: mail.to,
      ...(mail.cc?.length ? { cc: mail.cc } : {}),
      ...(mail.bcc?.length ? { bcc: mail.bcc } : {}),
      ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
      subject: mail.subject,
      text: mail.text,
      attachments,
    }));
  } catch (error) {
    throw explain(error, account);
  }
  const names = attachments.map((a) => a.filename);
  db()
    .prepare('INSERT INTO mail_sent (account_id, run_id, recipients, subject, attachments, message_id, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(account.id, runId, JSON.stringify({ to: mail.to, cc: mail.cc ?? [], bcc: mail.bcc ?? [] }), mail.subject, names.length ? JSON.stringify(names) : null, messageId, now());
  return { account, messageId, attachments: names };
}

/** “Send a test”: a small email, not counted in the limit. */
export async function sendTestMail(accountId: number, to?: string): Promise<{ ok: boolean; message: string }> {
  const account = getMailAccount(accountId);
  if (!account) throw Object.assign(new Error(t('Mail account #{accountId} not found', { accountId })), { statusCode: 404 });
  const password = getSecret(credentialKey(account));
  if (!password) return { ok: false, message: missingCredential(account) };
  const recipient = to?.trim() || account.from_address;
  try {
    await sendWith(account)(account, password, {
      from: fromOf(account),
      to: [recipient],
      subject: t('Ava: sending test'),
      text: t('This email confirms that Ava can send from “{label}” ({from_address}).', { label: account.label, from_address: account.from_address }),
      attachments: [],
    });
    return { ok: true, message: t('Test email sent to {recipient}.', { recipient }) };
  } catch (error) {
    return { ok: false, message: explain(error, account).message };
  }
}

/** The last emails sent (without their text), for Tools → Mail. */
export function recentMails(limit = 20): Array<{ id: number; account: string; to: string[]; subject: string; attachments: string[]; sent_at: string; run_id: number | null }> {
  const rows = db()
    .prepare('SELECT s.*, a.label FROM mail_sent s LEFT JOIN mail_accounts a ON a.id = s.account_id ORDER BY s.id DESC LIMIT ?')
    .all(limit) as Array<{ id: number; label: string | null; recipients: string; subject: string; attachments: string | null; sent_at: string; run_id: number | null }>;
  return rows.map((r) => ({
    id: r.id,
    account: r.label ?? t('(deleted account)'),
    to: parseJson<{ to: string[] }>(r.recipients)?.to ?? [],
    subject: r.subject,
    attachments: parseJson<string[]>(r.attachments) ?? [],
    sent_at: r.sent_at,
    run_id: r.run_id,
  }));
}
