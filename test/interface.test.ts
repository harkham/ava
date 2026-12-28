// The interface calculations that do not need a browser: the home page layout, the calendar, the chart.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { entriesByDay, dayKey, monthGrid } from '../web/src/calendar.ts';
import { bars, niceMax } from '../web/src/chart.ts';
import { currentRoute } from '../web/src/routes.ts';
import { defaultLayout, moveWidget, parseLayout, WIDGETS } from '../web/src/widgets.ts';

test('home: a saved layout is repaired, and a block is never lost', () => {
  assert.deepEqual(parseLayout(null), defaultLayout());
  assert.deepEqual(parseLayout('pas du json'), defaultLayout());
  assert.deepEqual(parseLayout('null'), defaultLayout());
  const repaired = parseLayout(JSON.stringify({ left: ['connexions', 'inconnu', 'connexions'], right: 'x', hidden: ['direct'] }));
  assert.equal(repaired.left[0], 'connexions');
  assert.deepEqual(repaired.hidden, ['direct']);
  const all = (l: typeof repaired) => [...l.left, ...l.right, ...l.hidden].sort();
  assert.deepEqual(all(repaired), Object.keys(WIDGETS).sort());

  const first = defaultLayout().left[0]!;
  assert.equal(moveWidget(defaultLayout(), first, 'haut').left[0], first, 'already at the top');
  assert.equal(moveWidget(defaultLayout(), first, 'bas').left[1], first);
  assert.equal(moveWidget(defaultLayout(), first, 'colonne').right.at(-1), first);
  const hidden = moveWidget(defaultLayout(), first, 'masquer');
  assert.deepEqual(hidden.hidden, [first]);
  assert.deepEqual(all(moveWidget(hidden, first, 'afficher')), Object.keys(WIDGETS).sort());
});

test('calendar: whole weeks, from Monday to Sunday, even when the clocks change', () => {
  for (const [year, month, weeks] of [[2027, 1, 4], [2026, 2, 6], [2026, 9, 5], [2026, 11, 5]] as const) {
    const grid = monthGrid(year, month);
    assert.equal(grid.length, weeks * 7);
    assert.equal(grid[0]!.getDay(), 1);
    assert.equal(new Set(grid.map(dayKey)).size, grid.length);
    assert.ok(grid.every((d) => d.getHours() === 0));
  }
});

test('calendar: one agent per day, its worst result, and what is planned kept separate', () => {
  const at = (hour: number) => new Date(2026, 11, 2, hour).toISOString();
  const run = (id: number, hour: number, status: 'termine' | 'erreur') => ({ id, agentId: 'veille', agentName: 'Veille', status, startedAt: at(hour) });
  const days = entriesByDay({
    past: [run(1, 8, 'termine'), run(2, 9, 'erreur'), run(3, 10, 'termine')],
    upcoming: [{ id: 'matin', name: 'Matin', at: [at(18), new Date(2026, 11, 3, 7).toISOString()] }],
    reminders: [{ id: 4, text: 'Call the dentist', at: at(19) }],
  });
  const [news, morning, reminder] = days.get('2026-12-02')!;
  assert.deepEqual([reminder!.name, reminder!.planned, reminder!.href], ['Call the dentist', true, '#/reminders/4']);
  assert.deepEqual([news!.status, news!.failed, news!.href, news!.runs.length], ['erreur', 1, '#/runs/2', 3]);
  assert.deepEqual([morning!.planned, morning!.href, morning!.at.length], [true, '#/agents/matin', 1]);
  assert.equal(days.get('2026-12-03')!.length, 1);
});

test('chart: one day per bar, then by weeks without losing anything; a round axis', () => {
  const days = Array.from({ length: 90 }, (_, i) => ({ day: new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10), cost: 1, runs: 2, errors: 0 }));
  assert.equal(bars(days.slice(0, 30)).length, 30);
  const weeks = bars(days);
  assert.equal(weeks.length, 13);
  assert.equal(weeks.reduce((sum, b) => sum + b.runs, 0), 180);
  assert.equal(weeks.at(-1)!.cost, 7);
  assert.deepEqual([0, 0.031, 1, 1.2, 7, 43].map((n) => +niceMax(n).toFixed(4)), [0, 0.05, 1, 2, 10, 50]);
});

test('addresses: the French ones, in old notifications and bookmarks, open the same pages', () => {
  const opened = (address: string) => currentRoute(address.split('/')).join('/');
  assert.equal(opened('validations'), 'approvals');
  assert.equal(opened('validations/12'), 'approvals/12');
  assert.equal(opened('reglages/donnees'), 'settings/data');
  assert.equal(opened('historique/erreurs'), 'history/errors');
  assert.equal(opened('carnet/fichiers'), 'notebook/files');
  assert.equal(opened('chat/rapport/12'), 'chat/report/12');
  assert.equal(opened('outils/google-erreur/Refus'), 'tools/google-error/Refus');
  assert.equal(opened('agents/news/reglages/travail'), 'agents/news/settings/work');
  // An agent keeps its id, even when it is the name of a page.
  assert.equal(opened('agents/carnet/outils'), 'agents/carnet/tools');
  assert.equal(opened('agents/outils'), 'agents/outils');
  // Today's addresses, and an unknown one, do not change.
  for (const address of ['approvals', 'settings/data', 'agents/carnet/memory', 'runs/42', 'chat', 'constructor/toString']) assert.equal(opened(address), address);
  assert.deepEqual(currentRoute([]), []);
});
