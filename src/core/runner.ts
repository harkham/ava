// Starts a run: prepares the context (ctx) passed to the agent's harness, records everything in the log, and handles
// the end (result, error, cancellation). Also carries out the actions accepted in “Approvals”.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { textOf } from '../sdk.ts';
import { decideApproval, getApproval, keepWaiting, StillWaiting } from './approvals.ts';
import { budgetReached, budgetStatus } from './budget.ts';
import { saveAttachments } from './attachments.ts';
import { conversationFor, isExposed, markExposed, touchConversation } from './conversations.ts';
import { canSearchWeb, splitModel } from './llm.ts';
import { historyLimit } from './model-servers.ts';
import { callModel, explainApi, isTemporary } from './providers.ts';
import { decisions } from './memory.ts';
import { journalBus, recordEvent } from './journal.ts';
import { askUser } from './questions.ts';
import { addFeedback, notesFor } from './notes.ts';
import { getAgent, getReadyAgent } from './registry.ts';
import { exportReport, reportDestination } from './report-exports.ts';
import { addUsage, conversationRuns, finishRun, markTrialStarted, getRun, insertRun, type Run } from './runs.ts';
import { getSettings } from './settings.ts';
import { stateFor } from './state.ts';
import { accessChoices, executeToolCalls, stringify, toToolDefinition, type Direct, type Guard } from './tools.ts';
import { checkFileName, MAX_RUN_FILE_BYTES, purgeIfSettled, saveRunFile } from './run-files.ts';
import { checkWebWith, resolveAgentTools } from './toolsources.ts';
import type { AgentContext, AnyTool, ModelCall, Attachment, ClaudeParams, Effort, MailLock, ToolAccess, ToolContext, Trigger } from './types.ts';
import { t, translateAll, type Key } from './language.ts';
import { chosenLanguage } from './hive-settings.ts';

/** Replaceable: the tests pass a fake function so as not to spend anything. */
export type ClaudeCall = ModelCall;

const running = new Map<number, { agentId: string; controller: AbortController; trial: boolean }>();

/**
 * The text a chat run is writing right now (the streamed answer), which the Chat page shows before the end. It is the
 * text of the current request: a new request (after tools) starts from scratch.
 */
const writing = new Map<number, string>();
export const textInProgress = (runId: number): string | null => writing.get(runId) || null;

export interface StartOptions {
  trigger: Trigger;
  /** “Check now” can start the agent when there is something new, without publishing a scheduled report. */
  manualCheck?: boolean;
  /** If empty: the agent's default task (settings). */
  task?: string;
  /**
   * Added to the task the harness receives, without becoming the run's task (shown everywhere): for example the tool
   * result that triggered a start on something new. Kept in the log (start event).
   */
  extra?: string;
  /**
   * Added to the task too, but written by Ava herself: the agent does not count as having read outside content (catching
   * up on missed due times, pauses.ts).
   */
  notice?: string;
  /** Simulation: the tools that write and those that need approval are not executed. */
  dryRun?: boolean;
  claudeCall?: ClaudeCall;
  /** Log replay: the model has no tools and the harness does not run. */
  trial?: { sourceId: number; request: ClaudeParams; after?: Promise<Run> };
  /** The message comes from the chat: the agent receives the conversation (ctx.conversation). */
  conversationId?: number;
  /** The files attached to the chat message, already sent to the Files API (ctx.attachments). */
  attachments?: Attachment[];
  /** Task handed over by another run (delegation). */
  parentRunId?: number;
  /** Number of chained delegations so far (0 for a run started by you). */
  depth?: number;
  /** Protected whatever its own setting: a guarded agent that had read outside content hands it the task. */
  guarded?: boolean;
  /** The files provided at launch (Mail form): files of the run, erased at the end. */
  files?: Array<{ name: string; mediaType: string; data: Buffer }>;
  /**
   * The access level of some tools for this launch only, chosen by you (“Approve before sending”): it replaces the
   * agent's level if the tool allows it.
   */
  accessOverrides?: Partial<Record<string, ToolAccess>>;
  /** What sending emails accepts for this launch (Mail form). */
  mailLock?: MailLock;
  /** The effort for this launch only, instead of the agent's (voice conversation: answer fast). */
  effort?: Effort;
  /**
   * The message was dictated in a voice conversation: no request leaves by itself. A number can be misheard, and the
   * countdown would be hidden.
   */
  voice?: boolean;
  /** The message carries something shared from another app: outside content, whatever its text says. */
  shared?: boolean;
}

/** Beyond this, an agent can no longer hand over a task: it keeps them from passing the buck forever. */
const MAX_DELEGATION_DEPTH = 2;

/**
 * Saying that a task could not be done: the run ends as “Error”, with this reason, and keeps the agent's account
 * (otherwise, an agent that politely explains its failure would end as “Done”). Not in the chat (it says so in its
 * answer).
 */
function failTool(onFail: (reason: string) => void): AnyTool {
  return {
    name: 'tache_non_faite',
    description:
      t('Report that you could not do your task: an essential tool is down or was refused, or information or access is missing. The run will be marked “Failed” with this reason, and the user will be notified; your final answer remains your report. Call it only once, right before your final answer. Not for a tool that fails and then works on another try, nor when the task is done and found nothing (“nothing new today” is a success), nor when only a part is missing and the rest is done.'),
    input: z.object({ raison: z.string().min(1).max(300).describe(t('What prevented you from doing the task, in one sentence')) }),
    access: 'lecture',
    needsRun: true,
    run: ({ raison: reason }: { raison: string }) => {
      onFail(reason);
      return t('Noted: the run will be marked “Failed”. Now finish with your report (what happened, what it would take to succeed).');
    },
  };
}

export function startRun(agentId: string, options: StartOptions): { runId: number; done: Promise<Run> } {
  const agent = getReadyAgent(agentId);
  const settings = { ...getSettings(agent), ...(options.effort ? { effort: options.effort } : {}) };
  if (options.trial) settings.model = options.trial.request.model;
  // Harness tools + tools added from the interface, fixed for the whole run.
  // A task the agent declares not done (tache_non_faite tool): the reason, to end as an error.
  let failure: string | null = null;
  const extra = options.trigger !== 'chat' ? [failTool((reason) => (failure = reason))] : [];
  const overrides = options.accessOverrides ?? {};
  const tools = options.trial ? [] : [...resolveAgentTools(agent).filter((t) => !extra.some((e) => e.name === t.name)), ...extra].map((tool) => {
    const access = overrides[tool.name];
    return access && accessChoices(tool).includes(access) ? { ...tool, access } : tool;
  });
  // The files provided are checked before the run is created: no ghost run for a refused name.
  for (const file of options.files ?? []) {
    checkFileName(file.name);
    if (file.data.length > MAX_RUN_FILE_BYTES) throw new Error(t('{name} is too large: 10 MB at most.', { name: file.name }));
  }
  const task = options.task?.trim() || settings.task;
  const dryRun = !!options.trial || (options.dryRun ?? false);
  const report = options.manualCheck ? undefined : reportDestination(agentId, options.trigger, dryRun);
  const depth = options.depth ?? 0;
  // Read before the insert: an unknown conversation stops right away, without a ghost run.
  const conversation = options.conversationId !== undefined ? conversationFor(options.conversationId, historyLimit(settings.model)) : null;
  const instructions = readIfExists(path.join(agent.dir, 'instructions.md'));
  const recent = options.trial ? '' : decisions(agentId, options.conversationId);
  const runId = insertRun({
    agentId,
    trigger: options.trigger,
    task,
    dryRun,
    conversationId: options.conversationId,
    parentRunId: options.parentRunId,
  });
  const attachments = options.attachments ?? [];
  saveAttachments(runId, attachments);
  for (const file of options.files ?? []) saveRunFile(runId, file.name, file.mediaType, file.data, 'depose');
  // The agent's protection: what triggered the run (webhook, something new), its files, what was shared or its conversation
  // may hold outside content; after that, its tools and its web searches.
  const guard: Guard = {
    active: settings.guarded || !!options.guarded,
    exposed: !!options.extra || !!options.shared || attachments.length > 0 || !!options.files?.length || !!conversation?.about ||
      (options.conversationId !== undefined && isExposed(options.conversationId)) || options.trigger === 'agent',
  };
  // Only a message you wrote in the chat can stand for your approval. The one of a task handed over was written by Ava.
  const { conversationId } = options;
  const direct: Direct | undefined = options.trigger === 'chat' && conversationId !== undefined && !options.voice
    ? {
        written: () => conversationRuns(conversationId).filter((run) => run.trigger === 'chat').map((run) => run.task).join('\n'),
        done: new Set(),
        leave: (approvalId) => leaveSoon(approvalId, runId),
      }
    : undefined;
  const controller = new AbortController();
  running.set(runId, { agentId, controller, trial: !!options.trial });

  const call = options.claudeCall ?? callModel;
  const toolContext: ToolContext = {
    agentId,
    runId,
    dryRun,
    notes: notesFor(agentId),
    state: stateFor(agentId),
    log: (message, data) => recordEvent(runId, 'log', message, data),
    signal: controller.signal,
    // Handing a task over to another agent: a full run of its own, attached to this one. It inherits the simulation,
    // and stops if you stop this one. It also inherits the protection: otherwise, a text read here could have the
    // writing done by an agent that is not protected.
    async delegate(targetId, subTask, { verbatim = false } = {}) {
      if (targetId === agentId) throw new Error(t('An agent cannot hand a task to itself.'));
      if (depth >= MAX_DELEGATION_DEPTH) throw new Error(t('Too many chained delegations: answer with what you have.'));
      const child = startRun(targetId, {
        trigger: 'agent',
        task: subTask,
        dryRun,
        claudeCall: options.claudeCall,
        parentRunId: runId,
        depth: depth + 1,
        // What you shared from another app is in the message too, and you did not write it.
        guarded: guard.active && guard.exposed && (!verbatim || !!options.shared),
      });
      const target = getAgent(targetId)?.def?.name ?? targetId;
      recordEvent(runId, 'sous_execution', t('Task handed to {target} (run #{runId})', { target, runId: child.runId }), { runId: child.runId, agentId: targetId });
      const stop = () => cancelRun(child.runId);
      controller.signal.addEventListener('abort', stop, { once: true });
      try {
        return await child.done;
      } finally {
        guard.exposed = true;
        controller.signal.removeEventListener('abort', stop);
      }
    },
    // Asking you a question and waiting for your answer: only for a run that blocks nobody. In the chat, the
    // conversation would wait for hours; for a task handed over, so would the agent that handed it over.
    ...(options.trigger !== 'chat' && options.parentRunId === undefined
      ? { askUser: (question: string, choices: string[]) => askUser({ runId, agentId, question, choices, signal: controller.signal }) }
      : {}),
    ...(options.mailLock ? { mailLock: options.mailLock } : {}),
  };
  let requests = 0;
  const noWeb = !canSearchWeb(settings.model) && tools.some((tool) => tool.server);

  const ctx: AgentContext = {
    ...toolContext,
    agent: { id: agentId, name: agent.def.name, dir: agent.dir },
    run: { id: runId, trigger: options.trigger, dryRun },
    task: [task, options.notice, options.extra].filter(Boolean).join('\n\n'),
    settings,
    signal: controller.signal,
    instructions: () => instructions + (noWeb ? noWebNote(settings.model) : '') + languageNote(),
    decisions: recent,
    async claude(params) {
      // Spending cap reached: no more requests this month (a run in progress stops too).
      const budget = budgetStatus(agent);
      if (budget.over) throw new Error(budgetReached(agent, budget));
      requests++;
      recordEvent(runId, 'requete_claude', t('Request #{requests} → {model}', { requests, model: params.model }), withoutBase64(params));
      const started = performance.now();
      // Only the chat reads the answer as a stream: the page shows it while it is being written.
      const onText = options.conversationId !== undefined ? (text: string) => {
        writing.set(runId, text);
        journalBus.emit('text', runId, text);
      } : undefined;
      const response = await call(params, controller.signal, onText);
      // The text written before tools is not in the final answer (the harness keeps the text of the last one): it
      // leaves the screen while the tools work, and the page shows what they are doing.
      if (response.stop_reason === 'tool_use') writing.delete(runId);
      const ms = Math.round(performance.now() - started);
      addUsage(runId, response.model, response.usage);
      if (response.content.some((b) => b.type.endsWith('_tool_result'))) guard.exposed = true;
      recordEvent(runId, 'reponse_claude', t('Response #{requests}: {stop_reason} ({ms} s)', { requests, stop_reason: response.stop_reason, ms: (ms / 1000).toFixed(1) }), {
        model: response.model,
        stop_reason: response.stop_reason,
        stop_details: response.stop_details,
        content: response.content,
        usage: response.usage,
        duration_ms: ms,
        request_id: (response as { _request_id?: string | null })._request_id ?? null,
      });
      return response;
    },
    toolDefinitions: (model = settings.model) => tools.filter((tool) => !tool.server || canSearchWeb(model)).map((tool) => toToolDefinition(tool, model)),
    conversation,
    attachments,
    runTools: (content) =>
      executeToolCalls(content, { tools, runId, dryRun, signal: controller.signal, toolContext, guard, direct }),
  };

  const done = (async (): Promise<Run> => {
    recordEvent(runId, 'debut', t('{name}: {text}', { name: agent.def.name, text: translateAll(TRIGGER_LABEL[options.trigger]) }) + (dryRun ? t(' (simulation)') : ''), {
      task,
      ...(options.extra || options.notice ? { extra: [options.notice, options.extra].filter(Boolean).join('\n\n') } : {}),
      settings,
      roleLength: instructions.length,
      ...(options.trial ? { sourceId: options.trial.sourceId } : {}),
      dryRun,
      ...(attachments.length > 0 ? { attachments: attachments.map((a) => a.name) } : {}),
    });
    try {
      // Each variant waits for the cost of the previous one before checking the cap.
      if (options.trial?.after) {
        await options.trial.after;
        controller.signal.throwIfAborted();
        markTrialStarted(runId);
      }
      if (!options.trial) checkWebWith(agent, settings.model);
      const result = options.trial ? await simulateAnswer(ctx, options.trial.request) : await agent.def.run(ctx);
      if (failure !== null) {
        const message = t('Task not done: {failure}', { failure });
        finishRun(runId, 'erreur', result ?? null, message);
        recordEvent(runId, 'erreur', message, { result: result ?? null });
      } else {
        finishRun(runId, 'termine', result ?? null, null);
        recordEvent(runId, 'fin', t('Finished'), { result: result ?? null });
      }
    } catch (error) {
      const aborted = controller.signal.aborted;
      const message = aborted ? t('Stopped on request') : explain(error);
      finishRun(runId, aborted ? 'annule' : 'erreur', null, message);
      recordEvent(runId, 'erreur', message, { stack: error instanceof Error ? error.stack : String(error), ...(isTemporary(error) ? { temporary: true } : {}) });
    } finally {
      running.delete(runId);
      writing.delete(runId);
      // What is still pending (an unanswered question, a tool called just before the stop): cancelled, so that a late
      // answer does not start anything on behalf of a finished run.
      controller.abort();
      if (options.conversationId !== undefined) {
        touchConversation(options.conversationId);
        if (guard.exposed) markExposed(options.conversationId);
      }
    }
    // Its files are erased when nothing is waiting for them any more.
    purgeIfSettled(runId);
    const run = getRun(runId)!;
    if (report) await exportReport(run, report);
    return run;
  })();

  return { runId, done };
}

/** The role of the chat mentions the web: a model without it would make up what it could not look up. */
const noWebNote = (model: string): string =>
  t('\n\n## No web here\nYou run on {model}, which cannot search the web: `web_search` and `web_fetch` do not exist in this conversation, whatever is said above. When an answer needs the web, say so instead of guessing. The user can choose a Claude or OpenAI model in Settings.', { model: splitModel(model)?.name ?? model });

async function simulateAnswer(ctx: AgentContext, request: ClaudeParams) {
  const answer = await ctx.claude(request);
  if (answer.stop_reason !== 'end_turn' && answer.stop_reason !== 'stop_sequence') {
    throw new Error(t('Incomplete answer ({stop_reason}).', { stop_reason: answer.stop_reason }));
  }
  return textOf(answer);
}

export function cancelRun(runId: number): boolean {
  const entry = running.get(runId);
  entry?.controller.abort();
  return !!entry;
}

export function isRunning(runId: number): boolean {
  return running.has(runId);
}

/**
 * Is this agent working? The trials of the lab do not count, unless you ask for them: they call no tool, and a due time
 * must not be skipped because of them.
 */
export function isAgentRunning(agentId: string, { trials = false } = {}): boolean {
  return [...running.values()].some((entry) => entry.agentId === agentId && (trials || !entry.trial));
}

/**
 * Accepted requests whose action is still running. Their status changes only at the end: without this lock, a second
 * click (or a second device) in the meantime would start the action again, or mark it as rejected while it is running.
 */
const accepting = new Set<number>();

/** Carries out a pending action you have just accepted, with the parameters the agent had asked for. */
export async function acceptApproval(id: number): Promise<void> {
  const approval = getApproval(id);
  if (!approval || approval.status !== 'en_attente' || accepting.has(id)) throw new Error(t('Request #{id} not found or already handled', { id }));
  accepting.add(id);
  clearTimeout(leaving.get(id)?.timer);
  const runId = approval.run_id;
  try {
    const agent = getReadyAgent(approval.agent_id);
    const tool = resolveAgentTools(agent).find((t) => t.name === approval.tool);
    if (!tool) throw new Error(t('The agent no longer has a tool {tool}', { tool: approval.tool }));
    const toolContext: ToolContext = {
      agentId: agent.id,
      runId,
      dryRun: false,
      notes: notesFor(agent.id),
      state: stateFor(agent.id),
      log: (message, data) => runId !== null && recordEvent(runId, 'log', message, data),
      approved: true,
      approvalId: id,
    };
    const result = stringify(await tool.run(tool.input.parse(approval.input), toolContext));
    decideApproval(id, 'acceptee', result);
    if (runId !== null) recordEvent(runId, 'validation', t('Request #{id} approved and executed', { id }), { result });
  } catch (error) {
    // Nothing was done, and nothing is lost: you can accept it again later.
    if (error instanceof StillWaiting) throw error;
    const message = explain(error);
    decideApproval(id, 'echec', message);
    if (runId !== null) recordEvent(runId, 'validation', t('Request #{id} approved but failed', { id }), { error: message });
    throw error;
  } finally {
    accepting.delete(id);
    leaving.delete(id);
    // The last decision awaited releases the files of the run.
    if (runId !== null) purgeIfSettled(runId);
  }
}

/** Replaceable: the tests do not wait. */
export const directDelay = { ms: 5000 };
/**
 * The requests that leave by themselves, because you asked for them in the chat. Kept in memory on purpose: after a
 * restart, they are ordinary requests that wait for you.
 */
const leaving = new Map<number, { at: number; timer: NodeJS.Timeout }>();

/** In how long this request leaves by itself, in milliseconds (0: it is leaving; null: it waits for you). */
export function leavesIn(id: number): number | null {
  const entry = leaving.get(id);
  return entry ? Math.max(0, entry.at - Date.now()) : null;
}

function leaveSoon(id: number, runId: number): number {
  const timer = setTimeout(() => void leaveNow(id, runId), directDelay.ms);
  timer.unref();
  leaving.set(id, { at: Date.now() + directDelay.ms, timer });
  return Math.ceil(directDelay.ms / 1000);
}

async function leaveNow(id: number, runId: number): Promise<void> {
  try {
    // After an answer that was stopped or failed, you are told to send your message again: the action would go twice.
    const status = getRun(runId)?.status;
    if (status !== 'en_cours' && status !== 'termine') throw new StillWaiting(t('The answer was interrupted.'));
    await acceptApproval(id);
  } catch (error) {
    leaving.delete(id);
    // Any other failure is already recorded with the request.
    if (!(error instanceof StillWaiting)) return;
    keepWaiting(id, error.message);
    recordEvent(runId, 'validation', t('Request #{id} is waiting for you: {reason}', { id, reason: error.message }), { approvalId: id });
  }
}

/**
 * Rejects a request. With a reason, it is added to the feedback note of the agent that made it, whichever it is: it
 * will know why next time. The line keeps the tool and your reason, not the summary of the action: written by the
 * agent, it may contain text from outside (an email, a page), which has no place in a pinned note.
 */
export function rejectApproval(id: number, reason?: string): void {
  const approval = getApproval(id);
  if (!approval || approval.status !== 'en_attente' || accepting.has(id)) throw new Error(t('Request #{id} not found or already handled', { id }));
  clearTimeout(leaving.get(id)?.timer);
  leaving.delete(id);
  decideApproval(id, 'refusee', null);
  const agent = getAgent(approval.agent_id);
  if (reason && agent) {
    addFeedback({ agentId: agent.id, agentName: agent.def?.name ?? agent.id, runId: approval.run_id, what: t('Rejected ({tool})', { tool: approval.tool }), text: reason });
  }
  if (approval.run_id !== null) {
    recordEvent(approval.run_id, 'validation', t('Request #{id} rejected{extra}', { id, extra: reason ? t(': {text}', { text: reason.replace(/\s+/g, ' ') }) : '' }));
    purgeIfSettled(approval.run_id);
  }
}

const decidable = (id: number) => getApproval(id)?.status === 'en_attente' && !accepting.has(id);
/** In the order the agent asked for them: an action can depend on the one before it. */
const inOrder = (ids: number[]) => [...new Set(ids)].sort((a, b) => a - b);

/**
 * Accepts these requests, one after the other. The first failure stops there: what follows may depend on it, so it keeps
 * waiting for your decision. A request already decided elsewhere is skipped.
 */
export async function acceptApprovals(ids: number[]): Promise<{ accepted: number; failed: { id: number; error: string } | null; left: number }> {
  let accepted = 0;
  const list = inOrder(ids);
  for (const id of list) {
    if (!decidable(id)) continue;
    try {
      await acceptApproval(id);
      accepted++;
    } catch (error) {
      return { accepted, failed: { id, error: explain(error) }, left: list.filter(decidable).length };
    }
  }
  return { accepted, failed: null, left: 0 };
}

/** Rejects these requests. The reason is remembered once per agent, not once per request. */
export function rejectApprovals(ids: number[], reason?: string): number {
  const told = new Set<string>();
  const list = inOrder(ids).filter(decidable);
  for (const id of list) {
    const agentId = getApproval(id)!.agent_id;
    rejectApproval(id, told.has(agentId) ? undefined : reason);
    told.add(agentId);
  }
  return list.length;
}

const TRIGGER_LABEL: Record<Trigger, string> = {
  manuel: 'started from the interface',
  planifie: 'started by the schedule',
  nouveaute: 'started because there is something new',
  // Scenarios no longer exist: only for the runs they left in the history.
  scenario: 'step of a scenario',
  webhook: 'started from outside (API key)',
  cli: 'started from the command line',
  test: 'test',
  chat: 'chat message',
  agent: 'task handed over by another agent',
};

/**
 * The language chosen in Settings, stated after the role: the role may be written in another one, or ask for another
 * one. Nothing if it was never chosen.
 */
function languageNote(): string {
  if (!chosenLanguage()) return '';
  return t('\n\n## Language\nWrite to the user in English (answers, notebook notes, notifications, questions), even if your role is written in another language or asks for another one. Anything addressed to someone else (an email, a letter) stays in its recipient’s language.');
}

function readIfExists(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

/** In place of a file in the log; the lab recognizes it (laboratory.ts). */
export const NOT_KEPT = '[{n} characters in base64, not kept in the log]' satisfies Key;

/**
 * The request as we keep it in the log: a base64 file (PDF read by drive_lire…) is replaced in it by its size.
 * Otherwise it would be copied again at each round, and at each chat message. The request that is sent is intact.
 */
function withoutBase64(params: ClaudeParams): unknown {
  return JSON.parse(
    JSON.stringify(params, (_key, value) =>
      value?.type === 'base64' && typeof value.data === 'string'
        ? { ...value, data: t(NOT_KEPT, { n: value.data.length }) }
        : value,
    ),
  );
}

function explain(error: unknown): string {
  return explainApi(error) ?? (error instanceof Error ? error.message : String(error));
}
