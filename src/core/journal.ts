// Run log: each event is written to the database and broadcast (the CLI shows it live).
import { EventEmitter } from 'node:events';
import { db, now, parseJson } from './db.ts';

export type EventType =
  | 'debut'
  | 'log'
  | 'requete_claude'
  | 'reponse_claude'
  | 'appel_outil'
  | 'resultat_outil'
  | 'validation'
  | 'sous_execution' // task handed over to another agent (data.runId: its run)
  | 'question' // a question to the user, then their answer (data.questionId)
  | 'erreur'
  | 'fin';

export interface RunEvent {
  id: number;
  run_id: number;
  at: string;
  type: EventType;
  title: string;
  data: unknown;
}

export const journalBus = new EventEmitter<{ event: [RunEvent]; text: [number, string] }>();

export function recordEvent(runId: number, type: EventType, title: string, data?: unknown): void {
  const at = now();
  const json = data === undefined ? null : JSON.stringify(data);
  const { lastInsertRowid } = db()
    .prepare('INSERT INTO run_events (run_id, at, type, title, data) VALUES (?, ?, ?, ?, ?)')
    .run(runId, at, type, title, json);
  journalBus.emit('event', { id: Number(lastInsertRowid), run_id: runId, at, type, title, data });
}

export function listEvents(runId: number, afterId = 0): RunEvent[] {
  const rows = db()
    .prepare('SELECT * FROM run_events WHERE run_id = ? AND id > ? ORDER BY id')
    .all(runId, afterId) as Array<Omit<RunEvent, 'data'> & { data: string | null }>;
  return rows.map((row) => ({ ...row, data: parseJson(row.data) }));
}
