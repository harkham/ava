// The corrections you accepted (src/core/corrections.ts): the list in an agent's Instructions, what a proposal does to
// them, the cards that announce an old mistake, and the check to start after changing the general model.
import { useEffect, useState } from 'react';
import { api, type AgentCorrections, type AgentDetail, type Correction, type CorrectionCheck, type Diagnostic, type ProposalReview } from './api';
import { ago, ErrorBox, Fold, Icon, Toggle, usd, useData, useSaver } from './lib';
import { Markdown } from './markdown';
import { isReliable } from './model-servers';
import { Card } from './pauses';
import { t, tn, tr } from './language';

/** Only the first one is a success: a doubt or an error must not look like one. */
const VERDICT: Record<CorrectionCheck['verdict'], [string, string]> = {
  holds: [t('Holds'), 'ok'],
  broken: [t('Is back'), 'bad'],
  unstable: [t('Not every time'), 'honey'],
  unsure: [t('Uncertain'), 'honey'],
  failed: [t('Check failed'), 'honey'],
};
/** What needs you first, then what is not known, then what holds. */
const ORDER = ['broken', 'unstable', 'unsure', 'failed', null, 'holds'];
const rank = (c: Correction) => (c.status === 'manual' ? ORDER.length : ORDER.indexOf(c.check?.verdict ?? null));
function CheckBadge({ correction: c }: { correction: Correction }) {
  const [label, tone] = c.status === 'checking' ? [t('Being prepared'), 'info'] : c.status === 'manual' ? [t('Not checked'), 'muted'] : c.check ? VERDICT[c.check.verdict] : [t('To check'), 'muted'];
  return <span className={`badge ${tone}`}>{label}</span>;
}

/** What the last check saw: the passage at fault, then the whole answer. */
function CheckDetail({ check }: { check: CorrectionCheck }) {
  return (
    <>
      {check.verdict === 'unstable' && <p className="small">{t('Asked twice, the agent made this mistake once.')}</p>}
      {check.verdict === 'unsure' && <p className="small">{t('Reading this answer was not enough to decide: have a look yourself.')}</p>}
      {check.verdict === 'failed' ? <ErrorBox message={check.evidence ?? undefined} /> : check.evidence && <p className="small">{t('At fault: “{passage}”', { passage: check.evidence })}</p>}
      {check.answer && <Fold summary={t('Its answer')}><Markdown text={check.answer} /></Fold>}
    </>
  );
}

/** version: changes when the instructions are saved, which starts a check. */
export function Corrections({ agent, version }: { agent: AgentDetail; version: number }) {
  const { data, error, reload } = useData(() => api.corrections(agent.id), [agent.id, version]);
  const { busy, run, feedback } = useSaver(() => void reload());
  const working = !!data && (data.running || data.corrections.some((c) => c.status === 'checking'));
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(reload, 2000);
    return () => clearInterval(timer);
  }, [working, reload]);
  if (!data) return <ErrorBox message={error} />;
  const active = data.corrections.filter((c) => c.status === 'active');
  const held = active.filter((c) => c.check?.verdict === 'holds').length;
  return (
    <section className="panel corrections">
      <div className="row between">
        <h2>{t('Corrections you accepted')}</h2>
        {active.length > 0 && (
          <span className="muted small">
            {data.running ? t('Checking…') : tn(active.length, '{held} of {n} holds', '{held} of {n} hold', { held })}
            {!data.running && data.checkedAt && ` · ${ago(data.checkedAt)}`}
          </span>
        )}
      </div>
      <p className="muted small">
        {data.corrections.length
          ? t('Ava asks the original run again, without tools, and reads the answer. She tells you when an old mistake comes back; nothing is changed without you.')
          : t('None yet. Correct a run with “To improve” and apply the change: your remark is kept here, and Ava checks that the mistake does not come back.')}
      </p>
      {data.judge && active.length > 0 && <JudgeNotice judge={data.judge} />}
      {data.problem && !data.running && active.length > 0 && <p className="notice">{t('Not all were checked. {problem}', { problem: data.problem })}</p>}
      {data.corrections.length > 0 && (
        <ul className="correction-list">
          {[...data.corrections].sort((a, b) => rank(a) - rank(b)).map((c) => <CorrectionRow key={c.id} correction={c} onChange={reload} />)}
        </ul>
      )}
      {active.length > 0 && (
        <div className="row between">
          <div className="row">
            <button disabled={busy || working} onClick={() => run(() => api.checkCorrections(agent.id), '')}>{t('Check now')}</button>
            <span className="muted small">{t('About {cost}, in the spending of {name}', { cost: usd(data.cost), name: agent.name })}</span>
          </div>
          <span className="row correction-automatic">
            <span className="small">{t('Check when the agent changes')}</span>
            <Toggle
              label={t('Check when the instructions or the model change')}
              checked={data.automatic}
              disabled={busy}
              onChange={(on) => run(() => api.saveSettings(agent.id, { checkCorrections: on }), '')}
            />
          </span>
        </div>
      )}
      {feedback}
      {data.corrections.length > 0 && <p className="muted small">{t('Each one keeps its own copy of what the run had read, even once the logs are erased. Removing it erases that copy.')}</p>}
    </section>
  );
}

/** Whoever checks the corrections must be trusted: Claude was measured, a model of your servers has to be. */
function JudgeNotice({ judge: { name, score } }: { judge: NonNullable<AgentCorrections['judge']> }) {
  if (score && isReliable(score)) return null;
  return (
    <p className="notice">
      {score
        ? t('{name} is not reliable to check them: it was right {right} times out of {total}. Read its answers yourself.', { name, right: score.right, total: score.total })
        : tr('{name} also checks them, and how well it does was never measured: <a>do it in Settings</a>.', { name, a: (x) => <a href="#/settings/data">{x}</a> })}
    </p>
  );
}

function CorrectionRow({ correction: c, onChange }: { correction: Correction; onChange: () => void }) {
  const [rule, setRule] = useState<string>();
  const [removing, setRemoving] = useState(false);
  const { busy, run, feedback } = useSaver(() => { setRule(undefined); onChange(); });
  const waiting = c.status === 'checking';
  return (
    <li>
      <details>
        <summary>
          <CheckBadge correction={c} />
          <span>{c.rule ?? c.remark}</span>
        </summary>
        <div className="correction-body">
          <p className="muted small">
            {tr('Your remark on <a>run {runId}</a>: “{remark}”', { runId: c.runId, remark: c.remark, a: (x) => <a href={`#/runs/${c.runId}`}>{x}</a> })}
          </p>
          {c.problem && <p className="small">{c.problem}</p>}
          {c.check && <CheckDetail check={c.check} />}
          {!waiting && rule === undefined && !removing && (
            <div className="row">
              <button onClick={() => setRule(c.rule ?? '')}>{t('Change the rule')}</button>
              <button onClick={() => setRemoving(true)}>{t('Remove')}</button>
            </div>
          )}
          {rule !== undefined && (
            <form onSubmit={(e) => { e.preventDefault(); void run(() => api.saveCorrection(c.id, rule), ''); }}>
              <label className="small" htmlFor={`rule-${c.id}`}>{t('A rule that can be checked by reading an answer. Empty: Ava writes it again.')}</label>
              <textarea id={`rule-${c.id}`} rows={2} maxLength={300} value={rule} autoFocus onChange={(e) => setRule(e.target.value)} />
              <div className="row">
                <button type="submit" className="primary" disabled={busy}>{t('Save and try it')}</button>
                <button type="button" className="ghost" onClick={() => setRule(undefined)}>{t('Cancel')}</button>
              </div>
            </form>
          )}
          {removing && (
            <div className="row">
              <span className="small">{t('Ava will no longer check it. The instructions do not change.')}</span>
              <button className="danger" disabled={busy} onClick={() => run(() => api.deleteCorrection(c.id), '')}>{t('Remove')}</button>
              <button className="ghost" onClick={() => setRemoving(false)}>{t('Cancel')}</button>
            </div>
          )}
          {feedback}
        </div>
      </details>
    </li>
  );
}

/** On the page of a proposal: do the corrections you accepted before still hold with the new instructions? */
export function ReviewOfProposal({ review, agentId }: { review: ProposalReview; agentId: string }) {
  const { checks, status, problem } = review;
  if (!checks.length && !problem) return null;
  const held = checks.filter((c) => c.verdict === 'holds');
  const others = checks.filter((c) => c.verdict !== 'holds').sort((a, b) => ORDER.indexOf(a.verdict) - ORDER.indexOf(b.verdict));
  return (
    <section className="panel corrections">
      <div className="row between">
        <h2>{t('Your earlier corrections')}</h2>
        {checks.length > 0 && <span className="muted small">{tn(checks.length, '{held} of {n} holds', '{held} of {n} hold', { held: held.length })}</span>}
      </div>
      {status === 'stopped' && <p className="notice">{t('Not all were checked. {problem}', { problem: problem ?? '' })}</p>}
      {others.length > 0 && <ProposalChecks checks={others} open />}
      {others.some((c) => c.verdict === 'broken') && (
        <p className="muted small">
          {tr('Ask for another version, or, if you no longer want this correction, remove it in <a>Instructions</a>.', { a: (x) => <a href={`#/agents/${agentId}/code`}>{x}</a> })}
        </p>
      )}
      {held.length > 0 && (others.length > 0 ? <Fold summary={t('Those that hold')}><ProposalChecks checks={held} /></Fold> : <ProposalChecks checks={held} />)}
    </section>
  );
}
const ProposalChecks = ({ checks, open }: { checks: ProposalReview['checks']; open?: boolean }) => (
  <ul className="correction-list">
    {checks.map((c) => (
      <li key={c.correctionId}>
        <details open={open && c.verdict === 'broken'}>
          <summary>
            <span className={`badge ${VERDICT[c.verdict][1]}`}>{VERDICT[c.verdict][0]}</span>
            <span>{c.rule}</span>
          </summary>
          <div className="correction-body">
            <p className="muted small">{t('Your remark: “{remark}”', { remark: c.remark })}</p>
            <CheckDetail check={c} />
          </div>
        </details>
      </li>
    ))}
  </ul>
);

/** On Today and in the message of the day: the agents that make again a mistake you had corrected. */
export const ComebackCards = ({ data }: { data: Diagnostic }) =>
  data.comebacks.map(({ agentId, agentName, rules }) => (
    <Card
      key={agentId}
      icon="warning"
      title={tn(rules.length, '{name}: an old mistake is back', '{name}: {n} old mistakes are back', { name: agentName })}
      actions={<a className="button" href={`#/agents/${agentId}/code`}>{t('See')}</a>}
    >
      {rules.join(' · ')}
    </Card>
  ));

/** Under the general model: it may concern many agents, so nothing is checked without your agreement. */
export function UncheckedWithModel({ model }: { model: string }) {
  const { data } = useData(api.uncheckedCorrections, [model]);
  const { busy, run, feedback } = useSaver(() => setStarted(model));
  const [started, setStarted] = useState<string>();
  if (started === model) return <p className="muted small">{t('Checking in the background. You will be told if an old mistake comes back.')}</p>;
  if (!data?.length) return null;
  const count = data.reduce((sum, a) => sum + a.corrections, 0);
  return (
    <div className="unchecked">
      <p className="small">
        {tn(count, '{n} correction you accepted was not checked with this model: {names}.', '{n} corrections you accepted were not checked with this model: {names}.', { names: data.map((a) => a.name).join(', ') })}
      </p>
      <div className="row">
        <button disabled={busy} onClick={() => run(() => api.checkUnchecked(data.map((a) => a.id)), '')}>
          <Icon name="check" size={16} />
          {t('Check now')}
        </button>
        <span className="muted small">{t('About {cost}', { cost: usd(data.reduce((sum, a) => sum + a.cost, 0)) })}</span>
        {feedback}
      </div>
    </div>
  );
}
