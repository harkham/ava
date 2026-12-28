// The calendar: what the agents did, what they will do according to their schedules, and your reminders, day by day.
import { useState } from 'react';
import { activityApi } from '../api';
import { dayKey, entriesByDay, monthGrid, type DayEntry } from '../calendar';
import { EmptyState, ErrorBox, Icon, STATUS, useData } from '../lib';
import { locale, t } from '../language';

/** From Monday to Sunday: 1 January 2024 was a Monday. */
const DAYS = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(locale(), { weekday: 'short' }));
const SHOWN = 4;
const time = (iso: string) => new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
const tone = (entry: DayEntry) => (entry.planned ? 'planned' : STATUS[entry.status!].tone);

export function CalendarPage() {
  const today = new Date();
  const [month, setMonth] = useState({ year: today.getFullYear(), month: today.getMonth() });
  const [selected, setSelected] = useState(dayKey(today));
  const grid = monthGrid(month.year, month.month);
  const last = grid.at(-1)!;
  const { data, error } = useData(
    () => activityApi.calendar(grid[0]!, new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1)),
    [month.year, month.month],
    30_000,
  );
  const days = data ? entriesByDay(data) : new Map<string, DayEntry[]>();
  const shift = (by: number) => {
    const next = new Date(month.year, month.month + by, 1);
    setMonth({ year: next.getFullYear(), month: next.getMonth() });
    const isNow = next.getFullYear() === today.getFullYear() && next.getMonth() === today.getMonth();
    setSelected(dayKey(isNow ? today : next));
  };
  const title = new Date(month.year, month.month, 1).toLocaleDateString(locale(), { month: 'long', year: 'numeric' });
  const chosen = days.get(selected) ?? [];
  const chosenDate = new Date(`${selected}T12:00:00`);

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>{t('Calendar')}</h1>
          <p className="lead">{t('What your agents have done, what they will do on their schedules, and your reminders. Chat and handed-over tasks not included.')}</p>
        </div>
        <div className="head-actions calendar-nav">
          <button className="icon-only" onClick={() => shift(-1)} aria-label={t('Previous month')}>
            <Icon name="back" />
          </button>
          <strong aria-live="polite">{title}</strong>
          <button className="icon-only next" onClick={() => shift(1)} aria-label={t('Next month')}>
            <Icon name="back" />
          </button>
        </div>
      </header>
      <ErrorBox message={error} />
      <div className="calendar">
        <div className="calendar-grid">
          {DAYS.map((day) => (
            <span key={day} className="calendar-weekday" aria-hidden>
              {day}
            </span>
          ))}
          {grid.map((date) => {
            const key = dayKey(date);
            const entries = days.get(key) ?? [];
            const failed = entries.filter((e) => e.failed).length;
            const label = date.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
            return (
              <button
                key={key}
                type="button"
                className={`calendar-day${date.getMonth() === month.month ? '' : ' outside'}${key === dayKey(today) ? ' today' : ''}`}
                aria-pressed={key === selected}
                aria-label={t('{name}: {text}', { name: label, text: entries.length === 0 ? t('nothing') : entries.map((e) => e.name).join(', ') }) + (failed ? t(', {failed} failed', { failed }) : '')}
                onClick={() => setSelected(key)}
              >
                <span className="calendar-number">{date.getDate()}</span>
                {entries.slice(0, SHOWN).map((e) => (
                  <span key={e.key} className={`calendar-entry ${tone(e)}`}>
                    <span>{e.name}</span>
                    {e.at.length > 1 && <small>×{e.at.length}</small>}
                  </span>
                ))}
                {entries.length > SHOWN && <span className="calendar-more">+ {entries.length - SHOWN}</span>}
              </button>
            );
          })}
        </div>
        <section className="calendar-detail panel" aria-live="polite">
          <h2>{chosenDate.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' })}</h2>
          {data && chosen.length === 0 && (
            <EmptyState compact icon="calendar" title={t('Nothing that day')}>
              {t('A schedule is set in the settings of an agent.')}
            </EmptyState>
          )}
          <ul>
            {chosen.map((e) => (
              <li key={e.key}>
                <a className={`calendar-entry ${tone(e)}`} href={e.href}>
                  <span>{e.name}</span>
                </a>
                <small className="muted">
                  {e.planned ? t('Planned ') : ''}
                  {e.at.length > 6 ? t('{n} times, from {at} to {at2}', { n: e.at.length, at: time(e.at[0]!), at2: time(e.at.at(-1)!) }) : e.planned ? e.at.map(time).join(', ') : null}
                  {!e.planned &&
                    e.at.length <= 6 &&
                    e.runs.map((run, i) => (
                      <span key={run.id}>
                        {i > 0 && ', '}
                        <a href={`#/runs/${run.id}`} title={STATUS[run.status].label}>
                          {time(run.at)}
                        </a>
                      </span>
                    ))}
                  {e.failed > 0 && <span className="bad-text"> {t('· {failed} failed', { failed: e.failed })}</span>}
                </small>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <p className="calendar-legend muted small">
        <span className="calendar-entry ok">{t('Done')}</span>
        <span className="calendar-entry bad">{t('Error##state')}</span>
        <span className="calendar-entry planned">{t('Planned')}</span>
        <a href="#/reminders">{t('My reminders')}</a>
      </p>
    </>
  );
}
