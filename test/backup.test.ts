// The backup to Google Drive, with a fake Google: no network call.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-sauvegarde-test-'));
process.env.HIVE_VAULT_KEY = crypto.randomBytes(32).toString('base64');

const { db } = await import('../src/core/db.ts');
const { loadAgents } = await import('../src/core/registry.ts');
const { createNote } = await import('../src/core/notes.ts');
const { setSecret, deleteSecret } = await import('../src/core/vault.ts');
const { backupState, clearBackupFolder, decryptBackup, encryptBackup, checkLastBackup, expiredBackups, nightlyBackup, overdueBackup, restoreBackup, runBackup, setBackupFolder } = await import('../src/core/backup.ts');

const FOLDER = 'made-up-folder-id-for-the-tests-01';
const uploads: Buffer[] = [];
const deleted: string[] = [];
/** The answers of the next upload requests, in order: an error thrown by fetch or a refusal from Google. */
const outages: Array<Error | number> = [];
let attempts = 0;
let existing: Array<{ id: string; name: string; createdTime: string }> = [];

const realFetch = globalThis.fetch;
before(async () => {
  await loadAgents();
  createNote({ scope: 'global', title: 'À garder', content: 'Une note du carnet', author: 'moi' });
  setSecret('google.client_id', 'id-test');
  setSecret('google.client_secret', 'secret-test');
  setSecret('google.refresh_token', 'refresh-test');
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? 'GET';
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'jeton', expires_in: 3600 });
    if (url.pathname === `/drive/v3/files/${FOLDER}`) {
      return Response.json({ id: FOLDER, name: 'Ava', mimeType: 'application/vnd.google-apps.folder', parents: ['parent'], capabilities: { canAddChildren: true } });
    }
    if (url.pathname === '/drive/v3/files/parent') return Response.json({ name: 'Backup' });
    if (url.pathname === '/upload/drive/v3/files' && url.searchParams.get('uploadType') === 'resumable') {
      const metadata = JSON.parse(String(init?.body)) as { name: string; parents: string[] };
      assert.deepEqual(metadata.parents, [FOLDER]);
      attempts++;
      const outage = outages.shift();
      if (outage instanceof Error) throw outage;
      if (outage) return Response.json({ error: { message: 'refus' } }, { status: outage });
      return new Response(null, { status: 200, headers: { location: 'https://www.googleapis.com/upload/session/1' } });
    }
    if (url.pathname === '/upload/session/1' && method === 'PUT') {
      uploads.push(Buffer.from(init!.body as Uint8Array));
      return Response.json({ id: 'nouveau' });
    }
    if (url.pathname === '/drive/v3/files' && method === 'GET') return Response.json({ files: existing });
    if (url.pathname.startsWith('/drive/v3/files/') && url.searchParams.get('alt') === 'media') return new Response(new Uint8Array(uploads.at(-1)!));
    if (url.pathname.startsWith('/drive/v3/files/') && method === 'DELETE') {
      deleted.push(url.pathname.split('/').pop()!);
      return new Response(null, { status: 204 });
    }
    return new Response('introuvable', { status: 404 });
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
});

test('encryption: read back with the same key; a damaged or foreign file is clearly rejected', () => {
  const data = Buffer.from('contenu de la sauvegarde');
  const file = encryptBackup(data);
  assert.ok(!file.includes(data), 'nothing readable in the file');
  assert.deepEqual(decryptBackup(file), data);
  const damaged = Buffer.from(file);
  damaged[20] = damaged[20]! ^ 1;
  assert.throws(() => decryptBackup(damaged), /Cannot decrypt/);
  assert.throws(() => decryptBackup(Buffer.from('pas une sauvegarde')), /is not an Ava backup/);
});

test('rotation: the 7 most recent, then one per week for 4 weeks', () => {
  // One backup a day for 40 days, the most recent on December 2, 2026.
  const files = Array.from({ length: 40 }, (_, i) => ({ id: `f${i}`, createdTime: new Date(Date.UTC(2026, 11, 2 - i, 2)).toISOString() }));
  const expired = new Set(expiredBackups(files).map((f) => f.id));
  const kept = files.filter((f) => !expired.has(f.id)).map((f) => f.createdTime.slice(0, 10));
  assert.equal(kept.length, 11);
  assert.deepEqual(kept.slice(0, 7), ['2026-12-02', '2026-12-01', '2026-11-30', '2026-11-29', '2026-11-28', '2026-11-27', '2026-11-26']);
  // Then the most recent of each following week (the week of November 23 to 29 is already partly covered by the 7 most
  // recent).
  assert.deepEqual(kept.slice(7), ['2026-11-25', '2026-11-22', '2026-11-15', '2026-11-08']);
});

test('backup: database, agents and notebook sent encrypted to the chosen folder, old ones deleted', async () => {
  const state = await setBackupFolder(`https://drive.google.com/drive/folders/${FOLDER}`);
  assert.deepEqual(state.folder, { id: FOLDER, name: 'Backup/Ava' });
  existing = Array.from({ length: 9 }, (_, i) => ({
    id: `ancienne${i}`,
    name: `hive-sauvegarde-2026-11-${String(20 + i).padStart(2, '0')}_03h00.enc`,
    createdTime: new Date(Date.UTC(2026, 10, 20 + i, 2)).toISOString(),
  }));

  const result = await runBackup();
  assert.equal(result.ok, true, result.error);
  assert.match(result.name!, /^hive-sauvegarde-\d{4}-\d{2}-\d{2}_\d{2}h\d{2}\.enc$/);
  assert.equal(result.size, uploads[0]!.length);
  assert.ok(deleted.length > 0 && deleted.every((id) => id.startsWith('ancienne')));
  assert.equal(result.deleted, deleted.length);

  // What was sent decrypts into an archive that contains the database (with the notebook) and the agents folder.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-restauration-'));
  fs.writeFileSync(path.join(dir, 'sauvegarde.tar.gz'), decryptBackup(uploads[0]!));
  execFileSync('tar', ['-xzf', 'sauvegarde.tar.gz'], { cwd: dir });
  assert.ok(fs.existsSync(path.join(dir, 'agents', 'hive', 'agent.json')));
  const { DatabaseSync } = await import('node:sqlite');
  const restored = new DatabaseSync(path.join(dir, 'hive.db'), { readOnly: true });
  assert.equal((restored.prepare("SELECT title FROM notes WHERE title = 'À garder'").get() as { title: string }).title, 'À garder');
  assert.ok(!fs.existsSync(path.join(dir, 'registre-mcp.db')), 'caches are not sent');
});

test('restore: the backup comes back whole in an empty folder, and the trial restore leaves nothing behind', async () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hive-restauration-')), 'data');
  const content = await restoreBackup(uploads[0]!, dir);
  assert.equal(content.notes, 1);
  assert.equal(content.secrets, 3, 'the vault can be read back with the same key');
  assert.ok(content.agents >= 1);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith('.')), []);
  await assert.rejects(restoreBackup(uploads[0]!, dir), /is not empty/);
  await assert.rejects(restoreBackup(encryptBackup(Buffer.from('pas une archive')), `${dir}-2`));

  const leftovers = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('hive-essai-')).length;
  const beforeCheck = leftovers();
  const check = await checkLastBackup();
  assert.equal(check.ok, true, check.error);
  assert.deepEqual(check.content, content);
  assert.equal(backupState().check?.ok, true);
  assert.equal(leftovers(), beforeCheck);
  existing = [];
  assert.match((await checkLastBackup()).error!, /No backup/);
});

test('without a Google connection: the failure is kept in the state, and the next backup can start again', async () => {
  deleteSecret('google.refresh_token');
  const failed = await runBackup();
  assert.equal(failed.ok, false);
  assert.match(failed.error!, /Google Drive is not connected/);
  assert.equal(backupState().last?.ok, false);
  setSecret('google.refresh_token', 'refresh-test');
  assert.equal((await runBackup()).ok, true, 'the lock is released after a failure');
});

const errorNotices = () => (db().prepare("SELECT COUNT(*) AS n FROM notifications WHERE topic = 'erreur'").get() as { n: number }).n;

test('at night, a temporary error is tried again, without a notification if an attempt succeeds', async () => {
  const notices = errorNotices();
  outages.push(new TypeError('fetch failed'), 503);
  attempts = 0;
  await nightlyBackup([1, 1, 1]);
  assert.equal(attempts, 3);
  assert.equal(backupState().last?.ok, true);
  assert.equal(errorNotices(), notices);
});

test('at night, the last attempt that fails notifies once, and the last good backup stays known', async () => {
  const notices = errorNotices();
  const good = backupState().lastOk!;
  outages.push(new TypeError('fetch failed'), new TypeError('fetch failed'), new TypeError('fetch failed'));
  attempts = 0;
  await nightlyBackup([1, 1]);
  assert.equal(attempts, 3);
  assert.deepEqual([backupState().last?.ok, backupState().last?.retryAt], [false, undefined]);
  assert.match(backupState().last!.error!, /not responding \(fetch failed\)/);
  assert.deepEqual(backupState().lastOk, good);
  assert.equal(errorNotices(), notices + 1);
});

test('no second attempt after a refusal, nor for a backup made by hand', async () => {
  outages.push(403);
  attempts = 0;
  const notices = errorNotices();
  await nightlyBackup([1, 1]);
  assert.equal(errorNotices(), notices + 1);
  // Ava does not repeat a recent notification: without this, the one from the previous test would hide this one.
  db().exec("DELETE FROM notifications");
  outages.push(new TypeError('fetch failed'));
  assert.equal((await runBackup()).retryAt, undefined);
  assert.equal(attempts, 2);
  assert.equal(errorNotices(), 1);
});

test('while waiting for the next attempt: a backup made by hand or a removed folder ends the night', async () => {
  outages.push(new TypeError('fetch failed'));
  attempts = 0;
  const night = nightlyBackup([300, 1]);
  while (!backupState().last?.retryAt) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await runBackup()).ok, true);
  await night;
  assert.equal(attempts, 2);

  outages.push(new TypeError('fetch failed'));
  attempts = 0;
  const other = nightlyBackup([300, 1]);
  while (!backupState().last?.retryAt) await new Promise((resolve) => setTimeout(resolve, 5));
  clearBackupFolder();
  await other;
  assert.equal(attempts, 1);
});

test('overdue: two days without a good backup, unless no folder is chosen or it has just been chosen', async () => {
  const day = 24 * 3600_000;
  const file = path.join(process.env.DATA_DIR!, 'sauvegarde.json');
  const at = (days: number) => new Date(Date.now() - days * day).toISOString();
  const write = (state: object) => fs.writeFileSync(file, JSON.stringify(state));
  const folder = { id: FOLDER, name: 'Ava' };
  const old = { at: at(3), ok: true };

  write({ folder: null, lastOk: old });
  assert.equal(overdueBackup(), null);
  write({ folder, last: { at: at(0), ok: false }, lastOk: old });
  assert.deepEqual(overdueBackup(), { lastOk: old.at });
  write({ folder, folderSince: at(1), lastOk: old });
  assert.equal(overdueBackup(), null);
  write({ folder, folderSince: at(3) });
  assert.deepEqual(overdueBackup(), { lastOk: null });
  // Written before Ava kept the last good backup separately.
  write({ folder, last: { at: at(1), ok: true } });
  assert.equal(overdueBackup(), null);
  write({ folder, last: old });
  assert.deepEqual(overdueBackup(), { lastOk: old.at });
});
