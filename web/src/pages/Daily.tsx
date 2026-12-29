// The message of the day (src/core/daily.ts), opened by its notification: what is waiting for you, decided on the spot,
// what is new since the last one, and an answer to Ava at the bottom.
import { Fragment, type ReactNode } from 'react';
import { activityApi, api, chatApi, type DailyNews } from '../api';
import { AgentEmblem, base64Of, dateTime, ErrorBox, Fold, go, StatusBadge, usd, useData } from '../lib';
import { Markdown } from '../markdown';
import { ComebackCards } from '../corrections';
import { PauseCards } from '../pauses';
import { locale, t, tn, tr } from '../language';
import { PendingDecisions } from './Approvals';
import { Composer } from './Chat';

export function DailyPage({ onChange }: { onChange: () => void }) {
  const { data, error } = useData(activityApi.daily, [], 60_000);
  const { data: state, reload: reloadState } = useData(api.diagnostic, [], 15_000);
  const { data: approvals, reload } = useData(() => api.approvals('en_attente'), [], 5000);
  const { data: agents } = useData(api.agents, []);
  if (!data || !state) return error ? <ErrorBox message={error} /> : <p className="muted">{t('Loading…')}</p>;
  // The same problem often concerns several agents: one line for all of them.
  const issues = new Map<string, Array<{ id: string; name: string }>>();
  for (const agent of state.agents) if (!agent.pause) for (const issue of agent.issues) issues.set(issue, [...(issues.get(issue) ?? []), agent]);
  const fresh = data.news.filter((n) => !n.unchanged || n.error);
  const same = data.news.filter((n) => n.unchanged && !n.error);
  const news = fresh.map((n) => <NewsRow key={n.agentId} news={n} />);
  return (
    <div className="daily">
      <header className="page-head hex-field">
        <div>
          <h1>{t('Message of the day')}</h1>
          <p className="lead">
            {new Date().toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' })}
            <span className="muted"> · {t('since {since}', { since: new Date(data.since).toLocaleString(locale(), { weekday: 'long', hour: '2-digit', minute: '2-digit' }) })}</span>
          </p>
        </div>
      </header>
      <ErrorBox message={error} />

      <Part title={t('For you to decide')}>
        <PauseCards data={state} />
        <ComebackCards data={state} />
        <PendingDecisions
          approvals={approvals}
          agents={agents}
          reload={async () => {
            await reload();
            await reloadState();
            onChange();
          }}
          empty={<p className="muted">{t('Nothing is waiting for your decision.')}</p>}
        />
      </Part>

      {issues.size > 0 && (
        <Part title={t('To fix')}>
          {[...issues].map(([issue, concerned]) => (
            <div className="today-row" key={issue}>
              <div>
                <strong>{issue}</strong>
                <small>{concerned.map((a, i) => <Fragment key={a.id}>{i > 0 && ', '}<a href={`#/agents/${a.id}/tools`}>{a.name}</a></Fragment>)}</small>
              </div>
            </div>
          ))}
        </Part>
      )}

      <Part title={t('What’s new')}>
        {data.briefing && (
          <section className="outcome">
            <Markdown text={data.briefing.text} />
            <p className="muted small"><a href={`#/runs/${data.briefing.runId}`}>{t('Written by the Briefing agent, {at}', { at: dateTime(data.briefing.at) })}</a></p>
          </section>
        )}
        {data.messages.map((m) => (
          <a className="today-row" key={m.id} href={m.url}>
            <div><strong>{m.title}</strong><small className="daily-message">{m.body}</small></div>
          </a>
        ))}
        {/* The text of the Briefing agent already sums up the reports: they stay one tap away. */}
        {data.briefing && news.length > 0 ? <Fold summary={tn(news.length, '{n} report', '{n} reports')}>{news}</Fold> : news}
        {same.length > 0 && (
          <p className="muted small">
            {t('Nothing new from:')}{' '}
            {same.map((n, i) => <Fragment key={n.agentId}>{i > 0 && ', '}<a href={`#/runs/${n.runId}`}>{n.agentName}</a></Fragment>)}.
          </p>
        )}
        {!data.briefing && !data.messages.length && !data.news.length && <p className="muted">{t('Your agents did not work in the meantime.')}</p>}
        <p className="muted small">
          {data.spent > 0 && <>{t('Your agents spent {spent} in the meantime.', { spent: usd(data.spent) })} </>}
          {!data.briefingInstalled && tr('Would you rather read a written summary? <a>Install the Briefing agent</a>.', { a: (x) => <a href="#/library">{x}</a> })}
        </p>
      </Part>

      {data.next.length + data.reminders.length > 0 && (
        <Part title={t('In the next 24 hours')}>
          {data.reminders.map((r) => (
            <a className="today-row" key={r.id} href={`#/reminders/${r.id}`}>
              <strong>{r.text}</strong>
              <span>{new Date(r.at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}</span>
            </a>
          ))}
          <p>
            {data.next.map((n, i) => (
              <Fragment key={n.agentId}>
                {i > 0 && ' · '}
                <a href={`#/agents/${n.agentId}`}>{n.agentName}</a>{' '}
                <span className="muted">{new Date(n.at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}</span>
              </Fragment>
            ))}
          </p>
        </Part>
      )}

      <p className="muted small daily-when">
        {data.time ? t('This message arrives every day at {time}.', { time: data.time }) : t('This message no longer arrives by itself.')}{' '}
        <a href="#/settings/notifications">{t('Change')}</a>
      </p>

      <Composer
        busy={false}
        draftPrompt=""
        clearPrompt={() => undefined}
        suggest={false}
        placeholder={t('Answer Ava…')}
        onSend={async (message, attached) => {
          const files = await Promise.all(attached.map(async (file) => ({ name: file.name, type: file.type, data: await base64Of(file) })));
          go(`/chat/${(await chatApi.start(message, files, { day: true })).id}`);
        }}
      />
    </div>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="daily-part">
      <h2 className="section-title">{title}</h2>
      {children}
    </section>
  );
}

/** What an agent brings: the lines its previous report did not have, or why it failed. */
function NewsRow({ news: n }: { news: DailyNews }) {
  return (
    <a className="today-row daily-news" href={`#/runs/${n.runId}`}>
      <AgentEmblem id={n.agentId} />
      <div>
        <strong>{n.agentName}</strong>
        {n.runs > 1 && <span className="small"> · {tn(n.runs, '{n} run', '{n} runs')}</span>}
        {n.error ? <small className="bad-text">{n.error}</small> : n.highlights.map((line, i) => <small key={i}>{line}</small>)}
      </div>
      <StatusBadge status={n.status} />
    </a>
  );
}
