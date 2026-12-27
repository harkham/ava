// Tests the notifications with a fake push service (nothing is sent) and a fake Claude.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, beforeEach, test } from 'node:test';
import { createECDH, randomBytes } from 'node:crypto';
import webpush from 'web-push';
import type { BetaMessage } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-push-'));

const { db } = await import('../src/core/db.ts');
const { loadAgents } = await import('../src/core/registry.ts');
const { startRun } = await import('../src/core/runner.ts');
const { createConversation } = await import('../src/core/conversations.ts');
const { createNote } = await import('../src/core/notes.ts');
const { countUnreadNotifications, listDevices, listNotifications, markNotificationsRead, pushPublicKey, saveDevice, sendPush, setPushSender } =
  await import('../src/core/push.ts');
const { markConversationViewed, startNotifications } = await import('../src/core/notifications.ts');
const { notifierTool } = await import('../src/tools/notifier.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');

type Sent = { endpoint: string; message: { title: string; body: string; url: string; tag?: string }; urgency?: string };
let sent: Sent[] = [];
let failWith: number | undefined;
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

const reply = (stop_reason: string, content: unknown[]) =>
  ({
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason,
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  }) as unknown as BetaMessage;
const scripted = (script: BetaMessage[]) => async () => script.shift()!;

before(async () => {
  await loadAgents();
  startNotifications();
  setPushSender(async (subscription, payload, options) => {
    if (failWith) throw Object.assign(new Error('Gone'), { statusCode: failWith });
    sent.push({ endpoint: subscription.endpoint, message: JSON.parse(payload), urgency: options.urgency });
  });
  saveDevice({ endpoint: 'https://push.example/telephone', keys: { p256dh: 'p', auth: 'a' }, label: 'Android', topics: ['validation', 'chat'] });
  saveDevice({ endpoint: 'https://push.example/tablette', keys: { p256dh: 'p', auth: 'a' }, label: 'Tablette', topics: ['agent'] });
});

beforeEach(() => {
  sent = [];
  failWith = undefined;
});

test('the VAPID keys are created once and kept in the vault', () => {
  const key = pushPublicKey();
  assert.match(key, /^[A-Za-z0-9_-]{80,}$/);
  assert.equal(pushPublicKey(), key);
});

test('an action sent to “Approvals” notifies the devices subscribed to that topic, and only them', async () => {
  setAgentToolSettings('carnet', [{ key: 'harnais:carnet_supprimer', access: 'validation' }]); // chosen, no longer the default
  const note = createNote({ scope: 'global', title: 'Vieille note', content: 'x', author: 'moi' });
  const run = await startRun('carnet', {
    trigger: 'test',
    task: 'Range',
    claudeCall: scripted([
      reply('tool_use', [{ type: 'tool_use', id: 't1', name: 'carnet_supprimer', input: { id: note.id, raison: 'obsolète' } }]),
      reply('end_turn', [{ type: 'text', text: 'Une suppression attend.' }]),
    ]),
  }).done;
  assert.equal(run.status, 'termine');
  await flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.endpoint, 'https://push.example/telephone');
  assert.deepEqual(sent[0]!.message, {
    title: 'Notebook is waiting for your decision',
    body: `Delete note #${note.id} “Vieille note”: obsolète`,
    url: '#/approvals',
    tag: 'validations',
    lang: 'en',
  });
  assert.equal(sent[0]!.urgency, 'high');
});

test('an answer from Ava is notified only if the conversation is not on screen', async () => {
  const conversation = createConversation('hive', 'Bonjour');
  const ask = (task: string) =>
    startRun('hive', {
      trigger: 'chat',
      task,
      conversationId: conversation.id,
      claudeCall: scripted([reply('end_turn', [{ type: 'text', text: 'Voici **la réponse**, avec un [lien](https://exemple.fr).' }])]),
    }).done;

  await ask('Bonjour');
  await flush();
  assert.deepEqual(sent[0]?.message, {
    title: 'Ava answered',
    body: 'Voici la réponse, avec un lien.',
    url: `#/chat/${conversation.id}`,
    tag: `chat-${conversation.id}`,
    lang: 'en',
  });

  sent = [];
  markConversationViewed(conversation.id);
  await ask('Encore');
  await flush();
  assert.equal(sent.length, 0);
});

test('the notifier tool notifies the devices that accept messages from agents', async () => {
  const text = await notifierTool.run(
    { titre: 'Budget', message: '3 dépenses sans catégorie.' },
    { agentId: 'carnet', runId: 42, dryRun: false } as Parameters<typeof notifierTool.run>[1],
  );
  await flush();
  assert.equal(text, 'Notification sent (1 device).');
  assert.equal(sent[0]!.endpoint, 'https://push.example/tablette');
  assert.equal(sent[0]!.message.title, 'Notebook: Budget');
  assert.equal(sent[0]!.message.url, '#/runs/42');
  assert.equal(sent[0]!.urgency, 'high'); // at normal priority, Android may hold it back while the phone is asleep
});

test('a device still subscribed to a topic that no longer exists: it is left out of its list, which can be saved again', () => {
  db().prepare('UPDATE push_devices SET topics = ? WHERE label = ?').run(JSON.stringify(['scenario', 'agent']), 'Tablette');
  assert.deepEqual(listDevices().find((d) => d.label === 'Tablette')!.topics, ['agent']);
});

test('an expired subscription (410) is forgotten', async () => {
  failWith = 410;
  await notifierTool.run({ titre: 'x', message: 'y' }, { agentId: 'carnet', runId: 1, dryRun: false } as Parameters<typeof notifierTool.run>[1]);
  assert.deepEqual(
    listDevices().map((d) => d.label),
    ['Android'],
  );
});

test('each notification is kept in Ava, with the number of devices, even with no subscribed device; not the test of a device', async () => {
  const message = (title: string) => ({ title, body: 'corps', url: '#/history' });
  await sendPush('validation', message('Accepted'));
  await sendPush('erreur', message('Personne')); // no device subscribed to errors
  failWith = 500;
  await sendPush('chat', message('Declined'));
  failWith = undefined;
  await sendPush(null, message('Essai'), listDevices()[0]!.id);

  const [refused, nobody, accepted] = listNotifications();
  assert.deepEqual(
    [accepted, nobody, refused].map((n) => [n!.topic, n!.title, n!.url, n!.sent, n!.failed, n!.read_at]),
    [
      ['validation', 'Accepted', '#/history', 1, 0, null],
      ['erreur', 'Personne', '#/history', 0, 0, null],
      ['chat', 'Declined', '#/history', 0, 1, null],
    ],
  );
  assert.ok(!listNotifications().some((n) => n.title === 'Essai'));
  assert.deepEqual(listDevices().map((d) => d.label), ['Android']); // an error 500 does not forget the device

  // Read up to the last one shown: the one that arrived after it is still unseen.
  markNotificationsRead(nobody!.id);
  assert.equal(countUnreadNotifications(), 1);
  assert.ok(listNotifications().find((n) => n.id === nobody!.id)!.read_at);

  // Only the last 200.
  for (let i = 0; i < 200; i++) await sendPush('erreur', message(`n°${i}`));
  const kept = listNotifications();
  assert.equal(kept.length, 200);
  assert.equal(kept.at(-1)!.title, 'n°0');
});

test('the real web-push encryption works here (request prepared, not sent)', () => {
  // The keys a browser would provide in its subscription.
  const browser = createECDH('prime256v1');
  browser.generateKeys();
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/exemple',
    keys: { p256dh: browser.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  };
  const keys = webpush.generateVAPIDKeys();
  const request = webpush.generateRequestDetails(subscription, JSON.stringify({ title: 'Test' }), {
    vapidDetails: { subject: 'mailto:notifications@hive.invalid', publicKey: keys.publicKey, privateKey: keys.privateKey },
    TTL: 60,
  });
  assert.equal(request.headers['Content-Encoding'], 'aes128gcm');
  assert.match(String(request.headers.Authorization), /^vapid t=.+, k=/);
  assert.ok(Buffer.isBuffer(request.body) && request.body.length > 0);
});
