// Settings that can be changed from the interface. As long as an agent has never been set up, its default values (the
// harness's defaults, and the task in agent.json) apply; after that the database is authoritative.
import { db, now, parseJson } from './db.ts';
import { canSearchWeb } from './llm.ts';
import { generalModel, webModel } from './providers.ts';
import type { ReadyAgent } from './registry.ts';
import { searchesWeb } from './toolsources.ts';
import type { AgentSettings, Effort, WatchConfig } from './types.ts';

interface Row {
  enabled: number;
  schedule: string | null;
  model: string | null;
  effort: string | null;
  task: string | null;
  watch: string | null;
  monthly_budget: number | null;
  guarded: number;
  check_corrections: number;
}

/** The general model, unless it cannot search the web and this agent has to: it then stays on the last one that could. */
function followedModel(agent: ReadyAgent): string {
  const general = generalModel();
  return canSearchWeb(general) || !searchesWeb(agent) ? general : (webModel() ?? general);
}

export function getSettings(agent: ReadyAgent): AgentSettings {
  const d = agent.def.defaults;
  const row = db().prepare('SELECT * FROM agent_settings WHERE agent_id = ?').get(agent.id) as Row | undefined;
  if (!row) return { enabled: false, schedule: d.schedule ?? null, model: followedModel(agent), ownModel: null, effort: d.effort, task: d.task, watch: null, monthlyBudget: null, guarded: d.guarded ?? false, checkCorrections: true };
  return {
    enabled: row.enabled === 1,
    schedule: row.schedule,
    model: row.model ?? followedModel(agent),
    ownModel: row.model,
    effort: (row.effort as Effort | null) ?? d.effort,
    task: row.task ?? d.task,
    watch: parseJson<WatchConfig>(row.watch) ?? null,
    monthlyBudget: row.monthly_budget,
    guarded: row.guarded === 1,
    checkCorrections: row.check_corrections === 1,
  };
}

export function saveSettings(agent: ReadyAgent, patch: Partial<Omit<AgentSettings, 'model'>>): AgentSettings {
  const previous = getSettings(agent);
  const next = { ...previous, ...patch };
  const watch = next.watch ? JSON.stringify(next.watch) : null;
  db()
    .prepare(
      `INSERT INTO agent_settings (agent_id, enabled, schedule, model, effort, task, watch, monthly_budget, guarded, check_corrections, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (agent_id) DO UPDATE SET enabled = excluded.enabled, schedule = excluded.schedule, model = excluded.model,
         effort = excluded.effort, task = excluded.task, watch = excluded.watch, monthly_budget = excluded.monthly_budget,
         guarded = excluded.guarded, check_corrections = excluded.check_corrections,
         updated_at = excluded.updated_at`,
    )
    .run(
      agent.id,
      next.enabled ? 1 : 0,
      next.schedule || null,
      next.ownModel,
      next.effort,
      next.task,
      watch,
      next.monthlyBudget ?? null,
      next.guarded ? 1 : 0,
      next.checkCorrections ? 1 : 0,
      now(),
    );
  // Another tool or other parameters: the old reference no longer holds, the next check takes a new one.
  if (watch !== (previous.watch ? JSON.stringify(previous.watch) : null)) {
    db().prepare('UPDATE agent_settings SET watch_state = NULL WHERE agent_id = ?').run(agent.id);
  }
  return getSettings(agent);
}
