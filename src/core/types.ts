// The contracts between the platform, the harnesses and the agents. A harness = harnesses/<id>/harness.ts in the
// repository, which exports defineHarness({...}): its run(ctx) method is the loop that talks to Claude. An agent = a
// data folder data/agents/<id>/ (agent.json, instructions.md) that chooses its harness.
import type Anthropic from '@anthropic-ai/sdk';
import type { z } from 'zod';

export type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
export type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
export type BetaContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
export type BetaTool = Anthropic.Beta.Messages.BetaTool;
export type BetaToolResultBlockParam = Anthropic.Beta.Messages.BetaToolResultBlockParam;
export type BetaTextBlockParam = Anthropic.Beta.Messages.BetaTextBlockParam;
export type BetaContentBlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;
/** A tool definition for the API: one of our tools (BetaTool) or a tool run by the API itself (web_search…). */
export type BetaToolUnion = Anthropic.Beta.Messages.BetaToolUnion;
export type ClaudeParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

/**
 * A call to the model, in the Claude API format whatever the provider. With onText, the response arrives as a stream,
 * and onText receives the text written so far at each chunk.
 */
export type ModelCall = (params: ClaudeParams, signal: AbortSignal, onText?: (text: string) => void) => Promise<BetaMessage>;

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
/** `scenario`: only in the history, scenarios no longer exist. */
export type Trigger = 'manuel' | 'planifie' | 'nouveaute' | 'scenario' | 'webhook' | 'cli' | 'test' | 'chat' | 'agent';

/**
 * Access level of a tool, applied by ctx.runTools:
 * - lecture    : run directly, even in a simulation;
 * - ecriture   : run directly, except in a simulation;
 * - validation : not run, a request arrives in “Approvals” and the tool runs when you accept it.
 */
export type ToolAccess = 'lecture' | 'ecriture' | 'validation';

/** What a tool receives to do its work (also when it is run later, after your approval). */
export interface ToolContext {
  agentId: string;
  runId: number | null;
  /** Simulation: nothing is changed (passed on to the agents a task is handed to). */
  dryRun: boolean;
  notes: NotesApi;
  state: StateApi;
  log(message: string, data?: unknown): void;
  /**
   * Hands a task to another agent: a normal run of that agent, attached to this one, whose end is awaited. Absent when
   * the tool runs after an approval (no current run left to attach the task to). verbatim: the task is what the user
   * typed, word for word (a mention in the chat), so outside content cannot have steered it.
   */
  delegate?(agentId: string, task: string, options?: { verbatim?: boolean }): Promise<{ id: number; status: string; result: string | null; error: string | null }>;
  /**
   * Asks the user a question and waits for the answer (null: no answer in time). Absent in the chat and for a task
   * handed over: there, the agent asks its question in its reply, without blocking the conversation.
   */
  askUser?(question: string, choices: string[]): Promise<string | null>;
  /** You have just accepted the call in “Approvals” (the tool no longer has to ask for your approval). */
  approved?: boolean;
  /** The number of this request, for an action whose result comes later (a call). */
  approvalId?: number;
  /** Aborted when you stop the run (absent after an approval). */
  signal?: AbortSignal;
  /**
   * What sending emails accepts for this run (Mail's form): the account, the recipients (To and Cc, exactly), the
   * subject given and, in “exact text”, the text. The tool refuses anything that differs, even if the agent asks for
   * it.
   */
  mailLock?: MailLock;
}

export interface MailLock {
  account?: string;
  /** The recipients: all of them, and only them (no blind copy, no reply-to address). */
  to?: string[];
  cc?: string[];
  subject?: string;
  text?: string;
}

export interface ToolDef<S extends z.ZodObject = z.ZodObject> {
  /** Letters, digits, _ and - only (API constraint). */
  name: string;
  /** What Claude reads to decide whether to use the tool: when to use it, what it returns. */
  description: string;
  input: S;
  /** JSON schema sent to Claude, if it does not come from Zod (tools of MCP servers). */
  jsonSchema?: Record<string, unknown>;
  access: ToolAccess;
  /**
   * The tool needs the current run (e.g. ctx.delegate): it cannot wait for your approval, and the interface does not
   * offer “With your approval” for it.
   */
  needsRun?: boolean;
  /**
   * The tool acts outside Ava (sends an email…): never “lecture”, which would also run it in a simulation. It stays
   * “with your approval” or “ecriture”.
   */
  acts?: boolean;
  /**
   * Never without your approval, whatever the settings of the agent or of a launch: no other level is offered (a phone
   * call, an SMS). Only you can open an exception, in the settings of the tool itself: asked, fromChat, withoutApproval.
   */
  approvalOnly?: boolean;
  /**
   * Whether this very call waits for your approval although the tool runs directly: only a part of what it does calls for
   * it (a reminder that phones you). The exceptions below apply to it too.
   */
  needsApproval?(input: z.infer<S>): boolean;
  /**
   * Whether you let this very call run right away, wherever it comes from and whatever was read before: only for what
   * reaches nobody but you (an SMS to your own number).
   */
  withoutApproval?(input: z.infer<S>): boolean;
  /**
   * Whether what you wrote yourself in the chat already asks for this very action: the target it is for, or null. The
   * request then leaves by itself after a few seconds, during which you can cancel it (src/core/tools.ts).
   */
  asked?(input: z.infer<S>, written: string): string | null;
  /**
   * Whether you let this action leave the same way each time it is requested in the chat, even if you did not write its
   * target or if the conversation has read outside content, which may then have steered it: its target, or null.
   */
  fromChat?(input: z.infer<S>): string | null;
  /**
   * What it returns comes from outside (a document, an MCP server, another agent) and may contain malicious
   * instructions: a guarded agent (AgentSettings.guarded) then asks for your approval before writing.
   */
  external?: boolean;
  /** Reaches only you (a notification): never held back by the protection. */
  onlyYou?: boolean;
  run(input: z.infer<S>, ctx: ToolContext): unknown | Promise<unknown>;
  /** Optional: a sentence that describes the call, shown in “Approvals” (e.g. “Delete note #3 "Shopping"”). */
  preview?(input: z.infer<S>, ctx: ToolContext): string | Promise<string>;
  /**
   * Tool run by the model's API itself (web search…): its definition for a given model, in Claude's format. Ava only
   * declares it; run() is never called (see defineServerTool).
   */
  server?(model: string): BetaToolUnion;
}
export type AnyTool = ToolDef<any>;

export interface AgentSettings {
  enabled: boolean;
  schedule: string | null;
  /** The model used: its own (ownModel), otherwise Ava's general model. */
  model: string;
  /** Its own model, instead of the general model (null: it follows the general model). */
  ownModel: string | null;
  effort: Effort;
  task: string;
  /** Only when there is something new: the tool Ava calls at each due time (null: started at each due time). */
  watch: WatchConfig | null;
  /** Spending cap in dollars per month (null: no cap). */
  monthlyBudget: number | null;
  /**
   * As soon as the run has read outside content, its write tools wait for your approval, and so do those of the agents
   * it hands a task to (src/core/tools.ts).
   */
  guarded: boolean;
  /** Its corrections are checked again when its instructions or its model change (src/core/corrections.ts). */
  checkCorrections: boolean;
}

/**
 * A read-only tool of the agent and its parameters: Ava calls it herself, and starts the agent if the result changes.
 */
export interface WatchConfig {
  filter?: { list: string; key: string; field: string; op: 'all' | 'equals' | 'contains' | 'empty' | 'above'; value: string };
  tool: string;
  input: Record<string, unknown>;
}

/** A harness: its loop (run) and its basic tools. Its name and description are shown when you choose it. */
export interface HarnessDef {
  name: string;
  description: string;
  /**
   * The tools declared in the code. A function is read again at each run: useful for a list that changes, like the
   * other agents (agentTools).
   */
  tools: AnyTool[] | (() => AnyTool[]);
  /**
   * Starting values; the interface (Settings) can replace them. The model is not one of them: it is Ava's general
   * model.
   */
  defaults: { effort: Effort; task: string; schedule?: string | null; guarded?: boolean };
  /** The loop. What it returns becomes the result of the run. */
  run(ctx: AgentContext): Promise<string | void>;
}

/**
 * An agent ready to run: its harness, with the agent's name, description (what Ava reads to hand it a task) and default
 * task (agent.json).
 */
export type AgentDef = HarnessDef;

export interface Note {
  id: number;
  /** 'global': read by all agents. 'agents': only by those in `agents`. */
  scope: 'global' | 'agents';
  /** The agents that read it when scope is 'agents' (empty otherwise). */
  agents: string[];
  title: string;
  content: string;
  author: string;
  /** Pinned: the agent receives it in full in its prompt. Otherwise, only its title. */
  pinned: boolean;
  created_at: string;
  updated_at: string;
}

export interface NotesApi {
  /** Notes the agent can see: the global ones + its own. */
  list(): Note[];
  search(query: string): Note[];
  get(id: number): Note | undefined;
  create(input: { title: string; content: string; scope?: 'global' | 'agent' }): Note;
  update(id: number, patch: { title?: string; content?: string }): Note;
  remove(id: number): void;
  /** Who reads the note, as seen by this agent: “all agents”, “you only”, “you and depenses”. */
  where(note: Note): string;
  /** The notebook formatted for a system prompt. */
  forPrompt(): string;
}

export interface StateApi {
  get<T = unknown>(key: string): T | undefined;
  set(key: string, value: unknown): void;
}

export interface AgentContext extends ToolContext {
  agent: { id: string; name: string; dir: string };
  run: { id: number; trigger: Trigger; dryRun: boolean };
  /** What the agent is asked to do in this run. */
  task: string;
  settings: AgentSettings;
  /** Aborted when you click “Stop”. */
  signal: AbortSignal;
  /** Content of instructions.md, read again at each run. */
  instructions(): string;
  decisions?: string;
  /**
   * Call to the model in params.model, in the Claude API format (client.beta.messages.create): for the model of
   * another provider, Ava translates the request and the response. Both are recorded in the log.
   */
  claude(params: ClaudeParams): Promise<BetaMessage>;
  /** The agent's tools in the format the API expects (for the model in the settings, or the one given). */
  toolDefinitions(model?: string): BetaToolUnion[];
  /** The chat conversation the task comes from, or null outside the chat. */
  conversation: ConversationApi | null;
  /** The files attached to your message in the chat, already sent to the Files API (empty otherwise). */
  attachments: Attachment[];
  /** Runs the tool_use blocks of a response and returns the tool_result blocks to send back to Claude. */
  runTools(content: BetaContentBlock[]): Promise<BetaToolResultBlockParam[]>;
}

/**
 * A file attached to a chat message. A message refers to it by its file_id; Ava replaces it with the one of the right
 * provider.
 */
export interface Attachment {
  fileId: string;
  name: string;
  /** The type sent to the API (text/plain for a .csv or a .md). */
  mediaType: string;
  /** The block that carries it in a message: image, or document (PDF, text). */
  kind: 'image' | 'document';
  /** Size in bytes. */
  size: number;
}

/**
 * What a conversation is about: the report it was opened from with “Discuss” (a finished run and its result), or the
 * message of the day it answers.
 */
export interface ConversationAbout {
  /** Null: the message of the day. */
  runId: number | null;
  agentId: string;
  agentName: string;
  task: string;
  /** The result of the run, or the text of the message. */
  report: string;
  startedAt: string;
}

/** A chat conversation, as seen by the harness. */
export interface ConversationApi {
  id: number;
  /**
   * Opened from a report: to attach to the message as long as the history is empty (the first message may have failed).
   */
  about: ConversationAbout | null;
  /** The messages exchanged so far, in the API format (thinking and tool results included). */
  history: BetaMessageParam[];
  /** Replaces the history: to call at the end of a successful reply, with all the messages. */
  save(messages: BetaMessageParam[]): void;
}
