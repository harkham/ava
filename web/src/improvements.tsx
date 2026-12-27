// The changes an agent proposes to its instructions (src/core/improvements.ts): what you think of a run, the cards that
// announce a proposal. The page where you decide is in pages/Improvement.tsx.
import { useEffect, useState } from 'react';
import { api, type ImprovementSummary, type Run } from './api';
import { ErrorBox, Icon, useData } from './lib';
import { t, tr } from './language';

export const IMPROVEMENT_STATUS: Record<ImprovementSummary['status'], [string, string]> = {
  running: [t('Being prepared'), 'info'],
  proposed: [t('Waiting for you'), 'honey'],
  none: [t('No change'), 'muted'],
  failed: [t('Failed'), 'bad'],
  applied: [t('Applied'), 'ok'],
  dismissed: [t('Dismissed'), 'muted'],
  replaced: [t('Replaced'), 'muted'],
};

/** Refreshes while a proposal is being written, then stops. */
function useImprovements(filter: { run?: number; agent?: string }) {
  const { data, reload } = useData(() => api.improvements(filter), [filter.run, filter.agent]);
  const running = !!data?.some((i) => i.status === 'running');
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(reload, 2000);
    return () => clearInterval(timer);
  }, [running, reload]);
  return { improvements: data ?? [], reload };
}

/** One line on a proposal, leading to its page. */
export function ImprovementCard({ improvement: i }: { improvement: ImprovementSummary }) {
  const title =
    i.status === 'running' ? t('{name} is looking for what to change', { name: i.agentName })
    : i.status === 'none' ? t('Its instructions are not the cause')
    : i.status === 'failed' ? t('No proposal could be written')
    : t('{name} proposes a change to its instructions', { name: i.agentName });
  return (
    <div className="pause-card improvement-card" role="status">
      <Icon name="edit" />
      <div>
        <strong>{title}</strong>
        <p>
          {i.status === 'running'
            ? t('It writes a change, then tries it on past runs. You will be notified when it is ready.')
            : i.status === 'failed' ? i.error : i.explanation}
        </p>
      </div>
      <div className="pause-actions">
        {i.status === 'proposed' ? (
          <a className="button primary" href={`#/improvements/${i.id}`}>{t('See and decide')}</a>
        ) : !['running', 'none', 'failed'].includes(i.status) && (
          <>
            <span className={`badge ${IMPROVEMENT_STATUS[i.status][1]}`}>{IMPROVEMENT_STATUS[i.status][0]}</span>
            <a href={`#/improvements/${i.id}`}>{t('See again')}</a>
          </>
        )}
      </div>
    </div>
  );
}

/** On the agent's page: what it proposes, and what it found about the failures that stopped it. */
export function AgentImprovements({ agentId, failedRun }: { agentId: string; failedRun?: number | null }) {
  const { improvements } = useImprovements({ agent: agentId });
  const { improvements: afterFailure } = useImprovements({ run: failedRun ?? undefined, agent: agentId });
  const found = failedRun && !improvements.length ? afterFailure.filter((i) => i.status === 'none').slice(0, 1) : [];
  return <>{[...improvements, ...found].map((i) => <ImprovementCard key={i.id} improvement={i} />)}</>;
}

/**
 * What you think of a run. “Good” in one tap; “To improve” asks what should change, and the agent proposes it. Your
 * remark also goes into its feedback note in the notebook, so that it counts from the next run, whatever you decide.
 * What you type stays here, safe from the refresh of the run every 10 seconds.
 */
export function Feedback({ run, agentName }: { run: Run; agentName: string }) {
  const failed = run.status === 'erreur';
  const [opinion, setOpinion] = useState(run.opinion);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [noted, setNoted] = useState<string>();
  const { improvements, reload } = useImprovements({ run: run.id });
  const latest = improvements[0];

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }
  const choose = (choice: Run['opinion']) =>
    act(async () => {
      const next = opinion === choice ? null : choice;
      await api.setOpinion(run.id, next);
      setOpinion(next);
      setNoted(undefined);
    });
  const remember = async () => {
    if (text.trim()) setNoted((await api.addFeedback(run.id, opinion ?? 'a_corriger', text)).title);
  };
  const propose = () =>
    act(async () => {
      await remember();
      await api.improve(run.id, text.trim() || undefined);
      setText('');
      await reload();
    });
  const note = () =>
    act(async () => {
      await remember();
      setText('');
    });

  const improving = failed || opinion === 'a_corriger';
  // While a proposal waits, what you have to add goes on its page (“Ask for another version”).
  const deciding = latest?.status === 'running' || latest?.status === 'proposed';
  return (
    <section className="feedback">
      <h2 className="section-title">{failed ? t('Fix this failure') : t('What do you think of it?')}</h2>
      {!failed && (
        <div className="row" role="group" aria-label={t('Your opinion')}>
          <button aria-pressed={opinion === 'bien'} disabled={busy} onClick={() => choose('bien')}>
            <Icon name="check" size={16} />
            {t('Good')}
          </button>
          <button aria-pressed={opinion === 'a_corriger'} disabled={busy} onClick={() => choose('a_corriger')}>
            <Icon name="edit" size={16} />
            {t('To improve')}
          </button>
        </div>
      )}
      {latest && <ImprovementCard improvement={latest} />}
      {(failed || opinion) && !deciding && (
        <>
          <p className="muted small">
            {failed
              ? t('{agentName} looks for the cause in its instructions, and proposes a change, or tells you what is missing. A few calls to its model; nothing changes without your agreement.', { agentName })
              : opinion === 'bien'
                ? t('Noted. When a change is tried, this run is used to check that what works still works.')
                : t('{agentName} proposes a change to its instructions and tries it on this run. A few calls to its model; nothing changes without your agreement.', { agentName })}
          </p>
          <textarea
            rows={3}
            maxLength={1000}
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-label={improving ? t('What should change') : t('What it should remember')}
            placeholder={
              failed ? t('A detail that would help it? Optional.')
              : opinion === 'bien' ? t('What should it keep? Optional. E.g. This format is perfect.')
              : t('e.g. Too long: three lines at most. No temporary contracts.')
            }
          />
          <div className="row">
            {improving && (
              <button className="primary" disabled={busy || (!failed && !text.trim())} onClick={propose}>
                {failed ? t('Look for a fix') : t('Propose a change')}
              </button>
            )}
            {(!failed || text.trim()) && (
              <button className={improving ? 'ghost' : ''} disabled={busy || !text.trim()} onClick={note}>{t('Only add to the notebook')}</button>
            )}
          </div>
        </>
      )}
      <ErrorBox message={error} />
      {noted && (
        <p className="muted small">
          {tr('Added to the note <a>“{noted}”</a>, which it reads on every run.', { noted, a: (x) => <a href="#/notebook">{x}</a> })}
        </p>
      )}
    </section>
  );
}
