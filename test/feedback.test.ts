// Your feedback on a run, and your reasons for rejecting in “Approvals”: added to the “Feedback for <agent>” note in
// the notebook, pinned and read by that agent alone, so it reads it again at every run. Fake Claude: nothing is billed.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-retours-'));
process.env.HIVE_VAULT_KEY = crypto.randomBytes(32).toString('base64');

const { createAgent, loadAgents } = await import('../src/core/registry.ts');
const { startRun } = await import('../src/core/runner.ts');
const { deleteNote, getNote, updateNote } = await import('../src/core/notes.ts');
const { createApproval, getApproval } = await import('../src/core/approvals.ts');
const { listEvents } = await import('../src/core/journal.ts');
const { registerApi } = await import('../src/api.ts');

const app = Fastify();
// Like src/app.ts: a failed validation answers 400.
app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) =>
  reply.status(error instanceof ZodError ? 400 : (error.statusCode ?? 500)).send({ error: error.message }),
);
await registerApi(app);
const call = async (url: string, payload: unknown) => {
  const response = await app.inject({ method: 'POST', url, payload: payload as Record<string, unknown> });
  return { status: response.statusCode, body: response.json() as Record<string, any> };
};

/**
 * Starts the agent with a fake Claude that answers right away; returns the run number and the system prompt received.
 */
async function launch(agentId: string): Promise<{ runId: number; system: string }> {
  const requests: ClaudeParams[] = [];
  const { runId, done } = startRun(agentId, {
    trigger: 'test',
    task: 'Do your usual work.',
    claudeCall: async (params: ClaudeParams) => {
      requests.push(structuredClone(params));
      return {
        id: 'msg',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [{ type: 'text', text: 'Fait.' }],
        stop_reason: 'end_turn',
        stop_details: null,
        usage: { input_tokens: 10, output_tokens: 5 },
      } as unknown as BetaMessage;
    },
  });
  const run = await done;
  assert.equal(run.status, 'termine', run.error ?? '');
  return { runId, system: JSON.stringify(requests[0]!.system) };
}

before(async () => {
  await loadAgents();
  // An agent of its own, so that its feedback does not mix with that of the other tests.
  await createAgent({ id: 'veille-test', name: 'Veille de test', description: 'Veille.', harness: 'modele', instructions: 'Tu fais une veille.' });
});

test('feedback creates the note “Feedback for Notebook”, pinned and read by Notebook alone, which reads it again at the next run', async () => {
  const { runId } = await launch('carnet');
  const { status, body: note } = await call(`/api/runs/${runId}/feedback`, { opinion: 'a_corriger', text: '  Réponds en trois lignes au plus.  ' });
  assert.equal(status, 200, JSON.stringify(note));
  assert.equal(note.title, 'Feedback for Notebook');
  assert.equal(note.pinned, true);
  assert.equal(note.scope, 'agents');
  assert.deepEqual(note.agents, ['carnet']);
  assert.equal(note.author, 'moi');
  assert.match(note.content, new RegExp(`run ${runId} · To fix: Réponds en trois lignes au plus\\.$`));

  // The standard harness reads it again…
  assert.match((await launch('carnet')).system, /Réponds en trois lignes au plus\./);
  // … but Ava (chat harness) does not see it: it is not meant for her.
  const hive = await launch('hive');
  assert.doesNotMatch(hive.system, /trois lignes/);

  // The chat harness reads its own again.
  assert.equal((await call(`/api/runs/${hive.runId}/feedback`, { opinion: 'bien', text: 'Parfait, garde ce ton.' })).status, 200);
  assert.match((await launch('hive')).system, /run \d+ · Good: Parfait, garde ce ton\./);
  assert.doesNotMatch((await launch('carnet')).system, /garde ce ton/);
});

test('later feedback is added to the same note, even renamed; once it is deleted, the next one creates a new note', async () => {
  const { runId } = await launch('courrier');
  const first = (await call(`/api/runs/${runId}/feedback`, { opinion: 'a_corriger', text: 'Signe « Camille ».' })).body;
  const second = (await call(`/api/runs/${runId}/feedback`, { opinion: 'bien', text: 'Ton\ntrès\n\njuste.' })).body;
  assert.equal(second.id, first.id);
  // One line per piece of feedback, the most recent last; a text on several lines fits on its own line.
  assert.match(second.content, /· To fix: Signe « Camille »\.\n- .*· Good: Ton très juste\.$/);

  // Renamed and rewritten by you in the notebook: the next feedback still gets there, without touching what you wrote.
  updateNote(first.id, { title: 'Ce que Courrier doit savoir', content: 'Signe toujours « Camille ».' });
  const third = (await call(`/api/runs/${runId}/feedback`, { opinion: 'a_corriger', text: 'Pas de formule trop longue.' })).body;
  assert.equal(third.id, first.id);
  assert.equal(third.title, 'Ce que Courrier doit savoir');
  assert.match(third.content, /^Signe toujours « Camille »\.\n- .*· To fix: Pas de formule trop longue\.$/);

  deleteNote(first.id);
  const fresh = (await call(`/api/runs/${runId}/feedback`, { opinion: 'bien', text: 'Bien.' })).body;
  assert.notEqual(fresh.id, first.id);
  assert.equal(fresh.title, 'Feedback for Mail');
  assert.equal(getNote(first.id), undefined);
});

test('feedback refused: empty or too long text, unknown opinion, unknown run', async () => {
  const { runId } = await launch('carnet');
  assert.equal((await call(`/api/runs/${runId}/feedback`, { opinion: 'bien', text: '   ' })).status, 400);
  assert.equal((await call(`/api/runs/${runId}/feedback`, { opinion: 'bien', text: 'x'.repeat(1001) })).status, 400);
  assert.equal((await call(`/api/runs/${runId}/feedback`, { opinion: 'super', text: 'Bien.' })).status, 400);
  assert.equal((await call('/api/runs/99999/feedback', { opinion: 'bien', text: 'Bien.' })).status, 404);
});

test('rejecting a request and saying why: the reason is added to the agent’s feedback note, and the agent reads it again', async () => {
  const { runId } = await launch('veille-test');
  const request = createApproval({ runId, agentId: 'veille-test', tool: 'mail_envoyer', input: { a: ['x@exemple.fr'] }, summary: 'Envoyer un mail' });
  assert.equal((await call(`/api/approvals/${request.id}/reject`, { reason: '  Pas de CDD,\nseulement des CDI.  ' })).status, 200);
  assert.equal(getApproval(request.id)?.status, 'refusee');

  // The note of the agent that made the request, one line with the tool and your reason (not the summary, written by
  // the agent).
  const { system } = await launch('veille-test');
  assert.match(system, new RegExp(`Feedback for Veille de test`));
  assert.match(system, new RegExp(`run ${runId} · Rejected \\(mail_envoyer\\): Pas de CDD, seulement des CDI\\.`));
  assert.doesNotMatch(system, /Envoyer un mail/);
  // The reason is also in the log of the run that made the request.
  assert.ok(listEvents(runId).some((e) => e.title === `Request #${request.id} rejected: Pas de CDD, seulement des CDI.`));

  // Without an original run: the line does without it.
  const alone = createApproval({ runId: null, agentId: 'veille-test', tool: 'carnet_supprimer', input: {} });
  assert.equal((await call(`/api/approvals/${alone.id}/reject`, { reason: 'Garde cette note.' })).status, 200);
  assert.match((await launch('veille-test')).system, /- \d{4}-\d{2}-\d{2} · Rejected \(carnet_supprimer\): Garde cette note\./);
});

test('rejecting without a reason does not touch the notebook; a reason that is too long is refused and the request keeps waiting', async () => {
  const { runId } = await launch('carnet');
  const before = (await launch('carnet')).system;
  const without = createApproval({ runId, agentId: 'carnet', tool: 'carnet_supprimer', input: {} });
  assert.equal((await call(`/api/approvals/${without.id}/reject`, undefined)).status, 200);
  const empty = createApproval({ runId, agentId: 'carnet', tool: 'carnet_supprimer', input: {} });
  assert.equal((await call(`/api/approvals/${empty.id}/reject`, { reason: '   ' })).status, 200);
  assert.equal(getApproval(empty.id)?.status, 'refusee');
  const after = (await launch('carnet')).system;
  assert.equal(after.split('</carnet>')[0], before.split('</carnet>')[0]);
  assert.match(after, new RegExp(`Request #${empty.id} .*rejected`));

  const long = createApproval({ runId, agentId: 'carnet', tool: 'carnet_supprimer', input: {} });
  assert.equal((await call(`/api/approvals/${long.id}/reject`, { reason: 'x'.repeat(1001) })).status, 400);
  assert.equal(getApproval(long.id)?.status, 'en_attente');
});
