// The first steps of a new Ava (page #/start): the key, the phone, a first useful agent. Opened after the very first
// sign-in, and closed when you want: what is left then stays on Today, until it is done or hidden. An Ava that was already
// in use before this page never sees it by itself.
import { config } from '../config.ts';
import { backupState } from './backup.ts';
import { db } from './db.ts';
import { saveSetupState, setupState } from './hive-settings.ts';
import { providerOf } from './llm.ts';
import { createNote, listNotes, updateNote } from './notes.ts';
import { generalModel, sourceReady, webModel } from './providers.ts';
import { listDevices } from './push.ts';
import { getAgent, includedAgents, listAgents } from './registry.ts';
import { startRun, type ClaudeCall } from './runner.ts';
import { lastRun } from './runs.ts';
import { installTemplate } from './templates.ts';
import { t } from './language.ts';

export const SETUP_STEPS = ['key', 'phone', 'agent', 'backup'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

const WATCH = 'veille-perso';
/** The note where the role of the news watch looks for its topics (templates.ts). */
const WATCH_NOTE = 'My watch topics';

/** After the first password. A password chosen again on an Ava already in use (forgotten password) opens nothing. */
export function openSetup(): void {
  if (setupState() || db().prepare('SELECT 1 FROM runs LIMIT 1').get()) return;
  saveSetupState({ open: true, hidden: [] });
}

/** The agents you added: not those Ava comes with. */
function ownAgents() {
  const included = new Set(includedAgents());
  return listAgents().filter((agent) => !!agent.def && !included.has(agent.id));
}

const isDone: Record<SetupStep, () => boolean> = {
  key: () => sourceReady(providerOf(generalModel())),
  phone: () => listDevices().length > 0,
  agent: () => ownAgents().length > 0,
  backup: () => !!backupState().folder,
};

/** What is left to do; null: this Ava was never set up with this page. */
export function setupSummary(): { open: boolean; left: SetupStep[] } | null {
  const state = setupState();
  if (!state) return null;
  return { open: state.open, left: SETUP_STEPS.filter((step) => !state.hidden.includes(step) && !isDone[step]()) };
}

/** Where Ava can be opened from: this computer only, the local network without encryption, or anywhere over HTTPS. */
function reach(): 'https' | 'computer' | 'network' {
  const { protocol, hostname } = new URL(config.publicUrl);
  if (protocol === 'https:') return 'https';
  return /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(hostname) ? 'computer' : 'network';
}

export function setupView() {
  const agent = ownAgents()[0];
  return {
    open: setupState()?.open ?? false,
    done: Object.fromEntries(SETUP_STEPS.map((step) => [step, isDone[step]()])) as Record<SetupStep, boolean>,
    address: config.publicUrl,
    reach: reach(),
    /** Schedules follow this time zone, which may not be the one of the person installing Ava. */
    timezone: config.timezone,
    devices: listDevices().map(({ id, label }) => ({ id, label })),
    /** The first agent searches the web: a model of your own servers cannot. */
    web: webModel() !== null,
    agent: agent ? { id: agent.id, name: agent.def!.name, runId: lastRun(agent.id)?.id ?? null } : null,
  };
}

export function closeSetup(): void {
  saveSetupState({ open: false, hidden: setupState()?.hidden ?? [] });
}

/** Takes a step off the list on Today: you do not want it. */
export function hideStep(step: SetupStep): void {
  const { open, hidden } = setupState() ?? { open: false, hidden: [] };
  saveSetupState({ open, hidden: [...new Set([...hidden, step])] });
}

/**
 * The first agent: the news watch of the library, with your topics and your time, turned on. It does its first watch right
 * away, so that you see what an agent is for.
 */
export async function startWatch(input: { topics: string; time: string }, claudeCall?: ClaudeCall): Promise<{ agentId: string; runId: number }> {
  if (getAgent(WATCH)) throw Object.assign(new Error(t('This agent already exists: change its topics in the notebook.')), { statusCode: 409 });
  if (webModel() === null) throw Object.assign(new Error(t('This agent searches the web, which only Claude and OpenAI models can do: add one of their keys in Settings.')), { statusCode: 400 });
  const [hour, minute] = input.time.split(':').map(Number);
  // The note first: without it, the agent would stop and ask for the topics.
  const title = t(WATCH_NOTE);
  const old = listNotes().find((note) => note.title === title);
  if (old) updateNote(old.id, { content: input.topics });
  await installTemplate(WATCH, { enabled: true, schedule: `${minute} ${hour} * * 1-5` });
  if (!old) createNote({ title, content: input.topics, author: 'moi', scope: 'agents', agents: [WATCH], pinned: true });
  const { runId } = startRun(WATCH, { trigger: 'manuel', claudeCall });
  return { agentId: WATCH, runId };
}
