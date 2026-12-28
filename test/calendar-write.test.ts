// Adding and changing events in Google Calendar: with a fake Google that keeps its events, always with your approval.
// No network call outside this machine.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, beforeEach, test } from 'node:test';
import type { BetaMessage, ClaudeParams, ToolContext } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-calendar-'));
process.env.FUSEAU = 'Europe/Paris';

type Event = Record<string, any>;
/** The fake Google: its events by calendar, what was written, and the failure of the next writing. */
const store: Record<string, Record<string, Event>> = {};
const written: Array<{ method: string; url: URL; body: Event }> = [];
let failure: 'none' | 'cut before' | 'cut after' | 'refused' = 'none';
const calendars = [
  { id: 'camille@example.com', summary: 'Camille', primary: true, accessRole: 'owner' },
  { id: 'family@group.calendar.google.com', summary: 'Family', selected: true, accessRole: 'writer' },
  { id: 'holidays', summary: 'Holidays', selected: true, accessRole: 'reader' },
];
/** Google keeps what is not sent, and forgets what is null. */
const merge = (event: Event, patch: Event): Event => {
  const next = { ...event };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else next[key] = value && typeof value === 'object' && !Array.isArray(value) ? merge(next[key] ?? {}, value) : value;
  }
  return next;
};
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
  if (url.host === 'oauth2.googleapis.com') return json({ access_token: 'access', expires_in: 3600 });
  assert.equal(url.host, 'www.googleapis.com', `unexpected request to ${url}`);
  if (url.pathname.endsWith('/calendarList')) return json({ items: calendars });
  const [, calendarId, eventId] = /\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(url.pathname)!.map((part) => part && decodeURIComponent(part));
  const events = (store[calendarId!] ??= {});
  const method = init?.method ?? 'GET';
  if (method === 'GET') {
    if (!eventId) return json({ items: Object.values(events) });
    return events[eventId] ? json(events[eventId]) : json({ error: { message: 'Not Found', errors: [{ reason: 'notFound' }] } }, 404);
  }
  assert.ok(['POST', 'PATCH'].includes(method), `Ava never uses ${method}`);
  const body = JSON.parse(String(init!.body)) as Event;
  if (failure === 'cut before') throw new TypeError('fetch failed');
  if (failure === 'refused') return json({ error: { message: 'Request had insufficient authentication scopes.', errors: [{ reason: 'insufficientPermissions' }] } }, 403);
  written.push({ method, url, body });
  const id = eventId ?? body.id;
  events[id] = eventId ? merge(events[id]!, body) : { ...body, htmlLink: `https://calendar.example/${id}`, organizer: { email: calendarId, self: true } };
  if (failure === 'cut after') throw new TypeError('fetch failed');
  return json(events[id]);
}) as typeof fetch;

const { getApproval, listApprovals } = await import('../src/core/approvals.ts');
const { connectGoogleMailAccount } = await import('../src/core/mail.ts');
const { rightsOf } = await import('../src/core/google-accounts.ts');
const { createAgent, loadAgents } = await import('../src/core/registry.ts');
const { acceptApproval, rejectApproval, startRun } = await import('../src/core/runner.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');
const { accessChoices } = await import('../src/core/tools.ts');
const { setSecret } = await import('../src/core/vault.ts');
const { calendarCreate, calendarRead, calendarUpdate } = await import('../src/tools/calendar.ts');

const ctx = {} as ToolContext;
const message = (stop: string, content: unknown[]) =>
  ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content, stop_reason: stop, stop_details: null, usage: { input_tokens: 1, output_tokens: 1 } }) as unknown as BetaMessage;
/** An agent calls this tool: what it gets back, and the request that waits for you. */
async function ask(name: string, input: unknown) {
  let result = '';
  const claudeCall = async (params: ClaudeParams) => {
    if (params.messages.length === 1) return message('tool_use', [{ type: 'tool_use', id: 't1', name, input }]);
    result = String((params.messages.at(-1)!.content as Array<{ content: string }>)[0]!.content);
    return message('end_turn', [{ type: 'text', text: 'Asked.' }]);
  };
  const run = await startRun('assistant', { trigger: 'manuel', claudeCall }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  return { result, approval: listApprovals('en_attente').find((a) => a.run_id === run.id) };
}
const read = async (day = '2026-12-28') => ((await calendarRead.run(calendarRead.input.parse({ du: day, au: day }), ctx)) as { evenements: Array<Record<string, any>> }).evenements;
const idOf = async (title: string) => (await read()).find((e) => e.titre === title)?.id as string | undefined;
const connect = (rights: Array<'calendar' | 'events'>) => connectGoogleMailAccount('camille@example.com', 'token', rightsOf(rights));

before(async () => {
  await loadAgents();
  setSecret('google.client_id', 'id');
  setSecret('google.client_secret', 'secret');
  await createAgent({ id: 'assistant', name: 'Assistant', description: 'Helps.', harness: 'modele', instructions: 'x' });
  // Whatever level is asked for, these two wait for you.
  setAgentToolSettings('assistant', ['agenda_lire', 'calendar_create', 'calendar_update'].map((name) => ({ key: `pack:agenda:${name}`, access: 'ecriture' as const })));
});
beforeEach(() => {
  for (const a of listApprovals('en_attente')) rejectApproval(a.id);
  connect(['calendar', 'events']);
  failure = 'none';
  written.length = 0;
  const mine = { organizer: { email: 'camille@example.com', self: true } };
  store['camille@example.com'] = {
    dentist: { id: 'dentist', summary: 'Dentist', location: '1 rue des Exemples', start: { dateTime: '2026-12-28T14:00:00Z' }, end: { dateTime: '2026-12-28T15:30:00Z' }, ...mine },
    trip: { id: 'trip', summary: 'Trip', start: { date: '2026-12-28' }, end: { date: '2026-12-31' }, ...mine },
    course_20261228T080000Z: { id: 'course_20261228T080000Z', recurringEventId: 'course', summary: 'Course', start: { dateTime: '2026-12-28T08:00:00Z' }, end: { dateTime: '2026-12-28T09:00:00Z' }, attendees: [{ email: 'camille@example.com', self: true }, { email: 'sam@example.org' }], ...mine },
    invited: { id: 'invited', summary: 'Team meeting', start: { dateTime: '2026-12-28T10:00:00Z' }, end: { dateTime: '2026-12-28T11:00:00Z' }, organizer: { email: 'zoe@example.org' } },
  };
  store['family@group.calendar.google.com'] = {};
  store.holidays = { day: { id: 'day', summary: 'Public holiday', start: { date: '2026-12-28' }, end: { date: '2026-12-29' }, organizer: { self: true } } };
});

test('only an event of yours has an id, and only if you allowed the changes', async () => {
  assert.deepEqual((await read()).filter((e) => e.id).map((e) => e.titre).sort(), ['Course', 'Dentist', 'Trip']);
  connect(['calendar']);
  assert.ok((await read()).every((e) => e.id === undefined));
  await assert.rejects(async () => calendarCreate.preview!({ title: 'x', start: '2026-12-28' }, ctx), /No calendar that Ava may change/);
  assert.deepEqual(rightsOf(['events']), { send: false, read: false, calendar: false, events: false }, 'never without reading');
  for (const tool of [calendarCreate, calendarUpdate]) assert.deepEqual(accessChoices(tool), ['validation']);
});

test('a new event: shown first, then added to the main calendar, in your time zone', async () => {
  const { approval } = await ask('calendar_create', { title: 'Vet', start: '2026-12-28 09:30', place: '2 rue des Exemples', notes: 'Bring the booklet' });
  assert.equal(approval!.summary, 'Add “Vet” to the calendar “Camille” (Gmail): Monday 2026-12-28 09:30 → 10:30.\nPlace: 2 rue des Exemples\nNotes: Bring the booklet');
  assert.equal(written.length, 0);
  await acceptApproval(approval!.id);
  const [{ body, url }] = written as [typeof written[number]];
  assert.ok(url.pathname.includes('camille%40example.com'));
  assert.deepEqual([body.summary, body.start, body.end], ['Vet', { dateTime: '2026-12-28T08:30:00.000Z', timeZone: 'Europe/Paris' }, { dateTime: '2026-12-28T09:30:00.000Z', timeZone: 'Europe/Paris' }]);
  assert.match(getApproval(approval!.id)!.result!, /“Vet” added to the calendar “Camille”/);

  const family = await ask('calendar_create', { title: 'Holidays', start: '2026-12-29', end: '2026-12-30', calendar: 'family' });
  await acceptApproval(family.approval!.id);
  assert.ok(written[1]!.url.pathname.includes('family%40group'));
  assert.deepEqual([written[1]!.body.start, written[1]!.body.end], [{ date: '2026-12-29' }, { date: '2026-12-31' }], 'for Google, the end is the day after');

  for (const [input, error] of [
    [{ start: '2026-12-28 10:00', end: '2026-12-28 09:00' }, /is before the start/],
    [{ start: '2026-12-28 10:00', end: '2026-12-28' }, /a time for both/],
    [{ start: '2026-02-30' }, /Invalid date/],
    [{ start: '2026-12-28', calendar: 'Holidays' }, /No calendar named Holidays that can be changed. There are: Camille, Family/],
  ] as const) {
    const refused = await ask('calendar_create', { title: 'x', ...input });
    assert.match(refused.result, error);
    assert.equal(refused.approval, undefined);
  }
});

test('a cut while adding: Google is asked, so nothing is added twice nor believed lost', async () => {
  const create = async () => acceptApproval((await ask('calendar_create', { title: 'Vet', start: '2026-12-28 09:30' })).approval!.id);
  failure = 'cut after';
  await create();
  assert.equal(written.length, 1);
  failure = 'cut before';
  await assert.rejects(create(), /Cannot reach Google Calendar/);
  assert.equal(written.length, 1);
  failure = 'refused';
  await assert.rejects(create(), /Google does not allow this for “Gmail” \(add and change events\)/);
});

test('moving an event: before and after are shown, its length stays, and only what changes is sent', async () => {
  const id = await idOf('Dentist');
  const { approval } = await ask('calendar_update', { id, start: '2026-12-29 11:00', place: '' });
  assert.equal(approval!.summary, 'Change “Dentist” in the calendar “Camille”:\n• Monday 2026-12-28 15:00 → 16:30, moved to Tuesday 2026-12-29 11:00 → 12:30\n• Place: 1 rue des Exemples → none');
  await acceptApproval(approval!.id);
  const [{ body, url }] = written as [typeof written[number]];
  assert.deepEqual(Object.keys(body).sort(), ['end', 'location', 'start']);
  assert.equal(url.searchParams.get('sendUpdates'), 'none');
  assert.equal(store['camille@example.com']!.dentist!.end.dateTime, '2026-12-29T11:30:00.000Z');

  // Three days, moved: still three days. Then from hours to a whole day: Google forgets the hours.
  await acceptApproval((await ask('calendar_update', { id: await idOf('Trip'), start: '2027-01-04' })).approval!.id);
  assert.deepEqual([store['camille@example.com']!.trip!.start, store['camille@example.com']!.trip!.end], [{ date: '2027-01-04' }, { date: '2027-01-07' }]);
  await acceptApproval((await ask('calendar_update', { id: await idOf('Course'), start: '2026-12-28' })).approval!.id);
  assert.deepEqual(store['camille@example.com']!.course_20261228T080000Z!.start, { date: '2026-12-28' });

  assert.match((await ask('calendar_update', { id, title: 'Dentist' })).result, /Nothing changes/);
});

test('a repeated event with guests: only this occurrence, and the guests are told', async () => {
  const { approval } = await ask('calendar_update', { id: await idOf('Course'), start: '2026-12-28 10:00' });
  assert.match(approval!.summary!, /Only this occurrence.*\nGoogle will tell the guests: sam@example\.org\./);
  await acceptApproval(approval!.id);
  assert.ok(written[0]!.url.pathname.endsWith('/course_20261228T080000Z'));
  assert.equal(written[0]!.url.searchParams.get('sendUpdates'), 'all');
});

test('an event of someone else, gone, or in a calendar you only read is never touched', async () => {
  const mine = (await idOf('Dentist'))!;
  const other = (id: string, calendar?: string) => (calendar ? mine.replace('primary', calendar) : mine).replace('dentist', id);
  for (const [id, error] of [
    [other('invited'), /Someone else organizes this event/],
    [other('day', 'holidays'), /Someone else organizes this event/],
    [other('gone'), /no longer in the calendar/],
    [other('x', 'unknown'), /no longer in the calendar/],
    ['nonsense', /Unknown event/],
  ] as const) {
    const { result, approval } = await ask('calendar_update', { id, title: 'Changed' });
    assert.match(result, error, id);
    assert.equal(approval, undefined);
  }
  // It disappeared between your reading and your approval.
  const { approval } = await ask('calendar_update', { id: mine, title: 'Changed' });
  delete store['camille@example.com']!.dentist;
  await assert.rejects(acceptApproval(approval!.id), /no longer in the calendar/);
  assert.equal(written.length, 0);
});
