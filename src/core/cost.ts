// Prices in dollars per million tokens (public prices of the Claude and OpenAI APIs, December 2026).
// Only used to show an estimate: the invoice is authoritative (platform.claude.com, platform.openai.com).
// The models of your own servers have the price you gave them: costOf, in model-servers.ts.
import { providerOf } from './llm.ts';

export interface Price {
  input: number;
  output: number;
  cacheRead: number;
  /** Beyond this number of input tokens (cache included), the whole request is billed at these multiples. */
  long?: { above: number; input: number; output: number };
}
const LONG_OPENAI = { above: 272_000, input: 2, output: 1.5 };
const LONG_HAIKU = { above: 100_000, input: 5, output: 5 };
const PRICES: Record<string, Price> = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-opus-5-6': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-sonnet-5-6': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, long: LONG_HAIKU },
  'gpt-6.3-astra': { input: 8, output: 40, cacheRead: 0.4, long: LONG_OPENAI },
  'gpt-6.2-sol': { input: 2, output: 10, cacheRead: 0.1, long: LONG_OPENAI },
  'gpt-6.1-terra': { input: 1, output: 5, cacheRead: 0.05, long: LONG_OPENAI },
  'gpt-6-luna': { input: 0.1, output: 0.5, cacheRead: 0.01, long: LONG_OPENAI },
};
/** The price of an unknown model, for each provider. */
const UNKNOWN = { anthropic: 'claude-opus-5-5', openai: 'gpt-6.3-astra' };

/**
 * The API may answer with the dated name of the model (gpt-6.2-sol-2026-11-05): the price is that of the short name.
 */
function priceOf(model: string): Price {
  const name = MODELS.find((m) => model === m || model.startsWith(`${m}-`)) ?? UNKNOWN[providerOf(model) === 'openai' ? 'openai' : 'anthropic'];
  return PRICES[name]!;
}

/** Models offered in the agent settings. */
export const MODELS = Object.keys(PRICES);

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  server_tool_use?: { web_search_requests?: number | null } | null;
}

/** Web search: $10 per 1,000, with both (reading a page only costs its tokens). */
const WEB_SEARCH_USD = 0.01;

export function costUsd(model: string, usage: Usage, price: Price = priceOf(model)): number {
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const long = price.long && usage.input_tokens + cacheRead + cacheWrite > price.long.above ? price.long : undefined;
  const reading = usage.input_tokens * price.input + cacheRead * price.cacheRead + cacheWrite * price.input * 1.25;
  return (
    (reading * (long?.input ?? 1) + usage.output_tokens * price.output * (long?.output ?? 1)) / 1_000_000 +
    (usage.server_tool_use?.web_search_requests ?? 0) * WEB_SEARCH_USD
  );
}
