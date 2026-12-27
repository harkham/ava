// The servers reachable over SSH by the serveur_commande tool (Tools → Servers). Ava creates a dedicated key pair for
// each one: the private key stays in the vault (secret “serveur.<id>.cle”), only the public one is shown, to be added
// to ~/.ssh/authorized_keys of a dedicated user on the server (never your personal account).
// The server's key is remembered at the first connection: if it changes later, Ava refuses to connect.
// Access: limited (the user has no special rights) or full (sudo without a password: the agent administers the whole
// server). The server is what really decides; Ava tells the agent and checks it in the connection test.
import crypto from 'node:crypto';
import ssh2 from 'ssh2';
import { db, now } from './db.ts';
import { deleteSecret, getSecret, setSecret } from './vault.ts';
import { t } from './language.ts';

export interface Server {
  id: number;
  name: string;
  host: string;
  port: number;
  username: string;
  /** accord: each command waits for your answer; auto: commands run directly. */
  mode: 'accord' | 'auto';
  /** limite: a user without rights; complet: sudo without a password. */
  acces: ServerAccess;
  public_key: string;
  host_key: string | null;
  created_at: string;
}

export type ServerAccess = 'limite' | 'complet';

/** The file that gives sudo to the user: sudo ignores those whose name contains a “.” or ends with “~”. */
export const sudoersFile = (username: string) => `/etc/sudoers.d/${username.replace(/[.~]/g, '_')}`;

export interface ServerInput {
  name: string;
  host: string;
  port: number;
  username: string;
  mode: 'accord' | 'auto';
  /** Absent: limited on creation, unchanged on update. */
  acces?: ServerAccess;
}

const secretOf = (id: number) => `serveur.${id}.cle`;
const notFound = (id: number | string) => Object.assign(new Error(t('Unknown server: {id}', { id })), { statusCode: 404 });

export function listServers(): Server[] {
  return db().prepare('SELECT * FROM dev_servers ORDER BY name').all() as unknown as Server[];
}

export function getServer(id: number): Server | undefined {
  return db().prepare('SELECT * FROM dev_servers WHERE id = ?').get(id) as unknown as Server | undefined;
}

export function serverNamed(name: string): Server | undefined {
  return db().prepare('SELECT * FROM dev_servers WHERE name = ? COLLATE NOCASE').get(name.trim()) as unknown as Server | undefined;
}

function checkName(name: string, except?: number): void {
  const other = serverNamed(name);
  if (other && other.id !== except) throw Object.assign(new Error(t('A server is already called “{name}”.', { name })), { statusCode: 400 });
}

/** Adds the server and creates its key pair. */
export function createServer(input: ServerInput): Server {
  checkName(input.name);
  const keys = ssh2.utils.generateKeyPairSync('ed25519', { comment: `hive-${input.name.replace(/\s+/g, '-')}` });
  const { lastInsertRowid } = db()
    .prepare('INSERT INTO dev_servers (name, host, port, username, mode, acces, public_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(input.name.trim(), input.host.trim(), input.port, input.username.trim(), input.mode, input.acces ?? 'limite', keys.public, now());
  const id = Number(lastInsertRowid);
  setSecret(secretOf(id), keys.private);
  return getServer(id)!;
}

/**
 * Changes its settings; a different address forgets the server's remembered key (it will be remembered at the next
 * connection).
 */
export function updateServer(id: number, input: ServerInput): Server {
  const current = getServer(id);
  if (!current) throw notFound(id);
  checkName(input.name, id);
  const moved = current.host !== input.host.trim() || current.port !== input.port;
  db()
    .prepare('UPDATE dev_servers SET name = ?, host = ?, port = ?, username = ?, mode = ?, acces = ?, host_key = ? WHERE id = ?')
    .run(input.name.trim(), input.host.trim(), input.port, input.username.trim(), input.mode, input.acces ?? current.acces, moved ? null : current.host_key, id);
  return getServer(id)!;
}

export function deleteServer(id: number): void {
  if (!getServer(id)) throw notFound(id);
  db().prepare('DELETE FROM dev_servers WHERE id = ?').run(id);
  deleteSecret(secretOf(id));
}

/** What a command returned. The output is truncated (the start and the end are kept). */
export interface Output {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Stopped by the time limit or because the run was stopped. */
  interrupted: boolean;
}

const MAX_OUTPUT = 20_000;

/** An output kept as it arrives: only the start and the end, whatever its size. */
class OutputBuffer {
  private start = '';
  private end = '';
  private dropped = 0;
  add(chunk: string): void {
    if (this.start.length < MAX_OUTPUT / 2) {
      const room = MAX_OUTPUT / 2 - this.start.length;
      this.start += chunk.slice(0, room);
      chunk = chunk.slice(room);
    }
    if (!chunk) return;
    this.end += chunk;
    if (this.end.length > MAX_OUTPUT / 2) {
      this.dropped += this.end.length - MAX_OUTPUT / 2;
      this.end = this.end.slice(-MAX_OUTPUT / 2);
    }
  }
  text(): string {
    return this.dropped ? t('{start}\n[… {dropped} characters cut …]\n{end}', { start: this.start, dropped: this.dropped, end: this.end }) : this.start + this.end;
  }
}

/** Runs a command on the server, with a time limit, and stops if signal is aborted. */
export function execute(server: Server, command: string, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<Output> {
  const privateKey = getSecret(secretOf(server.id));
  if (!privateKey) return Promise.reject(new Error(t('The key of {name} is missing from the vault: delete the server and create it again.', { name: server.name })));
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const client = new ssh2.Client();
    const stdout = new OutputBuffer();
    const stderr = new OutputBuffer();
    let finished = false;
    let interrupted = false;
    let refusal: string | null = null;
    const finish = (fn: () => void) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      client.end();
      fn();
    };
    const cut = () => {
      interrupted = true;
      finish(() => resolve({ code: null, stdout: stdout.text(), stderr: stderr.text(), interrupted }));
    };
    const timer = setTimeout(cut, options.timeoutMs ?? 120_000);
    const onAbort = () => cut();
    options.signal?.addEventListener('abort', onAbort, { once: true });

    client.on('ready', () => {
      client.exec(command, (error, stream) => {
        if (error) return finish(() => reject(error));
        stream.on('data', (chunk: Buffer) => stdout.add(chunk.toString()));
        stream.stderr.on('data', (chunk: Buffer) => stderr.add(chunk.toString()));
        stream.on('close', (code: number | null) => finish(() => resolve({ code, stdout: stdout.text(), stderr: stderr.text(), interrupted })));
      });
    });
    client.on('error', (error) => finish(() => reject(new Error(refusal ?? t('Cannot connect to {name}: {message}', { name: server.name, message: error.message })))));
    client.connect({
      host: server.host,
      port: server.port,
      username: server.username,
      privateKey,
      readyTimeout: 15_000,
      // The server's key: remembered at the first connection, required afterwards (a server whose key changes is
      // refused).
      hostVerifier: (key: Buffer) => {
        const fingerprint = `SHA256:${crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
        const known = getServer(server.id)?.host_key;
        if (!known) {
          db().prepare('UPDATE dev_servers SET host_key = ? WHERE id = ?').run(fingerprint, server.id);
          return true;
        }
        if (known === fingerprint) return true;
        refusal = t('The key of {name} has changed ({fingerprint}, remembered: {known}): connection refused. If this is expected (server reinstalled), change its address or create it again.', { name: server.name, fingerprint, known });
        return false;
      },
    });
  });
}

/**
 * A test connection: who, where, up since when; and whether sudo works without a password (what the access promises or
 * not).
 */
export async function testServer(id: number): Promise<{ ok: boolean; message: string }> {
  const server = getServer(id);
  if (!server) throw notFound(id);
  try {
    const output = await execute(server, 'echo "$(whoami)@$(hostname)" && uptime', { timeoutMs: 20_000 });
    if (output.code !== 0) return { ok: false, message: output.stderr.trim() || t('Exit code {code}', { code: output.code }) };
    const who = output.stdout.trim();
    const sudo = await execute(server, 'sudo -n true', { timeoutMs: 20_000 });
    if (server.acces === 'complet') {
      if (sudo.code === 0) return { ok: true, message: t('{who}\nFull access: sudo without a password, checked.', { who }) };
      const reason = sudo.stderr.trim().split('\n')[0] || t('exit code {code}', { code: sudo.code });
      return {
        ok: false,
        message: t('{who}\nFull access chosen, but sudo -n fails ({reason}): on the server, create {username} (the command is on the server’s card).', { who, reason, username: sudoersFile(server.username) }),
      };
    }
    return { ok: true, message: sudo.code === 0 ? t('{who}\nWarning: {username} has sudo without a password: access is not limited.', { who, username: server.username }) : who };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}
