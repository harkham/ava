// The notifier tool: an agent notifies you itself on your phone (“3 expenses without a category this week”). “Write”
// level: in a simulation, nothing is sent. Tapping the notification opens the log of the run that sent it.
import { sendPush } from '../core/push.ts';
import { getAgent } from '../core/registry.ts';
import { defineTool, z } from '../sdk.ts';
import { t, tn } from '../core/language.ts';

export const notifierTool = defineTool({
  name: 'notifier',
  description:
    'Sends a notification to the user’s phone. Keep it for what deserves their attention now (an anomaly, a deadline, an expected result); not to say that all is well. One or two sentences.',
  input: z.object({
    titre: z.string().min(1).max(80).describe('Short title'),
    message: z.string().min(1).max(300).describe('The message, one or two sentences'),
    urgent: z
      .boolean()
      .optional()
      .describe('True only if waiting a few hours would be a problem: ignores quiet hours'),
  }),
  access: 'ecriture',
  onlyYou: true,
  run: async ({ titre: title, message, urgent }, ctx) => {
    const name = getAgent(ctx.agentId)?.def?.name ?? ctx.agentId;
    const { sent, held, repeated } = await sendPush('agent', {
      title: t('{name}: {text}', { name, text: title }),
      body: message,
      url: ctx.runId ? `#/runs/${ctx.runId}` : '#/',
      tag: `agent-${ctx.agentId}-${Date.now()}`,
      urgent,
    });
    if (repeated) return t('Already sent recently: noted in Ava, without a new notification.');
    if (held) return t('Noted in Ava: the user will receive it at the end of their quiet hours.');
    return sent > 0
      ? tn(sent, 'Notification sent ({n} device).', 'Notification sent ({n} devices).')
      : t('Nothing sent: no device accepts messages from agents (Settings, Notifications).');
  },
});

// The demander tool: the agent asks you a question and waits for your answer (4 hours at most), then resumes. The
// question arrives as a notification and in “Approvals”. Only for a run that blocks nobody (scheduled, started by hand,
// after another agent…): in the chat or for a task handed over, it asks its question in its answer.
export const askTool = defineTool({
  name: 'demander',
  description:
    'Asks the user a question and waits for the answer (up to 4 hours): they receive it as a notification and answer in “Approvals”. Keep it for a decision that is theirs to make or information you really lack; offer answers when possible. One question at a time, clear and self-contained (they do not see your context).',
  input: z.object({
    question: z.string().min(1).max(500).describe('The question, with the context needed to answer it'),
    choix: z.array(z.string().min(1).max(80)).max(6).optional().describe('Suggested answers (they can also answer freely)'),
  }),
  access: 'lecture',
  needsRun: true,
  run: async ({ question, choix: choice }, ctx) => {
    if (!ctx.askUser) {
      return t('Cannot wait for an answer here (a conversation, or a task handed over by another agent): ask your question in your final answer, and stop there.');
    }
    const answer = await ctx.askUser(question, choice ?? []);
    return answer === null
      ? t('No answer from the user in time: continue with the most cautious option, and say so in your answer.')
      : t('The user’s answer: {answer}', { answer });
  },
});

export const notifierTools = [notifierTool, askTool];
