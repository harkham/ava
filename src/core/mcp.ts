// MCP client: Ava connects to the installed servers, gets their tools and calls them for the agents. The calls go
// through ctx.runTools like the other tools: log, simulation and approval apply. Transports: http (Streamable HTTP, SSE
// as a fallback) and stdio (a program started on the server, e.g. npx).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import pkg from '../../package.json' with { type: 'json' };
import { db, now, parseJson } from './db.ts';
import { backgroundProvider } from './mcp-oauth.ts';
import { deleteSecretsWithPrefix, resolveTemplate } from './vault.ts';
import { t } from './language.ts';

export interface McpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string };
}

export interface McpServer {
  id: string;
  name: string;
  description: string;
  source: string;
  transport: 'http' | 'stdio';
  url: string | null;
  command: string | null;
  args: string[];
  headers: Record<string, string>;
  env: Record<string, string>;
  tools: McpTool[];
  tools_at: string | null;
  last_error: string | null;
  created_at: string;
}

type Row = Omit<McpServer, 'args' | 'headers' | 'env' | 'tools'> & { args: string; headers: string; env: string; tools: string };
const fromRow = (row: Row): McpServer => ({
  ...row,
  args: parseJson<string[]>(row.args) ?? [],
  headers: parseJson<Record<string, string>>(row.headers) ?? {},
  env: parseJson<Record<string, string>>(row.env) ?? {},
  tools: parseJson<McpTool[]>(row.tools) ?? [],
});

export const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,30}$/;

export function listMcpServers(): McpServer[] {
  return (db().prepare('SELECT * FROM mcp_servers ORDER BY name').all() as Row[]).map(fromRow);
}

export function getMcpServer(id: string): McpServer | undefined {
  const row = db().prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as Row | undefined;
  return row && fromRow(row);
}

export interface McpServerInput {
  id: string;
  name: string;
  description?: string;
  source?: string;
  transport: 'http' | 'stdio';
  url?: string;
  command?: string;
  args?: string[];
  headers?: Record<string, string>;
  env?: Record<string, string>;
}

/** Saves (or replaces) a server, then connects to it to list its tools. */
export async function saveMcpServer(input: McpServerInput): Promise<McpServer> {
  if (!ID_PATTERN.test(input.id)) throw new Error(t('Invalid ID: lowercase letters, digits and hyphens, 31 characters at most.'));
  if (input.transport === 'http' && !input.url) throw new Error(t('Server address missing.'));
  if (input.transport === 'stdio' && !input.command) throw new Error(t('Command missing.'));
  const at = now();
  db()
    .prepare(
      `INSERT INTO mcp_servers (id, name, description, source, transport, url, command, args, headers, env, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, description = excluded.description, source = excluded.source,
         transport = excluded.transport, url = excluded.url, command = excluded.command, args = excluded.args,
         headers = excluded.headers, env = excluded.env, updated_at = excluded.updated_at`,
    )
    .run(
      input.id,
      input.name,
      input.description ?? '',
      input.source ?? 'manuel',
      input.transport,
      input.url ?? null,
      input.command ?? null,
      JSON.stringify(input.args ?? []),
      JSON.stringify(input.headers ?? {}),
      JSON.stringify(input.env ?? {}),
      at,
      at,
    );
  await closeClient(input.id);
  await refreshTools(input.id).catch(() => undefined); // the error is kept in last_error and shown
  return getMcpServer(input.id)!;
}

export async function deleteMcpServer(id: string): Promise<void> {
  await closeClient(id);
  db().prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
  db().prepare("DELETE FROM agent_tools WHERE substr(tool_key, 1, length(?)) = ?").run(`mcp:${id}:`, `mcp:${id}:`);
  deleteSecretsWithPrefix(`mcp.${id}.`);
}

// ---- Connections (kept open between two runs; a stdio server stays running)
const clients = new Map<string, Promise<Client>>();

async function connect(server: McpServer): Promise<Client> {
  const headers = Object.fromEntries(Object.entries(server.headers).map(([k, v]) => [k, resolveTemplate(v)]));
  if (server.transport === 'stdio') {
    const env = Object.fromEntries(Object.entries(server.env).map(([k, v]) => [k, resolveTemplate(v)]));
    const client = new Client({ name: pkg.name, version: pkg.version });
    const transport = new StdioClientTransport({
      command: server.command!,
      args: server.args.map(resolveTemplate),
      env: { ...getDefaultEnvironment(), ...env },
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    try {
      await client.connect(transport);
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : error}${stderr ? `\n${stderr.trim()}` : ''}`);
    }
    return client;
  }
  const url = new URL(server.url!);
  // OAuth connection (src/core/mcp-oauth.ts) if an application is saved for this server: the SDK sends the token and
  // refreshes it by itself. Otherwise, only the configured headers.
  const authProvider = backgroundProvider(server.id);
  try {
    const client = new Client({ name: pkg.name, version: pkg.version });
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers }, authProvider }));
    return client;
  } catch (streamableError) {
    // Old servers: SSE transport.
    try {
      const client = new Client({ name: pkg.name, version: pkg.version });
      await client.connect(new SSEClientTransport(url, { requestInit: { headers }, authProvider }));
      return client;
    } catch {
      throw streamableError;
    }
  }
}

function getClient(id: string): Promise<Client> {
  let pending = clients.get(id);
  if (!pending) {
    const server = getMcpServer(id);
    if (!server) return Promise.reject(new Error(t('Unknown MCP server: {id}', { id })));
    pending = connect(server);
    pending.catch(() => clients.delete(id));
    clients.set(id, pending);
  }
  return pending;
}

export async function closeClient(id: string): Promise<void> {
  const pending = clients.get(id);
  clients.delete(id);
  if (pending) await pending.then((client) => client.close()).catch(() => undefined);
}

export async function closeAllClients(): Promise<void> {
  await Promise.all([...clients.keys()].map(closeClient));
}

/** Connects and updates the server's list of tools (kept in the database for the interface). */
export async function refreshTools(id: string): Promise<McpTool[]> {
  try {
    await closeClient(id);
    const client = await getClient(id);
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: 30_000 });
      for (const tool of page.tools) {
        tools.push({
          name: tool.name,
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema as Record<string, unknown>,
          annotations: tool.annotations,
        });
      }
      cursor = page.nextCursor;
    } while (cursor);
    db().prepare('UPDATE mcp_servers SET tools = ?, tools_at = ?, last_error = NULL WHERE id = ?').run(JSON.stringify(tools), now(), id);
    return tools;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    db().prepare('UPDATE mcp_servers SET last_error = ? WHERE id = ?').run(message, id);
    throw new Error(message);
  }
}

/**
 * Does the server answer? With the connection the agents use, kept if it works and opened again once if it does not. The
 * error is kept for the interface, as when the tools are refreshed.
 */
export async function pingServer(id: string): Promise<void> {
  const ask = async () => void (await (await getClient(id)).listTools(undefined, { timeout: 20_000 }));
  try {
    await ask().catch(async () => {
      await closeClient(id);
      await ask();
    });
    db().prepare('UPDATE mcp_servers SET last_error = NULL WHERE id = ?').run(id);
  } catch (error) {
    db().prepare('UPDATE mcp_servers SET last_error = ? WHERE id = ?').run(error instanceof Error ? error.message : String(error), id);
    throw error;
  }
}

/** Calls a tool and turns its result into text for Claude. An error reported by the server is thrown. */
export async function callMcpTool(id: string, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  let client = await getClient(id);
  const call = () => client.callTool({ name, arguments: args }, undefined, { signal, timeout: 120_000 });
  let result;
  try {
    result = await call();
  } catch (error) {
    if (signal?.aborted) throw error;
    // Connection lost (server restarted…): reconnect once.
    await closeClient(id);
    client = await getClient(id);
    result = await call();
  }
  const text = contentToText(result);
  if (result.isError) throw new Error(text || t('The MCP server reported an error.'));
  return text;
}

function contentToText(result: Record<string, unknown>): string {
  const content = Array.isArray(result.content) ? (result.content as Array<Record<string, any>>) : [];
  const parts = content.map((item) => {
    switch (item.type) {
      case 'text':
        return String(item.text);
      case 'image':
        return t('[image {mimeType} not passed on]', { mimeType: item.mimeType ?? '' });
      case 'audio':
        return t('[audio {mimeType} not passed on]', { mimeType: item.mimeType ?? '' });
      case 'resource':
        return item.resource?.text ?? t('[resource {uri}]', { uri: item.resource?.uri ?? '' });
      case 'resource_link':
        return t('[link {uri}{extra}]', { uri: item.uri ?? '', extra: item.name ? t(': {text}', { text: item.name }) : '' });
      default:
        return JSON.stringify(item);
    }
  });
  if (parts.length === 0 && result.structuredContent !== undefined) return JSON.stringify(result.structuredContent, null, 2);
  if (parts.length === 0 && 'toolResult' in result) return JSON.stringify(result.toolResult, null, 2);
  return parts.join('\n');
}
