// HTTP routes of the chat: the conversations with the main agent (hive, “chat” harness). Each message sent starts a run
// of this agent. The interface follows the answers live over SSE.
import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  attachmentsOf,
  checkFiles,
  deleteConversationFiles,
  deleteFiles,
  MAX_FILES,
  MAX_TOTAL_BYTES,
  checkFilesFor,
  uploadFiles,
} from './core/attachments.ts';
import { approvalsOfRuns } from './core/approvals.ts';
import { aboutOf, createConversation, deleteConversation, editConversation, getConversation, listConversations } from './core/conversations.ts';
import { dailyText } from './core/daily.ts';
import { journalBus, listEvents, type RunEvent } from './core/journal.ts';
import { markConversationViewed } from './core/notifications.ts';
import { canSearchWeb, providerOf } from './core/llm.ts';
import { callsOfApprovals } from './core/phone.ts';
import { getAgent, getReadyAgent } from './core/registry.ts';
import { leavesIn, startRun, textInProgress } from './core/runner.ts';
import { childRuns, conversationRuns, getRun, type Run } from './core/runs.ts';
import { getSettings } from './core/settings.ts';
import { stateFor } from './core/state.ts';
import type { Attachment } from './core/types.ts';
import { t, translateAll } from './core/language.ts';

/** The agent that answers in the chat. */
export const CHAT_AGENT = 'hive';

/** false on a model server you connected: the first screen of the chat must not promise a search. */
export function chatSearchesWeb(): boolean {
  const agent = getAgent(CHAT_AGENT);
  return !agent?.def || canSearchWeb(getSettings(getReadyAgent(CHAT_AGENT)).model);
}

const Id = z.object({ id: z.coerce.number().int() });
const Message = z.object({
  message: z.string().trim().min(1, 'Empty message').max(20_000),
  // The attached files, in base64: checked (type, size) before anything is sent to the Files API.
  files: z
    .array(z.object({ name: z.string().trim().min(1).max(200), type: z.string().max(200), data: z.string() }))
    .max(MAX_FILES)
    .default([]),
  // Dictated in a voice conversation: the answer will be read aloud.
  voice: z.boolean().default(false),
  // Its text or its files come from another app (“Share”): outside content.
  shared: z.boolean().default(false),
});
/**
 * Added to the message Ava receives in a voice conversation, without changing the message that is kept (shown in the
 * chat): her answer will be read aloud. On the message rather than in the system prompt: switching from writing to
 * speaking does not change the start of the request (cache, thinking kept). The effort does not shorten the answer: the
 * length is asked for here.
 */
export const VOICE_NOTE =
  '(Voice conversation: this message was dictated, and your answer will be read aloud. Answer the way people speak: one sentence if possible, three at most. The answer first (the number, the yes or no, the name), without an introduction, without repeating the question, and without details or explanations unless you are asked for them. For example: “You’ve spent 47 euros on groceries since Monday.” If you hand a task to an agent, ask it only for what you need to answer, not for a report, and don’t say where the answer comes from. If an action still needs approval, say so in a few words. No Markdown, lists, tables, emoji or web addresses.)';

/** Ava's personality (Settings): in writing (system prompt, read by the harness), when speaking (voice instruction). */
const Personality = z.object({
  ecrit: z.string().trim().max(2000, '2,000 characters at most').default(''),
  oral: z.string().trim().max(2000, '2,000 characters at most').default(''),
});
export type Personality = z.infer<typeof Personality>;
/** Stored in the state of the chat agent (ctx.state): the “chat” harness reads it under this key. */
const PERSONALITY_KEY = 'personnalite';

export function getPersonality(): Personality {
  return { ecrit: '', oral: '', ...stateFor(CHAT_AGENT).get<Partial<Personality>>(PERSONALITY_KEY) };
}

/** The voice instruction, followed by the speaking personality if you wrote one: it has the last word. */
export function voiceNote(): string {
  const { oral: spoken } = getPersonality();
  const note = translateAll(VOICE_NOTE);
  return spoken ? `${note}\n${t('(Your spoken personality, which takes precedence over these instructions if it contradicts them: {spoken})', { spoken })}` : note;
}
/** A new conversation can start from a report (“Discuss”): the run it is about. Or answer the message of the day. */
const NewConversation = Message.extend({ aboutRunId: z.number().int().optional(), aboutDay: z.boolean().optional() });
/** The files in base64 (a third more) and the text: beyond this, Fastify refuses the message (1 MB by default). */
const BODY_LIMIT = Math.ceil((MAX_TOTAL_BYTES * 4) / 3) + 1024 * 1024;
const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/**
 * Sends the files to the Files API (after checking them), then starts the answer with them. If the start fails, the
 * files sent are deleted: nothing stays with the provider for a message that did not go out.
 */
async function withFiles<T>(agentId: string, files: z.infer<typeof Message>['files'], start: (attachments: Attachment[]) => T): Promise<T> {
  const incoming = files.map((f) => ({ name: f.name, type: f.type, data: Buffer.from(f.data, 'base64') }));
  checkFiles(incoming);
  const { model } = getSettings(getReadyAgent(agentId));
  checkFilesFor(model, incoming);
  const attachments = await uploadFiles(incoming, providerOf(model));
  try {
    return start(attachments);
  } catch (error) {
    await deleteFiles(attachments.map((a) => a.fileId));
    throw error;
  }
}

function checkMention(message: string, count: number) {
  const match = /^@([a-z0-9-]+)(?:\s|$)/i.exec(message);
  if (!match) return;
  const target = match[1]!.toLowerCase();
  if (target === CHAT_AGENT || (target === 'ava' && !getAgent('ava'))) return;
  if (!getAgent(target)?.def) throw httpError(400, t('Agent unavailable: @{target}', { target }));
  if (count) throw httpError(400, t('A mention only passes text along. Send attachments to Ava.'));
  if (!message.slice(match[0].length).trim()) throw httpError(400, t('Add a task after the mention.'));
}

const agentName = (id: string) => getAgent(id)?.def?.name ?? id;

/** What the agent is doing right now, in simple words, from its log (only while it is working). */
function activityOf(runId: number): string[] {
  const steps: string[] = [];
  for (const event of listEvents(runId)) {
    const data = (event.data ?? {}) as Record<string, any>;
    if (event.type === 'reponse_claude') {
      for (const block of (data.content ?? []) as Array<Record<string, any>>) {
        if (block.type !== 'server_tool_use') continue;
        if (block.name === 'web_search') steps.push(t('Searching the web: “{query}”', { query: block.input?.query ?? '…' }));
        else if (block.name === 'web_fetch') steps.push(t('Reading {url}', { url: hostOf(block.input?.url) }));
      }
    } else if (event.type === 'appel_outil') {
      const name = event.title;
      if (name.startsWith('agent_')) {
        const id = name.slice('agent_'.length).replaceAll('_', '-');
        steps.push(t('Handing a task to {id}', { id: agentName(id) }));
      } else if (name === 'carnet_ecrire') steps.push(t('Writing in the notebook'));
      else if (name.startsWith('carnet_')) steps.push(t('Checking the notebook'));
      else steps.push(t('Using {name}', { name }));
    }
  }
  return steps.filter((step, i) => step !== steps[i - 1]);
}

function hostOf(url: unknown): string {
  try {
    return new URL(String(url)).host;
  } catch {
    return t('a page');
  }
}

/** Cost of a run, including the tasks handed over. */
function totalCost(run: Run): number {
  return childRuns(run.id).reduce((sum, child) => sum + totalCost(child), run.cost_usd);
}

/** A run and all the tasks handed over below it, at any depth. */
function withDelegations(runId: number): number[] {
  return [runId, ...childRuns(runId).flatMap((child) => withDelegations(child.id))];
}

function messageView(run: Run) {
  const approvals = approvalsOfRuns(withDelegations(run.id));
  const calls = callsOfApprovals(approvals);
  return {
    runId: run.id,
    message: run.task,
    attachments: attachmentsOf(run.id).map(({ name, kind, size }) => ({ name, kind, size })),
    status: run.status,
    reply: run.result,
    // The answer being written (streamed), only while it is working: reply remains the finished answer.
    partial: run.status === 'en_cours' ? textInProgress(run.id) : null,
    error: run.error,
    startedAt: run.started_at,
    endedAt: run.ended_at,
    costUsd: totalCost(run),
    activity: run.status === 'en_cours' ? activityOf(run.id) : [],
    delegations: childRuns(run.id).map((child) => ({
      runId: child.id,
      agentId: child.agent_id,
      agentName: agentName(child.agent_id),
      status: child.status,
    })),
    // The actions put in “Approvals” by Ava or by the agents she handed a task over to: to be decided in the
    // conversation.
    approvals: approvals.map((approval) => ({ ...approval, agentName: agentName(approval.agent_id), call: calls.get(approval.id) ?? null, leavesIn: leavesIn(approval.id) })),
  };
}

export async function registerChatApi(app: FastifyInstance): Promise<void> {
  const chatAgent = () => {
    const agent = getAgent(CHAT_AGENT);
    if (!agent?.def) throw httpError(404, t('The chat agent (data/agents/{chat_agent}) is missing or broken.', { chat_agent: CHAT_AGENT }));
    return { id: agent.id, name: agent.def.name };
  };

  app.get('/api/conversations', async () => listConversations());
  app.post('/api/conversations/search', async (req) => {
    const { query, archived, offset } = z.object({
      query: z.string().max(150), archived: z.boolean(), offset: z.number().int().nonnegative().default(0),
    }).parse(req.body);
    return listConversations(50, archived, query, offset);
  });
  app.patch('/api/conversations/:id', async (req) => {
    const patch = z.object({ title: z.string().trim().min(1).max(120), pinned: z.boolean(), archived: z.boolean() }).partial().parse(req.body);
    return editConversation(Id.parse(req.params).id, patch);
  });

  app.get('/api/chat/personality', async () => getPersonality());

  app.put('/api/chat/personality', async (req) => {
    const personality = Personality.parse(req.body);
    stateFor(CHAT_AGENT).set(PERSONALITY_KEY, personality);
    return personality;
  });

  // A stream covers only one answer. Its opening and its end read the state again so that no event is missed.
  app.get('/api/conversations/:id/stream', async (req, reply) => {
    const { id } = Id.parse(req.params);
    const { run, visible } = z.object({ run: z.coerce.number().int(), visible: z.string().optional() }).parse(req.query);
    const current = getRun(run);
    if (!current || current.conversation_id !== id) throw httpError(404, t('Message not found.'));
    const stream = new Readable({ read() {} });
    const send = (payload: unknown) => stream.push('data: ' + JSON.stringify(payload) + '\n\n');
    let last = '';
    const onText = (runId: number, text: string) => {
      if (runId !== run || last === text) return;
      send(last && text.startsWith(last) ? { append: text.slice(last.length) } : { text });
      last = text;
    };
    const update = () => {
      const row = getRun(run);
      if (!row || row.status !== 'en_cours' || row.conversation_id !== id) {
        cleanup();
        send({ done: true });
        stream.push(null);
      } else {
        const message = messageView(row);
        last = message.partial ?? '';
        send({ message });
      }
    };
    const onEvent = (e: RunEvent) => {
      if (e.run_id === run && e.type !== 'log') update();
    };
    const timer = setInterval(() => {
      if (visible === '1') markConversationViewed(id);
      stream.push(': actif\n\n');
    }, 2500);
    const cleanup = () => {
      clearInterval(timer);
      journalBus.off('text', onText);
      journalBus.off('event', onEvent);
    };
    journalBus.on('text', onText);
    journalBus.on('event', onEvent);
    reply.raw.once('close', cleanup);
    stream.once('close', cleanup);
    if (visible === '1') markConversationViewed(id);
    update();
    return reply.type('text/event-stream').header('Cache-Control', 'no-store, no-transform').header('X-Accel-Buffering', 'no').send(stream);
  });

  app.get('/api/conversations/:id', async (req) => {
    const { id } = Id.parse(req.params);
    const conversation = getConversation(id);
    if (!conversation) throw httpError(404, t('Conversation #{id} not found', { id }));
    // The page is on screen: no need to send a notification for the answer that arrives.
    if ((req.query as { visible?: string }).visible === '1') markConversationViewed(id);
    const messages = conversationRuns(id).map(messageView);
    const about = aboutOf(id);
    return {
      conversation,
      agent: chatAgent(),
      // Without the text of the report: the page shows where the conversation comes from, with a link to the run.
      about: about && { runId: about.runId, agentId: about.agentId, agentName: about.agentName, task: about.task, startedAt: about.startedAt },
      messages,
      busy: messages.some((m) => m.status === 'en_cours'),
    };
  });

  // New conversation, with its first message.
  app.post('/api/conversations', { bodyLimit: BODY_LIMIT }, async (req) => {
    const { message, files, aboutRunId, aboutDay, voice, shared } = NewConversation.parse(req.body);
    checkMention(message, files.length);
    const agent = chatAgent();
    if (aboutRunId !== undefined) {
      const run = getRun(aboutRunId);
      if (!run) throw httpError(404, t('Run #{aboutRunId} not found', { aboutRunId }));
      if (run.status !== 'termine' || !run.result) throw httpError(400, t('Run #{aboutRunId} has no report.', { aboutRunId }));
    }
    return withFiles(agent.id, files, (attachments) => {
      const conversation = createConversation(agent.id, message, { runId: aboutRunId, day: aboutDay ? dailyText() : undefined });
      const { runId } = startRun(agent.id, {
        trigger: 'chat',
        task: message,
        conversationId: conversation.id,
        attachments,
        extra: voice ? voiceNote() : undefined,
        effort: voice ? 'low' : undefined,
        voice,
        shared,
      });
      return { id: conversation.id, runId };
    });
  });

  app.post('/api/conversations/:id/messages', { bodyLimit: BODY_LIMIT }, async (req) => {
    const { id } = Id.parse(req.params);
    const { message, files, voice, shared } = Message.parse(req.body);
    // One message at a time: the next one starts from the history saved at the end of the previous answer.
    const check = () => {
      const conversation = getConversation(id);
      if (!conversation) throw httpError(404, t('Conversation #{id} not found', { id }));
      if (conversationRuns(id).some((run) => run.status === 'en_cours')) throw httpError(409, t('Wait until the current answer is finished.'));
      return conversation;
    };
    checkMention(message, files.length);
    const { agent_id: agentId } = check(); // before sending the files…
    return withFiles(agentId, files, (attachments) => {
      // …and again after: during the upload, another message may have been sent.
      const conversation = check();
      const { runId } = startRun(conversation.agent_id, {
        trigger: 'chat',
        task: message,
        conversationId: id,
        attachments,
        extra: voice ? voiceNote() : undefined,
        effort: voice ? 'low' : undefined,
        voice,
        shared,
      });
      return { runId };
    });
  });

  app.delete('/api/conversations/:id', async (req) => {
    const { id } = Id.parse(req.params);
    if (conversationRuns(id).some(r => r.status === 'en_cours')) throw httpError(409, t('Wait until the answer is finished.'));
    // The files first: once the conversation is deleted, its runs no longer lead to it.
    await deleteConversationFiles(id);
    deleteConversation(id);
    return { ok: true };
  });
}
