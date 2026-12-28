// The reminders (src/core/reminders.ts): the one whose notification you just opened, with “again in…”, those that are
// waiting, and a form for when you would rather not ask Ava.
import { useState } from 'react';
import { remindersApi, type Reminder, type ReminderChannel, type RemindersView } from '../api';
import { dateTime, ErrorBox, Icon, useData } from '../lib';
import { locale, t, tr } from '../language';

const CHANNEL: Record<ReminderChannel, string> = { notification: t('Notification'), sms: t('Notification and SMS'), call: t('Notification and call') };
const AGAIN = [
  [10, t('In 10 minutes')],
  [60, t('In 1 hour')],
  [24 * 60, t('In 24 hours')],
] as const;

const when = (iso: string) => new Date(iso).toLocaleString(locale(), { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
/** What the date field reads: the time of this device, without its zone. */
const fieldValue = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
/** In an hour, on the hour. */
const soon = () => fieldValue(new Date(Math.ceil((Date.now() + 3_600_000) / 3_600_000) * 3_600_000));

export function RemindersPage({ focus }: { focus?: number }) {
  const { data: read, error: readError } = useData(remindersApi.list, [], 15_000);
  // What an action returns is newer than the last reading, until the next one.
  const [changed, setChanged] = useState<{ after: RemindersView | undefined; view: RemindersView }>();
  const data = changed && changed.after === read ? changed.view : read;
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>();
  const act = async (action: () => Promise<RemindersView>, message?: string): Promise<boolean> => {
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    try {
      setChanged({ after: read, view: await action() });
      setDone(message);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  if (!data) return readError ? <ErrorBox message={readError} /> : <p className="muted">{t('Loading…')}</p>;
  const opened = focus === undefined ? undefined : [...data.sent, ...data.pending].find((r) => r.id === focus);
  const remove = (reminder: Reminder) => act(() => remindersApi.remove(reminder.id));
  return (
    <div className="reminders">
      <header className="page-head hex-field">
        <div>
          <a className="crumb" href="#/calendar">
            <Icon name="back" size={16} />
            {t('Calendar')}
          </a>
          <h1>{t('Reminders')}</h1>
          <p className="lead">{tr('In the <a>chat</a>, tell Ava “Remind me to…”. The notification arrives at the time you chose, even during your quiet hours.', { a: (x) => <a href="#/chat">{x}</a> })}</p>
        </div>
      </header>
      <ErrorBox message={error ?? readError} />
      {done && <p className="notice" role="status">{done}</p>}
      {!data.reachable && (
        <a className="attention" href="#/settings/notifications">
          <Icon name="bell" />
          <span>{t('No device receives the reminders: they only show here.')}</span>
          <span className="attention-cta">{t('Turn on notifications')}</span>
        </a>
      )}

      {opened && (
        <section className="panel reminder-open">
          <span className="muted small">{when(opened.due_at)}</span>
          <strong>{opened.text}</strong>
          {opened.problem && <span className="bad-text small">{opened.problem}</span>}
          {opened.notified_at && (
            <div className="row" role="group" aria-label={t('Remind me again')}>
              <span className="muted small">{t('Remind me again')}</span>
              {AGAIN.map(([minutes, label]) => (
                <button key={minutes} disabled={busy} onClick={() => act(() => remindersApi.add({ text: opened.text, channel: opened.channel, inMinutes: minutes }), t('Noted: Ava will remind you again.'))}>
                  {label}
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      <section>
        <h2 className="section-title">{t('Waiting')}</h2>
        {data.pending.length === 0 && <p className="muted">{t('No reminder is waiting.')}</p>}
        {data.pending.map((r) => (
          <Row key={r.id} reminder={r} busy={busy} onRemove={() => remove(r)} />
        ))}
      </section>

      <NewReminder channels={data.channels} busy={busy} onAdd={(reminder) => act(() => remindersApi.add(reminder), t('Reminder added.'))} />

      {data.sent.length > 0 && (
        <section>
          <h2 className="section-title">{t('Sent')}</h2>
          {data.sent.map((r) => (
            <Row key={r.id} reminder={r} busy={busy} onRemove={() => remove(r)} />
          ))}
        </section>
      )}
    </div>
  );
}

function Row({ reminder: r, busy, onRemove }: { reminder: Reminder; busy: boolean; onRemove: () => void }) {
  return (
    <div className="today-row reminder-row">
      <div>
        {r.notified_at ? <a href={`#/reminders/${r.id}`}>{r.text}</a> : <strong>{r.text}</strong>}
        <small title={dateTime(r.due_at)}>
          {when(r.due_at)}
          {r.channel !== 'notification' && ` · ${CHANNEL[r.channel]}`}
        </small>
        {r.problem && <small className="bad-text">{r.problem}</small>}
      </div>
      <button className="ghost icon-only" disabled={busy} onClick={onRemove} aria-label={t('Delete the reminder “{text}”', { text: r.text })} title={t('Delete')}>
        <Icon name="close" size={17} />
      </button>
    </div>
  );
}

function NewReminder({ channels, busy, onAdd }: {
  channels: RemindersView['channels'];
  busy: boolean;
  onAdd: (reminder: { text: string; channel: ReminderChannel; at: string }) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [at, setAt] = useState(soon);
  const [channel, setChannel] = useState<ReminderChannel>('notification');
  const offered = (['notification', ...(channels.sms ? ['sms'] : []), ...(channels.call ? ['call'] : [])] as ReminderChannel[]);
  return (
    <form
      className="panel form compact-form"
      onSubmit={(e) => {
        e.preventDefault();
        void onAdd({ text: text.trim(), channel, at: new Date(at).toISOString() }).then((added) => {
          if (!added) return;
          setText('');
          setAt(soon());
        });
      }}
    >
      <h2>{t('Add a reminder')}</h2>
      <label className="field">
        {t('What to remember')}
        <input value={text} onChange={(e) => setText(e.target.value)} maxLength={300} required placeholder={t('e.g. Take out the bins')} />
      </label>
      <div className="row form-pair with-action">
        <label className="field">
          {t('When')}
          <input type="datetime-local" value={at} min={fieldValue(new Date())} onChange={(e) => setAt(e.target.value)} required />
        </label>
        {offered.length > 1 && (
          <label className="field">
            {t('How')}
            <select value={channel} onChange={(e) => setChannel(e.target.value as ReminderChannel)}>
              {offered.map((c) => (
                <option key={c} value={c}>{CHANNEL[c]}</option>
              ))}
            </select>
          </label>
        )}
        <button className="primary" type="submit" disabled={busy || !text.trim() || !at}>
          {t('Add')}
        </button>
      </div>
    </form>
  );
}
