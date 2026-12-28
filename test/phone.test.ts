// Calls and SMS (Phone pack), with fake ElevenLabs and Twilio services, a fake Claude and made-up numbers: nobody is
// called, nothing is sent, nothing is billed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-phone-'));

// ---- The two services
interface Request {
  method: string;
  path: string;
  body: Record<string, unknown>;
  auth: string;
}
const requests: Request[] = [];
const sent = (part: string) => requests.filter((r) => r.method !== 'GET' && r.path.includes(part));
type Answer = { status?: number; body?: unknown } | 'silence';
/** What the services answer; each test changes only what it needs. */
let answers: Record<string, () => Answer>;
let calls = 0;
const defaults = (): typeof answers => ({
  'GET /v1/convai/phone-numbers': () => ({ body: [{ phone_number: '+33100000001', label: 'Ava', phone_number_id: 'num1', provider: 'twilio', assigned_agent: null }, { phone_number: '+33100000002', label: 'SIP', phone_number_id: 'num2', provider: 'sip_trunk' }] }),
  'GET /v2/voices': () => ({ body: { voices: [{ voice_id: 'v1', name: 'Louise', labels: { language: 'fr', accent: 'parisian' }, preview_url: 'https://samples.test/louise.mp3', verified_languages: [{ language: 'fr', accent: 'standard' }, { language: 'en', accent: null, preview_url: 'https://samples.test/louise-en.mp3' }] }] } }),
  'POST /v1/convai/agents/create': () => ({ body: { agent_id: 'agent_ava' } }),
  'PATCH /v1/convai/agents/agent_ava': () => ({ body: {} }),
  'POST /v1/convai/twilio/outbound-call': () => ({ body: { success: true, message: 'ok', conversation_id: `conv${++calls}`, callSid: `CA${calls}` } }),
  'GET /v1/convai/conversations': () => ({ body: { status: 'in-progress' } }),
  'GET /Messages.json': () => ({ body: { messages: [] } }),
  'POST /Messages.json': () => ({ body: { sid: 'SM1', status: 'queued', price: null, error_code: null } }),
  'GET /Messages/SM1.json': () => ({ body: { sid: 'SM1', status: 'sent', price: null, error_code: null } }),
  'GET /Calls': () => ({ body: { price: '-0.02' } }),
});
const over = (extra: Record<string, unknown> = {}) => () => ({
  body: {
    status: 'done',
    transcript: [{ role: 'agent', message: 'Hello.', time_in_call_secs: 0 }, { role: 'user', message: 'A table for two at eight, noted.', time_in_call_secs: 4 }, { role: 'agent', message: null, time_in_call_secs: 6 }],
    analysis: { transcript_summary: 'Table booked for two at 8 pm.' },
    metadata: { call_duration_secs: 42, cost_fiat: 0.1, phone_call: { call_result: 'answered' } },
    ...extra,
  },
});

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | globalThis.Request, init?: RequestInit) => {
  const url = new URL(String(input));
  assert.ok(['api.elevenlabs.io', 'api.twilio.com'].includes(url.hostname), `unexpected request to ${url}`);
  const where = url.pathname.replace(/^\/2010-04-01\/Accounts\/[^/]+/, '');
  const method = init?.method ?? 'GET';
  const headers = new Headers(init?.headers);
  const body = init?.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  requests.push({ method, path: where, body, auth: headers.get('xi-api-key') ?? headers.get('authorization') ?? '' });
  const key = Object.keys(answers).filter((k) => `${method} ${where}`.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  assert.ok(key, `no fake answer for ${method} ${where}`);
  const answer = answers[key]!();
  if (answer === 'silence') throw new TypeError('fetch failed');
  return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200 });
}) as typeof fetch;
after(() => {
  globalThis.fetch = realFetch;
});

const { default: Fastify } = await import('fastify');
const { registerPhoneApi } = await import('../src/api-phone.ts');
const { registerApi } = await import('../src/api.ts');
const { db } = await import('../src/core/db.ts');
const { savePhoneState, phoneState } = await import('../src/core/hive-settings.ts');
const { getApproval, listApprovals } = await import('../src/core/approvals.ts');
const { createAgent, loadAgents } = await import('../src/core/registry.ts');
const { createConversation, markExposed } = await import('../src/core/conversations.ts');
const { acceptApproval, directDelay, leavesIn, rejectApproval, startRun } = await import('../src/core/runner.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { accessChoices } = await import('../src/core/tools.ts');
const { getSecret } = await import('../src/core/vault.ts');
const { getCall, purgePhoneDetail, recentCalls, recentSms, resumeCalls, spentThisMonth, timing } = await import('../src/core/phone.ts');
const { isWritten, normalizeNumber, plainSms, readableNumber, smsCount } = await import('../src/core/phone-numbers.ts');
const { phoneCall, phoneCalls, phoneSms } = await import('../src/tools/phone.ts');
import type { ToolContext } from '../src/core/types.ts';

const app = Fastify();
await registerPhoneApi(app);
await registerApi(app);
const api = async (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) => {
  const response = await app.inject({ method, url: `/api/phone${url}`, ...(payload ? { payload: payload as Record<string, unknown> } : {}) });
  return { status: response.statusCode, body: response.json() as Record<string, any>, text: response.body };
};

const TWILIO = { account: `AC${'0'.repeat(32)}`, key: `SK${'1'.repeat(32)}`, secret: 'made-up-twilio-secret' };
const SETTINGS = {
  numberId: 'num1', number: '+33100000001', voiceId: 'v1', voiceName: 'Louise', language: 'fr', introduction: 'Hello, I am Camille’s AI assistant.',
  maxMinutes: 5, smsSender: 'Camille', smsSignature: '', monthlyBudget: 10, countries: ['FR'],
};
const CALL = { number: '01 99 00 00 01', callee: 'Chez Louise', goal: 'Book a table for two tonight at 8 pm.', opening: 'I am calling to book a table.' };

const ctx = {} as ToolContext;

const message = (stop: string, content: unknown[]) =>
  ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content, stop_reason: stop, stop_details: null, usage: { input_tokens: 1, output_tokens: 1 } }) as unknown as BetaMessage;
const asking = (name: string, input: unknown) => async (params: ClaudeParams) =>
  params.messages.length === 1 ? message('tool_use', [{ type: 'tool_use', id: 't1', name, input }]) : message('end_turn', [{ type: 'text', text: 'Asked.' }]);
/** The agent asks for a call or an SMS: the request that waits for you. */
async function request(name: string, input: unknown): Promise<number> {
  const run = await startRun('hotel', { trigger: 'manuel', claudeCall: asking(name, input) }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  const approval = listApprovals('en_attente').find((a) => a.run_id === run.id);
  assert.ok(approval, 'the request waits for you');
  return approval.id;
}
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 300 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(condition(), 'never happened');
};
const noCallRunning = () => !recentCalls().some((c) => c.status === 'running' || c.status === 'starting');

before(async () => {
  timing.poll = 5;
  answers = defaults();
  await loadAgents();
  await createAgent({ id: 'hotel', name: 'Hotel', description: 'Books.', harness: 'modele', instructions: 'x' });
  setAgentToolSettings('hotel', [phoneCall, phoneSms, phoneCalls].map((tool) => ({ key: `pack:phone:${tool.name}`, access: 'validation' as const })));
});
beforeEach(async () => {
  for (const a of listApprovals('en_attente')) rejectApproval(a.id);
  answers = { ...defaults(), 'GET /v1/convai/conversations': over() };
  await until(noCallRunning);
  answers = defaults();
  db().exec('DELETE FROM phone_calls; DELETE FROM sms_sent;');
  assert.equal((await api('PUT', '/elevenlabs', { key: 'made-up-eleven-key' })).status, 200);
  assert.equal((await api('PUT', '/twilio', TWILIO)).status, 200);
  assert.equal((await api('PUT', '/settings', SETTINGS)).status, 200);
  requests.length = 0;
});

// ---- Numbers and texts
test('numbers: written the international way, and refused when they are not certain', () => {
  const fr = { countries: ['FR'], home: 'FR' };
  for (const written of ['01 99 00 00 01', '+33 1 99 00 00 01', '0033199000001', '+33 (0)1.99.00.00.01', '01-99-00-00-01']) assert.equal(normalizeNumber(written, fr), '+33199000001', written);
  assert.equal(readableNumber('+33199000001'), '+33 1 99 00 00 01');
  assert.equal(normalizeNumber('+1 555 010 0001', { countries: ['US'] }), '+15550100001');
  // No country known, another country, too short, premium rate, emergency, not a number.
  assert.throws(() => normalizeNumber('01 99 00 00 01', { countries: ['FR', 'BE'] }), /country code/);
  assert.throws(() => normalizeNumber('+32 2 555 00 01', fr), /Allowed countries: France/);
  assert.throws(() => normalizeNumber('+7 900 000 00 00', fr), /Allowed countries/);
  assert.throws(() => normalizeNumber('01 99 00 00', fr), /not complete/);
  assert.throws(() => normalizeNumber('112', fr), /country code/);
  assert.throws(() => normalizeNumber('+33 112', fr), /not complete/);
  assert.throws(() => normalizeNumber('08 99 00 00 01', fr), /Premium-rate/);
  assert.throws(() => normalizeNumber('+1 809 555 0001', { countries: ['US'] }), /Premium-rate/);
  assert.throws(() => normalizeNumber('call Louise', fr), /not a phone number/);
});

test('SMS: plain characters, and the count of what is billed', () => {
  assert.equal(plainSms('« L’été » – déjà…'), '"L\'été" - déjà...');
  assert.equal(smsCount('x'.repeat(160)), 1);
  assert.equal(smsCount('x'.repeat(161)), 2);
  assert.equal(smsCount('é'.repeat(160)), 1);
  assert.equal(smsCount(`${'x'.repeat(159)}€`), 2, 'the euro sign counts double');
  assert.equal(smsCount('ê'.repeat(70)), 1);
  assert.equal(smsCount('ê'.repeat(71)), 2);
});

// ---- Settings
test('keys: checked before being kept, in the vault, never sent back', async () => {
  const view = await api('GET', '');
  assert.equal(view.body.eleven, true);
  assert.equal(view.body.twilio, TWILIO.account);
  assert.deepEqual(view.body.missing, { calls: null, sms: null });
  for (const secret of ['made-up-eleven-key', TWILIO.secret, TWILIO.key]) assert.ok(!view.text.includes(secret));

  answers['GET /v1/convai/phone-numbers'] = () => ({ status: 401, body: { detail: { message: 'Invalid API key' } } });
  const refused = await api('PUT', '/elevenlabs', { key: 'another-made-up-key' });
  assert.equal(refused.status, 502);
  assert.match(refused.text, /Invalid API key/);
  assert.equal(getSecret('phone.elevenlabs'), 'made-up-eleven-key');
  // Not an API key.
  assert.match((await api('PUT', '/twilio', { ...TWILIO, key: TWILIO.account })).text, /starts with SK/);

  assert.equal((await api('DELETE', '/twilio')).body.missing.sms, 'the Twilio key');
  const without = await api('DELETE', '/elevenlabs');
  assert.equal(without.body.missing.calls, 'the ElevenLabs key');
  assert.equal(without.body.settings.numberId, null);
  assert.equal(getSecret('phone.elevenlabs'), undefined);
});

test('the account: the Twilio numbers and the voices, with their accent and a recording in each language', async () => {
  const { body } = await api('GET', '/account');
  assert.deepEqual(body.numbers, [{ id: 'num1', number: '+33100000001', label: 'Ava', answeredBy: null, readable: '+33 1 00 00 00 01', country: 'FR' }]);
  assert.deepEqual(body.voices[0].languages, [
    { language: 'fr', accent: 'parisian', sample: 'https://samples.test/louise.mp3' },
    { language: 'en', accent: null, sample: 'https://samples.test/louise-en.mp3' },
  ]);
  assert.equal(body.voices[0].sample, 'https://samples.test/louise.mp3');
});

test('the voice at ElevenLabs: closed to the public, one call at a time, updated only when the settings change', async () => {
  savePhoneState({ agentId: null, agentPrint: null });
  await api('PUT', '/settings', SETTINGS);
  const [created] = sent('/agents/create');
  const config = created!.body as any;
  assert.equal(config.platform_settings.auth.enable_auth, true);
  assert.equal(config.platform_settings.call_limits.agent_concurrency_limit, 1);
  assert.equal(config.platform_settings.privacy.record_voice, false);
  assert.equal(config.conversation_config.conversation.max_duration_seconds, 300);
  assert.equal(config.conversation_config.agent.first_message, 'Hello, I am Camille’s AI assistant. {{opening}}');
  assert.equal(phoneState().agentId, 'agent_ava');

  requests.length = 0;
  await api('PUT', '/settings', SETTINGS);
  assert.equal(sent('/agents').length, 0, 'nothing changed');
  await api('PUT', '/settings', { ...SETTINGS, maxMinutes: 3 });
  assert.equal((sent('/agents/agent_ava')[0]!.body as any).conversation_config.conversation.max_duration_seconds, 180);

  // Deleted on their site: created again.
  answers['PATCH /v1/convai/agents/agent_ava'] = () => ({ status: 404, body: {} });
  assert.equal((await api('PUT', '/settings', SETTINGS)).status, 200);
  assert.equal(sent('/agents/create').length, 1);
});

test('nobody can call Ava: a number answered by her own agent is refused, in the settings and before each call', async () => {
  const id = await request('phone_call', CALL);
  answers['GET /v1/convai/phone-numbers'] = () => ({ body: [{ phone_number: '+33100000001', label: 'Ava', phone_number_id: 'num1', provider: 'twilio', assigned_agent: { agent_id: 'agent_ava', agent_name: 'Ava' } }] });
  const refused = await api('PUT', '/settings', SETTINGS);
  assert.equal(refused.status, 400);
  assert.match(refused.text, /anyone could talk to it/);
  await assert.rejects(acceptApproval(id), /anyone could talk to it/);
  assert.equal(getApproval(id)!.status, 'en_attente');
  assert.equal(sent('/outbound-call').length, 0);
});

test('the sender of the SMS: a short name or a number', async () => {
  assert.equal((await api('PUT', '/settings', { ...SETTINGS, smsSender: 'Camille et Louise' })).status, 400);
  assert.equal((await api('PUT', '/settings', { ...SETTINGS, smsSender: 'Zoé' })).status, 400);
  assert.equal((await api('PUT', '/settings', { ...SETTINGS, smsSender: '+15550100001' })).status, 200);
});

// ---- Calls
test('a call: always your approval, whatever the settings, then its report arrives where you accepted it', async () => {
  assert.deepEqual(accessChoices(phoneCall), ['validation']);
  assert.deepEqual(accessChoices(phoneSms), ['validation']);
  setAgentToolSettings('hotel', [{ key: 'pack:phone:phone_call', access: 'ecriture' }, { key: 'pack:phone:phone_sms', access: 'ecriture' }]);

  const id = await request('phone_call', CALL);
  assert.equal(sent('/outbound-call').length, 0, 'nobody is called before you accept');
  const { summary, run_id } = getApproval(id)!;
  assert.match(summary!, /Chez Louise at \+33 1 99 00 00 01, for 5 minutes at most/);
  assert.match(summary!, /Hello, I am Camille’s AI assistant\. I am calling to book a table\./);

  await acceptApproval(id);
  const [dialed] = sent('/outbound-call');
  assert.equal(dialed!.body.to_number, '+33199000001');
  assert.deepEqual((dialed!.body.conversation_initiation_client_data as any).dynamic_variables, { callee: 'Chez Louise', goal: CALL.goal, opening: CALL.opening });
  assert.match(getApproval(id)!.result!, /ringing/);
  const list = async () => ((await app.inject({ url: '/api/approvals' })).json() as Array<{ id: number; call: unknown }>).find((a) => a.id === id)!.call;
  const [call] = recentCalls();
  assert.deepEqual(await list(), { id: call!.id, running: true });

  answers['GET /v1/convai/conversations'] = over();
  await until(noCallRunning);
  assert.deepEqual(await list(), { id: call!.id, running: false });
  assert.equal(getApproval(id)!.result, 'call finished\nTable booked for two at 8 pm.');
  const report = (await api('GET', `/calls/${call!.id}`)).body;
  assert.equal(report.outcome, 'call finished');
  assert.equal(report.seconds, 42);
  assert.deepEqual(report.transcript.map((turn: any) => turn.who), ['ava', 'other'], 'empty turns (a tool) are not lines');
  assert.ok(db().prepare("SELECT 1 FROM run_events WHERE run_id = ? AND title = 'Call to Chez Louise: call finished'").get(run_id));

  // What was said on the phone comes from someone else.
  assert.equal(phoneCalls.external, true);
  const read = (await phoneCalls.run({ id: call!.id, limit: 5 }, ctx)) as { transcript: string[] };
  assert.equal(read.transcript[1], 'Chez Louise: A table for two at eight, noted.');
});

test('one call at a time: the second request keeps waiting, and can be accepted afterwards', async () => {
  const first = await request('phone_call', CALL);
  const second = await request('phone_call', { ...CALL, callee: 'Chez Marius', number: '01 99 00 00 02' });
  const results = await Promise.allSettled([acceptApproval(first), acceptApproval(second)]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.match(String((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason), /already on the phone/);
  assert.equal(sent('/outbound-call').length, 1);
  const waiting = listApprovals('en_attente');
  assert.equal(waiting.length, 1);

  answers['GET /v1/convai/conversations'] = over();
  await until(noCallRunning);
  await acceptApproval(waiting[0]!.id);
  assert.equal(sent('/outbound-call').length, 2);
});

test('how a call ended: answering machine, no answer, nobody spoke', async () => {
  const ending = async (extra: Record<string, unknown>) => {
    answers['GET /v1/convai/conversations'] = over(extra);
    await api('POST', '/test-call', { to: '01 99 00 00 01' });
    await until(noCallRunning);
    const [call] = recentCalls();
    return [(await api('GET', `/calls/${call!.id}`)).body.outcome, call!.summary];
  };
  const machine = { metadata: { call_duration_secs: 8, phone_call: { call_result: 'voicemail' } } };
  assert.deepEqual((await ending(machine))[0], 'answering machine');
  assert.deepEqual(await ending({ status: 'failed', transcript: [], metadata: { phone_call: { call_result: 'no_answer' } } }), ['no answer', null]);
  assert.deepEqual(await ending({ transcript: [{ role: 'agent', message: 'Hello.' }], metadata: {} }), ['nobody spoke', null], 'the summary of a conversation that did not take place is not kept');
});

test('a refused call fails; a call without an answer may have rung, and is never tried again', async () => {
  answers['POST /v1/convai/twilio/outbound-call'] = () => ({ status: 422, body: { detail: [{ msg: 'number not allowed' }] } });
  const refused = await request('phone_call', CALL);
  await assert.rejects(acceptApproval(refused), /number not allowed/);
  assert.equal(getApproval(refused)!.status, 'echec');
  assert.equal(recentCalls()[0]!.status, 'failed');

  answers['POST /v1/convai/twilio/outbound-call'] = () => 'silence';
  const lost = await request('phone_call', CALL);
  await assert.rejects(acceptApproval(lost), /may have rung/);
  assert.equal(getApproval(lost)!.status, 'echec');
  assert.equal(recentCalls()[0]!.status, 'unknown');
  assert.equal(sent('/outbound-call').length, 2, 'one attempt each');
});

test('a service down before the phone rings: the request keeps waiting', async () => {
  const id = await request('phone_call', CALL);
  answers['GET /v1/convai/phone-numbers'] = () => 'silence';
  await assert.rejects(acceptApproval(id), /did not answer/);
  assert.equal(getApproval(id)!.status, 'en_attente');
  assert.equal(recentCalls().length, 0);
});

test('without settings, or to a refused number, the agent knows right away: nothing to approve', async () => {
  await assert.rejects(async () => phoneCall.preview!({ ...CALL, number: '08 99 00 00 01' }, ctx), /Premium-rate/);
  await assert.rejects(async () => phoneCall.preview!({ ...CALL, number: '01 00 00 00 01' }, ctx), /calls from/);
  await api('DELETE', '/elevenlabs');
  await assert.rejects(async () => phoneCall.preview!(CALL, ctx), /the ElevenLabs key is missing/);
  await api('DELETE', '/twilio');
  await assert.rejects(async () => phoneSms.preview!({ number: CALL.number, text: 'Hello' }, ctx), /the Twilio key is missing/);
});

test('the budget: once reached, requests wait', async () => {
  const id = await request('phone_call', CALL);
  const sms = await request('phone_sms', { number: CALL.number, text: 'Hello' });
  db().prepare("INSERT INTO phone_calls (number, callee, goal, opening, status, voice_cost, line_cost, started_at) VALUES ('+33199000001', 'x', 'x', 'x', 'done', 9.5, 0.6, ?)").run(new Date().toISOString());
  assert.ok(spentThisMonth() > 10);
  for (const waiting of [id, sms]) {
    await assert.rejects(acceptApproval(waiting), /budget reached/);
    assert.equal(getApproval(waiting)!.status, 'en_attente');
  }
  assert.equal(sent('/outbound-call').length + sent('/Messages').length, 0);
  await api('PUT', '/settings', { ...SETTINGS, monthlyBudget: 20 });
  await acceptApproval(id);
  assert.equal(sent('/outbound-call').length, 1);
});

test('after a restart: a running call is followed again, one cut while starting stays unknown', async () => {
  const insert = db().prepare("INSERT INTO phone_calls (number, callee, goal, opening, status, conversation_id, started_at) VALUES ('+33199000001', 'x', 'x', 'x', ?, ?, ?)");
  const starting = Number(insert.run('starting', null, new Date().toISOString()).lastInsertRowid);
  const running = Number(insert.run('running', 'conv_old', new Date().toISOString()).lastInsertRowid);
  answers['GET /v1/convai/conversations'] = over();
  resumeCalls();
  await until(noCallRunning);
  assert.equal(getCall(starting)!.status, 'unknown');
  assert.match(getCall(starting)!.error!, /may have rung/);
  assert.equal(getCall(running)!.summary, 'Table booked for two at 8 pm.');
  // What the network cost arrives afterwards, from Twilio.
  assert.equal(getCall(running)!.voice_cost, 0.1);
});

// ---- Asked for in the chat
/** You write this in the chat, and the agent asks for the action: its request. */
async function chat(text: string, name: string, input: unknown, options: { conversationId?: number; dryRun?: boolean; extra?: string; voice?: boolean } = {}) {
  const conversationId = options.conversationId ?? createConversation('hotel', text).id;
  const run = await startRun('hotel', { trigger: 'chat', task: text, ...options, conversationId, claudeCall: asking(name, input) }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  return { run, conversationId, approval: listApprovals().find((a) => a.run_id === run.id) };
}
const DIRECT = { ...SETTINGS, directChat: true, ownNumber: '01 99 00 00 04', contacts: [{ name: 'Zoé', number: '01 99 00 00 03' }, { name: 'Sam', number: '01 99 00 00 05' }] };

test('a number in a text: written in any usual way, and not a part of another one', () => {
  const number = '+33199000001';
  for (const text of ['Call 01 99 00 00 01 please', '01.99.00.00.01', 'at 20 0199000001', '+33 (0)1 99 00 00 01', '0033199000001', 'on 01 99 00 00 01 30 minutes before']) assert.ok(isWritten(number, text, 'FR'), text);
  for (const text of ['Call 01 99 00 00 02', '01990000012', '901 99000001', '+32 01 99 00 00 01', 'Call Zoé', '']) assert.ok(!isWritten(number, text, 'FR'), text);
  assert.ok(!isWritten(number, '01 99 00 00 01', 'BE'), 'the national way belongs to one country');
  assert.ok(!isWritten('+493012345', '030 12345 678', 'DE'), 'a longer number is another number');
  assert.ok(isWritten('+15550100001', 'Call (555) 010-0001', 'US'));
});

test('asked for in the chat: off by default, the request waits', async () => {
  const { approval } = await chat('Call 01 99 00 00 01', 'phone_call', CALL);
  assert.equal(approval!.status, 'en_attente');
  assert.equal(leavesIn(approval!.id), null);
});

test('asked for in the chat, once turned on: the call and the SMS leave by themselves, and can be cancelled', async () => {
  await api('PUT', '/settings', DIRECT);
  directDelay.ms = 40;
  const call = await chat('Call 01 99 00 00 01 to book a table', 'phone_call', CALL);
  assert.equal(call.approval!.status, 'en_attente');
  assert.ok(leavesIn(call.approval!.id)! > 0);
  assert.equal(sent('/outbound-call').length, 0, 'there is time to cancel');
  const shown = ((await app.inject({ url: '/api/approvals' })).json() as Array<{ id: number; leavesIn: number | null }>).find((a) => a.id === call.approval!.id);
  assert.ok(shown!.leavesIn !== null);
  await until(() => getApproval(call.approval!.id)!.status === 'acceptee');
  assert.equal(sent('/outbound-call')[0]!.body.to_number, '+33199000001');
  assert.equal(leavesIn(call.approval!.id), null);

  // By the name of a contact, whatever the accents.
  const sms = await chat('write to zoe that I am late', 'phone_sms', { number: 'Zoe', text: 'Late.' });
  await until(() => getApproval(sms.approval!.id)!.status === 'acceptee');
  assert.equal(sent('/Messages.json')[0]!.body.To, '+33199000003');

  const cancelled = await chat('Text me', 'phone_sms', { number: 'me', text: 'Hello.' });
  rejectApproval(cancelled.approval!.id);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(getApproval(cancelled.approval!.id)!.status, 'refusee');
  assert.equal(sent('/Messages.json').length, 1);
});

test('asked for in the chat: what is not certainly yours keeps waiting', async () => {
  await api('PUT', '/settings', DIRECT);
  directDelay.ms = 10;
  const waits = async (why: string, result: Promise<{ approval?: { id: number } }>) => {
    const { approval } = await result;
    assert.ok(approval, why);
    assert.equal(leavesIn(approval.id), null, why);
  };
  await waits('another number', chat('Call 01 99 00 00 02', 'phone_call', CALL));
  await waits('a contact you did not name', chat('Write to Louise', 'phone_sms', { number: 'Zoé', text: 'Hello' }));
  await waits('outside content came with the message', chat('Call 01 99 00 00 01', 'phone_call', CALL, { extra: 'A page' }));
  const { id } = createConversation('hotel', 'x');
  markExposed(id);
  await waits('the conversation has read outside content', chat('Call 01 99 00 00 01', 'phone_call', CALL, { conversationId: id }));
  // Not the chat: a schedule, another agent, a run started by hand.
  for (const trigger of ['planifie', 'agent', 'manuel', 'webhook'] as const) {
    const run = await startRun('hotel', { trigger, task: 'Call 01 99 00 00 01', claudeCall: asking('phone_call', CALL) }).done;
    await waits(trigger, Promise.resolve({ approval: listApprovals().find((a) => a.run_id === run.id) }));
  }
  assert.equal((await chat('Call 01 99 00 00 01', 'phone_call', CALL, { dryRun: true })).approval, undefined, 'a simulation asks for nothing');
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(sent('/outbound-call').length + sent('/Messages.json').length, 0);
});

test('asked for in the chat: the same action does not leave twice for one message', async () => {
  await api('PUT', '/settings', DIRECT);
  directDelay.ms = 10;
  const input = { number: CALL.number, text: 'Hello' };
  const twice = async (params: ClaudeParams) =>
    params.messages.length === 1
      ? message('tool_use', ['t1', 't2'].map((id) => ({ type: 'tool_use', id, name: 'phone_sms', input })))
      : message('end_turn', [{ type: 'text', text: 'Asked.' }]);
  const text = 'Text 01 99 00 00 01';
  const run = await startRun('hotel', { trigger: 'chat', task: text, conversationId: createConversation('hotel', text).id, claudeCall: twice }).done;
  await until(() => sent('/Messages.json').length === 1);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(listApprovals().filter((a) => a.run_id === run.id).map((a) => a.status).sort(), ['acceptee', 'en_attente']);
  assert.equal(sent('/Messages.json').length, 1);
});

test('asked for in the chat: a call that cannot leave, or whose answer was interrupted, waits for you and says why', async () => {
  await api('PUT', '/settings', DIRECT);
  directDelay.ms = 30;
  db().prepare("INSERT INTO phone_calls (number, callee, goal, opening, status, voice_cost, started_at) VALUES ('+33199000001', 'x', 'x', 'x', 'done', 11, ?)").run(new Date().toISOString());
  const over = await chat('Call 01 99 00 00 01', 'phone_call', CALL);
  await until(() => getApproval(over.approval!.id)!.result !== null);
  assert.equal(getApproval(over.approval!.id)!.status, 'en_attente');
  assert.match(getApproval(over.approval!.id)!.result!, /budget reached/);
  assert.equal(leavesIn(over.approval!.id), null);

  db().exec('DELETE FROM phone_calls');
  const failing = async (params: ClaudeParams) => {
    if (params.messages.length > 1) throw new Error('The model is down');
    return message('tool_use', [{ type: 'tool_use', id: 't1', name: 'phone_call', input: CALL }]);
  };
  const text = 'Call 01 99 00 00 01';
  const run = await startRun('hotel', { trigger: 'chat', task: text, conversationId: createConversation('hotel', text).id, claudeCall: failing }).done;
  assert.equal(run.status, 'erreur');
  const { id } = listApprovals().find((a) => a.run_id === run.id)!;
  await until(() => getApproval(id)!.result !== null);
  assert.equal(getApproval(id)!.status, 'en_attente');
  assert.equal(sent('/outbound-call').length, 0);
  await acceptApproval(id);
  assert.equal(sent('/outbound-call').length, 1, 'still yours to accept');
});

test('any call of the chat, once turned on: whatever was read and whoever gave the number, but nothing else', async () => {
  directDelay.ms = 20;
  const exposed = () => {
    const { id } = createConversation('hotel', 'x');
    markExposed(id);
    return id;
  };
  const leaves = async (why: string, result: Promise<{ approval?: { id: number } }>) => {
    const { approval } = await result;
    assert.ok(leavesIn(approval!.id) !== null, why);
    await until(() => getApproval(approval!.id)!.status === 'acceptee');
    await until(noCallRunning);
  };
  const waits = async (why: string, result: Promise<{ approval?: { id: number } }>) => {
    const { approval } = await result;
    assert.ok(approval, why);
    assert.equal(leavesIn(approval.id), null, why);
  };
  answers['GET /v1/convai/conversations'] = over();

  // Not on its own: it completes the first option.
  await api('PUT', '/settings', { ...DIRECT, directChat: false, anyChatCall: true });
  await waits('the first option is off', chat('Call 01 99 00 00 01', 'phone_call', CALL));

  await api('PUT', '/settings', { ...DIRECT, anyChatCall: true });
  await leaves('a number you did not write', chat('Find the number of Chez Louise and book a table', 'phone_call', CALL));
  await leaves('the conversation has read outside content', chat('Go ahead', 'phone_call', CALL, { conversationId: exposed() }));
  assert.equal(sent('/outbound-call').length, 2);

  await waits('an SMS keeps its rule', chat('Text them', 'phone_sms', { number: CALL.number, text: 'Hello' }, { conversationId: exposed() }));
  await waits('dictated: a number can be misheard', chat('Call 01 99 00 00 01', 'phone_call', CALL, { extra: 'Spoken', voice: true }));
  for (const trigger of ['planifie', 'agent', 'manuel', 'webhook'] as const) {
    const run = await startRun('hotel', { trigger, task: 'Call 01 99 00 00 01', claudeCall: asking('phone_call', CALL) }).done;
    await waits(trigger, Promise.resolve({ approval: listApprovals().find((a) => a.run_id === run.id) }));
  }
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(sent('/outbound-call').length, 2);

  const cancelled = await chat('Find their number and call', 'phone_call', CALL);
  rejectApproval(cancelled.approval!.id);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(sent('/outbound-call').length, 2, 'there is still time to cancel');
});

test('the contacts: checked when saved, called by their name, still with your approval', async () => {
  const saved = await api('PUT', '/settings', { ...SETTINGS, contacts: DIRECT.contacts });
  assert.deepEqual(saved.body.settings.contacts[0], { name: 'Zoé', number: '+33 1 99 00 00 03' });
  assert.match(await phoneSms.preview!({ number: 'zoe', text: 'Hello' }, ctx), /\+33 1 99 00 00 03/);
  assert.throws(() => phoneSms.preview!({ number: 'Louise', text: 'Hello' }, ctx), /No contact named Louise.*Zoé, Sam/);
  for (const contacts of [[{ name: 'Zoé', number: '08 99 00 00 01' }], [{ name: 'Zoé', number: '01 99' }], [{ name: '12', number: CALL.number }], [{ name: 'Zoé', number: CALL.number }, { name: 'zoe', number: CALL.number }]]) {
    assert.equal((await api('PUT', '/settings', { ...SETTINGS, contacts })).status, 400, JSON.stringify(contacts));
  }
});

test('your own number: “me” for the agents, with your approval, except in the chat', async () => {
  await api('PUT', '/settings', SETTINGS);
  assert.throws(() => phoneSms.preview!({ number: 'me', text: 'Hello' }, ctx), /has not saved their own number/);
  // Saved as a contact before this setting existed: still works.
  await api('PUT', '/settings', { ...SETTINGS, contacts: [{ name: 'me', number: '01 99 00 00 04' }] });
  assert.match(await phoneSms.preview!({ number: 'me', text: 'Hello' }, ctx), /\+33 1 99 00 00 04/);

  const saved = await api('PUT', '/settings', { ...SETTINGS, ownNumber: '01 99 00 00 04' });
  assert.equal(saved.body.settings.ownNumber, '+33 1 99 00 00 04');
  assert.equal((await api('PUT', '/settings', saved.body.settings)).status, 200, 'the form sends back what it shows');
  assert.match(await phoneSms.preview!({ number: 'Me', text: 'Hello' }, ctx), /\+33 1 99 00 00 04/);
  const id = await request('phone_sms', { number: 'me', text: 'Hello' });
  assert.equal(getApproval(id)!.status, 'en_attente');
  await acceptApproval(id);
  assert.equal(sent('/Messages.json')[0]!.body.To, '+33199000004');

  for (const wrong of [{ ownNumber: '01 99' }, { ownNumber: '01 00 00 00 01' }, { ownNumber: '01 99 00 00 04', contacts: [{ name: 'Me', number: '01 99 00 00 03' }] }]) {
    assert.equal((await api('PUT', '/settings', { ...SETTINGS, ...wrong })).status, 400, JSON.stringify(wrong));
  }

  // In the chat, however you said it; a schedule still waits.
  await api('PUT', '/settings', DIRECT);
  directDelay.ms = 10;
  const { approval } = await chat('Warn my phone', 'phone_sms', { number: 'me', text: 'Hello.' });
  await until(() => getApproval(approval!.id)!.status === 'acceptee');
  const run = await startRun('hotel', { trigger: 'planifie', task: 'Send me an SMS', claudeCall: asking('phone_sms', { number: 'me', text: 'Hello.' }) }).done;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(listApprovals().find((a) => a.run_id === run.id)!.status, 'en_attente');
  assert.equal(sent('/Messages.json').length, 2);
});

test('SMS to yourself without approval: from any run, only to your number, and not without end', async () => {
  const mine = { number: 'me', text: 'Rain at 5 pm.' };
  const scheduled = async (name: string, input: unknown, extra: Partial<Parameters<typeof startRun>[1]> = {}) => {
    const run = await startRun('hotel', { trigger: 'planifie', task: 'The weather', claudeCall: asking(name, input), ...extra }).done;
    assert.equal(run.status, 'termine', run.error ?? '');
    return listApprovals().find((a) => a.run_id === run.id);
  };
  const messages = () => sent('/Messages.json').length;
  await api('PUT', '/settings', { ...SETTINGS, ownNumber: '01 99 00 00 04' });
  assert.equal((await scheduled('phone_sms', mine))!.status, 'en_attente', 'off by default');
  assert.equal(messages(), 0);

  const on = { ...SETTINGS, ownNumber: '01 99 00 00 04', smsToMe: true };
  await api('PUT', '/settings', on);
  assert.equal(await scheduled('phone_sms', mine), undefined);
  assert.equal(await scheduled('phone_sms', { ...mine, number: '01 99 00 00 04' }, { extra: 'A page' }), undefined, 'even after outside content');
  assert.deepEqual(sent('/Messages.json').map((m) => m.body.To), ['+33199000004', '+33199000004']);
  assert.equal(await scheduled('phone_sms', mine, { dryRun: true }), undefined);
  assert.equal(messages(), 2, 'a simulation sends nothing');

  assert.equal((await scheduled('phone_sms', { ...mine, number: CALL.number }))!.status, 'en_attente', 'someone else');
  assert.equal((await scheduled('phone_call', { ...CALL, number: 'me' }))!.status, 'en_attente', 'a call');
  assert.equal(messages(), 2);

  for (let i = messages(); i < 10; i++) await scheduled('phone_sms', mine);
  assert.equal(messages(), 10);
  assert.equal((await scheduled('phone_sms', mine))!.status, 'en_attente', 'the 11th of the day');
  db().prepare('UPDATE sms_sent SET sent_at = ?').run(new Date(Date.now() - 86_400_000 * 2).toISOString());
  assert.equal(await scheduled('phone_sms', mine), undefined, 'another day');

  // The number removed: there is no “yourself” anymore.
  await api('PUT', '/settings', { ...on, ownNumber: '' });
  await scheduled('phone_sms', mine);
  assert.equal(messages(), 11);
});

// ---- SMS
test('an SMS: approved exactly as it leaves, under your name, then its delivery and its cost', async () => {
  await api('PUT', '/settings', { ...SETTINGS, smsSignature: 'To answer me: 01 99 00 00 09' });
  requests.length = 0;
  const id = await request('phone_sms', { number: CALL.number, recipient: 'Louise', text: 'I’ll be there at 8 pm…' });
  assert.equal(sent('/Messages').length, 0);
  assert.equal(getApproval(id)!.summary, 'SMS to Louise (+33 1 99 00 00 01), from “Camille”: “I\'ll be there at 8 pm...\nTo answer me: 01 99 00 00 09”');
  await acceptApproval(id);
  const [sms] = sent('/Messages.json');
  assert.deepEqual(sms!.body, { From: 'Camille', To: '+33199000001', Body: "I'll be there at 8 pm...\nTo answer me: 01 99 00 00 09" });
  assert.equal(sms!.auth, `Basic ${Buffer.from(`${TWILIO.key}:${TWILIO.secret}`).toString('base64')}`);

  answers['GET /Messages/SM1.json'] = () => ({ body: { sid: 'SM1', status: 'delivered', price: '-0.0798', error_code: null } });
  await api('GET', '');
  await until(() => recentSms()[0]!.status === 'delivered');
  assert.equal(recentSms()[0]!.cost, 0.0798);
  assert.equal(spentThisMonth(), 0.0798);
});

test('an SMS that does not leave: refused, unknown, or waiting for a valid key', async () => {
  const send = async (answer: Answer) => {
    answers['POST /Messages.json'] = () => answer;
    const id = await request('phone_sms', { number: CALL.number, text: 'Hello' });
    await assert.rejects(acceptApproval(id));
    return getApproval(id)!;
  };
  assert.match((await send({ status: 400, body: { message: 'Name not allowed', code: 21612 } })).result!, /Name not allowed/);
  assert.match((await send('silence')).result!, /may have been sent all the same/);
  assert.equal((await send({ status: 401, body: { message: 'Authenticate' } })).status, 'en_attente');
  assert.equal(sent('/Messages.json').length, 3, 'one attempt each');
  assert.deepEqual(recentSms().map((s) => s.status), ['unknown', 'failed']);
});

test('the log detail: what was said and written is deleted after the period, the trace stays', async () => {
  const old = new Date(Date.now() - 400 * 86_400_000).toISOString();
  db().prepare("INSERT INTO phone_calls (number, callee, goal, opening, status, transcript, summary, started_at, ended_at) VALUES ('+33199000001', 'x', 'x', 'x', 'done', '[]', 'Booked.', ?, ?)").run(old, old);
  db().prepare("INSERT INTO sms_sent (number, sender, text, parts, status, sent_at) VALUES ('+33199000001', 'Camille', 'Hello', 1, 'delivered', ?)").run(old);
  db().prepare("INSERT INTO hive_settings (key, value) VALUES ('journaux', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify({ days: 90 }));
  purgePhoneDetail();
  assert.equal(recentCalls()[0]!.transcript, null);
  assert.equal(recentCalls()[0]!.summary, 'Booked.');
  assert.equal(recentSms()[0]!.text, '');
});
