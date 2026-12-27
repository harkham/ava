// The library: ready-to-use agents and scenarios. Nothing starts on its own: an installed agent keeps its schedule off,
// a scenario opens in the editor.
import { useState } from 'react';
import { activityApi, type AgentTemplate } from '../api';
import { describeCron } from '../cron-text';
import { AgentEmblem, ErrorBox, Fold, go, Icon, usd, useData } from '../lib';
import { Markdown } from '../markdown';
import { t, tn, tr } from '../language';

function AgentModel({ model }: { model: AgentTemplate }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function install() {
    setBusy(true);
    try {
      const { id } = await activityApi.installAgent(model.id);
      go(`/agents/${id}/settings`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }
  return (
    <li className="template">
      <AgentEmblem id={model.id} />
      <div>
        <h3>{model.name}</h3>
        <p>{model.description}</p>
        <p className="template-facts">
          {model.schedule && <span>{t('{schedule}, to enable', { schedule: describeCron(model.schedule) })}</span>}
          {model.monthlyBudget !== null && <span>{t('{monthlyBudget} per month at most', { monthlyBudget: usd(model.monthlyBudget) })}</span>}
          <span>{tn(model.tools, '{n} tool', '{n} tools')}</span>
        </p>
        {model.missing.length > 0 && !model.installed && (
          <p className="warn-text small">
            {tr('To connect before it can work: {missing} (<a>Tools</a>).', { missing: model.missing.join(', '), a: (x) => <a href="#/tools">{x}</a> })}
          </p>
        )}
        {model.similar && !model.installed && (
          <p className="muted small">
            {tr('You already have <a>{name}</a>, which does similar work.', { name: model.similar.name, a: (x) => <a href={`#/agents/${model.similar!.id}`}>{x}</a> })}
          </p>
        )}
        <Fold summary={t('Its role')}>
          <Markdown text={model.role} />
        </Fold>
        <ErrorBox message={error} />
      </div>
      {model.installed ? (
        <a className="button" href={`#/agents/${model.id}`}>
          {t('Open')}
        </a>
      ) : (
        <button className={model.similar ? '' : 'primary'} disabled={busy} onClick={install}>
          {busy ? t('Installing…') : t('Install')}
        </button>
      )}
    </li>
  );
}

export function TemplatesPage() {
  const { data, error } = useData(activityApi.templates, []);
  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>{t('Library')}</h1>
          <p className="lead">
            {t('Ready-to-use agents and scenarios. Nothing starts on its own: you review, adjust, then enable.')}
          </p>
        </div>
      </header>
      <ErrorBox message={error} />
      {data && (
        <>
          <h2 className="section-title">{t('Agents')}</h2>
          <ul className="template-list">
            {data.agents.map((model) => (
              <AgentModel key={model.id} model={model} />
            ))}
          </ul>
          <p className="muted small">
            {tr('An installed agent is protected: after reading an email, a page or a document, it asks for your approval before changing anything. Need something else? Describe it to Ava in the <a>chat</a>: she suggests it, and you approve.', { a: (x) => <a href="#/chat">{x}</a> })}
          </p>
          <h2 className="section-title">{t('Scenarios')}</h2>
          <ul className="template-list">
            {data.scenarios.map((model) => (
              <li className="template" key={model.id}>
                <span className="agent-emblem honey" aria-hidden>
                  <Icon name="flow" size={23} />
                </span>
                <div>
                  <h3>{model.name}</h3>
                  <p>{model.description}</p>
                  <p className="template-facts">
                    <span>
                      {tn(model.steps.length, '{n} step', '{n} steps')}
                    </span>
                    {model.schedule && <span>{t('{schedule}, to enable', { schedule: describeCron(model.schedule) })}</span>}
                    {model.maxCost !== null && <span>{t('{maxCost} per run at most', { maxCost: usd(model.maxCost) })}</span>}
                  </p>
                  {model.missing.length > 0 && <p className="muted small">{t('An agent to choose in the editor for: {missing}.', { missing: model.missing.join(', ') })}</p>}
                </div>
                <a className="button" href={`#/scenarios/template-${model.id}`}>
                  {t('Use')}
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
