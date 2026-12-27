// Report comparison, statistics, calendar, favorites, logs, quiet hours for notifications and trimming of long
// conversations. No network calls.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { BetaMessageParam } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-suivi-'));

const { default: Fastify } = await import('fastify');
const { db } = await import('../src/core/db.ts');
const { loadAgents, getReadyAgent } = await import('../src/core/registry.ts');
const { finishRun, insertRun } = await import('../src/core/runs.ts');
const { listEvents, recordEvent } = await import('../src/core/journal.ts');
const { compareRun, diffLines } = await import('../src/core/compare.ts');
const { compactHistory } = await import('../src/core/history.ts');
const { purgeJournals } = await import('../src/core/retention.ts');
const { saveJournalDays, saveNotificationPrefs } = await import('../src/core/hive-settings.ts');
const { flushHeld, isQuiet, listNotifications, saveDevice, sendPush, setPushSender } = await import('../src/core/push.ts');
const { saveSettings } = await import('../src/core/settings.ts');
const { refreshSchedules, stopSchedules } = await import('../src/core/scheduler.ts');
const { registerActivityApi } = await import('../src/api-activity.ts');
const { reportsTools } = await import('../src/tools/reports.ts');

const app = Fastify();
await registerActivityApi(app);
const get = async (url: string) => (await app.inject({ method: 'GET', url })).json();
const report = (result: string, options: { agent?: string; dryRun?: boolean; error?: string } = {}) => {
  const id = insertRun({ agentId: options.agent ?? 'carnet', trigger: 'planifie', task: 'Le point', dryRun: options.dryRun ?? false });
  finishRun(id, options.error ? 'erreur' : 'termine', result, options.error ?? null);
  return id;
};
before(loadAgents);
after(stopSchedules);

test('comparison: what is new and what is gone, without counting the formatting', () => {
  assert.deepEqual(
    diffLines('# Titre\n- Un\n- Deux\n', '# Titre\n\n* **Un**\n* Trois')!.map((l) => `${l.kind} ${l.text}`),
    ['commun # Titre', 'commun * **Un**', 'retrait - Deux', 'ajout * Trois'],
  );
  // A value that changes is not formatting, and neither is a sign.
  assert.equal(diffLines('Solde 12', 'Solde 13')!.length, 2);
  assert.equal(diffLines('-5 °C', '5 °C')!.length, 2);
  assert.equal(diffLines('a\n'.repeat(3000), 'b\n'.repeat(3000)), null, 'too long: no comparison');

  const first = report('- A');
  assert.equal(compareRun(first), null, 'nothing before');
  report('- Simulation', { dryRun: true });
  report('- Échec', { error: 'en panne' });
  report('- Autre agent', { agent: 'courrier' });
  const second = compareRun(report('- A\n- B'))!;
  assert.equal(second.previous.id, first, 'not a simulation, nor a failure, nor another agent');
  assert.deepEqual([second.added, second.removed], [1, 0]);
});

test('Reports package: only the other agents, failures included, without the simulations', async () => {
  const [recent, read] = reportsTools;
  const ctx = { agentId: 'courrier' } as never;
  const seen = (await recent!.run({ heures: 24 } as never, ctx)) as { executions: Array<{ agent: string; erreur?: string; rapport: string }> };
  assert.ok(seen.executions.every((e) => e.agent !== 'Mail'));
  assert.ok(seen.executions.some((e) => e.erreur === 'en panne'));
  assert.ok(!JSON.stringify(seen).includes('Simulation'));
  assert.throws(() => read!.run({ numero: 9999 } as never, ctx), /No report/);
});

test('statistics, calendar and favorites', async () => {
  const stats = await get('/api/statistics?days=7');
  assert.equal(stats.days.length, 7);
  assert.ok(stats.days.at(-1).runs >= 5);
  assert.equal(stats.agents.find((a: { id: string }) => a.id === 'carnet').errors, 1);

  saveSettings(getReadyAgent('carnet'), { enabled: true, schedule: '0 8 * * *' });
  refreshSchedules();
  const start = new Date(Date.now() - 86_400_000).toISOString();
  const end = new Date(Date.now() + 5 * 86_400_000).toISOString();
  const calendar = await get(`/api/calendar?start=${start}&end=${end}`);
  assert.equal(calendar.upcoming[0].name, 'Notebook');
  assert.equal(calendar.upcoming[0].at.length, 5);
  assert.ok(calendar.past.length >= 5);
  assert.equal((await app.inject({ url: `/api/calendar?start=${start}&end=${new Date(Date.now() + 90 * 86_400_000).toISOString()}` })).statusCode, 400);

  assert.equal((await app.inject({ method: 'PUT', url: '/api/favorites/agent/inconnu' })).statusCode, 404);
  await app.inject({ method: 'PUT', url: '/api/favorites/agent/carnet' });
  assert.deepEqual(await get('/api/favorites'), [{ kind: 'agent', id: 'carnet' }]);
  await app.inject({ method: 'DELETE', url: '/api/favorites/agent/carnet' });
  assert.deepEqual(await get('/api/favorites'), []);
});

test('logs: everything is kept without a setting; then the old details go, the report stays', () => {
  const old = report('Vieux rapport');
  const recent = report('Rapport récent');
  for (const id of [old, recent]) {
    recordEvent(id, 'debut', 'Début');
    recordEvent(id, 'requete_claude', 'Requête', { gros: 'x'.repeat(100) });
  }
  db().prepare('UPDATE runs SET ended_at = ? WHERE id = ?').run(new Date(Date.now() - 40 * 86_400_000).toISOString(), old);
  assert.equal(purgeJournals(), 0);
  saveJournalDays(30);
  assert.equal(purgeJournals(), 1);
  assert.equal(purgeJournals(), 0, 'only once');
  assert.deepEqual(listEvents(old).map((e) => e.title), ['Début', 'Log details deleted (kept for 30 days)']);
  assert.equal(listEvents(recent).length, 2);
  assert.equal(db().prepare('SELECT result FROM runs WHERE id = ?').get(old)!.result, 'Vieux rapport');
  saveJournalDays(null);
});

const pushed: Array<{ title: string; body: string }> = [];
beforeEach(() => {
  pushed.length = 0;
});
test('quiet hours: urgent messages and decisions get through, the rest arrives in one summary; a repeated error is sent only once', async () => {
  setPushSender(async (_s, payload) => pushed.push(JSON.parse(payload)));
  saveDevice({ endpoint: 'https://push.example.org/a', keys: { p256dh: 'p', auth: 'a' }, label: 'Téléphone', topics: ['validation', 'erreur', 'agent'] });
  const hour = (h: number) => new Date(Date.UTC(2026, 11, 1, h - 1)); // Paris, in winter
  saveNotificationPrefs({ quiet: { from: '22:00', to: '07:00' }, group: true, daily: null });
  assert.deepEqual([21, 22, 3, 7].map((h) => isQuiet(hour(h))), [false, true, true, false]);
  saveNotificationPrefs({ quiet: { from: '00:00', to: '23:59' }, group: true, daily: null });

  const message = (title: string, extra = {}) => ({ title, body: 'b', url: '#/', ...extra });
  await sendPush('validation', message('Décision'));
  await sendPush('agent', message('Urgent', { urgent: true }));
  assert.equal((await sendPush('agent', message('Info'))).held, true);
  assert.equal((await sendPush('erreur', message('Panne'))).held, true);
  assert.equal((await sendPush('chat', message('Réponse'))).held, true); // a topic the device does not follow
  assert.equal((await sendPush('erreur', message('Panne', { url: '#/runs/2' }))).repeated, true);
  assert.deepEqual(pushed.map((p) => p.title), ['Décision', 'Urgent']);
  assert.equal(await flushHeld(), 0, 'not before the end');

  saveNotificationPrefs({ quiet: null, group: true, daily: null });
  assert.equal(await flushHeld(), 3);
  assert.equal(await flushHeld(), 0);
  assert.equal(pushed.length, 3);
  assert.equal(pushed[2]!.title, '2 notifications during your quiet hours, including 1 error');
  const outage = listNotifications().find((n) => n.title === 'Panne')!;
  assert.deepEqual([outage.repeats, outage.url, outage.held], [1, '#/runs/2', 2]);
});

test('long conversation: old tool results are shortened, the rest is intact', () => {
  const big = 'x'.repeat(5000);
  const turn = (n: number): BetaMessageParam[] => [
    { role: 'user', content: `Question ${n}` },
    { role: 'assistant', content: [
      { type: 'thinking', thinking: '…', signature: 's' },
      { type: 'server_tool_use', id: `s${n}`, name: 'web_search', input: {} },
      { type: 'web_search_tool_result', tool_use_id: `s${n}`, content: [] },
      { type: 'tool_use', id: `t${n}`, name: 'drive_lire', input: {} },
    ] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: big }] },
    { role: 'assistant', content: [{ type: 'text', text: `Réponse ${n}` }] },
  ];
  const history = [1, 2, 3, 4, 5].flatMap(turn);
  assert.equal(compactHistory(history), history, 'below the threshold, nothing changes');
  const light = compactHistory(history, 10_000);
  assert.equal(light.length, history.length);
  assert.deepEqual(light.slice(8), history.slice(8), 'the last three exchanges stay whole');
  assert.deepEqual((light[1]!.content as Array<{ type: string }>).map((b) => b.type), ['tool_use']);
  assert.ok(JSON.stringify(light[2]).length < 900 && JSON.stringify(light[2]).includes('"t1"'));
  assert.deepEqual(light[3]!.content, [{ type: 'text', text: 'Réponse 1' }]);
  assert.deepEqual(compactHistory(light, 10_000), light, 'stable: the cache keeps being used');
});
