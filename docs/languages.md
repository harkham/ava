# Ava's languages

Ava speaks English and French. You choose the language when you first sign in, then in **Settings → Ava → Language**.
There is one language for the whole installation: the interface, notifications, errors and what your agents write to you,
on all your devices.

- [What changes and what does not](#what-changes-and-what-does-not)
- [Writing a text in the code](#writing-a-text-in-the-code)
- [Adding a language](#adding-a-language)

## What changes and what does not

The change is immediate, without a restart. The interface reloads, and every other device follows the next time it is
opened.

| Changes | Does not change |
|---|---|
| The interface, errors, future notifications | What is already written: logs, reports, notifications, notes |
| Tool descriptions and the instructions Ava gives the model | The names of tools and of their parameters (`carnet_lire`, `titre`) |
| The name, description, task and role of the agents included (Ava, Notebook, Mail), if you have not edited them | Your agents, and what you changed in the ones included |
| The library: what you install from then on arrives in that language | Agents already installed |
| Dates, amounts, dictation and voices | The `npm run …` commands, in English |

An agent whose role is written in another language still answers in the chosen language: Ava adds that instruction at the end of
its role. What it writes to someone else, such as an email, keeps the recipient's language. As long as you have never
chosen a language, nothing is added.

Until you choose, Ava speaks English. An installation older than this default, which spoke French without anyone having
chosen it, keeps French.

A watch (“Only when there is something new”) may see a false change right after the switch, if the tool it calls answers
with a text written by Ava.

## Writing a text in the code

English is written in the code and serves as the key. There is no library: three small files do the work
(`languages/languages.ts`, `web/src/language.ts`, `src/core/language.ts`).

```ts
t('Agent not found.');                                     // “Agent introuvable.” in French
t('Request #{id} rejected', { id });                       // {parameters}, never text glued together
tn(n, '{n} tool', '{n} tools');                            // plurals, according to the language
tr('Open <a>Settings</a>.', { a: (x) => <a href="…">{x}</a> }); // elements inside the sentence (interface only)
t('End##voice conversation');                              // a context, never displayed, when a word has two meanings
```

The French translation goes into `languages/fr/interface.ts` (what `web/` displays) or `languages/fr/server.ts` (everything
else).

- **A module constant, on the server**, is read before the language is known. Leave it in English, and pass it through
  `translateAll()` when it goes out: the catalog, the templates and the tool descriptions do this.
- **One whole sentence per key.** Word order changes from one language to another: `t('In ') + days + t(' days')`
  cannot be translated. The same goes for punctuation: French puts a space before a colon.
- **No test on a displayed text.** Recognize an error by its `code`. For a text that Ava wrote and reads again later (a
  note, a log), `inEveryLanguage()` gives its versions in every language.

What checks this:
- `npm run typecheck` rejects a text without a translation;
- `test/dictionaries.test.ts` finds text that does not go through `t()`, translations that are no longer used, and
  mismatched `{parameters}`.

## Adding a language

With Spanish as an example:

1. **`languages/languages.ts`**: add it to `LANGUAGES`, with its name and its date format.

   ```ts
   es: { name: 'Español', locale: 'es-ES' },
   ```

2. **`languages/es/interface.ts` and `languages/es/server.ts`**: its two dictionaries, with the same keys as the French
   ones. The type reports the missing ones.

   ```ts
   import type { fr } from '../fr/interface.ts';
   import type { Translation } from '../languages.ts';

   export const es: Record<keyof typeof fr, Translation> = {
     'Save': 'Guardar',
     // …
   };
   ```

3. **The two tables that load them**, one line each: `LOADERS` in `web/src/language.ts` and `DICTIONARIES` in
   `src/core/language.ts`. `npm run typecheck` asks for them.
4. **The roles included**: `instructions.es.md` next to each `instructions.md`, in `agents/*/` and `harnesses/modele/`. Keep
   `NOM_AGENT` and `DESCRIPTION_AGENT` in the latter. If a file is missing, the role stays in English.
5. **The installation guide**, if you translate it: `docs/installation.es.md`. The `installation.md#…` keys of the interface
   are the sections it links to: give those of your translation, or keep the English ones.
6. Run `npm run check`, then `npm run preview` to look at the pages, on a phone too: a longer word can overflow.

The language then appears in Settings, on the first sign-in screen, and for a browser set to that language.

**Plurals.** Singular and plural are two keys (`'{n} tool'` and `'{n} tools'`). A language with several plurals gives
them all in the second one, with the names from `Intl.PluralRules`:

```ts
'{n} tools': { few: '{n} narzędzia', many: '{n} narzędzi', other: '{n} narzędzia' },
```

**The instruction given to agents** is in the server dictionary, under the key that starts with `## Language`: “Write
to the user in English…”. Translate it with the name of your language.

**Limits.**
- The layout goes from left to right: Arabic or Hebrew would need work on `web/src/styles.css`.
- The text font, Archivo, covers the Latin alphabet and Vietnamese. Greek, Cyrillic and Asian languages are displayed with
  the system font.
- PDFs written by agents (`src/core/pdf.ts`) only draw Western European letters. Polish loses some accents, and another
  alphabet becomes “?”.
- Google's voices depend on the language: if it has no Chirp 3 HD voice, the device's own voice reads.
