import { useEffect, useState } from 'react';
import { api, type Laboratory, type ModelGroup, type Overview, type Variant } from '../api';
import { ago, duration, ErrorBox, Fold, StatusBadge, usd, useData, useSaver } from '../lib';
import { Markdown } from '../markdown';
import { modelName, ModelOptions } from '../models';
import { t } from '../language';

export function LaboratoryPage({ id, overview }: { id: number; overview?: Overview }) {
  const { data, error, reload } = useData(() => api.laboratory(id), [id]);
  const active = data?.trials.some(t => t.status === 'en_cours');
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(reload, 1600);
    return () => clearInterval(timer);
  }, [active, reload]);
  return (
    <>
      <header className="page-head hex-field">
        <div>
          <a className="crumb" href={`#/runs/${id}`}>{t('← Run #{id}', { id })}</a>
          <h1>{t('Lab')}</h1>
          <p className="lead">{t('Compare answers to the same task, then rate the ones you prefer.')}</p>
        </div>
      </header>
      <ErrorBox message={error} />
      {data && <Experiment data={data} models={overview?.models ?? []} reload={reload} />}
    </>
  );
}

function Experiment({ data, models, reload }: { data: Laboratory; models: ModelGroup[]; reload: () => void }) {
  const { run: source, trials, role, model } = data;
  const [variants, setVariants] = useState<Variant[]>([{ model, role }]);
  const [batch, setBatch] = useState<number>();
  const batches = [...new Set(trials.map(t => t.batch))];
  const selected = trials.filter(t => t.batch === (batch ?? batches[0]));
  const { busy, run, feedback } = useSaver(reload);
  const { data: instructions, reload: refreshRole } = useData(() => api.versions(source.agent_id), [source.agent_id]);
  const [apply, setApply] = useState<number>();
  const patch = (i: number, part: Partial<Variant>) => {
    setApply(undefined);
    setVariants(variants.map((v, j) => j === i ? { ...v, ...part } : v));
  };
  return (
    <>
      <section className="panel lab-source">
        <div className="row between"><h2>{t('Original task')}</h2><a href={`#/agents/${source.agent_id}`}>{source.agent_id}</a></div>
        <p>{source.task}</p>
        <Fold summary={t('Original answer · {model} · {cost_usd}', { model: modelName(model), cost_usd: usd(source.cost_usd) })}>
          {source.result && <Markdown text={source.result} />}
          <ErrorBox message={source.error ?? undefined} />
        </Fold>
      </section>
      <div className="lab-grid">
        {variants.map((variant, i) => (
          <section className="panel" key={i}>
            <div className="row between">
              <h2>{t('Variant {i}', { i: i + 1 })}</h2>
              {variants.length > 1 && <button className="ghost small-button" onClick={() => {
                setApply(undefined);
                setVariants(variants.filter((_, j) => j !== i));
              }}>{t('Remove')}</button>}
            </div>
            <label className="field"><span>{t('Model')}</span>
              <select value={variant.model} onChange={e => patch(i, { model: e.target.value })}>
                <ModelOptions models={models} current={variant.model} />
              </select>
            </label>
            <label className="field"><span>{t('Instructions to test')}</span>
              <textarea rows={7} value={variant.role} onChange={e => patch(i, { role: e.target.value })} />
            </label>
            <div className="row">
              <button className="small-button" disabled={variant.role === role} onClick={() => patch(i, { role })}>{t('Original')}</button>
              <button className="small-button" disabled={!instructions || variant.role === instructions.role}
                onClick={() => patch(i, { role: instructions!.role })}>{t('Current')}</button>
              {instructions && variant.role !== instructions.role && variant.role.trim() && (
                <button className="small-button" disabled={busy} onClick={() => {
                  if (apply !== i) return setApply(i);
                  void run(async () => {
                    await api.saveFile(source.agent_id, 'instructions.md', variant.role, instructions.role);
                    await refreshRole();
                    setApply(undefined);
                  }, t('Instructions saved for this agent.'));
                }}>{apply === i ? t('Confirm replacement') : t('Apply to the agent')}</button>
              )}
            </div>
          </section>
        ))}
      </div>
      <div className="panel">
        <p className="muted small">{t('Each trial is a call billed by the chosen provider. It receives the initial request, its context and the observations from the log. No tool is run. Trial answers stay out of the conversation.')}</p>
        <div className="row">
          <button className="primary" disabled={busy || trials.some(t => t.status === 'en_cours')}
            onClick={() => run(async () => {
              const ids = await api.simulate(source.id, variants);
              setBatch(ids[0]);
            }, t('Trials started.'))}>
            {variants.length === 1 ? t('Replay in simulation') : t('Compare the {n} variants', { n: variants.length })}
          </button>
          {variants.length < 3 && <button onClick={() => setVariants([...variants, { ...variants[0]! }])}>{t('+ Add a variant')}</button>}
          {feedback}
        </div>
      </div>
      {trials.length > 0 && (
        <>
          <div className="row between section-title">
            <h2>{t('Results')}</h2>
            {batches.length > 1 && <select aria-label={t('Comparison')} value={batch ?? batches[0]} onChange={e => setBatch(Number(e.target.value))}>
              {batches.map((id, i) => <option key={id} value={id}>{t('Series {n} · #{id}', { n: batches.length - i, id })}</option>)}
            </select>}
          </div>
          <div className="lab-grid">
            {selected.map(trial => (
              <section key={trial.id} className="panel lab-result">
                <div className="row between"><h2>{trial.variant} · {modelName(trial.model)}</h2><StatusBadge status={trial.status} /></div>
                <div className="row small muted">
                  <a href={`#/runs/${trial.id}`}>#{trial.id}</a>
                  <span>{ago(trial.started_at)}</span><span>{duration(trial.started_at, trial.ended_at)}</span><strong>{usd(trial.cost_usd)}</strong>
                  {trial.status === 'en_cours' && <button onClick={() => run(() => api.cancelRun(trial.id), '')}>{t('Stop')}</button>}
                </div>
                {trial.status === 'termine' && (
                  <div className="lab-rating" aria-label={t('Your rating')}>
                    {[1,2,3,4,5].map(n => <button key={n} className="ghost" aria-label={t('{n} out of 5', { n })} aria-pressed={trial.rating === n}
                      disabled={busy} onClick={() => run(() => api.rate(trial.id, n === trial.rating ? null : n), '')}>
                      {n <= (trial.rating ?? 0) ? '★' : '☆'}
                    </button>)}
                  </div>
                )}
                <Fold summary={t('Instructions tested')}>
                  <pre className="plain-text">{trial.role}</pre>
                  <button className="small-button" onClick={() => patch(0, { role: trial.role, model: trial.model })}>{t('Use as variant 1')}</button>
                </Fold>
                {trial.error && <ErrorBox message={trial.error} />}
                {trial.result && <Markdown text={trial.result} />}
              </section>
            ))}
          </div>
        </>
      )}
    </>
  );
}
