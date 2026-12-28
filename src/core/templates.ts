// The library: ready-to-use agents. A template turns nothing on by itself: the agent is created with its suggested
// schedule but off.
import { createFromPlan, type AgentPlan } from './agent-setup.ts';
import { listAgents } from './registry.ts';
import { listSources } from './toolsources.ts';
import { t, translateAll } from './language.ts';

interface AgentTemplate extends Omit<AgentPlan, 'tools' | 'enabled'> {
  /** The built-in tools. */
  tools: string[];
  /** A useful MCP server, recognized by its identifier: all its tools, or those that match only. */
  mcp?: { match: RegExp; label: string; only?: RegExp };
  /** An agent that already does this work. */
  similar: string[];
}

const NOTIFY = 'pack:notifications:notifier';
const REPORTS = ['pack:rapports:rapports_recents', 'pack:rapports:rapport_lire'];
const DRIVE = ['pack:google-drive:drive_chercher', 'pack:google-drive:drive_lire'];
const WEB = ['pack:web:web_search', 'pack:web:web_fetch'];

const AGENTS: AgentTemplate[] = [
  {
    id: 'briefing',
    name: 'Briefing',
    description: 'Reads the other agents’ reports every morning and sums them up briefly: what’s new, alerts, pending decisions.',
    role: `Every morning, you read what the other agents did and turn it into a single page that is easy to read first thing in the morning.
- Start with rapports_recents (24 hours; 72 on Mondays). Read in full (rapport_lire) the cut reports that matter.
- Order: what needs a decision, alerts and failures, useful news, then costs in one line.
- Compare with the previous report: say what is new, not what was already there yesterday.
- Give the run number next to each piece of information. Make nothing up; if there is nothing to say, say so in one sentence.
- Only use notifier for something that cannot wait until the briefing is read.`,
    task: 'Write today’s briefing from the other agents’ reports since yesterday.',
    tools: [...REPORTS, NOTIFY],
    schedule: '30 7 * * *',
    monthlyBudget: 5,
    similar: [],
  },
  {
    id: 'bilan-hebdo',
    name: 'Weekly review',
    description: 'On Sunday evening, reviews the week from the agents’ reports and prepares the next one.',
    role: `Every Sunday, you review the week and prepare the next one.
- Read the reports from the last seven days (rapports_recents with 168 hours), then the most important ones in full.
- Give: three highlights, the trends (what is going up, what is going down), what was left unresolved.
- End with three priorities at most for the coming week, each with its reason.
- Write down in the notebook what will help with next week’s comparison.`,
    task: 'Review the week and suggest priorities for the next one.',
    tools: REPORTS,
    schedule: '0 18 * * 0',
    monthlyBudget: 5,
    similar: [],
  },
  {
    id: 'coach-sportif',
    name: 'Sports coach',
    description: 'Analyzes activities and fitness (Runalyze): load, recovery, advice for the next sessions.',
    role: `You follow the user’s training from their data.
- Look at the latest activity, then the load of the last few weeks, sleep and recovery.
- Say what has changed, what it means, and give one concrete recommendation for the next session.
- You are not a doctor: for pain or a worrying measurement, advise talking to a professional.`,
    task: 'Analyze my latest activity and my current fitness, and tell me what to do in the next session.',
    tools: [NOTIFY],
    mcp: { match: /runaly/i, label: 'Runalyze', only: /^get_/ },
    schedule: '0 20 * * *',
    monthlyBudget: 10,
    similar: ['coach'],
  },
  {
    id: 'finances',
    name: 'Finances',
    description: 'Watches the budget: unusual spending, overspent categories, forgotten subscriptions.',
    role: `You watch the user’s budget.
- Compare this week’s spending with previous months, category by category.
- Report: an unusual expense, a duplicate, a category that will go over its budget, a subscription that went up.
- Give the exact amounts and the period. Never change anything in the budget.
- Only use notifier for an anomaly worth checking.`,
    task: 'Review my spending this week and report anything out of the ordinary.',
    tools: [NOTIFY],
    mcp: { match: /actual/i, label: 'Actual Budget', only: /^(get|spending|monthly|balance|budget|net|category|cash)/ },
    schedule: '0 20 * * 0',
    monthlyBudget: 5,
    similar: ['depenses'],
  },
  {
    id: 'administratif',
    name: 'Paperwork',
    description: 'Finds invoices and letters in Google Drive, works out the deadlines and keeps a list up to date.',
    role: `You take care of the user’s paperwork.
- Search Drive for recent documents (invoices, contracts, taxes, insurance) and read the ones you do not know yet.
- For each one: who sent it, the amount, the deadline, and what needs to be done.
- Keep a “Deadlines” note in the notebook, sorted by date, and update it rather than creating another one.
- Send an alert (notifier) for a deadline less than seven days away. Never pay, send or delete anything.`,
    task: 'Look for new paperwork and update the deadlines.',
    tools: [...DRIVE, NOTIFY],
    schedule: '0 9 * * 1',
    monthlyBudget: 5,
    similar: [],
  },
  {
    id: 'infrastructure',
    name: 'Infrastructure',
    description: 'Checks the servers over SSH: disk, memory, failed services, updates, certificates.',
    role: `You watch the user’s servers.
- For each server (serveurs_liste): disk space, memory, load, failed services or containers, certificates about to expire.
- Read-only commands only (df, free, uptime, systemctl --failed, kubectl get…). Never restart, install or
  delete anything: suggest the command in your report.
- A short table, then only what needs action. Send an alert (notifier) for an outage or a disk over 90%.`,
    task: 'Check the state of my servers and report what needs action.',
    tools: ['pack:serveurs:serveurs_liste', 'pack:serveurs:serveur_commande', NOTIFY],
    schedule: '0 8 * * *',
    monthlyBudget: 5,
    similar: [],
  },
  {
    id: 'veille-perso',
    name: 'Personal news watch',
    description: 'Looks up news on the chosen topics every morning and keeps only what is new and useful.',
    role: `You keep up with the news on the user’s topics.
- Their topics are in the notebook, in the note “My watch topics”. If it does not exist, ask for them in your answer and stop there.
- Look for what has been published since last time, and check the date and source of each piece of information.
- Five items at most: a title, two sentences on what it changes for them, the link.
- Write down in the notebook the links already given so you do not repeat them.`,
    task: 'Do today’s news watch on my topics.',
    tools: WEB,
    schedule: '30 8 * * 1-5',
    monthlyBudget: 10,
    similar: ['veille'],
  },
];

/** The tools of a template that exist here, and what is missing for it to be really useful. */
function toolsOf(template: AgentTemplate): { keys: string[]; missing: string[] } {
  const sources = listSources();
  const missing: string[] = [];
  const keys: string[] = [];
  for (const key of template.tools) {
    const source = sources.find((s) => s.tools.some((t) => t.key === key));
    if (!source) continue;
    keys.push(key);
    // Without notifications, the agent still works: only its report will tell you.
    if (!source.ready && key !== NOTIFY && !missing.includes(source.name)) missing.push(source.name);
  }
  if (template.mcp) {
    const { match, label, only } = template.mcp;
    const server = sources.find((s) => s.kind === 'mcp' && (match.test(s.id) || match.test(s.name)));
    if (server) keys.push(...server.tools.filter((t) => !only || only.test(t.key.split(':').slice(2).join(':'))).map((t) => t.key));
    if (!server?.ready) missing.push(label);
  }
  return { keys, missing };
}

export function listTemplates() {
  const names = new Map(listAgents().map((a) => [a.id, a.def?.name ?? a.id]));
  return {
    agents: translateAll(AGENTS).map((model) => {
      const { keys, missing } = toolsOf(model);
      const similar = model.similar.find((id) => names.has(id));
      return {
        id: model.id,
        name: model.name,
        description: model.description,
        role: model.role,
        task: model.task,
        schedule: model.schedule,
        monthlyBudget: model.monthlyBudget,
        tools: keys.length,
        missing,
        installed: names.has(model.id),
        similar: similar ? { id: similar, name: names.get(similar)! } : null,
      };
    }),
  };
}

/** Off by default: you review the agent, then turn its schedule on. The first steps (setup.ts) let you choose it there. */
export async function installTemplate(id: string, chosen: { enabled?: boolean; schedule?: string } = {}): Promise<string> {
  const template = translateAll(AGENTS).find((model) => model.id === id);
  if (!template) throw Object.assign(new Error(t('Unknown template: {id}', { id })), { statusCode: 404 });
  const { mcp, similar: _similar, ...plan } = template;
  // The tools of an MCP template are chosen for reading: “read”, so that they work without approval and in a
  // simulation.
  const tools = toolsOf(template).keys.map((key) => ({ key, ...(mcp && key.startsWith('mcp:') ? { access: 'lecture' as const } : {}) }));
  return createFromPlan({ ...plan, tools, enabled: false, ...chosen });
}
