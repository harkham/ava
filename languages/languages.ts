// Ava's languages, and what the interface (web/src/language.ts) and the server (src/core/language.ts) share to go from an
// English text to its translation. To add one: docs/languages.md. No dependency: plain JavaScript, loaded by Node and
// by the browser.

/**
 * The ones you can choose (Settings → Language), with their name in their own language and the format of their dates.
 */
export const LANGUAGES = {
  // The language of the code: its texts are the keys of the others, so it has no dictionary.
  // en-GB for dates (day before month, 24-hour time, as elsewhere in Ava); the spelling is American.
  en: { name: 'English', locale: 'en-GB' },
  fr: { name: 'Français', locale: 'fr-FR' },
} as const satisfies Record<string, { name: string; locale: string }>;

export type Language = keyof typeof LANGUAGES;
/** The languages that have a dictionary. */
export type Translated = Exclude<Language, 'en'>;
export const codes = Object.keys(LANGUAGES) as [Language, ...Language[]];
export const isLanguage = (value: unknown): value is Language => typeof value === 'string' && Object.hasOwn(LANGUAGES, value);

/**
 * A translation. For a plural text ({n} …), a language with more than two forms gives them all: { few: '{n} pliki',
 * many: '{n} plików', other: '{n} pliku' } (the categories of Intl.PluralRules).
 */
export type Translation = string | ({ other: string } & Partial<Record<Intl.LDMLPluralRule, string>>);
export type Dictionary = Readonly<Record<string, Translation>>;
export type Value = string | number | null | undefined | false;

/** A {name} in the text. Not a {{name}}: those are shown as they are ({{data}}, on the Tools page). */
const PARAMETER = /(?<!\{)\{([\p{L}\p{N}_]+)\}(?!\})/gu;

const rules = new Map<string, Intl.PluralRules>();
/** The form a number takes in this language: “one” for 0 and 1 in French, for 1 only in English. */
export function plural(n: number, language: Language): Intl.LDMLPluralRule {
  let rule = rules.get(language);
  if (!rule) rules.set(language, (rule = new Intl.PluralRules(LANGUAGES[language].locale)));
  return rule.select(n);
}

/** The context of a homonym: 'End##voice conversation'. Not a Markdown heading, where a space follows the “#”s. */
const CONTEXT = /##[^\s#][^\n]*$/;

/** The text of a key, before its parameters are filled in. Without a translation, the English, without its context. */
export function translate(dictionary: Dictionary | null, key: string, form: Intl.LDMLPluralRule = 'other'): string {
  const translation = dictionary && Object.hasOwn(dictionary, key) ? dictionary[key]! : key.replace(CONTEXT, '');
  return typeof translation === 'string' ? translation : (translation[form] ?? translation.other);
}

export function fill(text: string, params: Record<string, Value>): string {
  return text.replace(PARAMETER, (everything, name: string) => {
    if (!Object.hasOwn(params, name)) return everything;
    const value = params[name];
    return value === null || value === undefined || value === false ? '' : String(value);
  });
}
