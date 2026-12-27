// Ava's language, on the server side: a single one for the whole instance (Settings → Language). It applies to the
// interface, the notifications, the errors, and what Ava writes to the models (tool descriptions, instructions of a
// scenario).
//
// English is written in the code and serves as the key: t('Agent not found.') gives “Agent not found.”, or “Agent
// introuvable.” in French (languages/fr/server.ts). A text without a translation does not pass `npm run typecheck`
// (Cle). Module constants are read before the language is known: they stay in English in the code and are translated on
// the way out, by translateAll(); test/language.test.ts checks that none has been forgotten.
//
// No dependency on the database or the settings: loadAgents() and the setting are what apply the choice.
import { z } from 'zod';
import { fr } from '../../languages/fr/server.ts';
import { LANGUAGES, plural, fill, translate, type Dictionary, type Language, type Translation, type Translated, type Value } from '../../languages/languages.ts';

export { codes, isLanguage, LANGUAGES, type Language } from '../../languages/languages.ts';
/** An English text from the code, which has its translation. After “##”: a context for homonyms, never shown. */
export type Key = keyof typeof fr;

/** The type requires every dictionary to be complete. */
const DICTIONARIES: Record<Translated, Record<Key, Translation>> = { fr };
const dictionary = (l: Language): Dictionary | null => (l === 'en' ? null : DICTIONARIES[l]);

let current: Language = 'en';

export const language = (): Language => current;
/** For dates, numbers and voices. */
export const locale = (): string => LANGUAGES[current].locale;

/** Changes the language of the texts produced from now on; those already written (logs, notebook) stay as they are. */
export function applyLanguage(choice: Language): void {
  current = choice;
}

export function t(key: Key, params: Record<string, Value> = {}): string {
  const form = typeof params.n === 'number' ? plural(params.n, current) : 'other';
  return fill(translate(dictionary(current), key, form), params);
}

/** A text that depends on a number, given by {n}: “0 agent” in French, “0 agents” in English. */
export function tn(n: number, un: Key, several: Key, params: Record<string, Value> = {}): string {
  return t(plural(n, current) === 'one' ? un : several, { ...params, n });
}

/**
 * A constant from the code (catalog, template, schema of a tool) in the current language: each string known to the
 * dictionary is replaced, the rest (identifiers, addresses) does not change. Only for what Ava wrote: what comes from
 * you or from a service could contain the same words.
 */
export function translateAll<T>(value: T, choice: Language = current): T {
  if (typeof value === 'string') return translate(dictionary(choice), value) as T;
  if (Array.isArray(value)) return value.map((v) => translateAll(v, choice)) as T;
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, translateAll(v, choice)])) as T;
}

/** A text in all languages: to recognize, in what Ava wrote, what was written before a language change. */
export const inEveryLanguage = (key: Key): string[] => (Object.keys(LANGUAGES) as Language[]).map((l) => translate(dictionary(l), key));

/** The message of a Zod error: those written in the schemas (module constants) are translated here. */
export const messageZod = (error: z.core.$ZodError): string =>
  z.prettifyError({ issues: error.issues.map((issue) => ({ ...issue, message: translateAll(issue.message) })) } as z.core.$ZodError);

/** “Letters and Mail”, “Letters, Mail and Review”. */
export const listOf = (elements: string[]): string => new Intl.ListFormat(locale(), { type: 'conjunction' }).format(elements);
/** A name or a quote between the quotation marks of the language. */
export const cite = (text: string): string => t('“{text}”', { text });
export const dollars = (n: number): string =>
  t('${amount}', { amount: n.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }) });
