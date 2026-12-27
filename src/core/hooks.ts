// The API key of an agent or a scenario (webhook): it starts it from outside (POST /hooks/<agent>, POST
// /hooks/scenarios/<n°>, src/api-hooks.ts). One random key each, shown only once; Ava keeps only its hash. A new key
// makes the old one unusable; if no key was created, nothing can start the agent this way.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { db, now } from './db.ts';

const digest = (token: string): Buffer => createHash('sha256').update(token).digest();

export interface HookInfo {
  createdAt: string;
  lastUsedAt: string | null;
}

// A number is a scenario, a text an agent. The table name comes from here, never from the request.
type Target = string | number;
const tableOf = (id: Target) =>
  typeof id === 'number' ? { table: 'scenario_hooks', key: 'scenario_id' } : { table: 'agent_hooks', key: 'agent_id' };

export function hookInfo(id: Target): HookInfo | null {
  const { table, key } = tableOf(id);
  const row = db().prepare(`SELECT created_at, last_used_at FROM ${table} WHERE ${key} = ?`).get(id) as
    | { created_at: string; last_used_at: string | null }
    | undefined;
  return row ? { createdAt: row.created_at, lastUsedAt: row.last_used_at } : null;
}

/** A new key (the old one stops working); it is returned only here. */
export function createHook(id: Target): string {
  const { table, key } = tableOf(id);
  // The prefix makes it recognizable (in a file, a message); the rest: 192 random bits.
  const token = `hive_${randomBytes(24).toString('base64url')}`;
  db()
    .prepare(
      `INSERT INTO ${table} (${key}, token_hash, created_at) VALUES (?, ?, ?)
       ON CONFLICT (${key}) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at, last_used_at = NULL`,
    )
    .run(id, digest(token).toString('hex'), now());
  return token;
}

export function deleteHook(id: Target): void {
  const { table, key } = tableOf(id);
  db().prepare(`DELETE FROM ${table} WHERE ${key} = ?`).run(id);
}

/** Is the key received the right one? (constant-time comparison) */
export function checkHook(id: Target, token: string): boolean {
  const { table, key } = tableOf(id);
  const row = db().prepare(`SELECT token_hash FROM ${table} WHERE ${key} = ?`).get(id) as { token_hash: string } | undefined;
  if (!row || !timingSafeEqual(Buffer.from(row.token_hash, 'hex'), digest(token))) return false;
  db().prepare(`UPDATE ${table} SET last_used_at = ? WHERE ${key} = ?`).run(now(), id);
  return true;
}
