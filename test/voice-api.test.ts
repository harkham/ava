// The server voices as seen by Ava (Google, Chirp 3 HD): list of voices, relayed synthesis and Google key, with a fake
// Google (no network call).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-voix-'));

const { default: Fastify } = await import('fastify');
const { registerVoiceApi } = await import('../src/api-voice.ts');
const { applyLanguage } = await import('../src/core/language.ts');

const googleCalls: Array<{ path: string; key: string | null; body?: Record<string, unknown> }> = [];
const GOOD_KEY = 'AIza-cle-de-test-valide-0123456789';
let down = false;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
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
