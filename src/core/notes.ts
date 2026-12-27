// The notebook: free-form notes that you write in the interface and that agents read (and add to).
// Visibility: “global” (all agents, including those created later) or “agents” (only those chosen, table note_agents).
// An agent never receives a note that is not meant for it.
// Pinned: the agent receives it in full in its prompt. The others appear there only by their title.
import { db, now } from './db.ts';
import { stateFor } from './state.ts';
import type { Note, NotesApi } from './types.ts';
import { t } from './language.ts';

// The most an agent's prompt can contain: the pinned notes in full up to ~20,000 characters (about 5,000 tokens), then
// the titles of the others. A pinned note that no longer fits moves to the titles.
const PINNED_BUDGET = 20_000;
const MAX_TITLES = 100;

type Row = Omit<Note, 'pinned' | 'agents'> & { pinned: number };

/** Completes the rows of the notes table: boolean for pinned (SQLite stores 0/1) and list of agents. */
function toNotes(rows: unknown[]): Note[] {
  const list = rows as Row[];
  const ids = list.filter((r) => r.scope === 'agents').map((r) => r.id);
  const agents = new Map<number, string[]>();
  if (ids.length > 0) {
    const links = db()
      .prepare(`SELECT note_id, agent_id FROM note_agents WHERE note_id IN (${ids.map(() => '?').join(',')}) ORDER BY agent_id`)
      .all(...ids) as Array<{ note_id: number; agent_id: string }>;
    for (const { note_id, agent_id } of links) agents.set(note_id, [...(agents.get(note_id) ?? []), agent_id]);
  }
  return list.map((r) => ({ ...r, pinned: r.pinned === 1, agents: agents.get(r.id) ?? [] }));
}

const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

/** Checks and stores the visibility of a note (to be called in a transaction). */
function setVisibility(id: number, scope: Note['scope'], agents: string[]): void {
  const unique = [...new Set(agents)];
  if (scope === 'agents' && unique.length === 0) throw badRequest(t('Choose at least one agent that will read this note.'));
  db().prepare('UPDATE notes SET scope = ? WHERE id = ?').run(scope, id);
  db().prepare('DELETE FROM note_agents WHERE note_id = ?').run(id);
  if (scope === 'agents') {
    const insert = db().prepare('INSERT INTO note_agents (note_id, agent_id) VALUES (?, ?)');
    for (const agent of unique) insert.run(id, agent);
  }
}

function transaction<T>(work: () => T): T {
  db().exec('BEGIN');
  try {
    const result = work();
    db().exec('COMMIT');
    return result;
  } catch (error) {
    db().exec('ROLLBACK');
    throw error;
  }
}

/** All the notes, or those a given agent reads (global + those meant for it). */
export function listNotes(agentId?: string): Note[] {
  if (agentId) return notesFor(agentId).list();
  return toNotes(db().prepare('SELECT * FROM notes ORDER BY updated_at DESC').all());
}

export function getNote(id: number): Note | undefined {
  const row = db().prepare('SELECT * FROM notes WHERE id = ?').get(id);
  return row ? toNotes([row])[0] : undefined;
}

export interface NoteInput {
  title: string;
  content: string;
  author: string;
  scope: Note['scope'];
  agents?: string[];
  pinned?: boolean;
}

export function createNote(input: NoteInput): Note {
  const id = transaction(() => {
    const at = now();
    const { lastInsertRowid } = db()
      .prepare('INSERT INTO notes (scope, title, content, author, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(input.scope, input.title, input.content, input.author, input.pinned ? 1 : 0, at, at);
    const id = Number(lastInsertRowid);
    setVisibility(id, input.scope, input.agents ?? []);
    return id;
  });
  return getNote(id)!;
}

export function updateNote(
  id: number,
  patch: { title?: string; content?: string; scope?: Note['scope']; agents?: string[]; pinned?: boolean },
): Note {
  const note = getNote(id);
  if (!note) throw new Error(t('Note #{id} not found', { id }));
  transaction(() => {
    db()
      .prepare('UPDATE notes SET title = ?, content = ?, pinned = ?, updated_at = ? WHERE id = ?')
      .run(patch.title ?? note.title, patch.content ?? note.content, (patch.pinned ?? note.pinned) ? 1 : 0, now(), id);
    if (patch.scope !== undefined || patch.agents !== undefined) {
      setVisibility(id, patch.scope ?? note.scope, patch.agents ?? note.agents);
    }
  });
  return getNote(id)!;
}

/**
 * Adopt a note written by an agent: it becomes yours, pinned. The agents that read it then apply it like one of your
 * rules (it is in full in their prompt).
 */
export function adoptNote(id: number): Note {
  const note = getNote(id);
  if (!note) throw new Error(t('Note #{id} not found', { id }));
  db().prepare("UPDATE notes SET author = 'moi', pinned = 1, updated_at = ? WHERE id = ?").run(now(), id);
  return getNote(id)!;
}

export function deleteNote(id: number): void {
  const { changes } = db().prepare('DELETE FROM notes WHERE id = ?').run(id);
  if (!changes) throw new Error(t('Note #{id} not found', { id }));
}

/**
 * Your feedback on a run (“Good”, “To fix”) or your reason for rejecting a request (“Rejected (mail_envoyer)”): a line
 * added to the agent's feedback note, pinned and read by that agent alone, which therefore reads it again in full at
 * each run. You read it, rewrite it or condense it in the notebook like the others. Its number is kept in the agent's
 * state, to find it even if renamed; if it is deleted, the next feedback creates a new one.
 */
export function addFeedback(input: { agentId: string; agentName: string; runId: number | null; what: string; text: string }): Note {
  const state = stateFor(input.agentId);
  // One line per piece of feedback: a text on several lines is put back on one.
  const source = input.runId === null ? '' : t(' · run {runId}', { runId: input.runId });
  const line = `- ${now().slice(0, 10)}${source} · ${t('{name}: {text}', { name: input.what, text: input.text.trim().replace(/\s+/g, ' ') })}`;
  const existing = getNote(state.get<number>('retours_note') ?? 0);
  if (existing) return updateNote(existing.id, { content: `${existing.content.trimEnd()}\n${line}` });
  const note = createNote({
    title: t('Feedback for {agentName}', { agentName: input.agentName }),
    content: t('What I told you about your past runs: take it into account every time, unless your task says otherwise.\n\n{line}', { line }),
    author: 'moi',
    scope: 'agents',
    agents: [input.agentId],
    pinned: true,
  });
  state.set('retours_note', note.id);
  return note;
}

// The notes an agent reads: the global ones, and those where it is listed in note_agents.
const VISIBLE_TO = "(scope = 'global' OR EXISTS (SELECT 1 FROM note_agents a WHERE a.note_id = notes.id AND a.agent_id = ?))";

/** The view a given agent has of the notebook: global notes + those meant for it, nothing else. */
export function notesFor(agentId: string): NotesApi {
  const visible = (note: Note | undefined): note is Note =>
    !!note && (note.scope === 'global' || note.agents.includes(agentId));
  const getVisible = (id: number): Note => {
    const note = getNote(id);
    if (!visible(note)) throw new Error(t('Note #{id} not found', { id }));
    return note;
  };

  const list = (): Note[] =>
    toNotes(db().prepare(`SELECT * FROM notes WHERE ${VISIBLE_TO} ORDER BY scope = 'global' DESC, updated_at DESC`).all(agentId));

  // How the agent sees the scope of a note.
  const where = (note: Note): string => {
    if (note.scope === 'global') return t('all agents');
    const others = note.agents.filter((a) => a !== agentId);
    return others.length === 0 ? t('you only') : t('you and {others}', { others: others.join(', ') });
  };

  return {
    list,
    search(query) {
      const like = `%${query.toLowerCase()}%`;
      return toNotes(
        db()
          .prepare(`SELECT * FROM notes WHERE ${VISIBLE_TO} AND (lower(title) LIKE ? OR lower(content) LIKE ?) ORDER BY updated_at DESC LIMIT 20`)
          .all(agentId, like, like),
      );
    },
    get: (id) => {
      const note = getNote(id);
      return visible(note) ? note : undefined;
    },
    // An agent writes for itself alone or for all: choosing other agents remains your decision. A note written by an
    // agent is not pinned: you decide what goes in full into the prompts.
    create: ({ title, content, scope = 'agent' }) =>
      createNote({
        title,
        content,
        author: agentId,
        pinned: false,
        ...(scope === 'global' ? { scope: 'global' } : { scope: 'agents', agents: [agentId] }),
      }),
    update: (id, patch) => {
      getVisible(id);
      return updateNote(id, { title: patch.title, content: patch.content });
    },
    remove: (id) => {
      getVisible(id);
      deleteNote(id);
    },
    where,
    forPrompt() {
      const notes = list();
      if (notes.length === 0) return `<carnet>\n${t('(empty)')}\n</carnet>`;

      // The pinned ones in full (your rules and preferences must apply every time), within the budget.
      let budget = PINNED_BUDGET;
      const full: string[] = [];
      const titlesOnly: Note[] = [];
      for (const note of notes) {
        const block = note.pinned ? noteBlock(note, where(note)) : '';
        if (note.pinned && block.length <= budget) {
          full.push(block);
          budget -= block.length;
        } else {
          titlesOnly.push(note);
        }
      }

      // The others by their title: the agent opens those useful for its task. The prompt stays small as the notebook
      // grows.
      const parts = ['<carnet>'];
      if (full.length > 0) parts.push(t('Pinned notes (in full):'), ...full);
      if (titlesOnly.length > 0) {
        parts.push(t('Other notes (title only: read the ones relevant to your task with carnet_lire):'));
        parts.push(...titlesOnly.slice(0, MAX_TITLES).map((note) => titleLine(note, where(note))));
        if (titlesOnly.length > MAX_TITLES) {
          parts.push(t('(… and {n} older notes: search them with carnet_chercher)', { n: titlesOnly.length - MAX_TITLES }));
        }
      }
      parts.push('</carnet>');
      return parts.join('\n');
    },
  };
}

const byWhom = (note: Note): string => (note.author === 'moi' ? t('by the user') : t('by the agent {author}', { author: note.author }));

const noteBlock = (note: Note, where: string): string =>
  `<note id="${note.id}" titre="${escapeAttr(note.title)}" lue-par="${where}" ecrite="${byWhom(note)}" maj="${note.updated_at.slice(0, 10)}">\n${note.content}\n</note>`;

const titleLine = (note: Note, where: string): string =>
  t('- #{id} “{title}” (read by {where}, {note}, updated {updated_at}{extra})', { id: note.id, title: note.title, where, note: byWhom(note), updated_at: note.updated_at.slice(0, 10), extra: note.pinned ? t(', pinned but too long to be shown') : '' });

const escapeAttr = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
