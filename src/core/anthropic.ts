// The Claude connector: the key (vault, or else ANTHROPIC_API_KEY), the client, and the call. Ava's message format is
// the one of this API: nothing to translate, except what another provider left in the history.
import Anthropic from '@anthropic-ai/sdk';
import { keyApi, keyRefused } from './api-keys.ts';
import { withoutOpenAITraces } from './openai-translation.ts';
import { withoutServerTraces } from './server-format.ts';
import { textOf } from '../sdk.ts';
import type { ModelCall } from './types.ts';
import { t } from './language.ts';

export type { ApiKeyStatus } from './api-keys.ts';
export const API_KEY_SECRET = 'anthropic.api_key';

export const anthropicKey = keyApi({
  secret: API_KEY_SECRET,
  env: 'ANTHROPIC_API_KEY',
  name: 'Claude',
  verifier(key) {
    if (!key.startsWith('sk-ant-')) throw new Error(t('This is not a Claude API key (it starts with “sk-ant-”).'));
  },
  // The list of models: nothing is billed.
  async check(key) {
    try {
      await new Anthropic({ apiKey: key, maxRetries: 0, timeout: 15_000 }).models.list({ limit: 1 });
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError) throw keyRefused(t('Key refused by the Claude API.'));
      if (error instanceof Anthropic.PermissionDeniedError) throw keyRefused(t('Valid key, but without access to the API (workspace permissions?).'));
      if (error instanceof Anthropic.APIConnectionError) throw new Error(t('Cannot reach the Claude API: check the connection.'));
      throw error;
    }
  },
});
export const { status: apiKeyStatus, save: saveApiKey, retirer: deleteApiKey } = anthropicKey;

// One client per key: if the key changes, the next client is created with the new one.
let cached: { key: string; client: Anthropic } | undefined;

export function anthropicClient(): Anthropic {
  const key = anthropicKey.required();
  if (cached?.key !== key) cached = { key, client: new Anthropic({ apiKey: key }) };
  return cached.client;
}

export const callAnthropic: ModelCall = async (request, signal, onText) => {
  const params = { ...request, messages: withoutServerTraces(withoutOpenAITraces(request.messages)) };
  const client = anthropicClient();
  if (!onText) return client.beta.messages.create(params, { signal });
  const stream = client.beta.messages.stream(params, { signal });
  stream.on('streamEvent', (_event, snapshot) => onText(textOf(snapshot)));
  const message = await stream.finalMessage();
  // Like a response in one block: the request id, which the log keeps.
  return Object.assign(message, { _request_id: stream.request_id ?? null });
};
