# Installing Ava

🇬🇧 English · 🇫🇷 [Français](installation.fr.md)

- [Run Ava on your machine](#run-ava-on-your-machine)
- [With Docker](#with-docker)
- [An HTTPS address](#an-https-address)
- [Signing in](#signing-in)
- [First settings](#first-settings)
- [Connect your services](#connect-your-services)
- [On a server](#on-a-server)
- [Backups](#backups)
- [Updating](#updating)
- [Configuration](#configuration)
- [Coming from Hive](#coming-from-hive)

## Run Ava on your machine

You need:
- Node 24 and git;
- a Claude API key (created in the [Claude console](https://platform.claude.com)) or an OpenAI one (on
  [platform.openai.com](https://platform.openai.com/api-keys); a ChatGPT subscription is not enough). Without a key, Ava
  also works with [a model on your machine](#a-model-on-your-machine), but without web search.

```bash
git clone https://github.com/harkham/ava.git
cd ava
npm ci
npm run dev
```

The interface opens on http://localhost:5173 and the API runs on port 3000. Data goes into `data/`.

## With Docker

The image is published with each version, for Intel, AMD and ARM machines (a Raspberry Pi with a 64-bit system, for
example). You need Docker 25 or later, with Compose 2.24 or later, and nothing else. In an empty folder:

```bash
curl -O https://raw.githubusercontent.com/harkham/ava/main/docker-compose.yml
docker compose up -d
docker compose logs ava
```

The interface opens on http://localhost:3000, and the logs give the first sign-in code (see below). Everything Ava knows
is in the `ava-data` volume.

Settings go in a `.env` file in the same folder: the variables of [Configuration](#configuration), and these ones.

| Variable | Role | Default |
|---|---|---|
| `HIVE_URL` | the address in your browser's address bar, the only one the interface accepts | `http://localhost:3000` |
| `AVA_LISTEN` | where Ava listens on the machine: `0.0.0.0:3000` opens her to your local network, without encryption | `127.0.0.1:3000` |
| `AVA_VERSION` | a fixed version, such as `0.5` or `0.5.0` | `latest` |

Useful commands:
- keep a copy of the vault key, created with your first API key: `docker compose exec ava cat /data/vault.key`;
- forgotten password: `docker compose exec ava node src/forgot-password.ts`, open Ava, then `docker compose logs ava` gives
  the new code;
- start again from nothing: `docker compose down -v` **deletes all of Ava's data**.

## An HTTPS address

At first, Ava only answers on the machine where she runs. A phone needs an address in `https`: without one, browsers refuse
notifications and the installation of the app. There are two ways, and both change `HIVE_URL`, the only address the
interface then accepts. Open Ava at the new one and sign in again.

**For your devices only, with [Tailscale](https://tailscale.com/download)**: a private network between your computer and
your phone, free for personal use. Nothing is open to the internet, but Ava only answers while the computer is on, and
webhooks from outside cannot reach her.

1. Install Tailscale on both, with the same account.
2. On the computer, give Ava an address on that network. The command shows it, and may first ask you to allow HTTPS:

   ```bash
   tailscale serve --bg 3000
   ```

3. Tell Ava, with the address shown:

   ```bash
   echo 'HIVE_URL=https://my-computer.my-network.ts.net' >> .env
   docker compose up -d
   ```

**With a domain, on a server**: Ava answers from everywhere, and takes care of the certificate with
[Caddy](https://caddyserver.com). Point the domain to the server, open ports 80 and 443, then:

```bash
echo 'HIVE_URL=https://ava.example.org' >> .env
docker compose --profile https up -d
```

If you already have a reverse proxy, leave the profile out and point the proxy to `127.0.0.1:3000`.

**Without Docker**, `npm run dev` only answers on `localhost`. Put `HIVE_URL` in `.env`, then run `npm run build` and
`npm start`, which serves Ava on port 3000.

## Signing in

The first time, Ava asks you to choose her language, English or French, and a password of at least 12 characters. To do
so she needs the **first sign-in code**, printed in the terminal (with Docker, in `docker compose logs ava`):

```
[sign-in] No password yet. First sign-in code: ABCD-EFGH-JKLM (it changes at every restart).
```

It says that there is no password yet, gives the code, and warns that it changes at every restart. Only someone with
access to the server can therefore choose the password.

- A session lasts 30 days.
- Settings → Security lets you change the password or sign out your other devices.
- **Forgotten password**: run `npm run forgot-password` where the data is. On Kubernetes, that is
  `kubectl -n <namespace> exec deploy/hive -- node src/forgot-password.ts`. Then open Ava: a new code appears in the logs.

## First settings

After your first sign-in, Ava opens on three steps. You can skip each one, or leave with “Finish later”: Today keeps the
list of what is left, along with the [nightly backup](#backups).

1. **The API key**: paste it, and Ava checks it with a free call, then encrypts it in the vault. The check passes even
   without credit on your account, which your agents need to work.
2. **Your phone**: scan the code to open Ava there, then allow notifications. On a machine without
   [an HTTPS address](#an-https-address), this step says how to get one.
3. **A first agent**: write your topics and choose a time. The agent does its first news watch at once, and you read it on
   the same page.

Then, when you want:
1. **Change the key** in Settings → Models and data, on its provider's line. You can also put it in `.env`
   (`ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, see `.env.example`), but the one in Settings takes precedence. With both keys,
   you choose the general model in the same place.
2. **Talk to Ava** in the Chat page.
3. **Create an agent** from the Library, by describing it to Ava, or from Agents → New agent, with:
   - a name, and an identifier that does not change afterwards;
   - a description, which tells Ava when to hand it a task;
   - a harness (“Model”, the standard one, to begin with);
   - a role.

   Then, on its page, set its tools (Tools tab), its schedule and its model (Settings tab).
4. **Write in the notebook** what your agents should know: your preferences, your rules, practical information.

### A model on your machine

Your agents can use a model that runs at your place, or one from another service (OpenRouter, DeepSeek…). Connect it in the
first step, or in Settings → Models and data → Another server.

1. Install a model that can use tools, in Ollama or LM Studio, and set its context length to 32,000 or more: at first, Ollama
   gives its models too little to read for an agent.
2. In Ava, choose the program and check the address. With Docker, your machine is `host.docker.internal`, not `localhost`. If
   Ollama runs on Linux, set `OLLAMA_HOST=0.0.0.0` so that the container can reach it, and block its port from outside.
3. Add the model, say what it costs you, then **Try** it: Ava says whether it can work for an agent.

These models have no web search. The agents that need it, like the news watch, want a Claude or OpenAI key.
[What changes with these models](how-it-works.md#models-from-another-server).

## Connect your services

All of this is optional. Add each service when you need it.

### Google Drive

Ava talks directly to the Google API with your own OAuth client: your files do not go through any third party.

1. In the Google Cloud console, enable the Google Drive API for a project. Also enable the Google Sheets API for
   spreadsheets, the Gmail API to send or read email with a Google account, and the Google Calendar API for the calendar.
2. In Google Auth Platform, configure the OAuth consent screen (type “External”) and add your address as a test user.
3. Create an OAuth client ID of type “Web application”, with the redirect URI shown in Ava (`HIVE_URL` +
   `/api/oauth/google/callback`).
4. Paste the ID and the secret in Tools → Google Drive, then click “Connect Google Drive”.
5. Move the app to production: in testing, Google cuts access every 7 days. Google first asks you to fill in the
   Branding tab:
   - home page: `HIVE_URL/`;
   - privacy policy: `HIVE_URL/privacy`, a public page of Ava that says what she does with Google data;
   - authorized domain: the one in `HIVE_URL`.

   Then go to Audience → “Publish app”. For personal use, the “Google hasn't verified this app” screen is expected:
   click “Advanced”, then continue. Once the app is published, connect again what you had already connected: an access
   given in testing still ends after 7 days.

To restrict agents to one folder, paste the link to that folder in Tools → Google Drive.

### Email

Accounts are set up in Tools → Mail.
- **A Google account** takes one click, with the OAuth client created above and the Gmail API enabled. There is no
  password. You tick what Ava may do (send emails, read them, and use [the calendar](#google-calendar)), then accept the
  same thing at Google. Ava can never change or delete your email.
- **An SMTP account** needs its server (port 465 or 587), its username and its password, which is stored in the vault. To
  let Ava read its emails too, add its IMAP server (port 993). Gmail over SMTP requires an app password.

“Send a test” and “Test reading” check right away that the account works. By default, each email waits for your approval in
“Approvals”. Then turn on the reading tools in the Tools tab of an agent, along with its protection: an email can contain
sentences written to manipulate it.

### Calls and SMS

Ava calls with [ElevenLabs](https://elevenlabs.io) (the voice and the conversation) and [Twilio](https://www.twilio.com)
(the number, the phone network and the SMS). Both are paid services, billed to you directly.

**For the calls:**

1. At Twilio, buy a number that can make voice calls. Many countries first ask for an identity document and an address.
2. At ElevenLabs, link this number (Agents → Phone Numbers → Import from Twilio). **Do not give it an agent**: whoever
   calls the number would talk to it.
3. At ElevenLabs, add a voice that speaks your language to your voices, then create an API key with two rights only:
   “Write” on ElevenAgents and “Read” on Voices. Add “Text to Speech” if this voice must also
   [read Ava's answers](#voice) in the chat.
4. In Tools → Phone, paste the key, then choose the number, the voice, the first words of every call and the countries Ava
   may call.

**To be called back on your own phone**, once the number is linked: in Twilio, create a TwiML Bin, with the Twilio number
first, then yours:

```xml
<Response><Dial callerId="+33199001234"><Number>+33639981234</Number></Dial></Response>
```

Then, on the page of the Twilio number, choose this TwiML Bin for “A call comes in”. In some countries, a number shown to
the people you call must be able to receive their call. Your phone shows the Twilio number, not the caller's: Twilio may
refuse to forward a call under a number that is not yours. The caller's number is in the call logs of Twilio.

**For the SMS:** at Twilio, under “API keys & auth tokens”, create a restricted API key with these rights only: Messaging →
Messages (read, list, create) and Voice → Calls (read). Never use the Auth Token of the account. Then paste the key in
Tools → Phone. The sender is a name of 11 characters at most, where the country allows it, or one of your Twilio numbers
that can send SMS. The same key tells Ava what each call cost.

“Call me” and “Send me an SMS” check that it all works, on your own phone. Then turn on the Phone pack in the Tools tab of
an agent. [What Ava can and cannot do with it](how-it-works.md#calls-and-sms).

By default, every call and every SMS waits for your approval. In Tools → Phone, you can save your own number and your
contacts, and let what you ask for yourself in the chat, every call of the chat, or the SMS to your own number, leave
without it. Before you do, read [what each option gives up](how-it-works.md#calls-and-sms) and check the rules of your
country: some allow automated calls only from certain numbers.

### Google Calendar

With the OAuth client created above and the Google Calendar API enabled, open Tools → Google Calendar and add a Google
account, or allow the calendar for one that already sends email. Ava reads the calendars shown in your Google Calendar.

To let her add and change events, press “Allow changes” and accept it at Google. Then turn on `calendar_create` and
`calendar_update` in the Tools tab of the agent, Ava for example. Every change waits for your approval, and Ava never
deletes an event.

### Voice

Ava reads her answers with Google's **Chirp 3 HD** voices, in her language:
1. in the Google Cloud console, enable the Cloud Text-to-Speech API. Billing must be enabled, but the first million
   characters each month are free;
2. create an API key restricted to that API;
3. paste it in Settings → Ava → Voice.

Without a key, one of the device's own voices reads the answers.

**With a voice of [ElevenLabs](https://elevenlabs.io)** instead, billed for each sentence (about $0.04 per 1,000
characters):
1. create an API key with two rights, “Text to Speech” and “Read” on Voices, or add the first one to the key of the
   [calls](#calls-and-sms): Ava uses the same key for both;
2. paste it in Settings → Ava → Voice, unless it is already in Tools → Phone;
3. choose the voice in the list, press “Listen”, and set the budget per month. With the free plan, ElevenLabs refuses the
   voices of its library here, even if the calls use one: take a default voice, or a paid plan.

### Notifications on your phone

Notifications require [an HTTPS address](#an-https-address). In Settings → Notifications → “Add a phone”, scan the code with
your phone, sign in, then:
- **on Android**, in Chrome: “Install”, then “Allow notifications”;
- **on an iPhone**, in Safari: Share, “Add to Home Screen”, then open Ava from her icon, sign in once more and allow
  notifications there.

You then choose the topics on the phone, in Settings → Notifications.

Once Ava is installed on Android, she is also in the “Share” list of the other apps. If the app was already installed
before an update that adds this, Chrome shows it after a day or two; removing the app and installing it again shows it
right away.

### Your SSH servers

In Tools → Servers, add a server: Ava creates its key, which you install for a dedicated user on that server (never your
personal account). You choose its access (limited, or full with passwordless sudo) and whether each command waits for
your approval. Agents that have the Servers pack can then run commands there.

## On a server

Schedules and webhooks need Ava to run all the time, on a server. The simplest way is
[Docker with a domain](#an-https-address).

### With Kubernetes (k3s)

This is the installation with tooling. The details are in [deploy/README.md](../deploy/README.md).

1. **Prepare the server** once: k3s, Docker, a local registry, cert-manager, your domain, and ports 80 and 443.
2. **Once only**, create:
   - the namespace;
   - your configuration, starting from `deploy/example/` (domain, optional authentication);
   - the Secret that holds the vault key.
3. **Run `deploy/deploy.sh`** from your machine. It builds the image on the server, then deploys Ava. Give it your server
   and your configuration in `deploy/config.env`, copied from `deploy/config.env.example`.
4. **Choose the password** with the code printed in the pod's logs.
5. **Redo the settings**: the server's vault is not the one on your machine.

For each new version, run `deploy/deploy.sh` again.

### Without Docker or Kubernetes

```bash
git clone https://github.com/harkham/ava.git && cd ava
npm ci
npm run build
HIVE_URL=https://ava.example.org npm start
```

`npm start` serves the API and the built interface on `127.0.0.1:3000` (see `PORT` and `HOST`). Ava does not provide two
things, which are up to you:
- **an HTTPS reverse proxy** for your domain, in front of Ava: the Google connection, phone notifications and the secure
  cookie need it;
- **a service** that keeps the process running.

> [!IMPORTANT]
> Keep a copy of the vault key (`HIVE_VAULT_KEY`, or the file `data/vault.key`) somewhere other than the server: without
> it, secrets and backups are lost. On Kubernetes, it is in the `hive-env` Secret
> (`kubectl -n <namespace> get secret hive-env -o jsonpath='{.data.HIVE_VAULT_KEY}' | base64 -d`).

## Backups

In Settings → Models and data → Backup, paste the link to a folder in your Google Drive (Ava must be connected to
Drive). Every night at 3:00, and when you click “Back up now”, Ava sends a file there named
`hive-sauvegarde-YYYY-MM-DD_HHhMM.enc` (`src/core/backup.ts`).

- **What is kept**:
  - a consistent copy of the database, taken without stopping Ava: settings, notebook, conversations, history and vault;
  - the agents (`data/agents/`);
  - the shared folder (`data/fichiers/`).

  Caches are left out.
- **Encryption**: AES-256-GCM, with a key derived from the vault key, so Google cannot read the backup.
- **Rotation**: Ava keeps the last 7 backups, then the most recent one of each week for 4 weeks.
- **If it fails**: after a network failure or a Google outage, Ava tries again up to five times, until about 6:50. You get
  a notification if the last attempt fails, or at once if Google refuses access. If there is no good backup for two days,
  Today shows an alert that cannot be hidden.
- **Test restore**: on the 1st of the month at 5:00, or with “Test the restore”, Ava downloads the latest backup,
  restores it into a temporary folder, checks the database, the agents and every secret in the vault, then deletes it
  all. Your Ava is not changed. You get a notification if the test fails.

### Restoring

1. Download the backup from Drive, then, in a clone of the repository (with Node 24, after `npm ci`), run
   `HIVE_VAULT_KEY=… npm run restore -- hive-sauvegarde-….enc ./data-restored`. Replace the dots with the key, or write
   `HIVE_VAULT_KEY=$(cat data/vault.key)`. The command checks the database and the vault, and leaves you a folder with
   `hive.db`, `agents/` and `fichiers/`. To look at it first, start Ava on it: `DATA_DIR=./data-restored`, with the same
   key. Its scheduled agents would run, so keep that trial short.
2. Stop Ava and replace, in her data folder:
   - `hive.db`, also deleting `hive.db-wal` and `hive.db-shm`;
   - `agents/`;
   - `fichiers/`.

   Then start her again with the same vault key. On Kubernetes:
   - run `kubectl -n <namespace> scale deploy/hive --replicas=0`;
   - replace the files in the `hive-data` volume, for example with a temporary pod that mounts it and `kubectl cp`;
   - start again with `--replicas=1`. The `hive-env` Secret must keep the same `HIVE_VAULT_KEY`.

   With Docker, copy `data-restored` next to `docker-compose.yml`, then run this in that folder. It **replaces** the data of
   the `ava-data` volume:

   ```bash
   docker compose stop ava
   docker run --rm -v ava-data:/data -v "$PWD/data-restored:/restored:ro" alpine \
     sh -c 'cd /data && rm -rf hive.db* agents fichiers && cp -r /restored/. . && chown -R 1000:1000 .'
   docker compose up -d
   ```

The Docker image does not contain the command of step 1, hence the clone, which can be on another machine. The key is the one
given by `docker compose exec ava cat /data/vault.key`.

**On a new machine**, install Ava first and give her the old vault key: `HIVE_VAULT_KEY=…` in `.env`. After the restore,
choose the backup folder again in Settings: a backup does not contain that choice.

## Updating

- **With Docker**: `docker compose pull && docker compose up -d` (add `--profile https` to both if you use it).
- **On your machine**: `git pull && npm ci`, then run `npm run dev` again.
- **On Kubernetes**: run `deploy/deploy.sh` again.
- **Without Docker or Kubernetes**: `git pull && npm ci && npm run build`, then restart `npm start`.

The database updates itself at startup. The sidebar and the settings show the released version and the commit it was built
from.

**Knowing when**: once a day, Ava asks GitHub for the number of the latest release. If it is newer than hers, Today says so
until you hide it, with links to what is new and to this section, and the number stays next to the version. The request
sends nothing about you or your installation, and nothing is ever installed by itself. To stop asking: Settings → Models
and data → New versions.

## Configuration

Settings are entered in the interface. A few environment variables complete them, in `.env` (see `.env.example`) or in
the environment of the process:

| Variable | Role | Default |
|---|---|---|
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | Claude and OpenAI API keys, if they are not entered in Settings | (none) |
| `HIVE_VAULT_KEY` | vault key, 32 bytes in base64 (`openssl rand -base64 32`) | `data/vault.key` |
| `HIVE_URL` | public address of the interface: OAuth redirects, `Secure` cookie over https, the only origin accepted for changes | `http://localhost:5173` |
| `PORT`, `HOST` | where the API listens | `3000`, `127.0.0.1` |
| `DATA_DIR` | data folder | `./data` |
| `FUSEAU` | time zone of the schedules | `Europe/Paris` |
| `HIVE_PUSH_CONTACT` | contact (`mailto:` or `https:`) given to the service that delivers phone notifications | a neutral address that says nothing about you |
| `HIVE_EDITION_CODE` | `1`: harness code can be edited from the interface (Instructions → Advanced). `npm run dev` sets it; in production, the code comes from the repository | (off) |

What `data/` contains:
- `hive.db`, `agents/` and `fichiers/`: your data, your agents and the shared folder, included in backups;
- `vault.key`: keep a copy elsewhere if the key is not in `HIVE_VAULT_KEY` (backups do not include it);
- `sauvegarde.json`: the backup folder you chose and the result of the last backups (not included either);
- `registre-mcp.db`: the cache of the MCP registry, rebuilt every night;
- `home/`, with Docker and Kubernetes: the npm cache of the MCP servers.

## Coming from Hive

Ava used to be called Hive and takes over your installation. Keep the data folder and the vault key. The `hive.db`
database, the `HIVE_*` variables, the sessions, the chat's `hive` identifier and the Kubernetes resources keep their
names for compatibility. The first start updates the chat agent's original name and opening sentence. Its other
instructions and your conversations stay as they are.

To update your clone, run `git remote set-url origin https://github.com/harkham/ava.git`, or use the SSH address
`git@github.com:harkham/ava.git`.

The history of the repository started over at version 0.3.2, so `git pull` fails on an older clone. Run this once, then
update as usual. It drops the changes you made to the code. `data/` and your `.env` stay as they are:

```bash
git fetch origin && git checkout main && git reset --hard origin/main
```
