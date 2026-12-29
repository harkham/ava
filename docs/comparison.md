# Ava and the other tools

Ava is made for agents that work while you are not watching: you can check their work, correct it, and understand what
they did. Other tools do other things better. This page says which, with the sources.

**Everything about the other tools was read in their official documentation on 29 December 2026.** They change quickly.
“Not found” means that we did not find it in the pages listed below, not that it does not exist. If something is wrong or
out of date, [open an issue](https://github.com/harkham/ava/issues).

- [At a glance](#at-a-glance)
- [ChatGPT Dots](#chatgpt-dots)
- [OpenClaw](#openclaw)
- [Hermes Agent](#hermes-agent)
- [n8n](#n8n)
- [What Ava does not do](#what-ava-does-not-do)

## At a glance

| | Ava | ChatGPT Dots | OpenClaw | Hermes Agent | n8n |
|---|---|---|---|---|---|
| **Runs** | on your machine | at OpenAI | on your machine | on your machine | on your machine or in its cloud |
| **Models** | Claude, OpenAI, local models and other providers, one per agent | OpenAI | many providers, local models | many providers, local models | many providers, local models |
| **Trying a correction on past work** | yes, before and after, then you accept | not found | not found: changes apply, you can undo them | not found: changes apply, or wait for your approval | yes, on a set of examples you prepare |
| **Checking it again later** | when the instructions or the model change | not found | not found | not found | when you run the evaluation |
| **Reading and correcting its memory** | a notebook, note by note | you ask the dot; no single memory can be viewed, changed or deleted | text files | text files | depends on the workflow |
| **Choosing who knows what** | for each note | not found | one memory per agent | one memory per agent | depends on the workflow |
| **An approval nobody answers** | waits, without a limit | not found | expires after 30 minutes, then refused | 5 minutes in a conversation, refused at once in a scheduled task | waits; no limit found |
| **Limiting spending** | an amount per agent and per month | included in the plan, with usage limits | tokens, for a scheduled task in its own session | not found | an amount per month and per session, in preview |
| **Talking to it** | its web app, on a computer and a phone, voice, calls it makes | ChatGPT | dozens of messaging services, apps | dozens of messaging services, a terminal | its web app, messaging services |

Durations and amounts are the default settings.

## ChatGPT Dots

**Choose it if** you want nothing to install, a fixed price, and an agent with its own computer and browser in the cloud.

- **Memory**: “You currently cannot view, delete, or directly modify individual dot memories.” You can ask a dot what it
  remembers, and ask it not to use something. To delete its own memories, you delete the dot. In Ava, the memory is
  [a notebook](how-it-works.md#the-notebook) that you read, correct, and share out note by note.
- **Correcting it**: you tell it, or you change its instructions. We did not find a trial of the change on past work.
- **Price**: included in ChatGPT Plus, Pro and Business, with usage limits. Ava is free, and you pay the model provider
  for what your agents use.

Sources: [Dots in ChatGPT](https://help.openai.com/en/articles/20001530),
[privacy, security and safety of dots](https://help.openai.com/en/articles/20001529),
[the announcement](https://openai.com/index/introducing-dots/).

## OpenClaw

**Choose it if** you want to talk to your agent from WhatsApp, Signal, Discord and many others.

- **Approvals**: “Approvals expire after 30 minutes by default.” When nobody answers, `askFallback` decides, and it is
  `deny` by default. Both can be changed. In Ava, a request stays until you decide, and what runs is exactly what you read.
- **Learning**: it turns corrections into skills by itself. “Changes apply immediately, and you can undo them.” The
  `propose` mode keeps them as drafts for you to review. We did not find a comparison of the answers before and after.
- **Untrusted content**: the documentation advises a separate reader agent, fewer tools, and a sandbox, which is off by
  default. In Ava, once a protected agent has read something from outside,
  [its changes wait for your approval](how-it-works.md#safeguards-of-a-run). This is on for Ava, for the agents of the
  library and for those created from the chat; you turn it on for the others.
- **Memory**: Markdown files in the workspace of each agent, which you can read and change. It also searches by meaning,
  which Ava does not.

Sources: [command approvals](https://docs.openclaw.ai/tools/exec-approvals),
[self-learning](https://docs.openclaw.ai/tools/self-learning),
[prompt injection](https://docs.openclaw.ai/gateway/security/prompt-injection),
[memory](https://docs.openclaw.ai/concepts/memory), [scheduled tasks](https://docs.openclaw.ai/automation/cron-jobs/how-it-works),
[channels](https://docs.openclaw.ai/channels), [local models](https://docs.openclaw.ai/gateway/local-models).

## Hermes Agent

**Choose it if** you live in a terminal, or want dozens of model providers or your own.

- **Approvals**: a risky command waits 300 seconds by default, then it is refused, and “an expired prompt cannot be
  reopened”: you ask again. In a scheduled task, it is refused at once by default (`cron_mode: deny`).
- **Learning**: by default, the agent writes its memory and its skills freely, and tells you afterwards. With
  `write_approval`, you approve each change after seeing what differs. In Ava, an agent may add a note, marked with its
  name; its instructions never change without you.
- **Memory**: two files per agent, 2,200 and 1,375 characters, read at the start of a session. It also searches past
  sessions, and plugins add larger memories. In Ava, up to 20,000 characters of pinned notes are read in full at each run,
  and the others by their title.

Sources: [security](https://hermesagent.com/docs/user-guide/security),
[memory](https://hermesagent.com/docs/user-guide/features/memory),
[skills](https://hermesagent.com/docs/user-guide/features/skills),
[providers](https://hermesagent.com/docs/integrations/providers),
[messaging](https://hermesagent.com/docs/user-guide/messaging).

## n8n

**Choose it if** you connect many applications with fixed steps, or work as a team. It has far more integrations than Ava.

- **The work**: you build a workflow, by hand or from a description, and it can include AI agents. In Ava, you write what
  you expect, and the agent finds its steps.
- **Testing a change**: you gather examples in a table, then run the evaluation. In Ava, the example is
  [the report you were not happy with](how-it-works.md#when-an-agent-improves), and another one that must not get worse.
- **Spending**: its agents have a monthly budget and a cap per session, in preview since version 3.7.0: “Avoid relying on
  them in production.”

Sources: [guardrails and approvals](https://docs.n8n.io/build/build-and-manage-agents/guardrails-and-approvals),
[evaluations](https://docs.n8n.io/build/integrate-ai/test-and-improve-ai-workflows/run-quick-evaluations),
[local models](https://docs.n8n.io/integrations/builtin/cluster-nodes/sub-nodes/n8n-nodes-langchain.lmchatollama),
[integrations](https://n8n.io/integrations), [pricing](https://n8n.io/pricing).

## What Ava does not do

- Search the web with a model on your own machine or from a provider other than Claude and OpenAI.
- Answer on WhatsApp, Signal, Discord or another messaging service. You talk to her in her app.
- Browse a website as you would, with clicks and forms. She searches the web and reads pages.
- Serve several people: there is one password, and no accounts.
- Promise that a mistake never comes back. She checks your corrections again when the agent changes, and tells you.
