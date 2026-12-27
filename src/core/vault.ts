// The vault: secrets encrypted with AES-256-GCM in the database.
// The key comes from HIVE_VAULT_KEY (32 bytes in base64, to be put in the Kubernetes Secret in production). Without it,
// a key is generated in data/vault.key: back it up, without it the secrets cannot be read.
// The values are never returned by the API or shown to Claude: only the names are.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';
import { db, now } from './db.ts';
import { t } from './language.ts';

const NAME_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
let cachedKey: Buffer | undefined;

function key(): Buffer {
  if (cachedKey) return cachedKey;
  const fromEnv = process.env.HIVE_VAULT_KEY;
  if (fromEnv) {
    const decoded = Buffer.from(fromEnv, 'base64');
    if (decoded.length !== 32) throw new Error(t('HIVE_VAULT_KEY must be 32 bytes encoded in base64 (openssl rand -base64 32).'));
    return (cachedKey = decoded);
  }
  const file = path.join(config.dataDir, 'vault.key');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.writeFileSync(file, crypto.randomBytes(32).toString('base64'), { mode: 0o600 });
    console.warn(t('[vault] New key generated in {file}: back it up, or set HIVE_VAULT_KEY.', { file }));
  }
  return (cachedKey = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64'));
}

/**
 * A separate key for another use (e.g. encrypting backups), derived from the vault key: the same HIVE_VAULT_KEY is
 * enough to read everything back, without the vault key itself being used for anything else.
 */
export function derivedKey(purpose: string): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', key(), Buffer.alloc(0), purpose, 32));
}

export function setSecret(name: string, value: string): void {
  if (!NAME_PATTERN.test(name)) throw new Error(t('Invalid secret name: letters, digits and . _ : - only.'));
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const at = now();
  db()
    .prepare(
      `INSERT INTO secrets (name, iv, tag, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET iv = excluded.iv, tag = excluded.tag, data = excluded.data, updated_at = excluded.updated_at`,
    )
    .run(name, iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64'), at, at);
}

export function getSecret(name: string): string | undefined {
  const row = db().prepare('SELECT iv, tag, data FROM secrets WHERE name = ?').get(name) as
    | { iv: string; tag: string; data: string }
    | undefined;
  return row && openSecret(name, row);
}

/** Decrypts a row of the vault (Ava's own, or that of a backup being checked). */
export function openSecret(name: string, row: { iv: string; tag: string; data: string }): string {
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(row.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(row.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(row.data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    throw new Error(t('The secret “{name}” cannot be decrypted: has the vault key changed?', { name }));
  }
}

export const hasSecret = (name: string): boolean => !!db().prepare('SELECT 1 FROM secrets WHERE name = ?').get(name);

export function deleteSecret(name: string): void {
  db().prepare('DELETE FROM secrets WHERE name = ?').run(name);
}

export function deleteSecretsWithPrefix(prefix: string): void {
  db().prepare("DELETE FROM secrets WHERE substr(name, 1, length(?)) = ?").run(prefix, prefix);
}

export function listSecrets(): Array<{ name: string; updated_at: string }> {
  return db().prepare('SELECT name, updated_at FROM secrets ORDER BY name').all() as Array<{ name: string; updated_at: string }>;
}

/**
 * In a configuration value, replaces {{secret:NAME}} with the decrypted secret and {{data}} with the data folder. Used
 * for the headers and environment variables of MCP servers: the saved configuration contains only the placeholders.
 */
export function resolveTemplate(template: string): string {
  return template
    .replaceAll('{{data}}', config.dataDir)
    .replace(/\{\{secret:([A-Za-z0-9_.:-]+)\}\}/g, (_match, name: string) => {
      const value = getSecret(name);
      if (value === undefined) throw new Error(t('Secret missing from the vault: {name}', { name }));
      return value;
    });
}
