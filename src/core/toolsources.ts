// The tool sources (built-in packs + MCP servers) and an agent's effective tools: those declared in its harness, plus
// those enabled for it in the interface (agent_tools table).
import { z } from 'zod';
import { getPack, packs } from '../tools/packs.ts';
import { db } from './db.ts';
import { callMcpTool, getMcpServer, listMcpServers, type McpServer, type McpTool } from './mcp.ts';
import { canSearchWeb, splitModel } from './llm.ts';
import { oauthStatus } from './mcp-oauth.ts';
import { declaredTools, getReadyAgent, type ReadyAgent } from './registry.ts';
import { accessChoices, toToolDefinition } from './tools.ts';
import type { AnyTool, ToolAccess } from './types.ts';
import { t, translateAll } from './language.ts';

/** Key of a setting that changes the level of a tool declared in the harness (same table as the added tools). */
const HARNESS = 'harnais:';

const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

export interface SourceTool {
  key: string;
  /** Name seen by Claude. */
  name: string;
  description: string;
  inputSchema: unknown;
  /** Level suggested when it is enabled. */
  defaultAccess: ToolAccess;
  /** Levels that can be chosen (none for a tool executed by the API). */
  choices: ToolAccess[];
  readOnlyHint?: boolean;
}

export interface ToolSource {
  id: string;
  kind: 'integre' | 'mcp';
  name: string;
  description: string;
  ready: boolean;
  message?: string;
  error?: string | null;
  details?: { transport: string; target: string; source: string; toolsAt: string | null; oauth?: ReturnType<typeof oauthStatus> };
  tools: SourceTool[];
}

/** Tool name accepted by the API (letters, digits, _ and -, 64 characters at most). */
function mcpToolName(serverId: string, tool: string): string {
  return `${serverId.replaceAll('-', '_')}__${tool}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
}

function mcpSourceTools(server: McpServer): SourceTool[] {
  return server.tools.map((tool) => ({
    key: `mcp:${server.id}:${tool.name}`,
    name: mcpToolName(server.id, tool.name),
    description: tool.description ?? tool.title ?? '',
    inputSchema: tool.inputSchema,
    // Enabling a tool means allowing it: it runs without asking (“with your approval” remains a choice, tool by tool).
    // A tool the server declares read-only also runs in simulation; the others, only for real.
    defaultAccess: tool.annotations?.readOnlyHint ? 'lecture' : 'ecriture',
    choices: ['lecture', 'ecriture', 'validation'],
    readOnlyHint: tool.annotations?.readOnlyHint,
  }));
}

export function listSources(): ToolSource[] {
  const integrated: ToolSource[] = packs.map((pack) => {
    const status = pack.status();
    return {
      id: pack.id,
      kind: 'integre',
      name: translateAll(pack.name),
      description: translateAll(pack.description),
      ready: status.ready,
      message: status.message,
      tools: pack.tools.map((tool) => {
        const def = toToolDefinition(tool);
        return {
          key: `pack:${pack.id}:${tool.name}`,
          name: tool.name,
          description: translateAll(tool.description),
          // A server tool (web) has no schema: the API defines it.
          inputSchema: 'input_schema' in def ? def.input_schema : null,
          defaultAccess: tool.access,
          choices: accessChoices(tool),
        };
      }),
    };
  });
  const mcp: ToolSource[] = listMcpServers().map((server) => ({
    id: server.id,
    kind: 'mcp',
    name: server.name,
    description: server.description,
    ready: !server.last_error && server.tools.length > 0,
    error: server.last_error,
    details: {
      transport: server.transport,
      target: server.transport === 'http' ? server.url! : [server.command, ...server.args].join(' '),
      source: server.source,
      toolsAt: server.tools_at,
      // Remote servers: their OAuth connection (never the secrets or the tokens).
      oauth: server.transport === 'http' ? oauthStatus(server.id) : undefined,
    },
    tools: mcpSourceTools(server),
  }));
  return [...integrated, ...mcp];
}

// ---- Enabling per agent
export function getAgentToolSettings(agentId: string): Array<{ tool_key: string; access: ToolAccess }> {
  return db().prepare('SELECT tool_key, access FROM agent_tools WHERE agent_id = ? ORDER BY tool_key').all(agentId) as Array<{
    tool_key: string;
    access: ToolAccess;
  }>;
}

export function setAgentToolSettings(agentId: string, tools: Array<{ key: string; access: ToolAccess }>): void {
  // The level chosen for a harness tool must be possible for it. A tool that is no longer there is ignored, like one
  // from a deleted source.
  const declared = declaredTools(getReadyAgent(agentId).def);
  for (const { key, access } of tools) {
    const tool = key.startsWith(HARNESS) ? declared.find((t) => t.name === key.slice(HARNESS.length)) : undefined;
    if (!tool) continue;
    const choices = accessChoices(tool);
    if (choices.length === 0) throw badRequest(t('{name} is run by the Claude API: its level cannot be set.', { name: tool.name }));
    if (!choices.includes(access)) throw badRequest(t('{name} cannot wait for your approval: it needs the current run.', { name: tool.name }));
  }
  const d = db();
  const own = d.prepare('SELECT model FROM agent_settings WHERE agent_id = ?').get(agentId) as { model: string | null } | undefined;
  if (own?.model && !canSearchWeb(own.model) && tools.some(({ key, access }) => buildTool(key, access)?.server)) {
    throw badRequest(t('This agent runs on {model}, which cannot search the web: choose a Claude or OpenAI model for it first.', { model: splitModel(own.model)!.name }));
  }
  d.exec('BEGIN');
  try {
    d.prepare('DELETE FROM agent_tools WHERE agent_id = ?').run(agentId);
    const insert = d.prepare('INSERT INTO agent_tools (agent_id, tool_key, access) VALUES (?, ?, ?)');
    for (const tool of tools) insert.run(agentId, tool.key, tool.access);
    d.exec('COMMIT');
  } catch (error) {
    d.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Whether the agent needs a model that searches the web by itself, which those of your own servers cannot do. Not a chat:
 * it does the rest without the web, and says so.
 */
export const searchesWeb = (agent: ReadyAgent): boolean => agent.harness !== 'chat' && resolveAgentTools(agent).some((tool) => tool.server);

/** Refuses a model that cannot search the web for an agent that does. */
export function checkWebWith(agent: ReadyAgent, model: string): void {
  if (!canSearchWeb(model) && searchesWeb(agent)) {
    throw badRequest(t('{agent} searches the web, which only Claude and OpenAI models can do. Choose one of them, or remove its web tools first.', { agent: agent.def.name }));
  }
}

/** Builds the executable tool for an enabled key, with the chosen access level. */
function buildTool(key: string, access: ToolAccess): AnyTool | undefined {
  const [kind, sourceId, toolName] = key.split(':');
  if (!sourceId || !toolName) return undefined;
  if (kind === 'pack') {
    const tool = getPack(sourceId)?.tools.find((t) => t.name === toolName);
    return tool && withAccess(tool, access);
  }
  if (kind === 'mcp') {
    const server = getMcpServer(sourceId);
    const tool: McpTool | undefined = server?.tools.find((t) => t.name === toolName);
    if (!server || !tool) return undefined;
    return {
      name: mcpToolName(server.id, tool.name),
      description: t('{description}\n\n(Tool from the MCP server “{name}”.)', { description: tool.description ?? tool.title ?? '', name: server.name }).trim(),
      input: z.record(z.string(), z.unknown()),
      jsonSchema: tool.inputSchema,
      access,
      external: true,
      run: (input: Record<string, unknown>) => callMcpTool(server.id, tool.name, input),
    };
  }
  return undefined;
}

/** The tool at the requested level, if that level is possible for it; otherwise as is. */
function withAccess(tool: AnyTool, access: ToolAccess | undefined): AnyTool {
  return access && accessChoices(tool).includes(access) ? { ...tool, access } : tool;
}

/**
 * All of an agent's tools for a run: those from the code first (at the level chosen in the interface if there is one),
 * then those enabled in the interface.
 */
export function resolveAgentTools(agent: ReadyAgent): AnyTool[] {
  const settings = getAgentToolSettings(agent.id);
  const levels = new Map(settings.filter((s) => s.tool_key.startsWith(HARNESS)).map((s) => [s.tool_key.slice(HARNESS.length), s.access]));
  const tools = declaredTools(agent.def).map((tool) => withAccess(tool, levels.get(tool.name)));
  const names = new Set(tools.map((t) => t.name));
  for (const setting of settings) {
    const tool = buildTool(setting.tool_key, setting.access);
    if (!tool || names.has(tool.name)) continue; // already declared in the harness, or source deleted
    names.add(tool.name);
    tools.push(tool);
  }
  return tools;
}
