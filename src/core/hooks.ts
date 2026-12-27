// The API key of an agent (webhook): it starts it from outside (POST /hooks/<agent>, src/api-hooks.ts). One random key
// each, shown only once; Ava keeps only its hash. A new key makes the old one unusable; if no key was created, nothing
// can start the agent this way.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { db, now } from './db.ts';

const digest = (token: string): Buffer => createHash('sha256').update(token).digest();

export interface HookInfo {
  createdAt: string;
  lastUsedAt: string | null;
}

export function hookInfo(agentId: string): HookInfo | null {
  const row = db().prepare('SELECT created_at, last_used_at FROM agent_hooks WHERE agent_id = ?').get(agentId) as
    | { created_at: string; last_used_at: string | null }
    | undefined;
  return row ? { createdAt: row.created_at, lastUsedAt: row.last_used_at } : null;
}

/** A new key (the old one stops working); it is returned only here. */
export function createHook(agentId: string): string {
  // The prefix makes it recognizable (in a file, a message); the rest: 192 random bits.
  const token = `hive_${randomBytes(24).toString('base64url')}`;
  db()
    .prepare(
      `INSERT INTO agent_hooks (agent_id, token_hash, created_at) VALUES (?, ?, ?)
       ON CONFLICT (agent_id) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at, last_used_at = NULL`,
    )
    .run(agentId, digest(token).toString('hex'), now());
  return token;
}

export function deleteHook(agentId: string): void {
  db().prepare('DELETE FROM agent_hooks WHERE agent_id = ?').run(agentId);
}

/** Is the key received the right one? (constant-time comparison) */
export function checkHook(agentId: string, token: string): boolean {
  const row = db().prepare('SELECT token_hash FROM agent_hooks WHERE agent_id = ?').get(agentId) as { token_hash: string } | undefined;
  if (!row || !timingSafeEqual(Buffer.from(row.token_hash, 'hex'), digest(token))) return false;
  db().prepare('UPDATE agent_hooks SET last_used_at = ? WHERE agent_id = ?').run(now(), agentId);
  return true;
}
