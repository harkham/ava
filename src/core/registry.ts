// The harnesses and the agents.
// - A harness is code in the repository: harnesses/<id>/harness.ts (the loop that talks to Claude, its tools).
// - An agent is data: data/agents/<id>/ with agent.json (name, description, chosen harness) and instructions.md (its
//   role). It is created, changed and deleted from the interface, without a restart.
// At the first start (no data/agents), the agents included (agents/ in the repository: Ava, Notebook) are copied there.
// A harness or an agent that does not load does not stop the others from working: the error is shown in the interface.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { config } from '../config.ts';
import { stateFor } from './state.ts';
import { db } from './db.ts';
import type { AgentDef, AnyTool, HarnessDef } from './types.ts';
import { knownLanguage, saveLanguage } from './hive-settings.ts';
import { applyLanguage, codes, language, messageZod, t, translateAll, type Language } from './language.ts';

export interface LoadedHarness {
  id: string;
  file: string;
  def?: HarnessDef;
  error?: string;
}

export interface LoadedAgent {
  id: string;
  dir: string;
  /** The harness chosen in agent.json (null if agent.json is unreadable). */
  harness: string | null;
  def?: AgentDef;
  error?: string;
}
export type ReadyAgent = LoadedAgent & { def: AgentDef };

const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
/**
 * The tool that hands a task over to an agent is called agent_<id>, and the API limits a tool name to 64 characters.
 */
const MAX_ID_LENGTH = 40;

const AgentFile = z.object({
  name: z.string().trim().min(1),
  description: z.string().trim().min(1),
  harness: z.string().min(1),
  /** Default task (otherwise the harness's); the Settings tab can replace it. */
  task: z.string().optional(),
  /** Agents included: the tools enabled when they arrive (after that, the Tools tab decides). */
  tools: z.array(z.object({ key: z.string(), access: z.enum(['lecture', 'ecriture', 'validation']) })).optional(),
});
type AgentFile = z.infer<typeof AgentFile>;

const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

let harnesses = new Map<string, LoadedHarness>();
let agents = new Map<string, LoadedAgent>();

/** (Re)loads the harnesses and the agents: at startup, and after each creation, change or deletion. */
export async function loadAgents(): Promise<void> {
  applyLanguage(knownLanguage() ?? 'en');
  harnesses = await loadHarnesses();
  seedAgents();
  const next = new Map<string, LoadedAgent>();
  for (const entry of fs.readdirSync(config.agentsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const agent: LoadedAgent = { id: entry.name, dir: path.join(config.agentsDir, entry.name), harness: null };
    try {
      if (!ID_PATTERN.test(entry.name)) throw new Error(t('Invalid folder name: lowercase letters, digits and hyphens only.'));
      if (agent.id === 'hive') {
        migrateChatIdentity(agent.dir);
        forgetScenarios(agent.dir);
      }
      const file = readAgentFile(agent.dir);
      agent.harness = file.harness;
      const harness = harnesses.get(file.harness);
      if (!harness) throw new Error(t('Unknown harness: {harness} (no harnesses/{harness}/harness.ts).', { harness: file.harness }));
      if (!harness.def) throw new Error(t('The harness {harness} does not load: {error}', { harness: file.harness, error: harness.error?.split('\n')[0] }));
      agent.def = forAgent(agent.id, file, harness.def);
    } catch (error) {
      agent.error = error instanceof z.ZodError ? t('Invalid agent.json: {error}', { error: messageZod(error) }) : explain(error);
      console.error(t('[agents] {name} could not be loaded:\n{error}', { name: entry.name, error: agent.error }));
    }
    next.set(agent.id, agent);
  }
  agents = next;
}

async function loadHarnesses(): Promise<Map<string, LoadedHarness>> {
  const next = new Map<string, LoadedHarness>();
  for (const entry of fs.readdirSync(config.harnessDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const file = path.join(config.harnessDir, entry.name, 'harness.ts');
    if (!fs.existsSync(file)) continue;
    const harness: LoadedHarness = { id: entry.name, file };
    try {
      const mod = (await import(pathToFileURL(file).href)) as { default?: HarnessDef };
      const def = mod.default;
      if (!def || typeof def.run !== 'function') throw new Error(t('harness.ts must do “export default defineHarness({ ... })”.'));
      // A fixed list is checked at load time; a function (a list that changes) is checked at each run.
      if (Array.isArray(def.tools)) checkDuplicates(def.tools);
      harness.def = def;
    } catch (error) {
      harness.error = explain(error);
      console.error(t('[harness] {name} could not be loaded:\n{error}', { name: entry.name, error: harness.error }));
    }
    next.set(harness.id, harness);
  }
  return next;
}

/** The agents Ava comes with (agents/ in the repository). */
export function includedAgents(): string[] {
  if (!fs.existsSync(config.seedAgentsDir)) return [];
  return fs.readdirSync(config.seedAgentsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
}

/** The list of included agents already offered (in the agents folder): a deleted agent does not come back. */
const OFFERED_FILE = '.agents-livres.json';

/**
 * The agents included with Ava (agents/ in the repository): copied at the first start, and added later when a new
 * version brings one (Mail…). Only once each: an included agent that you deleted does not come back. The tools it
 * declares (agent.json, “tools”) are enabled when it arrives.
 */
function seedAgents(): void {
  const seeds = includedAgents();
  const listFile = path.join(config.agentsDir, OFFERED_FILE);
  const fresh = !fs.existsSync(config.agentsDir);
  // An installation older than this list had already received Ava and Notebook (if deleted since, they do not come
  // back).
  const offered: string[] = fresh ? [] : fs.existsSync(listFile) ? (JSON.parse(fs.readFileSync(listFile, 'utf8')) as string[]) : ['hive', 'carnet'];
  fs.mkdirSync(config.agentsDir, { recursive: true });
  for (const id of seeds) {
    if (offered.includes(id)) continue;
    offered.push(id);
    const target = path.join(config.agentsDir, id);
    if (fs.existsSync(target)) continue;
    // The role in the other languages stays in the repository: the agent has only one instructions.md, in Ava's
    // language.
    const translation = /^instructions\.\w+\.md$/;
    fs.cpSync(path.join(config.seedAgentsDir, id), target, { recursive: true, filter: (file) => !translation.test(path.basename(file)) });
    translateSeed(id, language());
    const insert = db().prepare('INSERT OR IGNORE INTO agent_tools (agent_id, tool_key, access) VALUES (?, ?, ?)');
    for (const tool of readAgentFile(target).tools ?? []) insert.run(id, tool.key, tool.access);
  }
  fs.writeFileSync(listFile, `${JSON.stringify(offered)}\n`);
}

/** A role written in the repository (instructions.md, in English), in a given language: instructions.fr.md. */
function readRole(dir: string, choice: Language): string {
  const translated = path.join(dir, `instructions.${choice}.md`);
  return fs.readFileSync(choice !== 'en' && fs.existsSync(translated) ? translated : path.join(dir, 'instructions.md'), 'utf8');
}

/**
 * Switches an included agent to a language: its name, description, task and role, each only if it is still as shipped
 * (in either language). What you changed is yours: we do not touch it.
 */
function translateSeed(id: string, choice: Language): void {
  const seed = path.join(config.seedAgentsDir, id);
  const dir = path.join(config.agentsDir, id);
  const file = path.join(dir, 'agent.json');
  if (!fs.existsSync(file)) return;
  const shipped = readAgentFile(seed);
  const current = readAgentFile(dir);
  const next = { ...current };
  for (const field of ['name', 'description', 'task'] as const) {
    if (codes.some((l) => current[field] === translateAll(shipped[field], l))) next[field] = translateAll(shipped[field], choice)!;
  }
  if (JSON.stringify(next) !== JSON.stringify(current)) writeAgentFile(dir, next);
  // Changing one of the agent's settings also saves its task, as is.
  const save = db().prepare('UPDATE agent_settings SET task = ? WHERE agent_id = ? AND task = ?');
  if (shipped.task) for (const l of codes) if (l !== choice) save.run(translateAll(shipped.task, choice), id, translateAll(shipped.task, l));
  const role = path.join(dir, 'instructions.md');
  const text = fs.existsSync(role) ? fs.readFileSync(role, 'utf8') : null;
  if (codes.some((l) => text === readRole(seed, l)) && text !== readRole(seed, choice)) fs.writeFileSync(role, readRole(seed, choice));
}

/** Changes Ava's language, without a restart: her texts from now on, and the included agents that were not changed. */
export async function changeLanguage(choice: Language): Promise<void> {
  saveLanguage(choice);
  for (const seed of fs.readdirSync(config.seedAgentsDir, { withFileTypes: true })) {
    if (!seed.isDirectory()) continue;
    try {
      translateSeed(seed.name, choice);
    } catch (error) {
      // An unreadable agent.json: its error is already shown in the interface, the language changes anyway.
      console.error(`[agents] ${seed.name}`, error);
    }
  }
  await loadAgents();
}

/**
 * Scenarios no longer exist, but the role copied into an older installation still tells Ava to suggest them. Only the
 * sentence shipped with her changes (the role is then today's, word for word); a rewritten one stays as it is.
 */
function forgetScenarios(dir: string): void {
  const role = path.join(dir, 'instructions.md');
  if (!fs.existsSync(role)) return;
  const current = fs.readFileSync(role, 'utf8');
  const updated = current
    .replace('suggest an agent or a scenario:\n  `hive_outils`, then `creer_agent` or `creer_scenario`.', 'suggest an agent:\n  `hive_outils`, then `creer_agent`.')
    .replace('propose un agent ou un scénario :\n  `hive_outils`, puis `creer_agent` ou `creer_scenario`.', 'propose un agent :\n  `hive_outils`, puis `creer_agent`.');
  if (updated !== current) fs.writeFileSync(role, updated);
}

// The hive identifier links the old conversations, the permissions and the notes. Only the labels shipped with Ava
// change. The marker avoids applying the change again if someone later goes back to the old name.
function migrateChatIdentity(dir: string): void {
  const marker = path.join(dir, '.ava');
  if (fs.existsSync(marker)) return;
  const file = path.join(dir, 'agent.json');
  const raw = fs.readFileSync(file, 'utf8');
  const data = JSON.parse(raw);
  if (data.harness !== 'chat') return;
  const replace = (target: string, value: string) => {
    fs.writeFileSync(target + '.ava-tmp', value, { flag: 'wx' });
    fs.renameSync(target + '.ava-tmp', target);
  };
  if (data.name === 'Hive') {
    data.name = 'Ava';
    if (typeof data.description === 'string') {
      data.description = data.description.replace(/^Ton assistant principal, dans la page Chat/, 'Ton assistante principale, dans la page Chat');
    }
    replace(file, JSON.stringify(data, null, 2) + '\n');
  }
  const role = path.join(dir, 'instructions.md');
  if (fs.existsSync(role)) {
    const current = fs.readFileSync(role, 'utf8');
    const updated = current.replace(/^Tu es Hive, l'assistant principal de l'utilisateur sur son serveur personnel\./,
      "Tu es Ava, l'assistante principale de l'utilisateur sur son serveur personnel.");
    if (current !== updated) replace(role, updated);
  }
  fs.writeFileSync(marker, '');
}

function readAgentFile(dir: string): AgentFile {
  return AgentFile.parse(JSON.parse(fs.readFileSync(path.join(dir, 'agent.json'), 'utf8')));
}

/** The name of the tool that hands a task over to an agent (src/tools/agents.ts). */
export const delegationToolName = (agentId: string): string => `agent_${agentId.replaceAll('-', '_')}`;

/**
 * The harness, with the agent's identity. An agent does not hand a task over to itself: its own agent_<id> tool is
 * removed.
 */
function forAgent(id: string, file: AgentFile, harness: HarnessDef): AgentDef {
  const self = delegationToolName(id);
  const withoutSelf = (tools: AnyTool[]) => tools.filter((tool) => tool.name !== self);
  const tools = harness.tools;
  return {
    ...harness,
    name: file.name,
    description: file.description,
    tools: typeof tools === 'function' ? () => withoutSelf(tools()) : withoutSelf(tools),
    defaults: { ...harness.defaults, task: file.task || translateAll(harness.defaults.task) },
  };
}

function checkDuplicates(tools: AnyTool[]): AnyTool[] {
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name)) throw new Error(t('Duplicate tool: {name}', { name: tool.name }));
    names.add(tool.name);
  }
  return tools;
}

const explain = (error: unknown) => (error instanceof Error ? (error.stack ?? error.message) : String(error));

/** The tools declared in an agent's harness (a list, or a function read again at each call). */
export function declaredTools(def: AgentDef): AnyTool[] {
  return checkDuplicates(typeof def.tools === 'function' ? def.tools() : def.tools);
}

export function listAgents(): LoadedAgent[] {
  return [...agents.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function getAgent(id: string): LoadedAgent | undefined {
  return agents.get(id);
}

export function getReadyAgent(id: string): ReadyAgent {
  const agent = agents.get(id);
  if (!agent) throw new Error(t('Unknown agent: {id}', { id }));
  if (!agent.def) throw new Error(t('The agent {id} could not be loaded: {error}', { id, error: agent.error?.split('\n')[0] }));
  return agent as ReadyAgent;
}

/** The harnesses a new agent can choose. */
export function listHarnesses(): Array<{ id: string; name: string; description: string; error?: string }> {
  return [...harnesses.values()]
    .sort((a, b) => (a.id === 'modele' ? -1 : b.id === 'modele' ? 1 : a.id.localeCompare(b.id)))
    .map((h) => (h.def ? { id: h.id, name: translateAll(h.def.name), description: translateAll(h.def.description) } : { id: h.id, name: h.id, description: '', error: h.error }));
}

export function harnessName(id: string | null): string | null {
  const name = id && harnesses.get(id)?.def?.name;
  return name ? translateAll(name) : id;
}

/** The role suggested to a new agent: NOM_AGENT and DESCRIPTION_AGENT are to be replaced in it. */
export function roleTemplate(): string {
  return readRole(path.join(config.harnessDir, 'modele'), language());
}

// ---- The files shown in the Harness tab: the agent's role (data) and the code of its harness.
const ROLE = 'instructions.md';
const HARNESS_FILE = 'harness.ts';

export function agentFiles(agent: LoadedAgent): string[] {
  return agent.harness && harnesses.has(agent.harness) ? [ROLE, HARNESS_FILE] : [ROLE];
}

/** Path of a file shown for the agent; any other name is refused. */
export function agentFilePath(agent: LoadedAgent, name: string): string {
  if (name === ROLE) return path.join(agent.dir, ROLE);
  const harness = name === HARNESS_FILE && agent.harness ? harnesses.get(agent.harness) : undefined;
  if (!harness) throw Object.assign(new Error(t('File not found: {name}', { name })), { statusCode: 404 });
  return harness.file;
}

/** A harness's code can be changed only locally (sourceEditing); an agent's role, everywhere: it is data. */
export const isCode = (name: string): boolean => name === HARNESS_FILE;

// ---- Create, change, delete an agent (from the interface)
export async function createAgent(input: { id: string; name: string; description: string; harness: string; instructions: string }): Promise<LoadedAgent> {
  const { id } = input;
  if (!ID_PATTERN.test(id) || id.length > MAX_ID_LENGTH) {
    throw badRequest(t('Invalid ID: lowercase letters, digits and hyphens, {max_id_length} characters at most (e.g. “expenses”, “mail-triage”).', { max_id_length: MAX_ID_LENGTH }));
  }
  const dir = path.join(config.agentsDir, id);
  if (agents.has(id) || fs.existsSync(dir)) throw badRequest(t('An agent “{id}” already exists.', { id }));
  if (!harnesses.get(input.harness)?.def) throw badRequest(t('Unknown or broken harness: {harness}', { harness: input.harness }));
  const file = AgentFile.parse({ name: input.name, description: input.description, harness: input.harness });
  fs.mkdirSync(dir, { recursive: true });
  writeAgentFile(dir, file);
  const old = db().prepare('SELECT max(id) AS last FROM runs WHERE agent_id = ?').get(id);
  if (old?.last) stateFor(id).set('debut_decisions', old.last);
  fs.writeFileSync(path.join(dir, ROLE), input.instructions);
  await loadAgents();
  return agents.get(id)!;
}

/** Name and description (the harness is chosen at creation). */
export async function updateAgent(id: string, patch: { name?: string; description?: string }): Promise<LoadedAgent> {
  const agent = agents.get(id);
  if (!agent) throw Object.assign(new Error(t('Unknown agent: {id}', { id })), { statusCode: 404 });
  const file = AgentFile.parse({ ...readAgentFile(agent.dir), ...patch });
  writeAgentFile(agent.dir, file);
  await loadAgents();
  return agents.get(id)!;
}

/**
 * Deletes the agent's folder and what belongs only to it (settings, enabled tools, state, notes meant for it): an agent
 * created again later with the same id starts from scratch. Its runs stay in History.
 */
export async function deleteAgent(id: string): Promise<void> {
  const agent = agents.get(id);
  if (!agent) throw Object.assign(new Error(t('Unknown agent: {id}', { id })), { statusCode: 404 });
  fs.rmSync(agent.dir, { recursive: true, force: true });
  const d = db();
  d.exec('BEGIN');
  try {
    for (const table of ['agent_settings', 'agent_tools', 'agent_state', 'note_agents', 'agent_hooks', 'report_exports', 'role_versions', 'agent_pauses', 'corrections', 'correction_reviews', 'improvements']) {
      d.prepare(`DELETE FROM ${table} WHERE agent_id = ?`).run(id);
    }
    d.prepare("DELETE FROM favorites WHERE kind = 'agent' AND id = ?").run(id);
    d.exec('COMMIT');
  } catch (error) {
    d.exec('ROLLBACK');
    throw error;
  }
  await loadAgents();
}

function writeAgentFile(dir: string, file: AgentFile): void {
  fs.writeFileSync(path.join(dir, 'agent.json'), `${JSON.stringify(file, null, 2)}\n`);
}
