// The model providers Ava knows how to call, and who a model belongs to. Nothing else here: no key, no call.
export const PROVIDERS = ['anthropic', 'openai'] as const;
export type Provider = (typeof PROVIDERS)[number];

export const PROVIDER_NAME: Record<Provider, string> = { anthropic: 'Claude', openai: 'OpenAI' };

/** Where a model runs: at a provider, or on one of the servers you connected (model-servers.ts). */
export type ModelSource = Provider | `server:${string}`;

/** A model of a server is written “<server>:<model>”. The model may hold colons too (qwen3:4b), the server never does. */
export function splitModel(model: string): { server: string; name: string } | null {
  const at = model.indexOf(':');
  return at > 0 ? { server: model.slice(0, at), name: model.slice(at + 1) } : null;
}

/** An unknown name is taken for a Claude model: Ava's format and history are Claude's. */
export function providerOf(model: string): ModelSource {
  const own = splitModel(model);
  if (own) return `server:${own.server}`;
  return /^(gpt-|o\d)/.test(model) ? 'openai' : 'anthropic';
}

export const isServer = (source: ModelSource): source is `server:${string}` => source.startsWith('server:');
/** Web search is done by Claude and OpenAI themselves: a model of your servers has none. */
export const canSearchWeb = (model: string): boolean => !isServer(providerOf(model));
