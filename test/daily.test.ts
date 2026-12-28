// The message of the day: when it goes out, what it says, what it replaces, and the answer you give to it. No model is
// called to write it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, mock, test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-quotidien-'));
process.env.FUSEAU = 'Europe/Paris';

const { default: Fastify } = await import('fastify');
const { registerActivityApi } = await import('../src/api-activity.ts');
const { createApproval } = await import('../src/core/approvals.ts');
const { aboutOf, conversationFor, createConversation } = await import('../src/core/conversations.ts');
const { dailySoon, dailyText, dailyView, sendDaily } = await import('../src/core/daily.ts');
const { db } = await import('../src/core/db.ts');
const { dailyState, saveDailyState, saveNotificationPrefs } = await import('../src/core/hive-settings.ts');
const { flushHeld, saveDevice, sendPush, setDeviceTopics, setPushSender } = await import('../src/core/push.ts');
const { createAgent, loadAgents } = await import('../src/core/registry.ts');
const { stopSchedules } = await import('../src/core/scheduler.ts');

const sent: Array<{ title: string; body: string; url: string; tag?: string }> = [];
/** 27 December 2026, at this time in Paris (UTC+1). */
const paris = (clock: string, day = '2026-12-27') => new Date(`${day}T${clock}:00+01:00`);
const run = (agentId: string, at: string, result: string | null, extra: { status?: string; error?: string; trigger?: string; dryRun?: number } = {}) =>
  Number(db()
    .prepare('INSERT INTO runs (agent_id, trigger, task, status, result, error, dry_run, cost_usd, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0.02, ?, ?)')
    .run(agentId, extra.trigger ?? 'planifie', 'La tâche.', extra.status ?? 'termine', result, extra.error ?? null, extra.dryRun ?? 0, at, at).lastInsertRowid);
const quiet = { quiet: { from: '22:00', to: '07:00' }, group: true, daily: '07:30' };
let device: string;

before(async () => {
  // Sending reads the clock too (quiet hours): without this, the result would depend on when the tests run.
  mock.timers.enable({ apis: ['Date'], now: paris('12:00') });
  await loadAgents();
  setPushSender(async (_subscription, payload) => void sent.push(JSON.parse(payload)));
  device = saveDevice({ endpoint: 'https://push.example/telephone', keys: { p256dh: 'p', auth: 'a' }, label: 'Android', topics: ['daily', 'agent', 'erreur'] }).id;
  for (const [id, name] of [['offres', 'Offres'], ['coach', 'Coach'], ['briefing', 'Briefing']]) {
    await createAgent({ id: id!, name: name!, description: 'Un agent.', harness: 'modele', instructions: 'Travaille.' });
  }
});
after(() => stopSchedules());
beforeEach(() => {
  sent.length = 0;
  setDeviceTopics(device, ['daily', 'agent', 'erreur']);
  db().exec('DELETE FROM notifications; DELETE FROM runs; DELETE FROM approvals');
  saveNotificationPrefs({ quiet: null, group: true, daily: '07:30' });
  // The message of the day before.
  saveDailyState({ day: '2026-12-26', at: paris('07:30', '2026-12-26').toISOString(), since: paris('07:30', '2026-12-25').toISOString() });
});

test('one message a day, at the chosen time, with what is new since the one before', async () => {
  run('offres', '2026-12-25T06:00:00.000Z', '## Offres\n- Boulanger à Lyon');
  run('offres', '2026-12-26T18:00:00.000Z', '## Offres\n- Boulanger à Lyon\n- **Pâtissier** à [Nice](https://nice.example)');
  run('coach', '2026-12-26T19:00:00.000Z', null, { status: 'erreur', error: 'Réponse coupée.' });
  // Neither the chat nor the simulations.
  run('coach', '2026-12-26T20:00:00.000Z', 'Essai', { dryRun: 1 });
  run('hive', '2026-12-26T20:00:00.000Z', 'Bonjour', { trigger: 'chat' });

  assert.equal(await sendDaily(paris('07:29')), false);
  assert.equal(await sendDaily(paris('07:30')), true);
  assert.deepEqual(sent.map(({ title, body, url }) => ({ title, body, url })), [
    { title: 'Your message of the day', body: 'New: Offres\nFailed: Coach', url: '#/daily' },
  ]);
  assert.equal(await sendDaily(paris('07:31')), false, 'only once');
  assert.equal(sent.length, 1);

  const view = dailyView();
  assert.equal(view.since, paris('07:30', '2026-12-26').toISOString());
  assert.deepEqual(view.news.map((n) => [n.agentName, n.status, n.highlights, n.unchanged, n.error]), [
    ['Coach', 'erreur', [], false, 'Réponse coupée.'],
    // Only what the report before did not say, without its formatting.
    ['Offres', 'termine', ['Pâtissier à Nice'], false, null],
  ]);
  assert.ok(Math.abs(view.spent - 0.08) < 1e-9);
});

test('nothing to say: nothing is sent, and the page keeps the previous message', async () => {
  run('offres', '2026-12-25T06:00:00.000Z', '- Boulanger à Lyon');
  run('offres', '2026-12-26T18:00:00.000Z', '- Boulanger à Lyon');
  const before = dailyState()!;
  assert.equal(await sendDaily(paris('07:30')), false, 'the same report as the day before is not news');
  assert.equal(sent.length, 0);
  assert.deepEqual(dailyState(), { ...before, day: '2026-12-27' });
});

test('a decision is enough for a message; the title counts them', async () => {
  createApproval({ runId: null, agentId: 'offres', tool: 'mail_envoyer', input: {}, summary: 'Envoyer la candidature' });
  createApproval({ runId: null, agentId: 'offres', tool: 'mail_envoyer', input: {}, summary: 'Relancer' });
  assert.equal(await sendDaily(paris('07:30')), true);
  assert.equal(sent[0]!.title, 'Your message of the day: 2 decisions');
});

test('Ava was off: the message goes out late, but no longer in the afternoon', async () => {
  run('offres', '2026-12-26T18:00:00.000Z', 'Du nouveau.');
  assert.equal(await sendDaily(paris('11:31')), false);
  assert.equal(await sendDaily(paris('11:30')), true);
});

test('just installed or updated: nothing right away, the first message is the next day’s', async () => {
  db().prepare("DELETE FROM hive_settings WHERE key = 'daily'").run();
  run('offres', '2026-12-27T18:00:00.000Z', 'Du nouveau.');
  assert.equal(await sendDaily(paris('08:00')), false);
  assert.equal(await sendDaily(paris('07:30', '2026-12-28')), true);
});

test('what was held during the night comes with the message, not in another notification before it', async () => {
  saveNotificationPrefs({ ...quiet, quiet: { from: '00:00', to: '23:59' } });
  await sendPush('agent', { title: 'Coach: Séance de demain', body: 'Repos conseillé.', url: '#/runs/1' });
  assert.equal(sent.length, 0);
  saveNotificationPrefs(quiet);
  assert.equal(await sendDaily(paris('06:59')), false);
  assert.equal(dailySoon(paris('07:00')), true, 'the summary waits');
  assert.equal(await sendDaily(paris('07:30')), true);
  assert.equal(sent[0]!.body, 'Coach: Séance de demain');
  assert.equal(await flushHeld(), 0);
  assert.equal(sent.length, 1);

  // A device that does not receive the message still needs the summary.
  saveDailyState({ ...dailyState()!, day: '' });
  setDeviceTopics(device, ['agent']);
  assert.equal(dailySoon(paris('07:00')), false);
});

test('quiet hours go on after the chosen time: the message waits for their end', async () => {
  saveNotificationPrefs({ quiet: { from: '22:00', to: '08:00' }, group: true, daily: '07:30' });
  run('offres', '2026-12-26T18:00:00.000Z', 'Du nouveau.');
  assert.equal(await sendDaily(paris('07:30')), false);
  assert.equal(await sendDaily(paris('08:00')), true);
});

test('the text of the Briefing agent comes first, and it is not one of the news', async () => {
  const id = run('briefing', '2026-12-27T06:20:00.000Z', '**Deux choses** ce matin.');
  run('offres', '2026-12-26T18:00:00.000Z', 'Du nouveau.');
  assert.equal(await sendDaily(paris('07:30')), true);
  const view = dailyView();
  assert.deepEqual(view.briefing, { runId: id, text: '**Deux choses** ce matin.', at: '2026-12-27T06:20:00.000Z' });
  assert.deepEqual(view.news.map((n) => n.agentId), ['offres']);
});

test('answering: Ava has the message in front of her, as data from outside', async () => {
  const id = run('offres', '2026-12-26T18:00:00.000Z', '- Pâtissier à Nice');
  createApproval({ runId: null, agentId: 'offres', tool: 'mail_envoyer', input: {}, summary: 'Envoyer la candidature' });
  await sendDaily(paris('07:30'));
  const text = dailyText();
  assert.match(text, /## Waiting for the user’s decision\n- Request #\d+ from Offres: Envoyer la candidature/);
  assert.match(text, new RegExp(`- Offres, run ${id}, .+: Pâtissier à Nice`));
  const conversation = createConversation('hive', 'Refuse la première.', { day: text });
  assert.deepEqual(aboutOf(conversation.id), { runId: null, agentId: '', agentName: 'Ava', task: '', report: text, startedAt: conversation.created_at });
  assert.equal(conversationFor(conversation.id).about?.report, text);
  assert.equal(aboutOf(createConversation('hive', 'Bonjour').id), null);
});

test('the time is chosen in the settings: already past today, it counts from tomorrow', async () => {
  const app = Fastify();
  await registerActivityApi(app);
  const put = async (daily: string | null) => (await app.inject({ method: 'PUT', url: '/api/settings/notifications', payload: { quiet: null, group: true, daily } })).json();
  assert.equal((await put(null)).daily, null);
  run('offres', new Date().toISOString(), 'Du nouveau.');
  assert.equal(await sendDaily(paris('07:30')), false, 'turned off');
  assert.equal((await put('00:00')).daily, '00:00');
  assert.equal(await sendDaily(), false);
  assert.equal(sent.length, 0);
  assert.equal((await app.inject({ url: '/api/daily' })).json().time, '00:00');
});
