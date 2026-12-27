// Scheduling: one cron job per enabled agent that has a schedule expression, and per scheduled scenario. Recomputed at
// startup and at every change of settings or scenario.
import { Cron } from 'croner';
import { config } from '../config.ts';
import { budgetReached, budgetStatus } from './budget.ts';
import { getReadyAgent, listAgents, type ReadyAgent } from './registry.ts';
import { isAgentRunning, startRun } from './runner.ts';
import { checkScenarioWatch } from './scenario-watch.ts';
import { getScenario, isScenarioRunning, listScenarios, startScenario } from './scenarios.ts';
import { getSettings } from './settings.ts';
import { checkWatch } from './watch.ts';
import { t } from './language.ts';

const jobs = new Map<string, Cron>();
const scenarioJobs = new Map<number, Cron>();

/** Stops everything (an active schedule would keep a test, or a script, from finishing). */
export function stopSchedules(): void {
  for (const job of [...jobs.values(), ...scenarioJobs.values()]) job.stop();
  jobs.clear();
  scenarioJobs.clear();
}

export function refreshSchedules(): void {
  stopSchedules();
  for (const scenario of listScenarios()) {
    if (!scenario.enabled || !scenario.schedule) continue;
    try {
      scenarioJobs.set(scenario.id, new Cron(scenario.schedule, { timezone: config.timezone, protect: true }, () => onScenarioSchedule(scenario.id)));
    } catch (error) {
      console.error(t('[schedule] scenario #{id}: {message}', { id: scenario.id, message: error instanceof Error ? error.message : String(error) }));
    }
  }
  for (const agent of listAgents()) {
    if (!agent.def) continue;
    const settings = getSettings(agent as ReadyAgent);
    if (!settings.enabled || !settings.schedule) continue;
    try {
      const job = new Cron(settings.schedule, { timezone: config.timezone, protect: true }, () => onSchedule(agent.id));
      jobs.set(agent.id, job);
    } catch (error) {
      console.error(`[planification] ${agent.id} : ${error instanceof Error ? error.message : error}`);
    }
  }
}

/**
 * A due time of the schedule: nothing if the agent is already working (no two scheduled runs at the same time) or has
 * reached its spending cap (one notification per month); otherwise, the “only when there is something new” check, or
 * the launch.
 */
export function onSchedule(agentId: string): void {
  if (isAgentRunning(agentId)) return;
  try {
    const agent = getReadyAgent(agentId);
    const budget = budgetStatus(agent);
    if (budget.over) {
      budgetReached(agent, budget);
      return;
    }
    // Only when there is something new: Ava calls the watched tool, and starts the agent only if the result has
    // changed.
    if (getSettings(agent).watch) void checkWatch(agentId).catch((error) => console.error(t('[watch] {agentId}: {message}', { agentId, message: error instanceof Error ? error.message : String(error) })));
    else startRun(agentId, { trigger: 'planifie' });
  } catch (error) {
    console.error(`[planification] ${agentId} : ${error instanceof Error ? error.message : error}`);
  }
}

export function nextRunOf(agentId: string): string | null {
  return jobs.get(agentId)?.nextRun()?.toISOString() ?? null;
}

/**
 * A due time of a scenario: nothing if it is still running (no two at once). What then keeps it from moving forward
 * (agent busy, cap, agent deleted) ends up in its run, with a notification.
 */
export function onScenarioSchedule(scenarioId: number): void {
  if (isScenarioRunning(scenarioId)) return;
  try {
    // Only when there is something new: the due time becomes a check, without Claude.
    if (getScenario(scenarioId)?.watch) {
      void checkScenarioWatch(scenarioId).catch((error) => console.error(t('[watch] scenario #{scenarioId}: {message}', { scenarioId, message: error instanceof Error ? error.message : String(error) })));
    } else startScenario(scenarioId, { trigger: 'planifie' });
  } catch (error) {
    console.error(t('[schedule] scenario #{scenarioId}: {message}', { scenarioId, message: error instanceof Error ? error.message : String(error) }));
  }
}

export function nextScenarioRunOf(scenarioId: number): string | null {
  return scenarioJobs.get(scenarioId)?.nextRun()?.toISOString() ?? null;
}

/** The due times of an agent or a scenario up to a date (for the calendar). */
export function upcomingRuns(until: Date): Array<{ kind: 'agent' | 'scenario'; id: string; at: string[] }> {
  const dates = (job: Cron) => {
    const at: string[] = [];
    // A schedule that runs every minute must not fill the response.
    for (let next = job.nextRun(); next && next <= until && at.length < 3000; next = job.nextRun(next)) at.push(next.toISOString());
    return at;
  };
  return [
    ...[...jobs].map(([id, job]) => ({ kind: 'agent' as const, id, at: dates(job) })),
    ...[...scenarioJobs].map(([id, job]) => ({ kind: 'scenario' as const, id: String(id), at: dates(job) })),
  ];
}

/** The next dates of a cron expression, or the error if it is invalid. */
export function previewSchedule(expression: string, count = 3): { next: string[] } | { error: string } {
  try {
    const job = new Cron(expression, { timezone: config.timezone, paused: true });
    const next = job.nextRuns(count).map((d) => d.toISOString());
    job.stop();
    return { next };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
