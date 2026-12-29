// The model servers you connect: a program on your machine (Ollama, LM Studio, llama.cpp, vLLM) or another service
// (OpenRouter, DeepSeek). They all answer in the format of the Claude API (/v1/messages), which is Ava's: no translation,
// only what they cannot do is taken out (server-format.ts). You choose the models to offer, each with its price: without
// one, the monthly cap of an agent would protect nothing.
import fs from 'node:fs';
import { isIP } from 'node:net';
import Anthropic from '@anthropic-ai/sdk';
import { costUsd, type Usage } from './cost.ts';
import { db, now, parseJson } from './db.ts';
import { chosenModel } from './hive-settings.ts';
import { listOf, locale, t } from './language.ts';
import { splitModel } from './llm.ts';
import { getAgent } from './registry.ts';
import { fromServer, toServer, type Limits } from './server-format.ts';
import { textOf } from '../sdk.ts';
import type { BetaMessage, ClaudeParams, ModelCall } from './types.ts';
import { deleteSecret, getSecret, setSecret } from './vault.ts';

/** In dollars per million tokens; 0: free. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
}

/** How well a model checks corrections, measured on made-up answers (judge-score.ts). */
export interface JudgeScore {
  right: number;
  total: number;
  /** The broken rules it did not see: the worst mistake. */
  missed: number;
}

export interface ServerModel extends ModelPrice, Limits {
  /** As Ava writes it: “<server>:<name>”. */
  id: string;
  name: string;
  /** The price comes from the list of the server, and follows it. */
  listed: boolean;
  /** The last try: whether it used the tool it was given. Null: never tried. */
  tools: boolean | null;
  judge: JudgeScore | null;
}

export interface ModelServer {
  id: string;
  name: string;
  url: string;
  ollama: boolean;
  models: ServerModel[];
}

/** A model the server says it has. Null: it does not say. */
export interface Offer extends Limits {
  name: string;
  title: string | null;
  price: ModelPrice | null;
  tools: boolean | null;
  /** It runs elsewhere, through the server (the cloud models of Ollama): where. */
  runsAt: string | null;
}

const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

/** An error of a server, already in plain words. */
export class ServerFault extends Error {
  /** The same request may succeed a little later. */
  readonly temporary: boolean;
  /** Only you can repair it: the key, or a server that was removed. */
  readonly refused: boolean;
  readonly statusCode = 400;
  constructor(message: string, { temporary = false, refused = false, cause }: { temporary?: boolean; refused?: boolean; cause?: unknown } = {}) {
    super(message, { cause });
    this.temporary = temporary;
    this.refused = refused;
  }
}

// ---- What is stored
interface ServerRow { id: string; name: string; url: string; ollama: number; prices_at: string | null }
interface ModelRow { server_id: string; name: string; input: number; output: number; cache_read: number; listed: number; context: number | null; max_output: number | null; images: number | null; tools: number | null; judge: string | null }

const flag = (value: number | null) => (value === null ? null : value === 1);
const bit = (value: boolean | null) => (value === null ? null : value ? 1 : 0);
const modelOf = (row: ModelRow): ServerModel => ({
  id: `${row.server_id}:${row.name}`,
  name: row.name,
  input: row.input,
  output: row.output,
  cacheRead: row.cache_read,
  listed: row.listed === 1,
  context: row.context,
  maxOutput: row.max_output,
  images: flag(row.images),
  tools: flag(row.tools),
  judge: parseJson<JudgeScore>(row.judge) ?? null,
});
const serverOf = (row: ServerRow): ModelServer => ({
  id: row.id,
  name: row.name,
  url: row.url,
  ollama: row.ollama === 1,
  models: (db().prepare('SELECT * FROM server_models WHERE server_id = ? ORDER BY name').all(row.id) as unknown as ModelRow[]).map(modelOf),
});

export const listModelServers = (): ModelServer[] => (db().prepare('SELECT * FROM model_servers ORDER BY name').all() as unknown as ServerRow[]).map(serverOf);

export function getModelServer(id: string): ModelServer | undefined {
  const row = db().prepare('SELECT * FROM model_servers WHERE id = ?').get(id) as unknown as ServerRow | undefined;
  return row && serverOf(row);
}

function requiredServer(id: string): ModelServer {
  const server = getModelServer(id);
  if (!server) throw new ServerFault(t('This model server is no longer connected: {id}', { id }), { refused: true });
  return server;
}

/** A model you chose, from the name Ava gives it. */
export function serverModel(model: string): ServerModel | undefined {
  const own = splitModel(model);
  const row = own && (db().prepare('SELECT * FROM server_models WHERE server_id = ? AND name = ?').get(own.server, own.name) as unknown as ModelRow | undefined);
  return row ? modelOf(row) : undefined;
}

/** What a request cost, whoever the model is from. */
export function costOf(model: string, usage: Usage): number {
  if (!splitModel(model)) return costUsd(model, usage);
  // Removed since: only a comparison of the lab can still name it, and it is refused before any call.
  return costUsd(model, usage, serverModel(model) ?? { input: 0, output: 0, cacheRead: 0 });
}

const MAX_HISTORY = 120_000;
/** The size of the history of a conversation, in characters: a model that reads little keeps room for its instructions. */
export function historyLimit(model: string): number {
  const context = serverModel(model)?.context;
  return context ? Math.min(MAX_HISTORY, Math.floor(context * 1.5)) : MAX_HISTORY;
}

// ---- The address and the key
const keyName = (id: string) => `model.${id}.key`;

/** This computer, the local network, or a name that only exists there (Docker, Tailscale). */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const version = isIP(host);
  if (version === 4) return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host);
  if (version === 6) return host === '::1' || /^f[cd]/.test(host);
  return !host.includes('.') || /\.(local|localhost|internal|lan|home|home\.arpa|ts\.net)$/.test(host);
}
const isLoopback = (url: string) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(new URL(url).hostname);

/** In a container, “localhost” is the container itself. */
export const inContainer = (): boolean => fs.existsSync('/.dockerenv') || !!process.env.KUBERNETES_SERVICE_HOST;

/** The address as the SDK wants it: people copy it with /v1, or without http://. */
export function cleanUrl(input: string): string {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    throw badRequest(t('This is not an address: {address}', { address: text }));
  }
  if (url.username || url.password) throw badRequest(t('Put the key in its own field, not in the address.'));
  if (url.protocol === 'http:' && !isPrivateHost(url.hostname)) throw badRequest(t('This address is on the internet: it must start with https, otherwise your messages could be read on the way.'));
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '').replace(/\/v1(\/messages)?$/, '');
}

function slug(name: string): string {
  const base = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-$/, '') || 'server';
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!getModelServer(id)) return id;
  }
}

// ---- Asking a server about itself
interface Target { name: string; url: string; key?: string }
const TIMEOUT_MS = 15_000;

/** The same key under both names: some read it as Claude does, others as OpenAI does. */
const headersOf = ({ key }: Target): Record<string, string> => (key ? { 'x-api-key': key, authorization: `Bearer ${key}` } : {});

async function ask(target: Target, path: string, body?: unknown): Promise<Response> {
  try {
    return await fetch(target.url + path, {
      headers: { ...headersOf(target), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      // A redirect would take the key somewhere you did not choose.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw unreachable(target, error);
  }
}

function unreachable({ name, url }: Target, cause: unknown): ServerFault {
  const lost = isLoopback(url) && inContainer();
  return new ServerFault(
    lost
      ? t('{name} does not answer at {url}: Ava runs in a container, where this address is the container itself. For a program on the same machine, use host.docker.internal instead of localhost.', { name, url })
      : t('{name} does not answer at {url}. Check that it is running, and that Ava can reach this address.', { name, url }),
    { temporary: true, cause },
  );
}
const keyRefused = ({ name, key }: Target, cause?: unknown) =>
  new ServerFault(key ? t('{name} refused the key: check it in Settings.', { name }) : t('{name} asks for a key: add it in Settings.', { name }), { refused: true, cause });

type Json = Record<string, any>;
const count = (value: unknown): number | null => (typeof value === 'number' && value > 0 ? value : null);
/** Dollars per token, written as text (OpenRouter); negative for a model whose price depends on the request. */
function priceIn(pricing: Json | undefined): ModelPrice | null {
  const perMillion = (value: unknown) => (value === undefined || value === null || value === '' ? NaN : Number((Number(value) * 1_000_000).toFixed(6)));
  const [input, output, cacheRead] = [pricing?.prompt, pricing?.completion, pricing?.input_cache_read].map(perMillion) as [number, number, number];
  if (!(input >= 0) || !(output >= 0)) return null;
  return { input, output, cacheRead: cacheRead >= 0 ? cacheRead : input };
}

/** The models of a server, without spending anything. Null: it does not list them, their name has to be typed. */
async function readOffers(target: Target): Promise<{ offers: Offer[] | null; ollama: boolean }> {
  const response = await ask(target, '/v1/models');
  if (response.status === 401 || response.status === 403) throw keyRefused(target);
  const list = response.ok ? ((await response.json().catch(() => null)) as { data?: Json[] } | null)?.data : null;
  if (!Array.isArray(list)) {
    if (response.status >= 500) throw new ServerFault(t('{name} answers with an error ({status}).', { name: target.name, status: response.status }), { temporary: true });
    return { offers: null, ollama: false };
  }
  const offers = list.filter((model) => typeof model.id === 'string').map((model): Offer => {
    const inputs = model.architecture?.input_modalities as string[] | undefined;
    return {
      name: model.id,
      title: typeof model.name === 'string' && model.name !== model.id ? model.name : null,
      price: priceIn(model.pricing),
      context: count(model.top_provider?.context_length) ?? count(model.context_length) ?? count(model.max_model_len),
      maxOutput: count(model.top_provider?.max_completion_tokens),
      images: Array.isArray(inputs) ? inputs.includes('image') : null,
      tools: Array.isArray(model.supported_parameters) ? model.supported_parameters.includes('tools') : null,
      runsAt: null,
    };
  });
  // Only asked at home: nothing to look for on a service of the internet.
  const ollama = isPrivateHost(new URL(target.url).hostname) && (await isOllama(target));
  const all = ollama ? (await Promise.all(offers.map((offer) => detailed(target, offer)))).filter((offer) => offer !== null) : offers;
  // What only turns a text into numbers cannot answer anything.
  return { offers: all.filter((offer) => !/embed|rerank/i.test(offer.name)).sort((a, b) => a.name.localeCompare(b.name)), ollama };
}

async function isOllama(target: Target): Promise<boolean> {
  const body = await ask(target, '/api/version').then((response) => response.json(), () => null).catch(() => null) as Json | null;
  return typeof body?.version === 'string';
}

/** Ollama says what a model can do. Null: it cannot write. */
async function detailed(target: Target, offer: Offer): Promise<Offer | null> {
  const shown = await ask(target, '/api/show', { model: offer.name }).then((response) => (response.ok ? response.json() : null), () => null).catch(() => null) as Json | null;
  const can = shown?.capabilities as string[] | undefined;
  if (!Array.isArray(can)) return offer;
  if (!can.includes('completion')) return null;
  return { ...offer, images: can.includes('vision'), tools: can.includes('tools'), runsAt: typeof shown?.remote_host === 'string' && shown.remote_host ? shown.remote_host.replace(/^https?:\/\//, '').replace(/:\d+$/, '') : null };
}

/** What Ollama really gives this model to read, known only once it is loaded: a setting of Ollama, not of the model. */
async function loadedContext(target: Target, name: string): Promise<number | null> {
  const body = await ask(target, '/api/ps').then((response) => response.json(), () => null).catch(() => null) as { models?: Json[] } | null;
  return count(body?.models?.find((model) => model.name === name || model.model === name)?.context_length);
}

const targetOf = (server: ModelServer): Target => ({ name: server.name, url: server.url, key: getSecret(keyName(server.id)) });

// ---- Connecting, changing, removing
export interface ServerInput {
  name: string;
  url: string;
  /** Undefined: the one already there. Empty: none. */
  key?: string;
}

/** Checks the server before anything is saved: its address, its key, and what it offers. */
export async function connectServer(input: ServerInput, id?: string): Promise<ModelServer> {
  const before = id === undefined ? undefined : requiredServer(id);
  const target: Target = { name: input.name.trim(), url: cleanUrl(input.url), key: (input.key === undefined && before ? getSecret(keyName(before.id)) : input.key?.trim()) || undefined };
  // A key you typed for one address is not sent to another.
  if (before && input.key === undefined && target.key && new URL(before.url).origin !== new URL(target.url).origin) throw badRequest(t('The address changes: type the key again.'));
  await checkKey(target);
  const { ollama } = await readOffers(target);
  const server = before?.id ?? slug(target.name);
  db()
    .prepare(`INSERT INTO model_servers (id, name, url, ollama, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, url = excluded.url, ollama = excluded.ollama`)
    .run(server, target.name, target.url, ollama ? 1 : 0, now());
  if (target.key) setSecret(keyName(server), target.key);
  else deleteSecret(keyName(server));
  return getModelServer(server)!;
}

export const hasKey = (id: string): boolean => !!getSecret(keyName(id));

/** The list of OpenRouter is public: it says nothing about the key, which has its own address. */
async function checkKey(target: Target): Promise<void> {
  if (new URL(target.url).hostname !== 'openrouter.ai') return;
  const { status } = await ask(target, '/v1/key');
  if (status === 401 || status === 403) throw keyRefused(target);
}

const DAY_MS = 24 * 3600 * 1000;
/** Does it answer, with this key? Free. The prices that follow its list are read again once a day. */
export async function testServer(id: string): Promise<void> {
  const server = requiredServer(id);
  const target = targetOf(server);
  await checkKey(target);
  const response = await ask(target, '/v1/models');
  if (response.status === 401 || response.status === 403) throw keyRefused(target);
  if (response.status >= 500) throw new ServerFault(t('{name} answers with an error ({status}).', { name: server.name, status: response.status }), { temporary: true });
  const { prices_at: at } = db().prepare('SELECT prices_at FROM model_servers WHERE id = ?').get(id) as { prices_at: string | null };
  if (server.models.some((model) => model.listed) && (!at || Date.now() - Date.parse(at) > DAY_MS)) await offersOf(id);
}

/** The models you can choose, and the prices of those you chose, brought up to date. */
export async function offersOf(id: string): Promise<Offer[] | null> {
  const server = requiredServer(id);
  const { offers } = await readOffers(targetOf(server));
  const update = db().prepare('UPDATE server_models SET input = ?, output = ?, cache_read = ? WHERE server_id = ? AND name = ? AND listed = 1');
  for (const { name, price } of offers ?? []) if (price) update.run(price.input, price.output, price.cacheRead, id, name);
  db().prepare('UPDATE model_servers SET prices_at = ? WHERE id = ?').run(now(), id);
  return offers;
}

/** listed: the one the server gives. Otherwise what you pay, in dollars per million tokens (0: nothing). */
export type PriceChoice = 'listed' | { input: number; output: number };

export async function chooseModel(id: string, name: string, choice: PriceChoice): Promise<ServerModel> {
  const server = requiredServer(id);
  const { offers } = await readOffers(targetOf(server));
  const offer = offers?.find((o) => o.name === name);
  if (offers && !offer) throw badRequest(t('{server} does not have the model {name}.', { server: server.name, name }));
  const price = choice === 'listed' ? offer?.price : { ...choice, cacheRead: choice.input };
  if (!price) throw badRequest(t('Say what {name} costs: without a price, the monthly cap of your agents would protect nothing.', { name }));
  db()
    .prepare(`INSERT INTO server_models (server_id, name, input, output, cache_read, listed, context, max_output, images, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (server_id, name) DO UPDATE SET input = excluded.input, output = excluded.output, cache_read = excluded.cache_read, listed = excluded.listed,
        context = coalesce(excluded.context, context), max_output = excluded.max_output, images = excluded.images`)
    .run(id, name, price.input, price.output, price.cacheRead, choice === 'listed' ? 1 : 0, offer?.context ?? null, offer?.maxOutput ?? null, bit(offer?.images ?? null), now());
  return serverModel(`${id}:${name}`)!;
}

/** Those that would stop working: the agents that chose one of these models, and the general model. */
function refuseIfUsed(models: ServerModel[]): void {
  const ids = models.map((model) => model.id);
  const users = (db().prepare('SELECT agent_id, model FROM agent_settings WHERE model IS NOT NULL').all() as Array<{ agent_id: string; model: string }>)
    .filter(({ agent_id, model }) => ids.includes(model) && getAgent(agent_id))
    .map(({ agent_id }) => getAgent(agent_id)?.def?.name ?? agent_id);
  if (ids.includes(chosenModel() ?? '')) users.unshift(t('the general model'));
  if (users.length > 0) throw badRequest(t('Still used by {users}: choose another model there first.', { users: listOf(users) }));
}

export function removeModel(id: string, name: string): void {
  refuseIfUsed(requiredServer(id).models.filter((model) => model.name === name));
  db().prepare('DELETE FROM server_models WHERE server_id = ? AND name = ?').run(id, name);
}

export function removeServer(id: string): void {
  refuseIfUsed(requiredServer(id).models);
  db().prepare('DELETE FROM model_servers WHERE id = ?').run(id);
  deleteSecret(keyName(id));
}

export function saveJudgeScore(model: string, score: JudgeScore): void {
  const own = splitModel(model);
  if (own) db().prepare('UPDATE server_models SET judge = ? WHERE server_id = ? AND name = ?').run(JSON.stringify(score), own.server, own.name);
}

// ---- The call
/** One client per address and key. */
const clients = new Map<string, Anthropic>();
function clientOf(target: Target): Anthropic {
  const id = `${target.url}\n${target.key ?? ''}`;
  let client = clients.get(id);
  if (!client) {
    // A key is always given, even a made-up one: without it, the SDK would send the one of Claude found in the environment.
    client = new Anthropic({ baseURL: target.url, apiKey: target.key ?? 'none', defaultHeaders: headersOf(target), maxRetries: 1, fetchOptions: { redirect: 'error' } });
    clients.set(id, client);
  }
  return client;
}

/** The models that refused to be told how much to think: not asked again until the next start. */
const plain = new Set<string>();

/** Always as a stream: a small machine can take minutes, and a connection where nothing happens gets cut. */
export const callServer: ModelCall = async (params, signal, onText) => {
  const own = splitModel(params.model)!;
  const server = requiredServer(own.server);
  const model = serverModel(params.model);
  if (!model) throw new ServerFault(t('{server} no longer offers the model {name}: choose another one.', { server: server.name, name: own.name }), { refused: true });
  const target = targetOf(server);
  const send = async (request: ReturnType<typeof toServer>): Promise<Anthropic.Messages.Message> => {
    const stream = clientOf(target).messages.stream(request, { signal });
    if (onText) stream.on('streamEvent', (_event, snapshot) => onText(textOf(snapshot as unknown as BetaMessage)));
    return Object.assign(await stream.finalMessage(), { _request_id: stream.request_id ?? null });
  };
  const request = toServer(params, own.name, model);
  const { thinking: _thinking, output_config: _effort, ...bare } = request;
  let answer: Anthropic.Messages.Message;
  try {
    answer = await send(plain.has(model.id) ? bare : request).catch((error: unknown) => {
      if (plain.has(model.id) || !(error instanceof Anthropic.BadRequestError) || !/think|reason|effort|output_config|adaptive/i.test(error.message)) throw error;
      plain.add(model.id);
      return send(bare);
    });
  } catch (error) {
    throw signal.aborted ? error : faultOf(error, target, model, server.ollama);
  }
  if (server.ollama) await checkContext(target, model, answer.usage);
  if ((answer.stop_reason as string) === 'model_context_window_exceeded') throw tooLong(own.name, model.context, server.ollama);
  const message = fromServer(answer, params);
  if (!message) throw new ServerFault(t('{model} answered nothing. A small model does that when a request is too much for it: try again, or choose another one.', { model: own.name }));
  return message;
};

/**
 * Ollama cuts a request that is too long without an error, starting with the beginning: the instructions of the agent.
 * The count it gives then is exactly what the model can read. Better no answer than one that ignored its role.
 */
async function checkContext(target: Target, model: ServerModel, usage: Usage): Promise<void> {
  const context = await loadedContext(target, model.name);
  if (!context) return;
  const own = splitModel(model.id)!;
  if (context !== model.context) db().prepare('UPDATE server_models SET context = ? WHERE server_id = ? AND name = ?').run(context, own.server, own.name);
  if ((usage?.input_tokens ?? 0) + (usage?.output_tokens ?? 0) >= context) throw tooLong(model.name, context, true);
}

const tooLong = (model: string, context: number | null, ollama: boolean) =>
  new ServerFault(
    [
      context
        ? t('This request is longer than what {model} can read at once ({context} tokens): its beginning, the instructions, would have been lost.', { model, context: context.toLocaleString(locale()) })
        : t('This request is longer than what {model} can read at once.', { model }),
      ollama ? t('In the settings of Ollama, raise the context length to 32,000 or more (OLLAMA_CONTEXT_LENGTH), or choose another model.') : t('Raise its context length on the server, or choose another model.'),
    ].join(' '),
  );

/** The error of a server, in plain words. */
function faultOf(error: unknown, target: Target, model: ServerModel, ollama: boolean): Error {
  if (error instanceof ServerFault) return error;
  const { name } = target;
  if (error instanceof Anthropic.APIConnectionError) return unreachable(target, error);
  if (error instanceof Anthropic.APIError && error.status !== undefined) {
    const status = error.status as number;
    if (status === 401 || status === 403) return keyRefused(target, error);
    if (status === 402) return new ServerFault(t('Your {name} account has no credit left: add some, then try again.', { name }), { cause: error });
    // The message of the SDK repeats the status, and holds the whole answer when it does not recognize it.
    const { error: inner, message } = (error.error ?? {}) as { error?: { message?: unknown } | string; message?: unknown };
    const said = String([typeof inner === 'object' ? inner?.message : inner, message].find((m) => typeof m === 'string') ?? error.message);
    if (status === 413 || (status === 400 && /too long|context (length|window|size)|exceeds?.{0,40}context/i.test(said))) return tooLong(model.name, model.context, ollama);
    return new ServerFault(t('{name} ({status}): {message}', { name, status, message: said.slice(0, 500) }), { temporary: status === 429 || status >= 500, cause: error });
  }
  // The SDK did not get a whole answer: the server stopped in the middle, or does not speak this format.
  if (error instanceof Anthropic.AnthropicError) return new ServerFault(t('{name} did not finish its answer: {message}', { name, message: error.message.slice(0, 300) }), { temporary: true, cause: error });
  return error instanceof Error ? error : new Error(String(error));
}

// ---- Trying a model
export interface Trial {
  /** It used the tool it was given, with the right parameter, then its result. */
  tools: boolean;
  seconds: number;
  cost: number;
  context: number | null;
  answer: string;
}

/**
 * A made-up task with a tool, as long as a real message of the chat (size, in characters): whether the model can work
 * for an agent, in Ava's language, and how fast. Nothing of yours is in it.
 */
export async function tryModel(model: string, size: number): Promise<Trial> {
  const own = splitModel(model)!;
  const left = 100 + Math.floor(Math.random() * 800);
  const item = t('screws');
  const others = t('paint, rope, nails, lamps, hinges, gloves, brushes').split(', ');
  const shelves: string[] = [];
  for (let n = 1, length = 0; length < size; n++) {
    const line = t('- Shelf {number}: {item}, checked on day {day}.', { number: n, item: others[n % others.length]!, day: (n * 37) % 365 });
    shelves.push(line);
    length += line.length + 1;
  }
  const request: ClaudeParams = {
    model,
    max_tokens: 4_000,
    system: t('You help the owner of a hardware shop. The number of boxes left is not written below: only the tool knows it.\n\n# The shelves\n{shelves}', { shelves: shelves.join('\n') }),
    tools: [{
      name: 'stock_level',
      description: t('Returns how many boxes of an item are left in the shop.'),
      input_schema: { type: 'object', properties: { item: { type: 'string', description: t('The name of the item') } }, required: ['item'] },
    }],
    messages: [{ role: 'user', content: t('How many boxes of {item} are left? Answer in one short sentence.', { item }) }],
    thinking: { type: 'adaptive' },
    output_config: { effort: 'low' },
  };
  const signal = AbortSignal.timeout(10 * 60_000);
  const started = performance.now();
  const first = await callServer(request, signal);
  let cost = costOf(model, first.usage);
  let answer = textOf(first);
  const call = first.content.find((block) => block.type === 'tool_use');
  let tools = false;
  // “screw” or “screws”: both would find it.
  if (call?.name === 'stock_level' && JSON.stringify(call.input).toLowerCase().includes(item.slice(0, 5))) {
    const results = first.content.flatMap((block) => (block.type === 'tool_use' ? [{ type: 'tool_result' as const, tool_use_id: block.id, content: String(left) }] : []));
    const second = await callServer({ ...request, messages: [...request.messages, { role: 'assistant', content: first.content }, { role: 'user', content: results }] }, signal);
    cost += costOf(model, second.usage);
    answer = textOf(second);
    tools = answer.includes(String(left));
  }
  db().prepare('UPDATE server_models SET tools = ? WHERE server_id = ? AND name = ?').run(tools ? 1 : 0, own.server, own.name);
  return { tools, seconds: Math.round((performance.now() - started) / 100) / 10, cost, context: serverModel(model)?.context ?? null, answer: answer.slice(0, 500) };
}
