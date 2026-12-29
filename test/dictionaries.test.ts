// The translations (languages/) compared with the code, by parsing its files: `npm run typecheck` already requires that
// none is missing; here, that none is left over, that the {parameters} are the same, and that no text was written
// without going through t(). Applies to each language of LANGUAGES, future ones included.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseSync } from 'vite';
import { codes, LANGUAGES, plural, fill, translate, type Dictionary, type Translation } from '../languages/languages.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
const files = (folder: string, reason: RegExp) =>
  fs.readdirSync(path.join(root, folder), { recursive: true, encoding: 'utf8' }).filter((f) => reason.test(f)).map((f) => path.join(folder, f)).sort();

/**
 * In English for all languages: what is read in a terminal or in the server logs (commands, startup settings,
 * migrations), never in Ava.
 */
const TERMINAL_ONLY = new Set(['src/cli.ts', 'src/config.ts', 'src/forgot-password.ts', 'src/core/db.ts']);

const PARTS = {
  server: {
    // Only the harnesses included with Ava: yours, copied from the template, speaks the language you want.
    code: [...files('src', /\.ts$/), 'harnesses/chat/harness.ts', 'harnesses/modele/harness.ts'].filter((f) => !TERMINAL_ONLY.has(f)),
    // What Ava ships as JSON, translated on the way out: the agents, and the manifest of the installable app.
    data: [...files('agents', /^\w+\/agent\.json$/), 'web/public/manifest.webmanifest'],
  },
  interface: { code: files('web/src', /(?<!\.d)\.tsx?$/), data: [] },
};

interface Node {
  type: string;
  start: number;
  [key: string]: unknown;
}
interface Text {
  text: string;
  where: string;
  /** In a call to t() or to a related function: checked by the types. */
  translated: boolean;
  /** Shown on screen: written in the JSX, or in an attribute that is read (title, placeholder…). */
  onScreen: boolean;
}

const TRANSLATORS = new Set(['t', 'tn', 'tr', 'inEveryLanguage']);

/** All the texts of a file (strings, template literals, JSX), except types, imports and what goes to the console. */
function textsOf(file: string): Text[] {
  const code = read(file);
  const { program, errors } = parseSync(file, code, { lang: file.endsWith('x') ? 'tsx' : 'ts' });
  assert.deepEqual(errors, [], file);
  const found: Text[] = [];
  const visit = (value: unknown, translate: boolean): void => {
    if (Array.isArray(value)) return value.forEach((v) => visit(v, translate));
    if (!value || typeof value !== 'object') return;
    const n = value as Node;
    if (typeof n.type === 'string') {
      if (n.type.startsWith('TS') && !['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression'].includes(n.type)) return;
      if (/^(Import|ExportAll)/.test(n.type)) return;
      const add = (text: string, screen = false) =>
        found.push({ text, translated: translate, onScreen: screen, where: `${file}:${code.slice(0, n.start).split('\n').length}` });
      if (n.type === 'Literal' && typeof n.value === 'string') return void add(n.value);
      if (n.type === 'JSXText') return void add((n.value as string).trim(), true);
      if (n.type === 'TemplateLiteral') {
        const pieces = (n.quasis as Array<{ value: { cooked: string } }>).map((q) => q.value.cooked);
        add(pieces.join('…'));
        return visit(n.expressions, false);
      }
      // A long text, written over several lines: 'start ' + 'rest'.
      if (n.type === 'BinaryExpression' && n.operator === '+') {
        const sum = (m: Node): string | null =>
          m.type === 'Literal' && typeof m.value === 'string' ? m.value
          : m.type === 'BinaryExpression' && m.operator === '+' ? [sum(m.left as Node), sum(m.right as Node)].reduce((a, b) => (a === null || b === null ? null : a + b))
          : null;
        const whole = sum(n);
        if (whole !== null) return void add(whole);
      }
      if (n.type === 'JSXAttribute') {
        const v = n.value as Node | null;
        if (v?.type === 'Literal' && ['title', 'aria-label', 'placeholder', 'label', 'alt'].includes((n.name as { name: string }).name)) return void add(v.value as string, true);
      }
      if (n.type === 'CallExpression') {
        const callee = n.callee as Node & { name?: string; object?: { name?: string } };
        visit(callee, translate);
        if (callee.object?.name === 'console') translate = true;
        const translator = TRANSLATORS.has(callee.name ?? '');
        // The parameters of a sentence ({ suite: … }) are texts like any other.
        for (const argument of n.arguments as Node[]) visit(argument, translate || (translator && argument.type !== 'ObjectExpression'));
        return;
      }
    }
    for (const key in n) if (key !== 'type' && key !== 'typeAnnotation' && key !== 'typeArguments') visit(n[key], translate);
  };
  visit(program, false);
  return found;
}

const jsonStrings = (value: unknown): string[] =>
  typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(jsonStrings) : [];

/**
 * A hard-coded text: a sentence in English, or French (its letters, its small words, its space before “:”). Two common
 * words are enough for English: a single one is also found in code or in a name.
 */
const FRENCH = /[àâçéèêëîïôöûùœ«»’“”]|n°| [;:!?](?=\s|$|…)|\b(?:le|les|des|une|du|et|ou|pas|dans|pour|sur|avec|aucune?|vide)\b/i;
const ENGLISH = /\b(?:the|this|that|your?|is|are|was|were|not|no|has|have|been|cannot|must|with|without|from|for|of|to|in|on|at|and|or|by|it|its|an?)\b/gi;
const isText = (text: string) =>
  !SQL.test(text) && !IDENTIFIER.test(text) && (FRENCH.test(text) || (/^\p{L}[\p{L}\s,.'()…-]*$/u.test(text) && (text.match(ENGLISH)?.length ?? 0) >= 2));
/** An SQL query, or a piece of one: not a text, comments included. */
const SQL = /\b(CREATE TABLE|INSERT|UPDATE|DELETE FROM|SELECT|WHERE|LIKE)\b|= \?/;
/** An identifier or a value (“aucune”, “mail_envoyer”): in one piece and without accents. */
const IDENTIFIER = /^[\w-]+$/;
/** French, or a text on screen, with nothing to translate. */
const AS_IS: Record<string, (x: Text) => boolean> = {
  'src/api-chat.ts': (x) => x.text === 'no-store, no-transform',
  // What an older version wrote, always in French: to be recognized, not shown.
  'src/core/laboratory.ts': (x) => x.text === "\n\nAujourd'hui : ",
  'src/core/registry.ts': (x) => /^(Ton assistante principale|Tu es Ava, l'assistante|suggest an agent|propose un agent)/.test(x.text),
  'src/core/runs.ts': (x) => x.text === 'id < ?',
  'web/src/voice-text.ts': (x) => x.text === ' : ', // where to split a sentence spoken in French
  'src/core/phone-numbers.ts': (x) => x.text.startsWith('@£$'), // the characters an SMS can hold
  'src/core/judge-cases.ts': () => true, // made-up answers to judge, in both languages
  'src/core/pdf.ts': () => true, // character tables, and the typography of a document in French
  'web/src/lib.tsx': (x) => x.text === 'Rosé Pine',
};
const NAMES = new Set(['Ollama', 'LM Studio', 'OpenRouter', 'DeepSeek', 'http://localhost:8080', 'Ava', 'Chat', 'Google', 'ava', 'id', 'home-server', 'XXXX-XXXX-XXXX', 'AIza…', 'AC…', 'SK…', 'Camille', 'https://exemple.fr/mcp', 'https://drive.google.com/drive/folders/…']);

const cite = (texts: string[]) => texts.map((x) => JSON.stringify(x)).join('\n');
/** The {parameters} and <tags> of a text. */
const pieces = (text: string) => [...new Set([...text.matchAll(/(?<!\{)\{[\p{L}\p{N}_]+\}(?!\})|<\/?\w+>/gu)].map((m) => m[0]))].sort();
const forms = (translation: Translation) => (typeof translation === 'string' ? [translation] : Object.values(translation));

for (const [part, { code, data }] of Object.entries(PARTS)) {
  const texts = code.flatMap(textsOf);
  const known = new Set([...texts.map((x) => x.text), ...data.flatMap((f) => jsonStrings(JSON.parse(read(f))))]);
  const dictionaries = Object.fromEntries(
    await Promise.all(
      codes.filter((l) => l !== 'en').map(async (l) => [l, ((await import(`../languages/${l}/${part}.ts`)) as Record<string, Dictionary>)[l]!]),
    ),
  ) as Record<string, Dictionary>;

  test(`${part}: no text written without a translation`, () => {
    const forgotten = texts.filter(
      (x) =>
        !x.translated &&
        !Object.hasOwn(dictionaries.fr!, x.text) &&
        !AS_IS[x.where.split(':')[0]!]?.(x) &&
        (isText(x.text) || (x.onScreen && /\p{L}{2,}/u.test(x.text) && !NAMES.has(x.text))),
    );
    assert.equal(forgotten.map((x) => `${x.where} ${JSON.stringify(x.text)}`).join('\n'), '', 'must go through t(), with its translation in languages/');
  });

  for (const [l, dictionary] of Object.entries(dictionaries)) {
    test(`${part}, ${LANGUAGES[l as keyof typeof LANGUAGES].name}: the same texts as the code, with the same {parameters}`, () => {
      assert.equal(cite(Object.keys(dictionary).filter((key) => !known.has(key))), '', 'no longer used: remove from the dictionary');
      const mismatches = Object.entries(dictionary).filter(([key, translation]) => {
        const expected = pieces(translate(null, key));
        return forms(translation).some((text) => {
          const theirs = pieces(text);
          // A plural form can leave out the number (“one”, in Arabic), never the rest.
          return theirs.some((m) => !expected.includes(m)) || expected.some((m) => !theirs.includes(m) && !(typeof translation !== 'string' && m === '{n}'));
        });
      });
      assert.equal(cite(mismatches.map(([key]) => key)), '', 'different {parameters} or <tags>');
      // The key is the English text: no French-style quotes or punctuation.
      assert.equal(cite(Object.keys(dictionary).filter((key) => /[«»]|n°|[^_] [;:!?](?=\s|$)/.test(key))), '', 'French typography in an English text');
      assert.equal(cite(Object.entries(dictionary).filter(([, x]) => forms(x).some((f) => !f.trim())).map(([key]) => key)), '', 'empty translations');
    });
  }
}

test('a text is rendered according to the language: context of a homonym, plurals with several forms, Markdown headings, {{templates}}', () => {
  assert.equal(translate(null, 'End##voice conversation'), 'End');
  assert.equal(translate({}, 'Not translated yet'), 'Not translated yet');
  // Two “#” followed by a space are a heading, not a context.
  assert.equal(translate(null, '\n\n## Language\nWrite in English.'), '\n\n## Language\nWrite in English.');
  assert.equal(translate(null, '### Item {i}\n\n{suite}'), '### Item {i}\n\n{suite}');

  assert.deepEqual([0, 1, 2].map((n) => plural(n, 'fr')), ['one', 'one', 'other']);
  assert.deepEqual([0, 1, 2].map((n) => plural(n, 'en')), ['other', 'one', 'other']);
  // Polish, Russian, Arabic…: one form per category, “other” for those that are not given.
  const polish: Dictionary = { '{n} files': { few: '{n} pliki', many: '{n} plików', other: '{n} pliku' } };
  assert.deepEqual((['few', 'many', 'two'] as const).map((form) => translate(polish, '{n} files', form)), ['{n} pliki', '{n} plików', '{n} pliku']);

  assert.equal(fill('{nom} : {vide}{zero} {{data}} {inconnu}', { nom: 'a{b}', vide: null, zero: 0 }), 'a{b} : 0 {{data}} {inconnu}');
});
