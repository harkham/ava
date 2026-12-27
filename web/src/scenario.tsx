// What a scenario's editor, its graph and the page of a run share: the rules of the graph (the same as
// src/core/scenario-graph.ts), the automatic layout, the numbered cell of a step and the editor of a link.
import { END, type AgentSummary, type ScenarioLink, type ScenarioStep, type StepState, type StepStatus } from './api';
import { Icon } from './lib';
import { t } from './language';

export const isQuestion = (step: ScenarioStep) => step.kind === 'demander';

/** “Letters”, “Ask me”. */
export function stepName(step: ScenarioStep, agents: AgentSummary[] | undefined): string {
  if (isQuestion(step)) return t('Ask');
  if (!step.agent) return t('Step without an agent');
  return agents?.find((a) => a.id === step.agent)?.name ?? t('{agent} (not found)', { agent: step.agent });
}

/** A free id for a new step (e1, e2…). */
export function newStepId(steps: ScenarioStep[]): string {
  const taken = new Set(steps.map((s) => s.id));
  for (let n = steps.length + 1; ; n++) if (!taken.has(`e${n}`)) return `e${n}`;
}

/** Loop backs: the links to a step still being explored (traversal in the order of the list), like the server. */
export function backLinks(steps: ScenarioStep[], links: ScenarioLink[]): Set<ScenarioLink> {
  const ids = new Set(steps.map((s) => s.id));
  const back = new Set<ScenarioLink>();
  const color = new Map<string, 'gris' | 'noir'>();
  const visit = (id: string) => {
    color.set(id, 'gris');
    for (const link of links.filter((l) => l.from === id && ids.has(l.to))) {
      const c = color.get(link.to);
      if (c === 'gris') back.add(link);
      else if (!c) visit(link.to);
    }
    color.set(id, 'noir');
  };
  for (const step of steps) if (!color.has(step.id)) visit(step.id);
  return back;
}

/** The steps with no incoming link (loop backs aside): they start the scenario. */
export function entrySteps(steps: ScenarioStep[], links: ScenarioLink[]): Set<string> {
  const back = backLinks(steps, links);
  const reached = new Set(links.filter((l) => !back.has(l)).map((l) => l.to));
  return new Set(steps.filter((s) => !reached.has(s.id)).map((s) => s.id));
}

/** The simple chain (each step to the next, nothing else): that of a scenario from before links existed. */
export const chainOf = (steps: ScenarioStep[]): ScenarioLink[] => steps.slice(1).map((s, i) => ({ from: steps[i]!.id, to: s.id, when: 'termine' }));
export const isChain = (steps: ScenarioStep[], links: ScenarioLink[]) => JSON.stringify(links) === JSON.stringify(chainOf(steps));

export const NODE_W = 200;
export const NODE_H = 64;
const GAP_X = 40;
const GAP_Y = 84;

/**
 * The automatic layout, from top to bottom: one row per rank (the longest series of links from the start), the steps of
 * the same rank side by side, centered. Readable on a phone too, where width is short.
 */
export function autoLayout(steps: ScenarioStep[], links: ScenarioLink[]): Map<string, { x: number; y: number }> {
  const back = backLinks(steps, links);
  const forward = links.filter((l) => !back.has(l) && l.to !== END);
  const rank = new Map<string, number>(steps.map((s) => [s.id, 0]));
  // Without the loop backs, the graph has no cycle: as many passes as steps are enough.
  for (let pass = 0; pass < steps.length; pass++) {
    for (const link of forward) rank.set(link.to, Math.max(rank.get(link.to) ?? 0, (rank.get(link.from) ?? 0) + 1));
  }
  const byRank = new Map<number, string[]>();
  for (const step of steps) byRank.set(rank.get(step.id)!, [...(byRank.get(rank.get(step.id)!) ?? []), step.id]);
  const positions = new Map<string, { x: number; y: number }>();
  for (const [r, ids] of byRank) {
    ids.forEach((id, i) => positions.set(id, { x: (i - (ids.length - 1) / 2) * (NODE_W + GAP_X), y: r * (NODE_H + GAP_Y) }));
  }
  return positions;
}

/** A step: its number in a cell, whose color tells its state. */
export type MarkerState = 'todo' | 'ready' | 'running' | 'done' | 'failed' | 'skipped';
export function StepMarker({ n, state = 'todo' }: { n: number | string; state?: MarkerState }) {
  return (
    <svg className={`step-marker ${state}`} width="32" height="32" viewBox="0 0 32 32" aria-hidden>
      <path d="M16 2.5 27.7 9.25v13.5L16 29.5 4.3 22.75V9.25z" />
      <text x="16" y="16" dominantBaseline="central" textAnchor="middle">
        {n}
      </text>
    </svg>
  );
}

/** The state of a step in a run, as a cell and in words. */
export function stepLook(status: StepStatus, scenarioRunning: boolean): { marker: MarkerState; label: string; tone: string } {
  switch (status) {
    case 'en_cours':
      // A restart interrupted the run: the step is no longer in progress.
      return scenarioRunning ? { marker: 'running', label: t('Running'), tone: 'info' } : { marker: 'failed', label: t('Interrupted##step'), tone: 'warn' };
    case 'termine':
      return { marker: 'done', label: t('Done'), tone: 'ok' };
    case 'erreur':
      return { marker: 'failed', label: t('Error'), tone: 'bad' };
    case 'annule':
      return { marker: 'failed', label: t('Stopped'), tone: 'muted' };
    case 'ignoree':
      return { marker: 'skipped', label: t('Skipped'), tone: 'muted' };
    default:
      return scenarioRunning ? { marker: 'todo', label: t('Upcoming'), tone: 'muted' } : { marker: 'skipped', label: t('Not started'), tone: 'muted' };
  }
}

/** Was the link followed, given the state of its starting step (same rules as the server)? */
export function wasTaken(link: ScenarioLink, links: ScenarioLink[], states: Record<string, StepState>): boolean {
  const source = states[link.from];
  if (!source) return false;
  if (source.status === 'erreur') return link.when === 'erreur' || link.when === 'toujours';
  if (source.status !== 'termine') return false;
  if (link.when === 'toujours') return true;
  if (link.when === 'erreur') return false;
  const same = (a?: string | null, b?: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
  if (link.when === 'choix') return same(link.choice, source.choice);
  const hasChoices = links.some((l) => l.from === link.from && l.when === 'choix');
  return !hasChoices || !source.choice;
}

/** What a link says, in a few words (graph, list). */
export function linkText(link: ScenarioLink, from: ScenarioStep | undefined, back: boolean): string {
  const base =
    link.when === 'choix'
      ? t('“{choice}”', { choice: link.choice })
      : link.when === 'erreur'
        ? from && isQuestion(from)
          ? t('no answer')
          : t('if it fails')
        : link.when === 'toujours'
          ? t('in all cases')
          : from && isQuestion(from)
            ? t('other answer')
            : '';
  return back ? t('{extra}back ×{max}', { extra: base ? `${base}, ` : '', max: link.max ?? 1 }) : base;
}

const CONDITIONS = (question: boolean): Array<[ScenarioLink['when'], string]> =>
  question
    ? [
        ['choix', t('If you answer…')],
        ['termine', t('Other answer')],
        ['erreur', t('No answer in time')],
        ['toujours', t('In all cases')],
      ]
    : [
        ['termine', t('If it succeeds')],
        ['choix', t('If the agent chooses…')],
        ['erreur', t('If it fails')],
        ['toujours', t('In all cases')],
      ];

/**
 * The editor of a link: the condition (and the name of the output), the destination, the number of rounds of a loop
 * back.
 */
export function LinkFields({
  link,
  from,
  steps,
  agents,
  back,
  onChange,
  onRemove,
}: {
  link: ScenarioLink;
  from: ScenarioStep;
  steps: ScenarioStep[];
  agents: AgentSummary[] | undefined;
  back: boolean;
  onChange: (link: ScenarioLink) => void;
  onRemove: () => void;
}) {
  const question = isQuestion(from);
  return (
    <div className="link-row">
      <select
        value={link.when}
        onChange={(e) => {
          const when = e.target.value as ScenarioLink['when'];
          onChange({ ...link, when, choice: when === 'choix' ? (link.choice ?? '') : undefined });
        }}
        aria-label={t('When to follow this link')}
      >
        {CONDITIONS(question).map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
      {link.when === 'choix' && (
        <input
          className="link-choice"
          value={link.choice ?? ''}
          maxLength={60}
          onChange={(e) => onChange({ ...link, choice: e.target.value })}
          placeholder={question ? t('e.g. Send') : t('e.g. Some offers')}
          aria-label={t('Output name')}
        />
      )}
      <span className="link-arrow" aria-hidden>
        →
      </span>
      <select value={link.to} onChange={(e) => onChange({ ...link, to: e.target.value })} aria-label={t('Go to')}>
        {steps.map((s, i) => (
          <option key={s.id} value={s.id}>
            {t('Step {i} · {s}', { i: i + 1, s: stepName(s, agents) })}
          </option>
        ))}
        <option value={END}>{t('End of the scenario')}</option>
      </select>
      {back && (
        <label className="link-max" title={t('A link to an earlier step: a loop, with a limited number of turns')}>
          <span>{t('loop back, max turns')}</span>
          <input type="number" min={1} max={10} value={link.max ?? 2} onChange={(e) => onChange({ ...link, max: Number(e.target.value) || 1 })} />
        </label>
      )}
      <button type="button" className="ghost icon-only" onClick={onRemove} aria-label={t('Remove this link')}>
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
