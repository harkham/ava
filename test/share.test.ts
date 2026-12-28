// “Share” → Ava: what Android sends stays on the device until the Chat takes it, and Ava treats it as coming from
// outside. The service worker runs here with a fake browser around it; Claude is fake too.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, beforeEach, test } from 'node:test';
import vm from 'node:vm';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-share-'));

const root = path.join(import.meta.dirname, '..');
const ORIGIN = 'https://ava.example.org';

// ---- The browser: its caches, and the worker
const stored = new Map<string, Map<string, Response>>();
const caches = {
  open: async (name: string) => {
    const cache = stored.get(name) ?? new Map<string, Response>();
    stored.set(name, cache);
    return { put: async (key: string, response: Response) => void cache.set(key, response), match: async (key: string) => cache.get(key) };
  },
  delete: async (name: string) => stored.delete(name),
};
type Listener = (event: { request: Request; respondWith(response: Promise<Response>): void }) => void;
const listeners = new Map<string, Listener>();
const worker = { addEventListener: (type: string, listener: Listener) => void listeners.set(type, listener), location: { origin: ORIGIN }, caches };
vm.runInNewContext(fs.readFileSync(path.join(root, 'web/public/sw.js'), 'utf8'), { self: worker, URL, Response, console: { warn() {} } });

/** Sends a request through the worker: its answer, or undefined if it lets it go to the server. */
async function through(request: Request): Promise<Response | undefined> {
  let answer: Promise<Response> | undefined;
  listeners.get('fetch')!({ request, respondWith: (response) => void (answer = response) });
  return answer;
}
function shared(fields: Record<string, string>, files: File[] = []): Request {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  for (const file of files) form.append('files', file);
  return new Request(`${ORIGIN}/share`, { method: 'POST', body: form });
}

Object.assign(globalThis, { caches });
// Read through a variable: this module belongs to the interface, with its own types.
const module = '../web/src/share.ts';
const { takeShared, sharedText } = (await import(module)) as {
  takeShared(): Promise<{ text: string; files: File[] } | null>;
  sharedText(note: { title: string; text: string; url: string }): string;
};

const { loadAgents } = await import('../src/core/registry.ts');
const { listApprovals } = await import('../src/core/approvals.ts');
const { createConversation, isExposed } = await import('../src/core/conversations.ts');
const { startRun } = await import('../src/core/runner.ts');
const { buildApp } = await import('../src/app.ts');
const { saveLanguage } = await import('../src/core/hive-settings.ts');

before(loadAgents);
beforeEach(() => stored.clear());

test('what is shared goes from the worker to the Chat, once, and never to the server', async () => {
  const photo = new File([new Uint8Array([1, 2, 3])], 'ticket.jpg', { type: 'image/jpeg' });
  const answer = await through(shared({ title: 'A page', text: 'Look at this https://example.org/page', url: '' }, [photo]));
  assert.deepEqual([answer!.status, answer!.headers.get('location')], [303, `${ORIGIN}/#/chat/share`]);
  const taken = (await takeShared())!;
  assert.equal(taken.text, 'A page\nLook at this https://example.org/page');
  assert.deepEqual([taken.files[0]!.name, taken.files[0]!.type, taken.files[0]!.size], ['ticket.jpg', 'image/jpeg', 3]);
  assert.equal([...stored.values()].reduce((n, cache) => n + cache.size, 0), 0, 'erased from the device');
  assert.equal(await takeShared(), null);

  // Only the last one, if the one before was never taken.
  await through(shared({ text: 'one' }, [photo, photo]));
  await through(shared({ text: 'two' }));
  assert.deepEqual(await takeShared(), { text: 'two', files: [] });
  await through(shared({}));
  assert.equal(await takeShared(), null, 'nothing in it');
});

test('the worker lets everything else through', async () => {
  for (const request of [new Request(`${ORIGIN}/share`), new Request(`${ORIGIN}/api/conversations`, { method: 'POST', body: '{}' }), new Request(`${ORIGIN}/`)]) {
    assert.equal(await through(request), undefined, `${request.method} ${request.url}`);
  }
  // A form that cannot be read still opens the Chat, which says that nothing arrived.
  const broken = await through(new Request(`${ORIGIN}/share`, { method: 'POST', body: 'x' }));
  assert.equal(broken!.status, 303);
  assert.equal(await takeShared(), null);
});

test('the title, the text and the link, without repeating them', () => {
  const text = (title: string, body: string, url = '') => sharedText({ title, text: body, url });
  assert.equal(text('', 'https://example.org'), 'https://example.org');
  assert.equal(text('A page', 'https://example.org', 'https://example.org'), 'A page\nhttps://example.org');
  assert.equal(text('A page', 'A page https://example.org'), 'A page https://example.org');
  assert.equal(text('A page', ''), 'A page');
});

test('the manifest offers Ava to Android, with the same field names in every language', async () => {
  const webDist = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-dist-'));
  const manifest = fs.readFileSync(path.join(root, 'web/public/manifest.webmanifest'), 'utf8');
  fs.writeFileSync(path.join(webDist, 'manifest.webmanifest'), manifest);
  const app = await buildApp({ webDist });
  for (const language of ['en', 'fr'] as const) {
    saveLanguage(language);
    const served = (await app.inject({ url: '/manifest.webmanifest' })).json();
    assert.deepEqual(served.share_target, JSON.parse(manifest).share_target, language);
  }
  saveLanguage('en');
  await app.close();
});

test('a shared message counts as outside content: writing waits for your approval', async () => {
  const send = async (options: { shared?: boolean }) => {
    let n = 0;
    const answer = (stop: string, content: unknown[]) =>
      ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content, stop_reason: stop, stop_details: null, usage: { input_tokens: 1, output_tokens: 1 } }) as unknown as BetaMessage;
    const claudeCall = async (_params: ClaudeParams) =>
      n++ === 0 ? answer('tool_use', [{ type: 'tool_use', id: 't1', name: 'carnet_ecrire', input: { titre: 'Note', contenu: 'x', portee: 'global' } }]) : answer('end_turn', [{ type: 'text', text: 'Done.' }]);
    const { id } = createConversation('hive', 'Keep this');
    const run = await startRun('hive', { trigger: 'chat', task: 'Keep this', conversationId: id, claudeCall, ...options }).done;
    return { waiting: listApprovals('en_attente').filter((a) => a.run_id === run.id).length, exposed: isExposed(id) };
  };
  assert.deepEqual(await send({}), { waiting: 0, exposed: false });
  assert.deepEqual(await send({ shared: true }), { waiting: 1, exposed: true });
});
