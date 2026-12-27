// Scenario routes (src/core/scenarios.ts): build them, start them, follow their runs.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { scenarioQuestions } from './core/questions.ts';
import { getAgent } from './core/registry.ts';
import { definitionFrom } from './core/scenarios.ts';
import { END, MAX_STEPS, validateDefinition } from './core/scenario-graph.ts';
import {
  cancelScenarioRun,
  createScenario,
  deleteScenario,
  getScenario,
  getScenarioRun,
  lastScenarioRun,
  listScenarioRuns,
  listScenarios,
  RESUMABLE,
  resumePlan,
  resumeScenarioRun,
  runningScenarioRun,
  scenarioRunCost,
  startScenario,
  stepRuns,
  updateScenario,
  waitingFor,
  type Scenario,
  type ScenarioInput,
  type ScenarioRun,
} from './core/scenarios.ts';
import { WatchBody } from './core/watch.ts';
import { checkScenarioWatch, getScenarioWatchState, validateScenarioWatch } from './core/scenario-watch.ts';
import { nextScenarioRunOf, previewSchedule, refreshSchedules } from './core/scheduler.ts';
import { t } from './core/language.ts';

const Id = z.object({ id: z.coerce.number().int() });

const StepId = z.string().regex(/^[\w-]{1,32}$/);
const ScenarioBody = z.object({
  name: z.string().trim().min(1).max(80),
  goal: z.string().trim().min(1).max(8000),
  steps: z
    .array(
      z.object({
        id: StepId.optional(),
        kind: z.enum(['agent', 'demander']).optional(),
        agent: z.string(),
        task: z.string().max(8000),
        forEach: z.boolean().optional(),
        waitApprovals: z.boolean().optional(),
        mailValidation: z.enum(['avec_accord', 'direct']).optional(),
        position: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
      }),
    )
    .min(1, 'Add at least one step.')
    .max(MAX_STEPS),
  links: z
    .array(
      z.object({
        from: StepId,
        to: z.union([StepId, z.literal(END)]),
        when: z.enum(['termine', 'erreur', 'toujours', 'choix']),
        choice: z.string().trim().max(60).optional(),
        max: z.number().int().min(1).max(10).optional(),
      }),
    )
    .max(60)
    .optional(),
  maxCost: z.number().positive().max(100).nullable().default(null),
  enabled: z.boolean().default(false),
  schedule: z.string().trim().nullable().default(null),
  watch: WatchBody.extend({ agent: z.string() }).nullable().default(null),
});

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** Refuses a malformed scenario (unknown agent, link to nothing, loop back without a limit…) or an invalid schedule. */
function check(input: ScenarioInput): ScenarioInput {
  let error: string | null;
  try {
    error = validateDefinition(definitionFrom(input), (agent) => !!getAgent(agent)?.def);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  if (error) throw httpError(400, error);
  if (input.schedule) {
    const preview = previewSchedule(input.schedule);
    if ('error' in preview) throw httpError(400, t('Invalid schedule: {error}', { error: preview.error }));
  }
  if (input.watch) validateScenarioWatch(input.watch);
  return input;
}

/** A run in a list: without its detailed state (results, lists, trace), read only on its own page. */
const brief = (run: ScenarioRun | undefined) => {
  if (!run) return null;
  const { state: _state, extra: _extra, ...rest } = run;
  return rest;
};

const summary = (scenario: Scenario) => ({
  ...scenario,
  runningRunId: runningScenarioRun(scenario.id),
  lastRun: brief(lastScenarioRun(scenario.id)),
  nextRun: nextScenarioRunOf(scenario.id),
});

function found(id: number): Scenario {
  const scenario = getScenario(id);
  if (!scenario) throw httpError(404, t('Scenario #{id} not found', { id }));
  return scenario;
}

export async function registerScenariosApi(app: FastifyInstance): Promise<void> {
  app.get('/api/scenarios', async () => listScenarios().map(summary));

  app.post('/api/scenarios', async (req) => {
    const scenario = createScenario(check(ScenarioBody.parse(req.body)));
    refreshSchedules();
    return summary(scenario);
  });

  app.get('/api/scenarios/:id', async (req) => {
    const scenario = found(Id.parse(req.params).id);
    return { ...summary(scenario), runs: listScenarioRuns(scenario.id).map(brief), watchState: getScenarioWatchState(scenario.id) };
  });

  app.put('/api/scenarios/:id', async (req) => {
    const { id } = Id.parse(req.params);
    found(id);
    const scenario = updateScenario(id, check(ScenarioBody.parse(req.body)));
    refreshSchedules();
    return summary(scenario);
  });

  app.delete('/api/scenarios/:id', async (req) => {
    const { id } = Id.parse(req.params);
    found(id);
    try {
      deleteScenario(id);
    } catch (error) {
      throw httpError(409, error instanceof Error ? error.message : String(error));
    }
    refreshSchedules();
    return { ok: true };
  });

  // “Check now”: the same check as at a due time.
  app.post('/api/scenarios/:id/watch/check', async (req) => checkScenarioWatch(found(Id.parse(req.params).id).id));

  app.post('/api/scenarios/:id/runs', async (req) => {
    const { id } = Id.parse(req.params);
    found(id);
    const { dryRun } = z.object({ dryRun: z.boolean().default(false) }).parse(req.body ?? {});
    try {
      return { scenarioRunId: startScenario(id, { trigger: 'manuel', dryRun }).scenarioRunId };
    } catch (error) {
      throw httpError(409, error instanceof Error ? error.message : String(error));
    }
  });

  // A scenario run: the steps as they were at launch, and the run of each one (with what is waiting for you there).
  app.get('/api/scenario-runs/:id', async (req) => {
    const { id } = Id.parse(req.params);
    const run = getScenarioRun(id);
    if (!run) throw httpError(404, t('Scenario run #{id} not found', { id }));
    const runs = stepRuns(id);
    const waiting = waitingFor(runs.map((r) => r.id));
    return {
      run,
      // Steps and the tasks they handed over: what the cap counts.
      cost: scenarioRunCost(id),
      stepRuns: runs.map((r) => ({ ...r, waiting: waiting.get(r.id) ?? { approvals: 0, questions: 0 } })),
      // The questions of the “Ask me” steps: they can be answered from the run's page.
      questions: scenarioQuestions(id),
      // Failed, stopped or interrupted: what a resume would do (or why it is impossible).
      resume: RESUMABLE.includes(run.status) ? resumePlan(run) : null,
    };
  });

  app.post('/api/scenario-runs/:id/cancel', async (req) => ({ cancelled: cancelScenarioRun(Id.parse(req.params).id) }));

  app.post('/api/scenario-runs/:id/resume', async (req) => {
    const { id } = Id.parse(req.params);
    if (!getScenarioRun(id)) throw httpError(404, t('Scenario run #{id} not found', { id }));
    try {
      return { scenarioRunId: resumeScenarioRun(id).scenarioRunId };
    } catch (error) {
      throw httpError(409, error instanceof Error ? error.message : String(error));
    }
  });
}
