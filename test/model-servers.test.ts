// The model servers you connect (Ollama, OpenRouter…): what Ava asks them, what she takes out for them, what their models
// cost, and what she says when they cannot do something. A small local server plays them: nothing is billed.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-servers-'));
process.env.HIVE_VAULT_KEY = crypto.randomBytes(32).toString('base64');
for (const name of ['OPENAI_API_KEY', 'ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL']) delete process.env[name];
process.env.ANTHROPIC_API_KEY = 'sk-ant-from-the-environment';

const { db } = await import('../src/core/db.ts');
const { loadAgents, getReadyAgent, createAgent } = await import('../src/core/registry.ts');
const { getSettings, saveSettings } = await import('../src/core/settings.ts');
const { generalModel, setGeneralModel, checkModel, webModel } = await import('../src/core/providers.ts');
const servers = await import('../src/core/model-servers.ts');
const { chooseModel, cleanUrl, connectServer, costOf, getModelServer, listModelServers, offersOf, removeModel, removeServer, serverModel, testServer, tryModel } = servers;
const { startRun } = await import('../src/core/runner.ts');
const { createConversation, conversationFor } = await import('../src/core/conversations.ts');
const { checkFilesFor, uploadFiles } = await import('../src/core/attachments.ts');
const { getAgentToolSettings, setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { checkConnection, connectionName, forgetChecks, neededConnections } = await import('../src/core/connections.ts');
const { diagnostic } = await import('../src/core/diagnostic.ts');
const { installTemplate } = await import('../src/core/templates.ts');
const { measureJudge, judging } = await import('../src/core/judge-score.ts');
const { getRun } = await import('../src/core/runs.ts');
const { hasKey } = servers;

db();
await loadAgents();

type Json = Record<string, any>;
interface Call { path: string; headers: http.IncomingHttpHeaders; body: Json }

/** A server that speaks the format of the Claude API. Each request to a model takes the next answer. */
class Fake {
  calls: Call[] = [];
  /** The blocks of the answer, or a status with its body. */
  answers: Array<Json[] | { status: number; body: unknown } | ((body: Json) => Json[])> = [];
  models: Json[] = [];
  key: string | null = null;
  ollama: { context: number; capabilities: string[] } | null = null;
  usage: Json = { input_tokens: 1000, output_tokens: 100 };
  stop: string | null = null;
  url = '';
  private server = http.createServer((req, res) => void this.answer(req, res));

  async start(port = 0): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(port, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`;
  }
  async stop_(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
  get messages(): Json[] {
    return this.calls.filter((call) => call.path === '/v1/messages').map((call) => call.body);
  }

  private async answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let text = '';
    for await (const piece of req) text += piece;
    const body = text ? (JSON.parse(text) as Json) : {};
    this.calls.push({ path: req.url!, headers: req.headers, body });
    const json = (value: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (this.key && req.headers.authorization !== `Bearer ${this.key}`) return void json({ error: { message: 'bad key' } }, 401);
    if (req.url === '/v1/models') return void json({ data: this.models });
    if (this.ollama && req.url === '/api/version') return void json({ version: '0.22.1' });
    if (this.ollama && req.url === '/api/show') return void json({ capabilities: body.model.includes('embed') ? ['embedding'] : this.ollama.capabilities });
    if (this.ollama && req.url === '/api/ps') return void json({ models: [{ name: 'qwen3:4b', context_length: this.ollama.context }] });
    if (req.url !== '/v1/messages') return void json({ error: 'not found' }, 404);
    const next = this.answers.shift() ?? [{ type: 'text', text: 'Done.' }];
    const blocks = typeof next === 'function' ? next(body) : next;
    if (!Array.isArray(blocks)) return void json(blocks.body, blocks.status);
    const calls = blocks.some((block) => block.type === 'tool_use');
    const events: Json[] = [{ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: this.usage } }];
    blocks.forEach((block, index) => {
      const { text: words, thinking, input, ...rest } = block;
      events.push({ type: 'content_block_start', index, content_block: { ...rest, ...(words !== undefined ? { text: '' } : {}), ...(thinking !== undefined ? { thinking: '', signature: '' } : {}), ...(input ? { input: {} } : {}) } });
      if (words !== undefined) events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: words } });
      if (thinking !== undefined) events.push({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking } });
      if (input) events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
      events.push({ type: 'content_block_stop', index });
    });
    events.push({ type: 'message_delta', delta: { stop_reason: this.stop ?? (calls ? 'tool_use' : 'end_turn'), stop_sequence: null }, usage: { output_tokens: this.usage.output_tokens } }, { type: 'message_stop' });
    res.writeHead(200, { 'content-type': 'text/event-stream' }).end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
  }
}

const fake = new Fake();
await fake.start();
after(() => fake.stop_());

const FREE = { input: 0, output: 0 };
const ENTRY = { id: 'maker/big', name: 'Maker: Big', context_length: 200_000, pricing: { prompt: '0.0000005', completion: '0.0000015', input_cache_read: '0.00000005' }, architecture: { input_modalities: ['text'] }, supported_parameters: ['tools'] };
const notebook = () => getReadyAgent('carnet');
const run = async (agent: string, task: string, more: Json = {}) => {
  const { done, runId } = startRun(agent, { trigger: 'manuel', task, ...more });
  await done;
  return getRun(runId)!;
};

/** A server at home with one free model, connected from scratch. */
async function home(): Promise<string> {
  await connectServer({ name: 'My Ollama', url: fake.url });
  return (await chooseModel('my-ollama', 'qwen3:4b', FREE)).id;
}

beforeEach(() => {
  db().exec("DELETE FROM agent_settings; DELETE FROM model_servers; DELETE FROM secrets; DELETE FROM hive_settings WHERE key IN ('modele', 'web_model')");
  Object.assign(fake, { calls: [], answers: [], key: null, ollama: null, stop: null, usage: { input_tokens: 1000, output_tokens: 100 }, models: [{ id: 'qwen3:4b' }, { id: 'nomic-embed-text:latest' }, ENTRY] });
  forgetChecks();
});

test('the address: as people copy it, never in clear on the internet, never with the key in it', () => {
  assert.equal(cleanUrl('localhost:11434'), 'http://localhost:11434');
  assert.equal(cleanUrl(' http://192.168.1.20:1234/v1/ '), 'http://192.168.1.20:1234');
  assert.equal(cleanUrl('https://openrouter.ai/api/v1/messages'), 'https://openrouter.ai/api');
  assert.equal(cleanUrl('http://ollama:11434'), 'http://ollama:11434');
  assert.throws(() => cleanUrl('http://models.example.org'), /must start with https/);
  assert.throws(() => cleanUrl('http://10.example.org'), /must start with https/);
  assert.throws(() => cleanUrl('https://me:secret@models.example.org'), /own field/);
  assert.throws(() => cleanUrl('http://'), /not an address/);
});

test('connecting: checked first, the key goes to the vault and to this server only', async () => {
  fake.key = 'sk-mine';
  await assert.rejects(connectServer({ name: 'Mine', url: fake.url }), /asks for a key/);
  await assert.rejects(connectServer({ name: 'Mine', url: fake.url, key: 'sk-wrong' }), /refused the key/);
  await assert.rejects(connectServer({ name: 'Mine', url: 'http://127.0.0.1:9' }), /does not answer at http:\/\/127\.0\.0\.1:9/);
  assert.deepEqual(listModelServers(), []);
  assert.ok(fake.calls.every((call) => !JSON.stringify(call.headers).includes('sk-ant-')));

  const server = await connectServer({ name: 'Mine', url: `${fake.url}/v1`, key: 'sk-mine' });
  assert.deepEqual([server.id, server.url, hasKey('mine')], ['mine', fake.url, true]);
  // The name changes, the key stays; another address does not receive it.
  assert.equal((await connectServer({ name: 'Renamed', url: fake.url }, 'mine')).name, 'Renamed');
  await assert.rejects(connectServer({ name: 'Mine', url: 'http://localhost:9' }, 'mine'), /type the key again/);
  assert.equal(getModelServer('mine')!.url, fake.url);
});

test('without a key, a made-up one is sent: never the one of Claude', async () => {
  const model = await home();
  saveSettings(notebook(), { ownModel: model });
  await run('carnet', 'Hello');
  assert.equal(fake.messages.length, 1);
  assert.ok(fake.calls.every((call) => !JSON.stringify(call.headers).includes('sk-ant-')));
});

test('a model is offered only with a price: read from the list, typed, or free', async () => {
  await connectServer({ name: 'Router', url: fake.url });
  const offers = (await offersOf('router'))!;
  assert.deepEqual(offers.map((o) => [o.name, o.price?.input ?? null, o.images]), [['maker/big', 0.5, false], ['qwen3:4b', null, null]], 'what only makes numbers from a text is left out');
  await assert.rejects(chooseModel('router', 'qwen3:4b', 'listed'), /without a price/);
  await assert.rejects(chooseModel('router', 'unknown', FREE), /does not have the model/);
  assert.throws(() => checkModel('router:qwen3:4b'), /Unknown model/);

  const big = await chooseModel('router', 'maker/big', 'listed');
  assert.deepEqual([big.id, big.input, big.output, big.cacheRead, big.context], ['router:maker/big', 0.5, 1.5, 0.05, 200_000]);
  assert.equal(costOf(big.id, { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_input_tokens: 1_000_000 }), 0.5 + 1.5 + 0.05);
  // Typed: the cache is counted at the full price, never less than what you pay.
  const typed = await chooseModel('router', 'qwen3:4b', { input: 1, output: 2 });
  assert.equal(costOf(typed.id, { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }), 1);
  // The list changes its price: read again, except for what you typed.
  fake.models = [{ ...ENTRY, pricing: { prompt: '0.000002', completion: '0.000004' } }, { id: 'qwen3:4b' }];
  db().exec("UPDATE model_servers SET prices_at = '2026-01-01T00:00:00.000Z'");
  await testServer('router');
  assert.deepEqual([serverModel(big.id)!.input, serverModel(typed.id)!.input], [2, 1]);
  // A price that depends on the request is not a price.
  fake.models = [{ ...ENTRY, pricing: { prompt: '-1', completion: '-1' } }];
  assert.equal((await offersOf('router'))![0]!.price, null);
});

test('an agent works with a server: its tools, its own thinking after a tool, and the price of the model', async () => {
  await connectServer({ name: 'Router', url: fake.url });
  await chooseModel('router', 'maker/big', 'listed');
  saveSettings(notebook(), { ownModel: 'router:maker/big', effort: 'max' });
  fake.answers = [
    [{ type: 'thinking', thinking: 'I look first.' }, { type: 'tool_use', id: 'functions.search:0', name: 'carnet_chercher', input: { requete: 'shopping' } }],
    [{ type: 'text', text: 'Nothing about shopping.' }],
  ];
  const done = await run('carnet', 'What do I have to buy?');
  assert.deepEqual([done.status, done.result], ['termine', 'Nothing about shopping.']);
  assert.ok(Math.abs(done.cost_usd - 2 * (1000 * 0.5 + 100 * 1.5) / 1_000_000) < 1e-12, String(done.cost_usd));

  const [first, second] = fake.messages as [Json, Json];
  assert.equal(first.model, 'maker/big');
  for (const name of ['betas', 'fallbacks', 'cache_control']) assert.ok(!(name in first), name);
  assert.deepEqual([first.thinking, first.output_config], [{ type: 'adaptive' }, { effort: 'high' }], 'the highest levels only exist at Claude');
  const [thinking, call] = second.messages[1].content;
  assert.deepEqual([thinking.thinking, thinking.signature], ['I look first.', '']);
  assert.equal(call.id, 'functions_search_0', 'an identifier Claude would accept, if the conversation goes there');
  assert.equal(second.messages[2].content[0].tool_use_id, call.id);
});

test('the monthly cap holds for a paid model of a server, even one that does not count its tokens', async () => {
  await connectServer({ name: 'Router', url: fake.url });
  await chooseModel('router', 'qwen3:4b', { input: 1000, output: 1000 });
  saveSettings(notebook(), { ownModel: 'router:qwen3:4b', monthlyBudget: 0.5 });
  fake.usage = { input_tokens: 0, output_tokens: 0 };
  const first = await run('carnet', 'Hello');
  assert.ok(first.cost_usd > 0.5, String(first.cost_usd));
  const second = await run('carnet', 'Hello again');
  assert.match(second.error!, /Monthly cap reached/);
  assert.equal(fake.messages.length, 1);
  db().exec('UPDATE runs SET cost_usd = 0');
});

test('Ollama cuts a request that is too long without a word: Ava refuses the answer', async () => {
  fake.ollama = { context: 4096, capabilities: ['completion', 'tools'] };
  const model = await home();
  assert.deepEqual((await offersOf('my-ollama'))!.map((o) => [o.name, o.tools, o.images]), [['maker/big', true, false], ['qwen3:4b', true, false]]);
  saveSettings(notebook(), { ownModel: model });
  assert.equal((await run('carnet', 'Hello')).status, 'termine');
  assert.equal(serverModel(model)!.context, 4096, 'what it really gives, read after the first answer');

  fake.usage = { input_tokens: 4096, output_tokens: 30 };
  const cut = await run('carnet', 'Hello');
  assert.equal(cut.status, 'erreur');
  assert.match(cut.error!, /longer than what qwen3:4b can read at once \(4,096 tokens\).*OLLAMA_CONTEXT_LENGTH/);
  assert.equal(fake.messages.at(-1)!.max_tokens, 2048, 'half of what it can read, never the whole');
});

test('what goes wrong is said in plain words', async () => {
  const model = await home();
  saveSettings(notebook(), { ownModel: model });
  const errorOf = async (answer: Json[] | { status: number; body: unknown }) => {
    fake.answers = [answer, answer];
    return (await run('carnet', 'Hello')).error!;
  };
  assert.match(await errorOf([{ type: 'text', text: '' }]), /qwen3:4b answered nothing/);
  assert.match(await errorOf({ status: 400, body: { error: { message: 'prompt is too long: 9000 tokens' } } }), /longer than what qwen3:4b can read/);
  assert.match(await errorOf({ status: 402, body: { error: { message: 'no credits' } } }), /My Ollama account has no credit left/);
  assert.match(await errorOf({ status: 404, body: { error: { message: "model 'qwen3:4b' not found" } } }), /My Ollama \(404\): model 'qwen3:4b' not found/);
  assert.match(await errorOf({ status: 401, body: {} }), /asks for a key/);
  fake.stop = 'model_context_window_exceeded';
  assert.match(await errorOf([{ type: 'text', text: 'Half an ans' }]), /longer than what/);
});

test('a model that refuses to be told how much to think is asked again without it, once', async () => {
  const model = (await connectServer({ name: 'Strict', url: fake.url }), await chooseModel('strict', 'qwen3:4b', FREE)).id;
  saveSettings(notebook(), { ownModel: model });
  fake.answers = [{ status: 400, body: { error: { message: '"qwen3:4b" does not support thinking' } } }];
  assert.equal((await run('carnet', 'Hello')).status, 'termine');
  assert.equal((await run('carnet', 'Hello')).status, 'termine');
  assert.deepEqual(fake.messages.map((m) => 'thinking' in m), [true, false, false]);
});

test('the web: the chat does without and knows it, the news agent stays on Claude, no agent is switched by surprise', async () => {
  const model = await home();
  if (!getAgentToolSettings('veille-perso').length) await installTemplate('veille-perso');
  const news = getReadyAgent('veille-perso');
  setGeneralModel('claude-sonnet-5-5');
  setGeneralModel(model);
  assert.equal(generalModel(), model);
  assert.equal(webModel(), 'claude-sonnet-5-5');
  assert.deepEqual([getSettings(notebook()).model, getSettings(news).model, getSettings(news).ownModel], [model, 'claude-sonnet-5-5', null]);
  assert.deepEqual(neededConnections(news)[0], ['model:anthropic']);

  // Its own model: refused before anything changes, by the page of the agent and by its tools.
  const { checkWebWith } = await import('../src/core/toolsources.ts');
  assert.throws(() => checkWebWith(news, model), /searches the web, which only Claude and OpenAI/);
  saveSettings(notebook(), { ownModel: model });
  assert.throws(() => setAgentToolSettings('carnet', [{ key: 'pack:web:web_search', access: 'lecture' }]), /runs on qwen3:4b, which cannot search the web/);

  await run('hive', 'Hello');
  const [request] = fake.messages;
  assert.ok(request!.tools.length > 5);
  assert.ok(request!.tools.every((tool: Json) => tool.input_schema && !/^web_/.test(tool.name)));
  assert.match(request!.system[0].text, /You run on qwen3:4b, which cannot search the web/);

  // Without any key, nothing can search: the agent says so instead of asking a model that would make things up.
  const key = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    assert.equal(webModel(), null);
    const failed = await run('veille-perso', 'News');
    assert.match(failed.error!, /searches the web/);
    assert.equal(fake.messages.length, 1);
    // A new Ava with a server only: its first model is the general one.
    db().exec("DELETE FROM hive_settings WHERE key = 'modele'");
    assert.equal(generalModel(), model);
  } finally {
    process.env.ANTHROPIC_API_KEY = key;
  }
});

test('a conversation goes from Claude to a server and back', async () => {
  const model = await home();
  const conversation = createConversation('hive', 'Trip');
  const search = { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'trains' } };
  conversationFor(conversation.id).save([
    { role: 'user', content: 'A train to Nantes?' },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'Hmm', signature: 'from-claude' }, search as never, { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: [] }, { type: 'text', text: 'At 9.', citations: [] }] },
  ]);
  saveSettings(getReadyAgent('hive'), { ownModel: model });
  fake.answers = [[{ type: 'thinking', thinking: 'Mine' }, { type: 'text', text: 'It takes two hours.' }]];
  await run('hive', 'How long?', { trigger: 'chat', conversationId: conversation.id });
  assert.deepEqual(fake.messages[0]!.messages, [
    { role: 'user', content: 'A train to Nantes?' },
    { role: 'assistant', content: [{ type: 'text', text: 'At 9.' }] },
    { role: 'user', content: 'How long?' },
  ]);

  const { withoutServerTraces } = await import('../src/core/server-format.ts');
  const { toOpenAI } = await import('../src/core/openai-translation.ts');
  const history = conversationFor(conversation.id).history;
  const last = history.at(-1)!.content as Json[];
  assert.deepEqual(last.map((block) => block.type), ['thinking', 'text'], 'kept, for this model');
  assert.deepEqual((withoutServerTraces(history).at(-1)!.content as Json[]).map((block) => block.type), ['text'], 'Claude would refuse the signature');
  assert.ok(!JSON.stringify(toOpenAI({ model: 'gpt-6.2-sol', max_tokens: 10, messages: history })).includes('Mine'));
  assert.equal((history[1]!.content as Json[]).length, 4, 'the search of Claude is still there for Claude');
});

test('files: an image and a text go in the message, a PDF is refused before leaving', async () => {
  const model = await home();
  const file = (name: string, type: string, data = 'content') => ({ name, type, data: Buffer.from(data) });
  assert.throws(() => checkFilesFor(model, [file('letter.pdf', 'application/pdf')]), /letter\.pdf: qwen3:4b cannot read PDFs/);
  checkFilesFor('claude-opus-5-5', [file('letter.pdf', 'application/pdf')]);
  checkFilesFor(model, [file('photo.png', 'image/png')]);
  db().exec('UPDATE server_models SET images = 0');
  assert.throws(() => checkFilesFor(model, [file('photo.png', 'image/png')]), /cannot see images/);
  db().exec('UPDATE server_models SET images = NULL');

  const attachments = await uploadFiles([file('photo.png', 'image/png', 'pixels'), file('notes.md', '', '# Notes')], 'server:my-ollama');
  const conversation = createConversation('hive', 'Files');
  saveSettings(getReadyAgent('hive'), { ownModel: model });
  await run('hive', 'What is it?', { trigger: 'chat', conversationId: conversation.id, attachments });
  const [image, text] = fake.messages[0]!.messages[0].content;
  assert.deepEqual(image.source, { type: 'base64', media_type: 'image/png', data: Buffer.from('pixels').toString('base64') });
  assert.deepEqual(text, { type: 'text', text: '<document title="notes.md">\n# Notes\n</document>' });
  assert.ok(!JSON.stringify(conversationFor(conversation.id).history).includes(image.source.data), 'the history keeps the reference only');
});

test('the connection of a server is checked like the others, before its agents start', async () => {
  const model = await home();
  saveSettings(notebook(), { ownModel: model });
  const [[connection]] = neededConnections(notebook()) as [[string]];
  assert.deepEqual([connection, connectionName(connection)], ['model:server:my-ollama', 'My Ollama']);
  assert.equal(await checkConnection(connection), null);
  forgetChecks();
  fake.key = 'changed';
  assert.deepEqual(await checkConnection(connection), { message: 'API key missing or refused', lost: true });
  assert.deepEqual(diagnostic().connections.filter((c) => c.name === 'My Ollama').map((c) => c.problem), [false]);
});

test('a model in use is not removed: the agents that need it are named', async () => {
  const model = await home();
  saveSettings(notebook(), { ownModel: model });
  assert.throws(() => removeModel('my-ollama', 'qwen3:4b'), /Still used by Notebook/);
  setGeneralModel(model);
  assert.throws(() => removeServer('my-ollama'), /the general model and Notebook/);
  saveSettings(notebook(), { ownModel: null });
  setGeneralModel('claude-opus-5-5');
  removeServer('my-ollama');
  assert.deepEqual([listModelServers(), serverModel(model)], [[], undefined]);
});

test('trying a model: a made-up task with a tool, and nothing of yours in it', async () => {
  const model = await home();
  const use = [{ type: 'tool_use', id: 'c1', name: 'stock_level', input: { item: 'screws' } }];
  fake.answers = [use, (body) => [{ type: 'text', text: `There are ${body.messages.at(-1).content[0].content}.` }]];
  const good = await tryModel(model, 12_000);
  assert.deepEqual([good.tools, good.cost, serverModel(model)!.tools], [true, 0, true]);
  assert.ok(JSON.stringify(fake.messages[0]).length > 12_000, 'as long as a message of the chat');
  fake.answers = [[{ type: 'text', text: 'There are 42 boxes left.' }]];
  assert.deepEqual([(await tryModel(model, 100)).tools, serverModel(model)!.tools], [false, false], 'a number it made up');
});

test('how well a model checks corrections is measured, not supposed', async () => {
  const model = await home();
  fake.answers = Array.from({ length: 40 }, () => [{ type: 'text', text: '<verdict>holds</verdict>' }]);
  await measureJudge(model);
  const { right, total, missed } = serverModel(model)!.judge!;
  assert.ok(total >= 10 && right < total && missed > 0, `${right}/${total}, ${missed} missed`);
  assert.equal(judging(model), null);
  fake.answers = [{ status: 401, body: {} }];
  await measureJudge(model);
  assert.match(judging(model)!.error!, /asks for a key/);
});

test('routes: the key is never sent back, the agents that stay on Claude are named before the change', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerApi } = await import('../src/api.ts');
  const { registerModelServersApi } = await import('../src/api-model-servers.ts');
  const app = Fastify();
  await registerApi(app);
  await registerModelServersApi(app);
  const base = '/api/settings/model-servers';
  fake.key = 'sk-secret-of-mine';
  const added = await app.inject({ method: 'POST', url: base, payload: { name: 'Mine', url: fake.url, key: fake.key } });
  assert.equal(added.statusCode, 200, added.body);
  const chosen = await app.inject({ method: 'PUT', url: `${base}/mine/models`, payload: { name: 'maker/big', price: 'listed' } });
  assert.equal(chosen.statusCode, 200, chosen.body);
  const list = await app.inject({ url: base });
  assert.ok(![added, chosen, list].some((res) => res.body.includes('sk-secret')));
  assert.deepEqual([list.json().servers[0].key, list.json().servers[0].models[0].id], [true, 'mine:maker/big']);

  const overview = (await app.inject({ url: '/api/overview' })).json();
  assert.deepEqual(overview.models.map((group: Json) => group.name), ['Claude', 'OpenAI', 'Mine']);
  const model = (await app.inject({ url: '/api/settings/model' })).json();
  assert.deepEqual([model.web.model, model.web.agents.map((a: Json) => a.id)], ['claude-opus-5-5', ['veille-perso']]);
  // The first screen of the chat follows: it does not offer a search this model cannot do.
  assert.equal(overview.chatWeb, true);
  setGeneralModel('mine:maker/big');
  assert.equal((await app.inject({ url: '/api/overview' })).json().chatWeb, false);
  setGeneralModel(model.model);
  const refused = await app.inject({ method: 'PUT', url: '/api/agents/veille-perso/settings', payload: { ownModel: 'mine:maker/big' } });
  assert.deepEqual([refused.statusCode, /searches the web/.test(refused.body)], [400, true]);
  const removed = await app.inject({ method: 'POST', url: `${base}/mine/models/remove`, payload: { name: 'maker/big' } });
  assert.deepEqual(removed.json().models, []);
  await app.close();
});
