// The corrections you accepted: the rule drawn from your remark, checked again when the instructions or the model of the
// agent change. Claude is a small local server, which answers each kind of request in its own way.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-corrections-'));
process.env.ANTHROPIC_API_KEY = 'sk-ant-test';

interface Call {
  kind: 'proposal' | 'rule' | 'judge' | 'answer';
  system: string;
  messages: string;
  tools: number;
  model: string;
}
let calls: Call[] = [];
/** What each kind of request gets, in order; then the last one again. FAILURE: the service refuses. */
let replies: Record<Exclude<Call['kind'], 'judge'>, string[]>;
/** An answer with “ten” in it breaks every rule, unless a test says otherwise. */
let judge: (data: string, rule: string) => string;
const verdict = (value: string, evidence = '') => `<check>Seen.</check>\n<evidence>${evidence}</evidence>\n<verdict>${value}</verdict>`;
let waiting: Promise<void> | null = null;

const claude = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', async () => {
    const request = JSON.parse(body);
    const system = typeof request.system === 'string' ? request.system : JSON.stringify(request.system);
    const messages = JSON.stringify(request.messages);
    const kind = /You improve the instructions|Tu améliores les instructions/.test(system) ? 'proposal' : /You turn a user’s remark|Tu transformes la remarque/.test(system) ? 'rule' : /You check one rule|Tu vérifies une règle/.test(system) ? 'judge' : 'answer';
    calls.push({ kind, system, messages, tools: request.tools?.length ?? 0, model: request.model });
    if (kind === 'answer' && waiting) await waiting;
    const last = String(request.messages.at(-1).content);
    const list = kind === 'judge' ? [] : replies[kind];
    const text = kind === 'judge' ? judge(/<data>([\s\S]*)<\/data>/.exec(last)![1]!, /<rule>\n([\s\S]*?)\n<\/rule>/.exec(last)![1]!) : (list.length > 1 ? list.shift()! : list[0]!);
    const failure = text === 'FAILURE';
    res.writeHead(failure ? 400 : 200, { 'content-type': 'application/json', 'x-should-retry': 'false' });
    res.end(JSON.stringify(failure
      ? { type: 'error', error: { type: 'invalid_request_error', message: 'Request refused' } }
      : { id: 'm', type: 'message', role: 'assistant', model: request.model, content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_details: null, usage: { input_tokens: 1000, output_tokens: 100 } }));
  });
});
await new Promise<void>((resolve) => claude.listen(0, '127.0.0.1', resolve));
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(claude.address() as AddressInfo).port}`;

const { default: Fastify } = await import('fastify');
const { registerApi } = await import('../src/api.ts');
const { comebacks, correctionsView, resumeCorrections } = await import('../src/core/corrections.ts');
const { dailyText } = await import('../src/core/daily.ts');
const { db } = await import('../src/core/db.ts');
const { saveJournalDays } = await import('../src/core/hive-settings.ts');
const { improvementView } = await import('../src/core/improvements.ts');
const { applyLanguage } = await import('../src/core/language.ts');
const { parseJudgment, parseRule } = await import('../src/core/judge.ts');
const { saveDevice, setPushSender } = await import('../src/core/push.ts');
const { agentFilePath, createAgent, deleteAgent, getAgent, getReadyAgent, loadAgents } = await import('../src/core/registry.ts');
const { purgeJournals } = await import('../src/core/retention.ts');
const { startRun } = await import('../src/core/runner.ts');
const { stopSchedules } = await import('../src/core/scheduler.ts');
const { saveSettings } = await import('../src/core/settings.ts');

const app = Fastify();
app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => reply.status(error.statusCode ?? 500).send({ error: error.message }));
await registerApi(app);
const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
  const response = await app.inject({ method, url, payload });
  return { status: response.statusCode, body: response.json() as any };
};

const ROLE = 'You look for job offers.\n\n- Quote your sources.\n';
const RULE = 'The answer lists three offers at most.';
const roleOf = (id: string) => fs.readFileSync(agentFilePath(getAgent(id)!, 'instructions.md'), 'utf8');
const kinds = () => calls.map((c) => c.kind);
const sent: Array<{ title: string; body: string; url: string; tag: string }> = [];

/** Everything started in the background is over. */
async function idle(): Promise<void> {
  const busy = () =>
    db().prepare(`SELECT 1 FROM runs WHERE status = 'en_cours' UNION ALL SELECT 1 FROM corrections WHERE status = 'checking'
      UNION ALL SELECT 1 FROM correction_reviews WHERE status = 'running' UNION ALL SELECT 1 FROM improvements WHERE status = 'running'`).get();
  for (let quiet = 0, tries = 0; quiet < 3; tries++) {
    assert.ok(tries < 500, 'still working after 5 seconds');
    await new Promise((resolve) => setTimeout(resolve, 10));
    quiet = busy() ? 0 : quiet + 1;
  }
}
async function save(id: string, role: string): Promise<void> {
  const { status, body } = await call('PUT', `/api/agents/${id}/files/instructions.md`, { content: role });
  assert.equal(status, 200, JSON.stringify(body));
  await idle();
}
async function agent(id: string): Promise<string> {
  await createAgent({ id, name: id, description: 'An agent.', harness: 'modele', instructions: ROLE });
  return id;
}
/** You correct a run, and accept the change: the path of every correction. */
async function correct(id: string, { remark = 'Three offers at most.', wrong = 'Here are ten offers.', right = 'Here are three offers.', line = '- Three offers at most.' } = {}): Promise<{ runId: number; improvementId: number }> {
  replies.answer = [wrong];
  const { runId, done } = startRun(id, { trigger: 'manuel' });
  await done;
  replies.proposal = [`<explanation>It changes.</explanation>\n<edit>\n<old></old>\n<new>\n${line}\n</new>\n</edit>`];
  replies.answer = [right];
  const { body } = await call('POST', `/api/runs/${runId}/improve`, { comment: remark });
  await idle();
  assert.equal(improvementView(body.id).status, 'proposed', improvementView(body.id).error ?? '');
  assert.equal((await call('POST', `/api/improvements/${body.id}/apply`)).status, 200);
  await idle();
  return { runId, improvementId: body.id };
}
const only = (id: string) => correctionsView(id).corrections[0]!;

before(async () => {
  await loadAgents();
  setPushSender(async (_subscription, payload) => void sent.push(JSON.parse(payload)));
  saveDevice({ endpoint: 'https://push.example/phone', keys: { p256dh: 'p', auth: 'a' }, label: 'Android', topics: ['validation', 'erreur'] });
});
after(() => {
  stopSchedules();
  claude.close();
});
beforeEach(() => {
  replies = { proposal: [], rule: [`<rule>${RULE}</rule>`], answer: ['Here are three offers.'] };
  judge = (data) => (/\bten\b/.test(data) ? verdict('broken', 'ten offers') : verdict('holds'));
  waiting = null;
  calls = [];
  sent.length = 0;
  db().exec('DELETE FROM notifications');
});

test('a change you accept becomes a rule, which fails on the old answer and passes on the new one', async () => {
  const id = await agent('kept');
  const { runId, improvementId } = await correct(id);
  const kept = only(id);
  assert.deepEqual([kept.status, kept.rule, kept.remark, kept.runId, kept.improvementId], ['active', RULE, 'Three offers at most.', runId, improvementId]);
  // The answer you accepted is its first check: nothing is asked again.
  assert.deepEqual(kept.check, { verdict: 'holds', evidence: null, answer: 'Here are three offers.' });
  assert.deepEqual(kinds().slice(-3), ['rule', 'judge', 'judge']);
  assert.ok(calls.every((c) => c.kind === 'answer' || c.tools === 0));
  assert.ok(correctionsView(id).cost > 0);
  // The remark stays apart from the data, which may come from strangers.
  assert.match(calls.at(-3)!.messages, /<data>.*Here are ten offers\..*<\/data>.*<remark>\\nThree offers at most\.\\n<\/remark>/);
});

test('an old mistake that comes back: you are told, once, and nothing is undone', async () => {
  const id = await agent('back');
  await correct(id);
  calls = [];
  sent.length = 0;
  replies.answer = ['Here are ten offers.'];
  await save(id, ROLE);
  assert.deepEqual(kinds(), ['answer', 'judge', 'answer', 'judge'], 'asked twice before saying so');
  assert.ok(calls[0]!.system.startsWith(ROLE) || calls[0]!.system.includes('Quote your sources'));
  assert.equal(calls[0]!.tools, 0);
  assert.deepEqual(only(id).check, { verdict: 'broken', evidence: 'ten offers', answer: 'Here are ten offers.' });
  assert.deepEqual(sent.map((n) => [n.title, n.body, n.url]), [[`${id}: an old mistake is back`, RULE, `#/agents/${id}/code`]]);
  assert.equal(roleOf(id), ROLE);
  assert.deepEqual(comebacks(), [{ agentId: id, agentName: id, rules: [RULE] }]);
  assert.deepEqual((await call('GET', '/api/diagnostic')).body.comebacks, comebacks());
  assert.match(dailyText(), /back, old mistakes that are back: The answer lists three offers at most\./);
  // Still there after another change: you already know.
  await save(id, `${ROLE}- Be polite.\n`);
  assert.equal(only(id).check!.verdict, 'broken');
  await resumeCorrections();
  assert.equal(sent.length, 1);
  // “Check now”: everything is asked again, and it holds this time.
  replies.answer = ['Here are three offers.'];
  assert.equal((await call('POST', `/api/agents/${id}/corrections/check`)).status, 200);
  await idle();
  assert.equal(only(id).check!.verdict, 'holds');
  assert.deepEqual(comebacks(), []);
  // Back to the instructions that brought the mistake back: known at once, and told again.
  await save(id, `${ROLE}- Be brief.\n`);
  // The same notification is not sent twice in a row (push.ts): some time has passed.
  db().exec('DELETE FROM notifications');
  await save(id, ROLE);
  assert.equal(sent.length, 2);
});

test('a rule broken once out of two is unstable, not a comeback', async () => {
  const id = await agent('unstable');
  await correct(id);
  sent.length = 0;
  replies.answer = ['Here are ten offers.', 'Here are three offers.'];
  await save(id, ROLE);
  assert.equal(only(id).check!.verdict, 'unstable');
  assert.equal(only(id).check!.answer, 'Here are ten offers.');
  assert.equal(sent.length, 0);
  assert.ok(!comebacks().some((a) => a.agentId === id));
});

test('results are kept for each version of the instructions: going back to one asks nothing again', async () => {
  const id = await agent('versions');
  await correct(id);
  const accepted = roleOf(id);
  await save(id, ROLE);
  calls = [];
  await save(id, accepted);
  await save(id, ROLE);
  assert.deepEqual(calls, []);
  assert.equal(only(id).check!.verdict, 'holds');
});

test('a rule that cannot tell the two answers apart checks nothing, and says so', async () => {
  // It passes on the old answer: another one is asked for, with the reason, then Ava gives up.
  judge = () => verdict('holds');
  await correct(await agent('blind'));
  assert.equal(only('blind').status, 'manual');
  assert.match(only('blind').problem!, /^The old answer already respects this rule/);
  assert.deepEqual(kinds().slice(-4), ['rule', 'judge', 'rule', 'judge']);
  assert.match(calls.at(-2)!.messages, /This rule does not work\. The old answer already respects/);
  // Nothing to check: a change starts nothing.
  calls = [];
  await save('blind', ROLE);
  assert.deepEqual(calls, []);
  assert.equal((await call('POST', '/api/agents/blind/corrections/check')).status, 400);

  judge = () => verdict('broken');
  await correct(await agent('strict'));
  assert.equal(only('strict').problem, 'The answer you accepted does not respect this rule.');
  judge = () => verdict('unsure');
  await correct(await agent('vague'));
  assert.equal(only('vague').problem, 'Reading an answer is not enough to check this rule.');
  replies.rule = ['<rule></rule>'];
  await correct(await agent('facts'));
  assert.deepEqual([only('facts').status, only('facts').rule, only('facts').problem], ['manual', null, 'This remark cannot be checked by reading an answer.']);
  // The second rule is the good one.
  replies.rule = ['<rule>The answer is kind.</rule>', `<rule>${RULE}</rule>`];
  judge = (data, rule) => (rule === RULE && /\bten\b/.test(data) ? verdict('broken') : verdict('holds'));
  await correct(await agent('second'));
  assert.deepEqual([only('second').status, only('second').rule], ['active', RULE]);
});

test('your own rule goes through the same proof, and replaces the results of the previous one', async () => {
  const id = await agent('edited');
  await correct(id);
  const { id: correction } = only(id);
  calls = [];
  judge = (data, rule) => (rule === 'Never ten offers.' && /\bten\b/.test(data) ? verdict('broken') : verdict('holds'));
  assert.equal((await call('PUT', `/api/corrections/${correction}`, { rule: 'Be nice.' })).status, 200);
  assert.equal((await call('PUT', `/api/corrections/${correction}`, { rule: 'Too soon.' })).status, 409);
  await idle();
  assert.deepEqual([only(id).status, only(id).rule, only(id).check], ['manual', 'Be nice.', null]);
  assert.deepEqual(kinds(), ['judge'], 'your words are not rewritten');
  await call('PUT', `/api/corrections/${correction}`, { rule: 'Never ten offers.' });
  await idle();
  assert.deepEqual([only(id).status, only(id).check!.verdict], ['active', 'holds']);
  // Without a rule: another one is written.
  judge = (data) => (/\bten\b/.test(data) ? verdict('broken') : verdict('holds'));
  await call('PUT', `/api/corrections/${correction}`, { rule: '' });
  await idle();
  assert.equal(only(id).rule, RULE);
  assert.equal((await call('PUT', '/api/corrections/9999', { rule: 'x' })).status, 404);
});

test('a doubt, an error or the cap never pass for a correction that holds', async () => {
  const id = await agent('doubt');
  await correct(id);
  sent.length = 0;
  judge = () => 'The answer seems fine. <verdict>holds</verdict> or <verdict>broken</verdict>';
  await save(id, ROLE);
  assert.equal(only(id).check!.verdict, 'unsure');

  replies.answer = ['FAILURE'];
  await save(id, `${ROLE}- One.\n`);
  assert.equal(only(id).check!.verdict, 'failed');
  assert.match(only(id).check!.evidence!, /Request refused/);
  // What failed is still to do: the next change to anything asks again, even with the same instructions.
  replies.answer = ['Here are three offers.'];
  judge = () => verdict('holds');
  await save(id, `${ROLE}- One.\n`);
  assert.equal(only(id).check!.verdict, 'holds');

  saveSettings(getReadyAgent(id), { monthlyBudget: 0.000001 });
  calls = [];
  await save(id, `${ROLE}- Two.\n`);
  assert.deepEqual(calls, []);
  assert.equal(only(id).check, null);
  assert.match(correctionsView(id).problem!, /cap/);
  assert.equal((await call('POST', `/api/agents/${id}/corrections/check`)).status, 409);
  // The cap has its own notification, this check adds none.
  assert.ok(!sent.some((n) => /old mistake/.test(n.title)));
});

test('its own model changes: checked at once; turned off: nothing is', async () => {
  const id = await agent('model');
  await correct(id);
  calls = [];
  await call('PUT', `/api/agents/${id}/settings`, { effort: 'low' });
  await idle();
  assert.deepEqual(calls, [], 'something else than the model');
  await call('PUT', `/api/agents/${id}/settings`, { ownModel: 'claude-haiku-5-5' });
  await idle();
  assert.deepEqual((calls as Call[]).map((c) => [c.kind, c.model]), [['answer', 'claude-haiku-5-5'], ['judge', 'claude-haiku-5-5']]);
  assert.equal((await call('PUT', `/api/agents/${id}/settings`, { checkCorrections: false })).body.checkCorrections, false);
  calls = [];
  await save(id, `${ROLE}- One.\n`);
  await call('PUT', `/api/agents/${id}/settings`, { ownModel: 'claude-sonnet-5-6' });
  await idle();
  assert.deepEqual(calls, []);
  assert.equal(only(id).check, null, 'not checked, and shown as such');
  // “Check now” still works.
  await call('POST', `/api/agents/${id}/corrections/check`);
  await idle();
  assert.equal(only(id).check!.verdict, 'holds');
});

test('the general model changes: you are told what it would cost, and nothing starts without you', async () => {
  const id = await agent('general');
  await correct(id);
  await call('PUT', '/api/agents/model/settings', { checkCorrections: true });
  calls = [];
  const before = (await call('GET', '/api/overview')).body.model as string;
  assert.equal((await call('PUT', '/api/settings/model', { model: 'claude-haiku-5-5' })).status, 200);
  await idle();
  assert.deepEqual(calls, []);
  const found = (await call('GET', '/api/corrections/unchecked')).body as Array<{ id: string; corrections: number; cost: number }>;
  const one = found.find((a) => a.id === id)!;
  assert.equal(one.corrections, 1);
  assert.ok(one.cost > 0 && one.cost < 0.01);
  assert.ok(!found.some((a) => a.id === 'model'), 'an agent with its own model is not concerned');
  // A restart does not start them either.
  await resumeCorrections();
  assert.deepEqual(calls, []);
  await call('POST', '/api/corrections/check', { agents: [id] });
  await idle();
  assert.deepEqual(kinds(), ['answer', 'judge']);
  assert.ok(!(await call('GET', '/api/corrections/unchecked')).body.some((a: { id: string }) => a.id === id));
  await call('PUT', '/api/settings/model', { model: before });
  await idle();
});

test('the instructions change again during a check: the rest is dropped, only the latest ones count', async () => {
  const id = await agent('twice');
  await correct(id);
  await correct(id, { remark: 'Say the city.', line: '- Say the city.' });
  calls = [];
  sent.length = 0;
  replies.answer = ['Here are ten offers.'];
  let release!: () => void;
  waiting = new Promise<void>((resolve) => (release = resolve));
  await call('PUT', `/api/agents/${id}/files/instructions.md`, { content: `${ROLE}- One.\n` });
  await call('PUT', `/api/agents/${id}/files/instructions.md`, { content: `${ROLE}- Two.\n` });
  release();
  waiting = null;
  await idle();
  const tried = calls.filter((c) => c.kind === 'answer').map((c) => /- (One|Two)\./.exec(c.system)![1]);
  assert.deepEqual(tried, ['One', 'One', 'Two', 'Two', 'Two', 'Two']);
  assert.deepEqual(sent.map((n) => n.title), [`${id}: 2 old mistakes are back`]);
});

test('its own copy of what the run had read outlives the logs; removing the correction erases it', async () => {
  const id = await agent('copy');
  const { runId } = await correct(id);
  db().prepare("UPDATE runs SET ended_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(runId);
  saveJournalDays(30);
  assert.ok(purgeJournals() >= 1);
  saveJournalDays(null);
  assert.equal(db().prepare("SELECT 1 FROM run_events WHERE run_id = ? AND type = 'requete_claude'").get(runId), undefined);
  calls = [];
  await save(id, ROLE);
  assert.equal(only(id).check!.verdict, 'holds');
  assert.equal((await call('DELETE', `/api/corrections/${only(id).id}`)).status, 200);
  assert.deepEqual(correctionsView(id).corrections, []);
  assert.equal(db().prepare('SELECT count(*) AS n FROM correction_checks k LEFT JOIN corrections c ON c.id = k.correction_id WHERE c.id IS NULL').get()!.n, 0);
  calls = [];
  await save(id, `${ROLE}- One.\n`);
  assert.deepEqual(calls, []);
});

test('a proposal is tried on the corrections accepted before, and knows them', async () => {
  const id = await agent('proposal');
  await correct(id);
  const { improvementId } = await correct(id, { remark: 'More offers.', wrong: 'Here are two offers.', right: 'Here are ten offers.', line: '- Ten offers.' });
  const asked = calls.filter((c) => c.kind === 'proposal').at(-1)!;
  assert.match(asked.messages, /<accepted_corrections>\\n- The answer lists three offers at most\.\\n<\/accepted_corrections>/);
  const { review, cost } = improvementView(improvementId);
  assert.equal(review!.status, 'done');
  assert.deepEqual(review!.checks.map((c) => [c.rule, c.verdict]).slice(0, 1), [[RULE, 'broken']]);
  // Everything that was asked is in its cost: the proposal, two trials, then two answers and two judgments.
  const runs = db().prepare('SELECT cost_usd FROM runs WHERE agent_id = ? ORDER BY id').all(id).map((run) => Number(run.cost_usd));
  assert.ok(Math.abs(cost - 7 * runs.at(-1)!) < 1e-9, `${cost}`);
  // You accepted it knowing that: you are not told again.
  assert.ok(!sent.some((n) => /old mistake/.test(n.title)));
  assert.equal(comebacks().find((a) => a.agentId === id)!.rules[0], RULE);
});

test('not kept: what comes from the chat, from a failed run, or a change without your remark', async () => {
  const id = await agent('chat');
  replies.answer = ['Here are ten offers.'];
  const { runId, done } = startRun(id, { trigger: 'manuel' });
  await done;
  db().prepare("UPDATE runs SET trigger = 'chat' WHERE id = ?").run(runId);
  const { keepCorrection } = await import('../src/core/corrections.ts');
  const input = { agentId: id, runId, improvementId: 1, remark: 'Shorter.', right: 'Short.' };
  assert.equal(keepCorrection(input), null);
  db().prepare("UPDATE runs SET trigger = 'manuel', status = 'erreur' WHERE id = ?").run(runId);
  assert.equal(keepCorrection(input), null);
  db().prepare("UPDATE runs SET status = 'termine' WHERE id = ?").run(runId);
  assert.equal(keepCorrection({ ...input, right: ' ' }), null);
  db().prepare('DELETE FROM run_events WHERE run_id = ?').run(runId);
  assert.equal(keepCorrection(input), null, 'its log was erased');
  assert.deepEqual(correctionsView(id).corrections, []);
});

test('a restart: what was cut is finished, and shown as unfinished until then', async () => {
  const id = await agent('restart');
  await correct(id);
  await save(id, ROLE);
  db().prepare("DELETE FROM correction_checks WHERE correction_id = ?").run(only(id).id);
  db().prepare("UPDATE correction_reviews SET status = 'running' WHERE agent_id = ? AND role = ?").run(id, ROLE);
  calls = [];
  const done = resumeCorrections();
  assert.equal(only(id).check, null);
  await done;
  assert.deepEqual(kinds(), ['answer', 'judge']);
  assert.deepEqual([correctionsView(id).running, only(id).check!.verdict], [false, 'holds']);
  db().prepare("UPDATE corrections SET status = 'checking', rule = NULL WHERE id = ?").run(only(id).id);
  await resumeCorrections();
  assert.deepEqual([only(id).status, only(id).rule], ['active', RULE]);
});

test('beyond twenty corrections, the next one waits for you to make room', async () => {
  const id = await agent('many');
  const { runId } = await correct(id);
  const copy = db().prepare(`INSERT INTO corrections (agent_id, run_id, remark, rule, recorded, wrong_answer, right_answer, status, created_at)
    SELECT agent_id, run_id, remark, rule, recorded, wrong_answer, right_answer, 'active', created_at FROM corrections WHERE run_id = ? LIMIT 1`);
  for (let i = 0; i < 19; i++) copy.run(runId);
  await call('PUT', `/api/agents/${id}/settings`, { checkCorrections: false });
  await correct(id, { remark: 'Say the city.', line: '- Say the city.' });
  assert.equal(only(id).status, 'manual');
  assert.match(only(id).problem!, /^20 corrections are already checked/);
});

test('deleting the agent deletes its corrections', async () => {
  await agent('gone');
  await correct('gone');
  await deleteAgent('gone');
  for (const table of ['corrections', 'correction_reviews']) assert.equal(db().prepare(`SELECT 1 FROM ${table} WHERE agent_id = 'gone'`).get(), undefined);
});

test('the judge: one clear verdict or a doubt; a passage only if it is really in the answer', () => {
  const answer = 'Offers:\n- **Baker**, in Lyon\n- Cook';
  assert.deepEqual(parseJudgment(verdict('broken', '“baker, in Lyon”'), answer), { verdict: 'broken', evidence: 'baker, in Lyon' });
  assert.deepEqual(parseJudgment(verdict('broken', 'Plumber'), answer), { verdict: 'broken', evidence: null });
  assert.deepEqual(parseJudgment(verdict('holds', 'Cook'), answer), { verdict: 'holds', evidence: null });
  for (const text of ['', 'It holds.', verdict('maybe'), `${verdict('holds')}${verdict('broken')}`]) assert.equal(parseJudgment(text, answer).verdict, 'unsure', text);
  assert.equal(parseRule('Here it is: <rule>\nThree\n offers.</rule>'), 'Three offers.');
  assert.equal(parseRule('<rule> </rule>'), null);
  assert.equal(parseRule('No rule.'), null);
});

test('in French: what the model receives, and what you read', async () => {
  const id = await agent('francais');
  applyLanguage('fr');
  try {
    replies.rule = ['<rule>La réponse donne trois offres au plus.</rule>'];
    await correct(id);
    assert.match(calls.find((c) => c.kind === 'rule')!.system, /dans la même langue que la remarque/);
    assert.match(calls.find((c) => c.kind === 'judge')!.system, /Ne juge que cette règle/);
    sent.length = 0;
    replies.answer = ['Here are ten offers.'];
    await save(id, ROLE);
    assert.deepEqual(sent.map((n) => [n.title, n.body]), [['francais : une ancienne erreur est de retour', 'La réponse donne trois offres au plus.']]);
  } finally {
    applyLanguage('en');
  }
});
