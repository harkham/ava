// Signing in to Ava: a password (Ava keeps only its scrypt hash) and 30-day sessions, extended as long as they are
// used. The first password is chosen with a code written in the server logs: only someone with control of the server
// can choose it, even if Ava is exposed before that. Forgotten password: src/forgot-password.ts, on the server.
// Attempts are limited per address: after 5 failures, the wait gets longer and longer (never a lockout for everyone: a
// stranger must not be able to keep you out).
import { createHash, randomBytes, randomInt, scrypt as scryptCallback, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { db, now } from './db.ts';
import { t } from './language.ts';

export const MIN_PASSWORD = 12;
export const SESSION_DAYS = 30;
const DAY = 86_400_000;

const scrypt = (password: string, salt: Buffer, options: ScryptOptions): Promise<Buffer> =>
  new Promise((resolve, reject) => scryptCallback(password, salt, 32, options, (error, key) => (error ? reject(error) : resolve(key))));
const COST = { N: 2 ** 15, r: 8, p: 1 };
const derive = (password: string, salt: Buffer, cost = COST) =>
  scrypt(password.normalize('NFC'), salt, { ...cost, maxmem: 256 * cost.N * cost.r });

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

// ---- The password

export const passwordIsSet = (): boolean => !!db().prepare('SELECT 1 FROM auth_password WHERE id = 1').get();

export async function checkPassword(password: string): Promise<boolean> {
  const row = db().prepare('SELECT hash FROM auth_password WHERE id = 1').get() as { hash: string } | undefined;
  if (!row) return false;
  const [scheme, N, r, p, salt, expected] = row.hash.split('$');
  if (scheme !== 'scrypt' || !salt || !expected) throw new Error(t('The password hash cannot be read.'));
  const actual = await derive(password, Buffer.from(salt, 'base64url'), { N: Number(N), r: Number(r), p: Number(p) });
  const wanted = Buffer.from(expected, 'base64url');
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

/** Changes the password and closes all sessions (the one making the change opens a new one right after). */
export async function setPassword(password: string): Promise<void> {
  if (password.length < MIN_PASSWORD) throw httpError(400, t('The password must be at least {min_password} characters long.', { min_password: MIN_PASSWORD }));
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  const hash = ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64url'), key.toString('base64url')].join('$');
  const d = db();
  d.exec('BEGIN');
  try {
    d.prepare(
      'INSERT INTO auth_password (id, hash, updated_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET hash = excluded.hash, updated_at = excluded.updated_at',
    ).run(hash, now());
    d.prepare('DELETE FROM sessions').run();
    d.exec('COMMIT');
  } catch (error) {
    d.exec('ROLLBACK');
    throw error;
  }
  setupCode = null;
}

/** Forgotten password: erases it and closes all sessions (src/forgot-password.ts). */
export function forgetPassword(): void {
  db().prepare('DELETE FROM auth_password').run();
  db().prepare('DELETE FROM sessions').run();
}

// ---- The first sign-in code

let setupCode: string | null = null;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Without a password: creates the first sign-in code (if it does not exist yet) and writes it in the logs. */
export function ensureSetupCode(): void {
  if (setupCode || passwordIsSet()) return;
  const chars = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  setupCode = chars.match(/.{4}/g)!.join('-');
  console.log(t('[sign-in] No password yet. First sign-in code: {setupCode} (it changes at every restart).', { setupCode }));
}

export function checkSetupCode(code: string): boolean {
  if (!setupCode) return false;
  const typed = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return timingSafeEqual(digest(typed), digest(setupCode.replaceAll('-', '')));
}

// ---- Sessions

export function createSession(userAgent: string | undefined): string {
  const token = randomBytes(32).toString('base64url');
  const at = Date.now();
  db()
    .prepare('INSERT INTO sessions (token_hash, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?)')
    .run(digest(token).toString('hex'), new Date(at).toISOString(), new Date(at + SESSION_DAYS * DAY).toISOString(), userAgent?.slice(0, 200) ?? null);
  return token;
}

/** Is the session open? It is extended at most once a day (renewed: send its cookie again). */
export function checkSession(token: string | undefined): { valid: boolean; renewed: boolean } {
  if (!token) return { valid: false, renewed: false };
  const hash = digest(token).toString('hex');
  const row = db().prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(hash) as { expires_at: string } | undefined;
  const at = Date.now();
  if (!row || Date.parse(row.expires_at) <= at) {
    if (row) db().prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
    return { valid: false, renewed: false };
  }
  if (Date.parse(row.expires_at) - at > (SESSION_DAYS - 1) * DAY) return { valid: true, renewed: false };
  db().prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(new Date(at + SESSION_DAYS * DAY).toISOString(), hash);
  return { valid: true, renewed: true };
}

export function deleteSession(token: string | undefined): void {
  if (token) db().prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(token).toString('hex'));
}

/** Closes all sessions except this one (the other devices). */
export function deleteOtherSessions(token: string): void {
  db().prepare('DELETE FROM sessions WHERE token_hash != ?').run(digest(token).toString('hex'));
}

export function countSessions(): number {
  db().prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now());
  return (db().prepare('SELECT count(*) AS n FROM sessions').get() as { n: number }).n;
}

// ---- Attempts, per address

const attempts = new Map<string, { failures: number; last: number; until: number }>();
const WINDOW = 15 * 60_000;
const FREE_ATTEMPTS = 5;

/** The seconds to wait before a new attempt from this address (0: right away). */
export function waitBeforeAttempt(ip: string): number {
  const entry = attempts.get(ip);
  return entry ? Math.max(0, Math.ceil((entry.until - Date.now()) / 1000)) : 0;
}

/** One more failure: after 5 in 15 minutes, a 5 s wait, then double for each failure (15 min at most). */
export function recordFailure(ip: string): void {
  const at = Date.now();
  if (attempts.size > 10_000) for (const [key, e] of attempts) if (at - e.last > WINDOW && at >= e.until) attempts.delete(key);
  const previous = attempts.get(ip);
  const entry = previous && at - previous.last <= WINDOW ? previous : { failures: 0, last: at, until: 0 };
  entry.failures++;
  entry.last = at;
  if (entry.failures >= FREE_ATTEMPTS) entry.until = at + Math.min(WINDOW, 5000 * 2 ** (entry.failures - FREE_ATTEMPTS));
  attempts.set(ip, entry);
}

export function recordSuccess(ip: string): void {
  attempts.delete(ip);
}
