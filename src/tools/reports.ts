// The reports of the other agents, read-only: what it takes to write a briefing or a review. An access to enable agent
// by agent: it lets an agent read everything your agents have written (except chat and simulations).
import { compareRun } from '../core/compare.ts';
import { countPendingApprovals } from '../core/approvals.ts';
import { db } from '../core/db.ts';
import { countPendingQuestions } from '../core/questions.ts';
import { getAgent } from '../core/registry.ts';
import { getRun, stats, type Run } from '../core/runs.ts';
import { defineTool, z } from '../sdk.ts';
import { t } from '../core/language.ts';

const EXCERPT = 1500;
const nameOf = (id: string) => getAgent(id)?.def?.name ?? id;

const recent = defineTool({
  name: 'rapports_recents',
  description:
    'Recent runs of Ava’s other agents: the beginning of each report, failures with their reason, what is waiting for the user’s decision and the cost for the month. For a briefing or a review. Read a cut report in full with rapport_lire.',
  input: z.object({
    heures: z.number().int().min(1).max(24 * 31).default(24).describe('How many hours back (24: since yesterday, 168: the week)'),
    agent: z.string().optional().describe('The ID of a single agent'),
  }),
  access: 'lecture',
  external: true,
  run: ({ heures: hours, agent }, ctx) => {
    const since = new Date(Date.now() - hours * 3_600_000).toISOString();
    const rows = db()
      .prepare(
        `SELECT * FROM runs WHERE started_at >= ? AND agent_id != ? AND trigger NOT IN ('chat', 'test') AND dry_run = 0 AND status != 'en_cours'
         AND (? IS NULL OR agent_id = ?) ORDER BY id DESC LIMIT 60`,
      )
      .all(since, ctx.agentId, agent ?? null, agent ?? null) as unknown as Run[];
    return {
      depuis: since,
      decisions_en_attente: { actions: countPendingApprovals(), questions: countPendingQuestions() },
      cout_du_mois_usd: Number(stats().costMonth.toFixed(2)),
      executions: rows.map((r) => ({
        numero: r.id,
        agent: nameOf(r.agent_id),
        date: r.started_at,
        statut: r.status,
        ...(r.error ? { erreur: r.error.slice(0, 300) } : {}),
        rapport: r.result && r.result.length > EXCERPT ? t('{result}\n[… cut: rapport_lire {id}]', { result: r.result.slice(0, EXCERPT), id: r.id }) : r.result,
      })),
    };
  },
});

const read = defineTool({
  name: 'rapport_lire',
  description: 'Reads a full report (the result of a run), by its number, with what has changed since the same agent’s previous report.',
  input: z.object({ numero: z.number().int().positive() }),
  access: 'lecture',
  external: true,
  run: ({ numero }) => {
    const run = getRun(numero);
    // Chat conversations are not reports.
    if (!run?.result || run.conversation_id !== null || run.trigger === 'chat') throw new Error(t('No report #{number}.', { number: numero }));
    const diff = compareRun(numero);
    const pick = (kind: string) => diff?.lines?.filter((l) => l.kind === kind).map((l) => l.text).slice(0, 40);
    return {
      numero,
      agent: nameOf(run.agent_id),
      date: run.started_at,
      tache: run.task,
      rapport: run.result.slice(0, 30_000),
      ...(diff?.lines ? { depuis_le_precedent: { precedent: diff.previous.id, nouveau: pick('ajout'), disparu: pick('retrait') } } : {}),
    };
  },
});

export const reportsTools = [recent, read];
