// The agents that stop and start again: a connection that is cut, several failures, what was missed. The connections
// are fake, and Claude is a small local server: the real path, without the network and without a cost.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-pauses-'));
process.env.ANTHROPIC_API_KEY = 'sk-ant-test';

// What the fake Claude answers: an error status, or the blocks of its message.
type Answer = { status: number } | { content: unknown[] };
const say = (text: string): Answer => ({ content: [{ type: 'text', text }] });
const use = (name: string, input: object): Answer => ({ content: [{ type: 'tool_use', id: 't1', name, input }] });
let answers: Answer[] = [];
const received: string[] = [];
const claude = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const request = JSON.parse(body);
    // An agent that stops looks for the cause by itself (improvements.test.ts): out of the way here.
    const improving = /You improve the instructions/.test(JSON.stringify(request.system));
    if (!improving) received.push(JSON.stringify(request.messages[0].content));
    const answer = improving ? say('<explanation>Rien à changer.</explanation>') : (answers.shift() ?? say('Fait.'));
    const failed = 'status' in answer;
    // Without this header, the SDK would try again by itself, and the test would wait.
    res.writeHead(failed ? answer.status : 200, { 'content-type': 'application/json', 'x-should-retry': 'false' });
    res.end(
      JSON.stringify(
        failed
          ? { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }
          : {
              id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: answer.content, stop_details: null,
              stop_reason: JSON.stringify(answer.content).includes('tool_use') ? 'tool_use' : 'end_turn', usage: { input_tokens: 10, output_tokens: 5 },
            },
      ),
    );
  });
});
await new Promise<void>((resolve) => claude.listen(0, '127.0.0.1', resolve));
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(claude.address() as AddressInfo).port}`;

const { default: Fastify } = await import('fastify');
const { registerApi } = await import('../src/api.ts');
const { forgetChecks, neededConnections, setConnectionCheck } = await import('../src/core/connections.ts');
const { db } = await import('../src/core/db.ts');
const { diagnostic } = await import('../src/core/diagnostic.ts');
const { connectGoogleMailAccount } = await import('../src/core/mail.ts');
const { createNote } = await import('../src/core/notes.ts');
const { startNotifications } = await import('../src/core/notifications.ts');
const { pauseOf, resumeAgent, reviewAgents, reviewIfNeeded } = await import('../src/core/pauses.ts');
const { saveDevice, setPushSender } = await import('../src/core/push.ts');
const { createAgent, getReadyAgent, loadAgents } = await import('../src/core/registry.ts');
const { listRuns } = await import('../src/core/runs.ts');
const { onSchedule, refreshSchedules, stopSchedules } = await import('../src/core/scheduler.ts');
const { saveSettings } = await import('../src/core/settings.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { checkWatch } = await import('../src/core/watch.ts');

/** The connections that are cut, and how. */
const cut = new Map<string, { message: string; lost: boolean }>();
const checked: string[] = [];
const sent: Array<{ title: string; body: string; url: string; tag: string; actions?: Array<{ title: string; url: string }> }> = [];

const settled = async () => {
  for (let i = 0; i < 200; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (!listRuns().some((run) => run.status === 'en_cours')) break;
  }
  // The end of a run (notification, pause) is handled just after its status.
  await new Promise((resolve) => setTimeout(resolve, 40));
};
const runsOf = (agentId: string) => listRuns({ agentId, limit: 100 }).filter((run) => run.trigger !== 'test');
const due = async (agentId: string) => {
  forgetChecks();
  await onSchedule(agentId);
  await settled();
};
const repair = async (connection: string) => {
  cut.delete(connection);
  await reviewAgents({ fresh: true });
  await settled();
};

before(async () => {
  await loadAgents();
  startNotifications();
  setPushSender(async (_subscription, payload) => void sent.push(JSON.parse(payload)));
  saveDevice({ endpoint: 'https://push.example/telephone', keys: { p256dh: 'p', auth: 'a' }, label: 'Android', topics: ['erreur'] });
  setConnectionCheck(async (connection) => {
    checked.push(connection);
    return cut.get(connection) ?? null;
  });
  db().prepare(`INSERT INTO mcp_servers (id, name, transport, command, tools, created_at, updated_at)
    VALUES ('emploi', 'Emploi', 'stdio', 'commande', '[{"name":"chercher","inputSchema":{}}]', '2026-01-01', '2026-01-01')`).run();
  for (const id of ['offres', 'coach']) {
    await createAgent({ id, name: id === 'offres' ? 'Offres' : 'Coach', description: 'Un agent.', harness: 'modele', instructions: 'Travaille.' });
    saveSettings(getReadyAgent(id), { enabled: true, schedule: '0 7 * * *', task: 'La tâche du matin.' });
    setAgentToolSettings(id, [{ key: 'mcp:emploi:chercher', access: 'lecture' }]);
  }
});
after(() => {
  stopSchedules();
  claude.close();
});
beforeEach(() => {
  sent.length = 0;
  // The same notification within 6 hours is only counted: here, each test starts from scratch.
  db().exec('DELETE FROM notifications');
  answers = [];
  received.length = 0;
  checked.length = 0;
});

test('a connection is cut: nothing is started, a single notification names every agent and leads to the repair', async () => {
  cut.set('mcp:emploi', { message: 'Access expired or revoked', lost: true });
  await due('offres');
  assert.equal(runsOf('offres').length, 0, 'no run, so nothing billed');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.title, 'Emploi needs reconnecting');
  assert.match(sent[0]!.body, /^Access expired or revoked\. Paused in the meantime: (Offres, Coach|Coach, Offres)\./);
  assert.deepEqual(sent[0]!.actions, [{ title: 'Reconnect', url: '#/reconnect/mcp%3Aemploi' }]);

  await due('offres');
  await due('coach');
  assert.equal(sent.length, 1, 'the same outage is told once');
  assert.equal(pauseOf('offres')!.missed, 2);
  assert.equal(pauseOf('coach')!.missed, 1);

  const view = diagnostic();
  assert.deepEqual(view.outages.map((o) => [o.connection, o.lost, o.agents.length]), [['mcp:emploi', true, 2]]);
  assert.match(view.agents.find((a) => a.id === 'offres')!.pause!.reason, /Emploi · Access expired/);
});

test('the connection is back: each agent makes up for what it missed, once', async () => {
  await repair('mcp:emploi');
  for (const id of ['offres', 'coach']) {
    assert.equal(runsOf(id).length, 1, `${id}: one run, whatever the number of missed due times`);
    assert.equal(runsOf(id)[0]!.trigger, 'planifie');
    assert.equal(runsOf(id)[0]!.task, 'La tâche du matin.');
    assert.equal(pauseOf(id), null);
  }
  assert.ok(received.some((text) => /catching up: this task was not done since .+\(2 missed due times\)/.test(text)));
  assert.equal(diagnostic().outages.length, 0);

  await due('offres');
  assert.equal(runsOf('offres').length, 2);
  assert.doesNotMatch(received.at(-1)!, /catching up/);
});

test('cut and repaired between two due times: nothing was missed, nothing is started', async () => {
  cut.set('mcp:emploi', { message: 'Access expired or revoked', lost: true });
  await reviewAgents({ fresh: true });
  assert.equal(sent.length, 1, 'you know before the next due time');
  assert.equal(pauseOf('offres')!.missed, 0);
  const before = runsOf('offres').length;
  await repair('mcp:emploi');
  assert.equal(runsOf('offres').length, before);
});

test('a service that does not answer: you are told only if it lasts', async () => {
  cut.set('mcp:emploi', { message: 'The service is not responding', lost: false });
  await due('offres');
  assert.equal(sent.length, 0);
  assert.ok(pauseOf('offres'));
  db().prepare('UPDATE outages SET since = ?').run(new Date(Date.now() - 31 * 60_000).toISOString());
  await reviewIfNeeded();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.title, 'Emploi is not responding');
  assert.equal(sent[0]!.actions, undefined, 'there is nothing to reconnect');
  await repair('mcp:emploi');
  assert.equal(pauseOf('offres'), null);
});

test('“Continue without it”: the agent works although the connection is cut, until it is back', async () => {
  cut.set('mcp:emploi', { message: 'Access expired or revoked', lost: true });
  await due('offres');
  const before = runsOf('offres').length;
  resumeAgent('offres');
  await settled();
  assert.equal(runsOf('offres').length, before + 1, 'the missed work, now');
  await due('offres');
  assert.equal(runsOf('offres').length, before + 2);
  assert.equal(pauseOf('offres'), null);
  assert.ok(pauseOf('coach'), 'the other agents keep waiting');
  await repair('mcp:emploi');
  assert.equal(db().prepare('SELECT count(*) AS n FROM agent_pauses').get()!.n, 0);
});

test('three failures in a row: the agent stops, one notification says so; “Resume” starts it right away', async () => {
  const failing = () => answers.push(use('tache_non_faite', { raison: 'Le site a changé.' }), say('Rien trouvé.'));
  failing();
  await due('offres');
  failing();
  await due('offres');
  assert.deepEqual(sent.map((n) => n.title), ['Offres: error'], 'the second, identical, is only counted');
  failing();
  await due('offres');
  assert.equal(sent.at(-1)!.title, 'Offres is paused');
  assert.match(sent.at(-1)!.body, /3 failures in a row\. Last one: Task not done: Le site a changé\./);
  assert.equal(sent.at(-1)!.actions![0]!.url, `#/runs/${runsOf('offres')[0]!.id}`);

  const stopped = runsOf('offres').length;
  await due('offres');
  await reviewAgents({ fresh: true });
  assert.equal(runsOf('offres').length, stopped, 'only you restart it');
  assert.equal(pauseOf('offres')!.missed, 1);

  const app = Fastify();
  await registerApi(app);
  assert.equal((await app.inject({ method: 'POST', url: '/api/agents/offres/resume' })).statusCode, 200);
  await settled();
  assert.equal(runsOf('offres').length, stopped + 1);
  assert.equal(runsOf('offres')[0]!.status, 'termine');
  assert.equal((await app.inject({ method: 'POST', url: '/api/agents/offres/resume' })).statusCode, 409);
  await app.close();
});

test('the model is overloaded: tried again a little later, without bothering you', async () => {
  answers.push({ status: 529 });
  await due('offres');
  const failed = runsOf('offres')[0]!;
  assert.equal(failed.status, 'erreur');
  assert.equal(sent.length, 0);
  assert.match(pauseOf('offres')!.reason, /Claude was overloaded/);
  await reviewIfNeeded();
  await settled();
  assert.equal(runsOf('offres')[0]!.id, failed.id, 'not right away');
  db().prepare('UPDATE agent_pauses SET not_before = ?').run(new Date(Date.now() - 1000).toISOString());
  await reviewIfNeeded();
  await settled();
  assert.equal(runsOf('offres')[0]!.status, 'termine');
  assert.equal(pauseOf('offres'), null);
});

test('a run that already wrote something is not done again by itself: you are told', async () => {
  answers.push(use('carnet_ecrire', { titre: 'Une note', contenu: 'x', portee: 'agent' }), { status: 529 });
  await due('offres');
  assert.equal(sent.at(-1)?.title, 'Offres: error');
  assert.equal(pauseOf('offres'), null);
  await due('offres'); // a success: the count of failures starts again
});

test('a connection cut during the run: the agent waits for it, then does the work again', async () => {
  // It works before the launch, and no longer after the failure.
  let checks = 0;
  setConnectionCheck(async (connection) => (connection === 'mcp:emploi' && ++checks > 1 && cut.has(connection) ? cut.get(connection)! : null));
  cut.set('mcp:emploi', { message: 'Access expired or revoked', lost: true });
  answers.push(use('tache_non_faite', { raison: 'Accès refusé.' }), say('Impossible.'));
  await due('offres');
  assert.deepEqual(sent.map((n) => n.title), ['Emploi needs reconnecting'], 'the cause, not the error');
  assert.equal(pauseOf('offres')!.missed, 1);
  setConnectionCheck(async (connection) => cut.get(connection) ?? null);
  await repair('mcp:emploi');
  assert.equal(runsOf('offres')[0]!.status, 'termine');
});

test('something new whose run failed is still new at the next check', async () => {
  await createAgent({ id: 'veille', name: 'Veille', description: 'Surveille.', harness: 'modele', instructions: 'Lis.' });
  saveSettings(getReadyAgent('veille'), { enabled: true, schedule: '*/15 * * * *', task: 'Lis les nouveautés.', watch: { tool: 'carnet_chercher', input: { texte: 'annonce' } } });
  await checkWatch('veille');
  createNote({ scope: 'global', title: 'Une annonce', content: 'x', author: 'moi' });
  answers.push({ status: 529 });
  assert.equal((await checkWatch('veille')).outcome, 'lance');
  await settled();
  assert.equal(runsOf('veille')[0]!.status, 'erreur');
  assert.equal((await checkWatch('veille')).outcome, 'lance', 'not lost');
  await settled();
  assert.equal((await checkWatch('veille')).outcome, 'rien');
});

test('an agent that is no longer scheduled is no longer paused', async () => {
  cut.set('mcp:emploi', { message: 'Access expired or revoked', lost: true });
  await due('coach');
  assert.ok(pauseOf('coach'));
  saveSettings(getReadyAgent('coach'), { enabled: false });
  refreshSchedules();
  assert.equal(pauseOf('coach'), null);
  await repair('mcp:emploi');
});

test('what an agent needs: its model, the services of its tools; one Google account that works is enough', async () => {
  assert.deepEqual(neededConnections(getReadyAgent('offres')), [['model:anthropic'], ['mcp:emploi']]);
  const { account: a } = connectGoogleMailAccount('camille@example.org', 'jeton-a', { send: true, read: true, calendar: false, events: false });
  const { account: b } = connectGoogleMailAccount('travail@example.org', 'jeton-b', { send: false, read: true, calendar: false, events: false });
  setAgentToolSettings('offres', [{ key: 'pack:mail:mail_chercher', access: 'lecture' }, { key: 'pack:google-drive:drive_lire', access: 'lecture' }]);
  // Drive was never connected here: nothing is cut.
  assert.deepEqual(neededConnections(getReadyAgent('offres')), [['model:anthropic'], [`mail:${a.id}`, `mail:${b.id}`]]);
  cut.set(`mail:${a.id}`, { message: 'Access expired or revoked', lost: true });
  const before = runsOf('offres').length;
  await due('offres');
  assert.equal(runsOf('offres').length, before + 1, 'the other account is enough');
  await reviewAgents(); // the hourly check
  assert.equal(sent[0]!.title, 'Gmail needs reconnecting', 'but you know that this one is cut');
  assert.match(sent[0]!.body, /Reconnect it in Tools/);
  cut.set(`mail:${b.id}`, { message: 'Access expired or revoked', lost: true });
  await due('offres');
  assert.equal(runsOf('offres').length, before + 1);
});
