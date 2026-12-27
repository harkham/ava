// Access to the runs (runs table).
import { costUsd, type Usage } from './cost.ts';
import { db, now } from './db.ts';
import type { Trigger } from './types.ts';

export type RunStatus = 'en_cours' | 'termine' | 'erreur' | 'annule' | 'interrompu';

export interface Run {
  id: number;
  agent_id: string;
  trigger: Trigger;
  task: string;
  dry_run: number;
  status: RunStatus;
  result: string | null;
  error: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number;
  started_at: string;
  ended_at: string | null;
  /** The chat message this run comes from. */
  conversation_id: number | null;
  /** The run that handed this task over (from one agent to another). */
  parent_run_id: number | null;
  /** The scenario run it is a step of, and the id of that step. */
  scenario_run_id: number | null;
  scenario_step: string | null;
  /** For each: the item being processed (0, 1, 2…). */
  scenario_item: number | null;
}

export function insertRun(input: {
  agentId: string;
  trigger: Trigger;
  task: string;
  dryRun: boolean;
  conversationId?: number;
  parentRunId?: number;
  scenario?: { runId: number; step: string; item?: number };
}): number {
  const { lastInsertRowid } = db()
    .prepare(
      `INSERT INTO runs (agent_id, trigger, task, dry_run, status, started_at, conversation_id, parent_run_id, scenario_run_id, scenario_step,
         scenario_item)
       VALUES (?, ?, ?, ?, 'en_cours', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.agentId,
      input.trigger,
      input.task,
      input.dryRun ? 1 : 0,
      now(),
      input.conversationId ?? null,
      input.parentRunId ?? null,
      input.scenario?.runId ?? null,
      input.scenario?.step ?? null,
      input.scenario?.item ?? null,
    );
  return Number(lastInsertRowid);
}

/** The messages of a conversation: one run per message sent, in order. */
export function conversationRuns(conversationId: number): Run[] {
  return db().prepare('SELECT * FROM runs WHERE conversation_id = ? ORDER BY id').all(conversationId) as unknown as Run[];
}

/** The tasks a run handed over to other agents. */
export function childRuns(parentRunId: number): Run[] {
  return db().prepare('SELECT * FROM runs WHERE parent_run_id = ? ORDER BY id').all(parentRunId) as unknown as Run[];
}

export function markTrialStarted(id: number) {
  db().prepare("UPDATE runs SET started_at = ? WHERE id = ? AND status = 'en_cours'").run(now(), id);
}

export function finishRun(id: number, status: RunStatus, result: string | null, error: string | null): void {
  db().prepare('UPDATE runs SET status = ?, result = ?, error = ?, ended_at = ? WHERE id = ?').run(status, result, error, now(), id);
}

export function addUsage(id: number, model: string, usage: Usage): void {
  db()
    .prepare(
      `UPDATE runs SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, cache_read_tokens = cache_read_tokens + ?,
         cache_write_tokens = cache_write_tokens + ?, cost_usd = cost_usd + ? WHERE id = ?`,
    )
    .run(
      usage.input_tokens,
      usage.output_tokens,
      usage.cache_read_input_tokens ?? 0,
      usage.cache_creation_input_tokens ?? 0,
      costUsd(model, usage),
      id,
    );
}

export function getRun(id: number): Run | undefined {
  return db().prepare('SELECT * FROM runs WHERE id = ?').get(id) as unknown as Run | undefined;
}

export function listRuns(options: { agentId?: string; limit?: number } = {}): Run[] {
  const limit = Math.min(options.limit ?? 50, 500);
  if (options.agentId) {
    return db().prepare('SELECT * FROM runs WHERE agent_id = ? ORDER BY id DESC LIMIT ?').all(options.agentId, limit) as unknown as Run[];
  }
  return db().prepare('SELECT * FROM runs ORDER BY id DESC LIMIT ?').all(limit) as unknown as Run[];
}

export function lastRun(agentId: string): Run | undefined {
  return db().prepare('SELECT * FROM runs WHERE agent_id = ? ORDER BY id DESC LIMIT 1').get(agentId) as unknown as Run | undefined;
}

/** At startup: a run still marked “Running” was interrupted by a restart. */
export function markInterruptedRuns(): void {
  db().prepare("UPDATE runs SET status = 'interrompu', ended_at = ? WHERE status = 'en_cours'").run(now());
}

/** The 1st of the month at midnight (server time): the start of the month's accounts. */
export function monthStart(): string {
  const today = new Date();
  return new Date(today.getFullYear(), today.getMonth(), 1).toISOString();
}

/** What each agent has cost since the start of the month (a task handed over counts for the agent that did it). */
export function monthCosts(): Map<string, { cost: number; runs: number }> {
  const rows = db()
    .prepare('SELECT agent_id, coalesce(sum(cost_usd), 0) AS cost, count(*) AS runs FROM runs WHERE started_at >= ? GROUP BY agent_id')
    .all(monthStart()) as Array<{ agent_id: string; cost: number; runs: number }>;
  return new Map(rows.map((r) => [r.agent_id, { cost: r.cost, runs: r.runs }]));
}

export function agentMonthCost(agentId: string): number {
  return (
    db().prepare('SELECT coalesce(sum(cost_usd), 0) AS cost FROM runs WHERE agent_id = ? AND started_at >= ?').get(agentId, monthStart()) as { cost: number }
  ).cost;
}

export function stats(): { runsToday: number; errorsToday: number; costMonth: number } {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const month = new Date(monthStart());
  const day = db()
    .prepare("SELECT count(*) AS runs, sum(status = 'erreur') AS errors FROM runs WHERE started_at >= ?")
    .get(today.toISOString()) as { runs: number; errors: number | null };
  const cost = db().prepare('SELECT coalesce(sum(cost_usd), 0) AS cost FROM runs WHERE started_at >= ?').get(month.toISOString()) as {
    cost: number;
  };
  return { runsToday: day.runs, errorsToday: day.errors ?? 0, costMonth: cost.cost };
}

/** Filter in the database before splitting into pages, including for an agent that has been deleted. */
export function historyPage(filters: { agent?: string; status?: string; trigger?: string; today?: boolean; before?: number }) {
  const terms: string[] = [];
  const values: (string | number)[] = [];
  for (const [column, value] of [['agent_id', filters.agent], ['status', filters.status], ['trigger', filters.trigger]] as const) {
    if (value) {
      terms.push(column + ' = ?');
      values.push(value);
    }
  }
  if (filters.today) {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    terms.push('started_at >= ?');
    values.push(start.toISOString());
  }
  if (filters.before) {
    terms.push('id < ?');
    values.push(filters.before);
  }
  const where = terms.length ? 'WHERE ' + terms.join(' AND ') : '';
  const rows = db().prepare(`SELECT * FROM runs ${where} ORDER BY id DESC LIMIT 51`).all(...values) as unknown as Run[];
  const agents = db().prepare('SELECT DISTINCT agent_id FROM runs ORDER BY agent_id').all().map(row => row.agent_id);
  return { runs: rows.slice(0, 50), more: rows.length > 50, agents };
}

/** A local summary, without passing the reports to a model. */
export function sinceVisit(since: string) {
  const at = now();
  const runs = db().prepare(`SELECT id, agent_id, status, ended_at, substr(coalesce(error, result, task), 1, 180) AS preview
    FROM runs WHERE ended_at > ? AND ended_at <= ? AND dry_run = 0 AND trigger != 'chat'
    AND parent_run_id IS NULL AND scenario_run_id IS NULL ORDER BY ended_at DESC, id DESC LIMIT 30`).all(since, at);
  const scenarios = db().prepare(`SELECT id, name, status, ended_at FROM scenario_runs
    WHERE ended_at > ? AND ended_at <= ? AND dry_run = 0 ORDER BY ended_at DESC LIMIT 20`).all(since, at);
  const pending = db().prepare(`SELECT id, agent_id, tool, substr(summary, 1, 150) AS summary FROM approvals WHERE status='en_attente' ORDER BY id DESC LIMIT 20`).all();
  return { at, runs, scenarios, pending };
}
