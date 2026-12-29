# Ava

Commits follow Conventional Commits, in English, for example `feat(chat): add search`.
Release Please keeps versions up to date. See CONTRIBUTING.md.

A self-hosted platform for Claude agents: a Fastify server (Node 24, TypeScript run directly, Node's built-in SQLite)
and a React interface (Vite) in `web/`. The README presents the features, `docs/installation.md` covers installation,
`docs/how-it-works.md` details each feature (rules, limits, files), and the “Code layout” section of
`docs/development.md` says what is where: read them before touching a part you do not know.

## Commands

- `npm ci`: install the dependencies (once per clone).
- `npm test`: all the tests (`node:test`, in `test/`), with a fake Claude: nothing is billed.
- `npm run typecheck`: the types of the server and the interface.
- `npm run preview`: preview the interface (below).
- `npm run restore -- <.enc file> <new folder>`: restore a backup separately and check it.
- `npm run screenshots`: retake the README screenshots (`docs/*.jpg`) on a throwaway Ava, with made-up data
  (`scripts/screenshots-data.ts`), a fake Claude and headless Chrome. Look at the images before committing them.
- `npm run site`: build the website (`site/`, in English and French) and serve it on http://localhost:4173/ava/.
- `npm run demo`: record the README animation (`docs/demo.webp`) again, on the same Ava. Needs `img2webp` (WebP tools).

## Seeing the result

`npm run preview` starts Ava on throwaway data (a temporary folder, deleted on exit) and Vite's development interface,
which reloads on every change: http://localhost:5173, password `preview-of-ava`. It runs until it is stopped: start it in
the background, and stop it when you have finished looking. It uses ports 3000 and 5173, and fails if they are taken.

- Nothing from the environment is passed to it (no API key, no token): agents cannot work, and the interface opens on a
  new Ava, with the agents included and no history.
- Phone: a 390 × 844 window. The layout changes below 860 px wide.
- Themes: the theme follows the system, or the `hive-theme` key in localStorage (`light` or `dark`). Look at both when
  you touch colors.

## Conventions

- **Everything is in English**: names, documentation, commits, pull requests, comments, test names and terminal messages.
  What databases store or roles quote keeps its French name (tool names and parameters, agent ids, statuses, access
  levels…): the list is in `docs/development.md`. Never rename those. The comments inside existing migrations stay in
  French too, since a migration never changes.
- Any text shown to the user or to the model goes through `t()` (or `tn`, `tr`). The text in the code is English
  and is the key of its French translation in `languages/fr/`. A module constant on the server stays in English and goes
  through `translateAll()` on the way out. Rules and pitfalls: `docs/languages.md`. `npm run typecheck` and
  `test/dictionaries.test.ts` report anything missing.
- Comments say what the code does not show (the reason, the limit, the pitfall).
- TypeScript without compilation: relative imports in `.ts`, `import type` for types, no enum or namespace.
- A change to the database schema is a new migration, added at the end of the list in `src/core/db.ts`. Never change an
  existing migration: it has already run on real databases.
- No new dependency unless it is needed: a lot is written with Node alone (reading .docx files with zlib, for example).
- The interface: a single stylesheet (`web/src/styles.css`), shared components in `web/src/lib.tsx`. Every page must also
  work on a phone.
- The website (`site/page.ts`) also says what Ava does: update it when one of the features it shows changes.
- A change in behavior comes with a test in `test/`. The README and `docs/how-it-works.md` follow the features: update
  them when you change one. `README.md` and `README.fr.md` say the same thing: always change both together. So do
  `docs/installation.md` and `docs/installation.fr.md` (`test/docs.test.ts` compares their sections, commands and links).
  The rest of the documentation exists only in English.

## The repository is public

Never put real data in the code, the tests or the screenshots: no secret, name, address or personal content. Tests use
made-up data. `data/` (the database, the vault keys) is ignored by git.

The same goes for `TODO.md`, the documentation, commit messages and pull requests: no domain, server name, path, person or
account of a real installation (write `my-server`, `ava.example.org`, Camille). Those notes go in `private/`, and the
values of a deployment in `deploy/config.env`: both are ignored by git.
