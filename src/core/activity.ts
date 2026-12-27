// Ava's activity, as the interface shows it: what is running, the past of a period, the costs day by day.
import { db } from './db.ts';
import { getAgent } from './registry.ts';
import type { RunStatus } from './runs.ts';
import type { Trigger } from './types.ts';
import { t } from './language.ts';

const nameOf = (id: string) => getAgent(id)?.def?.name ?? id;

export interface LiveRun {
  id: number;
  agentId: string;
  agentName: string;
  /** Started by another run in progress (task handed over). */
  parentId: number | null;
  scenario: { runId: number; name: string } | null;
  conversationId: number | null;
  task: string;
  trigger: Trigger;
  startedAt: string;
  /** What it is doing right now, in a few words. */
  doing: string;
}

/** The runs in progress, each with its last action (never its content). */
export function liveRuns(): LiveRun[] {
  const rows = db()
    .prepare(
      `SELECT r.id, r.agent_id, r.parent_run_id, r.scenario_run_id, r.conversation_id, r.task, r.trigger, r.started_at, s.name AS scenario,
         (SELECT type || '|' || title FROM run_events e WHERE e.run_id = r.id ORDER BY e.id DESC LIMIT 1) AS last
       FROM runs r LEFT JOIN scenario_runs s ON s.id = r.scenario_run_id WHERE r.status = 'en_cours' ORDER BY r.id`,
    )
    .all() as Array<Record<string, unknown>>;
  const ids = new Set(rows.map((r) => r.id));
  return rows.map((r) => ({
    id: r.id as number,
    agentId: r.agent_id as string,
    agentName: nameOf(r.agent_id as string),
    parentId: ids.has(r.parent_run_id) ? (r.parent_run_id as number) : null,
    scenario: r.scenario_run_id ? { runId: r.scenario_run_id as number, name: (r.scenario as string) ?? t('Scenario') } : null,
    conversationId: r.conversation_id as number | null,
    task: (r.task as string).slice(0, 160),
    trigger: r.trigger as Trigger,
    startedAt: r.started_at as string,
    doing: doing(r.last as string | null),
  }));
}

function doing(last: string | null): string {
  const [type, ...rest] = (last ?? '').split('|');
  const title = rest.join('|');
  if (type === 'requete_claude') return t('Thinking');
  if (type === 'appel_outil') return title.startsWith('agent_') ? t('Waiting for another agent') : t('Using {title}', { title });
  if (type === 'sous_execution') return t('Waiting for another agent');
  if (type === 'question') return t('Waiting for your answer');
  if (type === 'validation') return t('Asked for your approval');
  return t('Working');
}

export interface PastRun {
  id: number;
  agentId: string;
  agentName: string;
  status: RunStatus;
  startedAt: string;
}

/** The runs of a period, for the calendar: without chat messages or tasks handed over. */
export function runsBetween(from: Date, to: Date): PastRun[] {
  const rows = db()
    .prepare(
      `SELECT id, agent_id, status, started_at FROM runs
       WHERE started_at >= ? AND started_at < ? AND conversation_id IS NULL AND parent_run_id IS NULL ORDER BY id DESC LIMIT 3000`,
    )
    .all(from.toISOString(), to.toISOString()) as Array<{ id: number; agent_id: string; status: RunStatus; started_at: string }>;
  return rows.reverse().map((r) => ({ id: r.id, agentId: r.agent_id, agentName: nameOf(r.agent_id), status: r.status, startedAt: r.started_at }));
}

export interface Series {
  days: Array<{ day: string; cost: number; runs: number; errors: number }>;
  agents: Array<{ id: string; name: string; cost: number; runs: number; errors: number; seconds: number }>;
}

/** Costs and runs day by day (Paris time), and each agent's totals over the period. */
export function costSeries(count: number, timezone: string): Series {
  const dayOf = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  // Starting from noon: a clock change neither skips nor repeats a day.
  const noon = new Date(`${dayOf.format(new Date())}T12:00:00Z`).getTime();
  const days = new Map(
    Array.from({ length: count }, (_, i) => new Date(noon - (count - 1 - i) * 86_400_000).toISOString().slice(0, 10)).map((day) => [day, { day, cost: 0, runs: 0, errors: 0 }]),
  );
  const agents = new Map<string, Series['agents'][number] & { ended: number }>();
  const rows = db()
    .prepare('SELECT agent_id, status, cost_usd, started_at, ended_at FROM runs WHERE started_at >= ?')
    .all(new Date(noon - (count + 1) * 86_400_000).toISOString()) as Array<{
    agent_id: string;
    status: RunStatus;
    cost_usd: number;
    started_at: string;
    ended_at: string | null;
  }>;
  for (const row of rows) {
    const day = days.get(dayOf.format(new Date(row.started_at)));
    if (!day) continue;
    const agent = agents.get(row.agent_id) ?? { id: row.agent_id, name: nameOf(row.agent_id), cost: 0, runs: 0, errors: 0, seconds: 0, ended: 0 };
    agents.set(row.agent_id, agent);
    for (const total of [day, agent]) {
      total.cost += row.cost_usd;
      total.runs++;
      if (row.status === 'erreur') total.errors++;
    }
    if (row.ended_at) {
      agent.seconds += (Date.parse(row.ended_at) - Date.parse(row.started_at)) / 1000;
      agent.ended++;
    }
  }
  return {
    days: [...days.values()],
    agents: [...agents.values()].map(({ ended, ...a }) => ({ ...a, seconds: ended ? a.seconds / ended : 0 })).sort((a, b) => b.cost - a.cost),
  };
}
