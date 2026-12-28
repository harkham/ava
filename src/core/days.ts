// Days in your time zone (FUSEAU): where a day starts, and how to write a moment for the agents.
import { config } from '../config.ts';
import { locale, t } from './language.ts';

const wallClock = (at: Date): string =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(at);

/** “2026-12-28 09:30”, in your time zone. */
export const localTime = (at: Date): string => wallClock(at).slice(0, 16);
/** “2026-12-28”, in your time zone. */
export const localDay = (at: Date): string => wallClock(at).slice(0, 10);

/** “2026-12-28” plus or minus days. */
export const addDays = (day: string, count: number): string => new Date(Date.parse(`${day}T12:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);

/** The first moment of a day, in your time zone. */
export const startOfDay = (day: string): Date => momentOf(day, '00:00');

/** “2026-12-28” and “09:30” in your time zone, as a moment. */
export function momentOf(day: string, clock: string): Date {
  const wanted = Date.parse(`${day}T${clock}:00Z`);
  if (Number.isNaN(wanted) || addDays(day, 0) !== day) throw new Error(t('Invalid date: {day} (expected: YYYY-MM-DD).', { day }));
  let at = wanted;
  // The offset is read at the moment found, then again: it can change that very day.
  for (let i = 0; i < 2; i++) at += wanted - Date.parse(`${wallClock(new Date(at)).replace(' ', 'T')}Z`);
  return new Date(at);
}

/** “monday”: models often get the day of the week wrong. */
export const weekday = (day: string): string => new Date(`${day}T12:00:00Z`).toLocaleDateString(locale(), { weekday: 'long', timeZone: 'UTC' });
