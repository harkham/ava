// The ElevenLabs voices in the voice conversation (Settings → Voice), in addition to Google's (src/api-voice.ts). They use
// the key of the calls (Tools → Phone), which then also needs the “Text to Speech” right.
// Every sentence is billed: these voices are never the default one, and stop at a monthly budget of their own. Past it, or
// if ElevenLabs does not answer, the interface goes on with Google's voice, then the device's (web/src/speech.ts).
import { saveSpeechState, speechState } from './hive-settings.ts';
import { dollars, language, t } from './language.ts';
import { ELEVEN_KEY, phoneSettings } from './phone.ts';
import { accountVoices, readAloud, SPEECH_PRICE } from './phone-providers.ts';
import { monthStart } from './runs.ts';
import { getSecret, setSecret } from './vault.ts';

const refusal = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export interface ElevenVoice {
  id: string;
  name: string;
  /** Its accent in Ava's language, if ElevenLabs gives it (“parisian”). */
  accent: string | null;
  /** Checked by ElevenLabs in Ava's language. */
  speaks: boolean;
  /** The voice of the calls. */
  calls: boolean;
}

export interface ElevenSpeech {
  configured: boolean;
  voices: ElevenVoice[];
  /** Why there are none, with a key: a missing right, ElevenLabs that does not answer. */
  error: string | null;
  /** In dollars. */
  budget: number;
  spent: number;
}

/** What the sentences read since the 1st of the month have cost, in dollars. */
function spentThisMonth(): number {
  const { month, spent } = speechState();
  return month === monthStart() ? spent : 0;
}

/** The voices of the account: that of the calls first, then those that speak Ava's language. */
async function voicesOf(key: string): Promise<ElevenVoice[]> {
  const { voiceId } = phoneSettings();
  const voices = (await accountVoices(key)).map((v) => {
    const own = v.languages.find((l) => l.language.startsWith(language()));
    return { id: v.id, name: v.name, accent: own?.accent ?? null, speaks: !!own, calls: v.id === voiceId };
  });
  return voices.sort((a, b) => Number(b.calls) - Number(a.calls) || Number(b.speaks) - Number(a.speaks) || a.name.localeCompare(b.name));
}

export async function elevenSpeech(): Promise<ElevenSpeech> {
  const key = getSecret(ELEVEN_KEY);
  const view = { configured: !!key, voices: [], error: null, budget: speechState().budget, spent: spentThisMonth() };
  if (!key) return view;
  try {
    return { ...view, voices: await voicesOf(key) };
  } catch (error) {
    return { ...view, error: error instanceof Error ? error.message : String(error) };
  }
}

/** The key, given here by someone who does not use the calls: kept only if it can list the voices. */
export async function saveSpeechKey(key: string): Promise<void> {
  await accountVoices(key);
  setSecret(ELEVEN_KEY, key);
}

export const saveSpeechBudget = (budget: number): void => saveSpeechState({ budget });

/** Reads a sentence aloud, as MP3, and counts what it costs. */
export async function readWithEleven(voiceId: string, text: string): Promise<Buffer> {
  const key = getSecret(ELEVEN_KEY);
  if (!key) throw refusal(404, t('No ElevenLabs key for the voices (Settings → Voice).'));
  const cost = text.length * SPEECH_PRICE;
  const { budget } = speechState();
  if (spentThisMonth() + cost > budget) throw refusal(402, t('Budget of the ElevenLabs voices reached ({budget} per month): another voice takes over until next month.', { budget: dollars(budget) }));
  const sound = await readAloud(key, voiceId, text, language());
  if (sound.length === 0) throw refusal(502, t('ElevenLabs returned no sound.'));
  // Read again: other sentences may have been counted in the meantime.
  saveSpeechState({ month: monthStart(), spent: spentThisMonth() + cost });
  return sound;
}
