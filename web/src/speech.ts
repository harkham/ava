// Reading Ava's answers aloud: which voice (Settings → Voice), and which one takes over when it does not respond. Tested with
// node, with a fake browser (test/speech.test.ts).
import { useEffect, useState } from 'react';
import { sentences } from './voice-text.ts';
import { language, locale, t } from './language.ts';

// A voice of Google or of ElevenLabs (relayed by the server) or of the device, with its speed (Settings), kept in this
// browser.
export interface VoicePrefs {
  /**
   * “piper:<voice>” for a Google voice (the prefix dates from Piper, the server's former voice: kept for choices
   * already saved), “eleven:<voice>” for a voice of ElevenLabs, the voiceURI of a device voice, or null: the default
   * voice (Google's first one, if it responds; otherwise the device's in Ava's language).
   */
  voiceURI: string | null;
  /** 1: normal speed. */
  rate: number;
}
const PREFS_KEY = 'hive-voix';
const DEFAULT_PREFS: VoicePrefs = { voiceURI: null, rate: 1 };

export function loadVoicePrefs(): VoicePrefs {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') as Partial<VoicePrefs> | null;
    // A Piper voice chosen before its removal (“piper:fr_FR-siwis-medium”): back to the default voice.
    if (saved?.voiceURI?.startsWith('piper:fr_FR-')) saved.voiceURI = null;
    return { ...DEFAULT_PREFS, ...saved };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function saveVoicePrefs(prefs: VoicePrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // storage unavailable (private browsing): the setting applies only to this page
  }
}

const deviceVoices = () => window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith(language()));

/** The device's voices in Ava's language (the list sometimes arrives after the page has loaded). */
export function useDeviceVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => (typeof window.speechSynthesis === 'undefined' ? [] : deviceVoices()));
  useEffect(() => {
    if (typeof window.speechSynthesis === 'undefined') return;
    const update = () => setVoices(deviceVoices());
    window.speechSynthesis.addEventListener('voiceschanged', update);
    update();
    return () => window.speechSynthesis.removeEventListener('voiceschanged', update);
  }, []);
  return voices;
}

/** A server voice: a Google voice (Chirp 3 HD), with a saved key. */
export interface ServerVoice {
  id: string;
  name: string;
}
let serverList: Promise<ServerVoice[]> | undefined;
/**
 * The server's voices (requested once, or again after a change of the Google key); none without a key, or if the server
 * or Google does not respond.
 */
export function serverVoices(refresh = false): Promise<ServerVoice[]> {
  if (refresh) serverList = undefined;
  serverList ??= fetch('/api/voice')
    .then((r) => (r.ok ? (r.json() as Promise<{ voices: ServerVoice[] }>) : { voices: [] }))
    .then((data) => data.voices)
    .catch(() => []);
  return serverList;
}

/** The server's voices, and a way to request them again (the Google key has just been saved or removed). */
export function useServerVoices(): [ServerVoice[], () => void] {
  const [voices, setVoices] = useState<ServerVoice[]>([]);
  const reload = () => void serverVoices(true).then(setVoices);
  useEffect(() => {
    void serverVoices().then(setVoices);
  }, []);
  return [voices, reload];
}

/** A voice of ElevenLabs, as it is kept in the settings. */
export const isEleven = (voice: string | null): voice is `eleven:${string}` => !!voice?.startsWith('eleven:');

/**
 * The Google voice to use: the one chosen, or the first by default, also behind a voice of ElevenLabs; undefined: a device
 * voice. After a language change, it is the same voice in the other language (“fr-FR-Chirp3-HD-Aoede”,
 * “en-GB-Chirp3-HD-Aoede”).
 */
export function chosenServerVoice(prefs: VoicePrefs, server: ServerVoice[]): ServerVoice | undefined {
  if (prefs.voiceURI === null || isEleven(prefs.voiceURI)) return server[0];
  if (!prefs.voiceURI.startsWith('piper:')) return undefined;
  const id = prefs.voiceURI.slice('piper:'.length);
  return server.find((v) => v.id === id) ?? server.find((v) => v.id.split('-').at(-1) === id.split('-').at(-1));
}

/** Cuts off what is being said, whatever the voice. */
let stopCurrent: (() => void) | null = null;
/** Changes at each cut-off: a reading that was still waiting for its voice then says nothing. */
let turn = 0;
export function cancelSpeech(): void {
  turn++;
  const stop = stopCurrent;
  stopCurrent = null;
  stop?.();
  if (typeof window.speechSynthesis !== 'undefined') window.speechSynthesis.cancel();
}

/**
 * Says a text, sentence by sentence, with the chosen voice. When a voice does not respond, or has used up its budget, the
 * next one takes over where it stopped: ElevenLabs, Google, then the device. Ends when the reading is finished, or when
 * it is cut off (cancelSpeech). onProblem: why the chosen voice was not used.
 */
export async function say(text: string, prefs: VoicePrefs = loadVoicePrefs(), onProblem?: (reason: string) => void): Promise<void> {
  cancelSpeech();
  const mine = turn;
  let rest = sentences(text);
  const read = async (voice: string) => {
    rest = rest.slice(await sayWithServer(rest, voice, prefs.rate, onProblem));
  };
  if (rest.length === 0) return;
  // Right away, without asking for the list of voices first: each second of silence counts.
  if (isEleven(prefs.voiceURI)) await read(prefs.voiceURI);
  if (rest.length === 0 || turn !== mine) return;
  const google = chosenServerVoice(prefs, await serverVoices());
  if (turn !== mine) return;
  if (google) await read(google.id);
  if (rest.length === 0 || turn !== mine) return;
  return sayWithDevice(rest, prefs);
}

/**
 * A server voice: each sentence is requested while the previous one is being read. Returns how many it said: fewer than
 * asked if the server refuses one or the browser does not play it, all of them if it was cut off (nothing left to say).
 */
function sayWithServer(parts: string[], voice: string, rate: number, onProblem?: (reason: string) => void): Promise<number> {
  return new Promise((resolve) => {
    const controller = new AbortController();
    const urls: string[] = [];
    let audio: HTMLAudioElement | undefined;
    let wake: (() => void) | undefined;
    let stopped = false;
    const finish = (said: number) => {
      if (stopped) return;
      stopped = true;
      if (stopCurrent === cut) stopCurrent = null;
      controller.abort();
      audio?.pause();
      wake?.();
      urls.forEach((url) => URL.revokeObjectURL(url));
      resolve(said);
    };
    const cut = () => finish(parts.length);
    stopCurrent = cut;
    const fetchPart = async (i: number): Promise<string> => {
      const response = await fetch('/api/voice/speak', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: parts[i], voice, speed: rate }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const { error } = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(error ?? t('Server voice: {status}', { status: response.status }));
      }
      const url = URL.createObjectURL(await response.blob());
      urls.push(url);
      return url;
    };
    void (async () => {
      let next = fetchPart(0);
      for (let i = 0; i < parts.length; i++) {
        let url: string;
        try {
          url = await next;
        } catch (error) {
          if (stopped) return;
          onProblem?.(error instanceof Error ? error.message : String(error));
          return finish(i);
        }
        if (stopped) return;
        if (i + 1 < parts.length) {
          next = fetchPart(i + 1);
          next.catch(() => {}); // an error is handled in the next round
        }
        audio = new Audio(url);
        // Google makes the sound at the right speed; that of ElevenLabs is sped up here, without changing its pitch.
        if (isEleven(voice)) audio.playbackRate = rate;
        const played = await new Promise<boolean>((done) => {
          wake = () => done(true);
          audio!.onended = () => done(true);
          audio!.onerror = () => done(true);
          audio!.play().then(
            () => {},
            () => done(false),
          );
        });
        if (stopped) return;
        // Refused by the browser (nothing was pressed on this page yet): another voice may be allowed.
        if (!played) {
          onProblem?.(t('Playback refused by the browser'));
          return finish(i);
        }
      }
      finish(parts.length);
    })();
  });
}

/** The device's voice (the browser's synthesis). */
function sayWithDevice(parts: string[], prefs: VoicePrefs): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window.speechSynthesis === 'undefined') return resolve();
    const synth = window.speechSynthesis;
    stopCurrent = resolve;
    parts.forEach((part, i) => {
      const u = utterance(part, prefs);
      u.onend = () => i === parts.length - 1 && resolve();
      u.onerror = () => {
        // Cut off (Interrupt, End) or failed: stop everything, so as not to listen while it is still speaking.
        synth.cancel();
        resolve();
      };
      synth.speak(u);
    });
  });
}

/** A sentence to read, with the chosen voice and speed (the language's default voice if the chosen one is gone). */
function utterance(text: string, prefs: VoicePrefs): SpeechSynthesisUtterance {
  const u = new SpeechSynthesisUtterance(text);
  u.lang = locale();
  u.rate = prefs.rate;
  const voice = prefs.voiceURI ? deviceVoices().find((v) => v.voiceURI === prefs.voiceURI) : undefined;
  if (voice) {
    u.voice = voice;
    u.lang = voice.lang;
  }
  return u;
}
