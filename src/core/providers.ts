// Which model, from whom: the key of each provider, the general model the agents follow, and the routing of calls. The
// servers you connect yourself are in model-servers.ts.
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { callAnthropic, anthropicKey } from './anthropic.ts';
import { filesFor } from './attachments.ts';
import type { KeyApi } from './api-keys.ts';
import { MODELS } from './cost.ts';
import { chosenModel, chosenWebModel, saveChosenModel, saveChosenWebModel } from './hive-settings.ts';
import { canSearchWeb, isServer, providerOf, PROVIDERS, PROVIDER_NAME, type ModelSource, type Provider } from './llm.ts';
import { callServer, getModelServer, listModelServers, ServerFault, serverModel, testServer } from './model-servers.ts';
import { callOpenAI, openaiKey } from './openai.ts';
import type { ModelCall } from './types.ts';
import { t } from './language.ts';

export const KEYS: Record<Provider, KeyApi> = { anthropic: anthropicKey, openai: openaiKey };
const CALLS: Record<Provider, ModelCall> = { anthropic: callAnthropic, openai: callOpenAI };

const DEFAULT_MODEL: Record<Provider, string> = { anthropic: 'claude-opus-5-5', openai: 'gpt-6.2-sol' };
/** The default model of the first provider that has a key. */
const defaultModel = (): string | null => {
  const provider = PROVIDERS.find((id) => KEYS[id].active());
  return provider ? DEFAULT_MODEL[provider] : null;
};

/**
 * The model all the agents follow, except those that have their own. As long as you have not chosen anything: Claude,
 * OpenAI if it is the only key, or without any key the first model of your servers.
 */
export const generalModel = (): string =>
  chosenModel() ?? defaultModel() ?? listModelServers().flatMap((server) => server.models)[0]?.id ?? DEFAULT_MODEL.anthropic;

/**
 * The model of an agent that searches the web and follows a general model that cannot: the last general model that could,
 * as long as its key is there. Null: there is no key, and such an agent cannot work.
 */
export function webModel(): string | null {
  const general = generalModel();
  if (canSearchWeb(general)) return general;
  const before = chosenWebModel();
  return before && sourceReady(providerOf(before)) ? before : defaultModel();
}

// ---- Where the models run: a provider with its key, or one of your servers
const serverId = (source: `server:${string}`) => source.slice('server:'.length);
export const sourceName = (source: ModelSource): string => (isServer(source) ? (getModelServer(serverId(source))?.name ?? serverId(source)) : (PROVIDER_NAME[source] ?? source));
/** Does it have what it takes to be called? Not whether it answers: see testSource. */
export const sourceReady = (source: ModelSource): boolean => (isServer(source) ? !!getModelServer(serverId(source)) : !!KEYS[source].active());
/** A free call. The error says with “refused” that trying again will not help. */
export const testSource = (source: ModelSource): Promise<void> => (isServer(source) ? testServer(serverId(source)) : KEYS[source].testerActive());

/** The models you can choose, grouped by where they run. */
export const modelGroups = (): Array<{ name: string; models: string[] }> => [
  ...PROVIDERS.map((id) => ({ name: PROVIDER_NAME[id], models: MODELS.filter((model) => providerOf(model) === id) })),
  ...listModelServers().filter((server) => server.models.length > 0).map((server) => ({ name: server.name, models: server.models.map((model) => model.id) })),
];

/** Refuses an unknown model, or one from a provider without a key: the scheduled agents would all fail. */
export function checkModel(model: string): void {
  const refusal = (message: string) => Object.assign(new Error(message), { statusCode: 400 });
  const source = providerOf(model);
  if (isServer(source) ? !serverModel(model) : !MODELS.includes(model)) throw refusal(t('Unknown model: {model}', { model }));
  if (!sourceReady(source)) throw refusal(t('First add an API key for {provider_name} in Settings.', { provider_name: sourceName(source) }));
}

export function setGeneralModel(model: string): void {
  checkModel(model);
  const before = generalModel();
  if (canSearchWeb(model)) saveChosenWebModel(model);
  else if (canSearchWeb(before)) saveChosenWebModel(before);
  saveChosenModel(model);
}

/** The real call, to where the requested model runs. Attached files are sent there if they are not there yet. */
export const callModel: ModelCall = async (params, signal, onText) => {
  const source = providerOf(params.model);
  const messages = await filesFor(source, params.messages);
  signal.throwIfAborted();
  return (isServer(source) ? callServer : CALLS[source])({ ...params, messages }, signal, onText);
};

/** The account has no credit left: each provider says it in its own way, OpenAI as if too many requests had been sent. */
const outOfCredit = (error: unknown): boolean =>
  (error instanceof Anthropic.APIError && (error.status === 402 || /credit balance is too low/i.test(error.message))) ||
  (error instanceof OpenAI.APIError && error.code === 'insufficient_quota');

/** The provider is overloaded, limits the requests or cannot be reached: the same request may succeed a little later. */
export function isTemporary(error: unknown): boolean {
  if (error instanceof ServerFault) return error.temporary;
  if (outOfCredit(error)) return false;
  return [Anthropic, OpenAI].some(
    (api) => error instanceof api.APIConnectionError || (error instanceof api.APIError && typeof error.status === 'number' && (error.status === 429 || error.status >= 500)),
  );
}

/** The error of an API, in plain words (null: it does not come from an API). */
export function explainApi(error: unknown): string | null {
  for (const [api, name, site] of [[Anthropic, 'Claude', 'platform.claude.com'], [OpenAI, 'OpenAI', 'platform.openai.com']] as const) {
    if (error instanceof api.AuthenticationError) return t('{name} API key refused: check it in Settings.', { name });
    if (error instanceof api.APIError) {
      if (outOfCredit(error)) return t('Your {name} account has no credit left: add some at {site}, then try again.', { name, site });
      // The message of the SDK repeats the status, and holds the whole answer when it does not recognize it.
      const { error: inner, message } = (error.error ?? {}) as { error?: { message?: unknown }; message?: unknown };
      const said = [inner?.message, message].find((m) => typeof m === 'string') ?? error.message;
      return t('{name} API ({status}): {message}', { name, status: error.status ?? t('network'), message: String(said) });
    }
  }
  return null;
}
