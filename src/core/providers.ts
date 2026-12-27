// Which model, from whom: the key of each provider, the general model the agents follow, and the routing of calls.
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { callAnthropic, anthropicKey } from './anthropic.ts';
import { filesFor } from './attachments.ts';
import type { KeyApi } from './api-keys.ts';
import { MODELS } from './cost.ts';
import { chosenModel, saveChosenModel } from './hive-settings.ts';
import { providerOf, PROVIDER_NAME, type Provider } from './llm.ts';
import { callOpenAI, openaiKey } from './openai.ts';
import type { ModelCall } from './types.ts';
import { t } from './language.ts';

export const KEYS: Record<Provider, KeyApi> = { anthropic: anthropicKey, openai: openaiKey };
const CALLS: Record<Provider, ModelCall> = { anthropic: callAnthropic, openai: callOpenAI };

/** As long as you have not chosen anything: Claude, or OpenAI if it is the only key. */
const DEFAULT_MODEL: Record<Provider, string> = { anthropic: 'claude-opus-5-5', openai: 'gpt-6.2-sol' };

/** The model all the agents follow, except those that have their own. */
export function generalModel(): string {
  return chosenModel() ?? DEFAULT_MODEL[!anthropicKey.active() && openaiKey.active() ? 'openai' : 'anthropic'];
}

/** Refuses an unknown model, or one from a provider without a key: the scheduled agents would all fail. */
export function checkModel(model: string): void {
  const refusal = (message: string) => Object.assign(new Error(message), { statusCode: 400 });
  if (!MODELS.includes(model)) throw refusal(t('Unknown model: {model}', { model }));
  const provider = providerOf(model);
  if (!KEYS[provider].active()) throw refusal(t('First add an API key for {provider_name} in Settings.', { provider_name: PROVIDER_NAME[provider] }));
}

export function setGeneralModel(model: string): void {
  checkModel(model);
  saveChosenModel(model);
}

/** The real call, to the provider of the requested model. Attached files are sent there if they are not there yet. */
export const callModel: ModelCall = async (params, signal, onText) => {
  const provider = providerOf(params.model);
  const messages = await filesFor(provider, params.messages);
  signal.throwIfAborted();
  return CALLS[provider]({ ...params, messages }, signal, onText);
};

/** The provider is overloaded, limits the requests or cannot be reached: the same request may succeed a little later. */
export function isTemporary(error: unknown): boolean {
  return [Anthropic, OpenAI].some(
    (api) => error instanceof api.APIConnectionError || (error instanceof api.APIError && typeof error.status === 'number' && (error.status === 429 || error.status >= 500)),
  );
}

/** The error of an API, in plain words (null: it does not come from an API). */
export function explainApi(error: unknown): string | null {
  for (const [api, name] of [[Anthropic, 'Claude'], [OpenAI, 'OpenAI']] as const) {
    if (error instanceof api.AuthenticationError) return t('{name} API key refused: check it in Settings.', { name });
    if (error instanceof api.APIError) return t('{name} API ({status}): {message}', { name, status: error.status ?? t('network'), message: error.message });
  }
  return null;
}
