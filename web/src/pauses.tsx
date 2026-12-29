// The agents that stopped on their own (src/core/pauses.ts): what is cut, who is waiting for it, and the button that
// repairs it.
import { useEffect, useState, type ReactNode } from 'react';
import { api, toolsApi, type AgentDetail, type Diagnostic, type Pause } from './api';
import { ago, ErrorBox, go, Icon } from './lib';
import { t, tn, tr } from './language';

/** Leads to this connection's sign-in: directly at Google or at the service when it can be opened from here. */
async function reconnect(connection: string): Promise<void> {
  const [kind, ...rest] = connection.split(':');
  const id = rest.join(':');
  if (connection === 'google-drive') location.assign('/api/oauth/google/start');
  else if (kind === 'mail') location.assign(`/api/oauth/google/mail/start?account=${encodeURIComponent(id)}`);
  else if (kind === 'model') go('/settings/data');
  else {
    const server = (await toolsApi.sources()).find((source) => source.kind === 'mcp' && source.id === id);
    if (!server?.details?.oauth?.configured) return go('/tools');
    const { url } = await toolsApi.startOAuth(id);
    if (url) location.assign(url);
    else go('/tools/mcp-ok');
  }
}

const reconnectLink = (connection: string) => `#/reconnect/${encodeURIComponent(connection)}`;

/** #/reconnect/<connection>, the button of the notification: goes straight on to the sign-in. */
export function ReconnectPage({ connection }: { connection: string }) {
  const [error, setError] = useState<string>();
  useEffect(() => {
    reconnect(connection).catch((e: Error) => setError(e.message));
  }, [connection]);
  return error ? (
    <>
      <ErrorBox message={error} />
      <a className="button" href="#/tools">{t('Open Tools')}</a>
    </>
  ) : <p className="muted">{t('Opening the sign-in page…')}</p>;
}

const waitingSince = (since: string, missed: number) =>
  ago(since) + (missed ? ` · ${tn(missed, '{n} missed due time', '{n} missed due times')}` : '');

export function Card({ icon = 'pause', title, children, actions }: { icon?: 'pause' | 'warning'; title: ReactNode; children: ReactNode; actions: ReactNode }) {
  return (
    <div className="pause-card" role="status">
      <Icon name={icon} />
      <div>
        <strong>{title}</strong>
        <p>{children}</p>
      </div>
      <div className="pause-actions">{actions}</div>
    </div>
  );
}

/** On Today, outside the blocks: one card per connection that is cut, then the agents stopped by their failures. */
export function PauseCards({ data }: { data: Diagnostic }) {
  const cut = data.outages.filter((o) => o.lost || o.agents.length > 0);
  const failed = data.agents.filter((a) => a.pause && !a.pause.connection);
  return (
    <>
      {cut.map((o) => (
        <Card
          key={o.connection}
          title={o.lost ? t('{name} needs reconnecting', { name: o.name }) : t('{name} is not responding', { name: o.name })}
          actions={o.lost && <a className="button primary" href={reconnectLink(o.connection)}>{t('Reconnect')}</a>}
        >
          {o.message} · {ago(o.since)}.{' '}
          {o.agents.length > 0 && (
            <>
              {t('Paused in the meantime:')}{' '}
              {o.agents.map((a, i) => <span key={a.id}>{i > 0 && ', '}<a href={`#/agents/${a.id}`}>{a.name}</a></span>)}.{' '}
              {o.lost ? t('Once it is reconnected, Ava catches up on what was missed.') : t('Ava keeps checking, and will catch up on what was missed.')}
            </>
          )}
        </Card>
      ))}
      {failed.map((a) => (
        <Card
          key={a.id}
          title={t('{name} is paused', { name: a.name })}
          actions={<a className="button" href={`#/agents/${a.id}`}>{t('See')}</a>}
        >
          {a.pause!.reason} · {waitingSince(a.pause!.since, a.pause!.missed)}.
        </Card>
      ))}
    </>
  );
}

/** On the agent's page: why it stopped, and how to start it again. */
export function PauseNotice({ agent, pause, onResumed }: { agent: AgentDetail; pause: Pause; onResumed: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function resume() {
    setBusy(true);
    try {
      await api.resume(agent.id);
      onResumed();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }
  const { connection, runId } = pause;
  return (
    <>
      <Card
        title={t('This agent is paused')}
        actions={
          <>
            {connection && <a className="button primary" href={reconnectLink(connection)}>{t('Reconnect')}</a>}
            {!connection && runId && <a className="button" href={`#/runs/${runId}`}>{t('See what happened')}</a>}
            <button className={connection ? '' : 'primary'} onClick={resume} disabled={busy}>{connection ? t('Continue without it') : t('Resume')}</button>
          </>
        }
      >
        {pause.reason} · {waitingSince(pause.since, pause.missed)}.{' '}
        {connection
          ? t('It starts again on its own as soon as the connection is back.')
          : tr('Fix its <a>instructions</a> or its tools, then resume: it runs right away, then follows its schedule.', { a: (x) => <a href={`#/agents/${agent.id}/code`}>{x}</a> })}
      </Card>
      <ErrorBox message={error} />
    </>
  );
}
