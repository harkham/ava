// The made-up data of the README screenshots (npm run screenshots, scripts/screenshots.ts): agents, notes, past runs, a
// conversation with an email waiting for approval, an agent waiting for an answer. Everything is made up: the
// names, the addresses (example.org) and the amounts. Imported by screenshots.ts once the environment is set (throwaway
// DATA_DIR, fake Claude): the modules in src/ read their configuration on import.
import http from 'node:http';
import { API_KEY_SECRET } from '../src/core/anthropic.ts';
import { createConversation } from '../src/core/conversations.ts';
import { db } from '../src/core/db.ts';
import { improve } from '../src/core/improvements.ts';
import { createMailAccount } from '../src/core/mail.ts';
import { addFeedback, createNote, type NoteInput } from '../src/core/notes.ts';
import { createAgent, getReadyAgent } from '../src/core/registry.ts';
import { startRun, type ClaudeCall } from '../src/core/runner.ts';
import { setOpinion } from '../src/core/runs.ts';
import { refreshSchedules } from '../src/core/scheduler.ts';
import { saveSettings } from '../src/core/settings.ts';
import { getAgentToolSettings, setAgentToolSettings } from '../src/core/toolsources.ts';
import type { AgentSettings, BetaMessage, ToolAccess } from '../src/core/types.ts';
import { setSecret } from '../src/core/vault.ts';

type Block = Record<string, unknown>;

// ---- Claude's replies, written in advance.
let numero = 0;
function response(stop: string, content: Block[], usage: Block = {}): BetaMessage {
  return {
    id: `msg_capture_${++numero}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason: stop,
    stop_details: null,
    usage: { input_tokens: 5200, output_tokens: 900, cache_read_input_tokens: 4100, cache_creation_input_tokens: 0, ...usage },
  } as unknown as BetaMessage;
}
const textBlock = (text: string): Block => ({ type: 'text', text });
const toolUse = (name: string, input: Block): Block => ({ type: 'tool_use', id: `toolu_capture_${++numero}`, name, input });
const finished = (text: string, usage?: Block) => response('end_turn', [textBlock(text)], usage);
const call = (before: string, ...blocks: Block[]) => response('tool_use', [...(before ? [textBlock(before)] : []), ...blocks]);

/** A fake Claude for a run started here: the replies in order (the agent, then the ones it hands a task to). */
function fakeClaude(responses: BetaMessage[]): ClaudeCall {
  return async () => {
    const next = responses.shift();
    if (!next) throw new Error('The fake Claude has no more answers planned');
    return next;
  };
}

/**
 * The fake API server, for what the interface starts itself (the voice conversation): plugged in through
 * ANTHROPIC_BASE_URL. It replies according to the request, without state, so as many times as the screenshot is
 * retaken: Ava hands the question to Spending, Spending replies, then Ava replies in one sentence. Each reply takes a
 * little while, so that the interface shows it is thinking (screenshots.ts sets its waiting times from this).
 */
export const FAKE_SERVER_DELAY = 1200;
/** The question of the README animation (scripts/demo.ts): Spending answers, then Ava prepares an email. */
export const DEMO_QUESTION = 'How much did I spend going out in November? Send the figures to Camille.';
const DEMO_FIGURES = 'Going out in November: €212 for a budget of €150, so €62 over. The birthday dinner on the 21st explains it (€96).';
export function fakeClaudeServer(port: number): Promise<void> {
  const message = (content: Block[], stop: string) => ({
    id: `msg_capture_${++numero}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 4800, output_tokens: 60, cache_read_input_tokens: 3900, cache_creation_input_tokens: 0 },
  });
  // The chat reads its replies as a stream: the API's SSE events, block by block.
  const streamed = (m: ReturnType<typeof message>) => {
    const events: Block[] = [{ type: 'message_start', message: { ...m, content: [], stop_reason: null } }];
    m.content.forEach((block, index) => {
      if (block.type === 'text') {
        events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
        events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } });
      } else {
        events.push({ type: 'content_block_start', index, content_block: { ...block, input: {} } });
        events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
      }
      events.push({ type: 'content_block_stop', index });
    });
    events.push({ type: 'message_delta', delta: { stop_reason: m.stop_reason, stop_sequence: null }, usage: { output_tokens: 60 } }, { type: 'message_stop' });
    return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  };
  /** The replies of the animation: ask Spending, prepare the email, then say so. */
  const demo = (last: Block[]) => {
    const done = JSON.stringify(last);
    if (!last.some((b) => b.type === 'tool_result')) return message([toolUse('agent_spending', { tache: 'The total spent going out in November, compared with the budget.' })], 'tool_use');
    return done.includes('€212')
      ? message(
          [
            toolUse('mail_envoyer', {
              a: ['camille@example.org'],
              objet: 'Going out in November',
              texte: `Hello Camille,\n\n${DEMO_FIGURES}\n\nHave a good day,\nAlex`,
            }),
          ],
          'tool_use',
        )
      : message([textBlock(`You spent **€212** going out in November, €62 over budget. The birthday dinner on the 21st explains it.\n\nThe email to Camille is ready: it goes out as soon as you accept it.`)], 'end_turn');
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (piece) => (body += piece));
    req.on('end', () => {
      const request = JSON.parse(body || '{}') as { stream?: boolean; messages?: Array<{ content: unknown }>; tools?: Array<{ name: string }> };
      const last = request.messages?.at(-1)?.content;
      const result = Array.isArray(last) && last.some((b: Block) => b.type === 'tool_result');
      const hive = (request.tools ?? []).some((t) => t.name === 'agent_spending');
      const animation = hive && JSON.stringify(request.messages).includes(DEMO_QUESTION);
      const m = animation
        ? demo(Array.isArray(last) ? (last as Block[]) : [])
        : !hive
        ? message([textBlock('Going out in November: €212 for €150 planned, including €96 for the dinner on 21 November.')], 'end_turn')
        : result
          ? message([textBlock('You spent 212 euros going out in November, 62 more than planned, mostly because of the dinner on the 21st.')], 'end_turn')
          : message([toolUse('agent_spending', { tache: 'The total spent going out in November, compared with the budget.' })], 'tool_use');
      setTimeout(() => {
        res.writeHead(200, { 'content-type': request.stream ? 'text/event-stream' : 'application/json', 'request-id': 'req_capture' });
        res.end(request.stream ? streamed(m) : JSON.stringify(m));
      }, FAKE_SERVER_DELAY);
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
}

/** Only for the walkthrough of the interface: a reminder already sent, and a change to an agent that waits for you. */
export async function fillForWalkthrough(): Promise<void> {
  db().prepare("INSERT INTO reminders (text, due_at, channel, created_at, notified_at, done_at) VALUES ('Call the library back', ?, 'notification', ?, ?, ?)").run(...[30, 90, 30, 30].map((ago) => daysAgo(ago).toISOString()));
  setAgentToolSettings('hive', [...getAgentToolSettings('hive').map((t) => ({ key: t.tool_key, access: t.access })), { key: 'pack:creation:update_agent', access: 'validation' }]);
  const change = {
    id: 'news',
    schedule: '0 7 * * 1-5',
    monthly_cap: 4,
    add_tools: ['pack:notifications:demander'],
    instruction_edits: [{ old: 'Answer in English, short and concrete.', new: 'Answer in English: five points at most, each with its source.\nWrite “nothing new” when nothing happened.' }],
  };
  await startRun('hive', { trigger: 'manuel', task: 'News every weekday morning, five points at most.', claudeCall: fakeClaude([call('', toolUse('update_agent', change)), finished('The change waits for your approval.')]) }).done;
}

/** Moves a run (and its log) into the past: it has just run, with the fake Claude. */
function dateAt(runId: number, start: Date, durationS: number) {
  const end = new Date(start.getTime() + durationS * 1000);
  db().prepare('UPDATE runs SET started_at = ?, ended_at = ? WHERE id = ?').run(start.toISOString(), end.toISOString(), runId);
  const events = db().prepare('SELECT id FROM run_events WHERE run_id = ? ORDER BY id').all(runId) as Array<{ id: number }>;
  events.forEach((e, i) => {
    const at = new Date(start.getTime() + Math.round((durationS * 1000 * i) / Math.max(1, events.length - 1)));
    db().prepare('UPDATE run_events SET at = ? WHERE id = ?').run(at.toISOString(), e.id);
  });
}
const daysAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

/** Fills the throwaway Ava, and returns what is needed to find the pages to photograph. */
export async function fill(): Promise<{ conversation: number; news: number; improvement: number; call: number }> {
  // The API key is a dummy: the fake Claude replies in its place. So is the sending account: no email goes out.
  setSecret(API_KEY_SECRET, 'sk-ant-api03-readme-screenshots-0000000000000000');
  createMailAccount({ label: 'Personal', fromAddress: 'me@example.org', fromName: 'Alex', host: 'smtp.example.org', port: 465, security: 'ssl', username: 'me@example.org', password: 'fake', dailyLimit: 20 });

  // ---- The agents created on the site, in addition to the three included.
  const role = (instruction: string) => `${instruction}\n\nAnswer in English, short and concrete. Amounts in euros.\n`;
  await createAgent({ id: 'news', name: 'News', harness: 'modele', description: 'Every Monday, the week’s news on the topics listed in the notebook: five points, with their sources.', instructions: role('You follow the news on the topics listed in the notebook.') });
  await createAgent({ id: 'spending', name: 'Spending', harness: 'modele', description: 'Reviews spending: totals by category, comparison with the budget, unusual expenses.', instructions: role('You keep the household accounts.') });
  await createAgent({ id: 'reports', name: 'Reports', harness: 'modele', description: 'Lays out reviews and reports in a one-page PDF.', instructions: role('You lay out clear documents.') });

  const configure = (id: string, settings: Parameters<typeof saveSettings>[1]) => saveSettings(getReadyAgent(id), settings);
  configure('news', { enabled: true, schedule: '0 7 * * 1', ownModel: 'claude-sonnet-5-5', task: 'Gather this week’s news.' });
  configure('spending', { enabled: true, schedule: '0 8 1 * *', ownModel: 'claude-sonnet-5-5', monthlyBudget: 5, task: 'Review last month’s spending.' });
  configure('reports', { ownModel: 'claude-haiku-5-5' });
  configure('carnet', { enabled: true, schedule: '0 9 * * 0' });
  refreshSchedules();

  const enable = (agent: string, tools: Array<[string, ToolAccess]>) =>
    setAgentToolSettings(agent, [...getAgentToolSettings(agent).map((t) => ({ key: t.tool_key, access: t.access })), ...tools.map(([key, access]) => ({ key, access }))]);
  enable('news', [['pack:web:web_search', 'lecture'], ['pack:web:web_fetch', 'lecture'], ['pack:carnet:carnet_lire', 'lecture'], ['pack:notifications:notifier', 'ecriture']]);
  enable('spending', [['pack:carnet:carnet_lire', 'lecture'], ['pack:carnet:carnet_chercher', 'lecture']]);
  enable('reports', [['pack:fichiers-travail:pdf_creer', 'lecture'], ['pack:notifications:demander', 'lecture']]);
  enable('hive', [['pack:mail:mail_envoyer', 'validation'], ['pack:mail:mail_comptes', 'lecture']]);
  enable('carnet', [['harnais:carnet_supprimer', 'validation']]);

  // ---- A month of past runs, for the calendar and the spending chart: written directly to the database,
  // before the others (an agent's last run stays a real one, with its log).
  const past = db().prepare(
    `INSERT INTO runs (agent_id, trigger, task, status, result, cost_usd, started_at, ended_at) VALUES (?, 'planifie', ?, ?, ?, ?, ?, ?)`,
  );
  for (let day = 34; day >= 1; day--) {
    const start = new Date();
    start.setDate(start.getDate() - day);
    start.setHours(7, 30, 4, 0);
    const add = (agent: string, minutes: number, cost: number, seconds: number, status = 'termine') => {
      const at = new Date(start.getTime() + minutes * 60_000);
      past.run(agent, 'The daily work.', status, status === 'termine' ? 'Done.' : null, cost, at.toISOString(), new Date(at.getTime() + seconds * 1000).toISOString());
    };
    if (day % 7 !== 3) add('news', 0, 0.11 + (day % 5) * 0.035, 70 + day, day === 11 ? 'erreur' : 'termine');
    if (day % 2 === 0) add('spending', 45, 0.06 + (day % 3) * 0.02, 38);
    if (day % 7 === 1) add('carnet', 90, 0.04, 21);
    if (day % 9 === 4) add('reports', 130, 0.19, 55);
  }
  // This morning's reports, for the message of the day.
  for (const [agent, cost, result] of [
    ['spending', 0.07, 'On track: €486 this month for a budget of €700.\nOne unusual expense: €64 at the hardware store on the 22nd.'],
    ['news', 0.18, 'Web accessibility: the new contrast criteria become the reference in March.\nNode.js: a security release came out yesterday, to install this week.'],
  ] as const) past.run(agent, 'The daily work.', 'termine', result, cost, daysAgo(170).toISOString(), daysAgo(169).toISOString());
  db().prepare("INSERT INTO favorites (kind, id) VALUES ('agent', 'news'), ('agent', 'spending')").run();

  // ---- The notebook.
  const note = (title: string, content: string, other: Partial<NoteInput> = {}) => createNote({ title, content, author: 'moi', scope: 'global', pinned: true, ...other });
  note('Preferences', 'Short answers, in English. Amounts in euros, rounded to the euro above €100. Dates like 12 March.');
  const topics = note('News topics', '- Web accessibility\n- Page performance\n- What’s new in Node.js and TypeScript\n\nNo more than five points a week, each with its source.', { scope: 'agents', agents: ['news'] });
  const budget = note('Monthly budget', '| Category | Budget |\n|---|---|\n| Groceries | €400 |\n| Going out | €150 |\n| Transport | €90 |\n| Subscriptions | €60 |', { scope: 'agents', agents: ['spending'] });
  note('Report format', 'Three short parts: the main point in two sentences, the figures, what changes next month. No jargon.');
  note('Contacts', 'Camille, the association’s treasurer: camille@example.org.', { pinned: false });
  note('Community garden', 'Watering on Tuesdays and Fridays in July and August. The neighbor on the 2nd floor has the key to the shed.', { pinned: false });
  const duplicate = createNote({ title: 'Grocery budget', content: 'Groceries: €400 a month.', author: 'spending', scope: 'global', pinned: false });
  const outdated = createNote({ title: 'Review on the 5th', content: 'Send the monthly review on the 5th.', author: 'reports', scope: 'global', pinned: false });

  // ---- Older conversations, for the chat list.
  for (const [title, responseText, days] of [
    ['Dinner ideas for the week', 'Five quick dinners, with a single shopping list.', 6],
    ['Sum up the minutes of the annual meeting', 'Three decisions, two actions to follow up.', 4],
    ['Which train to Lyon on Saturday?', 'The 8:04 arrives at 10:01.', 3],
    ['Follow up on the roofing quote', 'Draft ready, to send on Monday.', 1],
  ] as Array<[string, string, number]>) {
    const c = createConversation('hive', title);
    const r = await startRun('hive', { trigger: 'chat', task: title, conversationId: c.id, claudeCall: fakeClaude([finished(responseText)]) }).done;
    dateAt(r.id, daysAgo(days * 1440), 9);
    db().prepare('UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?').run(daysAgo(days * 1440).toISOString(), daysAgo(days * 1440).toISOString(), c.id);
  }

  // ---- The October review, made by Spending on November 1 (scheduled). The dates and months are fixed: they go
  // with the texts of the replies.
  {
    const r = await startRun('spending', { trigger: 'planifie', task: 'Review last month’s spending.', claudeCall: fakeClaude([finished('**October: €702**, within €2 of the budget (€700). Going out is €38 over (two concerts).')]) }).done;
    dateAt(r.id, new Date('2026-11-01T07:00:02Z'), 41);
  }

  // ---- Monday's news review (scheduled): the notebook, two searches made by the API, then the summary.
  const search = (id: string, query: string, results: Array<[string, string]>): Block[] => [
    { type: 'server_tool_use', id, name: 'web_search', input: { query } },
    { type: 'web_search_tool_result', tool_use_id: id, content: results.map(([title, url]) => ({ type: 'web_search_result', title, url, encrypted_content: 'x', page_age: '3 days' })) },
  ];
  const news = await startRun('news', {
    trigger: 'planifie',
    task: 'Gather this week’s news.',
    claudeCall: fakeClaude([
      call('First, I read the topics to follow.', toolUse('carnet_lire', { id: topics.id })),
      response(
        'end_turn',
        [
          ...search('srvtoolu_a', 'web accessibility news this week', [['The new contrast criteria, explained', 'https://a11y.example/contrast'], ['Screen readers: what changes this winter', 'https://blog.example/screen-readers']]),
          ...search('srvtoolu_b', 'Node.js new release features', [['Node.js: the December release', 'https://nodejs.example/blog/december'], ['TypeScript without a build step, one year on', 'https://dev.example/native-ts']]),
          textBlock(
            '**News for 30 November: five points**\n\n' +
              '1. **Contrast**: a practical guide to the new criteria, with before and after examples ([a11y.example](https://a11y.example/contrast)).\n' +
              '2. **Screen readers**: two updates change how tables are read ([blog.example](https://blog.example/screen-readers)).\n' +
              '3. **Node.js**: the December release starts faster and makes the test runner stable ([nodejs.example](https://nodejs.example/blog/december)).\n' +
              '4. **TypeScript**: lessons from running TypeScript without a build step ([dev.example](https://dev.example/native-ts)).\n' +
              '5. **Performance**: nothing notable this week.',
          ),
        ],
        { server_tool_use: { web_search_requests: 2 }, input_tokens: 18400, output_tokens: 1400 },
      ),
    ]),
  }).done;
  dateAt(news.id, new Date('2026-11-30T06:00:03Z'), 96);

  // ---- The main conversation: Ava hands the review to Spending, then prepares an email, which waits for your
  // approval.
  const review =
    '**November: €742** for a budget of €700, so **€42 over**.\n\n' +
    '| Category | Spent | Budget | Difference |\n|---|---|---|---|\n' +
    '| Groceries | €386 | €400 | −€14 |\n| Going out | €212 | €150 | **+€62** |\n| Transport | €84 | €90 | −€6 |\n| Subscriptions | €60 | €60 | €0 |\n\n' +
    'The extra comes from going out: the birthday dinner on 21 November (€96). Without it, the month is within budget.';
  const conversation = createConversation('hive', 'How did spending go in November?');
  const point = await startRun('hive', {
    trigger: 'chat',
    task: 'How did spending go in November, by category?',
    conversationId: conversation.id,
    claudeCall: fakeClaude([
      call('', toolUse('agent_spending', { tache: 'Total spending in November by category, compared with the budget, and what explains any difference.' })),
      call('I am checking the budget.', toolUse('carnet_lire', { id: budget.id })),
      finished(review.replace('**November: €742**', 'November: €742')),
      finished(review),
    ]),
  }).done;
  dateAt(point.id, daysAgo(14), 38);
  db().prepare('UPDATE runs SET started_at = ?, ended_at = ? WHERE parent_run_id = ?').run(daysAgo(14).toISOString(), daysAgo(13.6).toISOString(), point.id);
  const csv = 'category,spent,budget\nGroceries,386,400\nGoing out,212,150\nTransport,84,90\nSubscriptions,60,60\n';
  const sending = await startRun('hive', {
    trigger: 'chat',
    task: 'Send this summary to Camille, with the details as a CSV.',
    conversationId: conversation.id,
    claudeCall: fakeClaude([
      call(
        '',
        toolUse('mail_envoyer', {
          a: ['camille@example.org'],
          objet: 'November spending',
          texte: 'Hello Camille,\n\nHere are the figures for November: €742 for a budget of €700. The extra comes from going out (the dinner on 21 November). The details by category are attached.\n\nHave a good day,\nAlex',
          pieces_jointes: [{ nom: 'november-spending.csv', contenu: csv }],
        }),
      ),
      finished('The email is ready, with the details as a CSV. It goes out as soon as you accept it.'),
    ]),
  }).done;
  dateAt(sending.id, daysAgo(3), 11);
  db().prepare('UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?').run(daysAgo(14).toISOString(), daysAgo(3).toISOString(), conversation.id);

  // ---- Notebook tidies the notebook: two deletions wait for your approval, to decide together.
  {
    const r = await startRun('carnet', {
      trigger: 'planifie',
      task: 'Read through the notebook and suggest some tidying up.',
      claudeCall: fakeClaude([
        call(
          '“Grocery budget” repeats the monthly budget, and the review now goes out on the 1st.',
          toolUse('carnet_supprimer', { id: duplicate.id, raison: 'duplicate of “Monthly budget”, which already covers groceries (€400)' }),
          toolUse('carnet_supprimer', { id: outdated.id, raison: 'outdated, the review goes out on the 1st' }),
        ),
        finished('Two notes to delete, a duplicate and an outdated one: both are waiting for your approval. Everything else is up to date.'),
      ]),
    }).done;
    dateAt(r.id, new Date('2026-11-29T08:00:02Z'), 23);
  }
  // A remark on the news review, as below its result: the agent proposes a change to its instructions, tried on this run.
  const remark = 'No “nothing notable” point: four points are enough.';
  addFeedback({ agentId: 'news', agentName: 'News', runId: news.id, what: 'To improve', text: remark });
  setOpinion(news.id, 'a_corriger');
  const improvement = improve({ runId: news.id, comment: remark }, fakeClaude([
    finished(`<explanation>It keeps to the topics that have something new, and leaves the others out without saying so.</explanation>
<edit>
<old></old>
<new>One point per topic that has something new, with its source. Leave the other topics out, without mentioning them.</new>
</edit>`),
    finished(news.result!.replace('five points', 'four points').replace(/\n5\. .*/, '')),
  ]));
  await improvement.done;

  // ---- Reports lays out the monthly review, then asks before going further: it really waits for the answer.
  startRun('reports', {
    trigger: 'planifie',
    task: 'Lay out last month’s review in a one-page PDF, then ask me before sending it.',
    claudeCall: fakeClaude([
      call('', toolUse('pdf_creer', { nom: 'november-review.pdf', titre: 'November review', markdown: `# November review\n\n${review}` })),
      call('The review fits on one page.', toolUse('demander', { question: 'The November review is ready: €742 for a budget of €700. Shall I send it to Camille?', choix: ['Send', 'Not this month'] })),
    ]),
  });

  // ---- A call that is over, written directly to the database: nobody is called. The number is one of those kept for
  // fiction.
  const said = [
    ['ava', 'Hello, I am Ava, Alex’s AI assistant. I would like to book a table for this Friday.', 0],
    ['other', 'Hello! For how many people, and at what time?', 7],
    ['ava', 'Four people, at 8 pm, please.', 11],
    ['other', 'At 8 we are full, I am afraid. I still have a table at 8:30.', 15],
    ['ava', '8:30 is fine. Could it be on the terrace?', 21],
    ['other', 'Yes, no problem. Under what name?', 26],
    ['ava', 'Under the name Alex. So that is Friday at 8:30 pm, four people, on the terrace. Thank you, have a good day!', 30],
  ].map(([who, text, at]) => ({ who, text, at }));
  const phoneCall = db()
    .prepare(
      `INSERT INTO phone_calls (agent_id, number, callee, goal, opening, status, answer, summary, transcript, seconds, voice_cost, line_cost, started_at, ended_at)
       VALUES ('hive', '+33199001234', 'The Blue Olive', ?, 'I would like to book a table for this Friday.', 'done', 'answered', ?, ?, 41, 0.06, 0.02, ?, ?)`,
    )
    .run(
      'Book a table for four this Friday at 8 pm, under the name Alex. Between 7:30 and 9 pm is fine too. On the terrace if possible.',
      'The table is booked: Friday at 8:30 pm, for four people, on the terrace, under the name Alex. 8 pm was full.',
      JSON.stringify(said),
      daysAgo(52).toISOString(),
      daysAgo(51).toISOString(),
    );

  // The notifications created along the way, marked as read: no badge on the bell.
  await new Promise((r) => setTimeout(r, 800));
  db().prepare('UPDATE notifications SET read_at = ? WHERE read_at IS NULL').run(new Date().toISOString());
  return { conversation: conversation.id, news: news.id, improvement: improvement.id, call: Number(phoneCall.lastInsertRowid) };
}
