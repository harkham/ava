// Routes of the Phone pack (Tools → Phone): the two keys (checked, then kept in the vault, never sent back), the settings,
// a test to your own phone, and the report of a call. An agent calls and writes with its tools, never through here.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  callOutcome, FREE_SMS_PER_DAY, forgetElevenKey, forgetTwilioKey, getCall, missingForCalls, missingForSms, phoneAccount, phoneSettings, PhoneSettings, placeCall, recentCalls, recentSms,
  saveElevenKey, saveSettings, saveTwilioKey, sendSms, settleCosts, spentThisMonth, twilioAccess, type PhoneCall,
} from './core/phone.ts';
import { COUNTRIES, countryName, homeCountry, readableNumber } from './core/phone-numbers.ts';
import { hasSecret } from './core/vault.ts';
import { t } from './core/language.ts';

const Target = z.object({ to: z.string().trim().min(3).max(30) });
const TwilioKey = z.object({
  account: z.string().trim().regex(/^AC[0-9a-fA-F]{32}$/, 'The account SID starts with AC, followed by 32 characters'),
  // Not the account's own token: it can do everything, and cannot be withdrawn on its own.
  key: z.string().trim().regex(/^SK[0-9a-fA-F]{32}$/, 'The API key SID starts with SK, followed by 32 characters'),
  secret: z.string().trim().min(10).max(200),
});

const callView = (call: PhoneCall) => ({ ...call, readable: readableNumber(call.number), outcome: callOutcome(call), cost: (call.voice_cost ?? 0) + (call.line_cost ?? 0) });

const view = () => ({
  eleven: hasSecret('phone.elevenlabs'),
  twilio: twilioAccess()?.account ?? null,
  settings: { ...phoneSettings(), ownNumber: readableNumber(phoneSettings().ownNumber), contacts: phoneSettings().contacts.map((c) => ({ ...c, number: readableNumber(c.number) })) },
  missing: { calls: missingForCalls(), sms: missingForSms() },
  countries: Object.keys(COUNTRIES).map((code) => ({ code, name: countryName(code) })),
  spent: spentThisMonth(),
  freeSmsPerDay: FREE_SMS_PER_DAY,
  // The transcript is on the page of each call.
  calls: recentCalls().map((call) => ({ ...callView(call), transcript: null })),
  sms: recentSms().map((sms) => ({ ...sms, readable: readableNumber(sms.number) })),
});

export async function registerPhoneApi(app: FastifyInstance): Promise<void> {
  app.get('/api/phone', async () => {
    // What the phone network cost shows up at the next refresh: the page does not wait for Twilio.
    void settleCosts();
    return view();
  });
  app.get('/api/phone/account', async () => {
    const { numbers, voices } = await phoneAccount();
    return { numbers: numbers.map((n) => ({ ...n, readable: readableNumber(n.number), country: homeCountry(n.number) ?? null })), voices };
  });

  app.put('/api/phone/elevenlabs', async (req) => {
    await saveElevenKey(z.object({ key: z.string().trim().min(10).max(300) }).parse(req.body).key);
    return view();
  });
  app.delete('/api/phone/elevenlabs', async () => {
    forgetElevenKey();
    return view();
  });
  app.put('/api/phone/twilio', async (req) => {
    await saveTwilioKey(TwilioKey.parse(req.body));
    return view();
  });
  app.delete('/api/phone/twilio', async () => {
    forgetTwilioKey();
    return view();
  });
  app.put('/api/phone/settings', async (req) => {
    await saveSettings(PhoneSettings.parse(req.body));
    return view();
  });

  // Tests: you start them yourself, to a number you type.
  app.post('/api/phone/test-call', async (req) => {
    await placeCall(
      {
        number: Target.parse(req.body).to,
        callee: t('Test call'),
        opening: t('This is a test call. Can you hear me well?'),
        goal: t('Check that calls work: ask the person if they hear you well, answer one or two questions if they have any, then say goodbye.'),
      },
      { agentId: null, runId: null, approvalId: null },
    );
    return view();
  });
  app.post('/api/phone/test-sms', async (req) => {
    await sendSms({ number: Target.parse(req.body).to, text: t('This SMS confirms that Ava can send you messages.') }, { agentId: null, runId: null });
    return view();
  });

  app.get('/api/phone/calls/:id', async (req) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const call = getCall(id);
    if (!call) throw Object.assign(new Error(t('Unknown call: {id}', { id })), { statusCode: 404 });
    return callView(call);
  });
}
