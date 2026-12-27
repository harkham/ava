// Spending day by day: one bar per day (or per week beyond a month), with details on hover or with the keyboard.
import { useState } from 'react';
import { usd } from './lib';
import { bars, niceMax, type Bar, type Day } from './chart';
import { t, tn } from './language';

export function CostChart({ days, compact }: { days: Day[]; compact?: boolean }) {
  const [active, setActive] = useState<number>();
  const list = bars(days);
  const max = niceMax(Math.max(...list.map((b) => b.cost)));
  const shown = active === undefined ? undefined : list[active];
  const total = list.reduce((sum, b) => sum + b.cost, 0);
  const every = Math.ceil(list.length / (compact ? 4 : 7));
  return (
    <figure className={`cost-chart${compact ? ' compact' : ''}`} onPointerLeave={() => setActive(undefined)}>
      <div className="chart-plot" role="group" aria-label={t('Spending: {total} in total', { total: usd(total) })}>
        {!compact &&
          [1, 0.5].map((part) => (
            <span key={part} className="chart-line" style={{ bottom: `${part * 100}%` }} aria-hidden>
              <span>{usd(max * part)}</span>
            </span>
          ))}
        <div className="chart-bars">
          {list.map((bar, i) => (
            <button
              key={bar.key}
              type="button"
              className="chart-hit"
              aria-label={describe(bar)}
              onPointerEnter={() => setActive(i)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(undefined)}
              onClick={() => setActive(i)}
            >
              <span style={{ height: `${max ? (bar.cost / max) * 100 : 0}%` }} className={bar.cost > 0 ? '' : 'zero'} />
            </button>
          ))}
        </div>
        {shown && (
          <div className={`chart-tip${active! > list.length / 2 ? ' left' : ''}`} style={{ left: `${((active! + 0.5) / list.length) * 100}%` }} aria-hidden>
            <strong>{usd(shown.cost)}</strong>
            <span>{shown.label}</span>
            <span>
              {tn(shown.runs, '{n} run{x}', '{n} runs{x}', { x: shown.errors > 0 && t(', {errors} failed', { errors: shown.errors }) })}
            </span>
          </div>
        )}
      </div>
      <div className="chart-axis" aria-hidden>
        {list.map((bar, i) => (
          <span key={bar.key}>{i % every === 0 ? bar.short : ''}</span>
        ))}
      </div>
    </figure>
  );
}

const describe = (bar: Bar) => tn(bar.runs, '{label}: {cost}, {n} run{extra}', '{label}: {cost}, {n} runs{extra}', { label: bar.label, cost: usd(bar.cost), extra: bar.errors ? t(', {errors} failed', { errors: bar.errors }) : '' });

/** The same figures, as a table. */
export function CostTable({ days }: { days: Day[] }) {
  const rows = bars(days).filter((b) => b.runs > 0).reverse();
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>{t('Period')}</th>
            <th>{t('Cost')}</th>
            <th>{t('Runs')}</th>
            <th>{t('Errors')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((b) => (
            <tr key={b.key}>
              <td>{b.label}</td>
              <td>{usd(b.cost)}</td>
              <td>{b.runs}</td>
              <td>{b.errors}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
