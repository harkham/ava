// Backup of Ava to a folder of your Google Drive, every night at 3:00 (and on demand, from Settings).
//
// What is kept: a consistent copy of the database (agent settings, notebook, conversations, history, vault already
// encrypted), the agents folder (their instructions) and the space of the Files MCP server. The rest of /data rebuilds
// itself (MCP registry index, npm cache, local copy of the Actual budget).
// The archive is encrypted (AES-256-GCM) with a key derived from HIVE_VAULT_KEY: Google cannot read it, and this key is
// needed to restore it (npm run restore). The last 7 are kept, then one per week for 4 weeks.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Cron } from 'croner';
import { config } from '../config.ts';
import { drive, folderIdFrom, googleStatus } from '../tools/google-drive.ts';
import { db, openDatabase } from './db.ts';
import { notify } from './push.ts';
import { derivedKey, openSecret } from './vault.ts';
import { t } from './language.ts';

/** The /data folders kept with the database. */
const INCLUDED = ['agents', 'fichiers'];
const PREFIX = 'hive-sauvegarde-';
const MAGIC = Buffer.from('HIVESAV1');
const KEEP_RECENT = 7;
const KEEP_WEEKS = 4;
const MINUTE = 60_000;
/** After a temporary error at 3:00, the night's other attempts: around 3:05, 3:20, 3:50, 4:50 and 6:50. */
const RETRY_DELAYS = [5, 15, 30, 60, 120].map((minutes) => minutes * MINUTE);
/** Without a good backup for this long, Today shows an alert: two nights missed in a row. */
const OVERDUE = 48 * 60 * MINUTE;

export interface BackupResult {
  at: string;
  ok: boolean;
  /** Name of the file in Drive. */
  name?: string;
  /** Size of the encrypted archive, in bytes. */
  size?: number;
  /** Old backups deleted by the rotation. */
  deleted?: number;
  error?: string;
  /** After a temporary error during the night: when Ava tries again. */
  retryAt?: string;
}

/** What a backup contains once restored: the proof that it is good for something. */
export interface RestoredContent {
  agents: number;
  notes: number;
  conversations: number;
  runs: number;
  secrets: number;
}

export interface BackupCheck {
  at: string;
  ok: boolean;
  name?: string;
  content?: RestoredContent;
  error?: string;
}

interface BackupState {
  folder: { id: string; name: string } | null;
  /** When the folder was chosen. Missing if it was chosen before Ava kept this date. */
  folderSince: string | null;
  last: BackupResult | null;
  /** The last good one: a failure replaces `last`, not this. */
  lastOk: BackupResult | null;
  /** The last test restore. */
  check: BackupCheck | null;
}

const stateFile = () => path.join(config.dataDir, 'sauvegarde.json');
const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

export function backupState(): BackupState {
  const empty: BackupState = { folder: null, folderSince: null, last: null, lastOk: null, check: null };
  try {
    const saved = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as Partial<BackupState>;
    // A file written before `lastOk` existed: only the last backup is known.
    return { ...empty, lastOk: saved.last?.ok ? saved.last : null, ...saved };
  } catch {
    return empty;
  }
}

function saveState(patch: Partial<BackupState>): BackupState {
  const next = { ...backupState(), ...patch };
  fs.writeFileSync(stateFile(), JSON.stringify(next, null, 2));
  return next;
}

/** The Drive folder for backups, from its link: it must exist and Ava must be able to write to it. */
export async function setBackupFolder(link: string): Promise<BackupState> {
  const id = folderIdFrom(link);
  const folder = (await (await drive(`/files/${encodeURIComponent(id)}`, { fields: 'id,name,mimeType,parents,capabilities(canAddChildren)' })).json()) as {
    id: string;
    name: string;
    mimeType: string;
    parents?: string[];
    capabilities?: { canAddChildren?: boolean };
  };
  if (folder.mimeType !== 'application/vnd.google-apps.folder') throw badRequest(t('“{name}” is not a folder.', { name: folder.name }));
  if (!folder.capabilities?.canAddChildren) throw badRequest(t('Ava cannot write to “{name}”.', { name: folder.name }));
  // Shown with its parent folder (“Backup/Ava”) when it can be read.
  let name = folder.name;
  if (folder.parents?.[0]) {
    try {
      const parent = (await (await drive(`/files/${encodeURIComponent(folder.parents[0])}`, { fields: 'name' })).json()) as { name: string };
      if (parent.name && parent.name !== 'My Drive' && parent.name !== 'Mon Drive') name = `${parent.name}/${folder.name}`;
    } catch {
      // parent not readable: the folder name is enough
    }
  }
  return saveState({ folder: { id: folder.id, name }, folderSince: new Date().toISOString() });
}

export function clearBackupFolder(): BackupState {
  return saveState({ folder: null, folderSince: null });
}

/**
 * No good backup for two days, although a folder is chosen: the date of the last good one (null if there is none). A
 * folder that has just been chosen has two days to receive its first backup.
 */
export function overdueBackup(at = Date.now()): { lastOk: string | null } | null {
  const { folder, folderSince, lastOk } = backupState();
  if (!folder) return null;
  const since = Math.max(...[lastOk?.at, folderSince].map((date) => (date ? Date.parse(date) : 0)));
  return at - since > OVERDUE ? { lastOk: lastOk?.at ?? null } : null;
}

// ---- Encryption: “HIVESAV1”, initialization vector (12 bytes), encrypted data, tag (16 bytes).
export function encryptBackup(data: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', derivedKey('hive-sauvegarde'), iv);
  return Buffer.concat([MAGIC, iv, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
}

export function decryptBackup(file: Buffer): Buffer {
  if (!file.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error(t('This file is not an Ava backup.'));
  const iv = file.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = file.subarray(file.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', derivedKey('hive-sauvegarde'), iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(file.subarray(MAGIC.length + 12, file.length - 16)), decipher.final()]);
  } catch {
    throw new Error(t('Cannot decrypt: this backup was not made with this vault key (HIVE_VAULT_KEY), or the file is damaged.'));
  }
}

/** The archive (.tar.gz): the copy of the database, then the kept folders that exist. */
async function archive(): Promise<Buffer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-sauvegarde-'));
  try {
    const snapshot = path.join(dir, 'hive.db');
    // A consistent copy, taken while Ava is running (writes in progress wait until it ends).
    db().exec(`VACUUM INTO '${snapshot.replaceAll("'", "''")}'`);
    const folders = INCLUDED.filter((name) => fs.existsSync(path.join(config.dataDir, name)));
    const { stdout } = await promisify(execFile)('tar', ['-czf', '-', '-C', dir, 'hive.db', '-C', config.dataDir, ...folders], {
      encoding: 'buffer',
      maxBuffer: 500 * 1024 * 1024,
    });
    return stdout;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Resumable upload (no size limit, unlike an upload in a single request). */
async function upload(folderId: string, name: string, data: Buffer): Promise<void> {
  const start = await drive(
    'https://www.googleapis.com/upload/drive/v3/files',
    { uploadType: 'resumable' },
    {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'application/octet-stream', 'x-upload-content-length': String(data.length) },
      body: JSON.stringify({ name, parents: [folderId], description: t('Ava backup, encrypted with the vault key (HIVE_VAULT_KEY).') }),
    },
  );
  const location = start.headers.get('location');
  if (!location) throw new Error(t('Google Drive did not return an upload address.'));
  await drive(location, {}, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(data) });
}

/** ISO week of a date (“2026-W49”): one backup kept per week beyond the most recent ones. */
function isoWeek(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const week = Math.ceil(((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** The backups to delete: the 7 most recent are kept, then the most recent of each of the 4 following weeks. */
export function expiredBackups<T extends { createdTime: string }>(files: T[]): T[] {
  const sorted = [...files].sort((a, b) => b.createdTime.localeCompare(a.createdTime));
  const weeks = new Set<string>();
  return sorted.filter((file, i) => {
    if (i < KEEP_RECENT) return false;
    const week = isoWeek(new Date(file.createdTime));
    if (weeks.has(week) || weeks.size >= KEEP_WEEKS) return true;
    weeks.add(week);
    return false;
  });
}

async function listBackups(folderId: string): Promise<Array<{ id: string; name: string; createdTime: string }>> {
  const q = `'${folderId}' in parents and name contains '${PREFIX}' and trashed = false`;
  const { files } = (await (await drive('/files', { q, fields: 'files(id,name,createdTime)', pageSize: '200' })).json()) as {
    files: Array<{ id: string; name: string; createdTime: string }>;
  };
  return files;
}

async function rotate(folderId: string): Promise<number> {
  let deleted = 0;
  // List unreadable: the new backup is in Drive all the same, and the next one will delete the old ones.
  for (const file of expiredBackups(await listBackups(folderId).catch(() => []))) {
    try {
      await drive(`/files/${encodeURIComponent(file.id)}`, {}, { method: 'DELETE' });
      deleted++;
    } catch {
      // a file Ava did not create (copied by hand): Google refuses, it is left there
    }
  }
  return deleted;
}

let running: Promise<BackupResult> | null = null;

/**
 * Makes a backup now (only one at a time). An error is kept in the state and notified, unless it is temporary and
 * another attempt follows, `retryIn` milliseconds later.
 */
export function runBackup(retryIn?: number): Promise<BackupResult> {
  // Released afterwards (.finally): an immediate error must not leave the lock taken.
  running ??= backup(retryIn).finally(() => {
    running = null;
  });
  return running;
}

/** “2026-12-02_03h00”, in Paris time. */
const stamp = (at: Date) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .format(at)
    .replace(' ', '_')
    .replace(':', 'h');

/**
 * Network cut, timeout, Google overloaded: trying again later can work. Not after a refusal (access expired, folder
 * deleted…), which needs you. fetch reports any network failure as a TypeError, with one of these two messages.
 */
function isTemporary(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { httpStatus } = error as { httpStatus?: number };
  if (httpStatus) return httpStatus === 408 || httpStatus === 429 || httpStatus >= 500;
  return error.name === 'TimeoutError' || (error instanceof TypeError && /^(fetch failed|terminated)$/.test(error.message));
}

async function backup(retryIn?: number): Promise<BackupResult> {
  const at = new Date();
  try {
    const { folder } = backupState();
    if (!folder) throw new Error(t('No backup folder: choose one in Settings.'));
    if (!googleStatus().connected) throw new Error(t('Google Drive is not connected: connect it in Tools.'));
    const data = encryptBackup(await archive());
    const name = `${PREFIX}${stamp(at)}.enc`;
    await upload(folder.id, name, data);
    const deleted = await rotate(folder.id);
    const done: BackupResult = { at: at.toISOString(), ok: true, name, size: data.length, deleted };
    return saveState({ last: done, lastOk: done }).last!;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const temporary = isTemporary(error);
    const message = temporary ? t('Google Drive is not responding ({detail}).', { detail }) : detail;
    const failed: BackupResult = { at: at.toISOString(), ok: false, error: message };
    if (retryIn !== undefined && temporary) {
      return saveState({ last: { ...failed, retryAt: new Date(Date.now() + retryIn).toISOString() } }).last!;
    }
    notify('erreur', { title: t('Ava backup failed'), body: message, url: '#/settings/data', tag: 'sauvegarde' });
    return saveState({ last: failed }).last!;
  }
}

/** The nightly backup: tries again after a temporary error, and notifies only if the last attempt fails. */
export async function nightlyBackup(delays = RETRY_DELAYS): Promise<void> {
  const start = new Date().toISOString();
  for (const delay of [...delays, undefined]) {
    // While Ava was waiting, you may have removed the folder or made the backup yourself.
    const { folder, lastOk } = backupState();
    if (!folder || (lastOk && lastOk.at >= start)) return;
    const { retryAt } = await runBackup(delay);
    if (!retryAt) return;
    await sleep(delay);
  }
}

/**
 * Restores an encrypted backup into an empty folder, and tests it: database intact, updated to the current version,
 * vault readable with this key. The folder can then be used as DATA_DIR. Never into a folder in use: the data already
 * there would be mixed with the data of the backup.
 */
export async function restoreBackup(file: Buffer, dir: string): Promise<RestoredContent> {
  if (fs.existsSync(dir) && fs.readdirSync(dir).length > 0) throw new Error(t('“{dir}” is not empty: choose a new folder.', { dir }));
  const data = decryptBackup(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tarball = path.join(dir, '.sauvegarde.tar.gz');
  fs.writeFileSync(tarball, data, { mode: 0o600 });
  try {
    await promisify(execFile)('tar', ['-xzf', tarball, '-C', dir]);
  } finally {
    fs.rmSync(tarball, { force: true });
  }
  if (!fs.existsSync(path.join(dir, 'hive.db'))) throw new Error(t('The backup contains no database.'));
  const restored = openDatabase(path.join(dir, 'hive.db'));
  try {
    const { integrity_check: integrity } = restored.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    if (integrity !== 'ok') throw new Error(t('The database in the backup is damaged: {integrity}', { integrity }));
    const secrets = restored.prepare('SELECT name, iv, tag, data FROM secrets').all() as Array<{ name: string; iv: string; tag: string; data: string }>;
    for (const secret of secrets) openSecret(secret.name, secret);
    const count = (table: string) => (restored.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    const agentsDir = path.join(dir, 'agents');
    const agents = fs.existsSync(agentsDir) ? fs.readdirSync(agentsDir).filter((id) => fs.existsSync(path.join(agentsDir, id, 'agent.json'))).length : 0;
    if (agents === 0) throw new Error(t('The backup contains no agent.'));
    return { agents, notes: count('notes'), conversations: count('conversations'), runs: count('runs'), secrets: secrets.length };
  } finally {
    restored.close();
  }
}

let checking: Promise<BackupCheck> | null = null;

/**
 * Restores the latest Drive backup into a temporary folder, tests it, then deletes everything. Nothing changes here.
 */
export function checkLastBackup(): Promise<BackupCheck> {
  checking ??= checkLast().finally(() => {
    checking = null;
  });
  return checking;
}

async function checkLast(): Promise<BackupCheck> {
  const at = new Date().toISOString();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-essai-'));
  let name: string | undefined;
  try {
    const { folder } = backupState();
    if (!folder) throw new Error(t('No backup folder: choose one in Settings.'));
    const [latest] = (await listBackups(folder.id)).sort((a, b) => b.createdTime.localeCompare(a.createdTime));
    if (!latest) throw new Error(t('No backup in the Drive folder.'));
    name = latest.name;
    const response = await drive(`/files/${encodeURIComponent(latest.id)}`, { alt: 'media' });
    const content = await restoreBackup(Buffer.from(await response.arrayBuffer()), dir);
    return saveState({ check: { at, ok: true, name, content } }).check!;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notify('erreur', { title: t('The backup cannot be restored'), body: message, url: '#/settings/data', tag: 'sauvegarde-essai' });
    return saveState({ check: { at, ok: false, name, error: message } }).check!;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

let job: Cron | undefined;
let checkJob: Cron | undefined;

/** Every night at 3:00, if a folder is chosen; and on the 1st of the month, a test restore of the latest one. */
export function startBackups(): void {
  // Ava stopped between two attempts of the night: she picks them up again.
  if (!job && backupState().last?.retryAt) void nightlyBackup();
  job ??= new Cron('0 3 * * *', { timezone: config.timezone, protect: true }, () => nightlyBackup());
  checkJob ??= new Cron('0 5 1 * *', { timezone: config.timezone, protect: true }, () => {
    if (backupState().folder) void checkLastBackup();
  });
}

export const nextBackup = (): string | null => (backupState().folder ? (job?.nextRun()?.toISOString() ?? null) : null);
