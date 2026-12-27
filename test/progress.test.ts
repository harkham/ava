// The log in “Progress” mode (web/src/progress.ts): what is shown, what is folded, and the summary.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { progressItems, wordsOf, summarizeDetails, type LogEvent } from '../web/src/progress.ts';

let id = 0;
const ev = (type: string, title = '', data: unknown = null): LogEvent => ({ id: ++id, type, title, data });
const form = (events: LogEvent[]) => progressItems(events).map((e) => (e.type === 'details' ? `détails ×${e.events.length}` : e.event.title || e.event.type));

test('an agent: the text of its replies stays, a reply without text goes into the detail', () => {
  const events = [
    ev('debut', 'Début'),
    ev('requete_claude', 'Requête'),
    ev('reponse_claude', 'Réponse', { content: [{ type: 'text', text: 'Je regarde le carnet.' }, { type: 'tool_use', name: 'carnet_lire' }] }),
    ev('appel_outil', 'carnet_lire', { id: 'a', input: {} }),
    ev('resultat_outil', 'carnet_lire', { id: 'a', result: '…', isError: false }),
    ev('requete_claude', 'Requête'),
    ev('reponse_claude', 'Réponse', { content: [{ type: 'tool_use', name: 'carnet_lire' }] }),
    ev('validation', 'Envoyer le mail'),
  ];
  assert.deepEqual(form(events), ['Début', 'détails ×1', 'Réponse', 'détails ×4', 'Envoyer le mail']);
  assert.equal(wordsOf(events[2]!), 'Je regarde le carnet.');
});

test('the summary counts the tools by name, and the errors', () => {
  assert.equal(
    summarizeDetails([
      ev('requete_claude', 'Requête'),
      ev('appel_outil', 'web_search', { id: 'w1', name: 'web_search' }),
      ev('resultat_outil', 'web_search (erreur)', { id: 'w1', isError: true }),
      ev('appel_outil', 'carnet_lire', { id: 'c1', input: {} }),
      ev('resultat_outil', 'carnet_lire', { id: 'c1', isError: false }),
      ev('appel_outil', 'carnet_lire', { id: 'c2', input: {} }),
    ]),
    'web_search, carnet_lire (2 times), 1 failed',
  );
  assert.equal(summarizeDetails([ev('requete_claude', 'Requête'), ev('reponse_claude', 'Réponse', { content: [] })]), '1 request to the model');
});
