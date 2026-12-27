// The scheduled agents that stop, and start again. Two reasons to stop: a connection they need is cut (checked by Ava
// herself before each due time and every hour, without a model), or several failures in a row. You are notified once per
// connection, whatever the number of agents. When the connection comes back, each agent does the missed work, once.
// Only automatic starts are concerned: you can always run a paused agent by hand.
import { budgetStatus } from './budget.ts';
import { checkConnection, connectionName, forgetChecks, neededConnections } from './connections.ts';
import { db, now, parseJson } from './db.ts';
import { notify } from './push.ts';
import { getAgent, getReadyAgent, listAgents, type ReadyAgent } from './registry.ts';
import { isAgentRunning, startRun } from './runner.ts';
import type { Run } from './runs.ts';
import { getSettings } from './settings.ts';
import { stateFor } from './state.ts';
import { resolveAgentTools } from './toolsources.ts';
import { checkWatch, restoreWatch } from './watch.ts';
import { locale, t, tn } from './language.ts';

/** After this many failures in a row, the agent stops: something needs fixing. */
export const MAX_FAILURES = 3;
/** A service that does not answer often comes back on its own: you are only notified after this long. */
const PATIENCE_MS = 30 * 60_000;
/** After a temporary error of the model (overloaded, too many requests), the next try waits at least this long. */
const RETRY_MS = 5 * 60_000;

interface Outage {
  connection: string;
  message: string;
  /** 1: access refused, only you can restore it. 0: no answer for now. */
  lost: number;
  since: string;
  notified: number;
}

interface Pause {
  agent_id: string;
  /** Null: several failures in a row. */
  connection: string | null;
  run_id: number | null;
  since: string;
  missed: number;
  ignored: number;
  not_before: string | null;
}

const outageOf = (connection: string) => db().prepare('SELECT * FROM outages WHERE connection = ?').get(connection) as unknown as Outage | undefined;
const listOutages = () => db().prepare('SELECT * FROM outages ORDER BY since').all() as unknown as Outage[];
const rowOf = (agentId: string) => db().prepare('SELECT * FROM agent_pauses WHERE agent_id = ?').get(agentId) as unknown as Pause | undefined;
const listPauses = () => db().prepare('SELECT * FROM agent_pauses ORDER BY since').all() as unknown as Pause[];
const lift = (agentId: string) => void db().prepare('DELETE FROM agent_pauses WHERE agent_id = ?').run(agentId);
const countMissed = (agentId: string) => void db().prepare('UPDATE agent_pauses SET missed = missed + 1 WHERE agent_id = ?').run(agentId);

/** The agent stops, or stops for another reason: what it missed so far is kept. */
function pause(agentId: string, reason: { connection: string | null; runId?: number; notBefore?: string }): void {
  db()
    .prepare(
      `INSERT INTO agent_pauses (agent_id, connection, run_id, since, not_before) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (agent_id) DO UPDATE SET connection = excluded.connection, run_id = coalesce(excluded.run_id, run_id),
         not_before = excluded.not_before, ignored = 0`,
    )
    .run(agentId, reason.connection, reason.runId ?? null, now(), reason.notBefore ?? null);
}

const scheduled = (agent: ReadyAgent): boolean => {
  const { enabled, schedule } = getSettings(agent);
  return enabled && !!schedule;
};
const scheduledAgents = () => listAgents().filter((agent): agent is ReadyAgent => !!agent.def && scheduled(agent as ReadyAgent));
const nameOf = (agentId: string) => getAgent(agentId)?.def?.name ?? agentId;

/** Checks a connection and keeps what was found. True: it is cut. */
async function isCut(connection: string): Promise<boolean> {
  const fault = await checkConnection(connection);
  if (!fault) {
    db().prepare('DELETE FROM outages WHERE connection = ?').run(connection);
    return false;
  }
  db()
    .prepare(
      `INSERT INTO outages (connection, message, lost, since) VALUES (?, ?, ?, ?)
       ON CONFLICT (connection) DO UPDATE SET message = excluded.message, lost = excluded.lost`,
    )
    .run(connection, fault.message, fault.lost ? 1 : 0, now());
  return true;
}

/** The connection that keeps this agent from working, or null. */
async function blockedBy(agent: ReadyAgent): Promise<string | null> {
  const groups = await Promise.all(
    neededConnections(agent).map(async (group) => ((await Promise.all(group.map(isCut))).every(Boolean) ? group[0]! : null)),
  );
  // Several at once: first the one only you can repair.
  const cut = groups.filter((connection) => connection !== null);
  return cut.find((connection) => outageOf(connection)?.lost) ?? cut[0] ?? null;
}

/** A due time: can the agent start? Otherwise it is paused, and this due time will be made up for. */
export async function canStart(agent: ReadyAgent): Promise<boolean> {
  const before = rowOf(agent.id);
  if (before && !before.connection) {
    countMissed(agent.id);
    return false;
  }
  const connection = await blockedBy(agent);
  if (!connection && !(before?.not_before && before.not_before > now())) {
    lift(agent.id);
    return true;
  }
  if (connection && before?.ignored && before.connection === connection) return true;
  if (connection && before?.connection !== connection) pause(agent.id, { connection });
  countMissed(agent.id);
  // The other agents that need this connection stop now, and the notification names them all.
  await reviewAgents();
  return false;
}

/** Starts the agent as its schedule does: with its usual task, or by looking for something new. */
export function launch(agent: ReadyAgent, notice?: string): void {
  if (getSettings(agent).watch) {
    void checkWatch(agent.id).catch((error) =>
      console.error(t('[watch] {agentId}: {message}', { agentId: agent.id, message: error instanceof Error ? error.message : String(error) })),
    );
  } else startRun(agent.id, { trigger: 'planifie', notice });
}

/** What was missed is done once, whatever the number of due times. */
function catchUp(agent: ReadyAgent, { missed, since }: Pause): void {
  if (!missed || isAgentRunning(agent.id) || budgetStatus(agent).over) return;
  launch(
    agent,
    t('You are catching up: this task was not done since {since} ({times}), because you were paused. Do it once, now, and cover the whole period.', {
      since: new Date(since).toLocaleString(locale(), { dateStyle: 'long', timeStyle: 'short' }),
      times: tn(missed, '{n} missed due time', '{n} missed due times'),
    }),
  );
}

let reviewing: Promise<void> | undefined;

/**
 * Looks at every scheduled agent: pauses those whose connection is cut, restarts those whose connection is back, and
 * notifies you. fresh: something has just changed (an account reconnected, a key replaced), so the last checks no
 * longer count.
 */
export async function reviewAgents({ fresh = false } = {}): Promise<void> {
  if (fresh) {
    await reviewing;
    forgetChecks();
  }
  reviewing ??= review().finally(() => (reviewing = undefined));
  return reviewing;
}

async function review(): Promise<void> {
  dropPauses();
  const agents = scheduledAgents();
  for (const agent of agents) {
    const before = rowOf(agent.id);
    const connection = await blockedBy(agent);
    // It may have changed during the check: a run that failed, your decision to resume it.
    const current = rowOf(agent.id);
    if (JSON.stringify(current) !== JSON.stringify(before) || (current && !current.connection)) continue;
    if (connection) {
      if (current?.connection !== connection) pause(agent.id, { connection });
    } else if (current && !(current.not_before && current.not_before > now())) {
      lift(agent.id);
      catchUp(agent, current);
    }
  }
  // An outage that concerns nobody any more (server removed, tool taken away).
  const needed = new Set(agents.flatMap((agent) => neededConnections(agent).flat()));
  for (const { connection } of listOutages()) if (!needed.has(connection)) db().prepare('DELETE FROM outages WHERE connection = ?').run(connection);
  announce();
}

/** One notification per connection that is cut, with the agents waiting for it. */
function announce(): void {
  for (const outage of listOutages()) {
    if (outage.notified || (!outage.lost && Date.now() - Date.parse(outage.since) < PATIENCE_MS)) continue;
    const agents = listPauses().filter((p) => p.connection === outage.connection && !p.ignored).map((p) => nameOf(p.agent_id));
    // It does not answer, but nobody is waiting for it: another account does the work.
    if (!outage.lost && agents.length === 0) continue;
    db().prepare('UPDATE outages SET notified = 1 WHERE connection = ?').run(outage.connection);
    const name = connectionName(outage.connection);
    const waiting = agents.length ? t('Paused in the meantime: {agents}.', { agents: agents.join(', ') }) : '';
    const then = outage.lost
      ? agents.length ? t('Once it is reconnected, Ava catches up on what was missed.') : t('Reconnect it in Tools.')
      : t('Ava keeps checking, and will catch up on what was missed.');
    notify('erreur', {
      title: outage.lost ? t('{name} needs reconnecting', { name }) : t('{name} is not responding', { name }),
      body: [`${outage.message}.`, waiting, then].filter(Boolean).join(' '),
      url: '#/today',
      tag: `connexion-${outage.connection}`,
      ...(outage.lost ? { actions: [{ title: t('Reconnect'), url: reconnectUrl(outage.connection) }] } : {}),
    });
  }
}

/** The page that opens the sign-in of this connection directly. */
export const reconnectUrl = (connection: string): string => `#/reconnect/${encodeURIComponent(connection)}`;

/** Something that agents depend on has just changed: an account, a key, a server, their tools. */
export function connectionsChanged(): void {
  void reviewAgents({ fresh: true }).catch((error) => console.error('[pauses]', error));
}

/** Every ten minutes: only if something is cut or waiting. */
export async function reviewIfNeeded(): Promise<void> {
  if (listOutages().length > 0 || listPauses().some((p) => p.connection)) await reviewAgents({ fresh: true });
}

// ---- Failures

/** Did this run do anything besides reading? Doing it again could then send or write the same thing twice. */
function hasActed(run: Run): boolean {
  const agent = getAgent(run.agent_id) as ReadyAgent;
  // A tool that has disappeared since: unknown, so it counts as an action.
  const readOnly = new Set(resolveAgentTools(agent).filter((tool) => tool.access === 'lecture').map((tool) => tool.name));
  readOnly.add('tache_non_faite');
  const calls = db()
    .prepare(
      `SELECT type, title, json_extract(data, '$.isError') AS failed FROM run_events
       WHERE run_id = ? AND type IN ('resultat_outil', 'validation', 'sous_execution')`,
    )
    .all(run.id) as Array<{ type: string; title: string; failed: number | null }>;
  return calls.some((call) => call.type !== 'resultat_outil' || (!call.failed && !readOnly.has(call.title)));
}

function failuresInARow(agentId: string): number {
  const rows = db()
    .prepare(
      `SELECT status FROM runs WHERE agent_id = ? AND id > ? AND dry_run = 0 AND trigger IN ('planifie', 'nouveaute')
       AND status IN ('termine', 'erreur') ORDER BY id DESC LIMIT ?`,
    )
    .all(agentId, stateFor(agentId).get<number>('pause_apres') ?? 0, MAX_FAILURES) as Array<{ status: string }>;
  const success = rows.findIndex((row) => row.status === 'termine');
  return success < 0 ? rows.length : success;
}

/**
 * A run started by the schedule, or by something new, has failed. If a connection is the cause, or the model was only
 * overloaded, it is done again later; after several failures in a row, the agent stops. False: you still have to be
 * told about this failure.
 */
export async function afterFailure(run: Run): Promise<boolean> {
  const agent = getAgent(run.agent_id);
  if (!agent?.def || !scheduled(agent as ReadyAgent) || run.dry_run) return false;
  const ready = agent as ReadyAgent;
  const again = !hasActed(run);
  // What was new is looked at again at the next check.
  if (again) restoreWatch(run.agent_id, run.id);

  forgetChecks();
  const connection = await blockedBy(ready);
  if (connection) {
    const before = rowOf(run.agent_id);
    if (before?.ignored && before.connection === connection) return false;
    pause(run.agent_id, { connection, runId: run.id });
    if (again) countMissed(run.agent_id);
    await reviewAgents();
    return again;
  }

  const failures = failuresInARow(run.agent_id);
  if (failures >= MAX_FAILURES) {
    pause(run.agent_id, { connection: null, runId: run.id });
    notify('erreur', {
      title: t('{name} is paused', { name: nameOf(run.agent_id) }),
      body: t('{n} failures in a row. Last one: {error}', { n: failures, error: (run.error ?? t('Unknown error')).replace(/\s+/g, ' ').slice(0, 160) }),
      url: `#/agents/${run.agent_id}`,
      tag: `pause-${run.agent_id}`,
      actions: [{ title: t('See what happened'), url: `#/runs/${run.id}` }],
    });
    return true;
  }

  const end = db().prepare("SELECT data FROM run_events WHERE run_id = ? AND type = 'erreur' ORDER BY id DESC LIMIT 1").get(run.id) as { data: string } | undefined;
  if (!again || !parseJson<{ temporary?: boolean }>(end?.data)?.temporary) return false;
  pause(run.agent_id, { connection: neededConnections(ready)[0]![0]!, runId: run.id, notBefore: new Date(Date.now() + RETRY_MS).toISOString() });
  countMissed(run.agent_id);
  return true;
}

// ---- What you decide

/** Forgets the pause, and the failures so far: the count starts again. */
export function forgetPause(agentId: string): void {
  lift(agentId);
  const last = db().prepare('SELECT max(id) AS id FROM runs WHERE agent_id = ?').get(agentId) as { id: number | null };
  stateFor(agentId).set('pause_apres', last.id ?? 0);
}

/** The agents that no longer follow a schedule: their pause has no purpose left. */
export function dropPauses(): void {
  const agents = new Set(scheduledAgents().map((agent) => agent.id));
  for (const { agent_id } of listPauses()) if (!agents.has(agent_id)) forgetPause(agent_id);
}

/**
 * “Resume”: the agent runs now, then follows its schedule. If a connection is still cut, it works without it until it is
 * back.
 */
export function resumeAgent(agentId: string): void {
  const agent = getReadyAgent(agentId);
  const current = rowOf(agentId);
  if (!current) throw Object.assign(new Error(t('This agent is not paused.')), { statusCode: 409 });
  forgetPause(agentId);
  if (current.connection) {
    pause(agentId, { connection: current.connection });
    db().prepare('UPDATE agent_pauses SET ignored = 1 WHERE agent_id = ?').run(agentId);
  }
  // After failures, you want to see whether it works now, even if no due time went by.
  catchUp(agent, { ...current, missed: current.connection ? current.missed : Math.max(1, current.missed) });
}

// ---- What the interface shows

export interface PauseView {
  /** Null: several failures in a row. */
  connection: string | null;
  /** The reason, in a few words. */
  reason: string;
  since: string;
  missed: number;
  runId: number | null;
}

export function pauseOf(agentId: string): PauseView | null {
  const row = rowOf(agentId);
  if (!row || row.ignored) return null;
  const outage = row.connection ? outageOf(row.connection) : undefined;
  const reason = !row.connection
    ? t('{n} failures in a row', { n: MAX_FAILURES })
    : outage
      ? `${connectionName(row.connection)} · ${outage.message}`
      : t('{name} was overloaded, a new try is coming', { name: connectionName(row.connection) });
  return { connection: row.connection, reason, since: row.since, missed: row.missed, runId: row.run_id };
}

/** The connections that are cut: the interface shows them with a button to reconnect. */
export function outagesView() {
  return listOutages().map(({ connection, message, lost, since }) => ({
    connection,
    name: connectionName(connection),
    message,
    lost: !!lost,
    since,
    agents: listPauses().filter((p) => p.connection === connection && !p.ignored).map((p) => ({ id: p.agent_id, name: nameOf(p.agent_id), missed: p.missed })),
  }));
}
