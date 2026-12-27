// Lightening a long conversation: the whole history is sent again with each message, and most of its weight comes from
// old tool results (web pages, documents). Beyond a threshold, those of past rounds are shortened; your messages, the
// replies and the latest rounds stay whole. Once lightened, the history does not change until the threshold is next
// exceeded: the API cache keeps working in between.
import type { BetaContentBlockParam, BetaMessageParam } from './types.ts';
import { t } from './language.ts';

const MAX_CHARS = 120_000;
/** The latest exchanges, kept whole. */
const KEEP_TURNS = 3;
const MAX_RESULT = 600;

type Block = BetaContentBlockParam;

/** One of your messages (and not tool results sent back to Claude). */
const isTurn = (m: BetaMessageParam) => m.role === 'user' && (!Array.isArray(m.content) || !m.content.some((b) => b.type === 'tool_result'));

export function compactHistory(messages: BetaMessageParam[], maxChars = MAX_CHARS): BetaMessageParam[] {
  if (JSON.stringify(messages).length <= maxChars) return messages;
  const turns = messages.flatMap((m, i) => (isTurn(m) ? [i] : []));
  const cut = turns.at(-KEEP_TURNS) ?? 0;
  if (turns.length <= KEEP_TURNS) return messages;
  return messages.map((message, i) => {
    if (i >= cut || !Array.isArray(message.content)) return message;
    const content = (message.content as Block[]).flatMap((block) => shorten(block, message.role));
    // The API would reject an empty message.
    return { ...message, content: content.length > 0 ? content : [{ type: 'text', text: t('(web search, results removed)') }] } as BetaMessageParam;
  });
}

function shorten(block: Block, role: BetaMessageParam['role']): Block[] {
  if (block.type === 'tool_result') {
    const { content } = block;
    if (typeof content === 'string') {
      return content.length > MAX_RESULT ? [{ ...block, content: t('{content}\n[… shortened: old result, call the tool again if needed]', { content: content.slice(0, MAX_RESULT) }) }] : [block];
    }
    return JSON.stringify(content ?? '').length > MAX_RESULT ? [{ ...block, content: t('[Old result removed: call the tool again if needed]') }] : [block];
  }
  if (role !== 'assistant') return [block];
  // Past thinking is no longer useful. A call executed by the API and its result are removed together: one without the
  // other would be rejected; and a citation points to a result that is no longer there.
  if (block.type === 'thinking' || block.type === 'redacted_thinking') return [];
  if (block.type === 'server_tool_use' || block.type.endsWith('_tool_result')) return [];
  if (block.type === 'text') return block.text.trim() ? [{ type: 'text', text: block.text }] : [];
  return [block];
}
