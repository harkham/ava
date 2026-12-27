// “Approvals”: the actions that agents have requested and that are waiting for your decision.
import { useEffect, useState } from 'react';
import { api, type AgentSummary, type Approval, type Question } from '../api';
import { ago, dateTime, EmptyState, ErrorBox, Fold, Json, useData } from '../lib';
import { Markdown } from '../markdown';
import { t, tn, tr } from '../language';

/**
 * The result of an action in a few words: the raw JSON of a tool (“[{"items":[{"id":…”) becomes “10 items”, an object
 * its first fields, a text its first line. The full detail stays in the tooltip and the log.
 */
function readableResult(result: string | null): string {
  if (!result) return '—';
  const count = (n: number) => tn(n, '{n} item', '{n} items');
  try {
    const value = JSON.parse(result) as unknown;
    if (Array.isArray(value)) return count(value.length);
    if (value && typeof value === 'object') {
      const entries = Object.entries(value as Record<string, unknown>);
      const list = entries.find(([, v]) => Array.isArray(v));
      if (list) return count((list[1] as unknown[]).length);
      return entries
        .filter(([, v]) => v !== null && typeof v !== 'object')
        .slice(0, 3)
        .map(([k, v]) => t('{name}: {value}', { name: k, value: String(v) }))
        .join(', ') || t('Done##approval');
    }
    return String(value);
  } catch {
    return result.split('\n')[0]!;
  }
}

export const STATUS_LABEL: Record<Approval['status'], [string, string]> = {
  en_attente: [t('Pending'), 'info'],
  acceptee: [t('Accepted'), 'ok'],
  refusee: [t('Declined'), 'muted'],
  echec: [t('Failed'), 'bad'],
};

/** A question from an agent: one tap on a suggested answer, or a free-form answer. The agent resumes right away. */
interface MailInput {
  a: string[];
  cc?: string[];
  cci?: string[];
  objet: string;
  texte: string;
  repondre_a?: string;
  pieces_jointes?: Array<{ fichier: string } | { nom: string; contenu: string }>;
}

/** An email to approve, as it will be sent: enough to decide without opening the parameters. */
function MailPreview({ input }: { input: MailInput }) {
  const files = (input.pieces_jointes ?? []).map((p) => ('fichier' in p ? p.fichier : t('{name} (written by the agent)', { name: p.nom })));
  return (
    <div className="mail-preview">
      <dl>
        <dt>{t('To')}</dt>
        <dd>{input.a.join(', ')}</dd>
        {input.cc?.length ? (
          <>
            <dt>{t('Cc')}</dt>
            <dd>{input.cc.join(', ')}</dd>
          </>
        ) : null}
        {input.cci?.length ? (
          <>
            <dt>{t('Bcc')}</dt>
            <dd>{input.cci.join(', ')}</dd>
          </>
        ) : null}
        {input.repondre_a && (
          <>
            <dt>{t('Reply to')}</dt>
            <dd>{input.repondre_a}</dd>
          </>
        )}
        <dt>{t('Subject')}</dt>
        <dd>{input.objet}</dd>
        {files.length > 0 && (
          <>
            <dt>{t('Attachments')}</dt>
            <dd>{files.join(', ')}</dd>
          </>
        )}
      </dl>
      <pre className="mail-body">{input.texte}</pre>
    </div>
  );
}

/** A question from an agent, or from an “Ask me” step of a scenario (also on the page of the scenario run). */
export function QuestionCard({ question, agentName, onAnswered }: { question: Question; agentName: string; onAnswered: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function send(answer: string) {
    if (!answer.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.answer(question.id, answer.trim());
      onAnswered();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <article className="approval question-card">
      <header className="approval-head">
        {question.scenario_run_id !== null ? (
          <span>
            {tr('The scenario <strong>{scenario_name}</strong> is waiting for your answer', { scenario_name: question.scenario_name ?? '', strong: (x) => <strong>{x}</strong> })}
          </span>
        ) : (
          <span>
            {tr('<strong>{agentName}</strong> is asking you a question', { agentName, strong: (x) => <strong>{x}</strong> })}
          </span>
        )}
        <span className="muted" title={dateTime(question.created_at)}>
          {ago(question.created_at)}
        </span>
        {question.scenario_run_id !== null ? (
          <a href={`#/scenario-runs/${question.scenario_run_id}`}>{t('See the scenario and what it has done')}</a>
        ) : (
          <a href={`#/runs/${question.run_id}`}>{t('See run {run_id}', { run_id: question.run_id })}</a>
        )}
      </header>
      {question.context && (
        <div className="step-result">
          <Markdown text={question.context} />
        </div>
      )}
      <p className="approval-summary">{question.question}</p>
      {question.choices.length > 0 && (
        <div className="row">
          {question.choices.map((choice) => (
            <button key={choice} disabled={busy} onClick={() => send(choice)}>
              {choice}
            </button>
          ))}
        </div>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <input
          className="question-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={question.choices.length > 0 ? t('Or answer freely…') : t('Your answer…')}
          aria-label={t('Your answer')}
          maxLength={2000}
        />
        <button className="primary" type="submit" disabled={busy || !text.trim()}>
          {t('Answer')}
        </button>
      </form>
      <ErrorBox message={error} />
    </article>
  );
}

/**
 * Accept, or reject and say why: the reason, optional, is added to the agent's feedback note in the notebook, which it
 * reads again on each run.
 */
function Decision({ agent, busy, onDecide }: { agent?: AgentSummary; busy: boolean; onDecide: (accept: boolean, reason?: string) => void }) {
  const [refusing, setRefusing] = useState(false);
  const [reason, setReason] = useState('');

  if (refusing && agent) {
    return (
      <form
        className="refusal"
        onSubmit={(e) => {
          e.preventDefault();
          onDecide(false, reason.trim() || undefined);
        }}
      >
        <p className="muted small">{t('Why? Optional: {name} will remember it.', { name: agent.name })}</p>
        <input
          aria-label={t('Why you decline')}
          autoFocus
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={t('e.g. No temporary contracts, only permanent ones.')}
          maxLength={1000}
        />
        <div className="row">
          <button type="submit" disabled={busy}>
            {t('Decline')}
          </button>
          <button type="button" className="ghost" onClick={() => setRefusing(false)}>
            {t('Cancel')}
          </button>
        </div>
      </form>
    );
  }
  return (
    <div className="row">
      <button className="primary" disabled={busy} onClick={() => onDecide(true)}>
        {t('Accept and run')}
      </button>
      <button disabled={busy} onClick={() => (agent ? setRefusing(true) : onDecide(false))}>
        {t('Decline')}
      </button>
    </div>
  );
}

/** An action waiting for your decision: what it will do (summary, email preview, exact parameters) and the buttons. */
export function ApprovalCard({
  approval: a,
  agentName,
  agent,
  busy,
  onDecide,
}: {
  approval: Approval;
  agentName: string;
  agent?: AgentSummary;
  busy: boolean;
  onDecide: (accept: boolean, reason?: string) => void;
}) {
  return (
    <article className="approval" id={`request-${a.id}`}>
      <header className="approval-head">
        <span>
          {tr('<strong>{agentName}</strong> requests <code>{tool}</code>', { agentName, strong: (x) => <strong>{x}</strong>, tool: a.tool, code: (x) => <code>{x}</code> })}
        </span>
        <span className="muted" title={dateTime(a.created_at)}>
          {ago(a.created_at)}
        </span>
        {a.run_id && <a href={`#/runs/${a.run_id}`}>{t('See run {run_id}', { run_id: a.run_id })}</a>}
      </header>
      {a.summary ? (
        <>
          <p className="approval-summary">{a.summary}</p>
          {a.tool === 'mail_envoyer' && <MailPreview input={a.input as MailInput} />}
          <Fold summary={t('Exact parameters')}>
            <Json value={a.input} />
          </Fold>
        </>
      ) : (
        <Json value={a.input} />
      )}
      <Decision agent={agent} busy={busy} onDecide={onDecide} />
    </article>
  );
}

export function ApprovalsPage({ onChange, focus }: { onChange: () => void; focus?: number }) {
  const { data: approvals, error, reload } = useData(() => api.approvals(), [], 5000);
  const { data: questions, reload: reloadQuestions } = useData(() => api.questions('en_attente'), [], 5000);
  const { data: agents } = useData(api.agents, []);
  const agentName = (id: string) => agents?.find((a) => a.id === id)?.name ?? id;
  const [busy, setBusy] = useState<number>();
  const [actionError, setActionError] = useState<string>();

  async function decide(id: number, accept: boolean, reason?: string) {
    setBusy(id);
    setActionError(undefined);
    try {
      await (accept ? api.accept(id) : api.reject(id, reason));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    }
    setBusy(undefined);
    await reload();
    onChange();
  }

  const pending = approvals?.filter((a) => a.status === 'en_attente') ?? [];
  useEffect(() => {
    if (focus && approvals) document.getElementById('request-' + focus)?.scrollIntoView({ block: 'center' });
  }, [focus, !!approvals]);
  const done = approvals?.filter((a) => a.status !== 'en_attente') ?? [];

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>{t('Approvals')}</h1>
          <p className="lead">
            {t('The questions agents ask you while working, and the actions that never go ahead without your approval: they wait here, and only run if you accept.')}
          </p>
        </div>
      </header>
      <ErrorBox message={error ?? actionError} />

      {questions?.map((q) => (
        <QuestionCard
          key={q.id}
          question={q}
          agentName={agentName(q.agent_id)}
          onAnswered={() => {
            void reloadQuestions();
            onChange();
          }}
        />
      ))}
      {approvals && pending.length === 0 && !questions?.length && (
        <EmptyState icon="approve" title={t('Nothing is waiting for your decision')}>
          {t('Questions from agents and actions that need your approval arrive here, with a notification.')}
        </EmptyState>
      )}
      {pending.map((a) => (
        <ApprovalCard
          key={a.id}
          approval={a}
          agentName={agentName(a.agent_id)}
          agent={agents?.find((ag) => ag.id === a.agent_id)}
          busy={busy === a.id}
          onDecide={(accept, reason) => decide(a.id, accept, reason)}
        />
      ))}

      {done.length > 0 && (
        <>
          <h2 className="section-title">{t('Past decisions')}</h2>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="col-opt">{t('No.')}</th>
                  <th className="col-opt">{t('Agent')}</th>
                  <th>{t('Action')}</th>
                  <th>{t('Decision')}</th>
                  <th className="col-opt">{t('Result')}</th>
                  <th>{t('When')}</th>
                </tr>
              </thead>
              <tbody>
                {done.map((a) => (
                  <tr key={a.id}>
                    <td className="mono col-opt">{a.id}</td>
                    <td className="col-opt">{agentName(a.agent_id)}</td>
                    <td title={a.tool}>{a.summary ?? <code>{a.tool}</code>}</td>
                    <td>
                      <span className={`badge ${STATUS_LABEL[a.status][1]}`}>{STATUS_LABEL[a.status][0]}</span>
                    </td>
                    <td className="ellipsis col-opt" title={a.result ?? ''}>
                      {a.run_id ? <a href={`#/runs/${a.run_id}`}>{readableResult(a.result)}</a> : readableResult(a.result)}
                    </td>
                    <td title={dateTime(a.decided_at)}>{ago(a.decided_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
