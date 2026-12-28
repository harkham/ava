// Reminders: when they go out, what they do when Ava was off or the phone cannot be reached, and which ones wait for
// your approval. Fake Claude, fake phone services, made-up numbers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, mock, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-reminders-'));
process.env.FUSEAU = 'Europe/Paris';

/** What went to the phone services; line: whether they answer. */
const phone: Array<{ path: string; body: Record<string, any> }> = [];
let line: 'up' | 'down' | 'refused' = 'up';
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  assert.ok(['api.elevenlabs.io', 'api.twilio.com'].includes(url.hostname), `unexpected request to ${url}`);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (line === 'down') return json({}, 503);
  if (init?.method === 'POST') {
    const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : JSON.parse(String(init.body));
    if (url.pathname.endsWith('/agents/create')) return json({ agent_id: 'agent_ava' });
    if (line === 'refused') return json({ message: 'Refused', detail: { message: 'Refused' } }, 400);
    phone.push({ path: url.pathname, body });
    return json(url.pathname.endsWith('/Messages.json') ? { sid: 'SM1', status: 'queued', price: null, error_code: null } : { success: true, message: 'ok', conversation_id: 'conv1', callSid: 'CA1' });
  }
  if (url.pathname.endsWith('/phone-numbers')) return json([{ phone_number: '+33100000001', label: 'Ava', phone_number_id: 'num1', provider: 'twilio', assigned_agent: null }]);
  if (url.pathname.includes('/conversations/')) {
    return json({ status: 'done', transcript: [{ role: 'user', message: 'Thank you.', time_in_call_secs: 2 }], analysis: { transcript_summary: 'Reminded.' }, metadata: { call_duration_secs: 9, phone_call: { call_result: 'answered' } } });
  }
  return json({ sid: 'SM1', status: 'sent', price: null, error_code: null });
}) as typeof fetch;

const { default: Fastify } = await import('fastify');
const { registerActivityApi } = await import('../src/api-activity.ts');
const { registerRemindersApi } = await import('../src/api-reminders.ts');
const { getApproval, listApprovals } = await import('../src/core/approvals.ts');
const { createConversation, markExposed } = await import('../src/core/conversations.ts');
const { dailyText, dailyView } = await import('../src/core/daily.ts');
const { db } = await import('../src/core/db.ts');
const { savePhoneState, saveNotificationPrefs } = await import('../src/core/hive-settings.ts');
const { recentCalls, timing } = await import('../src/core/phone.ts');
const { listNotifications, saveDevice, setDeviceTopics, setPushSender } = await import('../src/core/push.ts');
const { loadAgents } = await import('../src/core/registry.ts');
const { getReminder, pendingReminders, sendDueReminders, sentReminders, setReminder } = await import('../src/core/reminders.ts');
const { acceptApproval, directDelay, leavesIn, rejectApproval, startRun } = await import('../src/core/runner.ts');
const { stopSchedules } = await import('../src/core/scheduler.ts');
const { setSecret } = await import('../src/core/vault.ts');

const app = Fastify();
await registerRemindersApi(app);
await registerActivityApi(app);

const SETTINGS = {
  numberId: 'num1', number: '+33100000001', voiceId: 'v1', voiceName: 'Louise', language: 'en', introduction: 'Hello, I am Camille’s AI assistant.', maxMinutes: 5, smsSender: 'Camille',
  smsSignature: '', monthlyBudget: 10, countries: ['FR'], directChat: false, anyChatCall: false, ownNumber: '+33199000004', smsToMe: false, contacts: [],
};
const pushed: Array<{ title: string; body: string; url: string; tag?: string }> = [];
let device: string;
/** 28 December 2026, at this time in Paris (UTC+1). */
const paris = (clock: string) => new Date(`2026-12-28T${clock}:00+01:00`);
const at = (clock: string) => mock.timers.setTime(paris(clock).getTime());
const add = (text: string, clock: string, channel: 'notification' | 'sms' | 'call' = 'notification') => setReminder({ text, channel, due: paris(clock) }, null);

const message = (stop: string, content: unknown[]) =>
  ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content, stop_reason: stop, stop_details: null, usage: { input_tokens: 1, output_tokens: 1 } }) as unknown as BetaMessage;
/** You write this in the chat, and Ava calls these tools: what she gets back, and the requests left. */
async function chat(task: string, calls: Array<[string, unknown]>, { exposed = false } = {}) {
  let n = 0;
  const results: string[] = [];
  const claudeCall = async (params: ClaudeParams) => {
    if (n > 0) results.push(String((params.messages.at(-1)!.content as Array<{ content: string }>)[0]!.content));
    const call = calls[n++];
    return call ? message('tool_use', [{ type: 'tool_use', id: `t${n}`, name: call[0], input: call[1] }]) : message('end_turn', [{ type: 'text', text: 'Noted.' }]);
  };
  const { id } = createConversation('hive', task);
  if (exposed) markExposed(id);
  const run = await startRun('hive', { trigger: 'chat', task, conversationId: id, claudeCall }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  return { results, approvals: listApprovals('en_attente').filter((a) => a.run_id === run.id) };
}

before(async () => {
  // Only the clock is fake: the timers of the calls and of the requests still run.
  mock.timers.enable({ apis: ['Date'], now: paris('12:00') });
  timing.poll = 5;
  await loadAgents();
  setSecret('phone.elevenlabs', 'made-up-key');
  setSecret('phone.twilio', 'made-up-secret');
  setPushSender(async (_subscription, payload) => void pushed.push(JSON.parse(payload)));
  device = saveDevice({ endpoint: 'https://push.example/phone', keys: { p256dh: 'p', auth: 'a' }, label: 'Android', topics: ['reminder', 'agent'] }).id;
});
after(() => {
  stopSchedules();
  globalThis.fetch = realFetch;
});
beforeEach(() => {
  at('12:00');
  line = 'up';
  pushed.length = phone.length = 0;
  for (const a of listApprovals('en_attente')) rejectApproval(a.id);
  db().exec('DELETE FROM reminders; DELETE FROM notifications; DELETE FROM phone_calls; DELETE FROM sms_sent');
  savePhoneState({ settings: SETTINGS, twilio: { account: `AC${'0'.repeat(32)}`, key: `SK${'1'.repeat(32)}` } });
  setDeviceTopics(device, ['reminder', 'agent']);
  saveNotificationPrefs({ quiet: { from: '20:00', to: '07:00' }, group: true, daily: null });
});

test('a reminder goes out at its time, once, even during quiet hours', async () => {
  const late = add('Take out the bins', '21:30');
  add('Call the plumber', '14:00');
  await sendDueReminders(paris('13:59'));
  assert.equal(pushed.length, 0);
  await sendDueReminders(paris('14:00'));
  await sendDueReminders(paris('14:01'));
  assert.deepEqual(pushed.map((m) => [m.title, m.body]), [['Reminder', 'Call the plumber']]);
  await sendDueReminders(paris('21:30'));
  assert.deepEqual([pushed[1]!.body, pushed[1]!.url], ['Take out the bins', `#/reminders/${late.id}`]);
  assert.equal(pendingReminders().length, 0);
  assert.equal(listNotifications().length, 2, 'also kept in Notifications');
});

test('Ava was off: the reminder arrives with its planned time, without a call hours later', async () => {
  const call = add('Take the train', '13:00', 'call');
  await sendDueReminders(paris('16:00'));
  await sendDueReminders(paris('16:01'));
  assert.deepEqual([pushed.length, pushed[0]!.title, phone.length], [1, 'Reminder, planned on 2026-12-28 13:00', 0]);
  assert.match(getReminder(call.id)!.problem!, /Ava was off/);
});

test('an SMS or a call goes with the notification, to your own phone, once', async () => {
  add('Take your medicine', '14:00', 'sms');
  const call = add('Leave for the station', '14:00', 'call');
  await sendDueReminders(paris('14:00'));
  await sendDueReminders(paris('14:01'));
  assert.deepEqual(pushed.map((m) => m.body), ['Take your medicine', 'Leave for the station']);
  const [sms, dialled, ...more] = phone;
  assert.equal(more.length, 0);
  assert.deepEqual([sms!.body.To, sms!.body.Body], ['+33199000004', 'Take your medicine']);
  assert.equal(dialled!.body.to_number, '+33199000004');
  assert.match(JSON.stringify(dialled!.body), /Here is your reminder: Leave for the station/);
  // You were on the phone: no report comes on top.
  for (let i = 0; i < 100 && recentCalls()[0]!.status !== 'done'; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual([recentCalls()[0]!.status, recentCalls()[0]!.reminder_id, pushed.length], ['done', call.id, 2]);
});

test('the service does not answer: tried again for a while, then said; a refusal is said at once', async () => {
  line = 'down';
  const reminder = add('Leave for the station', '14:00', 'call');
  await sendDueReminders(paris('14:00'));
  await sendDueReminders(paris('14:05'));
  assert.equal(pushed.length, 1, 'only the reminder itself');
  assert.equal(getReminder(reminder.id)!.done_at, null);
  await sendDueReminders(paris('14:16'));
  await sendDueReminders(paris('14:17'));
  assert.deepEqual(pushed.map((m) => m.title), ['Reminder', 'The call of your reminder did not go out']);

  line = 'refused';
  add('Take your medicine', '15:00', 'sms');
  await sendDueReminders(paris('15:00'));
  await sendDueReminders(paris('15:01'));
  assert.equal(pushed.at(-1)!.title, 'The SMS of your reminder did not go out');
  assert.equal(pushed.length, 4);
});

test('a notification that no device received is tried again, without holding back the others', async () => {
  const arrives = async (_subscription: unknown, payload: string) => void pushed.push(JSON.parse(payload));
  const first = add('First', '14:00');
  add('Second', '14:00');
  let down = true;
  setPushSender(async (subscription, payload) => {
    if (down && JSON.parse(payload).body === 'First') throw new Error('no network');
    await arrives(subscription, payload);
  });
  await sendDueReminders(paris('14:00'));
  assert.deepEqual(pushed.map((m) => m.body), ['Second']);
  down = false;
  await sendDueReminders(paris('14:01'));
  await sendDueReminders(paris('14:02'));
  assert.deepEqual(pushed.map((m) => m.body), ['Second', 'First']);
  assert.equal(listNotifications().length, 2, 'only once in Notifications');
  assert.equal(getReminder(first.id)!.problem, null);

  setPushSender(async () => { throw new Error('no network'); });
  const lost = add('Third', '15:00');
  for (const clock of ['15:00', '15:01', '15:15', '15:16']) await sendDueReminders(paris(clock));
  assert.match(getReminder(lost.id)!.problem!, /No device received the notification/);
  setPushSender(arrives);
});

test('from the chat: set right away, even after outside content; the day and the time come back', async () => {
  const { results, approvals } = await chat('Remind me to call the dentist', [
    ['reminder_set', { text: 'Call the dentist', at: '2026-12-28 17:30' }],
    ['reminder_set', { text: 'Check the oven', in_minutes: 20 }],
    ['reminder_set', { text: 'Too late', at: '2026-12-28 09:00' }],
    ['reminder_set', { text: 'When?' }],
    ['reminder_set', { text: 'No such day', at: '2026-02-30 09:00' }],
    ['reminder_list', {}],
  ], { exposed: true });
  assert.equal(approvals.length, 0);
  assert.match(results[0]!, /"when": "Monday 2026-12-28 17:30"/);
  assert.match(results[1]!, /"when": "Monday 2026-12-28 12:20"/);
  assert.match(results[2]!, /This time has passed: it is Monday 2026-12-28 12:00/);
  assert.match(results[3]!, /Give a date and a time, or a number of minutes/);
  assert.match(results[4]!, /Invalid date/);
  assert.deepEqual(pendingReminders().map((r) => [r.text, r.agent_id]), [['Check the oven', 'hive'], ['Call the dentist', 'hive']]);

  // Cancelling loses something: after outside content, it waits for you.
  const [oven] = pendingReminders();
  await chat('Not the oven', [['reminder_cancel', { id: oven!.id }]]);
  assert.equal(getReminder(oven!.id), undefined);
  const [dentist] = pendingReminders();
  const held = await chat('And the dentist?', [['reminder_cancel', { id: dentist!.id }]], { exposed: true });
  assert.match(held.approvals[0]!.summary!, /Cancel the reminder of Monday 2026-12-28 17:30: “Call the dentist”/);
  assert.equal(pendingReminders().length, 1);

  setDeviceTopics(device, ['agent']);
  const { results: alone } = await chat('Remind me', [['reminder_set', { text: 'Water the plants', in_minutes: 5 }]]);
  assert.match(alone[0]!, /No device receives the reminders/);
});

test('an SMS or a call waits for your approval, unless you let them leave; “in 20 minutes” counts from the request', async () => {
  const wanted = { text: 'Check the oven', in_minutes: 20, channel: 'call' };
  const { approvals: [asked] } = await chat('Call me in 20 minutes', [['reminder_set', wanted]]);
  assert.match(asked!.summary!, /Reminder on Monday 2026-12-28 12:20, with a call to your phone: “Check the oven”/);
  assert.deepEqual([leavesIn(asked!.id), pendingReminders().length], [null, 0]);
  at('12:05');
  await acceptApproval(asked!.id);
  assert.equal(pendingReminders()[0]!.due_at, paris('12:20').toISOString());
  assert.equal(phone.length, 0, 'the call is for 12:20');

  // Accepted too late: nothing is set, and the request says why.
  at('12:00');
  const { approvals: [forgotten] } = await chat('Call me in 20 minutes', [['reminder_set', wanted]]);
  at('13:00');
  await assert.rejects(acceptApproval(forgotten!.id), /This time has passed/);
  assert.equal(getApproval(forgotten!.id)!.status, 'echec');

  // The SMS to yourself leave without asking: so do those of the reminders, up to the same number.
  at('12:00');
  db().exec('DELETE FROM reminders');
  savePhoneState({ settings: { ...SETTINGS, smsToMe: true } });
  const sms = (minutes: number): [string, unknown] => ['reminder_set', { text: 'Medicine', in_minutes: minutes, channel: 'sms' }];
  const many = await chat('An SMS every minute', Array.from({ length: 11 }, (_, i) => sms(i + 1)));
  assert.deepEqual([pendingReminders().length, many.approvals.length], [10, 1]);

  // Asked for in the chat: they leave by themselves after a few seconds, two in the same message too.
  db().exec('DELETE FROM reminders');
  savePhoneState({ settings: { ...SETTINGS, directChat: true } });
  directDelay.ms = 10;
  await chat('Call me at 2 pm and at 3 pm', [['reminder_set', { text: 'One', at: '2026-12-28 14:00', channel: 'call' }], ['reminder_set', { text: 'Two', at: '2026-12-28 15:00', channel: 'call' }]]);
  for (let i = 0; i < 100 && pendingReminders().length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(pendingReminders().map((r) => r.text), ['One', 'Two']);
});

test('without your own number, an SMS or a call is refused when it is asked, not at the time', async () => {
  savePhoneState({ settings: { ...SETTINGS, ownNumber: '' } });
  const { results, approvals } = await chat('Call me at 2 pm', [['reminder_set', { text: 'One', at: '2026-12-28 14:00', channel: 'call' }]]);
  assert.match(results[0]!, /has not saved their own number/);
  assert.equal(approvals.length, 0);
});

test('its page: add, set again, delete; also in the calendar and in the message of the day', async () => {
  const call = async (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: Record<string, unknown>) => {
    const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    return { status: response.statusCode, body: response.json() as Record<string, any> };
  };
  const added = await call('POST', '/api/reminders', { text: ' Water the plants ', at: paris('18:00').toISOString() });
  assert.deepEqual([added.body.pending.map((r: { text: string }) => r.text), added.body.reachable, added.body.channels], [['Water the plants'], true, { sms: true, call: true }]);
  assert.equal((await call('POST', '/api/reminders', { text: 'Late', at: paris('08:00').toISOString() })).status, 400);
  assert.equal((await call('POST', '/api/reminders', { text: '', inMinutes: 5 })).status >= 400, true);

  const view = dailyView();
  assert.deepEqual(view.reminders.map((r) => r.text), ['Water the plants']);
  assert.match(dailyText(), /Reminder, .*: Water the plants/);
  const calendar = await call('GET', `/api/calendar?start=${paris('00:00').toISOString()}&end=${paris('23:59').toISOString()}`);
  assert.deepEqual(calendar.body.reminders.map((r: { text: string }) => r.text), ['Water the plants']);

  const [{ id }] = added.body.pending;
  assert.equal((await call('DELETE', `/api/reminders/${id}`)).body.pending.length, 0);
  assert.equal((await call('DELETE', `/api/reminders/${id}`)).status, 404);
});

test('the last fifty sent are kept, and those that wait are limited', async () => {
  for (let i = 0; i < 60; i++) add(`n°${i}`, '14:00');
  await sendDueReminders(paris('14:00'));
  assert.equal(sentReminders(100).length, 50);
  for (let i = 0; i < 100; i++) add(`n°${i}`, '15:00');
  assert.throws(() => add('one more', '15:00'), /100 reminders are already waiting/);
});
