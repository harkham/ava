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
- [ ] **`tache_non_faite`**: an agent that really fails calls it.
- [ ] **The lab**: the same task with both providers, and their costs.
- [ ] **A proposed change** with Claude and with OpenAI: a remark on a real report, then the quality of the change, the
      before and after, and the cost shown.
- [ ] **Corrections**: the judge was measured with Claude on made-up answers (`npm run check-judge`). Still to do: with
      OpenAI, and on real remarks, whose verdicts you compare with your own.
- [ ] **Another server**: with a real Ollama whose context length is 32,000, and a model that uses tools: Try, a message in
      the chat, a run of the notebook agent, then the measure on corrections. Then OpenRouter, whose cost shown is compared
      with the one on its site. So far, only the format of the answers was tried, with one small model.
- [ ] **Prices** in `src/core/cost.ts`: compare the estimate with the bill.

### Services

- [ ] **Email**: an SMTP account and a Google account, “Send a test”, then an email with an attachment accepted in
      “Approvals”. Also an email of nearly 10 MB (Gmail's upload endpoint).
- [ ] **Reading email and the calendar**: a Google account (Gmail API and Google Calendar API enabled), “Access” with the
      three boxes, “Test reading”, then a search and an email read by an agent; the same with an IMAP server.
- [ ] **Changing the calendar**: “Allow changes” at Google, an event added, one moved, a whole day, one occurrence of a
      repeated event, one with a guest (Google writes to them), and one organized by someone else (refused).
- [ ] **Calls**: “Call me”, its report and calling the number back work. Left: a call asked by an agent and accepted in
      “Approvals”, an answering machine, a phone that nobody picks up, and the cost of the line, which Twilio gives late.
- [ ] **An ElevenLabs voice in the chat**: reading works with a default voice (0.3 s for “I'm listening”, about 0.7 s for a
      sentence). Left: a voice of the library with a paid plan, the same times with Google, and the estimate in Settings
      compared with the invoice.
- [ ] **SMS**: “Send me an SMS” under a name arrives. Left: “Delivered” and its cost, once Twilio gives them.
- [ ] **Files**: an agent that writes a letter (`pdf_creer`), then sends it by email. Check the layout of the PDF, that the
      right file is attached without inventing a recipient and that an exact text is not changed.
- [ ] **Google Drive**: `drive_lire` on a Doc and a Sheet, and `drive_creer_document`.
- [ ] **MCP servers**: OAuth with a real service, up to the renewal after expiry. GitHub with a token. Actual Budget.
- [ ] **“Only when there is something new”** with a real MCP server: the check on a schedule, the JSON paths and the stable
      identifiers of the filter.
- [ ] **SSH servers**: a “with your approval” command answered from the phone, and a real task with full access.
- [ ] **GitHub stars** in the sorting of the catalog, with a real `github.token`.
- [ ] **Backups**: restore one from a real server in a separate folder.
- [ ] **A connection that is cut** (Drive access removed at Google, an MCP server stopped): the single notification and its
      Reconnect button on Android, then the missed work done once after reconnecting.

### Installing

- [ ] **The first steps**, by someone who has never seen Ava, without help: note where they stop.
- [ ] **The phone** in the first steps, with a real Android phone and a real iPhone: the code, the installation, the
      permission, the test, and the phone that appears on the computer's page.
- [ ] **Tailscale**: `tailscale serve --bg 3000` with Docker, then notifications on the phone.

### On a phone

- [ ] **Notifications**: “Send a test” with the app installed, the error of a scheduled agent, quiet hours and the icon badge.
- [ ] **The message of the day**: it arrives at the chosen time after quiet hours, once, with what was held during the night,
      and touching it opens the page. Decide and answer Ava from there.
- [ ] **Without touching the screen**, in the app installed on Android: the “Talk to Ava” shortcut, “Listen on opening” with
      the app closed then in the background, and “open Ava” said to the phone's assistant. Check that the microphone and the
      voice start without a tap.
- [ ] **Reminders**: one set by voice, one during quiet hours, “In 10 minutes” from the notification, one with an SMS
      and one with a call.
- [ ] **Sharing to Ava** from Chrome, the gallery and a PDF reader, with the app closed, then open on a conversation.
      Check how long Chrome takes to show Ava in the list after an update.
- [ ] **Voice conversation** in Chrome on Android: the microphone permission, an answer that arrives several seconds after
      the tap, and the screen staying on.
- [ ] Mentions, archives, and resuming the chat stream after sleep.

## Platform

- [ ] **Corrections, continued**: as an option, judge the real reports too (one more call per run), to notice a mistake that
      comes back on new data while nothing changed.
- [ ] Easier to connect for someone without a Google Cloud project: Gmail with an app password (the server names already
      filled in), and a calendar through its secret iCal address, read only.
- [ ] A backup that does not need Google Drive (a local folder, or a file to download).
- [ ] Choose the time zone in Settings (today: `FUSEAU`, then a restart).
- [ ] Python (`uvx`) and Docker MCP packages of the registry cannot be installed (only npm and remote servers can).
- [ ] Edit an installed MCP server from the interface (today: delete and install again).
- [ ] Duplicate entries of the registry (the same npm package published by several publishers) are marked, not grouped.
- [ ] Many tools turned on make each request bigger: use the API's tool search (`defer_loading`) beyond about twenty.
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
- [ ] Steps in a row are written in the role of one agent. If that is not enough one day: let an agent hand tasks to the
      agents you choose (today, only Ava can, in the chat), and let a run wait for your decision on an action.
- [ ] Remove the corrected AppArmor profile from `deploy/`: k3s ships containerd's fix since v1.37.4 and v1.36.8. First
      update k3s on the servers that use it, and check that signals work without it.

## Agents to build

- [ ] **Spending** with Actual Budget: transactions without a category → category suggested → applied or sent for approval,
      and a rule suggested after several identical corrections. The `actual-mcp` server of the catalog already has the tools.
- [ ] **Sorting email**: an agent that reads the emails (`mail_chercher`, `mail_lire`), with a summary in the morning and the
      invoices set aside. Reading the content of an attachment is still missing.
