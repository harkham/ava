// The spending cap per agent, with a fake Claude and a fake push service: no network call.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import type { BetaMessage } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-plafond-'));

const { loadAgents, getReadyAgent } = await import('../src/core/registry.ts');
const { saveSettings } = await import('../src/core/settings.ts');
const { startRun } = await import('../src/core/runner.ts');
const { listRuns, agentMonthCost } = await import('../src/core/runs.ts');
const { onSchedule } = await import('../src/core/scheduler.ts');
const { checkWatch } = await import('../src/core/watch.ts');
const { createNote } = await import('../src/core/notes.ts');
const { saveDevice, setPushSender } = await import('../src/core/push.ts');

// An expensive response: 100,000 tokens read with Opus, far more than the 5-cent cap.
const costly = async () =>
  ({
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [{ type: 'text', text: 'Fait.' }],
    stop_reason: 'end_turn',
    stop_details: null,
    usage: { input_tokens: 100_000, output_tokens: 10 },
  }) as unknown as BetaMessage;

const sent: Array<{ title: string; body: string; tag?: string }> = [];
before(async () => {
  await loadAgents();
  setPushSender(async (_subscription, payload) => {
    sent.push(JSON.parse(payload));
  });
  saveDevice({ endpoint: 'https://push.example/telephone', keys: { p256dh: 'p', auth: 'a' }, label: 'Android', topics: ['erreur'] });
  saveSettings(getReadyAgent('carnet'), { monthlyBudget: 0.05, enabled: true, schedule: '0 8 * * *' });
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

test('cap exceeded: the next request is refused, the run stops, a single notification per month', async () => {
  const first = await startRun('carnet', { trigger: 'manuel', task: 'Range', claudeCall: costly }).done;
  assert.equal(first.status, 'termine', 'under the cap at the start: it runs to the end');
  assert.ok(agentMonthCost('carnet') > 0.05);

  let calls = 0;
  const blocked = await startRun('carnet', {
    trigger: 'manuel',
    task: 'Encore',
    claudeCall: async () => {
      calls++;
      return costly();
    },
  }).done;
  assert.equal(blocked.status, 'erreur');
  assert.match(blocked.error!, /Monthly cap reached: \$0\.\d\d spent this month, for a cap of \$0\.05/);
  assert.equal(calls, 0, 'no request sent to Claude');
  await flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.title, 'Notebook: cap reached');
  assert.equal(sent[0]!.tag, 'plafond-carnet');

  await startRun('carnet', { trigger: 'manuel', task: 'Et encore', claudeCall: costly }).done;
  await flush();
  assert.equal(sent.length, 1, 'no second notification this month');
});

test('scheduled due time of an agent at its cap: no run created', () => {
  const before = listRuns({ agentId: 'carnet' }).length;
  onSchedule('carnet');
  assert.equal(listRuns({ agentId: 'carnet' }).length, before);
});

test('something new while at the cap: kept for later, started once the cap is raised', async () => {
  saveSettings(getReadyAgent('carnet'), { watch: { tool: 'carnet_chercher', input: { texte: 'course' } } });
  assert.equal((await checkWatch('carnet', { claudeCall: costly })).outcome, 'reference');
  createNote({ scope: 'global', title: 'Course du dimanche', content: '12 km', author: 'moi' });
  const blocked = await checkWatch('carnet', { claudeCall: costly });
  assert.equal(blocked.outcome, 'plafond');
  assert.match(blocked.message!, /Monthly cap reached/);

  saveSettings(getReadyAgent('carnet'), { monthlyBudget: 100 });
  const launched = await checkWatch('carnet', { claudeCall: costly });
  assert.equal(launched.outcome, 'lance', 'the reference had not moved: the new item is still there');
  await new Promise((resolve) => setTimeout(resolve, 50));
});

test('monthly summary: each agent, what it cost and its cap', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerApi } = await import('../src/api.ts');
  const app = Fastify();
  await registerApi(app);
  const res = (await app.inject({ method: 'GET', url: '/api/costs' })).json() as {
    total: number;
    agents: Array<{ id: string; spent: number; budget: number | null; runs: number }>;
  };
  const notebook = res.agents.find((a) => a.id === 'carnet')!;
  assert.equal(notebook.budget, 100);
  assert.ok(notebook.spent > 0.05 && notebook.runs >= 3);
  assert.ok(Math.abs(res.total - res.agents.reduce((sum, a) => sum + a.spent, 0)) < 1e-9);
});
