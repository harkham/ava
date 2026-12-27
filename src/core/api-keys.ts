// A provider's API key: entered in the interface (stored in the vault), or failing that in the environment. The one
// from the interface wins: it lets you change the key without touching the server.
import { db } from './db.ts';
import { deleteSecret, getSecret, setSecret } from './vault.ts';
import { t } from './language.ts';

export interface ApiKeyStatus {
  source: 'interface' | 'environnement' | 'aucune';
  updatedAt: string | null;
}

export interface KeyApi {
  /** The active key, or undefined. */
  active(): string | undefined;
  /** The active key, or an error that says where to add it. */
  required(): string;
  status(): ApiKeyStatus;
  /** Tests the key, then stores it in the vault. Nothing is saved if the test fails. */
  save(key: string, test?: (key: string) => Promise<void>): Promise<ApiKeyStatus>;
  retirer(): ApiKeyStatus;
  testerActive(): Promise<void>;
}

/** The key is missing or refused: trying again will not help, unlike a network failure. */
export const keyRefused = (message: string): Error => Object.assign(new Error(message), { refused: true });

export function keyApi(def: {
  /** Its name in the vault. */
  secret: string;
  /** The environment variable read as a fallback. */
  env: string;
  name: string;
  /** Refuses, before any call, what is not a key of this provider: it is not sent to the wrong one. */
  verifier(key: string): void;
  /** A free call that proves the key works. */
  check(key: string): Promise<void>;
}): KeyApi {
  const active = () => getSecret(def.secret) ?? (process.env[def.env] || undefined);
  const status = (): ApiKeyStatus => {
    if (getSecret(def.secret)) {
      const row = db().prepare('SELECT updated_at FROM secrets WHERE name = ?').get(def.secret) as { updated_at: string };
      return { source: 'interface', updatedAt: row.updated_at };
    }
    return { source: process.env[def.env] ? 'environnement' : 'aucune', updatedAt: null };
  };
  return {
    active,
    status,
    required() {
      const key = active();
      if (!key) throw new Error(t('No {name} API key: add it in Settings (or {env} in .env).', { name: def.name, env: def.env }));
      return key;
    },
    async save(key, test = def.check) {
      const trimmed = key.trim();
      def.verifier(trimmed);
      await test(trimmed);
      setSecret(def.secret, trimmed);
      return status();
    },
    retirer() {
      deleteSecret(def.secret);
      return status();
    },
    async testerActive() {
      const key = active();
      if (!key) throw keyRefused(t('No key to test.'));
      await def.check(key);
    },
  };
}
