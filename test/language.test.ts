// Ava's language (Settings → Language), on the complete application: chosen at first sign-in or later, it changes the
// errors, the agents included, what the models read and the voices, without a restart. Fake Claude, fake Google.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-langue-'));
process.env.DATA_DIR = path.join(dir, 'data');
process.env.HIVE_URL = 'https://hive.test';
const root = path.resolve(import.meta.dirname, '..');
const webDist = path.join(dir, 'web');
fs.mkdirSync(webDist);
fs.writeFileSync(path.join(webDist, 'index.html'), '<!doctype html><title>Ava</title>');
fs.copyFileSync(path.join(root, 'web/public/manifest.webmanifest'), path.join(webDist, 'manifest.webmanifest'));

// The first sign-in code is written in the server logs.
let setupCode = '';
const log = console.log;
console.log = (...args: unknown[]) => {
  setupCode = /: ([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})/.exec(args.join(' '))?.[1] ?? setupCode;
  log(...args);
};

const { config } = await import('../src/config.ts');
const { getReadyAgent, loadAgents, roleTemplate, updateAgent } = await import('../src/core/registry.ts');
const { buildApp } = await import('../src/app.ts');
const { startRun } = await import('../src/core/runner.ts');
const { getSettings, saveSettings } = await import('../src/core/settings.ts');
const { suggestions } = await import('../src/core/memory.ts');
const { listTemplates } = await import('../src/core/templates.ts');
const { cite, dollars, language, listOf: list, inEveryLanguage, translateAll } = await import('../src/core/language.ts');
await loadAgents();
const app = await buildApp({ webDist });

let cookie = '';
const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) => {
  const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
  if (res.headers['set-cookie']) cookie = String(res.headers['set-cookie']).split(';')[0]!;
  return { status: res.statusCode, body: res.json() as Record<string, any> };
};
const role = (id: string) => fs.readFileSync(path.join(config.agentsDir, id, 'instructions.md'), 'utf8');
const shipped = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

/** What the model receives when this agent works: its instructions and its tools. */
async function received(agentId: string) {
  let params: ClaudeParams | undefined;
  const { runId, done } = startRun(agentId, {
    trigger: 'test',
    task: 'x',
    claudeCall: async (p: ClaudeParams) => {
      params = structuredClone(p);
      return {
        id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn', stop_details: null, usage: { input_tokens: 1, output_tokens: 1 },
      } as unknown as BetaMessage;
    },
  });
  const run = await done;
  assert.equal(run.status, 'termine', run.error ?? '');
  return { runId, system: JSON.stringify(params!.system), tools: params!.tools as Array<{ name: string; description: string; input_schema: { properties: Record<string, { description?: string }> } }> };
}

test('never chosen, on a new installation: everything is in English, and nothing is added to the agents’ instructions', async () => {
  assert.equal(language(), 'en');
  assert.deepEqual((await call('GET', '/api/auth/status')).body, { connected: false, passwordSet: false, language: null });
  assert.deepEqual((await call('GET', '/api/overview')).body, { error: 'Sign-in required', code: 'connexion_requise' });
  // The role in another language stays in the repository.
  assert.deepEqual(fs.readdirSync(path.join(config.agentsDir, 'carnet')).sort(), ['agent.json', 'instructions.md']);
  assert.equal(role('carnet'), shipped('agents/carnet/instructions.md'));
  const { system, tools } = await received('carnet');
  assert.doesNotMatch(system, /## Language/);
  assert.match(tools.find((x) => x.name === 'carnet_lire')!.description, /^Reads a full note/);
  const manifest = (await call('GET', '/manifest.webmanifest')).body;
  assert.deepEqual([manifest.lang, manifest.description, manifest.shortcuts[0].name], ['en', 'Your AI agents, on your server.', 'Talk to Ava']);
});

test('chosen with the first password: the agents included, the errors and the manifest switch to French', async () => {
  // What you changed in an included agent is yours: only the rest is translated.
  await updateAgent('courrier', { description: 'Mes mails à moi.' });
  // A changed setting keeps a copy of the task: as long as it is the original one, it follows too.
  saveSettings(getReadyAgent('carnet'), { monthlyBudget: 3 });
  saveSettings(getReadyAgent('courrier'), { task: 'Envoie mes factures.' });
  fs.appendFileSync(path.join(config.agentsDir, 'courrier', 'instructions.md'), '\n- Always sign “Camille”.\n');

  const first = await call('POST', '/api/auth/first-login', { code: setupCode, password: 'une phrase de passe assez longue', language: 'fr' });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal((await call('GET', '/api/auth/status')).body.language, 'fr');

  assert.equal(getReadyAgent('carnet').def.name, 'Carnet');
  assert.match(getReadyAgent('carnet').def.defaults.task, /^Relis le carnet/);
  assert.equal(getSettings(getReadyAgent('carnet')).task, getReadyAgent('carnet').def.defaults.task);
  assert.equal(getSettings(getReadyAgent('courrier')).task, 'Envoie mes factures.');
  assert.equal(role('carnet'), shipped('agents/carnet/instructions.fr.md'));
  assert.equal(role('hive'), shipped('agents/hive/instructions.fr.md'));
  assert.deepEqual([getReadyAgent('courrier').def.name, getReadyAgent('courrier').def.description], ['Courrier', 'Mes mails à moi.']);
  assert.match(role('courrier'), /^You are “Mail”[\s\S]*“Camille”/);

  assert.deepEqual((await call('GET', '/api/runs/999')).body, { error: 'Exécution n°999 introuvable' });
  // A message written in a schema: a constant in the code, read before the language is known.
  const invalid = await call('PUT', '/api/settings/notifications', { quiet: { from: '25:00', to: '07:00' }, group: true });
  assert.equal(invalid.status, 400);
  assert.match(invalid.body.error, /Heure attendue : HH:MM/);
  const manifest = (await call('GET', '/manifest.webmanifest')).body;
  assert.deepEqual([manifest.name, manifest.lang, manifest.description, manifest.shortcuts[2].name, manifest.shortcuts[2].url], ['Ava', 'fr', 'Tes agents IA, sur ton serveur.', 'À valider', '/#/approvals']);

  assert.match(roleTemplate(), /^Tu es NOM_AGENT/);
  const { declared } = (await call('GET', '/api/agents/carnet/tools')).body;
  assert.match(declared[0].description, /^Cherche dans le carnet/);
  assert.ok(listTemplates().agents.some((a) => a.name === 'Bilan de la semaine'));
});

test('in French: the model reads instructions and tools in French, under the same names, and answers in French', async () => {
  const { system, tools } = await received('carnet');
  assert.match(system, /Tu es « Carnet »/);
  assert.match(system, /## Langue\\nÉcris à l’utilisateur en français/);
  const tool = tools.find((x) => x.name === 'carnet_ecrire')!;
  assert.match(tool.description, /^Ajoute une nouvelle note au carnet/);
  assert.deepEqual(Object.keys(tool.input_schema.properties), ['titre', 'contenu', 'portee']);
  assert.equal(tool.input_schema.properties.titre!.description, 'Titre court');
  // Even an agent whose role you kept in English answers in Ava's language.
  assert.match((await received('courrier')).system, /You are “Mail”[\s\S]*Écris à l’utilisateur en français/);

  assert.deepEqual([dollars(1234.5), cite('Oui'), list(['a', 'b', 'c'])], ['1234,50 $', '« Oui »', 'a, b et c']);
  assert.deepEqual(inEveryLanguage('To fix'), ['To fix', 'À corriger']);
  // Only known texts change, at any depth; neither the keys, nor anything that is not plain data.
  const when = new Date();
  assert.deepEqual(translateAll({ Notifications: ['To fix', 'autre'], quand: when }), { Notifications: ['À corriger', 'autre'], quand: when });
  // In English, the context of a homonym disappears too.
  assert.deepEqual(translateAll(['Mail##tool pack', 'To fix'], 'en'), ['Mail', 'To fix']);
});

test('feedback written before the change still counts: the suggestion brings both languages together', async () => {
  assert.equal((await call('PUT', '/api/settings/language', { language: 'fr' })).body.language, 'fr');
  const before = await received('carnet');
  assert.equal((await call('POST', `/api/runs/${before.runId}/feedback`, { opinion: 'a_corriger', text: 'Trois lignes au plus' })).status, 200);
  await call('PUT', '/api/settings/language', { language: 'en' });
  const after = await received('carnet');
  const note = await call('POST', `/api/runs/${after.runId}/feedback`, { opinion: 'a_corriger', text: 'Trois lignes au plus' });
  assert.match(note.body.content, new RegExp(`· exécution ${before.runId} · À corriger : Trois lignes au plus\\n- \\S+ · run ${after.runId} · To fix: Trois lignes au plus`));
  assert.deepEqual(suggestions('carnet', role('carnet')), [{ text: 'Trois lignes au plus', count: 2 }]);
});

test('back to English: the agents included switch back, the ones you changed do not move; an unknown language is rejected', async () => {
  await call('PUT', '/api/settings/language', { language: 'fr' });
  assert.equal((await call('PUT', '/api/settings/language', { language: 'xx' })).status, 400);
  assert.equal(language(), 'fr');
  await call('PUT', '/api/settings/language', { language: 'en' });
  assert.equal(getReadyAgent('carnet').def.name, 'Notebook');
  assert.equal(role('carnet'), shipped('agents/carnet/instructions.md'));
  assert.deepEqual([getReadyAgent('courrier').def.name, getReadyAgent('courrier').def.description], ['Mail', 'Mes mails à moi.']);
  // Chosen this time: the agents whose role is in another language know it.
  assert.match((await received('carnet')).system, /## Language\\nWrite to the user in English/);
});

test('an Ava from before the move to English, whose language was never chosen, stays in French', async () => {
  const launch = (folder: string, code: string) =>
    execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code], {
      cwd: root,
      env: { ...process.env, DATA_DIR: folder },
      encoding: 'utf8',
    }).trim().split('\n').at(-1);
  // The database as the previous version left it (31 migrations), empty or already used.
  const base = (used: boolean) => {
    const folder = fs.mkdtempSync(path.join(dir, 'base-'));
    launch(folder, `
      const { db } = await import('./src/core/db.ts');
      db().exec("DELETE FROM hive_settings; ALTER TABLE conversations DROP COLUMN about_day; DROP TABLE reminders; DROP TABLE phone_calls; DROP TABLE sms_sent; DROP TABLE correction_checks; DROP TABLE correction_reviews; DROP TABLE corrections; ALTER TABLE agent_settings DROP COLUMN check_corrections; DROP TABLE improvements; ALTER TABLE runs DROP COLUMN opinion; DROP TABLE outages; DROP TABLE agent_pauses; ALTER TABLE conversations DROP COLUMN exposed");
      for (const column of ['can_send', 'can_read', 'can_calendar', 'can_events', 'imap_host', 'imap_port']) db().exec("ALTER TABLE mail_accounts DROP COLUMN " + column);
      db().exec("DROP TABLE server_models; DROP TABLE model_servers; PRAGMA user_version = 31");
      if (${used}) db().exec("INSERT INTO runs (agent_id, status, trigger, task, dry_run, started_at) VALUES ('carnet', 'termine', 'manuel', 'x', 0, '2026-01-01')");`);
    return folder;
  };
  const readBack = `
    const { loadAgents, getReadyAgent } = await import('./src/core/registry.ts');
    const { chosenLanguage, knownLanguage } = await import('./src/core/hive-settings.ts');
    await loadAgents();
    console.log(JSON.stringify([chosenLanguage(), knownLanguage(), getReadyAgent('carnet').def.name]));`;
  assert.equal(launch(base(true), readBack), '[null,"fr","Carnet"]');
  assert.equal(launch(base(false), readBack), '[null,null,"Notebook"]');
});

test('Google voices are requested in Ava’s language', async () => {
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/v1/voices') {
      const l = url.searchParams.get('languageCode')!;
      calls.push(l);
      return Response.json({ voices: ['Puck', 'Aoede'].map((name) => ({ name: `${l}-Chirp3-HD-${name}`, ssmlGender: 'FEMALE', languageCodes: [l] })) });
    }
    calls.push(JSON.parse(String(init!.body)).voice.languageCode);
    return Response.json({ audioContent: Buffer.from('ID3').toString('base64') });
  }) as typeof fetch;
  try {
    await call('PUT', '/api/settings/language', { language: 'en' });
    assert.equal((await call('PUT', '/api/voice/google', { apiKey: 'AIza-cle-de-test-valide-0123456789' })).body.configured, true);
    assert.deepEqual((await call('GET', '/api/voice')).body.voices[0], { id: 'en-GB-Chirp3-HD-Aoede', name: 'Aoede, female voice' });
    const son = await app.inject({ method: 'POST', url: '/api/voice/speak', headers: { cookie }, payload: { text: 'Hello.', voice: 'en-GB-Chirp3-HD-Aoede' } });
    assert.equal(son.statusCode, 200, son.body);
    assert.deepEqual(calls, ['en-GB', 'en-GB', 'en-GB']);
  } finally {
    globalThis.fetch = realFetch;
  }
});
