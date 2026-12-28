// When to notify your phone. This listens to the log of the runs (journalBus) rather than scattering calls through the
// code: an action put in “Approvals”, a reply from Ava while you are elsewhere, a scheduled agent that failed. The
// notifier tool (src/tools/notifier.ts) also lets an agent notify you itself.
import { countPendingApprovals, getApproval } from './approvals.ts';
import { journalBus, type RunEvent } from './journal.ts';
import { improveAfterPause } from './improvements.ts';
import { afterFailure } from './pauses.ts';
import { notify } from './push.ts';
import { getAgent } from './registry.ts';
import { getRun } from './runs.ts';
import { t } from './language.ts';

const agentName = (id: string) => getAgent(id)?.def?.name ?? id;

// The conversations open on screen: the Chat page reports it on every refresh, as long as it is visible. A reply that
// arrives while you are looking at it needs no notification.
const viewed = new Map<number, number>();
const VIEW_WINDOW_MS = 4000;
export function markConversationViewed(id: number): void {
  viewed.set(id, Date.now());
}
const isViewed = (id: number) => Date.now() - (viewed.get(id) ?? 0) < VIEW_WINDOW_MS;

/** A readable excerpt of a Markdown text, for the body of a notification. */
function excerpt(text: string, max = 160): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`#>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}

function onEvent(event: RunEvent): void {
  const data = (event.data ?? {}) as Record<string, unknown>;

  // An action is waiting for your decision. A single notification for all of them (same tag): it gives the number
  // waiting.
  if (event.type === 'validation' && typeof data.approvalId === 'number') {
    // It leaves by itself, because you have just asked for it: nothing to decide.
    if (data.direct) return;
    const approval = getApproval(data.approvalId);
    if (!approval) return;
    const pending = countPendingApprovals();
    notify('validation', {
      title: pending > 1 ? t('{pending} actions are waiting for your decision', { pending }) : t('{agent_id} is waiting for your decision', { agent_id: agentName(approval.agent_id) }),
      body: approval.summary ?? approval.tool,
      url: '#/approvals',
      tag: 'validations',
    });
    return;
  }

  if (event.type !== 'fin' && event.type !== 'erreur') return;
  const run = getRun(event.run_id);
  if (!run) return;

  // Ava replied (or failed) in a conversation you are not looking at.
  if (run.trigger === 'chat' && run.conversation_id !== null && !isViewed(run.conversation_id)) {
    const ok = run.status === 'termine';
    notify('chat', {
      title: ok ? t('{agent_id} answered', { agent_id: agentName(run.agent_id) }) : t('{agent_id} could not answer', { agent_id: agentName(run.agent_id) }),
      body: excerpt((ok ? run.result : run.error) ?? '') || excerpt(run.task),
      url: `#/chat/${run.conversation_id}`,
      tag: `chat-${run.conversation_id}`,
    });
    return;
  }

  // An agent started on its own (schedule, something new, external call) failed: nobody saw it.
  if (['planifie', 'nouveaute', 'webhook'].includes(run.trigger) && run.status === 'erreur') {
    const tell = () =>
      notify('erreur', {
        title: t('{agent_id}: error', { agent_id: agentName(run.agent_id) }),
        body: excerpt(run.error ?? t('Unknown error')),
        url: `#/runs/${run.id}`,
        tag: `run-${run.id}`,
      });
    if (run.trigger === 'webhook') return tell();
    // A connection that is cut, or several failures in a row: the notification says that instead, once.
    void afterFailure(run).then(
      (handled) => {
        if (!handled) tell();
        improveAfterPause(run);
      },
      (error) => {
        console.error('[pauses]', error);
        tell();
      },
    );
  }
}

let started = false;
export function startNotifications(): void {
  if (started) return;
  started = true;
  journalBus.on('event', (event) => {
    try {
      onEvent(event);
    } catch (error) {
      console.error('[notifications]', error);
    }
  });
}
