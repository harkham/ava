// Everything a harness (harnesses/<id>/harness.ts) or a tool (src/tools/*.ts) needs, in one place.
import { locale, t } from './core/language.ts';
import type { AnyTool, BetaMessage, BetaToolUnion, HarnessDef, ToolDef } from './core/types.ts';
import { z } from 'zod';

export { z } from 'zod';
export { ToolContent } from './core/tools.ts';
// Ava's language: t() for a text that has its translation (languages/), locale() for a date. A harness of your own can do
// without it and write its texts directly.
export { locale, t } from './core/language.ts';
export type {
  AgentContext,
  AgentDef,
  Attachment,
  HarnessDef,
  BetaContentBlock,
  BetaContentBlockParam,
  BetaMessage,
  BetaMessageParam,
  BetaTextBlockParam,
  BetaTool,
  BetaToolUnion,
  ConversationAbout,
  ConversationApi,
  BetaToolResultBlockParam,
  ClaudeParams,
  Effort,
  ToolContext,
  ToolDef,
} from './core/types.ts';

export const defineHarness = (def: HarnessDef): HarnessDef => def;

export const defineTool = <S extends z.ZodObject>(def: ToolDef<S>): ToolDef<S> => def;

/**
 * A tool executed by the Claude API itself (web search, page reading): Ava only declares it, and the definition can
 * depend on the model. The result arrives directly in Claude's response.
 */
export function defineServerTool(def: { name: string; description: string; definition: (model: string) => BetaToolUnion }): AnyTool {
  return {
    name: def.name,
    description: def.description,
    input: z.object({}),
    access: 'lecture',
    server: def.definition,
    run: () => {
      throw new Error(t('{name} is run by the model’s API, not by Ava.', { name: def.name }));
    },
  };
}

/** Today's date, written out in full and in Ava's language: for the system prompt. */
export const today = (): string => new Date().toLocaleDateString(locale(), { dateStyle: 'full' });

/**
 * The text of a Claude response. Consecutive “text” blocks are pieces of the same text (the API splits it around
 * citations): they are joined back as they are. A text separated by something else (a web search…) starts a new
 * paragraph.
 */
export function textOf(message: BetaMessage): string {
  let text = '';
  let previousWasText = false;
  for (const block of message.content) {
    if (block.type === 'text') {
      text += !previousWasText && text ? `\n\n${block.text}` : block.text;
      previousWasText = true;
    } else {
      previousWasText = false;
    }
  }
  return text.trim();
}
