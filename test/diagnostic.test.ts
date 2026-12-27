import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import Fastify from 'fastify';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-diagnostic-'));
const { db, now } = await import('../src/core/db.ts');
const { registerToolsApi } = await import('../src/api-tools.ts');
const { registerApi } = await import('../src/api.ts');
const { loadAgents } = await import('../src/core/registry.ts');
const { diagnostic } = await import('../src/core/diagnostic.ts');
const { finishRun, insertRun } = await import('../src/core/runs.ts');
const { recordEvent } = await import('../src/core/journal.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { setSecret } = await import('../src/core/vault.ts');
await loadAgents();
const app = Fastify();
await registerApi(app);
await registerToolsApi(app);
after(() => app.close());

test('a tool that is gone and a disconnected Drive are reported before the first launch', async () => {
  setAgentToolSettings('carnet', [
    { key: 'pack:ancien:offres_chercher', access: 'lecture' },
    { key: 'pack:google-drive:drive_lire', access: 'lecture' },
  ]);
  const response = await app.inject('/api/diagnostic');
  assert.equal(response.statusCode, 200);
  const view = response.json<ReturnType<typeof diagnostic>>();
  const agent = view.agents.find(a => a.id === 'carnet')!;
  assert.equal(agent.last, null);
  assert.match(agent.issues.join(' '), /offres_chercher/);
  assert.match(agent.issues.join(' '), /Google Drive/);
});

test('a simulation does not hide a real failure, and the data in the log stays private', () => {
  const input = { agentId: 'carnet', trigger: 'planifie' as const, task: 'tâche privée', dryRun: false };
  const id = insertRun(input);
  recordEvent(id, 'resultat_outil', 'drive_lire (erreur)', { result: 'Google OAuth : Token has been expired or revoked. contenu privé' });
  finishRun(id, 'erreur', null, 'erreur privée');
  finishRun(insertRun({ ...input, dryRun: true }), 'termine', 'rapport privé', null);
  const view = diagnostic();
  const last = view.agents.find(a => a.id === 'carnet')!.last!;
  assert.equal(last.id, id);
  assert.match(last.reason!, /revoked/);
  assert.doesNotMatch(JSON.stringify(view), /privé/);
  finishRun(insertRun(input), 'termine', 'rapport privé', null);
  assert.equal(diagnostic().agents.find(a => a.id === 'carnet')!.last?.reason, null);
});

test('Drive tells apart a revoked access, a network failure and a verified read, then invalidates the check after reconnecting', async t => {
  for (const key of ['client_id', 'client_secret', 'refresh_token', 'folder_id']) setSecret('google.' + key, 'prive-' + key);
  let mode = 'expired';
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url);
    if (mode === 'expired') return Response.json({ error: 'invalid_grant' }, { status: 400 });
    if (mode === 'offline') throw new Error('fetch failed');
    if (url.endsWith('/token')) return Response.json({ access_token: 'prive-token', expires_in: 3600 });
    return Response.json({ id: 'prive-folder_id' });
  });
  const check = async () => {
    const res = await app.inject({ method: 'POST', url: '/api/diagnostic/drive' });
    assert.equal(res.statusCode, 200);
    assert.doesNotMatch(res.body, /prive-/);
    return res.json<ReturnType<typeof diagnostic>>().connections.find(c => c.drive)!;
  };
  assert.match((await check()).state, /revoked/);
  const sources = await app.inject('/api/sources');
  assert.match(sources.body, /revoked/);
  mode = 'offline';
  assert.match((await check()).state, /try again/);
  mode = 'ok';
  const ok = await check();
  assert.equal(ok.problem, false);
  assert.ok(ok.checkedAt);
  assert.match(urls.at(-1)!, /files\/prive-folder_id\?fields=id,trashed/);
  setSecret('google.refresh_token', 'nouveau');
  assert.equal(diagnostic().connections.find(c => c.drive)?.checkedAt, null);
});

test('an MCP failure affects the agents concerned without revealing the server’s configuration', () => {
  db().prepare(`INSERT INTO mcp_servers (id, name, transport, command, tools, last_error, created_at, updated_at)
    VALUES ('emploi', 'Emploi', 'stdio', 'commande-interne', ?, 'jeton-confidentiel', ?, ?)`)
    .run(JSON.stringify([{ name: 'chercher', inputSchema: {} }]), now(), now());
  setAgentToolSettings('carnet', [{ key: 'mcp:emploi:chercher', access: 'lecture' }]);
  const view = diagnostic();
  assert.ok(view.connections.find(c => c.mcp === 'emploi')?.problem);
  assert.match(view.agents.find(a => a.id === 'carnet')!.issues.join(' '), /Emploi/);
  assert.doesNotMatch(view.agents.find(a => a.id === 'hive')!.issues.join(' '), /Emploi/);
  assert.doesNotMatch(JSON.stringify(view), /commande-interne|jeton-confidentiel/);
});

test('a late backup is reported without its error or its folder', async () => {
  const file = path.join(process.env.DATA_DIR!, 'sauvegarde.json');
  assert.equal(diagnostic().backupOverdue, null);
  const lastOk = { at: '2026-01-01T02:00:00.000Z', ok: true };
  fs.writeFileSync(file, JSON.stringify({ folder: { id: 'prive', name: 'dossier privé' }, last: { at: now(), ok: false, error: 'erreur privée' }, lastOk }));
  const view = (await app.inject('/api/diagnostic')).json<ReturnType<typeof diagnostic>>();
  assert.deepEqual(view.backupOverdue, { lastOk: lastOk.at });
  assert.doesNotMatch(JSON.stringify(view), /dossier privé|erreur privée/);
  fs.rmSync(file);
});
