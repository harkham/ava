// The server voices as seen by Ava (Google's Chirp 3 HD, then ElevenLabs): list of voices, relayed synthesis, keys and
// budget, with a fake Google and a fake ElevenLabs (no network call).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-voix-'));

const { default: Fastify } = await import('fastify');
const { registerVoiceApi } = await import('../src/api-voice.ts');
const { applyLanguage } = await import('../src/core/language.ts');
const { savePhoneState, saveSpeechState, speechState } = await import('../src/core/hive-settings.ts');
const { getSecret } = await import('../src/core/vault.ts');

const googleCalls: Array<{ path: string; key: string | null; body?: Record<string, unknown> }> = [];
const GOOD_KEY = 'AIza-cle-de-test-valide-0123456789';
let down = false;

const ELEVEN_KEY = 'made-up-eleven-key';
const elevenCalls: Array<{ path: string; body?: Record<string, unknown> }> = [];
/** What the fake ElevenLabs answers to a sentence. */
let speech: () => Response = () => new Response('SOUND');
function fakeEleven(url: URL, init?: RequestInit): Response {
  elevenCalls.push({ path: `${url.pathname}${url.search}`, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
  if (new Headers(init?.headers).get('xi-api-key') !== ELEVEN_KEY) return Response.json({ detail: { message: 'Invalid API key' } }, { status: 401 });
  if (url.pathname.startsWith('/v1/text-to-speech/')) return speech();
  assert.equal(url.pathname, '/v2/voices');
  return Response.json({
    voices: [
      { voice_id: 'brian1', name: 'Brian', labels: { language: 'en', accent: 'american' } },
      { voice_id: 'zoe1', name: 'Zoé', labels: { language: 'fr', accent: 'parisian' } },
      { voice_id: 'camille1', name: 'Camille', labels: { language: 'en' }, verified_languages: [{ language: 'fr', accent: 'standard' }] },
      { voice_id: 'calls1', name: 'Voix des appels', labels: { language: 'en' } },
    ],
  });
}
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.host === 'api.elevenlabs.io') return fakeEleven(url, init);
  if (url.host !== 'texttospeech.googleapis.com') throw new Error(`Appel inattendu : ${url}`);
  if (down) throw new TypeError('fetch failed');
  const key = new Headers(init?.headers).get('x-goog-api-key');
  googleCalls.push({ path: `${url.pathname}${url.search}`, key, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
  if (key !== GOOD_KEY) return Response.json({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } }, { status: 400 });
  if (url.pathname === '/v1/voices') {
    return Response.json({
      voices: [
        { name: 'fr-FR-Chirp3-HD-Puck', ssmlGender: 'MALE', languageCodes: ['fr-FR'] },
        { name: 'fr-FR-Neural2-A', ssmlGender: 'FEMALE', languageCodes: ['fr-FR'] },
        { name: 'fr-FR-Chirp3-HD-Aoede', ssmlGender: 'FEMALE', languageCodes: ['fr-FR'] },
        { name: 'fr-FR-Chirp3-HD-Kore', ssmlGender: 'FEMALE', languageCodes: ['fr-FR'] },
      ],
    });
  }
  if (url.pathname === '/v1/text:synthesize') return Response.json({ audioContent: Buffer.from('ID3').toString('base64') });
  return new Response('introuvable', { status: 404 });
}) as typeof fetch;
after(() => {
  globalThis.fetch = realFetch;
});

applyLanguage('fr'); // the voices are those of Ava's language
const app = Fastify();
await registerVoiceApi(app);

test('without a key: no server voice, no call to Google, and a sentence is clearly refused', async () => {
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/voice' })).json(), { google: false, voices: [] });
  const res = await app.inject({ method: 'POST', url: '/api/voice/speak', payload: { text: 'Bonjour.', voice: 'fr-FR-Chirp3-HD-Aoede' } });
  assert.equal(res.statusCode, 404);
  assert.match(res.json().message, /Pas de clé Google/);
  assert.equal(googleCalls.length, 0);
});

test('a suspicious voice name, or an old Piper voice, is refused before calling Google', async () => {
  for (const voice of ['../../etc/passwd', 'fr_FR-siwis-medium']) {
    const res = await app.inject({ method: 'POST', url: '/api/voice/speak', payload: { text: 'x', voice } });
    assert.equal(res.statusCode, 500); // ZodError: Ava's server turns it into a 400 (error handler in src/app.ts)
  }
  assert.equal(googleCalls.length, 0);
});

test('Google key: checked by listing the French voices, refused without keeping anything, then removed', async () => {
  const refused = await app.inject({ method: 'PUT', url: '/api/voice/google', payload: { apiKey: 'AIza-mauvaise-cle-0123456789' } });
  assert.equal(refused.statusCode, 400);
  assert.match(refused.json().message, /Clé refusée par Google : API key not valid/);
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/voice/google' })).json(), { configured: false });

  const saved = await app.inject({ method: 'PUT', url: '/api/voice/google', payload: { apiKey: ` ${GOOD_KEY} ` } });
  assert.deepEqual(saved.json(), { configured: true, voices: 3 });
  assert.equal(googleCalls.at(-1)!.path, '/v1/voices?languageCode=fr-FR');
  assert.equal(googleCalls.at(-1)!.key, GOOD_KEY);

  // Only the French Chirp 3 HD voices (not Neural2), Aoede first (the default voice).
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/voice' })).json(), {
    google: true,
    voices: [
      { id: 'fr-FR-Chirp3-HD-Aoede', name: 'Aoede, voix de femme' },
      { id: 'fr-FR-Chirp3-HD-Kore', name: 'Kore, voix de femme' },
      { id: 'fr-FR-Chirp3-HD-Puck', name: 'Puck, voix d’homme' },
    ],
  });

  // A sentence: the speed is passed as is, the sound comes back as MP3.
  const res = await app.inject({ method: 'POST', url: '/api/voice/speak', payload: { text: 'Bonjour.', voice: 'fr-FR-Chirp3-HD-Aoede', speed: 1.25 } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'audio/mpeg');
  assert.equal(res.rawPayload.toString(), 'ID3');
  assert.deepEqual(googleCalls.at(-1), {
    path: '/v1/text:synthesize',
    key: GOOD_KEY,
    body: { input: { text: 'Bonjour.' }, voice: { languageCode: 'fr-FR', name: 'fr-FR-Chirp3-HD-Aoede' }, audioConfig: { audioEncoding: 'MP3', speakingRate: 1.25 } },
  });

  // Google unreachable: no more server voices (the device takes over), and a clear error for a sentence.
  down = true;
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/voice' })).json(), { google: false, voices: [] });
  const unreachable = await app.inject({ method: 'POST', url: '/api/voice/speak', payload: { text: 'Bonjour.', voice: 'fr-FR-Chirp3-HD-Aoede' } });
  assert.equal(unreachable.statusCode, 502);
  assert.match(unreachable.json().message, /La voix de Google ne répond pas/);
  down = false;

  assert.deepEqual((await app.inject({ method: 'DELETE', url: '/api/voice/google' })).json(), { configured: false });
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/voice' })).json(), { google: false, voices: [] });
});

const eleven = async () => (await app.inject({ method: 'GET', url: '/api/voice/eleven' })).json();
const speak = (text: string) => app.inject({ method: 'POST', url: '/api/voice/speak', payload: { text, voice: 'eleven:camille1', speed: 1.3 } });

test('ElevenLabs: without a key nothing is asked, and a key that cannot list the voices is not kept', async () => {
  assert.deepEqual(await eleven(), { configured: false, voices: [], error: null, budget: 5, spent: 0 });
  const res = await speak('Bonjour.');
  assert.equal(res.statusCode, 404);
  assert.match(res.json().message, /Pas de clé ElevenLabs/);
  assert.equal(elevenCalls.length, 0);

  const refused = await app.inject({ method: 'PUT', url: '/api/voice/eleven/key', payload: { key: 'another-made-up-key' } });
  assert.equal(refused.statusCode, 502);
  assert.equal(getSecret('phone.elevenlabs'), undefined);
});

test('ElevenLabs: the key is that of the calls, whose voice comes first, then those that speak Ava’s language', async () => {
  savePhoneState({ settings: { voiceId: 'calls1' } });
  const saved = (await app.inject({ method: 'PUT', url: '/api/voice/eleven/key', payload: { key: ` ${ELEVEN_KEY} ` } })).json();
  assert.equal(getSecret('phone.elevenlabs'), ELEVEN_KEY);
  assert.deepEqual(saved.voices, [
    { id: 'calls1', name: 'Voix des appels', accent: null, speaks: false, calls: true },
    { id: 'camille1', name: 'Camille', accent: 'standard', speaks: true, calls: false },
    { id: 'zoe1', name: 'Zoé', accent: 'parisian', speaks: true, calls: false },
    { id: 'brian1', name: 'Brian', accent: null, speaks: false, calls: false },
  ]);
  assert.ok(!JSON.stringify(saved).includes(ELEVEN_KEY));
  // Billed voices are never in the list whose first one is used by default.
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/voice' })).json(), { google: false, voices: [] });
});

test('ElevenLabs: a sentence comes back as MP3, without stage directions, and is counted', async () => {
  const res = await speak('Bonjour [rires] Camille.');
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'audio/mpeg');
  assert.equal(res.rawPayload.toString(), 'SOUND');
  assert.deepEqual(elevenCalls.at(-1), {
    path: '/v1/text-to-speech/camille1?output_format=mp3_44100_128',
    body: { text: 'Bonjour rires Camille.', model_id: 'eleven_v4_turbo', language_code: 'fr' },
  });
  assert.equal((await eleven()).spent.toFixed(5), (24 * 0.00004).toFixed(5));
});

test('ElevenLabs: a missing right is explained, and what was not read is not counted', async () => {
  const { spent } = speechState();
  speech = () => Response.json({ detail: { status: 'missing_permissions', message: 'The API key you used is missing the permission text_to_speech' } }, { status: 401 });
  const refused = await speak('Bonjour.');
  // Not a 401: the interface would believe that its own session is closed.
  assert.equal(refused.statusCode, 502);
  assert.match(refused.json().message, /missing the permission text_to_speech.*Outils → Téléphone/);
  speech = () => new Response('');
  assert.equal((await speak('Bonjour.')).statusCode, 502);
  assert.equal(speechState().spent, spent);
  speech = () => new Response('SOUND');
});

test('ElevenLabs: past the budget nothing more is asked, until the next month or a higher budget', async () => {
  saveSpeechState({ spent: 4.9999 });
  const asked = elevenCalls.length;
  const refused = await speak('Bonjour, voici une phrase.');
  assert.equal(refused.statusCode, 402);
  assert.match(refused.json().message, /Budget des voix d’ElevenLabs atteint/);
  assert.equal(elevenCalls.length, asked);

  assert.equal((await app.inject({ method: 'PUT', url: '/api/voice/eleven/budget', payload: { budget: 6 } })).json().budget, 6);
  assert.equal((await speak('Bonjour.')).statusCode, 200);

  saveSpeechState({ budget: 5, spent: 5, month: '2020-01-01T00:00:00.000Z' });
  assert.equal((await eleven()).spent, 0);
  assert.equal((await speak('Bonjour.')).statusCode, 200);
  assert.ok(speechState().spent < 0.001);
});
