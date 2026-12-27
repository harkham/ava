// The files of a run: what an agent produces (a letter as a PDF, a spreadsheet) or what you add at launch. They are
// short-lived and isolated:
// - a run sees its own files and, in a scenario, those of the upstream steps linked to it (set when it starts, table
//   run_file_access); nothing else;
// - their content is deleted at the end (of the run, or of the scenario), except while a pending approval request
//   concerns one of these runs: an email approved later must still find its attachment. A failed, stopped or
//   interrupted scenario keeps them for 24 hours, so that it can be resumed without redoing the step that produced
//   them; an hourly task deletes them afterwards. The name, size and origin remain, for the history.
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

/** “lettre.pdf” → “lettre (2).pdf”. */
function numbered(name: string, n: number): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}

/**
 * Saves a file of the run. The same name in the same run replaces it; in a scenario, a name already taken by another
 * step gets a number (two “lettre.pdf” letters do not overwrite each other). Returns the name used.
 */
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
  const scenario = (d.prepare('SELECT scenario_run_id FROM runs WHERE id = ?').get(runId) as { scenario_run_id: number | null } | undefined)?.scenario_run_id;
  const rows = (
    scenario
      ? d.prepare('SELECT f.name FROM run_files f JOIN runs r ON r.id = f.run_id WHERE r.scenario_run_id = ?').all(scenario)
      : d.prepare('SELECT name FROM run_files WHERE run_id = ?').all(runId)
  ) as Array<{ name: string }>;
  const taken = new Set(rows.map((r) => r.name));
  let final = wanted;
  for (let n = 2; taken.has(final); n++) final = numbered(wanted, n);
  const { lastInsertRowid } = d
    .prepare('INSERT INTO run_files (run_id, name, media_type, size, origin, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(runId, final, mediaType, data.length, origin, data, now());
  const id = Number(lastInsertRowid);
  d.prepare('INSERT OR IGNORE INTO run_file_access (run_id, file_id) VALUES (?, ?)').run(runId, id);
  return getRunFile(id)!;
}

export function getRunFile(id: number): RunFile | undefined {
  return db().prepare(`SELECT ${COLUMNS} FROM run_files f WHERE f.id = ?`).get(id) as unknown as RunFile | undefined;
}

/** Gives a run access to files (those of the upstream steps, when it starts). */
export function grantRunFiles(runId: number, fileIds: number[]): void {
  const insert = db().prepare('INSERT OR IGNORE INTO run_file_access (run_id, file_id) VALUES (?, ?)');
  for (const id of fileIds) insert.run(runId, id);
}

/** The files produced or added by these runs (not those they received). */
export function filesOfRuns(runIds: number[]): RunFile[] {
  if (runIds.length === 0) return [];
  return db()
    .prepare(`SELECT ${COLUMNS} FROM run_files f WHERE f.run_id IN (${runIds.map(() => '?').join(', ')}) ORDER BY f.id`)
    .all(...runIds) as unknown as RunFile[];
}

/** The files produced or added during a scenario, with the step of each one. */
export function filesOfScenarioRun(scenarioRunId: number): Array<RunFile & { step: string | null }> {
  return db()
    .prepare(`SELECT ${COLUMNS}, r.scenario_step AS step FROM run_files f JOIN runs r ON r.id = f.run_id WHERE r.scenario_run_id = ? ORDER BY f.id`)
    .all(scenarioRunId) as unknown as Array<RunFile & { step: string | null }>;
}

/** What a run can see: its own files and those it received. */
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

const pendingApprovals = (runIds: number[]) =>
  runIds.length === 0
    ? 0
    : (
        db()
          .prepare(`SELECT count(*) AS n FROM approvals WHERE status = 'en_attente' AND run_id IN (${runIds.map(() => '?').join(', ')})`)
          .get(...runIds) as { n: number }
      ).n;

function purge(runIds: number[]): void {
  if (runIds.length === 0) return;
  db()
    .prepare(`UPDATE run_files SET data = NULL, purged_at = ? WHERE data IS NOT NULL AND run_id IN (${runIds.map(() => '?').join(', ')})`)
    .run(now(), ...runIds);
}

/**
 * Deletes the files of a finished run, or of its whole scenario if it is part of one, when nothing is waiting for them
 * any more: run (or scenario) finished, and no pending approval request within its scope.
 */
export function purgeIfSettled(runId: number): void {
  const run = db().prepare('SELECT id, status, scenario_run_id FROM runs WHERE id = ?').get(runId) as
    | { id: number; status: string; scenario_run_id: number | null }
    | undefined;
  if (!run) return;
  if (run.scenario_run_id !== null) return purgeScenarioIfSettled(run.scenario_run_id);
  if (run.status === 'en_cours') return;
  if (pendingApprovals([run.id]) > 0) return;
  purge([run.id]);
}

/** How long a scenario that can be resumed keeps its files after its end (the tests shorten it). */
let KEEP_FOR_RESUME_MS = 24 * 3600_000;
export function setKeepForResume(ms: number): void {
  KEEP_FOR_RESUME_MS = ms;
}
/** Until when a scenario that finished this way keeps its files (null: deleted as soon as it ends). */
export function filesKeptUntil(status: string, endedAt: string | null): string | null {
  if (!['erreur', 'annule', 'interrompu'].includes(status) || !endedAt) return null;
  return new Date(Date.parse(endedAt) + KEEP_FOR_RESUME_MS).toISOString();
}

export function purgeScenarioIfSettled(scenarioRunId: number): void {
  const scenario = db().prepare('SELECT status, ended_at FROM scenario_runs WHERE id = ?').get(scenarioRunId) as
    | { status: string; ended_at: string | null }
    | undefined;
  if (!scenario || scenario.status === 'en_cours') return;
  // Failed, stopped or interrupted: kept long enough to resume it (the letter of a successful step is still useful to
  // the next ones).
  const until = filesKeptUntil(scenario.status, scenario.ended_at);
  if (until && Date.now() < Date.parse(until)) return;
  const runIds = (db().prepare('SELECT id FROM runs WHERE scenario_run_id = ?').all(scenarioRunId) as Array<{ id: number }>).map((r) => r.id);
  if (pendingApprovals(runIds) > 0) return;
  purge(runIds);
}

/**
 * At startup, then every hour: the files nothing is waiting for any more are deleted (runs interrupted by a restart,
 * failed scenarios whose 24 hours for resuming have passed).
 */
export function purgeSettledFiles(): void {
  const runs = db().prepare('SELECT DISTINCT run_id FROM run_files WHERE data IS NOT NULL').all() as Array<{ run_id: number }>;
  for (const { run_id } of runs) purgeIfSettled(run_id);
}
