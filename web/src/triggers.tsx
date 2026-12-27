// What starts an agent or a scenario on its own, in addition to the schedule: a watched tool, or an external call.
import { useState, type ReactNode } from 'react';
import { api, type HookInfo, type Settings, type WatchFilter, type WatchState } from './api';
import { ago, ErrorBox, Setting, useData, useSaver } from './lib';
import { t, tr } from './language';

const outcomeText = (who: string): Record<WatchState['outcome'], string> => ({
  reference: t('first result kept as the reference: {who} will run at the next change', { who }),
  rien: t('nothing new'),
  lance: t('something new, {who} was started', { who }),
  occupe: t('something new, but {who} was already working: retried at the next check', { who }),
  plafond: t('something new, but {who} has reached its spending cap: kept for later', { who }),
  erreur: t('the tool failed'),
});

/**
 * Only when there is something new: at each due time, Ava herself calls a read-only tool of the agent (without Claude,
 * so at no cost) and only starts the agent if the result has changed since the previous check.
 */
export function WatchSettings({
  agentId,
  check: runCheck,
  scenario,
  watch,
  input,
  unsaved,
  onChange,
  onInput,
}: {
  /** The agent whose tool Ava calls. */
  agentId: string;
  /** “Check now”; absent: not saved yet. */
  check?: () => Promise<WatchState>;
  /** For a scenario: its last check, and the choice of the agent that lends its tool. */
  scenario?: { state: WatchState | null; picker: ReactNode };
  watch: Settings['watch'];
  input: string;
  unsaved: boolean;
  onChange: (watch: Settings['watch']) => void;
  onInput: (input: string) => void;
}) {
  const { data, reload } = useData(() => api.watch(agentId), [agentId]);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  const tools = data?.tools ?? [];
  const tool = tools.find((t) => t.name === watch?.tool);
  const state = scenario ? scenario.state : data?.state;
  const who = scenario ? t('the scenario') : t('the agent');
  let inputError: string | undefined;
  try {
    JSON.parse(input || '{}');
  } catch {
    inputError = t('Not valid JSON.');
  }

  async function check() {
    setChecking(true);
    setError(undefined);
    try {
      await runCheck!();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setChecking(false);
    reload();
  }

  return (
    <div className="field">
      <label className="switch">
        <input
          type="checkbox"
          checked={!!watch}
          disabled={!watch && tools.length === 0 && !scenario}
          onChange={(e) => onChange(e.target.checked ? { tool: tools[0]?.name ?? '', input: {} } : null)}
        />
        <span className="switch-track" aria-hidden />
        <span>
          {t('Only when there is something new')}
          <small>
            {tools.length === 0 && !watch && !scenario
              ? t('First enable a read tool in the Tools tab (e.g. Runalyze): Ava will call it at each check.')
              : t('At each check, Ava calls a tool directly (without a model, so at no cost) and only starts {who} if the result has changed.', { who })}
          </small>
        </span>
      </label>
      {watch && (
        <div className="setup watch">
          {scenario?.picker}
          <label className="field">
            <span>{t('Tool to watch')}</span>
            <select value={watch.tool} onChange={(e) => onChange({ ...watch, tool: e.target.value })} required>
              {!watch.tool && <option value="">{data && tools.length === 0 ? t('No read tool: enable one for this agent') : t('Choose a tool…')}</option>}
              {!tool && watch.tool && <option value={watch.tool}>{t('{tool} (no longer available)', { tool: watch.tool })}</option>}
              {tools.map((tool) => (
                <option key={tool.name} value={tool.name}>
                  {tool.name}
                </option>
              ))}
            </select>
            {tool && <small className="muted">{tool.description}</small>}
          </label>
          <label className="field">
            <span>{t('Parameters (JSON)')}</span>
            <input
              className="mono"
              value={input}
              placeholder="{}"
              onChange={(e) => onInput(e.target.value)}
              // In a form, unreadable parameters prevent saving.
              ref={(element) => element?.setCustomValidity(inputError ?? '')}
            />
            {inputError ? (
              <small className="bad-text">{inputError}</small>
            ) : (
              tool &&
              tool.params.length > 0 && (
                <small className="muted">
                  {tr('Available: {params}. Prefer parameters that return the latest items (e.g. <code>{"limit": 1}</code>), without fixed dates.', { params: tool.params.map((p) => p.name).join(', '), code: (x) => <code>{x}</code> })}
                </small>
              )
            )}
          </label>
          <WatchConditions filter={watch.filter} change={filter => onChange({ ...watch, filter })} />
          <div className="watch-state">
            <span>
              {state ? (
                <>
                  {t('Last check {checkedAt}: {who}', { checkedAt: ago(state.checkedAt), who: outcomeText(who)[state.outcome] })}
                  {state.outcome === 'lance' && state.runId && (
                    <>
                      {' '}
                      (<a href={`#/${scenario ? 'scenario-runs' : 'runs'}/${state.runId}`}>{t('run no. {runId}', { runId: state.runId })}</a>)
                    </>
                  )}
                  {state.outcome === 'erreur' && state.message && <span className="bad-text"> : {state.message}</span>}.
                </>
              ) : (
                t('Not checked yet.')
              )}
            </span>
            <button type="button" onClick={check} disabled={checking || unsaved || !runCheck} title={unsaved ? t('Save the settings first') : undefined}>
              {checking ? t('Checking…') : t('Check now')}
            </button>
          </div>
          {unsaved && <small className="muted">{t('Save the settings to check with this tool.')}</small>}
          <ErrorBox message={error} />
        </div>
      )}
    </div>
  );
}

/** The external call of an agent or a scenario: its address and its key. children: what the call does. */
export function HookSetting({
  id,
  url,
  load,
  create: createKey,
  remove: removeKey,
  children,
}: {
  id: string;
  url: string;
  load: () => Promise<{ hook: HookInfo | null }>;
  create: () => Promise<{ token: string }>;
  remove: () => Promise<unknown>;
  children: ReactNode;
}) {
  const { data, reload } = useData(load, [url]);
  // The key, shown only once, right after it is created.
  const [key, setKey] = useState<string>();
  const [copied, setCopied] = useState<'adresse' | 'cle'>();
  const { busy, run, feedback } = useSaver(() => void reload());
  const hook = data?.hook ?? null;
  const create = () =>
    run(async () => {
      setKey((await createKey()).token);
      setCopied(undefined);
    }, t('Key created.'));
  const remove = () =>
    run(async () => {
      await removeKey();
      setKey(undefined);
    }, t('Key disabled.'));
  const copy = async (what: 'adresse' | 'cle', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch {
      // Clipboard refused: the text can still be selected by hand.
    }
  };
  return (
    <Setting
      id={id}
      state={hook ? 'ok' : 'neutre'}
      name={t('External call')}
      info={hook ? t('Key active, {extra}', { extra: hook.lastUsedAt ? t('used {lastUsedAt}', { lastUsedAt: ago(hook.lastUsedAt) }) : t('never used') }) : t('Disabled')}
    >
      <p className="muted small">
        {children}
      </p>
      {(hook || key) && (
        <div className="row">
          <input className="mono wide-input" readOnly value={url} onFocus={(e) => e.target.select()} aria-label={t('Address')} />
          <button onClick={() => copy('adresse', url)}>{copied === 'adresse' ? t('Copied') : t('Copy the address')}</button>
        </div>
      )}
      {key && (
        <>
          <div className="row">
            <input className="mono wide-input" readOnly value={key} onFocus={(e) => e.target.select()} aria-label={t('API key')} />
            <button onClick={() => copy('cle', key)}>{copied === 'cle' ? t('Copied') : t('Copy the key')}</button>
          </div>
          <p className="muted small">{t('The key is shown only once: keep it like a password.')}</p>
        </>
      )}
      <div className="row">
        <button className={hook ? '' : 'primary'} onClick={create} disabled={busy}>
          {hook ? t('New key') : t('Create a key')}
        </button>
        {hook && (
          <button className="ghost" onClick={remove} disabled={busy}>
            {t('Disable')}
          </button>
        )}
        {feedback}
      </div>
      {hook && !key && <p className="muted small">{t('A new key replaces the old one, which stops working.')}</p>}
    </Setting>
  );
}

function WatchConditions({ filter, change }: { filter?: WatchFilter; change: (filter?: WatchFilter) => void }) {
  return (
    <>
      <label className="field">
        <span>{t('When to run')}</span>
        <select value={filter ? 'items' : 'change'} onChange={e => change(e.target.value === 'items'
          ? { list: '', key: 'id', field: '', op: 'all', value: '' } : undefined)}>
          <option value="change">{t('As soon as the result changes')}</option>
          <option value="items">{t('When new items arrive')}</option>
        </select>
      </label>
      {filter && (
        <>
          <div className="field-pair">
            <label className="field"><span>{t('Path to the list')}</span>
              <input value={filter.list} placeholder={t('E.g. data.activities')} onChange={e => change({ ...filter, list: e.target.value })} />
              <small>{t('Leave empty if the tool returns a JSON list directly.')}</small>
            </label>
            <label className="field"><span>{t('Identifier field')}</span>
              <input value={filter.key} required placeholder="id" onChange={e => change({ ...filter, key: e.target.value })} />
              <small>{t('A stable field, for example id or url.')}</small>
            </label>
          </div>
          <label className="field"><span>{t('Condition')}</span>
            <select value={filter.op} onChange={e => change({ ...filter, op: e.target.value as WatchFilter['op'] })}>
              <option value="all">{t('All new items')}</option>
              <option value="contains">{t('The field contains')}</option>
              <option value="equals">{t('The field equals')}</option>
              <option value="empty">{t('The field is empty or missing')}</option>
              <option value="above">{t('The number is greater than')}</option>
            </select>
          </label>
          {filter.op !== 'all' && (
            <div className="field-pair">
              <label className="field"><span>{t('Field to check')}</span>
                <input required placeholder={t('E.g. category')} value={filter.field} onChange={e => change({ ...filter, field: e.target.value })} />
              </label>
              {filter.op !== 'empty' && <label className="field"><span>{t('Expected value')}</span>
                <input required value={filter.value} onChange={e => change({ ...filter, value: e.target.value })} />
              </label>}
            </div>
          )}
          <small>{t('The first check is the reference. After that, only identifiers missing from the previous selection trigger a run.')}</small>
        </>
      )}
    </>
  );
}
