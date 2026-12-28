// The calendar of runs: the days of a month, and what happens on them. Without React, so that it can be tested.

type RunStatus = 'en_cours' | 'termine' | 'erreur' | 'annule' | 'interrompu';
/** What /api/calendar returns (copied here: api.ts talks to the browser, which the tests do not have). */
interface CalendarData {
  past: Array<{ id: number; agentId: string; agentName: string; status: RunStatus; startedAt: string }>;
  upcoming: Array<{ id: string; name: string; at: string[] }>;
  reminders: Array<{ id: number; text: string; at: string }>;
}

export const dayKey = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** The days in the grid of a month, from Monday to Sunday: whole weeks, including the days before and after. */
export function monthGrid(year: number, month: number): Date[] {
  const before = (new Date(year, month, 1).getDay() + 6) % 7;
  const weeks = Math.ceil((before + new Date(year, month + 1, 0).getDate()) / 7);
  // By the day number, never by adding 24 hours: a clock change would shift the rest.
  return Array.from({ length: weeks * 7 }, (_, i) => new Date(year, month, 1 - before + i));
}

/** An agent, on a given day: its past runs, or the ones planned. Or a reminder that is waiting. */
export interface DayEntry {
  key: string;
  name: string;
  href: string;
  planned: boolean;
  /** The times, in order. */
  at: string[];
  /** For the past: the worst result of the day, and how many failed. */
  status?: RunStatus;
  failed: number;
  runs: Array<{ id: number; at: string; status: RunStatus }>;
}

export function entriesByDay(data: CalendarData): Map<string, DayEntry[]> {
  const days = new Map<string, Map<string, DayEntry>>();
  const entry = (at: string, key: string, create: () => Omit<DayEntry, 'key' | 'at' | 'failed' | 'runs'>): DayEntry => {
    const day = dayKey(new Date(at));
    const entries = days.get(day) ?? new Map<string, DayEntry>();
    days.set(day, entries);
    const found = entries.get(key) ?? { key, at: [], failed: 0, runs: [], ...create() };
    entries.set(key, found);
    found.at.push(at);
    return found;
  };
  for (const run of data.past) {
    const e = entry(run.startedAt, `fait-${run.agentId}`, () => ({ name: run.agentName, href: `#/runs/${run.id}`, planned: false, status: run.status }));
    e.runs.push({ id: run.id, at: run.startedAt, status: run.status });
    if (run.status === 'erreur') {
      e.failed++;
      e.status = 'erreur';
      e.href = `#/runs/${run.id}`;
    } else if (!e.failed) {
      e.status = run.status;
      e.href = `#/runs/${run.id}`;
    }
  }
  for (const u of data.upcoming) {
    for (const at of u.at) {
      entry(at, `prevu-${u.id}`, () => ({ name: u.name, href: `#/agents/${u.id}`, planned: true }));
    }
  }
  for (const { id, text, at } of data.reminders) entry(at, `reminder-${id}`, () => ({ name: text, href: `#/reminders/${id}`, planned: true }));
  return new Map([...days].map(([day, entries]) => [day, [...entries.values()].sort((a, b) => a.at[0]!.localeCompare(b.at[0]!))]));
}
