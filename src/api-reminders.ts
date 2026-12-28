// Routes of the reminders: those that are waiting, the last ones sent, and the form of their page. You write there
// yourself: an SMS or a call to your own phone needs no other approval.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { missingForCalls, missingForSms, phoneSettings } from './core/phone.ts';
import { CHANNELS, deleteReminder, dueTime, MAX_TEXT, pendingReminders, remindersReachYou, sentReminders, setReminder } from './core/reminders.ts';
import { t } from './core/language.ts';

const Body = z.object({
  text: z.string().trim().min(1, 'Write what to remember').max(MAX_TEXT),
  channel: z.enum(CHANNELS).default('notification'),
  /** An exact moment: the page reads its field in the time zone of the device. */
  at: z.iso.datetime('Choose a day and a time').optional(),
  inMinutes: z.number().int().min(1).max(100_000).optional(),
});

const view = () => {
  const own = phoneSettings().ownNumber !== '';
  return {
    pending: pendingReminders(),
    sent: sentReminders(),
    /** A device shows them. */
    reachable: remindersReachYou(),
    channels: { sms: own && missingForSms() === null, call: own && missingForCalls() === null },
  };
};

export async function registerRemindersApi(app: FastifyInstance): Promise<void> {
  app.get('/api/reminders', async () => view());
  app.post('/api/reminders', async (req) => {
    const { text, channel, at, inMinutes } = Body.parse(req.body);
    try {
      setReminder({ text, channel, due: at === undefined ? dueTime(undefined, inMinutes) : new Date(at) }, null);
    } catch (error) {
      // A phone that is not set up, a number that is no longer allowed.
      throw Object.assign(error as Error, { statusCode: 400 });
    }
    return view();
  });
  app.delete('/api/reminders/:id', async (req) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    if (!deleteReminder(id)) throw Object.assign(new Error(t('No reminder #{id}.', { id })), { statusCode: 404 });
    return view();
  });
}
