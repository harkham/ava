// The made-up data of the README screenshots (npm run screenshots, scripts/screenshots.ts): agents, notes, past runs, a
// conversation with an email waiting for approval, an agent waiting for an answer. Everything is made up: the
// names, the addresses (example.org) and the amounts. Imported by screenshots.ts once the environment is set (throwaway
// DATA_DIR, fake Claude): the modules in src/ read their configuration on import.
//
// The README images are in English. The website has its images in both languages: what they show is written twice here,
// side by side, in say(). The language is the one Ava speaks when this file runs.
import fs from 'node:fs';
import http from 'node:http';
import { API_KEY_SECRET } from '../src/core/anthropic.ts';
import { createConversation } from '../src/core/conversations.ts';
import { db } from '../src/core/db.ts';
import { improve } from '../src/core/improvements.ts';
import { language } from '../src/core/language.ts';
import { createMailAccount } from '../src/core/mail.ts';
import { addFeedback, createNote, type NoteInput } from '../src/core/notes.ts';
import { agentFilePath, createAgent, getReadyAgent } from '../src/core/registry.ts';
import { startRun, type ClaudeCall } from '../src/core/runner.ts';
import { setOpinion } from '../src/core/runs.ts';
import { refreshSchedules } from '../src/core/scheduler.ts';
import { getSettings, saveSettings } from '../src/core/settings.ts';
import { getAgentToolSettings, setAgentToolSettings } from '../src/core/toolsources.ts';
import type { AgentSettings, BetaMessage, ToolAccess } from '../src/core/types.ts';
import { setSecret } from '../src/core/vault.ts';

type Block = Record<string, unknown>;

/** A made-up text, in English and in French. */
export const say = (en: string, fr: string): string => (language() === 'fr' ? fr : en);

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
        ? message([textBlock(say('Going out in November: €212 for €150 planned, including €96 for the dinner on 21 November.', 'Sorties en novembre : 212 € pour 150 € prévus, dont 96 € pour le dîner du 21 novembre.'))], 'end_turn')
        : result
          ? message([textBlock(say('You spent 212 euros going out in November, 62 more than planned, mostly because of the dinner on the 21st.', 'Tu as dépensé 212 euros en sorties en novembre, 62 de plus que prévu, surtout à cause du dîner du 21.'))], 'end_turn')
          : message([toolUse('agent_spending', { tache: say('The total spent going out in November, compared with the budget.', 'Le total des sorties de novembre, comparé au budget.') })], 'tool_use');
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
  const role = (instruction: string) => `${instruction}\n\n${say('Answer in English, short and concrete. Amounts in euros.', 'Réponds en français, court et concret. Montants en euros.')}\n`;
  await createAgent({ id: 'news', name: say('News', 'Actualités'), harness: 'modele', description: say('Every Monday, the week’s news on the topics listed in the notebook: five points, with their sources.', 'Chaque lundi, les actualités de la semaine sur les sujets du carnet : cinq points, avec leurs sources.'), instructions: role(say('You follow the news on the topics listed in the notebook.', 'Tu suis l’actualité des sujets notés dans le carnet.')) });
  await createAgent({ id: 'spending', name: say('Spending', 'Dépenses'), harness: 'modele', description: say('Reviews spending: totals by category, comparison with the budget, unusual expenses.', 'Fait le point sur les dépenses : totaux par catégorie, comparaison au budget, dépenses inhabituelles.'), instructions: role(say('You keep the household accounts.', 'Tu tiens les comptes de la maison.')) });
  await createAgent({ id: 'reports', name: say('Reports', 'Rapports'), harness: 'modele', description: say('Lays out reviews and reports in a one-page PDF.', 'Met en page les bilans et les comptes rendus dans un PDF d’une page.'), instructions: role(say('You lay out clear documents.', 'Tu mets en page des documents clairs.')) });

  const configure = (id: string, settings: Parameters<typeof saveSettings>[1]) => saveSettings(getReadyAgent(id), settings);
  configure('news', { enabled: true, schedule: '0 7 * * 1', ownModel: 'claude-sonnet-5-5', task: say('Gather this week’s news.', 'Rassemble les actualités de la semaine.') });
  configure('spending', { enabled: true, schedule: '0 8 1 * *', ownModel: 'claude-sonnet-5-5', monthlyBudget: 5, task: say('Review last month’s spending.', 'Fais le bilan des dépenses du mois dernier.') });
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
      past.run(agent, say('The daily work.', 'Le travail du jour.'), status, status === 'termine' ? say('Done.', 'Terminé.') : null, cost, at.toISOString(), new Date(at.getTime() + seconds * 1000).toISOString());
    };
    if (day % 7 !== 3) add('news', 0, 0.11 + (day % 5) * 0.035, 70 + day, day === 11 ? 'erreur' : 'termine');
    if (day % 2 === 0) add('spending', 45, 0.06 + (day % 3) * 0.02, 38);
    if (day % 7 === 1) add('carnet', 90, 0.04, 21);
    if (day % 9 === 4) add('reports', 130, 0.19, 55);
  }
  // This morning's reports, for the message of the day.
  for (const [agent, cost, result] of [
    ['spending', 0.07, say('On track: €486 this month for a budget of €700.\nOne unusual expense: €64 at the hardware store on the 22nd.', 'Dans les clous : 486 € ce mois-ci pour un budget de 700 €.\nUne dépense inhabituelle : 64 € au magasin de bricolage le 22.')],
    ['news', 0.18, say('Web accessibility: the new contrast criteria become the reference in March.\nNode.js: a security release came out yesterday, to install this week.', 'Accessibilité du web : les nouveaux critères de contraste deviennent la référence en mars.\nNode.js : une version de sécurité est sortie hier, à installer cette semaine.')],
  ] as const) past.run(agent, say('The daily work.', 'Le travail du jour.'), 'termine', result, cost, daysAgo(170).toISOString(), daysAgo(169).toISOString());
  db().prepare("INSERT INTO favorites (kind, id) VALUES ('agent', 'news'), ('agent', 'spending')").run();

  // ---- The notebook.
  const note = (title: string, content: string, other: Partial<NoteInput> = {}) => createNote({ title, content, author: 'moi', scope: 'global', pinned: true, ...other });
  note(say('Preferences', 'Préférences'), say('Short answers, in English. Amounts in euros, rounded to the euro above €100. Dates like 12 March.', 'Réponses courtes, en français. Montants en euros, arrondis à l’euro au-dessus de 100 €. Dates comme 12 mars.'));
  const topics = note(say('News topics', 'Sujets d’actualité'), say('- Web accessibility\n- Page performance\n- What’s new in Node.js and TypeScript\n\nNo more than five points a week, each with its source.', '- Accessibilité du web\n- Performance des pages\n- Les nouveautés de Node.js et de TypeScript\n\nCinq points par semaine au plus, chacun avec sa source.'), { scope: 'agents', agents: ['news'] });
  const budget = note(say('Monthly budget', 'Budget du mois'), say('| Category | Budget |\n|---|---|\n| Groceries | €400 |\n| Going out | €150 |\n| Transport | €90 |\n| Subscriptions | €60 |', '| Catégorie | Budget |\n|---|---|\n| Courses | 400 € |\n| Sorties | 150 € |\n| Transports | 90 € |\n| Abonnements | 60 € |'), { scope: 'agents', agents: ['spending'] });
  note(say('Report format', 'Format des comptes rendus'), say('Three short parts: the main point in two sentences, the figures, what changes next month. No jargon.', 'Trois parties courtes : l’essentiel en deux phrases, les chiffres, ce qui change le mois prochain. Pas de jargon.'));
  note('Contacts', say('Camille, the association’s treasurer: camille@example.org.', 'Camille, qui tient les comptes de l’association : camille@example.org.'), { pinned: false });
  note(say('Community garden', 'Jardin partagé'), say('Watering on Tuesdays and Fridays in July and August. The neighbor on the 2nd floor has the key to the shed.', 'Arrosage le mardi et le vendredi en juillet et en août. La clé de la cabane est au 2e étage.'), { pinned: false });
  const duplicate = createNote({ title: say('Grocery budget', 'Budget courses'), content: say('Groceries: €400 a month.', 'Courses : 400 € par mois.'), author: 'spending', scope: 'global', pinned: false });
  const outdated = createNote({ title: say('Review on the 5th', 'Bilan le 5'), content: say('Send the monthly review on the 5th.', 'Envoyer le bilan du mois le 5.'), author: 'reports', scope: 'global', pinned: false });

  // ---- Older conversations, for the chat list.
  for (const [title, responseText, days] of [
    [say('Dinner ideas for the week', 'Des idées de dîners pour la semaine'), say('Five quick dinners, with a single shopping list.', 'Cinq dîners rapides, avec une seule liste de courses.'), 6],
    [say('Sum up the minutes of the annual meeting', 'Résume le compte rendu de l’assemblée générale'), say('Three decisions, two actions to follow up.', 'Trois décisions, deux actions à suivre.'), 4],
    [say('Which train to Lyon on Saturday?', 'Quel train pour Lyon samedi ?'), say('The 8:04 arrives at 10:01.', 'Celui de 8 h 04 arrive à 10 h 01.'), 3],
    [say('Follow up on the roofing quote', 'Relancer pour le devis de la toiture'), say('Draft ready, to send on Monday.', 'Brouillon prêt, à envoyer lundi.'), 1],
  ] as Array<[string, string, number]>) {
    const c = createConversation('hive', title);
    const r = await startRun('hive', { trigger: 'chat', task: title, conversationId: c.id, claudeCall: fakeClaude([finished(responseText)]) }).done;
    dateAt(r.id, daysAgo(days * 1440), 9);
    db().prepare('UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?').run(daysAgo(days * 1440).toISOString(), daysAgo(days * 1440).toISOString(), c.id);
  }

  // ---- The October review, made by Spending on November 1 (scheduled). The dates and months are fixed: they go
  // with the texts of the replies.
  {
    const r = await startRun('spending', { trigger: 'planifie', task: say('Review last month’s spending.', 'Fais le bilan des dépenses du mois dernier.'), claudeCall: fakeClaude([finished(say('**October: €702**, within €2 of the budget (€700). Going out is €38 over (two concerts).', '**Octobre : 702 €**, à 2 € du budget (700 €). Les sorties dépassent de 38 € (deux concerts).'))]) }).done;
    dateAt(r.id, new Date('2026-11-01T07:00:02Z'), 41);
  }

  // ---- Monday's news review (scheduled): the notebook, two searches made by the API, then the summary.
  const search = (id: string, query: string, results: Array<[string, string]>): Block[] => [
    { type: 'server_tool_use', id, name: 'web_search', input: { query } },
    { type: 'web_search_tool_result', tool_use_id: id, content: results.map(([title, url]) => ({ type: 'web_search_result', title, url, encrypted_content: 'x', page_age: '3 days' })) },
  ];
  const news = await startRun('news', {
    trigger: 'planifie',
    task: say('Gather this week’s news.', 'Rassemble les actualités de la semaine.'),
    claudeCall: fakeClaude([
      call(say('First, I read the topics to follow.', 'Je lis d’abord les sujets à suivre.'), toolUse('carnet_lire', { id: topics.id })),
      response(
        'end_turn',
        [
          ...search('srvtoolu_a', 'web accessibility news this week', [['The new contrast criteria, explained', 'https://a11y.example/contrast'], ['Screen readers: what changes this winter', 'https://blog.example/screen-readers']]),
          ...search('srvtoolu_b', 'Node.js new release features', [['Node.js: the December release', 'https://nodejs.example/blog/december'], ['TypeScript without a build step, one year on', 'https://dev.example/native-ts']]),
          textBlock(
            say(
              '**News for 30 November: five points**\n\n' +
                '1. **Contrast**: a practical guide to the new criteria, with before and after examples ([a11y.example](https://a11y.example/contrast)).\n' +
                '2. **Screen readers**: two updates change how tables are read ([blog.example](https://blog.example/screen-readers)).\n' +
                '3. **Node.js**: the December release starts faster and makes the test runner stable ([nodejs.example](https://nodejs.example/blog/december)).\n' +
                '4. **TypeScript**: lessons from running TypeScript without a build step ([dev.example](https://dev.example/native-ts)).\n' +
                '5. **Performance**: nothing notable this week.',
              '**Actualités du 30 novembre : cinq points**\n\n' +
                '1. **Contrastes** : un guide pratique des nouveaux critères, avec des exemples avant et après ([a11y.example](https://a11y.example/contrast)).\n' +
                '2. **Lecteurs d’écran** : deux mises à jour changent la lecture des tableaux ([blog.example](https://blog.example/screen-readers)).\n' +
                '3. **Node.js** : la version de décembre démarre plus vite et stabilise l’outil de test ([nodejs.example](https://nodejs.example/blog/december)).\n' +
                '4. **TypeScript** : le bilan d’un an sans étape de compilation ([dev.example](https://dev.example/native-ts)).\n' +
                '5. **Performance** : rien à signaler cette semaine.',
            ),
          ),
        ],
        { server_tool_use: { web_search_requests: 2 }, input_tokens: 18400, output_tokens: 1400 },
      ),
    ]),
  }).done;
  dateAt(news.id, new Date('2026-11-30T06:00:03Z'), 96);

  // ---- The main conversation: Ava hands the review to Spending, then prepares an email, which waits for your
  // approval.
  const review = say(
    '**November: €742** for a budget of €700, so **€42 over**.\n\n' +
    '| Category | Spent | Budget | Difference |\n|---|---|---|---|\n' +
    '| Groceries | €386 | €400 | −€14 |\n| Going out | €212 | €150 | **+€62** |\n| Transport | €84 | €90 | −€6 |\n| Subscriptions | €60 | €60 | €0 |\n\n' +
    'The extra comes from going out: the birthday dinner on 21 November (€96). Without it, the month is within budget.',
    '**Novembre : 742 €** pour un budget de 700 €, soit **42 € de trop**.\n\n' +
    '| Catégorie | Dépensé | Budget | Écart |\n|---|---|---|---|\n' +
    '| Courses | 386 € | 400 € | −14 € |\n| Sorties | 212 € | 150 € | **+62 €** |\n| Transports | 84 € | 90 € | −6 € |\n| Abonnements | 60 € | 60 € | 0 € |\n\n' +
    'Le dépassement vient des sorties : le dîner d’anniversaire du 21 novembre (96 €). Sans lui, le mois tient dans le budget.',
  );
  const conversation = createConversation('hive', say('How did spending go in November?', 'Comment se sont passées les dépenses de novembre ?'));
  const point = await startRun('hive', {
    trigger: 'chat',
    task: say('How did spending go in November, by category?', 'Comment se sont passées les dépenses de novembre, par catégorie ?'),
    conversationId: conversation.id,
    claudeCall: fakeClaude([
      call('', toolUse('agent_spending', { tache: say('Total spending in November by category, compared with the budget, and what explains any difference.', 'Le total des dépenses de novembre par catégorie, comparé au budget, et ce qui explique les écarts.') })),
      call(say('I am checking the budget.', 'Je vérifie le budget.'), toolUse('carnet_lire', { id: budget.id })),
      finished(review.replace(/^\*\*(.+?)\*\*/, '$1')),
      finished(review),
    ]),
  }).done;
  dateAt(point.id, daysAgo(14), 38);
  db().prepare('UPDATE runs SET started_at = ?, ended_at = ? WHERE parent_run_id = ?').run(daysAgo(14).toISOString(), daysAgo(13.6).toISOString(), point.id);
  const csv = say('category,spent,budget\nGroceries,386,400\nGoing out,212,150\nTransport,84,90\nSubscriptions,60,60\n', 'categorie,depense,budget\nCourses,386,400\nSorties,212,150\nTransports,84,90\nAbonnements,60,60\n');
  const sending = await startRun('hive', {
    trigger: 'chat',
    task: say('Send this summary to Camille, with the details as a CSV.', 'Envoie ce bilan à Camille, avec le détail en CSV.'),
    conversationId: conversation.id,
    claudeCall: fakeClaude([
      call(
        '',
        toolUse('mail_envoyer', {
          a: ['camille@example.org'],
          objet: say('November spending', 'Dépenses de novembre'),
          texte: say('Hello Camille,\n\nHere are the figures for November: €742 for a budget of €700. The extra comes from going out (the dinner on 21 November). The details by category are attached.\n\nHave a good day,\nAlex', 'Bonjour Camille,\n\nVoici les chiffres de novembre : 742 € pour un budget de 700 €. Le dépassement vient des sorties (le dîner du 21 novembre). Le détail par catégorie est joint.\n\nBonne journée,\nAlex'),
          pieces_jointes: [{ nom: say('november-spending.csv', 'depenses-novembre.csv'), contenu: csv }],
        }),
      ),
      finished(say('The email is ready, with the details as a CSV. It goes out as soon as you accept it.', 'Le mail est prêt, avec le détail en CSV. Il part dès que tu l’acceptes.')),
    ]),
  }).done;
  dateAt(sending.id, daysAgo(3), 11);
  db().prepare('UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?').run(daysAgo(14).toISOString(), daysAgo(3).toISOString(), conversation.id);

  // ---- Notebook tidies the notebook: two deletions wait for your approval, to decide together.
  {
    const r = await startRun('carnet', {
      trigger: 'planifie',
      task: say('Read through the notebook and suggest some tidying up.', 'Relis le carnet et propose du rangement.'),
      claudeCall: fakeClaude([
        call(
          say('“Grocery budget” repeats the monthly budget, and the review now goes out on the 1st.', '« Budget courses » répète le budget du mois, et le bilan part maintenant le 1er.'),
          toolUse('carnet_supprimer', { id: duplicate.id, raison: say('duplicate of “Monthly budget”, which already covers groceries (€400)', 'doublon de « Budget du mois », qui compte déjà les courses (400 €)') }),
          toolUse('carnet_supprimer', { id: outdated.id, raison: say('outdated, the review goes out on the 1st', 'périmée, le bilan part le 1er') }),
        ),
        finished(say('Two notes to delete, a duplicate and an outdated one: both are waiting for your approval. Everything else is up to date.', 'Deux notes à supprimer, un doublon et une périmée : elles attendent ton accord. Le reste est à jour.')),
      ]),
    }).done;
    dateAt(r.id, new Date('2026-11-29T08:00:02Z'), 23);
  }
  // A remark on the news review, as below its result: the agent proposes a change to its instructions, tried on this run.
  const remark = say('No “nothing notable” point: four points are enough.', 'Pas de point « rien à signaler » : quatre points suffisent.');
  addFeedback({ agentId: 'news', agentName: say('News', 'Actualités'), runId: news.id, what: say('To improve', 'À améliorer'), text: remark });
  setOpinion(news.id, 'a_corriger');
  const improvement = improve({ runId: news.id, comment: remark }, fakeClaude([
    finished(`<explanation>${say('It keeps to the topics that have something new, and leaves the others out without saying so.', 'Il s’en tient aux sujets qui ont du nouveau, et laisse les autres de côté sans le dire.')}</explanation>
<edit>
<old></old>
<new>${say('One point per topic that has something new, with its source. Leave the other topics out, without mentioning them.', 'Un point par sujet qui a du nouveau, avec sa source. Laisse les autres sujets de côté, sans les mentionner.')}</new>
</edit>`),
    finished(news.result!.replace(say('five points', 'cinq points'), say('four points', 'quatre points')).replace(/\n5\. .*/, '')),
  ]));
  await improvement.done;

  // ---- Reports lays out the monthly review, then asks before going further: it really waits for the answer.
  startRun('reports', {
    trigger: 'planifie',
    task: say('Lay out last month’s review in a one-page PDF, then ask me before sending it.', 'Mets le bilan du mois dernier en page dans un PDF, puis demande-moi avant de l’envoyer.'),
    claudeCall: fakeClaude([
      call('', toolUse('pdf_creer', { nom: say('november-review.pdf', 'bilan-novembre.pdf'), titre: say('November review', 'Bilan de novembre'), markdown: `# ${say('November review', 'Bilan de novembre')}\n\n${review}` })),
      call(say('The review fits on one page.', 'Le bilan tient sur une page.'), toolUse('demander', { question: say('The November review is ready: €742 for a budget of €700. Shall I send it to Camille?', 'Le bilan de novembre est prêt : 742 € pour un budget de 700 €. Je l’envoie à Camille ?'), choix: [say('Send', 'Envoyer'), say('Not this month', 'Pas ce mois-ci')] })),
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

/**
 * Corrections of the News agent, written directly to the database: one of each result with its current instructions, one
 * that nothing can check, and what its pending proposal does to the first two. The Notebook agent, which follows the
 * general model, has one that was never checked.
 */
export function fillCorrections(runId: number, improvementId: number): void {
  const agent = getReadyAgent('news');
  const role = fs.readFileSync(agentFilePath(agent, 'instructions.md'), 'utf8');
  const at = new Date().toISOString();
  const { model } = getSettings(agent);
  const add = (remark: string, rule: string | null, problem: string | null = null, agentId = 'news') =>
    Number(
      db()
        .prepare(`INSERT INTO corrections (agent_id, run_id, remark, rule, recorded, wrong_answer, right_answer, status, problem, created_at)
          VALUES (?, ?, ?, ?, '{"messages":[],"max_tokens":1000,"suffix":""}', 'Before.', 'After.', ?, ?, ?)`)
        .run(agentId, runId, remark, rule, problem ? 'manual' : 'active', problem, at).lastInsertRowid,
    );
  const review = (role: string, proposal: number | null) =>
    Number(db().prepare("INSERT INTO correction_reviews (agent_id, improvement_id, role, model, status, updated_at) VALUES ('news', ?, ?, ?, 'done', ?)").run(proposal, role, model, at).lastInsertRowid);
  const check = db().prepare('INSERT INTO correction_checks (review_id, correction_id, verdict, evidence, answer) VALUES (?, ?, ?, ?, ?)');
  const source = add('Always give the source.', 'Every item in the answer comes with its source.');
  const five = add('Too long. Five points are enough.', 'The answer has five points at most.');
  const tone = add('No “good morning”, straight to the point.', 'The answer starts with its first point, without a greeting or an introduction.');
  add('This figure is wrong.', null, 'This remark cannot be checked by reading an answer.');
  add('Two notes at most.', 'The answer proposes to delete two notes at most.', null, 'carnet');
  const now = review(role, null);
  check.run(now, source, 'broken', 'The museum opens until 10 pm on Thursdays.', '1. **Rail**: the night train is back in May ([source](https://example.org/rail)).\n2. The museum opens until 10 pm on Thursdays.');
  check.run(now, five, 'holds', null, 'Four points.');
  check.run(now, tone, 'unstable', 'Good morning! Here is your news.', 'Good morning! Here is your news.');
  const proposed = review('Proposed.', improvementId);
  check.run(proposed, source, 'holds', null, 'Three points, with their sources.');
  check.run(proposed, five, 'broken', '6. Weather', '1. Rail\n2. Museum\n3. Energy\n4. Books\n5. City\n6. Weather');
}
