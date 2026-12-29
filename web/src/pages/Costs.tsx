// Spending: what each agent has cost since the 1st of the month, against its cap (set in the agent's settings). You get
// here by clicking the month's amount, at the bottom of the menu.
import { useState } from 'react';
import { costsApi, activityApi } from '../api';
import { CostChart, CostTable } from '../CostChart';
import { EmptyState, ErrorBox, Fold, useData, usd } from '../lib';
import { locale, t } from '../language';

export function CostsPage() {
  const { data, error } = useData(costsApi.month, []);
  const over = data?.agents.filter((a) => a.budget !== null && a.spent >= a.budget) ?? [];
  const near = data?.agents.filter((a) => a.budget !== null && a.spent >= a.budget * 0.8 && a.spent < a.budget) ?? [];
  const month = data && new Date(data.since).toLocaleDateString(locale(), { month: 'long' });
  const top = data?.agents[0];
  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>{t('Spending')}</h1>
          {data && (
            <p className="lead">
              {t('{total} since {month} 1{extra}.', { total: usd(data.total), month, extra: top && top.spent > 0 ? t(', mostly {name} ({spent})', { name: top.name, spent: usd(top.spent) }) : '' })}
            </p>
          )}
        </div>
      </header>
      <ErrorBox message={error} />
      {data && (
        <section className="panel">
          {over.length > 0 && <p className="bad-text">{t('Cap reached: {over}.', { over: over.map((a) => a.name).join(', ') })}</p>}
          {near.length > 0 && <p className="warn-text">{t('Close to the cap: {near}.', { near: near.map((a) => a.name).join(', ') })}</p>}
          {data.agents.length === 0 ? (
            <p className="muted small">{t('No spending this month.')}</p>
          ) : (
            <ul className="cost-list">
              {data.agents.map((a) => {
                const ratio = a.budget ? Math.min(1, a.spent / a.budget) : null;
                return (
                  <li key={a.id}>
                    <a href={`#/agents/${a.id}/settings`}>{a.name}</a>
                    <span className="cost-bar" aria-hidden>
                      {ratio !== null && <span className={ratio >= 1 ? 'bad' : ratio >= 0.8 ? 'honey' : ''} style={{ width: `${Math.max(ratio * 100, 2)}%` }} />}
                    </span>
                    <span className="cost-value">
                      {usd(a.spent)}
                      <span className="muted">{a.budget !== null ? t(' of {budget}', { budget: usd(a.budget) }) : t(', no cap')}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="muted small">
            {t('Estimated from the tokens and web searches of each run, at Claude’s and OpenAI’s public prices, or at the price you gave for your own models. An agent’s cap is set in its Settings tab: beyond it, it stops working until the 1st of the month, and you are told.')}
          </p>
        </section>
      )}
      <Trends />
    </>
  );
}

const PERIODS = [
  [7, t('7 days')],
  [30, t('30 days')],
  [90, t('90 days')],
] as const;
const seconds = (n: number) => (n === 0 ? '—' : n < 60 ? `${Math.round(n)} s` : `${Math.floor(n / 60)} min ${Math.round(n % 60)} s`);

/** Spending over time, and how each agent did over the period: success, duration, average cost. */
function Trends() {
  const [period, setPeriod] = useState<number>(30);
  const { data, error } = useData(() => activityApi.statistics(period), [period]);
  const runs = data?.agents.reduce((sum, a) => sum + a.runs, 0) ?? 0;
  const total = data?.days.reduce((sum, d) => sum + d.cost, 0) ?? 0;
  return (
    <section className="trends">
      <div className="journal-head">
        <h2 className="section-title">{t('Over time')}</h2>
        <div className="agent-filters" role="group" aria-label={t('Period')}>
          {PERIODS.map(([days, label]) => (
            <button key={days} aria-pressed={period === days} onClick={() => setPeriod(days)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <ErrorBox message={error} />
      {data && runs === 0 && (
        <EmptyState compact icon="chart" title={t('Nothing over this period')}>
          {t('Spending appears from the first run of an agent.')}
        </EmptyState>
      )}
      {data && runs > 0 && (
        <>
          <div className="panel">
            <h3>
              {t('{total} in {period} days', { total: usd(total), period })} <span className="muted small">{t('per {extra}', { extra: period > 31 ? t('week') : t('day') })}</span>
            </h3>
            <CostChart days={data.days} />
            <Fold summary={t('The figures')}>
              <CostTable days={data.days} />
            </Fold>
          </div>
          <div className="table-wrap">
            <table className="table performance">
              <caption className="sr-only">{t('Each agent over {period} days', { period })}</caption>
              <thead>
                <tr>
                  <th>{t('Agent')}</th>
                  <th>{t('Cost')}</th>
                  <th className="col-opt">{t('Per run')}</th>
                  <th>{t('Runs')}</th>
                  <th>{t('Without errors')}</th>
                  <th className="col-opt">{t('Average duration')}</th>
                </tr>
              </thead>
              <tbody>
                {data.agents.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <a href={`#/agents/${a.id}`}>{a.name}</a>
                    </td>
                    <td>{usd(a.cost)}</td>
                    <td className="col-opt">{usd(a.cost / a.runs)}</td>
                    <td>{a.runs}</td>
                    <td className={a.errors / a.runs > 0.1 ? 'bad-text' : ''}>{t('{n}%', { n: Math.floor(((a.runs - a.errors) / a.runs) * 100) })}</td>
                    <td className="col-opt">{seconds(a.seconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
