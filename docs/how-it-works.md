# How Ava works

The [README](../README.md) presents Ava, and the [installation guide](installation.md) covers setting her up. This
document goes through the features one by one, with their rules, their limits and where their code lives.

Tools, a few identifiers and stored values have French names.
[Development](development.md#names-that-stay-in-french) lists them.

- [The first steps](#the-first-steps)
- [Agents and their runs](#agents-and-their-runs)
- [Tool access levels](#tool-access-levels)
- [The chat](#the-chat)
- [The notebook](#the-notebook)
- [Tools](#tools)
- [Settings](#settings)
- [On your phone](#on-your-phone)
- [Signing in and the vault](#signing-in-and-the-vault)
- [Logs and long conversations](#logs-and-long-conversations)
- [Claude or OpenAI](#claude-or-openai)
- [Models from another server](#models-from-another-server)
- [Writing a harness](#writing-a-harness)
- [Debugging a harness](#debugging-a-harness)

## The first steps

After the first password, Ava opens on a page of her own (`#/start`, `web/src/pages/Start.tsx`, `src/core/setup.ts`): the
key of a model, the phone, a first agent. Nothing else is asked, because nothing else is needed to see an agent work.
Google, email and the calendar are connected later, when an agent needs them.

- **The model**: a Claude or OpenAI key, or [another server](#models-from-another-server). The key is checked before it is saved. An account without credit passes that check, so the page says it
  first, and the error of a run says it in plain words.
- **The phone**: over HTTPS, a QR code opens the same step on the phone (`web/src/qr.ts`, drawn by Ava, so the address is
  sent to no one). Once subscribed, the phone appears on the computer's page, and “Send a test” proves that it works.
  Without HTTPS, the page explains the two ways to get [an address](installation.md#an-https-address). A computer can be
  notified too, even on `localhost`.
- **The first agent**: the news watch of [the library](#the-library-and-creating-from-the-chat), with your topics in a
  pinned note, on weekdays at the time you choose. It starts at once, and its report appears on the page. If your time zone
  is not Ava's (`FUSEAU`), the page says how to change hers.

The page opens by itself, once per tab, until you finish it or choose “Finish later”. What is left then stays at the top of
Today, along with the nightly backup, until it is done or you say you do not want it. An Ava already in use before these
steps existed never sees them, but “Add a phone” (Settings → Notifications) opens the second one.

## Agents and their runs

```mermaid
flowchart LR
    D["<b>Trigger</b><br/>button · schedule · new content<br/>chat · webhook · terminal"] --> H["<b>Harness</b><br/>harnesses/…/harness.ts<br/>prepares the prompt, sends the request,<br/>runs the tools, starts again"]
    H -- "request" --> C(("Claude, OpenAI<br/>or your server"))
    C -- "answer, or<br/>tool calls" --> H
    H --> L["<b>read</b><br/>runs right away"]
    H --> E["<b>write</b><br/>runs, except in simulation"]
    H --> V["<b>with your approval</b><br/>put on hold in “Approvals”"]
```

Everything that happens is written in the log of the run, turn by turn. Its page shows the most recent first, in two
modes: “Progress” (what the agent says and decides; each series of tool calls fits on one line that counts them and can be
expanded) and “Full detail” (the requests sent to the model, its answers, each tool).

### A harness is code, an agent is data

```mermaid
flowchart RL
    subgraph agentData["data/agents · data"]
        CA["<b>carnet/</b>, <b>courrier/</b><br/>agent.json · instructions.md"]
        HI["<b>hive/</b><br/>agent.json · instructions.md"]
        NA["<b>agents created on the site</b>"]
    end
    subgraph depot["repository · versioned code"]
        M["<b>harnesses/modele/harness.ts</b><br/>the standard loop"]
        CH["<b>harnesses/chat/harness.ts</b><br/>the chat loop"]
    end
    CA --> M
    NA --> M
    HI --> CH
```

- **A harness** (`harnesses/<id>/harness.ts`): the `run(ctx)` loop and the basic tools. It is code, in the repository: you
  read it, change it (on your machine) and step through it with a debugger. It is shared by all the agents that use it:
  changing it changes how they all behave.
- **An agent** (`data/agents/<id>/`): `agent.json` (name, description, harness) and `instructions.md` (its role, read
  again at each run). You create it from the site (**New agent**) and it works right away, without a restart or a
  deployment. Its name, description and role can be changed on its page, in production too. Its tools, model and schedule
  are set in its tabs.
- **At first start** (no `data/agents`), the agents included with Ava (`agents/` in the repository: Ava, Notebook and
  Mail) are copied there, with the tools they declare. A new version that brings one adds it once; after that, they are
  agents like any other (one that you delete does not come back: the list of those already offered is in
  `data/agents/.agents-livres.json`).

### Page, memory and instructions

The Overview brings together the launch form, the next scheduled run, the monthly cost and the latest runs. The
`code` address of an agent opens Instructions. The agent's History and the one in the menu use
`GET /api/history`. Filters apply in the database before pagination by decreasing identifier, in pages of 50. The
counters of the day open the matching filter.

Saving the role keeps the replaced text in `role_versions`. Restoring a version or using a correction prepares a draft.
The server compares the initial text with the role on disk before replacing the file. If someone else changed it in the
meantime, you are asked to reload the page. Deleting the agent deletes its versions.

In the private feedback note, two “To improve” remarks or two reasons for declining that are identical, apart from case,
spaces and final punctuation, produce a suggestion. Deleting it from the notebook or adding it to the instructions
removes it from the suggestions. Detecting this never calls the model.

The harnesses included show the model the agent's twelve latest decisions, or those of the conversation and the tasks it
handed over in the case of the chat. Only the date, number, agent, tool and outcome (executed, declined or failed) are
given. The raw result and the parameters of the tool are left out. See `src/core/memory.ts`.

### Navigation and search

The Agents page remembers the choice of cards or list on this device (`hive-agents-view`). Its local filter combines how
the agent starts with its name, identifier, description and model. An agent counts as scheduled if it has a schedule and
scheduling is turned on. The box at the top gives priority to pending decisions, then to a missing key, the next run or
access to the chat. The sun or moon changes the theme for all of Ava.

Global search (⌘ K or Ctrl K, the magnifying glass on a phone, More in the mobile chat) uses `POST /api/search` with
an Ava session. The search terms stay out of the URL. The arrow keys and Enter open a result, and Esc closes the window.
It searches the names and descriptions of agents, then the agent identifier, the task and the final text of reports. It
returns at most six agents and twelve reports, the most recent first. `#42` goes straight to the report of run 42.

Migration 27 creates a local SQLite FTS5 index of existing reports and keeps it up to date with SQL triggers. Each word
typed can be the start of a word. Only successful runs with a result are indexed, without simulations and chat messages.
Search does not read log events, attachments or the vault.

### Today, the calendar and spending

![The dashboard with pending decisions, incidents and the next runs.](today.jpg)

**Today** is made of blocks. “Customize” moves them up or down, changes their column or hides them. The layout stays on
the device (`hive-accueil`, `web/src/widgets.ts`), and a block added by a new version appears by itself. “Live” reads the
current runs every 3 seconds (`GET /api/activity`): tasks handed over appear under the agent that gave them, along with
the last action of each one, never its content.

If a backup folder is chosen and there has been no good backup for two days, an alert appears above the blocks. It cannot
be hidden: it goes away after the next good backup, or if you stop backups.

**Since your last visit** goes by the last time the block was visible on this device. The first visit covers 24 hours.
The block shows the five latest runs that finished or were interrupted, without simulations, chat and tasks handed over.
Pending requests stay visible even if they are older than the visit. The summary uses extracts from reports and recorded
statuses, without calling the model.

**To review** lists the agents with a problem. The included Mail agent is left out until it is used for the first time: on a
new Ava, a mail account that no one has asked for is not a problem.

**Favorites** (the star on an agent) are in the database, so they are the same on all your devices.

![The month's calendar: each day, the agents that worked, their errors, and what is scheduled.](calendar.jpg)

**The calendar** shows one month: past runs, without the chat, tasks handed over and trials, then what active schedules plan.
Select a day to see the times and open each run. A schedule “Only when there is something new” is a check: it does not
necessarily start the agent. The [reminders](#reminders) of each day are there too.

![The Spending page: each agent's month against its cap, one bar per day, then a summary of each agent.](spending.jpg)

**Spending** (`src/core/activity.ts`) shows each agent's month against its cap, then the spending over 7, 30 or 90 days.
It is counted in the `FUSEAU` time zone, with one bar per day, or per week over 90 days. A table compares the agents: cost
per run, average duration, and “Without errors”, the share of runs that did not end in error.

### The message of the day

![The message of the day: a question, a proposed change and two deletions to decide on the spot, and a box to answer Ava.](daily.jpg)

Once a day, Ava sends you **one notification** that sums up what is new and what is waiting for you
(`src/core/daily.ts`). It opens a page, `#/daily`, where you deal with it in one go:

- **For you to decide**: the agents on pause, the old mistakes that are back, the questions, the actions to approve and
  the changes proposed by your agents. You answer on the spot, without opening Approvals.
- **To fix**: what is missing from an agent's settings, one line per problem even if it concerns several agents.
- **What's new** since the message before: for each agent that worked, the lines its latest report did not have the time
  before, or its error. Agents with nothing new are named on a single line. The messages agents sent you are there too.
- **In the next 24 hours**: what is scheduled.
- **Answer Ava**, at the bottom: your answer starts a conversation, and Ava has the text of that day's message in front of
  her. “Which of these is the most urgent?” is enough.

The message is written from the database, **without calling a model**, so it costs nothing. If you install the Briefing
agent from the library, its text comes first and the reports fold under it.

It arrives at **07:30**, or at the time you choose in Settings → Notifications, where you can also turn it off. The rules:

- Nothing new and nothing to decide: nothing is sent.
- It waits for the end of quiet hours, and up to 20 minutes for the Briefing agent to finish. What was held during quiet
  hours goes with it, if it is due within two hours and all your devices receive it.
- If Ava was off at that time, it is sent up to 4 hours late. After that, it waits for the next day.
- After an installation or an update, the first one arrives at the next due time, never right away.

The page is always there, from the **Message of the day** block of Today, even without any notification.

### The page of a run

From its page, you can:
- run a simple task again with the current tools, or simulate it;
- compare answers on the data from the log, in the [lab](#the-lab);
- see what changed since the previous report;
- discuss the result with Ava;
- say what you think of it: “Good” in one tap, or “To improve”, and the agent [proposes a change to its
  instructions](#when-an-agent-improves).

**What changes from one report to the next**: “Since the previous report” compares the final answer with the previous one
from the same agent for the same task, line by line and without Claude. Formatting does not count
(`src/core/compare.ts`).

### When an agent works

- **On demand**: the Run button on its page, with its usual task or another one, for real or in simulation.
- **On a schedule, or only when there is something new**: with the option “Only when there is something new” (Settings
  tab), Ava herself calls one of the agent's read tools each time the schedule comes up (for example a tool that lists the
  latest transactions, with `{"limit": 1}`), without a model and so at no cost. She keeps a fingerprint of the result and
  only starts the agent if it changed, giving it the new result. The first result is the reference. A failed check starts
  nothing and shows in the settings; you are notified after three in a row. Something new that arrives while the agent is working is picked up at the next check
  (`src/core/watch.ts`).

  With the option **When new items arrive**, give the path of the list (`data.items`, or empty for a list at the root) and
  the path of a stable identifier (`id`, `url`). An optional condition tests a field: equal to a value, contains a text,
  is empty, or passes a numeric threshold. For example, an empty `category` keeps the transactions without a category. The
  first reading sets the reference. After that, only items whose identifier was not in the previous selection are passed
  on, even if the order of the list changed. An item that leaves and comes back counts again. The reference keeps the
  fingerprints of the identifiers, up to 5,000 items. The text passed on is limited to 6,000 characters. Changing the
  filter resets the reference.

  For a new file, use `drive_chercher`. For a new email, use `mail_chercher` with “When new items arrive” (list
  `messages`, identifier `id`): an email that you read or delete then starts nothing.
- **From outside** (webhook, the “External call” line of its settings): `POST /hooks/<agent>` with its API key in the
  `Authorization: Bearer <key>` header (a phone shortcut, a form, another service). The agent receives its usual task, and
  what was sent (text or JSON, 64 KB at most) as data, never as its task. The response only gives the run number. There is
  one key per agent, shown only when it is created (Ava keeps just its fingerprint), and a new key replaces the old one. An
  unknown agent, a missing key and a wrong key all give the same 401, and an agent that is already working or has reached
  its cap a 409 (`src/api-hooks.ts`). If you put authentication in
  front of Ava, `/hooks/` must get through without it ([deploy/README.md](../deploy/README.md)).
- **For another agent**: Ava (the chat) hands tasks to several agents at the same time (two for the same agent still run
  one after the other).

**Several steps in a row** are written in the role of a single agent, in the order you want, with the tools they need. For
a decision that belongs to you, have it ask its question (`demander` tool, below) and carry on with your answer. An action
“with your approval” does not hold up the run: the agent finishes without knowing what you decided.

### When an agent stops, and starts again

A scheduled agent that cannot work is not started for nothing, and does not fail in silence (`src/core/pauses.ts`,
`src/core/connections.ts`).

**A connection it needs is cut.** Before each due time, and every hour, Ava checks the connections of the scheduled
agents herself: the key of the model, Google Drive, the Google accounts, the MCP servers. No model is called, so it costs
nothing. If one is cut:

- the agents that need it are paused, and nothing is started or billed;
- you receive **one** notification for that connection, with the names of the paused agents and a **Reconnect** button
  that goes straight to the sign-in page. It often arrives before a due time is missed;
- as soon as the connection is back, each agent does the missed work **once**, whatever the number of due times, and
  knows since when it has to catch up. Ava looks right after you reconnect, otherwise every ten minutes.

A service that does not answer often comes back by itself: you are only notified after 30 minutes. **Continue without it**,
on the agent's page, lets it work without that connection until it is back.

An agent needs a connection when it has one of its tools. For several Google accounts, one that works is enough: you are
told about the other, and nothing is paused. SMTP and IMAP accounts are not checked (repeated sign-ins with a wrong
password could lock them), nor is what was never connected.

**It failed three times in a row.** Something needs fixing: the agent is paused, and the notification gives the last error
instead of a third identical one. On its page, **Resume** runs it right away, then it follows its schedule again.

**The model was overloaded** (or limited the requests, or could not be reached): the agent tries again at least five
minutes later, without bothering you. This counts as a failure: after three, it is paused.

A failed run is only done again by itself if it had only read. If it had already written, sent something or asked for your
approval, you are told, and you decide. For an agent that starts when there is something new, the new items of a failed
run count as new again at the next check.

Only automatic starts are concerned: the Run button, the chat and the external call work as before. The pauses show on
Today, on the agent's page and in the answers of `hive_diagnostic`.

### When an agent improves

![A proposed change: the line added to the instructions, the decision, then the answers before and after.](improvement.jpg)

You say what is wrong, the agent proposes how to fix it, and you decide on the evidence (`src/core/improvements.ts`).

**Where it starts**: below the result of a run, “To improve” and what should change (“three offers at most”). On a run
that failed, “Look for a fix”, with or without a remark. And on its own, once, for an agent that has just been paused
after three failures.

**What it does**: one call to the agent's model receives its instructions, the task, the answer or the error, the steps of
the log, the names of its tools and your remark. It returns the passages to replace, and Ava checks that each one appears
exactly once in the instructions; a passage copied wrong is asked for again, once. The text of the run is given as data:
only your remarks say what you want. If the instructions are not the cause (a missing tool, a service that is down),
nothing changes and the answer says what is missing.

**The evidence**: the new instructions are tried in the [lab](#the-lab) on the run concerned, then on another run, the last
one you found “Good”, or else the last one that succeeded. The page shows what changes in the instructions, then the
answers before and after, side by side. A run whose log can no longer be replayed is skipped. The
[corrections you accepted before](#corrections-that-stay) are tried too: the page says which ones the change would undo.

**Your decision** waits in “Approvals”, with a notification: apply, dismiss, or ask for another version and say what should
be different. The replaced instructions stay in “Previous versions”. If you edited the instructions in the meantime,
nothing is overwritten and you are asked for a new proposal. Applying a change to an agent paused by its failures also
starts it again.

These calls are billed like the agent's work, and stop at its monthly cap: one or two to write the change, two at most to
try it, then those of the corrections. A proposal shows what it cost. An agent handles one proposal at a time: a new remark waits for the one being
written, takes the pending remarks into account and replaces their proposal.

### Corrections that stay

A change of instructions or of model can bring back a mistake you had corrected. So a correction you accept is kept, and
Ava checks it again (`src/core/corrections.ts`, `src/core/judge.ts`). The list is in the Instructions tab of the agent.

**What is kept**: your remark, turned into one rule that can be checked by reading an answer (“The answer has three
points at most”), the answer you corrected, the one you accepted, and a copy of what the run had read. Like a good test,
the rule must fail on the old answer and pass on the new one. If it does not, another one is written, once. If that one
does not work either, the correction stays in the list as “Not checked”, with the reason. You can write the rule yourself:
it goes through the same proof.

**A check** asks the original run again with the current instructions and model, without tools and on the data of the time,
as in the [lab](#the-lab). A separate call then reads the answer and judges the rule. It receives the rule, the task and
the answer, never the agent's instructions. A broken rule is tried a second time:

| Result | What it means |
|---|---|
| Holds | the answer respects the rule |
| Is back | the rule was broken twice: the passage at fault and the whole answer are shown |
| Not every time | broken once out of two |
| Uncertain | reading the answer was not enough to decide |
| Check failed | the call did not succeed: it is tried again at the next check |

Only the first one counts as a success. When the cap stops a check, the rest is shown as not checked.

**When**: before you decide on a proposal; in the background after you save the instructions, restore a previous version,
accept a change asked for in the chat, or change the model of the agent; and with “Check now”. A switch in the list turns
off the automatic checks. Changing the **general model** may concern many agents, so nothing starts by itself: Settings
shows the agents concerned and the estimated cost, and you start the check. Results are kept for each version of the
instructions and each model, so going back to one costs nothing.

**When a mistake is back**, you get one notification, and the agent stays on Today and in the message of the day until it
is solved. Ava never undoes a change by herself.

The limits:

- Twenty corrections checked per agent. Each check is two calls to the agent's model, four when the rule is broken,
  counted in its spending and stopped by its cap.
- The tools are not run again: what is judged is how the agent writes its answer, not how it looks for its data.
- A mistake can still come back on new data while nothing changed. Real reports are not checked.
- Nothing is kept from the chat, since deleting a conversation deletes all it said, nor from a run that failed, which has
  no answer to compare.
- The copy stays after [the logs are erased](#logs-and-long-conversations). Removing the correction erases it.

### Reports for Dots

A one-off message is prepared in the browser, below the final answer of a successful run, except for the chat and
simulations. You can edit it before copying it. “Open Dots” opens ChatGPT without attaching the text. Your changes stay
local and affect neither the original report nor future exports.

The agent's page shows the state of the export below the launch form. “Set up” or “Manage” opens the setting directly.
After an attempt, the block links to the log of the run and, if it succeeded, to the Google Doc. The latest failure also
appears in Today.

The recurring export is set per agent in Settings → Reports for Dots. It is off by default, and also works without Dots.
Ava creates the document, even if the agent's Drive tools are off. The model gets no extra rights. The setting turns on
neither the agent's schedule nor the follow-up in Dots.

1. Choose a dedicated Drive folder that can be written to, within the limit set in Tools. Avoid a folder that the agent
   itself watches, because each new report could trigger the next one. The people and apps with access to the folder will
   be able to read the reports.
2. When it starts, a real run triggered by the schedule or by new content records the authorization in force. Manual
   launches (including “Check now”), conversations, webhooks and calls from other agents are excluded.
   Ava does not go back to old runs.
3. The run must succeed, have a non-empty text and have no approval pending, for itself or its subtasks. Ava checks the
   account, the folder and the authorization again before sending. Changing the destination or turning the export off
   before it is sent cancels the one being prepared.
4. The document contains the agent identifier, the number and date of the run, and the whole final answer. Ava adds
   neither the task, nor the log, nor the files. The answer itself can contain private data. The folder keeps its usual
   permissions. Turning the export off or deleting the agent leaves the documents in Drive.
5. The log and the settings show the result of the export. If there is a problem, Today shows an alert without the private
   detail of the error. The status of the run does not depend on the export. Ava does not try again, even after a late
   approval. If the response is uncertain, check Drive before exporting the report by hand.

The follow-up instructions suggested in the interface contain the folder link and the prefix of the titles. The
permissions of the Google Drive app in ChatGPT are independent of the limit Ava applies to her own tools. A successful
export confirms that the document was created. Whether your dot can read it is checked in its own conversation.

The code is in `src/core/report-exports.ts`, `src/tools/google-drive.ts` and `web/src/pages/Dots.tsx`. The `GET`, `PUT`
and `DELETE` routes on `/api/agents/:id/reports` require an Ava session.

### The library, and creating from the chat

![The library: agents ready to install, with their suggested schedule, their cap and what needs to be connected.](library.jpg)

The **Library** (`src/core/templates.ts`) offers seven agents: morning briefing, weekly review, sports coach, finances,
paperwork, infrastructure and personal news watch.

Installing an agent creates it with its role, the tools available here, its schedule and its cap, but with **scheduling
turned off** and the protection against outside content turned on. A template that depends on an MCP server (Runalyze,
Actual Budget) takes the read tools of yours if it is installed; otherwise the page says what is missing.

**The briefing and the weekly review** read the other agents with the `rapports` pack (`rapports_recents`,
`rapport_lire`), read-only. Turning on this pack for an agent lets it read all reports, except the chat and simulations.
The latest briefing opens the [message of the day](#the-message-of-the-day), which also exists without it.

**From the chat**, describe the agent you want. Ava looks at what exists (`hive_outils`), then makes a proposal
(`creer_agent`): the request arrives in “Approvals” with the role, the tools and their level, the schedule and the cap.
Nothing exists before you approve. Once accepted, the proposed schedule is active, as the request says. MCP tools that
write are set to “with your approval”.

### Changing an agent from the chat

“Move the news to 8 am, weekdays only”, “Spending should also look at the subscriptions”: Ava reads how the agent is set
up (`read_agent`), then proposes the change (`update_agent`, `src/core/agent-changes.ts`). The request shows before and
after: the name, the usual task, the schedule with its next two dates, the cap, the tools, and the lines of the
instructions that go or come. Nothing changes before you approve, and the change is worked out again at that moment: if
the passage to replace is no longer there, it is refused.

- An agent you turned off stays off when its schedule changes. A first schedule turns on the automatic start.
- A tool that is added gets its usual level, and “with your approval” if it writes through an MCP server.
- The previous instructions are kept in the history of the agent, where they can be restored.
- **What protects you stays on the agent's page**: its protection, the level of the tools it has, its model, and
  deleting it. Ava cannot change herself either: a sentence read somewhere must not lead to rewriting the one who read
  it.

### Safeguards of a run

- **A spending cap** (the agent's Settings tab, in dollars per month): beyond it, the agent stops working until the 1st
  of the next month. It is checked before each request to the model (a run in progress stops too, going over by one request
  at most) and each time the schedule comes up (no run is then created), with one notification per agent per month
  (`src/core/budget.ts`). The month's amount, at the bottom of the menu, leads to “Spending”: what each agent has cost
  since the 1st, against its cap.
- **An agent can ask you a question** (`demander` tool, Notifications pack): you receive it as a notification and in
  “Approvals”, with the answers it suggests. It waits (4 hours at most), then carries on with your answer, or carefully
  without it. This only happens when it holds no one up: in the chat or for a task handed over, it asks its question in its
  answer. A restart ends the wait (`src/core/questions.ts`).
- **An agent says when it could not do its task** (`tache_non_faite` tool, given to every run except the chat): the run
  ends in **Error**, with its reason, and keeps its report. It counts as failed, a scheduled launch notifies you, and the
  agent that handed over the task receives the error with the report. Without this tool, an agent that politely explained
  its failure ended as “Done”.
- **Protection against prompt injection** (the “Protection” line of the agent's settings, with an “i” that explains it):
  an email, a web page or a document can contain sentences that pretend to come from you. Once a protected agent has
  read outside content (web page, document, MCP tool, SSH server, attachment, something shared from another app,
  external call, task handed over, another agent's answer), its `ecriture` tools wait for your approval until the end of
  the run. Its reads stay direct, and so do notifying you and asking you a question. It does not judge the text that was
  read: it prevents that text from triggering an action by itself (`src/core/tools.ts`).
  - **It follows the tasks handed over**: an agent that receives a task from a protected agent that has read outside
    content is protected for that run, whatever its own setting. A mention (`@spending …`) passes on your own words, so
    the agent's own setting applies.
  - **In the chat, it lasts as long as the conversation**, since the history goes out again with each message. A new
    conversation starts afresh. Ava does not know what older conversations had read, so they count as having read
    outside content.
  - **It is on for Ava**, for agents from the library and for those created from the chat. It is off for the others, and
    stays off for an Ava whose settings were saved before it became the default: that choice is yours.
- **Simulating with the current tools** starts a new task, according to the access levels below.

### The lab

Open **Lab · Simulate** in a run, or **Compare** on an agent's page. You can choose up to three variants of the model and
the instructions, rate the trials, open a series again and apply instructions after confirming. The permanent model is
chosen in the agent's settings.

From a run or the chat, `#/laboratory/<number>` opens the initial request from the log. Ava keeps its history, its
attachments, the context of the trigger, the notebook and the original date. She adds the recorded results
of the tools and the observations from the web. For a file read by a tool, only the recorded summary is available. The
comparison is about the answer given these observations. It runs neither the harness, nor the tools, nor the pending
actions. A run whose technical log was deleted can no longer be compared.

Each variant receives its instructions and its model for a single, billed call. The chosen provider can therefore receive
the documents of the conversation. A series contains one to three trials, run in order so that the monthly cap is
checked again after each answer. They count in the spending and stay in the History as simulations. The ratings from 1 to 5
and the roles tested are linked to the trials in `trials`. Applying a role goes through the same confirmation and version
handling as the editor. See `src/core/laboratory.ts`.

## Tool access levels

| Access | Normal run | In simulation |
|---|---|---|
| `lecture` (read) | runs | runs |
| `ecriture` (write) | runs | does not run: Claude receives “[simulation]” |
| `validation` (with your approval) | put on hold in “Approvals”, runs if you accept | does not run |

**Turning on a tool authorizes it**: by default it runs (`lecture` or `ecriture`, depending on what it does) without
asking you anything. “With your approval” (`validation`) is a choice, tool by tool, in the agent's Tools tab.

A pending request is shown with a readable sentence when the tool provides one (“Delete note no. 3 ‘Old address’:
outdated”), and your decision is added to the log of the run that made it.

**Several requests at once**: the requests of the same job (a run and the tasks it handed over) are grouped in
“Approvals”, with “Accept all” and “Decline all”, as under an answer in the chat. The list to confirm shows exactly what
will run; a request that arrives in the meantime is not part of it. The actions run one after the other, in the order
the agent asked for them, even if you close the page. The first failure stops there, since what follows may depend on
it: the next actions keep waiting for you. The reason of “Decline all” is added once to the feedback note
(`acceptApprovals`, `src/core/runner.ts`).

You set the level of each tool in the agent's Tools tab, including those declared in its harness: the code gives the
starting level, which stays visible once you have changed it. A tool that writes, set to `lecture`, also writes in
simulation. There are three exceptions. `web_search` and `web_fetch` are run by the model's own API: Ava can neither
simulate them nor hold them back. A task handed to another agent (`agent_…`) cannot be “with your approval”: if it was
accepted later, there would be no one left to receive its answer. And [a phone call or an SMS](#calls-and-sms),
[an event](#google-calendar) added or changed and [a change to an agent](#changing-an-agent-from-the-chat) are always
“with your approval”: no other level is offered (`approvalOnly`, `src/core/types.ts`). The only exceptions are the ones you
turn on yourself in Tools → Phone.

An action that cannot run at the moment you accept it (a call while another one is in progress) stays in “Approvals”, and
you accept it again later.

## The chat

The Chat page talks to **Ava**, an agent like the others, with the “chat” harness (`harnesses/chat/harness.ts`): her harness
can be read and changed, and her role can be edited on her page.

- **She answers herself** when she can, with the notebook and the web.
- **She hands the rest** to your agents. Each agent is a tool for her (`agent_depenses`…, provided by `agentTools()` in
  `src/tools/agents.ts`), described by its description (`agent.json`): that is what lets her choose. An agent created on
  the site appears right away, and an agent does not hand tasks to itself. Ava can call on several agents, then sum up.
- **Suggestions**: “Get an update”, “See the schedule” and “Track costs” prepare a message that you can edit before
  sending it.
- **Everything is recorded**: each message is a run of Ava, and each task handed over is a run of the agent concerned,
  linked to the first one and visible in the History. While she works, the chat shows what she is doing (“Searching the
  web…”, “Handing a task to Spending”), then her answer as it is being written: the server reads it as a stream
  (`src/core/anthropic.ts`, `src/core/openai.ts`), and the browser receives the pieces live through
  `GET /api/conversations/:id/stream` (SSE). After a disconnection, the state is read again before reconnecting.
- **Conversations** searches titles, requests and answers, with archives kept separate. The search terms travel in the
  body of the POST. Pinning, titles and archiving are shared between devices. “Create an agent” prepares a message you can
  edit in the conversation. When you send it, the harness has the usual history and goes through the creation tool, which
  needs your approval.
- **Starting with a mention** such as `@carnet Sort my ideas` hands the text directly to the chosen agent. It sees
  neither the previous messages nor the files of the conversation. The chat keeps the request and the answer. Files
  attached to a mention are refused before anything is sent to the provider.
- **The rules hold**: the agent called keeps its tools and access levels (its sensitive actions arrive in “Approvals”),
  and only sees its own notes from the notebook. Ava only receives its final answer. A simulation is passed on, and chains
  of tasks are limited to two levels.
- **Pending actions are decided in the conversation**: those of Ava and of the agents she handed a task to appear below
  her answer, as in the “Approvals” page (preview of an email, exact parameters, accept, or decline with a reason). Once
  decided, a line says what happened. Ava learns the outcome with the next message.
- **The conversation is kept** in the API's format (including thinking and tool results) and sent again with each message,
  using the prompt cache: what was already sent costs little from one message to the next.
- **Dictation**: the microphone button dictates your message (in Chrome, on a computer or on Android). The text is added
  to what you wrote, and nothing leaves until you press Send. Chrome sends the sound to its recognition service (Google).
  The button does not appear in browsers without dictation (Firefox).
- **Ava's personality** (Settings → Ava → Personality): two free texts, one for writing and one for speaking. Ready-made
  styles (Direct, Warm, Deadpan, Butler) fill in the text with one click, and you can edit it. If it is empty, the tone
  comes from her role. The written personality is added to her role in the system prompt (by voice, Ava follows the
  instruction attached to the message instead), and the spoken personality is added to that instruction, where it has the
  last word. Both are kept on the server (in the state of the Ava agent, `personnalite`) and apply to all devices.
- **Attachments**: drop them on the page or choose them with the paperclip (JPEG, PNG, GIF and WebP images, PDFs, text
  files such as txt, md, csv and json; 10 files and 20 MB per message at most). They are sent once to the provider's Files
  API, and the message refers to them by their `file_id` (`ctx.attachments` in the harness): the conversation only keeps
  that reference, and later messages can still refer to them. Ava keeps a copy in her database (so in the backups too), to
  send it to the other provider if the conversation continues there. Everything is deleted along with the conversation,
  here and at the provider. Ava reads them herself: a task handed to another agent only contains the text of the task, not
  the files.
- **Discussing a report**: on the page of a finished run (a review you were notified about, for example), “Discuss” opens
  a conversation with Ava, who has the report in front of her (attached to the message as a document,
  `ctx.conversation.about` in the harness) and can ask the agent that wrote it for more detail.

Answers are displayed in Markdown by a small in-house engine that never produces raw HTML: an answer can copy content from
the web, and nothing must be able to run in the interface.

### Voice conversation

<p align="center">
  <img src="voice.jpg" alt="The voice conversation on a phone: Ava listens to the question and her cells light up in purple, she thinks while handing the question to Spending, then she answers out loud, in blue, with her answer as a subtitle." width="840">
</p>

The button next to the microphone opens a full-screen layer on top of the chat, with a honeycomb and Ava's cell in the
center.

- **You speak**: the cells around her light up word by word, in purple. Your sentence is displayed, then sent by itself
  when you pause.
- **She thinks**: the cells fill in one after the other.
- **She speaks**: waves leave the cluster, in blue, and her answer is shown as a subtitle while it is read. Then she
  listens to you again. Touching the cell interrupts her.

The answer is short, as in speech: one sentence if possible, the answer first (“You have spent 47 euros on groceries since
Monday.”), without details unless you ask. This comes from the instruction added to your message (`VOICE_NOTE` in
`src/api-chat.ts`). If she hands the question to an agent, she only asks for what she needs to answer. To answer faster,
Ava thinks with low effort by voice (writing keeps the effort set for the agent). The chat keeps the whole exchange.

To finish, say “stop” (or “done”, “I'm done”, “that's all”, “thanks, that's all”, “goodbye”, with or without “Ava”):
said on its own, it is not sent to Ava, who answers “See you later” and closes. A longer sentence (“finish my shopping
list”) goes to her as usual. The word works while she is listening, not while she is speaking (the microphone is then off).
Three silences in a row, “End”, Esc or putting the app in the background also stop everything.

**The voice that reads**: Google's **Chirp 3 HD** voices in Ava's language (Aoede by default), if a key is saved in
Settings → Ava → Voice (see [how to create it](installation.md#voice)). Ava passes each sentence to Google
(`src/api-voice.ts`) and the browser plays the sound, preparing the next sentence while the current one is read. The text
that is read goes to Google. Without a key, or if Google does not answer, the device's own voice takes over (the browser's
speech synthesis). The voice and the speed are chosen in Settings, for each device (`web/src/speech.ts`); by default, it is
Google's first voice.

**An ElevenLabs voice**, that of your [calls](#calls-and-sms) for example, can be chosen in the same list
(`src/core/speech.ts`):

- It is never the default, because every sentence is billed: about $0.04 per 1,000 characters, a minute of speech. The text
  that is read goes to ElevenLabs.
- The key is that of the calls, with the “Text to Speech” right in addition. It can also be entered in Settings → Ava →
  Voice without using the calls.
- With the free plan of ElevenLabs, only its default voices are allowed here: one of its library is refused, even if the
  calls use it. Google's voice then answers.
- A **monthly budget** of its own ($5 at first) counts what Ava estimates from the number of characters. The invoice of
  ElevenLabs is authoritative.
- Once the budget is reached, or if ElevenLabs does not answer, Google's voice goes on from the same sentence, then the
  device's. In Settings, “Listen” says why the voice heard is not the one you chose.

**Without touching the screen**, in the installed app, on a device whose browser can listen (Chrome on Android):

- **The “Talk to Ava” shortcut** (a long press on Ava's icon) opens a new voice conversation right away. It can be dragged to
  the home screen. Its address is `#/chat/voice`.
- **Listen on opening** (Settings → Ava, off at first, for each device): opening Ava from her icon starts the voice
  conversation. So does coming back to the Chat after more than a minute away, unless a message is being written or Ava is
  answering. Chrome on Android does not tell a page that its icon was tapped again, so coming back is the only sign: it also
  listens when you unlock the phone on the Chat. If Ava was left on another page, nothing starts.

Ava cannot wait for a word such as “OK Ava”: the browser cuts off the microphone of an app in the background. A voice
assistant that opens apps does that part: with “Listen on opening”, asking it to open Ava is enough.

## The notebook

![The notebook: pinned notes, read in full, and the others, read by their title, each with the agents that read it.](notebook.jpg)

Your free-form memory: preferences, rules, practical information. Each note is read either by all agents (including those
created later) or only by those you tick: your bank is the business of the spending agent, not of the email agent. An
agent never receives a note that is not meant for it, neither in its prompt nor by searching. This is also a protection:
an agent that reads outside content (a malicious email) cannot give away what it has never seen. The “Read by…” filter of
the Notebook page shows exactly what an agent reads.

The `carnet_*` tools let agents search, read and add what they learn, for themselves or for everyone (choosing other
agents remains your decision). Notes written by an agent are marked as such.

The standard harness puts the notebook in the system prompt, without letting the prompt grow with it:

- **pinned notes** are there in full: your rules apply to every run without the agent having to think of looking for them.
  A note you write is pinned by default; a note written by an agent is not;
- **the others** only appear by title (the 100 most recent): the agent reads those that concern its task with
  `carnet_lire`;
- beyond 20,000 characters of pinned notes (about 5,000 tokens), the oldest move to the list of titles. The Notebook page
  shows how much the pinned notes weigh.

This prompt is sent at every turn of the loop. The harness caches it (`cache_control`), so from the second turn on it is
read from the cache for a fraction of the price. The log of each turn shows how many tokens come from the cache. A harness
that would rather have the agent search than be given everything only has to remove `ctx.notes.forPrompt()` from its loop.

**Your feedback**: what you write below the result of a run (“too long, three lines at most”) also goes into the notebook,
so it counts from the next run, whatever you decide about the [proposed change](#when-an-agent-improves). “Only add to the
notebook” stops there. The first remark creates a feedback note for that agent, pinned and read by it alone. The following
ones add a dated line to it, with the run number. The agent therefore reads it in full at every run (the standard and chat
harnesses put the notebook in their prompt).

**Declining in “Approvals”** can also say why (“Decline”, then an optional reason). For any agent, the reason is added to
the same note, with the tool that was declined (`Rejected (mail_envoyer): not at the weekend`), and appears in the log of
the run. The line does not repeat the summary of the action, which the agent wrote. Without a reason, nothing changes.

You read this note, rewrite it or shorten it in the notebook like any other. Its number is kept in the state of the agent
(`retours_note`), so a renamed note still receives later feedback. If you delete it, the next feedback creates a new one.
An agent that has the notebook tools can also edit it, and it counts towards the 20,000 characters of pinned notes
(`addFeedback`, `src/core/notes.ts`).

**The shared folder** (Notebook → Files) holds files your agents can read. See [Files](#files).

## Tools

![The Tools tab of an agent: the tools of its harness and those added from the interface, each with its access level.](tools.jpg)

Besides the tools declared in its harness, an agent receives those you turn on for it in the interface (the agent's Tools
tab), with an access level for each tool. They are grouped by source: each source unfolds, says how many of its tools are
on, and lets you turn them all on and set their level at once. If a tool that was turned on has disappeared, you can
replace it or remove its setting there.

**The built-in packs** (`src/tools/packs.ts`) are code from the repository: `carnet`, `web`, `notifications`, `mail`,
`phone` (calls and SMS), `agenda` (Google Calendar), `reminders`, `fichiers-travail`, `serveurs`, `google-drive` and
`rapports` (the reports of the other agents).

**MCP servers** (Model Context Protocol) are installed from the Tools page. Ava is the MCP client: their calls go through
`ctx.runTools`, and so through the log, simulation and approval. An MCP tool that is turned on runs: as `lecture` if the
server says it is read-only (it then runs in simulation too), as `ecriture` otherwise. The server itself declares these
annotations. There are two kinds of servers: remote (an address, with a token or an OAuth connection if needed) or a
program started by Ava (`npx -y package@version`). In the configuration of a server, `{{secret:NAME}}` is replaced with the
secret from the vault when connecting, and `{{data}}` with Ava's data folder.

**OAuth connection**: for a remote service that asks for your authorization rather than a fixed token (many servers of the
registry). On the server's card, in the Tools page:

1. enter the ID and the secret of the application given by the service. If it asks for a redirect address, give it
   `HIVE_URL` + `/api/oauth/mcp/callback`. Without an ID, Ava tries to register by herself, if the service allows it;
2. “Connect with OAuth” opens the service's consent page, which then returns to Ava.

The MCP SDK handles the protocol (discovery, PKCE, code exchange, renewal). `src/core/mcp-oauth.ts` tells it where to put
things: the application and the tokens in the vault (`mcp.<id>.oauth.*`, deleted with the server), the verifier in memory,
for a single use and 10 minutes at most. Tokens renew themselves. A connection that would need your consent (for a
scheduled agent, for example) fails with a message instead of redirecting.

### Checking connections

At startup and then every hour, Ava renews a Google Drive access token and checks the metadata of the authorized folder.
The Test button runs this check again. She also checks the other connections of the scheduled agents, and
[pauses those whose connection is cut](#when-an-agent-stops-and-starts-again). For an MCP server, Refresh reloads the list
of tools. The other services show their configuration.

In the chat, ask “Which agents failed?” or “Check Drive now”. The `hive_diagnostic` tool returns the same summary, without
raw logs, tokens or the contents of documents.

### The catalog

- **A verified selection**: Actual Budget, GitHub (official server), Files (a working folder for your agents) and a demo
  server to test the installation.
- **The whole official MCP registry**, about 80,000 servers, to search, filter and sort. Ava keeps a local copy, updated
  every night, so that everything answers instantly.
- **Adding by hand**, for any server.

> [!WARNING]
> The registry is an open directory: anyone can publish there, including fake servers that route your tokens through a
> third party. To help you sort them out:
>
> - **the publisher is shown as verified by the registry**: `notion.com` (proven by the domain) or `github.com/firebase`
>   (proven by the GitHub account);
> - **popularity is taken from the source**, since the registry gives none: npm downloads of the week, and GitHub stars of
>   the repository if you put a GitHub token in the vault under the name `github.token` (a fine-grained token without any
>   permission is enough). It measures the package or the repository, not necessarily the MCP server;
> - **a badge marks entries that install exactly the same package** as another publisher.

### Web

The **Web** pack gives an agent `web_search` (searching) and `web_fetch` (reading a page or a PDF). These tools are run by
the model's own API: Ava only declares them (`defineServerTool`), calls no site and has nothing to open in her
NetworkPolicy. The result arrives in the model's answer, with citations: the chat adds the sources at the end of the
answer. Ava (the chat) has the web from the start. For another agent, turn on the pack in its Tools tab.

- **Cost**: 1 cent per search, plus the tokens read (counted in the cost of the run). At most 5 searches and 10 pages per
  request, and 20,000 tokens per page.
- **Depending on the model**: Opus, Sonnet and Fable use the versions with dynamic filtering (Claude sorts the results
  before reading them), and Haiku the basic versions. OpenAI only has one tool for both: turning on either one lets it
  search **and** read. The limit is then 15 actions per request (5 or 10 with a single tool), with no token limit per page.
- **Caution**: with Claude, `web_fetch` only reads addresses already present in the conversation. OpenAI chooses the pages
  it opens itself. A page can contain malicious instructions: for an agent that reads the web, set the tools that change or
  send something to “with your approval”.
- **Not on [another server](#models-from-another-server)**: only Claude and OpenAI run these tools.

### Email

The Mail pack sends from your accounts (`mail_envoyer` tool) and reads those you allow (`mail_chercher`, `mail_lire`). The
accounts are set up in Tools → Mail (several addresses are possible, with “Send a test” and “Test reading”). Creating a
Google or SMTP account is described in the [installation guide](installation.md#email).

- **What Ava may do** is chosen account by account: send, read, or both. For a Google account, the boxes you tick are what
  Ava asks of Google (`gmail.send`, `gmail.readonly`): a right you did not grant does not exist, whatever an agent asks.
  “Access” changes them, or grants access again. An SMTP account reads when you give its IMAP server (port 993, SSL/TLS,
  with the same username and password).
- **Reading** (`src/core/mail-read.ts`): `mail_chercher` searches all the accounts allowed at once, by words, sender, date
  or unread only (25 emails at most), and `mail_lire` returns the text of one (30,000 characters at most) with the names of
  its attachments, not their content. With Gmail, the search covers everything received except the trash and spam; with
  IMAP, the inbox. Nothing changes in your mailbox: an email read by an agent stays unread. Ava keeps no copy, apart from
  what an agent reads, in the log of its run.
- **An email is outside content**: anyone can write to you, including to manipulate an agent. Turn on the protection of the
  agents that read your emails: once one has read an email, everything it changes or sends waits for your approval.
- **The Mail agent**, included with Ava, has its form in the Overview tab: the sending account, the recipients, the
  subject, instructions (it writes) or your exact text, the files to attach and “Approve before sending”. The agent cannot
  change what you set in the form: the tool refuses another account, other recipients (no more, no fewer, no Bcc), another
  subject and, with an exact text, another text. A run of the Mail agent is redone with the form (“New email”). The tool
  can also be turned on for any other agent.
- **Attachments**: a file by its name (a file of the run, see below, or a path in the shared folder), or a file the agent
  writes on the spot (`report.csv`…), 10 MB per email at most.
- **Your approval**: the tool asks for it by default (you see the recipients, subject, text and attachments in
  “Approvals”). The agent can be set to send directly, and this can be changed for one launch (the Mail agent's form), but
  never by the agent. It is never set to “read”: nothing is sent in simulation.
- **Limits**: at most N emails per 24 hours and per account (20 by default), and the list of the latest ones sent
  (`src/core/mail.ts`, `src/tools/mail.ts`).
- **Network**: a Google account goes through HTTPS (443), like Drive. An SMTP account goes through port 465 (SSL/TLS) or
  587 (STARTTLS), and 993 to read. On your machine, there is nothing to do. Behind a firewall, these ports must be allowed out: on
  Kubernetes, the NetworkPolicy of `deploy/base/hive.yaml` already opens them; elsewhere, open them towards your SMTP
  server. Some hosting providers block outgoing email: “Send a test” tells you right away.

### Calls and SMS

The **Phone** pack calls someone for you with a natural voice (`phone_call`), sends an SMS (`phone_sms`), and
reads how the calls went (`phone_reports`). It is set up once in Tools → Phone, then turned on agent by agent
([installation](installation.md#calls-and-sms)). ElevenLabs talks, and Twilio carries the calls and the SMS
(`src/core/phone.ts`, `src/core/phone-providers.ts`, `src/tools/phone.ts`).

- **Nothing leaves without you**: each call and each SMS waits in “Approvals”, whatever the settings of the agent,
  unless you turn on one of the three exceptions below. For a call, you see who, at which number, the first words and the
  whole purpose, which is all the voice knows. For an SMS, you see the exact text, its sender, and how many SMS it is
  billed as.
- **Asking in the chat can be enough**, if you turn it on in Tools → Phone (off by default). “Call Camille and say I will be
  late” then leaves by itself after 5 seconds: the same card shows what will be said, with a countdown and “Cancel”. All
  of this must be true, otherwise the request waits for you as usual (`asked` in `src/core/types.ts`, `askedInChat` in
  `src/core/phone.ts`, `leaveSoon` in `src/core/runner.ts`):
  - you wrote to Ava in the chat, and she makes the request herself. A schedule, a webhook, a run started by hand or an
    agent she hands a task to always wait;
  - the number is in what you wrote in this conversation, or it belongs to a contact you named in it. Your own number
    needs neither;
  - the conversation has read nothing from outside: web page, email, file, MCP tool, another agent, report of a call. It
    then stays that way until a new conversation. A voice conversation always waits: a number can be misheard, and the
    countdown would be hidden. Text you paste counts as yours;
  - this action has not already left by itself for the same message.

  A request that cannot leave (budget reached, another call in progress, an answer you stopped) waits for you and says why.
  So does one whose countdown is cut by a restart.
- **Never waiting for you to call from the chat**, if you also tick the box that appears under the previous one (off by
  default). “Find the number of this restaurant and book a table” then leaves by itself too: the number no longer has to be
  in what you wrote, and the conversation may have read a web page, an email, a file or another agent (`fromChat` in
  `src/core/types.ts`, `calledFromChat` in `src/core/phone.ts`). The 5 seconds and “Cancel” stay, and so do the limits
  below: one call at a time, the countries, the budget. SMS keep the previous rule. A schedule, a webhook, an agent Ava
  hands a task to and a voice conversation still wait for you.

  This gives up a real protection: what Ava reads can contain instructions meant to trap her, and make her call a stranger
  and tell them what she knows. During the countdown, look at who is called and what will be said.
- **Contacts**: the names you save in Tools → Phone. An agent can give one instead of a number.
- **Your number**, saved in the same place, is “me” for every agent that has the Phone pack: “send me an SMS when it is
  done” is enough. By default, the rules are the same as for anyone else.
- **SMS to yourself without approval**, if you turn it on under your number (off by default). They then leave right away,
  from any of these agents, even on a schedule or after reading a web page, and never to another number. Beyond 10 SMS to
  yourself in a day, the next ones wait for your approval. Calls are not concerned (`freeSms` in `src/core/phone.ts`).
  Such an SMS may repeat what an agent read outside: be careful with a link in it.
- **The voice**: “Listen”, next to the list, plays the recording ElevenLabs provides with each voice, in the language of the
  calls when there is one. No call is made and nothing is billed. The browser downloads it from ElevenLabs.
- **One call at a time**. A second one keeps waiting until the first is over.
- **Never tried again**: if a service does not answer, the phone may have rung all the same. Ava says so and stops there.
- **The report** arrives a few minutes after the call: how it ended (finished, answering machine, line busy, no
  answer…), a summary, what was said, the duration and the cost. It replaces “The phone is ringing” where you accepted the
  call, has its own page (`#/calls/<number>`), and comes as a notification. The voice hangs up on an answering machine.
- **Nobody can call Ava.** She creates an agent at ElevenLabs to talk, closed to the public, and refuses to call from a
  number this agent would answer. Someone who calls the number back reaches what you chose in Twilio: your own phone, for
  example.
- **What she may call**: only the countries you tick, and no known premium-rate number. A number that is not complete, or
  whose country is not certain, is refused.
- **What it may cost**: a maximum duration per call, and a monthly budget. Once it is reached, calls and SMS keep waiting.
  The budget counts the voice, the phone network and the SMS, as soon as their cost is known; not the rent of the number.
  These costs are not in Spending, which only counts the models. What is left on your Twilio account is in its console:
  a key with limited rights cannot read it.
- **SMS under a name**: nobody can answer them. Ava can add an ending to each one, such as your own number. Curly quotes,
  long dashes and “…” become plain characters, because they would double the price.
- **What stays**: the audio is not recorded, and ElevenLabs keeps the transcript 30 days. In Ava, what was said and written
  is deleted with [the log detail](#logs-and-long-conversations); the summary, the number and the cost stay.

> [!WARNING]
> The first words of each call must say that an AI is calling, and for whom: write them in Tools → Phone. Many countries
> forbid automated calls and advertising by phone. What the other person says is read as outside content: it never
> commands an agent.

### Reminders

“Remind me to call the library tomorrow at 9” is enough: Ava has the Reminders pack from the start (`reminder_set`,
`reminder_list`, `reminder_cancel`, `src/core/reminders.ts`), and it can be turned on for other agents. A reminder is
one sentence at one time, once. For something that comes back, an agent with a schedule is the right tool.

- **The notification** arrives at the time you chose, even during quiet hours, without an approval: it only reaches you.
  It has its own topic in Settings → Notifications. Touching it opens the reminder, with “In 10 minutes”, “In 1 hour”
  and “In 24 hours” to be reminded again.
- **An SMS or a call to your own number** can be added if you ask for it. It follows the [rules of the Phone
  pack](#calls-and-sms), its budget and its limits, when the reminder is set: usually, it waits for your approval. At
  the time, it leaves by itself. A call says the sentence out loud.
- **If something fails**: the notification, the SMS or the call is tried again for 15 minutes, except when an SMS or a
  call may already have left. The reminder then says what did not go out.
- **If Ava was off at that time**, the reminder comes when she is back. More than an hour late, the notification gives
  the time that was planned, and neither the SMS nor the call goes out.
- **The page** (`#/reminders`, from the calendar and Today) lists those that are waiting and the last 50 sent, and adds
  one without going through the chat. The message of the day lists those of the day. Limits: 100 waiting, two years
  ahead.

### Google Calendar

The Google Calendar pack (`src/core/calendar.ts`) reads (`agenda_lire`) your events from one day to another (by default
from today to a week from now, one year at most), or those that contain some words: times in your time zone, place,
attendees, video call link, your answer to the invitation. It covers the calendars shown in your Google Calendar, for
the accounts you allow in Tools → Google Calendar. They are the same Google accounts as in Tools → Mail, each with its
own rights.

**Adding and changing events** needs one more right, “Add and change events”, to tick in Tools → Google Calendar, then
the two tools turned on for the agent. Every change waits for your approval, whatever the settings of the agent:

- `calendar_create` adds an event to your main calendar, or to the one you name. Nobody can be invited with it.
- `calendar_update` moves an event, renames it, or changes its place or its notes. You see before and after. Of a
  repeated event, only that occurrence changes. If people are invited, the request names them: Google writes to them.
- Only the events you organize can be changed. For someone else's, Google would only change your copy.
- **Ava never deletes an event**: she has no tool for it. Google has no permission without deletion, though: the one you
  accept there (`calendar.events`) also says “delete”.

An invitation is written by someone else: it counts as outside content for the protection.

### Files

An agent writes a file (`fichier_ecrire`) or a PDF (`pdf_creer`, from Markdown: a letter, a report), reads those it
received (`fichiers_disponibles`, `fichier_lire`: text, PDFs and images, which Claude reads itself) and can put a copy in
the shared folder when you ask (`fichier_deposer`). These tools are in the “Working files” pack, in Tools
(`src/tools/work-files.ts`).

- **Temporary and isolated**: a run sees its own files and those dropped when it was started, and nothing else. They are
  deleted at the end of the run, unless a pending approval may still need them (an email accepted later keeps its
  attachment). An hourly task deletes those of a run that was cut off. What must remain is put elsewhere by the agent: an
  email, Drive, the shared folder (`src/core/run-files.ts`). The files of a run are listed on its page and can be
  downloaded as long as they exist.
- **The shared folder** (`data/fichiers`, Notebook → Files) is the one of the Files MCP server: any agent that has its
  tools sees it. You add, download and delete files from the interface. An agent never overwrites a file there, and no path
  leads out of it (neither `..` nor a symbolic link to the outside; `src/core/shared-files.ts`).
- **PDFs** are made in JavaScript (pdfkit, standard fonts): there is nothing to install on the server, it comes with
  `npm ci`. These fonts cover Western European languages; the few missing characters (→, emoji) are replaced
  (`src/core/pdf.ts`).

### Google Drive

Ava talks directly to the Google API, with your own OAuth client ([how to create it](installation.md#google-drive)): your
files do not go through any third party. The permissions requested are reading your whole Drive, and creating files (Ava can
only edit those she created). The tools are `drive_chercher`, `drive_lister`, `drive_lire` (Docs, Sheets, text files, Word
`.docx` as text, PDFs), `drive_creer_document` and `drive_tableur_ajouter`.

- **Spreadsheets**: `drive_tableur_ajouter` adds to a Google Sheets file found by its title in the folder, created at the
  first call with its columns (bold and frozen). Values are written as they are (`RAW`): a text from the web that starts
  with “=” stays text, never a formula. The Google Sheets API must be enabled in the project.
- **PDFs** (5 MB at most) are sent as they are to the model, which reads the text and the images of the pages. In the chat,
  a PDF stays in the conversation and is sent again with each message (read from the cache if you answer within 5 minutes).
  The log only keeps its size, not its content.
- **Restricting to a folder**: in Tools → Google Drive, paste the link to a folder. The tools then only see that folder and
  its subfolders: `drive_lister` starts from it, `drive_chercher` only searches inside it, `drive_lire` refuses a file that
  is not in it (by going up its parent folders), and `drive_creer_document` creates its documents there. Ava enforces the
  limit, whatever the agent asks: the Google authorization itself still covers the whole Drive. The folder is stored in the
  vault (`google.folder_id`). “Remove the limit” gives back the whole Drive.
- **The same client is used for Google email and calendar accounts** (Tools → Mail, Tools → Google Calendar): each
  address has its own authorization, limited to what you ticked (Ava can never change or delete an email, nor delete an
  event) and separate from Drive's (disconnecting one does not disconnect the other). If an address is used for both,
  Ava never revokes it when you remove one of the two, because Google might remove both at once. In that case, remove
  the access from your Google account.

### SSH servers

The **Servers** pack (`serveurs_liste`, `serveur_commande`) can be turned on for any agent. Servers are declared in
**Tools → Servers**, by opening the line of the pack (`src/core/servers.ts`, `src/tools/servers.ts`,
`src/api-servers.ts`).

- **Keys**: Ava creates one key pair per server (the private key goes in the vault). The public key is added, preceded by
  `restrict`, to the `~/.ssh/authorized_keys` of a **dedicated user** on the server, never your own account. The server's
  host key is remembered at the first connection, then required.
- **Mode**: **with your approval** (each command reaches you as a question, with its reason, and the agent waits for your
  answer; this is not possible in the chat or for a task handed over, where the command is refused) or **automatic**.
- **Access**: **limited** (the dedicated user has no special rights) or **full** (passwordless sudo, through a file
  `/etc/sudoers.d/<user>` whose command is given on the server's card: the agent administers the whole server). The agent
  sees it in `serveurs_liste`. “Test the connection” checks that `sudo -n` works (full access), or reports that it works
  although the access is said to be limited.

> [!WARNING]
> With full access in automatic mode, only give the Servers pack to agents that read neither the web nor your email: a
> malicious text could steer them.

## Settings

The Settings page has five groups, each with its own address (`#/settings/appearance`, `ava`, `notifications`, `data`,
`security`): a notification about a failed backup opens the right one directly. The theme, the palette and the voice apply
to the device where you choose them, and the rest to all of Ava. The “System” theme follows the device, even if it changes
while Ava is open. A failed or late backup unfolds by itself, with the remedy when Google cut off access.

**The language** (Ava group): English or French, for all of Ava. The change is immediate: the interface, errors,
notifications, what the models read, and the agents included that you have not edited. What is already written stays in its
language. The rules, and how to add a language, are in [languages.md](languages.md).

**New versions** (Models and data group): once a day, Ava asks GitHub for the number of the latest release
(`src/core/updates.ts`). A newer one is announced on Today, next to the version number, and to Ava herself, who can answer
“are you up to date?”. Hiding the notice applies to that version only. The request says nothing about your installation,
and Ava never updates by herself. The switch stops both the question and the notice.

The Settings tab of an agent has the same layout, in five groups (`#/agents/<agent>/settings/work`, `model`,
`security`, `reports`, `profile`). The model, the thinking effort and the protection are changed directly on their line,
without a Save button. The rest unfolds.

## On your phone

Ava is an installable app (PWA). In **Settings → Notifications**, “Add a phone” shows a code to scan, and the
“On this device” switch subscribes the device to notifications, topic by topic:

- **Message of the day**: what is new and what is waiting for you, [once a day](#the-message-of-the-day).
- **Actions to approve**: a single notification, updated (“3 actions are waiting for your decision”). Touching it opens
  “Approvals”.
- **Ava's answers**, only when you are not in the conversation (the Chat page reports that it is on screen; an answer that
  arrives in front of you is not notified).
- **Errors from scheduled agents** (schedule or new content), since no one was there to see them, and the connections to
  restore. Some have a button (Reconnect, See what happened) on the phones that show them; touching the notification leads
  to the same place.
- **Messages from agents**: the `notifier` tool (Notifications pack, to turn on for an agent) lets it notify you itself. The
  reports of [phone calls](#calls-and-sms) arrive there too.
- **[Reminders](#reminders)**, at the time you chose.

The **Notifications** page keeps the last 200 sent, even when no device is subscribed to the topic or the phone does not
display them. The menu counts those you have not seen yet. On a phone, look at the bell in the thin bar at the top (in the
Chat, in the conversation bar). Each one says what Ava knows about its delivery: sent (the push service accepted it; Ava
cannot see whether the phone displayed it), failed, or no device subscribed. The test notification of a device is not
listed there.

**Quiet hours** (Settings, off at first): between the two times you choose, only decisions to make, your reminders and
messages an agent marks as urgent (`notifier`, `urgent` parameter) are sent. The rest is kept, then sent as a single
notification at the end, or with the message of the day if it is about to arrive.
**Group repeats** (on at first): the same error or the same agent message that comes back within 6 hours is not sent again,
and the Notifications page counts how many times it came back. That page can be filtered by topic.

**When it opens**, the installed app shows Ava's logo with a light running along its strokes until she is ready. The phone
first shows a still one, made from the manifest, that no app can animate: this screen takes over at the same place. It stays
for one full pass of the light (0.8 seconds), even when Ava is ready sooner. Not in a browser tab, and without movement if
the phone asks for less of it (`web/index.html`, `web/src/splash.ts`).

**On the home screen**, the icon shows the number of pending decisions, if the phone allows it. A long press on it offers
shortcuts: [Talk to Ava](#voice-conversation), Today, Approvals, Chat.

**Sharing to Ava**: once the app is installed on Android, Ava is in the “Share” list of the other apps: a page, some
text, photos, PDFs, text files. What you share waits in the message box of a new conversation, with three usual requests
(sum it up, keep it in the notebook, remind me tomorrow). Nothing is sent until you press Send. Until then, it stays on
the phone: the service worker keeps it for the Chat, which takes it once (`share_target` in the manifest,
`web/public/sw.js`, `web/src/share.ts`). Someone else may have written what you share: the conversation counts as having
read outside content for the [protection](#safeguards-of-a-run). Safari on iPhone does not support it.

**How it works**: Web Push, the browser standard. The phone subscribes to the push service of its browser (Google for
Chrome). Ava sends each notification there, encrypted end to end with the keys of the subscription and signed with her
VAPID key pair (created at first use, stored in the vault). Google passes it on without being able to read it. Only the
server's outgoing HTTPS is needed. The service worker (`web/public/sw.js`) displays the notification and opens the right
page. The triggers are in `src/core/notifications.ts`: they listen to the log of runs rather than being scattered through
the code.

## Signing in and the vault

- **Everything is protected by default**: every route requires a session, except the sign-in page, the files of the
  interface and its manifest, `/healthz`, the public page `/privacy`, `POST /share` (which reads nothing and opens the
  Chat, see [Sharing to Ava](#on-your-phone)) and `POST /hooks/<agent>` (which has its API key). A route added later is
  protected automatically, and a test checks this route by route (`src/api-auth.ts`, `test/login.test.ts`).
- **The password**: at least 12 characters. Ava only keeps its scrypt hash. A session lasts 30 days and is extended at each
  visit.
- **The cookie** is `HttpOnly`, `SameSite=Lax`, and `Secure` when `HIVE_URL` uses https. Requests that change something must
  come from `HIVE_URL` (they are refused from another site's page).
- **Attempts are limited by address**: after 5 errors in 15 minutes, there is a 5 s wait, which then doubles with each
  error (15 minutes at most). No one is ever locked out because of someone else. Ava uses the address added by the reverse
  proxy in front of her (Traefik).
- **The vault**: secrets (the API keys of the models, MCP server tokens, Google credentials, SSH keys, SMTP passwords,
  ElevenLabs and Twilio keys) are encrypted with AES-256-GCM in the database. The API and the interface only return their names, and Claude never sees them.
  The encryption key comes from `HIVE_VAULT_KEY`, or from `data/vault.key`, created with the first secret.

## Logs and long conversations

- **How long logs are kept** (Settings → Models and data → Log detail): at first, everything is kept. If you set a period,
  Ava deletes the technical detail of older runs (requests, answers, tool calls and results) every night at 4:30, for good.
  The run, its report, its cost and the steps of its history remain. What was said in a call and the text of an SMS go
  too. A run with an action still waiting for your approval keeps everything (`src/core/retention.ts`), and each
  [correction](#corrections-that-stay) keeps its own copy of what its run had read, until you remove it. The database file does not shrink: the space is reused.
- **Long conversations**: each message sends the history to the model again. Beyond 120,000 characters, old tool results are
  shortened in what is sent, except those of the last three exchanges. Your messages and the answers stay whole, and the
  chat always displays everything (`src/core/history.ts`).

## Claude or OpenAI

In Settings → Models and data, there is one key per provider, and the **general model**, which all agents follow. An agent
can have its own (its Settings → Model). Ava refuses a model whose provider has no key. As long as nothing is chosen, it is
Opus, or GPT-6.2 Sol if the only key is OpenAI's (`src/core/providers.ts`).

- **A single format**: the harnesses, the history and the log use the format of the Claude API. For OpenAI (Responses API),
  `src/core/openai-translation.ts` translates the request and the response. The log shows the request before its translation.
- **Switching in the middle of a conversation**: the text, the tool calls and the attachments follow. Thinking and web
  search results can only be read by the provider that produced them, so they are left out. A file attached before Ava kept
  copies has to be attached again for OpenAI.
- **Nothing is kept at OpenAI** between two requests (`store: false`), except attached images and PDFs, deleted with the
  conversation. A text file goes directly into the message.
- **Costs** are estimated at each provider's public prices (`src/core/cost.ts`), including the higher price of long
  requests: beyond 272,000 tokens read for OpenAI, and beyond 100,000 for Haiku (five times the price). An unknown model
  is counted at the price of OpenAI's most expensive one, or of Opus for Claude.
- **A new model**: one line in `src/core/cost.ts`, and it appears in the lists.
- **What only exists with Claude**: the fallback model when a request is refused.

## Models from another server

Settings → Models and data → **Another server** connects models that run on your machine (Ollama, LM Studio, llama.cpp,
vLLM) or at another service (OpenRouter, DeepSeek). The server must speak the format of the Claude API (`/v1/messages`).
Its models then appear in the same lists as the others: general model, model of an agent, lab
(`src/core/model-servers.ts`).

- **The address**: `http` is accepted on your machine and your local network only, and `https` is needed elsewhere. The key,
  if there is one, goes in the vault and is sent to this address only. Your Claude and OpenAI keys never go there.
- **A price for each model**: Ava reads it in the list of the server (OpenRouter gives it), or asks you, and “Nothing” is an
  answer. Without a price, a model is not offered: the monthly cap would no longer stop anything.
- **No web search**: Claude and OpenAI run it themselves, these servers do not. The chat does without, and says so when an
  answer needs it. An agent that searches the web stays on the last Claude or OpenAI model you had chosen, or cannot start
  if there is none. Ava names these agents before you change the general model.
- **Try** gives the model a made-up task with a tool, as long as a real message of the chat, and says whether it managed it
  and in how many seconds. Nothing of yours is in it.
- **How much it reads at once**: Ollama starts with little (often 4,096 tokens) and cuts what is too long without a word,
  the role of the agent first. Ava looks at it after each answer, and refuses an answer given to half a request. Raise the
  context length in the settings of Ollama, to 32,000 if your machine allows it. Ava also sends a shorter history to a
  model that reads little.
- **Files**: text files and images go in the message, if the model sees images. A PDF is refused, with the reason.
- **Checking corrections**: a small model can say that a rule holds when it does not. “Measure how well it checks
  corrections” gives it made-up answers whose verdict is known (`src/core/judge-cases.ts`). Until it gets nine out of ten
  right without missing a mistake, the list of corrections says that its results are not reliable.
- **With Docker**, `localhost` is the container: your machine is `host.docker.internal`, which the form fills in. The program
  must accept connections from outside itself (`OLLAMA_HOST=0.0.0.0` for Ollama on Linux). With Kubernetes, the
  NetworkPolicy blocks the local network: see [deploy/README.md](../deploy/README.md#models-on-your-local-network).

## Writing a harness

The heart of a harness, simplified (the complete standard one also handles thinking, refusals and pauses):

```ts
export default defineHarness({
  name: 'Model',
  description: 'The standard loop…',
  tools: [...notebookTools],
  defaults: { effort: 'medium', task: 'Do your usual work.' },

  async run(ctx) {
    const system = `${ctx.instructions()}\n\n${ctx.notes.forPrompt()}`;
    const messages: BetaMessageParam[] = [{ role: 'user', content: ctx.task }];

    for (let turn = 1; turn <= 15; turn++) {
      const response = await ctx.claude({ model: ctx.settings.model, max_tokens: 16000, system, messages, tools: ctx.toolDefinitions() });
      messages.push({ role: 'assistant', content: response.content });
      if (response.stop_reason !== 'tool_use') return textOf(response);
      messages.push({ role: 'user', content: await ctx.runTools(response.content) });
    }
    throw new Error('Too many turns.');
  },
});
```

What the platform provides to the harness:

| `ctx.…` | Role |
|---|---|
| `claude(params)` | calls the model, in the format of the Claude API (translated for OpenAI), with the request and the response recorded in the log |
| `toolDefinitions()` | the agent's tools, in the API's format |
| `conversation` | in the chat: the history of the conversation, and `save()` to keep it (otherwise `null`) |
| `runTools(content)` | runs the model's tool calls, according to their access level |
| `notes` | the notebook: the notes the agent reads (for all agents, or meant for it) |
| `state` | small values kept from one run to the next (such as the last email processed) |
| `task`, `settings` | the task requested, and the model and effort chosen in the interface |
| `log()`, `signal` | a note in the log, and cancellation with the “Stop” button |

> [!TIP]
> For a custom loop, `npm run new-harness -- spending "Spending"` copies the standard one into `harnesses/spending/`,
> which you adapt freely. Then choose it when you create the agent on the site. A new harness is code: it reaches
> production through a deployment.

## Debugging a harness

- **In the interface**: the log of a run is divided into turns. Each one shows the exact request (system prompt, history,
  tools), the response with the summary of the thinking, the tools called and their results. The lab replays the request
  with the recorded observations.
- **In the terminal**: `npm run agent -- carnet "What do you know about me?"` displays the log live (`--detail` to see
  everything, `--simulation` to write nothing).
- **Step by step**: `npm run agent:debug -- carnet "…"` waits for a debugger on port 9229 (WebStorm: Run → Attach to
  Node.js/Chrome). Node 24 runs TypeScript directly: breakpoints go in the `.ts` files.
- **Editing from the interface**: Instructions tab → Advanced → Edit. The role (`instructions.md`) can be edited
  everywhere, because it is data. The harness code can only be edited on your machine (`npm run dev`): in production, it
  comes from the repository.
