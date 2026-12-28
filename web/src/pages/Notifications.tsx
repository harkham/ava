import { useEffect, useState } from 'react';
import { pushApi, type PushTopic, type SentNotification } from '../api';
import { EmptyState, ErrorBox, useData } from '../lib';
import { locale, t, tn, tr } from '../language';

const TOPIC_LABEL: Record<PushTopic | 'scenario', string> = {
  daily: t('Message of the day'),
  reminder: t('Reminder'),
  validation: t('Approvals'),
  chat: t('Answer from Ava'),
  erreur: t('Error'),
  agent: t('Message from an agent'),
  // Only for notifications already received: scenarios no longer exist.
  scenario: t('End of a scenario'),
};

const plural = (n: number) => tn(n, '{n} device', '{n} devices');

/**
 * What Ava knows about the sending: whether the push service accepted it or not. She cannot see whether the phone
 * showed it.
 */
function delivery(n: SentNotification): { text: string; tone: string } {
  if (n.held === 1) return { text: t('Held during your quiet hours: it will arrive in a summary'), tone: '' };
  if (n.held === 2) return { text: t('Delivered in the summary after quiet hours'), tone: '' };
  if (n.failed) return { text: n.sent ? t('Sent to {sent}, failed on {failed}', { sent: plural(n.sent), failed: plural(n.failed) }) : t('Sending failed ({failed})', { failed: plural(n.failed) }), tone: 'bad' };
  if (n.sent) return { text: t('Sent to {sent}', { sent: plural(n.sent) }), tone: '' };
  return { text: t('No device subscribed to this topic'), tone: 'warn' };
}

const time = (iso: string) => new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });

/** “Today”, “Yesterday”, “Tuesday 2 December”. */
function dayOf(iso: string): string {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return t('Today');
  if (days === 1) return t('Yesterday');
  return new Date(iso).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
}

export function NotificationsPage({ onSeen }: { onSeen: () => void }) {
  const { data, error } = useData(pushApi.notifications, [], 10_000);
  // “Seen” applies to all devices: a tab left open in the background must not mark anything.
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  // Those not yet seen when they arrived on screen: highlighted as long as the page stays open, even after they are
  // marked as seen (the refresh returns them as read).
  const [fresh, setFresh] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => {
    const unread = (data ?? []).filter((n) => !n.read_at).map((n) => n.id);
    if (!visible || unread.length === 0) return;
    setFresh((previous) => new Set([...previous, ...unread]));
    // After they are displayed, and up to the last one displayed: a notification that arrived in the meantime is still
    // to be seen.
    pushApi.markRead(Math.max(...unread)).then(onSeen, () => undefined);
  }, [data, visible]);

  const [topic, setTopic] = useState<PushTopic>();
  const topics = (Object.keys(TOPIC_LABEL) as PushTopic[]).filter((t) => data?.some((n) => n.topic === t));
  const days = new Map<string, SentNotification[]>();
  for (const n of data ?? []) {
    if (topic && n.topic !== topic) continue;
    const day = dayOf(n.created_at);
    days.set(day, [...(days.get(day) ?? []), n]);
  }

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>{t('Notifications')}</h1>
          <p className="lead">{t('What Ava sent you, even if your phone did not show it. The last 200.')}</p>
        </div>
      </header>
      <ErrorBox message={error} />
      {data?.length === 0 && (
        <EmptyState icon="bell" title={t('No notifications yet')}>
          {t('Messages from your agents, actions to approve and errors will appear here as soon as they are sent.')}
        </EmptyState>
      )}
      {data && data.length > 0 && (
        <>
          {topics.length > 1 && (
            <div className="notif-filters" role="group" aria-label={t('Topic')}>
              <button className="small-button" aria-pressed={!topic} onClick={() => setTopic(undefined)}>
                {t('All##notes')}
              </button>
              {topics.map((choice) => (
                <button key={choice} className="small-button" aria-pressed={topic === choice} onClick={() => setTopic(choice)}>
                  {TOPIC_LABEL[choice]} <span className="muted">{data.filter((n) => n.topic === choice).length}</span>
                </button>
              ))}
            </div>
          )}
          {[...days].map(([day, list]) => (
        <section key={day}>
        <h2 className="notif-day">{day}</h2>
        <ol className="notif-list">
          {list.map((n) => {
            const sent = delivery(n);
            return (
              <li key={n.id} className={fresh.has(n.id) ? 'notif fresh' : 'notif'}>
                <a href={n.url}>
                  <span className="notif-head">
                    <span>
                      {TOPIC_LABEL[n.topic] ?? n.topic}
                      {fresh.has(n.id) && <span className="badge honey">{t('New')}</span>}
                      {n.repeats > 0 && <span className="badge muted" title={t('The same message, not sent again')}>{t('repeated {repeats} times', { repeats: n.repeats })}</span>}
                    </span>
                    <time dateTime={n.created_at}>{time(n.created_at)}</time>
                  </span>
                  <strong className="notif-title">{n.title}</strong>
                  {n.body && <span className="notif-body">{n.body}</span>}
                  <span className={`notif-delivery ${sent.tone}`}>{sent.text}</span>
                </a>
              </li>
            );
          })}
        </ol>
        </section>
          ))}
        </>
      )}
      {data && data.length > 0 && (
        <p className="muted small notif-note">
          {tr('“Sent” means that your browser’s notification service accepted it: Ava cannot see any further. If a sent notification did not arrive, check your phone’s notification settings. What each device receives is chosen in <a>Settings</a>, like your quiet hours.', { a: (x) => <a href="#/settings/notifications">{x}</a> })}
        </p>
      )}
    </>
  );
}
