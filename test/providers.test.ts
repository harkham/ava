// Claude or OpenAI: the general model and the exceptions, the keys, the translation to the Responses API and back, and
// a conversation that changes provider. A fake server answers in place of both APIs: nothing is billed.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-fournisseurs-'));
process.env.HIVE_VAULT_KEY = crypto.randomBytes(32).toString('base64');
for (const name of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL']) delete process.env[name];

const { db, openDatabase } = await import('../src/core/db.ts');
const { loadAgents, getReadyAgent } = await import('../src/core/registry.ts');
const { getSettings, saveSettings } = await import('../src/core/settings.ts');
const { setGeneralModel, generalModel, checkModel } = await import('../src/core/providers.ts');
const { openaiKey, OPENAI_KEY_SECRET } = await import('../src/core/openai.ts');
const { API_KEY_SECRET } = await import('../src/core/anthropic.ts');
const { deleteSecret, setSecret } = await import('../src/core/vault.ts');
const { costUsd } = await import('../src/core/cost.ts');
const { toOpenAI } = await import('../src/core/openai-translation.ts');
const { cancelRun, startRun, textInProgress } = await import('../src/core/runner.ts');
const { createConversation, conversationFor } = await import('../src/core/conversations.ts');
const { deleteConversationFiles, uploadFiles } = await import('../src/core/attachments.ts');
const { getAgentToolSettings, setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { diagnostic } = await import('../src/core/diagnostic.ts');
const { listNotes } = await import('../src/core/notes.ts');
const { listEvents } = await import('../src/core/journal.ts');

db();
await loadAgents();

type Json = Record<string, any>;
interface Call { host: string; path: string; method: string; body: Json | null; form: FormData | null; signal: AbortSignal | null }
let calls: Call[] = [];
let respond: (call: Call) => Response | Promise<Response>;
const realFetch = globalThis.fetch;
let numero = 0;

beforeEach(() => {
  calls = [];
  // A new key for each test: a new client, which picks up the fake fetch.
  numero++;
  setSecret(API_KEY_SECRET, `sk-ant-${numero}`);
  setSecret(OPENAI_KEY_SECRET, `sk-essai-${numero}`);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    // The OpenAI library first tries fetch on a data: address: not a call.
    if (url.protocol === 'data:') return realFetch(url);
    const call: Call = {
      host: url.host,
      path: url.pathname,
      method: init?.method?.toUpperCase() ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      form: init?.body instanceof FormData ? init.body : null,
      signal: init?.signal ?? null,
    };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const openaiResponse = (output: Json[], other: Json = {}): Json => ({
  id: 'resp_1', object: 'response', status: 'completed', model: 'gpt-6.2-sol-2026-11-05', output, error: null, incomplete_details: null,
  usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 600, cache_write_tokens: 100 }, output_tokens: 50, output_tokens_details: { reasoning_tokens: 20 }, total_tokens: 1050 },
  ...other,
});
const reasoning = (id: string): Json => ({ type: 'reasoning', id, summary: [{ type: 'summary_text', text: 'Je réfléchis.' }], encrypted_content: `chiffre-${id}` });
const text = (text: string, other: Json = {}): Json => ({
  type: 'message', id: `msg_${text.length}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }], ...other,
});
const json = (body: Json, status = 200) => Response.json(body, { status, headers: { 'x-request-id': 'req_openai' } });
const stream = (response: Json, pieces: string[] = []) => {
  const events = [
    ...pieces.map((delta) => ({ type: 'response.output_text.delta', item_id: 'msg', output_index: 0, content_index: 0, delta })),
    { type: `response.${response.status}`, response },
  ];
  return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream', 'x-request-id': 'req_flux' } });
};
/** Claude's streamed response, reduced to a text. */
const claudeStream = (text: string) => {
  const events = [
    { type: 'message_start', message: { id: 'msg_c', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } },
    { type: 'message_stop' },
  ];
  return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
};
const responses = () => calls.filter((a) => a.path === '/v1/responses').map((a) => a.body!);

test('general model: followed by all agents, except for an exception; rejected without a key or if unknown', () => {
  const notebook = getReadyAgent('carnet');
  assert.equal(generalModel(), 'claude-opus-5-5');
  setGeneralModel('gpt-6.2-sol');
  assert.deepEqual([getSettings(notebook).model, getSettings(notebook).ownModel], ['gpt-6.2-sol', null]);
  // Another setting does not make it an exception.
  saveSettings(notebook, { effort: 'low' });
  setGeneralModel('claude-sonnet-5-5');
  assert.equal(getSettings(notebook).model, 'claude-sonnet-5-5');
  saveSettings(notebook, { ownModel: 'gpt-6-luna' });
  assert.equal(getSettings(notebook).model, 'gpt-6-luna');
  assert.equal(getSettings(getReadyAgent('hive')).model, 'claude-sonnet-5-5');
  saveSettings(notebook, { ownModel: null });

  assert.throws(() => checkModel('gpt-inconnu'), /Unknown (template|model)/);
  deleteSecret(OPENAI_KEY_SECRET);
  assert.throws(() => setGeneralModel('gpt-6.2-sol'), /API key for OpenAI/);
  assert.equal(generalModel(), 'claude-sonnet-5-5');
});

test('with no choice made, the only key present decides; the diagnostics show the relevant providers', () => {
  db().prepare("DELETE FROM hive_settings WHERE key = 'modele'").run();
  deleteSecret(API_KEY_SECRET);
  assert.equal(generalModel(), 'gpt-6.2-sol');
  assert.deepEqual(diagnostic().connections.filter((c) => /Claude|OpenAI/.test(c.name)).map((c) => [c.name, c.problem]), [['OpenAI', false]]);
  // An agent still on Claude, without a key: the problem is visible.
  saveSettings(getReadyAgent('carnet'), { ownModel: 'claude-haiku-5-5' });
  assert.deepEqual(diagnostic().connections.filter((c) => /Claude|OpenAI/.test(c.name)).map((c) => [c.name, c.problem]), [['Claude', true], ['OpenAI', false]]);
  saveSettings(getReadyAgent('carnet'), { ownModel: null });
  deleteSecret(OPENAI_KEY_SECRET);
  assert.equal(generalModel(), 'claude-opus-5-5');
});

test('routes: one key per provider, never sent back, the general model and its exceptions', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerApi } = await import('../src/api.ts');
  const app = Fastify();
  await registerApi(app);
  respond = () => json({ object: 'list', data: [] });
  try {
    let res = await app.inject({ method: 'PUT', url: '/api/settings/keys/openai', payload: { apiKey: 'sk-ant-pas-la-bonne' } });
    assert.notEqual(res.statusCode, 200);
    assert.equal(calls.length, 0, 'a Claude key is not sent to OpenAI');
    res = await app.inject({ method: 'PUT', url: '/api/settings/keys/openai', payload: { apiKey: ' sk-proj-nouvelle ' } });
    assert.equal(res.json().source, 'interface');
    assert.deepEqual(calls.map((a) => a.host + a.path), ['api.openai.com/v1/models']);
    res = await app.inject({ method: 'GET', url: '/api/settings/keys' });
    assert.deepEqual(Object.keys(res.json()), ['anthropic', 'openai']);
    assert.ok(!res.body.includes('sk-proj'));

    res = await app.inject({ method: 'PUT', url: '/api/settings/model', payload: { model: 'gpt-6.1-terra' } });
    assert.deepEqual(res.json(), { model: 'gpt-6.1-terra', exceptions: [], web: { model: 'gpt-6.1-terra', agents: [] } });
    res = await app.inject({ method: 'PUT', url: '/api/agents/carnet/settings', payload: { ownModel: 'claude-haiku-5-5' } });
    assert.equal(res.json().model, 'claude-haiku-5-5');
    res = await app.inject({ method: 'GET', url: '/api/settings/model' });
    assert.deepEqual(res.json().exceptions.map((e: Json) => [e.id, e.model]), [['carnet', 'claude-haiku-5-5']]);
    await app.inject({ method: 'PUT', url: '/api/agents/carnet/settings', payload: { ownModel: null } });

    // Key removed: neither the general model nor an agent can switch to it.
    await app.inject({ method: 'DELETE', url: '/api/settings/keys/openai' });
    res = await app.inject({ method: 'PUT', url: '/api/agents/carnet/settings', payload: { ownModel: 'gpt-6-luna' } });
    assert.equal(res.statusCode, 400);
    res = await app.inject({ method: 'GET', url: '/api/overview' });
    assert.deepEqual([res.json().modelReady, res.json().provider, res.json().generalModel], [false, 'OpenAI', 'gpt-6.1-terra']);
  } finally {
    await app.close();
  }
});

test('costs: dated name, cache, web search, OpenAI long-context rate, and an unknown model counted at the highest price', () => {
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
  near(costUsd('gpt-6.2-sol-2026-11-05', { input_tokens: 1_000, output_tokens: 1_000, cache_read_input_tokens: 1_000, cache_creation_input_tokens: 1_000 }), (2 + 10 + 0.1 + 2.5) / 1000);
  near(costUsd('gpt-6-luna', { input_tokens: 0, output_tokens: 0, server_tool_use: { web_search_requests: 3 } }), 0.03);
  near(costUsd('gpt-6.2-sol', { input_tokens: 300_000, output_tokens: 1_000 }), 0.3 * 4 + 0.015);
  near(costUsd('gpt-9-futur', { input_tokens: 1_000_00, output_tokens: 0 }), 0.8);
  near(costUsd('claude-opus-5-5', { input_tokens: 300_000, output_tokens: 1_000 }), 1.22);
  // Haiku: five times the price beyond 100,000 tokens read, cache included, for the whole request.
  near(costUsd('claude-haiku-5-5', { input_tokens: 100_000, output_tokens: 1_000 }), 0.0105);
  near(costUsd('claude-haiku-5-5', { input_tokens: 500_000, output_tokens: 10_000 }), 0.275);
  near(costUsd('claude-haiku-5-5', { input_tokens: 10_000, output_tokens: 0, cache_read_input_tokens: 80_000, cache_creation_input_tokens: 20_000 }), (10 * 0.5 + 80 * 0.05 + 20 * 0.625) / 1000);
});

test('an agent on OpenAI: tools executed by Ava, original response sent back as is, cost and log', async () => {
  setGeneralModel('gpt-6.2-sol');
  const first = [reasoning('rs_1'), { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'carnet_ecrire', arguments: JSON.stringify({ titre: 'Essai', contenu: 'Du lait.', portee: 'global' }), status: 'completed' }];
  respond = () => json(openaiResponse(responses().length === 1 ? first : [reasoning('rs_2'), text('Je termine.', { phase: 'commentary' }), text('C’est noté.', { phase: 'final_answer' })]));
  const { runId, done } = startRun('carnet', { trigger: 'manuel', task: 'Note du lait.' });
  const run = await done;
  assert.deepEqual([run.status, run.result], ['termine', 'C’est noté.'], run.error ?? '');
  assert.ok(listNotes().some((n) => n.title === 'Essai' && n.content === 'Du lait.'));
  assert.ok(calls.every((a) => a.host === 'api.openai.com'));

  const [a, b] = responses();
  assert.deepEqual([a!.model, a!.store, a!.reasoning, a!.max_output_tokens, a!.stream], ['gpt-6.2-sol', false, { effort: 'low', summary: 'auto' }, 16000, undefined]);
  assert.match(a!.instructions, /carnet/i);
  const tool = a!.tools.find((t: Json) => t.name === 'carnet_ecrire');
  assert.deepEqual([tool.type, tool.strict, tool.parameters.type], ['function', false, 'object']);
  assert.ok(!JSON.stringify(a).includes('cache_control'));
  // The second round: the request, the original response in order, then the tool result.
  assert.deepEqual(b!.input.slice(0, 3), [{ role: 'user', content: [{ type: 'input_text', text: 'Note du lait.' }] }, ...first]);
  assert.deepEqual([b!.input[3].type, b!.input[3].call_id], ['function_call_output', 'call_1']);

  assert.deepEqual([run.input_tokens, run.cache_read_tokens, run.cache_write_tokens, run.output_tokens], [600, 1200, 200, 100]);
  assert.ok(Math.abs(run.cost_usd - 2 * (300 * 2 + 600 * 0.1 + 100 * 2.5 + 50 * 10) / 1e6) < 1e-9);
  const response = listEvents(runId).find((e) => e.type === 'reponse_claude')!.data as Json;
  assert.deepEqual([response.stop_reason, response.request_id, response.content[0].thinking], ['tool_use', 'req_openai', 'Je réfléchis.']);
});

test('web search: a single tool at OpenAI, sources cited, counted, and the agent protection applies afterwards', async () => {
  const notebook = getReadyAgent('carnet');
  const before = getAgentToolSettings('carnet');
  setAgentToolSettings('carnet', [{ key: 'pack:web:web_search', access: 'lecture' }, { key: 'pack:web:web_fetch', access: 'lecture' }] as Parameters<typeof setAgentToolSettings>[1]);
  saveSettings(notebook, { guarded: true });
  try {
    respond = () =>
      json(
        openaiResponse(
          responses().length === 1
            ? [
                { type: 'web_search_call', id: 'ws_1', status: 'completed', action: { type: 'search', queries: ['météo Rennes'], sources: [{ type: 'url', url: 'https://exemple.fr/meteo' }] } },
                { type: 'web_search_call', id: 'ws_2', status: 'completed', action: { type: 'open_page', url: 'https://exemple.fr/meteo' } },
                { type: 'function_call', id: 'fc_2', call_id: 'call_2', name: 'carnet_ecrire', arguments: JSON.stringify({ titre: 'Météo', contenu: 'Pluie.', portee: 'global' }), status: 'completed' },
              ]
            : [{ ...text('Il pleut.'), content: [{ type: 'output_text', text: 'Il pleut.', annotations: [{ type: 'url_citation', start_index: 0, end_index: 9, url: 'https://exemple.fr/meteo', title: 'Météo' }] }] }],
        ),
      );
    const { runId, done } = startRun('carnet', { trigger: 'manuel', task: 'Quel temps ?' });
    const run = await done;
    assert.equal(run.status, 'termine', run.error ?? '');
    const [a, b] = responses();
    assert.deepEqual(a!.tools.filter((t: Json) => t.type !== 'function'), [{ type: 'web_search' }]);
    assert.equal(a!.max_tool_calls, 15);
    assert.ok(!JSON.stringify(b!.input).includes('"sources"'));
    assert.ok(!listNotes().some((n) => n.title === 'Météo'), 'writing waits for your approval');
    assert.ok(listEvents(runId).some((e) => e.type === 'validation'));
    const content = (listEvents(runId).find((e) => e.type === 'reponse_claude')!.data as Json).content;
    assert.deepEqual(content.filter((x: Json) => x.type === 'server_tool_use').map((x: Json) => x.input), [{ query: 'météo Rennes' }, { url: 'https://exemple.fr/meteo' }]);
    assert.ok(run.cost_usd > 0.01 && run.cost_usd < 0.02);
  } finally {
    setAgentToolSettings('carnet', before.map((t) => ({ key: t.tool_key, access: t.access })) as Parameters<typeof setAgentToolSettings>[1]);
    saveSettings(notebook, { guarded: false });
  }
});

test('refusal, truncated response, failure, rejected key: a clear error; a stop remains a stop', async () => {
  const launch = async (response: Response) => {
    respond = () => response;
    return startRun('carnet', { trigger: 'manuel', task: 'x' }).done;
  };
  let run = await launch(json(openaiResponse([{ ...text(''), content: [{ type: 'refusal', refusal: 'Je ne peux pas.' }] }])));
  assert.match(run.error!, /refused by the model: Je ne peux pas/);
  run = await launch(json(openaiResponse([], { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } })));
  assert.match(run.error!, /max_tokens/);
  run = await launch(json(openaiResponse([], { status: 'failed', error: { code: 'server_error', message: 'panne' } })));
  assert.match(run.error!, /OpenAI API: panne/);
  run = await launch(json({ error: { message: 'bad key', type: 'invalid_request_error', code: 'invalid_api_key' } }, 401));
  assert.match(run.error!, /OpenAI API key refused/);
  // OpenAI says it with the status of too many requests: trying again later would not help.
  const refused = (error: object, status: number) => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json', 'x-should-retry': 'false' } });
  run = await launch(refused({ message: 'You exceeded your current quota', type: 'insufficient_quota', code: 'insufficient_quota' }, 429));
  assert.equal(run.error, 'Your OpenAI account has no credit left: add some at platform.openai.com, then try again.');
  assert.ok(!JSON.stringify(listEvents(run.id).at(-1)).includes('temporary'));
  run = await launch(refused({ message: 'Too long.', type: 'invalid_request_error' }, 400));
  assert.equal(run.error, 'OpenAI API (400): Too long.');

  // A server that does not answer: like the real fetch, the fake one aborts on cancellation.
  const { runId, done } = startRun('carnet', { trigger: 'manuel', task: 'x' });
  respond = ({ signal }) => new Promise((_, reject) => signal!.addEventListener('abort', () => reject(new DOMException('arrêt', 'AbortError'))));
  setTimeout(() => cancelRun(runId), 30);
  run = await done;
  assert.equal(run.status, 'annule');
});

test('a thinking summary or a stream reserved for verified organizations: the request is sent again without it', async () => {
  respond = (call) => {
    if (call.body!.reasoning.summary) return json({ error: { message: 'verify', type: 'invalid_request_error', param: 'reasoning.summary', code: 'unsupported_value' } }, 400);
    if (call.body!.stream) return json({ error: { message: 'verify', type: 'invalid_request_error', param: 'stream', code: 'unsupported_value' } }, 400);
    return json(openaiResponse([text('Bonjour.')]));
  };
  const conversation = createConversation('hive', 'Salut');
  const run = await startRun('hive', { trigger: 'chat', task: 'Salut', conversationId: conversation.id }).done;
  assert.equal(run.result, 'Bonjour.', run.error ?? '');
  assert.equal(responses().length, 3);
  // Remembered: the next one is sent without it right away.
  await startRun('carnet', { trigger: 'manuel', task: 'x' }).done;
  assert.equal(responses().length, 4);
});

test('a conversation moves from OpenAI to Claude and back: the text and the files follow', async () => {
  let uploads = 0;
  respond = (call) => {
    if (call.path.startsWith('/v1/files')) {
      if (call.method === 'DELETE') return json({ id: 'x', deleted: true, type: 'file_deleted' });
      return json({ id: `${call.host.includes('openai') ? 'file-oa' : 'file_an'}${++uploads}`, type: 'file', object: 'file' });
    }
    if (call.path === '/v1/messages') return claudeStream('Un chat, dit Claude.');
    return stream(openaiResponse([reasoning('rs_9'), text('Un chat.')]), ['Un ', 'chat.']);
  };
  setGeneralModel('gpt-6.2-sol');
  const files = await uploadFiles(
    [
      { name: 'photo.png', type: 'image/png', data: Buffer.from([1, 2, 3]) },
      { name: 'liste.yaml', type: '', data: Buffer.from('été: 1') },
    ],
    'openai',
  );
  // The image goes to OpenAI; the text file does not: it will be in the message.
  assert.deepEqual(calls.map((a) => [a.host, a.form?.get('purpose')]), [['api.openai.com', 'vision']]);

  const conversation = createConversation('hive', 'Que vois-tu ?');
  const speak = async (task: string, attachments: typeof files = []) => {
    const run = await startRun('hive', { trigger: 'chat', task, conversationId: conversation.id, attachments }).done;
    assert.equal(run.status, 'termine', run.error ?? '');
    return run.result;
  };
  assert.equal(await speak('Que vois-tu ?', files), 'Un chat.');
  const sent = responses()[0]!;
  assert.equal(sent.stream, true);
  assert.deepEqual(sent.input[0].content[0], { type: 'input_image', detail: 'auto', file_id: 'file-oa1' });
  assert.match(sent.input[0].content[1].text, /liste\.yaml[^]*été: 1/);

  setGeneralModel('claude-opus-5-5');
  assert.equal(await speak('Et toi ?'), 'Un chat, dit Claude.');
  const claude = calls.find((a) => a.path === '/v1/messages')!.body!;
  assert.deepEqual(claude.messages[0].content.slice(0, 2).map((b: Json) => b.source.file_id), ['file_an2', 'file_an3']);
  assert.deepEqual(claude.messages[1].content, [{ type: 'text', text: 'Un chat.' }]);

  setGeneralModel('gpt-6.2-sol');
  await speak('Merci');
  const feedback = responses().at(-1)!;
  // OpenAI's response comes back with its thinking, Claude's as text; the image is not sent a second time.
  assert.deepEqual(feedback.input[1], reasoning('rs_9'));
  assert.deepEqual(feedback.input[4], { role: 'assistant', content: 'Un chat, dit Claude.' });
  assert.equal(uploads, 3);

  // The conversation deleted: nothing left, neither here nor at either provider.
  calls = [];
  await deleteConversationFiles(conversation.id);
  assert.deepEqual(calls.map((a) => a.path).sort(), ['/v1/files/file-oa1', '/v1/files/file_an2', '/v1/files/file_an3'].sort());
  assert.equal((db().prepare('SELECT count(*) AS n FROM file_copies').get() as { n: number }).n, 0);
  assert.ok(conversationFor(conversation.id).history.length > 0);
});

test('a file attached before copies were kept: reported to the OpenAI model rather than an unknown identifier', async () => {
  const { filesFor } = await import('../src/core/attachments.ts');
  const messages = [{ role: 'user' as const, content: [{ type: 'document' as const, source: { type: 'file' as const, file_id: 'file_ancien' }, title: 'bail.pdf' }] }];
  assert.deepEqual(await filesFor('anthropic', messages), messages);
  const [message] = await filesFor('openai', messages);
  assert.match((message!.content as Json[])[0]!.text, /bail\.pdf[^]*attach it again/);
});

test('translation: a Claude tool call, an error and a PDF returned by a tool', () => {
  const { input } = toOpenAI({
    model: 'gpt-6.2-sol',
    max_tokens: 100,
    messages: [
      { role: 'user', content: 'Lis' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm', signature: 'claude' }, { type: 'tool_use', id: 'toolu_1', name: 'lire', input: { id: 1 } }, { type: 'tool_use', id: 'toolu_2', name: 'lire', input: { id: 2 } }] },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: 'introuvable', is_error: true },
          { type: 'tool_result', tool_use_id: 'toolu_2', content: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBE' }, title: 'facture' }] },
        ],
      },
    ],
  });
  assert.deepEqual(input!.slice(1), [
    { type: 'function_call', call_id: 'toolu_1', name: 'lire', arguments: '{"id":1}' },
    { type: 'function_call', call_id: 'toolu_2', name: 'lire', arguments: '{"id":2}' },
    { type: 'function_call_output', call_id: 'toolu_1', output: 'Error: introuvable' },
    { type: 'function_call_output', call_id: 'toolu_2', output: [{ type: 'input_file', filename: 'facture.pdf', file_data: 'data:application/pdf;base64,JVBE' }] },
  ]);
});

test('migration: models set by hand go back to the general model, the other settings stay', () => {
  const file = path.join(process.env.DATA_DIR!, 'ancienne.db');
  openDatabase(file).close();
  const old = new DatabaseSync(file);
  old.exec(`ALTER TABLE conversations DROP COLUMN pinned; ALTER TABLE conversations DROP COLUMN archived;
    ALTER TABLE conversations DROP COLUMN exposed;
    ALTER TABLE mail_accounts DROP COLUMN can_send; ALTER TABLE mail_accounts DROP COLUMN can_read; ALTER TABLE mail_accounts DROP COLUMN can_calendar; ALTER TABLE mail_accounts DROP COLUMN can_events;
    ALTER TABLE mail_accounts DROP COLUMN imap_host; ALTER TABLE mail_accounts DROP COLUMN imap_port;
    ALTER TABLE conversations DROP COLUMN about_day; DROP TABLE reminders; DROP TABLE phone_calls; DROP TABLE sms_sent; DROP TABLE correction_checks; DROP TABLE correction_reviews; DROP TABLE corrections; ALTER TABLE agent_settings DROP COLUMN check_corrections; DROP TABLE improvements; ALTER TABLE runs DROP COLUMN opinion; DROP TABLE outages; DROP TABLE agent_pauses; DROP TABLE trials; DROP TABLE role_versions; DROP INDEX runs_ended; DROP INDEX approvals_agent_decided;`);
  old.exec("DROP TABLE file_twins; DROP TABLE file_copies; DROP TABLE server_models; DROP TABLE model_servers; PRAGMA user_version = 29; INSERT INTO agent_settings (agent_id, enabled, model, effort, updated_at) VALUES ('carnet', 1, 'claude-haiku-5-5', 'high', '2026-12-01')");
  old.close();
  const d = openDatabase(file);
  assert.deepEqual({ ...d.prepare('SELECT enabled, model, effort FROM agent_settings').get() }, { enabled: 1, model: null, effort: 'high' });
  d.close();
});
