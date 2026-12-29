// The model servers you connect (src/core/model-servers.ts): the form, the models you choose there with their price, and
// what a try says of them. In Settings → Models and data, and in the first steps.
import { useEffect, useState, type FormEvent } from 'react';
import { modelServersApi, type JudgeScore, type ModelOffer, type ModelPrice, type ModelServer, type ModelTrial, type ServerModel } from './api';
import { decimal, dollars, ErrorBox, Icon, Setting, usd, useData, useSaver } from './lib';
import { locale, t, tn, tr } from './language';
import { modelName } from './models';

// ---- Words
const amount = (n: number) => dollars(n.toLocaleString(locale(), { maximumFractionDigits: 4 }));
const isFree = ({ input, output }: ModelPrice) => input === 0 && output === 0;
const priceText = (price: ModelPrice) =>
  isFree(price) ? t('Free') : t('{input} read, {output} written, per million tokens', { input: amount(price.input), output: amount(price.output) });
const contextText = (context: number) => t('reads {n} tokens at once', { n: context.toLocaleString(locale()) });
/** Below this, the notebook and the tools of an agent leave no room for its work. */
const SMALL = 16_000;
/** As demanding as for Claude (scripts/check-judge.ts): nine out of ten, and no broken rule taken for one that holds. */
export const isReliable = ({ right, total, missed }: JudgeScore) => missed === 0 && right >= total * 0.9;

// ---- The form
const PRESETS = [
  { id: 'ollama', name: 'Ollama', port: 11434 },
  { id: 'lm-studio', name: 'LM Studio', port: 1234 },
  { id: 'openrouter', name: 'OpenRouter', url: 'https://openrouter.ai/api', keys: 'https://openrouter.ai/settings/keys' },
  { id: 'deepseek', name: 'DeepSeek', url: 'https://api.deepseek.com/anthropic', keys: 'https://platform.deepseek.com/api_keys' },
] as const;

/** container: Ava runs in one, where localhost is not the machine. server: the one to change. */
export function ServerForm({ container, server, onSaved }: { container: boolean; server?: ModelServer; onSaved: (server: ModelServer) => void }) {
  const [kind, setKind] = useState<string>(server ? 'other' : 'ollama');
  const preset = PRESETS.find((p) => p.id === kind);
  const addressOf = (p: (typeof PRESETS)[number]) => ('url' in p ? p.url : `http://${container ? 'host.docker.internal' : 'localhost'}:${p.port}`);
  const [name, setName] = useState(server?.name ?? '');
  const [url, setUrl] = useState(server?.url ?? addressOf(PRESETS[0]));
  const [key, setKey] = useState('');
  const { busy, run, feedback } = useSaver(() => setKey(''));
  const choose = (id: string) => {
    const next = PRESETS.find((p) => p.id === id);
    setKind(id);
    setUrl(next ? addressOf(next) : '');
  };
  const input = { name: (preset?.name ?? name).trim(), url: url.trim(), ...(key.trim() ? { key: key.trim() } : {}) };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => onSaved(await (server ? modelServersApi.update(server.id, input) : modelServersApi.add(input))), server ? t('Checked and saved.') : '');
  };
  const paid = preset && 'keys' in preset;
  return (
    <form className="server-form" onSubmit={submit}>
      {!server && (
        <label className="field">
          <span>{t('Which one')}</span>
          <select value={kind} disabled={busy} onChange={(e) => choose(e.target.value)}>
            <optgroup label={t('On your machine')}>
              <option value="ollama">Ollama</option>
              <option value="lm-studio">LM Studio</option>
            </optgroup>
            <optgroup label={t('Another service')}>
              <option value="openrouter">OpenRouter</option>
              <option value="deepseek">DeepSeek</option>
            </optgroup>
            <option value="other">{t('Another one (llama.cpp, vLLM…)')}</option>
          </select>
        </label>
      )}
      {!preset && (
        <label className="field">
          <span>{t('Its name')}</span>
          <input value={name} maxLength={40} required onChange={(e) => setName(e.target.value)} />
        </label>
      )}
      <label className="field">
        <span>{t('Its address')}</span>
        <input value={url} inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} required placeholder="http://localhost:8080" onChange={(e) => setUrl(e.target.value)} />
      </label>
      <label className="field">
        <span>{paid ? t('Your {name} key', { name: preset.name }) : server?.key ? t('A new key, if it changes') : t('Its key, if it asks for one')}</span>
        <input type="password" autoComplete="off" value={key} required={paid} onChange={(e) => setKey(e.target.value)} />
      </label>
      <p className="muted small">
        {paid
          ? tr('Create it at <a>{site}</a>. Ava encrypts it, never shows it again, and sends it to this address only.', { site: new URL(preset.keys).hostname, a: (x) => <a href={preset.keys} target="_blank" rel="noreferrer">{x}</a> })
          : kind === 'ollama' && !server
            ? t('Ollama gives its models little to read at first, too little for an agent. In its settings, raise the context length to 32,000 or more if your machine allows it.')
            : t('Any server that speaks the format of the Claude API (/v1/messages) works.')}
      </p>
      <div className="row">
        <button type="submit" className="primary" disabled={busy || !input.name || !input.url}>{busy ? t('Checking…') : server ? t('Save') : t('Connect it')}</button>
        {feedback}
      </div>
    </form>
  );
}

// ---- The models
/** What it costs: nothing at home, or a price to type when the server does not give it. */
function PriceForm({ name, atHome, busy, onChoose, onCancel }: { name: string; atHome: boolean; busy: boolean; onChoose: (price: { input: number; output: number }) => void; onCancel: () => void }) {
  const [input, setInput] = useState('');
  const [output, setOutput] = useState('');
  const field = (label: string, value: string, set: (value: string) => void) => (
    <label className="field">
      <span>{label}</span>
      <input type="number" inputMode="decimal" min="0" step="any" value={value} onChange={(e) => set(e.target.value)} />
    </label>
  );
  return (
    <div className="model-price">
      <p>{t('What does {name} cost you? The monthly cap of your agents counts on it.', { name })}</p>
      <div className="row">
        <button className={atHome ? 'primary' : ''} disabled={busy} onClick={() => onChoose({ input: 0, output: 0 })}>{t('Nothing')}</button>
        <button className="ghost" disabled={busy} onClick={onCancel}>{t('Cancel')}</button>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); onChoose({ input: Number(input), output: Number(output) }); }}>
        <div className="field-pair">
          {field(t('Dollars per million tokens read'), input, setInput)}
          {field(t('Dollars per million tokens written'), output, setOutput)}
        </div>
        <button type="submit" disabled={busy || input === '' || output === ''}>{t('Add at this price')}</button>
      </form>
    </div>
  );
}

const SHOWN = 8;

/** The models of the server you have not chosen yet. A long list (OpenRouter has hundreds) is searched, not scrolled. */
function AddModel({ server, onChange }: { server: ModelServer; onChange: () => void }) {
  const { data, error, loading } = useOffers(server);
  const [query, setQuery] = useState('');
  const [pricing, setPricing] = useState<string>();
  const { busy, run, feedback } = useSaver(() => { setPricing(undefined); setQuery(''); onChange(); });
  const add = (name: string, price: 'listed' | { input: number; output: number }) => run(() => modelServersApi.choose(server.id, name, price), '');
  if (loading) return <p className="muted small">{t('Reading its models…')}</p>;
  if (!data) return <ErrorBox message={error} />;
  const chosen = new Set(server.models.map((model) => model.name));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const offers = (data.offers ?? []).filter((offer) => !chosen.has(offer.name));
  const found = offers.filter((offer) => words.every((word) => `${offer.name} ${offer.title ?? ''}`.toLowerCase().includes(word)));
  const atHome = !server.url.startsWith('https://');
  const price = (name: string) => <PriceForm name={name} atHome={atHome} busy={busy} onChoose={(price) => void add(name, price)} onCancel={() => setPricing(undefined)} />;

  if (!data.offers) {
    return (
      <div className="model-add">
        <h3>{t('Add a model')}</h3>
        <label className="field">
          <span>{t('This server does not list its models: type the name of one.')}</span>
          <input value={query} autoCapitalize="off" spellCheck={false} onChange={(e) => { setQuery(e.target.value); setPricing(undefined); }} />
        </label>
        {query.trim() && price(query.trim())}
        {feedback}
      </div>
    );
  }
  return (
    <div className="model-add">
      <h3>{t('Add a model')}</h3>
      {offers.length > SHOWN && (
        <input type="search" aria-label={t('Search among its models')} placeholder={tn(offers.length, 'Search among {n} model', 'Search among {n} models')} value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      {found.length === 0 ? (
        <p className="muted small">{offers.length ? t('No model with this name.') : server.models.length ? t('You have them all.') : t('This server has no model yet: download one there first.')}</p>
      ) : (
        <ul className="model-list">
          {found.slice(0, SHOWN).map((offer) => (
            <li key={offer.name}>
              <div className="model-line">
                <span>
                  <strong>{offer.name}</strong>
                  <OfferFacts offer={offer} />
                </span>
                {pricing !== offer.name && <button disabled={busy} onClick={() => (offer.price ? void add(offer.name, 'listed') : setPricing(offer.name))}>{t('Add')}</button>}
              </div>
              {pricing === offer.name && price(offer.name)}
            </li>
          ))}
        </ul>
      )}
      {found.length > SHOWN && <p className="muted small">{tn(found.length - SHOWN, 'And {n} other: search to see it.', 'And {n} others: search to see them.')}</p>}
      {feedback}
    </div>
  );
}

function useOffers(server: ModelServer) {
  const [state, setState] = useState<{ data?: { offers: ModelOffer[] | null }; error?: string; loading: boolean }>({ loading: true });
  useEffect(() => {
    let left = false;
    setState({ loading: true });
    modelServersApi.offers(server.id).then((data) => !left && setState({ data, loading: false }), (e: Error) => !left && setState({ error: e.message, loading: false }));
    return () => {
      left = true;
    };
  }, [server.id, server.url]);
  return state;
}

function OfferFacts({ offer }: { offer: ModelOffer }) {
  const facts = [offer.price && priceText(offer.price), offer.context && contextText(offer.context), offer.images && t('sees images')].filter(Boolean);
  return (
    <>
      {facts.length > 0 && <small>{facts.join(' · ')}</small>}
      {offer.runsAt && <small className="honey">{t('Runs at {site}, not on your machine', { site: offer.runsAt })}</small>}
      {offer.tools === false && <small className="honey">{t('Cannot use tools: it can answer, but not work for an agent')}</small>}
    </>
  );
}

/** A model you chose: its price, what is known of it, and a try. */
function ChosenModel({ server, model, onChange }: { server: ModelServer; model: ServerModel; onChange: () => void }) {
  const { busy, run, feedback } = useSaver(onChange);
  const [trial, setTrial] = useState<ModelTrial>();
  const [trying, setTrying] = useState(false);
  const attempt = async () => {
    setTrying(true);
    setTrial(undefined);
    await run(async () => setTrial(await modelServersApi.tryModel(server.id, model.name)), '');
    setTrying(false);
  };
  const { judging, judge } = model;
  const measuring = !!judging && !judging.error;
  const facts = [priceText(model) + (model.listed ? t(', from its list') : ''), model.context && contextText(model.context), model.images && t('sees images')].filter(Boolean);
  return (
    <li>
      <div className="model-line">
        <span>
          <strong>{model.name}</strong>{' '}
          {model.tools !== null && <span className={`badge ${model.tools ? 'ok' : 'honey'}`}>{model.tools ? t('Uses tools') : t('No tools')}</span>}
          <small>{facts.join(' · ')}</small>
          {server.ollama && model.context !== null && model.context < SMALL && (
            <small className="honey">{t('That is little for an agent: raise the context length in the settings of Ollama, to 32,000 if your machine allows it.')}</small>
          )}
        </span>
        <span className="row">
          <button disabled={busy} onClick={() => void attempt()}>{trying ? t('Trying…') : t('Try##a model')}</button>
          <button className="ghost" disabled={busy} aria-label={t('Remove {name}', { name: model.name })} onClick={() => run(() => modelServersApi.removeModel(server.id, model.name), '')}>{t('Remove')}</button>
        </span>
      </div>
      {trying && <p className="muted small">{t('Ava gives it a made-up task with a tool, as long as a real message. On your machine, the first answer can take a minute or two.')}</p>}
      {trial && (
        <p className="small" role="status">
          {trial.tools
            ? t('It used the tool and gave the right answer, in {seconds} s.', { seconds: decimal(trial.seconds) })
            : t('It did not use the tool properly ({seconds} s): it can answer you, but do not count on it to work for an agent.', { seconds: decimal(trial.seconds) })}
          {trial.cost > 0 && ` ${t('This try cost {cost}.', { cost: usd(trial.cost) })}`}
        </p>
      )}
      <p className="muted small model-judge">
        {measuring ? (
          t('Checking how it judges: {done} of {total}…', { done: judging.done, total: judging.total })
        ) : (
          <>
            {judge && (isReliable(judge)
              ? t('Checks your corrections well: right {right} times out of {total}.', { ...judge })
              : <span className="honey">{t('Not reliable to check your corrections: right {right} times out of {total}, {missed} mistakes not seen.', { ...judge })}</span>)}{' '}
            {judging?.error && <span className="bad-text">{judging.error}</span>}{' '}
            <button className="link" disabled={busy} onClick={() => run(() => modelServersApi.judge(server.id, model.name), '')}>{judge ? t('Measure again') : t('Measure how well it checks corrections')}</button>
          </>
        )}
      </p>
      {feedback}
    </li>
  );
}

export function ServerModels({ server, onChange }: { server: ModelServer; onChange: () => void }) {
  return (
    <>
      {server.models.length > 0 && (
        <ul className="model-list">
          {server.models.map((model) => <ChosenModel key={model.id} server={server} model={model} onChange={onChange} />)}
        </ul>
      )}
      <AddModel server={server} onChange={onChange} />
    </>
  );
}

// ---- Settings → Models and data
export function ModelServerRows({ onChange }: { onChange: () => void }) {
  const [refresh, setRefresh] = useState<number>();
  const { data, reload } = useData(modelServersApi.list, [], refresh);
  const [added, setAdded] = useState<string>();
  // The measure runs in the background, for a few minutes.
  const measuring = data?.servers.some((server) => server.models.some((model) => model.judging && !model.judging.error));
  useEffect(() => setRefresh(measuring ? 2000 : undefined), [measuring]);
  if (!data) return null;
  const changed = () => {
    void reload();
    onChange();
  };
  return (
    <>
      {data.servers.map((server) => (
        <Setting
          key={server.id}
          id={`setting-server-${server.id}`}
          name={server.name}
          state={server.models.length ? 'ok' : 'honey'}
          info={server.models.length ? t('{models}, at {url}', { models: server.models.map((model) => model.name).join(', '), url: server.url }) : t('Connected: choose the models to use')}
          defaultOpen={added === server.id}
        >
          <ServerModels server={server} onChange={changed} />
          <ServerActions server={server} container={data.container} onChange={changed} />
        </Setting>
      ))}
      {/* Closed again once a server is connected: a new row, with its own form. */}
      <Setting key={`new-${data.servers.length}`} id="setting-server-new" name={t('Another server')} info={t('Models on your machine (Ollama, LM Studio…), or from another service (OpenRouter, DeepSeek…)')}>
        <ServerForm container={data.container} onSaved={(server) => { setAdded(server.id); changed(); }} />
      </Setting>
    </>
  );
}

function ServerActions({ server, container, onChange }: { server: ModelServer; container: boolean; onChange: () => void }) {
  const [editing, setEditing] = useState(false);
  const { busy, run, feedback } = useSaver(onChange);
  return (
    <>
      {editing && <ServerForm container={container} server={server} onSaved={() => { setEditing(false); onChange(); }} />}
      <div className="row model-server-actions">
        {!editing && <button disabled={busy} onClick={() => setEditing(true)}>{t('Change the address or the key')}</button>}
        {editing && <button className="ghost" onClick={() => setEditing(false)}>{t('Cancel')}</button>}
        <button className="ghost" disabled={busy} onClick={() => run(() => modelServersApi.remove(server.id), '')}>{t('Disconnect')}</button>
        {feedback}
      </div>
    </>
  );
}

// ---- What a model without the web changes
/** Before the general model changes to one of your servers: who loses the web, and who stays on another model. */
export function WebNotice({ name, web, busy, onConfirm, onCancel }: { name: string; web: { model: string | null; agents: Array<{ name: string }> }; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  const agents = web.agents.map((agent) => agent.name).join(', ');
  return (
    <div className="start-note" role="status">
      <Icon name="info" />
      <div className="web-notice">
        <p>{t('{name} cannot search the web. The chat will do without it, and say so when an answer needs it.', { name })}</p>
        {agents && (
          <p>
            {web.model
              ? t('These agents search the web, so they stay on {model}: {agents}.', { model: modelName(web.model), agents })
              : t('These agents search the web, and will stop working without a Claude or OpenAI key: {agents}.', { agents })}
          </p>
        )}
        <div className="row">
          <button className="primary" disabled={busy} onClick={onConfirm}>{t('Use {name}', { name })}</button>
          <button className="ghost" disabled={busy} onClick={onCancel}>{t('Cancel')}</button>
        </div>
      </div>
    </div>
  );
}
