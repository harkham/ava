import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import Fastify from 'fastify';
import { filterAgents } from '../web/src/agent-list.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-recherche-'));
process.env.DATA_DIR = dir;
const { registerApi } = await import('../src/api.ts');
const { db } = await import('../src/core/db.ts');
const { loadAgents } = await import('../src/core/registry.ts');
const { insertRun, finishRun } = await import('../src/core/runs.ts');
const { createScenario } = await import('../src/core/scenarios.ts');
const { search } = await import('../src/core/search.ts');
const app = Fastify();
await registerApi(app);
await loadAgents();
after(async () => {
  await app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('search brings together agents, scenarios and reports, without loading their configurations', async () => {
  createScenario({ name: 'Carnet du mois', goal: 'Préparer un résumé', steps: [{ agent: 'carnet', task: 'Consigne privée' }], enabled: false, schedule: null });
  const id = insertRun({ agentId: 'carnet', task: 'Bilan', trigger: 'planifie', dryRun: false });
  finishRun(id, 'termine', 'Les dépenses évoluent cette année.', null);
  const result = await app.inject({ method: 'POST', url: '/api/search', payload: { query: 'Carnet' } });
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.deepEqual([...new Set(result.json().map((r: { kind: string }) => r.kind))], ['agent', 'scenario', 'report']);
  assert.doesNotMatch(result.body, /Consigne privée/);
  assert.equal(search('DEPEN évolu')[0]?.id, id);
  assert.equal(search('resume')[0]?.kind, 'scenario');
  assert.match(search('#' + id)[0]!.detail, /dépenses/);
  assert.deepEqual(search('"" (*) /'), []);
  assert.doesNotThrow(() => search('carnet "*" OR NOT'));
});

test('conversations, simulations and failures stay out of the index, even by number', () => {
  for (const trigger of ['chat', 'manuel', 'test'] as const) {
    const id = insertRun({ agentId: 'carnet', task: 'Privé', trigger, dryRun: trigger === 'test' });
    finishRun(id, trigger === 'manuel' ? 'erreur' : 'termine', 'Confidentiel', null);
    assert.deepEqual(search('#' + id), []);
  }
  assert.deepEqual(search('confidentiel'), []);
});

test('reports are indexed from newest to oldest and removed after a change or a deletion', () => {
  const ids = Array.from({ length: 14 }, () => {
    const id = insertRun({ agentId: 'veille', task: 'Lire', trigger: 'manuel', dryRun: false });
    finishRun(id, 'termine', 'Observatoire', null);
    return id;
  });
  assert.deepEqual(search('observatoire').map(r => r.id), ids.slice(-12).reverse());
  finishRun(ids[0]!, 'termine', 'Observations', null);
  assert.equal(search('observations').length, 1);
  db().prepare('DELETE FROM runs WHERE id = ?').run(ids[0]!);
  assert.deepEqual(search('observations'), []);
});

test('the filters of the Agents page combine launch mode and text without accents', () => {
  const agents = [
    { id: 'suivi', name: 'Dépenses', description: 'Budget', settings: { enabled: true, schedule: '0 8 * * *', model: 'sonnet' } },
    { id: 'veille', name: 'Veille', description: 'Actualités économiques', settings: { enabled: false, schedule: '0 8 * * *', model: 'opus' } },
    { id: 'absent', name: 'Absent', description: '', error: 'Harnais absent' },
  ];
  assert.deepEqual(filterAgents(agents, 'scheduled', 'depenses'), [agents[0]]);
  assert.deepEqual(filterAgents(agents, 'manual', 'economique'), [agents[1]]);
  assert.deepEqual(filterAgents(agents, 'all', 'sonnet'), [agents[0]]);
  assert.deepEqual(filterAgents(agents, 'scheduled', 'veille'), []);
});
