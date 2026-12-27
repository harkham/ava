// Resuming a scenario run that failed, was stopped or was interrupted: the successful steps keep their result (nothing
// is run or paid for again), the failed step and what follows it start again; its files are kept for 24 hours for this.
// With a fake Claude: no network calls.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-scenarios-reprise-'));
globalThis.fetch = (async () => {
  throw new Error('aucun appel réseau dans ce test');
}) as typeof fetch;

const { default: Fastify } = await import('fastify');
const { ZodError } = await import('zod');
const { loadAgents, createAgent } = await import('../src/core/registry.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { db, now } = await import('../src/core/db.ts');
const { getApproval } = await import('../src/core/approvals.ts');
const { cancelScenarioRun, createScenario, getScenarioRun, resumePlan, resumeScenarioRun, startScenario, stepRuns } = await import('../src/core/scenarios.ts');
const { filesOfScenarioRun, purgeSettledFiles, setKeepForResume } = await import('../src/core/run-files.ts');
const { setQuestionTimeout } = await import('../src/core/questions.ts');
const { setPushSender } = await import('../src/core/push.ts');
const { registerScenariosApi } = await import('../src/api-scenarios.ts');
type Link = import('../src/core/scenario-graph.ts').ScenarioLink;
type Step = import('../src/core/scenario-graph.ts').ScenarioStep;

const message = (stop: BetaMessage['stop_reason'], content: unknown[]) =>
  ({
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason: stop,
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  }) as unknown as BetaMessage;
const reply = (text: string) => message('end_turn', [{ type: 'text', text }]);
/** Tools one after the other (one per round), then the final answer. */
const tools = (params: ClaudeParams, calls: Array<[string, unknown]>, text: string) => {
  const turn = (params.messages.length - 1) / 2;
  const next = calls[turn];
  return next ? message('tool_use', [{ type: 'tool_use', id: `t${turn}`, name: next[0], input: next[1] }]) : reply(text);
};
const firstText = (params: ClaudeParams) => {
  const content = params.messages[0]!.content ?? '';
  return typeof content === 'string' ? content : content.map((b) => ('text' in b ? b.text : '')).join('');
};
const lastToolResult = (params: ClaudeParams) => JSON.stringify(params.messages.at(-1)!.content);
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i++) await tick();
};

/** A scenario from short steps: [id, agent, instructions] (agent “?”: an “Ask me” step). */
const scenario = (steps: Array<[string, string, string, Partial<Step>?]>, links: Link[]) =>
  createScenario({
    name: 'Candidatures',
    goal: 'Le but.',
    steps: steps.map(([id, agent, task, more]) => (agent === '?' ? { id, kind: 'demander' as const, agent: '', task, ...more } : { id, agent, task, ...more })),
    links,
    maxCost: null,
    enabled: false,
    schedule: null,
  });
const link = (from: string, to: string, when: Link['when'] = 'termine', more: Partial<Link> = {}): Link => ({ from, to, when, ...more });
const byStep = (scenarioRunId: number) => stepRuns(scenarioRunId).map((r) => [r.scenario_step, r.status]);

/** A fake Claude that counts its launches by instruction (the first word of the step's task). */
function counted(answer: (step: string, params: ClaudeParams) => BetaMessage | Promise<BetaMessage>) {
  const calls: Record<string, number> = {};
  const claude = async (params: ClaudeParams) => {
    const step = firstText(params).split(/\s/)[0]!;
    if (params.messages.length === 1) calls[step] = (calls[step] ?? 0) + 1;
    return answer(step, params);
  };
  return { calls, claude };
}

const FILE_TOOLS = ['fichiers_disponibles', 'fichier_lire', 'fichier_ecrire'].map((name) => ({ key: `pack:fichiers-travail:${name}`, access: 'lecture' as const }));

before(async () => {
  await loadAgents();
  for (const id of ['offres', 'lettre', 'relecture', 'alerte', 'envoi']) {
    await createAgent({ id, name: id.charAt(0).toUpperCase() + id.slice(1), description: `${id}.`, harness: 'modele', instructions: 'x' });
    setAgentToolSettings(id, FILE_TOOLS);
  }
  setPushSender(async () => {});
});

test('resuming: the successful step keeps its result without being run again, the failed step and what follows start again', async () => {
  const s = scenario(
    [
      ['a', 'offres', 'Cherche'],
      ['b', 'lettre', 'Écris'],
      ['c', 'envoi', 'Envoie'],
    ],
    [link('a', 'b'), link('b', 'c')],
  );
  let broken = true;
  let brief = '';
  const { calls, claude } = counted((step, params) => {
    if (step === 'Cherche') return reply('Trois offres chez Acme.');
    if (step === 'Écris') {
      if (broken) throw new Error('Service de rédaction en panne');
      brief = firstText(params);
      return reply('Lettre écrite.');
    }
    return reply('Envoyée.');
  });
  const first = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(first.status, 'erreur');
  assert.deepEqual(calls, { Cherche: 1, Écris: 1 });

  const plan = resumePlan(first);
  assert.deepEqual([plan.refusal, plan.redo, plan.kept, plan.pendingApprovals], [null, ['b'], ['a'], 0]);

  broken = false;
  const { scenarioRunId, done } = resumeScenarioRun(first.id, { claudeCall: claude });
  assert.equal(scenarioRunId, first.id, 'the same run continues');
  assert.throws(() => resumeScenarioRun(first.id), /is running/, 'two resumes in quick succession: the second is refused');
  const run = await done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(run.error, null);
  assert.deepEqual(calls, { Cherche: 1, Écris: 2, Envoie: 1 }, 'Offres is not run again');
  assert.match(brief, /Trois offres chez Acme\./, 'the step done again receives the kept result');
  assert.deepEqual(byStep(run.id), [
    ['a', 'termine'],
    ['b', 'erreur'],
    ['b', 'termine'],
    ['c', 'termine'],
  ]);
  assert.ok(run.state!.trace.some((t) => t.text === 'Resuming: step 2 (Lettre) runs again; step 1 (Offres) keeps its result.'));
  // Finished: nothing left to resume.
  assert.throws(() => resumeScenarioRun(run.id), /Only a failed, stopped or interrupted run can be resumed/);
});

test('a failure caught by its “if it fails” path and a successful parallel branch are not done again', async () => {
  const s = scenario(
    [
      ['a', 'offres', 'Cherche'],
      ['b', 'lettre', 'Écris'],
      ['r', 'alerte', 'Préviens'],
      ['p', 'relecture', 'Relis'],
      ['c', 'envoi', 'Envoie'],
    ],
    [link('a', 'b'), link('a', 'r', 'erreur'), link('b', 'c'), link('r', 'c'), link('p', 'c')],
  );
  let broken = true;
  const { calls, claude } = counted((step) => {
    if (step === 'Cherche') throw new Error('Site des offres en panne');
    if (step === 'Envoie' && broken) throw new Error('Messagerie en panne');
    return reply(`${step} : fait.`);
  });
  const first = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(first.status, 'erreur');
  const plan = resumePlan(first);
  assert.deepEqual([plan.redo, plan.kept], [['c'], ['a', 'r', 'p']]);

  broken = false;
  const run = await resumeScenarioRun(first.id, { claudeCall: claude }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.deepEqual(calls, { Cherche: 1, Préviens: 1, Relis: 1, Envoie: 2 });
  assert.equal(run.state!.steps.b!.status, 'ignoree', 'the branch not taken stays skipped');
});

test('the files of a failed scenario are kept for 24 hours for resuming, then deleted', async () => {
  const s = scenario(
    [
      ['a', 'lettre', 'Écris'],
      ['b', 'envoi', 'Envoie'],
    ],
    [link('a', 'b')],
  );
  let broken = true;
  let read = '';
  const { calls, claude } = counted((step, params) => {
    if (step === 'Écris') return tools(params, [['fichier_ecrire', { nom: 'lettre.md', contenu: 'Madame, Monsieur, voici ma candidature.' }]], 'Écrite.');
    if (broken) throw new Error('Messagerie en panne');
    if (params.messages.length > 1) read = lastToolResult(params);
    return tools(params, [['fichier_lire', { nom: 'lettre.md' }]], 'Envoyée.');
  });
  const first = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(first.status, 'erreur');
  assert.deepEqual(
    filesOfScenarioRun(first.id).map((f) => [f.name, f.purged_at]),
    [['lettre.md', null]],
    'kept: the step that wrote it will not be done again',
  );
  const keptUntil = resumePlan(first).filesUntil!;
  assert.ok(Math.abs(Date.parse(keptUntil) - Date.parse(first.ended_at!) - 24 * 3600_000) < 1000, 'kept for 24 hours after the end');

  broken = false;
  const run = await resumeScenarioRun(first.id, { claudeCall: claude }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.deepEqual(calls, { Écris: 1, Envoie: 2 });
  assert.match(read, /Madame, Monsieur, voici ma candidature\./, 'the kept letter reaches the resumed step');
  assert.ok(filesOfScenarioRun(run.id)[0]!.purged_at, 'finished: deleted at once, as before');

  // Another failed run, never resumed: the hourly task deletes its files once the time has passed.
  broken = true;
  const failed = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(filesOfScenarioRun(failed.id)[0]!.purged_at, null);
  purgeSettledFiles();
  assert.equal(filesOfScenarioRun(failed.id)[0]!.purged_at, null, 'still within the 24 hours');
  setKeepForResume(0);
  try {
    purgeSettledFiles();
  } finally {
    setKeepForResume(24 * 3600_000);
  }
  assert.ok(filesOfScenarioRun(failed.id)[0]!.purged_at);
  // With its files deleted, the step that wrote them can no longer serve what follows: resuming is refused.
  assert.match(resumePlan(getScenarioRun(failed.id)!).refusal!, /The files of step 1 \(Lettre\) have been deleted: run the whole scenario again\./);
  assert.throws(() => resumeScenarioRun(failed.id), /have been deleted/);
});

test('stopped along the way, it can be resumed too; the pending actions of the step that starts again are rejected', async () => {
  const s = scenario(
    [
      ['a', 'offres', 'Cherche'],
      ['b', 'lettre', 'Écris'],
    ],
    [link('a', 'b')],
  );
  let hang = true;
  const { calls, claude } = counted((step) => {
    if (step === 'Écris' && hang) return new Promise<BetaMessage>(() => {});
    return reply(`${step} : fait.`);
  });
  const signalled = async (params: ClaudeParams, signal: AbortSignal) =>
    Promise.race([claude(params), new Promise<BetaMessage>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('arrêté'))))]);
  const { scenarioRunId, done } = startScenario(s.id, { trigger: 'manuel', claudeCall: signalled });
  await until(() => stepRuns(scenarioRunId).length === 2);
  // A “with your approval” action requested by the current step, still pending (made-up data).
  const writing = stepRuns(scenarioRunId)[1]!.id;
  const { lastInsertRowid } = db()
    .prepare("INSERT INTO approvals (run_id, agent_id, tool, input, summary, created_at) VALUES (?, 'lettre', 'mail_envoyer', '{}', ?, ?)")
    .run(writing, 'Envoyer « Candidature » à recrutement@exemple.fr', now());
  cancelScenarioRun(scenarioRunId);
  const first = await done;
  assert.equal(first.status, 'annule');

  const plan = resumePlan(first);
  assert.deepEqual([plan.redo, plan.kept, plan.pendingApprovals], [['b'], ['a'], 1]);
  hang = false;
  const run = await resumeScenarioRun(first.id, { claudeCall: signalled }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.deepEqual(calls, { Cherche: 1, Écris: 2 });
  assert.equal(getApproval(Number(lastInsertRowid))!.status, 'refusee', 'the step done again will ask again if needed: not two sends');
  assert.ok(run.state!.trace.some((t) => t.text === '1 pending action rejected: its step runs again.'));
});

test('interrupted by a restart: the step that was running starts again', async () => {
  const s = scenario(
    [
      ['a', 'offres', 'Cherche'],
      ['b', 'lettre', 'Écris'],
    ],
    [link('a', 'b')],
  );
  let broken = true;
  const { calls, claude } = counted((step) => {
    if (step === 'Écris' && broken) throw new Error('En panne');
    return reply('Fait.');
  });
  const first = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  // What a restart leaves behind: the run “interrupted”, the step still “running” in its saved state.
  const state = { ...first.state!, steps: { ...first.state!.steps, b: { ...first.state!.steps.b!, status: 'en_cours' as const, message: null } } };
  db().prepare("UPDATE scenario_runs SET status = 'interrompu', error = 'Coupée par un redémarrage du serveur', state = ? WHERE id = ?").run(JSON.stringify(state), first.id);

  const cut = getScenarioRun(first.id)!;
  assert.deepEqual([resumePlan(cut).redo, resumePlan(cut).kept], [['b'], ['a']]);
  broken = false;
  const run = await resumeScenarioRun(first.id, { claudeCall: claude }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.deepEqual(calls, { Cherche: 1, Écris: 2 });
});

test('a step that failed in the second round of a loop starts again with the comment received, and the rounds continue', async () => {
  const s = scenario(
    [
      ['a', 'lettre', 'Écris'],
      ['b', 'relecture', 'Relis'],
      ['c', 'envoi', 'Envoie'],
    ],
    [link('a', 'b'), link('b', 'a', 'choix', { choice: 'À refaire', max: 2 }), link('b', 'c', 'choix', { choice: 'Bonne' })],
  );
  let broken = true;
  let brief = '';
  const { calls, claude } = counted((step, params) => {
    if (step === 'Écris') {
      if (calls.Écris === 2 && broken) throw new Error('Service de rédaction en panne');
      brief = firstText(params);
      return reply('Lettre écrite.');
    }
    if (step === 'Relis') {
      const verdict = calls.Relis === 1 ? 'À refaire' : 'Bonne';
      return tools(params, [['scenario_choisir_suite', { suite: verdict }]], verdict === 'Bonne' ? 'Parfaite.' : 'Trop longue : trois paragraphes au plus.');
    }
    return reply('Envoyée.');
  });
  const first = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(first.status, 'erreur');
  assert.deepEqual(resumePlan(first).redo, ['a']);

  broken = false;
  const run = await resumeScenarioRun(first.id, { claudeCall: claude }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.match(brief, /Trop longue : trois paragraphes au plus\./, 'the review comment, as in the round where it failed');
  assert.match(brief, /round 1 of 2/);
  assert.deepEqual(calls, { Écris: 3, Relis: 2, Envoie: 1 });
});

test('a loop that did its rounds without success: nothing to resume, the failure stays', async () => {
  const s = scenario(
    [
      ['a', 'lettre', 'Écris'],
      ['b', 'relecture', 'Relis'],
      ['c', 'envoi', 'Envoie'],
    ],
    [link('a', 'b'), link('b', 'a', 'choix', { choice: 'À refaire', max: 1 }), link('b', 'c', 'choix', { choice: 'Bonne' })],
  );
  const { claude } = counted((step, params) =>
    step === 'Relis' ? tools(params, [['scenario_choisir_suite', { suite: 'À refaire' }]], 'Toujours pas.') : reply('Fait.'),
  );
  const first = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(first.status, 'erreur');
  assert.match(first.error!, /without success/);
  assert.match(resumePlan(first).refusal!, /Nothing to resume/);
  assert.throws(() => resumeScenarioRun(first.id, { claudeCall: claude }), /Nothing to resume/);
  const after = getScenarioRun(first.id)!;
  assert.deepEqual([after.status, after.error], [first.status, first.error], 'the failure and its message stay');
});

test('the API: what resuming would do, resuming, and its refusals', async () => {
  const app = Fastify();
  app.setErrorHandler((error, _req, res) => {
    if (error instanceof ZodError) return res.status(400).send({ error: 'invalide' });
    return res.status((error as { statusCode?: number }).statusCode ?? 500).send({ error: (error as Error).message });
  });
  await registerScenariosApi(app);
  // The step that starts again is a question (“Ask me”): resuming through the API does not call Claude, it waits for
  // your answer.
  const s = scenario(
    [
      ['a', 'lettre', 'Écris'],
      ['q', '?', 'On l’envoie ?'],
    ],
    [link('a', 'q')],
  );
  const { calls, claude } = counted(() => reply('Lettre écrite.'));
  setQuestionTimeout(40);
  const first = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  setQuestionTimeout(60_000);
  assert.deepEqual([first.status, first.error], ['erreur', 'Step 2 (Ask me): No answer in time.']);

  const shown = (await app.inject({ method: 'GET', url: `/api/scenario-runs/${first.id}` })).json();
  assert.deepEqual([shown.resume.refusal, shown.resume.redo, shown.resume.kept], [null, ['q'], ['a']]);
  assert.equal((await app.inject({ method: 'POST', url: '/api/scenario-runs/99999/resume' })).statusCode, 404);

  const resumed = await app.inject({ method: 'POST', url: `/api/scenario-runs/${first.id}/resume` });
  assert.deepEqual(resumed.json(), { scenarioRunId: first.id });
  const again = await app.inject({ method: 'POST', url: `/api/scenario-runs/${first.id}/resume` });
  assert.equal(again.statusCode, 409);
  assert.match(again.json().error, /is running/);
  assert.equal((await app.inject({ method: 'GET', url: `/api/scenario-runs/${first.id}` })).json().resume, null, 'running: nothing to offer');
  cancelScenarioRun(first.id);
  await until(() => getScenarioRun(first.id)!.status !== 'en_cours');
  assert.equal(getScenarioRun(first.id)!.status, 'annule');
  assert.deepEqual(calls, { Écris: 1 }, 'the letter is not rewritten');

  const simple = scenario([['a', 'lettre', 'Écris']], []);
  const ok = await startScenario(simple.id, { trigger: 'manuel', claudeCall: claude }).done;
  assert.equal(ok.status, 'termine');
  assert.equal((await app.inject({ method: 'GET', url: `/api/scenario-runs/${ok.id}` })).json().resume, null, 'finished: nothing to offer');
  const refused = await app.inject({ method: 'POST', url: `/api/scenario-runs/${ok.id}/resume` });
  assert.equal(refused.statusCode, 409);
  await app.close();
});
