// How long logs are kept: each round records the complete request sent to Claude, and the database grows. Beyond the
// period chosen in Settings, the technical detail of a run is erased (requests, responses, tools); what stays is the
// run, its report, its cost, and the steps of its story (start, approvals, questions, end). Nothing is erased as long
// as no period is chosen.
import { db, now } from './db.ts';
import { journalDays } from './hive-settings.ts';
import { t } from './language.ts';

const DETAIL = `('requete_claude', 'reponse_claude', 'appel_outil', 'resultat_outil', 'log')`;
// An action still waiting for approval keeps all its context.
const OLD_RUNS = `SELECT id FROM runs WHERE ended_at IS NOT NULL AND ended_at < ?
  AND id NOT IN (SELECT run_id FROM approvals WHERE status = 'en_attente' AND run_id IS NOT NULL)`;

const before = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

export interface JournalInfo {
  days: number | null;
  events: number;
  bytes: number;
}

export function journalInfo(): JournalInfo {
  const row = db().prepare('SELECT count(*) AS events, coalesce(sum(length(data)), 0) AS bytes FROM run_events').get() as { events: number; bytes: number };
  return { days: journalDays(), ...row };
}

/** Erases detail that is too old. Returns the number of runs lightened. */
export function purgeJournals(): number {
  const days = journalDays();
  if (!days) return 0;
  const limit = before(days);
  const d = db();
  d.exec('BEGIN');
  try {
    const runs = d.prepare(`SELECT DISTINCT run_id FROM run_events WHERE type IN ${DETAIL} AND run_id IN (${OLD_RUNS})`).all(limit) as Array<{ run_id: number }>;
    d.prepare(`DELETE FROM run_events WHERE type IN ${DETAIL} AND run_id IN (${OLD_RUNS})`).run(limit);
    // A trace, so that the log is not mistaken for an incomplete one.
    const mark = d.prepare("INSERT INTO run_events (run_id, at, type, title) VALUES (?, ?, 'validation', ?)");
    for (const { run_id } of runs) mark.run(run_id, now(), t('Log details deleted (kept for {days} days)', { days }));
    d.exec('COMMIT');
    return runs.length;
  } catch (error) {
    d.exec('ROLLBACK');
    throw error;
  }
}
