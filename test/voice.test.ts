// The text read aloud in a voice conversation (web/src/voice-text.ts): without Markdown, addresses or sources.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadLanguage } from '../web/src/language.ts';
import { isStopPhrase, sentences, toSpeech } from '../web/src/voice-text.ts';

await loadLanguage('fr');

test('Markdown becomes sentences to say; addresses, code and the list of sources are not read', () => {
  const reply = [
    '## Météo à Angers',
    '',
    'Il fera **8 °C** cet après-midi, avec un ciel *dégagé*. Détails sur [Météo-France](https://meteofrance.com/angers).',
    '',
    '- Matin : 3 °C',
    '- Soir : 5 °C',
    '',
    '```js',
    'console.log("pas lu")',
    '```',
    'Voir aussi https://exemple.fr/page pour plus.',
    '',
    'Sources :',
    '- [Météo-France](https://meteofrance.com/angers)',
  ].join('\n');
  assert.equal(
    toSpeech(reply),
    'Météo à Angers. Il fera 8 °C cet après-midi, avec un ciel dégagé. Détails sur Météo-France. Matin : 3 °C. Soir : 5 °C. Il y a un bloc de code, à lire dans le chat. Voir aussi pour plus.',
  );
});

test('splitting into short pieces, cut at punctuation then at spaces', () => {
  assert.deepEqual(sentences('Bonjour. Ça va ? Oui.'), ['Bonjour. Ça va ? Oui.']);
  const long = `${'mot '.repeat(30)}, ${'autre '.repeat(30)}.`;
  const parts = sentences(long, 100);
  assert.ok(parts.every((p) => p.length <= 100), JSON.stringify(parts));
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), long.replace(/\s+/g, ' ').trim());
  assert.deepEqual(sentences(''), []);
});

test('a closing phrase on its own ends the voice conversation; a longer sentence goes to Ava', () => {
  for (const said of ['Terminé.', 'terminer', 'C’est terminé !', 'Stop', 'Arrête', 'Merci, c’est tout.', 'c\'est tout', 'Au revoir Ava', 'Ava, stop', 'Stop Hive']) {
    assert.equal(isStopPhrase(said), true, said);
  }
  for (const said of ['termine ma liste de courses', 'Arrête le rappel de demain', 'stop ou encore', 'au revoir et merci pour tout', '']) {
    assert.equal(isStopPhrase(said), false, said);
  }
});

test('in English: other closing phrases, and the list of sources still left unsaid', async () => {
  await loadLanguage('en');
  for (const said of ['Stop.', 'That’s all', 'Goodbye Ava', 'Ava, stop']) assert.equal(isStopPhrase(said), true, said);
  for (const said of ['stop my reminder for tomorrow', 'terminé']) assert.equal(isStopPhrase(said), false, said);
  assert.equal(toSpeech('It is **8 °C**.\n\nSources:\n- [Weather](https://weather.example)'), 'It is 8 °C.');
});
