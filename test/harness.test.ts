// Tests the platform and the harness of the “carnet” agent with a fake Claude: no API call, nothing billed. Claude's
// responses are written by hand, round by round.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

// Throwaway test database: to be set before loading the platform.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-test-'));

const { loadAgents } = await import('../src/core/registry.ts');
const { startRun, acceptApproval } = await import('../src/core/runner.ts');
const { listEvents } = await import('../src/core/journal.ts');
const { adoptNote, createNote, getNote, listNotes, notesFor, updateNote } = await import('../src/core/notes.ts');
const { listApprovals } = await import('../src/core/approvals.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');

type Block = Record<string, unknown>;
function reply(stop_reason: BetaMessage['stop_reason'], content: Block[]): BetaMessage {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason,
    stop_details: null,
    usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  } as unknown as BetaMessage;
}

/** A fake Claude that returns the planned responses in order and keeps the requests received. */
function fakeClaude(script: BetaMessage[]) {
  const requests: ClaudeParams[] = [];
  return {
    requests,
    call: async (params: ClaudeParams) => {
      requests.push(structuredClone(params));
      const next = script.shift();
      if (!next) throw new Error('Le faux Claude n’a plus de réponse prévue');
      return next;
    },
  };
}

before(async () => {
  await loadAgents();
});

test('the notebook is in the prompt, the tools run, a deletion set to “with your approval” waits for your approval', async () => {
  // By default, a tool runs; “with your approval” is chosen tool by tool (the agent's Tools tab).
  setAgentToolSettings('carnet', [{ key: 'harnais:carnet_supprimer', access: 'validation' }]);
  const existing = createNote({ scope: 'global', title: 'Ville', content: 'J’habite à Nantes.', author: 'moi', pinned: true });
  const unpinned = createNote({ scope: 'global', title: 'Recettes', content: 'Gratin dauphinois : pas de fromage.', author: 'moi' });
  const fake = fakeClaude([
    reply('tool_use', [
      { type: 'thinking', thinking: 'Je note la préférence.', signature: 'x' },
      { type: 'tool_use', id: 'tu_1', name: 'carnet_ecrire', input: { titre: 'Café', contenu: 'Préfère le café sans sucre.', portee: 'global' } },
      { type: 'tool_use', id: 'tu_2', name: 'carnet_supprimer', input: { id: existing.id, raison: 'test' } },
    ]),
    reply('end_turn', [{ type: 'text', text: 'C’est noté. Une suppression attend ta validation.' }]),
  ]);

  const { runId, done } = startRun('carnet', { trigger: 'test', task: 'Retiens que je bois mon café sans sucre.', claudeCall: fake.call });
  const run = await done;

  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(run.result, 'C’est noté. Une suppression attend ta validation.');
  assert.equal(run.input_tokens, 2000);

  // Request 1: the notebook is in the system prompt (the pinned note in full, the other by its title), the 5 tools are
  // declared, the system prompt and the history are cached.
  const first = fake.requests[0]!;
  const system = first.system as Array<{ type: 'text'; text: string; cache_control?: unknown }>;
  assert.match(system[0]!.text, /J’habite à Nantes/);
  assert.match(system[0]!.text, new RegExp(`#${unpinned.id} “Recettes”`));
  assert.doesNotMatch(system[0]!.text, /Gratin/);
  assert.deepEqual(system.at(-1)!.cache_control, { type: 'ephemeral' });
  assert.deepEqual(first.cache_control, { type: 'ephemeral' });
  // The 5 tools of the harness, plus tache_non_faite, given to every run outside the chat.
  assert.equal(first.tools?.length, 6);
  // Request 2: Claude's response (thinking included) then the two tool_result in a single message.
  const second = fake.requests[1]!;
  assert.equal(second.messages.length, 3);
  const results = second.messages[2]!.content as Array<{ type: string; content: string }>;
  assert.equal(results.length, 2);
  assert.match(results[0]!.content, /Note #\d+ created/);
  assert.match(results[1]!.content, /Request #\d+ recorded/);

  // Effects: a new note written by the agent, not pinned; the old one still there as long as the request is not
  // accepted.
  assert.ok(listNotes().some((n) => n.title === 'Café' && n.author === 'carnet' && !n.pinned));
  assert.ok(getNote(existing.id));
  const [approval] = listApprovals('en_attente');
  assert.equal(approval?.tool, 'carnet_supprimer');
  assert.equal(approval?.summary, `Delete note #${existing.id} “Ville”: test`);

  await acceptApproval(approval!.id);
  assert.equal(getNote(existing.id), undefined);

  const types = listEvents(runId).map((e) => e.type);
  assert.deepEqual(types, [
    'debut',
    'requete_claude',
    'reponse_claude',
    'appel_outil',
    'resultat_outil',
    'appel_outil',
    'validation',
    'resultat_outil',
    'requete_claude',
    'reponse_claude',
    'fin',
    'validation',
  ]);
  setAgentToolSettings('carnet', []);
});

test('by default, a tool runs without asking anything: enabling it means allowing it', async () => {
  const note = createNote({ scope: 'global', title: 'Obsolète', content: 'x', author: 'moi' });
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 'tu_1', name: 'carnet_supprimer', input: { id: note.id, raison: 'test' } }]),
    reply('end_turn', [{ type: 'text', text: 'Supprimée.' }]),
  ]);
  const run = await startRun('carnet', { trigger: 'test', task: 'Range', claudeCall: fake.call }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(getNote(note.id), undefined);
  assert.ok(!listApprovals('en_attente').some((a) => a.tool === 'carnet_supprimer'));
});

test('an agent that could not do its task reports it: the run ends in error, with its reason and its report', async () => {
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 'tu_1', name: 'tache_non_faite', input: { raison: 'Les recherches web ont toutes été refusées.' } }]),
    reply('end_turn', [{ type: 'text', text: 'Je n’ai rien pu chercher aujourd’hui : relance plus tard.' }]),
  ]);
  const { runId, done } = startRun('carnet', { trigger: 'planifie', task: 'Fais ma veille', claudeCall: fake.call });
  const run = await done;
  assert.equal(run.status, 'erreur');
  assert.equal(run.error, 'Task not done: Les recherches web ont toutes été refusées.');
  assert.equal(run.result, 'Je n’ai rien pu chercher aujourd’hui : relance plus tard.');
  const events = listEvents(runId);
  assert.equal(events.at(-1)!.type, 'erreur');
  assert.ok(!events.some((e) => e.type === 'fin'));
});

test('adopting a note written by an agent: it becomes yours, pinned, and goes in full into its prompt', () => {
  const note = createNote({ scope: 'agents', agents: ['carnet'], title: 'Ton à adopter', content: 'Tutoie l’utilisateur.', author: 'carnet' });
  assert.equal(note.pinned, false);
  assert.ok(!notesFor('carnet').forPrompt().includes('Tutoie l’utilisateur.'), 'not pinned: only its title');
  const adopted = adoptNote(note.id);
  assert.equal(adopted.author, 'moi');
  assert.equal(adopted.pinned, true);
  assert.deepEqual(adopted.agents, ['carnet'], 'it keeps its readers');
  assert.ok(notesFor('carnet').forPrompt().includes('Tutoie l’utilisateur.'));
});

test('in a simulation, nothing is written', async () => {
  const before = listNotes().length;
  const fake = fakeClaude([
    reply('tool_use', [{ type: 'tool_use', id: 'tu_1', name: 'carnet_ecrire', input: { titre: 'X', contenu: 'Y', portee: 'agent' } }]),
    reply('end_turn', [{ type: 'text', text: 'Fini.' }]),
  ]);
  const { done } = startRun('carnet', { trigger: 'test', task: 'Note X', dryRun: true, claudeCall: fake.call });
  const run = await done;
  assert.equal(run.status, 'termine');
  assert.equal(listNotes().length, before);
  const results = fake.requests[1]!.messages[2]!.content as Array<{ content: string }>;
  assert.match(results[0]!.content, /\[simulation\]/);
});

test('a tool error is sent back to Claude, and so is an invalid parameter', async () => {
  const fake = fakeClaude([
    reply('tool_use', [
      { type: 'tool_use', id: 'tu_1', name: 'carnet_lire', input: { id: 999999 } },
      { type: 'tool_use', id: 'tu_2', name: 'carnet_lire', input: { id: 'pas un nombre' } },
      { type: 'tool_use', id: 'tu_3', name: 'outil_inexistant', input: {} },
    ]),
    reply('end_turn', [{ type: 'text', text: 'Rien trouvé.' }]),
  ]);
  const { done } = startRun('carnet', { trigger: 'test', task: 'Lis la note 999999', claudeCall: fake.call });
  assert.equal((await done).status, 'termine');
  const results = fake.requests[1]!.messages[2]!.content as Array<{ content: string; is_error?: boolean }>;
  assert.deepEqual(
    results.map((r) => r.is_error),
    [true, true, true],
  );
  assert.match(results[0]!.content, /not found/);
  assert.match(results[1]!.content, /Invalid parameters/);
});

test('an API error ends the run in error with the message', async () => {
  const { done } = startRun('carnet', {
    trigger: 'test',
    task: 'Bonjour',
    claudeCall: async () => {
      throw new Error('boum');
    },
  });
  const run = await done;
  assert.equal(run.status, 'erreur');
  assert.equal(run.error, 'boum');
});

test('the notebook in the prompt: pinned notes in full, the others by their title, and so is a note that is too long', () => {
  const agent = 'test-epingles';
  const rule = createNote({ scope: 'agents', agents: [agent], title: 'Règle', content: 'Toujours en euros.', author: 'moi', pinned: true });
  const learned = notesFor(agent).create({ title: 'Appris', content: 'Le relevé arrive le 3.', scope: 'agent' });
  const huge = createNote({ scope: 'agents', agents: [agent], title: 'Énorme', content: 'x'.repeat(25_000), author: 'moi', pinned: true });

  const prompt = notesFor(agent).forPrompt();
  assert.match(prompt, /<note id="\d+" titre="Règle"[^>]*>\nToujours en euros\.\n<\/note>/);
  assert.match(prompt, new RegExp(`#${learned.id} “Appris” \\(read by you only, by the agent ${agent}`));
  assert.doesNotMatch(prompt, /Le relevé arrive/);
  // Pinned but over the budget: it moves to the titles instead of disappearing.
  assert.match(prompt, new RegExp(`#${huge.id} “Énorme” .*pinned but too long`));
  assert.doesNotMatch(prompt, /xxxxxxxxxx/);

  // Pinning from the interface: the note goes in full into the next prompt.
  updateNote(learned.id, { pinned: true });
  assert.match(notesFor(agent).forPrompt(), /Le relevé arrive le 3\./);
  assert.equal(getNote(rule.id)?.pinned, true);
});

test('a note read by certain agents only: the others do not see it', () => {
  const bank = createNote({
    scope: 'agents',
    agents: ['depenses', 'impots'],
    title: 'Banque',
    content: 'Compte courant chez Boursorama.',
    author: 'moi',
    pinned: true,
  });
  assert.deepEqual(bank.agents, ['depenses', 'impots']);

  assert.match(notesFor('depenses').forPrompt(), /lue-par="you and impots"[^>]*>\nCompte courant chez Boursorama/);
  assert.match(notesFor('impots').forPrompt(), /Boursorama/);
  // The mail agent does not receive it, does not find it when searching and cannot read it by its id.
  const mails = notesFor('mails');
  assert.doesNotMatch(mails.forPrompt(), /Banque|Boursorama/);
  assert.equal(mails.search('Boursorama').length, 0);
  assert.equal(mails.get(bank.id), undefined);
  assert.throws(() => mails.remove(bank.id), /not found/);

  // A note written by an agent for itself only.
  const own = notesFor('mails').create({ title: 'Newsletter', content: 'À ignorer.', scope: 'agent' });
  assert.deepEqual([own.scope, own.agents], ['agents', ['mails']]);

  // Giving a note back to all agents empties the list; an empty list for “certain agents” is rejected.
  assert.deepEqual(updateNote(bank.id, { scope: 'global' }).agents, []);
  assert.match(notesFor('mails').forPrompt(), /Boursorama/);
  assert.throws(() => updateNote(bank.id, { scope: 'agents', agents: [] }), /at least one agent/);
  assert.equal(getNote(bank.id)?.scope, 'global');
});
