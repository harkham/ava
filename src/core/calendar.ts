// Reading the calendar (Google Calendar), for the Google accounts you allowed (Tools → Google Calendar): the events of the
// calendars shown in your Google Calendar. Read-only: the authorization does not allow anything else.
import { addDays, localDay, localTime, startOfDay, weekday } from './days.ts';
import { explainGoogle, googleRequest } from './google-accounts.ts';
import { htmlText } from './mime.ts';
import { accountsWith, credentialOf, type MailAccount } from './mail.ts';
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
}
interface When {
  date?: string;
  dateTime?: string;
}
interface GoogleEvent {
  summary?: string;
  description?: string;
  location?: string;
  hangoutLink?: string;
  start?: When;
  end?: When;
  recurringEventId?: string;
  organizer?: { email?: string; displayName?: string };
  attendees?: Array<{ email?: string; displayName?: string; self?: boolean; resource?: boolean; responseStatus?: string }>;
}

export interface CalendarEvent {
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
  return {
    title: event.summary ?? t('(untitled)'),
    weekday: weekday(start.slice(0, 10)),
    start,
    end,
    allDay,
    calendar: calendar.summaryOverride ?? calendar.summary,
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
              errors.push(t('“{calendar}”: too many events, only those until {date} are here. Shorten the period.', { calendar: calendar.summaryOverride ?? calendar.summary, date: described.at(-1)?.start ?? from }));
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
