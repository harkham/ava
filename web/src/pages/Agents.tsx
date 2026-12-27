import { useState } from 'react';
import { modelName } from '../models';
import { api, type AgentSummary, type Overview } from '../api';
import { filterAgents, planned, type AgentFilter } from '../agent-list';
import { favoritesFirst, Star, useFavorites, type Favorites } from '../favorites';
import { Honeycomb } from '../Honeycomb';
import { AgentEmblem, ago, dateTime, EmptyState, ErrorBox, Icon, STATUS, useData } from '../lib';
import { t, tn } from '../language';

function Spotlight({ agents, overview }: { agents: AgentSummary[]; overview: Overview }) {
  const { pendingApprovals: actions, pendingQuestions: questions, pendingImprovements: changes } = overview;
  const pending = actions + questions + changes;
  const next = agents.filter(a => a.nextRun).sort((a, b) => a.nextRun!.localeCompare(b.nextRun!))[0];
  const missingKey = overview.apiKey === 'aucune';
  let title = t('Chat with Ava');
  let detail = t('Hand a task to your agents from the chat.');
  let href = '#/chat';
  if (pending) {
    title = tn(pending, '{n} pending decision', '{n} pending decisions');
    detail = [questions && tn(questions, '{n} question to answer', '{n} questions to answer'), actions && tn(actions, '{n} action to approve', '{n} actions to approve'), changes && tn(changes, '{n} change to review', '{n} changes to review')].filter(Boolean).join('  ·  ');
    href = '#/approvals';
  } else if (missingKey) {
    title = t('Connect {provider}', { provider: overview.provider });
    detail = t('Add your API key to run your agents.');
    href = '#/settings/data';
  } else if (next) {
    title = t('Next run##banner');
    detail = `${next.name} · ${ago(next.nextRun)}`;
    href = `#/agents/${next.id}`;
  }
  return (
    <>
      <a className="spotlight" href={href}>
        <Honeycomb />
        <span className="spotlight-content">
          <strong>{title} <Icon name="send" size={21} /></strong>
          <span>{detail}</span>
        </span>
      </a>
      {pending > 0 && missingKey && <a className="attention" href="#/settings/data"><Icon name="key" />{t('Add the {provider} API key', { provider: overview.provider })}</a>}
    </>
  );
}

function AgentCard({ agent, favorites }: { agent: AgentSummary; favorites: Favorites }) {
  const last = agent.lastRun;
  const status = last && STATUS[last.status];
  const href = `#/agents/${agent.id}`;
  const model = agent.settings && modelName(agent.settings.model);
  const description = agent.error?.split('\n')[0] || agent.description;
  return (
    <li className="agent-card">
      <AgentEmblem id={agent.id} />
      <div className="agent-identity">
        <h2><a href={href} title={agent.name}>{agent.name}</a></h2>
        <span className="model-name" title={agent.settings?.model}>{model}</span>
      </div>
      <span className="agent-tools">
        <Star id={agent.id} name={agent.name} favorites={favorites} />
        {!agent.error && (
          <a className="agent-edit" href={href + '/settings'} aria-label={t('Settings of {name}', { name: agent.name })} title={t('Settings')}>
            <Icon name="settings" />
          </a>
        )}
      </span>
      <p className={agent.error ? 'bad-text' : 'muted'} title={description}>{description}</p>
      <span className="agent-mode" title={agent.nextRun ? dateTime(agent.nextRun) : undefined}>
        <Icon name={agent.pause ? 'pause' : planned(agent) ? 'clock' : 'play'} size={15} />
        {agent.error ? t('Unavailable') : agent.pause ? t('Paused') : agent.nextRun ? ago(agent.nextRun) : planned(agent) ? t('Scheduled') : t('On demand')}
      </span>
      {last && status ? (
        <a className={`agent-result ${agent.running ? 'info' : status.tone}`} href={`#/runs/${last.id}`}
          title={t('Run {id} · {label} · {started_at}', { id: last.id, label: status.label, started_at: dateTime(last.started_at) })}>
          <span className="sr-only">{t('Last run of {name}', { name: agent.name })} </span>
          {agent.running ? t('Working') : last.status === 'termine' ? <><span className="sr-only">{t('Done##run')} </span>{ago(last.started_at)}</> : status.label}
        </a>
      ) : <span className="agent-result">{t('Never run')}</span>}
    </li>
  );
}

export function AgentsPage({ overview }: { overview?: Overview }) {
  const { data: agents, error } = useData(api.agents, [], 4000);
  const favorites = useFavorites();
  const [filter, setFilter] = useState<AgentFilter>('all');
  const [query, setQuery] = useState('');
  const [list, setList] = useState(() => {
    try { return localStorage.getItem('hive-agents-view') === 'list'; }
    catch { return false; }
  });
  function chooseView(compact: boolean) {
    setList(compact);
    try {
      localStorage.setItem('hive-agents-view', compact ? 'list' : 'grid');
    } catch {
      // Storage unavailable, the view can still be used.
    }
  }
  const visible = favoritesFirst(filterAgents(agents ?? [], filter, query), favorites);
  return (
    <>
      <header className="page-head agents-head">
        <h1>{t('Agents')} {agents && <span className="total">{agents.length}</span>}</h1>
        <div className="head-actions">
          <a className="button" href="#/library"><Icon name="library" /><span>{t('Templates')}</span></a>
          <a className="button primary" href="#/new-agent"><Icon name="plus" />{t('New agent')}</a>
        </div>
      </header>
      <ErrorBox message={error} />
      {agents && overview && <Spotlight agents={agents} overview={overview} />}
      {agents && agents.length > 0 && (
        <>
          <div className="agent-toolbar">
            <div className="agent-filters" role="group" aria-label={t('How it runs')}>
              {([['all', t('All')], ['scheduled', t('Scheduled##agents')], ['manual', t('On demand')]] as const).map(([key, label]) => (
                <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>
              ))}
            </div>
            <label className="agent-search">
              <Icon name="search" size={17} />
              <input type="search" aria-label={t('Search for an agent')} placeholder={t('Filter agents…')} value={query} onChange={e => setQuery(e.target.value)} />
            </label>
            <div className="view-switch" role="group" aria-label={t('Agent display')}>
              <button onClick={() => chooseView(false)} aria-pressed={!list} aria-label={t('Cards')} title={t('Cards')}><Icon name="grid" /></button>
              <button onClick={() => chooseView(true)} aria-pressed={list} aria-label={t('List')} title={t('List')}><Icon name="list" /></button>
            </div>
          </div>
          <ul className={`agent-cards${list ? ' compact' : ''}`} aria-label={t('Agents')}>
            {visible.map(agent => <AgentCard key={agent.id} agent={agent} favorites={favorites} />)}
          </ul>
          {!visible.length && (
            <EmptyState icon="search" title={t('No agent found')} action={
              <button onClick={() => { setQuery(''); setFilter('all'); }}>{t('Clear filters')}</button>
            }>{t('Try another name, role or model.')}</EmptyState>
          )}
        </>
      )}
      {agents?.length === 0 && (
        <EmptyState icon="agents" title={t('No agents yet')} action={
          <a className="button primary" href="#/new-agent">{t('Create the first one')}</a>
        }>{t('An agent has a role, tools, and what you teach it in the notebook.')}</EmptyState>
      )}
    </>
  );
}
