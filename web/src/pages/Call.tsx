// The report of a phone call (src/core/phone.ts): how it ended, its summary, then what was said, line by line.
import { useEffect } from 'react';
import { phoneApi, type PhoneCall } from '../api';
import { dateTime, ErrorBox, Icon, usd, useData } from '../lib';
import { t } from '../language';

/** “2:05”. */
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;

export const callTone = (call: PhoneCall): string =>
  call.status === 'starting' || call.status === 'running' ? 'info' : call.status === 'done' && call.answer === 'answered' ? 'ok' : call.status === 'failed' ? 'bad' : 'muted';

export function CallPage({ id }: { id: number }) {
  const { data: call, error, reload } = useData(() => phoneApi.call(id), [id]);
  const running = call?.status === 'starting' || call?.status === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(reload, 3000);
    return () => clearInterval(timer);
  }, [running, reload]);
  if (!call) return error ? <ErrorBox message={error} /> : <p className="muted">{t('Loading…')}</p>;
  return (
    <>
      <header className="page-head hex-field">
        <div>
          <a className="crumb" href="#/tools">
            <Icon name="back" size={16} />
            {t('Tools')}
          </a>
          <h1>
            {t('Call to {callee}', { callee: call.callee })}
            <span className={`badge ${callTone(call)}`}>{call.outcome}</span>
          </h1>
          {call.summary && <p className="lead">{call.summary}</p>}
          <p className="run-origin">
            {[call.readable, dateTime(call.started_at), call.seconds ? t('{time} on the phone', { time: clock(call.seconds) }) : null, call.cost > 0 ? usd(call.cost) : null].filter(Boolean).join(' · ')}
            {call.run_id !== null && (
              <>
                {' · '}
                <a href={`#/runs/${call.run_id}`}>{t('run {run_id}', { run_id: call.run_id })}</a>
              </>
            )}
          </p>
        </div>
      </header>
      <ErrorBox message={call.error ?? undefined} />
      {running && (
        <p className="waiting">
          <span className="hex-glyph running" aria-hidden />
          {t('Ava is on the phone. The report arrives here once the call is over.')}
        </p>
      )}
      <section className="panel">
        <h2>{t('Purpose')}</h2>
        <p className="call-goal">{call.goal}</p>
      </section>
      {!!call.transcript?.length && (
        <section className="panel">
          <h2>{t('What was said')}</h2>
          <ol className="call-transcript">
            {call.transcript.map((turn, i) => (
              <li key={i} className={turn.who}>
                <span className="muted small">
                  {turn.who === 'ava' ? 'Ava' : call.callee} · {clock(turn.at)}
                </span>
                <p>{turn.text}</p>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}
