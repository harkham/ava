// Ava's answer as it is read aloud: without Markdown, addresses or the list of sources, cut into short sentences
// (Chrome cuts off long readings). Nothing from the browser: tested with node (test/voice.test.ts).
import { t } from './language.ts';

/** From Markdown to the text to say. */
export function toSpeech(markdown: string): string {
  let text = markdown
    // The “Sources:” list that the chat harness adds at the end: to read in the chat, not aloud.
    .replace(new RegExp(String.raw`\n\s*(?:Sources|${t('Sources')})\s*:\s*\n[\s\S]*$`), '')
    .replace(/```[\s\S]*?```/g, ` ${t('There is a code block, to read in the chat.')} `)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/g, '$1$2');
  const lines = text
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s*#{1,6}\s+/, '')
        .replace(/^\s*>\s?/, '')
        .replace(/^\s*([-*+]|\d+[.)])\s+/, '')
        .replace(/\|/g, ', ')
        .replace(/^[\s,:-]+$/, '')
        .trim(),
    )
    .filter(Boolean)
    // A line (heading, list item) becomes a sentence.
    .map((line) => (/[.!?…:;]$/.test(line) ? line : `${line}.`));
  text = lines.join(' ');
  // A removed address sometimes leaves a space before the period or the comma (“on .”).
  return text.replace(/\s+([.,])/g, '$1').replace(/\s{2,}/g, ' ').trim();
}

/** Splits into chunks of sentences of at most `max` characters, cut at the punctuation, or else at spaces. */
export function sentences(text: string, max = 200): string[] {
  const parts: string[] = [];
  for (const sentence of text.split(/(?<=[.!?…])\s+/)) {
    let rest = sentence.trim();
    while (rest.length > max) {
      const window = rest.slice(0, max);
      const cut = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf(' : '));
      const at = cut > max / 3 ? cut + 1 : window.lastIndexOf(' ') > 0 ? window.lastIndexOf(' ') : max;
      parts.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (!rest) continue;
    // Short sentences follow each other in the same chunk: fewer pauses between two readings.
    const last = parts.at(-1);
    if (last && last.length + rest.length + 1 <= max && /[.!?…]$/.test(last)) parts[parts.length - 1] = `${last} ${rest}`;
    else parts.push(rest);
  }
  return parts;
}

/**
 * A dictated sentence, without accents, punctuation or capitals: dictation sometimes writes “terminer” for “terminé”.
 */
const plain = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * The phrases that end the voice conversation, when the sentence spoken is nothing more (“Done.”, “Thanks, that's all”,
 * “Goodbye Ava”): a longer sentence (“finish my shopping list”) goes to Ava. Each language has its own, separated by
 * “/”.
 */
const stopPhrases = (): string[] =>
  t('stop / done / I’m done / finished / that’s all / that is all / thanks, that’s all / thank you, that’s all / bye / bye bye / goodbye / good bye').split('/').map(plain);

export function isStopPhrase(text: string): boolean {
  // “Ava” before or after the phrase: “Stop, Ava”, “Ava, I'm done”.
  const said = plain(text).replace(/^(?:ava|hive) /, '').replace(/ (?:ava|hive)$/, '');
  return stopPhrases().includes(said);
}
