// Voice in the chat: the browser's dictation, and the voice conversation (you speak, Ava answers aloud, then listens to
// you again). Everything goes through the browser (Web Speech API): free, with no extra service. Chrome sends the sound
// to its recognition service (Google); the voice that reads is the system's.
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { ChatMessage } from './api';
import { AVA_MARK, AVA_FOLD } from './lib';
import { isStopPhrase, toSpeech, sentences } from './voice-text';
import { language, locale, t } from './language';

/**
 * The browser's dictation (Web Speech API). Chrome has it, on Android as on a computer: it sends the sound to its
 * recognition service (Google) and returns the text. Firefox does not have it: the microphone button does not appear.
 */
const speechWindow = window as unknown as { SpeechRecognition?: new () => Dictation; webkitSpeechRecognition?: new () => Dictation };
export const SpeechRecognitionApi = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;

/** What we use of SpeechRecognition, which is missing from TypeScript's DOM types. */
export interface Dictation {
  lang: string;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export const DICTATION_ERRORS: Record<string, string> = {
  'not-allowed': t('Microphone denied: allow it for this site in the browser.'),
  'service-not-allowed': t('Microphone denied: allow it for this site in the browser.'),
  'audio-capture': t('No microphone found.'),
  network: t('Dictation could not reach the browser’s speech recognition service.'),
};

/** The voice conversation needs to hear (recognition) and to speak (synthesis). */
export const voiceSupported = !!SpeechRecognitionApi && typeof window.speechSynthesis !== 'undefined';

// ---- The voice that reads
// A Google voice (relayed by the server) or a voice of the device, with its speed (Settings), kept in this browser.
export interface VoicePrefs {
  /**
   * “piper:<voice>” for a server voice (the prefix dates from Piper, the server's former voice: kept for choices
   * already saved), the voiceURI of a device voice, or null: the default voice (the server's first one, if it responds;
   * otherwise the device's in Ava's language).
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

/**
 * The server voice to use: the one chosen, or the first by default; undefined: a device voice. After a language change,
 * it is the same voice in the other language (“fr-FR-Chirp3-HD-Aoede”, “en-GB-Chirp3-HD-Aoede”).
 */
function chosenServerVoice(prefs: VoicePrefs, server: ServerVoice[]): ServerVoice | undefined {
  if (prefs.voiceURI === null) return server[0];
  if (!prefs.voiceURI.startsWith('piper:')) return undefined;
  const id = prefs.voiceURI.slice('piper:'.length);
  return server.find((v) => v.id === id) ?? server.find((v) => v.id.split('-').at(-1) === id.split('-').at(-1));
}

/** Cuts off what is being said, whatever the voice. */
let stopCurrent: (() => void) | null = null;
export function cancelSpeech(): void {
  const stop = stopCurrent;
  stopCurrent = null;
  stop?.();
  if (typeof window.speechSynthesis !== 'undefined') window.speechSynthesis.cancel();
}

/**
 * Says a text, sentence by sentence, with the chosen voice: a server voice if that is the one (or by default if the
 * server responds), otherwise the device's voice. Ends when the reading is finished, or when it is cut off
 * (cancelSpeech).
 */
export async function say(text: string, prefs: VoicePrefs = loadVoicePrefs()): Promise<void> {
  cancelSpeech();
  const parts = sentences(text);
  if (parts.length === 0) return;
  const server = await serverVoices();
  const chosen = chosenServerVoice(prefs, server);
  if (chosen) {
    try {
      return await sayWithServer(parts, chosen.id, prefs.rate);
    } catch {
      // The server did not respond for the first sentence: the device's voice takes over.
    }
  }
  return sayWithDevice(parts, prefs);
}

/** A server voice: each sentence is requested while the previous one is being read. */
function sayWithServer(parts: string[], voice: string, rate: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const urls: string[] = [];
    let audio: HTMLAudioElement | undefined;
    let wake: (() => void) | undefined;
    let stopped = false;
    const finish = () => {
      stopped = true;
      controller.abort();
      audio?.pause();
      wake?.();
      urls.forEach((url) => URL.revokeObjectURL(url));
      resolve();
    };
    stopCurrent = finish;
    const fetchPart = (i: number) =>
      fetch('/api/voice/speak', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: parts[i], voice, speed: rate }),
        signal: controller.signal,
      })
        .then((r) => {
          if (!r.ok) throw new Error(t('Server voice: {status}', { status: r.status }));
          return r.blob();
        })
        .then((blob) => {
          const url = URL.createObjectURL(blob);
          urls.push(url);
          return url;
        });
    void (async () => {
      let next = fetchPart(0);
      for (let i = 0; i < parts.length; i++) {
        let url: string;
        try {
          url = await next;
        } catch (error) {
          if (stopped) return;
          if (stopCurrent === finish) stopCurrent = null;
          if (i === 0) return reject(error);
          return finish();
        }
        if (stopped) return;
        if (i + 1 < parts.length) {
          next = fetchPart(i + 1);
          next.catch(() => {}); // an error is handled in the next round
        }
        audio = new Audio(url);
        const played = await new Promise<boolean>((done) => {
          wake = () => done(true);
          audio!.onended = () => done(true);
          audio!.onerror = () => done(true);
          audio!.play().then(
            () => {},
            () => done(false),
          );
        });
        // Playback refused by the browser from the first sentence: the device's voice will take over.
        if (!played && i === 0 && !stopped) {
          if (stopCurrent === finish) stopCurrent = null;
          controller.abort();
          return reject(new Error(t('Playback refused by the browser')));
        }
        if (stopped) return;
      }
      if (stopCurrent === finish) stopCurrent = null;
      finish();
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

/** After this number of listens without a word, the conversation stops and the microphone is released. */
const MAX_SILENT = 3;
const FATAL = new Set(['not-allowed', 'service-not-allowed', 'audio-capture', 'network']);

export type VoiceState = 'listening' | 'waiting' | 'speaking';

export interface VoiceConversation {
  /** null: no voice conversation in progress. */
  state: VoiceState | null;
  /** What was heard (while listening, then the question sent). */
  heard: string;
  /** What Ava answered (the text read aloud), shown as a subtitle until the next question. */
  said: string;
  /** The run that answers the last question. */
  pending: number | null;
  error?: string;
  start(): void;
  stop(message?: string): void;
  /** Cuts off the reading and listens again. */
  interrupt(): void;
}

/**
 * The loop: listen until a pause, send what was said, wait for the answer (the run returned by send), read it, then
 * listen again. Kept in the chat page: the first question creates the conversation, and the page changes address
 * without stopping the loop.
 */
export function useVoiceConversation({ send, messages }: { send: (text: string) => Promise<number>; messages: ChatMessage[] | undefined }): VoiceConversation {
  const [state, setState] = useState<VoiceState | null>(null);
  const [heard, setHeard] = useState('');
  const [said, setSaid] = useState('');
  const [pending, setPending] = useState<number | null>(null);
  const [error, setError] = useState<string>();
  const active = useRef(false);
  const recognizer = useRef<Dictation>(undefined);
  const awaited = useRef<number | null>(null);
  const silent = useRef(0);
  const lock = useRef<{ release(): Promise<void> }>(undefined);
  // Always the latest version: the loop lives longer than a render.
  const latest = useRef({ send, messages });
  latest.current = { send, messages };

  function stop(message?: string) {
    active.current = false;
    awaited.current = null;
    recognizer.current?.abort();
    recognizer.current = undefined;
    cancelSpeech();
    lock.current?.release().catch(() => {});
    lock.current = undefined;
    setState(null);
    setPending(null);
    setHeard('');
    setSaid('');
    setError(message);
  }

  /** Reads a text with the chosen voice (settings read again at each answer). Ends when finished, or when cut off. */
  async function speak(text: string): Promise<void> {
    if (!active.current) return;
    setState('speaking');
    await say(text);
  }

  function listen() {
    if (!active.current) return;
    const recognition = new SpeechRecognitionApi!();
    recognition.lang = locale();
    recognition.interimResults = true;
    let spoken = '';
    let failure: string | undefined;
    recognition.onresult = (event) => {
      spoken = '';
      for (let i = 0; i < event.results.length; i++) spoken += event.results[i]![0]!.transcript;
      setHeard(spoken.trim());
    };
    recognition.onerror = (event) => {
      failure = event.error;
    };
    recognition.onend = () => {
      if (recognizer.current === recognition) recognizer.current = undefined;
      if (!active.current) return;
      const text = spoken.trim();
      if (text && isStopPhrase(text)) {
        // “Done”, “stop”, “goodbye”…: nothing is sent to Ava, she says goodbye and releases the microphone.
        setSaid(t('See you later.'));
        void speak(t('See you later.')).then(() => active.current && stop());
      } else if (text) {
        silent.current = 0;
        void ask(text);
      } else if (failure && FATAL.has(failure)) {
        stop(DICTATION_ERRORS[failure]);
      } else if (++silent.current >= MAX_SILENT) {
        stop(t('I couldn’t hear anything anymore: voice conversation stopped.'));
      } else {
        listen();
      }
    };
    recognizer.current = recognition;
    setHeard('');
    setState('listening');
    recognition.start();
  }

  async function ask(text: string) {
    setSaid('');
    setState('waiting');
    try {
      const runId = await latest.current.send(text);
      if (!active.current) return;
      awaited.current = runId;
      setPending(runId);
      checkReply(); // the answer may have arrived while sending
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaid(t('I couldn’t send your question.'));
      await speak(t('I couldn’t send your question.'));
      listen();
    }
  }

  /** Is the expected answer there? If so, read it (or say that it failed), then listen again. */
  function checkReply() {
    const runId = awaited.current;
    if (runId === null || !active.current) return;
    const message = latest.current.messages?.find((m) => m.runId === runId);
    if (!message || message.status === 'en_cours') return;
    awaited.current = null;
    setPending(null);
    const text =
      message.status === 'termine'
        ? toSpeech(message.reply ?? '') || t('Answer without text.')
        : message.status === 'annule'
          ? t('The answer was stopped.')
          : t('I couldn’t answer. The details are in the chat.');
    setSaid(text);
    void speak(text).then(listen);
  }

  useEffect(checkReply, [messages]);

  // Leaving the chat, or putting the app in the background, cuts off the microphone and the voice.
  useEffect(() => {
    const hidden = () => document.visibilityState === 'hidden' && active.current && stop(t('Voice conversation stopped: the app went to the background.'));
    document.addEventListener('visibilitychange', hidden);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      if (active.current) stop();
    };
  }, []);

  function start() {
    active.current = true;
    silent.current = 0;
    setError(undefined);
    // The screen stays on during the conversation (if the browser allows it).
    (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock
      ?.request('screen')
      .then((l) => (lock.current = l))
      .catch(() => {});
    // Said during the press: the browser then allows the voice for the answers, read later.
    void speak(t('I’m listening.')).then(listen);
  }

  return {
    state,
    heard,
    said,
    pending,
    error,
    start,
    stop,
    interrupt: cancelSpeech,
  };
}

const LABEL: Record<VoiceState, string> = {
  listening: t('I’m listening…'),
  waiting: t('Ava is thinking…'),
  speaking: t('Ava is speaking…'),
};

// ---- The voice conversation overlay
// On top of everything, the honeycomb pattern in the background, and in the center Ava's cell (point up, like the logo)
// surrounded by six others. Honey when it is your turn (she is listening), periwinkle when it is Ava's (she is
// speaking), as in the rest of the interface.

/** The vertices of a cell with center (cx, cy) and radius r: point up, or flat (start 0, like the pattern). */
const hexPoints = (cx: number, cy: number, r: number, start = -90) =>
  Array.from({ length: 6 }, (_, i) => {
    const a = ((60 * i + start) * Math.PI) / 180;
    return `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`;
  }).join(' ');
const CELL = 30;
/** From one center to the next: two apothems (√3 × 30) and the gap. */
const STEP = 56;
/** The six neighbors, clockwise starting from the right. */
const NEIGHBOURS = Array.from({ length: 6 }, (_, i) => hexPoints(STEP * Math.cos((i * Math.PI) / 3), STEP * Math.sin((i * Math.PI) / 3), CELL));
/** The waves, flat: at this radius, they start from the edge of the cluster without crossing its cells. */
const WAVE = hexPoints(0, 0, 96, 0);

/** On top of the chat during a voice conversation. Escape or “End” stops it; the chat keeps the whole exchange. */
export function VoiceStage({ voice, activity }: { voice: VoiceConversation; activity: string[] }) {
  const end = useRef<HTMLButtonElement>(null);
  const { state, heard, said } = voice;
  useEffect(() => {
    end.current?.focus();
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && voice.stop();
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, []);
  if (!state) return null;
  const speaking = state === 'speaking';
  // Each word heard lights up the next cell: the key changes, the glow starts again (dictation does not have the
  // microphone level).
  const words = state === 'listening' && heard ? heard.split(/\s+/).length : 0;
  return (
    <div className={`voice-stage is-${state}`} role="dialog" aria-modal="true" aria-label={t('Voice conversation')}>
      <button
        type="button"
        className="voice-comb"
        onClick={speaking ? voice.interrupt : undefined}
        aria-label={speaking ? t('Interrupt Ava') : LABEL[state]}
        tabIndex={speaking ? 0 : -1}
      >
        <svg viewBox="-130 -130 260 260" aria-hidden>
          {[0, 1, 2].map((i) => (
            <polygon key={i} className="voice-wave" points={WAVE} style={{ animationDelay: `${i * 0.7}s` }} />
          ))}
          {NEIGHBOURS.map((points, i) => {
            const last = words - 1 - ((((words - 1 - i) % 6) + 6) % 6);
            return (
              <polygon
                key={`${i}-${last}`}
                className={`voice-cell${last >= 0 ? ' lit' : ''}`}
                points={points}
                style={{ '--i': i } as CSSProperties}
              />
            );
          })}
          <polygon className="voice-core-ring" points={hexPoints(0, 0, CELL)} />
          <g transform="translate(-16 -16)"><path className="voice-core" d={AVA_MARK + AVA_FOLD} /></g>
        </svg>
      </button>
      <div className="voice-captions" aria-live="polite">
        <p className="voice-state">{LABEL[state]}</p>
        {state === 'listening' && (heard ? <p className="voice-line">{heard}</p> : said && <p className="voice-line past">{said}</p>)}
        {state === 'waiting' && heard && <p className="voice-line past">{t('“{heard}”', { heard })}</p>}
        {state === 'waiting' && activity.length > 0 && <p className="voice-activity">{activity.at(-1)}</p>}
        {speaking && said && <p className="voice-line hive">{said}</p>}
      </div>
      <div className="voice-actions">
        {speaking && <button onClick={voice.interrupt}>{t('Interrupt')}</button>}
        <button ref={end} className="danger" onClick={() => voice.stop()}>
          {t('End##voice conversation')}
        </button>
      </div>
    </div>
  );
}

const rateLabel = (rate: number) => `×${rate.toLocaleString(locale(), { maximumFractionDigits: 2 })}`;

/** The voice and speed chosen for this device, and a way to change them (saved at once). */
export function useVoicePrefs(): [VoicePrefs, (patch: Partial<VoicePrefs>) => void] {
  const [prefs, setPrefs] = useState(loadVoicePrefs);
  const update = (patch: Partial<VoicePrefs>) =>
    setPrefs((current) => {
      const next = { ...current, ...patch };
      saveVoicePrefs(next);
      return next;
    });
  return [prefs, update];
}

/** In one line, for Settings: “Google français (online), speed ×1.2”. */
export function voiceSummary(prefs: VoicePrefs, voices: SpeechSynthesisVoice[], server: ServerVoice[] = []): string {
  const serverVoice = chosenServerVoice(prefs, server);
  const voice = voices.find((v) => v.voiceURI === prefs.voiceURI);
  const name = serverVoice ? `${serverVoice.name} (Google)` : voice ? `${voice.name}${voice.localService ? '' : t(' (online)')}` : t('Device voice');
  return t('{name}, speed {rate}', { name, rate: rateLabel(prefs.rate) });
}

/** The voice (Google's, then the device's) and the reading speed, with a try-out. */
export function VoiceFields({
  prefs,
  voices,
  server = [],
  onChange,
}: {
  prefs: VoicePrefs;
  voices: SpeechSynthesisVoice[];
  server?: ServerVoice[];
  onChange: (patch: Partial<VoicePrefs>) => void;
}) {
  const serverVoice = prefs.voiceURI === null ? undefined : chosenServerVoice(prefs, server);
  const selected = serverVoice ? `piper:${serverVoice.id}` : (prefs.voiceURI ?? '');
  const tryIt = () => void say(t('Hello, I’m Ava. This is my voice, at this speed.'), prefs);
  return (
    <>
      <div className="row voice-fields">
        <label className="field">
          <span>{t('Voice')}</span>
          <select value={selected} onChange={(e) => onChange({ voiceURI: e.target.value || null })}>
            <option value="">{server[0] ? t('Default ({name}, Google)', { name: server[0].name }) : t('Device voice')}</option>
            {server.length > 0 && (
              <optgroup label={t('Google voices (Chirp 3 HD)')}>
                {server.map((v) => (
                  <option key={v.id} value={`piper:${v.id}`}>
                    {v.name}
                  </option>
                ))}
              </optgroup>
            )}
            {voices.length > 0 && (
              <optgroup label={t('Voices on this device')}>
                {voices.map((v) => (
                  <option key={v.voiceURI} value={v.voiceURI}>
                    {v.name}
                    {v.localService ? '' : t(' (online)')}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <label className="field">
          <span>{t('Speed: {rate}', { rate: rateLabel(prefs.rate) })}</span>
          <input type="range" min={0.7} max={1.6} step={0.05} value={prefs.rate} onChange={(e) => onChange({ rate: Number(e.target.value) })} />
        </label>
        <button onClick={tryIt}>{t('Listen')}</button>
      </div>
      <p className="muted small">
        {t('For this device. Google’s voices are the most natural: the text read out goes to Google. Those on the device often go through Google too (“online”). On Android, more device voices can be installed in the phone settings, under “Text-to-speech”.')}
      </p>
    </>
  );
}
