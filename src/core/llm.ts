// The model providers Ava knows how to call, and who a model belongs to. Nothing else here: no key, no call.
export const PROVIDERS = ['anthropic', 'openai'] as const;
export type Provider = (typeof PROVIDERS)[number];

export const PROVIDER_NAME: Record<Provider, string> = { anthropic: 'Claude', openai: 'OpenAI' };

/** An unknown name is taken for a Claude model: Ava's format and history are Claude's. */
export const providerOf = (model: string): Provider => (/^(gpt-|o\d)/.test(model) ? 'openai' : 'anthropic');
