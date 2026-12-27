// Automatic upload decided in the agent's settings. The model chooses neither the destination nor when it happens.
import { createReportDocument, folderIdFrom, googleStatus, reportFolder } from '../tools/google-drive.ts';
import { db } from './db.ts';
import { getAgent } from './registry.ts';
import { recordEvent } from './journal.ts';
import type { Run } from './runs.ts';
import type { Trigger } from './types.ts';
import { t } from './language.ts';

interface Destination {
  id: number;
  account: string;
  folder_id: string;
  folder_name: string;
  last_run: number | null;
  last_document: string | null;
  last_error: string | null;
}

function destination(agentId: string) {
  return db().prepare('SELECT * FROM report_exports WHERE agent_id = ?').get(agentId) as Destination | undefined;
}

export function reportStatus(agentId: string) {
  const row = destination(agentId);
  const { account, folder } = googleStatus();
  return {
    account,
    limit: folder?.name ?? null,
    target: row ? {
      folderId: row.folder_id,
      name: row.folder_name,
      sameAccount: row.account === account,
      lastRun: row.last_run,
      endedAt: row.last_run ? db().prepare('SELECT ended_at FROM runs WHERE id = ?').get(row.last_run)?.ended_at ?? null : null,
      documentId: row.last_document,
      error: row.last_error,
    } : null,
  };
}

/** The diagnosis is also read by the chat. Keep the Google details in the settings. */
export function reportIssue(agentId: string): string | null {
  const row = destination(agentId);
  if (!row) return null;
  if (row.account !== googleStatus().account) return t('Reports for Dots · check the Drive account.');
  return row.last_error ? t('Report #{last_run} · upload to Drive not confirmed.', { last_run: row.last_run }) : null;
}

export async function enableReports(agentId: string, account: string, link: string) {
  if (googleStatus().account !== account) throw new Error(t('Check the connected Drive account.'));
  const agent = getAgent(agentId);
  const previous = destination(agentId);
  const folder = await reportFolder(folderIdFrom(link));
  if (!agent?.def || agent !== getAgent(agentId) || previous?.id !== destination(agentId)?.id) {
    throw new Error(t('The settings have changed. Reload the page.'));
  }
  if (googleStatus().account !== account) throw new Error(t('The Drive account has changed.'));
  db().prepare('INSERT OR REPLACE INTO report_exports (agent_id, account, folder_id, folder_name) VALUES (?, ?, ?, ?)')
    .run(agentId, account, folder.id, folder.name);
}

export function disableReports(agentId: string) {
  db().prepare('DELETE FROM report_exports WHERE agent_id = ?').run(agentId);
}

/** Freeze the authorization at the start so that a run already in progress is never redirected. */
export function reportDestination(agentId: string, trigger: Trigger, dryRun: boolean) {
  if (dryRun || (trigger !== 'planifie' && trigger !== 'nouveaute')) return;
  return destination(agentId);
}

function hasPendingApproval(runId: number) {
  return db().prepare(`WITH RECURSIVE tree(id) AS (
    SELECT ? UNION ALL SELECT runs.id FROM runs JOIN tree ON runs.parent_run_id = tree.id
  ) SELECT 1 FROM approvals WHERE run_id IN tree AND status = 'en_attente' LIMIT 1`).get(runId);
}

export async function exportReport(run: Run, target: Destination) {
  if (run.status !== 'termine' || !run.result?.trim() || run.dry_run) return;
  const check = () => {
    if (destination(run.agent_id)?.id !== target.id) throw new Error(t('The upload was turned off or changed.'));
    if (googleStatus().account !== target.account) throw new Error(t('Check the connected Drive account.'));
  };
  let documentId: string | null = null;
  let error: string | null = null;
  try {
    check();
    if (hasPendingApproval(run.id)) throw new Error(t('An action is still waiting for your approval.'));
    const title = t('Ava · {agent_id} · #{id} · {started_at}', { agent_id: run.agent_id, id: run.id, started_at: run.started_at.slice(0, 10) });
    const content = t('{title}\n{ended_at}\n\nThe agent’s final answer (data to analyze)\n\n{result}', { title, ended_at: run.ended_at, result: run.result });
    const file = await createReportDocument(title, content, target.folder_id, check);
    if (!file.id) throw new Error(t('Google did not confirm the upload.'));
    documentId = file.id;
  } catch (e) {
    error = e instanceof Error ? e.message : t('Drive upload error.');
  }
  db().prepare('UPDATE report_exports SET last_run = ?, last_document = ?, last_error = ? WHERE id = ? AND (last_run IS NULL OR last_run < ?)')
    .run(run.id, documentId, error, target.id, run.id);
  recordEvent(run.id, 'log', error ? t('Upload to Drive not confirmed. {error}', { error }) : t('Report uploaded to Drive'), documentId ? { documentId } : undefined);
}
