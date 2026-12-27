<p align="center">
  <img src="web/public/icons/icon-192.png" width="84" alt="">
</p>

<h1 align="center">Ava</h1>

<p align="center">
  <strong>AI agents that work for you, on your own server, with Claude or OpenAI models.</strong>
</p>

<p align="center">
  <a href="https://github.com/harkham/ava/releases/latest"><img src="https://img.shields.io/github/v/release/harkham/ava?color=b7a4ff" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/harkham/ava?color=78caff" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#what-it-does">What it does</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#security-and-data">Security</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

<p align="center">
  🇬🇧 English · 🇫🇷 <a href="README.fr.md">Français</a>
  <br>
  <em>Ava speaks English and French. Ava parle anglais et français.</em>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/chat.jpg">
    <img src="docs/demo.webp" alt="Twenty seconds with Ava: a question typed in the chat, the Spending agent finds the figures, Ava prepares an email, and it goes out once accepted from the phone." width="900">
  </picture>
</p>

Ava is a self-hosted platform for AI agents. You talk to her in a chat, by typing or by voice. She answers directly, or
hands the task to one of your agents. Each agent has a role, tools, a schedule and a memory. Everything it does is
written in a log, and the actions you want to control wait for your approval.

It all runs in a single Node process with a SQLite database. There is no message queue or database server to look
after.

## What it does

### Chat with Ava

![The Chat page: Ava asked the Spending agent for the November figures, then prepared an email that waits for your approval below her answer.](docs/chat.jpg)

Ava answers from your notebook and the web, with sources, or calls on several agents and sums up. You can attach files,
dictate, or have a full voice conversation. Ask her “Create an agent that…” and she proposes its role, tools, schedule
and spending cap. Nothing is created before you approve it.

### Agents that work on their own

![The Agents page: each agent with how it starts, its last run, the next one and its model.](docs/agents.jpg)

An agent runs on demand, on a schedule, when a webhook is called, or **only when there is something new**: Ava does that
check herself, without calling a model, so it costs nothing. Each agent can have its own model and a monthly spending
cap. The library has ready-made agents and scenarios to install, such as a morning briefing or a weekly review.

### You stay in control

![The Approvals page: a scenario waits for an answer, and two note deletions wait for approval, one by one or together.](docs/approvals.jpg)

You set the access level of every tool, agent by agent: read, write, or **with your approval**. In the last case the
action waits with its exact parameters and only runs if you accept it. Several requests from the same job are accepted
together, after you have seen the list. Simulation mode runs an agent without writing anything.

### Scenarios

![A scenario run on its diagram: two steps are done, the third waits for your answer.](docs/scenario.jpg)

Chain agents on a diagram, with parallel branches, loops, one run per item of a list, and questions for you along the
way. If a step fails, you resume from there: the steps that succeeded are not run or paid for again.

### Every run, visible

![The page of a run: its duration, tokens and cost, then the agent's final answer.](docs/run.jpg)

Each run keeps its task, answer, duration, tokens, cost and a turn-by-turn log. You can compare a report with the
previous one, leave feedback the agent will read next time, or try other models on the same data in the lab.

### And also

- **A notebook**: the shared memory of your agents. You choose who reads each note.
- **Tools**: web, email (sending and reading), Google Calendar, Google Drive, files and PDFs, SSH servers, and any MCP
  server, including the whole official registry.
- **Your phone**: Ava installs as an app (PWA), with notifications by topic and quiet hours.
- **A calendar and a spending page**: what ran, what comes next, and what each agent costs.

<p align="center">
  <img src="docs/phone.jpg" alt="Ava on a phone: the Today dashboard in the dark theme, the Approvals page in the light theme, and the calendar with the Catppuccin palette." width="840">
</p>

[How it works](docs/how-it-works.md) covers each feature in detail, with its rules and limits.

## Quick start

You need Docker, and an API key from [Claude](https://platform.claude.com) or
[OpenAI](https://platform.openai.com/api-keys) (a ChatGPT subscription is not enough). In an empty folder:

```bash
curl -O https://raw.githubusercontent.com/harkham/ava/main/docker-compose.yml
docker compose up -d
docker compose logs ava
```

1. Open http://localhost:3000.
2. Choose the language and a password. Ava asks for the **first sign-in code**, printed in the logs.
3. Paste your API key in Settings → Models and data.
4. Say hello in the Chat page.

Without Docker, with Node 24 and git: `git clone https://github.com/harkham/ava.git`, then `npm ci` and `npm run dev` in
the folder.

Schedules, webhooks and phone notifications need Ava to run all the time, on a server with HTTPS. The
[installation guide](docs/installation.md) covers that, along with Google Drive, email, calendar, voice, backups,
updates and environment variables.

## Security and data

- **Your data stays in your installation**, apart from what your agents send to the model provider and to the services
  you connect.
- **Keys and tokens are encrypted** in the database. They are never sent back to the interface or shown to the model.
- **Protection against prompt injection**, agent by agent: once an agent has read an email, a web page or a document, it
  can no longer change anything without your approval.
- **Encrypted backups** go to your Google Drive every night if you turn them on, with a test restore every month.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Documentation

| | |
|---|---|
| [Installation](docs/installation.md) | install, connect your services, back up, update, configure |
| [How it works](docs/how-it-works.md) | each feature, its rules, its limits and where its code lives |
| [Development](docs/development.md) | commands, harnesses, code layout |
| [Languages](docs/languages.md) | how translations work, and how to add a language |
| [Deployment](deploy/README.md) | Kubernetes (k3s) |

The code was first written in French: tools such as `carnet_lire` (read the notebook) keep their
[French names](docs/development.md#names-that-stay-in-french).

## License

[MIT](LICENSE): you can use, change and share Ava, as long as you keep the copyright notice.

---

Visual identity inspired by [Sillage](https://marlburrow.github.io/sillage/). The screenshots show made-up data.
