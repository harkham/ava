// The corrections you accepted, kept to be checked again. Once a change to an agent's instructions is applied, your
// remark becomes one rule (judge.ts), and the run it came from is asked again whenever the instructions or the model of
// the agent change: Ava tells you when an old mistake comes back. She never undoes anything by herself.
//
// Like a good test, a rule only counts if it fails on the old answer and passes on the one you accepted. Anything that
// could not be checked (a doubt, an error, the cap) is shown as such, never as a correction that holds.
import fs from 'node:fs';
import { budgetReached, budgetStatus } from './budget.ts';
import { db, now, parseJson } from './db.ts';
import { judgeRequest, MAX_JUDGED, parseJudgment, parseRule, ruleRequest, type Judgment } from './judge.ts';
import { recordedRun, replayRequest, type Recorded } from './laboratory.ts';
import { costOf, serverModel } from './model-servers.ts';
import { notify } from './push.ts';
import { agentFilePath, getAgent, getReadyAgent, listAgents, type ReadyAgent } from './registry.ts';
import { startRun, type ClaudeCall } from './runner.ts';
import { getRun } from './runs.ts';
import { getSettings } from './settings.ts';
import type { ClaudeParams } from './types.ts';
import { t } from './language.ts';

export type CorrectionStatus = 'checking' | 'active' | 'manual';
/** unstable: broken once out of two; failed: the check itself could not be done. */
export type CheckVerdict = Judgment['verdict'] | 'unstable' | 'failed';

interface Row {
  id: number;
  agent_id: string;
  run_id: number;
  improvement_id: number | null;
  remark: string;
  rule: string | null;
  recorded: string;
  wrong_answer: string;
  right_answer: string;
  status: CorrectionStatus;
  problem: string | null;
  created_at: string;
}

interface Review {
  id: number;
  agent_id: string;
  improvement_id: number | null;
  role: string;
  model: string;
  status: 'running' | 'done' | 'stopped';
  problem: string | null;
  updated_at: string;
}

/** What an agent works with: a review is about one of these. */
interface State {
  role: string;
  model: string;
}

/** Each check is billed: beyond this, a change of model would cost more than it teaches. */
export const MAX_ACTIVE = 20;

const fail = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const nameOf = (agentId: string) => getAgent(agentId)?.def?.name ?? agentId;
const textOfError = (error: unknown) => (error instanceof Error ? error.message : String(error));

function get(id: number): Row {
  const row = db().prepare('SELECT * FROM corrections WHERE id = ?').get(id) as unknown as Row | undefined;
  if (!row) throw fail(t('Correction not found.'), 404);
  return row;
}
const activeOf = (agentId: string) =>
  db().prepare("SELECT * FROM corrections WHERE agent_id = ? AND status = 'active' ORDER BY id").all(agentId) as unknown as Row[];
const settle = (id: number, values: Pick<Row, 'rule' | 'status' | 'problem'>) =>
  void db().prepare('UPDATE corrections SET rule = ?, status = ?, problem = ? WHERE id = ?').run(values.rule, values.status, values.problem, id);

const stateOf = (agent: ReadyAgent): State => ({ role: fs.readFileSync(agentFilePath(agent, 'instructions.md'), 'utf8'), model: getSettings(agent).model });
const isCurrent = (agentId: string, state: State): boolean => {
  const agent = getAgent(agentId);
  if (!agent?.def) return false;
  const current = stateOf(agent as ReadyAgent);
  return current.role === state.role && current.model === state.model;
};

const isAutomatic = (agentId: string): boolean => {
  const agent = getAgent(agentId);
  return !!agent?.def && getSettings(agent as ReadyAgent).checkCorrections;
};

/** The rules an agent must not undo when it proposes another change (improvements.ts). */
export const acceptedRules = (agentId: string): string[] => activeOf(agentId).map((row) => row.rule!);

// ---- Asking the model

type Ask = (task: string, request: ClaudeParams) => Promise<string>;

/** Billed like the agent's work, and written in the History like the trials of the lab. */
function asker(agentId: string, runId: number, claudeCall?: ClaudeCall, spend?: (cost: number) => void): Ask {
  return async (task, request) => {
    const run = await startRun(agentId, { trigger: 'test', task, trial: { sourceId: runId, request }, claudeCall }).done;
    spend?.(run.cost_usd);
    if (run.status !== 'termine') throw new Error(run.error ?? t('Unknown error'));
    return run.result ?? '';
  };
}

async function judge(ask: Ask, model: string, row: Row, rule: string, answer: string): Promise<Judgment> {
  if (answer.length > MAX_JUDGED) return { verdict: 'unsure', evidence: null };
  const task = getRun(row.run_id)?.task ?? '';
  return parseJudgment(await ask(t('Check a correction: {rule}', { rule }), judgeRequest(model, { rule, task, answer })), answer);
}

// ---- Keeping a correction

/** One thing at a time per agent, in the background. */
const queues = new Map<string, Promise<void>>();
function inTurn(agentId: string, work: () => Promise<void>): Promise<void> {
  const done = (queues.get(agentId) ?? Promise.resolve()).then(work).catch((error: unknown) => console.error('[corrections]', textOfError(error)));
  queues.set(agentId, done);
  return done;
}

/**
 * After you applied a change. right: the answer the new instructions gave on the run you corrected. Nothing is kept
 * for the chat (deleting a conversation deletes everything it said) nor for a run without an answer to compare.
 */
export function keepCorrection(input: { agentId: string; runId: number; improvementId: number; remark: string; right: string }, claudeCall?: ClaudeCall): Promise<void> | null {
  const run = getRun(input.runId);
  if (!run || run.status !== 'termine' || !run.result?.trim() || !input.right.trim() || run.trigger === 'chat' || run.conversation_id !== null) return null;
  let recorded: Recorded;
  try {
    recorded = recordedRun(run.id);
  } catch {
    // The log was erased between the proposal and your decision: there is nothing left to ask again.
    return null;
  }
  const id = Number(
    db()
      .prepare("INSERT INTO corrections (agent_id, run_id, improvement_id, remark, recorded, wrong_answer, right_answer, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'checking', ?)")
      .run(input.agentId, run.id, input.improvementId, input.remark, JSON.stringify(recorded), run.result, input.right, now()).lastInsertRowid,
  );
  return prepareInTurn(input.agentId, id, claudeCall);
}

/** The agent may have changed while its rule was being written: the new correction is then checked at once. */
const prepareInTurn = (agentId: string, id: number, claudeCall?: ClaudeCall): Promise<void> =>
  inTurn(agentId, async () => {
    await prepare(id, claudeCall);
    if (isAutomatic(agentId)) await reviewCurrent(agentId, claudeCall);
  });

/** Writes the rule (unless you wrote it), and makes sure that it tells the two answers apart. */
async function prepare(id: number, claudeCall?: ClaudeCall): Promise<void> {
  const row = db().prepare("SELECT * FROM corrections WHERE id = ? AND status = 'checking'").get(id) as unknown as Row | undefined;
  if (!row) return;
  const agent = getReadyAgent(row.agent_id);
  const { model } = getSettings(agent);
  const ask = asker(row.agent_id, row.run_id, claudeCall);
  const manual = (rule: string | null, problem: string) => settle(id, { rule, status: 'manual', problem });
  let rule = row.rule;
  try {
    if (activeOf(row.agent_id).length >= MAX_ACTIVE) {
      return manual(rule, t('{max} corrections are already checked for this agent: remove one that no longer matters, then try again.', { max: MAX_ACTIVE }));
    }
    const budget = budgetStatus(agent);
    if (budget.over) return manual(rule, budgetReached(agent, budget));
    const request = ruleRequest(model, { remark: row.remark, task: getRun(row.run_id)?.task ?? '', wrong: row.wrong_answer, right: row.right_answer });
    for (let attempt = 1; ; attempt++) {
      if (!row.rule) {
        const answer = await ask(t('Turn a remark into a rule: {remark}', { remark: row.remark }), request);
        rule = parseRule(answer);
        if (!rule) return manual(null, t('This remark cannot be checked by reading an answer.'));
        request.messages.push({ role: 'assistant', content: answer });
      }
      const problem = await flaw(ask, model, row, rule!);
      if (!problem) break;
      if (row.rule || attempt === 2) return manual(rule, problem);
      request.messages.push({ role: 'user', content: t('This rule does not work. {problem} Write another one, in the same form.', { problem }) });
    }
  } catch (error) {
    return manual(rule, textOfError(error));
  }
  settle(id, { rule, status: 'active', problem: null });
  // The answer you accepted came from the instructions now in place: this is their first check.
  const review = row.improvement_id && reviewOfProposal(row.improvement_id);
  if (review) write(review.id, { id, rule }, { verdict: 'holds', evidence: null, answer: row.right_answer });
}

/** Why a rule would prove nothing; null when it does its job. */
async function flaw(ask: Ask, model: string, row: Row, rule: string): Promise<string | null> {
  const before = await judge(ask, model, row, rule, row.wrong_answer);
  if (before.verdict === 'unsure') return t('Reading an answer is not enough to check this rule.');
  if (before.verdict === 'holds') return t('The old answer already respects this rule: it would not notice the mistake.');
  const after = await judge(ask, model, row, rule, row.right_answer);
  return after.verdict === 'holds' ? null : t('The answer you accepted does not respect this rule.');
}

/** Your own words for a rule, or another try with the same ones. Its earlier results no longer mean anything. */
export function editRule(id: number, rule: string, claudeCall?: ClaudeCall): Promise<void> {
  const row = get(id);
  if (row.status === 'checking') throw fail(t('This correction is being checked: wait a moment.'), 409);
  const agent = getReadyAgent(row.agent_id);
  const budget = budgetStatus(agent);
  if (budget.over) throw fail(budgetReached(agent, budget), 409);
  db().prepare('DELETE FROM correction_checks WHERE correction_id = ?').run(id);
  db().prepare('UPDATE corrections SET told = 0 WHERE id = ?').run(id);
  settle(id, { rule: rule.trim() || null, status: 'checking', problem: null });
  return prepareInTurn(row.agent_id, id, claudeCall);
}

/** With its copy of what the run had read. */
export function deleteCorrection(id: number): void {
  get(id);
  db().prepare('DELETE FROM corrections WHERE id = ?').run(id);
}

// ---- Checking them again

function reviewOf(agentId: string, state: State): Review | undefined {
  return db().prepare('SELECT * FROM correction_reviews WHERE agent_id = ? AND model = ? AND role = ? ORDER BY id DESC LIMIT 1').get(agentId, state.model, state.role) as unknown as Review | undefined;
}
const reviewOfProposal = (improvementId: number): Review | undefined =>
  db().prepare('SELECT * FROM correction_reviews WHERE improvement_id = ? ORDER BY id DESC LIMIT 1').get(improvementId) as unknown as Review | undefined;
function openReview(agentId: string, state: State, improvementId: number | null): Review {
  const found = reviewOf(agentId, state);
  if (found && (improvementId === null || found.improvement_id === improvementId)) return found;
  const { lastInsertRowid } = db()
    .prepare("INSERT INTO correction_reviews (agent_id, improvement_id, role, model, status, updated_at) VALUES (?, ?, ?, ?, 'done', ?)")
    .run(agentId, improvementId, state.role, state.model, now());
  return db().prepare('SELECT * FROM correction_reviews WHERE id = ?').get(lastInsertRowid) as unknown as Review;
}
/** A check that could not be done is still to do. */
const missing = (agentId: string, review: Review | undefined): Row[] => {
  const done = new Set(review ? db().prepare("SELECT correction_id FROM correction_checks WHERE review_id = ? AND verdict != 'failed'").all(review.id).map((check) => Number(check.correction_id)) : []);
  return activeOf(agentId).filter((row) => !done.has(row.id));
};

interface Check {
  verdict: CheckVerdict;
  evidence: string | null;
  answer: string | null;
}
function write(reviewId: number, row: Pick<Row, 'id' | 'rule'>, check: Check): void {
  // You may have removed the correction, or written another rule, while it was being checked.
  db()
    .prepare('INSERT OR REPLACE INTO correction_checks (review_id, correction_id, verdict, evidence, answer) SELECT ?, id, ?, ?, ? FROM corrections WHERE id = ? AND rule = ?')
    .run(reviewId, check.verdict, check.evidence, check.answer, row.id, row.rule);
}

/** A model does not answer twice the same way: a rule broken once is asked again before saying that the mistake is back. */
async function checkOne(ask: Ask, state: State, row: Row): Promise<Check> {
  const recorded = parseJson<Recorded>(row.recorded)!;
  const once = async (): Promise<Check> => {
    const answer = await ask(t('Try a correction again: {rule}', { rule: row.rule! }), replayRequest(recorded, state));
    return { ...(await judge(ask, state.model, row, row.rule!, answer)), answer };
  };
  try {
    const first = await once();
    if (first.verdict !== 'broken') return first;
    return (await once()).verdict === 'broken' ? first : { ...first, verdict: 'unstable' };
  } catch (error) {
    return { verdict: 'failed', evidence: textOfError(error), answer: null };
  }
}

/** Checks what this review has not checked yet. wanted: another change may make the rest pointless. */
async function checkAll(agentId: string, review: Review, wanted: () => boolean, claudeCall?: ClaudeCall, spend?: (cost: number) => void): Promise<void> {
  const close = (status: Review['status'], problem: string | null) =>
    void db().prepare('UPDATE correction_reviews SET status = ?, problem = ?, updated_at = ? WHERE id = ?').run(status, problem, now(), review.id);
  close('running', null);
  try {
    for (const row of missing(agentId, review)) {
      if (!wanted()) return close('stopped', null);
      const agent = getReadyAgent(agentId);
      const budget = budgetStatus(agent);
      if (budget.over) return close('stopped', budgetReached(agent, budget));
      write(review.id, row, await checkOne(asker(agentId, row.run_id, claudeCall, spend), review, row));
    }
    close('done', null);
  } catch (error) {
    close('stopped', textOfError(error));
  }
}

/** The new instructions of a proposal, before you decide. Returns what it cost. */
export async function reviewProposal(agentId: string, improvementId: number, state: State, claudeCall?: ClaudeCall): Promise<number> {
  let spent = 0;
  await checkAll(agentId, openReview(agentId, state, improvementId), () => true, claudeCall, (cost) => (spent += cost));
  return spent;
}

/**
 * Tells you about the mistakes that are back in this review, once: not again as long as they stay. silent: you saw them
 * on the page of the proposal, and accepted the change.
 */
function tell(agentId: string, reviewId: number, silent = false): void {
  const checks = checksOf(reviewId);
  const known = (id: number) => db().prepare('SELECT told FROM corrections WHERE id = ?').get(id)?.told === 1;
  const news = checks.filter((check) => check.verdict === 'broken' && !known(check.correctionId));
  const mark = db().prepare('UPDATE corrections SET told = ? WHERE id = ?');
  for (const { correctionId, verdict } of checks) if (verdict === 'broken' || verdict === 'holds') mark.run(verdict === 'broken' ? 1 : 0, correctionId);
  if (silent || !news.length) return;
  const name = nameOf(agentId);
  notify('erreur', {
    title: news.length === 1 ? t('{name}: an old mistake is back', { name }) : t('{name}: {count} old mistakes are back', { name, count: news.length }),
    body: news.map((check) => check.rule).join('\n'),
    url: `#/agents/${agentId}/code`,
    tag: `corrections-${agentId}`,
  });
}

/** You applied a proposal, with its results in front of you. */
export function proposalAccepted(agentId: string, improvementId: number): void {
  const review = reviewOfProposal(improvementId);
  if (review) tell(agentId, review.id, true);
}

async function reviewCurrent(agentId: string, claudeCall?: ClaudeCall): Promise<void> {
  const agent = getAgent(agentId);
  if (!agent?.def) return;
  const state = stateOf(agent as ReadyAgent);
  const wanted = () => isCurrent(agentId, state);
  if (!missing(agentId, reviewOf(agentId, state)).length) return;
  const review = openReview(agentId, state, null);
  await checkAll(agentId, review, wanted, claudeCall);
  if (wanted()) tell(agentId, review.id);
}

/**
 * The instructions or the model of an agent may have changed: its corrections are checked in the background, unless you
 * turned that off, or they were already checked with these very instructions and this model.
 */
export function agentChanged(agentId: string, claudeCall?: ClaudeCall): Promise<void> | null {
  if (!isAutomatic(agentId)) return null;
  const review = reviewOf(agentId, stateOf(getReadyAgent(agentId)));
  if (!missing(agentId, review).length) {
    if (review) tell(agentId, review.id);
    return null;
  }
  return inTurn(agentId, () => reviewCurrent(agentId, claudeCall));
}

/** “Check now”: all of them again, whatever was known. */
export function checkAgain(agentId: string, claudeCall?: ClaudeCall): Promise<void> {
  const agent = getReadyAgent(agentId);
  if (!activeOf(agentId).length) throw fail(t('This agent has no correction to check.'));
  const budget = budgetStatus(agent);
  if (budget.over) throw fail(budgetReached(agent, budget), 409);
  const review = openReview(agentId, stateOf(agent), null);
  if (review.status === 'running') throw fail(t('The corrections of this agent are already being checked.'), 409);
  db().prepare('DELETE FROM correction_checks WHERE review_id = ?').run(review.id);
  db().prepare("UPDATE correction_reviews SET status = 'running', problem = NULL WHERE id = ?").run(review.id);
  return inTurn(agentId, async () => {
    await reviewCurrent(agentId, claudeCall);
    // The agent changed while this was waiting: something else was checked instead.
    db().prepare("UPDATE correction_reviews SET status = 'stopped' WHERE id = ? AND status = 'running'").run(review.id);
  });
}

/** At startup: what the restart cut is finished, and nothing else is started. */
export function resumeCorrections(claudeCall?: ClaudeCall): Promise<unknown> {
  const reviews = db().prepare("SELECT id, agent_id FROM correction_reviews WHERE status = 'running'").all() as Array<{ id: number; agent_id: string }>;
  db().prepare("UPDATE correction_reviews SET status = 'stopped', problem = ? WHERE status = 'running'").run(t('Interrupted by a restart.'));
  const cut = db().prepare("SELECT id, agent_id FROM corrections WHERE status = 'checking' ORDER BY id").all() as Array<{ id: number; agent_id: string }>;
  const unfinished = reviews.filter(({ id, agent_id: agentId }) => {
    const agent = getAgent(agentId);
    return agent?.def && reviewOf(agentId, stateOf(agent as ReadyAgent))?.id === id;
  });
  return Promise.all([
    ...cut.map(({ id, agent_id: agentId }) => prepareInTurn(agentId, id, claudeCall)),
    ...unfinished.map(({ agent_id: agentId }) => inTurn(agentId, () => reviewCurrent(agentId, claudeCall))),
  ]);
}

// ---- What the interface shows

/** About what checking these corrections costs, from the length of the texts (3.5 characters per token, or so). */
function estimate(rows: Row[], state: State): number {
  const tokens = (length: number) => Math.ceil(length / 3.5);
  return rows.reduce((sum, row) => {
    const answer = tokens(row.right_answer.length);
    // The model also thinks before it writes: a few hundred tokens each time.
    const replay = costOf(state.model, { input_tokens: tokens(row.recorded.length + state.role.length), output_tokens: answer + 600 });
    return sum + replay + costOf(state.model, { input_tokens: answer + 700, output_tokens: 400 });
  }, 0);
}

export interface CheckView extends Check {
  correctionId: number;
  remark: string;
  rule: string;
}
const checksOf = (reviewId: number): CheckView[] =>
  (db()
    .prepare('SELECT c.id, c.remark, c.rule, k.verdict, k.evidence, k.answer FROM correction_checks k JOIN corrections c ON c.id = k.correction_id WHERE k.review_id = ? ORDER BY c.id')
    .all(reviewId) as unknown as Array<{ id: number; remark: string; rule: string } & Check>).map(({ id, ...check }) => ({ correctionId: id, ...check }));

/** How the corrections do with the instructions of a proposal. */
export function proposalReview(improvementId: number): { status: Review['status']; problem: string | null; checks: CheckView[] } | null {
  const review = reviewOfProposal(improvementId);
  return review ? { status: review.status, problem: review.problem, checks: checksOf(review.id) } : null;
}

/** Has the change you applied become a correction to check? */
export const isKept = (improvementId: number): boolean => !!db().prepare("SELECT 1 FROM corrections WHERE improvement_id = ? AND status != 'manual'").get(improvementId);

export function correctionsView(agentId: string) {
  const agent = getReadyAgent(agentId);
  const state = stateOf(agent);
  const review = reviewOf(agentId, state);
  const checks = new Map((review ? checksOf(review.id) : []).map((check) => [check.correctionId, check]));
  const active = activeOf(agentId);
  const rows = db().prepare('SELECT * FROM corrections WHERE agent_id = ? ORDER BY id DESC').all(agentId) as unknown as Row[];
  const own = serverModel(state.model);
  return {
    /** Who checks them, when it is a model of your servers, and how well it does (null: never measured). */
    judge: own ? { name: own.name, score: own.judge } : null,
    /** Checked by themselves when the agent changes. */
    automatic: getSettings(agent).checkCorrections,
    running: review?.status === 'running',
    problem: review?.problem ?? null,
    checkedAt: review && checks.size ? review.updated_at : null,
    /** About what checking them all costs, in dollars. */
    cost: estimate(active, state),
    corrections: rows.map((row) => {
      const check = row.status === 'active' ? checks.get(row.id) : undefined;
      return {
        id: row.id, runId: row.run_id, improvementId: row.improvement_id, remark: row.remark, rule: row.rule, status: row.status, problem: row.problem, createdAt: row.created_at,
        check: check ? { verdict: check.verdict, evidence: check.evidence, answer: check.answer } : null,
      };
    }),
  };
}

/** The agents whose old mistakes are back with their current instructions and model. */
export function comebacks(): Array<{ agentId: string; agentName: string; rules: string[] }> {
  const agents = db().prepare("SELECT DISTINCT agent_id FROM corrections WHERE status = 'active'").all() as Array<{ agent_id: string }>;
  return agents.flatMap(({ agent_id: agentId }) => {
    const agent = getAgent(agentId);
    const review = agent?.def ? reviewOf(agentId, stateOf(agent as ReadyAgent)) : undefined;
    const rules = review ? checksOf(review.id).filter((check) => check.verdict === 'broken').map((check) => check.rule) : [];
    return rules.length ? [{ agentId, agentName: nameOf(agentId), rules }] : [];
  });
}

/** The agents that follow the general model and were not checked with it yet: you decide, since it may concern many. */
export function uncheckedWithGeneralModel(): Array<{ id: string; name: string; corrections: number; cost: number }> {
  return listAgents().flatMap((loaded) => {
    if (!loaded.def) return [];
    const agent = loaded as ReadyAgent;
    if (getSettings(agent).ownModel) return [];
    const state = stateOf(agent);
    const rows = missing(agent.id, reviewOf(agent.id, state));
    return rows.length ? [{ id: agent.id, name: agent.def.name, corrections: rows.length, cost: estimate(rows, state) }] : [];
  });
}

/** Those you chose after changing the general model: what is missing, whatever their setting says. */
export const checkMissing = (agentIds: string[], claudeCall?: ClaudeCall): Promise<unknown> =>
  Promise.all(agentIds.map((id) => inTurn(getReadyAgent(id).id, () => reviewCurrent(id, claudeCall))));
