// An agent's schedule put into words, in Ava's language (web/src/cron-text.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeCron } from '../web/src/cron-text.ts';
import { loadLanguage } from '../web/src/language.ts';

await loadLanguage('fr');

test('common schedules in French, the others as is', () => {
  assert.equal(describeCron('0 8 * * *'), 'Tous les jours à 8 h');
  assert.equal(describeCron('30 9 * * *'), 'Tous les jours à 9 h 30');
  assert.equal(describeCron('0 8 * * 1-5'), 'En semaine à 8 h');
  assert.equal(describeCron('0 8 * * 1,4'), 'Le lundi et le jeudi à 8 h');
  assert.equal(describeCron('0 9 * * 1,3,5'), 'Le lundi, le mercredi et le vendredi à 9 h');
  assert.equal(describeCron('0 20 * * 0'), 'Le dimanche à 20 h');
  assert.equal(describeCron('0 10 * * 6-7'), 'Du samedi au dimanche à 10 h');
  assert.equal(describeCron('*/30 6-23 * * *'), 'Toutes les 30 minutes, de 6 h à 23 h');
  assert.equal(describeCron('*/15 * * * *'), 'Toutes les 15 minutes');
  assert.equal(describeCron('0 * * * *'), 'Toutes les heures');
  assert.equal(describeCron('0 9 1 * *'), 'Le 1er du mois à 9 h');
  assert.equal(describeCron('0 9 15 * *'), 'Le 15 du mois à 9 h');
  assert.equal(describeCron('0 9 * 1 *'), '0 9 * 1 *');
  assert.equal(describeCron('5 4 */2 * *'), '5 4 */2 * *');
  assert.equal(describeCron('pas un cron'), 'pas un cron');
});

test('the same in English: the days, the time and the word order', async () => {
  await loadLanguage('en');
  assert.equal(describeCron('0 8 * * *'), 'Every day at 8:00');
  assert.equal(describeCron('5 9 * * 1-5'), 'On weekdays at 9:05');
  assert.equal(describeCron('0 9 * * 1,3,5'), 'Every Monday, Wednesday and Friday at 9:00');
  assert.equal(describeCron('0 10 * * 6-7'), 'Saturday to Sunday at 10:00');
  assert.equal(describeCron('*/30 6-23 * * *'), 'Every 30 minutes, from 6:00 to 23:00');
  assert.equal(describeCron('0 9 1 * *'), 'On the first of the month at 9:00');
  assert.equal(describeCron('0 9 * 1 *'), '0 9 * 1 *');
});
