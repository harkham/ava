import { useState } from 'react';
import { api } from '../api';
import { ago, dateTime, duration, EmptyState, ErrorBox, go, STATUS, StatusBadge, TRIGGER_LABEL, usd, useData } from '../lib';
import { t } from '../language';

export function HistoryPage({ preset }: { preset?: string }) {
  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>{t('History')}</h1>
          <p className="lead">{t('Every run, of every agent. Open a row to see its log.')}</p>
        </div>
      </header>
      <HistoryList key={preset} preset={preset} />
    </>
  );
}

export function HistoryList({ fixedAgent, preset }: { fixedAgent?: string; preset?: string }) {
  const { data: agents } = useData(api.agents, []);
  const [agent, setAgent] = useState(fixedAgent ?? '');
  const [status, setStatus] = useState(preset === 'errors' ? 'erreur' : '');
  const [today, setToday] = useState(preset === 'today' || preset === 'errors');
  const [trigger, setTrigger] = useState('');
  const [pages, setPages] = useState<number[]>([]);
  const before = pages.at(-1);
  const { data, error } = useData(() => api.history({
    agent, status, trigger, ...(today ? { today: '1' } : {}), ...(before ? { before: String(before) } : {}),
  }), [agent, status, trigger, today, before], before ? undefined : 5000);
  const name = (id: string) => agents?.find(a => a.id === id)?.name ?? id;
  return (
    <>
      <div className="browse-bar" onChange={() => setPages([])}>
        {!fixedAgent && <select value={agent} onChange={e => setAgent(e.target.value)} aria-label={t('Agent')}>
          <option value="">{t('All agents')}</option>
          {[...new Set([...(data?.agents ?? []), ...(agents ?? []).map(a => a.id), ...(agent ? [agent] : [])])]
            .sort((a,b) => name(a).localeCompare(name(b))).map(id => <option key={id} value={id}>{name(id)}</option>)}
        </select>}
        <select value={status} onChange={e => setStatus(e.target.value)} aria-label={t('Status')}>
          <option value="">{t('All statuses')}</option>
          {Object.entries(STATUS).map(([id, s]) => <option key={id} value={id}>{s.label}</option>)}
        </select>
        <select value={trigger} onChange={e => setTrigger(e.target.value)} aria-label={t('Triggers')}>
          <option value="">{t('All triggers')}</option>
          {Object.entries(TRIGGER_LABEL).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <label className="row"><input type="checkbox" checked={today} onChange={e => setToday(e.target.checked)} />{t('Today')}</label>
      </div>
      <ErrorBox message={error} />
      {data && <RunsTable runs={data.runs} showAgent={!fixedAgent} agentName={name}
        emptyTitle={t('No runs to show')} empty={t('Try other filters or run an agent.')} />}
      {(before || data?.more) && <div className="row page-controls">
        <button disabled={!before} onClick={() => setPages(pages.slice(0, -1))}>{t('Newer')}</button>
        <span className="muted small">{t('Page {n}', { n: pages.length + 1 })}</span>
        <button disabled={!data?.more} onClick={() => setPages([...pages, data!.runs.at(-1)!.id])}>{t('Older')}</button>
      </div>}
    </>
  );
}

export function RunsTable({
  runs,
  showAgent,
  agentName = (id) => id,
  emptyTitle = t('No runs yet'),
  empty = t('Run the agent to see its log here.'),
}: {
  runs: import('../api').Run[];
  showAgent?: boolean;
  /** The name of an agent from its identifier (Agent column). */
  agentName?: (id: string) => string;
  emptyTitle?: string;
  empty?: string;
}) {
  if (runs.length === 0)
    return (
      <EmptyState compact icon="history" title={emptyTitle}>
        {empty}
      </EmptyState>
    );
  return (
    <div className="table-wrap">
      <table className="table runs-table">
        <thead>
          <tr>
            <th className="col-opt">{t('No.')}</th>
            {showAgent && <th>{t('Agent')}</th>}
            <th>{t('Status')}</th>
            <th>{t('Task')}</th>
            <th className="col-opt">{t('Started from')}</th>
            <th>{t('Start')}</th>
            <th className="col-opt">{t('Duration')}</th>
            <th className="num col-opt">{t('Cost')}</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr
              key={run.id}
              onClick={() => go(`/runs/${run.id}`)}
              onKeyDown={(e) => e.key === 'Enter' && go(`/runs/${run.id}`)}
              tabIndex={0}
              className="clickable"
            >
              <td className="mono muted col-opt">{run.id}</td>
              {showAgent && <td className="c-agent">{agentName(run.agent_id)}</td>}
              <td className="c-status">
                <StatusBadge status={run.status} />
                {run.dry_run ? <span className="badge muted">{run.trigger === 'test' ? t('Lab') : t('Simulation')}</span> : null}
              </td>
              <td className="ellipsis c-task" title={run.task}>
                {run.task}
              </td>
              <td className="col-opt">{TRIGGER_LABEL[run.trigger] ?? run.trigger}</td>
              <td className="c-when" title={dateTime(run.started_at)}>
                {ago(run.started_at)}
              </td>
              <td className="col-opt">{duration(run.started_at, run.ended_at)}</td>
              <td className="num col-opt">{usd(run.cost_usd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
