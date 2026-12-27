// Files: those of a run (produced, read again, saved, erased at the end) and Ava's shared folder (confined paths, never
// overwriting). The PDF in pure JavaScript. With a fake Claude: no network call.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-fichiers-'));
globalThis.fetch = (async () => {
  throw new Error('aucun appel réseau dans ce test');
}) as typeof fetch;

const { default: Fastify } = await import('fastify');
const { config } = await import('../src/config.ts');
const { loadAgents, createAgent } = await import('../src/core/registry.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { startRun } = await import('../src/core/runner.ts');
const { filesOfRuns, purgeSettledFiles, saveRunFile, visibleFiles } = await import('../src/core/run-files.ts');
const { depositShared, listShared, readShared } = await import('../src/core/shared-files.ts');
const { markdownToPdf, printable, spans } = await import('../src/core/pdf.ts');
const { registerFilesApi } = await import('../src/api-files.ts');
const { db } = await import('../src/core/db.ts');

const message = (stop: BetaMessage['stop_reason'], content: unknown[]) =>
  ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, stop_details: null, usage: { input_tokens: 10, output_tokens: 5 } }) as unknown as BetaMessage;
const reply = (text: string) => message('end_turn', [{ type: 'text', text }]);
/** The last tool result Claude received, as text (blocks included). */
const lastToolResult = (params: ClaudeParams) => JSON.stringify(params.messages.at(-1)!.content);
/** Tools one after the other (one per round), then the final reply. */
const tools = (params: ClaudeParams, calls: Array<[string, unknown]>, text: string) => {
  const turn = (params.messages.length - 1) / 2;
  const next = calls[turn];
  return next ? message('tool_use', [{ type: 'tool_use', id: `t${turn}`, name: next[0], input: next[1] }]) : reply(text);
};

const FILE_TOOLS = ['fichiers_disponibles', 'fichier_lire', 'fichier_ecrire', 'pdf_creer'].map((name) => ({ key: `pack:fichiers-travail:${name}`, access: 'lecture' as const }));

before(async () => {
  await loadAgents();
  for (const id of ['lettre', 'veille']) {
    await createAgent({ id, name: id.charAt(0).toUpperCase() + id.slice(1), description: `${id}.`, harness: 'modele', instructions: 'x' });
    setAgentToolSettings(id, [...FILE_TOOLS, { key: 'pack:fichiers-travail:fichier_deposer', access: 'ecriture' }]);
  }
});

test('the PDF: French comes through, characters missing from the standard fonts are replaced', async () => {
  assert.equal(printable('l’œuvre « coûte » 3 € … — → ✓ 🎉 日本'), 'l’œuvre «\u00a0coûte\u00a0» 3 € … — -> v  ??');
  assert.equal(printable('Dvořák, Doğan\tfin'), 'Dvorák, Dogan    fin', 'ř and ğ without their accent (á exists) rather than a “?”');
  // Italic with _…_ only outside a word: an address keeps its underscores.
  assert.deepEqual(
    spans('jean_dupont@exemple.fr, linkedin.com/in/jean_dupont et _vraiment_ **bien**').map((s) => [s.text, s.italic, s.bold]),
    [
      ['jean_dupont@exemple.fr, linkedin.com/in/jean_dupont et ', false, false],
      ['vraiment', true, false],
      [' ', false, false],
      ['bien', false, true],
    ],
  );
  const pdf = await markdownToPdf('# Lettre\n\nMadame,\n\n- **un** point *important*\n1. un\n\n---\n\nSignature\nPrénom Nom');
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.match(pdf.subarray(-8).toString(), /%%EOF/);
});

test('a run finds its own files again; Claude reads the PDF itself, not an extracted text', async () => {
  const seen: string[] = [];
  const run = await startRun('lettre', {
    trigger: 'manuel',
    task: 'Écris et relis',
    files: [{ name: 'cv.txt', mediaType: 'text/plain', data: Buffer.from('CV') }],
    claudeCall: async (p) => {
      if (p.messages.length > 1) seen.push(lastToolResult(p));
      return tools(p, [['pdf_creer', { nom: 'lettre', markdown: '# Lettre\n\nBonjour.' }], ['fichiers_disponibles', {}], ['fichier_lire', { nom: 'lettre.pdf' }]], 'Relue.');
    },
  }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.match(seen[0]!, /PDF created: lettre\.pdf/);
  assert.match(seen[1]!, /cv\.txt \(text\/plain, 2 B, dropped here for you\)\\n- lettre\.pdf \(application\/pdf, \d+ KB, written by you\)/);
  assert.match(seen[2]!, /"type":"document","source":\{"type":"base64","media_type":"application\/pdf"/);
});

test('a single run: its files are not visible from one run to another, and are erased at the end', async () => {
  let other = '';
  const first = await startRun('lettre', { trigger: 'manuel', task: 'Écris', claudeCall: async (p) => tools(p, [['fichier_ecrire', { nom: 'secret.md', contenu: 'x' }]], 'Fait.') }).done;
  await startRun('veille', {
    trigger: 'manuel',
    task: 'Lis',
    claudeCall: async (p) => {
      if (p.messages.length > 1) other = lastToolResult(p);
      return tools(p, [['fichier_lire', { nom: 'secret.md' }]], 'Fait.');
    },
  }).done;
  assert.match(other, /Unknown file: secret\.md\. No files for this run\./);
  assert.ok(filesOfRuns([first.id])[0]!.purged_at);
  // The same name in the same run replaces the file; at startup, what is left of an interrupted run is erased.
  const { lastInsertRowid } = db()
    .prepare("INSERT INTO runs (agent_id, trigger, task, status, started_at) VALUES ('lettre', 'manuel', '', 'interrompu', ?)")
    .run(new Date().toISOString());
  const cut = Number(lastInsertRowid);
  saveRunFile(cut, 'a.md', 'text/markdown', Buffer.from('1'), 'produit');
  saveRunFile(cut, 'a.md', 'text/markdown', Buffer.from('22'), 'produit');
  assert.deepEqual(
    visibleFiles(cut).map((f) => [f.name, f.size]),
    [['a.md', 2]],
  );
  purgeSettledFiles();
  assert.ok(visibleFiles(cut)[0]!.purged_at);
});

test('the shared folder: confined paths (no “..”, no link to the outside), never overwriting', async () => {
  const root = path.join(config.dataDir, 'fichiers');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(config.dataDir, 'secret.txt'), 'à ne pas lire');
  fs.symlinkSync(config.dataDir, path.join(root, 'lien'));
  assert.throws(() => readShared('../secret.txt'), /Path refused/);
  assert.throws(() => readShared('lien/secret.txt'), /leaves the shared folder/);
  assert.throws(() => depositShared('lien/autre.txt', Buffer.from('x')), /leaves the shared folder/);
  assert.throws(() => readShared('/etc/hostname'), /not found in the shared folder/);
  assert.equal(depositShared('candidatures/cv.pdf', Buffer.from('%PDF-1')), 'candidatures/cv.pdf');
  assert.throws(() => depositShared('candidatures/cv.pdf', Buffer.from('autre')), /already exists/);
  assert.equal(readShared('candidatures/cv.pdf').data.toString(), '%PDF-1');

  // fichier_deposer: a copy of a file from the run, with or without your approval depending on the agent's setting.
  let result = '';
  await startRun('lettre', {
    trigger: 'manuel',
    task: 'Écris et dépose',
    claudeCall: async (p) => {
      if (p.messages.length > 1) result = lastToolResult(p);
      return tools(p, [['pdf_creer', { nom: 'lettre.pdf', markdown: 'Bonjour' }], ['fichier_deposer', { nom: 'lettre.pdf', chemin: 'candidatures/lettre-acme.pdf' }]], 'Déposée.');
    },
  }).done;
  assert.match(result, /Saved to the shared folder: candidatures\/lettre-acme\.pdf/);
  assert.deepEqual(listShared().map((e) => e.path).sort(), ['candidatures/cv.pdf', 'candidatures/lettre-acme.pdf']);
  assert.equal(readShared('candidatures/lettre-acme.pdf').data.subarray(0, 5).toString(), '%PDF-');
});

test('the routes: files of a run, shared folder (upload, download, delete), rejected paths', async () => {
  const app = Fastify();
  app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => reply.status(error.statusCode ?? 500).send({ error: error.message }));
  await registerFilesApi(app);
  const put = await app.inject({ method: 'POST', url: '/api/files', payload: { path: 'notes/a.txt', data: Buffer.from('bonjour').toString('base64') } });
  assert.equal(put.statusCode, 200);
  assert.ok(put.json().some((e: { path: string }) => e.path === 'notes/a.txt'));
  const got = await app.inject({ url: `/api/files/content?path=${encodeURIComponent('notes/a.txt')}` });
  assert.deepEqual([got.statusCode, got.body, got.headers['content-type']], [200, 'bonjour', 'text/plain']);
  assert.equal((await app.inject({ url: `/api/files/content?path=${encodeURIComponent('../hive.db')}` })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: '/api/files', payload: { path: '../x.txt', data: 'eA==' } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/files?path=${encodeURIComponent('notes/a.txt')}` })).statusCode, 200);
  assert.ok(!listShared().some((e) => e.path === 'notes/a.txt'));

  // The files of a run: the list stays, the erased content answers 410.
  const run = await startRun('lettre', { trigger: 'manuel', task: 'Écris', claudeCall: async (p) => tools(p, [['fichier_ecrire', { nom: 'r.md', contenu: 'x' }]], 'Fait.') }).done;
  const listed = (await app.inject({ url: `/api/runs/${run.id}/files` })).json();
  assert.deepEqual(
    listed.map((f: { name: string }) => f.name),
    ['r.md'],
  );
  assert.equal((await app.inject({ url: `/api/run-files/${listed[0].id}` })).statusCode, 410);
});
