// An agent that asks you a question during a run (demander tool), with a fake Claude and a fake push service: no
// network call.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-questions-'));

const { loadAgents } = await import('../src/core/registry.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { startRun, cancelRun } = await import('../src/core/runner.ts');
const { listEvents } = await import('../src/core/journal.ts');
const { saveDevice, setPushSender } = await import('../src/core/push.ts');
const { answerQuestion, expireOrphanQuestions, getQuestion, listQuestions, setQuestionTimeout } = await import('../src/core/questions.ts');

const message = (stop: BetaMessage['stop_reason'], content: unknown[]) =>
  ({
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason: stop,
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  }) as unknown as BetaMessage;

/** Claude asks first, then answers with what the tool sent back. */
function asking(input: { question: string; choix?: string[] }) {
  const requests: ClaudeParams[] = [];
  const call = async (params: ClaudeParams) => {
    requests.push(structuredClone(params));
    if (params.messages.length === 1) return message('tool_use', [{ type: 'tool_use', id: 'q1', name: 'demander', input }]);
    const last = params.messages.at(-1)!.content as Array<{ content: string }>;
    return message('end_turn', [{ type: 'text', text: `Reçu : ${last[0]!.content}` }]);
  };
  return { call, requests };
}

const pushed: Array<{ title: string; body: string; url: string }> = [];
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const pending = async () => {
  for (let i = 0; i < 50 && listQuestions('en_attente').length === 0; i++) await tick();
  return listQuestions('en_attente')[0]!;
};

before(async () => {
  await loadAgents();
  setAgentToolSettings('carnet', [{ key: 'pack:notifications:demander', access: 'lecture' }]);
  setPushSender(async (_subscription, payload) => {
    pushed.push(JSON.parse(payload));
  });
  saveDevice({ endpoint: 'https://push.example/telephone', keys: { p256dh: 'p', auth: 'a' }, label: 'Android', topics: ['validation'] });
});

test('the agent asks its question, waits, and resumes with your answer', async () => {
  const claude = asking({ question: 'CDI seulement, ou freelance aussi ?', choix: ['CDI', 'Les deux'] });
  const { runId, done } = startRun('carnet', { trigger: 'manuel', task: 'Cherche', claudeCall: claude.call });
  const question = await pending();
  assert.deepEqual([question.run_id, question.agent_id, question.question, question.choices], [runId, 'carnet', 'CDI seulement, ou freelance aussi ?', ['CDI', 'Les deux']]);
  await tick();
  assert.deepEqual(pushed.at(-1), { title: 'Notebook has a question for you', body: 'CDI seulement, ou freelance aussi ?', url: '#/approvals', tag: `question-${question.id}`, lang: 'en' });

  answerQuestion(question.id, 'Les deux');
  const run = await done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(run.result, 'Reçu : The user’s answer: Les deux');
  assert.deepEqual([getQuestion(question.id)!.status, getQuestion(question.id)!.answer], ['repondue', 'Les deux']);
  assert.deepEqual(
    listEvents(runId).filter((e) => e.type === 'question').map((e) => e.title),
    [`Question #${question.id}: CDI seulement, ou freelance aussi ?`, `Question #${question.id}: answer received`],
  );
  assert.throws(() => answerQuestion(question.id, 'Encore'), /Nobody is waiting for this answer anymore/);
});

test('without an answer in time, the agent goes on cautiously; stopped while waiting, the run stops', async () => {
  setQuestionTimeout(50);
  const late = await startRun('carnet', { trigger: 'manuel', task: 'Cherche', claudeCall: asking({ question: 'On y va ?' }).call }).done;
  assert.equal(late.status, 'termine');
  assert.match(late.result!, /No answer from the user in time: continue with the most cautious option/);
  assert.equal(listQuestions().find((q) => q.run_id === late.id)!.status, 'expiree');

  setQuestionTimeout(60_000);
  const { runId, done } = startRun('carnet', { trigger: 'manuel', task: 'Cherche', claudeCall: asking({ question: 'Et là ?' }).call });
  const question = await pending();
  cancelRun(runId);
  const stopped = await done;
  assert.equal(stopped.status, 'annule');
  assert.equal(getQuestion(question.id)!.status, 'annulee');
});

test('in the chat or for a task handed over, no waiting: the question goes in the answer', async () => {
  const claude = asking({ question: 'Tu préfères quoi ?' });
  const { createConversation } = await import('../src/core/conversations.ts');
  const conversation = createConversation('carnet', 'Salut');
  const run = await startRun('carnet', { trigger: 'chat', task: 'Salut', conversationId: conversation.id, claudeCall: claude.call }).done;
  assert.match(run.result!, /ask your question in your final answer/);
  assert.equal(listQuestions().filter((q) => q.run_id === run.id).length, 0);
});

test('at restart, a question left pending is closed, and a late answer is refused', async () => {
  const { runId } = startRun('carnet', { trigger: 'manuel', task: 'Cherche', claudeCall: asking({ question: 'Toujours là ?' }).call });
  const question = await pending();
  // What the server does at startup (the wait held in memory disappeared with the old process).
  expireOrphanQuestions();
  assert.equal(getQuestion(question.id)!.status, 'expiree');
  cancelRun(runId);
});
