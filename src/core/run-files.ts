// The files of a run: what an agent produces (a letter as a PDF, a spreadsheet) or what you add at launch. They are
// short-lived and isolated:
// - a run sees its own files (table run_file_access), nothing else;
// - their content is deleted at the end of the run, except while a pending approval request concerns it: an email
//   approved later must still find its attachment. The name, size and origin remain, for the history.
// To keep a file, the agent puts it somewhere else (Ava's shared folder, Drive, an email).
import { db, now } from './db.ts';
import { t } from './language.ts';

export const MAX_RUN_FILE_BYTES = 10 * 1024 * 1024;

export interface RunFile {
  id: number;
  run_id: number;
  name: string;
  media_type: string;
  size: number;
  origin: 'produit' | 'depose';
  created_at: string;
  purged_at: string | null;
}

const COLUMNS = 'f.id, f.run_id, f.name, f.media_type, f.size, f.origin, f.created_at, f.purged_at';

/** A safe file name: no folder, no control character. */
export function checkFileName(name: string): string {
  const clean = name.trim();
  if (!clean || clean.length > 120 || /[/\\\0-\x1f]/.test(clean) || clean === '.' || clean === '..') {
    throw new Error(t('Invalid file name: “{name}” (no folder or special character, 120 characters at most).', { name }));
  }
  return clean;
}

/** Saves a file of the run. The same name in the same run replaces it. */
export function saveRunFile(runId: number, name: string, mediaType: string, data: Buffer, origin: RunFile['origin']): RunFile {
  const wanted = checkFileName(name);
  if (data.length > MAX_RUN_FILE_BYTES) throw new Error(t('File too large: {n} MB, for 10 MB at most.', { n: (data.length / 1024 / 1024).toFixed(1) }));
  const d = db();
  const own = d.prepare('SELECT id FROM run_files WHERE run_id = ? AND name = ?').get(runId, wanted) as { id: number } | undefined;
  if (own) {
    d.prepare('UPDATE run_files SET media_type = ?, size = ?, data = ?, origin = ?, created_at = ?, purged_at = NULL WHERE id = ?').run(
      mediaType,
      data.length,
      data,
      origin,
      now(),
      own.id,
    );
    return getRunFile(own.id)!;
  }
  const { lastInsertRowid } = d
    .prepare('INSERT INTO run_files (run_id, name, media_type, size, origin, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(runId, wanted, mediaType, data.length, origin, data, now());
  const id = Number(lastInsertRowid);
  d.prepare('INSERT OR IGNORE INTO run_file_access (run_id, file_id) VALUES (?, ?)').run(runId, id);
  return getRunFile(id)!;
}

export function getRunFile(id: number): RunFile | undefined {
  return db().prepare(`SELECT ${COLUMNS} FROM run_files f WHERE f.id = ?`).get(id) as unknown as RunFile | undefined;
}

/** The files produced or added by these runs. */
export function filesOfRuns(runIds: number[]): RunFile[] {
  if (runIds.length === 0) return [];
  return db()
    .prepare(`SELECT ${COLUMNS} FROM run_files f WHERE f.run_id IN (${runIds.map(() => '?').join(', ')}) ORDER BY f.id`)
    .all(...runIds) as unknown as RunFile[];
}

/** What a run can see. (Old runs that were steps of a scenario also see the files they had received.) */
export function visibleFiles(runId: number): RunFile[] {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM run_files f JOIN run_file_access a ON a.file_id = f.id WHERE a.run_id = ? ORDER BY f.id`)
    .all(runId) as unknown as RunFile[];
}

/** The content of a file visible to the run, by its name. */
export function readVisibleFile(runId: number, name: string): RunFile & { data: Buffer } {
  const row = db()
    .prepare(`SELECT ${COLUMNS}, f.data FROM run_files f JOIN run_file_access a ON a.file_id = f.id WHERE a.run_id = ? AND f.name = ?`)
    .get(runId, name.trim()) as (RunFile & { data: Uint8Array | null }) | undefined;
  if (!row) {
    const names = visibleFiles(runId).map((f) => f.name);
    throw new Error(t('Unknown file: {name}. {extra}', { name, extra: names.length ? t('Available files: {names}.', { names: names.join(', ') }) : t('No files for this run.') }));
  }
  if (!row.data) throw Object.assign(new Error(t('The file {name} has been deleted (end of the run).', { name: row.name })), { code: 'fichier_efface' });
  return { ...row, data: Buffer.from(row.data) };
}

/** The content of a file, to download it from the interface (null: deleted or unknown). */
export function runFileData(id: number): (RunFile & { data: Buffer }) | null {
  const row = db().prepare(`SELECT ${COLUMNS}, f.data FROM run_files f WHERE f.id = ?`).get(id) as (RunFile & { data: Uint8Array | null }) | undefined;
  return row?.data ? { ...row, data: Buffer.from(row.data) } : null;
}

// ---- Deletion

/** Deletes the files of a finished run, once no approval request is waiting for them any more. */
export function purgeIfSettled(runId: number): void {
  const run = db().prepare('SELECT status FROM runs WHERE id = ?').get(runId) as { status: string } | undefined;
  if (!run || run.status === 'en_cours') return;
  const { n } = db().prepare("SELECT count(*) AS n FROM approvals WHERE status = 'en_attente' AND run_id = ?").get(runId) as { n: number };
  if (n > 0) return;
  db().prepare('UPDATE run_files SET data = NULL, purged_at = ? WHERE data IS NOT NULL AND run_id = ?').run(now(), runId);
}

/**
 * At startup, then every hour: the files nothing is waiting for any more are deleted (runs interrupted by a restart).
 */
export function purgeSettledFiles(): void {
  const runs = db().prepare('SELECT DISTINCT run_id FROM run_files WHERE data IS NOT NULL').all() as Array<{ run_id: number }>;
  for (const { run_id } of runs) purgeIfSettled(run_id);
}
