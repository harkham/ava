// A run's log in “Progress” mode (web/src/pages/Run.tsx): what the agent says and decides, and one line that sums up
// each series of detail steps (requests to Claude, tool calls, their results).
import { t, tn } from './language.ts';

/** What the sorting needs from a log event. */
export interface LogEvent {
  id: number;
  type: string;
  title: string;
  data: unknown;
}

export type ProgressItem<E extends LogEvent> = { type: 'evenement'; event: E } | { type: 'details'; events: E[] };

const dataOf = (event: LogEvent) => (event.data ?? {}) as Record<string, any>;

/** What Claude says in a response (its text blocks). */
export function wordsOf(event: LogEvent): string | null {
  const data = dataOf(event);
  if (event.type === 'reponse_claude') {
    const blocks = Array.isArray(data.content) ? (data.content as Array<Record<string, any>>) : [];
    const text = blocks
      .filter((block) => block.type === 'text')
      .map((block) => String(block.text ?? '').trim())
      .filter(Boolean)
      .join('\n\n');
    return text || null;
  }
  return null;
}

const isDetail = (event: LogEvent) =>
  event.type === 'requete_claude' || event.type === 'appel_outil' || event.type === 'resultat_outil' || (event.type === 'reponse_claude' && !wordsOf(event));

/** The items, in log order: detail steps that follow each other become a single one. */
export function progressItems<E extends LogEvent>(events: E[]): Array<ProgressItem<E>> {
  const elements: Array<ProgressItem<E>> = [];
  for (const event of events) {
    const last = elements.at(-1);
    if (!isDetail(event)) elements.push({ type: 'evenement', event });
    else if (last?.type === 'details') last.events.push(event);
    else elements.push({ type: 'details', events: [event] });
  }
  return elements;
}

/** The summary of a series of detail steps: “carnet_lire (2 times), web_search, 1 failed”. */
export function summarizeDetails(events: LogEvent[]): string {
  const counts = new Map<string, number>();
  for (const event of events) {
    if (event.type !== 'appel_outil') continue;
    const name = String(dataOf(event).name ?? event.title);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const parts = [...counts].map(([name, n]) => (n > 1 ? t('{name} ({n} times)', { name, n }) : name));
  if (parts.length === 0) {
    const requests = events.filter((e) => e.type === 'requete_claude').length;
    parts.push(requests ? tn(requests, '{n} request to the model', '{n} requests to the model') : tn(events.length, '{n} step', '{n} steps'));
  }
  const errors = events.filter((e) => e.type === 'resultat_outil' && dataOf(e).isError).length;
  return `${parts.join(', ')}${errors ? t(', {errors} failed##steps', { errors }) : ''}`;
}
