// The chat conversations. Each message you send starts a run of the chat agent (runs.conversation_id); the history, in
// the API format, is stored here, and the harness reads it again for the next message (ctx.conversation).
import { db, now, parseJson } from './db.ts';
import { compactHistory } from './history.ts';
import { getAgent } from './registry.ts';
import type { BetaMessageParam, ConversationAbout, ConversationApi } from './types.ts';
import { t } from './language.ts';

export interface Conversation {
  id: number;
  agent_id: string;
  title: string;
  pinned: number;
  archived: number;
  /** Opened from a report (“Discuss”): the run it is about. */
  about_run_id: number | null;
  created_at: string;
  updated_at: string;
}

const COLUMNS = 'id, agent_id, title, pinned, archived, about_run_id, created_at, updated_at';

export function createConversation(agentId: string, firstMessage: string, about: { runId?: number; day?: string } = {}): Conversation {
  // The title: the beginning of the first message, on one line.
  const line = firstMessage.replace(/\s+/g, ' ').trim();
  const title = line.length > 70 ? `${line.slice(0, 69)}…` : line;
  const at = now();
  const { lastInsertRowid } = db()
    .prepare('INSERT INTO conversations (agent_id, title, about_run_id, about_day, exposed, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)')
    .run(agentId, title || t('Conversation'), about.runId ?? null, about.day ?? null, at, at);
  return getConversation(Number(lastInsertRowid))!;
}

export function getConversation(id: number): Conversation | undefined {
  return db().prepare(`SELECT ${COLUMNS} FROM conversations WHERE id = ?`).get(id) as unknown as Conversation | undefined;
}

export function listConversations(limit = 100, archived = false, query = '', offset = 0): Conversation[] {
  const pattern = query.trim().toLowerCase();
  return db().prepare(`SELECT ${COLUMNS} FROM conversations c WHERE archived = ?
    AND (? = '' OR instr(lower(title), ?) OR EXISTS (
      SELECT 1 FROM runs WHERE conversation_id = c.id AND (instr(lower(task), ?) OR instr(lower(result), ?))))
    ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(Number(archived), pattern, pattern, pattern, pattern, limit, offset) as unknown as Conversation[];
}

export function editConversation(id: number, patch: { title?: string; pinned?: boolean; archived?: boolean }): Conversation {
  const current = getConversation(id);
  if (!current) throw Object.assign(new Error(t('Conversation not found.')), { statusCode: 404 });
  db().prepare('UPDATE conversations SET title = ?, pinned = ?, archived = ? WHERE id = ?')
    .run(patch.title ?? current.title, Number(patch.pinned ?? current.pinned), Number(patch.archived ?? current.archived), id);
  return getConversation(id)!;
}

export function deleteConversation(id: number): void {
  // The runs stay in History (conversation_id becomes NULL).
  const { changes } = db().prepare('DELETE FROM conversations WHERE id = ?').run(id);
  if (!changes) throw new Error(t('Conversation #{id} not found', { id }));
}

export function touchConversation(id: number): void {
  db().prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now(), id);
}

/**
 * Whether outside content (a web page, a document, another agent's answer) has entered the conversation: its history
 * goes out again with each message, so the protection holds until the end of the conversation.
 */
export function isExposed(id: number): boolean {
  return db().prepare('SELECT exposed FROM conversations WHERE id = ?').get(id)?.exposed !== 0;
}

export function markExposed(id: number): void {
  db().prepare('UPDATE conversations SET exposed = 1 WHERE id = ?').run(id);
}

/** The report a conversation is about: the run's task and result, if there is one. */
function aboutRun(runId: number | null): ConversationAbout | null {
  if (runId === null) return null;
  const run = db().prepare('SELECT id, agent_id, task, result, started_at FROM runs WHERE id = ?').get(runId) as
    | { id: number; agent_id: string; task: string; result: string | null; started_at: string }
    | undefined;
  if (!run?.result) return null;
  return {
    runId: run.id,
    agentId: run.agent_id,
    agentName: getAgent(run.agent_id)?.def?.name ?? run.agent_id,
    task: run.task,
    report: run.result,
    startedAt: run.started_at,
  };
}

/** What a conversation is about: a report, or the message of the day you answered. */
export function aboutOf(id: number): ConversationAbout | null {
  const row = db().prepare('SELECT about_run_id, about_day, created_at FROM conversations WHERE id = ?').get(id) as
    | { about_run_id: number | null; about_day: string | null; created_at: string }
    | undefined;
  if (!row?.about_day) return aboutRun(row?.about_run_id ?? null);
  return { runId: null, agentId: '', agentName: 'Ava', task: '', report: row.about_day, startedAt: row.created_at };
}

/**
 * What the harness sees of the conversation: the history, and a way to replace it at the end of a reply. maxHistory: in
 * characters, for a model that reads little.
 */
export function conversationFor(id: number, maxHistory?: number): ConversationApi {
  const row = db().prepare('SELECT history FROM conversations WHERE id = ?').get(id) as { history: string } | undefined;
  if (!row) throw new Error(t('Conversation #{id} not found', { id }));
  return {
    id,
    history: compactHistory(parseJson<BetaMessageParam[]>(row.history) ?? [], maxHistory),
    about: aboutOf(id),
    save(messages) {
      db().prepare('UPDATE conversations SET history = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(messages), now(), id);
    },
  };
}
