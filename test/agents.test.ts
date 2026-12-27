// The agents created from the interface: data (data/agents/<id>/) that chooses a harness from the repository. Created,
// changed and deleted through the API, usable right away, without a restart. Fake Claude: nothing is billed.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import Fastify from 'fastify';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-agents-'));
process.env.HIVE_VAULT_KEY = crypto.randomBytes(32).toString('base64');
delete process.env.HIVE_EDITION_CODE; // as on the server: the harness code cannot be edited there

const { config } = await import('../src/config.ts');
const { declaredTools, getAgent, getReadyAgent, listAgents, loadAgents } = await import('../src/core/registry.ts');
const { startRun } = await import('../src/core/runner.ts');
const { setAgentToolSettings, getAgentToolSettings } = await import('../src/core/toolsources.ts');
const { createNote, getNote } = await import('../src/core/notes.ts');
const { listRuns } = await import('../src/core/runs.ts');
const { registerApi } = await import('../src/api.ts');

function reply(stop_reason: BetaMessage['stop_reason'], content: Array<Record<string, unknown>>): BetaMessage {
  return {
    id: 'msg',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason,
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  } as unknown as BetaMessage;
}

const app = Fastify();
await registerApi(app);
const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => {
  const response = await app.inject({ method, url, payload: payload as Record<string, unknown> });
  return { status: response.statusCode, body: response.json() as Record<string, any> };
};
const toolNames = (agentId: string) => declaredTools(getReadyAgent(agentId).def).map((t) => t.name);

before(async () => {
  await loadAgents();
});

test('first start: Ava, Notebook and Mail are copied into the data, with their harness and their tools', () => {
  assert.deepEqual(fs.readdirSync(config.agentsDir).filter((n) => !n.startsWith('.')).sort(), ['carnet', 'courrier', 'hive']);
  // Mail comes with its tools: sending emails, with your approval by default.
  assert.deepEqual(
    { ...getAgentToolSettings('courrier').find((t) => t.tool_key === 'pack:mail:mail_envoyer') },
    { tool_key: 'pack:mail:mail_envoyer', access: 'validation' },
  );
  assert.equal(getAgent('carnet')?.harness, 'modele');
  assert.equal(getAgent('hive')?.harness, 'chat');
  assert.equal(getReadyAgent('hive').def.name, 'Ava');
  assert.equal(getReadyAgent('carnet').def.name, 'Notebook');
  // Ava hands tasks over to Notebook, never to herself.
  assert.ok(toolNames('hive').includes('agent_carnet'));
  assert.ok(!toolNames('hive').includes('agent_hive'));
});

test('creating an agent: usable right away, its role in the prompt, Ava can hand tasks over to it', async () => {
  const { body: harness } = await call('GET', '/api/harnesses');
  assert.deepEqual(
    harness.harnesses.map((h: { id: string }) => h.id),
    ['modele', 'chat'],
  );
  assert.match(harness.roleTemplate, /NOM_AGENT/);

  const created = await call('POST', '/api/agents', {
    id: 'tri-mails',
    name: 'Tri des mails',
    description: 'Trie les mails reçus.',
    harness: 'modele',
    instructions: 'Tu tries les mails. Signe « Trieur ».',
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.harnessName, 'Model');
  assert.ok(toolNames('hive').includes('agent_tri_mails'), 'Ava sees it without a restart');

  const requests: ClaudeParams[] = [];
  const run = await startRun('tri-mails', {
    trigger: 'test',
    task: 'Trie',
    claudeCall: async (params: ClaudeParams) => {
      requests.push(structuredClone(params));
      return reply('end_turn', [{ type: 'text', text: 'Trié.' }]);
    },
  }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.match(JSON.stringify(requests[0]!.system), /Signe « Trieur »/);

  // Name and description can be edited; so can the role (it is data), but not the harness code (it comes from the
  // repository).
  const renamed = await call('PUT', '/api/agents/tri-mails', { description: 'Trie et résume les mails.' });
  assert.equal(renamed.body.description, 'Trie et résume les mails.');
  assert.equal(renamed.body.name, 'Tri des mails');
  const files = await call('GET', '/api/agents/tri-mails');
  assert.deepEqual(files.body.files, ['instructions.md', 'harness.ts']);
  assert.equal((await call('GET', '/api/agents/tri-mails/files/instructions.md')).body.editable, true);
  assert.equal((await call('GET', '/api/agents/tri-mails/files/harness.ts')).body.editable, false);
  assert.equal((await call('PUT', '/api/agents/tri-mails/files/instructions.md', { content: 'Nouveau rôle.' })).status, 200);
  assert.equal(fs.readFileSync(path.join(config.agentsDir, 'tri-mails', 'instructions.md'), 'utf8'), 'Nouveau rôle.');
  assert.equal((await call('PUT', '/api/agents/tri-mails/files/harness.ts', { content: 'cassé' })).status, 403);
  assert.equal((await call('GET', '/api/agents/tri-mails/files/agent.json')).status, 404); // only the two files shown
});

test('creation rejected: invalid or too long id, duplicate, unknown harness', async () => {
  const base = { name: 'X', description: 'X', harness: 'modele', instructions: 'X' };
  assert.equal((await call('POST', '/api/agents', { ...base, id: 'Pas Bon' })).status, 400);
  assert.equal((await call('POST', '/api/agents', { ...base, id: 'a'.repeat(41) })).status, 400);
  assert.equal((await call('POST', '/api/agents', { ...base, id: 'carnet' })).status, 400);
  assert.equal((await call('POST', '/api/agents', { ...base, id: 'autre', harness: 'inexistant' })).status, 400);
  assert.ok(!fs.existsSync(path.join(config.agentsDir, 'autre')));
});

test('deleting: what belonged to the agent goes, its runs stay; Ava cannot be deleted', async () => {
  setAgentToolSettings('tri-mails', [{ key: 'pack:web:web_search', access: 'lecture' }]);
  const note = createNote({ scope: 'agents', agents: ['tri-mails'], title: 'Filtre', content: 'Ignore les pubs.', author: 'moi' });
  assert.equal((await call('DELETE', '/api/agents/hive')).status, 400);

  assert.equal((await call('DELETE', '/api/agents/tri-mails')).status, 200);
  assert.ok(!getAgent('tri-mails'));
  assert.ok(!fs.existsSync(path.join(config.agentsDir, 'tri-mails')));
  assert.ok(!toolNames('hive').includes('agent_tri_mails'));
  assert.deepEqual(getAgentToolSettings('tri-mails'), []);
  assert.deepEqual(getNote(note.id)?.agents, []);
  assert.equal(listRuns({ agentId: 'tri-mails' }).length, 1);

  // An included agent that was deleted does not come back at the next start.
  assert.equal((await call('DELETE', '/api/agents/carnet')).status, 200);
  assert.equal((await call('DELETE', '/api/agents/courrier')).status, 200);
  await loadAgents();
  assert.deepEqual(
    listAgents().map((a) => a.id),
    ['hive'],
  );
  // An installation from before Mail (no list of the agents included): Mail arrives, the deleted Notebook does not come
  // back.
  fs.rmSync(path.join(config.agentsDir, '.agents-livres.json'));
  await loadAgents();
  assert.deepEqual(listAgents().map((a) => a.id).sort(), ['courrier', 'hive']);
  assert.equal((await call('DELETE', '/api/agents/courrier')).status, 200);
  await loadAgents();
  assert.deepEqual(
    listAgents().map((a) => a.id),
    ['hive'],
  );
});

test('unreadable agent.json or unknown harness: that agent is in error, the others run', async () => {
  fs.mkdirSync(path.join(config.agentsDir, 'casse'));
  fs.writeFileSync(path.join(config.agentsDir, 'casse', 'agent.json'), '{ pas du json');
  fs.mkdirSync(path.join(config.agentsDir, 'orphelin'));
  fs.writeFileSync(path.join(config.agentsDir, 'orphelin', 'agent.json'), JSON.stringify({ name: 'O', description: 'O', harness: 'disparu' }));
  await loadAgents();
  assert.ok(getAgent('casse')?.error);
  assert.match(getAgent('orphelin')?.error ?? '', /Unknown harness: disparu/);
  assert.ok(getAgent('hive')?.def);
});

test('Ava’s role no longer suggests scenarios, in an installation that received it before; a rewritten sentence stays', async () => {
  const role = path.join(config.agentsDir, 'hive', 'instructions.md');
  const current = fs.readFileSync(role, 'utf8');
  for (const file of ['instructions.md', 'instructions.fr.md']) {
    const shipped = fs.readFileSync(path.join(config.seedAgentsDir, 'hive', file), 'utf8');
    const before = shipped
      .replace('suggest an agent:', 'suggest an agent or a scenario:')
      .replace('then `creer_agent`.', 'then `creer_agent` or `creer_scenario`.')
      .replace('propose un agent :', 'propose un agent ou un scénario :')
      .replace('puis `creer_agent`.', 'puis `creer_agent` ou `creer_scenario`.');
    assert.match(before, /creer_scenario/);
    fs.writeFileSync(role, before + '\nMa consigne.');
    await loadAgents();
    assert.equal(fs.readFileSync(role, 'utf8'), shipped + '\nMa consigne.');
  }
  fs.writeFileSync(role, 'Propose un scénario avec creer_scenario.');
  await loadAgents();
  assert.equal(fs.readFileSync(role, 'utf8'), 'Propose un scénario avec creer_scenario.');
  fs.writeFileSync(role, current);
  await loadAgents();
});

test('Ava takes over the original chat agent only once, without losing customizations', async () => {
  const dir = path.join(config.agentsDir, 'hive');
  const file = path.join(dir, 'agent.json');
  const role = path.join(dir, 'instructions.md');
  const agent = JSON.parse(fs.readFileSync(file, 'utf8'));
  const current = fs.readFileSync(role, 'utf8');
  fs.rmSync(path.join(dir, '.ava'), { force: true });
  fs.writeFileSync(file, JSON.stringify({ ...agent, name: 'Hive', description: 'Ma description' }));
  fs.writeFileSync(role, current.replace("Ava, l'assistante principale", "Hive, l'assistant principal") + '\nMa consigne.');
  await loadAgents();
  assert.equal(getReadyAgent('hive').def.name, 'Ava');
  assert.equal(getReadyAgent('hive').def.description, 'Ma description');
  assert.equal(fs.readFileSync(role, 'utf8'), current + '\nMa consigne.');
  fs.writeFileSync(file, JSON.stringify({ ...agent, name: 'Hive' }));
  fs.writeFileSync(role, 'Tu es Hive, mon assistant.');
  await loadAgents();
  assert.equal(getReadyAgent('hive').def.name, 'Hive');
  assert.equal(fs.readFileSync(role, 'utf8'), 'Tu es Hive, mon assistant.');
});
