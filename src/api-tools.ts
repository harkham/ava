// Tool routes: sources (built-in packs + MCP), catalog, installation, OAuth connection of MCP servers, vault, tools per
// agent, Google.
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from './config.ts';
import { lastDriveCheck } from './core/connections.ts';
import { curated } from './core/catalog.ts';
import { closeClient, deleteMcpServer, getMcpServer, ID_PATTERN, refreshTools, saveMcpServer } from './core/mcp.ts';
import { disconnectOAuth, finishOAuth, oauthStatus, saveOAuthClient, startOAuth } from './core/mcp-oauth.ts';
import { browseRegistry, startSync, syncState } from './core/mcp-registry.ts';
import { declaredTools, getAgent, getReadyAgent } from './core/registry.ts';
import { accessChoices } from './core/tools.ts';
import { RIGHTS, rightsList, rightsOf, rightsText } from './core/google-accounts.ts';
import { accountRights, connectGoogleMailAccount, findGoogleAccount, getMailAccount, googleMailAddresses } from './core/mail.ts';
import { getAgentToolSettings, listSources, setAgentToolSettings } from './core/toolsources.ts';
import { deleteSecret, listSecrets, resolveTemplate, setSecret } from './core/vault.ts';
import {
  authorizationUrl,
  clearGoogleFolder,
  disconnectGoogle,
  googleStatus,
  handleCallback,
  saveGoogleClient,
  setGoogleFolder,
} from './tools/google-drive.ts';
import { t, translateAll } from './core/language.ts';

const Access = z.enum(['lecture', 'ecriture', 'validation']);

const InstallBody = z.object({
  id: z.string().regex(ID_PATTERN, 'ID: lowercase letters, digits and hyphens (31 characters at most).'),
  name: z.string().trim().min(1),
  description: z.string().default(''),
  source: z.string().default('manuel'),
  transport: z.enum(['http', 'stdio']),
  url: z.string().url().optional(),
  command: z.string().trim().optional(),
  args: z.array(z.string()).default([]),
  fields: z
    .array(
      z.object({
        kind: z.enum(['header', 'env']),
        name: z.string().regex(/^[A-Za-z0-9_-]+$/, 'Invalid header or variable name'),
        value: z.string().default(''),
        secret: z.boolean().default(false),
        format: z.string().optional(),
      }),
    )
    .default([]),
});

export async function registerToolsApi(app: FastifyInstance): Promise<void> {
  // ---- Sources and catalog
  app.get('/api/sources', async () => {
    const sources = listSources();
    const drive = sources.find(s => s.kind === 'integre' && s.id === 'google-drive');
    const check = lastDriveCheck();
    if (drive && check?.problem) {
      drive.ready = false;
      drive.error = check.state;
    }
    return sources;
  });

  app.get('/api/catalog', async () => {
    const sources = new Map(listSources().map((s) => [s.id, s]));
    // A built-in pack is always there: we call it “installed” only once it is ready (e.g. Drive connected).
    return translateAll(curated).map((entry) => ({
      ...entry,
      installed: entry.kind === 'integre' ? !!sources.get(entry.id)?.ready : sources.has(entry.id),
    }));
  });

  // ---- Local index of the MCP registry: browse, sort, sync
  app.get('/api/registry/browse', async (req) => {
    const query = z
      .object({
        q: z.string().optional(),
        sort: z.enum(['popularite', 'telechargements', 'recents', 'nom']).default('popularite'),
        kind: z.enum(['tous', 'distant', 'npm']).default('tous'),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.query);
    const installed = new Set(listSources().map((s) => s.details?.source));
    const result = browseRegistry(query);
    return { ...result, items: result.items.map((item) => ({ ...item, installed: installed.has(item.id) })), sync: syncState() };
  });
  app.get('/api/registry/status', async () => syncState());
  app.post('/api/registry/sync', async () => {
    void startSync();
    return syncState();
  });

  // ---- MCP servers
  app.post('/api/mcp-servers', async (req) => {
    const body = InstallBody.parse(req.body);
    const existing = getMcpServer(body.id);
    const headers: Record<string, string> = {};
    const env: Record<string, string> = {};
    for (const field of body.fields) {
      const target = field.kind === 'header' ? headers : env;
      const previous = field.kind === 'header' ? existing?.headers[field.name] : existing?.env[field.name];
      if (!field.value) {
        if (previous) target[field.name] = previous; // field left empty when editing: we keep the old value
        continue;
      }
      let value = field.value;
      if (field.secret) {
        const secretName = `mcp.${body.id}.${field.name}`;
        setSecret(secretName, field.value);
        value = `{{secret:${secretName}}}`;
      }
      target[field.name] = (field.format ?? '{{value}}').replace('{{value}}', value);
    }
    if (body.transport === 'stdio') {
      // The working folders under {{data}} are created in advance (some servers refuse a missing folder).
      for (const template of [...body.args, ...Object.values(env)]) {
        if (template.startsWith('{{data}}/')) fs.mkdirSync(resolveTemplate(template), { recursive: true });
      }
    }
    return saveMcpServer({ ...body, headers, env });
  });

  app.post('/api/mcp-servers/:id/refresh', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const tools = await refreshTools(id);
    return { tools: tools.length };
  });

  app.delete('/api/mcp-servers/:id', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    await deleteMcpServer(id);
    return { ok: true };
  });

  // ---- OAuth connection of a remote MCP server (src/core/mcp-oauth.ts). Secrets and tokens never leave.
  const httpServer = (id: string) => {
    const server = getMcpServer(id);
    if (!server) throw Object.assign(new Error(t('Unknown MCP server: {id}', { id })), { statusCode: 404 });
    if (server.transport !== 'http' || !server.url) throw Object.assign(new Error(t('OAuth only applies to remote servers.')), { statusCode: 400 });
    return server;
  };
  app.get('/api/mcp-servers/:id/oauth', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    httpServer(id);
    return oauthStatus(id);
  });
  // The application given by the service (client ID, and secret if there is one).
  app.put('/api/mcp-servers/:id/oauth/client', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const { clientId, clientSecret } = z.object({ clientId: z.string().trim().min(1), clientSecret: z.string().trim().optional() }).parse(req.body);
    httpServer(id);
    saveOAuthClient(id, clientId, clientSecret || undefined);
    await closeClient(id);
    return oauthStatus(id);
  });
  // “Connect”: the address of the service's consent page, which the interface opens; or already connected.
  app.post('/api/mcp-servers/:id/oauth/start', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const server = httpServer(id);
    const url = await startOAuth(id, server.url!);
    if (url) return { url };
    await closeClient(id);
    await refreshTools(id).catch(() => undefined);
    return { connected: true };
  });
  app.post('/api/mcp-servers/:id/oauth/disconnect', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    httpServer(id);
    disconnectOAuth(id);
    await closeClient(id);
    return oauthStatus(id);
  });
  // Browser navigation: the service comes back here after your consent, then we return to the Tools page.
  app.get('/api/oauth/mcp/callback', async (req, reply) => {
    const { code, state, error, error_description } = z
      .object({ code: z.string().optional(), state: z.string().default(''), error: z.string().optional(), error_description: z.string().optional() })
      .parse(req.query);
    try {
      if (error || !code) throw new Error(error === 'access_denied' ? t('Connection refused.') : (error_description ?? error ?? t('Incomplete response from the service.')));
      const serverId = await finishOAuth(state, code, (id) => getMcpServer(id)?.url ?? undefined);
      await closeClient(serverId);
      await refreshTools(serverId).catch(() => undefined); // an error stays visible on the server's card
      return reply.redirect(`${config.publicUrl}/#/tools/mcp-ok`);
    } catch (e) {
      return reply.redirect(backToTools('mcp-error', e));
    }
  });

  // ---- Vault (names only: the values never leave)
  app.get('/api/vault', async () => listSecrets());
  app.put('/api/vault/:name', async (req) => {
    const { name } = z.object({ name: z.string() }).parse(req.params);
    const { value } = z.object({ value: z.string().min(1) }).parse(req.body);
    setSecret(name, value);
    return { ok: true };
  });
  app.delete('/api/vault/:name', async (req) => {
    deleteSecret(z.object({ name: z.string() }).parse(req.params).name);
    return { ok: true };
  });

  // ---- An agent's tools
  app.get('/api/agents/:id/tools', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const agent = getAgent(id);
    if (!agent?.def) throw Object.assign(new Error(t('Unknown or broken agent: {id}', { id })), { statusCode: 404 });
    return {
      // access: the level written in the code; the one chosen here, if there is one, is in active (key harnais:<name>).
      declared: declaredTools(agent.def).map((tool) => ({ name: tool.name, description: translateAll(tool.description), access: tool.access, choices: accessChoices(tool) })),
      active: getAgentToolSettings(id),
      sources: listSources(),
    };
  });

  app.put('/api/agents/:id/tools', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const { tools } = z.object({ tools: z.array(z.object({ key: z.string(), access: Access })) }).parse(req.body);
    getReadyAgent(id);
    setAgentToolSettings(id, tools);
    return { ok: true };
  });

  // ---- Google Drive
  app.get('/api/google/status', async () => googleStatus());
  app.put('/api/google/client', async (req) => {
    const { clientId, clientSecret } = z.object({ clientId: z.string().trim().min(10), clientSecret: z.string().trim().min(5) }).parse(req.body);
    saveGoogleClient(clientId, clientSecret);
    return googleStatus();
  });
  app.post('/api/google/disconnect', async () => {
    // An address that is also used to send emails: we forget the Drive token without revoking the access at Google.
    const account = googleStatus().account?.toLowerCase();
    await disconnectGoogle({ revoke: !account || !googleMailAddresses().includes(account) });
    return googleStatus();
  });
  // The folder the Drive tools are limited to.
  app.put('/api/google/folder', async (req) => {
    const { link } = z.object({ link: z.string() }).parse(req.body);
    await setGoogleFolder(link);
    return googleStatus();
  });
  app.delete('/api/google/folder', async () => {
    clearGoogleFolder();
    return googleStatus();
  });
  // Browser navigation (not a fetch call): redirects to Google, then comes back to the interface.
  app.get('/api/oauth/google/start', async (_req, reply) => {
    try {
      return reply.redirect(authorizationUrl());
    } catch (error) {
      return reply.redirect(backToTools('google-error', error));
    }
  });
  // A Google account for mail or the calendar (Tools → Mail, Tools → Google Calendar): same OAuth client and same return address
  // as Drive. ?rights=send,read,calendar: what is asked of Google. ?account=<number>: “Reconnect” this account, Google
  // suggests its address; without rights, those it has.
  app.get('/api/oauth/google/mail/start', async (req, reply) => {
    const { account: id, rights } = z
      .object({ account: z.coerce.number().int().optional(), rights: z.string().transform((list) => list.split(',')).pipe(z.array(z.enum(RIGHTS)).min(1)).optional() })
      .parse(req.query);
    try {
      const account = id ? getMailAccount(id) : undefined;
      return reply.redirect(authorizationUrl('mail', account?.from_address, rights ?? (account ? rightsList(accountRights(account)) : ['send'])));
    } catch (error) {
      return reply.redirect(backToTools('google-error', error));
    }
  });
  app.get('/api/oauth/google/callback', async (req, reply) => {
    const { code, state, error } = z.object({ code: z.string().optional(), state: z.string().default(''), error: z.string().optional() }).parse(req.query);
    try {
      if (error || !code) throw new Error(error === 'access_denied' ? t('Connection refused.') : (error ?? t('Incomplete response from Google.')));
      const result = await handleCallback(code, state);
      if (result.purpose === 'mail') {
        const existing = findGoogleAccount(result.email);
        const before = existing ? rightsList(accountRights(existing)) : [];
        // “Add” with an address that is already there: its new token replaces the old one, and must keep its rights.
        // Google is asked again for all of them together.
        if (!result.known && before.some((right) => !result.granted.includes(right))) {
          return reply.redirect(authorizationUrl('mail', result.email, RIGHTS.filter((right) => before.includes(right) || result.granted.includes(right))));
        }
        const { account, reconnected } = connectGoogleMailAccount(result.email, result.refreshToken, rightsOf(result.granted));
        const text = reconnected ? t('The Google account {from_address} is reconnected.', { from_address: account.from_address }) : t('Google account added: {from_address}.', { from_address: account.from_address });
        const missing = result.missing.length > 0 ? ` ${t('Not granted at Google: {rights}.', { rights: rightsText(rightsOf(result.missing)) })}` : '';
        return reply.redirect(`${config.publicUrl}/#/tools/mail-ok/${encodeURIComponent(text + missing)}`);
      }
      return reply.redirect(`${config.publicUrl}/#/tools/google-ok`);
    } catch (e) {
      return reply.redirect(backToTools('google-error', e));
    }
  });
}

const backToTools = (status: string, error: unknown) =>
  `${config.publicUrl}/#/tools/${status}/${encodeURIComponent(error instanceof Error ? error.message : String(error))}`;
