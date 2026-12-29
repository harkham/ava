<p align="center">
  <img src="web/public/icons/icon-192.png" width="84" alt="">
</p>

<h1 align="center">Ava</h1>

<p align="center">
  <strong>AI agents that work for you, on your own server, with Claude, OpenAI or your own models.</strong>
</p>

<p align="center">
  <a href="https://github.com/harkham/ava/releases/latest"><img src="https://img.shields.io/github/v/release/harkham/ava?color=b7a4ff" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/harkham/ava?color=78caff" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://harkham.github.io/ava/">Website</a> ·
  <a href="#why-ava">Why Ava</a> ·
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

## Why Ava

**Correct an agent, and see the difference before you accept.** An agent that works on its own gets things wrong
sometimes. When an assistant only remembers your remark, you find out next time whether it understood. Ava shows you
first:

![A proposed change: the line added to the agent's instructions, the buttons to decide, then its answers before and after.](docs/improvement.jpg)

1. **You say what is wrong**, in one sentence, below the report.
2. **The agent corrects its own instructions**, changing as little as possible. You see which lines change.
3. **Ava tries them on past runs**: the one you corrected, then another one, to check that what worked still works. She
   picks the latest run you found good, if there is one. She uses the data recorded at the time, so nothing is sent or
   changed.
4. **You compare the answers before and after**, then accept or not. The previous instructions are kept, and you can go
   back to them.
5. **Ava keeps the correction**: she checks it again when the agent's instructions or model change, and tells you if the
   mistake is back.

After three failures in a row, the agent looks for the cause by itself. These trials and checks are billed like the rest
of its work, within its monthly cap: [how it works](docs/how-it-works.md#when-an-agent-improves).

**Give an agent a model that runs on your machine.** Connect [Ollama](https://ollama.com) or
[LM Studio](https://lmstudio.ai), and what that agent reads no longer goes to an AI provider. You choose agent by agent:
your own model checks your servers for free, Claude or OpenAI does the hard work. And you know whether the model is good
enough: Ava tries it on a small task, the lab compares it with the others on your past runs, and your corrections are
checked again when an agent changes model. Models from OpenRouter or DeepSeek work too. Only Claude and OpenAI search the
web. [Connect a model](docs/installation.md#a-model-on-your-machine)

**Choose what each agent knows.** The memory of your agents is a notebook that you read and correct. For each note, you
choose who receives it. The others do not even know it exists: an email with a trap in it cannot make the Mail agent
reveal a note about your accounts that it never received. [The notebook](docs/how-it-works.md#the-notebook)

**Wake up to requests, not to refusals.** An agent that needs your approval at 3 am leaves a request that does not expire.
You accept it in the morning, and Ava runs exactly what you read.

### And the other tools?

They are good, each in its own way:

- **ChatGPT Dots**, if you want nothing to install, a fixed price, and an agent with its own browser. You cannot view or
  correct one of its memories.
- **OpenClaw**, if you want to talk to it from WhatsApp, Signal or Discord. By default, an approval expires after 30
  minutes.
- **Hermes Agent**, if you live in a terminal, or want dozens of model providers. By default, it writes its memory and its
  skills freely.
- **n8n**, if you connect many applications with fixed steps, or work as a team. To test a change, you prepare the
  examples yourself.
- **Ava**, if your agents work while you are not watching, and you want to check their work, correct it and understand it.

Read in their documentation on 29 December 2026: [the full comparison and its sources](docs/comparison.md).

## What it does

### Chat with Ava

![The Chat page: Ava asked the Spending agent for the November figures, then prepared an email that waits for your approval below her answer.](docs/chat.jpg)

Ava answers from your notebook and the web, with sources, or calls on several agents and sums up. You can attach files,
dictate, or have a full voice conversation, which can start as soon as you open the app on an Android phone. Ask her
“Create an agent that…” and she proposes its role, tools, schedule and spending cap; “move the news to 8 am”, and she
shows what would change. Nothing happens before you approve it.

Say “Remind me to…” and the notification arrives at that time, with an SMS or a call to your phone if you want one. On
Android, share a page, a photo or a file from any app to Ava: it waits in the message box, with what you want done with
it.

### Agents that work on their own

![The Agents page: each agent with how it starts, its last run, the next one and its model.](docs/agents.jpg)

An agent runs on demand, on a schedule, when a webhook is called, or **only when there is something new**: Ava does that
check herself, without calling a model, so it costs nothing. Each agent can have its own model and a monthly spending
cap. The library has ready-made agents to install, such as a morning briefing or a weekly review.

An agent does not fail in silence. If a service it needs is cut, Ava pauses it before it runs for nothing, sends you one
notification with a button to reconnect, then has it catch up on what it missed.

### Once a day, what matters

![The message of the day: a question, a proposed change and two deletions to decide on the spot, and a box to answer Ava.](docs/daily.jpg)

Every morning, Ava sends one message: what is new, what is waiting for your decision, and what comes next. You decide on
the spot and answer her at the bottom of the page. It is written without calling a model, so it costs nothing. With nothing
to say, she stays quiet.

### Calls and texts, in your name

![The report of a call: Ava booked a table at a restaurant, with a summary, the purpose of the call and what was said.](docs/call.jpg)

Ask Ava to book a table or move an appointment: she calls with a natural voice, then writes you a report. You choose her
first words, which tell the person that an AI is calling for you. Where the country allows it, an SMS goes out under your
name. **Every call and every SMS waits for your approval**, with the number and what it is about. You also choose the
countries she may call and a monthly budget, and nobody can call her.

If you prefer, asking for it yourself in the chat is enough. Save your number and your contacts, write “Send me an SMS”
or “Call Camille and say I will be ten minutes late”, and it leaves after 5 seconds, unless you cancel. An agent on a
schedule, or a conversation that has read a web page or an email, still waits for your approval. Two more options go
further: every call of the chat leaves this way, even to a number Ava found on the web, and the SMS to your own number
leave by themselves, for a daily summary or an alert.

This needs your own [ElevenLabs](https://elevenlabs.io) and [Twilio](https://www.twilio.com) accounts, billed by them:
[how to set it up](docs/installation.md#calls-and-sms).

### You stay in control

![The Approvals page: an agent waits for an answer, and two note deletions wait for approval, one by one or together.](docs/approvals.jpg)

You set the access level of every tool, agent by agent: read, write, or **with your approval**. In the last case the
action waits with its exact parameters and only runs if you accept it. Several requests from the same job are accepted
together, after you have seen the list. Simulation mode runs an agent without writing anything.

### Every run, visible

![The page of a run: its duration, tokens and cost, then the agent's final answer.](docs/run.jpg)

Each run keeps its task, answer, duration, tokens, cost and a turn-by-turn log. You can compare a report with the
previous one, say what the agent should do better, or try other models on the same data in the lab.

### And also

- **A notebook**: the shared memory of your agents. You choose who reads each note.
- **Tools**: web, email (sending and reading), Google Calendar (reading, and adding or moving events with your
  approval), Google Drive, files and PDFs, SSH servers, and any MCP server, including the whole official registry.
- **Models**: Claude, OpenAI, a model on your machine, or another service, for each agent.
- **Your phone**: Ava installs as an app (PWA), with notifications by topic and quiet hours.
- **A calendar and a spending page**: what ran, what comes next, and what each agent costs.

<p align="center">
  <img src="docs/phone.jpg" alt="Ava on a phone: the Today dashboard in the dark theme, the Approvals page in the light theme, and the calendar with the Catppuccin palette." width="840">
</p>

[How it works](docs/how-it-works.md) covers each feature in detail, with its rules and limits.

## Quick start

You need Docker, and an API key from [Claude](https://platform.claude.com) or
[OpenAI](https://platform.openai.com/api-keys) (a ChatGPT subscription is not enough), or
[a model on your machine](docs/installation.md#a-model-on-your-machine), without web search. In an empty folder:

```bash
curl -O https://raw.githubusercontent.com/harkham/ava/main/docker-compose.yml
docker compose up -d
docker compose logs ava
```

1. Open http://localhost:3000.
2. Choose the language and a password. Ava asks for the **first sign-in code**, printed in the logs.
3. Follow the three first steps: the API key, your phone, and a first agent that keeps up with the news on your topics.
4. Say hello in the Chat page.

Without Docker, with Node 24 and git: `git clone https://github.com/harkham/ava.git`, then `npm ci` and `npm run dev` in
the folder.

Schedules need Ava to run all the time, and phone notifications need an HTTPS address: a private one with Tailscale, or
a server with a domain. The [installation guide](docs/installation.md#an-https-address) covers both, along with Google
Drive, email, calendar, calls and SMS, voice, backups, updates and environment variables.

## Security and data

- **Your data stays in your installation**, apart from what your agents send to the model provider and to the services
  you connect. With a model on your machine, there is no provider.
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
| [Comparison](docs/comparison.md) | Ava next to ChatGPT Dots, OpenClaw, Hermes Agent and n8n, with the sources |
| [Development](docs/development.md) | commands, harnesses, code layout |
| [Languages](docs/languages.md) | how translations work, and how to add a language |
| [Deployment](deploy/README.md) | Kubernetes (k3s) |

The code was first written in French: tools such as `carnet_lire` (read the notebook) keep their
[French names](docs/development.md#names-that-stay-in-french).

## License

[MIT](LICENSE): you can use, change and share Ava, as long as you keep the copyright notice.

---

Visual identity inspired by [Sillage](https://marlburrow.github.io/sillage/). The screenshots show made-up data.
