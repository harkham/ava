// Voice in the chat: the browser's dictation, and the voice conversation (you speak, Ava answers aloud, then listens to
// you again). The browser listens (Web Speech API): free, with no extra service. Chrome sends the sound to its recognition
// service (Google). The voice that reads is in speech.ts.
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { ChatMessage, ElevenSpeech } from './api';
import { AVA_MARK, AVA_FOLD, ErrorBox } from './lib';
import { isStandalone } from './push';
import { cancelSpeech, chosenServerVoice, isEleven, loadVoicePrefs, say, saveVoicePrefs, type ServerVoice, type VoicePrefs } from './speech';
import { isStopPhrase, toSpeech } from './voice-text';
import { locale, t } from './language';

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
      if (recognizer.current !== recognition) return; // stopped, and perhaps started again since
      recognizer.current = undefined;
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
    if (active.current) return;
    if (!voiceSupported) return setError(t('This browser cannot listen: the voice conversation needs Chrome.'));
    active.current = true;
    silent.current = 0;
    setError(undefined);
    // The screen stays on during the conversation (if the browser allows it).
    (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock
      ?.request('screen')
      .then((l) => (lock.current = l))
      .catch(() => {});
    // Said during the press: the browser then allows the voice for the answers, read later. Without a press (useHandsFree),
    // the installed app is allowed to speak too.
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

// ---- Without a press: the “Talk to Ava” shortcut, and listening as soon as the installed app opens.
const LISTEN_KEY = 'ava-listen-on-open';
/** Chosen for this device, in Settings. */
export function listensOnOpen(): boolean {
  try {
    return localStorage.getItem(LISTEN_KEY) === '1';
  } catch {
    return false;
  }
}
/** Turning it on asks for the microphone now: at the next opening, nobody may be looking at the screen to accept. */
export async function setListensOnOpen(on: boolean): Promise<void> {
  if (on) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
    } catch (error) {
      throw new Error(DICTATION_ERRORS[error instanceof Error && error.name === 'NotFoundError' ? 'audio-capture' : 'not-allowed']);
    }
  }
  localStorage.setItem(LISTEN_KEY, on ? '1' : '0');
}

/** The page was just opened on the Chat, as the icon does (not reloaded, not on another page): true until it is used. */
let opened =
  /^#\/chat\/?$/.test(window.location.hash) &&
  (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type !== 'reload';
window.addEventListener('hashchange', () => (opened = false), { once: true });
/** Past this, it is no longer an opening: you had to sign in first. */
const OPENING_MS = 15_000;
/** Coming back sooner is only a look at another app. */
const AWAY_MS = 60_000;
/** A notification brings Ava back to the screen, then says which page to show: time for it to say so. */
const NOTIFICATION_MS = 700;

/**
 * Starts the voice conversation by itself:
 * - now, for the address #/chat/voice (the shortcut of the installed app);
 * - if you chose it for this device, when the installed app opens on the Chat, or comes back to it after a while. Chrome
 *   on Android does not tell a page that its icon was tapped again (no LaunchQueue there): coming back is the only sign.
 */
export function useHandsFree(now: boolean, start: () => void): void {
  const latest = useRef(start);
  latest.current = start;
  useEffect(() => {
    const wanted = () => now || (opened && performance.now() < OPENING_MS && isStandalone() && listensOnOpen());
    if (!wanted()) return;
    // Not during the effect: React runs it twice in development.
    const timer = setTimeout(() => {
      opened = false;
      // The address of the shortcut is used once: going back or reloading does not listen again.
      if (now) window.location.replace('#/chat');
      latest.current();
    });
    return () => clearTimeout(timer);
  }, [now]);
  useEffect(() => {
    let left: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const change = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') {
        left = Date.now();
        return;
      }
      if (left === undefined || Date.now() - left < AWAY_MS || !isStandalone() || !listensOnOpen()) return;
      const page = window.location.hash;
      timer = setTimeout(() => window.location.hash === page && latest.current(), NOTIFICATION_MS);
    };
    document.addEventListener('visibilitychange', change);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', change);
    };
  }, []);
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

/** “Camille (parisian)”. */
const elevenName = (voice: ElevenSpeech['voices'][number]) => (voice.accent ? `${voice.name} (${voice.accent})` : voice.name);

/** In one line, for Settings: “Google français (online), speed ×1.2”. */
export function voiceSummary(prefs: VoicePrefs, voices: SpeechSynthesisVoice[], server: ServerVoice[] = [], eleven: ElevenSpeech['voices'] = []): string {
  const google = chosenServerVoice(prefs, server);
  const device = voices.find((v) => v.voiceURI === prefs.voiceURI);
  const nameOf = () => {
    if (isEleven(prefs.voiceURI)) {
      const chosen = eleven.find((v) => `eleven:${v.id}` === prefs.voiceURI);
      return chosen ? `${chosen.name} (ElevenLabs)` : t('ElevenLabs voice');
    }
    if (google) return `${google.name} (Google)`;
    return device ? `${device.name}${device.localService ? '' : t(' (online)')}` : t('Device voice');
  };
  return t('{name}, speed {rate}', { name: nameOf(), rate: rateLabel(prefs.rate) });
}

/** The voice (Google's, ElevenLabs', then the device's) and the reading speed, with a try-out. */
export function VoiceFields({
  prefs,
  voices,
  server = [],
  eleven = [],
  onChange,
  onTried,
}: {
  prefs: VoicePrefs;
  voices: SpeechSynthesisVoice[];
  server?: ServerVoice[];
  eleven?: ElevenSpeech['voices'];
  onChange: (patch: Partial<VoicePrefs>) => void;
  /** After a try-out, which is billed with ElevenLabs. */
  onTried?: () => void;
}) {
  // Why the voice heard is not the one chosen: only said here, a conversation goes on with the other voice.
  const [problem, setProblem] = useState<string>();
  const google = prefs.voiceURI === null || isEleven(prefs.voiceURI) ? undefined : chosenServerVoice(prefs, server);
  const selected = google ? `piper:${google.id}` : (prefs.voiceURI ?? '');
  const tryIt = () => {
    setProblem(undefined);
    void say(t('Hello, I’m Ava. This is my voice, at this speed.'), prefs, setProblem).then(onTried);
  };
  const groups = [
    { label: t('ElevenLabs voices (billed)'), voices: eleven.filter((v) => v.speaks || v.calls) },
    { label: t('Other ElevenLabs voices (billed)'), voices: eleven.filter((v) => !v.speaks && !v.calls) },
  ].filter((group) => group.voices.length > 0);
  return (
    <>
      <div className="row voice-fields">
        <label className="field">
          <span>{t('Voice')}</span>
          <select
            value={selected}
            onChange={(e) => {
              setProblem(undefined);
              onChange({ voiceURI: e.target.value || null });
            }}
          >
            <option value="">{server[0] ? t('Default ({name}, Google)', { name: server[0].name }) : t('Device voice')}</option>
            {/* Its list has not arrived, or no longer has it: the choice stays visible. */}
            {isEleven(selected) && !eleven.some((v) => `eleven:${v.id}` === selected) && <option value={selected}>{t('ElevenLabs voice')}</option>}
            {server.length > 0 && (
              <optgroup label={t('Google voices (Chirp 3 HD)')}>
                {server.map((v) => (
                  <option key={v.id} value={`piper:${v.id}`}>
                    {v.name}
                  </option>
                ))}
              </optgroup>
            )}
            {groups.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.voices.map((v) => (
                  <option key={v.id} value={`eleven:${v.id}`}>
                    {v.calls ? t('{name}, the voice of your calls', { name: elevenName(v) }) : elevenName(v)}
                  </option>
                ))}
              </optgroup>
            ))}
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
      <ErrorBox message={problem && t('Another voice was used. {problem}', { problem })} />
      <p className="muted small">
        {t('For this device. The voices of Google and ElevenLabs are the most natural: the text read out goes to them. Those on the device often go through Google too (“online”). On Android, more device voices can be installed in the phone settings, under “Text-to-speech”.')}
      </p>
    </>
  );
}
