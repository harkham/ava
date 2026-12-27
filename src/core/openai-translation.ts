// Translating between Ava's format (the messages of the Claude API) and OpenAI's Responses API, in both directions.
// Only pure functions: the call itself is in openai.ts.
//
// An OpenAI response must go back as is in the next round (encrypted reasoning, tool calls, message phases, in order),
// which Claude's blocks cannot express. Its original items are therefore kept in the signature of a “thinking” block
// placed at the start of the response: the trace. When the history comes back here, the trace replaces the translation;
// when it goes to Claude, it is removed (withoutOpenAITraces). If the history was trimmed (history.ts removes old
// thinking), the trace is missing and the message is simply translated.
import type OpenAI from 'openai';
import type { BetaContentBlock, BetaContentBlockParam, BetaMessage, BetaMessageParam, ClaudeParams } from './types.ts';
import { t } from './language.ts';

type Response = OpenAI.Responses.Response;
type Request = OpenAI.Responses.ResponseCreateParamsNonStreaming;
type Element = OpenAI.Responses.ResponseInputItem;
type Part = OpenAI.Responses.ResponseInputText | OpenAI.Responses.ResponseInputImage | OpenAI.Responses.ResponseInputFile;

const TRACE = 'openai:';
const isTrace = (block: { type: string; signature?: unknown }) =>
  block.type === 'thinking' && typeof block.signature === 'string' && block.signature.startsWith(TRACE);

// ---- The history, to Claude

/**
 * The history without what comes from OpenAI and the Claude API would refuse: the trace (fake signature), the web
 * searches done there and their citations. The text and the calls to Ava's tools stay.
 */
export function withoutOpenAITraces(messages: BetaMessageParam[]): BetaMessageParam[] {
  return messages.map((message) => {
    if (message.role !== 'assistant' || !Array.isArray(message.content) || !message.content.some(isTrace)) return message;
    const content = message.content.flatMap((block): BetaContentBlockParam[] => {
      if (block.type === 'text') return block.text.trim() ? [{ type: 'text', text: block.text }] : [];
      return block.type === 'tool_use' ? [block] : [];
    });
    // An empty message would be refused by the API.
    return { ...message, content: content.length > 0 ? content : [{ type: 'text', text: t('(answer without text)') }] };
  });
}

// ---- The request, to OpenAI

export function toOpenAI(params: ClaudeParams): Request {
  const tools: OpenAI.Responses.Tool[] = [];
  let web = 0;
  for (const tool of params.tools ?? []) {
    if ('input_schema' in tool) {
      tools.push({
        type: 'function',
        name: tool.name,
        description: tool.description ?? '',
        parameters: { properties: {}, ...(tool.input_schema as Record<string, unknown>) },
        // Strict mode refuses optional parameters; Ava checks what she receives herself (Zod).
        strict: false,
      });
    } else if (/^web_(search|fetch)_/.test(tool.type)) {
      // OpenAI has only one tool to search and to read a page: both lead to it, and their limits add up.
      web += ('max_uses' in tool && tool.max_uses) || 5;
    } else throw new Error(t('The tool {type} does not exist at OpenAI.', { type: tool.type }));
  }
  if (web > 0) tools.push({ type: 'web_search' });
  const { system } = params;
  return {
    model: params.model,
    ...(system ? { instructions: typeof system === 'string' ? system : system.map((block) => block.text).join('\n\n') } : {}),
    input: params.messages.flatMap(itemsOf),
    ...(tools.length > 0 ? { tools } : {}),
    // The count covers only OpenAI's tools, not Ava's.
    ...(web > 0 ? { max_tool_calls: web } : {}),
    max_output_tokens: params.max_tokens,
    reasoning: { effort: params.output_config?.effort ?? 'medium', summary: 'auto' },
    // Nothing is kept at OpenAI: the reasoning comes back encrypted, and goes out again with the history.
    store: false,
    include: ['reasoning.encrypted_content', ...(web > 0 ? (['web_search_call.action.sources'] as const) : [])],
  };
}

function itemsOf(message: BetaMessageParam): Element[] {
  const blocks = typeof message.content === 'string' ? [{ type: 'text' as const, text: message.content }] : ((message.content ?? []) as BetaContentBlockParam[]);
  if (message.role === 'assistant') return assistantItems(blocks);
  const results: Element[] = [];
  const parts: Part[] = [];
  for (const block of blocks) {
    if (block.type === 'tool_result') {
      const error = block.is_error ? t('Error: ') : '';
      const content = block.content ?? '';
      results.push({
        type: 'function_call_output',
        call_id: block.tool_use_id,
        output:
          typeof content === 'string'
            ? error + content
            : [...(error ? [{ type: 'input_text' as const, text: error }] : []), ...content.flatMap((b) => partOf(b as BetaContentBlockParam))],
      });
    } else parts.push(...partOf(block));
  }
  return [...results, ...(parts.length > 0 ? [{ role: message.role === 'system' ? ('developer' as const) : ('user' as const), content: parts }] : [])];
}

function assistantItems(blocks: BetaContentBlockParam[]): Element[] {
  const trace = blocks.find(isTrace) as { signature: string } | undefined;
  if (trace) return JSON.parse(trace.signature.slice(TRACE.length)) as Element[];
  // A response from Claude: the text and the tool calls. Its thinking and its searches can only be read by Claude.
  return blocks.flatMap((block): Element[] => {
    if (block.type === 'text' && block.text.trim()) return [{ role: 'assistant', content: block.text }];
    if (block.type === 'tool_use') return [{ type: 'function_call', call_id: block.id, name: block.name, arguments: JSON.stringify(block.input ?? {}) }];
    return [];
  });
}

/**
 * A content block (message, or tool result). The files referenced by file_id already have OpenAI's (attachments.ts).
 */
function partOf(block: BetaContentBlockParam): Part[] {
  if (block.type === 'text') return block.text ? [{ type: 'input_text', text: block.text }] : [];
  if (block.type === 'image') {
    const { source } = block;
    if (source.type === 'file') return [{ type: 'input_image', detail: 'auto', file_id: source.file_id }];
    return [{ type: 'input_image', detail: 'auto', image_url: source.type === 'url' ? source.url : `data:${source.media_type};base64,${source.data}` }];
  }
  if (block.type === 'document') {
    const { source } = block;
    const title = block.title || 'document';
    if (source.type === 'file') return [{ type: 'input_file', file_id: source.file_id }];
    if (source.type === 'url') return [{ type: 'input_file', file_url: source.url }];
    if (source.type === 'base64') {
      return [{ type: 'input_file', filename: /\.pdf$/i.test(title) ? title : `${title}.pdf`, file_data: `data:${source.media_type};base64,${source.data}` }];
    }
    if (source.type === 'text') {
      return [{ type: 'input_text', text: `<document titre=${JSON.stringify(title)}>\n${block.context ? `${block.context}\n\n` : ''}${source.data}\n</document>` }];
    }
  }
  throw new Error(t('“{type}” content cannot be sent to OpenAI.', { type: block.type }));
}

// ---- The response, from OpenAI

export function fromOpenAI(response: Response, requestId: string | null): BetaMessage {
  if (response.status === 'failed' || response.error) throw new Error(t('OpenAI API: {message}', { message: response.error?.message ?? t('failed response') }));
  const blocks: unknown[] = [];
  const thoughts: string[] = [];
  const refusal: string[] = [];
  let tools = 0;
  let searches = 0;
  const final = response.output.some((item) => item.type === 'message' && item.phase === 'final_answer');
  for (const item of response.output) {
    if (item.type === 'reasoning') thoughts.push(...item.summary.map((s) => s.text));
    else if (item.type === 'function_call') {
      tools++;
      blocks.push({ type: 'tool_use', id: item.call_id, name: item.name, input: argumentsOf(item.arguments) });
    } else if (item.type === 'web_search_call') {
      if (item.action?.type === 'search') searches++;
      blocks.push(...webBlocks(item));
    } else if (item.type === 'message') {
      for (const part of item.content) {
        if (part.type === 'refusal') refusal.push(part.refusal);
        // What it says while working is not the result: when there is a final answer, it goes with the thinking.
        else if (item.phase === 'commentary' && final) thoughts.push(part.text);
        else blocks.push({ type: 'text', text: part.text, citations: citationsOf(part.annotations) });
      }
    }
  }
  const { usage } = response;
  const details = usage?.input_tokens_details as { cached_tokens?: number; cache_write_tokens?: number } | undefined;
  const read = details?.cached_tokens ?? 0;
  const texts = details?.cache_write_tokens ?? 0;
  const reason = response.status === 'incomplete' ? (response.incomplete_details?.reason ?? 'inconnu') : null;
  if (reason && reason !== 'max_output_tokens' && reason !== 'content_filter') throw new Error(t('OpenAI API: incomplete response ({reason}).', { reason }));
  const refused = refusal.length > 0 || reason === 'content_filter';
  return {
    id: response.id,
    type: 'message',
    role: 'assistant',
    model: response.model,
    content: [{ type: 'thinking', thinking: thoughts.join('\n\n'), signature: TRACE + JSON.stringify(toSendBack(response.output)) }, ...blocks] as BetaContentBlock[],
    stop_reason: refused ? 'refusal' : reason ? 'max_tokens' : tools > 0 ? 'tool_use' : 'end_turn',
    stop_details: refused ? { type: 'refusal', category: null, explanation: refusal.join('\n') || t('content filtered by OpenAI') } : null,
    stop_sequence: null,
    usage: {
      // OpenAI counts everything it read, cache included; Claude separates the three.
      input_tokens: Math.max(0, (usage?.input_tokens ?? 0) - read - texts),
      output_tokens: usage?.output_tokens ?? 0,
      cache_read_input_tokens: read,
      cache_creation_input_tokens: texts,
      server_tool_use: { web_search_requests: searches, web_fetch_requests: 0 },
    },
    _request_id: requestId,
  } as unknown as BetaMessage;
}

/**
 * What goes out again in the next round. Without encrypted reasoning, OpenAI would look for the item on its side, where
 * nothing is kept.
 */
function toSendBack(output: Response['output']): unknown[] {
  return output.flatMap((item): unknown[] => {
    if (item.type === 'reasoning') return item.encrypted_content ? [item] : [];
    if (item.type === 'web_search_call' && item.action?.type === 'search') {
      // The list of pages consulted is only used for the log.
      const { sources: _sources, ...action } = item.action;
      return [{ ...item, action }];
    }
    return [item];
  });
}

/** Unreadable parameters reach the tool as is, under a name it does not know: it answers with what is missing. */
function argumentsOf(json: string): unknown {
  try {
    const value: unknown = JSON.parse(json || '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // See below.
  }
  return { parametres_illisibles: json };
}

/** A search or a page read, in the words of the log and the chat. The result matters for the agent's protection. */
function webBlocks(item: OpenAI.Responses.ResponseFunctionWebSearch): unknown[] {
  const { id, action, status } = item;
  const failure = status === 'failed' ? { error_code: 'unavailable' } : null;
  if (action?.type === 'search') {
    const query = action.queries?.join(' · ') ?? '';
    const pages = (action.sources ?? []).flatMap((s) => ('url' in s && s.url ? [{ type: 'web_search_result', url: s.url, title: s.url, encrypted_content: '', page_age: null }] : []));
    return [
      { type: 'server_tool_use', id, name: 'web_search', input: { query } },
      { type: 'web_search_tool_result', tool_use_id: id, content: failure ? { type: 'web_search_tool_result_error', ...failure } : pages },
    ];
  }
  const url = (action && 'url' in action && action.url) || '';
  return [
    { type: 'server_tool_use', id, name: 'web_fetch', input: { url } },
    { type: 'web_fetch_tool_result', tool_use_id: id, content: failure ? { type: 'web_fetch_tool_result_error', ...failure } : { type: 'web_fetch_result', url } },
  ];
}

function citationsOf(annotations: OpenAI.Responses.ResponseOutputText['annotations'] | undefined): unknown[] | null {
  const citations = (annotations ?? []).flatMap((a) =>
    a.type === 'url_citation' ? [{ type: 'web_search_result_location', url: a.url, title: a.title, cited_text: '', encrypted_index: '' }] : [],
  );
  return citations.length > 0 ? citations : null;
}
