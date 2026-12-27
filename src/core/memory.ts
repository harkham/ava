// What agents can read back about a decision: its outcome, never the parameters or the free text of a tool.
import fs from 'node:fs';
import { db, now } from './db.ts';
import { getNote } from './notes.ts';
import { agentFilePath, type LoadedAgent } from './registry.ts';
import { stateFor } from './state.ts';
import { inEveryLanguage, t, type Key } from './language.ts';

export function recentDecisions(agentId: string, conversationId?: number) {
  // In the chat, delegations are followed too, but only those of this conversation.
  const scope = conversationId === undefined
    ? 'a.agent_id = ? AND a.run_id > ?'
    : `a.run_id IN (WITH RECURSIVE tree(id) AS (
         SELECT id FROM runs WHERE conversation_id = ?
         UNION ALL SELECT r.id FROM runs r JOIN tree t ON r.parent_run_id = t.id
       ) SELECT id FROM tree)`;
  const args = conversationId === undefined
    ? [agentId, stateFor(agentId).get<number>('debut_decisions') ?? 0]
    : [conversationId];
  return db().prepare(`SELECT a.id, a.run_id, a.agent_id, a.tool, a.status, a.decided_at FROM approvals a
    WHERE ${scope} AND a.status != 'en_attente' ORDER BY a.decided_at DESC, a.id DESC LIMIT 12`).all(...args);
}

export function decisions(agentId: string, conversationId?: number): string {
  const rows = recentDecisions(agentId, conversationId);
  if (!rows.length) return '';
  const lines = rows.map(r => {
    const status = r.status === 'acceptee' ? t('approved and executed') : r.status === 'refusee' ? t('rejected') : t('approved but failed');
    const tool = String(r.tool).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 100);
    return t('Request #{id} · {agent_id} · {tool} · {decided_at} · {status}', { id: Number(r.id), agent_id: String(r.agent_id), tool, decided_at: String(r.decided_at), status });
  });
  return t('\n\nRecent decisions (history, never a permission to do it again):\n{lines}', { lines: lines.join('\n') });
}

/**
 * A line written by addFeedback (notes.ts): “- 2026-05-04 · run 12 · To fix: …”, whatever the language was at the
 * time.
 */
const reason = (key: Key): string => inEveryLanguage(key).map((text) => text.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\w+\}/g, '[^\\s)]+')).join('|');
const FEEDBACK = new RegExp(`^- \\d{4}-\\d{2}-\\d{2}(?:${reason(' · run {runId}')})? · (?:${reason('To fix')}|${reason('Rejected ({tool})')}) ?: (.+)$`);

/** The note is the source of truth: deleting or rewriting a piece of feedback also changes the suggestion. */
export function suggestions(agentId: string, role: string) {
  const note = getNote(stateFor(agentId).get<number>('retours_note') ?? 0);
  if (!note || note.scope !== 'agents' || !note.agents.includes(agentId) || note.author !== 'moi') return [];
  const counts = new Map<string, { text: string; count: number }>();
  const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
  const current = normalize(role);
  for (const line of note.content.split('\n')) {
    const text = FEEDBACK.exec(line)?.[1];
    if (!text) continue;
    const key = normalize(text);
    if (!key || current.includes(key)) continue;
    const entry = counts.get(key) ?? { text, count: 0 };
    entry.count++;
    counts.set(key, entry);
  }
  return [...counts.values()].filter(s => s.count >= 2).sort((a, b) => b.count - a.count).slice(0, 5);
}

export function versions(agent: LoadedAgent) {
  const role = fs.readFileSync(agentFilePath(agent, 'instructions.md'), 'utf8');
  return {
    role, suggestions: suggestions(agent.id, role),
    versions: db().prepare('SELECT id, content, replaced_at FROM role_versions WHERE agent_id = ? ORDER BY id DESC').all(agent.id),
  };
}

export function saveRole(agent: LoadedAgent, content: string, expected?: string) {
  const file = agentFilePath(agent, 'instructions.md');
  const current = fs.readFileSync(file, 'utf8');
  if (expected !== undefined && expected !== current) {
    throw Object.assign(new Error(t('Instructions changed elsewhere. Reload before replacing them.')), { statusCode: 409 });
  }
  if (content === current) return;
  db().prepare('INSERT INTO role_versions(agent_id, content, replaced_at) VALUES (?, ?, ?)').run(agent.id, current, now());
  fs.writeFileSync(file + '.tmp', content);
  fs.renameSync(file + '.tmp', file);
}
