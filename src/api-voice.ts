// The server voices for the voice conversation: Google's (Chirp 3 HD), with an API key stored in the vault (Settings →
// Voice). Ava lists their voices and passes each sentence to say on to Google; the browser receives the sound. The text
// read aloud goes to Google; the first million characters per month is free. Without a key, or if Google does not
// answer, the interface keeps the device's voices. Those of ElevenLabs, billed from the first sentence, are used only if
// you choose one (src/core/speech.ts).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { deleteSecret, getSecret, hasSecret, setSecret } from './core/vault.ts';
import { LANGUAGES, locale, t } from './core/language.ts';
import { elevenSpeech, readWithEleven, saveSpeechBudget, saveSpeechKey } from './core/speech.ts';

/** The Google API key, restricted to Text-to-Speech. */
export const GOOGLE_TTS_SECRET = 'google.tts_api_key';
const GOOGLE_TTS = 'https://texttospeech.googleapis.com/v1';
/** Only the Chirp 3 HD voices in Ava's language are offered: their name gives the language and the model. */
const googlePrefix = () => `${locale()}-Chirp3-HD-`;
/** Offered by default when it exists: a woman's voice. */
const GOOGLE_DEFAULT = 'Aoede';
/** A voice in any of Ava's languages: a page opened before a language change can still speak. */
const GOOGLE_VOICE = new RegExp(`^(${Object.values(LANGUAGES).map((l) => l.locale).join('|')})-Chirp3-HD-\\w{1,40}$`);
/** “eleven:<voice>”: a voice of the ElevenLabs account. */
const ELEVEN_VOICE = /^eleven:(\w{1,60})$/;

export interface ServerVoice {
  id: string;
  name: string;
}

const Speak = z.object({
  text: z.string().trim().min(1).max(1500),
  voice: z.string().refine((voice) => GOOGLE_VOICE.test(voice) || ELEVEN_VOICE.test(voice), 'Unknown voice'),
  // 1: normal speed. Only for Google: the browser itself speeds up the sound of ElevenLabs, over the whole range.
  speed: z.number().min(0.5).max(2).default(1),
});

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The message of a Google error ({ error: { message } }), readable as is (API disabled, key refused…). */
async function googleError(response: Response): Promise<string> {
  const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
  return data.error?.message ?? t('error {status}', { status: response.status });
}

/** The Chirp 3 HD voices in Ava's language that Google offers with this key, the default voice first. */
async function googleVoices(key: string): Promise<ServerVoice[]> {
  const response = await fetch(`${GOOGLE_TTS}/voices?languageCode=${locale()}`, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(await googleError(response));
  const { voices = [] } = (await response.json()) as { voices?: Array<{ name: string; ssmlGender?: string; languageCodes?: string[] }> };
  const gender: Record<string, string> = { FEMALE: t(', female voice'), MALE: t(', male voice') };
  const prefix = googlePrefix();
  const byDefault = prefix + GOOGLE_DEFAULT;
  return voices
    .filter((v) => v.name.startsWith(prefix) && v.languageCodes?.includes(locale()))
    .sort((a, b) => Number(b.name === byDefault) - Number(a.name === byDefault) || a.name.localeCompare(b.name))
    .map((v) => ({ id: v.name, name: `${v.name.slice(prefix.length)}${gender[v.ssmlGender ?? ''] ?? ''}` }));
}

/** Google's voices if a key is saved; none if Google refuses or does not answer (the device takes over). */
async function googleList(): Promise<ServerVoice[]> {
  const key = getSecret(GOOGLE_TTS_SECRET);
  if (!key) return [];
  try {
    return await googleVoices(key);
  } catch {
    return [];
  }
}

export async function registerVoiceApi(app: FastifyInstance): Promise<void> {
  // The first voice is the one the interface uses by default.
  app.get('/api/voice', async () => {
    const voices = await googleList();
    return { google: voices.length > 0, voices };
  });

  app.post('/api/voice/speak', async (req, reply) => {
    const { text, voice, speed } = Speak.parse(req.body);
    const sound = (bytes: Buffer) => reply.header('content-type', 'audio/mpeg').header('cache-control', 'no-store').send(bytes);
    const eleven = ELEVEN_VOICE.exec(voice);
    if (eleven) return sound(await readWithEleven(eleven[1]!, text));
    const key = getSecret(GOOGLE_TTS_SECRET);
    if (!key) throw httpError(404, t('No Google key for the voices (Settings → Voice).'));
    let google: Response;
    try {
      google = await fetch(`${GOOGLE_TTS}/text:synthesize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          input: { text },
          voice: { languageCode: GOOGLE_VOICE.exec(voice)![1], name: voice },
          audioConfig: { audioEncoding: 'MP3', speakingRate: speed },
        }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw httpError(502, t('Google’s voice service is not responding: {error}', { error: messageOf(error) }));
    }
    if (!google.ok) throw httpError(502, t('Google’s voice service failed: {google}', { google: await googleError(google) }));
    const { audioContent } = (await google.json()) as { audioContent?: string };
    if (!audioContent) throw httpError(502, t('Google’s voice service returned no sound.'));
    return sound(Buffer.from(audioContent, 'base64'));
  });

  // The Google key: checked by asking for the voices (a key that is refused, or whose API is disabled or has no voice
  // in Ava's language, is not kept), then encrypted in the vault. It is never shown again.
  app.get('/api/voice/google', async () => ({ configured: hasSecret(GOOGLE_TTS_SECRET) }));

  app.put('/api/voice/google', async (req) => {
    const { apiKey } = z.object({ apiKey: z.string().trim().min(20, t('Key too short')).max(200) }).parse(req.body);
    let voices: ServerVoice[];
    try {
      voices = await googleVoices(apiKey);
    } catch (error) {
      throw httpError(400, t('Key refused by Google: {error}', { error: messageOf(error) }));
    }
    if (voices.length === 0) throw httpError(400, t('Google offers no Chirp 3 HD voices in this language with this key.'));
    setSecret(GOOGLE_TTS_SECRET, apiKey);
    return { configured: true, voices: voices.length };
  });

  app.delete('/api/voice/google', async () => {
    deleteSecret(GOOGLE_TTS_SECRET);
    return { configured: false };
  });

  // ElevenLabs: its voices and its budget. The key is removed in Tools → Phone, since the calls use it too.
  app.get('/api/voice/eleven', () => elevenSpeech());

  app.put('/api/voice/eleven/key', async (req) => {
    await saveSpeechKey(z.object({ key: z.string().trim().min(10).max(300) }).parse(req.body).key);
    return elevenSpeech();
  });

  app.put('/api/voice/eleven/budget', async (req) => {
    saveSpeechBudget(z.object({ budget: z.number().min(1).max(1000) }).parse(req.body).budget);
    return elevenSpeech();
  });
}
