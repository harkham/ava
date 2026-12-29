# Developing Ava

Under the hood: Node 24 (which runs TypeScript directly), Fastify, Node's built-in SQLite (`node:sqlite`), the Anthropic
and OpenAI SDKs, the MCP SDK, Zod, croner, and React with Vite for the interface.

[CONTRIBUTING.md](../CONTRIBUTING.md) covers commits, checks and releases. [How it works](how-it-works.md) describes each
feature, including [how to write a harness](how-it-works.md#writing-a-harness). [TODO.md](../TODO.md) lists what is left
to do or to check.

## Harnesses and agents

In Ava, a harness is code and an agent is data:
- **a harness** is the loop that talks to the model, in a TypeScript file of the repository
  (`harnesses/<id>/harness.ts`). You can read it, change it and step through it with a debugger. Two are included:
  - `modele`, the standard loop;
  - `chat`.
- **an agent** is a data folder (`data/agents/<id>/`): its name, its description, the harness it uses and its role.

`npm run new-harness` copies the standard harness for a custom loop.

## Names that stay in French

The code was first written in French. What is stored in databases, quoted in the agents' roles or part of an existing
installation keeps its French name, because renaming it would break what people already have:

| Name | What it is |
|---|---|
| `carnet_lire`, `mail_envoyer`… and their parameters | tool names, with what they return: roles quote them, and settings and logs store them |
| `carnet`, `courrier` | the ids of the Notebook and Mail agents |
| `modele` | the id of the standard harness (literally “template”) |
| `harnais:` | the prefix of a harness tool in the settings of an agent |
| `lecture`, `ecriture`, `validation` | access levels: read, write, with your approval |
| `en_cours`, `termine`, `erreur`, `annule`… | run statuses, and the other values stored in a column |
| `data/fichiers`, `registre-mcp.db` | the shared folder and the index of the MCP registry |
| `FUSEAU`, `HIVE_EDITION_CODE` | environment variables |
| `hive-langue`, `hive-accueil`… | the browser's settings (localStorage) |

This only holds for names that are already in use: a new tool, with its parameters and what it returns, is named in
English (`phone_call`).

The interface keeps answering at the addresses it had until version 0.3: `web/src/routes.ts` translates the old pages
(`#/reglages/donnees` opens `#/settings/data`), and `/confidentialite` still shows the privacy policy. The API routes the
interface uses (`/api/…`) have no old name: they belong to it.

A custom harness written before version 0.3 lives in `harnais/<id>/harnais.ts`: move it to `harnesses/<id>/harness.ts`,
and its import of `src/tools/carnet.ts` (`carnetTools`) becomes `src/tools/notebook.ts` (`notebookTools`).

## Commands

| Command | Role |
|---|---|
| `npm run dev` | the API (restarts when the code changes) and the interface |
| `npm run build` | build the interface (`web/dist`), served by the API in production |
| `npm start` | start the production server |
| `npm run agent -- <id> [--simulation] [--detail] "task"` | run an agent in the terminal |
| `npm run agent:debug -- <id> "task"` | the same, waiting for a debugger |
| `npm run new-harness -- <id> "Name"` | create a custom harness from the standard one |
| `npm run preview` | preview the interface on throwaway data, with the password already set (see CLAUDE.md) |
| `npm run check` | types and tests |
| `npm run typecheck` | types only (server and interface) |
| `npm test` | tests only, with a fake Claude: nothing is billed |
| `npm run test:interface` | walk through the interface at desktop and phone sizes in headless Chrome, on a throwaway Ava |
| `npm run check-judge -- [model]` | measure how a real model judges the rules of corrections, on made-up answers; needs `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, billed |
| `npm run screenshots` | retake the README screenshots (`docs/*.jpg`) on made-up data, with headless Chrome |
| `npm run screenshots -- --site` | retake only those of the website, in both languages (`site/images/<language>/`) |
| `npm run site` | build the website and serve it on http://localhost:4173/ava/ |
| `npm run demo` | record the README animation (`docs/demo.webp`) again, on the same data; needs `img2webp`, from the WebP tools |
| `npm run restore -- <.enc file> <new folder>` | restore a backup and check that it is complete |
| `npm run forgot-password` | erase Ava's password and close all sessions |

## Code layout

```
harnesses/
  modele/             the standard loop (and the role suggested for a new agent, instructions.<language>.md)
  chat/               the loop of the main chat
agents/               the agents included (Ava, Notebook, Mail), copied into data/agents at first start
languages/            the languages (languages.ts) and their dictionaries, for the interface and the server (see
                      docs/languages.md)
src/
  sdk.ts              what a harness imports: defineHarness, defineTool, defineServerTool, textOf, z
  tools/              the built-in tool packs (notebook, web, notifier, mail, phone, calendar, reminders, work-files,
                      servers, google-drive, reports) and their list (packs.ts), other agents as tools (agents.ts), and
                      creating or changing agents from the chat (creation.ts)
  core/
    runner.ts         starts a run and prepares its ctx
    search.ts         local search in agents and reports
    report-exports.ts optional export of scheduled reports to Google Drive
    tools.ts          access levels, simulation, putting actions on hold
    journal.ts        the log of runs
    runs.ts, cost.ts  runs, and the estimate of their cost
    registry.ts       harnesses and agents: loading, creating, editing, deleting
    toolsources.ts    the tools an agent actually has
    notes.ts, state.ts, approvals.ts, questions.ts, settings.ts, scheduler.ts, watch.ts, budget.ts
    conversations.ts  chat conversations
    memory.ts         decisions, suggestions and versions of the instructions
    connections.ts, pauses.ts  checking connections without a model; pausing agents and catching up
    diagnostic.ts     what is wrong right now, for Today and for the hive_diagnostic tool of the chat
    types.ts          the contracts between the platform, the harnesses and the agents
    laboratory.ts     comparing answers from a log
    improvements.ts   the changes an agent proposes to its instructions, tried in the lab before you decide
    corrections.ts, judge.ts  the corrections you accepted, checked again when an agent changes; the two questions to the model
    daily.ts          the message of the day: what it says, and when it is sent
    attachments.ts    files attached to the chat, sent to the provider's Files API, with a copy here
    activity.ts       what is running, what ran over a period, costs day by day
    compare.ts        what changes from one report to the next
    templates.ts, agent-setup.ts  the library, and creating a complete agent
    agent-changes.ts  changing an agent from the chat: before and after, then the change once you approve it
    history.ts        a long conversation, without the bulk of its old tool results
    hive-settings.ts, retention.ts  shared settings (language, quiet hours, logs) and log cleanup
    setup.ts          the first steps of a new Ava, and what is left to do
    updates.ts        whether a new version of Ava is out (asks GitHub once a day)
    language.ts       the server's texts in Ava's language: t(), and translateAll() for constants
    mail.ts           mail accounts (SMTP or Google) and what each may do; sending, attachments, daily limit
    mail-read.ts      searching and reading emails, through the Gmail API or IMAP (imap.ts); mime.ts decodes them
    calendar.ts       reading the events of Google Calendar, adding one, changing one of yours
    reminders.ts      the reminders: when they are due, and sending them (notification, SMS or call)
    phone.ts          calls and SMS: settings, limits, following a call to its report; phone-numbers.ts checks a number
                      and counts the SMS, phone-providers.ts talks to ElevenLabs and Twilio
    speech.ts         the ElevenLabs voices that read the chat aloud, and their budget
    google-accounts.ts  the rights of a Google account, its requests and their errors
    days.ts           days and times in your time zone
    run-files.ts      the files of a run: isolated, deleted at the end
    shared-files.ts   the shared folder (data/fichiers), with confined paths
    pdf.ts            a PDF from Markdown
    docx.ts           the text of a Word file, read with zlib
    servers.ts        SSH servers: keys, remembered host key, running a command
    push.ts, notifications.ts  sending notifications, and when to send them
    vault.ts          the vault
    llm.ts, providers.ts  who owns a model (Claude, OpenAI, a server of yours), the general model, routing calls
    api-keys.ts       a provider's API key: from the vault or from the environment
    anthropic.ts      the Claude connector
    openai.ts, openai-translation.ts  the OpenAI connector, and translation to and from Claude's format
    model-servers.ts, server-format.ts  the servers you connect (Ollama, OpenRouter…), and what is taken out for them
    judge-score.ts, judge-cases.ts  how well a model checks corrections, on made-up answers
    auth.ts           signing in: password, sessions, limited attempts
    hooks.ts          the webhook key of an agent (routes in src/api-hooks.ts)
    backup.ts         the encrypted backup to Google Drive, its restore and its test
    mcp.ts, mcp-oauth.ts  the MCP client and its OAuth connections
    catalog.ts        the verified selection
    mcp-registry.ts   the local index of the registry, and popularity
    db.ts             the SQLite database and its migrations
  app.ts              the web server (sign-in in front of everything, src/api-auth.ts), started by server.ts
  api.ts, api-*.ts    the API routes (chat, tools, mail, phone, files, voice, reminders, servers…)
  privacy.ts          the public privacy policy page (/privacy)
  config.ts           settings read from the environment
  server.ts, cli.ts
web/                  the interface (React, Vite); public/: the app's manifest, service worker and icons
site/                 the website (https://harkham.github.io/ava/): page.ts holds its texts in both languages, and
                      scripts/site.ts builds it. Published by GitHub Actions at each change on main. page.js runs the
                      window to try, sign.js draws Ava's sign, day.js tells a day of the agents on the hive of hive.js,
                      improve.js piles up the versions of an agent there, memory.js
                      turns over the notes an agent does not receive (sheets of paper drawn by notes.js), locks.js closes the door of the vault drawn
                      by vault.js and lights its locks (WebGL 2, without a library). notices.js plays the notifications
                      on a phone, models.js the cost of each model, with the prices of src/core/cost.ts, and versus.js
                      compares Ava with another tool (docs/comparison.md has the sources). Without
                      WebGL, or without JavaScript, the page keeps all its texts
scripts/              what the npm commands above run (preview, screenshots, restore, website…)
test/                 the tests (fake Claude and fake OpenAI, real local MCP server, simulated Google and registry)
docker-compose.yml    Ava with Docker, from the published image
deploy/               the image (Dockerfile), and deployment on Kubernetes (k3s)
docs/                 this documentation (the installation guide in French too), the README screenshots (npm run screenshots) and its animation (npm run demo)
```
