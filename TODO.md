# To do

What is left to check or to build. The [README](README.md) and [How it works](docs/how-it-works.md) describe what exists.
Automated tests use made-up data, a fake Claude and a fake OpenAI. `npm run test:interface` walks through the interface at
desktop and phone sizes in Chrome. This file is public: notes about your own installation go in `private/`, ignored by git.

## To check with real services

Covered by the automated tests, but not yet, or only partly, tried with the real service.

### Models

- [ ] **The standard harness with Claude**: `npm run agent -- carnet "What do you know about me?"`, then check in the log
      that the API accepts the parameters (`thinking`, `output_config.effort`, the fallback model) and that the second turn
      reads the prompt from the cache. If a parameter is refused, fix `harnesses/modele/harness.ts`.
- [ ] **OpenAI**: an agent with its tools, the streaming chat over several messages, a web search with its sources, an
      attached image and PDF, a PDF read by a tool, then a switch from Claude to OpenAI and back in the same conversation.
      Compare the cost shown with the one in the OpenAI console, especially the web pages opened (Ava only counts searches).
- [ ] **The chat**: a question about the news (search, sources), one for the Notebook agent (task handed over), then a
      second message (history sent again, cache read). A long search that ends with `pause_turn` must finish properly.
- [ ] **Thinking dropped rather than a 400 error** (`harnesses/chat/harness.ts`): the system prompt and the tools change
      from one message to the next, which invalidates previous thinking. Have a note written in the first message, then check
      that the second one goes through.
- [ ] **Attachments**: a phone photo, a PDF and a .csv, then a second message about them, then the deletion of the
      conversation (the files disappear from the Files API).
- [ ] **“Discuss”** on a report, with two questions in a row.
- [ ] **Approvals**: a request from end to end, and one decided from the chat for a task handed over.
- [ ] **Scenarios**: an agent chooses its outcome (`scenario_choisir_suite`), and a step followed by a “for each” gives a
      clean list (`scenario_transmettre_liste`). Look at what a run costs, to set the cap.
- [ ] **`tache_non_faite`**: an agent that really fails calls it.
- [ ] **The lab**: the same task with both providers, and their costs.
- [ ] **Prices** in `src/core/cost.ts`: compare the estimate with the bill.

### Services

- [ ] **Email**: an SMTP account and a Google account, “Send a test”, then an email with an attachment accepted in
      “Approvals”. Also an email of nearly 10 MB (Gmail's upload endpoint).
- [ ] **Reading email and the calendar**: a Google account (Gmail API and Google Calendar API enabled), “Access” with the
      three boxes, “Test reading”, then a search and an email read by an agent; the same with an IMAP server.
- [ ] **Files**: a scenario “Letter (`pdf_creer`) → Mail”. Check the layout of the PDF, that the right file is attached
      without inventing a recipient and that an exact text is not changed.
- [ ] **Google Drive**: `drive_lire` on a Doc and a Sheet, and `drive_creer_document`.
- [ ] **MCP servers**: OAuth with a real service, up to the renewal after expiry. GitHub with a token. Actual Budget.
- [ ] **“Only when there is something new”** with a real MCP server: the check on a schedule, the JSON paths and the stable
      identifiers of the filter.
- [ ] **SSH servers**: a “with your approval” command answered from the phone, and a real task with full access.
- [ ] **GitHub stars** in the sorting of the catalog, with a real `github.token`.
- [ ] **Backups**: restore one from a real server in a separate folder.

### On a phone

- [ ] **Notifications**: “Send a test” with the app installed, the notification of a finished scenario, quiet hours and the
      icon badge.
- [ ] **Voice conversation** in Chrome on Android: the microphone permission, an answer that arrives several seconds after
      the tap, and the screen staying on.
- [ ] Mentions, archives, and resuming the chat stream after sleep.

## Platform

- [ ] Python (`uvx`) and Docker MCP packages of the registry cannot be installed (only npm and remote servers can).
- [ ] Edit an installed MCP server from the interface (today: delete and install again).
- [ ] Duplicate entries of the registry (the same npm package published by several publishers) are marked, not grouped.
- [ ] Many tools turned on make each request bigger: use the API's tool search (`defer_loading`) beyond about twenty.
- [ ] The protection against prompt injection does not go from one step of a scenario to the next: each step follows the
      setting of its own agent.
- [ ] Notifications: “Accept / Decline” buttons in the notification of a pending action (Android allows it). Not done for
      now: accepting with one gesture from the lock screen weakens the approval.
- [ ] Extend the SSE stream of the chat to the log of a run.
- [ ] Chat: a numbered list whose items are separated by paragraphs shows “1.” for each item (each item becomes its own list
      in `web/src/markdown.tsx`).
- [ ] Long chats: old tool results are already shortened. Consider a summary of the history if the texts alone exceed the
      model's context window.
- [ ] Notebook: if it ever holds hundreds of notes, a search by meaning instead of the keyword search of `carnet_chercher`.
- [ ] Turn an agent created on the site into a custom harness with one command (today: `npm run new-harness`, then create
      the agent again with that harness and copy its role).
- [ ] Remove the corrected AppArmor profile from `deploy/` when k3s ships containerd's fix
      ([k3s-io/k3s#15079](https://github.com/k3s-io/k3s/issues/15079)).

## Scenarios

- [ ] **Parameters at launch** (“city: Lyon”, “topic: gardening”), passed to all the steps, to reuse the same scenario.

Later, if the need arises:

- [ ] “For each” in parallel (the same agent would have to be able to run several times at once).
- [ ] A scenario as a step of another one.
- [ ] Two links going back to the same step in parallel: the step starts again, and its first run is paid for and then
      forgotten.
- [ ] In a graph with a loop, moving a step up the list can change which link goes back (and which step starts): point it out
      in the editor.
- [ ] The question of an “Ask” step is sent without an extract of the previous step's result (which can be read on the page of
      the run): add a short one to the notification.
- [ ] Editing the diagram on a phone is awkward (the list works everywhere).

## Agents to build

- [ ] **Spending** with Actual Budget: transactions without a category → category suggested → applied or sent for approval,
      and a rule suggested after several identical corrections. The `actual-mcp` server of the catalog already has the tools.
- [ ] **Sorting email**: an agent that reads the emails (`mail_chercher`, `mail_lire`), with a summary in the morning and the
      invoices set aside. Reading the content of an attachment is still missing.
