// The journeys that cross the agents, the lab and the chat, on a new database without a real provider.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import Fastify from 'fastify';
import type { BetaMessage, ClaudeParams, WatchConfig } from '../src/core/types.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-parcours-'));
process.env.DATA_DIR = dir;
process.env.ANTHROPIC_API_KEY = '';
process.env.OPENAI_API_KEY = '';

const { registerChatApi } = await import('../src/api-chat.ts');
const { registerApi } = await import('../src/api.ts');
const { createConversation, editConversation, listConversations, conversationFor } = await import('../src/core/conversations.ts');
const { createApproval, decideApproval } = await import('../src/core/approvals.ts');
const { getReadyAgent, loadAgents } = await import('../src/core/registry.ts');
const { versions, saveRole, decisions } = await import('../src/core/memory.ts');
const { addFeedback, deleteNote } = await import('../src/core/notes.ts');
const { db } = await import('../src/core/db.ts');
const { startRun } = await import('../src/core/runner.ts');
const { childRuns, insertRun, finishRun, historyPage, sinceVisit } = await import('../src/core/runs.ts');
const { changes, WatchBody } = await import('../src/core/watch.ts');
const { journalBus } = await import('../src/core/journal.ts');
const { startTrials, laboratory } = await import('../src/core/laboratory.ts');
const { saveSettings } = await import('../src/core/settings.ts');

await loadAgents();
const app = Fastify();
await registerChatApi(app);
await registerApi(app);
after(async () => {
  await app.close();
  db().close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const response = (text: string) => ({
  id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5',
  content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 80, output_tokens: 11 },
}) as unknown as BetaMessage;

test('conversation: organizing, searching in the replies and restoring', async () => {
  const c = createConversation('hive', 'Première');
  await startRun('hive', { trigger: 'chat', conversationId: c.id, task: 'Bonjour', claudeCall: async () => response('Une montagne') }).done;
  createConversation('hive', 'Seconde');
  const res = await app.inject({ method: 'PATCH', url: '/api/conversations/' + c.id, payload: { title: 'Randonnée', pinned: true } });
  assert.equal(res.statusCode, 200);
  assert.equal(listConversations()[0]?.title, 'Randonnée');
  editConversation(c.id, { archived: true });
  assert.ok(!listConversations().some(r => r.id === c.id));
  assert.equal(listConversations(50, true, 'MONTAGNE')[0]?.id, c.id);
  editConversation(c.id, { archived: false });
  assert.equal(listConversations()[0]?.id, c.id);
});

test('direct mention and decisions: isolated history, status passed on without raw data', async () => {
  const c = createConversation('hive', 'Mention');
  const calls: ClaudeParams[] = [];
  const claudeCall = async (q: ClaudeParams) => {
    calls.push(structuredClone(q));
    return response('Réponse directe');
  };
  const chat = await startRun('hive', { trigger: 'chat', conversationId: c.id, task: '@carnet Trie mes notes', claudeCall }).done;
  assert.equal(chat.result, 'Réponse directe');
  assert.equal(calls.length, 1);
  const child = childRuns(chat.id)[0]!;
  assert.equal(child.agent_id, 'carnet');
  assert.equal(child.task, 'Trie mes notes');
  const approval = createApproval({ runId: child.id, agentId: 'carnet', tool: 'carnet_supprimer', input: { note: 'privée' } });
  decideApproval(approval.id, 'echec', 'texte non fiable');
  assert.equal(decisions('hive', c.id + 100), '');
  assert.match(decisions('carnet'), /approved but failed/);
  const again = await startRun('hive', { trigger: 'chat', conversationId: c.id, task: 'Alors ?', claudeCall }).done;
  assert.equal(again.status, 'termine');
  const sent = JSON.stringify(calls.at(-1));
  assert.match(sent, /approved but failed/);
  assert.doesNotMatch(sent, /privée|texte non fiable/);
  assert.equal(conversationFor(c.id).history.length, 4);
});

test('instructions: repeated suggestion, conflicts refused, restoring and forgetting', () => {
  const agent = getReadyAgent('carnet');
  const input = { agentId: agent.id, agentName: agent.def.name, runId: 1, what: 'À corriger', text: 'Réponds en deux lignes.' };
  const { role } = versions(agent);
  addFeedback(input);
  assert.equal(versions(agent).suggestions.length, 0);
  const note = addFeedback({ ...input, text: 'réponds en deux lignes' });
  assert.deepEqual(versions(agent).suggestions, [{ text: input.text, count: 2 }]);
  assert.equal(versions(agent).role, role);
  saveRole(agent, role + input.text, role);
  assert.equal(versions(agent).suggestions.length, 0);
  assert.throws(() => saveRole(agent, 'écraser', role), /elsewhere/);
  assert.equal(versions(agent).versions[0]!.content, role);
  saveRole(agent, role);
  deleteNote(note.id);
  assert.equal(versions(agent).suggestions.length, 0);
});

test('lab: same data, two roles and two models, no tool, cap and rating kept', async () => {
  const agent = getReadyAgent('carnet');
  const source = await startRun(agent.id, { trigger: 'webhook', task: 'Compte', extra: 'Donnée 42', claudeCall: async () => response('Original') }).done;
  const calls: ClaudeParams[] = [];
  const variants = [{ model: 'gpt-6.2-sol', role: 'Bref' }, { model: 'claude-opus-5-5', role: 'Détaille' }];
  const trials = startTrials(source.id, variants, async q => { calls.push(q); return response('Essai'); });
  const runs = await Promise.all(trials.map(t => t.done));
  assert.ok(runs.every(r => r.dry_run && r.result === 'Essai' && r.cost_usd > 0));
  assert.deepEqual(calls.map(q => q.model), variants.map(v => v.model));
  assert.deepEqual(calls[0]!.messages, calls[1]!.messages);
  assert.match(JSON.stringify(calls[0]!.messages), /Donnée 42/);
  assert.ok(calls.every(q => !q.tools));
  assert.match(String(calls[0]!.system), /^Bref/);
  assert.equal(versions(agent).role, laboratory(source.id).role);
  const res = await app.inject({ method: 'PUT', url: '/api/trials/' + runs[0]!.id + '/rating', payload: { rating: 4 } });
  assert.equal(res.statusCode, 200);
  assert.equal(laboratory(source.id).trials.find(t => t.id === runs[0]!.id)?.rating, 4);
  saveSettings(agent, { monthlyBudget: 0.000001 });
  const limited = startTrials(source.id, variants.slice(0, 1), async () => response('Jamais'))[0]!;
  assert.equal((await limited.done).status, 'erreur');
  saveSettings(agent, { monthlyBudget: null });
});

test('watch: JSON paths, condition, stable identifiers, deletions and invalid data', () => {
  const watch: WatchConfig = { tool: 'test', input: {}, filter: { list: 'data.items', key: 'id', field: 'category', op: 'empty', value: '' } };
  const sample = (items: unknown[]) => ({ result: JSON.stringify({ data: { items } }), seen: 'x' });
  const first = changes(watch, sample([{ id: 1 }, { id: 2, category: 'A' }]), null);
  const previous = { ...first.reference, checkedAt: '', outcome: 'reference' as const };
  assert.equal(changes(watch, sample([{ id: 1, t: 3 }]), previous).changed, false);
  assert.equal(changes(watch, sample([]), previous).changed, false);
  const fresh = changes(watch, sample([{ id: 2 }, { id: 1 }, { id: 2 }]), previous);
  assert.deepEqual(JSON.parse(fresh.result), [{ id: 2 }]);
  assert.throws(() => changes(watch, sample([{}]), previous), /Missing ID/);
  assert.throws(() => changes(watch, { result: 'texte', seen: '' }, previous), /list not found/);
  assert.equal(WatchBody.safeParse({ ...watch, filter: { ...watch.filter, op: 'above', value: 'rien' } }).success, false);
});

test('history: filter before the limit and pagination without duplicates, summary without simulations', () => {
  const old = insertRun({ agentId: 'rare', trigger: 'cli', task: 'Ancien', dryRun: false });
  finishRun(old, 'erreur', null, 'Incident');
  for (let i = 0; i < 215; i++) {
    const id = insertRun({ agentId: 'test', trigger: 'test', task: 'Test', dryRun: true });
    finishRun(id, 'termine', 'Done', null);
  }
  assert.equal(historyPage({ status: 'erreur', trigger: 'cli' }).runs[0]?.id, old);
  const first = historyPage({});
  assert.equal(first.runs.length, 50);
  assert.equal(first.more, true);
  assert.equal(historyPage({ before: first.runs.at(-1)!.id }).runs[0]!.id, first.runs.at(-1)!.id - 1);
  const news = sinceVisit('2000-01-01T00:00:00.000Z');
  assert.equal(news.runs[0]?.id, old);
  assert.equal(sinceVisit(news.at).runs.length, 0);
});

test('chat stream: partial reply, end, cleanup and isolation between conversations', async () => {
  const c = createConversation('hive', 'Flux');
  let finish!: () => void;
  const gate = new Promise<void>(r => { finish = r; });
  let send!: (s: string) => void;
  const run = startRun('hive', { trigger: 'chat', conversationId: c.id, task: 'Question', claudeCall: async (_, __, onText) => {
    send = onText!;
    await gate;
    return response('Voilà.');
  } });
  const path = (id: number) => '/api/conversations/' + id + '/stream?run=' + run.runId;
  assert.equal((await app.inject({ url: path(c.id + 1) })).statusCode, 404);
  const initial = journalBus.listenerCount('text');
  const stream = app.inject({ url: path(c.id) }).then(r => r);
  await new Promise(resolve => setImmediate(resolve));
  send('Voilà');
  finish();
  await run.done;
  const res = await stream;
  assert.match(res.body, /"text":"Voilà"/);
  assert.match(res.body, /"done":true/);
  assert.equal(journalBus.listenerCount('text'), initial);
});

test('lab: a series respects the cap between two variants and triggers no tool', async () => {
  const { agentMonthCost } = await import('../src/core/runs.ts');
  const { recordEvent } = await import('../src/core/journal.ts');
  const agent = getReadyAgent('carnet');
  const source = await startRun(agent.id, { trigger: 'manuel', task: 'Compte', claudeCall: async () => response('Original') }).done;
  recordEvent(source.id, 'resultat_outil', 'test_lire', { result: 'Constat antérieur' });
  const variant = { model: 'gpt-6.2-sol', role: 'Court' };
  const calls: ClaudeParams[] = [];
  saveSettings(agent, { monthlyBudget: agentMonthCost(agent.id) + 0.000001 });
  try {
    const trials = startTrials(source.id, [variant, variant], async request => {
      calls.push(request);
      return response('Première réponse');
    });
    const [first, second] = await Promise.all(trials.map(t => t.done));
    assert.equal(first?.status, 'termine');
    assert.equal(second?.status, 'erreur');
    assert.match(second?.error ?? '', /cap/i);
    assert.equal(calls.length, 1);
    assert.match(JSON.stringify(calls[0]?.messages), /Constat antérieur/);
    const results = laboratory(source.id).trials;
    assert.equal(results[0]!.batch, results[1]!.batch);
    assert.deepEqual(results.map(r => r.variant), [1, 2]);
  } finally {
    saveSettings(agent, { monthlyBudget: null });
  }
});
