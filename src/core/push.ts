// Notifications on your phone, with Web Push, the browser standard.
//
// Your browser subscribes (Settings page) and gives an address at its push service (Google for Chrome). Ava sends each
// notification there, end-to-end encrypted with the subscription's keys: Google passes it on without being able to read
// it. Ava signs what she sends with a VAPID key pair, created on first use and stored in the vault. Only the server's
// outgoing HTTPS is used: nothing to open to the outside.
import { createHash } from 'node:crypto';
import webpush from 'web-push';
import { db, now, parseJson } from './db.ts';
import { config } from '../config.ts';
import { notificationPrefs } from './hive-settings.ts';
import { getSecret, setSecret } from './vault.ts';
import { language, t, tn } from './language.ts';

export type PushTopic = 'daily' | 'reminder' | 'validation' | 'chat' | 'erreur' | 'agent';

export const TOPICS: Array<{ id: PushTopic; label: string }> = [
  { id: 'daily', label: 'The message of the day' },
  { id: 'reminder', label: 'Your reminders, even during quiet hours' },
  { id: 'validation', label: 'Actions to approve' },
  { id: 'chat', label: 'Ava’s answers, when you are not in the conversation' },
  { id: 'erreur', label: 'Errors from scheduled agents' },
  { id: 'agent', label: 'Messages from agents (notifier tool) and call reports' },
];

/** What the phone's service worker receives (web/public/sw.js). */
export interface PushMessage {
  title: string;
  body: string;
  /** Page of Ava opened on tap, e.g. “#/approvals”. */
  url: string;
  /** A notification with the same tag replaces the previous one instead of piling up. */
  tag?: string;
  /** Sent even during quiet hours. */
  urgent?: boolean;
  /** Buttons under the message, each with its page. Not every device shows them: a tap must be enough. */
  actions?: Array<{ title: string; url: string }>;
}

/** A notification sent, kept for the Notifications page. */
export interface SentNotification {
  id: number;
  topic: PushTopic;
  title: string;
  body: string;
  url: string;
  /** Devices whose push service (Google for Chrome) accepted the notification: Ava cannot see any further. */
  sent: number;
  failed: number;
  /** 1: held during your quiet hours; 2: arrived later in the summary. */
  held: number;
  /** How many times the same one came back afterwards, without being sent again. */
  repeats: number;
  created_at: string;
  read_at: string | null;
}

/** Beyond this, the oldest are erased. */
const KEPT_NOTIFICATIONS = 200;

export interface PushDevice {
  id: string;
  label: string;
  topics: PushTopic[];
  created_at: string;
  last_success_at: string | null;
  last_error: string | null;
}

// The “contact” required by the VAPID standard, passed on to the push service. By default a neutral address, to reveal
// nothing about you; HIVE_PUSH_CONTACT (mailto: or https:) lets you give a real one.
const CONTACT = process.env.HIVE_PUSH_CONTACT || 'mailto:notifications@hive.invalid';

function vapidKeys(): { publicKey: string; privateKey: string } {
  const publicKey = getSecret('push.vapid_public');
  const privateKey = getSecret('push.vapid_private');
  if (publicKey && privateKey) return { publicKey, privateKey };
  const keys = webpush.generateVAPIDKeys();
  setSecret('push.vapid_public', keys.publicKey);
  setSecret('push.vapid_private', keys.privateKey);
  return keys;
}

/** The public key the browser asks for in order to subscribe. */
export const pushPublicKey = (): string => vapidKeys().publicKey;

export const deviceId = (endpoint: string): string => createHash('sha256').update(endpoint).digest('hex').slice(0, 16);

type Row = Omit<PushDevice, 'topics'> & { topics: string; endpoint: string; p256dh: string; auth: string };
const toDevice = ({ endpoint: _e, p256dh: _p, auth: _a, topics, ...rest }: Row): PushDevice => ({
  ...rest,
  // Without the topics that no longer exist: the settings page sends the list back as is.
  topics: (parseJson<PushTopic[]>(topics) ?? []).filter((topic) => TOPICS.some((known) => known.id === topic)),
});

export function listDevices(): PushDevice[] {
  return (db().prepare('SELECT * FROM push_devices ORDER BY created_at').all() as unknown as Row[]).map(toDevice);
}

export function saveDevice(input: {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  label: string;
  topics: PushTopic[];
}): PushDevice {
  const id = deviceId(input.endpoint);
  db()
    .prepare(
      `INSERT INTO push_devices (id, endpoint, p256dh, auth, label, topics, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label, topics = excluded.topics`,
    )
    .run(id, input.endpoint, input.keys.p256dh, input.keys.auth, input.label, JSON.stringify(input.topics), now());
  return listDevices().find((d) => d.id === id)!;
}

export function setDeviceTopics(id: string, topics: PushTopic[]): void {
  const { changes } = db().prepare('UPDATE push_devices SET topics = ? WHERE id = ?').run(JSON.stringify(topics), id);
  if (!changes) throw new Error(t('Device not found'));
}

export function deleteDevice(id: string): void {
  db().prepare('DELETE FROM push_devices WHERE id = ?').run(id);
}

// The actual sending. Tests can replace it, to send nothing.
type Sender = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: webpush.RequestOptions,
) => Promise<unknown>;
let sender: Sender = (subscription, payload, options) => webpush.sendNotification(subscription, payload, options);
export function setPushSender(next: Sender): void {
  sender = next;
}

export interface SendResult {
  sent: number;
  failed: number;
  /** Held until the end of quiet hours. */
  held?: boolean;
  /** The same one was sent recently: only counted. */
  repeated?: boolean;
}

/** Are we in quiet hours? (“22:00” to “07:00” goes past midnight.) */
export function isQuiet(at = new Date()): boolean {
  const { quiet } = notificationPrefs();
  if (!quiet || quiet.from === quiet.to) return false;
  const time = new Intl.DateTimeFormat('fr-FR', { timeZone: config.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  return quiet.from < quiet.to ? time >= quiet.from && time < quiet.to : time >= quiet.from || time < quiet.to;
}

const REPEAT_MS = 6 * 3_600_000;

/**
 * The same error or the same message from an agent, less than 6 hours ago: counted on the first one, which leads to the
 * latest.
 */
function repeatedNotification(topic: PushTopic, message: PushMessage): boolean {
  if (!notificationPrefs().group || message.urgent || (topic !== 'erreur' && topic !== 'agent')) return false;
  const { changes } = db()
    .prepare(
      `UPDATE notifications SET repeats = repeats + 1, url = ? WHERE id = (
         SELECT id FROM notifications WHERE topic = ? AND title = ? AND body = ? AND created_at > ? ORDER BY id DESC LIMIT 1)`,
    )
    .run(message.url, topic, message.title, message.body, new Date(Date.now() - REPEAT_MS).toISOString());
  return Number(changes) > 0;
}

/** What was held and not seen yet, as titles: the message of the day includes it (daily.ts), so no summary follows. */
export function takeHeld(): string[] {
  const rows = db().prepare('SELECT title FROM notifications WHERE held = 1 AND read_at IS NULL ORDER BY id').all() as Array<{ title: string }>;
  db().prepare('UPDATE notifications SET held = 2 WHERE held = 1').run();
  return rows.map((row) => row.title);
}

/** Quiet hours over: a single summary of what was held, to each device according to its topics. */
export async function flushHeld(): Promise<number> {
  if (isQuiet()) return 0;
  const rows = db().prepare('SELECT * FROM notifications WHERE held = 1 ORDER BY id').all() as unknown as SentNotification[];
  if (rows.length === 0) return 0;
  // Marked before sending: a restart in the middle must not repeat the summary.
  db().prepare('UPDATE notifications SET held = 2 WHERE held = 1').run();
  const unread = rows.filter((n) => !n.read_at);
  for (const device of listDevices()) {
    const mine = unread.filter((n) => device.topics.includes(n.topic));
    if (mine.length === 0) continue;
    const errors = mine.filter((n) => n.topic === 'erreur').length;
    const first = mine[0]!;
    await sendPush(
      null,
      mine.length === 1
        ? { title: first.title, body: first.body, url: first.url, tag: 'resume' }
        : {
            title: t('{n} notifications during your quiet hours{extra}', { n: mine.length, extra: errors ? tn(errors, ', including {n} error', ', including {n} errors') : '' }),
            body: mine.slice(0, 4).map((n) => n.title).join('\n') + (mine.length > 4 ? t('\nand {n} more', { n: mine.length - 4 }) : ''),
            url: '#/notifications',
            tag: 'resume',
          },
      device.id,
    );
  }
  return rows.length;
}

/** Sends to each device subscribed to this topic (or to a single device). An expired subscription is forgotten. */
export async function sendPush(topic: PushTopic | null, message: PushMessage, onlyDevice?: string): Promise<SendResult> {
  if (!onlyDevice && topic !== null) {
    if (repeatedNotification(topic, message)) return { sent: 0, failed: 0, repeated: true };
    // A decision being waited for blocks an agent: it is always sent.
    if (isQuiet() && !message.urgent && topic !== 'validation') {
      recordNotification(topic, message, true);
      return { sent: 0, failed: 0, held: true };
    }
  }
  // Kept in Ava before anything is sent, even with no device subscribed to this topic; a device's test notification is
  // not.
  const recorded = onlyDevice || topic === null ? null : recordNotification(topic, message);
  const rows = (db().prepare('SELECT * FROM push_devices').all() as unknown as Row[]).filter((row) =>
    onlyDevice ? row.id === onlyDevice : topic !== null && (parseJson<PushTopic[]>(row.topics) ?? []).includes(topic),
  );
  if (rows.length === 0) return { sent: 0, failed: 0 };

  const { publicKey, privateKey } = vapidKeys();
  const options: webpush.RequestOptions = {
    vapidDetails: { subject: CONTACT, publicKey, privateKey },
    TTL: 6 * 3600, // kept 6 hours by the push service if the phone is off
    // High priority for what is waiting for the user now: with normal priority, Android can hold the notification as
    // long as the phone is asleep (seen with a message from the Spending agent, never displayed).
    urgency: topic === 'chat' || topic === 'erreur' ? 'normal' : 'high',
  };
  // The language, so that the phone reads it with the right voice.
  const payload = JSON.stringify({ ...message, lang: language() });
  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      await sender({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, payload, options);
      db().prepare('UPDATE push_devices SET last_success_at = ?, last_error = NULL WHERE id = ?').run(now(), row.id);
      sent++;
    } catch (error) {
      failed++;
      const status = (error as { statusCode?: number }).statusCode;
      const text = error instanceof Error ? error.message : String(error);
      // In the logs too: last_error is erased the next time sending succeeds.
      console.error(t('[notifications] “{title}” not delivered to {label}: {x}', { title: message.title, label: row.label, x: `${status ?? ''} ${text}`.trim() }));
      // 404 or 410: the subscription no longer exists (notifications turned off, app uninstalled).
      if (status === 404 || status === 410) deleteDevice(row.id);
      else db().prepare('UPDATE push_devices SET last_error = ? WHERE id = ?').run(`${status ?? ''} ${text}`.trim(), row.id);
    }
  }
  if (recorded !== null) db().prepare('UPDATE notifications SET sent = ?, failed = ? WHERE id = ?').run(sent, failed, recorded);
  return { sent, failed };
}

function recordNotification(topic: PushTopic, message: PushMessage, held = false): number {
  const { lastInsertRowid } = db()
    .prepare('INSERT INTO notifications (topic, title, body, url, held, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(topic, message.title, message.body, message.url, held ? 1 : 0, now());
  const id = Number(lastInsertRowid);
  db().prepare('DELETE FROM notifications WHERE id <= ?').run(id - KEPT_NOTIFICATIONS);
  return id;
}

export function listNotifications(): SentNotification[] {
  return db().prepare('SELECT * FROM notifications ORDER BY id DESC').all() as unknown as SentNotification[];
}

export function countUnreadNotifications(): number {
  return (db().prepare('SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL').get() as { n: number }).n;
}

/** Up to the last one displayed: a notification that arrived in the meantime stays unread. */
export function markNotificationsRead(upTo: number): void {
  db().prepare('UPDATE notifications SET read_at = ? WHERE read_at IS NULL AND id <= ?').run(now(), upTo);
}

/** Sends without waiting: a failed notification must never make what triggered it fail. */
export function notify(topic: PushTopic, message: PushMessage): void {
  sendPush(topic, message).catch((error) => console.error('[notifications]', error));
}
