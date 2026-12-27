// Sending emails (Mail pack) and waiting for your decisions in a scenario, with a fake SMTP server and a fake Claude:
// no network calls.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-mail-'));
globalThis.fetch = (async () => {
  throw new Error('aucun appel réseau dans ce test');
}) as typeof fetch;

const { default: Fastify } = await import('fastify');
const { loadAgents, createAgent } = await import('../src/core/registry.ts');
const { registerMailApi } = await import('../src/api-mail.ts');
const { setMailSender } = await import('../src/core/mail.ts');
const { getSecret } = await import('../src/core/vault.ts');
const { setAgentToolSettings, listSources } = await import('../src/core/toolsources.ts');
const { startRun, acceptApproval, rejectApproval } = await import('../src/core/runner.ts');
const { listApprovals } = await import('../src/core/approvals.ts');
const { createScenario, setApprovalWait, startScenario, stepRuns, cancelScenarioRun } = await import('../src/core/scenarios.ts');

type Sent = Parameters<Parameters<typeof setMailSender>[0]>;
const outbox: Array<{ account: Sent[0]; password: string; message: Sent[2] }> = [];
let failWith: unknown = null;
setMailSender(async (account, password, message) => {
  if (failWith) throw failWith;
  outbox.push({ account, password, message });
  return { messageId: `<${outbox.length}@test>` };
});

const message = (stop: BetaMessage['stop_reason'], content: unknown[]) =>
  ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, stop_details: null, usage: { input_tokens: 10, output_tokens: 5 } }) as unknown as BetaMessage;
const reply = (text: string) => message('end_turn', [{ type: 'text', text }]);
/** Claude sends an email (mail_envoyer tool), then answers. */
const mailing = (input: Record<string, unknown>) => async (params: ClaudeParams) =>
  params.messages.length === 1 ? message('tool_use', [{ type: 'tool_use', id: 't1', name: 'mail_envoyer', input }]) : reply('Fait.');
const firstText = (params: ClaudeParams) => {
  const content = params.messages[0]!.content ?? '';
  return typeof content === 'string' ? content : content.map((b) => ('text' in b ? b.text : '')).join('');
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i++) await tick();
};

const app = Fastify();
app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => reply.status(error.statusCode ?? 500).send({ error: error.message }));
await registerMailApi(app);
const account = {
  label: 'Perso',
  fromAddress: 'moi@exemple.fr',
  fromName: 'Moi',
  host: 'smtp.exemple.fr',
  port: 465,
  security: 'ssl',
  username: 'moi@exemple.fr',
  password: 'mot-de-passe-application',
  dailyLimit: 3,
};

before(async () => {
  // Mail is included with Ava: it arrives at the first startup.
  await loadAgents();
  await createAgent({ id: 'offres', name: 'Offres', description: 'Offres.', harness: 'modele', instructions: 'x' });
});

const pdf = Buffer.from('%PDF-1.4 faux pdf');
/** The CV uploaded at launch (Mail form): a file of the run. */
const cv = [{ name: 'CV.pdf', mediaType: 'application/pdf', data: pdf }];

test('an account: the password goes to the vault and never comes out; editing without a password keeps it', async () => {
  const created = (await app.inject({ method: 'POST', url: '/api/mail/accounts', payload: account })).json();
  assert.equal(created.accounts.length, 1);
  const [saved] = created.accounts;
  assert.equal(saved.hasPassword, true);
  assert.ok(!JSON.stringify(created).includes('mot-de-passe-application'), 'the password is never returned');
  assert.equal(getSecret(`mail.${saved.id}.password`), 'mot-de-passe-application');
  const { password: _p, ...withoutPassword } = account;
  await app.inject({ method: 'PUT', url: `/api/mail/accounts/${saved.id}`, payload: { ...withoutPassword, label: 'Perso' } });
  assert.equal(getSecret(`mail.${saved.id}.password`), 'mot-de-passe-application');
  // “Send a test”: to the address of the default account.
  const tested = (await app.inject({ method: 'POST', url: `/api/mail/accounts/${saved.id}/test`, payload: {} })).json();
  assert.deepEqual(tested, { ok: true, message: 'Test email sent to moi@exemple.fr.' });
  assert.deepEqual(outbox.at(-1)!.message.to, ['moi@exemple.fr']);
  assert.equal(outbox.at(-1)!.message.from, '"Moi" <moi@exemple.fr>');
  assert.equal(outbox.at(-1)!.password, 'mot-de-passe-application');
});

test('the tool is never “read”, and asks for your approval by default', () => {
  const mail = listSources().find((s) => s.id === 'mail')!;
  const tool = mail.tools.find((t) => t.name === 'mail_envoyer')!;
  assert.deepEqual([tool.defaultAccess, tool.choices], ['validation', ['ecriture', 'validation']]);
  assert.deepEqual([mail.ready, mail.message], [true, '1 account']);
});

test('direct sending with attachments: a file uploaded at launch, one from the shared folder, one written by the agent', async () => {
  const { config } = await import('../src/config.ts');
  fs.mkdirSync(path.join(config.dataDir, 'fichiers', 'docs'), { recursive: true });
  fs.writeFileSync(path.join(config.dataDir, 'fichiers', 'docs', 'diplome.pdf'), '%PDF-1.4 diplome');
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'ecriture' }]);
  const before = outbox.length;
  const run = await startRun('courrier', {
    trigger: 'manuel',
    task: 'Envoie',
    files: cv,
    claudeCall: mailing({
      a: ['rh@entreprise.fr'],
      objet: 'Candidature',
      texte: 'Bonjour,\n\nVoici ma candidature.',
      pieces_jointes: [{ fichier: 'CV.pdf' }, { fichier: 'docs/diplome.pdf' }, { nom: 'offres.csv', contenu: 'titre;ville\nDev;Rennes' }],
    }),
  }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(outbox.length, before + 1);
  const { message: sent } = outbox.at(-1)!;
  assert.deepEqual([sent.to, sent.subject, sent.text], [['rh@entreprise.fr'], 'Candidature', 'Bonjour,\n\nVoici ma candidature.']);
  assert.deepEqual(
    sent.attachments.map((a) => [a.filename, a.contentType, a.content.toString('utf8')]),
    [
      ['CV.pdf', 'application/pdf', '%PDF-1.4 faux pdf'],
      ['diplome.pdf', 'application/pdf', '%PDF-1.4 diplome'],
      ['offres.csv', 'text/csv; charset=utf-8', 'titre;ville\nDev;Rennes'],
    ],
  );
  const listed = (await app.inject({ url: '/api/mail' })).json();
  assert.deepEqual([listed.recent[0].to, listed.recent[0].attachments], [['rh@entreprise.fr'], ['CV.pdf', 'diplome.pdf', 'offres.csv']]);
  // Once the run is finished, its files are deleted (the name stays, for the history).
  const { filesOfRuns, runFileData } = await import('../src/core/run-files.ts');
  const [file] = filesOfRuns([run.id]);
  assert.deepEqual([file!.name, file!.origin, Boolean(file!.purged_at), runFileData(file!.id)], ['CV.pdf', 'depose', true, null]);
  assert.equal(listed.accounts[0].sentLastDay, 1);
});

test('clear errors: unknown file, path outside the shared folder, password refused, daily limit reached', async () => {
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'ecriture' }]);
  const tryRun = async (input: Record<string, unknown>, before?: () => void) => {
    let result = '';
    await startRun('courrier', {
      trigger: 'manuel',
      task: 'Envoie',
      files: cv,
      claudeCall: async (params) => {
        if (params.messages.length > 1) result = JSON.stringify(params.messages.at(-1)!.content);
        else before?.();
        return mailing(input)(params);
      },
    }).done;
    return result;
  };
  assert.match(
    await tryRun({ a: ['x@y.fr'], objet: 'o', texte: 't', pieces_jointes: [{ fichier: 'lettre.pdf' }] }),
    /Unknown file: lettre.pdf\. Available files: CV.pdf\. Neither in the run nor in Ava’s shared folder\./,
  );
  assert.match(await tryRun({ a: ['x@y.fr'], objet: 'o', texte: 't', pieces_jointes: [{ fichier: '../hive.db' }] }), /Unknown file: \.\.\/hive\.db/);
  // A file of the run that has been deleted: said as such, and never replaced by the file of the same name in the shared folder.
  const { db } = await import('../src/core/db.ts');
  const { depositShared } = await import('../src/core/shared-files.ts');
  depositShared('CV.pdf', Buffer.from('another one'));
  const sentBefore = outbox.length;
  const deleted = await tryRun({ a: ['x@y.fr'], objet: 'o', texte: 't', pieces_jointes: [{ fichier: 'CV.pdf' }] }, () => db().prepare('UPDATE run_files SET data = NULL').run());
  assert.match(deleted, /The file CV\.pdf has been deleted \(end of the run\)\."/);
  assert.equal(outbox.length, sentBefore);
  assert.equal(outbox.filter((m) => m.message.attachments.some((a) => a.filename === 'hive.db')).length, 0);
  failWith = Object.assign(new Error('Invalid login'), { code: 'EAUTH', responseCode: 535 });
  assert.match(await tryRun({ a: ['x@y.fr'], objet: 'o', texte: 't' }), /refuses the username or password of “Perso”\. For Gmail, you need an app password/);
  failWith = null;
  // The account's limit is 3 per 24 hours: one already sent, two more go through, the next one is refused.
  await tryRun({ a: ['x@y.fr'], objet: 'o', texte: 't' });
  await tryRun({ a: ['x@y.fr'], objet: 'o', texte: 't' });
  assert.match(await tryRun({ a: ['x@y.fr'], objet: 'o', texte: 't' }), /Limit reached for “Perso”: 3 emails in 24 hours/);
});

test('the real nodemailer (without network): headers, blind copy, reply and attachments in the message', async () => {
  const { createTransport } = await import('nodemailer');
  const { db } = await import('../src/core/db.ts');
  db().prepare('DELETE FROM mail_sent').run();
  let mime = '';
  let envelope: { from: string; to: string[] } | undefined;
  setMailSender(async (_account, _password, message) => {
    const info = await createTransport({ streamTransport: true, buffer: true }).sendMail(message);
    mime = (info.message as Buffer).toString('utf8');
    envelope = info.envelope as typeof envelope;
    return { messageId: info.messageId ?? null };
  });
  const { sendMail } = await import('../src/core/mail.ts');
  await sendMail(
    {
      to: ['rh@entreprise.fr'],
      cc: ['copie@entreprise.fr'],
      bcc: ['cache@exemple.fr'],
      replyTo: 'reponse@exemple.fr',
      subject: 'Candidature développeur',
      text: 'Bonjour,\n\nCi-joint mon CV.',
      attachments: [{ fichier: 'docs/diplome.pdf' }, { nom: 'notes.md', contenu: '# Notes' }],
    },
    null,
  );
  setMailSender(async (account, password, message) => {
    if (failWith) throw failWith;
    outbox.push({ account, password, message });
    return { messageId: `<${outbox.length}@test>` };
  });
  assert.match(mime, /^From: Moi <moi@exemple\.fr>/m);
  assert.match(mime, /^To: rh@entreprise\.fr/m);
  assert.match(mime, /^Cc: copie@entreprise\.fr/m);
  assert.match(mime, /^Reply-To: reponse@exemple\.fr/m);
  // The blind copy receives the email (envelope). Its “Bcc” header stays here because the test transport keeps it on
  // purpose (keepBcc); the SMTP transport does not put it in the message sent.
  assert.deepEqual(envelope!.to.sort(), ['cache@exemple.fr', 'copie@entreprise.fr', 'rh@entreprise.fr']);
  assert.match(mime, /Content-Type: application\/pdf; name=diplome\.pdf[^]*Content-Disposition: attachment; filename=diplome\.pdf/);
  assert.match(mime, new RegExp(Buffer.from('%PDF-1.4 diplome').toString('base64')));
  assert.match(mime, /Content-Type: text\/markdown; charset=utf-8; name=notes\.md/);
});

test('an unknown file or account goes back to the agent before any approval request', async () => {
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'validation' }]);
  const before = listApprovals('en_attente').length;
  let result = '';
  await startRun('courrier', {
    trigger: 'manuel',
    task: 'Envoie',
    claudeCall: async (params) => {
      if (params.messages.length > 1) result = JSON.stringify(params.messages.at(-1)!.content);
      return mailing({ a: ['x@y.fr'], objet: 'o', texte: 't', compte: 'Pro', pieces_jointes: [{ fichier: 'CV.pdf' }] })(params);
    },
  }).done;
  assert.match(result, /Unknown mail account: Pro\. Accounts: Perso \(moi@exemple\.fr\)/);
  assert.equal(listApprovals('en_attente').length, before, 'no request created');
});

test('with your approval: nothing is sent before you approve, the attachment waits for your decision; in a simulation, nothing at all', async () => {
  const { db } = await import('../src/core/db.ts');
  db().prepare('DELETE FROM mail_sent').run();
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'validation' }]);
  const before = outbox.length;
  await startRun('courrier', { trigger: 'manuel', task: 'Envoie', dryRun: true, claudeCall: mailing({ a: ['x@y.fr'], objet: 'Essai', texte: 't' }) }).done;
  assert.equal(listApprovals('en_attente').length, 0, 'in a simulation: no request');
  const run = await startRun('courrier', {
    trigger: 'manuel',
    task: 'Envoie',
    files: cv,
    claudeCall: mailing({ a: ['x@y.fr'], objet: 'Bonjour', texte: 't', pieces_jointes: [{ fichier: 'CV.pdf' }] }),
  }).done;
  assert.equal(outbox.length, before, 'nothing was sent');
  const [approval] = listApprovals('en_attente');
  assert.equal(approval!.summary, 'Email from Perso (moi@exemple.fr) to x@y.fr: “Bonjour”, with CV.pdf');
  // The run is finished, but its attachment is kept as long as the request is waiting.
  const { filesOfRuns } = await import('../src/core/run-files.ts');
  assert.equal(filesOfRuns([run.id])[0]!.purged_at, null);
  await acceptApproval(approval!.id);
  assert.equal(outbox.length, before + 1);
  assert.equal(outbox.at(-1)!.message.subject, 'Bonjour');
  assert.equal(outbox.at(-1)!.message.attachments[0]!.content.toString(), '%PDF-1.4 faux pdf');
  assert.ok(filesOfRuns([run.id])[0]!.purged_at, 'deleted once decided');
});

test('scenario: “wait for my decisions” waits for your approval, then the next step knows your decision', async () => {
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'validation' }]);
  const s = createScenario({
    name: 'Envoi',
    goal: 'Envoyer et en rendre compte.',
    steps: [
      { id: 'e1', agent: 'courrier', task: 'Envoie', waitApprovals: true },
      { id: 'e2', agent: 'offres', task: 'Rends compte' },
    ],
    links: [{ from: 'e1', to: 'e2', when: 'termine' }],
    maxCost: null,
    enabled: false,
    schedule: null,
  });
  const seen: ClaudeParams[] = [];
  const claude = async (params: ClaudeParams) => {
    seen.push(params);
    if (firstText(params).startsWith('Envoie')) return mailing({ a: ['rh@entreprise.fr'], objet: 'Candidature', texte: 't' })(params);
    return reply('Compte rendu.');
  };
  const { scenarioRunId, done } = startScenario(s.id, { trigger: 'manuel', claudeCall: claude });
  await until(() => listApprovals('en_attente').length === 1);
  await tick();
  assert.equal(stepRuns(scenarioRunId).length, 1, 'the next step waits for your decision');
  const before = outbox.length;
  await acceptApproval(listApprovals('en_attente')[0]!.id);
  const run = await done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(outbox.length, before + 1);
  assert.match(firstText(seen.at(-1)!), /The user’s decisions on its actions:\n- Email from Perso \(moi@exemple\.fr\) to rh@entreprise\.fr: “Candidature”: approved/);

  // Rejected: the scenario continues, and the next step knows it. Stopped while waiting: it stops.
  const refused = startScenario(s.id, { trigger: 'manuel', claudeCall: claude });
  await until(() => listApprovals('en_attente').length === 1);
  rejectApproval(listApprovals('en_attente')[0]!.id);
  assert.equal((await refused.done).status, 'termine');
  assert.match(firstText(seen.at(-1)!), /“Candidature”: rejected/);

  const stopped = startScenario(s.id, { trigger: 'manuel', claudeCall: claude });
  await until(() => listApprovals('en_attente').length === 1);
  cancelScenarioRun(stopped.scenarioRunId);
  assert.equal((await stopped.done).status, 'annule');
  rejectApproval(listApprovals('en_attente')[0]!.id);

  // No decision in time: the step fails, the action stays in “Approvals”.
  setApprovalWait(60);
  const late = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  setApprovalWait(12 * 3600_000);
  assert.deepEqual([late.status, late.error], ['erreur', 'Step 1 (Mail): No decision in time: 1 action(s) still in “Approvals”.']);
  assert.equal(listApprovals('en_attente').length, 1);
});

test('at launch: the approval chosen replaces the agent’s; the form sets what can be sent', async () => {
  const { db } = await import('../src/core/db.ts');
  db().prepare('DELETE FROM mail_sent').run();
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'validation' }]);
  const before = outbox.length;
  const pending = listApprovals('en_attente').length;
  // “Send directly” for this launch: the agent is set to “with your approval”, the email is sent anyway.
  const direct = await startRun('courrier', {
    trigger: 'manuel',
    task: 'Envoie',
    accessOverrides: { mail_envoyer: 'ecriture' },
    claudeCall: mailing({ a: ['x@y.fr'], objet: 'Direct', texte: 't' }),
  }).done;
  assert.equal(direct.status, 'termine', direct.error ?? '');
  assert.deepEqual([outbox.length, listApprovals('en_attente').length], [before + 1, pending]);
  // The opposite: set to “directly”, “approve before sending” at launch asks for your approval.
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'ecriture' }]);
  await startRun('courrier', { trigger: 'manuel', task: 'Envoie', accessOverrides: { mail_envoyer: 'validation' }, claudeCall: mailing({ a: ['x@y.fr'], objet: 'Accord', texte: 't' }) }).done;
  assert.deepEqual([outbox.length, listApprovals('en_attente').length], [before + 1, pending + 1]);
  rejectApproval(listApprovals('en_attente').at(-1)!.id);
  // Never “read”: a level that is impossible for the tool is ignored.
  await startRun('courrier', { trigger: 'manuel', task: 'Envoie', accessOverrides: { mail_envoyer: 'lecture' }, claudeCall: mailing({ a: ['x@y.fr'], objet: 'Lecture', texte: 't' }) }).done;
  assert.equal(outbox.at(-1)!.message.subject, 'Lecture', 'the agent’s setting (directly) applies');

  // The form: recipients (all of them, and only them), account, subject, and in exact text mode the text. Any
  // difference goes back to the agent.
  const lock = { account: 'Perso', to: ['rh@entreprise.fr', 'direction@entreprise.fr'], cc: ['moi@exemple.fr'], subject: 'Candidature', text: 'Bonjour,\nCi-joint.' };
  const tryLocked = async (input: Record<string, unknown>) => {
    let result = '';
    await startRun('courrier', {
      trigger: 'manuel',
      task: 'Envoie',
      mailLock: lock,
      claudeCall: async (params) => {
        if (params.messages.length > 1) result = JSON.stringify(params.messages.at(-1)!.content);
        return mailing(input)(params);
      },
    }).done;
    return result;
  };
  const ok = { a: ['RH@entreprise.fr', 'direction@entreprise.fr'], cc: ['moi@exemple.fr'], objet: 'Candidature', texte: 'Bonjour,\nCi-joint.', compte: 'perso' };
  const recipients = /Outside the form: the recipients must be exactly those given\. To: rh@entreprise\.fr, direction@entreprise\.fr; Cc: moi@exemple\.fr\./;
  assert.match(await tryLocked({ ...ok, a: ['rh@entreprise.fr', 'espion@ailleurs.fr'] }), recipients);
  assert.match(await tryLocked({ ...ok, a: ['rh@entreprise.fr'] }), recipients, 'only one of the two');
  assert.match(await tryLocked({ ...ok, a: ['rh@entreprise.fr'], cci: ['direction@entreprise.fr'] }), recipients, 'moved to blind copy');
  assert.match(await tryLocked({ ...ok, cc: [] }), recipients, 'the copy forgotten');
  assert.match(await tryLocked({ ...ok, cci: ['espion@ailleurs.fr'] }), /no Bcc/);
  assert.match(await tryLocked({ ...ok, repondre_a: 'espion@ailleurs.fr' }), /no reply-to address/);
  assert.match(await tryLocked({ ...ok, compte: undefined }), /must be sent from the account “Perso”/);
  assert.match(await tryLocked({ ...ok, objet: 'Autre' }), /the subject must be exactly “Candidature”/);
  assert.match(
    await tryLocked({ ...ok, texte: 'Bonjour,\nVoici mon CV.' }),
    /the text must be exactly the one given, unchanged \(starting from .*Voici mon CV.*, expected .*Ci-joint/,
  );
  const count = outbox.length;
  // Spaces (including non-breaking ones) and line endings do not count.
  await tryLocked({ ...ok, texte: 'Bonjour, \r\nCi-joint.\u00a0' });
  assert.equal(outbox.length, count + 1);
  assert.deepEqual([outbox.at(-1)!.message.to, outbox.at(-1)!.message.cc], [['RH@entreprise.fr', 'direction@entreprise.fr'], ['moi@exemple.fr']]);
});

test('scenario: the approval chosen for a step replaces the agent’s', async () => {
  const { db } = await import('../src/core/db.ts');
  db().prepare('DELETE FROM mail_sent').run();
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'validation' }]);
  const s = createScenario({
    name: 'Direct',
    goal: 'Envoyer sans attendre.',
    steps: [{ id: 'e1', agent: 'courrier', task: 'Envoie', mailValidation: 'direct' }],
    links: [],
    maxCost: null,
    enabled: false,
    schedule: null,
  });
  assert.equal(s.steps[0]!.mailValidation, 'direct', 'kept when saving');
  const before = outbox.length;
  const pending = listApprovals('en_attente').length;
  const run = await startScenario(s.id, { trigger: 'manuel', claudeCall: mailing({ a: ['x@y.fr'], objet: 'Étape directe', texte: 't' }) }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.deepEqual([outbox.length, listApprovals('en_attente').length], [before + 1, pending]);
});
