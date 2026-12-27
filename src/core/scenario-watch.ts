// Start a scenario only when there is something new (an email, a file, an activity…): at each due time, Ava herself
// calls an agent's read-only tool, without Claude, and compares with the last time (src/core/watch.ts, as for an
// agent). The reference only moves forward once the scenario has started: nothing is lost if it was already running.
import { db, now, parseJson } from './db.ts';
import { getReadyAgent } from './registry.ts';
import type { ClaudeCall } from './runner.ts';
import { getScenario, isScenarioRunning, startScenario, type ScenarioWatch } from './scenarios.ts';
import { changes, callWatched, validateWatch, watchBrief, type WatchState } from './watch.ts';
import { t } from './language.ts';

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export function validateScenarioWatch(watch: ScenarioWatch): void {
  let agent;
  try {
    agent = getReadyAgent(watch.agent);
  } catch (error) {
    throw httpError(400, error instanceof Error ? error.message : String(error));
  }
  validateWatch(agent, watch);
}

export function getScenarioWatchState(id: number): WatchState | null {
  const row = db().prepare('SELECT watch_state FROM scenarios WHERE id = ?').get(id) as { watch_state: string | null } | undefined;
  return parseJson<WatchState>(row?.watch_state) ?? null;
}

const checking = new Set<number>();

export async function checkScenarioWatch(id: number, options: { claudeCall?: ClaudeCall } = {}): Promise<WatchState> {
  const scenario = getScenario(id);
  if (!scenario?.watch) throw httpError(400, t('This scenario does not watch any tool.'));
  if (checking.has(id)) throw httpError(409, t('A check is already in progress.'));
  checking.add(id);
  const { watch } = scenario;
  const previous = getScenarioWatchState(id);
  const checkedAt = now();
  let state: WatchState;
  try {
    const { reference, changed, result } = changes(watch, await callWatched(getReadyAgent(watch.agent), watch), previous);
    // Changed or deleted during the call: this result no longer applies to it.
    if (JSON.stringify(getScenario(id)?.watch) !== JSON.stringify(watch)) throw httpError(409, t('The scenario changed during the check.'));
    if (!previous?.seen) state = { ...reference, checkedAt, outcome: 'reference' };
    else if (!changed) state = { ...reference, checkedAt, outcome: 'rien' };
    else if (isScenarioRunning(id)) state = { seen: previous.seen, keys: previous.keys, checkedAt, outcome: 'occupe' };
    else {
      const { scenarioRunId } = startScenario(id, { trigger: 'nouveaute', extra: watchBrief(watch.tool, result), claudeCall: options.claudeCall });
      state = { ...reference, checkedAt, outcome: 'lance', runId: scenarioRunId };
    }
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 409) throw error;
    state = { seen: previous?.seen ?? null, keys: previous?.keys, checkedAt, outcome: 'erreur', message: error instanceof Error ? error.message : String(error) };
  } finally {
    checking.delete(id);
  }
  if (JSON.stringify(getScenario(id)?.watch) !== JSON.stringify(watch)) throw httpError(409, t('The scenario changed during the check.'));
  db().prepare('UPDATE scenarios SET watch_state = ? WHERE id = ?').run(JSON.stringify(state), id);
  return state;
}
