// Reading emails, for the accounts you allowed (Tools → Mail): search and read, through the Gmail API or IMAP. Nothing is
// changed at the provider, not even “read”: the Google authorization does not allow it, and IMAP opens the inbox
// read-only. Nothing is kept in Ava either, apart from what an agent reads (in its run, like any tool result).
import { countCalendars } from './calendar.ts';
import { addDays, localTime, startOfDay } from './days.ts';
import { explainGoogle, googleRequest } from './google-accounts.ts';
import { fetched, type Imap, ImapError, MAX_MESSAGE_BYTES, withInbox } from './imap.ts';
import { accountsWith, credentialOf, getMailAccount, type MailAccount } from './mail.ts';
import { attachmentsOf, decodeEntities, describePart, header, type Headers, type MimePart, parseHeaders, parseMessage, textOf } from './mime.ts';
import { t, tn } from './language.ts';

export interface MailSearch {
  text?: string | undefined;
  from?: string | undefined;
  /** YYYY-MM-DD, included. */
  since?: string | undefined;
  unread?: boolean | undefined;
  account?: string | undefined;
  limit: number;
}

export interface MailSummary {
  /** <account>-<id at the provider>: to give back as is to read the email. */
  id: string;
  account: string;
  date: string;
  from: string;
  to: string;
  subject: string;
  unread: boolean;
  /** Gmail only: the first words. */
  excerpt?: string;
}

export interface MailContent extends Omit<MailSummary, 'unread' | 'excerpt'> {
  cc: string;
  replyTo: string;
  text: string;
  attachments: Array<{ name: string; type: string; size: number }>;
  /** Too heavy to be read in full: some attachments may be missing. */
  partial: boolean;
}

/** Words to look for: an operator’s punctuation would change the meaning of the search. */
const wordsOf = (text: string | undefined) => (text ?? '').split(/\s+/).map((word) => word.replace(/[(){}"\\]/g, '')).filter(Boolean);

// ---- Gmail
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: { data?: string; size?: number };
  parts?: GmailPart[];
}
interface GmailMessage {
  id: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailPart;
}

// The API returns the headers one by one, already on one line; an accent is not in Latin-1 there, but in UTF-8.
const gmailHeaders = (part: GmailPart | undefined): Headers =>
  parseHeaders((part?.headers ?? []).map((h) => `${h.name}: ${Buffer.from(h.value.replace(/\s+/g, ' '), 'utf8').toString('latin1')}`).join('\n'));

function gmailPart(part: GmailPart): MimePart {
  const data = part.body?.data ? Buffer.from(part.body.data, 'base64url') : undefined;
  return {
    ...describePart(gmailHeaders(part)),
    ...(part.mimeType ? { type: part.mimeType.toLowerCase() } : {}),
    ...(part.filename ? { filename: part.filename } : {}),
    ...(data ? { data } : {}),
    size: part.body?.size ?? 0,
    parts: (part.parts ?? []).map(gmailPart),
  };
}

const gmailDate = (message: GmailMessage) => localTime(new Date(Number(message.internalDate ?? 0)));

async function searchGmail(account: MailAccount, search: MailSearch): Promise<MailSummary[]> {
  const token = credentialOf(account);
  const query = [
    '-in:drafts',
    ...wordsOf(search.text),
    ...(search.from ? [`from:(${wordsOf(search.from).join(' ')})`] : []),
    ...(search.since ? [`after:${Math.floor(startOfDay(search.since).getTime() / 1000) - 1}`] : []),
    ...(search.unread ? ['is:unread'] : []),
  ].join(' ');
  // Twice as many: those you sent are then set aside (an email you send to yourself is in the inbox, it stays).
  const { messages = [] } = await googleRequest<{ messages?: Array<{ id: string }> }>(account, token, `${GMAIL}?${new URLSearchParams({ q: query, maxResults: String(search.limit * 2) })}`);
  const params = 'format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject';
  const found: MailSummary[] = [];
  for (let i = 0; i < messages.length && found.length < search.limit; i += 10) {
    const batch = await Promise.all(messages.slice(i, i + 10).map(({ id }) => googleRequest<GmailMessage>(account, token, `${GMAIL}/${encodeURIComponent(id)}?${params}`)));
    for (const message of batch) {
      const labels = message.labelIds ?? [];
      if (labels.includes('SENT') && !labels.includes('INBOX')) continue;
      const headers = gmailHeaders(message.payload);
      found.push({
        id: `${account.id}-${message.id}`,
        account: account.label,
        date: gmailDate(message),
        from: header(headers, 'from'),
        to: header(headers, 'to'),
        subject: header(headers, 'subject'),
        unread: labels.includes('UNREAD'),
        ...(message.snippet ? { excerpt: decodeEntities(message.snippet) } : {}),
      });
    }
  }
  return found.slice(0, search.limit);
}

async function readGmail(account: MailAccount, id: string): Promise<MailContent> {
  const message = await googleRequest<GmailMessage>(account, credentialOf(account), `${GMAIL}/${encodeURIComponent(id)}?format=full`, { timeoutMs: 60_000 });
  return contentOf(account, id, gmailDate(message), gmailHeaders(message.payload), message.payload ? gmailPart(message.payload) : undefined, false);
}

const contentOf = (account: MailAccount, id: string, date: string, headers: Headers, part: MimePart | undefined, partial: boolean): MailContent => ({
  id: `${account.id}-${id}`,
  account: account.label,
  date,
  from: header(headers, 'from'),
  to: header(headers, 'to'),
  cc: header(headers, 'cc'),
  replyTo: header(headers, 'reply-to'),
  subject: header(headers, 'subject'),
  text: part ? textOf(part) : '',
  attachments: part ? attachmentsOf(part) : [],
  partial,
});

// ---- IMAP (the inbox only)
const imapServer = (account: MailAccount) => ({ host: account.imap_host!, port: account.imap_port ?? 993, username: account.username, password: credentialOf(account) });

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** “2026-12-28” → “28-Dec-2026”. */
const imapDay = (day: string) => `${day.slice(8, 10)}-${MONTHS[Number(day.slice(5, 7)) - 1]}-${day.slice(0, 4)}`;
/** “28-Dec-2026 09:30:00 +0100” */
const imapDate = (value: unknown) => {
  const at = new Date(String(value ?? '').trim());
  return Number.isNaN(at.getTime()) ? '' : localTime(at);
};

const uidsOf = async (imap: Imap, search: MailSearch): Promise<number[]> => {
  const words = wordsOf(search.text);
  const criteria: Array<string | { text: string }> = ['UNDELETED'];
  if (search.unread) criteria.push('UNSEEN');
  // The server compares its own days, without a time zone: one day of margin, sorted out with the date of each message.
  if (search.since) criteria.push('SINCE', imapDay(addDays(search.since, -1)));
  if (search.from) criteria.push('FROM', { text: search.from });
  for (const word of words) criteria.push('TEXT', { text: word });
  const accents = [search.from ?? '', ...words].some((text) => /[^\x20-\x7e]/.test(text));
  const responses = await imap.command('UID SEARCH', ...(accents ? ['CHARSET UTF-8'] : []), ...criteria);
  return responses.filter((r) => /^SEARCH\b/i.test(r.line)).flatMap((r) => r.values.slice(1).map(Number));
};

const searchImap = (account: MailAccount, search: MailSearch): Promise<MailSummary[]> => {
  const since = search.since ? localTime(startOfDay(search.since)) : '';
  return withInbox(imapServer(account), async (imap, validity) => {
    const uids = (await uidsOf(imap, search)).sort((a, b) => b - a).slice(0, search.limit);
    if (uids.length === 0) return [];
    const messages = fetched(await imap.command('UID FETCH', uids.join(','), '(UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT)])'));
    return messages
      .map((message) => {
        const headers = parseHeaders(raw(message.get('HEADER')).toString('latin1'));
        return {
          id: `${account.id}-${validity}-${String(message.get('UID'))}`,
          account: account.label,
          date: imapDate(message.get('INTERNALDATE')),
          from: header(headers, 'from'),
          to: header(headers, 'to'),
          subject: header(headers, 'subject'),
          unread: !(message.get('FLAGS') as unknown[] | undefined)?.some((flag) => String(flag).toLowerCase() === '\\seen'),
        };
      })
      .filter((message) => message.date >= since);
  });
};

const raw = (value: unknown): Buffer => (Buffer.isBuffer(value) ? value : Buffer.from(typeof value === 'string' && value !== 'NIL' ? value : '', 'latin1'));

const readImap = (account: MailAccount, id: string): Promise<MailContent> =>
  withInbox(imapServer(account), async (imap, validity) => {
    const [expected, uid] = id.split('-');
    const [message] = expected === validity ? fetched(await imap.command('UID FETCH', uid!, `(UID INTERNALDATE RFC822.SIZE BODY.PEEK[]<0.${MAX_MESSAGE_BYTES}>)`)) : [];
    if (!message) throw notFound();
    const { headers, part } = parseMessage(raw(message.get('BODY[]')));
    return contentOf(account, id, imapDate(message.get('INTERNALDATE')), headers, part, Number(message.get('RFC822.SIZE')) > MAX_MESSAGE_BYTES);
  });

const notFound = () => Object.assign(new Error(t('This email no longer exists: search again.')), { code: 'not_found' });

/** An understandable IMAP error (the most common: a password refused, IMAP not enabled at the provider). */
function explain(error: unknown, account: MailAccount): Error {
  const e = error as { code?: string; httpStatus?: number; message?: string };
  if (e.code === 'not_found') return error as Error;
  if (account.provider === 'google') return e.httpStatus === 404 ? notFound() : explainGoogle(error, account, 'read');
  const host = account.imap_host!;
  if (error instanceof ImapError && e.code === 'login') {
    return new Error(t('The server {host} refuses the username or password of “{label}” for reading. For Gmail, you need an app password (with two-step verification), not the account password; or add it as a Google account instead. ({message})', { host, label: account.label, message: e.message ?? '' }));
  }
  if (error instanceof ImapError) return new Error(t('Reading refused by {host}: {message}', { host, message: error.message }));
  return new Error(t('Cannot reach {host}:{port} ({code}): check the IMAP server and its port (993, SSL/TLS).', { host, port: account.imap_port ?? 993, code: e.code ?? e.message ?? String(error) }));
}

/**
 * The most recent emails received that match, all reading accounts together. An account that fails does not hide the
 * others: its error is given with the result (and thrown if none works).
 */
export async function searchMails(search: MailSearch): Promise<{ mails: MailSummary[]; errors: string[] }> {
  if (search.since) startOfDay(search.since); // an invalid date: said right away, not once per account
  const accounts = accountsWith('read', search.account);
  const errors: string[] = [];
  const results = await Promise.all(
    accounts.map(async (account) => {
      try {
        return await (account.provider === 'google' ? searchGmail : searchImap)(account, search);
      } catch (error) {
        errors.push(explain(error, account).message);
        return [];
      }
    }),
  );
  if (errors.length === accounts.length) throw new Error(errors.join('\n'));
  return { mails: results.flat().sort((a, b) => b.date.localeCompare(a.date)).slice(0, search.limit), errors };
}

/** An email in full, from its id (given by a search). */
export async function readMail(id: string): Promise<MailContent> {
  const [, accountId, rest] = /^(\d+)-([\w-]+)$/.exec(id.trim()) ?? [];
  const account = accountId ? getMailAccount(Number(accountId)) : undefined;
  if (!account || !rest) throw new Error(t('Unknown email: give the id returned by the search.'));
  if (!account.can_read) throw new Error(t('Ava may not read the emails of “{label}”: allow it in Tools → Mail.', { label: account.label }));
  try {
    return await (account.provider === 'google' ? readGmail : readImap)(account, rest);
  } catch (error) {
    throw explain(error, account);
  }
}

/** “Test reading”: checks what the account may read, without showing any of it. */
export async function testReading(accountId: number): Promise<{ ok: boolean; message: string }> {
  const account = getMailAccount(accountId);
  if (!account) throw Object.assign(new Error(t('Mail account #{accountId} not found', { accountId })), { statusCode: 404 });
  const results: string[] = [];
  try {
    if (account.can_read) {
      const { mails } = await searchMails({ account: account.label, limit: 1 });
      results.push(mails[0] ? t('Emails: reading works, the latest one is from {date}.', { date: mails[0].date }) : t('Emails: reading works, no email found.'));
    }
    if (account.can_calendar) results.push(tn(await countCalendars(account), 'Calendar: reading works, {n} calendar shown.', 'Calendar: reading works, {n} calendars shown.'));
    return { ok: true, message: results.join(' ') || t('This account only sends.') };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}
