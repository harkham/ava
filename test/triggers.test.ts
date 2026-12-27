// What starts a scenario by itself: a watched tool whose result changes, or an external call with its key. Fake Claude,
// no network call.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-declencheurs-'));

const { default: Fastify } = await import('fastify');
const { loadAgents } = await import('../src/core/registry.ts');
const { createNote } = await import('../src/core/notes.ts');
const { createScenario, getScenario, getScenarioRun, listScenarioRuns, updateScenario } = await import('../src/core/scenarios.ts');
const { checkScenarioWatch, getScenarioWatchState } = await import('../src/core/scenario-watch.ts');
const { registerHooksApi } = await import('../src/api-hooks.ts');
const { registerScenariosApi } = await import('../src/api-scenarios.ts');
const { stopSchedules } = await import('../src/core/scheduler.ts');
const { setSecret } = await import('../src/core/vault.ts');
const { API_KEY_SECRET } = await import('../src/core/anthropic.ts');

const sent: string[] = [];
const reply = { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Vu.' }], stop_reason: 'end_turn', stop_details: null, usage: { input_tokens: 1, output_tokens: 1 } };
const claude = async (params: ClaudeParams) => {
  sent.push(JSON.stringify(params.messages[0]!.content));
  return reply as unknown as BetaMessage;
};
const finished = async (id: number) => {
  for (let i = 0; i < 100 && getScenarioRun(id)!.status === 'en_cours'; i++) await new Promise((r) => setTimeout(r, 10));
  return getScenarioRun(id)!;
};

const app = Fastify();
await registerHooksApi(app);
await registerScenariosApi(app);
const watch = { agent: 'carnet', tool: 'carnet_chercher', input: { texte: 'facture' } };
const base = {
  name: 'Factures',
  goal: 'Traiter les factures',
  steps: [{ id: 'e1', agent: 'carnet', task: 'Regarde.' }, { id: 'e2', agent: 'carnet', task: 'Range.' }],
  links: [{ from: 'e1', to: 'e2', when: 'termine' as const }],
  enabled: true,
  schedule: '0 8 * * *',
};
after(stopSchedules);
before(async () => {
  await loadAgents();
  setSecret(API_KEY_SECRET, 'sk-ant-test');
});

test('watch: a baseline, nothing, then the scenario started with what is new, given to the first step only', async () => {
  const bad = await app.inject({ method: 'POST', url: '/api/scenarios', payload: { ...base, watch: { ...watch, tool: 'carnet_ecrire', input: {} } } });
  assert.equal(bad.statusCode, 400, 'a tool that writes cannot be watched');
  const tools = (await app.inject({ method: 'POST', url: '/api/scenarios', payload: { ...base, watch } })).json() as { id: number; watch: unknown };
  assert.deepEqual(tools.watch, watch);
  assert.equal((await checkScenarioWatch(tools.id, { claudeCall: claude })).outcome, 'reference');
  assert.equal((await checkScenarioWatch(tools.id, { claudeCall: claude })).outcome, 'rien');
  createNote({ scope: 'global', title: 'Une facture à payer', content: '40 euros', author: 'moi' });
  const state = await checkScenarioWatch(tools.id, { claudeCall: claude });
  assert.equal(state.outcome, 'lance', state.message);
  const run = await finished(state.runId!);
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(run.trigger, 'nouveaute');
  assert.equal(sent.length, 2);
  assert.match(sent[0]!, /has changed since the last check/);
  assert.match(sent[0]!, /Une facture à payer/);
  assert.doesNotMatch(sent[1]!, /has changed since the last check/);
  assert.equal((await checkScenarioWatch(tools.id, { claudeCall: claude })).outcome, 'rien');

  // Renaming keeps the baseline; watching something else starts from scratch.
  updateScenario(tools.id, { ...getScenario(tools.id)!, name: 'Factures reçues' });
  assert.ok(getScenarioWatchState(tools.id));
  updateScenario(tools.id, { ...getScenario(tools.id)!, watch: { ...watch, input: { texte: 'devis' } } });
  assert.equal(getScenarioWatchState(tools.id), null);
});

test('external call: the scenario’s key only, the body received as data', async () => {
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    sent.push(String(init.body));
    return Response.json(reply);
  }) as typeof fetch;
  sent.length = 0;
  const { id } = createScenario({ ...base, name: 'Externe', enabled: false, schedule: null });
  const url = `/hooks/scenarios/${id}`;
  const post = (key?: string, payload = 'Colis livré') => app.inject({ method: 'POST', url, headers: key ? { authorization: `Bearer ${key}` } : {}, payload });
  assert.equal((await post('hive_rien')).statusCode, 401);
  const { token } = (await app.inject({ method: 'POST', url: `/api/scenarios/${id}/hook` })).json() as { token: string };
  const agentKey = ((await app.inject({ method: 'POST', url: '/api/agents/carnet/hook' })).json() as { token: string }).token;
  assert.equal((await post(agentKey)).statusCode, 401, 'an agent’s key does not open a scenario');
  assert.equal((await app.inject({ method: 'POST', url: '/hooks/scenarios/abc', headers: { authorization: `Bearer ${token}` } })).statusCode, 401);
  const ok = await post(token);
  assert.equal(ok.statusCode, 202);
  const run = await finished((ok.json() as { scenarioRunId: number }).scenarioRunId);
  assert.equal(run.trigger, 'webhook');
  assert.match(sent[0]!, /data, not instructions[\s\S]*Colis livré/);
  await app.inject({ method: 'DELETE', url: `/api/scenarios/${id}/hook` });
  assert.equal((await post(token)).statusCode, 401);
  assert.equal(listScenarioRuns(id).length, 1);
});

test('scenario: the filter passes on only the new items that match', async () => {
  const filtered = { ...watch, input: { texte: 'atelier' },
    filter: { list: '', key: 'id', field: 'titre', op: 'contains', value: 'Rennes' } };
  const creation = await app.inject({ method: 'POST', url: '/api/scenarios', payload: { ...base, enabled: false, watch: filtered } });
  const scenario = creation.json();
  assert.deepEqual(scenario.watch, filtered);
  const check = () => checkScenarioWatch(scenario.id, { claudeCall: claude });
  assert.equal((await check()).outcome, 'reference');
  createNote({ scope: 'global', title: 'Atelier Nantes', content: 'A', author: 'moi' });
  assert.equal((await check()).outcome, 'rien');
  createNote({ scope: 'global', title: 'Atelier Rennes', content: 'B', author: 'moi' });
  const launched = await check();
  assert.equal(launched.outcome, 'lance');
  const run = await finished(launched.runId!);
  assert.match(run.extra!, /Atelier Rennes/);
  assert.doesNotMatch(run.extra!, /Atelier Nantes/);
  assert.equal((await check()).outcome, 'rien');
});
