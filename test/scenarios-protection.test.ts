// The protection against prompt injection follows what was read from one step of a scenario to the next. With a fake
// Claude: no network calls.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, beforeEach, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-scenarios-protection-'));
globalThis.fetch = (async () => {
  throw new Error('no network call in this test');
}) as typeof fetch;

const { loadAgents, createAgent, getReadyAgent } = await import('../src/core/registry.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { saveSettings } = await import('../src/core/settings.ts');
const { db } = await import('../src/core/db.ts');
const { answerQuestion, listQuestions } = await import('../src/core/questions.ts');
const { listNotes } = await import('../src/core/notes.ts');
const { setPushSender } = await import('../src/core/push.ts');
const { createScenario, resumeScenarioRun, startScenario } = await import('../src/core/scenarios.ts');
type Link = import('../src/core/scenario-graph.ts').ScenarioLink;
type Step = import('../src/core/scenario-graph.ts').ScenarioStep;
type ScenarioRun = import('../src/core/scenarios.ts').ScenarioRun;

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
/** The instruction of the step that is asking: the first word of its task. */
const stepOf = (params: ClaudeParams) => {
  const content = params.messages[0]!.content ?? '';
  return (typeof content === 'string' ? content : content.map((b) => ('text' in b ? b.text : '')).join('')).split(/\s/)[0]!;
};
const webPage = [
  { type: 'server_tool_use', id: 's', name: 'web_fetch', input: { url: 'https://example.org' } },
  { type: 'web_fetch_tool_result', tool_use_id: 's', content: { type: 'web_fetch_result', url: 'https://example.org' } },
  { type: 'text', text: 'Read.' },
];
/** Search reads a web page, Write writes a note, Fail reads a page and then breaks down; the others only answer. */
const claude = async (params: ClaudeParams) => {
  const step = stepOf(params);
  if (step === 'Search') return message('end_turn', webPage);
  if (step === 'Write' && params.messages.length === 1) {
    return message('tool_use', [{ type: 'tool_use', id: 'w', name: 'carnet_ecrire', input: { titre: 'Note', contenu: 'x', portee: 'global' } }]);
  }
  return reply('Done.');
};

const link = (from: string, to: string, when: Link['when'] = 'termine', more: Partial<Link> = {}): Link => ({ from, to, when, ...more });
const scenario = (steps: Array<[string, string, string, Partial<Step>?]>, links: Link[]) =>
  createScenario({
    name: 'Watch',
    goal: 'The goal.',
    steps: steps.map(([id, agent, task, more]) => (agent === '?' ? { id, kind: 'demander' as const, agent: '', task, ...more } : { id, agent, task, ...more })),
    links,
    maxCost: null,
    enabled: false,
    schedule: null,
  }).id;
const guard = (id: string, guarded: boolean) => saveSettings(getReadyAgent(id), { guarded });
let notes = 0;
/** The notes written directly since the last call, and the approval requests created by this run. */
const writes = (run: ScenarioRun) => {
  assert.equal(run.status, 'termine', run.error ?? '');
  const direct = listNotes().length - notes;
  notes += direct;
  const { n } = db().prepare('SELECT count(*) AS n FROM approvals WHERE run_id IN (SELECT id FROM runs WHERE scenario_run_id = ?)').get(run.id) as { n: number };
  return { direct, waiting: n };
};
const play = (id: number, extra?: string) => startScenario(id, { trigger: extra ? 'webhook' : 'manuel', extra, claudeCall: claude }).done;
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
};

before(async () => {
  await loadAgents();
  for (const id of ['reader', 'sorter', 'writer']) {
    await createAgent({ id, name: id.charAt(0).toUpperCase() + id.slice(1), description: `${id}.`, harness: 'modele', instructions: 'x' });
  }
  setAgentToolSettings('writer', [{ key: 'pack:carnet:carnet_ecrire', access: 'ecriture' }]);
  setPushSender(async () => {});
});
beforeEach(() => {
  guard('reader', true);
  guard('sorter', false);
  guard('writer', false);
});

test('a step inherits the protection of an earlier step that read outside content, even through another agent', async () => {
  const direct = scenario([['a', 'reader', 'Search'], ['b', 'writer', 'Write']], [link('a', 'b')]);
  const run = await play(direct);
  assert.deepEqual(writes(run), { direct: 0, waiting: 1 });
  assert.ok(run.state!.trace.some((t) => t.step === 'b' && t.text.startsWith('Step 2 (Writer) is protected')), 'the run page says why');
  const through = scenario([['a', 'reader', 'Search'], ['b', 'sorter', 'Sort'], ['c', 'writer', 'Write']], [link('a', 'b'), link('b', 'c')]);
  assert.deepEqual(writes(await play(through)), { direct: 0, waiting: 1 });
});

test('without protection upstream, or when nothing from outside was read, the setting of the agent applies', async () => {
  const id = scenario([['a', 'reader', 'Think'], ['b', 'writer', 'Write']], [link('a', 'b')]);
  assert.deepEqual(writes(await play(id)), { direct: 1, waiting: 0 }, 'the first step only received your words');
  assert.deepEqual(writes(await play(id, 'What was sent')), { direct: 0, waiting: 1 }, 'what triggers the scenario comes from outside');
  guard('reader', false);
  const unprotected = scenario([['a', 'reader', 'Search'], ['b', 'writer', 'Write']], [link('a', 'b')]);
  assert.deepEqual(writes(await play(unprotected)), { direct: 1, waiting: 0 });
  // A protected agent stays careful with what another agent hands it, as before.
  guard('writer', true);
  assert.deepEqual(writes(await play(unprotected)), { direct: 0, waiting: 1 });
  assert.deepEqual(writes(await play(scenario([['a', 'writer', 'Write']], []))), { direct: 1, waiting: 0 }, 'a first step has read nothing yet');
});

test('the protection does not leak into a parallel branch that received nothing from outside', async () => {
  const id = scenario([['a', 'reader', 'Search'], ['b', 'writer', 'Write'], ['c', 'sorter', 'Sort']], [link('a', 'c')]);
  assert.deepEqual(writes(await play(id)), { direct: 1, waiting: 0 });
});

test('the protection goes through “Ask me”, a failure and “for each”', async () => {
  const asked = scenario([['a', 'reader', 'Search'], ['q', '?', 'All right?'], ['b', 'writer', 'Write']], [link('a', 'q'), link('q', 'b')]);
  const started = startScenario(asked, { trigger: 'manuel', claudeCall: claude });
  await until(() => listQuestions('en_attente').length === 1);
  answerQuestion(listQuestions('en_attente')[0]!.id, 'Yes');
  assert.deepEqual(writes(await started.done), { direct: 0, waiting: 1 });

  const failed = scenario([['a', 'reader', 'Fail'], ['b', 'writer', 'Write']], [link('a', 'b', 'erreur')]);
  const failing = async (params: ClaudeParams) => {
    if (stepOf(params) !== 'Fail') return claude(params);
    if (params.messages.length > 1) throw new Error('Broken page');
    return message('tool_use', [...webPage.slice(0, 2), { type: 'tool_use', id: 'x', name: 'unknown', input: {} }]);
  };
  assert.deepEqual(writes(await startScenario(failed, { trigger: 'manuel', claudeCall: failing }).done), { direct: 0, waiting: 1 });

  const each = scenario([['a', 'reader', 'List'], ['b', 'writer', 'Write', { forEach: true }]], [link('a', 'b')]);
  const listing = async (params: ClaudeParams) => {
    if (stepOf(params) !== 'List') return claude(params);
    if (params.messages.length > 1) return message('end_turn', webPage);
    return message('tool_use', [{ type: 'tool_use', id: 'l', name: 'scenario_transmettre_liste', input: { elements: ['one', 'two'] } }]);
  };
  const run = await startScenario(each, { trigger: 'manuel', claudeCall: listing }).done;
  assert.deepEqual(writes(run), { direct: 0, waiting: 2 });
  assert.equal(run.state!.trace.filter((t) => t.text.includes('is protected')).length, 1, 'said once, not for each item');
});

test('a loop back brings the protection to the step it starts again', async () => {
  // The writer starts, the reader judges its work after reading a page, and sends it back once.
  const id = scenario(
    [['a', 'writer', 'Write'], ['b', 'reader', 'Judge'], ['c', 'sorter', 'Sort']],
    [link('a', 'b'), link('b', 'a', 'choix', { choice: 'Again', max: 1 }), link('b', 'c', 'choix', { choice: 'Good' })],
  );
  let round = 0;
  const judging = async (params: ClaudeParams) => {
    if (stepOf(params) !== 'Judge') return claude(params);
    if (params.messages.length > 1) return message('end_turn', webPage);
    return message('tool_use', [{ type: 'tool_use', id: 'j', name: 'scenario_choisir_suite', input: { suite: round++ === 0 ? 'Again' : 'Good' } }]);
  };
  assert.deepEqual(writes(await startScenario(id, { trigger: 'manuel', claudeCall: judging }).done), { direct: 1, waiting: 1 }, 'direct in the first round, held in the second');
});

test('a resumed run remembers the protection of the steps it keeps, even one that did not record it', async () => {
  const id = scenario([['a', 'reader', 'Search'], ['b', 'sorter', 'Sort'], ['c', 'writer', 'Write']], [link('a', 'b'), link('b', 'c')]);
  const breaking = async (params: ClaudeParams) => {
    if (stepOf(params) === 'Write') throw new Error('Down');
    return claude(params);
  };
  const first = await startScenario(id, { trigger: 'manuel', claudeCall: breaking }).done;
  assert.equal(first.status, 'erreur');
  const second = await startScenario(id, { trigger: 'manuel', claudeCall: breaking }).done;
  assert.deepEqual(writes(await resumeScenarioRun(first.id, { claudeCall: claude }).done), { direct: 0, waiting: 1 });

  const state = second.state!;
  for (const step of Object.values(state.steps)) delete step.guarded;
  db().prepare('UPDATE scenario_runs SET state = ? WHERE id = ?').run(JSON.stringify(state), second.id);
  assert.deepEqual(writes(await resumeScenarioRun(second.id, { claudeCall: claude }).done), { direct: 0, waiting: 1 });
});
