// The two services behind the Phone pack, over plain HTTPS: ElevenLabs talks (the voice, the conversation, its
// transcript) and calls through the Twilio number linked to its account; Twilio sends the SMS, and knows what the phone
// network cost. Nothing else in Ava knows their formats: another provider would only change this file.
//
// Nothing here is ever tried twice: a call or an SMS that did go out would go out again.
import { t } from './language.ts';

/** A refusal or a silence from a service. */
export class ProviderError extends Error {
  /** The service answered no (null: it did not answer). */
  readonly status: number | null;
  /** For Ava's own API: the fault is not hers. */
  readonly statusCode = 502;
  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
  /** Nothing says whether the request went through: the phone may have rung. */
  get uncertain(): boolean {
    return this.status === null || this.status >= 500;
  }
}

const TIMEOUT_MS = 25_000;

/** What the service says about its refusal, whatever the shape: a text, {detail}, {message}, a list of fields. */
function reasonOf(body: unknown): string | null {
  if (typeof body === 'string') return body;
  if (Array.isArray(body)) return body.map(reasonOf).filter(Boolean).join(', ') || null;
  if (!body || typeof body !== 'object') return null;
  const { detail, message, msg } = body as Record<string, unknown>;
  return reasonOf(detail ?? message ?? msg);
}

function readJson(raw: Buffer): unknown {
  try {
    return JSON.parse(raw.toString());
  } catch {
    return null;
  }
}

/** What the service sent back, as is (JSON, a sound); its refusal, or its silence, is a ProviderError. */
async function ask(provider: string, url: string, init: RequestInit, timeoutMs = TIMEOUT_MS): Promise<Buffer> {
  let response: Response;
  let raw: Buffer;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    raw = Buffer.from(await response.arrayBuffer());
  } catch {
    throw new ProviderError(t('{provider} did not answer.', { provider }), null);
  }
  if (response.ok) return raw;
  const body = readJson(raw);
  if (response.status === 401 || response.status === 403) {
    const reason = reasonOf(body);
    throw new ProviderError(t('{provider} refuses the key{reason}. Check it in Tools → Phone, along with its rights.', { provider, reason: reason ? ` (${reason.slice(0, 200)})` : '' }), response.status);
  }
  throw new ProviderError(t('{provider}: {reason}', { provider, reason: (reasonOf(body) ?? t('error {status}', { status: response.status })).slice(0, 300) }), response.status);
}
const call = async <T>(provider: string, url: string, init: RequestInit): Promise<T> => readJson(await ask(provider, url, init)) as T;

// ---- ElevenLabs
const elevenRequest = (key: string, method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'xi-api-key': key, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const eleven = <T>(key: string, method: string, path: string, body?: unknown): Promise<T> =>
  call<T>('ElevenLabs', `https://api.elevenlabs.io${path}`, elevenRequest(key, method, body));

export interface LinkedNumber {
  id: string;
  number: string;
  label: string;
  /** The ElevenLabs agent that answers the calls made to this number (null: nobody). */
  answeredBy: { id: string; name: string } | null;
}

/** The numbers Ava can call from: those of Twilio linked to the ElevenLabs account. */
export async function linkedNumbers(key: string): Promise<LinkedNumber[]> {
  const numbers = await eleven<Array<{ phone_number: string; label: string; phone_number_id: string; provider?: string; assigned_agent?: { agent_id: string; agent_name: string } | null }>>(key, 'GET', '/v1/convai/phone-numbers');
  return numbers
    .filter((n) => (n.provider ?? 'twilio') === 'twilio')
    .map((n) => ({ id: n.phone_number_id, number: n.phone_number, label: n.label, answeredBy: n.assigned_agent ? { id: n.assigned_agent.agent_id, name: n.assigned_agent.agent_name } : null }));
}

export interface Voice {
  id: string;
  name: string;
  /** The languages it was checked in, with its accent (“fr”, “parisian”) and a recording in this language. */
  languages: Array<{ language: string; accent: string | null; sample: string | null }>;
  /** Its main recording, in whichever language it was made for. */
  sample: string | null;
}

/** The voices of the account: a voice of the library appears once added to it. */
export async function accountVoices(key: string): Promise<Voice[]> {
  const { voices } = await eleven<{ voices: Array<{ voice_id: string; name: string | null; labels?: Record<string, string>; preview_url?: string | null; verified_languages?: Array<{ language: string; accent?: string | null; preview_url?: string | null }> | null }> }>(key, 'GET', '/v2/voices?page_size=100');
  return voices.map((v) => {
    const sample = v.preview_url ?? null;
    const own = v.labels?.language ? [{ language: v.labels.language, accent: v.labels.accent ?? null, sample }] : [];
    const checked = (v.verified_languages ?? []).map((l) => ({ language: l.language, accent: l.accent ?? null, sample: l.preview_url ?? null }));
    const languages = [...own, ...checked.filter((l) => !own.some((o) => o.language === l.language))];
    return { id: v.voice_id, name: v.name ?? v.voice_id, languages, sample };
  });
}

/** The model that reads Ava's answers in the chat: the one ElevenLabs recommends when the sound must come quickly. */
const SPEECH_MODEL = 'eleven_v4_turbo';
/** What it costs, in dollars per character (elevenlabs.io/pricing/api). An estimate: a plan includes some of them. */
export const SPEECH_PRICE = 0.04 / 1000;
/** Someone is waiting for the answer: past this, another voice takes over. */
const SPEECH_TIMEOUT_MS = 10_000;

/** A sentence read aloud, as MP3. The key needs the “Text to Speech” right. */
export const readAloud = (key: string, voiceId: string, text: string, language: string): Promise<Buffer> =>
  ask(
    'ElevenLabs',
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
    // In square brackets, this model reads stage directions (“[laughs]”): an answer may quote some, not play them.
    elevenRequest(key, 'POST', { text: text.replace(/[[\]]/g, ''), model_id: SPEECH_MODEL, language_code: language }),
    SPEECH_TIMEOUT_MS,
  );

/** What the voice at the other end of the line is, and may do. */
export interface CallerSetup {
  /** With {{callee}}, {{goal}} and {{opening}}, filled in at each call. */
  prompt: string;
  firstMessage: string;
  language: string;
  voiceId: string;
  maxSeconds: number;
  /** Said when the time is up (empty: the call just ends). */
  timeUp: string;
  summaryLanguage: string;
}

const systemTool = (name: string) => ({ type: 'system', name, description: '', params: { system_tool_type: name } });

/** How long ElevenLabs keeps the transcript. Ava has her own copy as soon as the call ends. */
const KEPT_DAYS = 30;

const callerConfig = (setup: CallerSetup) => ({
  name: 'Ava',
  conversation_config: {
    agent: {
      first_message: setup.firstMessage,
      language: setup.language,
      max_conversation_duration_message: setup.timeUp,
      prompt: {
        prompt: setup.prompt,
        // All it can do besides talking: hang up (also on an answering machine) and press keys in a phone menu.
        built_in_tools: {
          end_call: systemTool('end_call'),
          voicemail_detection: systemTool('voicemail_detection'),
          play_keypad_touch_tone: systemTool('play_keypad_touch_tone'),
        },
      },
    },
    tts: { voice_id: setup.voiceId },
    turn: { silence_end_call_timeout: 60 },
    conversation: { max_duration_seconds: setup.maxSeconds },
  },
  platform_settings: {
    // Without this, anyone who has the agent's identifier could talk to it, at your expense.
    auth: { enable_auth: true },
    // One call at a time, on their side too.
    call_limits: { agent_concurrency_limit: 1, bursting_enabled: false, daily_limit: 100 },
    privacy: { record_voice: false, retention_days: KEPT_DAYS },
    summary_language: setup.summaryLanguage,
  },
});

/** A fingerprint of what is sent, to update the agent only when something changed (your settings, or Ava's version). */
export const fingerprint = (setup: CallerSetup): string => JSON.stringify(callerConfig(setup));

/** Creates the agent that talks, or updates it. Deleted at ElevenLabs in the meantime: it is created again. */
export async function saveCaller(key: string, setup: CallerSetup, agentId: string | null): Promise<string> {
  if (agentId) {
    try {
      await eleven(key, 'PATCH', `/v1/convai/agents/${encodeURIComponent(agentId)}`, callerConfig(setup));
      return agentId;
    } catch (error) {
      if (!(error instanceof ProviderError && error.status === 404)) throw error;
    }
  }
  return (await eleven<{ agent_id: string }>(key, 'POST', '/v1/convai/agents/create', callerConfig(setup))).agent_id;
}

/** Makes the phone ring. */
export async function dial(key: string, input: { agentId: string; numberId: string; to: string; callee: string; goal: string; opening: string }): Promise<{ conversationId: string | null; callSid: string | null }> {
  const answer = await eleven<{ success: boolean; message: string; conversation_id: string | null; callSid: string | null }>(key, 'POST', '/v1/convai/twilio/outbound-call', {
    agent_id: input.agentId,
    agent_phone_number_id: input.numberId,
    to_number: input.to,
    conversation_initiation_client_data: { dynamic_variables: { callee: input.callee, goal: input.goal, opening: input.opening } },
    telephony_call_config: { ringing_timeout_secs: 45, twilio_call_recording_enabled: false },
  });
  if (!answer.success) throw new ProviderError(t('{provider}: {reason}', { provider: 'ElevenLabs', reason: answer.message || t('call refused') }), 400);
  return { conversationId: answer.conversation_id, callSid: answer.callSid };
}

export interface Turn {
  /** ava: what Ava's voice said; other: the person called. */
  who: 'ava' | 'other';
  text: string;
  at: number;
}
export interface Conversation {
  state: 'running' | 'done' | 'failed';
  /** How it was picked up, when ElevenLabs knows. */
  answer: 'answered' | 'voicemail' | 'busy' | 'no_answer' | 'failed' | null;
  summary: string | null;
  turns: Turn[];
  seconds: number;
  /** In dollars, without the phone network. */
  cost: number | null;
  error: string | null;
}

export async function conversation(key: string, id: string): Promise<Conversation> {
  const c = await eleven<{
    status: string;
    transcript?: Array<{ role: string; message?: string | null; time_in_call_secs?: number }>;
    analysis?: { transcript_summary?: string | null } | null;
    metadata?: { call_duration_secs?: number; cost_fiat?: number | null; error?: { reason?: string | null } | null; phone_call?: { call_result?: Conversation['answer'] } | null } | null;
  }>(key, 'GET', `/v1/convai/conversations/${encodeURIComponent(id)}`);
  return {
    // “processing”: the call is over, the summary is being written.
    state: c.status === 'done' || c.status === 'failed' ? c.status : 'running',
    answer: c.metadata?.phone_call?.call_result ?? null,
    summary: c.analysis?.transcript_summary?.trim() || null,
    turns: (c.transcript ?? []).flatMap((turn) => (turn.message?.trim() ? [{ who: turn.role === 'agent' ? ('ava' as const) : ('other' as const), text: turn.message.trim(), at: turn.time_in_call_secs ?? 0 }] : [])),
    seconds: c.metadata?.call_duration_secs ?? 0,
    cost: c.metadata?.cost_fiat ?? null,
    error: c.metadata?.error?.reason ?? null,
  };
}

// ---- Twilio
export interface TwilioAccess {
  /** AC…: the account. */
  account: string;
  /** SK…: an API key of this account, with its secret. Never the account's own token, which can do everything. */
  key: string;
  secret: string;
}

const twilio = <T>(access: TwilioAccess, method: string, path: string, form?: Record<string, string>): Promise<T> =>
  call<T>('Twilio', `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(access.account)}${path}`, {
    method,
    headers: { authorization: `Basic ${Buffer.from(`${access.key}:${access.secret}`).toString('base64')}` },
    ...(form ? { body: new URLSearchParams(form) } : {}),
  });

/** The key works for this account, and may read its messages. */
export const checkTwilio = (access: TwilioAccess): Promise<unknown> => twilio(access, 'GET', '/Messages.json?PageSize=1');

interface Message {
  sid: string;
  status: string;
  price: string | null;
  error_code: number | null;
}
/** “-0.0798” becomes 0.0798. The price arrives a little after the fact: null until then. */
const dollarsOf = (price: string | null | undefined): number | null => (price === null || price === undefined || !Number.isFinite(Number(price)) ? null : Math.abs(Number(price)));

export const sendMessage = async (access: TwilioAccess, message: { from: string; to: string; body: string }): Promise<{ sid: string }> => ({
  sid: (await twilio<Message>(access, 'POST', '/Messages.json', { From: message.from, To: message.to, Body: message.body })).sid,
});

/** Where an SMS stands: on its way, received by the phone, or lost (with Twilio's error number). */
export async function messageState(access: TwilioAccess, sid: string): Promise<{ state: 'sent' | 'delivered' | 'failed'; cost: number | null; code: number | null }> {
  const m = await twilio<Message>(access, 'GET', `/Messages/${encodeURIComponent(sid)}.json`);
  return { state: m.status === 'delivered' ? 'delivered' : m.status === 'failed' || m.status === 'undelivered' ? 'failed' : 'sent', cost: dollarsOf(m.price), code: m.error_code };
}

/** What the phone network billed for a call. */
export const lineCost = async (access: TwilioAccess, callSid: string): Promise<number | null> =>
  dollarsOf((await twilio<{ price: string | null }>(access, 'GET', `/Calls/${encodeURIComponent(callSid)}.json`)).price);
