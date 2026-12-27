// The questions an agent asks you during a run (demander tool): the question goes to “Approvals” with a notification,
// and the run waits for your answer (4 hours at most). The wait lives in memory: a restart cuts it, and the questions
// left pending are then closed (an answer would have no one left to reach).
import { db, now, parseJson } from './db.ts';
import { recordEvent } from './journal.ts';
import { notify } from './push.ts';
import { getAgent } from './registry.ts';
import { t } from './language.ts';

export interface Question {
  id: number;
  run_id: number;
  agent_id: string;
  /** A question from an “Ask me” step: the scenario run that is waiting (run_id: the step before). */
  scenario_run_id: number | null;
  /** The name of this scenario (read with the question). */
  scenario_name: string | null;
  /** For an “Ask me” step: the result of the step it judges (run_id), to read before answering. */
  context: string | null;
  question: string;
  choices: string[];
  answer: string | null;
  status: 'en_attente' | 'repondue' | 'expiree' | 'annulee';
  created_at: string;
  answered_at: string | null;
}

let timeoutMs = 4 * 3600_000;
/** How long to wait for an answer (the tests shorten it). */
export function setQuestionTimeout(ms: number): void {
  timeoutMs = ms;
}

/** The runs waiting for an answer: question → what is needed to give it to them. */
const waiting = new Map<number, (answer: string) => void>();

const fromRow = (row: Record<string, unknown>): Question => ({ ...(row as unknown as Question), choices: parseJson<string[]>(row.choices) ?? [] });

function setStatus(id: number, status: Question['status'], answer: string | null = null): void {
  db().prepare('UPDATE questions SET status = ?, answer = ?, answered_at = ? WHERE id = ?').run(status, answer, now(), id);
}

/**
 * Asks the question and waits for the answer; null if no one answered in time. A stopped run throws an error. For an
 * “Ask me” step of a scenario: scenarioRunId, and the title of the notification.
 */
export function askUser(input: {
  runId: number;
  agentId: string;
  question: string;
  choices: string[];
  signal: AbortSignal;
  scenarioRunId?: number;
  title?: string;
  /** Where the notification leads (“Approvals” by default). */
  url?: string;
  /** The text of the notification (the question by default). */
  body?: string;
  /** Called as soon as the question is asked, with its number. */
  onAsked?: (id: number) => void;
}): Promise<string | null> {
  const { lastInsertRowid } = db()
    .prepare('INSERT INTO questions (run_id, agent_id, question, choices, status, created_at, scenario_run_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(input.runId, input.agentId, input.question, input.choices.length ? JSON.stringify(input.choices) : null, 'en_attente', now(), input.scenarioRunId ?? null);
  const id = Number(lastInsertRowid);
  recordEvent(input.runId, 'question', t('Question #{id}: {question}', { id, question: input.question }), { questionId: id, choices: input.choices });
  const name = getAgent(input.agentId)?.def?.name ?? input.agentId;
  notify('validation', { title: input.title ?? t('{name} has a question for you', { name }), body: input.body ?? input.question, url: input.url ?? '#/approvals', tag: `question-${id}` });
  input.onAsked?.(id);

  return new Promise((resolve, reject) => {
    const finish = () => {
      waiting.delete(id);
      clearTimeout(timer);
      input.signal.removeEventListener('abort', onAbort);
    };
    const timer = setTimeout(() => {
      finish();
      setStatus(id, 'expiree');
      recordEvent(input.runId, 'question', t('Question #{id}: no answer in time', { id }), { questionId: id });
      resolve(null);
    }, timeoutMs);
    const onAbort = () => {
      finish();
      setStatus(id, 'annulee');
      reject(new Error(t('Run stopped while it was waiting for an answer.')));
    };
    input.signal.addEventListener('abort', onAbort, { once: true });
    waiting.set(id, (answer) => {
      finish();
      setStatus(id, 'repondue', answer);
      recordEvent(input.runId, 'question', t('Question #{id}: answer received', { id }), { questionId: id, answer });
      resolve(answer);
    });
  });
}

/** Your answer, passed on to the waiting run. Refused if nothing is waiting any more (finished, stopped, restart). */
export function answerQuestion(id: number, answer: string): Question {
  const give = waiting.get(id);
  const question = getQuestion(id);
  if (!question) throw Object.assign(new Error(t('Question #{id} not found', { id })), { statusCode: 404 });
  if (!give) {
    if (question.status === 'en_attente') setStatus(id, 'expiree');
    throw Object.assign(new Error(t('Nobody is waiting for this answer anymore: the run is over, or the server restarted.')), { statusCode: 409 });
  }
  give(answer);
  return getQuestion(id)!;
}

// With, for a question from an “Ask me” step, the name of the scenario and the result being judged.
const SELECT = `SELECT q.*, sr.name AS scenario_name, CASE WHEN q.scenario_run_id IS NOT NULL THEN r.result END AS context
  FROM questions q LEFT JOIN scenario_runs sr ON sr.id = q.scenario_run_id LEFT JOIN runs r ON r.id = q.run_id`;

export function getQuestion(id: number): Question | undefined {
  const row = db().prepare(`${SELECT} WHERE q.id = ?`).get(id) as Record<string, unknown> | undefined;
  return row ? fromRow(row) : undefined;
}

export function listQuestions(status?: Question['status']): Question[] {
  const rows = (
    status
      ? db().prepare(`${SELECT} WHERE q.status = ? ORDER BY q.id DESC LIMIT 100`).all(status)
      : db().prepare(`${SELECT} ORDER BY q.id DESC LIMIT 100`).all()
  ) as Array<Record<string, unknown>>;
  return rows.map(fromRow);
}

/** The questions asked by the “Ask me” steps of a scenario run. */
export function scenarioQuestions(scenarioRunId: number): Question[] {
  return (db().prepare(`${SELECT} WHERE q.scenario_run_id = ? ORDER BY q.id`).all(scenarioRunId) as Array<Record<string, unknown>>).map(fromRow);
}

export function countPendingQuestions(): number {
  return (db().prepare("SELECT count(*) AS n FROM questions WHERE status = 'en_attente'").get() as { n: number }).n;
}

/** At startup: the questions left pending have nothing waiting for them any more (the restart interrupted the run). */
export function expireOrphanQuestions(): void {
  db().prepare("UPDATE questions SET status = 'expiree', answered_at = ? WHERE status = 'en_attente'").run(now());
}
