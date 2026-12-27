import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { BetaMessage, Trigger } from '../src/core/types.ts';
import { followUpPrompt, reportPrompt } from '../web/src/dots.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-rapports-'));

const { default: Fastify } = await import('fastify');
const { registerApi } = await import('../src/api.ts');
const { loadAgents, createAgent, deleteAgent } = await import('../src/core/registry.ts');
const { diagnostic } = await import('../src/core/diagnostic.ts');
const { startRun } = await import('../src/core/runner.ts');
const { insertRun } = await import('../src/core/runs.ts');
const { listEvents } = await import('../src/core/journal.ts');
const { createApproval } = await import('../src/core/approvals.ts');
const { setSecret } = await import('../src/core/vault.ts');
const { disableReports, reportStatus } = await import('../src/core/report-exports.ts');
const { clearGoogleFolder } = await import('../src/tools/google-drive.ts');

const app = Fastify();
const account = 'rapports@example.org';
const folder = 'dossier-rapports';
const link = `https://drive.google.com/drive/folders/${folder}`;
const url = '/api/agents/veille/reports';
const enable = () => app.inject({ method: 'PUT', url, payload: { link, account } });
const uploads: string[] = [];
const agent = { id: 'veille', name: 'Veille', description: 'Veille quotidienne', harness: 'modele', instructions: 'Rôle privé' };
const response = (text: string) => ({
  id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5',
  content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 },
}) as unknown as BetaMessage;
const run = (trigger: Trigger = 'planifie', dryRun = false) => startRun(agent.id, {
  trigger, dryRun, task: 'Tâche privée', extra: 'Données privées', claudeCall: async () => response('Une nouvelle offre.'),
}).done;
let writable = true;
let fail = false;
let duringCheck: (() => void) | undefined;
const realFetch = globalThis.fetch;

before(async () => {
  await loadAgents();
  await createAgent(agent);
  await registerApi(app);
  setSecret('google.client_id', 'client');
  setSecret('google.client_secret', 'secret');
  setSecret('google.refresh_token', 'jeton');
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'accès', expires_in: 3600 });
    if (url.pathname === `/drive/v3/files/${folder}`) {
      duringCheck?.();
      return Response.json({
        id: folder, name: 'Reports', mimeType: 'application/vnd.google-apps.folder', parents: [],
        capabilities: { canAddChildren: writable },
      });
    }
    if (url.pathname === '/upload/drive/v3/files') {
      uploads.push(String(init?.body));
      return fail ? new Response(null, { status: 503 }) : Response.json({ id: 'document-test' });
    }
    throw new Error(`Requête inattendue vers ${url}`);
  };
});
beforeEach(() => {
  setSecret('google.account', account);
  clearGoogleFolder();
  disableReports(agent.id);
  uploads.length = 0;
  writable = true;
  fail = false;
  duringCheck = undefined;
});
after(async () => {
  globalThis.fetch = realFetch;
  await app.close();
  fs.rmSync(process.env.DATA_DIR!, { recursive: true, force: true });
});

test('upload off by default, turned on per agent and limited to successful automatic reports', async () => {
  assert.equal((await app.inject({ url })).json().target, null);
  await run();
  const enabled = await enable();
  assert.equal(enabled.statusCode, 200, enabled.body);
  assert.equal(enabled.json().target.folderId, folder);
  for (const trigger of ['manuel', 'webhook', 'agent', 'cli', 'test', 'scenario'] as const) await run(trigger);
  await run('planifie', true);
  await startRun(agent.id, { trigger: 'nouveaute', manualCheck: true, claudeCall: async () => response('Vérification manuelle') }).done;
  await startRun(agent.id, { trigger: 'planifie', claudeCall: async () => response('  ') }).done;
  await startRun(agent.id, { trigger: 'planifie', claudeCall: async () => { throw new Error('Échec'); } }).done;
  assert.equal(uploads.length, 0);
  const first = await run();
  const last = await run('nouveaute');
  assert.equal(uploads.length, 2);
  assert.match(uploads[0]!, /"parents":\["dossier-rapports"\]/);
  assert.ok(uploads[0]!.includes(`Ava · veille · #${first.id} ·`));
  assert.match(uploads[0]!, /Une nouvelle offre/);
  assert.doesNotMatch(uploads[0]!, /privé|jeton|secret|example.org/);
  assert.equal(reportStatus(agent.id).target?.lastRun, last.id);
  assert.equal(reportStatus(agent.id).target?.documentId, 'document-test');
  assert.match(listEvents(last.id).at(-1)!.title, /uploaded/);
  await app.inject({ method: 'DELETE', url });
  await run();
  assert.equal(uploads.length, 2);
});

test('folder not accessible, out of scope or account changed: nothing is sent', async () => {
  writable = false;
  assert.equal((await enable()).statusCode, 400);
  writable = true;
  setSecret('google.folder_id', 'autre-dossier');
  assert.equal((await enable()).statusCode, 400);
  clearGoogleFolder();
  assert.equal((await enable()).statusCode, 200);
  setSecret('google.folder_id', 'autre-dossier');
  await run();
  assert.match(reportStatus(agent.id).target!.error!, /Outside the allowed folder/);
  clearGoogleFolder();
  setSecret('google.account', 'autre@example.org');
  assert.equal((await enable()).statusCode, 400);
  await run();
  assert.equal(reportStatus(agent.id).target?.sameAccount, false);
  assert.equal(uploads.length, 0);
});

test('a pending approval in a task handed over also blocks the upload', async () => {
  await enable();
  const execution = startRun(agent.id, { trigger: 'planifie', claudeCall: async () => response('Pending') });
  const child = insertRun({ agentId: 'carnet', trigger: 'agent', task: 'Classer', dryRun: false, parentRunId: execution.runId });
  createApproval({ runId: child, agentId: 'carnet', tool: 'carnet_ecrire', input: {} });
  await execution.done;
  assert.match(reportStatus(agent.id).target!.error!, /waiting for your approval/);
  assert.equal(uploads.length, 0);
});

test('a Drive failure leaves the result intact, with no automatic retry', async () => {
  await enable();
  fail = true;
  const result = await run();
  assert.equal(result.status, 'termine');
  assert.equal(result.result, 'Une nouvelle offre.');
  assert.match(reportStatus(agent.id).target!.error!, /503/);
  const view = diagnostic();
  assert.match(view.agents.find(a => a.id === agent.id)!.reportProblem!, /not confirmed/);
  assert.doesNotMatch(JSON.stringify(view), /example.org|dossier-rapports|Google Drive \(503|nouvelle offre/);
  assert.equal(uploads.length, 1);
  fail = false;
  await run();
  assert.equal(reportStatus(agent.id).target?.error, null);
  assert.equal(diagnostic().agents.find(a => a.id === agent.id)!.reportProblem, null);
});

test('a new authorization does not cover the runs already started', async () => {
  await enable();
  const gate = Promise.withResolvers<BetaMessage>();
  const execution = startRun(agent.id, { trigger: 'planifie', claudeCall: () => gate.promise });
  disableReports(agent.id);
  assert.equal((await enable()).statusCode, 200);
  gate.resolve(response('Ancien rapport'));
  await execution.done;
  assert.equal(uploads.length, 0);
  assert.equal(reportStatus(agent.id).target?.lastRun, null);
  await run();
  assert.equal(uploads.length, 1);
});

test('turning it off during the check, or recreating an agent, removes the authorization', async () => {
  await enable();
  duringCheck = () => disableReports(agent.id);
  await run();
  assert.equal(uploads.length, 0);
  duringCheck = undefined;
  await enable();
  await deleteAgent(agent.id);
  await createAgent(agent);
  assert.equal(reportStatus(agent.id).target, null);
});

test('the one-off message contains only the result, and the follow-up targets the chosen folder and agent', async () => {
  const result = await run('manuel');
  const message = reportPrompt(result);
  assert.match(message, /Une nouvelle offre/);
  assert.doesNotMatch(message, /privé|jeton/);
  const followUp = followUpPrompt(agent.id, folder);
  assert.ok(followUp.includes(link));
  assert.ok(followUp.includes('Ava · veille ·'));
  assert.ok(!followUp.includes(result.result!));
});
