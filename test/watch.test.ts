// Starting an agent only when there is something new, with a fake Claude: no call to the API.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-watch-'));

const { loadAgents, createAgent, getReadyAgent } = await import('../src/core/registry.ts');
const { getSettings, saveSettings } = await import('../src/core/settings.ts');
const { createNote } = await import('../src/core/notes.ts');
const { getRun } = await import('../src/core/runs.ts');
const { listEvents } = await import('../src/core/journal.ts');
const { startRun } = await import('../src/core/runner.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { checkWatch, getWatchState, validateWatch, watchableTools } = await import('../src/core/watch.ts');

const done = (text: string) =>
  ({
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  }) as unknown as BetaMessage;
const requests: ClaudeParams[] = [];
const claude = async (params: ClaudeParams) => {
  requests.push(structuredClone(params));
  return done('Vu.');
};
const watch = { tool: 'carnet_chercher', input: { texte: 'course' } };

before(async () => {
  await loadAgents();
  await createAgent({ id: 'coach', name: 'Coach', description: 'Analyse la dernière course.', harness: 'modele', instructions: 'Analyse.' });
  saveSettings(getReadyAgent('coach'), { enabled: true, schedule: '*/15 * * * *', task: 'Analyse ma dernière course.', watch });
});

test('only read-only tools, run by Ava, can be watched; the parameters are checked', () => {
  const agent = getReadyAgent('coach');
  const names = watchableTools(agent).map((t) => t.name);
  assert.ok(names.includes('carnet_chercher') && names.includes('carnet_lire'));
  assert.ok(!names.includes('carnet_ecrire'), 'a write tool is not called on its own');
  assert.throws(() => validateWatch(agent, { tool: 'carnet_ecrire', input: {} }), /is not a read-only tool enabled/);
  assert.throws(() => validateWatch(agent, { tool: 'carnet_chercher', input: {} }), /Parameters refused by carnet_chercher: texte/);
  validateWatch(agent, watch);
});

test('reference, then nothing as long as the result does not change, then the agent is started with the new result', async () => {
  let state = await checkWatch('coach', { claudeCall: claude });
  assert.equal(state.outcome, 'reference');
  assert.equal(state.runId, undefined);
  state = await checkWatch('coach', { claudeCall: claude });
  assert.equal(state.outcome, 'rien');

  createNote({ scope: 'global', title: 'Course du dimanche', content: '12 km en 1 h 05', author: 'moi' });
  state = await checkWatch('coach', { claudeCall: claude });
  assert.equal(state.outcome, 'lance');
  const run = getRun(state.runId!)!;
  assert.equal(run.trigger, 'nouveaute');
  // The task shown stays the usual task; the tool's result goes to the harness, and into the log.
  assert.equal(run.task, 'Analyse ma dernière course.');
  await new Promise((resolve) => setTimeout(resolve, 50));
  const sent = JSON.stringify(requests.at(-1)!.messages[0]!.content);
  assert.match(sent, /^"Analyse ma dernière course\.\\n\\nStarted because the result of carnet_chercher has changed/);
  assert.match(sent, /Course du dimanche/);
  const start = listEvents(run.id).find((e) => e.type === 'debut')!;
  assert.match(String((start.data as { extra?: string }).extra), /Course du dimanche/);

  // The new result has become the reference.
  assert.equal((await checkWatch('coach', { claudeCall: claude })).outcome, 'rien');
});

test('something new while the agent is working: nothing is lost, it is started at the next check', async () => {
  createNote({ scope: 'global', title: 'Course du mardi', content: 'Fractionné', author: 'moi' });
  let release!: () => void;
  const busy = startRun('coach', { trigger: 'manuel', claudeCall: () => new Promise((resolve) => (release = () => resolve(done('fini')))) });
  const before = getWatchState('coach')!.seen;
  let state = await checkWatch('coach', { claudeCall: claude });
  assert.equal(state.outcome, 'occupe');
  assert.equal(state.seen, before, 'the reference does not move');
  release();
  await busy.done;
  state = await checkWatch('coach', { claudeCall: claude });
  assert.equal(state.outcome, 'lance');
  await new Promise((resolve) => setTimeout(resolve, 50));
});

test('the filter passes on only the new items that match', async () => {
  await createAgent({ id: 'trieur', name: 'Trieur', description: 'Trie les ateliers.', harness: 'modele', instructions: 'Trie.' });
  saveSettings(getReadyAgent('trieur'), {
    watch: { tool: 'carnet_chercher', input: { texte: 'atelier' }, filter: { list: '', key: 'id', field: 'titre', op: 'contains', value: 'Rennes' } },
  });
  const check = () => checkWatch('trieur', { claudeCall: claude });
  assert.equal((await check()).outcome, 'reference');
  createNote({ scope: 'global', title: 'Atelier Nantes', content: 'A', author: 'moi' });
  assert.equal((await check()).outcome, 'rien', 'something new, but not what is watched');
  createNote({ scope: 'global', title: 'Atelier Rennes', content: 'B', author: 'moi' });
  const launched = await check();
  assert.equal(launched.outcome, 'lance', launched.message);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const extra = String((listEvents(launched.runId!).find((e) => e.type === 'debut')!.data as { extra?: string }).extra);
  assert.match(extra, /Atelier Rennes/);
  assert.doesNotMatch(extra, /Atelier Nantes/);
  assert.equal((await check()).outcome, 'rien');
});

test('a tool that is no longer read-only: visible error, the reference stays; changing tools starts from scratch', async () => {
  const before = getWatchState('coach')!.seen;
  setAgentToolSettings('coach', [{ key: 'harnais:carnet_chercher', access: 'ecriture' }]);
  const state = await checkWatch('coach', { claudeCall: claude });
  assert.equal(state.outcome, 'erreur');
  assert.match(state.message!, /is no longer a read-only tool/);
  assert.equal(state.seen, before);
  setAgentToolSettings('coach', []);

  saveSettings(getReadyAgent('coach'), { task: 'Autre tâche' });
  assert.equal(getWatchState('coach')?.seen, before, 'another setting does not touch the reference');
  saveSettings(getReadyAgent('coach'), { watch: { tool: 'carnet_chercher', input: { texte: 'fractionné' } } });
  assert.equal(getWatchState('coach'), null, 'other parameters: new reference at the next check');
  assert.equal((await checkWatch('coach', { claudeCall: claude })).outcome, 'reference');

  saveSettings(getReadyAgent('coach'), { watch: null });
  assert.equal(getSettings(getReadyAgent('coach')).watch, null);
  await assert.rejects(async () => checkWatch('coach'), /does not watch any tool/);
});
