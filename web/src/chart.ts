// The calculations of the spending chart, without React, so that they can be tested.
import { locale, t } from './language.ts';
export interface Day {
  day: string;
  cost: number;
  runs: number;
  errors: number;
}
export interface Bar {
  key: string;
  label: string;
  short: string;
  cost: number;
  runs: number;
  errors: number;
}

const date = (day: string) => new Date(`${day}T12:00:00`);
const short = (day: string) => date(day).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });

/** One bar per day up to 31 days, then one per 7-day slice, aligned on today (the first may be shorter). */
export function bars(days: Day[]): Bar[] {
  const size = days.length > 31 ? 7 : 1;
  const out: Bar[] = [];
  for (let end = days.length; end > 0; end -= size) {
    const group = days.slice(Math.max(0, end - size), end);
    const [first, last] = [group[0]!.day, group.at(-1)!.day];
    const sum = (key: 'cost' | 'runs' | 'errors') => group.reduce((total, d) => total + d[key], 0);
    out.unshift({
      key: first,
      label: group.length > 1 ? t('{first} to {last}', { first: short(first), last: short(last) }) : date(first).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' }),
      short: short(first),
      cost: sum('cost'),
      runs: sum('runs'),
      errors: sum('errors'),
    });
  }
  return out;
}

/** The top of the axis: 1, 2 or 5 times a power of ten, just above the highest bar. */
export function niceMax(max: number): number {
  if (max <= 0) return 0;
  const power = 10 ** Math.floor(Math.log10(max));
  return ([1, 2, 5, 10].find((n) => n * power >= max) ?? 10) * power;
}
