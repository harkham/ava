// What changed between two reports from the same agent, line by line, without Claude (so at no cost).
import { db } from './db.ts';
import { getRun, type Run } from './runs.ts';

export interface DiffLine {
  kind: 'commun' | 'ajout' | 'retrait';
  text: string;
}

/** Beyond this, the comparison would take too much memory (the table has one cell per pair of lines). */
const MAX_CELLS = 4_000_000;

const linesOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim());
// Formatting (bullets, bold, spaces) is not something new.
const same = (line: string) => line.replace(/[*_`]/g, '').replace(/^\s*(?:[-+•]|\d+[.)])\s+/, '').replace(/\s+/g, ' ').trim().toLowerCase();

/** The longest common subsequence of lines; the rest is added or removed. null: too long. */
export function diffLines(before: string, after: string): DiffLine[] | null {
  const a = linesOf(before);
  const b = linesOf(after);
  const ka = a.map(same);
  const kb = b.map(same);
  if ((a.length + 1) * (b.length + 1) > MAX_CELLS) return null;
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] = ka[i] === kb[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && ka[i] === kb[j]) {
      out.push({ kind: 'commun', text: b[j]! });
      i++;
      j++;
    } else if (i < a.length && (j >= b.length || table[(i + 1) * width + j]! >= table[i * width + j + 1]!)) out.push({ kind: 'retrait', text: a[i++]! });
    else out.push({ kind: 'ajout', text: b[j++]! });
  }
  return out;
}

/** The previous report: same agent, same task (and same step, in a scenario), successful and for real. */
export function previousReport(run: Run): Run | undefined {
  return db()
    .prepare(
      `SELECT r.* FROM runs r LEFT JOIN scenario_runs s ON s.id = r.scenario_run_id
       WHERE r.agent_id = ? AND r.task = ? AND r.id < ? AND r.status = 'termine' AND r.dry_run = 0 AND r.conversation_id IS NULL
         AND r.result IS NOT NULL AND trim(r.result) != '' AND r.scenario_step IS ? AND r.scenario_item IS ?
         AND s.scenario_id IS (SELECT scenario_id FROM scenario_runs WHERE id = ?)
       ORDER BY r.id DESC LIMIT 1`,
    )
    .get(run.agent_id, run.task, run.id, run.scenario_step, run.scenario_item, run.scenario_run_id) as unknown as Run | undefined;
}

export interface Comparison {
  previous: { id: number; startedAt: string };
  added: number;
  removed: number;
  lines: DiffLine[] | null;
}

export function compareRun(runId: number): Comparison | null {
  const run = getRun(runId);
  if (!run?.result || run.status !== 'termine') return null;
  const previous = previousReport(run);
  if (!previous) return null;
  const lines = diffLines(previous.result!, run.result);
  return {
    previous: { id: previous.id, startedAt: previous.started_at },
    added: lines?.filter((l) => l.kind === 'ajout').length ?? 0,
    removed: lines?.filter((l) => l.kind === 'retrait').length ?? 0,
    lines,
  };
}
