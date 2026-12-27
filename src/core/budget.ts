// Spending cap per agent: beyond an amount per month (the agent's Settings), it stops working until the 1st of the next
// month. Checked before each request to Claude (a run in progress stops too: at most one request over the cap), and
// before each automatic start (the run is then not created). One notification per agent and per month.
import { notify } from './push.ts';
import type { ReadyAgent } from './registry.ts';
import { agentMonthCost, monthStart } from './runs.ts';
import { getSettings } from './settings.ts';
import { dollars, t } from './language.ts';

export interface BudgetStatus {
  spent: number;
  budget: number | null;
  over: boolean;
}

export function budgetStatus(agent: ReadyAgent): BudgetStatus {
  const budget = getSettings(agent).monthlyBudget;
  const spent = agentMonthCost(agent.id);
  return { spent, budget, over: budget !== null && spent >= budget };
}

export function budgetMessage(status: BudgetStatus): string {
  return t('Monthly cap reached: {spent} spent this month, for a cap of {budget}. Raise it in the agent’s settings, or wait until the 1st of the month.', { spent: dollars(status.spent), budget: dollars(status.budget ?? 0) });
}

/** The month already reported for each agent: only one notification per month (one more after a restart). */
const notified = new Map<string, string>();

/** The agent has reached its cap: notify once in the month. Returns the message to show. */
export function budgetReached(agent: ReadyAgent, status: BudgetStatus): string {
  const message = budgetMessage(status);
  const month = monthStart();
  if (notified.get(agent.id) !== month) {
    notified.set(agent.id, month);
    notify('erreur', { title: t('{name}: cap reached', { name: agent.def.name }), body: message, url: `#/agents/${agent.id}/settings`, tag: `plafond-${agent.id}` });
  }
  return message;
}
