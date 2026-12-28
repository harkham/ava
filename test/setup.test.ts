// The first steps of a new Ava (src/core/setup.ts): when the page opens by itself, what is left to do, and the first
// agent, which works at once. Claude is a small local server: the real path, without the network and without a cost.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-setup-'));
process.env.DATA_DIR = dir;
process.env.HIVE_URL = 'http://localhost:3000';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;

const received: string[] = [];
let credit = true;
const claude = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    received.push(body);
    // Without this header, the SDK would try again by itself, and the test would wait.
    res.writeHead(credit ? 200 : 400, { 'content-type': 'application/json', 'x-should-retry': 'false' });
    res.end(
      JSON.stringify(
        credit
          ? { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Two new things.' }], stop_details: null, stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } }
          : { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } },
      ),
    );
  });
});
await new Promise<void>((resolve) => claude.listen(0, '127.0.0.1', resolve));
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(claude.address() as AddressInfo).port}`;

// The first sign-in code is written to the logs: we read it on the way.
let code = '';
const log = console.log;
console.log = (...args: unknown[]) => {
  code = /First sign-in code: ([A-Z0-9-]+)/.exec(args.join(' '))?.[1] ?? code;
  log(...args);
};

const { changeLanguage, getAgent, loadAgents } = await import('../src/core/registry.ts');
const { buildApp } = await import('../src/app.ts');
const { db } = await import('../src/core/db.ts');
const { forgetPassword } = await import('../src/core/auth.ts');
const { finishRun, getRun, insertRun } = await import('../src/core/runs.ts');
const { stopSchedules } = await import('../src/core/scheduler.ts');
const { getSettings } = await import('../src/core/settings.ts');
const { diagnostic } = await import('../src/core/diagnostic.ts');
const { API_KEY_SECRET } = await import('../src/core/anthropic.ts');
const { setSecret } = await import('../src/core/vault.ts');
const { t } = await import('../src/core/language.ts');
const { listTemplates } = await import('../src/core/templates.ts');
const { config } = await import('../src/config.ts');
const { openSetup, setupSummary, setupView } = await import('../src/core/setup.ts');
await loadAgents();
const app = await buildApp({ webDist: path.join(dir, 'none') });
await app.ready();
after(async () => {
  // The first agent has a schedule, which would keep the test alive.
  stopSchedules();
  await app.close();
  claude.closeAllConnections();
  claude.close();
});

let cookie = '';
const call = async (method: 'GET' | 'POST', url: string, body?: unknown) => {
  const res = await app.inject({ method, url, headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { payload: JSON.stringify(body) }) });
  const set = String(res.headers['set-cookie'] ?? '').split(';')[0]!;
  if (set) cookie = set;
  return { status: res.statusCode, body: res.json() };
};
const finished = async (id: number) => {
  for (let i = 0; i < 200 && getRun(id)!.status === 'en_cours'; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  return getRun(id)!;
};

test('an Ava in use before the first steps has nothing to finish', () => {
  assert.equal(setupSummary(), null);
});

test('the first password opens the first steps', async () => {
  // The sign-in screen asks for the state first, which prints the code.
  await call('GET', '/api/auth/status');
  const { status, body } = await call('POST', '/api/auth/first-login', { code, password: 'a rather long pass phrase', language: 'en' });
  assert.equal(status, 200);
  assert.deepEqual(body, { connected: true, setup: true });
  assert.deepEqual((await call('GET', '/api/overview')).body.setup, { open: true, left: ['key', 'phone', 'agent', 'backup'] });
});

test('a new Ava reports no incident for the mail account nobody has asked for', () => {
  const view = diagnostic();
  assert.deepEqual(view.agents.flatMap((agent) => agent.issues), []);
  assert.deepEqual(view.connections.filter((c) => c.problem).map((c) => c.name), ['Claude']);
});

test('a step you do not want leaves the list, and an unknown one is refused', async () => {
  assert.equal((await call('POST', '/api/setup/hide', { step: 'backup' })).status, 200);
  assert.deepEqual(setupSummary(), { open: true, left: ['key', 'phone', 'agent'] });
  assert.equal((await call('POST', '/api/setup/hide', { step: 'other' })).status, 400);
});

test('the page knows where Ava can be opened from', () => {
  const address = config.publicUrl;
  const reach = (url: string) => {
    config.publicUrl = url;
    return setupView().reach;
  };
  assert.equal(reach('http://localhost:3000'), 'computer');
  assert.equal(reach('http://127.0.0.1:3000'), 'computer');
  assert.equal(reach('http://192.168.1.20:3000'), 'network');
  assert.equal(reach('https://ava.example.org'), 'https');
  config.publicUrl = address;
});

test('the first agent has your topics, your time, and starts at once', async () => {
  setSecret(API_KEY_SECRET, 'sk-ant-made-up');
  assert.deepEqual(setupSummary()!.left, ['phone', 'agent']);
  assert.equal((await call('POST', '/api/setup/watch', { topics: 'Cargo bikes', time: '25:00' })).status, 400);
  assert.equal((await call('POST', '/api/setup/watch', { topics: '  ', time: '07:05' })).status, 400);

  const { status, body } = await call('POST', '/api/setup/watch', { topics: 'Cargo bikes, exhibitions', time: '07:05' });
  assert.equal(status, 200);
  const agent = getAgent(body.agentId)!;
  const settings = getSettings(agent as Parameters<typeof getSettings>[0]);
  assert.equal(settings.enabled, true);
  assert.equal(settings.schedule, '5 7 * * 1-5');
  assert.equal(settings.monthlyBudget, 10);

  assert.equal((await finished(body.runId)).result, 'Two new things.');
  // The agent reads the note from its very first run.
  assert.match(received.at(-1)!, /Cargo bikes, exhibitions/);
  assert.deepEqual(setupSummary()!.left, ['phone']);
  assert.deepEqual((await call('GET', '/api/setup')).body.agent, { id: body.agentId, name: agent.def!.name, runId: body.runId });
  assert.equal((await call('POST', '/api/setup/watch', { topics: 'Something else', time: '07:05' })).status, 409);
});

test('an account without credit gets a sentence, not the raw answer of the API', async () => {
  credit = false;
  const { body } = await call('POST', '/api/agents/veille-perso/runs', { task: 'Again' });
  const run = await finished(body.runId);
  credit = true;
  assert.equal(run.status, 'erreur');
  assert.equal(run.error, 'Your Claude account has no credit left: add some at platform.claude.com, then try again.');
});

test('“Later” closes the page, and Today keeps what is left', async () => {
  await call('POST', '/api/setup/close');
  assert.deepEqual(setupSummary(), { open: false, left: ['phone'] });
});

test('a password chosen again does not open the first steps again', async () => {
  forgetPassword();
  await call('GET', '/api/auth/status');
  const { body } = await call('POST', '/api/auth/first-login', { code, password: 'another long pass phrase', language: 'en' });
  assert.deepEqual(body, { connected: true, setup: false });

  // Nor on an Ava older than the first steps, which has already worked.
  db().prepare("DELETE FROM hive_settings WHERE key = 'setup'").run();
  finishRun(insertRun({ agentId: 'carnet', trigger: 'manuel', task: 'x', dryRun: false }), 'termine', 'ok', null);
  openSetup();
  assert.equal(setupSummary(), null);
});

test('the role of the agent names the note of the topics, in each language', async () => {
  for (const [language, title] of [['en', 'My watch topics'], ['fr', 'Mes sujets de veille']] as const) {
    await changeLanguage(language);
    assert.equal(t('My watch topics'), title);
    assert.ok(listTemplates().agents.find((agent) => agent.id === 'veille-perso')!.role.includes(title));
  }
});
