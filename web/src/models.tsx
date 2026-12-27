// The models, put simply, and grouped by provider in a list.

/** “claude-opus-5-5” → “Opus 5.5”, “gpt-6.2-sol” → “GPT-6.2 Sol”. */
export function modelName(id: string): string {
  const capital = (word: string) => `${word[0]!.toUpperCase()}${word.slice(1)}`;
  const claude = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(id);
  if (claude) return `${capital(claude[1]!)} ${claude[2]}.${claude[3]}`;
  const gpt = /^gpt-([\d.]+)-([a-z]+)$/.exec(id);
  if (gpt) return `GPT-${gpt[1]} ${capital(gpt[2]!)}`;
  return id;
}

/**
 * The models of a dropdown list. A model already chosen but removed from the list stays in it, so that it does not
 * change without saying so.
 */
export function ModelOptions({ models, current }: { models: string[]; current: string | null }) {
  const all = [...new Set([...models, ...(current ? [current] : [])])];
  const groups = { Claude: all.filter((m) => !m.startsWith('gpt-')), OpenAI: all.filter((m) => m.startsWith('gpt-')) };
  return Object.entries(groups).map(([provider, list]) =>
    list.length === 0 ? null : (
      <optgroup key={provider} label={provider}>
        {list.map((m) => (
          <option key={m} value={m}>
            {modelName(m)}
          </option>
        ))}
      </optgroup>
    ),
  );
}
