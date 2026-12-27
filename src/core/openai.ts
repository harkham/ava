// The OpenAI connector: the key (vault, or failing that OPENAI_API_KEY), the client, and the call to the Responses API.
// Ava talks to it in Claude's format; the translation is in openai-translation.ts.
import OpenAI from 'openai';
import { keyApi, keyRefused } from './api-keys.ts';
import { fromOpenAI, toOpenAI } from './openai-translation.ts';
import type { ModelCall } from './types.ts';
import { t } from './language.ts';

export const OPENAI_KEY_SECRET = 'openai.api_key';

export const openaiKey = keyApi({
  secret: OPENAI_KEY_SECRET,
  env: 'OPENAI_API_KEY',
  name: 'OpenAI',
  verifier(key) {
    if (!key.startsWith('sk-') || key.startsWith('sk-ant-')) throw new Error(t('This is not an OpenAI API key (it starts with “sk-”, without “ant”).'));
  },
  // The list of models: nothing is billed.
  async check(key) {
    try {
      await new OpenAI({ apiKey: key, maxRetries: 0, timeout: 15_000 }).models.list();
    } catch (error) {
      if (error instanceof OpenAI.AuthenticationError) throw keyRefused(t('Key refused by the OpenAI API.'));
      if (error instanceof OpenAI.PermissionDeniedError) throw keyRefused(t('Valid key, but restricted: it needs access to models, responses and files.'));
      if (error instanceof OpenAI.APIConnectionError) throw new Error(t('Cannot reach the OpenAI API: check the connection.'));
      throw error;
    }
  },
});

// One client per key: if the key changes, the next one is created with the new key.
let cached: { key: string; client: OpenAI; refuse: Set<string> } | undefined;

function connection() {
  const key = openaiKey.required();
  if (cached?.key !== key) cached = { key, client: new OpenAI({ apiKey: key }), refuse: new Set() };
  return cached;
}
export const openaiClient = (): OpenAI => connection().client;

/** What OpenAI sometimes reserves for verified organizations, and that Ava can do without. */
const OPTIONAL = ['reasoning.summary', 'stream'];

export const callOpenAI: ModelCall = async (params, signal, onText) => {
  const { client, refuse } = connection();
  const request = toOpenAI(params);
  for (;;) {
    if (refuse.has('reasoning.summary')) delete request.reasoning!.summary;
    try {
      return await send(client, request, signal, refuse.has('stream') ? undefined : onText);
    } catch (error) {
      // Refused for this account: the same request without this option, and the following ones too.
      const param = error instanceof OpenAI.BadRequestError ? error.param : null;
      if (!param || !OPTIONAL.includes(param) || refuse.has(param)) throw error;
      refuse.add(param);
    }
  }
};

async function send(client: OpenAI, request: ReturnType<typeof toOpenAI>, signal: AbortSignal, onText?: (text: string) => void) {
  if (!onText) {
    const { data, request_id } = await client.responses.create(request, { signal }).withResponse();
    return fromOpenAI(data, request_id);
  }
  const { data: stream, request_id } = await client.responses.create({ ...request, stream: true }, { signal }).withResponse();
  let text = '';
  let message = '';
  for await (const event of stream) {
    if (event.type === 'response.output_text.delta') {
      // Another message of the same response: a new paragraph.
      if (message && message !== event.item_id) text += '\n\n';
      message = event.item_id;
      onText((text += event.delta));
    } else if (event.type === 'response.completed' || event.type === 'response.incomplete' || event.type === 'response.failed') {
      return fromOpenAI(event.response, request_id);
    } else if (event.type === 'error') throw new Error(t('OpenAI API: {message}', { message: event.message }));
  }
  throw new Error(t('OpenAI API: the response was interrupted before the end.'));
}
