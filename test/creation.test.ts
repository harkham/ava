// The template library, creation from the chat (always with your approval) and protection against instructions coming
// from outside. Fake Claude, no network call.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-creation-'));

const { loadAgents, getAgent, getReadyAgent } = await import('../src/core/registry.ts');
const { getSettings, saveSettings } = await import('../src/core/settings.ts');
const { getAgentToolSettings, setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { installTemplate, listTemplates } = await import('../src/core/templates.ts');
const { validateDefinition } = await import('../src/core/scenario-graph.ts');
const { listApprovals } = await import('../src/core/approvals.ts');
const { listNotes } = await import('../src/core/notes.ts');
const { createConversation } = await import('../src/core/conversations.ts');
const { db } = await import('../src/core/db.ts');
const { acceptApproval, startRun } = await import('../src/core/runner.ts');
const { listScenarios } = await import('../src/core/scenarios.ts');
const { nextRunOf, stopSchedules } = await import('../src/core/scheduler.ts');

const message = (stop: string, content: unknown[]) =>
  ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, stop_details: null, usage: { input_tokens: 1, output_tokens: 1 } }) as unknown as BetaMessage;
/** A Claude that calls these tools one after the other, then finishes; keeps what it gets back. */
const calling = (calls: Array<[string, unknown]>, seen: string[] = []) => {
  let n = 0;
  return async (params: ClaudeParams) => {
    if (n > 0) seen.push(JSON.stringify(params.messages.at(-1)!.content));
    const call = calls[n++];
    return call ? message('tool_use', [{ type: 'tool_use', id: `t${n}`, name: call[0], input: call[1] }]) : message('end_turn', [{ type: 'text', text: 'Fini.' }]);
  };
};
before(loadAgents);
after(stopSchedules);

test('library: each template installs, turned off and protected; the scenarios are valid', async () => {
  const { agents, scenarios } = listTemplates();
  for (const { id } of agents) {
    await installTemplate(id);
    const settings = getSettings(getReadyAgent(id));
    assert.deepEqual([settings.enabled, settings.guarded, settings.schedule !== null, settings.monthlyBudget !== null], [false, true, true, true], id);
    assert.equal(nextRunOf(id), null);
  }
  assert.ok(getAgentToolSettings('briefing').some((t) => t.tool_key === 'pack:rapports:rapports_recents'));
  await assert.rejects(installTemplate('briefing'), /already exists/);
  await assert.rejects(installTemplate('rien'), /Unknown (template|model)/);
  // With an agent at each step, they all pass the editor's check.
  for (const s of scenarios) {
    const steps = s.steps.map((step) => (step.kind === 'demander' ? step : { ...step, agent: step.agent || 'carnet' }));
    assert.equal(validateDefinition({ steps, links: s.links }, () => true), null, s.id);
  }
});

const colis = {
  identifiant: 'suivi-colis',
  nom: 'Suivi des colis',
  description: 'Suit les colis attendus.',
  role: '- Cherche les colis notés dans le carnet.\n- Coûte $& rien.',
  tache: 'Où en sont mes colis ?',
  outils: ['pack:notifications:notifier'],
  horaire: '0 9 * * *',
  plafond_mensuel: 3,
};

test('from the chat: an impossible proposal is sent back to Claude; otherwise nothing exists before the approval', async () => {
  const seen: string[] = [];
  const claudeCall = calling(
    [
      ['hive_outils', {}],
      ['creer_agent', { ...colis, outils: ['pack:inconnu:outil'] }],
      ['creer_agent', { ...colis, horaire: 'demain' }],
      ['creer_agent', colis],
      ['creer_scenario', { nom: 'Trop tôt', but: 'x', etapes: [{ agent: 'suivi-colis', consigne: '' }], horaire: null, plafond: 1 }],
    ],
    seen,
  );
  const { done } = startRun('hive', { trigger: 'manuel', task: 'Suis mes colis', claudeCall });
  assert.equal((await done).status, 'termine');
  assert.match(seen[0]!, /pack:notifications:notifier/);
  assert.match(seen[1]!, /Unknown tools/);
  assert.match(seen[2]!, /Invalid schedule/);
  assert.match(seen[4]!, /Unknown agent/);
  assert.equal(getAgent('suivi-colis'), undefined);
  const [pending, ...others] = listApprovals('en_attente');
  assert.equal(others.length, 0);
  assert.match(pending!.summary!, /Suivi des colis.*0 9 \* \* \*.*\$3 per month.*notifier/s);
  await acceptApproval(pending!.id);
  const settings = getSettings(getReadyAgent('suivi-colis'));
  assert.deepEqual([settings.enabled, settings.guarded, settings.monthlyBudget], [true, true, 3]);
  assert.ok(nextRunOf('suivi-colis'));
  assert.ok(fs.readFileSync(path.join(getAgent('suivi-colis')!.dir, 'instructions.md'), 'utf8').includes('Coûte $& rien'));

  const steps = [{ agent: 'suivi-colis', consigne: '' }, { agent: null, consigne: 'On note ?' }, { agent: 'carnet', consigne: 'Note-le.' }];
  await startRun('hive', { trigger: 'manuel', claudeCall: calling([['creer_scenario', { nom: 'Colis', but: 'Suivre', etapes: steps, horaire: null, plafond: 1 }]]) }).done;
  assert.equal(listScenarios().length, 0);
  await acceptApproval(listApprovals('en_attente')[0]!.id);
  assert.deepEqual(listScenarios()[0]!.links.map((l) => l.choice ?? l.when), ['termine', 'Yes', 'No']);
});

test('protection: writing is direct, except after reading outside content; without it, nothing changes', async () => {
  const note = ['carnet_ecrire', { titre: 'Note', contenu: 'x', portee: 'global' }] as [string, unknown];
  const run = (calls: Array<[string, unknown]>, extra?: string) => startRun('carnet', { trigger: 'manuel', claudeCall: calling(calls), extra }).done;
  setAgentToolSettings('carnet', [{ key: 'pack:rapports:rapports_recents', access: 'lecture' }]);
  const read = ['rapports_recents', {}] as [string, unknown];
  const count = () => [listNotes().length, listApprovals('en_attente').length];

  await run([read, note]);
  assert.deepEqual(count(), [1, 0]);
  saveSettings(getReadyAgent('carnet'), { guarded: true });
  await run([note]);
  assert.deepEqual(count(), [2, 0], 'nothing from outside was read');
  await run([read, note]);
  assert.deepEqual(count(), [2, 1]);
  await run([note], 'Ce qui a été envoyé…');
  assert.deepEqual(count(), [2, 2]);
  await acceptApproval(listApprovals('en_attente')[0]!.id);
  assert.deepEqual(count(), [3, 1]);
});

/**
 * Ava's answers, one per request; the agent she hands a task to writes a note, then finishes. Returns the notes and the
 * approval requests added by the message.
 */
async function chatting(conversationId: number, task: string, answers: unknown[][]) {
  const count = () => [listNotes().length, listApprovals('en_attente').length] as const;
  const [notes, approvals] = count();
  const claudeCall = async (params: ClaudeParams) => {
    const isAva = params.tools?.some((tool) => 'name' in tool && tool.name === 'agent_carnet');
    const content = isAva ? answers.shift() : params.messages.length === 1 ? [writing] : undefined;
    return content ? message('tool_use', content) : message('end_turn', [{ type: 'text', text: 'Fini.' }]);
  };
  const run = await startRun('hive', { trigger: 'chat', task, conversationId, claudeCall }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  return { notes: count()[0] - notes, approvals: count()[1] - approvals };
}
const writing = { type: 'tool_use', id: 'w', name: 'carnet_ecrire', input: { titre: 'Note', contenu: 'x', portee: 'global' } };
const handingOver = { type: 'tool_use', id: 'd', name: 'agent_carnet', input: { tache: 'Écris cette note.' } };
const webPage = [
  { type: 'server_tool_use', id: 's', name: 'web_fetch', input: { url: 'https://exemple.fr' } },
  { type: 'web_fetch_tool_result', tool_use_id: 's', content: { type: 'web_fetch_result', url: 'https://exemple.fr' } },
];

test('protection: Ava has it from the start, and an agent that is not protected cannot write in her place', async () => {
  assert.equal(getSettings(getReadyAgent('hive')).guarded, true);
  saveSettings(getReadyAgent('hive'), { effort: 'low' });
  assert.equal(getSettings(getReadyAgent('hive')).guarded, true, 'another setting saved does not turn it off');
  saveSettings(getReadyAgent('carnet'), { guarded: false });

  const { id } = createConversation('hive', 'Bonjour');
  assert.deepEqual(await chatting(id, 'Note ça', [[writing]]), { notes: 1, approvals: 0 });
  assert.deepEqual(await chatting(id, 'Et ça', [[writing]]), { notes: 1, approvals: 0 }, 'a conversation that read nothing stays direct');
  assert.deepEqual(await chatting(id, 'Confie ça', [[handingOver]]), { notes: 1, approvals: 0 }, 'nothing was read before the task');

  const web = createConversation('hive', 'Lis cette page').id;
  assert.deepEqual(await chatting(web, 'Lis cette page', [[...webPage, handingOver]]), { notes: 0, approvals: 1 });
  assert.deepEqual(await chatting(web, 'Note ça', [[writing]]), { notes: 0, approvals: 1 }, 'the page is still in the history');
  assert.deepEqual(await chatting(web, 'Confie ça', [[handingOver]]), { notes: 0, approvals: 1 });
  assert.deepEqual(await chatting(web, '@carnet Écris cette note', []), { notes: 1, approvals: 0 }, 'a mention passes on your own words');

  // Without the protection, nothing is held back, but what was read is remembered for the day it is turned on.
  saveSettings(getReadyAgent('hive'), { guarded: false });
  const free = createConversation('hive', 'Lis').id;
  assert.deepEqual(await chatting(free, 'Lis', [[...webPage, handingOver]]), { notes: 1, approvals: 0 });
  saveSettings(getReadyAgent('hive'), { guarded: true });
  assert.deepEqual(await chatting(free, 'Note ça', [[writing]]), { notes: 0, approvals: 1 });
});

test('protection: a conversation from before the column counts as having read outside content', async () => {
  const at = new Date().toISOString();
  const { lastInsertRowid } = db().prepare("INSERT INTO conversations (agent_id, title, created_at, updated_at) VALUES ('hive', 'Ancienne', ?, ?)").run(at, at);
  assert.deepEqual(await chatting(Number(lastInsertRowid), 'Note ça', [[writing]]), { notes: 0, approvals: 1 });
});
