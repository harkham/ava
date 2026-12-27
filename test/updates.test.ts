// The notice of a new version: what is asked of GitHub, how often, what is shown, and how to turn it off.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-updates-'));

const calls: Array<{ url: string; headers: Record<string, string> }> = [];
let answer: () => Response = () => Response.json({ tag_name: 'v99.1.0' });
globalThis.fetch = (async (url: string, init: { headers: Record<string, string> }) => {
  calls.push({ url: String(url), headers: init.headers });
  return answer();
}) as unknown as typeof fetch;

const { default: Fastify } = await import('fastify');
const { registerApi } = await import('../src/api.ts');
const { registerActivityApi } = await import('../src/api-activity.ts');
const { loadAgents } = await import('../src/core/registry.ts');
const { saveUpdateState, updateState } = await import('../src/core/hive-settings.ts');
const { checkIfDue, isNewer, updateInfo } = await import('../src/core/updates.ts');

await loadAgents();
const app = Fastify();
await registerApi(app);
await registerActivityApi(app);
const put = async (payload: Record<string, unknown>) => (await app.inject({ method: 'PUT', url: '/api/settings/updates', payload })).json() as ReturnType<typeof updateInfo>;

beforeEach(() => {
  calls.length = 0;
  answer = () => Response.json({ tag_name: 'v99.1.0' });
  saveUpdateState({ check: true, checkedAt: null, error: null, latest: null, hidden: null });
});

test('versions are compared number by number', () => {
  assert.deepEqual(
    [isNewer('0.10.0', '0.9.3'), isNewer('1.0.0', '0.99.99'), isNewer('0.4.1', '0.4.1'), isNewer('0.4.0', '0.4.1')],
    [true, true, false, false],
  );
});

test('once a day at most, without saying anything about the installation', async () => {
  await checkIfDue();
  await checkIfDue();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    url: 'https://api.github.com/repos/harkham/ava/releases/latest',
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'Ava' },
  });
  assert.equal(updateInfo().available?.version, '99.1.0');
  saveUpdateState({ checkedAt: new Date(Date.now() - 25 * 3600_000).toISOString() });
  await checkIfDue();
  assert.equal(calls.length, 2);
});

test('the overview, Today and Ava know it; hiding applies to that version only', async () => {
  await checkIfDue();
  const url = 'https://github.com/harkham/ava/releases/tag/v99.1.0';
  const seen = async () => (await app.inject({ url: '/api/overview' })).json() as { update: unknown };
  assert.deepEqual((await seen()).update, { version: '99.1.0', url, hidden: false });
  assert.deepEqual((await put({ hidden: '99.1.0' })).available, { version: '99.1.0', url, hidden: true });
  const diagnostic = (await app.inject({ url: '/api/diagnostic' })).json() as { update: ReturnType<typeof updateInfo> };
  assert.equal(diagnostic.update.available?.hidden, true);
  saveUpdateState({ latest: '99.2.0' });
  assert.equal(updateInfo().available?.hidden, false, 'the next version shows again');
  assert.equal(updateInfo('99.2.0').available, null, 'nothing to say once updated');
});

test('turned off: no question to GitHub and no notice; turned on again: checked right away', async () => {
  await checkIfDue();
  assert.equal((await put({ check: false })).available, null);
  saveUpdateState({ checkedAt: null });
  await checkIfDue();
  assert.equal(calls.length, 1);
  assert.equal((await put({ check: true })).available?.version, '99.1.0');
  assert.equal(calls.length, 2);
});

test('a failure or an odd answer keeps the version already known, and waits for the next day', async () => {
  saveUpdateState({ latest: '99.0.0' });
  for (const odd of [() => new Response('', { status: 403 }), () => Response.json({ tag_name: 'v1.0.0/../../evil' }), () => { throw new Error('fetch failed'); }]) {
    saveUpdateState({ checkedAt: null });
    answer = odd;
    await checkIfDue();
    await checkIfDue();
    assert.ok(updateState().error);
    assert.equal(updateInfo().available?.version, '99.0.0');
  }
  assert.equal(calls.length, 3);
});
