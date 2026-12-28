// The Reminders pack: remind the user of something at a given time, once. A notification reaches only them, so it leaves
// without an approval, even after outside content (onlyYou). An SMS or a call follows the rules of Tools → Phone, when
// the reminder is set: at the time, it leaves by itself.
import { getApproval } from '../core/approvals.ts';
import { askedInChat, calledFromChat, FREE_SMS_PER_DAY, freeSms } from '../core/phone.ts';
import { CHANNELS, checkReminder, deleteReminder, dueTime, getReminder, MAX_TEXT, pendingReminders, remindersReachYou, setReminder, spokenTime, type Reminder, type Wanted } from '../core/reminders.ts';
import type { ToolContext } from '../core/types.ts';
import { defineTool, z } from '../sdk.ts';
import { t } from '../core/language.ts';

const ReminderInput = z.object({
  text: z.string().trim().min(1).max(MAX_TEXT).describe('What to remember, as the user will read it at that time: a complete sentence, with the place or the number they will need'),
  at: z.string().trim().regex(/^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d$/).optional().describe('When, in the user’s time zone: YYYY-MM-DD HH:MM'),
  in_minutes: z.number().int().min(1).max(100_000).optional().describe('Instead of at: in how many minutes'),
  channel: z.enum(CHANNELS).default('notification').describe('The notification always goes out. “sms” or “call”: also an SMS, or a call where a voice says it, to the user’s own phone, only if they ask for it'),
});
type Input = z.infer<typeof ReminderInput>;
const wantedOf = ({ text, at, in_minutes, channel }: Input, from?: Date): Wanted => ({ text, channel, due: dueTime(at, in_minutes, from) });

/** Two reminders asked for in the same message can both leave by themselves: the time is part of the target. */
const targetOf = (number: string | null, input: Input): string | null => number && `${number} ${input.at ?? input.in_minutes} ${input.text}`;
/** Your own number may not be saved: the error then comes from the preview, with what to do. */
const orNull = (number: () => string | null): string | null => {
  try {
    return number();
  } catch {
    return null;
  }
};

/** You may approve “in 10 minutes” a while after it was asked: the time stays the one you read in the request. */
function requestedAt(ctx: ToolContext): Date | undefined {
  const created = ctx.approvalId !== undefined ? getApproval(ctx.approvalId)?.created_at : undefined;
  return created ? new Date(created) : undefined;
}

const viewOf = (reminder: Reminder) => ({ id: reminder.id, when: spokenTime(new Date(reminder.due_at)), text: reminder.text, channel: reminder.channel });

const setOne = defineTool({
  name: 'reminder_set',
  description:
    'Reminds the user of something at a given time, once: a notification on their phone, even during their quiet hours. Use it as soon as they say “remind me”, or when they agree to it. The result gives the day and the time: say them in your answer. For something that comes back (every day, every Monday), propose an agent instead. An SMS or a call may wait for the user’s approval: the result says so.',
  input: ReminderInput,
  access: 'ecriture',
  acts: true,
  onlyYou: true,
  needsApproval: ({ channel }) => channel !== 'notification',
  // The reminders already waiting count too: otherwise, a loop would prepare as many SMS as it wants.
  withoutApproval: ({ channel }) => channel === 'sms' && freeSms('me') && pendingReminders().filter((r) => r.channel === 'sms').length < FREE_SMS_PER_DAY,
  asked: (input, written) => (input.channel === 'notification' ? null : targetOf(orNull(() => askedInChat('me', written)), input)),
  fromChat: (input) => (input.channel === 'call' ? targetOf(orNull(() => calledFromChat('me')), input) : null),
  preview: (input) => {
    const wanted = wantedOf(input);
    checkReminder(wanted);
    const params = { when: spokenTime(wanted.due), text: input.text };
    if (input.channel === 'call') return t('Reminder on {when}, with a call to your phone: “{text}”', params);
    if (input.channel === 'sms') return t('Reminder on {when}, with an SMS to your phone: “{text}”', params);
    return t('Reminder on {when}: “{text}”', params);
  },
  run: (input, ctx) => {
    const reminder = setReminder(wantedOf(input, requestedAt(ctx)), ctx.agentId);
    ctx.log(t('Reminder set for {when}', { when: spokenTime(new Date(reminder.due_at)) }), { reminderId: reminder.id });
    return {
      set: viewOf(reminder),
      ...(remindersReachYou() ? {} : { warning: t('No device receives the reminders: the user can turn on notifications in Settings. Until then, a reminder only shows in Ava.') }),
    };
  },
});

const list = defineTool({
  name: 'reminder_list',
  description: 'The reminders that are waiting, in order: id, day and time, text, channel. Call it before reminder_cancel, or when the user asks what they have planned.',
  input: z.object({}),
  access: 'lecture',
  run: () => ({ reminders: pendingReminders().map(viewOf) }),
});

const cancel = defineTool({
  name: 'reminder_cancel',
  description: 'Cancels a reminder that is waiting, by its id (reminder_list). To change one: cancel it, then set another.',
  input: z.object({ id: z.number().int() }),
  access: 'ecriture',
  preview: ({ id }) => {
    const reminder = waiting(id);
    return t('Cancel the reminder of {when}: “{text}”', { when: spokenTime(new Date(reminder.due_at)), text: reminder.text });
  },
  run: ({ id }) => {
    const reminder = waiting(id);
    deleteReminder(id);
    return { cancelled: viewOf(reminder) };
  },
});

function waiting(id: number): Reminder {
  const reminder = getReminder(id);
  if (!reminder || reminder.notified_at) throw new Error(t('No reminder #{id} is waiting.', { id }));
  return reminder;
}

export const reminderTools = [setOne, list, cancel];
