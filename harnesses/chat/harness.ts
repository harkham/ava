/**
 * “chat” harness: the one of Ava, the agent of the Chat page.
 *
 * This file is yours: run() below is all the logic, with nothing hidden. The name, description and role come from the
 * agent that uses it (data/agents/hive/).
 *
 * It talks with you from the Chat page: each message you send is a run, which receives the history of the conversation
 * (ctx.conversation). It answers by itself when it can (notebook, web) and hands the rest over to your other agents:
 * each one is a tool (agent_depenses…), and each task handed over is a run of that agent, visible in History.
 *
 * - instructions.md (in the agent's folder): its role, read again at each message.
 * - Started outside the chat (Run tab, terminal), it answers the task without history.
 */
import {
  defineHarness,
  locale,
  t,
  textOf,
  today,
  type Attachment,
  type BetaContentBlockParam,
  type BetaMessage,
  type ConversationAbout,
  type BetaMessageParam,
  type BetaTextBlockParam,
} from '../../src/sdk.ts';
import { hiveDiagnostic } from '../../src/tools/diagnostic.ts';
import { agentTools } from '../../src/tools/agents.ts';
import { notebookTools } from '../../src/tools/notebook.ts';
import { creationTools } from '../../src/tools/creation.ts';
import { reminderTools } from '../../src/tools/reminders.ts';
import { webTools } from '../../src/tools/web.ts';

const MAX_TURNS = 20;

export default defineHarness({
  name: 'Chat',
  description:
    'A conversation: keeps the chat history, answers with the notebook and the web, and hands tasks to the other agents.',
  // A function rather than a list: the other agents are read again at each message, so a new agent shows up by itself.
  // (The platform removes the tool that would hand a task over to the agent itself.)
  tools: () => [...notebookTools, ...webTools, ...reminderTools, hiveDiagnostic, ...creationTools, ...agentTools()],
  defaults: {
    effort: 'medium',
    task: 'Introduce yourself in a few lines: what you can do and which agents you can hand tasks to.',
    schedule: null,
    // It reads the web and can reach every other agent: after outside content, writes wait for your approval.
    guarded: true,
  },

  async run(ctx) {
    // The system prompt, cached as in the harness template: role + personality + date + notebook. The personality in
    // writing is set in Settings (stored in the agent's state); the spoken one comes with the voice instruction, on the
    // message.
    const written = ctx.state.get<{ ecrit?: string }>('personnalite')?.ecrit?.trim();
    const personality = written
      ? t('\n\n## Your personality in writing\n{written}\n(It takes precedence over the tone described above. In a voice conversation, follow the note attached to the message instead.)', { written })
      : '';
    const system: BetaTextBlockParam[] = [
      {
        type: 'text',
        text: `${ctx.instructions()}${personality}\n\n${t('Today: {date}.', { date: today() })}\n\n${ctx.notes.forPrompt()}${ctx.decisions ?? ''}`,
        cache_control: { type: 'ephemeral' },
      },
    ];
    // The conversation so far (empty at the first message, or outside the chat), then your new message: the report it
    // is about if it was opened with “Discuss” (as long as it is not in the history yet: the first message may have
    // failed), the attached files (referred to by their file_id, the API already has them), then your text. They stay
    // in the history, so the next messages can still refer to them.
    const about = ctx.conversation?.history.length === 0 ? ctx.conversation.about : null;
    const joined = [...(about ? [reportBlock(about)] : []), ...ctx.attachments.map(attachmentBlock)];
    const message: BetaMessageParam = {
      role: 'user',
      content: joined.length === 0 ? ctx.task : [...joined, { type: 'text', text: ctx.task }],
    };
    const messages: BetaMessageParam[] = [...(ctx.conversation?.history ?? []), message];

    // A mention at the start sends the text directly to the agent. The rest of the conversation stays private.
    const mention = ctx.conversation && /^@([a-z0-9-]+)\s+([\s\S]+)/i.exec(ctx.task);
    if (mention && mention[1]!.toLowerCase() !== 'hive' &&
        (mention[1]!.toLowerCase() !== 'ava' || ctx.toolDefinitions().some((candidate) => 'name' in candidate && candidate.name === 'agent_ava'))) {
      const id = mention[1]!.toLowerCase();
      const tool = 'agent_' + id.replaceAll('-', '_');
      if (!ctx.delegate || !ctx.toolDefinitions().some((candidate) => 'name' in candidate && candidate.name === tool)) throw new Error(t('Agent unavailable: @{id}', { id }));
      if (ctx.attachments.length) throw new Error(t('A mention only passes text along. Send attachments to Ava.'));
      const run = await ctx.delegate(id, mention[2]!, { verbatim: true });
      if (run.status !== 'termine') throw new Error(run.error || t('Task interrupted.'));
      const text = run.result || t('(Finished without a written answer.)');
      ctx.conversation?.save([...messages, { role: 'assistant', content: text }]);
      return text;
    }

    for (let turn = 1; turn <= MAX_TURNS; turn++) {
      const response = await ctx.claude({
        model: ctx.settings.model,
        max_tokens: 16000,
        system,
        tools: ctx.toolDefinitions(),
        messages,
        // Automatic caching of the history: from one message to the next (less than 5 minutes), the conversation
        // already sent is read back from the cache.
        cache_control: { type: 'ephemeral' },
        thinking: {
          type: 'adaptive',
          display: 'summarized',
          // Each thinking block is tied to the system prompt and the tools of the request that produced it. Here, they
          // change from one message to the next (date, notebook, new agents): the API would then reject the history
          // (error 400 on recent accounts). Instead, we ask it to drop the thinking blocks that are no longer valid;
          // the text and the tool results stay.
          block_binding: { prefix_mismatch_behavior: 'drop_block' },
        },
        output_config: { effort: ctx.settings.effort },
        ...(ctx.settings.model.includes('haiku')
          ? { betas: ['thinking-binding-controls-2026-08-01'] }
          : { betas: ['thinking-binding-controls-2026-08-01', 'server-side-fallback-2026-07-01'], fallbacks: 'default' as const }),
      });

      messages.push({ role: 'assistant', content: response.content });

      switch (response.stop_reason) {
        case 'tool_use':
          // Our own tools (notebook, other agents). Web searches are already done by the API.
          messages.push({ role: 'user', content: await ctx.runTools(response.content) });
          continue;
        case 'pause_turn':
          // The API paused a long piece of work on its side (web searches): we send it back as is so that it continues.
          continue;
        case 'refusal':
          throw new Error(t('Request refused by the model: {explanation}', { explanation: response.stop_details?.explanation ?? t('no explanation') }));
        case 'max_tokens':
          throw new Error(t('Answer cut off: max_tokens reached.'));
        default:
          // We keep the whole conversation (thinking and tool results included) for your next message. Nothing is kept
          // if we get here with an error: you can send your message again.
          ctx.conversation?.save(messages);
          return withSources(response);
      }
    }
    throw new Error(t('Stopped after {max_turns} turns without a final answer.', { max_turns: MAX_TURNS }));
  },
});

/**
 * An agent's report (the result of a run) or the message of the day, attached as a text document: its title says where
 * it comes from.
 */
function reportBlock(about: ConversationAbout): BetaContentBlockParam {
  const date = new Date(about.startedAt).toLocaleString(locale(), { dateStyle: 'full', timeStyle: 'short' });
  return {
    type: 'document',
    source: { type: 'text', media_type: 'text/plain', data: about.report },
    ...(about.runId === null
      ? { title: t('Message of the day'), context: t('What Ava showed the user on {date}. Their message answers it. They decide on the requests with the buttons of the page: you cannot do it for them.', { date }) }
      : {
          title: t('Report from {agentName} (run #{runId})', { agentName: about.agentName, runId: about.runId }),
          context: t('Produced on {date}, for the task: {task}', { date, task: about.task }),
        }),
  };
}

/** An attached file, as the API reads it: an image, or a document (PDF, text) that carries its name. */
function attachmentBlock(file: Attachment): BetaContentBlockParam {
  return file.kind === 'image'
    ? { type: 'image', source: { type: 'file', file_id: file.fileId } }
    : { type: 'document', source: { type: 'file', file_id: file.fileId }, title: file.name };
}

/** The text of the answer, followed by the web pages cited (the citations the API attaches to the text). */
function withSources(response: BetaMessage): string {
  const sources = new Map<string, string>();
  for (const block of response.content) {
    if (block.type !== 'text') continue;
    for (const citation of block.citations ?? []) {
      if ('url' in citation && citation.url) sources.set(citation.url, ('title' in citation && citation.title) || citation.url);
    }
  }
  const text = textOf(response);
  if (sources.size === 0) return text;
  return t('{text}\n\nSources:\n{x}', { text, x: [...sources].map(([url, title]) => `- [${title}](${url})`).join('\n') });
}
