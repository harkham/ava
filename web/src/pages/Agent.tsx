// An agent's page: start it, see its runs, set its schedule, read and change its harness.
import { useEffect, useState, type ReactNode } from 'react';
import {
  api,
  toolsApi,
  type Access,
  type AgentDetail,
  type Overview,
  type Settings,
  type SourceTool,
  type ToolSource,
  type ModelGroup,
} from '../api';
import {
  AccessBadge,
  AgentEmblem,
  ago,
  Code,
  dateTime,
  ErrorBox,
  Fold,
  go,
  Icon,
  Json,
  languageOf,
  Setting,
  SettingsGroups,
  StatusBadge,
  Toggle,
  usd,
  useData,
  useSaver,
  type SettingsGroup,
} from '../lib';
import { describeCron } from '../cron-text';
import { Corrections } from '../corrections';
import { isOwnModel, ModelOptions, modelName } from '../models';
import { ScheduleField } from '../schedule';
import { HookSetting, WatchSettings } from '../triggers';
import { ReportsRow, ReportsSummary } from './Dots';
import { Markdown } from '../markdown';
import { AgentImprovements } from '../improvements';
import { PauseNotice } from '../pauses';
import { HistoryList, RunsTable } from './History';
import { STATUS_LABEL } from './Approvals';
import { SendMailForm } from './SendMail';
import { t, tn, tr } from '../language';

const TABS = [
  ['overview', t('Overview')],
  ['code', t('Instructions')],
  ['settings', t('Settings')],
  ['tools', t('Tools')],
  ['memory', t('Memory')],
  ['history', t('History')],
] as const;
type Tab = (typeof TABS)[number][0];

/** section: in the Settings tab, the group to show on arrival (#/agents/veille/settings/model). */
export function AgentPage({ id, tab: tabParam, section, overview }: { id: string; tab?: string; section?: string; overview?: Overview }) {
  const { data: agent, error, reload } = useData(() => api.agent(id), [id], 5000);
  const tab: Tab = tabParam === 'reports' ? 'settings' : TABS.some(([key]) => key === tabParam) ? (tabParam as Tab) : 'overview';
  const setTab = (key: Tab) => go(`/agents/${id}${key === 'overview' ? '' : `/${key}`}`);

  if (error && !agent) return <ErrorBox message={error} />;
  if (!agent) return <p className="muted">{t('Loading…')}</p>;

  return (
    <>
      <header className="page-head hex-field agent-head">
        <div>
          <a className="crumb" href="#/">
            <Icon name="back" size={16} />
            {t('Agents')}
          </a>
          <h1><AgentEmblem id={agent.id} />{agent.name}</h1>
          <p className="lead" title={agent.description}>
            {agent.description}
          </p>
          <p className="agent-meta">
            {agent.running && <span className="badge info">{t('Working')}</span>}
            {agent.pause && <span className="badge honey">{t('Paused')}</span>}
            {agent.settings?.enabled && agent.settings.schedule ? (
              <span>
                {agent.settings.watch ? t('Only when there is something new') : t('Scheduled')}
                {agent.nextRun && !agent.pause && <>{t(', next run {nextRun}', { nextRun: ago(agent.nextRun) })}</>}
              </span>
            ) : (
              !agent.error && <span>{t('On demand')}</span>
            )}
            {agent.settings && <span>{modelName(agent.settings.model)}</span>}
            {tab === 'code' && agent.harnessName && (
              <span title={`harnesses/${agent.harness}/harness.ts`}>
                {tr('Harness <strong>{harnessName}</strong>', { harnessName: agent.harnessName, strong: (x) => <strong>{x}</strong> })}
              </span>
            )}
          </p>
        </div>
      </header>

      {agent.error && (
        <div className="error-box">
          {tr('<strong>This agent does not load.</strong> Check <code>data/agents/{id}/agent.json</code> and its harness:', { strong: (x) => <strong>{x}</strong>, id: agent.id, code: (x) => <code>{x}</code> })}
          <pre>{agent.error}</pre>
          <DeleteAgent agent={agent} />
        </div>
      )}

      {agent.pause && <PauseNotice agent={agent} pause={agent.pause} onResumed={reload} />}
      {!agent.error && <AgentImprovements agentId={agent.id} failedRun={agent.pause && !agent.pause.connection ? agent.pause.runId : null} />}

      <div className="tabs agent-tabs" role="tablist" aria-label={t('Agent')}>
        {TABS.filter(([key]) => !agent.error || key === 'code').map(([key, label]) => (
          <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'overview' && !agent.error && <LaunchTab agent={agent} />}
      {(tab === 'code' || agent.error) && <Instructions agent={agent} />}
      {tab === 'settings' && !agent.error && (
        <SettingsTab
          section={tabParam === 'reports' ? 'reports' : section}
          // “Manage” and “Set up” (#/agents/<id>/rapports) lead to this setting, already open.
          reportsOpen={tabParam === 'reports'}
          agent={agent}
          models={overview?.models ?? []}
          generalModel={overview?.generalModel}
          onSaved={reload}
        />
      )}
      {tab === 'tools' && !agent.error && <ToolsTab agent={agent} />}
      {tab === 'memory' && !agent.error && <Memory agent={agent} />}
      {tab === 'history' && !agent.error && <HistoryList fixedAgent={agent.id} />}
    </>
  );
}

function LaunchTab({ agent }: { agent: AgentDetail }) {
  const [task, setTask] = useState('');
  const [dryRun, setDryRun] = useState(false);
  const [error, setError] = useState<string>();
  const { data: runs } = useData(() => api.runs(agent.id, 5), [agent.id], 3000);

  const { data: diagnostic } = useData(api.diagnostic, [agent.id], 15000);
  const issues = diagnostic?.agents.find(a => a.id === agent.id)?.issues ?? [];
  const last = runs?.[0] ?? agent.lastRun;
  const answer = runs?.find(r => !r.dry_run && r.status !== 'en_cours') ?? last;
  const settings = agent.settings!;

  async function launch() {
    try {
      const { runId } = await api.startRun(agent.id, task, dryRun);
      go(`/runs/${runId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <>
      <div className="agent-summary">
        <a href={`#/agents/${agent.id}/history`}>
          <span>{t('Last run')}</span>
          <strong>{last ? <><StatusBadge status={last.status} /> {ago(last.started_at)}</> : t('None')}</strong>
        </a>
        <a href={`#/agents/${agent.id}/settings/work`}>
          <span>{settings.watch ? t('Next check') : t('Next run')}</span>
          <strong>{agent.nextRun ? dateTime(agent.nextRun) : t('On demand')}</strong>
        </a>
        <a href={`#/agents/${agent.id}/settings/model`}>
          <span>{t('Cost this month')}</span>
          <strong>{usd(agent.spentMonth ?? 0)}{settings.monthlyBudget && ' / ' + usd(settings.monthlyBudget)}</strong>
        </a>
      </div>
      {issues.map(issue => <p key={issue} className="notice">{issue} · <a href={`#/agents/${agent.id}/tools`}>{t('Tools')}</a> · <a href={`#/agents/${agent.id}/settings`}>{t('Settings')}</a></p>)}
      {/* Mail, included with Ava, has its own form: sending account, recipients, files, approval. */}
      {agent.id === 'courrier' ? (
        <SendMailForm agent={agent} />
      ) : (
        <section className="composer">
          <label htmlFor="task" className="composer-label">
            {t('What should {name} do?', { name: agent.name })}
          </label>
          <textarea
            id="task"
            rows={3}
            value={task}
            onChange={(e) => setTask(e.target.value)}
            placeholder={agent.settings?.task}
            onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && launch()}
          />
          <div className="composer-bar">
            <label className="switch">
              <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
              <span className="switch-track" aria-hidden />
              <span>
                {t('Simulation')}
                <small>{t('Tools that write are not run')}</small>
              </span>
            </label>
            <span className="composer-hint">{t('Leave empty for the usual task. ⌘ Enter to run.')}</span>
            <button className="primary" onClick={launch}>
              <Icon name="play" size={16} />
              {t('Run')}
            </button>
          </div>
          <ErrorBox message={error} />
        </section>
      )}

      {answer && (
        <section className="panel last-answer">
          <div className="row between">
            <h2>{answer.status === 'en_cours' ? t('Running') : answer.dry_run ? t('Last simulation') : t('Last answer')}</h2>
            <div className="row">
              <a href={`#/runs/${answer.id}`}>{t('Log #{id}', { id: answer.id })}</a>
              {answer.status !== 'en_cours' && answer.trigger !== 'test' && <a className="button" href={`#/laboratory/${answer.id}`}>{t('Compare')}</a>}
            </div>
          </div>
          {answer.error && <ErrorBox message={answer.error} />}
          {answer.result ? <div className="widget-report"><Markdown text={answer.result} /></div> : <p className="muted">{answer.task}</p>}
        </section>
      )}
      <ReportsSummary key={agent.id} agent={agent} />
      <div className="row between section-title"><h2>{t('Recent runs')}</h2><a href={`#/agents/${agent.id}/history`}>{t('See all')}</a></div>
      <RunsTable runs={runs ?? []} />
    </>
  );
}

function CodeTab({ agent }: { agent: AgentDetail }) {
  const file = 'harness.ts';
  const { data, error, reload } = useData(() => api.file(agent.id, file), [agent.id, file]);
  const [draft, setDraft] = useState<string>();
  const [message, setMessage] = useState<string>();

  async function save() {
    if (draft === undefined) return;
    try {
      const { restart } = await api.saveFile(agent.id, file, draft);
      setDraft(undefined);
      setMessage(restart ? t('Saved. The server is restarting to reload the harness…') : t('Saved. Applied from the next run.'));
      setTimeout(reload, restart ? 1500 : 0);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section>
      <div className="row between">
        <strong>{agent.harnessName} · {file}</strong>
        {data?.editable && draft === undefined && <button onClick={() => setDraft(data.content)}>{t('Edit')}</button>}
        {draft !== undefined && (
          <div className="row">
            <button onClick={() => setDraft(undefined)}>{t('Cancel')}</button>
            <button className="primary" onClick={save}>
              {t('Save')}
            </button>
          </div>
        )}
      </div>
      {message && <p className="notice">{message}</p>}
      <ErrorBox message={error} />
      <p className="muted small">
        {t('The harness is shared. Editing it changes the behavior of every agent that uses it.')}
      </p>
      {draft !== undefined ? (
        <textarea className="editor" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} />
      ) : (
        data && <Code code={data.content} language={languageOf(file)} />
      )}
      <Fold summary={t('Debug this harness step by step')}>
        <p>{t('From the project folder, on your Mac:')}</p>
        <pre className="code">{t('npm run agent -- {id} --simulation "a task"   # live log in the terminal\nnpm run agent:debug -- {id} "a task"         # waits for the debugger (port 9229)', { id: agent.id })}</pre>
        <p className="muted">
          {tr('In WebStorm: Run → Attach to Node.js/Chrome (port 9229), or a Node.js configuration that runs <code>src/cli.ts</code> with the arguments <code>{id} "a task"</code>. Set a breakpoint in <code>harnesses/{harness}/harness.ts</code>.{x}', { code: (x) => <code>{x}</code>, id: agent.id, harness: agent.harness, x: file === 'harness.ts' && !data?.editable && t(' Here the code is read-only: it comes from the repository, edit it on your Mac and redeploy.') })}
        </p>
      </Fold>
    </section>
  );
}

// The effort, worded in the feminine in French, to agree with “réflexion”.
const EFFORT_LABEL: Record<Settings['effort'], string> = { low: t('Low'), medium: t('Medium'), high: t('High'), xhigh: t('Very high'), max: t('Maximum') };

/** The Settings tab: laid out like the Settings page, in groups of rows. */
function SettingsTab({
  agent,
  models,
  generalModel,
  onSaved,
  section,
  reportsOpen,
}: {
  agent: AgentDetail;
  models: ModelGroup[];
  generalModel?: string;
  onSaved: () => void;
  section?: string;
  reportsOpen: boolean;
}) {
  const groups: SettingsGroup[] = [
    {
      id: 'work',
      label: t('Work'),
      icon: 'play',
      scope: t('When it runs, and to do what'),
      content: (
        <>
          <TriggerRow agent={agent} onSaved={onSaved} />
          <TaskRow agent={agent} onSaved={onSaved} />
          <HookRow agent={agent} />
        </>
      ),
    },
    {
      id: 'model',
      label: t('Model and spending'),
      icon: 'pie',
      scope: t('What it thinks with, and up to what price'),
      content: (
        <>
          <ModelRows agent={agent} models={models} generalModel={generalModel} onSaved={onSaved} />
          <BudgetRow agent={agent} onSaved={onSaved} />
        </>
      ),
    },
    { id: 'security', label: t('Security'), icon: 'lock', scope: t('What it does not do without you'), content: <GuardRow agent={agent} onSaved={onSaved} /> },
    {
      id: 'reports',
      label: t('Reports'),
      icon: 'document',
      scope: t('Where it puts its results'),
      content: <ReportsRow key={agent.id + reportsOpen} agent={agent} defaultOpen={reportsOpen} />,
    },
    {
      id: 'profile',
      label: t('Profile'),
      icon: 'agents',
      scope: t('Who it is for you and for Ava'),
      content: (
        <>
          <IdentityRow agent={agent} onSaved={onSaved} />
          {agent.id !== 'hive' && (
            <Setting id="agent-deletion" name={t('Delete')} info={t('Its folder, settings and tools; its runs stay in the History')}>
              <DeleteAgent agent={agent} />
            </Setting>
          )}
        </>
      ),
    },
  ];
  return <SettingsGroups groups={groups} section={section} path={`/agents/${agent.id}/settings`} />;
}

/** When the agent works by itself: the schedule (put into words), and “only when there is something new”. */
function TriggerRow({ agent, onSaved }: { agent: AgentDetail; onSaved: () => void }) {
  const settings = agent.settings!;
  const [enabled, setEnabled] = useState(settings.enabled);
  const [schedule, setSchedule] = useState(settings.schedule ?? '');
  const [watch, setWatch] = useState(settings.watch);
  // The saved settings: “Check now” uses those, not what is being typed.
  const [saved, setSaved] = useState<Settings>(settings);
  // The parameters of the watched tool, as you type them (JSON, not always valid while typing).
  const [watchInput, setWatchInput] = useState(JSON.stringify(settings.watch?.input ?? {}));
  const { busy, run, feedback } = useSaver(onSaved);

  const auto = settings.enabled && !!settings.schedule;
  const info = auto
    ? `${describeCron(settings.schedule!)}${settings.watch ? t(', only when there is something new') : ''}${agent.nextRun ? t(', next {nextRun}', { nextRun: ago(agent.nextRun) }) : ''}`
    : t('On demand: Overview tab, or a task handed over by Ava');

  const save = () =>
    run(async () => {
      let next = watch;
      if (next) {
        try {
          next = { ...next, input: JSON.parse(watchInput || '{}') };
        } catch {
          throw new Error(t('The parameters of the watched tool are not valid JSON.'));
        }
      }
      const result = await api.saveSettings(agent.id, { enabled, schedule: schedule.trim() || null, watch: next });
      setSaved(result);
      setWatch(result.watch);
      setWatchInput(JSON.stringify(result.watch?.input ?? {}));
    });

  return (
    <Setting id="agent-launch" state={auto ? 'ok' : 'neutre'} name={t('Schedule')} info={info}>
      <label className="switch">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        <span className="switch-track" aria-hidden />
        <span>{t('Run automatically, on the schedule')}</span>
      </label>
      <ScheduleField value={schedule} onChange={setSchedule} />
      <WatchSettings
        agentId={agent.id}
        watch={watch}
        input={watchInput}
        unsaved={JSON.stringify(watch?.filter) !== JSON.stringify(saved.watch?.filter) || watch?.tool !== saved.watch?.tool || (!!saved.watch && watchInput !== JSON.stringify(saved.watch.input))}
        onChange={setWatch}
        onInput={setWatchInput}
      />
      <div className="row">
        <button className="primary" onClick={save} disabled={busy}>
          {t('Save')}
        </button>
        {feedback}
      </div>
    </Setting>
  );
}

/** The task of automatic starts (and of the Overview tab when nothing is written). */
function TaskRow({ agent, onSaved }: { agent: AgentDetail; onSaved: () => void }) {
  const [task, setTask] = useState(agent.settings!.task);
  const { busy, run, feedback } = useSaver(onSaved);
  return (
    <Setting id="agent-task" name={t('Usual task')} info={<span className="setting-excerpt">{agent.settings!.task || t('None')}</span>}>
      <textarea rows={3} value={task} onChange={(e) => setTask(e.target.value)} aria-label={t('Usual task')} />
      <div className="row">
        <button className="primary" onClick={() => run(() => api.saveSettings(agent.id, { task }))} disabled={busy || !task.trim()}>
          {t('Save')}
        </button>
        {feedback ?? <span className="muted small">{t('Used for automatic runs, and in the Overview tab when you write nothing.')}</span>}
      </div>
    </Setting>
  );
}

/** The model and the depth of thinking: changed in one go, without a Save button. */
function ModelRows({ agent, models, generalModel, onSaved }: { agent: AgentDetail; models: ModelGroup[]; generalModel?: string; onSaved: () => void }) {
  const settings = agent.settings!;
  const model = useSaver(onSaved);
  const effort = useSaver(onSaved);
  // It follows the general model, except when that one cannot search the web and this agent has to.
  const followed = settings.ownModel ? generalModel : settings.model;
  const stays = !settings.ownModel && !!generalModel && settings.model !== generalModel;
  return (
    <>
      <Setting
        id="agent-model"
        name={t('Model')}
        info={
          stays
            ? t('It searches the web, which {general} cannot do: it stays on {model}', { general: modelName(generalModel), model: modelName(settings.model) })
            : settings.ownModel ? t('Its own: it does not follow the general model') : t('It follows the general model, chosen in Settings')
        }
        control={
          <select
            aria-label={t('Model')}
            // Empty: it follows the general model.
            value={settings.ownModel ?? ''}
            disabled={model.busy}
            onChange={(e) => model.run(() => api.saveSettings(agent.id, { ownModel: e.target.value || null }), '')}
          >
            <option value="">{t('General model{extra}', { extra: followed ? ` (${modelName(followed)})` : '' })}</option>
            <ModelOptions models={agent.searchesWeb ? models.filter((group) => !group.models.some(isOwnModel)) : models} current={settings.ownModel} />
          </select>
        }
      >
        {agent.harness === 'chat' && isOwnModel(settings.model) && <p className="muted small">{t('{model} cannot search the web: it says so when an answer needs it.', { model: modelName(settings.model) })}</p>}
        {agent.searchesWeb && !stays && models.some((group) => group.models.some(isOwnModel)) && (
          <p className="muted small">{t('This agent searches the web: the models of your own servers cannot, so they are not in this list.')}</p>
        )}
        {model.feedback}
      </Setting>
      <Setting
        id="agent-effort"
        name={t('Thinking')}
        info={t('The higher it is, the deeper it digs: slower and more expensive too')}
        control={
          <select
            aria-label={t('Thinking')}
            value={settings.effort}
            disabled={effort.busy}
            onChange={(e) => effort.run(() => api.saveSettings(agent.id, { effort: e.target.value as Settings['effort'] }), '')}
          >
            {(Object.keys(EFFORT_LABEL) as Array<Settings['effort']>).map((level) => (
              <option key={level} value={level}>
                {EFFORT_LABEL[level]}
              </option>
            ))}
          </select>
        }
      >
        {effort.feedback}
      </Setting>
    </>
  );
}

/** The spending cap for the month, next to what the agent has already cost. */
function BudgetRow({ agent, onSaved }: { agent: AgentDetail; onSaved: () => void }) {
  const budget = agent.settings!.monthlyBudget;
  const spent = agent.spentMonth ?? 0;
  const [value, setValue] = useState(budget?.toString() ?? '');
  const { busy, run, feedback } = useSaver(onSaved);
  const state = budget !== null && spent >= budget ? 'bad' : budget !== null && spent >= budget * 0.8 ? 'honey' : 'neutre';
  const save = () =>
    run(async () => {
      const amount = value.trim() === '' ? null : Number(value.replace(',', '.'));
      if (amount !== null && !(amount > 0)) throw new Error(t('An amount in dollars, greater than zero (or empty: no cap).'));
      await api.saveSettings(agent.id, { monthlyBudget: amount });
    });
  return (
    <Setting
      id="agent-cap"
      state={state}
      name={t('Spending cap')}
      info={budget !== null ? t('{spent} of {budget} this month', { spent: usd(spent), budget: usd(budget) }) : t('No cap, {spent} this month', { spent: usd(spent) })}
    >
      <div className="row">
        <input
          className="budget-input"
          inputMode="decimal"
          placeholder={t('No cap')}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label={t('Monthly cap in dollars')}
        />
        <span className="muted">{t('$ per month')}</span>
        <button className="primary" onClick={save} disabled={busy}>
          {t('Save')}
        </button>
        {feedback}
      </div>
      <p className="muted small">{t('Beyond it, the agent stops working until the 1st of the month, and you are told. Empty: no cap.')}</p>
    </Setting>
  );
}

/** Starting the agent from outside (a shortcut on the phone, a form, another service): its API key. */
function HookRow({ agent }: { agent: AgentDetail }) {
  return (
    <HookSetting
      id="agent-hook"
      url={`${location.origin}/hooks/${agent.id}`}
      load={() => api.hook(agent.id)}
      create={() => api.createHook(agent.id)}
      remove={() => api.deleteHook(agent.id)}
    >
      {tr('Run the agent from outside (a shortcut on your phone, a form, another service): a POST request to its address, with its key in the <code>Authorization: Bearer</code> header. It gets its usual task, and whatever is sent (text or JSON) as data; the response gives the run number.', { code: (x) => <code>{x}</code> })}
    </HookSetting>
  );
}

/**
 * Against instructions slipped into an email, a page or a document: after reading one, it no longer changes anything by
 * itself.
 */
function GuardRow({ agent, onSaved }: { agent: AgentDetail; onSaved: () => void }) {
  const { guarded } = agent.settings!;
  const { busy, run, feedback } = useSaver(onSaved);
  return (
    <Setting
      id="agent-guard"
      name={t('Protection')}
      info={t('Asks for your approval once the agent has read outside content')}
      tip={
        <>
          <p>{t('An email, a web page or a document can hide a false instruction, such as “delete the notes”, that the agent could take for yours.')}</p>
          <p>{t('With this setting, as soon as the agent has read outside content:')}</p>
          <ul>
            <li>{t('it keeps reading and answering as usual;')}</li>
            <li>{t('whatever it wants to change waits for your approval in “Approvals”;')}</li>
            <li>{t('the agents it hands a task to are protected too.')}</li>
          </ul>
          <p>{t('This lasts until the end of the run or, in the chat, of the conversation.')}</p>
        </>
      }
      control={
        <Toggle
          label={t('Ask for my approval after external content')}
          checked={guarded}
          disabled={busy}
          onChange={(on) => run(() => api.saveSettings(agent.id, { guarded: on }), '')}
        />
      }
    >
      {feedback}
    </Setting>
  );
}

/** Name and description: what Ava reads to decide whether to hand a task over to it. */
function IdentityRow({ agent, onSaved }: { agent: AgentDetail; onSaved: () => void }) {
  const [name, setName] = useState(agent.name);
  const [description, setDescription] = useState(agent.description);
  const { busy, run, feedback } = useSaver(onSaved);
  return (
    <Setting id="agent-identity-form" name={t('Name and description')} info={<span className="setting-excerpt">{agent.description}</span>}>
      <input value={name} onChange={(e) => setName(e.target.value)} aria-label={t('Name')} placeholder={t('Name')} />
      <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} aria-label={t('Description')} placeholder={t('Description')} />
      <div className="row">
        <button
          className="primary"
          onClick={() => run(() => api.updateAgent(agent.id, { name, description }))}
          disabled={busy || !name.trim() || !description.trim()}
        >
          {t('Save')}
        </button>
        {feedback ?? <span className="muted small">{t('The description is what Ava reads to decide whether to hand it a task.')}</span>}
      </div>
    </Setting>
  );
}

/** Deleting the agent, after confirmation in the page. Ava, the chat agent, cannot be deleted. */
function DeleteAgent({ agent }: { agent: AgentDetail }) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string>();
  if (agent.id === 'hive') return null;

  async function remove() {
    try {
      await api.deleteAgent(agent.id);
      go('/');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="field">
      {confirm ? (
        <>
          <span>
            {tr('Delete <strong>{name}</strong>? Its folder, settings, tools, state and the targeting of its notes are erased. Its runs stay in the History.', { name: agent.name, strong: (x) => <strong>{x}</strong> })}
          </span>
          <div className="row">
            <button className="danger" onClick={remove}>
              {t('Confirm deletion')}
            </button>
            <button className="ghost" onClick={() => setConfirm(false)}>
              {t('Cancel')}
            </button>
          </div>
        </>
      ) : (
        <div className="row">
          <button className="ghost" onClick={() => setConfirm(true)}>
            {t('Delete this agent')}
          </button>
        </div>
      )}
      <ErrorBox message={error} />
    </div>
  );
}

function ToolsTab({ agent }: { agent: AgentDetail }) {
  const { data, error, reload } = useData(() => toolsApi.agentTools(agent.id), [agent.id]);
  const [chosen, setChosen] = useState<Record<string, Access>>();
  const [message, setMessage] = useState<string>();

  useEffect(() => {
    if (data) setChosen(Object.fromEntries(data.active.map((a) => [a.tool_key, a.access])));
  }, [data]);

  if (error) return <ErrorBox message={error} />;
  if (!data || !chosen) return <p className="muted">{t('Loading…')}</p>;

  const declaredNames = new Set(data.declared.map((t) => t.name));
  const known = new Set([...data.declared.map(t => 'harnais:' + t.name), ...data.sources.flatMap(s => s.tools.map(t => t.key))]);
  const missing = Object.keys(chosen).filter(key => !known.has(key));
  const dirty = JSON.stringify(Object.entries(chosen).sort()) !== JSON.stringify(data.active.map((a) => [a.tool_key, a.access]).sort());
  const toggle = (key: string, access: Access, on: boolean) =>
    setChosen((current) => {
      const next = { ...current };
      if (on) next[key] = access;
      else delete next[key];
      return next;
    });
  // Several tools at once: a level to enable it (or set it), null to disable it.
  const setMany = (changes: Array<[string, Access | null]>) =>
    setChosen((current) => {
      const next = { ...current };
      for (const [key, access] of changes) {
        if (access) next[key] = access;
        else delete next[key];
      }
      return next;
    });

  async function save() {
    try {
      await toolsApi.saveAgentTools(agent.id, Object.entries(chosen!).map(([key, access]) => ({ key, access })));
      setMessage(t('Saved. Applied from the next run.'));
      reload();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section>
      {missing.length > 0 && (
        <>
          <h2 className="section-title first">{t('Missing tools')}</h2>
          <p>{tr('Check the source in <a>Tools</a> or remove the setting, then save your changes.', { a: (x) => <a href="#/tools">{x}</a> })}</p>
          {missing.map(key => (
            <div className="row between" key={key}>
              <code>{key}</code>
              <button className="button ghost" onClick={() => toggle(key, chosen[key], false)}>{t('Remove')}</button>
            </div>
          ))}
        </>
      )}
      <h2 className="section-title first">{t('In the harness')}</h2>
      <p className="muted intro">
        {tr('Declared in its harness (<code>harnesses/{harness}/harness.ts</code>): always available. Their access level comes from the code, and you can change it here.', { harness: agent.harness, code: (x) => <code>{x}</code> })}
      </p>
      <div className="source-list">
        <ul className="source-tool-list with-level" aria-label={t('Harness tools')}>
          {data.declared.map((tool) => {
            const key = `harnais:${tool.name}`;
            const changed = chosen[key] !== undefined;
            return (
              <li key={tool.name} className={changed ? 'on' : undefined}>
                <code>{tool.name}</code>
                <p title={tool.description}>{tool.description}</p>
                {changed && (
                  <span className="code-level">
                    {t('In the code:')} <AccessBadge access={tool.access} />
                  </span>
                )}
                {tool.choices.length > 0 ? (
                  // Going back to the level in the code erases the setting.
                  <AccessSelect name={tool.name} value={chosen[key] ?? tool.access} choices={tool.choices} onChange={(a) => toggle(key, a, a !== tool.access)} />
                ) : (
                  <AccessBadge access="api" />
                )}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="row between section-title">
        <h2>{t('Added from the interface')}</h2>
        <a href="#/tools/catalog">{t('Install more tools')}</a>
      </div>
      <p className="muted intro">
        {t('Each enabled tool adds its description to every request sent to the model: enable only what the agent needs.')}
      </p>
      <div className="source-list">
        {data.sources.map((source) => (
          <SourceGroup
            key={source.id}
            source={source}
            tools={source.tools.filter((tool) => !declaredNames.has(tool.name))}
            chosen={chosen}
            setMany={setMany}
          >
            {source.tools.filter((tool) => !declaredNames.has(tool.name)).map((tool) => {
              const inHarness = false;
              const access = chosen[tool.key];
              const on = access !== undefined;
              const description = inHarness ? t('Already declared in the harness.') : tool.description;
              return (
                <li key={tool.key} className={on ? 'on' : undefined}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={on || inHarness}
                      disabled={inHarness || (!source.ready && !on)}
                      onChange={(e) => toggle(tool.key, tool.defaultAccess, e.target.checked)}
                    />
                    <code>{tool.name}</code>
                  </label>
                  <p title={description}>{description}</p>
                  {on && !inHarness && tool.choices.length > 0 ? (
                    <AccessSelect name={tool.name} value={access} choices={tool.choices} onChange={(a) => toggle(tool.key, a, true)} />
                  ) : (
                    // Not enabled yet (or executed by the API): the level it will have.
                    <AccessBadge access={tool.choices.length > 0 ? tool.defaultAccess : 'api'} />
                  )}
                </li>
              );
            })}
          </SourceGroup>
        ))}
      </div>
      <div className="save-bar">
        <button className="primary" onClick={save} disabled={!dirty}>
          {t('Save the tools')}
        </button>
        {message && <span className="muted">{message}</span>}
      </div>
    </section>
  );
}

const ACCESS_OPTIONS: Record<Access, string> = {
  lecture: t('Read: runs, even in a simulation'),
  ecriture: t('Write: runs, except in a simulation'),
  validation: t('With your approval'),
};

function AccessSelect({ name, value, choices, onChange }: { name: string; value: Access; choices: Access[]; onChange: (access: Access) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as Access)} aria-label={t('Access for {name}', { name })}>
      {choices.map((choice) => (
        <option key={choice} value={choice}>
          {ACCESS_OPTIONS[choice]}
        </option>
      ))}
    </select>
  );
}

/**
 * A tool source, collapsed by default, on one row: how many are enabled, its state, enable or disable all, and the
 * level of the enabled ones. Its tools (children, one row each) appear only once it is expanded.
 */
function SourceGroup({
  source,
  tools,
  chosen,
  setMany,
  children,
}: {
  source: ToolSource;
  /** Its tools that are not already in the harness. */
  tools: SourceTool[];
  chosen: Record<string, Access>;
  setMany: (changes: Array<[string, Access | null]>) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const active = tools.filter((tool) => chosen[tool.key] !== undefined);
  const all = tools.length > 0 && active.length === tools.length;
  // The common level only concerns the enabled tools that have one (not those executed by the API), and only the levels
  // possible for each of them.
  const adjustable = active.filter((tool) => tool.choices.length > 0);
  const levels = (Object.keys(ACCESS_OPTIONS) as Access[]).filter((level) => adjustable.every((tool) => tool.choices.includes(level)));
  const inUse = new Set(adjustable.map((tool) => chosen[tool.key]));
  const common = inUse.size === 1 ? [...inUse][0]! : '';
  const state = source.ready ? 'ok' : source.error ? 'bad' : 'honey';
  // A ready source says what state it is in (e.g. Google Drive: connected account, authorized folder).
  const info = source.ready ? source.message : source.error ? t('Error##state') : (source.message ?? t('To set up'));
  const bodyId = `outils-${source.id}`;

  return (
    <div className={`source-row${open ? ' open' : ''}`}>
      <div className="tool-group-head">
        <button type="button" className="tool-group-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
          <span className="source-chevron" aria-hidden />
          <span className="source-name">{source.name}</span>
          <span className="source-count">
            {tools.length === 0
              ? source.tools.length === 0
                ? t('no tools')
                : t('already in the harness')
              : tn(active.length, '{n} / {n2} enabled', '{n} / {n2} enabled', { n2: tools.length })}
          </span>
          {info && <span className={`source-info ${state}`}>{info}</span>}
        </button>
        {tools.length > 0 && (
          <>
            <label className="check small">
              <input
                type="checkbox"
                checked={all}
                ref={(input) => {
                  if (input) input.indeterminate = active.length > 0 && !all;
                }}
                // A source that is not ready: its tools can only be disabled, as when going tool by tool.
                disabled={!source.ready && active.length === 0}
                onChange={(e) =>
                  setMany(tools.map((tool) => [tool.key, e.target.checked && source.ready ? (chosen[tool.key] ?? tool.defaultAccess) : null]))
                }
              />
              {t('Enable all')}
            </label>
          </>
        )}
        {/* No common level for a source where no tool has a level (Web: executed by the API). */}
        {tools.some((tool) => tool.choices.length > 0) && (
          <>
            <select
              value={common}
              disabled={adjustable.length === 0 || levels.length === 0}
              onChange={(e) => setMany(adjustable.map((tool) => [tool.key, e.target.value as Access]))}
              aria-label={t('Level for all enabled tools of {name}', { name: source.name })}
            >
              {common === '' && (
                <option value="" disabled>
                  {adjustable.length === 0 ? t('Level for all') : t('Mixed levels')}
                </option>
              )}
              {levels.map((level) => (
                <option key={level} value={level}>
                  {ACCESS_OPTIONS[level]}
                </option>
              ))}
            </select>
          </>
        )}
      </div>
      {open && (
        <div className="source-body" id={bodyId}>
          {tools.length === 0 ? (
            <p className="muted small">{source.tools.length === 0 ? t('This source offers no tools for now.') : t('All its tools are already in the harness.')}</p>
          ) : (
            <ul className="source-tool-list" aria-label={t('Tools of {name}', { name: source.name })}>
              {children}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function StateTab({ agent }: { agent: AgentDetail }) {
  if (agent.state.length === 0)
    return (
      <p className="muted">
        {tr("No saved state. A harness can keep some with <code>ctx.state.set('key', value)</code> (e.g. the last email handled).", { code: (x) => <code>{x}</code> })}
      </p>
    );
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>{t('Key')}</th>
            <th>{t('Value')}</th>
            <th>{t('Updated')}</th>
          </tr>
        </thead>
        <tbody>
          {agent.state.map((s) => (
            <tr key={s.key}>
              <td className="mono">{s.key}</td>
              <td className="mono">{JSON.stringify(s.value)}</td>
              <td>{ago(s.updated_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Memory({ agent }: { agent: AgentDetail }) {
  const { data: decisions, error: decisionError } = useData(() => api.decisions(agent.id), [agent.id], 15000);
  const { data: notes, error } = useData(() => api.notes(agent.id), [agent.id]);
  return (
    <>
      <div className="row between section-title first"><h2>{t('Available notes')}</h2><a href="#/notebook">{t('Open the notebook')}</a></div>
      <p className="muted small">{t('Pinned notes are read first. The others are available by title.')}</p>
      <ErrorBox message={error} />
      {notes?.length === 0 && <p className="muted">{t('No notes yet.')}</p>}
      {notes?.map(n => <Fold key={n.id} summary={<>{n.title} <small className="muted">{n.pinned && t(' · Pinned')} · {n.scope === 'global' ? t('All agents') : n.agents.join(', ')}</small></>}>
        <Markdown text={n.content} />
      </Fold>)}
      <h2 className="section-title">{t('Recent decisions')}</h2>
      <ErrorBox message={decisionError} />
      {decisions && (decisions.length ? <section className="panel">
        {decisions.map(d => (
          <div className="row" key={d.id}>
            <span className={`badge ${STATUS_LABEL[d.status][1]}`}>{STATUS_LABEL[d.status][0]}</span>
            <strong>{d.tool.replaceAll('_', ' ')}</strong>
            <span className="muted small">{dateTime(d.decided_at)}</span>
            {d.run_id && <a href={`#/runs/${d.run_id}`}>{t('Log #{run_id}', { run_id: d.run_id })}</a>}
          </div>
        ))}
      </section> : <p className="muted">{t('No actions decided for this agent.')}</p>)}
      <h2 className="section-title">{t('Technical state')}</h2>
      <StateTab agent={agent} />
    </>
  );
}

function Instructions({ agent }: { agent: AgentDetail }) {
  const { data, error, reload } = useData(() => api.versions(agent.id), [agent.id]);
  const [draft, setDraft] = useState<string>();
  const [saves, setSaves] = useState(0);
  const { busy, run, feedback } = useSaver(() => { setDraft(undefined); setSaves((n) => n + 1); void reload(); });
  const [advanced, setAdvanced] = useState(false);
  const text = draft ?? data?.role ?? '';
  return (
    <>
      <ErrorBox message={error} />
      {data && (
        <section className="panel instructions">
          <div className="row between">
            <h2>{t('Role of {name}', { name: agent.name })}</h2>
            <span className="muted small">{t('Read again on every run')}</span>
          </div>
          {data.suggestions.map(s => (
            <div className="setup" key={s.text}>
              <strong>{t('You have made this remark {count} times', { count: s.count })}</strong>
              <p>{s.text}</p>
              <div><button disabled={text.includes(s.text)} onClick={() => setDraft(text.trimEnd() + '\n\n- ' + s.text)}>{t('Add to the draft')}</button></div>
            </div>
          ))}
          <textarea aria-label={t('Instructions')} rows={16} value={text} disabled={busy} onChange={e => setDraft(e.target.value)} />
          <div className="row">
            <button className="primary" disabled={busy || text === data.role || !text.trim()}
              onClick={() => run(() => api.saveFile(agent.id, 'instructions.md', text, data.role))}>{t('Save the instructions')}</button>
            {draft !== undefined && <button disabled={busy} onClick={() => setDraft(undefined)}>{t('Cancel')}</button>}
            {feedback}
          </div>
          {data.versions.length > 0 && <Fold summary={t('Previous versions ({n})', { n: data.versions.length })}>
            {data.versions.map(v => (
              <Fold key={v.id} summary={t('Replaced on {replaced_at}', { replaced_at: dateTime(v.replaced_at) })}>
                <Markdown text={v.content} />
                <button disabled={busy} onClick={() => setDraft(v.content)}>{t('Restore into the draft')}</button>
              </Fold>
            ))}
          </Fold>}
        </section>
      )}
      <Corrections agent={agent} version={saves} />
      {agent.files.includes('harness.ts') && (
        <details className="fold" onToggle={e => setAdvanced(e.currentTarget.open)}>
          <summary>{t('Advanced · Harness code')}</summary>
          {advanced && <div className="fold-body"><CodeTab agent={agent} /></div>}
        </details>
      )}
    </>
  );
}
