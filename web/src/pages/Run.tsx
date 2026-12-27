// Inspector of a run: its progress (what the agent says and decides), or everything that happened, round by round, with
// the requests sent to the model (in Claude's format, before their translation for OpenAI). Newest at the top.
import { useEffect, useRef, useState } from 'react';
import { api, activityApi, type Run, type RunEvent } from '../api';
import { progressItems, wordsOf, summarizeDetails } from '../progress';
import { reportPrompt } from '../dots';
import { DotPrompt } from './Dots';
import { Markdown } from '../markdown';
import { dateTime, duration, ErrorBox, fileSize, Fold, go, Icon, Json, StatusBadge, tokens, usd, useData } from '../lib';
import { locale, t, tn, tr } from '../language';

type Mode = 'avancement' | 'detail';
const MODES: Array<[Mode, string]> = [
  ['avancement', t('Progress')],
  ['detail', t('Full detail')],
];
// The chosen mode applies to all runs, until the next choice.
const MODE_KEY = 'hive-journal';

export function RunPage({ id }: { id: number }) {
  const [run, setRun] = useState<Run>();
  // In log order: the next poll (lastId) and the last activity read the last event.
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [error, setError] = useState<string>();
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem(MODE_KEY) === 'detail' ? 'detail' : 'avancement'));
  const lastId = useRef(0);
  const { data: agents } = useData(api.agents, []);

  useEffect(() => {
    lastId.current = 0;
    setEvents([]);
    setRun(undefined);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    // New events every second while the run is going, then every 10 s (a request accepted later is still added to the
    // log).
    const poll = async () => {
      try {
        const data = await api.run(id, lastId.current);
        if (stopped) return;
        setRun(data.run);
        if (data.events.length) {
          lastId.current = data.events.at(-1)!.id;
          setEvents((prev) => [...prev, ...data.events]);
        }
        timer = setTimeout(poll, data.run.status === 'en_cours' ? 1000 : 10000);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id]);

  if (error && !run) return <ErrorBox message={error} />;
  if (!run) return <p className="muted">{t('Loading…')}</p>;
  const agent = agents?.find((a) => a.id === run.agent_id);
  // Your feedback goes into the notebook, which the template and chat harnesses put in their prompt. An agent deleted
  // since then no longer receives any.
  const feedbackPossible = run.status !== 'en_cours' && agent !== undefined;

  const chooseMode = (choice: Mode) => {
    setMode(choice);
    localStorage.setItem(MODE_KEY, choice);
  };

  const start = events.find(e => e.type === 'debut')?.data as { sourceId?: number; extra?: string } | undefined;
  const source = start?.sourceId;
  const contextual = !!(start?.extra || run.scenario_run_id || run.parent_run_id || run.trigger === 'chat' || source);

  const relaunch = async (dryRun: boolean) => {
    try {
      const { runId } = await api.startRun(run.agent_id, run.task, dryRun);
      go(`/runs/${runId}`);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <a className="crumb" href={`#/agents/${run.agent_id}`}>
            <Icon name="back" size={16} />
            {agent?.name ?? run.agent_id}
          </a>
          <h1>
            {t('Run {id}', { id: run.id })}
            <StatusBadge status={run.status} />
            {run.dry_run ? <span className="badge muted">{t('Simulation')}</span> : null}
          </h1>
          <p className="lead task">{run.task}</p>
          {(run.parent_run_id || run.conversation_id || run.scenario_run_id) && (
            <p className="run-origin">
              {run.parent_run_id ? (
                <a href={`#/runs/${run.parent_run_id}`}>{t('Task handed over by run {parent_run_id}', { parent_run_id: run.parent_run_id })}</a>
              ) : run.scenario_run_id ? (
                <a href={`#/scenario-runs/${run.scenario_run_id}`}>{t('Step of a scenario: see all its steps')}</a>
              ) : (
                <a href={`#/chat/${run.conversation_id}`}>{t('Message in the conversation')}</a>
              )}
            </p>
          )}
          {run.status === 'en_cours' && <LastActivity events={events} />}
        </div>
        <div className="head-actions">
          {run.status === 'en_cours' ? (
            <button className="danger" onClick={() => api.cancelRun(run.id)}>
              <Icon name="stop" size={16} />
              {t('Stop')}
            </button>
          ) : (
            <>
              {/* A finished report: discuss it with Ava, who will have it in front of her. (A chat message already has its conversation.) */}
              {run.status === 'termine' && run.result && !run.conversation_id && (
                <a className="button" href={`#/chat/report/${run.id}`}>
                  <Icon name="chat" size={16} />
                  {t('Discuss')}
                </a>
              )}
              <a className="button" href={`#/laboratory/${source ?? run.id}`}>
                <Icon name="chart" size={16} />{source ? t('See the comparison again') : t('Lab · Simulate')}
              </a>
              {/* The Mail agent is run again from its form: its files, its fixed recipients and the approval chosen
                  are not kept with the run. */}
              {run.agent_id === 'courrier' ? (
                <a className="button primary" href="#/agents/courrier">
                  <Icon name="send" size={16} />
                  {t('New email')}
                </a>
              ) : !contextual && (
                <>
                  <button onClick={() => relaunch(true)}>{t('Simulate with the current tools')}</button>
                  <button className="primary" onClick={() => relaunch(false)}>
                    <Icon name="play" size={16} />
                    {t('Run again')}
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </header>

      <ErrorBox message={error} />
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
          <dt>{t('Started')}</dt>
          <dd>{TRIGGER[run.trigger] ?? run.trigger}</dd>
        </div>
        <div>
          <dt>{t('Tokens read')}</dt>
          <dd>{tokens(run.input_tokens + run.cache_read_tokens + run.cache_write_tokens)}</dd>
        </div>
        <div>
          <dt>{t('Tokens written')}</dt>
          <dd>{tokens(run.output_tokens)}</dd>
        </div>
        <div>
          <dt>{t('Estimated cost')}</dt>
          <dd>{usd(run.cost_usd)}</dd>
        </div>
      </dl>

      {/* A task declared not done has both: the reason first, then the agent's report. */}
      {run.error && <div className="error-box">{run.error}</div>}
      {run.result && (
        <section className="outcome">
          <h2>{run.error ? t('Its report') : t('Final answer')}</h2>
          <Markdown text={run.result} />
          {run.status === 'termine' && !run.conversation_id && <Changes runId={run.id} />}
          {run.status === 'termine' && !run.dry_run && !run.conversation_id && run.result.trim() && (
            <Fold summary={t('Prepare a message for Dots')}>
              <p className="muted small">{t('Remove private information before copying. Only the text below will be copied.')}</p>
              <DotPrompt key={run.id} initial={reportPrompt(run)} />
            </Fold>
          )}
        </section>
      )}
      <RunFiles runId={run.id} status={run.status} />
      {feedbackPossible && <Feedback key={run.id} runId={run.id} agentName={agent.name} />}

      <div className="journal-head">
        <h2 className="section-title">{t('Log')}</h2>
        <div className="tabs" role="tablist" aria-label={t('Log display')}>
          {MODES.map(([key, label]) => (
            <button key={key} role="tab" aria-selected={mode === key} className={mode === key ? 'active' : ''} onClick={() => chooseMode(key)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {mode === 'avancement' ? <Progress events={events} running={run.status === 'en_cours'} /> : <Timeline events={events} running={run.status === 'en_cours'} />}
    </>
  );
}

/** The files of the run: can be downloaded until they are deleted (at the end of the run or of the scenario). */
/**
 * Your feedback on the run: added to the agent's feedback note in the notebook (pinned, read by that agent only), which
 * it reads again at each run. What you type stays here, safe from the refresh of the run every 10 seconds.
 */
function Feedback({ runId, agentName }: { runId: number; agentName: string }) {
  const [opinion, setOpinion] = useState<'bien' | 'a_corriger'>();
  const [text, setExactText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [added, setAdded] = useState<string>();

  async function send() {
    if (!opinion) return;
    setBusy(true);
    setError(undefined);
    try {
      setAdded((await api.addFeedback(runId, opinion, text)).title);
      setOpinion(undefined);
      setExactText('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }

  return (
    <section className="feedback">
      <h2 className="section-title">{t('Your feedback')}</h2>
      <p className="muted small">
        {t('What {agentName} should remember from now on. Your feedback is added to its feedback note in the notebook, pinned: it reads it on every run, and you can rewrite it.', { agentName })}
      </p>
      <div className="visibility" role="radiogroup" aria-label={t('Your opinion')}>
        <label className="check">
          <input type="radio" name="feedback-opinion" checked={opinion === 'bien'} onChange={() => setOpinion('bien')} />
          <span>{t('Good')}</span>
        </label>
        <label className="check">
          <input type="radio" name="feedback-opinion" checked={opinion === 'a_corriger'} onChange={() => setOpinion('a_corriger')} />
          <span>{t('To improve')}</span>
        </label>
      </div>
      <textarea
        rows={3}
        maxLength={1000}
        value={text}
        onChange={(e) => setExactText(e.target.value)}
        aria-label={t('What it should remember')}
        placeholder={opinion === 'bien' ? t('e.g. This format is perfect, keep it.') : t('e.g. Too long: three lines at most. No temporary contracts.')}
      />
      <ErrorBox message={error} />
      <div className="row">
        <button className="primary" disabled={busy || !opinion || !text.trim()} onClick={send}>
          {t('Add to the notebook')}
        </button>
        {added && (
          <span className="muted small">
            {tr('Added to the note <a>“{added}”</a>.', { added, a: (x) => <a href="#/notebook">{x}</a> })}
          </span>
        )}
      </div>
    </section>
  );
}

function RunFiles({ runId, status }: { runId: number; status: string }) {
  const { data: files } = useData(() => api.runFiles(runId), [runId, status]);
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
              {fileSize(f.size)}, {f.received ? t('received from an earlier step') : f.origin === 'depose' ? t('attached at the start') : t('written by the agent')}
              {f.purged_at && t(', deleted at the end of the run')}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What has changed since the previous report (same agent, same task), line by line. */
function Changes({ runId }: { runId: number }) {
  const { data } = useData(() => activityApi.comparison(runId), [runId]);
  const [all, setAll] = useState(false);
  const comparison = data?.comparison;
  if (!comparison) return null;
  const { previous, added, removed, lines } = comparison;
  const same = lines && added + removed === 0;
    return (
    <Fold summary={t('Since the previous report: {extra}', { extra: !lines ? t('too long to compare') : same ? t('nothing new') : t('{added} more, {removed} fewer', { added: tn(added, '{n} line', '{n} lines'), removed }) })}>
      <p className="muted small">
        {tr('Compared with <a>run {id}</a>, of {startedAt}.', { id: previous.id, a: (x) => <a href={`#/runs/${previous.id}`}>{x}</a>, startedAt: dateTime(previous.startedAt) })}
      </p>
      {lines && !same && (
        <>
          <ul className="changes">
            {lines
              .filter((line) => all || line.kind !== 'commun')
              .map((line, i) => (
                <li key={i} className={line.kind}>
                  {line.kind !== 'commun' && <span className="sr-only">{line.kind === 'ajout' ? t('New: ') : t('Gone: ')}</span>}
                  {line.text.replace(/^\s*[-*•] /, '')}
                </li>
              ))}
          </ul>
          <button className="ghost small-button" onClick={() => setAll(!all)}>
            {all ? t('Only what changes') : t('Also show what did not change')}
          </button>
        </>
      )}
    </Fold>
  );
}

const TRIGGER: Record<string, string> = {
  manuel: t('From the interface'),
  planifie: t('By the schedule'),
  nouveaute: t('Because there was something new'),
  scenario: t('Step of a scenario'),
  webhook: t('From outside, with its API key'),
  cli: t('From the command line'),
  test: t('Test'),
  chat: t('From the chat'),
  agent: t('By another agent'),
};

/** Splits the log into rounds: a round starts at each request sent to Claude. */
function groupByTurn(events: RunEvent[]): Array<{ turn: number | null; events: RunEvent[] }> {
  const groups: Array<{ turn: number | null; events: RunEvent[] }> = [];
  let turn = 0;
  for (const event of events) {
    if (event.type === 'requete_claude') groups.push({ turn: ++turn, events: [] });
    else if (groups.length === 0 || ((event.type === 'fin' || event.type === 'erreur') && groups.at(-1)!.turn !== null)) {
      groups.push({ turn: null, events: [] });
    }
    groups.at(-1)!.events.push(event);
  }
  return groups;
}

function Waiting() {
  return (
    <p className="waiting">
      <span className="hex-glyph running" aria-hidden />
      {t('The agent is working…')}
    </p>
  );
}

// Both modes group in log order, then reverse for display. The key of a group is its first event, which does not change
// when the group grows: an open fold stays open, and on the right group.

/** All the detail, round by round, newest at the top. */
function Timeline({ events, running }: { events: RunEvent[]; running: boolean }) {
  return (
    <div className="timeline">
      {running && <Waiting />}
      {groupByTurn(events)
        .reverse()
        .map((group) => (
          <section key={group.events[0]!.id} className={group.turn ? 'turn' : 'turn plain'}>
            {group.turn && <TurnHeader turn={group.turn} events={group.events} />}
            <ol>
              {[...group.events].reverse().map((event) => (
                <EventItem key={event.id} event={event} />
              ))}
            </ol>
          </section>
        ))}
    </div>
  );
}

/** What the agent says and decides, newest at the top; each series of detail steps fits on one folded line. */
function Progress({ events, running }: { events: RunEvent[]; running: boolean }) {
  const elements = progressItems(events).reverse();
  return (
    <div className="timeline">
      {running && <Waiting />}
      {elements.length > 0 && (
        <section className="turn avancement">
          <ol>
            {elements.map((element) =>
              element.type === 'details' ? (
                <li key={`details-${element.events[0]!.id}`} className="event details">
                  <Fold summary={summarizeDetails(element.events)}>
                    <ol>
                      {[...element.events].reverse().map((event) => (
                        <EventItem key={event.id} event={event} />
                      ))}
                    </ol>
                  </Fold>
                </li>
              ) : (
                <ProgressItem key={element.event.id} event={element.event} />
              ),
            )}
          </ol>
        </section>
      )}
    </div>
  );
}

/**
 * A sentence from the agent in full; a note from the harness on one line, its detail folded; the rest as in the detail.
 */
function ProgressItem({ event }: { event: RunEvent }) {
  const words = wordsOf(event);
  const hour = <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString(locale())}</time>;
  if (words) {
    return (
      <li className="event speech">
        <div className="event-head">
          <span className="event-type">{t('Agent')}</span>
          {hour}
        </div>
        <div className="event-body">
          <div className="block text">{words}</div>
        </div>
      </li>
    );
  }
  if (event.type === 'log') {
    const documentId = (event.data as { documentId?: unknown } | null)?.documentId;
    return (
      <li className="event log">
        <div className="event-head">
          <span className="event-title">{event.title}</span>
          {typeof documentId === 'string' && (
            <a href={`https://docs.google.com/document/d/${encodeURIComponent(documentId)}/edit`} target="_blank" rel="noreferrer">{t('Read the report')}</a>
          )}
          {hour}
        </div>
        {event.data != null && (
          <div className="event-body">
            <Fold summary={t('Detail')}>
              <Json value={event.data} />
            </Fold>
          </div>
        )}
      </li>
    );
  }
  return <EventItem event={event} />;
}

// Everything Claude read: the part outside the cache, plus what was written to the cache or read back from it.
const inputTokens = (usage?: Record<string, number | null>) =>
  (usage?.input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0);

function TurnHeader({ turn, events }: { turn: number; events: RunEvent[] }) {
  const response = events.find((e) => e.type === 'reponse_claude')?.data as Record<string, any> | undefined;
  const tools = events.filter((e) => e.type === 'appel_outil').length;
  return (
    <header className="turn-head">
      <h3>{t('Turn {turn}', { turn })}</h3>
      {response && (
        <span className="turn-meta">
          <span>{(response.duration_ms / 1000).toFixed(1)} s</span>
          <span>{t('{usage} read', { usage: tokens(inputTokens(response.usage)) })}</span>
          {response.usage?.cache_read_input_tokens ? <span>{t('{cache_read_input_tokens} of them from the cache', { cache_read_input_tokens: tokens(response.usage.cache_read_input_tokens) })}</span> : null}
          <span>{t('{output_tokens} written', { output_tokens: tokens(response.usage?.output_tokens ?? 0) })}</span>
          {tools > 0 && <span>{tn(tools, '{n} tool', '{n} tools')}</span>}
        </span>
      )}
    </header>
  );
}

const TYPE_LABEL: Record<string, string> = {
  debut: t('Start'),
  log: t('Harness note'),
  requete_claude: t('Sent to the model'),
  reponse_claude: t('The model answers'),
  appel_outil: t('Tool call'),
  resultat_outil: t('Result'),
  validation: t('Approval'),
  sous_execution: t('Task handed over'),
  question: t('Question'),
  erreur: t('Error'),
  fin: t('Done'),
};

function EventItem({ event }: { event: RunEvent }) {
  const data = (event.data ?? {}) as Record<string, any>;
  const isToolError = event.type === 'resultat_outil' && data.isError;
  return (
    <li className={`event ${event.type}${isToolError ? ' failed' : ''}`}>
      <div className="event-head">
        <span className="event-type">{TYPE_LABEL[event.type] ?? event.type}</span>
        <span className="event-title">{titleOf(event, data)}</span>
        <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString(locale())}</time>
      </div>
      <div className="event-body">
        <EventBody type={event.type} data={data} />
      </div>
    </li>
  );
}

function titleOf(event: RunEvent, data: Record<string, any>): string {
  switch (event.type) {
    case 'requete_claude':
      return data.model ?? '';
    case 'reponse_claude':
      return STOP[data.stop_reason] ?? data.stop_reason ?? '';
    case 'debut':
      return data.task ? '' : event.title;
    case 'fin':
      return '';
    default:
      return event.title;
  }
}

const STOP: Record<string, string> = {
  tool_use: t('wants to use tools'),
  end_turn: t('has finished'),
  max_tokens: t('cut off: length limit reached'),
  refusal: t('refuses the request'),
  pause_turn: t('is pausing'),
};

function EventBody({ type, data }: { type: string; data: Record<string, any> }) {
  switch (type) {
    case 'debut':
      return (
        <p className="meta">
          <span>{data.settings?.model}</span>
          <span>{t('{effort} effort', { effort: data.settings?.effort })}</span>
          {data.dryRun && <span>{t('simulation')}</span>}
        </p>
      );
    case 'requete_claude':
      return <RequestView params={data} />;
    case 'reponse_claude':
      return (
        <>
          <Blocks blocks={data.content ?? []} />
          {data.stop_details && <Json value={data.stop_details} />}
          <Fold summary={t('Raw response (JSON)')}>
            <p className="meta">
              <span>{data.model}</span>
              <span>{t('stop: {stop_reason}', { stop_reason: data.stop_reason })}</span>
              {data.usage?.cache_read_input_tokens ? <span>{t('{cache_read_input_tokens} read from the cache', { cache_read_input_tokens: tokens(data.usage.cache_read_input_tokens) })}</span> : null}
              {data.request_id && <span className="mono">{data.request_id}</span>}
            </p>
            <Json value={data} />
          </Fold>
        </>
      );
    case 'appel_outil':
      // The parameters are already visible in Claude's response just above.
      return (
        <Fold summary={t('Parameters received by the tool')}>
          <Json value={data.input} />
        </Fold>
      );
    case 'resultat_outil':
      return <pre className="plain">{data.result}</pre>;
    case 'validation':
      return data.approvalId ? (
        <p>
          <a href="#/approvals">{t('Decide in “Approvals”')}</a>
        </p>
      ) : data.result || data.error ? (
        <pre className="plain">{data.result ?? data.error}</pre>
      ) : null;
    case 'question':
      // The question asked (data.choices), then its answer (data.answer), or nothing in time.
      return data.answer ? (
        <pre className="plain">{data.answer}</pre>
      ) : data.choices ? (
        <p>
          {data.choices.length > 0 && <>{t('Suggested answers: {choices}.', { choices: data.choices.join(', ') })} </>}
          <a href="#/approvals">{t('Answer in “Approvals”')}</a>
        </p>
      ) : null;
    case 'sous_execution':
      return (
        <p>
          <a href={`#/runs/${data.runId}`}>{t('See its run and its log')}</a>
        </p>
      );
    case 'erreur':
      return data.stack ? (
        <Fold summary={t('Call stack')}>
          <pre className="plain">{data.stack}</pre>
        </Fold>
      ) : null;
    default:
      return Object.keys(data).length && type !== 'fin' ? <Json value={data} /> : null;
  }
}

/** The request sent to the model, split up to be readable, with the raw JSON next to it. */
function RequestView({ params }: { params: Record<string, any> }) {
  const messages: any[] = params.messages ?? [];
  const first = messages.length === 1 && typeof messages[0]?.content === 'string' ? messages[0].content : null;
  return (
    <>
      <p className="meta">
        <span>
          {tn(messages.length, '{n} message', '{n} messages')}
        </span>
        <span>{t('{n} tools', { n: (params.tools ?? []).length })}</span>
        <span>{t('max_tokens {max_tokens}', { max_tokens: params.max_tokens })}</span>
        {params.output_config?.effort && <span>{t('{effort} effort', { effort: params.output_config.effort })}</span>}
        {params.cache_control && <span>{t('automatic cache')}</span>}
      </p>
      {first && <div className="block user-message">{first}</div>}
      <div className="folds">
        <Fold summary={t('System prompt')}>
          {typeof params.system === 'string' ? (
            <pre className="plain">{params.system}</pre>
          ) : (
            (params.system ?? []).map((block: Record<string, any>, i: number) => (
              <div key={i}>
                <pre className="plain">{block.type === 'text' ? block.text : JSON.stringify(block, null, 2)}</pre>
                {block.cache_control && <p className="meta">{t('Cache point: everything before it (tools and system prompt) is cached.')}</p>}
              </div>
            ))
          )}
        </Fold>
        <Fold summary={t('Full history ({n})', { n: messages.length })}>
          {messages.map((m, i) => (
            <div key={i} className="message">
              <span className="role">{m.role === 'user' ? t('User or tools') : t('Model')}</span>
              {typeof m.content === 'string' ? <pre className="plain">{m.content}</pre> : <Blocks blocks={m.content} />}
            </div>
          ))}
        </Fold>
        <Fold summary={t('Raw request (JSON)')}>
          <Json value={params} />
        </Fold>
      </div>
    </>
  );
}

function Blocks({ blocks }: { blocks: any[] }) {
  return (
    <div className="blocks">
      {blocks.map((block, i) => {
        switch (block.type) {
          case 'text':
            return (
              <div key={i} className="block text">
                {block.text}
                {block.citations?.length ? (
                  <span className="citations">
                    {[...new Set<string>(block.citations.map((c: any) => c.url).filter(Boolean))].map((url) => (
                      <SafeLink key={url} url={url} />
                    ))}
                  </span>
                ) : null}
              </div>
            );
          case 'thinking':
            return block.thinking ? (
              <div key={i} className="block thinking">
                <span className="block-label">{t('Thinking, summarized')}</span>
                {block.thinking}
              </div>
            ) : null;
          case 'tool_use':
            return (
              <div key={i} className="block tool-use">
                <code className="tool-call">{block.name}</code>
                <code className="tool-args">{JSON.stringify(block.input)}</code>
              </div>
            );
          case 'tool_result':
            return (
              <div key={i} className={`block tool-result${block.is_error ? ' failed' : ''}`}>
                <span className="block-label">{t('Result{extra}', { extra: block.is_error ? t(' (error)##tool result') : '' })}</span>
                <pre className="plain">{typeof block.content === 'string' ? block.content : JSON.stringify(block.content, null, 2)}</pre>
              </div>
            );
          case 'server_tool_use':
            // Tool run by the API itself (web search, page reading).
            return (
              <div key={i} className="block tool-use server">
                <Icon name="web" size={15} />
                <span>
                  {block.name === 'web_search'
                    ? t('Web search: “{query}”', { query: block.input?.query ?? '' })
                    : block.name === 'web_fetch'
                      ? t('Reading: {url}', { url: block.input?.url ?? '' })
                      : block.name}
                </span>
              </div>
            );
          case 'web_search_tool_result':
          case 'web_fetch_tool_result':
            return <WebResult key={i} block={block} />;
          case 'fallback':
            return (
              <div key={i} className="block warn-text">
                {t('Fallback model: {model} refused, {model2} continued.', { model: block.from?.model, model2: block.to?.model })}
              </div>
            );
          default:
            return (
              <div key={i} className="block">
                <span className="block-label">{block.type}</span>
              </div>
            );
        }
      })}
    </div>
  );
}

/** Link to an address that came from the web: only http(s), opened separately. */
function SafeLink({ url, label }: { url: string; label?: string }) {
  if (!/^https?:\/\//i.test(url)) return <span>{label ?? url}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {label ?? new URL(url).host}
    </a>
  );
}

/** Result of a web search (list of pages) or of a page reading, returned by the API. */
function WebResult({ block }: { block: any }) {
  const content = block.content;
  if (!content || content.type?.endsWith('_error')) {
    return <div className="block tool-result failed">{t('Failed: {error_code}', { error_code: content?.error_code ?? t('unknown') })}</div>;
  }
  if (Array.isArray(content)) {
    return (
      <div className="block tool-result">
        <span className="block-label">{tn(content.length, '{n} result', '{n} results')}</span>
        <ul className="web-results">
          {content.map((r: any, n: number) => (
            <li key={n}>
              <SafeLink url={r.url} label={r.title || r.url} />
              {r.page_age && <span className="muted"> ({r.page_age})</span>}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="block tool-result">
      <span className="block-label">{t('Page read')}</span>
      <SafeLink url={content.url ?? ''} label={content.content?.title || content.url} />
    </div>
  );
}

/**
 * While it is running: how long since anything moved in the log, and the last thing done. A long command on a server,
 * or a question waiting for your answer, leaves nothing in the log before it ends: without this, the run would look
 * frozen.
 */
function LastActivity({ events }: { events: Array<{ at: string; title: string }> }) {
  const last = events.at(-1);
  if (!last) return null;
  const minutes = Math.floor((Date.now() - new Date(last.at).getTime()) / 60_000);
  const title = last.title.split('\n')[0]!;
  return (
    <p className={`run-activity${minutes >= 5 ? ' calm' : ''}`}>
      {t('{extra}, last step:', { extra: minutes < 1 ? t('Working') : t('Nothing new for {minutes} min', { minutes }) })} <span>{title.length > 120 ? `${title.slice(0, 120)}…` : title}</span>
      {minutes >= 5 && t(' (a long command on a server, or a question waiting for your answer).')}
    </p>
  );
}
