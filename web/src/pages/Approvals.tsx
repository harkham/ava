// “Approvals”: the actions that agents have requested and that are waiting for your decision.
import { useEffect, useState, type ReactNode } from 'react';
import { api, type AgentSummary, type Approval, type Question } from '../api';
import { ImprovementCard } from '../improvements';
import { describeCron } from '../cron-text';
import { ago, dateTime, EmptyState, ErrorBox, Fold, Json, useData } from '../lib';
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

/** A call to approve: what it is for, and all the voice may say. Who is called and the first words are in the summary. */
function CallPreview({ input }: { input: { goal: string } }) {
  return (
    <div className="mail-preview">
      <dl>
        <dt>{t('Purpose')}</dt>
        <dd className="call-goal">{input.goal}</dd>
      </dl>
    </div>
  );
}

/** A change to an agent: its new schedule in words, and each passage of its instructions, before and after. */
function AgentPreview({ input }: { input: { schedule?: string | null; instruction_edits?: Array<{ old: string; new: string }> } }) {
  const lines = (text: string) => text.split('\n').filter((line) => line.trim());
  if (!input.schedule && !input.instruction_edits?.length) return null;
  return (
    <div className="mail-preview">
      {input.schedule && (
        <dl>
          <dt>{t('New schedule')}</dt>
          <dd>{describeCron(input.schedule)}</dd>
        </dl>
      )}
      {input.instruction_edits?.map((edit, i) => (
        <ul className="changes" key={i}>
          {lines(edit.old).map((line, j) => (
            <li key={`old-${j}`} className="retrait"><span className="sr-only">{t('Gone: ')}</span>{line}</li>
          ))}
          {lines(edit.new).map((line, j) => (
            <li key={`new-${j}`} className="ajout"><span className="sr-only">{t('New: ')}</span>{line}</li>
          ))}
        </ul>
      ))}
    </div>
  );
}

/** A question from an agent. */
function QuestionCard({ question, agentName, onAnswered }: { question: Question; agentName: string; onAnswered: () => void }) {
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
        <span>{tr('<strong>{agentName}</strong> is asking you a question', { agentName, strong: (x) => <strong>{x}</strong> })}</span>
        <span className="muted" title={dateTime(question.created_at)}>
          {ago(question.created_at)}
        </span>
        <a href={`#/runs/${question.run_id}`}>{t('See run {run_id}', { run_id: question.run_id })}</a>
      </header>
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

/** You let this action leave from the chat: it does at the end of the countdown, unless you cancel it. */
function Countdown({ leavesIn, busy, onCancel, onLeft }: { leavesIn: number; busy: boolean; onCancel: () => void; onLeft?: () => void }) {
  // The first value holds: the list is read again in the meantime, a little late each time.
  const [end] = useState(() => Date.now() + leavesIn);
  const [now, setNow] = useState(Date.now);
  const seconds = Math.ceil((end - now) / 1000);
  const gone = seconds <= 0;
  useEffect(() => {
    if (gone) {
      const timer = setTimeout(() => onLeft?.(), 1500);
      return () => clearTimeout(timer);
    }
    const timer = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(timer);
  }, [gone]);
  return (
    <div className="row">
      <span role="timer">{gone ? t('One moment…') : tn(seconds, 'It leaves in {n} second.', 'It leaves in {n} seconds.')}</span>
      {!gone && (
        <button disabled={busy} onClick={onCancel}>
          {t('Cancel')}
        </button>
      )}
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
  onLeft,
}: {
  approval: Approval;
  agentName: string;
  agent?: AgentSummary;
  busy: boolean;
  onDecide: (accept: boolean, reason?: string) => void;
  /** It has just left by itself: time to see what became of it. */
  onLeft?: () => void;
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
          {a.tool === 'phone_call' && <CallPreview input={a.input as { goal: string }} />}
          {a.tool === 'update_agent' && <AgentPreview input={a.input as Parameters<typeof AgentPreview>[0]['input']} />}
          <Fold summary={t('Exact parameters')}>
            <Json value={a.input} />
          </Fold>
        </>
      ) : (
        <Json value={a.input} />
      )}
      {a.result && <p className="muted">{t('It did not leave by itself: {reason}', { reason: a.result })}</p>}
      {typeof a.leavesIn === 'number' ? (
        <Countdown leavesIn={a.leavesIn} busy={busy} onCancel={() => onDecide(false)} onLeft={onLeft} />
      ) : (
        <Decision agent={agent} busy={busy} onDecide={onDecide} />
      )}
    </article>
  );
}

/** Your decisions on requests, one or several at once: which ones are being handled, and what went wrong. */
export function useDecisions(onDecided: () => unknown) {
  const [busy, setBusy] = useState<number[]>([]);
  const [error, setError] = useState<string>();
  async function run(ids: number[], action: () => Promise<string | undefined | void>) {
    setBusy(ids);
    setError(undefined);
    try {
      setError((await action()) || undefined);
    } catch (e) {
      // Already decided elsewhere, for example: the reloaded list shows where it stands.
      setError(e instanceof Error ? e.message : String(e));
    }
    await onDecided();
    setBusy([]);
  }
  const decide = (id: number, accept: boolean, reason?: string) =>
    run([id], async () => {
      await (accept ? api.accept(id) : api.reject(id, reason));
    });
  const decideAll = (approvals: Approval[], accept: boolean, reason?: string) => {
    const ids = approvals.map((a) => a.id);
    return run(ids, async () => {
      if (!accept) return void (await api.rejectAll(ids, reason));
      const { failed, left } = await api.acceptAll(ids);
      if (!failed) return;
      const name = approvals.find((a) => a.id === failed.id);
      const failure = t('“{action}” failed: {error}', { action: name?.summary ?? name?.tool ?? failed.id, error: failed.error });
      return left > 0 ? `${failure} ${tn(left, 'The next action is still waiting for you.', 'The {n} next actions are still waiting for you.')}` : failure;
    });
  };
  return { busy, error, decide, decideAll };
}

/**
 * Several requests from the same job: accept or decline them together, after seeing the list. The list is the one shown
 * when you ask to confirm: a request that arrives in the meantime is not part of it.
 */
export function DecideAll({ title, approvals, agentName, busy, onDecide }: {
  title?: ReactNode;
  /** The pending ones, in the order they will run. */
  approvals: Approval[];
  agentName: (approval: Approval) => string;
  busy: boolean;
  onDecide: (approvals: Approval[], accept: boolean, reason?: string) => void;
}) {
  const [asked, setAsked] = useState<{ accept: boolean; list: Approval[] }>();
  const [reason, setReason] = useState('');
  const waiting = new Set(approvals.map((a) => a.id));
  // What was decided meanwhile (on another device) leaves the list by itself.
  const list = asked?.list.filter((a) => waiting.has(a.id)) ?? [];
  const several = new Set(list.map((a) => a.agent_id)).size > 1;
  if (!asked || list.length === 0) {
    return (
      <div className="decide-all">
        {title && <h2>{title}</h2>}
        <div className="row">
          <button disabled={busy} onClick={() => setAsked({ accept: true, list: approvals })}>
            {t('Accept all ({n})', { n: approvals.length })}
          </button>
          <button className="ghost" disabled={busy} onClick={() => setAsked({ accept: false, list: approvals })}>
            {t('Decline all')}
          </button>
        </div>
      </div>
    );
  }
  return (
    <form
      className="decide-all approval"
      onSubmit={(e) => {
        e.preventDefault();
        onDecide(list, asked.accept, reason.trim() || undefined);
      }}
    >
      <p className="approval-summary">
        {asked.accept ? tn(list.length, 'Run this action?', 'Run these {n} actions?') : tn(list.length, 'Decline this action?', 'Decline these {n} actions?')}
      </p>
      <ol>
        {list.map((a) => (
          <li key={a.id}>
            {a.summary ?? <code>{a.tool}</code>}
            {several && <span className="muted small"> {agentName(a)}</span>}
          </li>
        ))}
      </ol>
      {asked.accept ? (
        list.length > 1 && <p className="muted small">{t('They run one after the other, in this order. If one fails, the next ones keep waiting for you.')}</p>
      ) : (
        <input
          aria-label={t('Why you decline')}
          autoFocus
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={t('Why? Optional: the agent will remember it.')}
          maxLength={1000}
        />
      )}
      <div className="row">
        <button type="submit" className={asked.accept ? 'primary' : ''} disabled={busy}>
          {asked.accept ? (busy ? t('Running…##approval') : t('Accept and run')) : t('Decline')}
        </button>
        <button type="button" className="ghost" disabled={busy} onClick={() => setAsked(undefined)}>
          {t('Cancel')}
        </button>
      </div>
    </form>
  );
}

/** The pending requests by job (a run and the tasks it handed over), the most recent job first. */
function byJob(pending: Approval[]): Approval[][] {
  const jobs = new Map<string, Approval[]>();
  for (const a of pending) {
    const { origin } = a;
    const key = origin ? `run-${origin.runId}` : `request-${a.id}`;
    jobs.set(key, [a, ...(jobs.get(key) ?? [])]);
  }
  return [...jobs.values()];
}

/**
 * Everything that is waiting for you, with the buttons to decide: on the Approvals page, and in the message of the day.
 */
export function PendingDecisions({ approvals, agents, reload, empty }: {
  /** Undefined while they load. */
  approvals?: Approval[];
  agents?: AgentSummary[];
  /** After a decision. */
  reload: () => unknown;
  /** Shown when nothing is waiting. */
  empty: ReactNode;
}) {
  const { data: questions, reload: reloadQuestions } = useData(() => api.questions('en_attente'), [], 5000);
  const { data: improvements } = useData(() => api.improvements(), [], 5000);
  const changes = improvements?.filter((i) => i.status === 'proposed');
  const agentName = (id: string) => agents?.find((a) => a.id === id)?.name ?? id;
  const { busy, error, decide, decideAll } = useDecisions(reload);
  const pending = approvals?.filter((a) => a.status === 'en_attente') ?? [];
  const card = (a: Approval) => (
    <ApprovalCard
      key={a.id}
      approval={a}
      agentName={agentName(a.agent_id)}
      agent={agents?.find((ag) => ag.id === a.agent_id)}
      busy={busy.includes(a.id)}
      onDecide={(accept, reason) => decide(a.id, accept, reason)}
      onLeft={() => void reload()}
    />
  );
  return (
    <>
      <ErrorBox message={error} />
      {questions?.map((q) => (
        <QuestionCard
          key={q.id}
          question={q}
          agentName={agentName(q.agent_id)}
          onAnswered={() => {
            void reloadQuestions();
            reload();
          }}
        />
      ))}
      {changes?.map((i) => <ImprovementCard key={i.id} improvement={i} />)}
      {approvals && questions && changes && !pending.length && !questions.length && !changes.length && empty}
      {byJob(pending).map((job) => {
        const origin = job[0]!.origin;
        if (job.length === 1 || !origin) return job.map(card);
        return (
          <section key={'job-' + origin.runId} className="approval-job">
            <DecideAll
              title={<a href={`#/runs/${origin.runId}`}>{t('{agentName}, run {id}', { agentName: agentName(origin.agentId), id: origin.runId })}</a>}
              approvals={job}
              agentName={(a) => agentName(a.agent_id)}
              busy={job.some((a) => busy.includes(a.id))}
              onDecide={decideAll}
            />
            {job.map(card)}
          </section>
        );
      })}
    </>
  );
}

export function ApprovalsPage({ onChange, focus }: { onChange: () => void; focus?: number }) {
  const { data: approvals, error, reload } = useData(() => api.approvals(), [], 5000);
  const { data: agents } = useData(api.agents, []);
  const agentName = (id: string) => agents?.find((a) => a.id === id)?.name ?? id;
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
            {t('The questions agents ask you while working, the actions that never go ahead without your approval, and the changes they propose to their instructions: everything waits here for your decision.')}
          </p>
        </div>
      </header>
      <ErrorBox message={error} />
      <PendingDecisions
        approvals={approvals}
        agents={agents}
        reload={async () => {
          await reload();
          onChange();
        }}
        empty={
          <EmptyState icon="approve" title={t('Nothing is waiting for your decision')}>
            {t('Questions from agents and actions that need your approval arrive here, with a notification.')}
          </EmptyState>
        }
      />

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
                      {a.call || a.run_id ? <a href={a.call ? `#/calls/${a.call.id}` : `#/runs/${a.run_id}`}>{readableResult(a.result)}</a> : readableResult(a.result)}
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
