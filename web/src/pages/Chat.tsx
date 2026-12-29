// The main chat: you talk to Ava (agent “hive”, harness “chat”), who answers with the notebook and the web and hands
// the rest over to your agents. Each message is a run (“Log” link); the tasks handed over appear under the reply.
import { useEffect, useRef, useState } from 'react';
import { api, chatApi, type ChatMessage, type Conversation, type ConversationAbout, type ConversationDetail, type Overview } from '../api';
import { ApprovalCard, DecideAll, STATUS_LABEL, useDecisions } from './Approvals';
import { Markdown } from '../markdown';
import { ago, base64Of, duration, ErrorBox, FileChips, go, HexGlyph, Icon, Logo, NotificationBell, useData, usd } from '../lib';
import { takeShared, type Shared } from '../share';
import { DICTATION_ERRORS, SpeechRecognitionApi, useHandsFree, useVoiceConversation, VoiceStage, voiceSupported, type Dictation } from '../voice';
import { locale, t, tn, tr } from '../language';

/**
 * listen: start a voice conversation right away (#/chat/voice, the shortcut of the installed app). shared: take what
 * another app has just shared (#/chat/share).
 */
export function ChatPage({ id, aboutRunId, listen = false, shared = false, overview }: { id?: number; aboutRunId?: number; listen?: boolean; shared?: boolean; overview?: Overview }) {
  const [query, setQuery] = useState('');
  const [archived, setArchived] = useState(false);
  const [offset, setOffset] = useState(0);
  const { data: conversations, error: listError, reload: reloadList } = useData(
    () => chatApi.find(query, archived, offset), [id, query, archived, offset],
  );
  const [detail, setDetail] = useState<ConversationDetail>();
  const [error, setError] = useState<string>();
  // Reloads the conversation right away (after a message is sent), without waiting for the next refresh.
  const refresh = useRef<() => void>(undefined);

  // A single stream per reply. After a disconnection, read the message again before reconnecting.
  useEffect(() => {
    setDetail(undefined);
    setError(undefined);
    if (id === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stream: EventSource | undefined;
    let latest = 0;
    let wasBusy = true;
    const stop = () => {
      latest++;
      clearTimeout(timer);
      stream?.close();
    };
    const load = async () => {
      stop();
      const mine = latest;
      const visible = document.visibilityState === 'visible';
      try {
        const next = await chatApi.conversation(id, visible);
        if (mine !== latest) return;
        setDetail(next);
        setError(undefined);
        const running = next.messages.find(m => m.status === 'en_cours');
        if (running && typeof EventSource !== 'undefined') {
          const events = new EventSource(`/api/conversations/${id}/stream?run=${running.runId}&visible=${Number(visible)}`);
          stream = events;
          events.onmessage = event => {
            if (mine !== latest) return;
            const update = JSON.parse(event.data) as { done?: boolean; text?: string; append?: string; message?: ChatMessage };
            if (update.done) return void load();
            setDetail(d => d && ({ ...d, messages: d.messages.map(m => m.runId !== running.runId ? m :
              update.message ?? { ...m, partial: update.append ? (m.partial ?? '') + update.append : update.text ?? null }) }));
          };
          events.onerror = () => {
            events.close();
            if (mine === latest) timer = setTimeout(load, 1500);
          };
        } else if (running) timer = setTimeout(load, 1500);
        else {
          if (wasBusy) void reloadList();
          // A decision that can come from elsewhere, or a phone call whose report is still to come.
          if (next.messages.some(m => m.approvals.some(a => a.status === 'en_attente' || a.call?.running))) timer = setTimeout(load, 5000);
        }
        wasBusy = next.busy;
      } catch (e) {
        if (mine === latest) setError(e instanceof Error ? e.message : String(e));
      }
    };
    void load();
    refresh.current = load;
    document.addEventListener('visibilitychange', load);
    window.addEventListener('online', load);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', load);
      window.removeEventListener('online', load);
    };
  }, [id]);

  // What was shared, until the message leaves: Ava then treats the conversation as holding outside content.
  const [gift, setGift] = useState<Shared>();
  useEffect(() => {
    if (!shared) return;
    // Not during the effect: React runs it twice in development, and it can only be taken once.
    const timer = setTimeout(() => {
      void takeShared().then((taken) => {
        if (taken) setGift(taken);
        else setError(t('Nothing arrived: share it again, or attach it here.'));
        // The address is used once: going back or reloading does not look for it again.
        window.location.replace('#/chat');
      });
    });
    return () => clearTimeout(timer);
  }, [shared]);
  useEffect(() => {
    if (id !== undefined) setGift(undefined);
  }, [id]);

  /** Sends a message (voice: dictated in a voice conversation) and returns the run that answers it. */
  async function send(message: string, attached: File[], voice = false): Promise<number> {
    const files = await Promise.all(attached.map(async (file) => ({ name: file.name, type: file.type, data: await base64Of(file) })));
    if (id === undefined) {
      const started = await chatApi.start(message, files, { runId: aboutRunId }, { voice, shared: !!gift });
      go(`/chat/${started.id}`);
      return started.runId;
    }
    const { runId } = await chatApi.send(id, message, files, { voice });
    refresh.current?.();
    return runId;
  }

  // Voice conversation: you speak, Ava answers out loud, then listens to you again.
  const voice = useVoiceConversation({ send: (text) => send(text, [], true), messages: detail?.messages });

  async function remove() {
    if (id === undefined) return;
    await chatApi.remove(id);
    go('/chat');
  }

  const busy = detail?.busy ?? false;
  // By itself, never over an answer being written or a message you started.
  const drafting = useRef(false);
  useHandsFree(listen, () => {
    if (!busy && !drafting.current) voice.start();
  });
  // Past conversations: a panel that opens from the chat bar, over the conversation (which stays centered). It closes
  // when you choose a conversation, press Escape or click outside it.
  const [listOpen, setListOpen] = useState(false);
  const [draftPrompt, setDraftPrompt] = useState('');
  useEffect(() => setDraftPrompt(''), [id]);
  useEffect(() => setListOpen(false), [id]);
  const history = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!listOpen) return;
    const outside = (e: PointerEvent) => {
      if (!history.current?.contains(e.target as Node)) setListOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setListOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [listOpen]);

  return (
    <div className={`chat-page${id === undefined ? ' empty' : ''}`}>
      {/* The bar: conversations on the left, the title in the center, a new conversation on the right (and the bell, on a phone). */}
      <div className="chat-bar">
        <div className="chat-history" ref={history}>
          <button className="ghost chat-bar-button" aria-label={t('Conversations')} aria-expanded={listOpen} aria-controls="chat-list" onClick={() => setListOpen(!listOpen)}>
            <Icon name="history" size={18} />
            <span className="chat-bar-label">{t('Conversations')}</span>
          </button>
          {listOpen && (
            <nav className="chat-list" id="chat-list" aria-label={t('Conversations')}>
              <div className="chat-search">
                <input type="search" value={query} maxLength={150} aria-label={t('Search in conversations')}
                  placeholder={t('Titles and messages…')} onChange={e => { setOffset(0); setQuery(e.target.value); }} />
                <button className="small-button" aria-pressed={archived}
                  onClick={() => { setArchived(!archived); setOffset(0); }}>{archived ? t('Active') : t('Archived')}</button>
              </div>
              <div className="chat-list-items">
                <ErrorBox message={listError} />
                {(conversations ?? []).map((c) => (
                  <a
                    key={c.id}
                    href={`#/chat/${c.id}`}
                    className={c.id === id ? 'active' : ''}
                    aria-current={c.id === id ? 'page' : undefined}
                    onClick={() => setListOpen(false)}
                  >
                    <span className="chat-list-title">{c.pinned ? '★ ' : ''}{c.title}</span>
                    <span className="chat-list-when">{ago(c.updated_at)}</span>
                  </a>
                ))}
                {conversations?.length === 0 && <p className="muted small">{t('No conversations here.')}</p>}
                {(offset > 0 || conversations?.length === 50) && <div className="row">
                  <button disabled={!offset} onClick={() => setOffset(offset - 50)}>{t('Previous')}</button>
                  <button disabled={conversations?.length !== 50} onClick={() => setOffset(offset + 50)}>{t('Next')}</button>
                </div>}
              </div>
              {detail && <ConversationActions key={detail.conversation.id} conversation={detail.conversation}
                onEdit={c => {
                  setDetail(d => d && { ...d, conversation: c });
                  setArchived(!!c.archived);
                  setOffset(0);
                  void reloadList();
                }}
                onConvert={() => {
                  setDraftPrompt(t('Based on our conversation, suggest creating an agent I can reuse. Keep the goals and constraints that matter. Use the creation tool and ask for my approval. '));
                  setListOpen(false);
                }}
                onDelete={remove} />}
            </nav>
          )}
        </div>
        <h1 className="chat-bar-title">{id === undefined ? <span className="sr-only">Chat</span> : (detail?.conversation.title ?? '')}</h1>
        <div className="chat-bar-end">
          {id !== undefined && (
            <a className="button ghost chat-bar-button" href="#/chat">
              <Icon name="plus" size={18} />
              <span className="chat-bar-label">{t('New conversation')}</span>
            </a>
          )}
          {/* Phone only: the page does not have the top bar. */}
          <NotificationBell count={overview?.unreadNotifications ?? 0} />
        </div>
      </div>

      <section className="chat-thread" aria-live="polite">
        {id === undefined ? (
          aboutRunId !== undefined ? (
            <ReportIntro runId={aboutRunId} />
          ) : (
            <Welcome web={overview?.chatWeb ?? true} />
          )
        ) : detail ? (
          <Thread detail={detail} onChange={() => refresh.current?.()} />
        ) : null}
        <ErrorBox message={error} />
        {overview && !overview.modelReady && (
          <a className="attention" href="#/settings/data">
            <Icon name="key" />
            <span>{t('Add your {provider} API key so Ava can answer', { provider: overview.provider })}</span>
            <span className="attention-cta">{t('Settings')}</span>
          </a>
        )}
        {voice.state ? (
          <VoiceStage voice={voice} activity={detail?.messages.find((m) => m.runId === voice.pending)?.activity ?? []} />
        ) : (
          <>
            <ErrorBox message={voice.error} />
            <Composer
              busy={busy}
              draftPrompt={draftPrompt}
              clearPrompt={() => setDraftPrompt('')}
              suggest={id === undefined && aboutRunId === undefined}
              gift={gift}
              onSend={(message, files) => send(message, files).then(() => {})}
              onVoice={voiceSupported ? voice.start : undefined}
              drafting={drafting}
              autoFocus
              key={id ?? `nouvelle-${aboutRunId ?? ''}`}
              placeholder={id === undefined && aboutRunId !== undefined ? t('Ask your question about this report') : undefined}
            />
          </>
        )}
        {id === undefined && aboutRunId === undefined && !voice.state && <Relay />}
      </section>
    </div>
  );
}

/** Delete the open conversation: a first press asks for confirmation. */
function DeleteButton({ onDelete }: { onDelete: () => void }) {
  const [confirming, setConfirming] = useState(false);
  return (
    <button className={confirming ? 'danger' : 'ghost'} onClick={() => (confirming ? onDelete() : setConfirming(true))} onBlur={() => setConfirming(false)}>
      {confirming ? t('Confirm deletion') : t('Delete this conversation')}
    </button>
  );
}

/**
 * A new conversation, and the opening screen of the app on a phone: a short prompt, centered with the input area. Past
 * conversations are behind the button in the bar.
 */
function Welcome({ web }: { web: boolean }) {
  return (
    <div className="chat-welcome">
      <div className="chat-symbol"><Logo size={58} /></div>
      <h2>{t('What do you want to do today?')}</h2>
      <p>{web ? t('I can look in your notebook, search the web or hand a task to your agents.') : t('I can look in your notebook or hand a task to your agents.')}</p>
    </div>
  );
}

/** Under the input area of a new conversation: the agents, collapsed, that Ava can hand over to. */
function Relay() {
  const { data: agents } = useData(api.agents, []);
  const others = (agents ?? []).filter((a) => a.id !== 'hive' && !a.error);
  if (others.length === 0) return null;
  return (
    <details className="chat-agents">
      <summary>
        {tn(others.length, '{n} agent can take over', '{n} agents can take over')}
      </summary>
      <ul>
        {others.map((a) => (
          <li key={a.id}>
            <strong>{a.name}</strong> {a.description}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** A conversation about a report: where it comes from, with a link to the run (its log, its reply). */
function AboutReport({ about }: { about: ConversationAbout }) {
  if (about.runId === null) {
    return (
      <a className="chat-about" href="#/daily">
        <Icon name="sun" size={16} />
        <span className="chat-about-text">{t('Your answer to the message of the day, {startedAt}', { startedAt: ago(about.startedAt) })}</span>
      </a>
    );
  }
  return (
    <a className="chat-about" href={`#/runs/${about.runId}`}>
      <Icon name="history" size={16} />
      <span className="chat-about-text">
        <span>
          {tr('Report from <strong>{agentName}</strong>, {startedAt}', { agentName: about.agentName, strong: (x) => <strong>{x}</strong>, startedAt: ago(about.startedAt) })}
        </span>
        <span className="chat-about-task">{about.task}</span>
      </span>
    </a>
  );
}

/** New conversation opened with “Discuss”: the report it is about, which Ava will have in front of her. */
function ReportIntro({ runId }: { runId: number }) {
  const { data, error } = useData(() => api.run(runId, Number.MAX_SAFE_INTEGER), [runId]);
  const { data: agents } = useData(api.agents, []);
  if (error) return <ErrorBox message={error} />;
  if (!data) return null;
  const { run } = data;
  const agentName = agents?.find((a) => a.id === run.agent_id)?.name ?? run.agent_id;
  return (
    <div className="chat-welcome chat-report-intro">
      <h2>{t('Discuss the report')}</h2>
      <AboutReport about={{ runId: run.id, agentId: run.agent_id, agentName, task: run.task, startedAt: run.started_at }} />
      <p>{t('Ava will have it in view, and can ask {agentName} for details.', { agentName })}</p>
    </div>
  );
}

function Thread({ detail, onChange }: { detail: ConversationDetail; onChange: () => void }) {
  const end = useRef<HTMLDivElement>(null);
  const last = detail.messages.at(-1);
  const seen = useRef({ messages: -1, height: 0 });
  // Scrolls to the bottom on each new message. After that (steps, reply being written, actions to approve), only if the
  // bottom was on screen: someone who scrolled up to read the start of a long reply is not brought back down.
  useEffect(() => {
    const atBottom = window.scrollY + window.innerHeight >= seen.current.height - 150;
    if (detail.messages.length !== seen.current.messages || atBottom) end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
    seen.current = { messages: detail.messages.length, height: document.documentElement.scrollHeight };
  }, [detail.messages.length, last?.activity.length, last?.status, last?.partial?.length, last?.approvals.length]);

  return (
    <>
      {detail.about && <AboutReport about={detail.about} />}
      <ol className="chat-messages">
        {detail.messages.map((m) => (
          <Exchange key={m.runId} message={m} agentName={detail.agent.name} onChange={onChange} />
        ))}
      </ol>
      <div ref={end} className="chat-end" />
    </>
  );
}

function Exchange({ message: m, agentName, onChange }: { message: ChatMessage; agentName: string; onChange: () => void }) {
  const working = m.status === 'en_cours';
  return (
    <li className="exchange">
      <div className="chat-you">
        {m.attachments.length > 0 && <FileChips files={m.attachments} />}
        {m.message}
      </div>
      <div className={`chat-reply ${m.status}`}>
        <div className="chat-reply-who">
          <HexGlyph state={working ? 'running' : m.status === 'erreur' ? 'error' : 'scheduled'} size={16} />
          <span>{m.message.startsWith('@') && m.delegations[0] ? m.delegations[0].agentName : agentName}</span>
        </div>
        {working && (m.activity.length > 0 || !m.partial) && (
          <ul className="chat-activity">
            {m.activity.length === 0 && <li>{t('Thinking…')}</li>}
            {m.activity.map((step, i) => (
              <li key={i} className={i === m.activity.length - 1 ? 'current' : ''}>
                {step}
              </li>
            ))}
          </ul>
        )}
        {working && m.partial && <Markdown text={m.partial} />}
        {m.reply && <Markdown text={m.reply} />}
        {m.status === 'termine' && !m.reply && <p className="muted">{t('(Done, with no written answer.)')}</p>}
        {m.error && (
          <p className="chat-error">
            {t('{extra} You can send your message again.', { extra: m.status === 'annule' ? t('Stopped.') : m.status === 'interrompu' ? t('Interrupted by a server restart.') : m.error })}
          </p>
        )}
        {m.approvals.length > 0 && <ChatApprovals approvals={m.approvals} onDecided={onChange} />}
        <div className="chat-meta">
          {m.delegations.map((d) => (
            <a key={d.runId} className="badge claude" href={`#/runs/${d.runId}`} title={t('See the log of this task')}>
              {d.status === 'en_cours' ? t('{agentName} is working…', { agentName: d.agentName }) : t('Handed to {agentName}', { agentName: d.agentName })}
            </a>
          ))}
          <a href={`#/runs/${m.runId}`}>{t('Log')}</a>
          {!working && <a href={`#/laboratory/${m.message.startsWith('@') && m.delegations[0] ? m.delegations[0].runId : m.runId}`}>{t('Try another model')}</a>}
          {!working && <span>{duration(m.startedAt, m.endedAt)}</span>}
          {m.costUsd > 0 && <span>{usd(m.costUsd)}</span>}
        </div>
      </div>
    </li>
  );
}

/**
 * The “Approvals” actions of a message: to be decided here, as on the “Approvals” page; once decided, a line that says
 * where things stand.
 */
function ChatApprovals({ approvals, onDecided }: { approvals: ChatMessage['approvals']; onDecided: () => void }) {
  const { data: agents } = useData(api.agents, []);
  const { busy, error, decide, decideAll } = useDecisions(onDecided);
  // Those that leave by themselves have nothing to decide.
  const pending = approvals.filter((a) => a.status === 'en_attente' && typeof a.leavesIn !== 'number');

  return (
    <div className="chat-approvals">
      <ErrorBox message={error} />
      {pending.length > 1 && (
        <DecideAll
          approvals={pending}
          agentName={(a) => approvals.find((other) => other.id === a.id)?.agentName ?? a.agent_id}
          busy={pending.some((a) => busy.includes(a.id))}
          onDecide={decideAll}
        />
      )}
      {approvals.map((a) =>
        a.status === 'en_attente' ? (
          <ApprovalCard
            key={a.id}
            approval={a}
            agentName={a.agentName}
            agent={agents?.find((agent) => agent.id === a.agent_id)}
            busy={busy.includes(a.id)}
            onDecide={(accept, reason) => decide(a.id, accept, reason)}
            onLeft={onDecided}
          />
        ) : (
          <p key={a.id} className="chat-approval-done">
            <span className={`badge ${STATUS_LABEL[a.status][1]}`}>{STATUS_LABEL[a.status][0]}</span>
            <span>
              {a.agentName} : {a.summary ?? a.tool}
              {a.call && (
                <span className="chat-call">
                  {a.result} <a href={`#/calls/${a.call.id}`}>{a.call.running ? t('Follow the call') : t('Read the report##call')}</a>
                </span>
              )}
              {!a.call && a.status === 'echec' && <span className="chat-call">{a.result}</span>}
            </span>
          </p>
        ),
      )}
    </div>
  );
}

// Attached files: what the API reads (images, PDF, text) and the limits of the server (src/core/attachments.ts).
const ACCEPT = 'image/jpeg,image/png,image/gif,image/webp,application/pdf,text/*,application/json,.md,.csv,.tsv,.json,.log,.yaml,.yml';
const IMAGE_OR_PDF = /^(image\/(jpeg|png|gif|webp)|application\/pdf)$/;
const TEXT_EXTENSION = /\.(txt|md|markdown|csv|tsv|json|log|ya?ml|xml|html|pdf|jpe?g|png|gif|webp)$/i;
const MAX_FILES = 10;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

// Like the server: the extension also counts when the type is given (a .csv announced as application/vnd.ms-excel…).
function readable(file: File): boolean {
  return IMAGE_OR_PDF.test(file.type) || file.type.startsWith('text/') || file.type === 'application/json' || TEXT_EXTENSION.test(file.name);
}

const suggestions = [
  ['pulse', t('Get an update'), t('Give me an update on my agents. Point out the incidents and the decisions waiting for me.')],
  ['clock', t('See the schedule'), t('Which agents will work in the next 24 hours, and at what time?')],
  ['chart', t('Track costs'), t('How much have my agents cost this month? Rank them by spending and point out any cap that is close.')],
] as const;

/** For what was shared: the usual requests, which stay to be sent. */
const giftPrompts = [
  ['document', t('Sum it up'), t('Sum this up in a few lines: what matters, and what I have to do.')],
  ['notes', t('Keep it in the notebook'), t('Keep this in the notebook.')],
  ['bell', t('Remind me tomorrow'), t('Remind me of this tomorrow at 9 am.')],
] as const;

export function Composer({
  busy,
  draftPrompt,
  clearPrompt,
  suggest,
  gift,
  onSend,
  onVoice,
  drafting,
  autoFocus,
  placeholder,
}: {
  busy: boolean;
  draftPrompt: string;
  clearPrompt: () => void;
  suggest: boolean;
  /** What another app shared: placed in the message, with what can be done with it. */
  gift?: Shared;
  onSend: (message: string, files: File[]) => Promise<void>;
  /** Starts the voice conversation (absent if the browser cannot listen and speak). */
  onVoice?: () => void;
  /** Kept up to date: is there something here that would be lost? */
  drafting?: { current: boolean };
  autoFocus?: boolean;
  /** In place of “Write to Ava”. */
  placeholder?: string;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const area = useRef<HTMLTextAreaElement>(null);
  const dictation = useRef<Dictation>(undefined);
  const [listening, setListening] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  if (drafting) drafting.current = text.trim() !== '' || files.length > 0 || sending || listening;
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const { data: agents } = useData(api.agents, []);
  const prefix = /^@([a-z0-9-]*)$/i.exec(text)?.[1]?.toLowerCase();
  const matches = prefix === undefined ? [] : agents?.filter(a => a.id !== 'hive' && !a.error && a.id.startsWith(prefix)) ?? [];
  useEffect(() => {
    if (!draftPrompt) return;
    setText(current => draftPrompt + current);
    clearPrompt();
    area.current?.focus();
  }, [draftPrompt]);

  useEffect(() => {
    if (!gift) return;
    setText(gift.text);
    addFiles(gift.files);
  }, [gift]);

  // Leaving the page turns off the microphone.
  useEffect(() => () => dictation.current?.abort(), []);

  /** Adds files (dropped or chosen), leaving out from the start those the server would reject. */
  function addFiles(added: File[]) {
    const refused = added.filter((file) => !readable(file) || file.size === 0);
    const next = [...files, ...added.filter((file) => !refused.includes(file))];
    const total = next.reduce((sum, file) => sum + file.size, 0);
    if (refused.length > 0) {
      setError(t('Not supported: {refused}. Images (JPEG, PNG, GIF, WebP), PDFs and text files only.', { refused: refused.map((f) => f.name).join(', ') }));
    } else if (next.length > MAX_FILES) {
      setError(t('{max_files} files at most per message.', { max_files: MAX_FILES }));
    } else if (total > MAX_TOTAL_BYTES) {
      setError(t('Files too large: {max_total_bytes} MB at most per message.', { max_total_bytes: MAX_TOTAL_BYTES / 1024 / 1024 }));
    } else {
      setError(undefined);
    }
    if (next.length <= MAX_FILES && total <= MAX_TOTAL_BYTES) setFiles(next);
    area.current?.focus();
  }

  // Drag and drop anywhere on the page. Without this, a file dropped next to the area would be opened by the browser,
  // and the page left. Listened to once and for all: the enter counter must survive renders (each element hovered sends
  // its dragenter before the dragleave of the previous one).
  const latestAddFiles = useRef(addFiles);
  latestAddFiles.current = addFiles;
  useEffect(() => {
    let depth = 0;
    const withFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
    const enter = (e: DragEvent) => {
      if (!withFiles(e)) return;
      depth++;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (withFiles(e)) e.preventDefault();
    };
    const leave = (e: DragEvent) => {
      if (!withFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!withFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      latestAddFiles.current([...(e.dataTransfer?.files ?? [])]);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);

  /**
   * One press listens until the next pause, a second press stops earlier. The dictated text is added to what is already
   * written, and shows as you speak; nothing is sent unless you press Send.
   */
  function toggleDictation() {
    if (dictation.current) return dictation.current.stop();
    const recognition = new SpeechRecognitionApi!();
    recognition.lang = locale();
    recognition.interimResults = true;
    const before = text.trim() ? `${text.trimEnd()} ` : '';
    recognition.onresult = (event) => {
      let spoken = '';
      for (let i = 0; i < event.results.length; i++) spoken += event.results[i]![0]!.transcript;
      setText(before + spoken.trimStart());
    };
    recognition.onerror = (event) => {
      // No speech, or stopped on purpose: nothing to report.
      if (event.error !== 'no-speech' && event.error !== 'aborted') setError(DICTATION_ERRORS[event.error] ?? t('Dictation unavailable ({error}).', { error: event.error }));
    };
    recognition.onend = () => {
      dictation.current = undefined;
      setListening(false);
      area.current?.focus();
    };
    dictation.current = recognition;
    setError(undefined);
    setListening(true);
    recognition.start();
  }

  // The area grows with the text, up to about ten lines.
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
  }, [text]);

  const disabled = busy || sending;
  async function submit() {
    const message = text.trim();
    if (!message || disabled) return;
    dictation.current?.abort();
    setSending(true);
    try {
      await onSend(message, files);
      setText('');
      setFiles([]);
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
      area.current?.focus();
    }
  }

  return (
    <div className="chat-composer">
      {dragging && (
        <div className="chat-drop" aria-hidden>
          {t('Drop your files to attach them')}
        </div>
      )}
      <ErrorBox message={error} />
      {files.length > 0 && (
        <FileChips
          files={files}
          onRemove={(i) => {
            setFiles(files.filter((_, j) => j !== i));
            setError(undefined);
          }}
        />
      )}
      {matches.length > 0 && <div className="mention-list">
        {matches.map(a => <button key={a.id} onClick={() => {
          setText('@' + a.id + ' ');
          area.current?.focus();
        }}>@{a.id} · {a.name}</button>)}
      </div>}
      {/^@[a-z0-9-]+\s/i.test(text) && <p className="muted small">{t('The agent will receive only the text of this message.')}</p>}
      <div className="chat-composer-box">
        <textarea
          ref={area}
          rows={1}
          value={text}
          autoFocus={autoFocus}
          placeholder={
            listening
              ? t('I’m listening…')
              : sending && files.length > 0
                ? t('Sending files…')
                : busy
                  ? t('Ava is answering…')
                  : files.length > 0
                    ? t('What should Ava do with these files?')
                    : (placeholder ?? t('Write to Ava or @agent'))
          }
          aria-label={t('Your message')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          accept={ACCEPT}
          onChange={(e) => {
            addFiles([...(e.target.files ?? [])]);
            e.target.value = ''; // so that the same file can be chosen again
          }}
        />
        <button className="ghost" onClick={() => picker.current?.click()} aria-label={t('Attach files')} title={t('Attach files (images, PDF, text)')}>
          <Icon name="clip" size={18} />
        </button>
        {SpeechRecognitionApi && (
          <button
            className={`ghost dictation${listening ? ' listening' : ''}`}
            onClick={toggleDictation}
            aria-label={listening ? t('Stop dictation') : t('Dictate')}
            aria-pressed={listening}
            title={listening ? t('Stop dictation') : t('Dictate (microphone)')}
          >
            <Icon name="mic" size={18} />
          </button>
        )}
        {onVoice && (
          <button
            className="ghost"
            onClick={onVoice}
            disabled={busy || sending}
            aria-label={t('Voice conversation')}
            title={t('Voice conversation: you speak, Ava answers out loud')}
          >
            <Icon name="voice" size={18} />
          </button>
        )}
        <button className="primary" onClick={submit} disabled={disabled || !text.trim()} aria-label={t('Send')}>
          <Icon name="send" size={18} />
        </button>
      </div>
      {gift && !listening && giftPrompts.every(([, , prompt]) => !text.startsWith(prompt)) && (
        <div className="chat-suggestions">
          {giftPrompts.map(([icon, label, prompt]) => (
            <button key={icon} type="button" onClick={() => { setText([prompt, text.trim()].filter(Boolean).join('\n\n')); area.current?.focus(); }}>
              <Icon name={icon} size={16} />{label}
            </button>
          ))}
        </div>
      )}
      {suggest && !text && !files.length && !listening ? (
        <div className="chat-suggestions">
          {suggestions.map(([icon, label, prompt]) => (
            <button key={icon} type="button" onClick={() => { setText(prompt); area.current?.focus(); }}>
              <Icon name={icon} size={16} />{label}
            </button>
          ))}
        </div>
      ) : <p className="chat-composer-hint">{t('Enter to send, Shift + Enter for a new line. Drop a file here to attach it.')}</p>}
    </div>
  );
}

function ConversationActions({ conversation, onEdit, onConvert, onDelete }: {
  conversation: Conversation;
  onEdit: (conversation: Conversation) => void;
  onConvert: () => void;
  onDelete: () => Promise<void>;
}) {
  const [title, setTitle] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  async function save(patch: Parameters<typeof chatApi.edit>[1]) {
    setBusy(true);
    setError(undefined);
    try {
      onEdit(await chatApi.edit(conversation.id, patch));
      setTitle(undefined);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="chat-list-foot">
      <ErrorBox message={error} />
      {title !== undefined ? (
        <form className="chat-search" onSubmit={e => { e.preventDefault(); void save({ title }); }}>
          <input autoFocus aria-label={t('Conversation title')} maxLength={120} value={title} onChange={e => setTitle(e.target.value)} />
          <button disabled={busy || !title.trim()}>{t('Save')}</button>
          <button type="button" className="ghost" aria-label={t('Cancel')} onClick={() => setTitle(undefined)}>×</button>
        </form>
      ) : (
        <>
          <span className="chat-list-title">{conversation.title}</span>
          <div className="row">
            <button disabled={busy} onClick={() => setTitle(conversation.title)}>{t('Rename')}</button>
            <button disabled={busy} onClick={() => save({ pinned: !conversation.pinned })}>{conversation.pinned ? t('Unpin') : t('Pin')}</button>
            <button disabled={busy} onClick={() => save({ archived: !conversation.archived })}>{conversation.archived ? t('Unarchive') : t('Archive')}</button>
          </div>
          <div className="row">
            <button onClick={onConvert}>{t('Create an agent')}</button>
          </div>
          <DeleteButton onDelete={() => onDelete().catch(e => setError(e.message))} />
        </>
      )}
    </div>
  );
}
