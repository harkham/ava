// The calendar (Google Calendar), for the Google accounts you allowed (Tools → Google Calendar): reading the events of the
// calendars shown in your Google Calendar and, for the accounts where you ticked it, adding an event or changing one of
// yours. Nothing here deletes an event, invites someone or touches an event someone else organizes.
import crypto from 'node:crypto';
import { config } from '../config.ts';
import { addDays, localDay, localTime, momentOf, startOfDay, weekday } from './days.ts';
import { explainGoogle, GoogleError, googleRequest } from './google-accounts.ts';
import { htmlText } from './mime.ts';
import { accountRights, accountsWith, credentialOf, type MailAccount } from './mail.ts';
import { t } from './language.ts';

const CALENDAR = 'https://www.googleapis.com/calendar/v3';
/** Per calendar and per account: beyond this, the period is to be shortened. */
const MAX_EVENTS = 100;
export const MAX_DAYS = 366;

interface GoogleCalendar {
  id: string;
  summary: string;
  summaryOverride?: string;
  selected?: boolean;
  primary?: boolean;
  /** reader, writer or owner. */
  accessRole?: string;
}
interface When {
  date?: string;
  dateTime?: string;
}
interface GoogleEvent {
  id?: string;
  status?: string;
  /** Anything but default: a birthday, a focus time… with rules of their own. */
  eventType?: string;
  summary?: string;
  description?: string;
  location?: string;
  hangoutLink?: string;
  start?: When;
  end?: When;
  recurringEventId?: string;
  organizer?: { email?: string; displayName?: string; self?: boolean };
  attendees?: Array<{ email?: string; displayName?: string; self?: boolean; resource?: boolean; responseStatus?: string }>;
}

export interface CalendarEvent {
  /** To change it (changeEvent): only if you allowed it and it is yours. */
  id?: string;
  title: string;
  /** “monday” */
  weekday: string;
  /** “2026-12-28 09:30”, or “2026-12-28” for a whole day. */
  start: string;
  end: string;
  allDay: boolean;
  calendar: string;
  account: string;
  location?: string;
  link?: string;
  description?: string;
  organizer?: string;
  attendees?: string[];
  /** Your answer to the invitation: accepted, declined, tentative, needsAction. */
  answer?: string;
  recurring?: boolean;
}

const nameOf = (calendar: GoogleCalendar) => calendar.summaryOverride ?? calendar.summary;
const writable = (calendar: GoogleCalendar) => calendar.accessRole === 'owner' || calendar.accessRole === 'writer';
/** An event you organize. For someone else's, Google would only change your own copy: the others would not know. */
const yours = (event: GoogleEvent) => (!event.organizer || !!event.organizer.self) && (event.eventType ?? 'default') === 'default';

const personOf = (p: { email?: string; displayName?: string } | undefined) => p?.displayName ?? p?.email;

/** The calendars ticked in Google Calendar (at least the main one), without those of which you only see “busy”. */
async function shownCalendars(account: MailAccount): Promise<GoogleCalendar[]> {
  const { items = [] } = await googleRequest<{ items?: GoogleCalendar[] }>(account, credentialOf(account), `${CALENDAR}/users/me/calendarList?minAccessRole=reader&maxResults=250`);
  return items.filter((c) => c.selected || c.primary);
}

function describe(event: GoogleEvent, calendar: GoogleCalendar, account: MailAccount): CalendarEvent {
  const allDay = !!event.start?.date;
  const start = allDay ? event.start!.date! : localTime(new Date(event.start?.dateTime ?? 0));
  // Google gives the day after the last one.
  const end = allDay ? addDays(event.end?.date ?? addDays(start, 1), -1) : localTime(new Date(event.end?.dateTime ?? event.start?.dateTime ?? 0));
  const attendees = (event.attendees ?? []).filter((a) => !a.self && !a.resource).map(personOf).filter((name) => name !== undefined);
  const description = event.description ? htmlText(event.description.replaceAll('\n', '<br>')) : '';
  const organizer = personOf(event.organizer);
  const answer = event.attendees?.find((a) => a.self)?.responseStatus;
  const changeable = !!event.id && accountRights(account).events && writable(calendar) && yours(event);
  return {
    ...(changeable ? { id: eventRef(account, calendar, event) } : {}),
    title: event.summary ?? t('(untitled)'),
    weekday: weekday(start.slice(0, 10)),
    start,
    end,
    allDay,
    calendar: nameOf(calendar),
    account: account.label,
    ...(event.location ? { location: event.location } : {}),
    ...(event.hangoutLink ? { link: event.hangoutLink } : {}),
    ...(description ? { description: description.length > 800 ? `${description.slice(0, 800)}…` : description } : {}),
    ...(attendees.length > 0 && organizer ? { organizer } : {}),
    ...(attendees.length > 0 ? { attendees: attendees.length > 20 ? [...attendees.slice(0, 20), '…'] : attendees } : {}),
    ...(answer ? { answer } : {}),
    ...(event.recurringEventId ? { recurring: true } : {}),
  };
}

/** The events from one day to another (both included), all allowed accounts together, in order. */
export async function readCalendar(options: { from?: string | undefined; to?: string | undefined; text?: string | undefined; account?: string | undefined }): Promise<{
  from: string;
  to: string;
  events: CalendarEvent[];
  errors: string[];
}> {
  const from = options.from ?? localDay(new Date());
  const to = options.to ?? addDays(from, 7);
  const [start, end] = [startOfDay(from), startOfDay(addDays(to, 1))];
  if (end <= start) throw new Error(t('The last day ({to}) is before the first one ({from}).', { from, to }));
  if (end.getTime() - start.getTime() > MAX_DAYS * 86_400_000) throw new Error(t('One year at most at a time.'));
  const errors: string[] = [];
  const accounts = accountsWith('calendar', options.account);
  let failed = 0;
  const events: CalendarEvent[] = [];
  await Promise.all(
    accounts.map(async (account) => {
      try {
        const params = new URLSearchParams({
          timeMin: start.toISOString(),
          timeMax: end.toISOString(),
          // Each occurrence of a repeated event, instead of the rule that repeats it.
          singleEvents: 'true',
          orderBy: 'startTime',
          maxResults: String(MAX_EVENTS),
          ...(options.text ? { q: options.text } : {}),
        });
        await Promise.all(
          (await shownCalendars(account)).map(async (calendar) => {
            const page = await googleRequest<{ items?: GoogleEvent[]; nextPageToken?: string }>(account, credentialOf(account), `${CALENDAR}/calendars/${encodeURIComponent(calendar.id)}/events?${params}`);
            const described = (page.items ?? []).map((event) => describe(event, calendar, account));
            events.push(...described);
            if (page.nextPageToken) {
              errors.push(t('“{calendar}”: too many events, only those until {date} are here. Shorten the period.', { calendar: nameOf(calendar), date: described.at(-1)?.start ?? from }));
            }
          }),
        );
      } catch (error) {
        failed++;
        errors.push(explainGoogle(error, account, 'calendar').message);
      }
    }),
  );
  if (failed === accounts.length) throw new Error(errors.join('\n'));
  return { from, to, events: events.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title)), errors };
}

/** For the reading test: how many calendars Ava sees with this account. */
export async function countCalendars(account: MailAccount): Promise<number> {
  try {
    return (await shownCalendars(account)).length;
  } catch (error) {
    throw explainGoogle(error, account, 'calendar');
  }
}

// ---- Adding and changing events

/** What a tool gives to designate an event: its account, its calendar and its number at Google. */
const eventRef = (account: MailAccount, calendar: GoogleCalendar, event: GoogleEvent): string =>
  [account.id, calendar.primary ? 'primary' : calendar.id, event.id!].map((part) => encodeURIComponent(part)).join('/');

/** A day (“2026-12-28”: the whole day) or a moment (“2026-12-28 09:30”), in your time zone. */
export type Point = string;
const isDay = (point: Point) => point.length === 10;

export interface EventFields {
  title?: string | undefined;
  start?: Point | undefined;
  /** The last day included, for a whole day. */
  end?: Point | undefined;
  place?: string | undefined;
  notes?: string | undefined;
}

/** The start and the end of an event, the way Google keeps them (for a whole day, the end is the day after). */
interface Slot {
  start: Point;
  end: Point;
}
const HOUR = 3_600_000;
const later = (point: Point, ms: number): Point => (isDay(point) ? addDays(point, Math.round(ms / 86_400_000)) : localTime(new Date(atOf(point).getTime() + ms)));
const atOf = (point: Point): Date => momentOf(point.slice(0, 10), isDay(point) ? '00:00' : point.slice(11));

/** Checks a start and an end. Without an end: the length it had, otherwise one hour, or the day. */
function slotOf(start: Point, end: Point | undefined, lengthMs: number | null): Slot {
  atOf(start); // a date that does not exist
  if (end !== undefined && isDay(start) !== isDay(end)) throw new Error(t('Give a time for both the start and the end, or for neither (a whole day).'));
  const until = end ?? later(start, lengthMs || (isDay(start) ? 0 : HOUR));
  if (isDay(start) ? until < start : atOf(until) <= atOf(start)) throw new Error(t('The end ({end}) is before the start ({start}).', { start, end: until }));
  return { start, end: until };
}

/** null: the field Google must forget, when an event goes from whole days to hours, or the other way round. */
const googleSlot = ({ start, end }: Slot) =>
  isDay(start)
    ? { start: { date: start, dateTime: null, timeZone: null }, end: { date: addDays(end, 1), dateTime: null, timeZone: null } }
    : { start: moment(start), end: moment(end) };
const moment = (point: Point) => ({ date: null, dateTime: atOf(point).toISOString(), timeZone: config.timezone });

/** “monday 2026-12-28 09:30 → 10:30”, or “monday 2026-12-28 → 2026-12-30”. */
export function slotText({ start, end }: Slot): string {
  const from = `${weekday(start.slice(0, 10))} ${start}`;
  if (start === end) return from;
  return `${from} → ${!isDay(start) && start.slice(0, 10) === end.slice(0, 10) ? end.slice(11) : end}`;
}

/** The calendar an event goes to: the one named, otherwise the main one of the first account. */
async function targetCalendar(wanted: { calendar?: string | undefined; account?: string | undefined }): Promise<{ account: MailAccount; calendar: GoogleCalendar }> {
  const names: string[] = [];
  for (const account of accountsWith('events', wanted.account)) {
    let calendars: GoogleCalendar[];
    try {
      calendars = (await shownCalendars(account)).filter(writable);
    } catch (error) {
      throw explainGoogle(error, account, 'events');
    }
    const name = wanted.calendar?.trim().toLowerCase();
    const calendar = name ? calendars.find((c) => nameOf(c).toLowerCase() === name || c.id.toLowerCase() === name) : (calendars.find((c) => c.primary) ?? calendars[0]);
    if (calendar) return { account, calendar };
    names.push(...calendars.map(nameOf));
  }
  throw new Error(t('No calendar named {name} that can be changed. There are: {names}.', { name: wanted.calendar ?? '?', names: names.join(', ') || t('none') }));
}

const eventsUrl = (calendarId: string) => `${CALENDAR}/calendars/${encodeURIComponent(calendarId)}/events`;
const json = { 'content-type': 'application/json' };

export interface NewEvent extends EventFields {
  title: string;
  start: Point;
  calendar?: string | undefined;
  account?: string | undefined;
}

/** Where a new event would go, and when: checked before it is proposed to you. */
export async function planEvent(event: NewEvent): Promise<{ slot: Slot; calendar: string; account: string }> {
  const slot = slotOf(event.start, event.end, null);
  const { account, calendar } = await targetCalendar(event);
  return { slot, calendar: nameOf(calendar), account: account.label };
}

export async function createEvent(event: NewEvent): Promise<{ event: CalendarEvent; url?: string }> {
  const slot = slotOf(event.start, event.end, null);
  const { account, calendar } = await targetCalendar(event);
  // The number is chosen here: after a cut, it says whether the event was created, instead of creating it twice.
  const id = `ava${crypto.randomBytes(12).toString('hex')}`;
  const body = { id, summary: event.title, ...(event.place ? { location: event.place } : {}), ...(event.notes ? { description: event.notes } : {}), ...googleSlot(slot) };
  const request = <T>(url: string, init?: RequestInit) => googleRequest<T>(account, credentialOf(account), url, init);
  let created: GoogleEvent & { htmlLink?: string };
  try {
    created = await request(eventsUrl(calendar.id), { method: 'POST', headers: json, body: JSON.stringify(body, (_key, value) => value ?? undefined) });
  } catch (error) {
    // Refused, or no longer authorized: nothing was added. Otherwise (a cut, a server error), Google is asked.
    const uncertain = error instanceof GoogleError ? error.httpStatus >= 500 : ['TimeoutError', 'TypeError'].includes((error as Error).name);
    if (!uncertain) throw explainGoogle(error, account, 'events');
    try {
      created = await request(`${eventsUrl(calendar.id)}/${id}`);
    } catch (second) {
      if (second instanceof GoogleError && second.httpStatus === 404) throw explainGoogle(error, account, 'events');
      throw new Error(t('{reason} The event may have been added all the same: check the calendar before trying again.', { reason: explainGoogle(error, account, 'events').message }));
    }
  }
  return { event: describe(created, calendar, account), ...(created.htmlLink ? { url: created.htmlLink } : {}) };
}

/** An event as it is now, from what agenda_lire gave (CalendarEvent.id): refused if Ava may not change it. */
async function eventOf(ref: string): Promise<{ account: MailAccount; calendar: GoogleCalendar; event: GoogleEvent }> {
  const [accountId, calendarId, eventId] = ref.split('/').map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return '';
    }
  });
  const account = accountsWith('events').find((a) => String(a.id) === accountId);
  if (!account || !calendarId || !eventId) throw new Error(t('Unknown event: read the calendar again to get its ID. An event without an ID cannot be changed.'));
  try {
    const calendar = (await shownCalendars(account)).find((c) => (calendarId === 'primary' ? c.primary : c.id === calendarId));
    const event = calendar && (await googleRequest<GoogleEvent>(account, credentialOf(account), `${eventsUrl(calendar.id)}/${encodeURIComponent(eventId)}`));
    if (!calendar || !event || event.status === 'cancelled') throw new GoogleError('', 404, 'notFound');
    if (!writable(calendar) || !yours(event)) throw new GoogleError('', 403, 'notYours');
    return { account, calendar, event };
  } catch (error) {
    if (error instanceof GoogleError && (error.httpStatus === 404 || error.httpStatus === 410)) throw new Error(t('This event is no longer in the calendar.'));
    if (error instanceof GoogleError && error.reason === 'notYours') throw new Error(t('Someone else organizes this event: it cannot be changed from here.'));
    throw explainGoogle(error, account, 'events');
  }
}

export interface EventChange {
  before: CalendarEvent;
  /** What changes, before then after, ready to be read. */
  lines: string[];
  /** The people invited: Google writes to them. */
  guests: string[];
}

/** Reads the event and works out the change, without doing anything: what you approve. */
async function prepareChange(ref: string, fields: EventFields) {
  const found = await eventOf(ref);
  const before = describe(found.event, found.calendar, found.account);
  const was: Slot = { start: before.start, end: before.end };
  const lines: string[] = [];
  const patch: Record<string, unknown> = {};
  const line = (name: string, from: string, to: string) => lines.push(t('{name}: {from} → {to}', { name, from: from || t('none'), to: to || t('none') }));
  if (fields.title !== undefined && fields.title !== before.title) {
    line(t('Title'), before.title, fields.title);
    patch.summary = fields.title;
  }
  if (fields.start !== undefined || fields.end !== undefined) {
    const start = fields.start ?? was.start;
    // Moved: it keeps its length, unless it goes from hours to whole days or the other way round.
    const kept = isDay(start) === before.allDay ? atOf(was.end).getTime() - atOf(was.start).getTime() : null;
    const slot = slotOf(start, fields.end, kept);
    if (slot.start !== was.start || slot.end !== was.end) {
      lines.push(t('{from}, moved to {to}', { from: slotText(was), to: slotText(slot) }));
      Object.assign(patch, googleSlot(slot));
    }
  }
  if (fields.place !== undefined && fields.place !== (before.location ?? '')) {
    line(t('Place'), before.location ?? '', fields.place);
    patch.location = fields.place;
  }
  if (fields.notes !== undefined && fields.notes !== (before.description ?? '')) {
    lines.push(t('New notes: “{text}”', { text: fields.notes }));
    patch.description = fields.notes;
  }
  if (lines.length === 0) throw new Error(t('Nothing changes: the event is already like that.'));
  return { ...found, patch, change: { before, lines, guests: before.attendees ?? [] } satisfies EventChange };
}

export const planChange = async (ref: string, fields: EventFields): Promise<EventChange> => (await prepareChange(ref, fields)).change;

/** Changes an event. Of a repeated one, only the occurrence that was read. */
export async function changeEvent(ref: string, fields: EventFields): Promise<CalendarEvent> {
  const { account, calendar, event, patch, change } = await prepareChange(ref, fields);
  try {
    const updated = await googleRequest<GoogleEvent>(account, credentialOf(account), `${eventsUrl(calendar.id)}/${encodeURIComponent(event.id!)}?sendUpdates=${change.guests.length > 0 ? 'all' : 'none'}`, {
      method: 'PATCH', headers: json, body: JSON.stringify(patch),
    });
    return describe(updated, calendar, account);
  } catch (error) {
    throw explainGoogle(error, account, 'events');
  }
}
