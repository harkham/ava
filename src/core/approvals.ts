// “Approvals” queue: calls to tools marked access: 'validation' wait here for your decision.
import { db, now, parseJson } from './db.ts';

export interface Approval {
  id: number;
  run_id: number | null;
  agent_id: string;
  tool: string;
  input: unknown;
  summary: string | null;
  status: 'en_attente' | 'acceptee' | 'refusee' | 'echec';
  result: string | null;
  created_at: string;
  decided_at: string | null;
}

type Row = Omit<Approval, 'input'> & { input: string };
const fromRow = (row: Row): Approval => ({ ...row, input: parseJson(row.input) });

/**
 * Thrown by a tool you have just accepted, before it did anything, when it cannot run right now (a call while another one
 * is in progress): the request keeps waiting for you, instead of being lost as a failure.
 */
export class StillWaiting extends Error {
  readonly statusCode = 409;
}

export function createApproval(input: {
  runId: number | null;
  agentId: string;
  tool: string;
  input: unknown;
  summary?: string | null;
}): Approval {
  const { lastInsertRowid } = db()
    .prepare('INSERT INTO approvals (run_id, agent_id, tool, input, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(input.runId, input.agentId, input.tool, JSON.stringify(input.input), input.summary ?? null, now());
  return getApproval(Number(lastInsertRowid))!;
}

export function getApproval(id: number): Approval | undefined {
  const row = db().prepare('SELECT * FROM approvals WHERE id = ?').get(id) as Row | undefined;
  return row && fromRow(row);
}

export function listApprovals(status?: Approval['status']): Approval[] {
  const rows = status
    ? db().prepare('SELECT * FROM approvals WHERE status = ? ORDER BY id DESC LIMIT 200').all(status)
    : db().prepare('SELECT * FROM approvals ORDER BY id DESC LIMIT 200').all();
  return (rows as Row[]).map(fromRow);
}

/** The requests of these runs (a chat message and the tasks it handed over), in order. */
export function approvalsOfRuns(runIds: number[]): Approval[] {
  if (runIds.length === 0) return [];
  const rows = db()
    .prepare(`SELECT * FROM approvals WHERE run_id IN (${runIds.map(() => '?').join(', ')}) ORDER BY id`)
    .all(...runIds);
  return (rows as Row[]).map(fromRow);
}

/** Where a request comes from: the run you started (or the schedule…). */
export interface ApprovalOrigin {
  runId: number;
  agentId: string;
}

/**
 * The origin of each request that still has its run. A task handed over belongs to the run that handed it over: the
 * requests of one job are decided together.
 */
export function originsOf(approvals: Approval[]): Map<number, ApprovalOrigin> {
  const runIds = [...new Set(approvals.flatMap((a) => a.run_id ?? []))];
  if (runIds.length === 0) return new Map();
  const rows = db()
    .prepare(
      `WITH RECURSIVE up(start, id, parent, agent) AS (
         SELECT id, id, parent_run_id, agent_id FROM runs WHERE id IN (${runIds.map(() => '?').join(', ')})
         UNION ALL SELECT up.start, r.id, r.parent_run_id, r.agent_id FROM runs r JOIN up ON r.id = up.parent
       )
       SELECT start, id, agent FROM up WHERE parent IS NULL`,
    )
    .all(...runIds) as Array<{ start: number; id: number; agent: string }>;
  const byRun = new Map(rows.map((r) => [r.start, { runId: r.id, agentId: r.agent }]));
  return new Map(approvals.flatMap((a) => (a.run_id !== null && byRun.has(a.run_id) ? [[a.id, byRun.get(a.run_id)!] as const] : [])));
}

export function countPendingApprovals(): number {
  return (db().prepare("SELECT count(*) AS n FROM approvals WHERE status = 'en_attente'").get() as { n: number }).n;
}

export function decideApproval(id: number, status: 'acceptee' | 'refusee' | 'echec', result: string | null): Approval {
  db().prepare('UPDATE approvals SET status = ?, result = ?, decided_at = ? WHERE id = ?').run(status, result, now(), id);
  return getApproval(id)!;
}

/** Why a request that was leaving by itself is waiting for you after all: shown with it until you decide. */
export function keepWaiting(id: number, reason: string): void {
  db().prepare("UPDATE approvals SET result = ? WHERE id = ? AND status = 'en_attente'").run(reason, id);
}

/** The result of an accepted action that goes on after it (a call, which ends later): replaces the first one. */
export function setApprovalResult(id: number, result: string): void {
  db().prepare("UPDATE approvals SET result = ? WHERE id = ? AND status = 'acceptee'").run(result, id);
}
