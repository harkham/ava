// Reading aloud in the interface (web/src/speech.ts): which voice speaks, and which one takes over, with a fake browser.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { loadLanguage } from '../web/src/language.ts';

/** What was heard, in order: “<voice>: <sentence>”. */
let heard: string[] = [];
/** The voices whose sentences the server refuses, from this sentence on (counted per voice). */
let refusals: Record<string, number> = {};
let asked: Record<string, number> = {};
let listed = 0;
let playbackAllowed = true;
/** Called when a sound starts: true keeps it playing without end. */
let onPlay: () => boolean = () => false;
let sounds: FakeAudio[] = [];

globalThis.fetch = (async (url: string, init?: RequestInit) => {
  if (url === '/api/voice') {
    listed++;
    return Response.json({ voices: [{ id: 'en-GB-Chirp3-HD-Aoede', name: 'Aoede' }, { id: 'en-GB-Chirp3-HD-Puck', name: 'Puck' }] });
  }
  const { text, voice } = JSON.parse(String(init!.body)) as { text: string; voice: string };
  asked[voice] = (asked[voice] ?? 0) + 1;
  if (asked[voice] >= (refusals[voice] ?? Infinity)) return Response.json({ error: `refused by ${voice}` }, { status: 502 });
  return new Response(`${voice}: ${text}`);
}) as typeof fetch;

const blobs = new Map<string, Promise<string>>();
URL.createObjectURL = (blob) => {
  const url = `blob:${blobs.size}`;
  blobs.set(url, (blob as Blob).text());
  return url;
};
URL.revokeObjectURL = () => {};
class FakeAudio {
  playbackRate = 1;
  paused = false;
  onended?: () => void;
  onerror?: () => void;
  url: string;
  constructor(url: string) {
    this.url = url;
    sounds.push(this);
  }
  async play() {
    if (!playbackAllowed) throw new Error('NotAllowedError');
    heard.push(await blobs.get(this.url)!);
    if (!onPlay()) setTimeout(() => this.onended?.());
  }
  pause() {
    this.paused = true;
  }
}
class FakeUtterance {
  lang = '';
  rate = 1;
  onend?: () => void;
  text: string;
  constructor(text: string) {
    this.text = text;
  }
}
const synthesis = {
  getVoices: () => [],
  cancel: () => {},
  speak: (u: FakeUtterance) => {
    heard.push(`device: ${u.text}`);
    setTimeout(() => u.onend?.());
  },
};
Object.assign(globalThis, { Audio: FakeAudio, SpeechSynthesisUtterance: FakeUtterance, window: { speechSynthesis: synthesis } });

await loadLanguage('en');
// By a variable: the tests are checked with the server's types, which know nothing of a browser.
const module: string = '../web/src/speech.ts';
const { cancelSpeech, say } = (await import(module)) as {
  cancelSpeech(): void;
  say(text: string, prefs: { voiceURI: string | null; rate: number }, onProblem?: (reason: string) => void): Promise<void>;
};

const eleven = { voiceURI: 'eleven:camille1', rate: 1.3 };
const AOEDE = 'en-GB-Chirp3-HD-Aoede';
// Two pieces: the reading cuts long texts at punctuation.
const first = `${'One word after another '.repeat(8).trim()}.`;
const second = `${'Then a second sentence '.repeat(8).trim()}.`;
const long = `${first} ${second}`;

beforeEach(() => {
  heard = [];
  refusals = {};
  asked = {};
  sounds = [];
  listed = 0;
  playbackAllowed = true;
  onPlay = () => false;
});

test('the ElevenLabs voice speaks right away, without asking for the list of voices, at the chosen speed', async () => {
  await say(long, eleven);
  assert.deepEqual(heard, [`eleven:camille1: ${first}`, `eleven:camille1: ${second}`]);
  assert.deepEqual(sounds.map((s) => s.playbackRate), [1.3, 1.3]);
  assert.equal(listed, 0);
});

test('refused in the middle of an answer (budget reached): Google’s default voice says the rest, once', async () => {
  refusals = { 'eleven:camille1': 2 };
  const problems: string[] = [];
  await say(long, eleven, (reason) => problems.push(reason));
  assert.deepEqual(heard, [`eleven:camille1: ${first}`, `${AOEDE}: ${second}`]);
  assert.deepEqual(problems, ['refused by eleven:camille1']);
  // Google already makes the sound at the right speed.
  assert.equal(sounds.at(-1)!.playbackRate, 1);
});

test('neither ElevenLabs nor Google: the device’s voice', async () => {
  refusals = { 'eleven:camille1': 1, [AOEDE]: 1 };
  await say('Hello.', eleven);
  assert.deepEqual(heard, ['device: Hello.']);
});

test('a sound the browser refuses to play goes to the next voice too', async () => {
  playbackAllowed = false;
  await say('Hello.', { voiceURI: null, rate: 1 });
  assert.deepEqual(heard, ['device: Hello.']);
});

test('cut off: nothing more is said, by any voice', async () => {
  onPlay = () => {
    setTimeout(cancelSpeech);
    return true;
  };
  await say(long, eleven);
  assert.deepEqual(heard, [`eleven:camille1: ${first}`]);
  assert.ok(sounds[0]!.paused);

  // Cut off before the voice is even known.
  heard = [];
  const reading = say('Hello.', { voiceURI: null, rate: 1 });
  cancelSpeech();
  await reading;
  assert.deepEqual(heard, []);
});
