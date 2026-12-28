// Google Drive, with no middleman: Ava talks directly to the Google API with your own OAuth credentials. Permissions
// requested: read your whole Drive (drive.readonly) and create files (drive.file: Ava can only change the files she
// created herself). The tokens stay in the vault. An allowed folder (set in Tools) limits the tools to that folder and
// its subfolders. The limit is in Ava: the Google authorization itself always covers the whole Drive.
import crypto from 'node:crypto';
import { config } from '../config.ts';
import { docxText } from '../core/docx.ts';
import type { Right } from '../core/google-accounts.ts';
import { deleteSecret, getSecret, setSecret } from '../core/vault.ts';
import { defineTool, ToolContent, z } from '../sdk.ts';
import { t, tn } from '../core/language.ts';

const SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'openid',
  'email',
];
/**
 * What a mail or calendar account can be allowed to do (Tools → Mail, Tools → Google Calendar). An email can never be
 * changed or deleted. For events, Google has no scope without deletion: Ava has no tool for it.
 */
const RIGHT_SCOPES: Record<Right, string> = {
  send: 'https://www.googleapis.com/auth/gmail.send',
  read: 'https://www.googleapis.com/auth/gmail.readonly',
  calendar: 'https://www.googleapis.com/auth/calendar.readonly',
  events: 'https://www.googleapis.com/auth/calendar.events',
};
const KEYS = {
  clientId: 'google.client_id',
  clientSecret: 'google.client_secret',
  refreshToken: 'google.refresh_token',
  account: 'google.account',
  folderId: 'google.folder_id',
  folderName: 'google.folder_name',
};
const DRIVE = 'https://www.googleapis.com/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const MAX_CHARS = 60_000;
/**
 * A PDF is sent as is to Claude (in base64, a third heavier). In the chat, it stays in the conversation and is sent
 * again with each message: the API limit (32 MB per request) thus leaves room for several PDFs.
 */
const MAX_PDF_BYTES = 5_000_000;
/** A Word file is read by Ava, who keeps only its text: images make it heavy without counting in the text. */
const MAX_DOCX_BYTES = 10_000_000;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export const redirectUri = (): string => `${config.publicUrl}/api/oauth/google/callback`;

export function googleStatus() {
  const configured = !!getSecret(KEYS.clientId) && !!getSecret(KEYS.clientSecret);
  const connected = configured && !!getSecret(KEYS.refreshToken);
  return {
    configured,
    connected,
    account: connected ? (getSecret(KEYS.account) ?? null) : null,
    folder: allowedFolder(),
    redirectUri: redirectUri(),
  };
}

// ---- The allowed folder: id and name kept in the vault, like the connected account.
const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

/** The folder the tools are limited to (with its subfolders), or null: the whole Drive. */
function allowedFolder(): { id: string; name: string } | null {
  const id = getSecret(KEYS.folderId);
  return id ? { id, name: getSecret(KEYS.folderName) ?? id } : null;
}

/** The id of a Drive folder, from its link (copied from Drive) or the id itself. */
export function folderIdFrom(link: string): string {
  const text = link.trim();
  const id = text.match(/\/folders\/([\w-]+)/)?.[1] ?? text.match(/[?&]id=([\w-]+)/)?.[1] ?? (/^[\w-]{10,}$/.test(text) ? text : undefined);
  if (!id) throw badRequest(t('Paste the link of a Drive folder (drive.google.com/drive/folders/…) or its ID.'));
  return id;
}

/** Limits the tools to a folder, given by its link (copied from Drive) or its id. */
export async function setGoogleFolder(link: string): Promise<void> {
  const id = folderIdFrom(link);
  let file: DriveFile;
  try {
    file = (await (await drive(`/files/${encodeURIComponent(id)}`, { fields: 'id,name,mimeType' })).json()) as DriveFile;
  } catch (error) {
    throw badRequest(error instanceof Error ? error.message : String(error));
  }
  if (file.mimeType !== FOLDER) throw badRequest(t('“{name}” is not a folder.', { name: file.name }));
  setSecret(KEYS.folderId, file.id);
  setSecret(KEYS.folderName, file.name);
}

export function clearGoogleFolder(): void {
  deleteSecret(KEYS.folderId);
  deleteSecret(KEYS.folderName);
}

export function saveGoogleClient(clientId: string, clientSecret: string): void {
  setSecret(KEYS.clientId, clientId.trim());
  setSecret(KEYS.clientSecret, clientSecret.trim());
}

// ---- OAuth: anti-forgery state kept in memory for a few minutes, with what the connection authorizes.
// Drive and the mail accounts share the OAuth client and the redirect address; each mail account has its own
// authorization, limited to the rights you ticked, and a “mail” callback never touches the Drive connection.
type Purpose = 'drive' | 'mail';
const pendingStates = new Map<string, { expires: number; purpose: Purpose; rights: Right[]; known: boolean }>();

/**
 * loginHint: the address to suggest on Google's side, for an account that already exists (“Reconnect”). rights: what is
 * asked for a mail account.
 */
export function authorizationUrl(purpose: Purpose = 'drive', loginHint?: string, rights: Right[] = ['send']): string {
  const clientId = getSecret(KEYS.clientId);
  if (!clientId) throw new Error(t('First save the Google OAuth client ID (Tools → Google Drive).'));
  const state = crypto.randomBytes(16).toString('hex');
  pendingStates.set(state, { expires: Date.now() + 10 * 60_000, purpose, rights, known: !!loginHint });
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: (purpose === 'mail' ? [...rights.map((right) => RIGHT_SCOPES[right]), 'openid', 'email'] : SCOPES).join(' '),
    access_type: 'offline',
    state,
    // To receive a refresh_token on each connection. For mail, choose the address (several can be added), and without
    // the permissions already granted to Drive: the token of a mail account can only do what was asked here.
    ...(purpose === 'mail' ? { prompt: 'consent select_account' } : { prompt: 'consent', include_granted_scopes: 'true' }),
    ...(loginHint ? { login_hint: loginHint } : {}),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

/** The authorization of a mail account: the address of the Google account, its refresh token and its rights. */
export interface MailGrant {
  purpose: 'mail';
  email: string;
  refreshToken: string;
  granted: Right[];
  /** Asked for, but unticked on Google's screen. */
  missing: Right[];
  /** Started from an account that already exists (“Reconnect”), and not to add one. */
  known: boolean;
}

export async function handleCallback(code: string, state: string): Promise<{ purpose: 'drive' } | MailGrant> {
  const pending = pendingStates.get(state);
  pendingStates.delete(state);
  if (!pending || pending.expires < Date.now()) throw new Error(t('Connection request expired or unknown: start again.'));
  const tokens = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri() });
  if (!tokens.refresh_token) throw new Error(t('Google did not return a refresh token: start the connection again.'));
  if (pending.purpose === 'mail') {
    // Google's screen lets you untick each right: with none left, the account would be useless.
    const scopes = (tokens.scope ?? '').split(' ');
    const accepted = pending.rights.filter((right) => scopes.includes(RIGHT_SCOPES[right]));
    // Changing events without reading the calendar is worth nothing (rightsOf): it counts as not granted.
    const granted = accepted.filter((right) => right !== 'events' || accepted.includes('calendar'));
    if (granted.length === 0) {
      throw new Error(
        pending.rights.join() === 'send'
          ? t('Google did not grant permission to send emails: start again and check “Send email on your behalf”.')
          : t('Google did not grant any permission: start again and check the boxes on its screen.'),
      );
    }
    const email = await userEmail(tokens.access_token);
    if (!email) throw new Error(t('Google did not give the account’s address: start the connection again.'));
    return { purpose: 'mail', email, refreshToken: tokens.refresh_token, granted, missing: pending.rights.filter((right) => !granted.includes(right)), known: pending.known };
  }
  // The account and its tokens change together, even if Google does not return the address.
  const email = await userEmail(tokens.access_token);
  setSecret(KEYS.refreshToken, tokens.refresh_token);
  cachedToken = { value: tokens.access_token, expiresAt: Date.now() + (tokens.expires_in - 60) * 1000 };
  if (email) setSecret(KEYS.account, email);
  else deleteSecret(KEYS.account);
  return { purpose: 'drive' };
}

/** The address of the Google account that has just authorized Ava (null if Google does not give it). */
async function userEmail(accessToken: string): Promise<string | null> {
  const me = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${accessToken}` } });
  return me.ok ? (((await me.json()) as { email?: string }).email ?? null) : null;
}

/** Removes the authorization on Google's side (best effort: a network error does not prevent disconnecting). */
export async function revokeGoogleToken(token: string): Promise<void> {
  await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST' }).catch(() => undefined);
}

/**
 * Disconnects Drive. revoke: false when a mail account uses the same Google address: removing the authorization on
 * Google's side could also cut off sending for that account (Google does not say clearly whether revoking applies to
 * everything).
 */
export async function disconnectGoogle({ revoke = true }: { revoke?: boolean } = {}): Promise<void> {
  const refresh = getSecret(KEYS.refreshToken);
  if (refresh && revoke) await revokeGoogleToken(refresh);
  deleteSecret(KEYS.refreshToken);
  deleteSecret(KEYS.account);
  cachedToken = undefined;
}

/** An access token from a refresh token (Google mail accounts). */
export async function googleAccessToken(refreshToken: string): Promise<{ value: string; expiresAt: number }> {
  const tokens = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
  return { value: tokens.access_token, expiresAt: Date.now() + (tokens.expires_in - 60) * 1000 };
}

async function tokenRequest(params: Record<string, string>) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: getSecret(KEYS.clientId) ?? '', client_secret: getSecret(KEYS.clientSecret) ?? '', ...params }),
  });
  const data = (await response.json().catch((error) => {
    // Google overloaded answers with an HTML page: the status says enough.
    if (response.ok) throw error;
    return {};
  })) as {
    access_token: string;
    expires_in: number;
    refresh_token?: string;
    scope?: string;
    error?: string;
    error_description?: string;
  };
  // code: invalid_grant when access has been removed or has expired (reconnect).
  if (!response.ok) throw Object.assign(new Error(t('Google OAuth: {error_description}', { error_description: data.error_description ?? data.error ?? response.status })), { code: data.error, httpStatus: response.status });
  return data;
}

let cachedToken: { value: string; expiresAt: number } | undefined;

async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value;
  const refresh = getSecret(KEYS.refreshToken);
  if (!refresh) throw new Error(t('Google Drive is not connected: connect it in Tools.'));
  const tokens = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refresh });
  if (refresh !== getSecret(KEYS.refreshToken)) throw new Error(t('The Drive connection has changed.'));
  cachedToken = { value: tokens.access_token, expiresAt: Date.now() + (tokens.expires_in - 60) * 1000 };
  return cachedToken.value;
}

/** A request to the Drive API with the connected account; an error response throws a readable exception. */
export async function drive(path: string, params: Record<string, string> = {}, init: RequestInit = {}, beforeSend?: () => void): Promise<Response> {
  const url = `${path.startsWith('http') ? path : DRIVE + path}${Object.keys(params).length ? `?${new URLSearchParams(params)}` : ''}`;
  const token = await accessToken();
  beforeSend?.();
  const response = await fetch(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    const message = t('Google Drive ({status}): {message}', { status: response.status, message: body.error?.message ?? response.statusText });
    // Not `status`: Fastify would answer with it, and a 401 from Google would sign you out of Ava.
    throw Object.assign(new Error(message), { httpStatus: response.status });
  }
  return response;
}

const FILE_FIELDS = 'id,name,mimeType,modifiedTime,webViewLink,size';
interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  webViewLink?: string;
  size?: string;
}
const describe = (f: DriveFile) => ({
  id: f.id,
  nom: f.name,
  type: f.mimeType === 'application/vnd.google-apps.folder' ? 'dossier' : f.mimeType,
  modifie: f.modifiedTime?.slice(0, 10),
  lien: f.webViewLink,
});
const quote = (text: string) => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;

// ---- The limit to the allowed folder
const inParents = (ids: string[]) => `(${ids.map((id) => `${quote(id)} in parents`).join(' or ')})`;
/** Batches of 40 folders: one request per batch, to keep URLs at a reasonable size. */
const chunks = (ids: string[]) => Array.from({ length: Math.ceil(ids.length / 40) }, (_, i) => ids.slice(i * 40, i * 40 + 40));

/**
 * Rejects a file or folder outside the allowed folder (if there is one): its parents are followed upwards until that
 * folder is found. An unreadable parent (a file shared from someone else's Drive…) counts as “outside”.
 */
async function checkInside(id: string): Promise<void> {
  const folder = allowedFolder();
  if (!folder) return;
  const seen = new Set<string>();
  let level = [id];
  while (level.length > 0) {
    if (level.includes(folder.id)) return;
    const next: string[] = [];
    for (const current of level) {
      if (seen.has(current)) continue;
      seen.add(current);
      try {
        const response = await drive(`/files/${encodeURIComponent(current)}`, { fields: 'parents' }, { signal: AbortSignal.timeout(30_000) });
        const { parents } = (await response.json()) as { parents?: string[] };
        next.push(...(parents ?? []));
      } catch (error) {
        if (current === id) throw error; // the requested file itself cannot be found: say so as is
      }
    }
    level = next;
  }
  throw new Error(t('Outside the allowed folder: you only have access to the folder “{name}” (ID {id}) and its subfolders.', { name: folder.name, id: folder.id }));
}

/** The folder and all its subfolders, level by level (the API only searches direct parents). */
async function folderTree(root: string): Promise<string[]> {
  const all = new Set([root]);
  let level = [root];
  while (level.length > 0) {
    const next: string[] = [];
    for (const ids of chunks(level)) {
      let pageToken: string | undefined;
      do {
        const q = `mimeType = '${FOLDER}' and trashed = false and ${inParents(ids)}`;
        const data = (await (await drive('/files', { q, pageSize: '1000', fields: 'nextPageToken,files(id)', ...(pageToken ? { pageToken } : {}) })).json()) as {
          nextPageToken?: string;
          files: Array<{ id: string }>;
        };
        for (const { id } of data.files) {
          if (all.has(id)) continue;
          all.add(id);
          next.push(id);
        }
        pageToken = data.nextPageToken;
      } while (pageToken);
    }
    level = next;
  }
  return [...all];
}

// ---- The tools
export const driveSearch = defineTool({
  name: 'drive_chercher',
  description:
    'Searches for files in the user’s Google Drive, by name or by content (if access is limited to a folder: only in that folder and its subfolders). Returns up to 20 files (id, name, type, date, link).',
  input: z.object({ texte: z.string().describe('Words to look for in the name or the content') }),
  external: true,
  access: 'lecture',
  run: async ({ texte: text }) => {
    const q = `trashed = false and (name contains ${quote(text)} or fullText contains ${quote(text)})`;
    const folder = allowedFolder();
    // Limited to a folder: one search per batch of folders (the allowed folder and its subfolders).
    const scopes = folder ? chunks(await folderTree(folder.id)).map((ids) => ` and ${inParents(ids)}`) : [''];
    const files: DriveFile[] = [];
    for (const scope of scopes) {
      if (files.length >= 20) break;
      const data = (await (await drive('/files', { q: q + scope, pageSize: String(20 - files.length), fields: `files(${FILE_FIELDS})` })).json()) as {
        files: DriveFile[];
      };
      files.push(...data.files);
    }
    return files.length ? files.map(describe) : t('No files found.');
  },
});

export const driveList = defineTool({
  name: 'drive_lister',
  description:
    'Lists the content of a Google Drive folder. Without a folder: the root, or the allowed folder if access is limited to one. Up to 100 items.',
  input: z.object({ dossier_id: z.string().optional().describe('Id of the folder; empty for the root (or the allowed folder)') }),
  external: true,
  access: 'lecture',
  run: async ({ dossier_id: folderId }) => {
    if (folderId) await checkInside(folderId);
    const q = `${quote(folderId || allowedFolder()?.id || 'root')} in parents and trashed = false`;
    const data = (await (await drive('/files', { q, pageSize: '100', orderBy: 'folder,name', fields: `files(${FILE_FIELDS})` })).json()) as {
      files: DriveFile[];
    };
    return data.files.length ? data.files.map(describe) : t('Empty folder.');
  },
});

const EXPORTS: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv',
  'application/vnd.google-apps.presentation': 'text/plain',
};
// The whole type, not a word inside it: the type of a Word file (application/vnd.openxmlformats-…) contains “xml”, and
// its raw content (a zip archive) reached the agent as unreadable text.
const isText = (mime: string) => mime.startsWith('text/') || /^application\/(x-)?(json|xml|csv|markdown|yaml|javascript)$|\+(json|xml)$/.test(mime);

export const driveRead = defineTool({
  name: 'drive_lire',
  description:
    'Reads the content of a Google Drive file: Google Docs and Slides as text, Google Sheets as CSV (first sheet), text files as is, Word (.docx) as text, PDFs in full (text and page images, 5 MB at most). Other binary files (images, Excel, PowerPoint, old Word .doc…) are not read. If access is limited to a folder, only the files in it.',
  input: z.object({ id: z.string().describe('Id of the file (given by drive_chercher or drive_lister)') }),
  external: true,
  access: 'lecture',
  run: async ({ id }) => {
    await checkInside(id);
    const file = (await (await drive(`/files/${encodeURIComponent(id)}`, { fields: FILE_FIELDS })).json()) as DriveFile;
    if (file.mimeType === 'application/pdf') {
      const size = Number(file.size ?? 0);
      if (size > MAX_PDF_BYTES) {
        return { ...describe(file), contenu: null, remarque: t('{size} MB PDF: too large to be read (5 MB at most).', { size: (size / 1e6).toFixed(1) }) };
      }
      const pdf = Buffer.from(await (await drive(`/files/${encodeURIComponent(id)}`, { alt: 'media' })).arrayBuffer());
      const info = JSON.stringify(describe(file), null, 2);
      return new ToolContent(
        [
          { type: 'text', text: info },
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') }, title: file.name },
        ],
        t('{info}\n[PDF of {n} bytes sent to Claude]', { info, n: pdf.length }),
      );
    }
    let content: string;
    if (EXPORTS[file.mimeType]) {
      content = await (await drive(`/files/${encodeURIComponent(id)}/export`, { mimeType: EXPORTS[file.mimeType]! })).text();
    } else if (isText(file.mimeType) && Number(file.size ?? 0) < 2_000_000) {
      content = await (await drive(`/files/${encodeURIComponent(id)}`, { alt: 'media' })).text();
    } else if (file.mimeType === DOCX) {
      const size = Number(file.size ?? 0);
      if (size > MAX_DOCX_BYTES) {
        return { ...describe(file), contenu: null, remarque: t('{size} MB Word file: too large to be read (10 MB at most).', { size: (size / 1e6).toFixed(1) }) };
      }
      content = docxText(Buffer.from(await (await drive(`/files/${encodeURIComponent(id)}`, { alt: 'media' })).arrayBuffer()));
    } else {
      return { ...describe(file), contenu: null, remarque: t('File of type {mimeType}: this tool cannot read its content.', { mimeType: file.mimeType }) };
    }
    const truncated = content.length > MAX_CHARS;
    return {
      ...describe(file),
      contenu: truncated ? content.slice(0, MAX_CHARS) : content,
      ...(truncated ? { remarque: t('Content cut to {max_chars} characters out of {n}.', { max_chars: MAX_CHARS, n: content.length }) } : {}),
    };
  },
});

export const driveCreateDocument = defineTool({
  name: 'drive_creer_document',
  description: 'Creates a new Google Doc in the user’s Drive from a text. Returns its link.',
  input: z.object({
    titre: z.string(),
    contenu: z.string().describe('Text of the document'),
    dossier_id: z.string().optional().describe('Folder to create it in; by default the root, or the allowed folder if access is limited to one'),
  }),
  access: 'ecriture',
  preview: ({ titre: title, contenu: content }) => t('Create the Google Doc “{title}” ({n} characters)', { title, n: content.length }),
  run: async ({ titre: title, contenu: content, dossier_id: folderId }) => {
    if (folderId) await checkInside(folderId);
    const file = await uploadDocument(title, content, folderId || allowedFolder()?.id);
    return { cree: true, ...describe(file) };
  },
});

/** For automatic reports, require an explicit folder that is accessible and writable. */
export async function reportFolder(id: string) {
  await checkInside(id);
  const response = await drive(
    `/files/${encodeURIComponent(id)}`,
    { fields: 'id,name,mimeType,trashed,capabilities(canAddChildren)' },
    { signal: AbortSignal.timeout(30_000) },
  );
  const file = (await response.json()) as DriveFile & { trashed?: boolean; capabilities?: { canAddChildren?: boolean } };
  if (file.id !== id || file.mimeType !== FOLDER || file.trashed || !file.capabilities?.canAddChildren) {
    throw badRequest(t('Choose a Drive folder you can write to, outside the trash.'));
  }
  return { id, name: file.name };
}

export async function createReportDocument(title: string, content: string, folderId: string, check: () => void) {
  const limit = allowedFolder()?.id;
  await reportFolder(folderId);
  return uploadDocument(title, content, folderId, () => {
    if (allowedFolder()?.id !== limit) throw new Error(t('The allowed folder has changed.'));
    check();
  });
}

async function uploadDocument(title: string, content: string, parent?: string, beforeUpload?: () => void) {
  const boundary = `hive${crypto.randomBytes(8).toString('hex')}`;
  const metadata = { name: title, mimeType: 'application/vnd.google-apps.document', ...(parent ? { parents: [parent] } : {}) };
  const body =
    `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\ncontent-type: text/plain; charset=UTF-8\r\n\r\n${content}\r\n--${boundary}--`;
  const response = await drive(
    'https://www.googleapis.com/upload/drive/v3/files',
    { uploadType: 'multipart', fields: FILE_FIELDS },
    { method: 'POST', signal: AbortSignal.timeout(30_000), headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body },
    beforeUpload,
  );
  const file = (await response.json()) as DriveFile;
  return file;
}

// ---- Spreadsheets (Google Sheets API, to be enabled in the Google Cloud project like the Drive API)
const SPREADSHEET = 'application/vnd.google-apps.spreadsheet';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';

async function sheets(path: string, init: RequestInit, params: Record<string, string> = {}): Promise<Response> {
  try {
    return await drive(`${SHEETS}${path}`, params, { ...init, headers: { 'content-type': 'application/json', ...init.headers } });
  } catch (error) {
    if (/Sheets API has not been used|SERVICE_DISABLED|API is disabled/i.test(String(error))) {
      throw new Error(t('The Google Sheets API is not enabled in your Google Cloud project: enable it (Google Cloud console, “APIs & Services”), then try again.'));
    }
    throw error;
  }
}

export const driveSheetAppend = defineTool({
  name: 'drive_tableur_ajouter',
  description:
    'Adds rows at the end of a Google Sheets spreadsheet in the user’s Drive (a tracker: openings, expenses, groceries…). The spreadsheet is found by its title in the folder, and created on the first call with the column header row. Each row gives one value per column, in the same order; values are kept as they are (never read as formulas). Returns the link of the spreadsheet.',
  input: z.object({
    titre: z.string().min(1).describe('Title of the spreadsheet: the same in every call to add to the same one'),
    colonnes: z.array(z.string()).min(1).describe('The column headers, written when the spreadsheet is created'),
    lignes: z.array(z.array(z.union([z.string(), z.number(), z.null()]))).min(1).max(500).describe('The rows to add, one value per column'),
    dossier_id: z.string().optional().describe('Folder of the spreadsheet; by default the root, or the allowed folder if access is limited to one'),
  }),
  access: 'ecriture',
  preview: ({ titre: title, lignes: newRows }) => tn(newRows.length, 'Add {n} row to the spreadsheet “{title}”', 'Add {n} rows to the spreadsheet “{title}”', { title }),
  run: async ({ titre: title, colonnes: columns, lignes: newRows, dossier_id: folderId }) => {
    if (folderId) await checkInside(folderId);
    const parent = folderId || allowedFolder()?.id || 'root';
    const tooLong = newRows.findIndex((row) => row.length > columns.length);
    if (tooLong >= 0) throw new Error(t('Row {tooLong} has {n} values for {n2} columns.', { tooLong: tooLong + 1, n: newRows[tooLong]!.length, n2: columns.length }));

    // The spreadsheet: found by its title in the folder, otherwise created (empty) in that folder.
    const q = `name = ${quote(title)} and mimeType = '${SPREADSHEET}' and ${quote(parent)} in parents and trashed = false`;
    const { files } = (await (await drive('/files', { q, fields: `files(${FILE_FIELDS})`, pageSize: '1' })).json()) as { files: DriveFile[] };
    let sheet = files[0];
    const created = !sheet;
    if (!sheet) {
      sheet = (await (
        await drive('/files', { fields: FILE_FIELDS }, {
          method: 'POST',
          headers: { 'content-type': 'application/json; charset=UTF-8' },
          body: JSON.stringify({ name: title, mimeType: SPREADSHEET, parents: [parent] }),
        })
      ).json()) as DriveFile;
    }

    // RAW: a value from the web (“=IMPORTXML(…)”) stays text, never a formula.
    const rows = (created ? [columns, ...newRows] : newRows).map((row) => row.map((value) => value ?? ''));
    await sheets(`/${sheet.id}/values/A1:append`, { method: 'POST', body: JSON.stringify({ values: rows }) }, { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
    if (created) {
      // The row of column names in bold, and frozen when scrolling.
      await sheets(`/${sheet.id}:batchUpdate`, {
        method: 'POST',
        body: JSON.stringify({
          requests: [
            { updateSheetProperties: { properties: { sheetId: 0, gridProperties: { frozenRowCount: 1 } }, fields: 'gridProperties.frozenRowCount' } },
            { repeatCell: { range: { sheetId: 0, startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: 'userEnteredFormat.textFormat.bold' } },
          ],
        }),
      });
    }
    return { ajoutees: newRows.length, cree: created, tableur: title, lien: sheet.webViewLink };
  },
});

export const googleDriveTools = [driveSearch, driveList, driveRead, driveCreateDocument, driveSheetAppend];

/** Forces a renewal even if the short-lived token is still valid. Reads only the metadata of the allowed folder. */
export async function probeDrive(): Promise<{ message: string; lost: boolean } | null> {
  // lost: only you can restore access. Otherwise, the next check may succeed.
  const lost = (message: string) => ({ message, lost: true });
  const later = (message: string) => ({ message, lost: false });
  const refresh = getSecret(KEYS.refreshToken);
  if (!refresh) return lost(t('Not connected'));
  try {
    const token = await googleAccessToken(refresh);
    const folder = encodeURIComponent(allowedFolder()?.id ?? 'root');
    const response = await fetch(DRIVE + '/files/' + folder + '?fields=id,trashed&supportsAllDrives=true', {
      headers: { authorization: `Bearer ${token.value}` }, signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 401) return lost(t('Access refused · reconnect Drive'));
    // Google also answers 403 when it limits the requests.
    if (response.status === 403 && /rateLimit/i.test(await response.text())) return later(t('Drive unavailable · try again'));
    if ([403, 404].includes(response.status)) return lost(t('Check the folder’s permissions'));
    if (!response.ok) return later(t('Drive unavailable · try again'));
    const file = await response.json() as { id?: string; trashed?: boolean };
    return file.id && !file.trashed ? null : lost(t('Folder not accessible'));
  } catch (error) {
    return (error as { code?: string })?.code === 'invalid_grant' ? lost(t('Access expired or revoked · reconnect Drive')) : later(t('Check failed · try again'));
  }
}
