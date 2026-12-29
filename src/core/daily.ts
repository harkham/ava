// The message of the day: once a day, at the time you choose, a single notification says what is new and what is waiting
// for you, and opens a page (#/daily) where you decide on the spot and answer Ava. Written from the database, without a
// model, so at no cost. If the Briefing agent is installed, its latest text comes first.
import { config } from '../config.ts';
import { countPendingApprovals, listApprovals } from './approvals.ts';
import { compareRun } from './compare.ts';
import { localDay, localTime } from './days.ts';
import { db } from './db.ts';
import { dailyState, notificationPrefs, saveDailyState } from './hive-settings.ts';
import { comebacks } from './corrections.ts';
import { countPendingImprovements, listImprovements } from './improvements.ts';
import { outagesView, pauseOf } from './pauses.ts';
import { isQuiet, listDevices, sendPush, takeHeld } from './push.ts';
import { countPendingQuestions, listQuestions } from './questions.ts';
import { getAgent, listAgents } from './registry.ts';
import { pendingReminders } from './reminders.ts';
import { isAgentRunning } from './runner.ts';
import type { Run } from './runs.ts';
import { nextRunOf, upcomingRuns } from './scheduler.ts';
import { locale, t, tn } from './language.ts';

const BRIEFING = 'briefing';
const HOUR = 3_600_000;
const MAX_HIGHLIGHTS = 3;
/** Ava was off, or quiet hours went on: beyond this delay, the message waits for the next day. */
const LATE_MINUTES = 4 * 60;
/** The message waits this long for the Briefing agent to finish. */
const BRIEFING_MINUTES = 20;
/** What was held during the night waits for the message, if it comes within this time. */
const SOON_MINUTES = 2 * 60;

const nameOf = (id: string) => getAgent(id)?.def?.name ?? id;

/** One line of a report, without its formatting. */
const plain = (line: string) =>
  line.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/^\s*(?:[-+•*]|\d+[.)]|#+|>)\s+/, '').replace(/[*_`|]/g, '').replace(/\s+/g, ' ').trim();
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export interface DailyNews {
  runId: number;
  agentId: string;
  agentName: string;
  status: Run['status'];
  at: string;
  /** How many times it worked since the last message. */
  runs: number;
  /** What its latest report says that the one before did not; without a report before, its first lines. */
  highlights: string[];
  /** Compared with the report before: nothing new. */
  unchanged: boolean;
  error: string | null;
}

function newsSince(since: string): DailyNews[] {
  const rows = db()
    .prepare(
      `SELECT * FROM runs WHERE ended_at > ? AND status IN ('termine', 'erreur') AND dry_run = 0 AND trigger NOT IN ('chat', 'test')
         AND parent_run_id IS NULL AND agent_id != ? ORDER BY id DESC LIMIT 500`,
    )
    .all(since, BRIEFING) as unknown as Run[];
  const byAgent = Map.groupBy(rows, (run) => run.agent_id);
  return [...byAgent.values()].map((runs) => {
    const last = runs[0]!;
    const comparison = compareRun(last.id);
    const added = comparison?.lines?.filter((line) => line.kind === 'ajout').map((line) => plain(line.text)).filter(Boolean);
    const lines = added ?? (last.result ?? '').split('\n').filter((line) => !/^\s*#/.test(line)).map(plain).filter(Boolean);
    return {
      runId: last.id,
      agentId: last.agent_id,
      agentName: nameOf(last.agent_id),
      status: last.status,
      at: last.ended_at!,
      runs: runs.length,
      highlights: last.status === 'termine' ? lines.slice(0, MAX_HIGHLIGHTS).map((line) => cut(line, 200)) : [],
      unchanged: added?.length === 0,
      error: last.error,
    };
  });
}

/** What the page shows. The decisions are read by the page itself: they change while you look at it. */
export function dailyView() {
  const state = dailyState();
  const since = state?.since ?? new Date(Date.now() - 24 * HOUR).toISOString();
  const briefing = db()
    .prepare(
      `SELECT id, result, ended_at FROM runs WHERE agent_id = ? AND status = 'termine' AND dry_run = 0 AND conversation_id IS NULL
         AND trim(coalesce(result, '')) != '' AND ended_at > ? ORDER BY id DESC LIMIT 1`,
    )
    .get(BRIEFING, since) as { id: number; result: string; ended_at: string } | undefined;
  const messages = db()
    .prepare("SELECT id, title, body, url, created_at FROM notifications WHERE topic = 'agent' AND created_at > ? ORDER BY id DESC LIMIT 10")
    .all(since) as Array<{ id: number; title: string; body: string; url: string; created_at: string }>;
  return {
    /** The time you chose; null: no message of the day. */
    time: notificationPrefs().daily,
    sentAt: state?.at ?? null,
    since,
    briefing: briefing ? { runId: briefing.id, text: briefing.result, at: briefing.ended_at } : null,
    briefingInstalled: !!getAgent(BRIEFING),
    news: newsSince(since),
    /** What agents sent you themselves (notifier tool). */
    messages: messages.map(({ created_at: at, ...message }) => ({ ...message, at })),
    next: upcomingRuns(new Date(Date.now() + 24 * HOUR)).flatMap(({ id, at }) => (at[0] ? [{ agentId: id, agentName: nameOf(id), at: at[0] }] : [])).sort((a, b) => a.at.localeCompare(b.at)),
    reminders: pendingReminders(new Date(Date.now() + 24 * HOUR)).map(({ id, text, due_at: at }) => ({ id, text, at })),
    spent: Number(db().prepare('SELECT coalesce(sum(cost_usd), 0) AS cost FROM runs WHERE started_at > ?').get(since)!.cost),
  };
}

const paused = () => listAgents().filter((agent) => agent.def && pauseOf(agent.id) && !pauseOf(agent.id)!.connection).map((agent) => nameOf(agent.id));
const outages = () => outagesView().filter((outage) => outage.lost);

/** The same message as a text: what Ava has in front of her when you answer it. */
export function dailyText(): string {
  const view = dailyView();
  const when = (at: string) => new Date(at).toLocaleString(locale(), { timeZone: config.timezone, dateStyle: 'medium', timeStyle: 'short' });
  const section = (title: string, lines: string[]) => (lines.length ? [`## ${title}`, ...lines.map((line) => `- ${line}`)].join('\n') : '');
  return [
    t('What happened since {since}.', { since: when(view.since) }),
    section(t('Waiting for the user’s decision'), [
      ...listQuestions('en_attente').map((q) => t('Question from {name}: {question}', { name: nameOf(q.agent_id), question: q.question })),
      ...listApprovals('en_attente').map((a) => t('Request #{id} from {name}: {summary}', { id: a.id, name: nameOf(a.agent_id), summary: a.summary ?? a.tool })),
      ...listImprovements().filter((i) => i.status === 'proposed').map((i) => t('{name} proposes a change to its instructions: {explanation}', { name: i.agentName, explanation: i.explanation ?? '' })),
    ]),
    section(t('To fix'), [
      ...outages().map((o) => t('{name} needs reconnecting', { name: o.name })),
      ...paused().map((name) => t('{name} is paused', { name })),
      ...comebacks().map(({ agentName, rules }) => t('{name}, old mistakes that are back: {rules}', { name: agentName, rules: rules.join(' / ') })),
    ]),
    view.briefing ? `## ${t('Briefing')}\n${view.briefing.text.slice(0, 12_000)}` : '',
    section(t('Reports'), view.news.map((n) =>
      t('{name}, run {id}, {at}: {text}', {
        name: n.agentName, id: n.runId, at: when(n.at),
        text: n.error ? t('failed: {error}', { error: cut(n.error, 300) }) : n.unchanged ? t('nothing new') : n.highlights.join(' / ') || t('done'),
      }))),
    section(t('Messages from agents'), view.messages.map((m) => `${m.title}. ${m.body}`)),
    section(t('In the next 24 hours'), [
      ...view.reminders.map((r) => t('Reminder, {at}: {text}', { at: when(r.at), text: r.text })),
      ...view.next.map((n) => `${n.agentName}, ${when(n.at)}`),
    ]),
  ].filter(Boolean).join('\n\n');
}

// ---- The notification

const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/** Minutes since the time chosen for today (negative: not yet); null: no message, or already dealt with today. */
function lateness(at: Date): number | null {
  const time = notificationPrefs().daily;
  if (!time) return null;
  const now = minutes(localTime(at).slice(11));
  const state = dailyState();
  if (!state) {
    // The very first time: not right after an installation or an update, but at the next due time.
    const day = localDay(at);
    saveDailyState({ day: now >= minutes(time) ? day : '', at: null, since: null });
    return now >= minutes(time) ? null : now - minutes(time);
  }
  return state.day === localDay(at) ? null : now - minutes(time);
}

const everyDevice = () => {
  const devices = listDevices();
  return devices.length > 0 && devices.every((device) => device.topics.includes('daily'));
};

/** The message is coming: what was held during the night goes with it, rather than in another notification before. */
export function dailySoon(at = new Date()): boolean {
  const late = lateness(at);
  return late !== null && late >= -SOON_MINUTES && late <= LATE_MINUTES && everyDevice();
}

const briefingAwaited = (at: Date): boolean => {
  const next = nextRunOf(BRIEFING);
  return isAgentRunning(BRIEFING) || (next !== null && Date.parse(next) - at.getTime() < BRIEFING_MINUTES * 60_000);
};

function compose(held: string[], at: Date): { title: string; body: string } | null {
  const state = dailyState();
  const news = newsSince(state?.at ?? new Date(at.getTime() - 24 * HOUR).toISOString());
  const decisions = countPendingApprovals() + countPendingQuestions() + countPendingImprovements();
  const fix = [...outages().map((o) => t('{name} needs reconnecting', { name: o.name })), ...paused().map((name) => t('{name} is paused', { name }))];
  const names = (list: DailyNews[]) => list.slice(0, 4).map((n) => n.agentName).join(', ') + (list.length > 4 ? '…' : '');
  const fresh = news.filter((n) => n.status === 'termine' && !n.unchanged);
  const failed = news.filter((n) => n.status === 'erreur' && !pauseOf(n.agentId));
  const lines = [
    ...fix,
    fresh.length ? t('New: {names}', { names: names(fresh) }) : '',
    failed.length ? t('Failed: {names}', { names: names(failed) }) : '',
    ...held.slice(0, 3),
  ].filter(Boolean);
  if (!decisions && !lines.length) return null;
  return {
    title: decisions ? tn(decisions, 'Your message of the day: {n} decision', 'Your message of the day: {n} decisions') : t('Your message of the day'),
    body: lines.join('\n') || t('Nothing else to report.'),
  };
}

/**
 * Every minute. Sends the message if its time has come: after quiet hours, and once the Briefing agent has finished.
 * Nothing to say: nothing is sent. True if a notification went out.
 */
export async function sendDaily(at = new Date()): Promise<boolean> {
  const late = lateness(at);
  if (late === null || late < 0 || late > LATE_MINUTES || isQuiet(at)) return false;
  if (late < BRIEFING_MINUTES && briefingAwaited(at)) return false;
  const state = dailyState()!;
  const held = everyDevice() ? takeHeld() : [];
  const message = compose(held, at);
  const day = localDay(at);
  // Without anything to say, the page keeps the previous message.
  if (!message) {
    saveDailyState({ ...state, day });
    return false;
  }
  // Saved before sending: a restart in the middle must not repeat it.
  const oldest = new Date(at.getTime() - 7 * 24 * HOUR).toISOString();
  const previous = state.at ?? new Date(at.getTime() - 24 * HOUR).toISOString();
  saveDailyState({ day, at: at.toISOString(), since: previous < oldest ? oldest : previous });
  if (!listDevices().some((device) => device.topics.includes('daily'))) return false;
  await sendPush('daily', { ...message, url: '#/daily', tag: 'daily' });
  return true;
}

/** The time has just been changed: if it is already past today, the next message is tomorrow's. */
export function dailyTimeChanged(at = new Date()): void {
  const time = notificationPrefs().daily;
  const state = dailyState();
  if (!time || !state) return;
  if (minutes(localTime(at).slice(11)) >= minutes(time)) saveDailyState({ ...state, day: localDay(at) });
}
