// The SSH servers (Servers pack, Tools → Servers) against a throwaway SSH server written in JavaScript (ssh2), which
// plays a small shell.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import ssh2 from 'ssh2';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-serveurs-'));

const { default: Fastify } = await import('fastify');
const { registerServersApi } = await import('../src/api-servers.ts');
const { createServer, execute, sudoersFile, getServer, listServers, testServer, updateServer } = await import('../src/core/servers.ts');
const { serverCommand, serversList } = await import('../src/tools/servers.ts');
const { db } = await import('../src/core/db.ts');
const { getSecret } = await import('../src/core/vault.ts');
import type { ToolContext } from '../src/core/types.ts';

const app = Fastify();
await registerServersApi(app);
after(() => app.close());

test('the database: the tables of the Development section (removed) are gone, the servers table stays', () => {
  const tables = (db().prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'dev_%'").all() as Array<{ name: string }>).map((t) => t.name);
  assert.deepEqual(tables, ['dev_servers']);
});

// ---- The SSH servers, against a throwaway server

let allowed: ReturnType<typeof ssh2.utils.parseKey> | null = null;
const received: string[] = [];
/** Does the fake server's user have sudo without a password? */
let passwordlessSudo = false;
const sshd = new ssh2.Server({ hostKeys: [ssh2.utils.generateKeyPairSync('ed25519').private] }, (connection) => {
  connection.on('authentication', (auth) => {
    const key = allowed && !(allowed instanceof Error) ? allowed : null;
    if (auth.method === 'publickey' && key && auth.key.algo === key.type && Buffer.compare(auth.key.data, key.getPublicSSH()) === 0) {
      if (!auth.signature) return auth.accept();
      return key.verify(auth.blob!, auth.signature, auth.hashAlgo) === true ? auth.accept() : auth.reject();
    }
    auth.reject(['publickey']);
  });
  connection.on('ready', () => {
    connection.on('session', (accept) => {
      accept().on('exec', (ok, _refusal, info) => {
        const stream = ok();
        received.push(info.command);
        if (info.command.includes('whoami')) stream.write('hive@essai\n up 3 days\n');
        else if (info.command.startsWith('echo ')) stream.write(`${info.command.slice(5)}\n`);
        else if (info.command === 'erreur') {
          stream.stderr.write('boum\n');
          stream.exit(3);
          return stream.end();
        } else if (info.command === 'attente') return; // never answers
        else if (info.command === 'sudo -n true' && !passwordlessSudo) {
          stream.stderr.write('sudo: a password is required\n');
          stream.exit(1);
          return stream.end();
        }
        else if (info.command === 'bavard') for (let i = 0; i < 200; i++) stream.write(`${String(i).padStart(4, '0')} ${'x'.repeat(995)}\n`);
        stream.exit(0);
        stream.end();
      });
    });
  });
  connection.on('error', () => undefined);
});
let port = 0;
before(async () => {
  await new Promise<void>((resolve) => sshd.listen(0, '127.0.0.1', () => resolve()));
  port = (sshd.address() as AddressInfo).port;
});
after(() => sshd.close());

function fakeTool(extra: Partial<ToolContext> = {}): ToolContext {
  return { agentId: 'a', runId: null, dryRun: false, log: () => undefined, ...extra } as ToolContext;
}

test('a server: its key created by Ava (the private one in the vault), the server\'s key remembered, the commands and their output', async () => {
  const server = createServer({ name: 'essai', host: '127.0.0.1', port, username: 'hive', mode: 'auto' });
  assert.match(server.public_key, /^ssh-ed25519 /);
  assert.ok(!('private_key' in server));
  allowed = ssh2.utils.parseKey(server.public_key) as ReturnType<typeof ssh2.utils.parseKey>;

  const trial = await testServer(server.id);
  assert.deepEqual(trial, { ok: true, message: 'hive@essai\n up 3 days' });
  assert.match(getServer(server.id)!.host_key ?? '', /^SHA256:/);

  assert.deepEqual(await execute(server, 'echo bonjour'), { code: 0, stdout: 'bonjour\n', stderr: '', interrupted: false });
  assert.deepEqual(await execute(server, 'erreur'), { code: 3, stdout: '', stderr: 'boum\n', interrupted: false });
  assert.equal((await execute(server, 'attente', { timeoutMs: 300 })).interrupted, true);
  // A huge output: kept as it comes, only the start and the end.
  const chatty = await execute(server, 'bavard');
  assert.ok(chatty.stdout.length < 21_000, `${chatty.stdout.length} characters kept`);
  assert.match(chatty.stdout, /^0000 x+/);
  assert.match(chatty.stdout, /characters cut/);
  assert.match(chatty.stdout, /0199 x+\n$/);
  const stopped = new AbortController();
  setTimeout(() => stopped.abort(), 100);
  assert.equal((await execute(server, 'attente', { signal: stopped.signal })).interrupted, true);
});

test('a server whose key has changed is refused; another address forgets the remembered key', async () => {
  const server = listServers().find((s) => s.name === 'essai')!;
  db().prepare('UPDATE dev_servers SET host_key = ? WHERE id = ?').run('SHA256:autre', server.id);
  await assert.rejects(execute(server, 'echo x'), /has changed/);
  const moved = updateServer(server.id, { name: 'essai', host: 'localhost', port, username: 'hive', mode: 'auto' });
  assert.equal(moved.host_key, null);
  updateServer(server.id, { name: 'essai', host: '127.0.0.1', port, username: 'hive', mode: 'auto' });
});

test('serveur_commande: with approval, the command waits for your answer; refused where nobody can answer', async () => {
  const server = listServers().find((s) => s.name === 'essai')!;
  updateServer(server.id, { name: 'essai', host: '127.0.0.1', port, username: 'hive', mode: 'accord' });
  const input = { serveur: 'Essai', commande: 'echo accord', raison: 'test', delai_minutes: 1 };
  received.length = 0;

  const questions: string[] = [];
  const yes = await serverCommand.run(input, fakeTool({ askUser: async (q) => (questions.push(q), 'Run') }));
  assert.match(String(yes), /Exit code: 0[\s\S]*accord/);
  assert.match(questions[0]!, /Run on essai \(hive@127\.0\.0\.1\)[\s\S]*echo accord[\s\S]*Why: test/);

  const non = await serverCommand.run(input, fakeTool({ askUser: async () => 'Reject' }));
  assert.match(String(non), /refused/);
  const silence = await serverCommand.run(input, fakeTool({ askUser: async () => null }));
  assert.match(String(silence), /No answer/);
  await assert.rejects(Promise.resolve(serverCommand.run(input, fakeTool())), /not possible here/);
  assert.deepEqual(received, ['echo accord'], 'only the accepted command was run');

  // Accepted in “Approvals” (“with your approval” level chosen for the tool): it runs without asking again.
  assert.match(String(await serverCommand.run(input, fakeTool({ approved: true }))), /Exit code: 0/);
  // Automatic: directly, even with nobody to answer.
  updateServer(server.id, { name: 'essai', host: '127.0.0.1', port, username: 'hive', mode: 'auto' });
  assert.match(String(await serverCommand.run(input, fakeTool())), /Exit code: 0/);
  await assert.rejects(Promise.resolve(serverCommand.run({ ...input, serveur: 'inconnu' }, fakeTool())), /Unknown server/);
});

test('access: limited by default; when full, the test checks sudo without a password, and the agent knows it', async () => {
  const server = listServers().find((s) => s.name === 'essai')!;
  const settings = { name: 'essai', host: '127.0.0.1', port, username: 'hive', mode: 'auto' as const };
  assert.equal(server.acces, 'limite', 'limited by default');
  // Limited, without sudo: the test says the same as before.
  passwordlessSudo = false;
  assert.deepEqual(await testServer(server.id), { ok: true, message: 'hive@essai\n up 3 days' });
  // Limited, but the user has sudo without a password: the test points it out.
  passwordlessSudo = true;
  const misleading = await testServer(server.id);
  assert.equal(misleading.ok, true);
  assert.match(misleading.message, /has sudo without a password: access is not limited/);
  // Full: sudo works, and the test says so; if it is missing, the test fails with the steps to follow.
  updateServer(server.id, { ...settings, acces: 'complet' });
  assert.match((await testServer(server.id)).message, /Full access: sudo without a password, checked\.$/);
  passwordlessSudo = false;
  const withoutSudo = await testServer(server.id);
  assert.equal(withoutSudo.ok, false);
  assert.match(withoutSudo.message, /\/etc\/sudoers\.d\/hive/);
  // A name that sudo would ignore (a dot, a trailing tilde) is replaced.
  assert.equal(sudoersFile('jean.dupont~'), '/etc/sudoers.d/jean_dupont_');
  // A change that says nothing about the access keeps it.
  updateServer(server.id, settings);
  assert.equal(getServer(server.id)!.acces, 'complet');
  assert.match(String(await serversList.run({}, fakeTool())), /- essai: hive@127\.0\.0\.1:\d+ \(commands run directly; full access: sudo -n, without a password\)/);
  updateServer(server.id, { ...settings, acces: 'limite' });
  assert.match(String(await serversList.run({}, fakeTool())), /\(commands run directly; limited access: no sudo\)/);
  // Through the route: the access is chosen at creation, and an unknown value is refused.
  const created = await app.inject({ method: 'POST', url: '/api/servers', payload: { name: 'complet', host: '127.0.0.1', port, username: 'hive', acces: 'complet' } });
  assert.equal(created.statusCode, 200, created.body);
  assert.equal(getServer(created.json().id)!.acces, 'complet');
  const refusal = await app.inject({ method: 'POST', url: '/api/servers', payload: { name: 'x', host: 'h', username: 'u', acces: 'root' } });
  assert.ok(refusal.statusCode >= 400);
});

test('the Tools → Servers routes: the list, the update, the deletion with its key', async () => {
  const names = async () => ((await app.inject({ method: 'GET', url: '/api/servers' })).json() as { servers: Array<{ name: string }> }).servers.map((s) => s.name);
  const created = await app.inject({ method: 'POST', url: '/api/servers', payload: { name: 'jetable', host: '127.0.0.1', port, username: 'hive' } });
  const { id } = created.json() as { id: number };
  assert.ok((await names()).includes('jetable'));
  const modified = await app.inject({ method: 'PUT', url: `/api/servers/${id}`, payload: { name: 'jetable', host: '127.0.0.1', port, username: 'hive', mode: 'auto' } });
  assert.equal(modified.statusCode, 200, modified.body);
  assert.equal(getServer(id)!.mode, 'auto');
  const deleted = await app.inject({ method: 'DELETE', url: `/api/servers/${id}` });
  assert.equal(deleted.statusCode, 200, deleted.body);
  assert.ok(!(await names()).includes('jetable'));
  assert.equal(getSecret(`serveur.${id}.cle`), undefined, 'the private key has left the vault');
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/servers/${id}` })).statusCode, 404);
});
