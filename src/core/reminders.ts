// Reminders: a sentence at a given time, once. For something that comes back, there are agents. The notification always
// goes out, even during quiet hours: you chose the time. An SMS or a call to your own phone can be added; it leaves at
// the time without asking, since you approved it (or let it leave) when the reminder was set (src/tools/reminders.ts).
import { StillWaiting } from './approvals.ts';
import { localTime, momentOf, weekday } from './days.ts';
import { db, now } from './db.ts';
import { checkCall, checkSms, placeCall, sendSms, type CallRequest } from './phone.ts';
import { listDevices, sendPush, type PushMessage } from './push.ts';
import { t } from './language.ts';

export const CHANNELS = ['notification', 'sms', 'call'] as const;
export type ReminderChannel = (typeof CHANNELS)[number];

export interface Reminder {
  id: number;
  /** Null: you wrote it on its page. */
  agent_id: string | null;
  text: string;
  due_at: string;
  channel: ReminderChannel;
  created_at: string;
  notified_at: string | null;
  /** The SMS or the call was tried too, or there is none. */
  done_at: string | null;
  problem: string | null;
}

export const MAX_TEXT = 300;
/** An agent that loops does not fill your days. */
const MAX_PENDING = 100;
/** The last ones sent, kept to be set again; the oldest are erased. */
const KEPT = 50;
const MAX_DAYS_AHEAD = 730;
/** Ava was off at the time: beyond this, the notification says so, and neither an SMS nor a call comes late. */
const LATE_MS = 60 * 60_000;
/** The line is busy, or a service does not answer: what did not go out is tried again until then. */
const RETRY_MS = 15 * 60_000;

const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

/** “monday 2026-12-28 09:30”, for a model. */
export const spokenTime = (at: Date): string => `${weekday(localTime(at).slice(0, 10))} ${localTime(at)}`;

export interface Wanted {
  text: string;
  channel: ReminderChannel;
  due: Date;
}

/**
 * When a reminder is due: “2026-12-28 09:30” in your time zone, or a number of minutes from the request (which you may
 * have approved later).
 */
export function dueTime(at: string | undefined, inMinutes: number | undefined, from = new Date()): Date {
  if (at !== undefined && inMinutes === undefined) return momentOf(at.slice(0, 10), at.slice(11));
  if (at === undefined && inMinutes !== undefined) return new Date(from.getTime() + inMinutes * 60_000);
  throw badRequest(t('Give a date and a time, or a number of minutes.'));
}

const callFor = (text: string): CallRequest => ({
  number: 'me',
  callee: t('Reminder'),
  opening: t('Here is your reminder: {text}', { text }),
  goal: t('You are calling the person you work for, to remind them of this: {text}\nMake sure they heard it, repeat it if they ask, then say goodbye. You have nothing else to do or to say.', { text }),
});

/** Checks a reminder before it is proposed or set: the time, and whether the SMS or the call will be able to leave. */
export function checkReminder(wanted: Wanted): void {
  const ahead = wanted.due.getTime() - Date.now();
  if (ahead <= 0) throw badRequest(t('This time has passed: it is {now}.', { now: spokenTime(new Date()) }));
  if (ahead > MAX_DAYS_AHEAD * 86_400_000) throw badRequest(t('Two years ahead at most.'));
  if (wanted.channel === 'sms') checkSms({ number: 'me', text: wanted.text });
  if (wanted.channel === 'call') checkCall(callFor(wanted.text));
  const { n } = db().prepare('SELECT count(*) AS n FROM reminders WHERE notified_at IS NULL').get() as { n: number };
  if (n >= MAX_PENDING) throw badRequest(t('{n} reminders are already waiting: delete some first.', { n }));
}

export function setReminder(wanted: Wanted, agentId: string | null): Reminder {
  checkReminder(wanted);
  const { lastInsertRowid } = db()
    .prepare('INSERT INTO reminders (agent_id, text, due_at, channel, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(agentId, wanted.text, wanted.due.toISOString(), wanted.channel, now());
  return getReminder(Number(lastInsertRowid))!;
}

export const getReminder = (id: number): Reminder | undefined => db().prepare('SELECT * FROM reminders WHERE id = ?').get(id) as Reminder | undefined;
export const pendingReminders = (until?: Date): Reminder[] =>
  db().prepare('SELECT * FROM reminders WHERE notified_at IS NULL AND due_at <= ? ORDER BY due_at, id').all(until?.toISOString() ?? '9999') as unknown as Reminder[];
export const sentReminders = (limit = KEPT): Reminder[] =>
  db().prepare('SELECT * FROM reminders WHERE notified_at IS NOT NULL ORDER BY notified_at DESC, id DESC LIMIT ?').all(limit) as unknown as Reminder[];

/** Erases a reminder, sent or not. False: it was not there. */
export const deleteReminder = (id: number): boolean => Number(db().prepare('DELETE FROM reminders WHERE id = ?').run(id).changes) > 0;

/** Does a device show the reminders? Otherwise, only the Notifications page keeps them. */
export const remindersReachYou = (): boolean => listDevices().some((device) => device.topics.includes('reminder'));

/** Several times a minute: the notifications of what is due, all of them first, then the SMS and the calls. */
export async function sendDueReminders(at = new Date()): Promise<void> {
  const due = (condition: string) =>
    db().prepare(`SELECT * FROM reminders WHERE due_at <= ? AND ${condition} ORDER BY due_at, id`).all(at.toISOString()) as unknown as Reminder[];
  const each = async (list: Reminder[], send: (reminder: Reminder) => Promise<void>) => {
    // One that fails must not hold back the others.
    for (const reminder of list) await send(reminder).catch((error) => console.error('[reminders]', error));
  };
  await each(due('notified_at IS NULL'), (reminder) => notifyReminder(reminder, at));
  await each(due('notified_at IS NOT NULL AND done_at IS NULL'), (reminder) => reach(reminder, at));
  await notifyAgain(at);
  db().prepare('DELETE FROM reminders WHERE done_at IS NOT NULL AND id NOT IN (SELECT id FROM reminders WHERE done_at IS NOT NULL ORDER BY done_at DESC, id DESC LIMIT ?)').run(KEPT);
}

const pageOf = (reminder: Reminder) => ({ url: `#/reminders/${reminder.id}`, urgent: true });

/** The notifications that no device received, because their service did not answer. In memory: a restart forgets them. */
const undelivered = new Map<number, { message: PushMessage; until: number }>();

async function notifyAgain(at: Date): Promise<void> {
  for (const [id, { message, until }] of undelivered) {
    let arrived = false;
    // Device by device: the notification is already on the Notifications page.
    for (const device of listDevices()) {
      if (device.topics.includes('reminder') && (await sendPush(null, message, device.id)).sent > 0) arrived = true;
    }
    if (arrived || at.getTime() >= until) undelivered.delete(id);
    if (!arrived && at.getTime() >= until) db().prepare('UPDATE reminders SET problem = ? WHERE id = ?').run(t('No device received the notification.'), id);
  }
}

async function notifyReminder(reminder: Reminder, at: Date): Promise<void> {
  const late = at.getTime() - Date.parse(reminder.due_at) > LATE_MS;
  const skipped = late && reminder.channel !== 'notification';
  // Marked before sending: a restart in the middle must not repeat it.
  db()
    .prepare('UPDATE reminders SET notified_at = ?, done_at = ?, problem = ? WHERE id = ?')
    .run(at.toISOString(), late || reminder.channel === 'notification' ? at.toISOString() : null, skipped ? t('Ava was off at the time: only the notification went out.') : null, reminder.id);
  const message: PushMessage = {
    title: late ? t('Reminder, planned on {date}', { date: localTime(new Date(reminder.due_at)) }) : t('Reminder'),
    body: reminder.text,
    tag: `reminder-${reminder.id}`,
    ...pageOf(reminder),
  };
  const { sent, failed } = await sendPush('reminder', message);
  if (failed > 0 && sent === 0) undelivered.set(reminder.id, { message, until: at.getTime() + RETRY_MS });
}

/** The SMS or the call that goes with the notification. */
async function reach(reminder: Reminder, at: Date): Promise<void> {
  const save = (doneAt: string | null, problem: string | null) => db().prepare('UPDATE reminders SET done_at = ?, problem = ? WHERE id = ?').run(doneAt, problem, reminder.id);
  // Marked before too: after a cut in the middle, the phone does not ring twice.
  save(at.toISOString(), null);
  try {
    if (reminder.channel === 'sms') await sendSms({ number: 'me', text: reminder.text }, { agentId: reminder.agent_id, runId: null });
    else await placeCall(callFor(reminder.text), { agentId: reminder.agent_id, runId: null, approvalId: null, reminderId: reminder.id });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // Nothing went out (another call in progress, a service that does not answer): it is worth another try.
    if (error instanceof StillWaiting && at.getTime() - Date.parse(reminder.due_at) < RETRY_MS) {
      save(null, reason);
      return;
    }
    save(at.toISOString(), reason);
    await sendPush('reminder', {
      title: reminder.channel === 'sms' ? t('The SMS of your reminder did not go out') : t('The call of your reminder did not go out'),
      body: `${reminder.text}\n${reason}`,
      tag: `reminder-${reminder.id}-problem`,
      ...pageOf(reminder),
    });
  }
}
