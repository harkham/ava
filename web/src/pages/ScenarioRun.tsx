// A scenario run: its map (the steps, colored by their state), then each step (what it chose, what it returned, what is
// waiting for you there), the final result and what happened, in order.
import { Suspense, lazy, useState } from 'react';
import { api, END, type ResumePlan, type ScenarioRun, type StepRun, type StepState } from '../api';
import { Markdown } from '../markdown';
import { dateTime, duration, ErrorBox, fileSize, Fold, Icon, StatusBadge, TRIGGER_LABEL, usd, useData } from '../lib';
import { StepMarker, backLinks, isQuestion, stepLook, stepName } from '../scenario';
import { QuestionCard } from './Approvals';
import { locale, t, tn } from '../language';

const ScenarioGraph = lazy(() => import('./ScenarioGraph'));

/** Where each step stands: recorded by the engine, or deduced from the runs (runs from before links existed). */
function statesOf(run: ScenarioRun, stepRuns: StepRun[]): Record<string, StepState> {
  if (run.state) return run.state.steps;
  // Run from before links existed: deduced from the runs of the steps.
  return Object.fromEntries(
    run.steps.map((step) => {
      const runs = stepRuns.filter((r) => r.scenario_step === step.id);
      const last = runs.at(-1);
      const status = !last ? 'attente' : last.status === 'en_cours' ? 'en_cours' : last.status === 'termine' ? 'termine' : last.status === 'erreur' ? 'erreur' : 'annule';
      const state: StepState = {
        status,
        runIds: runs.map((r) => r.id),
        choice: null,
        list: null,
        result: last?.result ?? null,
        message: last?.error ?? null,
        items: null,
        questionId: null,
        attachRunId: last?.id ?? null,
        back: null,
      };
      return [step.id, state];
    }),
  );
}

export function ScenarioRunPage({ id }: { id: number }) {
  const { data, error, reload } = useData(() => api.scenarioRun(id), [id], 2000);
  const { data: agents } = useData(api.agents, []);
  const [selected, setSelected] = useState<string | null>(null);
  if (error && !data) return <ErrorBox message={error} />;
  if (!data) return <p className="muted">{t('Loading…')}</p>;

  const { run, cost, stepRuns, questions, resume } = data;
  const running = run.status === 'en_cours';
  const states = statesOf(run, stepRuns);
  const back = backLinks(run.steps, run.links);
  const reached = run.steps.filter((s) => (states[s.id]?.runIds.length ?? 0) > 0 || states[s.id]?.questionId).length;
  // The final result: what was returned by the finished steps after which no next step ran.
  const finals =
    run.status === 'termine'
      ? run.steps.filter((step) => {
          const state = states[step.id];
          if (state?.status !== 'termine' || !state.result) return false;
          const next = run.links.filter((l) => l.from === step.id && !back.has(l) && l.to !== END).map((l) => states[l.to]?.status);
          return !next.some((status) => status === 'termine' || status === 'erreur');
        })
      : [];
  const select = (stepId: string) => {
    setSelected(stepId);
    document.getElementById(`step-panel-${stepId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <a className="crumb" href={run.scenario_id ? `#/scenarios/${run.scenario_id}` : '#/scenarios'}>
            <Icon name="back" size={16} />
            {run.name}
          </a>
          <h1>
            {t('Run {id}', { id: run.id })}
            <StatusBadge status={run.status} />
            {run.dry_run ? <span className="badge muted">{t('Simulation')}</span> : null}
          </h1>
          <p className="lead task">{run.goal}</p>
        </div>
        {/* No “Run again” here: it would take the place of “Stop” at the end, and a late click would start everything again. */}
        {running && (
          <div className="head-actions">
            <button className="danger" onClick={() => api.cancelScenarioRun(run.id)}>
              <Icon name="stop" size={16} />
              {t('Stop')}
            </button>
          </div>
        )}
      </header>

      <dl className="facts">
        <div>
          <dt>{t('Start')}</dt>
          <dd>{dateTime(run.started_at)}</dd>
        </div>
        <div>
          <dt>{t('Duration')}</dt>
          <dd>{duration(run.started_at, run.ended_at)}</dd>
        </div>
        <div>
          <dt>{t('Started##scenario')}</dt>
          <dd>{TRIGGER_LABEL[run.trigger] ?? run.trigger}</dd>
        </div>
        <div>
          <dt>{t('Steps')}</dt>
          <dd>
            {t('{reached} of {n}', { reached, n: run.steps.length })}
          </dd>
        </div>
        <div>
          <dt title={t('The steps, and the tasks they handed to other agents')}>{t('Estimated cost')}</dt>
          <dd>
            {usd(cost)}
            {run.max_cost !== null && <span className="muted"> / {usd(run.max_cost)}</span>}
          </dd>
        </div>
      </dl>

      {run.error && <div className="error-box">{run.error}</div>}
      {run.extra && (
        <Fold summary={t('What triggered it')}>
          <pre className="plain-text">{run.extra}</pre>
        </Fold>
      )}

      {/* Under the error, not in place of “Stop”: a late click on “Stop” does not start anything again. */}
      {resume && (
        <ResumePanel
          run={run}
          plan={resume}
          name={(stepId) => {
            const step = run.steps.find((s) => s.id === stepId)!;
            return t('step {step} ({step2})', { step: run.steps.indexOf(step) + 1, step2: stepName(step, agents) });
          }}
          onResumed={reload}
        />
      )}

      {run.steps.length > 1 && (
        <Suspense fallback={null}>
          <div className="panel flow-panel">
            <ScenarioGraph steps={run.steps} links={run.links} agents={agents} states={states} running={running} selectedStep={selected} onSelectStep={select} />
          </div>
        </Suspense>
      )}

      <ol className="step-track">
        {run.steps.map((step, i) => {
          const state = states[step.id]!;
          const look = stepLook(state.status, running);
          const runs = stepRuns.filter((r) => r.scenario_step === step.id);
          const current = runs.at(-1);
          const question = questions.find((q) => q.id === state.questionId);
          const isFinal = finals.includes(step);
          return (
            <li key={step.id} id={`step-panel-${step.id}`} className={`step ${look.marker}${selected === step.id ? ' selected' : ''}`}>
              <StepMarker n={i + 1} state={look.marker} />
              <div className="step-body">
                <div className="row step-head">
                  {isQuestion(step) ? (
                    <span className="step-agent">{t('Ask')}</span>
                  ) : (
                    <a className="step-agent" href={`#/agents/${step.agent}`}>
                      {stepName(step, agents)}
                    </a>
                  )}
                  <span className={`badge ${look.tone}`}>{look.label}</span>
                  {step.forEach && <span className="badge muted">{t('for each')}</span>}
                  {state.items && (
                    <span className="muted small">
                      {tn(state.items.total, '{done} of {n} item{x}', '{done} of {n} items{x}', { done: state.items.done, x: state.items.failed > 0 && t(', {failed} failed##items', { failed: state.items.failed }) })}
                    </span>
                  )}
                  {current && (
                    <span className="muted small">
                      {runs.length > 1 ? t('{n} runs, ', { n: runs.length }) : ''}
                      {usd(runs.reduce((sum, r) => sum + r.cost_usd, 0))}
                    </span>
                  )}
                </div>
                <p className="step-task">{step.task || <span className="muted">{t('Its usual task')}</span>}</p>
                {state.back && (
                  <p className="muted small">
                    {t('Run again by a loop (turn {turn} of {max}).', { turn: state.back.turn, max: state.back.max })}
                  </p>
                )}
                {state.choice && <p className="step-choice">{isQuestion(step) ? t('Answer: “{choice}”', { choice: state.choice }) : t('Chose “{choice}”', { choice: state.choice })}</p>}
                {question?.status === 'en_attente' && <QuestionCard question={question} agentName={run.name} onAnswered={reload} />}
                {current && current.waiting.questions > 0 && (
                  <a className="attention compact" href="#/approvals">
                    <Icon name="approve" size={16} />
                    <span>{t('Waiting for your answer to a question')}</span>
                    <span className="attention-cta">{t('Answer')}</span>
                  </a>
                )}
                {current && current.waiting.approvals > 0 && (
                  <a className="attention compact" href="#/approvals">
                    <Icon name="approve" size={16} />
                    <span>
                      {tn(current.waiting.approvals, '{n} action is waiting for your decision{extra}', '{n} actions are waiting for your decision{extra}', { extra: step.waitApprovals ? t(' (the scenario is waiting for it)') : t(' (the scenario itself continues)') })}
                    </span>
                    <span className="attention-cta">{t('View')}</span>
                  </a>
                )}
                {state.result && !isFinal && (
                  <div className="step-result">
                    <Markdown text={state.result} />
                  </div>
                )}
                {state.message && state.status !== 'termine' && <p className={state.status === 'erreur' ? 'bad-text small' : 'muted small'}>{state.message}</p>}
                {runs.length > 0 && (
                  <span className="step-links-runs">
                    {runs.map((r) => (
                      <a key={r.id} className="small step-link" href={`#/runs/${r.id}`}>
                        {t('Log {extra}', { extra: r.scenario_item !== null ? t('of item {scenario_item}', { scenario_item: r.scenario_item + 1 }) : runs.length > 1 ? `#${r.id}` : t('of the run') })}
                      </a>
                    ))}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      {finals.map((step) => (
        <section key={step.id} className="outcome">
          <h2>{finals.length > 1 ? t('Result of step {step} · {step2}', { step: run.steps.indexOf(step) + 1, step2: stepName(step, agents) }) : t('Final result')}</h2>
          <Markdown text={states[step.id]!.result!} />
        </section>
      ))}

      <ScenarioFiles
        id={run.id}
        refresh={`${run.status}-${stepRuns.length}`}
        label={(stepId) => {
          const step = run.steps.find((s) => s.id === stepId);
          return step ? t('of step {step} ({step2})', { step: run.steps.indexOf(step) + 1, step2: stepName(step, agents) }) : '';
        }}
      />

      {run.state && run.state.trace.length > 0 && (
        <Fold summary={t('What happened ({n})', { n: run.state.trace.length })}>
          <ol className="scenario-trace">
            {run.state.trace.map((entry, i) => (
              <li key={i}>
                <time>{new Date(entry.at).toLocaleTimeString(locale())}</time> {entry.text}
              </li>
            ))}
          </ol>
        </Fold>
      )}
    </>
  );
}

/**
 * Resume a failed, stopped or interrupted run: before the click, what starts again (and is paid for, and asks its
 * questions again) and what keeps its result.
 */
function ResumePanel({ run, plan, name, onResumed }: { run: ScenarioRun; plan: ResumePlan; name: (stepId: string) => string; onResumed: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (plan.refusal) return <p className="muted small">{plan.refusal}</p>;
  const list = (ids: string[]) => ids.map(name).join(', ');
  const several = (ids: string[], one: string, many: string) => (ids.length > 1 ? many : one);
  const resume = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await api.resumeScenarioRun(run.id);
      onResumed();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel resume">
      <ul>
        {plan.redo.length > 0 ? (
          <li>
            {t('{redo} from scratch: {redo2}, then the rest.', { redo: several(plan.redo, t('Restarts'), t('Restart')), redo2: list(plan.redo) })}
          </li>
        ) : (
          <li>{t('The rest restarts.')}</li>
        )}
        {plan.kept.length > 0 && (
          <li>
            {several(plan.kept, t('Keeps its result, without running again'), t('Keep their results, without running again'))} : {list(plan.kept)}.
          </li>
        )}
        {plan.pendingApprovals > 0 && (
          <li>
            {tn(plan.pendingApprovals, '{n} pending action from these steps will be declined: the step will redo it.', '{n} pending actions from these steps will be declined: the step will redo them.')}
          </li>
        )}
      </ul>
      <p className="muted small">
        {t('A step that restarts is redone in full, even what it had already done (an email already sent would go out again). Steps keep the task they had at launch; agents have today’s role and settings.{x}', { x: plan.filesUntil && t(' Its files are kept until {filesUntil}.', { filesUntil: dateTime(plan.filesUntil) }) })}
      </p>
      <ErrorBox message={error} />
      <div>
        <button className="primary" onClick={() => void resume()} disabled={busy}>
          <Icon name="play" size={16} />
          {run.status === 'erreur' ? t('Resume from the failed step') : t('Resume where it stopped')}
        </button>
      </div>
    </section>
  );
}

/**
 * The files of the scenario: can be downloaded until it ends (or until your last decision on its actions), and for 24
 * more hours if it failed, was stopped or interrupted (time enough to resume it).
 */
function ScenarioFiles({ id, refresh, label }: { id: number; refresh: string; label: (stepId: string) => string }) {
  const { data: files } = useData(() => api.scenarioRunFiles(id), [id, refresh]);
  if (!files || files.length === 0) return null;
  return (
    <section className="run-files">
      <h2 className="section-title">{t('Files')}</h2>
      <ul>
        {files.map((f) => (
          <li key={f.id}>
            <Icon name="clip" size={14} />
            {f.purged_at ? <span className="run-file-name">{f.name}</span> : <a href={`/api/run-files/${f.id}`}>{f.name}</a>}
            <span className="muted small">
              {fileSize(f.size)}
              {f.step ? `, ${label(f.step)}` : ''}
              {f.purged_at && t(', deleted at the end of the scenario')}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
