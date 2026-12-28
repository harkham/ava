// Signing in to Ava, on the full application (src/app.ts): every route is behind the sign-in, except the open list;
// first password with the code from the logs; attempts limited per address; sessions. No network call.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-connexion-'));
process.env.DATA_DIR = path.join(dir, 'data');
process.env.HIVE_URL = 'https://hive.test';
// A minimal built interface: the page, one file, the service worker.
const webDist = path.join(dir, 'web');
fs.mkdirSync(path.join(webDist, 'assets'), { recursive: true });
fs.writeFileSync(path.join(webDist, 'index.html'), '<!doctype html><title>Ava</title>');
fs.writeFileSync(path.join(webDist, 'assets', 'app.js'), 'console.log(1)');
fs.writeFileSync(path.join(webDist, 'sw.js'), '// sw');

// The first sign-in code is written to the logs: we read it on the way.
const logged: string[] = [];
const log = console.log;
console.log = (...args: unknown[]) => {
  logged.push(args.join(' '));
  log(...args);
};
const setupCode = () => logged.map((l) => /First sign-in code: ([A-Z0-9-]+)/.exec(l)?.[1]).filter(Boolean).at(-1)!;

const { loadAgents } = await import('../src/core/registry.ts');
const { buildApp } = await import('../src/app.ts');
const { OPEN_ROUTES } = await import('../src/api-auth.ts');
const { forgetPassword } = await import('../src/core/auth.ts');
const { db } = await import('../src/core/db.ts');
await loadAgents();
const app = await buildApp({ webDist });
await app.ready();

const PASSWORD = 'une phrase de passe assez longue';
const json = (payload: unknown, extra: Record<string, string> = {}) => ({ payload: JSON.stringify(payload), headers: { 'content-type': 'application/json', ...extra } });
const cookieOf = (res: { headers: Record<string, unknown> }) => String(res.headers['set-cookie'] ?? '').split(';')[0]!;

test('every route outside the open list requires a session', async () => {
  // The open list itself is frozen here: widening it must be a decision, not an oversight.
  assert.deepEqual(
    [...OPEN_ROUTES].sort(),
    ['/*', '/api/auth/first-login', '/api/auth/login', '/api/auth/status', '/confidentialite', '/healthz', '/hooks/:agentId', '/manifest.webmanifest', '/privacy', '/share'],
  );
  // The route tree (“├── /api/agents (GET)” then “│   └── /:id (PUT)”): each level completes the path.
  const routes: Array<{ url: string; method: string }> = [];
  const stack: string[] = [];
  for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) {
    const m = /^((?:│ {3}| {4})*)[├└]── (\S+)(?: \(([^)]+)\))?$/.exec(line);
    if (!m) continue;
    const depth = m[1]!.length / 4;
    stack.length = depth;
    stack.push(m[2]!);
    // The interface files (“/*”) are shown as “*” at the root.
    const url = stack.join('');
    for (const method of m[3]?.split(', ') ?? []) routes.push({ url: url.startsWith('/') ? url : `/${url}`, method });
  }
  assert.ok(routes.length > 60, `only ${routes.length} routes: is the list read correctly?`);
  for (const route of routes.filter((r) => !OPEN_ROUTES.has(r.url) && r.method !== 'OPTIONS')) {
    const url = route.url.replace(/:\w+/g, '1');
    const res = await app.inject({ method: route.method as 'GET', url });
    assert.equal(res.statusCode, 401, `${route.method} ${route.url} answers ${res.statusCode}`);
    if (route.method !== 'HEAD') assert.deepEqual(res.json(), { error: 'Sign-in required', code: 'connexion_requise' }, `${route.method} ${route.url}`);
  }
});

test('without a session: the interface, /healthz, the sign-in state and the external call stay accessible', async () => {
  for (const url of ['/', '/assets/app.js', '/sw.js', '/une/page/de/l-interface', '/healthz']) {
    assert.equal((await app.inject({ url })).statusCode, 200, url);
  }
  assert.equal((await app.inject({ url: '/une/page' })).body, '<!doctype html><title>Ava</title>');
  assert.equal((await app.inject({ url: '/api/inconnue' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: '/hooks/carnet', payload: 'x' })).json().error, 'Missing or invalid key.');
  assert.deepEqual((await app.inject({ url: '/api/auth/status' })).json(), { connected: false, passwordSet: false, language: null });
  // The privacy policy: public (Google reads it), with the sentence on limited use that Google requires.
  // The French address still answers: older installations gave it to Google.
  for (const url of ['/privacy', '/confidentialite']) {
    const privacy = await app.inject({ url });
    assert.deepEqual([privacy.statusCode, privacy.headers['content-type']], [200, 'text/html; charset=utf-8']);
    assert.match(privacy.body, /including the Limited Use requirements/);
  }
});

test('first password: only with the code from the logs; the session cookie is protected', async () => {
  assert.match(setupCode(), /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const ip = { remoteAddress: '192.0.2.1' };
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/login', ...json({ password: PASSWORD }), ...ip })).statusCode, 409);
  const wrong = await app.inject({ method: 'POST', url: '/api/auth/first-login', ...json({ code: 'AAAA-BBBB-CCCC', password: PASSWORD }), ...ip });
  assert.deepEqual([wrong.statusCode, wrong.json().error], [401, 'Incorrect code: it is written in the server logs.']);
  const short = await app.inject({ method: 'POST', url: '/api/auth/first-login', ...json({ code: setupCode(), password: 'court' }), ...ip });
  assert.deepEqual([short.statusCode, short.json().error], [400, 'The password must be at least 12 characters long.']);

  // The code can be typed without dashes or capitals.
  const typed = setupCode().replaceAll('-', '').toLowerCase();
  const ok = await app.inject({ method: 'POST', url: '/api/auth/first-login', ...json({ code: typed, password: PASSWORD }), ...ip });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.match(String(ok.headers['set-cookie']), /^hive_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
  const cookie = cookieOf(ok);
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie } })).statusCode, 200);
  assert.deepEqual((await app.inject({ url: '/api/auth/status', headers: { cookie } })).json(), { connected: true, passwordSet: true, language: null, sessions: 1 });
  const again = await app.inject({ method: 'POST', url: '/api/auth/first-login', ...json({ code: typed, password: PASSWORD }), ...ip });
  assert.equal(again.statusCode, 409);
});

test('what another app shares opens the Chat, whatever its origin; nothing is read here', async () => {
  const headers = { 'content-type': 'multipart/form-data; boundary=x', origin: 'null' };
  const shared = await app.inject({ method: 'POST', url: '/share', headers, payload: '--x\r\n' });
  assert.deepEqual([shared.statusCode, shared.headers.location], [303, '/#/chat/share']);
});

test('attempts limited per address (the one the proxy adds), without blocking the others', async () => {
  // Behind Traefik: the visitor's address is the last one in X-Forwarded-For; an address added in front is ignored.
  const from = (ip: string, spoof = '') => ({ remoteAddress: '10.42.0.7', headers: { 'content-type': 'application/json', 'x-forwarded-for': `${spoof}${ip}` } });
  const attempt = (ip: string, password: string, spoof = '') =>
    app.inject({ method: 'POST', url: '/api/auth/login', payload: JSON.stringify({ password }), ...from(ip, spoof) });
  for (let i = 0; i < 5; i++) assert.equal((await attempt('203.0.113.5', 'mauvais mot de passe')).statusCode, 401);
  const blocked = await attempt('203.0.113.5', PASSWORD);
  assert.equal(blocked.statusCode, 429, 'even the right password has to wait');
  assert.match(blocked.json().error, /^Too many attempts: try again in [1-5] s\.$/);
  assert.equal((await attempt('203.0.113.5', PASSWORD, '198.51.100.1, ')).statusCode, 429, 'a made-up address in front changes nothing');
  const other = await attempt('198.51.100.20', PASSWORD);
  assert.equal(other.statusCode, 200, 'another address gets in');
});

test('requests that change something must come from HIVE_URL', async () => {
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', ...json({ password: PASSWORD }), remoteAddress: '192.0.2.50' });
  const cookie = cookieOf(login);
  const evil = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie, origin: 'https://ailleurs.test' } });
  assert.deepEqual([evil.statusCode, evil.json().error], [403, 'Origin refused.']);
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie } })).statusCode, 200, 'still signed in');
  const own = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie, origin: 'https://hive.test' } });
  assert.equal(own.statusCode, 200);
  assert.match(String(own.headers['set-cookie']), /^hive_session=; .*Max-Age=0/);
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie } })).statusCode, 401, 'signed out');
});

test('changing the password closes the other sessions; a session is extended, then expires', async () => {
  const login = () => app.inject({ method: 'POST', url: '/api/auth/login', ...json({ password: PASSWORD }), remoteAddress: '192.0.2.60' });
  const phone = cookieOf(await login());
  const laptop = cookieOf(await login());
  const wrong = await app.inject({ method: 'POST', url: '/api/auth/password', ...json({ current: 'faux', next: 'un autre mot de passe' }, { cookie: laptop }), remoteAddress: '192.0.2.61' });
  assert.deepEqual([wrong.statusCode, wrong.json().error], [400, 'Current password is incorrect.']);
  const changed = await app.inject({ method: 'POST', url: '/api/auth/password', ...json({ current: PASSWORD, next: 'un autre mot de passe' }, { cookie: laptop }) });
  assert.deepEqual(changed.json(), { sessions: 1 });
  const fresh = cookieOf(changed);
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie: phone } })).statusCode, 401, 'the phone has to sign in again');
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie: laptop } })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie: fresh } })).statusCode, 200);

  // Close to expiry: extended, with a new cookie; expired: refused.
  db().prepare('UPDATE sessions SET expires_at = ?').run(new Date(Date.now() + 3 * 86_400_000).toISOString());
  const renewed = await app.inject({ url: '/api/overview', headers: { cookie: fresh } });
  assert.match(String(renewed.headers['set-cookie']), /Max-Age=2592000/);
  db().prepare('UPDATE sessions SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie: fresh } })).statusCode, 401);
});

test('forgotten password (on the server): no more password, no more sessions, a new code in the logs', async () => {
  const cookie = cookieOf(
    await app.inject({ method: 'POST', url: '/api/auth/login', ...json({ password: 'un autre mot de passe' }), remoteAddress: '192.0.2.70' }),
  );
  const before = setupCode();
  forgetPassword();
  assert.equal((await app.inject({ url: '/api/overview', headers: { cookie } })).statusCode, 401);
  assert.deepEqual((await app.inject({ url: '/api/auth/status' })).json(), { connected: false, passwordSet: false, language: null });
  assert.notEqual(setupCode(), before, 'a new code, written to the logs');
});
