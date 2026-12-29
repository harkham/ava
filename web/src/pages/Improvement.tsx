// The page of a proposal (src/core/improvements.ts): what changes in the instructions, what it gives on past runs, and your
// decision.
import { useEffect, useState } from 'react';
import { api, type Improvement } from '../api';
import { ReviewOfProposal } from '../corrections';
import { IMPROVEMENT_STATUS } from '../improvements';
import { ago, dateTime, ErrorBox, Fold, Icon, usd, useData } from '../lib';
import { Markdown } from '../markdown';
import { t, tr } from '../language';

export function ImprovementPage({ id, onChange }: { id: number; onChange: () => void }) {
  const { data, error, reload } = useData(() => api.improvement(id), [id]);
  const running = data?.status === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(reload, 2000);
    return () => clearInterval(timer);
  }, [running, reload]);
  if (!data) return error ? <ErrorBox message={error} /> : <p className="muted">{t('Loading…')}</p>;
  const [label, tone] = IMPROVEMENT_STATUS[data.status];
  return (
    <>
      <header className="page-head hex-field">
        <div>
          <a className="crumb" href={`#/agents/${data.agentId}`}>
            <Icon name="back" size={16} />
            {data.agentName}
          </a>
          <h1>
            {t('A change to its instructions')}
            <span className={`badge ${tone}`}>{label}</span>
          </h1>
          <p className="lead">
            {data.explanation ?? (running ? t('{name} is looking for what to change', { name: data.agentName }) : data.error)}
          </p>
          <p className="run-origin">
            {data.comment
              ? tr('After your remark on <a>run {runId}</a>: “{comment}”', { runId: data.runId, comment: data.comment, a: (x) => <a href={`#/runs/${data.runId}`}>{x}</a> })
              : tr('After <a>run {runId}</a> failed: {error}', { runId: data.runId, error: data.runError ?? '', a: (x) => <a href={`#/runs/${data.runId}`}>{x}</a> })}
          </p>
        </div>
      </header>
      {running && <p className="waiting"><span className="hex-glyph running" aria-hidden />{t('Writing the change, then trying it on past runs…')}</p>}
      {data.changes === null || data.changes.length > 0 ? <Changes improvement={data} /> : null}
      {data.review && !running && <ReviewOfProposal review={data.review} agentId={data.agentId} />}
      <Decide improvement={data} onDecided={() => { void reload(); onChange(); }} />
      {data.trials.length > 0 && (
        <>
          <h2 className="section-title">{t('What it gives')}</h2>
          <p className="muted small">{t('The new answers are written from the data recorded at the time, without tools: nothing was sent or changed.')}</p>
          {data.trials.map((trial) => <BeforeAfter key={trial.trial.id} {...trial} concerned={trial.source.id === data.runId} />)}
        </>
      )}
      {data.cost > 0 && <p className="muted small">{t('This proposal cost {cost}, counted in the spending of {name}.', { cost: usd(data.cost), name: data.agentName })}</p>}
    </>
  );
}

function Changes({ improvement }: { improvement: Improvement }) {
  const { changes, roleAfter } = improvement;
  return (
    <section className="panel instructions">
      <h2>{t('What changes')}</h2>
      {changes ? (
        <ul className="changes">
          {changes.filter((line) => line.kind !== 'commun').map((line, i) => (
            <li key={i} className={line.kind}>
              <span className="sr-only">{line.kind === 'ajout' ? t('New: ') : t('Gone: ')}</span>
              {line.text.replace(/^\s*[-*•] /, '')}
            </li>
          ))}
        </ul>
      ) : <p className="muted small">{t('Too long to compare: read the new instructions below.')}</p>}
      <Fold summary={t('The full new instructions')}><Markdown text={roleAfter ?? ''} /></Fold>
    </section>
  );
}

/** The report of the time and the new one, side by side (one above the other on a phone). */
function BeforeAfter({ source, trial, concerned }: Improvement['trials'][number] & { concerned: boolean }) {
  return (
    <section className="before-after">
      <h3>
        {concerned ? t('On the run concerned') : source.opinion === 'bien' ? t('On a run you found good') : t('On another recent run')}
        <a className="muted small" href={`#/runs/${source.id}`}>{t('Run {id}', { id: source.id })} · {dateTime(source.startedAt)}</a>
      </h3>
      <div className="lab-grid">
        <div className="panel">
          <h4>{t('Before')}</h4>
          <ErrorBox message={source.error ?? undefined} />
          {source.result && <Markdown text={source.result} />}
        </div>
        <div className="panel after">
          <h4>{t('After')}</h4>
          <ErrorBox message={trial.error ?? undefined} />
          {trial.result && <Markdown text={trial.result} />}
          {trial.status === 'en_cours' && <p className="muted">{t('The agent is working…')}</p>}
        </div>
      </div>
    </section>
  );
}

function Decide({ improvement: i, onDecided }: { improvement: Improvement; onDecided: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [remark, setRemark] = useState('');
  const [resumed, setResumed] = useState(false);
  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      onDecided();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }
  if (i.status === 'applied') {
    return (
      <p className="notice">
        {resumed ? t('Applied. {name} is working again.', { name: i.agentName }) : t('Applied {when}. {name} follows these instructions from now on.', { when: ago(i.decidedAt), name: i.agentName })}{' '}
        {i.kept && `${t('Your correction is kept: Ava checks it again when the agent changes.')} `}
        {tr('To go back: <a>Instructions</a>, “Previous versions”.', { a: (x) => <a href={`#/agents/${i.agentId}/code`}>{x}</a> })}
      </p>
    );
  }
  if (i.status === 'running') return null;
  return (
    <section className="improvement-decision">
      <div className="row">
        {i.status === 'proposed' && (
          <>
            <button className="primary" disabled={busy} onClick={() => act(async () => setResumed((await api.applyImprovement(i.id)).resumed))}>
              <Icon name="check" size={16} />
              {i.paused ? t('Apply and start again') : t('Apply')}
            </button>
            <button disabled={busy} onClick={() => act(() => api.dismissImprovement(i.id))}>{t('Dismiss')}</button>
          </>
        )}
        {i.status !== 'replaced' && !asking && <button className="ghost" disabled={busy} onClick={() => setAsking(true)}>{t('Ask for another version')}</button>}
      </div>
      {asking && (
        <form
          className="refusal"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              const { id } = await api.retryImprovement(i.id, remark);
              location.hash = `/improvements/${id}`;
            });
          }}
        >
          <input
            autoFocus
            maxLength={1000}
            value={remark}
            onChange={(e) => setRemark(e.target.value)}
            aria-label={t('What should be different')}
            placeholder={t('What should be different?')}
          />
          <div className="row">
            <button type="submit" className="primary" disabled={busy || !remark.trim()}>{t('Propose again')}</button>
            <button type="button" className="ghost" onClick={() => setAsking(false)}>{t('Cancel')}</button>
          </div>
        </form>
      )}
      <ErrorBox message={error} />
    </section>
  );
}
