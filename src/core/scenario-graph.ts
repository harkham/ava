// The shape of a scenario: its steps, the links between them, and the rules that say which step to start next. Pure
// functions (no database, no agent): the engine (scenarios.ts) calls them, and so do the tests.
//
// A link goes from one step to another, and says when to follow it: the step succeeded (termine), failed (erreur), in
// both cases (toujours), or the agent (or you, for an “Ask me” step) chose this output (choix). Without links, the
// steps follow each other in the order of the list (scenarios from before links existed). A link to a step already
// passed is a loop back, with a maximum number of rounds.
//
// Rules of the engine:
// - a link is resolved when its source step is finished (or skipped), and taken when it is resolved and its condition
//   is met;
// - a step is ready when all its incoming links (except loops back) are resolved and at least one is taken; skipped
//   when all are resolved and none is taken (which in turn skips whatever depends only on it);
// - a step with no incoming link (except loops back) starts the scenario; several start at the same time;
// - when a step offers “choix” outputs, its “termine” link is the default path: taken only if no choice matches.
import { t } from './language.ts';

export type StepKind = 'agent' | 'demander';

export interface ScenarioStep {
  /** Stable: the runs of the step and the links refer to it. */
  id: string;
  /** agent (default): an agent does the step. demander: you answer a question. */
  kind?: StepKind;
  /** The agent of the step ('' for an “Ask me” step). */
  agent: string;
  /** Its instructions (empty: the agent's usual task); the question, for an “Ask me” step. */
  task: string;
  /** For each: the step runs once per item of the list given by the previous step. */
  forEach?: boolean;
  /** Its “with your approval” actions (an email…): the scenario waits for your decisions before going on. */
  waitApprovals?: boolean;
  /** Its emails: with your approval or sent directly, for this step (absent: the agent's setting). */
  mailValidation?: 'avec_accord' | 'direct';
  /** Its position in the graphical editor (optional: placed automatically otherwise). */
  position?: { x: number; y: number };
}

export type LinkWhen = 'termine' | 'erreur' | 'toujours' | 'choix';

/** The end of the scenario, as the target of a link (“Nothing new → end”): not a possible step id. */
export const END = '#fin';

export interface ScenarioLink {
  from: string;
  /** A step, or END. */
  to: string;
  when: LinkWhen;
  /** The name of the output, for a “choix” link. */
  choice?: string;
  /** For a loop back (a link to a step already passed): the maximum number of rounds. */
  max?: number;
}

export interface ScenarioDefinition {
  steps: ScenarioStep[];
  /** Absent: the steps follow each other in the order of the list. */
  links?: ScenarioLink[];
}

export const MAX_STEPS = 20;
export const MAX_CHOICES = 6;
export const MAX_LOOPS = 10;

/** The links of the scenario: the ones it gives, or the order of the list. */
export function linksOf(def: ScenarioDefinition): ScenarioLink[] {
  if (def.links) return def.links;
  return def.steps.slice(1).map((step, i) => ({ from: def.steps[i]!.id, to: step.id, when: 'termine' as const }));
}

export interface Graph {
  steps: ScenarioStep[];
  links: ScenarioLink[];
  byId: Map<string, ScenarioStep>;
  /** The loops back (links to a step already passed): a step does not wait for them. */
  back: Set<ScenarioLink>;
  /** The incoming links of each step, except loops back. */
  incoming: Map<string, ScenarioLink[]>;
  /** All the outgoing links of each step (loops back included). */
  outgoing: Map<string, ScenarioLink[]>;
}

/**
 * Sorts the links: a loop back is a link to a step still being explored (depth-first traversal, in the order of the
 * list). What remains, without the loops back, has no cycle.
 */
export function buildGraph(def: ScenarioDefinition): Graph {
  const links = linksOf(def);
  const byId = new Map(def.steps.map((s) => [s.id, s]));
  const outgoing = new Map<string, ScenarioLink[]>(def.steps.map((s) => [s.id, []]));
  for (const link of links) outgoing.get(link.from)?.push(link);
  const back = new Set<ScenarioLink>();
  const color = new Map<string, 'gris' | 'noir'>();
  const visit = (id: string) => {
    color.set(id, 'gris');
    for (const link of outgoing.get(id) ?? []) {
      if (!byId.has(link.to)) continue;
      const c = color.get(link.to);
      if (c === 'gris') back.add(link);
      else if (!c) visit(link.to);
    }
    color.set(id, 'noir');
  };
  for (const step of def.steps) if (!color.has(step.id)) visit(step.id);
  const incoming = new Map<string, ScenarioLink[]>(def.steps.map((s) => [s.id, []]));
  for (const link of links) if (!back.has(link)) incoming.get(link.to)?.push(link);
  return { steps: def.steps, links, byId, back, incoming, outgoing };
}

const numberOf = (graph: Graph, id: string) => graph.steps.findIndex((s) => s.id === id) + 1;

/** Checks a scenario before saving it: the message of the first error, or null. */
export function validateDefinition(def: ScenarioDefinition, agentExists: (id: string) => boolean): string | null {
  if (def.steps.length === 0) return t('Add at least one step.');
  if (def.steps.length > MAX_STEPS) return t('{max_steps} steps at most.', { max_steps: MAX_STEPS });
  const ids = new Set(def.steps.map((s) => s.id));
  if (ids.size !== def.steps.length) return t('Two steps have the same ID.');
  const graph = buildGraph(def);
  const n = (id: string) => numberOf(graph, id);
  for (const step of def.steps) {
    const kind = step.kind ?? 'agent';
    if (kind === 'agent') {
      if (!step.agent) return t('Choose an agent for step {id}.', { id: n(step.id) });
      if (!agentExists(step.agent)) return t('Unknown agent: {agent}', { agent: step.agent });
    } else if (!step.task.trim()) return t('Step {id} (Ask me) needs a question.', { id: n(step.id) });
    else if (step.task.length > 500) return t('The question of step {id} is too long (500 characters at most: it is sent as a notification).', { id: n(step.id) });
  }
  const seen = new Set<string>();
  for (const link of graph.links) {
    if (!ids.has(link.from) || (!ids.has(link.to) && link.to !== END)) return t('Link to an unknown step: {to}.', { to: ids.has(link.from) ? link.to : link.from });
    if (link.when === 'choix' && !link.choice?.trim()) return t('An exit of step {from} has no name.', { from: n(link.from) });
    const key = `${link.from}>${link.to}>${link.when}>${link.choice?.trim().toLowerCase() ?? ''}`;
    if (seen.has(key)) return t('The link from step {from} to step {to} is duplicated.', { from: n(link.from), to: n(link.to) });
    seen.add(key);
    if (graph.back.has(link) && !(Number.isInteger(link.max) && link.max! >= 1 && link.max! <= MAX_LOOPS)) {
      return t('The loop back from step {from} to step {to} needs a maximum number of rounds (1 to {max_loops}).', { from: n(link.from), to: n(link.to), max_loops: MAX_LOOPS });
    }
  }
  for (const step of def.steps) {
    const choices = choicesOf(graph, step.id);
    if (choices.length > MAX_CHOICES) return t('Step {id} offers more than {max_choices} exits.', { id: n(step.id), max_choices: MAX_CHOICES });
    const hasInput = graph.incoming.get(step.id)!.length > 0;
    if ((step.kind ?? 'agent') === 'demander' && !hasInput) return t('Step {id} (Ask me) must follow another step: you decide on its result.', { id: n(step.id) });
    if (step.forEach) {
      if ((step.kind ?? 'agent') !== 'agent') return t('Step {id}: “for each” needs an agent.', { id: n(step.id) });
      if (!hasInput) return t('Step {id} (for each) must follow a step that gives it the list.', { id: n(step.id) });
      if (choices.length > 0) return t('Step {id} (for each) cannot choose what comes next.', { id: n(step.id) });
      for (const link of graph.incoming.get(step.id)!) {
        if ((graph.byId.get(link.from)!.kind ?? 'agent') !== 'agent') return t('Step {id} (for each) must follow an agent, which gives it the list.', { id: n(step.id) });
      }
    }
  }
  return null;
}

/** The named outputs of a step (“choix” links), in order, without duplicates. */
export function choicesOf(graph: Graph, stepId: string): string[] {
  const names: string[] = [];
  for (const link of graph.outgoing.get(stepId) ?? []) {
    const name = link.choice?.trim();
    if (link.when === 'choix' && name && !names.some((c) => same(c, name))) names.push(name);
  }
  return names;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Finds the output that matches a choice (or a free-form answer), ignoring case and spaces. */
export function matchChoice(graph: Graph, stepId: string, answer: string | null): string | null {
  if (answer === null) return null;
  return choicesOf(graph, stepId).find((c) => same(c, answer)) ?? null;
}

export type StepStatus = 'attente' | 'en_cours' | 'termine' | 'erreur' | 'annule' | 'ignoree';

export const isFinal = (status: StepStatus) => status === 'termine' || status === 'erreur' || status === 'ignoree' || status === 'annule';

/** What must be known about a finished step to decide what comes next. */
export interface Outcome {
  status: StepStatus;
  /** The output chosen (or the answer given, if it matches an output). */
  choice: string | null;
}

/** Is the link taken, given the outcome of its source step? */
export function isTaken(graph: Graph, link: ScenarioLink, source: Outcome): boolean {
  if (source.status === 'erreur') return link.when === 'erreur' || link.when === 'toujours';
  if (source.status !== 'termine') return false;
  switch (link.when) {
    case 'toujours':
      return true;
    case 'erreur':
      return false;
    case 'choix':
      return source.choice !== null && link.choice !== undefined && same(link.choice, source.choice);
    case 'termine':
      // With named outputs, “termine” is the default path: when no choice matches.
      return choicesOf(graph, link.from).length === 0 || source.choice === null;
  }
}

/** A waiting step: ready, skipped (no link taken), or not decidable yet. */
export function readiness(graph: Graph, stepId: string, outcomeOf: (id: string) => Outcome): 'prete' | 'ignoree' | 'attente' {
  const links = graph.incoming.get(stepId) ?? [];
  if (links.length === 0) return 'prete';
  let taken = false;
  for (const link of links) {
    const source = outcomeOf(link.from);
    if (!isFinal(source.status)) return 'attente';
    if (isTaken(graph, link, source)) taken = true;
  }
  return taken ? 'prete' : 'ignoree';
}

/** The steps reached from a step by following the links (except loops back), itself included. */
function reachable(graph: Graph, from: string, reverse = false): Set<string> {
  const seen = new Set<string>([from]);
  const todo = [from];
  while (todo.length > 0) {
    const id = todo.pop()!;
    const next = reverse
      ? (graph.incoming.get(id) ?? []).map((l) => l.from)
      : (graph.outgoing.get(id) ?? []).filter((l) => !graph.back.has(l)).map((l) => l.to);
    for (const other of next) {
      if (!seen.has(other)) {
        seen.add(other);
        todo.push(other);
      }
    }
  }
  return seen;
}

/** The steps reached from this one by following the links (except loops back), itself included. */
export const downstream = (graph: Graph, from: string): Set<string> => reachable(graph, from);

/** The body of a loop: the steps on the paths from the target of the loop back to its source (both included). */
export function loopBody(graph: Graph, link: ScenarioLink): Set<string> {
  const after = reachable(graph, link.to);
  const before = reachable(graph, link.from, true);
  return new Set([...after].filter((id) => before.has(id)));
}

/** The steps that give their list to a “for each” step. */
export function listGivers(graph: Graph): Set<string> {
  const givers = new Set<string>();
  for (const step of graph.steps) if (step.forEach) for (const link of graph.incoming.get(step.id)!) givers.add(link.from);
  return givers;
}
