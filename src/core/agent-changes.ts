// Change an agent from the chat (update_agent, src/tools/creation.ts): its name, its instructions, its task, its
// schedule, its tools, its cap. The change is worked out twice: to show you before and after, then again when you accept.
// What protects you stays in the interface: the protection, the access levels, the model, deleting an agent, and Ava
// herself.
import fs from 'node:fs';
import { config } from '../config.ts';
import { cautiousAccess, catalogOfTools, toolWithLevel } from './agent-setup.ts';
import { localTime, weekday } from './days.ts';
import { agentChanged } from './corrections.ts';
import { applyEdits, type Edit } from './improvements.ts';
import { saveRole } from './memory.ts';
import { connectionsChanged } from './pauses.ts';
import { agentFilePath, getAgent, updateAgent, type ReadyAgent } from './registry.ts';
import { nextRunOf, previewSchedule, refreshSchedules } from './scheduler.ts';
import { getSettings, saveSettings } from './settings.ts';
import { getAgentToolSettings, setAgentToolSettings } from './toolsources.ts';
import type { AgentSettings } from './types.ts';
import { dollars, t, tn } from './language.ts';

export interface AgentChange {
  name?: string | undefined;
  description?: string | undefined;
  task?: string | undefined;
  /** null: no longer starts by itself. */
  schedule?: string | null | undefined;
  enabled?: boolean | undefined;
  monthlyBudget?: number | null | undefined;
  addTools?: string[] | undefined;
  removeTools?: string[] | undefined;
  roleEdits?: Edit[] | undefined;
}

/** An agent you can change from the chat. The level of the tools of its harness is not in this list (harnais:). */
export function changeableAgent(id: string): ReadyAgent {
  const agent = getAgent(id);
  if (!agent?.def) throw new Error(t('Unknown agent: {id}', { id }));
  // The agent of the chat: a sentence read somewhere must not lead to rewriting the one who reads it.
  if (id === 'hive') throw new Error(t('Ava does not change herself: her instructions and her tools are set on her page.'));
  return agent as ReadyAgent;
}

const ownTools = (id: string) => getAgentToolSettings(id).filter(({ tool_key }) => !tool_key.startsWith('harnais:'));
const roleOf = (agent: ReadyAgent) => fs.readFileSync(agentFilePath(agent, 'instructions.md'), 'utf8');
const day = (iso: string) => `${weekday(localTime(new Date(iso)).slice(0, 10))} ${localTime(new Date(iso))}`;

const quoted = (text: string) => t('“{text}”', { text });

/** What Ava reads before proposing a change. */
export function describeAgent(id: string) {
  const agent = changeableAgent(id);
  const settings = getSettings(agent);
  return {
    id,
    name: agent.def.name,
    description: agent.def.description,
    task: settings.task,
    schedule: settings.schedule,
    starts_by_itself: settings.enabled && !!settings.schedule,
    next_start: nextRunOf(id) ? day(nextRunOf(id)!) : null,
    ...(settings.watch ? { only_when_something_is_new: settings.watch.tool } : {}),
    monthly_cap: settings.monthlyBudget,
    tools: ownTools(id).map(({ tool_key: key, access }) => ({ key, access })),
    instructions: roleOf(agent),
  };
}

/** Works out a change without doing anything. Throws if nothing changes, or if something is not possible. */
export function planChanges(id: string, change: AgentChange) {
  const agent = changeableAgent(id);
  const settings = getSettings(agent);
  const lines: string[] = [];
  const line = (name: string, from: string, to: string) => lines.push(t('{name}: {from} → {to}', { name, from, to }));

  const profile: { name?: string; description?: string } = {};
  if (change.name !== undefined && change.name !== agent.def.name) {
    line(t('Name'), agent.def.name, change.name);
    profile.name = change.name;
  }
  if (change.description !== undefined && change.description !== agent.def.description) {
    line(t('Description'), quoted(agent.def.description), quoted(change.description));
    profile.description = change.description;
  }

  const patch: Partial<Omit<AgentSettings, 'model'>> = {};
  if (change.task !== undefined && change.task !== settings.task) {
    line(t('Usual task'), quoted(settings.task), quoted(change.task));
    patch.task = change.task;
  }
  const schedule = change.schedule === undefined ? settings.schedule : change.schedule || null;
  if (schedule !== settings.schedule) {
    const check = schedule ? previewSchedule(schedule, 2) : null;
    if (check && 'error' in check) throw new Error(t('Invalid schedule ({schedule}, cron in {timezone} time): {error}', { schedule: schedule!, timezone: config.timezone, error: check.error }));
    if (check && check.next.length === 0) throw new Error(t('This schedule never comes: {schedule}', { schedule: schedule! }));
    line(t('Schedule'), settings.schedule ?? t('none'), schedule ? t('{schedule} (next: {dates})', { schedule, dates: check!.next.map(day).join(', ') }) : t('none'));
    patch.schedule = schedule;
  }
  // A first schedule is meant to be followed. An agent you turned off stays off, unless it is asked for.
  const enabled = !!schedule && (change.enabled ?? (settings.enabled || (patch.schedule !== undefined && !settings.schedule)));
  if (change.enabled && !schedule) throw new Error(t('Without a schedule, this agent cannot start by itself: give one.'));
  const wasOn = settings.enabled && !!settings.schedule;
  if (enabled !== wasOn) line(t('Starts by itself'), wasOn ? t('yes') : t('no'), enabled ? t('yes') : t('no'));
  else if (patch.schedule && !enabled) lines.push(t('It still does not start by itself: this is turned off.'));
  if (enabled !== wasOn || patch.schedule !== undefined) patch.enabled = enabled;
  if (change.monthlyBudget !== undefined && change.monthlyBudget !== settings.monthlyBudget) {
    const cap = (value: number | null) => (value === null ? t('none') : dollars(value));
    line(t('Spending cap per month'), cap(settings.monthlyBudget), cap(change.monthlyBudget));
    patch.monthlyBudget = change.monthlyBudget;
  }

  const catalog = catalogOfTools();
  const before = getAgentToolSettings(id).map(({ tool_key: key, access }) => ({ key, access }));
  const removed = [...new Set(change.removeTools ?? [])];
  const absent = removed.filter((key) => key.startsWith('harnais:') || !before.some((tool) => tool.key === key));
  if (absent.length > 0) throw new Error(t('This agent does not have these tools: {tools}.', { tools: absent.join(', ') }));
  if (settings.watch && removed.some((key) => (catalog.get(key)?.name ?? '') === settings.watch!.tool)) {
    throw new Error(t('{tool} tells this agent that there is something new: change that first in its settings.', { tool: settings.watch.tool }));
  }
  const added = [...new Set(change.addTools ?? [])].filter((key) => !before.some((tool) => tool.key === key));
  const unknown = added.filter((key) => !catalog.has(key));
  if (unknown.length > 0) throw new Error(t('Unknown tools: {unknown}.', { unknown: unknown.join(', ') }));
  const gained = added.map((key) => ({ key, access: cautiousAccess(catalog.get(key)!) }));
  if (gained.length > 0) {
    lines.push(t('New tools: {tools}', { tools: gained.map(({ key }) => toolWithLevel(catalog.get(key)!)).join(', ') }));
  }
  if (removed.length > 0) lines.push(t('Tools removed: {tools}', { tools: removed.map((key) => catalog.get(key)?.name ?? key).join(', ') }));
  const tools = gained.length + removed.length > 0 ? [...before.filter((tool) => !removed.includes(tool.key)), ...gained] : null;

  const role = roleOf(agent);
  const edits = change.roleEdits ?? [];
  const nextRole = edits.length > 0 ? applyEdits(role, edits) : role;
  if (nextRole !== role) lines.push(tn(edits.length, 'Instructions: {n} passage changes', 'Instructions: {n} passages change'));

  if (lines.length === 0) throw new Error(t('Nothing changes: the agent is already like that.'));
  return { agent, lines, profile, patch, tools, role: nextRole === role ? null : { before: role, after: nextRole } };
}

export async function applyChanges(id: string, change: AgentChange): Promise<void> {
  const { agent, profile, patch, tools, role } = planChanges(id, change);
  // First what can still be refused. The previous instructions are kept (memory.ts).
  if (tools) setAgentToolSettings(id, tools);
  if (role) saveRole(agent, role.after, role.before);
  if (Object.keys(patch).length > 0) saveSettings(agent, patch);
  if (Object.keys(profile).length > 0) await updateAgent(id, profile);
  refreshSchedules();
  if (tools) connectionsChanged();
  void agentChanged(id);
}
