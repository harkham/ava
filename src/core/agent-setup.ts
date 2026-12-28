// Create a complete agent in one go (role, task, tools, schedule, cap): for the template library and for creation from
// the chat. Careful by default: protection is on, and a tool from an outside service that does not say it is read-only
// waits for your approval.
import { config } from '../config.ts';
import { createAgent, deleteAgent, getAgent, getReadyAgent, roleTemplate } from './registry.ts';
import { previewSchedule, refreshSchedules } from './scheduler.ts';
import { saveSettings } from './settings.ts';
import { listSources, setAgentToolSettings, type SourceTool } from './toolsources.ts';
import type { ToolAccess } from './types.ts';
import { t, translateAll } from './language.ts';

export interface AgentPlan {
  id: string;
  name: string;
  description: string;
  /** Its role, without the header or the common rules (added from the template). */
  role: string;
  task: string;
  tools: Array<{ key: string; access?: ToolAccess }>;
  schedule: string | null;
  /** Is the schedule on as soon as the agent is created? */
  enabled: boolean;
  monthlyBudget: number | null;
}

export const catalogOfTools = (): Map<string, SourceTool & { source: string; ready: boolean }> =>
  new Map(listSources().flatMap((s) => s.tools.map((t) => [t.key, { ...t, source: s.name, ready: s.ready }] as const)));

/**
 * The level given to a tool: the one asked for if it is possible; an MCP tool that can write waits for your approval.
 */
export function cautiousAccess(tool: SourceTool, asked?: ToolAccess): ToolAccess {
  if (asked && tool.choices.includes(asked)) return asked;
  return tool.key.startsWith('mcp:') && tool.defaultAccess === 'ecriture' ? 'validation' : tool.defaultAccess;
}

const LEVEL: Record<ToolAccess, string> = { lecture: 'reads', ecriture: 'writes', validation: 'with your approval' };
/** In a request: the tool, the level it would get, and whether it still needs setting up. */
export const toolWithLevel = (tool: SourceTool & { ready: boolean }): string =>
  `${tool.name} (${translateAll(LEVEL[cautiousAccess(tool)])}${tool.ready ? '' : t(', needs setup')})`;

/** What prevents this agent from being created (null: nothing). Said before asking for your approval. */
export function planProblem(plan: AgentPlan): string | null {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(plan.id)) return t('Invalid ID: {id} (lowercase letters, digits and hyphens, 40 characters at most).', { id: plan.id });
  if (getAgent(plan.id)) return t('An agent “{id}” already exists.', { id: plan.id });
  const catalog = catalogOfTools();
  const unknown = plan.tools.filter((t) => !catalog.has(t.key)).map((t) => t.key);
  if (unknown.length > 0) return t('Unknown tools: {unknown}.', { unknown: unknown.join(', ') });
  if (plan.schedule) {
    const check = previewSchedule(plan.schedule);
    if ('error' in check) return t('Invalid schedule ({schedule}, cron in {timezone} time): {error}', { schedule: plan.schedule, timezone: config.timezone, error: check.error });
  }
  return null;
}

export async function createFromPlan(plan: AgentPlan): Promise<string> {
  const problem = planProblem(plan);
  if (problem) throw Object.assign(new Error(problem), { statusCode: 400 });
  const catalog = catalogOfTools();
  await createAgent({
    id: plan.id,
    name: plan.name,
    description: plan.description,
    harness: 'modele',
    // A function: a “$” in the role must not be read as a replacement pattern.
    instructions: roleTemplate().replaceAll('NOM_AGENT', () => plan.name).replaceAll('DESCRIPTION_AGENT', () => plan.role),
  });
  try {
    setAgentToolSettings(plan.id, plan.tools.map((t) => ({ key: t.key, access: cautiousAccess(catalog.get(t.key)!, t.access) })));
    saveSettings(getReadyAgent(plan.id), {
      task: plan.task,
      schedule: plan.schedule,
      enabled: plan.enabled && !!plan.schedule,
      monthlyBudget: plan.monthlyBudget,
      guarded: true,
    });
  } catch (error) {
    await deleteAgent(plan.id); // no half-configured agent
    throw error;
  }
  refreshSchedules();
  return plan.id;
}
