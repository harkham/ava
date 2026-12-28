// Converts the tools (defined with Zod) to the API format, and runs Claude's tool calls.
import { z } from 'zod';
import { createApproval } from './approvals.ts';
import { recordEvent } from './journal.ts';
import type { AnyTool, BetaContentBlock, BetaToolResultBlockParam, BetaToolUnion, ToolAccess, ToolContext } from './types.ts';
import { messageZod, t, translateAll } from './language.ts';

/** Model used to display the definition of a server tool when no model is given (interface). */
const DISPLAY_MODEL = 'claude-opus-5-5';

const ACCESS_NOTE: Record<AnyTool['access'], string> = {
  lecture: '',
  ecriture: '',
  validation:
    '\n\nThis tool requires the user’s approval: the call is not executed right away, it is put on hold until they decide.',
};

/**
 * The levels you can choose for a tool: none for a tool run by the API (Ava can neither simulate it nor hold it back),
 * no “with your approval” for a tool that needs the current run (needsRun), and only that for a tool that never acts
 * without it (approvalOnly).
 */
export function accessChoices(tool: AnyTool): ToolAccess[] {
  if (tool.server) return [];
  if (tool.approvalOnly) return ['validation'];
  if (tool.acts) return ['ecriture', 'validation'];
  return tool.needsRun ? ['lecture', 'ecriture'] : ['lecture', 'ecriture', 'validation'];
}

export function toToolDefinition(tool: AnyTool, model: string = DISPLAY_MODEL): BetaToolUnion {
  // Tool run by the API (web search…): its definition is sent as is.
  if (tool.server) return tool.server(model);
  const { $schema: _ignored, ...schema } = tool.jsonSchema ?? translatedDescriptions(z.toJSONSchema(tool.input));
  return {
    name: tool.name,
    description: translateAll(tool.description) + translateAll(ACCESS_NOTE[tool.access]),
    input_schema: withoutSafeIntBounds(schema) as { type: 'object' },
  };
}

/** The parameter descriptions in Ava's language. Only those: an enum value must stay the one in the code. */
function translatedDescriptions(schema: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(schema), (key, value) => (key === 'description' && typeof value === 'string' ? translateAll(value) : value));
}

/** z.number().int() adds ±2^53 bounds to the schema: useless for Claude, so they are removed. */
function withoutSafeIntBounds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSafeIntBounds);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, v]) => !((key === 'minimum' || key === 'maximum') && Math.abs(Number(v)) === Number.MAX_SAFE_INTEGER))
      .map(([key, v]) => [key, withoutSafeIntBounds(v)]),
  );
}

/**
 * A tool result that Claude receives as blocks (a PDF…) rather than as text. Everywhere else (log, result of an
 * approval), `summary` replaces it: megabytes of base64 are not copied there.
 */
export class ToolContent {
  readonly blocks: Exclude<BetaToolResultBlockParam['content'], string | undefined>;
  readonly summary: string;
  constructor(blocks: ToolContent['blocks'], summary: string) {
    this.blocks = blocks;
    this.summary = summary;
  }
}

interface ExecuteOptions {
  tools: AnyTool[];
  runId: number;
  dryRun: boolean;
  signal: AbortSignal;
  toolContext: ToolContext;
  guard?: Guard;
  direct?: Direct;
}

/** What lets a request leave by itself: only in the chat, for a message you typed (ToolDef.asked, ToolDef.fromChat). */
export interface Direct {
  /** Everything you wrote in the conversation, and only you. */
  written(): string;
  /** What has already left by itself for this message: the same action is not repeated without you. */
  done: Set<string>;
  /** Starts the few seconds during which you can cancel; returns how many. */
  leave(approvalId: number): number;
}

/** The protection of a run: exposed becomes true as soon as outside content has entered it, guarded or not. */
export interface Guard {
  /** The agent's setting, or the one of the exposed agent that handed it the task. */
  active: boolean;
  exposed: boolean;
}

/** The start of the name of the tools that hand a task to another agent (agent_<id>, src/tools/agents.ts). */
const DELEGATION_PREFIX = 'agent_';

/**
 * Runs each tool_use block of the response and returns all the tool_result blocks, in the order of the blocks (to send
 * back to Claude in a single “user” message). A tool error does not break the run: it is sent back to Claude with
 * is_error, so that it can correct or give up.
 */
export async function executeToolCalls(content: BetaContentBlock[], options: ExecuteOptions): Promise<BetaToolResultBlockParam[]> {
  // Only our own tools: the server tools (server_tool_use) have already been run by the API.
  const calls = content.filter((block): block is Extract<BetaContentBlock, { type: 'tool_use' }> => block.type === 'tool_use');

  const execute = async (block: (typeof calls)[number]): Promise<BetaToolResultBlockParam> => {
    options.signal.throwIfAborted();
    recordEvent(options.runId, 'appel_outil', block.name, { id: block.id, input: block.input });
    const { text, blocks, isError } = await runOne(block.name, block.input, options);
    recordEvent(options.runId, 'resultat_outil', block.name + (isError ? t(' (error)') : ''), {
      id: block.id,
      result: text,
      isError,
    });
    return { type: 'tool_result', tool_use_id: block.id, content: blocks ?? text, ...(isError ? { is_error: true } : {}) };
  };

  // Tasks handed to different agents start at the same time (Claude only asks for them together if they are
  // independent). The rest goes in order, like two tasks for the same agent: it reads then writes its notes.
  let inOrder: Promise<unknown> = Promise.resolve();
  const perAgent = new Map<string, Promise<unknown>>();
  const pending = calls.map((block) => {
    const delegation = block.name.startsWith(DELEGATION_PREFIX);
    const after = delegation ? (perAgent.get(block.name) ?? Promise.resolve()) : inOrder;
    const result = after.then(
      () => execute(block),
      () => execute(block),
    );
    const done = result.then(
      () => undefined,
      () => undefined,
    );
    if (delegation) perAgent.set(block.name, done);
    else inOrder = done;
    return result;
  });
  // Everything is awaited before returning, even if one of them stops (run stopped): nothing is still running behind.
  const outcomes = await Promise.allSettled(pending);
  const failed = outcomes.find((outcome) => outcome.status === 'rejected');
  if (failed) throw failed.reason;
  // Stopped during its tools (an answer awaited, a task handed over): it stops there, without one more request.
  options.signal.throwIfAborted();
  return outcomes.map((outcome) => (outcome as PromiseFulfilledResult<BetaToolResultBlockParam>).value);
}

async function runOne(
  name: string,
  rawInput: unknown,
  options: ExecuteOptions,
): Promise<{ text: string; blocks?: ToolContent['blocks']; isError: boolean }> {
  const tool = options.tools.find((t) => t.name === name);
  if (!tool) return { text: t('Unknown tool: {name}', { name }), isError: true };

  const parsed = tool.input.safeParse(rawInput);
  if (!parsed.success) return { text: t('Invalid parameters: {error}', { error: messageZod(parsed.error) }), isError: true };

  if (options.dryRun && tool.access !== 'lecture') {
    return { text: t('[simulation] {name} was not executed (simulation mode: nothing is written).', { name }), isError: false };
  }

  // Protection: after outside content (which may contain malicious instructions), a write waits for your approval.
  const held = !!options.guard?.active && options.guard.exposed && tool.access === 'ecriture' && !tool.onlyYou && accessChoices(tool).includes('validation');
  const asks = tool.access === 'validation' || !!tool.needsApproval?.(parsed.data);
  if ((asks && !tool.withoutApproval?.(parsed.data)) || held) {
    let summary: string | null = null;
    try {
      summary = (await tool.preview?.(parsed.data, options.toolContext)) ?? null;
    } catch (error) {
      // A preview that fails (e.g. note not found) is sent back to Claude as a tool error.
      return { text: error instanceof Error ? error.message : String(error), isError: true };
    }
    const approval = createApproval({ runId: options.runId, agentId: options.toolContext.agentId, tool: name, input: parsed.data, summary });
    // You asked for this very action in the chat: that is your approval, unless outside content could have steered it.
    // It takes a setting of its own to accept that too (fromChat).
    const askedHere = () => (options.guard?.exposed === false ? tool.asked?.(parsed.data, options.direct!.written()) : null);
    const target = options.direct ? (tool.fromChat?.(parsed.data) ?? askedHere() ?? null) : null;
    const once = `${name} ${target}`;
    const seconds = options.direct && target !== null && !options.direct.done.has(once) ? options.direct.leave(approval.id) : null;
    if (seconds !== null) options.direct!.done.add(once);
    recordEvent(options.runId, 'validation', t('Request #{id}: {summary}', { id: approval.id, summary: summary ?? name }), { approvalId: approval.id, input: parsed.data, ...(held ? { protection: true } : {}), ...(seconds !== null ? { direct: true } : {}) });
    if (seconds !== null) {
      return {
        text: t('Request #{id} recorded: it leaves by itself in {seconds} seconds, unless the user cancels it. Say so in one short sentence, without saying that it is done. Do not request it again.', { id: approval.id, seconds }),
        isError: false,
      };
    }
    return {
      text: t('Request #{id} recorded: the action will run only if the user approves it. Do not request it again.', { id: approval.id }),
      isError: false,
    };
  }

  try {
    const result = await tool.run(parsed.data, options.toolContext);
    return { text: stringify(result), ...(result instanceof ToolContent ? { blocks: result.blocks } : {}), isError: false };
  } catch (error) {
    return { text: error instanceof Error ? error.message : String(error), isError: true };
  } finally {
    // Even an error message can come from outside. After the call and not before: a task handed over looks at what the
    // run had read until then, not at its own answer.
    if (options.guard && tool.external) options.guard.exposed = true;
  }
}

export function stringify(value: unknown): string {
  if (value instanceof ToolContent) return value.summary;
  if (value === undefined || value === null) return 'OK';
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}
