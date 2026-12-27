// The language of the interface. English is written in the code and is the key: t('Save') gives “Save”, or
// “Enregistrer” in French (languages/fr/interface.ts). A text without a translation does not pass `npm run typecheck`
// (Cle), and test/dictionaries.test.ts checks the {parameters} and the leftovers.
//
// The language is chosen once, before the app is loaded (main.tsx): module constants can therefore call t(). Changing
// it reloads the page. Nothing from the browser on import: modules tested with node use this file.
import { createElement, Fragment, type ReactNode } from 'react';
import type { fr } from '../../languages/fr/interface.ts';
import { LANGUAGES, isLanguage, plural, fill, translate, type Dictionary, type Language, type Translation, type Translated, type Value } from '../../languages/languages.ts';

export { codes, isLanguage, LANGUAGES, type Language } from '../../languages/languages.ts';
/**
 * An English text from the code. The same word translated in two ways carries a context after “##”, never shown:
 * t('End##voice conversation').
 */
export type Key = keyof typeof fr;

/** Each dictionary is only downloaded if it is used. The type requires it to be complete. */
const LOADERS: Record<Translated, () => Promise<Record<Key, Translation>>> = {
  fr: async () => (await import('../../languages/fr/interface.ts')).fr,
};

let current: Language = 'en';
let texts: Dictionary | null = null;

export const language = (): Language => current;
/** For dates, numbers and voices. */
export const locale = (): string => LANGUAGES[current].locale;

export async function loadLanguage(choice: Language): Promise<void> {
  texts = choice === 'en' ? null : await LOADERS[choice]();
  current = choice;
}

const STORAGE_KEY = 'hive-langue';
/**
 * The language this device knows, read before any request: the page shows in the right one straight away. The server's
 * (Settings → Language) is authoritative: App compares it each time it opens and reloads the page if it has changed.
 */
export function rememberedLanguage(): Language | null {
  try {
    const remembered = localStorage.getItem(STORAGE_KEY);
    return isLanguage(remembered) ? remembered : null;
  } catch {
    return null; // storage unavailable
  }
}
/** False if the device cannot remember anything: reloading the page would not change that. */
export function rememberLanguage(choice: Language): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // storage unavailable
  }
  return rememberedLanguage() === choice;
}
/** The browser's language, if Ava speaks it: suggested at the first sign-in. */
export const browserLanguage = (): Language => {
  for (const preferred of navigator.languages) {
    const code = preferred.split('-')[0]!.toLowerCase();
    if (isLanguage(code)) return code;
  }
  return 'en';
};
/** The one the server asks for (/api/auth/status). If never chosen, once Ava is installed: English, like the server. */
export const expectedLanguage = (state: { language: Language | null; passwordSet: boolean }): Language =>
  state.language ?? (state.passwordSet ? 'en' : browserLanguage());

/**
 * Follows the server's language. True if the page must be reloaded to show it: not if the device already knew it (its
 * dictionary did not load) or if it cannot remember it, that would never end.
 */
export function followLanguage(choice: Language): boolean {
  const fresh = choice !== rememberedLanguage();
  return rememberLanguage(choice) && fresh && choice !== current;
}

export function t(key: Key, params: Record<string, Value> = {}): string {
  return fill(translate(texts, key, category(params.n)), params);
}

const category = (n: unknown): Intl.LDMLPluralRule => (typeof n === 'number' ? plural(n, current) : 'other');

/** The singular or the plural, depending on the language: “0 agent” in French, “0 agents” in English. */
export function form(n: number, un: Key, several: Key): Key {
  return plural(n, current) === 'one' ? un : several;
}

/** A text that depends on a number, given by {n}. */
export function tn(n: number, un: Key, several: Key, params: Record<string, Value> = {}): string {
  return t(form(n, un, several), { ...params, n });
}

type Piece = ReactNode | ((content: ReactNode) => ReactNode);

/**
 * A text with elements inside: tr('Open <a>Settings</a>.', { a: (x) => <a href="#/settings">{x}</a> }). The tags in the
 * text are the functions given, the {parameters} can be elements. No HTML is interpreted.
 */
export function tr(key: Key, pieces: Record<string, Piece>): ReactNode {
  const render = (text: string): ReactNode[] => {
    const output: ReactNode[] = [];
    let rest = 0;
    for (const m of text.matchAll(/<(\w+)>(.*?)<\/\1>|(?<!\{)\{([\p{L}\p{N}_]+)\}(?!\})/gsu)) {
      const name = (m[1] ?? m[3])!;
      if (!(name in pieces)) continue;
      const piece = pieces[name];
      if (m.index > rest) output.push(text.slice(rest, m.index));
      output.push(m[1] ? (piece as (content: ReactNode) => ReactNode)(children(render(m[2]!))) : (piece as ReactNode));
      rest = m.index + m[0].length;
    }
    if (rest < text.length) output.push(text.slice(rest));
    return output;
  };
  return children(render(translate(texts, key, category(pieces.n))));
}

/** Children passed one by one, not as a list: React does not ask them for a key. */
const children = (list: ReactNode[]): ReactNode => (list.length === 1 ? list[0] : createElement(Fragment, null, ...list));
