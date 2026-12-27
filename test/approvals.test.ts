// Deciding several requests at once: the order, the stop at the first failure, the reason of a rejection, and the job
// each request comes from. Fake Claude, no network call.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, beforeEach, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-approvals-'));

const { default: Fastify } = await import('fastify');
const { registerApi } = await import('../src/api.ts');
const { loadAgents, createAgent } = await import('../src/core/registry.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { listApprovals, getApproval } = await import('../src/core/approvals.ts');
const { createNote, deleteNote, getNote, listNotes } = await import('../src/core/notes.ts');
const { createScenario, startScenario } = await import('../src/core/scenarios.ts');
const { rejectApproval, startRun } = await import('../src/core/runner.ts');
const { setPushSender } = await import('../src/core/push.ts');

const app = Fastify();
await registerApi(app);
const post = async (url: string, payload: unknown) => {
  const response = await app.inject({ method: 'POST', url, payload: payload as Record<string, unknown> });
  return { status: response.statusCode, body: response.json() as Record<string, unknown> };
};
const pending = async () =>
  (await app.inject({ url: '/api/approvals?status=en_attente' })).json() as Array<{
    id: number;
    origin: { runId: number; agentId: string; scenario: { runId: number; name: string } | null } | null;
  }>;

const message = (stop: string, content: unknown[]) =>
  ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, stop_details: null, usage: { input_tokens: 1, output_tokens: 1 } }) as unknown as BetaMessage;
/** Asks to delete these notes, then finishes. */
const deleting = (ids: number[]) => async (params: ClaudeParams) =>
  params.messages.length === 1
    ? message('tool_use', ids.map((id) => ({ type: 'tool_use', id: `t${id}`, name: 'carnet_supprimer', input: { id, raison: 'old' } })))
    : message('end_turn', [{ type: 'text', text: 'Asked.' }]);
const note = () => createNote({ title: 'Old', content: 'x', author: 'moi', scope: 'global' }).id;
const askFor = async (ids: number[]) => {
  const run = await startRun('carnet', { trigger: 'manuel', claudeCall: deleting(ids) }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  return listApprovals('en_attente').filter((a) => a.run_id === run.id).map((a) => a.id).sort((a, b) => a - b);
};

before(async () => {
  await loadAgents();
  setAgentToolSettings('carnet', [{ key: 'harnais:carnet_supprimer', access: 'validation' }]);
  await createAgent({ id: 'sorter', name: 'Sorter', description: 'Sorts.', harness: 'modele', instructions: 'x' });
  setAgentToolSettings('sorter', [{ key: 'harnais:carnet_ecrire', access: 'validation' }]);
  setPushSender(async () => {});
});
beforeEach(() => {
  for (const a of listApprovals('en_attente')) rejectApproval(a.id);
});

test('accepting several requests runs exactly those, and skips the ones already decided', async () => {
  const notes = [note(), note(), note()];
  const ids = await askFor(notes);
  rejectApproval(ids[1]!);
  const [later] = await askFor([note()]);
  // In any order, even twice: each action runs once.
  const { body } = await post('/api/approvals/accept', { ids: [...ids].reverse().concat(ids[0]!) });
  assert.deepEqual(body, { accepted: 2, failed: null, left: 0 });
  assert.deepEqual(notes.map((id) => !!getNote(id)), [false, true, false]);
  assert.equal(getApproval(later!)!.status, 'en_attente', 'a request that was not on the screen keeps waiting');
  assert.ok(getApproval(ids[0]!)!.decided_at! <= getApproval(ids[2]!)!.decided_at!, 'in the order the agent asked');
  assert.deepEqual((await post('/api/approvals/accept', { ids: [] })).status >= 400, true);
});

test('the first failure stops there: the next actions keep waiting for you', async () => {
  const notes = [note(), note(), note()];
  const ids = await askFor(notes);
  deleteNote(notes[1]!); // gone in the meantime: its deletion fails
  const { status, body } = await post('/api/approvals/accept', { ids });
  assert.equal(status, 200);
  assert.deepEqual([body.accepted, (body.failed as { id: number }).id, body.left], [1, ids[1], 1]);
  assert.match((body.failed as { error: string }).error, /not found/);
  assert.deepEqual(ids.map((id) => getApproval(id)!.status), ['acceptee', 'echec', 'en_attente']);
});

test('declining several requests: the reason is remembered once', async () => {
  const ids = await askFor([note(), note(), note()]);
  assert.deepEqual((await post('/api/approvals/reject', { ids, reason: 'Keep the old notes' })).body, { rejected: 3 });
  assert.deepEqual(ids.map((id) => getApproval(id)!.status), ['refusee', 'refusee', 'refusee']);
  const feedback = listNotes().find((n) => n.content.includes('Keep the old notes'))!;
  assert.equal(feedback.content.split('Keep the old notes').length - 1, 1);
});

test('each pending request says which job it comes from: the run, its handed-over tasks, or the scenario', async () => {
  const [own] = await askFor([note()]);
  const handed = note();
  const run = await startRun('hive', {
    trigger: 'manuel',
    claudeCall: async (params) => {
      const isAva = params.tools?.some((tool) => 'name' in tool && tool.name === 'agent_carnet');
      if (!isAva) return deleting([handed])(params);
      return params.messages.length === 1
        ? message('tool_use', [{ type: 'tool_use', id: 'd', name: 'agent_carnet', input: { tache: 'Delete the old note.' } }])
        : message('end_turn', [{ type: 'text', text: 'Handed over.' }]);
    },
  }).done;
  const scenario = createScenario({
    name: 'Tidying up',
    goal: 'The goal.',
    steps: [{ id: 'a', agent: 'sorter', task: 'First' }, { id: 'b', agent: 'carnet', task: 'Second' }],
    enabled: false,
    schedule: null,
  });
  const second = deleting([note()]);
  const first = async (params: ClaudeParams) =>
    params.messages.length === 1
      ? message('tool_use', [{ type: 'tool_use', id: 'w', name: 'carnet_ecrire', input: { titre: 'New', contenu: 'x', portee: 'global' } }])
      : message('end_turn', [{ type: 'text', text: 'Asked.' }]);
  const done = await startScenario(scenario.id, {
    trigger: 'manuel',
    claudeCall: (params) => (JSON.stringify(params.messages[0]).includes('First') ? first(params) : second(params)),
  }).done;
  assert.equal(done.status, 'termine', done.error ?? '');

  const list = await pending();
  assert.equal(list.length, 4);
  const origins = list.sort((a, b) => a.id - b.id).map((a) => a.origin!);
  assert.deepEqual(origins[0], { runId: getApproval(own!)!.run_id, agentId: 'carnet', scenario: null });
  assert.deepEqual(origins[1], { runId: run.id, agentId: 'hive', scenario: null }, 'the run that handed the task over');
  assert.deepEqual(origins.slice(2).map((o) => o.scenario), [{ runId: done.id, name: 'Tidying up' }, { runId: done.id, name: 'Tidying up' }]);
});
