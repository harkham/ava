// The notebook: your free-form memory. Each note is read by all agents or only by those you choose. Agents read pinned
// notes in full, and only the title of the others.
import { useMemo, useState } from 'react';
import { api, type Note, type NoteInput } from '../api';
import { ago, dateTime, EmptyState, ErrorBox, Icon, useData } from '../lib';
import { NotebookTabs } from './SharedFiles';
import { locale, t, tn, tr } from '../language';

// author: 'moi' or the agent that wrote it (absent for a new note).
type Draft = NoteInput & { id?: number; author?: string };
// A new note is pinned and read by all: what you write is usually a rule or a preference.
const EMPTY: Draft = { title: '', content: '', scope: 'global', agents: [], pinned: true };

// Same limit as src/core/notes.ts: beyond it, the oldest pinned notes are shown only by their title.
const PINNED_BUDGET = 20_000;
// Rough figure for French: about 3.5 characters per token.
const approxTokens = (chars: number) => Math.ceil(chars / 3.5).toLocaleString(locale());

const readBy = (note: Note, agentId: string) => note.scope === 'global' || note.agents.includes(agentId);

export function NotesPage() {
  const { data: notes, error, reload } = useData(api.notes, []);
  const { data: agents } = useData(api.agents, []);
  // 'toutes', 'epinglees', 'global', 'par-moi', 'par-agents' or 'agent:<id>' (what that agent reads)
  const [filter, setFilter] = useState('toutes');
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<Draft>();
  const [saveError, setSaveError] = useState<string>();

  const names = useMemo(() => new Map((agents ?? []).map((a) => [a.id, a.name])), [agents]);
  const agentName = (id: string) => names.get(id) ?? t('{id} (not found)', { id });
  const filterAgent = filter.startsWith('agent:') ? filter.slice('agent:'.length) : undefined;

  const visible = useMemo(
    () =>
      (notes ?? []).filter(
        (n) =>
          (filter === 'toutes' ||
            (filter === 'epinglees' && n.pinned) ||
            (filter === 'global' && n.scope === 'global') ||
            (filter === 'par-moi' && n.author === 'moi') ||
            (filter === 'par-agents' && n.author !== 'moi') ||
            (filterAgent !== undefined && readBy(n, filterAgent))) &&
          (!query || `${n.title}\n${n.content}`.toLowerCase().includes(query.toLowerCase())),
      ),
    [notes, filter, filterAgent, query],
  );

  // The size of the pinned notes: for one agent when the filter names one, otherwise for the whole notebook.
  const base = filterAgent ? (notes ?? []).filter((n) => readBy(n, filterAgent)) : (notes ?? []);
  const pinned = base.filter((n) => n.pinned);
  const pinnedChars = pinned.reduce((sum, n) => sum + n.title.length + n.content.length, 0);
  const others = base.length - pinned.length;

  // The agents that can be ticked: those that exist, plus those of a note whose agent has since been deleted.
  const choices = [...new Set([...(agents ?? []).map((a) => a.id), ...(draft?.agents ?? [])])];
  const missingAgents = draft?.scope === 'agents' && draft.agents.length === 0;

  async function save() {
    if (!draft) return;
    try {
      const body: NoteInput = {
        title: draft.title,
        content: draft.content,
        scope: draft.scope,
        agents: draft.scope === 'agents' ? draft.agents : [],
        pinned: draft.pinned,
      };
      const saved = draft.id ? await api.updateNote(draft.id, body) : await api.createNote(body);
      setDraft(toDraft(saved));
      setSaveError(undefined);
      await reload();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    }
  }

  async function adopt() {
    if (!draft?.id) return;
    try {
      setDraft(toDraft(await api.adoptNote(draft.id)));
      setSaveError(undefined);
      await reload();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    }
  }

  async function remove() {
    if (!draft?.id) return;
    await api.deleteNote(draft.id);
    setDraft(undefined);
    await reload();
  }

  function toggleAgent(id: string, on: boolean) {
    if (!draft) return;
    setDraft({ ...draft, agents: on ? [...draft.agents, id] : draft.agents.filter((a) => a !== id) });
  }

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>{t('Notebook')}</h1>
          <p className="lead">
            {t('What your agents should know: your rules, your preferences, practical details. Pinned notes are read in full on every run, the others by title.')}
          </p>
          {notes && notes.length > 0 && (
            <p className="notebook-budget">
              <Icon name="pin" size={15} />
              <span>
                {pinned.length === 0
                  ? filterAgent
                    ? t('{filterAgent} reads no pinned notes.', { filterAgent: agentName(filterAgent) })
                    : t('No pinned notes: agents only see titles.')
                  : t('{extra}{n}, about {pinnedChars} tokens read on every run.', { extra: filterAgent ? t('{filterAgent} reads ', { filterAgent: agentName(filterAgent) }) : '', n: tn(pinned.length, '{n} pinned', '{n} pinned'), pinnedChars: approxTokens(pinnedChars) })}
                {others > 0 && t(' {others} by title only.', { others: tn(others, '{n} other', '{n} others') })}
                {pinnedChars > PINNED_BUDGET && t(' Beyond 20,000 characters, the oldest ones are shown by title only.')}
              </span>
            </p>
          )}
        </div>
        <button className="primary" onClick={() => setDraft({ ...EMPTY })}>
          {t('New note')}
        </button>
      </header>
      <NotebookTabs current="notes" />
      <ErrorBox message={error} />

      {/* On a phone, the open note takes the place of the list (editing class). */}
      <div className={`split notebook${draft ? ' editing' : ''}`}>
        <div className="note-list">
          <div className="row note-toolbar">
            <input placeholder={t('Search…')} value={query} onChange={(e) => setQuery(e.target.value)} />
            <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label={t('Filter notes')}>
              <option value="toutes">{t('All##notes')}</option>
              <option value="epinglees">{t('Pinned')}</option>
              <option value="global">{t('For all agents')}</option>
              <option value="par-moi">{t('Written by me')}</option>
              <option value="par-agents">{t('Written by agents')}</option>
              {(agents ?? []).map((a) => (
                <option key={a.id} value={`agent:${a.id}`}>
                  {t('Read by {name}', { name: a.name })}
                </option>
              ))}
            </select>
          </div>
          {/* Two groups: what agents read in full, then what they see only by its title. */}
          {[
            { key: 'epinglees', label: t('Pinned'), hint: t('read in full'), notes: visible.filter((n) => n.pinned) },
            { key: 'autres', label: t('Others'), hint: t('read by title'), notes: visible.filter((n) => !n.pinned) },
          ]
            .filter((group) => group.notes.length > 0)
            .map((group) => (
              <section key={group.key} className="note-group">
                <h2>
                  {group.key === 'epinglees' && <Icon name="pin" size={14} />}
                  {group.label}
                  <span>
                    {group.notes.length}, {group.hint}
                  </span>
                </h2>
                <div className="note-rows">
                  {group.notes.map((note) => (
                    <button
                      key={note.id}
                      className={`note-row${note.author !== 'moi' ? ' by-agent' : ''}${draft?.id === note.id ? ' active' : ''}`}
                      onClick={() => {
                        setDraft(toDraft(note));
                        // On a phone, the note takes the place of the list: show it from the top.
                        if (window.matchMedia('(max-width: 860px)').matches) window.scrollTo(0, 0);
                      }}
                    >
                      <span className="note-row-title">
                        {note.author !== 'moi' && (
                          <span className="note-row-agent" title={t('Written by {author}', { author: agentName(note.author) })}>
                            <Icon name="agents" size={13} />
                          </span>
                        )}
                        {note.title}
                      </span>
                      <span className="note-row-when" title={dateTime(note.updated_at)}>
                        {ago(note.updated_at)}
                      </span>
                      <span className="note-row-excerpt">{note.content.replace(/\s+/g, ' ').slice(0, 160) || t('(empty)')}</span>
                      <span className="note-row-readers" title={t('The agents that read this note')}>
                        {note.scope === 'global' ? t('All agents') : note.agents.map(agentName).join(', ')}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            ))}
          {notes && visible.length === 0 &&
            (notes.length === 0 ? (
              <EmptyState icon="notes" title={t('The notebook is empty')}>
                {t('Start with what every agent should know about you: your city, your preferences, your rules.')}
              </EmptyState>
            ) : (
              <EmptyState compact icon="search" title={t('No matching notes')}>
                {t('Try another word, or another filter.')}
              </EmptyState>
            ))}
        </div>

        {draft ? (
          <div className="panel note-editor">
            <button className="ghost note-back" onClick={() => setDraft(undefined)}>
              <Icon name="back" size={16} />
              {t('All notes')}
            </button>
            {draft.author && draft.author !== 'moi' && (
              <div className="note-origin">
                <span>
                  <Icon name="agents" size={15} />
                  {tr('Written by <strong>{author}</strong>. Adopt it to make it one of your rules: it becomes yours, pinned, and the agents that read it apply it.', { author: agentName(draft.author), strong: (x) => <strong>{x}</strong> })}
                </span>
                <button onClick={adopt}>{t('Adopt')}</button>
              </div>
            )}
            <input
              className="title-input"
              placeholder={t('Title')}
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
            <textarea
              rows={9}
              placeholder={t('Content (Markdown)')}
              value={draft.content}
              onChange={(e) => setDraft({ ...draft, content: e.target.value })}
              onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 's' && (e.preventDefault(), save())}
            />
            <div className="visibility" role="radiogroup" aria-label={t('Read by')}>
              <span className="visibility-label">{t('Read by')}</span>
              <label className="check" title={t('All agents, including those you create later')}>
                <input type="radio" name="scope" checked={draft.scope === 'global'} onChange={() => setDraft({ ...draft, scope: 'global' })} />
                <span>{t('All agents')}</span>
              </label>
              <label className="check">
                <input type="radio" name="scope" checked={draft.scope === 'agents'} onChange={() => setDraft({ ...draft, scope: 'agents' })} />
                <span>{t('Some')}</span>
              </label>
              {draft.scope === 'agents' && (
                <div className="agent-picks">
                  {choices.map((id) => (
                    <label key={id} className="check">
                      <input type="checkbox" checked={draft.agents.includes(id)} onChange={(e) => toggleAgent(id, e.target.checked)} />
                      <span>{agentName(id)}</span>
                    </label>
                  ))}
                  {missingAgents && <small className="picks-warning">{t('Select at least one agent.')}</small>}
                </div>
              )}
            </div>
            <label className="check pin-check">
              <input type="checkbox" checked={draft.pinned} onChange={(e) => setDraft({ ...draft, pinned: e.target.checked })} />
              <span>
                <strong>{t('Pinned##note')}</strong>{' '}
                <small>{draft.pinned ? t(': read in full on every run') : t(': no, only the title is seen (the note is opened if needed)')}</small>
              </span>
            </label>
            <ErrorBox message={saveError} />
            <div className="row between">
              <button className="primary" onClick={save} disabled={!draft.title.trim() || missingAgents}>
                {t('Save')}
              </button>
              {draft.id && (
                <button className="danger" onClick={remove}>
                  {t('Delete')}
                </button>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}

const toDraft = (note: Note): Draft => ({
  id: note.id,
  author: note.author,
  title: note.title,
  content: note.content,
  scope: note.scope,
  agents: note.agents,
  pinned: note.pinned,
});
