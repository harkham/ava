// Scenarios: a complete program that you put together. A goal, then agents that work one after the other, each with its
// instructions, started in one go, by hand or on a schedule (src/core/scenarios.ts).
import { Suspense, lazy, useEffect, useState } from 'react';
import { END, api, activityApi, type AgentSummary, type Scenario, type ScenarioInput, type ScenarioLink, type ScenarioRun, type ScenarioStep, type WatchState } from '../api';
import { describeCron } from '../cron-text';
import { ago, dateTime, duration, EmptyState, ErrorBox, go, Icon, StatusBadge, TRIGGER_LABEL, useData } from '../lib';
import { ScheduleField } from '../schedule';
import { Star, favoritesFirst, useFavorites } from '../favorites';
import { HookSetting, WatchSettings } from '../triggers';
import { LinkFields, StepMarker, backLinks, chainOf, entrySteps, isChain, isQuestion, newStepId, stepName } from '../scenario';
import { t, tn, tr } from '../language';


const launchInfo = (scenario: Scenario) =>
  scenario.enabled && scenario.schedule
    ? `${describeCron(scenario.schedule)}${scenario.watch ? t(', if there is something new') : ''}${scenario.nextRun ? t(', next {nextRun}', { nextRun: ago(scenario.nextRun) }) : ''}`
    : t('On demand');

export function ScenariosPage() {
  const { data: scenarios, error } = useData(api.scenarios, [], 5000);
  const { data: agents } = useData(api.agents, []);
  const favorites = useFavorites();
  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>{t('Scenarios')}</h1>
          <p className="lead">
            {t('A complete program: a goal, then agents that work one after another, each with its own instructions. Each step receives the result of the previous one.')}
          </p>
        </div>
        <div className="head-actions">
          <a className="button" href="#/library">
            <Icon name="library" size={16} />
            {t('Templates')}
          </a>
          <a className="button primary" href="#/scenarios/new">
            {t('New scenario')}
          </a>
        </div>
      </header>
      <ErrorBox message={error} />
      {scenarios?.length === 0 && (
        <EmptyState
          icon="flow"
          title={t('No scenarios yet')}
          action={
            <a className="button primary" href="#/scenarios/new">
              {t('Build a scenario')}
            </a>
          }
        >
          {t('For example “Today’s applications”: Offers looks for ads posted since yesterday, an agent writes a letter for each, then you approve the sending. Every morning at 8, or whenever you run it.')}
        </EmptyState>
      )}
      {scenarios && scenarios.length > 0 && (
        <div className="scenario-list">
          {favoritesFirst(scenarios, 'scenario', favorites).map((s) => (
            <a key={s.id} className="scenario-row" href={`#/scenarios/${s.id}`}>
              <span className="scenario-name">
                <Star kind="scenario" id={String(s.id)} name={s.name} favorites={favorites} />
                <strong>{s.name}</strong>
              </span>
              <span className="scenario-chain">
                {isChain(s.steps, s.links)
                  ? s.steps.map((step) => stepName(step, agents)).join(' → ')
                  : t('{n} steps: {steps}', { n: s.steps.length, steps: s.steps.map((step) => stepName(step, agents)).join(', ') })}
              </span>
              <span className="scenario-meta">{launchInfo(s)}</span>
              <span className="scenario-meta">
                {s.lastRun ? (
                  <>
                    <StatusBadge status={s.lastRun.status} />
                    <span title={dateTime(s.lastRun.started_at)}>{ago(s.lastRun.started_at)}</span>
                  </>
                ) : (
                  <span className="muted">{t('Never run')}</span>
                )}
              </span>
            </a>
          ))}
        </div>
      )}
    </>
  );
}

const ScenarioGraph = lazy(() => import('./ScenarioGraph'));

const emptyScenario = (): ScenarioInput => ({
  name: '',
  goal: '',
  steps: [{ id: 'e1', agent: '', task: '' }],
  links: [],
  maxCost: 2,
  enabled: false,
  schedule: null,
  watch: null,
});
const asInput = (s: Scenario): ScenarioInput => ({
  name: s.name,
  goal: s.goal,
  steps: s.steps,
  links: s.links,
  maxCost: s.maxCost,
  enabled: s.enabled,
  schedule: s.schedule,
  watch: s.watch,
});
const QUESTION = '#demander';

/** Two links (except loops back) for the same condition: their steps start at the same time. */
const hasParallel = (links: ScenarioLink[]) => new Set(links.map((l) => `${l.when}|${l.choice?.trim().toLowerCase() ?? ''}`)).size < links.length;

/** What a new scenario starts from: nothing, “copy-<number>” (duplicate) or “template-<id>” (the Library). */
async function startFrom(from: string | undefined): Promise<ScenarioInput> {
  if (from?.startsWith('copy-')) {
    const source = await api.scenario(Number(from.slice('copy-'.length)));
    // A copy does not start on its own: it would do the same work as the original.
    return { ...asInput(source), name: t('{name} (copy)', { name: source.name.slice(0, 72) }), enabled: false };
  }
  if (from?.startsWith('template-')) {
    const template = (await activityApi.templates()).scenarios.find((t) => t.id === from.slice('template-'.length));
    if (!template) throw new Error(t('This template does not exist.'));
    const { name, goal, steps, links, maxCost, schedule } = template;
    return { name, goal, steps, links, maxCost, schedule, enabled: false, watch: null };
  }
  return emptyScenario();
}

/** A scenario: putting it together (new, copied or existing), starting it, and its runs. */
export function ScenarioPage({ id, from }: { id?: number; from?: string }) {
  const { data: scenario, error, reload } = useData(() => (id ? api.scenario(id) : Promise.resolve(undefined)), [id], id ? 5000 : undefined);
  const { data: agents } = useData(api.agents, []);
  const [draft, setDraft] = useState<ScenarioInput>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [startError, setStartError] = useState<string>();

  // The draft starts from the saved scenario (only once: the refresh must not overwrite what you type).
  useEffect(() => {
    setDraft(undefined);
    setMessage(undefined);
  }, [id]);
  useEffect(() => {
    if (!draft && scenario) setDraft(asInput(scenario));
  }, [scenario, draft]);
  useEffect(() => {
    if (!id) startFrom(from).then(setDraft, (e: Error) => setStartError(e.message));
  }, [id, from]);

  const usable = (agents ?? []).filter((a) => !a.error);
  if ((error && !scenario) || startError) return <ErrorBox message={startError ?? error} />;
  if (!draft) return <p className="muted">{t('Loading…')}</p>;

  const { steps, links } = draft;
  const back = backLinks(steps, links);
  const entries = entrySteps(steps, links);
  const dirty = !scenario || JSON.stringify(asInput(scenario)) !== JSON.stringify(draft);
  const blockedWhy = scenario?.runningRunId != null ? t('Already running') : dirty ? t('Save your changes first') : undefined;
  const blocked = blockedWhy !== undefined;
  const set = (patch: Partial<ScenarioInput>) => {
    setDraft({ ...draft, ...patch });
    setMessage(undefined);
  };
  const setStep = (i: number, patch: Partial<ScenarioStep>) => set({ steps: steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const setLinks = (next: ScenarioLink[]) => set({ links: next });
  const move = (i: number, by: -1 | 1) => {
    const next = [...steps];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    // A simple sequence (each step to the next) follows the order of the list; a graph keeps its links.
    set({ steps: next, links: isChain(steps, links) ? chainOf(next) : links });
  };
  const addStep = (kind: 'agent' | 'demander') => {
    const step: ScenarioStep = kind === 'demander' ? { id: newStepId(steps), kind, agent: '', task: '' } : { id: newStepId(steps), agent: '', task: '' };
    const last = steps.at(-1);
    // The new step follows the last one, if that one led nowhere.
    const follow = last && !links.some((l) => l.from === last.id) ? [{ from: last.id, to: step.id, when: 'termine' as const }] : [];
    set({ steps: [...steps, step], links: [...links, ...follow] });
    setSelected(step.id);
  };
  const removeStep = (i: number) => {
    const gone = steps[i]!.id;
    const next = steps.filter((_, j) => j !== i);
    // A simple sequence closes up (a → c when b is removed); a graph only loses the links of the step.
    set({ steps: next, links: isChain(steps, links) ? chainOf(next) : links.filter((l) => l.from !== gone && l.to !== gone) });
  };
  const addLink = (from: ScenarioStep) => {
    const index = steps.indexOf(from);
    // The first target not yet taken by this step (the steps after it, then the end): no duplicate.
    const taken = new Set(links.filter((l) => l.from === from.id).map((l) => l.to));
    const target = [...steps.slice(index + 1).map((s) => s.id), END].find((id) => !taken.has(id)) ?? steps[index + 1]?.id ?? END;
    const link: ScenarioLink = isQuestion(from) ? { from: from.id, to: target, when: 'choix', choice: '' } : { from: from.id, to: target, when: 'termine' };
    setLinks([...links, link]);
  };
  const select = (stepId: string) => {
    setSelected(stepId);
    document.getElementById(`step-panel-${stepId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  async function save() {
    setSaving(true);
    try {
      // A loop back without a number of rounds is given one (2); the other links do not need it.
      const bodyLinks = links.map((l) => (back.has(l) ? { ...l, max: l.max ?? 2 } : { ...l, max: undefined }));
      const body = { ...draft!, links: bodyLinks, schedule: draft!.schedule?.trim() || null };
      const saved = scenario ? await api.updateScenario(scenario.id, body) : await api.createScenario(body);
      setDraft(asInput(saved));
      setMessage({ ok: true, text: t('Saved.') });
      if (!scenario) go(`/scenarios/${saved.id}`);
      else await reload();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setSaving(false);
  }

  async function launch(dryRun: boolean) {
    try {
      const { scenarioRunId } = await api.startScenario(scenario!.id, dryRun);
      go(`/scenario-runs/${scenarioRunId}`);
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }

  async function remove() {
    try {
      await api.deleteScenario(scenario!.id);
      go('/scenarios');
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <a className="crumb" href="#/scenarios">
            <Icon name="back" size={16} />
            {t('Scenarios')}
          </a>
          <h1>{scenario?.name ?? t('New scenario')}</h1>
          <p className="lead">
            {scenario
              ? launchInfo(scenario)
              : t('A goal, then the steps and what follows each one. Each agent keeps its role, its tools and what you taught it; it also receives the goal, its instructions and the results of the steps that lead to it.')}
          </p>
          {scenario?.runningRunId != null && (
            <p className="run-origin">
              <a href={`#/scenario-runs/${scenario.runningRunId}`}>{t('Running: follow run {runningRunId}', { runningRunId: scenario.runningRunId })}</a>
            </p>
          )}
        </div>
        {scenario && (
          // The buttons stay in place during a run (grayed out): nothing takes their place under your finger.
          <div className="head-actions">
            <a className="button ghost" href={`#/scenarios/copy-${scenario.id}`} title={t('A new scenario, with the same steps')}>
              <Icon name="copy" size={16} />
              {t('Duplicate')}
            </a>
            <button onClick={() => launch(true)} disabled={blocked} title={blockedWhy}>
              {t('Simulate')}
            </button>
            <button className="primary" onClick={() => launch(false)} disabled={blocked} title={blockedWhy}>
              <Icon name="play" size={16} />
              {t('Run')}
            </button>
          </div>
        )}
      </header>

      <form
        className="panel form compact-form scenario-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span>{t('Name')}</span>
          <input value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder={t('e.g. Today’s applications')} required maxLength={80} />
        </label>
        <label className="field">
          <span>{t('Goal')}</span>
          <textarea
            rows={3}
            value={draft.goal}
            onChange={(e) => set({ goal: e.target.value })}
            placeholder={t('e.g. Find React developer jobs in Rennes and prepare my applications.')}
            required
          />
          <small>{t('The main instructions: every step receives them, to know what its work is for.')}</small>
        </label>

        <h2>{t('Steps')}</h2>
        <Suspense fallback={<p className="muted small">{t('Loading the diagram…')}</p>}>
          <ScenarioGraph
            steps={steps}
            links={links}
            agents={agents}
            selectedStep={selected}
            onStepsChange={(next) => set({ steps: next })}
            onLinksChange={setLinks}
            onSelectStep={select}
          />
        </Suspense>

        <ol className="step-track editing">
          {steps.map((step, i) => {
            const agent = usable.find((a) => a.id === step.agent);
            const question = isQuestion(step);
            const outgoing = links.map((link, index) => ({ link, index })).filter(({ link }) => link.from === step.id);
            return (
              <li key={step.id} id={`step-panel-${step.id}`} className={`step${selected === step.id ? ' selected' : ''}`} onFocus={() => setSelected(step.id)}>
                <StepMarker n={i + 1} state={step.agent || question ? 'ready' : 'todo'} />
                <div className="step-body">
                  <div className="row step-head">
                    <select
                      value={question ? QUESTION : step.agent}
                      onChange={(e) =>
                        setStep(
                          i,
                          e.target.value === QUESTION ? { kind: 'demander', agent: '', forEach: undefined } : { kind: undefined, agent: e.target.value },
                        )
                      }
                      aria-label={t('Who does step {i}', { i: i + 1 })}
                    >
                      <option value="">{t('Choose an agent…')}</option>
                      {step.agent && !agent && <option value={step.agent}>{t('{agent} (not found)', { agent: step.agent })}</option>}
                      {usable.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                      <option value={QUESTION}>{t('Ask: a question for you')}</option>
                    </select>
                    <span className="step-tools">
                      <button type="button" className="ghost icon-only" onClick={() => move(i, -1)} disabled={i === 0} aria-label={t('Move step {i} up', { i: i + 1 })}>
                        <Icon name="up" size={16} />
                      </button>
                      <button
                        type="button"
                        className="ghost icon-only"
                        onClick={() => move(i, 1)}
                        disabled={i === steps.length - 1}
                        aria-label={t('Move step {i} down', { i: i + 1 })}
                      >
                        <Icon name="down" size={16} />
                      </button>
                      <button type="button" className="ghost" onClick={() => removeStep(i)} disabled={steps.length === 1}>
                        {t('Remove')}
                      </button>
                    </span>
                  </div>
                  <textarea
                    rows={2}
                    value={step.task}
                    onChange={(e) => setStep(i, { task: e.target.value })}
                    aria-label={question ? t('Question for step {i}', { i: i + 1 }) : t('Instructions for step {i}', { i: i + 1 })}
                    placeholder={
                      question
                        ? t('e.g. Shall we send these applications? (you get it as a notification, with the result of the previous step)')
                        : agent?.settings?.task
                          ? t('Empty: its usual task (“{task}”)', { task: agent.settings.task })
                          : t('Its instructions for this step')
                    }
                  />
                  {!question && (
                    <>
                      <label className="check">
                        <input type="checkbox" checked={!!step.forEach} onChange={(e) => setStep(i, { forEach: e.target.checked || undefined })} />
                        {t('For each item in the list given by the previous step (one run per item)')}
                      </label>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={!!step.waitApprovals}
                          onChange={(e) => setStep(i, { waitApprovals: e.target.checked || undefined })}
                        />
                        {t('Wait for my decisions on its “with your approval” actions (an email…) before continuing')}
                      </label>
                      <label className="field step-mail">
                        <span>{t('Its emails, at this step')}</span>
                        <select
                          value={step.mailValidation ?? ''}
                          onChange={(e) => setStep(i, { mailValidation: (e.target.value || undefined) as ScenarioStep['mailValidation'] })}
                        >
                          <option value="">{t('As set for the agent')}</option>
                          <option value="avec_accord">{t('With my approval')}</option>
                          <option value="direct">{t('Sent directly')}</option>
                        </select>
                      </label>
                    </>
                  )}
                  <div className="step-links">
                    <small className="muted">{t('{extra}Then:', { extra: entries.has(step.id) ? t('Starts the scenario. ') : '' })}</small>
                    {outgoing.length === 0 && <small className="muted">{t('end of the scenario.')}</small>}
                    {outgoing.map(({ link, index }) => (
                      <LinkFields
                        key={index}
                        link={link}
                        from={step}
                        steps={steps}
                        agents={agents}
                        back={back.has(link)}
                        onChange={(next) => setLinks(links.map((l, j) => (j === index ? next : l)))}
                        onRemove={() => setLinks(links.filter((_, j) => j !== index))}
                      />
                    ))}
                    {!question && hasParallel(outgoing.map(({ link }) => link).filter((link) => !back.has(link))) && (
                      <small className="muted">{t('Several links for the same condition: they start at the same time, each with the result of this step.')}</small>
                    )}
                    <div className="row">
                      <button type="button" className="ghost small-button" onClick={() => addLink(step)}>
                        <Icon name="plus" size={14} />
                        {question ? t('Add an answer') : outgoing.length === 0 ? t('Add a link') : t('Also send to another step')}
                      </button>
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
          <li className="step add">
            <StepMarker n="+" />
            <div className="step-body">
              <div className="row">
                <button type="button" onClick={() => addStep('agent')} disabled={steps.length >= 20}>
                  {t('Add a step')}
                </button>
                <button type="button" className="ghost" onClick={() => addStep('demander')} disabled={steps.length >= 20}>
                  {t('Add a question for you')}
                </button>
              </div>
            </div>
          </li>
        </ol>
        <p className="muted small">
          {t('Several links for the same condition start at the same time; a step that follows several others waits for all of them. With named outputs, the agent chooses its own. A link to an earlier step makes a loop, with a limited number of turns. A “for each” step receives its list from the previous step.')}
        </p>

        <h2>{t('Safeguards and launch')}</h2>
        <div className="row form-pair">
          <label className="field narrow">
            <span>{t('Cap per run ($)')}</span>
            <input
              type="number"
              min={0.1}
              max={100}
              step={0.1}
              value={draft.maxCost ?? ''}
              placeholder={t('No cap')}
              onChange={(e) => set({ maxCost: e.target.value === '' ? null : Number(e.target.value) })}
            />
            <small>{t('Checked before every request to the model, for every step, even in a simulation. At most 30 step runs per launch.')}</small>
          </label>
        </div>
        <label className="switch">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          <span className="switch-track" aria-hidden />
          <span>{t('Run automatically, on the schedule')}</span>
        </label>
        <ScheduleField value={draft.schedule ?? ''} onChange={(schedule) => set({ schedule })} />
        <ScenarioWatch
          key={scenario?.updated_at ?? 'new'}
          draft={draft}
          agents={usable}
          state={scenario?.watchState ?? null}
          unsaved={!scenario || JSON.stringify(scenario.watch) !== JSON.stringify(draft.watch)}
          onChange={(watch) => set({ watch })}
          check={
            scenario &&
            (async () => {
              const state = await api.checkScenarioWatch(scenario.id);
              await reload();
              return state;
            })
          }
        />
        <p className="muted small">
          {t('A failure with no “if it fails” link stops the scenario, which says why and tells you if it was started by the schedule. The “with your approval” actions of a step (an email…) arrive in “Approvals”; check “wait for my decisions” on the step for the scenario to wait for them before going further.')}
        </p>

        <div className="row">
          <button className="primary" type="submit" disabled={saving || !dirty || !draft.name.trim() || !draft.goal.trim()}>
            {saving ? t('Saving…') : scenario ? t('Save') : t('Create the scenario')}
          </button>
          {!scenario && (
            <a className="button ghost" href="#/scenarios">
              {t('Cancel')}
            </a>
          )}
          {message && <span className={message.ok ? 'muted small' : 'bad-text small'}>{message.text}</span>}
          {scenario && !confirmDelete && (
            <button type="button" className="ghost push-right" onClick={() => setConfirmDelete(true)}>
              {t('Delete')}
            </button>
          )}
        </div>
        {scenario && confirmDelete && (
          <div className="field">
            <span>
              {tr('Delete <strong>{name}</strong>? Its runs stay, with their steps.', { name: scenario.name, strong: (x) => <strong>{x}</strong> })}
            </span>
            <div className="row">
              <button type="button" className="danger" onClick={remove}>
                {t('Confirm deletion')}
              </button>
              <button type="button" className="ghost" onClick={() => setConfirmDelete(false)}>
                {t('Cancel')}
              </button>
            </div>
          </div>
        )}
      </form>

      {scenario && (
        <>
          <div className="settings-card scenario-hook">
            <HookSetting
              id="scenario-address"
              url={`${location.origin}/hooks/scenarios/${scenario.id}`}
              load={() => api.scenarioHook(scenario.id)}
              create={() => api.createScenarioHook(scenario.id)}
              remove={() => api.deleteScenarioHook(scenario.id)}
            >
              {tr('Run the scenario from outside (a form, a shortcut, another service): a POST request to its address, with its key in the <code>Authorization: Bearer</code> header. Its first steps receive whatever is sent (text or JSON) as data; the response gives the run number.', { code: (x) => <code>{x}</code> })}
            </HookSetting>
          </div>
          <h2 className="section-title">{t('Runs')}</h2>
          <ScenarioRunsTable runs={scenario.runs} />
        </>
      )}
    </>
  );
}

/** Start only if there is something new: the read-only tool of an agent, which Ava calls at each due time. */
function ScenarioWatch({
  draft,
  agents,
  state,
  unsaved,
  onChange,
  check,
}: {
  draft: ScenarioInput;
  agents: AgentSummary[];
  state: WatchState | null;
  unsaved: boolean;
  onChange: (watch: ScenarioInput['watch']) => void;
  check?: () => Promise<WatchState>;
}) {
  const { watch } = draft;
  // The parameters as you type them: JSON, not always valid while typing.
  const [input, setInput] = useState(JSON.stringify(watch?.input ?? {}));
  const agentId = watch?.agent ?? draft.steps.find((s) => s.agent)?.agent ?? agents[0]?.id;
  if (!agentId) return null;
  return (
    <WatchSettings
      key={agentId}
      agentId={agentId}
      check={check}
      watch={watch}
      input={input}
      unsaved={unsaved}
      onChange={(next) => {
        if (!watch) setInput('{}');
        onChange(next && { agent: agentId, ...next });
      }}
      onInput={(text) => {
        setInput(text);
        try {
          onChange({ ...watch!, input: JSON.parse(text || '{}') });
        } catch {
          // Not JSON yet: the field says so, and the form is not saved.
        }
      }}
      scenario={{
        state,
        picker: (
          <label className="field">
            <span>{t('With the tools of')}</span>
            <select value={agentId} onChange={(e) => onChange({ agent: e.target.value, tool: '', input: watch!.input })}>
              {!agents.some((a) => a.id === agentId) && <option value={agentId}>{t('{agentId} (not found)', { agentId })}</option>}
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <small>{t('A new file: an agent that has Google Drive. A new email: an agent connected to your mailbox by an MCP server.')}</small>
          </label>
        ),
      }}
    />
  );
}

function ScenarioRunsTable({ runs }: { runs: ScenarioRun[] }) {
  if (runs.length === 0)
    return (
      <EmptyState compact icon="play" title={t('Not run yet')}>
        {t('“Simulate” runs it without changing anything.')}
      </EmptyState>
    );
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th className="col-opt">{t('No.')}</th>
            <th>{t('Status')}</th>
            <th>{t('What happened')}</th>
            <th className="col-opt">{t('Started from##scenario')}</th>
            <th>{t('Start')}</th>
            <th className="col-opt">{t('Duration')}</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr
              key={run.id}
              onClick={() => go(`/scenario-runs/${run.id}`)}
              onKeyDown={(e) => e.key === 'Enter' && go(`/scenario-runs/${run.id}`)}
              tabIndex={0}
              className="clickable"
            >
              <td className="mono muted col-opt">{run.id}</td>
              <td>
                <StatusBadge status={run.status} />
                {run.dry_run ? <span className="badge muted">{t('Simulation')}</span> : null}
              </td>
              <td className="ellipsis" title={run.error ?? undefined}>
                {run.error ?? (run.status === 'termine' ? tn(run.steps.length, '{n} step', '{n} steps') : '')}
              </td>
              <td className="col-opt">{TRIGGER_LABEL[run.trigger] ?? run.trigger}</td>
              <td title={dateTime(run.started_at)}>{ago(run.started_at)}</td>
              <td className="col-opt">{duration(run.started_at, run.ended_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
