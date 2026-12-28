// The sign-in in front of all of Ava's routes. By default, every route requires a session: the only exceptions are the
// sign-in page, the interface files and its manifest, /healthz (cluster probes), POST /hooks/<agent> (which has its own
// API key), /privacy (the privacy policy, which Google requires to publish the OAuth application) and POST /share (which
// only opens the Chat). A route
// added later is therefore protected automatically (test/login.test.ts checks it route by route).
//
// The cookie: HttpOnly, SameSite=Lax (the Google and MCP sign-in callbacks arrive from another site), Secure if
// HIVE_URL is https. Requests that change something must come from HIVE_URL: Ava does not trust the proxy's headers
// (Traefik talks to her over http).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from './config.ts';
import {
  checkPassword,
  checkSession,
  checkSetupCode,
  countSessions,
  createSession,
  deleteOtherSessions,
  deleteSession,
  ensureSetupCode,
  passwordIsSet,
  recordFailure,
  recordSuccess,
  SESSION_DAYS,
  setPassword,
  waitBeforeAttempt,
} from './core/auth.ts';
import { codes, t } from './core/language.ts';
import { knownLanguage } from './core/hive-settings.ts';
import { changeLanguage } from './core/registry.ts';
import { openSetup, setupSummary } from './core/setup.ts';

const COOKIE = 'hive_session';
/** The only routes open without a session ('/*': the interface files, served by @fastify/static). */
export const OPEN_ROUTES = new Set([
  '/healthz',
  '/hooks/:agentId',
  '/api/auth/status',
  '/api/auth/login',
  '/api/auth/first-login',
  '/privacy',
  '/confidentialite',
  '/manifest.webmanifest',
  '/share',
  '/*',
]);

const secure = config.publicUrl.startsWith('https://');
const allowedOrigin = new URL(config.publicUrl).origin;

function readCookie(req: FastifyRequest): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === COOKIE) return value.join('=') || undefined;
  }
  return undefined;
}

function setCookie(reply: FastifyReply, token: string | null): void {
  const parts = [`${COOKIE}=${token ?? ''}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${token ? SESSION_DAYS * 86_400 : 0}`];
  reply.header('set-cookie', [...parts, ...(secure ? ['Secure'] : [])].join('; '));
}

/** Is a session open? Also extends its cookie. */
function authenticated(req: FastifyRequest, reply: FastifyReply): boolean {
  const token = readCookie(req);
  const { valid, renewed } = checkSession(token);
  if (renewed) setCookie(reply, token!);
  return valid;
}

/** Too many errors from this address: the response to send back, or null. */
function throttled(req: FastifyRequest, reply: FastifyReply) {
  const wait = waitBeforeAttempt(req.ip);
  return wait > 0 ? reply.status(429).header('retry-after', String(wait)).send({ error: t('Too many attempts: try again in {wait} s.', { wait }) }) : null;
}

export async function registerAuth(app: FastifyInstance): Promise<void> {
  app.addHook('onRequest', async (req, reply) => {
    const route = req.routeOptions.url;
    // A request that changes something from another site's page: refused (on top of SameSite=Lax).
    const origin = req.headers.origin;
    if (origin && origin !== allowedOrigin && !route?.startsWith('/hooks/') && route !== '/share' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      return reply.status(403).send({ error: t('Origin refused.') });
    }
    if (route !== undefined && OPEN_ROUTES.has(route)) return;
    if (!authenticated(req, reply)) return reply.status(401).send({ error: t('Sign-in required'), code: 'connexion_requise' });
  });

  app.get('/api/auth/status', async (req, reply) => {
    const set = passwordIsSet();
    if (!set) ensureSetupCode();
    const connected = set && authenticated(req, reply);
    // The language is given even when signed out: the sign-in screen follows it. Null: never chosen.
    return { connected, passwordSet: set, language: knownLanguage(), ...(connected ? { sessions: countSessions() } : {}) };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const { password } = z.object({ password: z.string().max(200) }).parse(req.body);
    if (throttled(req, reply)) return reply;
    if (!passwordIsSet()) return reply.status(409).send({ error: t('No password yet: choose one with the first sign-in code.') });
    if (!(await checkPassword(password))) {
      recordFailure(req.ip);
      return reply.status(401).send({ error: t('Incorrect password.') });
    }
    recordSuccess(req.ip);
    setCookie(reply, createSession(req.headers['user-agent']));
    return { connected: true };
  });

  // The first password, with the code written in the server logs, and the language chosen on this screen.
  app.post('/api/auth/first-login', async (req, reply) => {
    const { code, password, language } = z
      .object({ code: z.string().max(40), password: z.string().max(200), language: z.enum(codes).optional() })
      .parse(req.body);
    if (throttled(req, reply)) return reply;
    if (passwordIsSet()) return reply.status(409).send({ error: t('A password already exists: sign in.') });
    ensureSetupCode();
    if (!checkSetupCode(code)) {
      recordFailure(req.ip);
      return reply.status(401).send({ error: t('Incorrect code: it is written in the server logs.') });
    }
    await setPassword(password);
    if (language) await changeLanguage(language);
    openSetup();
    recordSuccess(req.ip);
    setCookie(reply, createSession(req.headers['user-agent']));
    return { connected: true, setup: setupSummary()?.open ?? false };
  });

  // The following routes require a session (they are not in OPEN_ROUTES).
  app.post('/api/auth/logout', async (req, reply) => {
    deleteSession(readCookie(req));
    setCookie(reply, null);
    return { connected: false };
  });

  app.post('/api/auth/password', async (req, reply) => {
    const { current, next } = z.object({ current: z.string().max(200), next: z.string().max(200) }).parse(req.body);
    if (throttled(req, reply)) return reply;
    if (!(await checkPassword(current))) {
      recordFailure(req.ip);
      return reply.status(400).send({ error: t('Current password is incorrect.') });
    }
    // All sessions are closed: the other devices will have to sign in again, this one gets a new session.
    await setPassword(next);
    setCookie(reply, createSession(req.headers['user-agent']));
    return { sessions: countSessions() };
  });

  app.post('/api/auth/logout-others', async (req) => {
    deleteOtherSessions(readCookie(req)!);
    return { sessions: countSessions() };
  });
}
