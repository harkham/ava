// The home page: what is happening, what is waiting for you, what is coming. Each block can be moved or hidden
// (“Customize”).
import { useEffect, useState, type ReactNode } from 'react';
import { api, activityApi, remindersApi, setupApi, toolsApi, type Diagnostic, type Overview, type SetupStep, type UpdateInfo } from '../api';
import { HOW_TO_UPDATE } from '../version';
import { CostChart } from '../CostChart';
import { useFavorites } from '../favorites';
import { AgentEmblem, ago, dateTime, ErrorBox, Icon, StatusBadge, usd, useData } from '../lib';
import { LiveTree } from '../Live';
import { Markdown } from '../markdown';
import { ComebackCards } from '../corrections';
import { PauseCards } from '../pauses';
import { defaultLayout, loadLayout, moveWidget, saveLayout, WIDGETS, type Layout, type WidgetId } from '../widgets';
import { form, locale, t, tr } from '../language';

const ICON: Record<WidgetId, Parameters<typeof Icon>[0]['name']> = {
  nouveautes: 'bell',
  direct: 'pulse',
  examiner: 'warning',
  briefing: 'sun',
  dernieres: 'history',
  favoris: 'star',
  consommation: 'chart',
  echeances: 'clock',
  connexions: 'tools',
};

export function TodayPage({ setup, onChange }: { setup?: Overview['setup']; onChange: () => void }) {
  const { data, error, reload } = useData(api.diagnostic, [], 15000);
  const [layout, setLayout] = useState(loadLayout);
  const [editing, setEditing] = useState(false);
  const change = (next: Layout) => {
    setLayout(next);
    saveLayout(next);
  };

  if (!data) return error ? <ErrorBox message={error} /> : <p>{t('Reading the activity…')}</p>;
  const decisions = data.approvals + data.questions + data.improvements.filter((i) => i.status === 'proposed').length;
  const content: Record<WidgetId, () => ReactNode> = {
    nouveautes: () => <SinceVisit diagnostic={data} />,
    direct: () => <Direct data={data} />,
    examiner: () => <ToExamine data={data} decisions={decisions} />,
    briefing: () => <DailyMessage />,
    dernieres: () => <LastRuns data={data} />,
    favoris: () => <FavoriteList data={data} />,
    consommation: () => <Spending />,
    echeances: () => <Upcoming data={data} />,
    connexions: () => <Connections data={data} reload={reload} />,
  };
  const column = (name: 'left' | 'right') => (
    <div>
      {layout[name].map((id, i) => {
        const { label } = WIDGETS[id];
        const button = (move: Parameters<typeof moveWidget>[2], text: string, icon: Parameters<typeof Icon>[0]['name'], disabled = false) => (
          <button className="ghost icon-only" disabled={disabled} onClick={() => change(moveWidget(layout, id, move))} aria-label={t('{name}: {text}', { name: text, text: label })} title={text}>
            <Icon name={icon} size={17} />
          </button>
        );
        return (
          <section key={id} className={`widget widget-${id}${editing ? ' editing' : ''}`}>
            <h2>
              <Icon name={ICON[id]} />
              {label}
              {editing && (
                <span className="widget-tools">
                  {button('haut', t('Move up'), 'up', i === 0)}
                  {button('bas', t('Move down'), 'down', i === layout[name].length - 1)}
                  {button('colonne', t('Change column'), 'swap')}
                  {button('masquer', t('Hide'), 'close')}
                </span>
              )}
            </h2>
            {content[id]()}
          </section>
        );
      })}
    </div>
  );

  return (
    <>
      <header className="page-head hex-field today-head">
        <div>
          <h1>{t('Today')}</h1>
          <p className="lead">{new Date(data.at).toLocaleDateString(locale(), { dateStyle: 'full' })}<span> {t('· Updated at {at}', { at: new Date(data.at).toLocaleTimeString(locale()) })}</span></p>
        </div>
        <div className="head-actions">
          <button onClick={() => setEditing(!editing)} aria-pressed={editing} aria-label={editing ? t('Done##button') : t('Customize')}>
            <Icon name={editing ? 'approve' : 'grid'} />
            <span>{editing ? t('Done##button') : t('Customize')}</span>
          </button>
          <button onClick={reload} aria-label={t('Refresh')}><Icon name="refresh" /><span>{t('Refresh')}</span></button>
        </div>
      </header>
      <ErrorBox message={error} />
      {/* Outside the blocks: a block can be hidden, this alert cannot. */}
      {data.backupOverdue && (
        <a className="error-box backup-alert" href="#/settings/data">
          <Icon name="warning" />
          <span>
            <strong>{t('Ava is no longer being backed up.')}</strong>{' '}
            {data.backupOverdue.lastOk ? t('Last good backup: {at}.', { at: dateTime(data.backupOverdue.lastOk) }) : t('No backup has succeeded yet.')}{' '}
            <u>{t('See why')}</u>
          </span>
        </a>
      )}
      <PauseCards data={data} />
      <ComebackCards data={data} />
      {setup && setup.left.length > 0 && <ToFinish left={setup.left} onChange={onChange} />}
      <NewVersion update={data.update} onHidden={reload} />
      {editing && (
        <div className="widget-editor">
          <p>
            {t('Move or hide the blocks. The layout applies to this device.')}
            <button className="ghost small-button" onClick={() => change(defaultLayout())}>{t('Back to the original layout')}</button>
          </p>
          {layout.hidden.length > 0 && (
            <div className="row">
              <span className="muted small">{t('Hidden:')}</span>
              {layout.hidden.map((id) => (
                <button key={id} className="small-button" onClick={() => change(moveWidget(layout, id, 'afficher'))}>
                  <Icon name="plus" size={14} /> {WIDGETS[id].label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="today-metrics">
        <a href="#/history/today"><Icon name="pulse" />{tr('<strong>{runsToday}</strong> Today’s runs', { runsToday: data.runsToday, strong: (x) => <strong>{x}</strong> })}</a>
        <a href="#/history/errors" className={data.errorsToday ? 'alert' : ''}><Icon name="warning" />{tr('<strong>{errorsToday}</strong> Today’s errors', { errorsToday: data.errorsToday, strong: (x) => <strong>{x}</strong> })}</a>
        <a href="#/approvals" className={decisions ? 'pending' : ''}><Icon name="approve" />{tr('<strong>{decisions}</strong> Pending decisions', { decisions, strong: (x) => <strong>{x}</strong> })}</a>
        <a href="#/costs"><Icon name="chart" />{tr('<strong>{costMonth}</strong> Cost this month', { costMonth: usd(data.costMonth), strong: (x) => <strong>{x}</strong> })}</a>
      </div>
      <div className="today-grid">
        {column('left')}
        {column('right')}
      </div>
    </>
  );
}

const LEFT: Record<SetupStep, { icon: Parameters<typeof Icon>[0]['name']; title: string; why: string; href: string }> = {
  key: { icon: 'key', title: t('Connect a model'), why: t('Without it, your agents cannot work.'), href: '#/start/key' },
  phone: { icon: 'phone', title: t('Put Ava on your phone'), why: t('To be told when an agent needs you.'), href: '#/start/phone' },
  agent: { icon: 'agents', title: t('Create a first agent'), why: t('A news watch on your topics, ready in two minutes.'), href: '#/start/agent' },
  backup: { icon: 'shield', title: t('Back Ava up every night'), why: t('An encrypted copy, in your Google Drive.'), href: '#/settings/data' },
};

/** What the first steps left aside. Each line goes away once done, or when you say you do not want it. */
function ToFinish({ left, onChange }: { left: SetupStep[]; onChange: () => void }) {
  const [hidden, setHidden] = useState<SetupStep[]>([]);
  const shown = left.filter((step) => !hidden.includes(step));
  const hide = (step: SetupStep) => {
    setHidden([...hidden, step]);
    void setupApi.hide(step).then(onChange, () => setHidden((all) => all.filter((s) => s !== step)));
  };
  if (!shown.length) return null;
  return (
    <section className="to-finish">
      <h2>{t('To finish setting up')}</h2>
      {shown.map((step) => {
        const { icon, title, why, href } = LEFT[step];
        return (
          <div key={step}>
            <a href={href}>
              <Icon name={icon} />
              <span><strong>{title}</strong><small>{why}</small></span>
            </a>
            {/* Without a model, nothing works: that line stays. */}
            {step !== 'key' && (
              <button className="ghost icon-only" onClick={() => hide(step)} aria-label={t('{title}: I do not want it', { title })} title={t('I do not want it')}>
                <Icon name="close" size={17} />
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}

/** A new version of Ava, until you hide it: that version is then no longer mentioned here, only next to the version. */
function NewVersion({ update, onHidden }: { update: UpdateInfo; onHidden: () => void }) {
  const { available, current } = update;
  const [hiding, setHiding] = useState(false);
  if (!available || available.hidden || hiding) return null;
  const hide = () => {
    setHiding(true);
    void activityApi.saveUpdates({ hidden: available.version }).then(onHidden, () => setHiding(false));
  };
  return (
    <div className="update-notice">
      <Icon name="refresh" />
      <span>
        <strong>{t('Ava {version} is available.', { version: available.version })}</strong> {t('You have version {current}.', { current })}
      </span>
      <span className="update-links">
        <a href={available.url} target="_blank" rel="noreferrer">{t('What’s new')}</a>
        <a href={HOW_TO_UPDATE} target="_blank" rel="noreferrer">{t('How to update')}</a>
      </span>
      <button className="ghost icon-only" onClick={hide} aria-label={t('Hide until the next version')} title={t('Hide until the next version')}>
        <Icon name="close" size={17} />
      </button>
    </div>
  );
}

/** The agents at work, refreshed every 3 seconds. */
function Direct({ data }: { data: Diagnostic }) {
  const { data: runs, error } = useData(activityApi.live, [], 3000);
  if (error && !runs) return <ErrorBox message={error} />;
  if (!runs) return <p className="muted">{t('Reading…')}</p>;
  if (runs.length > 0) return <LiveTree runs={runs} />;
  const next = data.agents.filter((a) => a.next).sort((a, b) => a.next!.localeCompare(b.next!))[0];
  return (
    <p className="muted">
      {t('Nobody is working right now.')}{next && <> {tr('Next: <a>{name}</a>, {next}.', { name: next.name, a: (x) => <a href={`#/agents/${next.id}`}>{x}</a>, next: ago(next.next) })}</>}
    </p>
  );
}

function ToExamine({ data, decisions }: { data: Diagnostic; decisions: number }) {
  const incidents = data.agents.filter(a => a.issues.length || a.reportProblem || a.last?.reason);
  const problems = data.connections.filter(c => c.problem);
  return (
    <>
      {decisions > 0 && (
        <a className="today-row decision-link" href="#/approvals">
          {tr(form(decisions, '<strong>{n} pending decision</strong> Review', '<strong>{n} pending decisions</strong> Review'), { n: decisions, strong: (x) => <strong>{x}</strong> })} <Icon name="send" size={16} />
        </a>
      )}
      {!decisions && !incidents.length && !problems.length && <p>{t('No incidents detected.')}</p>}
      {problems.map(c => (
        <a className="today-row" href={c.href} key={c.mcp ?? c.name}><strong>{c.name}</strong><span>{c.state} →</span></a>
      ))}
      {incidents.map(a => (
        <div className="today-row" key={a.id}>
          <div>
            <strong>{a.name}</strong>
            {a.issues.map(issue => <small key={issue}>{issue}</small>)}
            {a.reportProblem && <small>{a.reportProblem}</small>}
            {a.last?.reason && <small>{dateTime(a.last.started_at)} · {a.last.reason}</small>}
          </div>
          <div className="today-links">
            {!!a.issues.length && <a href={'#/agents/' + a.id + '/tools'}>{t('Tools')}</a>}
            {a.reportProblem && <a href={`#/agents/${a.id}/reports`}>{t('Reports')}</a>}
            {a.last?.reason && <a href={'#/runs/' + a.last.id}>{t('Log #{id}', { id: a.last.id })}</a>}
          </div>
        </div>
      ))}
      <p className="muted small">{tr('In the <a>chat</a>, ask Ava “Which agents failed, and why?”', { a: (x) => <a href="#/chat">{x}</a> })}</p>
    </>
  );
}

/** The message of the day in short: the text of the Briefing agent if there is one, otherwise who has something new. */
function DailyMessage() {
  const { data, error } = useData(activityApi.daily, [], 60_000);
  if (!data) return error ? <ErrorBox message={error} /> : <p className="muted">{t('Reading…')}</p>;
  const fresh = data.news.filter((n) => !n.unchanged || n.error);
  return (
    <>
      {data.briefing ? (
        <div className="widget-report"><Markdown text={data.briefing.text} /></div>
      ) : fresh.length > 0 ? (
        fresh.slice(0, 4).map((n) => (
          <a className="today-row" key={n.agentId} href={`#/runs/${n.runId}`}>
            <div><strong>{n.agentName}</strong><small className="news-preview">{n.error ?? n.highlights[0]}</small></div>
            <StatusBadge status={n.status} />
          </a>
        ))
      ) : (
        <p className="muted">{t('Nothing new since {since}.', { since: dateTime(data.since) })}</p>
      )}
      <p className="muted small"><a href="#/daily">{t('Read it, decide and answer')}</a></p>
    </>
  );
}

function LastRuns({ data }: { data: Diagnostic }) {
  const recent = [...data.agents].sort((a, b) => (b.last?.id ?? 0) - (a.last?.id ?? 0));
  return (
    <>
      {recent.map(({ id, name, last }) => (
        <div className="today-row" key={id}>
          <a className="today-agent" href={'#/agents/' + id}><AgentEmblem id={id} />{name}</a>
          {last ? <a className="today-result" href={'#/runs/' + last.id}>{ago(last.started_at)} <StatusBadge status={last.status} /></a> : <span>{t('Never run')}</span>}
        </div>
      ))}
      <p className="muted small">{tr('Simulations not included · <a>Full history</a>', { a: (x) => <a href="#/history">{x}</a> })}</p>
    </>
  );
}

function FavoriteList({ data }: { data: Diagnostic }) {
  const favorites = useFavorites();
  const agents = data.agents.filter((a) => favorites.has(a.id));
  if (agents.length === 0) {
    return <p className="muted">{tr('Tap the star of an <a>agent</a> to find it here.', { a: (x) => <a href="#/">{x}</a> })}</p>;
  }
  return (
    <>
      {agents.map((a) => (
        <div className="today-row" key={a.id}>
          <a className="today-agent" href={`#/agents/${a.id}`}><AgentEmblem id={a.id} />{a.name}</a>
          {a.last ? <a className="today-result" href={`#/runs/${a.last.id}`}>{ago(a.last.started_at)}</a> : <span>{t('Never run')}</span>}
        </div>
      ))}
    </>
  );
}

function Spending() {
  const { data } = useData(() => activityApi.statistics(14), [], 60_000);
  if (!data) return <p className="muted">{t('Reading…')}</p>;
  const total = data.days.reduce((sum, d) => sum + d.cost, 0);
  return (
    <>
      <CostChart days={data.days} compact />
      <p className="muted small">{tr('{total} in 14 days · <a>Details</a>', { total: usd(total), a: (x) => <a href="#/costs">{x}</a> })}</p>
    </>
  );
}

function Connections({ data, reload }: { data: Diagnostic; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState<string>();
  const [feedback, setFeedback] = useState('');
  async function check(id: string, name: string, mcp?: string) {
    setBusy(id);
    setFeedback('');
    try {
      if (mcp) await toolsApi.refresh(mcp);
      else await api.checkDrive();
      setFeedback(t('Check done · {name}', { name }));
    } catch {
      setFeedback(t('Check failed · {name}. See the Tools page.', { name }));
    } finally {
      await reload();
      setBusy(undefined);
    }
  }
  return (
    <>
      <p role="status" className="small">{feedback}</p>
      {data.connections.map(c => {
        const id = c.mcp ? 'mcp:' + c.mcp : c.name;
        return (
          <div className="today-row" key={id}>
            <div>
              <a className={c.problem ? 'connection problem' : 'connection'} href={c.href}>{c.name}</a>
              <small className={c.problem ? 'bad-text' : ''}>{c.state}{c.checkedAt && ' · ' + dateTime(c.checkedAt)}</small>
            </div>
            <div className="today-links">
              {(c.drive || c.mcp) && <button className="button ghost" disabled={!!busy} onClick={() => check(id, c.name, c.mcp)}>
                {busy === id ? t('In progress…') : c.mcp ? t('Refresh') : t('Test##button')}
              </button>}
              {c.drive && c.problem && <a href="/api/oauth/google/start">{t('Reconnect')}</a>}
            </div>
          </div>
        );
      })}
      <p className="muted small">{t('Drive is checked every hour. For the other services, Ava shows the configuration or the last check.')}</p>
    </>
  );
}

function Upcoming({ data }: { data: Diagnostic }) {
  const upcoming = data.agents.filter(a => a.next).sort((a, b) => a.next!.localeCompare(b.next!));
  const { data: reminders } = useData(remindersApi.list, [], 60_000);
  const date = (iso: string) => new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <>
      {reminders?.pending.slice(0, 3).map(r => <a className="today-row" key={r.id} href={`#/reminders/${r.id}`}><strong className="today-agent"><Icon name="bell" size={17} />{r.text}</strong><span title={dateTime(r.due_at)}>{date(r.due_at)}</span></a>)}
      {!upcoming.length && <p className="muted">{t('No scheduled agents.')}</p>}
      {upcoming.map(a => <a className="today-row" key={a.id} href={'#/agents/' + a.id}><strong className="today-agent"><AgentEmblem id={a.id} />{a.name}</strong><span title={dateTime(a.next)}>{date(a.next!)}</span></a>)}
      <p className="muted small"><a href="#/calendar">{t('Open the calendar')}</a> · <a href="#/reminders">{t('My reminders')}</a></p>
    </>
  );
}

const VISIT = 'hive-visite';
function SinceVisit({ diagnostic }: { diagnostic: Diagnostic }) {
  const [since] = useState(() => {
    const saved = localStorage.getItem(VISIT);
    return saved && Number.isFinite(Date.parse(saved)) && saved <= diagnostic.at ? saved : null;
  });
  const [baseline] = useState(() => since ?? new Date(Date.parse(diagnostic.at) - 86400_000).toISOString());
  const { data, error } = useData(() => api.news(baseline), [baseline], 15000);
  useEffect(() => {
    if (!data) return;
    const viewed = () => {
      if (document.visibilityState === 'visible') localStorage.setItem(VISIT, data.at);
    };
    viewed();
    document.addEventListener('visibilitychange', viewed);
    return () => document.removeEventListener('visibilitychange', viewed);
  }, [data]);
  if (!data) return error ? <ErrorBox message={error} /> : null;
  const name = (id: string) => diagnostic.agents.find(a => a.id === id)?.name ?? id;
  const items = data.runs.map(r => ({ ...r, title: name(r.agent_id), href: '#/runs/' + r.id }));
  return (
    <>
      <p className="muted small">{since ? t('On this device, since {since}', { since: dateTime(since) }) : t('First visit · The last 24 hours')}</p>
      {data.pending.slice(0, 3).map(a => <a className="today-row" key={a.id} href={`#/approvals/${a.id}`}>
        <span><strong>{name(a.agent_id)}</strong><small className="news-preview">{a.summary || a.tool.replaceAll('_', ' ')}</small></span><span className="badge info">{t('Review')}</span>
      </a>)}
      {diagnostic.questions > 0 && <a className="today-row" href="#/approvals">
        <strong>{diagnostic.questions === 1 ? t('One question is waiting for your answer') : t('{questions} questions are waiting for your answer', { questions: diagnostic.questions })}</strong>
        <span className="badge info">{t('Answer')}</span>
      </a>}
      {data.pending.length > 3 && <a href="#/approvals">{t('See all requests')}</a>}
      {items.length === 0 && <p className="muted">{t('No new finished runs.')}</p>}
      {items.slice(0, 5).map(r => (
        <a key={r.href} className="today-row" href={r.href}>
          <div><strong>{r.title}</strong> · {ago(r.ended_at)}<small className="news-preview">{r.preview.replace(/[*_`#]/g, '')}</small></div>
          <StatusBadge status={r.status} />
        </a>
      ))}
      {items.length > 5 && <a href="#/history">{t('See the history')}</a>}
    </>
  );
}
