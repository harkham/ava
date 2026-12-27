// Tests the Web pack and the main chat (“hive” agent) with a fake Claude: no API call.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-chat-'));

const { loadAgents } = await import('../src/core/registry.ts');
const { startRun } = await import('../src/core/runner.ts');
const { listEvents } = await import('../src/core/journal.ts');
const { createConversation, conversationFor } = await import('../src/core/conversations.ts');
const { childRuns, conversationRuns } = await import('../src/core/runs.ts');
const { toToolDefinition } = await import('../src/core/tools.ts');
const { costUsd } = await import('../src/core/cost.ts');
const { webFetch, webSearch } = await import('../src/tools/web.ts');
const { attachmentsOf, checkFiles, deleteConversationFiles, kindOf, uploadFiles } = await import('../src/core/attachments.ts');
const { API_KEY_SECRET } = await import('../src/core/anthropic.ts');
const { setSecret } = await import('../src/core/vault.ts');

type Block = Record<string, unknown>;
function reply(stop_reason: BetaMessage['stop_reason'], content: Block[], usage: Record<string, unknown> = {}): BetaMessage {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason,
    stop_details: null,
    usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...usage },
  } as unknown as BetaMessage;
}

/** A fake Claude shared by the chat agent and the agents it hands tasks over to (the calls are in order). */
function fakeClaude(script: BetaMessage[]) {
  const requests: ClaudeParams[] = [];
  return {
    requests,
    call: async (params: ClaudeParams) => {
      requests.push(structuredClone(params));
      const next = script.shift();
      if (!next) throw new Error('Le faux Claude n’a plus de réponse prévue');
      return next;
    },
  };
}

/**
 * An API response as it arrives when streamed (this is how the chat reads its answers): SSE events, block by block.
 * With a pause, each text arrives in two pieces, and the second waits for the promise.
 */
function sseOf(message: Record<string, any>, pause?: Promise<void>): Response {
  const events: Array<Record<string, unknown> | 'pause'> = [
    { type: 'message_start', message: { ...message, content: [], stop_reason: null, stop_sequence: null } },
  ];
  (message.content as Block[]).forEach((block, index) => {
    if (block.type === 'text') {
      const text = String(block.text);
      const cut = pause ? text.indexOf(' ', text.length / 2) : text.length;
      events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: text.slice(0, cut) } });
      if (pause) events.push('pause', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: text.slice(cut) } });
    } else {
      events.push({ type: 'content_block_start', index, content_block: { ...block, input: {} } });
      events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
    }
    events.push({ type: 'content_block_stop', index });
  });
  events.push(
    { type: 'message_delta', delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: message.usage.output_tokens } },
    { type: 'message_stop' },
  );
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const event of events) {
        if (event === 'pause') await pause;
        else controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'request-id': 'req_flux' } });
}

before(async () => {
  await loadAgents();
});

test('web: defined according to the model, run by the API (not by Ava), searches counted in the cost', async () => {
  assert.deepEqual(toToolDefinition(webSearch, 'claude-opus-5-5'), {
    type: 'web_search_20260209',
    name: 'web_search',
    max_uses: 5,
    allowed_callers: ['direct'],
  });
  assert.equal((toToolDefinition(webSearch, 'claude-haiku-5-5') as { type: string }).type, 'web_search_20250305');
  assert.equal((toToolDefinition(webFetch, 'claude-haiku-5-5') as { type: string }).type, 'web_fetch_20250910');
  assert.equal(costUsd('claude-opus-5-5', { input_tokens: 0, output_tokens: 0, server_tool_use: { web_search_requests: 3 } }), 0.03);

  // A response that contains a search made by the API and a text that cites it.
  const fake = fakeClaude([
    reply(
      'end_turn',
      [
        { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'météo Angers' } },
        {
          type: 'web_search_tool_result',
          tool_use_id: 'srvtoolu_1',
          content: [{ type: 'web_search_result', title: 'Météo Angers', url: 'https://meteo.example/angers', encrypted_content: 'x' }],
        },
        {
          type: 'text',
          text: 'Il fera beau demain.',
          citations: [{ type: 'web_search_result_location', url: 'https://meteo.example/angers', title: 'Météo Angers', cited_text: '…' }],
        },
      ],
      { server_tool_use: { web_search_requests: 1 } },
    ),
  ]);
  const { runId, done } = startRun('hive', { trigger: 'test', task: 'Quel temps demain ?', claudeCall: fake.call });
  const run = await done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(run.result, 'Il fera beau demain.\n\nSources:\n- [Météo Angers](https://meteo.example/angers)');
  // The chat declares the web and the other agents; the search is not run by Ava.
  const types = (fake.requests[0]!.tools ?? []).map((t) => ('type' in t && t.type ? t.type : t.name));
  assert.ok(types.includes('web_search_20260209') && types.includes('agent_carnet'), types.join(', '));
  assert.ok(!types.includes('agent_hive'));
  assert.equal(listEvents(runId).filter((e) => e.type === 'appel_outil').length, 0);
  assert.ok(Math.abs(run.cost_usd - (0.01 + (100 * 4 + 20 * 20) / 1_000_000)) < 1e-9);
});

test('the chat keeps the conversation and hands a task over to another agent', async () => {
  const conversation = createConversation('hive', 'Où est-ce que j’habite ?');
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 'tu_1', name: 'agent_carnet', input: { tache: 'Où habite l’utilisateur ?' } }]),
    reply('end_turn', [{ type: 'text', text: 'À Nantes.' }]), // the notebook agent
    reply('end_turn', [{ type: 'text', text: 'Tu habites à Nantes, d’après Carnet.' }]),
  ]);
  const { runId, done } = startRun('hive', { trigger: 'chat', task: 'Où est-ce que j’habite ?', conversationId: conversation.id, claudeCall: fake.call });
  const run = await done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(run.result, 'Tu habites à Nantes, d’après Carnet.');
  assert.equal(run.conversation_id, conversation.id);
  // In the chat, a failure is told in the answer: no tache_non_faite tool. The task handed over does have it.
  const names = (i: number) => (fake.requests[i]!.tools ?? []).map((t) => (t as { name: string }).name);
  assert.ok(!names(0).includes('tache_non_faite'));
  assert.ok(names(1).includes('tache_non_faite'));

  // The task handed over: a run of the notebook agent, started by another agent, attached to the chat message.
  const [child] = childRuns(runId);
  assert.deepEqual([child?.agent_id, child?.trigger, child?.task, child?.status], ['carnet', 'agent', 'Où habite l’utilisateur ?', 'termine']);
  assert.equal(fake.requests[1]!.messages[0]!.content, 'Où habite l’utilisateur ?');
  const toolResult = fake.requests[2]!.messages[2]!.content as Array<{ content: string }>;
  assert.equal(toolResult[0]!.content, 'À Nantes.');
  assert.ok(listEvents(runId).some((e) => e.type === 'sous_execution' && (e.data as { runId: number }).runId === child!.id));

  // The whole conversation is kept (question, tool call, result, answer) and comes back with the next message.
  assert.equal(conversationFor(conversation.id).history.length, 4);
  const next = fakeClaude([reply('end_turn', [{ type: 'text', text: 'Avec plaisir.' }])]);
  await startRun('hive', { trigger: 'chat', task: 'Merci !', conversationId: conversation.id, claudeCall: next.call }).done;
  const sent = next.requests[0]!.messages;
  assert.equal(sent.length, 5);
  assert.equal(sent[0]!.content, 'Où est-ce que j’habite ?');
  assert.equal(sent[4]!.content, 'Merci !');
  // The system prompt and the tools may have changed since the previous message (date, notebook, agents): the API must
  // discard the thinking that is no longer valid instead of refusing the request.
  assert.deepEqual(next.requests[0]!.thinking, { type: 'adaptive', display: 'summarized', block_binding: { prefix_mismatch_behavior: 'drop_block' } });
  assert.ok(next.requests[0]!.betas?.includes('thinking-binding-controls-2026-08-01'));
  assert.equal(conversationRuns(conversation.id).length, 2);
  assert.equal(conversationFor(conversation.id).history.length, 6);
});

test('a task handed over and declared not done: the agent that handed it over receives the error with the report', async () => {
  const conversation = createConversation('hive', 'Où est-ce que j’habite ?');
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 'tu_1', name: 'agent_carnet', input: { tache: 'Où habite l’utilisateur ?' } }]),
    reply('tool_use', [{ type: 'tool_use', id: 'tu_2', name: 'tache_non_faite', input: { raison: 'Aucune note sur son adresse.' } }]), // the notebook agent
    reply('end_turn', [{ type: 'text', text: 'Je n’ai trouvé aucune note qui parle de son adresse.' }]),
    reply('end_turn', [{ type: 'text', text: 'Carnet ne sait pas où tu habites.' }]),
  ]);
  const { runId, done } = startRun('hive', { trigger: 'chat', task: 'Où est-ce que j’habite ?', conversationId: conversation.id, claudeCall: fake.call });
  assert.equal((await done).status, 'termine');
  const [child] = childRuns(runId);
  assert.deepEqual([child?.status, child?.error], ['erreur', 'Task not done: Aucune note sur son adresse.']);
  const toolResult = fake.requests[3]!.messages[2]!.content as Array<{ content: string; is_error?: boolean }>;
  assert.equal(toolResult[0]!.is_error, true);
  assert.match(toolResult[0]!.content, /Aucune note sur son adresse\.[\s\S]*Its report:\nJe n’ai trouvé aucune note/);
});

test('in a simulation, the task handed over is also a simulation; an answer that fails does not touch the history', async () => {
  const conversation = createConversation('hive', 'Range le carnet');
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 'tu_1', name: 'agent_carnet', input: { tache: 'Range le carnet' } }]),
    reply('end_turn', [{ type: 'text', text: 'Rien à ranger.' }]),
    reply('end_turn', [{ type: 'text', text: 'Carnet dit qu’il n’y a rien à ranger.' }]),
  ]);
  const { runId, done } = startRun('hive', { trigger: 'chat', task: 'Range le carnet', conversationId: conversation.id, dryRun: true, claudeCall: fake.call });
  assert.equal((await done).status, 'termine');
  assert.equal(childRuns(runId)[0]?.dry_run, 1);
  const saved = conversationFor(conversation.id).history.length;

  const failing = await startRun('hive', {
    trigger: 'chat',
    task: 'Et maintenant ?',
    conversationId: conversation.id,
    claudeCall: async () => {
      throw new Error('boum');
    },
  }).done;
  assert.equal(failing.status, 'erreur');
  assert.equal(conversationFor(conversation.id).history.length, saved);
});

test('attachments: supported types, and refusal before anything is sent', () => {
  assert.deepEqual(kindOf('photo.jpg', 'image/jpeg'), { kind: 'image', mediaType: 'image/jpeg' });
  assert.deepEqual(kindOf('Facture.PDF', ''), { kind: 'document', mediaType: 'application/pdf' });
  // A document block accepts only PDF or text/plain: a .csv or a .md is sent as text/plain.
  assert.deepEqual(kindOf('prix.csv', 'text/csv'), { kind: 'document', mediaType: 'text/plain' });
  assert.deepEqual(kindOf('notes.md', ''), { kind: 'document', mediaType: 'text/plain' });
  assert.equal(kindOf('rapport.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), null);
  assert.equal(kindOf('photo.heic', 'image/heic'), null);

  const file = (name: string, size = 10) => ({ name, type: '', data: Buffer.alloc(size, 1) });
  const refused = (pattern: RegExp) => (error: Error & { statusCode?: number }) => error.statusCode === 400 && pattern.test(error.message);
  assert.throws(() => checkFiles([file('rapport.docx')]), refused(/unsupported type/));
  assert.throws(() => checkFiles([file('vide.txt', 0)]), refused(/empty/));
  assert.throws(() => checkFiles(Array.from({ length: 11 }, (_, i) => file(`${i}.txt`))), refused(/10 files/));
  assert.throws(() => checkFiles([file('gros.pdf', 21 * 1024 * 1024)]), refused(/too large/));
  checkFiles([file('photo.png'), file('notes.txt')]);
});

test('the chat attaches files to the message by their file_id, and they stay in the history', async () => {
  const conversation = createConversation('hive', 'Que dit ce billet ?');
  const files = [
    { fileId: 'file_img', name: 'photo.png', mediaType: 'image/png', kind: 'image' as const, size: 1200 },
    { fileId: 'file_pdf', name: 'billet.pdf', mediaType: 'application/pdf', kind: 'document' as const, size: 50_000 },
  ];
  const fake = fakeClaude([reply('end_turn', [{ type: 'text', text: 'Un billet Paris–Lyon.' }])]);
  const { runId, done } = startRun('hive', {
    trigger: 'chat',
    task: 'Que dit ce billet ?',
    conversationId: conversation.id,
    attachments: files,
    claudeCall: fake.call,
  });
  assert.equal((await done).status, 'termine');
  // The files first, then the text.
  assert.deepEqual(fake.requests[0]!.messages.at(-1)!.content, [
    { type: 'image', source: { type: 'file', file_id: 'file_img' } },
    { type: 'document', source: { type: 'file', file_id: 'file_pdf' }, title: 'billet.pdf' },
    { type: 'text', text: 'Que dit ce billet ?' },
  ]);
  assert.deepEqual(attachmentsOf(runId), files);
  const start = listEvents(runId).find((e) => e.type === 'debut')!;
  assert.deepEqual((start.data as { attachments: string[] }).attachments, ['photo.png', 'billet.pdf']);

  // Next message, without a file: its text alone, and the files still in the history sent again.
  const next = fakeClaude([reply('end_turn', [{ type: 'text', text: 'Le 12 décembre.' }])]);
  const second = startRun('hive', { trigger: 'chat', task: 'Pour quelle date ?', conversationId: conversation.id, claudeCall: next.call });
  await second.done;
  const sent = next.requests[0]!.messages;
  assert.equal((sent[0]!.content as unknown[]).length, 3);
  assert.equal(sent.at(-1)!.content, 'Pour quelle date ?');
  assert.deepEqual(attachmentsOf(second.runId), []);
});

test('simulated Files API: .csv sent as text/plain, nothing stays if an upload fails, files deleted with the conversation', async () => {
  setSecret(API_KEY_SECRET, 'sk-ant-test-fichiers');
  const calls: Array<{ method: string; path: string; name?: string; type?: string }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? 'GET';
    if (method === 'POST' && url.pathname === '/v1/files') {
      const file = (init!.body as FormData).get('file') as File;
      calls.push({ method, path: url.pathname, name: file.name, type: file.type });
      if (file.name === 'casse.pdf') {
        return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'fichier refusé' } }, { status: 400 });
      }
      const id = `file_${calls.filter((c) => c.method === 'POST').length}`;
      return Response.json({ id, type: 'file', filename: file.name, mime_type: file.type, size_bytes: file.size, created_at: '2026-12-01T00:00:00Z', downloadable: false });
    }
    if (method === 'DELETE' && url.pathname.startsWith('/v1/files/')) {
      calls.push({ method, path: url.pathname });
      return Response.json({ id: url.pathname.split('/').pop(), type: 'file_deleted' });
    }
    throw new Error(`Appel inattendu : ${method} ${url}`);
  }) as typeof fetch;
  try {
    const uploaded = await uploadFiles([
      { name: 'prix.csv', type: 'text/csv', data: Buffer.from('date;prix\n2026-12-12;39\n') },
      { name: 'photo.png', type: 'image/png', data: Buffer.from([137, 80, 78, 71]) },
    ]);
    assert.deepEqual(
      calls.map((c) => [c.name, c.type]),
      [
        ['prix.csv', 'text/plain'],
        ['photo.png', 'image/png'],
      ],
    );
    assert.deepEqual(
      uploaded.map((a) => [a.fileId, a.kind, a.mediaType]),
      [
        ['file_1', 'document', 'text/plain'],
        ['file_2', 'image', 'image/png'],
      ],
    );

    // The second upload fails: the first one is deleted, the error is passed up.
    calls.length = 0;
    await assert.rejects(uploadFiles([
      { name: 'ok.txt', type: 'text/plain', data: Buffer.from('ok') },
      { name: 'casse.pdf', type: 'application/pdf', data: Buffer.from('%PDF') },
    ]));
    assert.deepEqual(calls.map((c) => c.method), ['POST', 'POST', 'DELETE']);
    assert.equal(calls[2]!.path, '/v1/files/file_1');

    // Deleting the conversation deletes its files at Anthropic, including those of a message that failed.
    calls.length = 0;
    const conversation = createConversation('hive', 'Regarde ça');
    const failing = startRun('hive', {
      trigger: 'chat',
      task: 'Regarde ça',
      conversationId: conversation.id,
      attachments: uploaded,
      claudeCall: async () => {
        throw new Error('boum');
      },
    });
    assert.equal((await failing.done).status, 'erreur');
    await deleteConversationFiles(conversation.id);
    assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`).sort(), ['DELETE /v1/files/file_1', 'DELETE /v1/files/file_2']);
    assert.deepEqual(attachmentsOf(failing.runId), []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('chat routes: file refused or conversation busy, nothing is sent; a 2 MB PDF goes through and is displayed', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerChatApi } = await import('../src/api-chat.ts');
  const { getRun } = await import('../src/core/runs.ts');
  const app = Fastify();
  await registerChatApi(app);
  setSecret(API_KEY_SECRET, 'sk-ant-test-routes'); // another key: a new client, which uses the simulated fetch below
  const uploads: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (init?.method === 'POST' && url.pathname === '/v1/files') {
      const file = (init.body as FormData).get('file') as File;
      uploads.push(file.name);
      return Response.json({ id: `file_r${uploads.length}`, type: 'file', filename: file.name, mime_type: file.type, size_bytes: file.size, created_at: '2026-12-01T00:00:00Z', downloadable: false });
    }
    if (url.pathname.startsWith('/v1/files/')) return Response.json({ id: url.pathname.split('/').pop(), type: 'file_deleted' });
    // No real Claude here: the answer ends with an error, which is enough for this test.
    if (url.pathname === '/v1/messages') {
      return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'pas de vrai Claude ici' } }, { status: 400 });
    }
    throw new Error(`Appel inattendu : ${url}`);
  }) as typeof fetch;
  const b64 = (text: string) => Buffer.from(text).toString('base64');
  try {
    let res = await app.inject({ method: 'POST', url: '/api/conversations', payload: { message: 'Lis ça', files: [{ name: 'rapport.docx', type: '', data: b64('x') }] } });
    assert.equal(res.statusCode, 400);
    assert.match(res.json().message, /unsupported type/); // without the server's error handler: message, not error
    assert.equal(uploads.length, 0);

    // An answer in progress: 409 before sending anything.
    const conversation = createConversation('hive', 'Une longue question');
    let release!: () => void;
    const busy = startRun('hive', {
      trigger: 'chat',
      task: 'Une longue question',
      conversationId: conversation.id,
      claudeCall: () => new Promise((_, reject) => (release = () => reject(new Error('fini')))),
    });
    res = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/messages`,
      payload: { message: 'Et ça ?', files: [{ name: 'a.txt', type: 'text/plain', data: b64('a') }] },
    });
    assert.equal(res.statusCode, 409);
    assert.equal(uploads.length, 0);
    release();
    await busy.done;

    // 2 MB: above Fastify's default limit (1 MB), below that of the chat routes.
    const size = 2 * 1024 * 1024;
    res = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/messages`,
      payload: { message: 'Lis ce PDF', files: [{ name: 'gros.pdf', type: 'application/pdf', data: Buffer.alloc(size, 1).toString('base64') }] },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(uploads, ['gros.pdf']);
    const { runId } = res.json() as { runId: number };
    while (getRun(runId)!.status === 'en_cours') await new Promise((resolve) => setTimeout(resolve, 20));
    res = await app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` });
    assert.deepEqual(res.json().messages.at(-1).attachments, [{ name: 'gros.pdf', kind: 'document', size }]);
  } finally {
    globalThis.fetch = realFetch;
    await app.close();
  }
});

test('“Discuss”: the report is attached as long as the conversation has no history, even after a first failure', async () => {
  // A report: a run of the notebook agent that finished with a result.
  const report = await startRun('carnet', {
    trigger: 'test',
    task: 'Fais le point sur le carnet',
    claudeCall: fakeClaude([reply('end_turn', [{ type: 'text', text: 'Trois notes, dont une en double.' }])]).call,
  }).done;
  assert.equal(report.status, 'termine');
  const conversation = createConversation('hive', 'Laquelle est en double ?', { runId: report.id });
  assert.equal(conversationFor(conversation.id).about?.report, 'Trois notes, dont une en double.');

  // The first message fails: nothing is kept, the report will be attached again.
  const failing = await startRun('hive', {
    trigger: 'chat',
    task: 'Laquelle est en double ?',
    conversationId: conversation.id,
    claudeCall: async () => {
      throw new Error('boum');
    },
  }).done;
  assert.equal(failing.status, 'erreur');

  const fake = fakeClaude([reply('end_turn', [{ type: 'text', text: 'La note « Ville ».' }]), reply('end_turn', [{ type: 'text', text: 'Oui.' }])]);
  const ask = (task: string) => startRun('hive', { trigger: 'chat', task, conversationId: conversation.id, claudeCall: fake.call }).done;
  assert.equal((await ask('Laquelle est en double ?')).status, 'termine');
  const first = fake.requests[0]!.messages[0]!.content as Array<Record<string, any>>;
  assert.equal(first[0]!.type, 'document');
  assert.deepEqual(first[0]!.source, { type: 'text', media_type: 'text/plain', data: 'Trois notes, dont une en double.' });
  assert.equal(first[0]!.title, `Report from Notebook (run #${report.id})`);
  assert.match(first[0]!.context, /Fais le point sur le carnet/);
  assert.deepEqual(first.at(-1), { type: 'text', text: 'Laquelle est en double ?' });

  // Next message: the report is in the history, it is not attached a second time.
  assert.equal((await ask('Tu es sûr ?')).status, 'termine');
  const second = fake.requests[1]!.messages;
  assert.equal((second[0]!.content as Array<Record<string, any>>)[0]!.type, 'document');
  assert.equal(second.at(-1)!.content, 'Tu es sûr ?');
});

test('“Discuss” route: a run that is unknown or has no report is refused, nothing is created', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerChatApi } = await import('../src/api-chat.ts');
  const { listConversations } = await import('../src/core/conversations.ts');
  const app = Fastify();
  await registerChatApi(app);
  const failed = await startRun('carnet', {
    trigger: 'test',
    task: 'x',
    claudeCall: async () => {
      throw new Error('boum');
    },
  }).done;
  const before = listConversations().length;
  let res = await app.inject({ method: 'POST', url: '/api/conversations', payload: { message: 'Et alors ?', aboutRunId: 999_999 } });
  assert.equal(res.statusCode, 404);
  res = await app.inject({ method: 'POST', url: '/api/conversations', payload: { message: 'Et alors ?', aboutRunId: failed.id } });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().message, /has no report/);
  assert.equal(listConversations().length, before);
});

test('voice conversation: the message kept is still what was said, the request carries the spoken answer instruction and a low effort', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerChatApi, VOICE_NOTE } = await import('../src/api-chat.ts');
  const { getRun } = await import('../src/core/runs.ts');
  const app = Fastify();
  await registerChatApi(app);
  setSecret(API_KEY_SECRET, 'sk-ant-test-voix'); // another key: a new client, which uses the simulated fetch below
  const sent: Array<{ messages: Array<{ content: unknown }>; output_config: { effort: string } }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === '/v1/messages') {
      sent.push(JSON.parse(String(init?.body)));
      return sseOf({
        id: 'msg_voix',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [{ type: 'text', text: 'Il fait beau.' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 5, output_tokens: 3 },
      });
    }
    throw new Error(`Appel inattendu : ${url}`);
  }) as typeof fetch;
  try {
    const res = await app.inject({ method: 'POST', url: '/api/conversations', payload: { message: 'Quel temps fait-il ?', voice: true } });
    assert.equal(res.statusCode, 200);
    const { id, runId } = res.json() as { id: number; runId: number };
    for (let i = 0; i < 50 && getRun(runId)!.status === 'en_cours'; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(getRun(runId)!.status, 'termine');
    assert.equal(getRun(runId)!.task, 'Quel temps fait-il ?');
    assert.equal(sent[0]!.messages.at(-1)!.content, `Quel temps fait-il ?\n\n${VOICE_NOTE}`);
    assert.equal(sent[0]!.output_config.effort, 'low');

    // A message typed afterwards, in the same conversation: without the instruction, with the effort set for the agent.
    const next = await app.inject({ method: 'POST', url: `/api/conversations/${id}/messages`, payload: { message: 'Et demain ?' } });
    const nextRun = (next.json() as { runId: number }).runId;
    for (let i = 0; i < 50 && getRun(nextRun)!.status === 'en_cours'; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(sent[1]!.messages.at(-1)!.content, 'Et demain ?');
    assert.equal(sent[1]!.output_config.effort, 'medium');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Ava\'s personality: the written one in the system prompt, the spoken one with the voice instruction, kept by Settings', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerChatApi, VOICE_NOTE } = await import('../src/api-chat.ts');
  const { getRun } = await import('../src/core/runs.ts');
  const app = Fastify();
  await registerChatApi(app);
  setSecret(API_KEY_SECRET, 'sk-ant-test-personnalite');
  const sent: Array<{ system: Array<{ text: string }>; messages: Array<{ content: unknown }> }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname !== '/v1/messages') throw new Error(`Appel inattendu : ${url}`);
    sent.push(JSON.parse(String(init?.body)));
    return sseOf({
      id: 'msg_personnalite',
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5-5',
      content: [{ type: 'text', text: 'D’accord.' }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 5, output_tokens: 3 },
    });
  }) as typeof fetch;
  const ask = async (message: string, voice: boolean) => {
    const res = await app.inject({ method: 'POST', url: '/api/conversations', payload: { message, voice } });
    const { runId } = res.json() as { runId: number };
    for (let i = 0; i < 50 && getRun(runId)!.status === 'en_cours'; i++) await new Promise((r) => setTimeout(r, 20));
    return sent.at(-1)!;
  };
  try {
    // Nothing set: no section in the prompt, nothing added to the instruction.
    assert.deepEqual((await app.inject({ method: 'GET', url: '/api/chat/personality' })).json(), { ecrit: '', oral: '' });
    let request = await ask('Bonjour', true);
    assert.doesNotMatch(request.system[0]!.text, /Your personality/);
    assert.equal(request.messages.at(-1)!.content, `Bonjour\n\n${VOICE_NOTE}`);

    const saved = await app.inject({
      method: 'PUT',
      url: '/api/chat/personality',
      payload: { ecrit: '  Pince-sans-rire, jamais au détriment de la réponse.  ', oral: 'Comme un majordome, en une phrase.' },
    });
    assert.deepEqual(saved.json(), { ecrit: 'Pince-sans-rire, jamais au détriment de la réponse.', oral: 'Comme un majordome, en une phrase.' });

    request = await ask('Quel jour sommes-nous ?', false);
    assert.match(request.system[0]!.text, /## Your personality in writing\nPince-sans-rire, jamais au détriment de la réponse\.\n\(.*In a voice conversation, follow the note attached to the message instead\.\)/);
    assert.equal(request.messages.at(-1)!.content, 'Quel jour sommes-nous ?');

    request = await ask('Et demain ?', true);
    assert.equal(
      request.messages.at(-1)!.content,
      `Et demain ?\n\n${VOICE_NOTE}\n(Your spoken personality, which takes precedence over these instructions if it contradicts them: Comme un majordome, en une phrase.)`,
    );

    // Too long: refused, nothing changes.
    const refused = await app.inject({ method: 'PUT', url: '/api/chat/personality', payload: { ecrit: 'x'.repeat(2001) } });
    assert.notEqual(refused.statusCode, 200);
    assert.equal(((await app.inject({ method: 'GET', url: '/api/chat/personality' })).json() as { oral: string }).oral, 'Comme un majordome, en une phrase.');
  } finally {
    globalThis.fetch = realFetch;
    await app.inject({ method: 'PUT', url: '/api/chat/personality', payload: {} });
  }
});

test('tasks handed over in the same answer: at the same time for two agents, one after the other for the same one', async () => {
  const { createAgent } = await import('../src/core/registry.ts');
  await createAgent({ id: 'coach', name: 'Coach', description: 'Analyse les courses.', harness: 'modele', instructions: 'Analyse.' });
  const run = async (calls: Array<{ name: string; tache: string }>) => {
    let inFlight = 0;
    let maxInFlight = 0;
    const claudeCall = async (params: ClaudeParams) => {
      const first = params.messages[0]!.content;
      if (first === 'Fais tout ça') {
        if (params.messages.length === 1) {
          return reply('tool_use', calls.map((c, i) => ({ type: 'tool_use', id: `tu_${i}`, name: c.name, input: { tache: c.tache } })));
        }
        return reply('end_turn', [{ type: 'text', text: 'Fait.' }]);
      }
      // A task handed over: it takes a little time, and we count those running at the same time.
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 60));
      inFlight--;
      return reply('end_turn', [{ type: 'text', text: `Fini : ${String(first)}` }]);
    };
    const parent = await startRun('hive', { trigger: 'manuel', task: 'Fais tout ça', claudeCall }).done;
    assert.equal(parent.status, 'termine', parent.error ?? '');
    return { maxInFlight, children: childRuns(parent.id).map((c) => [c.agent_id, c.task, c.status]) };
  };

  const two = await run([
    { name: 'agent_carnet', tache: 'Tâche A' },
    { name: 'agent_coach', tache: 'Tâche B' },
  ]);
  assert.equal(two.maxInFlight, 2, 'two different agents: at the same time');
  assert.deepEqual(two.children.sort(), [
    ['carnet', 'Tâche A', 'termine'],
    ['coach', 'Tâche B', 'termine'],
  ]);

  const same = await run([
    { name: 'agent_carnet', tache: 'Tâche C' },
    { name: 'agent_carnet', tache: 'Tâche D' },
  ]);
  assert.equal(same.maxInFlight, 1, 'the same agent: one after the other');
});

test('the chat reads the answer as a stream: the text appears while it is being written, and the history kept goes out again as is', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerChatApi } = await import('../src/api-chat.ts');
  const { getRun } = await import('../src/core/runs.ts');
  const app = Fastify();
  await registerChatApi(app);
  setSecret(API_KEY_SECRET, 'sk-ant-test-flux'); // another key: a new client, which uses the simulated fetch below
  const sent: Array<Record<string, any>> = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  // The second request waits: time to look at what the page shows between the tool and the answer.
  let answerSecond!: () => void;
  const secondHeld = new Promise<void>((resolve) => (answerSecond = resolve));
  const answer = (stop_reason: string, content: Block[]) =>
    ({ id: 'msg_flux', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 3 } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname !== '/v1/messages') throw new Error(`Appel inattendu : ${url}`);
    sent.push(JSON.parse(String(init?.body)));
    // A notebook tool (its JSON arrives in pieces), then the answer, cut in two, then the one to the next message.
    if (sent.length === 1) {
      return sseOf(answer('tool_use', [{ type: 'text', text: 'Je regarde le carnet.' }, { type: 'tool_use', id: 'toolu_flux', name: 'carnet_chercher', input: { texte: 'courses' } }]));
    }
    if (sent.length === 2) {
      await secondHeld;
      return sseOf(answer('end_turn', [{ type: 'text', text: 'Tu as dépensé 47 € en courses depuis lundi.' }]), held);
    }
    return sseOf(answer('end_turn', [{ type: 'text', text: 'Avec plaisir.' }]));
  }) as typeof fetch;
  const view = async (id: number) => ((await app.inject({ method: 'GET', url: `/api/conversations/${id}` })).json() as { messages: Array<{ partial: string | null; reply: string | null }> }).messages;
  try {
    const { id, runId } = (await app.inject({ method: 'POST', url: '/api/conversations', payload: { message: 'Combien en courses ?' } })).json() as { id: number; runId: number };
    // The text written before the tool is not the start of the final answer: it is no longer shown once the tool has
    // started.
    for (let i = 0; i < 100 && sent.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(sent.length, 2);
    assert.equal((await view(id))[0]!.partial, null);
    answerSecond();
    for (let i = 0; i < 100 && (await view(id))[0]!.partial === null; i++) await new Promise((r) => setTimeout(r, 10));
    // The first piece is on screen; the finished answer does not exist yet.
    assert.deepEqual(await view(id), [{ ...(await view(id))[0]!, partial: 'Tu as dépensé 47 € en', reply: null }]);
    release();
    for (let i = 0; i < 100 && getRun(runId)!.status === 'en_cours'; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(getRun(runId)!.status, 'termine', getRun(runId)!.error ?? '');
    const [done] = await view(id);
    assert.deepEqual([done!.partial, done!.reply], [null, 'Tu as dépensé 47 € en courses depuis lundi.']);
    assert.ok(sent.every((request) => request.stream === true));
    assert.equal((listEvents(runId).find((e) => e.type === 'reponse_claude')!.data as { request_id: string }).request_id, 'req_flux');

    // The next message sends back the tool call rebuilt from the stream: its complete input, and nothing else.
    const next = (await app.inject({ method: 'POST', url: `/api/conversations/${id}/messages`, payload: { message: 'Merci !' } })).json() as { runId: number };
    for (let i = 0; i < 100 && getRun(next.runId)!.status === 'en_cours'; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(getRun(next.runId)!.status, 'termine', getRun(next.runId)!.error ?? '');
    assert.deepEqual(sent[2]!.messages[1].content, [
      { type: 'text', text: 'Je regarde le carnet.' },
      { type: 'tool_use', id: 'toolu_flux', name: 'carnet_chercher', input: { texte: 'courses' } },
    ]);
    assert.ok(!JSON.stringify(sent[2]).includes('__json_buf'));
  } finally {
    // Even after a failure: nothing is left waiting (the test would not stop).
    answerSecond();
    release();
    globalThis.fetch = realFetch;
  }
});

test('the “Approvals” actions of the message and of the tasks it handed over appear in its conversation, with their decision', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerChatApi } = await import('../src/api-chat.ts');
  const { createApproval } = await import('../src/core/approvals.ts');
  const { rejectApproval } = await import('../src/core/runner.ts');
  const { getAgent } = await import('../src/core/registry.ts');
  const app = Fastify();
  await registerChatApi(app);
  const conversation = createConversation('hive', 'Range le carnet');
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 'tu_r', name: 'agent_carnet', input: { tache: 'Range le carnet.' } }]),
    reply('end_turn', [{ type: 'text', text: 'Une note à supprimer, en attente.' }]), // the notebook agent
    reply('end_turn', [{ type: 'text', text: 'Carnet propose de supprimer un doublon : à toi de décider.' }]),
  ]);
  const { runId, done } = startRun('hive', { trigger: 'chat', task: 'Range le carnet', conversationId: conversation.id, claudeCall: fake.call });
  await done;
  const [child] = childRuns(runId);
  const approval = createApproval({ runId: child!.id, agentId: 'carnet', tool: 'carnet_supprimer', input: { id: 1, raison: 'Doublon' }, summary: 'Supprimer la note 1 : Doublon' });
  // A request from another run: not in this conversation.
  createApproval({ runId: null, agentId: 'carnet', tool: 'carnet_supprimer', input: { id: 2, raison: 'x' } });

  const approvals = async () =>
    ((await app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })).json() as { messages: Array<{ approvals: Array<Record<string, unknown>> }> }).messages[0]!
      .approvals;
  assert.deepEqual(
    (await approvals()).map((a) => [a.id, a.agentName, a.tool, a.summary, a.status]),
    [[approval.id, getAgent('carnet')!.def!.name, 'carnet_supprimer', 'Supprimer la note 1 : Doublon', 'en_attente']],
  );
  rejectApproval(approval.id);
  assert.equal((await approvals())[0]!.status, 'refusee');
});

test('the chat can read the diagnostics without starting another agent', async () => {
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 'tu_diag', name: 'hive_diagnostic', input: {} }]),
    reply('end_turn', [{ type: 'text', text: 'Voici le bilan.' }]),
  ]);
  const { runId, done } = startRun('hive', { trigger: 'test', task: 'Quels agents sont en erreur ?', claudeCall: fake.call });
  const run = await done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.ok(fake.requests[0]?.tools?.some(tool => 'name' in tool && tool.name === 'hive_diagnostic'));
  assert.match(JSON.stringify(fake.requests[1]?.messages.at(-1)), /connections/);
  assert.equal(childRuns(runId).length, 0);
});
