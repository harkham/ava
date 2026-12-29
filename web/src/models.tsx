// The models, put simply, and grouped in a list by where they run.
import type { ModelGroup } from './api';
import { t } from './language';

/** “claude-opus-5-5” → “Opus 5.5”, “gpt-6.2-sol” → “GPT-6.2 Sol”, “ollama:qwen3:4b” → “qwen3:4b”. */
export function modelName(id: string): string {
  const capital = (word: string) => `${word[0]!.toUpperCase()}${word.slice(1)}`;
  const claude = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(id);
  if (claude) return `${capital(claude[1]!)} ${claude[2]}.${claude[3]}`;
  const gpt = /^gpt-([\d.]+)-([a-z]+)$/.exec(id);
  if (gpt) return `GPT-${gpt[1]} ${capital(gpt[2]!)}`;
  return isOwnModel(id) ? id.slice(id.indexOf(':') + 1) : id;
}

/** A model of a server you connected, written “<server>:<model>” (src/core/llm.ts). It has no web search. */
export const isOwnModel = (id: string): boolean => id.includes(':');

/**
 * The models of a dropdown list. A model already chosen but removed from the list stays in it, so that it does not
 * change without saying so.
 */
export function ModelOptions({ models, current }: { models: ModelGroup[]; current: string | null }) {
  const gone = current && !models.some((group) => group.models.includes(current)) ? [{ name: t('No longer offered'), models: [current] }] : [];
  return [...models, ...gone].map(({ name, models }) => (
    <optgroup key={name} label={name}>
      {models.map((m) => (
        <option key={m} value={m}>
          {modelName(m)}
        </option>
      ))}
    </optgroup>
  ));
}
