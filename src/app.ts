// Ava's web server (API, external calls, interface), without starting anything else: src/server.ts listens with it, and
// the tests use it to check that every route really is behind the sign-in (test/login.test.ts).
import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import { registerApi } from './api.ts';
import { registerAuth } from './api-auth.ts';
import { registerChatApi } from './api-chat.ts';
import { registerHooksApi } from './api-hooks.ts';
import { registerMailApi } from './api-mail.ts';
import { registerModelServersApi } from './api-model-servers.ts';
import { registerFilesApi } from './api-files.ts';
import { registerPhoneApi } from './api-phone.ts';
import { registerPushApi } from './api-push.ts';
import { registerRemindersApi } from './api-reminders.ts';
import { registerServersApi } from './api-servers.ts';
import { registerSetupApi } from './api-setup.ts';
import { registerActivityApi } from './api-activity.ts';
import { registerToolsApi } from './api-tools.ts';
import { registerVoiceApi } from './api-voice.ts';
import { config } from './config.ts';
import { connectionsChanged } from './core/pauses.ts';
import { language, messageZod, t, translateAll } from './core/language.ts';

/**
 * What can repair a connection, or change what an agent needs: an account, a key, a server, an agent's tools. The agents
 * waiting for it start again right away instead of at the next check.
 */
const CONNECTIONS = /^\/api\/(mcp-servers|google|mail\/accounts|vault|settings\/(keys|model|model-servers)|agents\/[^/]+\/(tools|settings))(\/|$)/;
const RETURN = /^\/api\/oauth\/(google|mcp)\/callback\?/;

export async function buildApp(options: { webDist?: string } = {}): Promise<FastifyInstance> {
  const webDist = options.webDist ?? config.webDist;
  // A single proxy in front of Ava (Traefik): the visitor's address is the last one it adds (limit on attempts).
  const app = Fastify({ logger: { level: 'warn' }, trustProxy: (_address, hop) => hop === 0 });

  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof ZodError) return reply.status(400).send({ error: messageZod(error) });
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(error);
    return reply.status(status).send({ error: error instanceof Error ? error.message : String(error) });
  });

  app.addHook('onResponse', async (req, reply) => {
    if (reply.statusCode < 400 && (req.method === 'GET' ? RETURN.test(req.url) : CONNECTIONS.test(req.url))) connectionsChanged();
  });

  // First: the sign-in protects all the routes declared after it, except those it lets through.
  await registerAuth(app);
  await registerApi(app);
  await registerModelServersApi(app);
  await registerToolsApi(app);
  await registerChatApi(app);
  await registerPushApi(app);
  await registerVoiceApi(app);
  await registerHooksApi(app);
  await registerMailApi(app);
  await registerFilesApi(app);
  await registerServersApi(app);
  await registerPhoneApi(app);
  await registerActivityApi(app);
  await registerRemindersApi(app);
  await registerSetupApi(app);

  // “Share” to the installed app (manifest.webmanifest): its service worker keeps what is shared on the device and opens
  // the Chat (web/public/sw.js). Without it, nothing is read here: the Chat opens, and says that nothing arrived.
  app.post('/share', { onRequest: async (_req, reply) => reply.redirect('/#/chat/share', 303) }, async () => undefined);

  // In production, the server also serves the built interface (npm run build). Locally, Vite does (port 5173).
  if (fs.existsSync(webDist)) {
    // The manifest of the installable app, in Ava's language (its name, its description, its shortcuts).
    const manifest = path.join(webDist, 'manifest.webmanifest');
    if (fs.existsSync(manifest)) {
      app.get('/manifest.webmanifest', (_req, reply) =>
        reply.type('application/manifest+json').send(JSON.stringify({ ...translateAll(JSON.parse(fs.readFileSync(manifest, 'utf8'))), lang: language() })),
      );
    }
    await app.register(fastifyStatic, { root: webDist });
    app.setNotFoundHandler((req, reply) =>
      // /hooks/: nothing but POST /hooks/<agent> with its key (this path is open without signing in).
      req.url.startsWith('/api/') || req.url.startsWith('/hooks/')
        ? reply.status(404).send({ error: t('Unknown route') })
        : reply.sendFile('index.html'),
    );
  }
  return app;
}
