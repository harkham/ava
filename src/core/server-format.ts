// Between Ava's messages and a server that speaks the format of the Claude API without being Claude (model-servers.ts).
// Only pure functions: the calls are in model-servers.ts. Such a server ignores what it does not know, often without
// saying so: what it cannot do is taken out here, and its answer is put back into the shape the harnesses expect.
import type Anthropic from '@anthropic-ai/sdk';
import type { BetaContentBlock, BetaContentBlockParam, BetaMessage, BetaMessageParam, ClaudeParams } from './types.ts';
import { t } from './language.ts';

type Request = Anthropic.Messages.MessageCreateParamsNonStreaming;

/** What is known of a model, null when the server does not say. In tokens. */
export interface Limits {
  context: number | null;
  maxOutput: number | null;
  images: boolean | null;
}

/**
 * The start of the signature of a thinking block that comes from a server, then the name of the model and, on a new
 * line, its own signature. Claude would refuse the block, and another model could not read it.
 */
const TRACE = 'server:';
const signatureFrom = (block: { type: string; signature?: unknown }, model: string): string | null => {
  const mark = `${TRACE}${model}\n`;
  return typeof block.signature === 'string' && block.signature.startsWith(mark) ? block.signature.slice(mark.length) : null;
};
const isTrace = (block: { type: string; signature?: unknown }) =>
  block.type === 'thinking' && typeof block.signature === 'string' && block.signature.startsWith(TRACE);

/** An empty message would be refused. */
const orPlaceholder = (content: BetaContentBlockParam[]): BetaContentBlockParam[] =>
  content.length > 0 ? content : [{ type: 'text', text: t('(answer without text)') }];

/** The history for Claude, without the thinking of the models of your servers. */
export function withoutServerTraces(messages: BetaMessageParam[]): BetaMessageParam[] {
  return messages.map((message) => {
    if (message.role !== 'assistant' || !Array.isArray(message.content) || !message.content.some(isTrace)) return message;
    return { ...message, content: orPlaceholder(message.content.filter((block) => !isTrace(block))) };
  });
}

// ---- The request

/** model: as Ava writes it (“<server>:<model>”); name: as the server knows it. */
export function toServer(params: ClaudeParams, name: string, limits: Limits): Request {
  // Only the tools of Ava. Some servers accept web_search without an error, and never search anything.
  const tools = (params.tools ?? []).filter((tool) => 'input_schema' in tool);
  const isTurn = (m: BetaMessageParam) => m.role === 'user' && (!Array.isArray(m.content) || !m.content.some((b) => b.type === 'tool_result'));
  const turn = params.messages.findLastIndex(isTurn);
  const effort = params.output_config?.effort;
  return {
    model: name,
    // Some refuse to be asked for more than they can read and write in all.
    max_tokens: Math.min(params.max_tokens, limits.maxOutput ?? Infinity, limits.context ? Math.max(1024, Math.floor(limits.context / 2)) : Infinity),
    ...(params.system ? { system: params.system } : {}),
    ...(tools.length > 0 ? { tools } : {}),
    messages: params.messages.map((message, i) => ({ role: message.role, content: contentOf(message, params.model, i > turn, limits) })),
    ...(params.thinking ? { thinking: { type: 'adaptive' } } : {}),
    // The two highest levels only exist at Claude and OpenAI.
    ...(effort ? { output_config: { effort: effort === 'xhigh' || effort === 'max' ? 'high' : effort } } : {}),
  } as Request;
}

/** current: since your last message, where a model needs its own thinking to go on after a tool. Older, it only takes room. */
function contentOf(message: BetaMessageParam, model: string, current: boolean, limits: Limits): string | BetaContentBlockParam[] {
  if (!Array.isArray(message.content)) return message.content ?? '';
  if (message.role !== 'assistant') return message.content.map((block) => readable(block, limits));
  return orPlaceholder(message.content.flatMap((block): BetaContentBlockParam[] => {
    if (block.type === 'text') return block.text.trim() ? [{ type: 'text', text: block.text }] : [];
    if (block.type === 'tool_use') return [{ type: 'tool_use', id: block.id, name: block.name, input: block.input }];
    const signature = current && block.type === 'thinking' ? signatureFrom(block, model) : null;
    // The rest can only be read by who wrote it: the thinking of another model, a web search with its citations.
    return signature !== null && block.type === 'thinking' ? [{ type: 'thinking', thinking: block.thinking, signature }] : [];
  }));
}

/** A document becomes text, since these servers only know text and images. */
function readable(block: BetaContentBlockParam, limits: Limits): BetaContentBlockParam {
  if (block.type === 'tool_result') {
    const { type, tool_use_id, content, is_error } = block;
    return { type, tool_use_id, ...(is_error ? { is_error } : {}), content: Array.isArray(content) ? (content.map((b) => readable(b as BetaContentBlockParam, limits)) as typeof content) : (content ?? '') };
  }
  if (block.type === 'image' && limits.images === false) return { type: 'text', text: t('[An image is attached here, but this model cannot see images: say so if it matters.]') };
  if (block.type !== 'document') return block;
  const { title, context, source } = block;
  if (source.type !== 'text') return { type: 'text', text: t('[A PDF is attached here{extra}, but this model cannot read PDFs: say so if it matters.]', { extra: title ? ` (${title})` : '' }) };
  return { type: 'text', text: `<document${title ? ` title=${JSON.stringify(title)}` : ''}>\n${context ? `${context}\n\n` : ''}${source.data}\n</document>` };
}

// ---- The answer

/** About four characters per token: when a server does not count them, a price must still count for something. */
const roughly = (value: unknown): number => Math.ceil(JSON.stringify(value).length / 4);

/** request.model: as Ava writes it, it is what the cost and the log are about. Null: the answer is empty. */
export function fromServer(answer: Anthropic.Messages.Message, request: ClaudeParams): BetaMessage | null {
  const { model } = request;
  // Some servers send null for an empty list, a call without an identifier, or one Claude would refuse in the history.
  const content = (answer.content ?? []).flatMap((block, i): BetaContentBlock[] => {
    if (block.type === 'text') return block.text ? [{ type: 'text', text: block.text, citations: null }] : [];
    if (block.type === 'thinking') return block.thinking ? [{ type: 'thinking', thinking: block.thinking, signature: `${TRACE}${model}\n${block.signature ?? ''}` }] : [];
    if (block.type !== 'tool_use') return [];
    return [{ type: 'tool_use', id: (block.id || `call_${answer.id}_${i}`).replace(/[^a-zA-Z0-9_-]/g, '_'), name: block.name, input: block.input ?? {} }];
  });
  const calls = content.some((block) => block.type === 'tool_use');
  const stop = answer.stop_reason ?? 'end_turn';
  if (stop === 'end_turn' && !calls && !content.some((block) => block.type === 'text' && block.text.trim())) return null;
  const usage = answer.usage ?? {};
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  return {
    ...answer,
    model,
    content,
    // The calls say it better than the reason given: a harness that gets one without the other would stop there.
    stop_reason: calls && stop !== 'max_tokens' ? 'tool_use' : stop === 'tool_use' ? 'end_turn' : stop,
    usage: {
      ...usage,
      input_tokens: usage.input_tokens || (cacheRead + cacheWrite > 0 ? 0 : roughly([request.system, request.tools, request.messages])),
      output_tokens: usage.output_tokens || roughly(content),
      cache_read_input_tokens: cacheRead,
      cache_creation_input_tokens: cacheWrite,
    },
  } as unknown as BetaMessage;
}
