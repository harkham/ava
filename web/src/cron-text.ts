// A cron expression put into words (“0 8 * * 1,4” → “Every Monday and Thursday at 8:00”, or “Le lundi et le jeudi à 8
// h”) for common cases; the others stay as is. Nothing here is specific to one language: the word order and the
// punctuation are in the texts. Uses nothing from the browser: tested with node (test/cron-text.test.ts).
import { locale, t } from './language.ts';

/** From Sunday (0 or 7) to Saturday (6): January 7, 2024 was a Sunday. */
const day = (n: string) => new Date(2024, 0, 7 + (Number(n) % 7)).toLocaleDateString(locale(), { weekday: 'long' });

const time = (minute: string, hour: string) =>
  Number(minute) === 0 ? t('{time}:00', { time: Number(hour) }) : t('{time}:{minute}', { time: Number(hour), minute: minute.padStart(2, '0') });

/** “Monday and Thursday”, “Monday, Wednesday and Friday”; null if the field is unusual. */
function days(field: string): string | null {
  if (!/^[0-7](,[0-7])*$/.test(field)) return null;
  const names = field.split(',').map(day);
  return names.reduce((dayList, day, i) => (i < names.length - 1 ? t('{days}, {day}', { days: dayList, day }) : t('{days} and {day}', { days: dayList, day })));
}

export function describeCron(expression: string): string {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return expression;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields as [string, string, string, string, string];
  const fixedTime = /^\d{1,2}$/.test(minute) && /^\d{1,2}$/.test(hour);
  const every = minute.match(/^\*\/(\d+)$/);

  if (month !== '*') return expression;
  if (every && dayOfMonth === '*' && dayOfWeek === '*') {
    const span = hour.match(/^(\d{1,2})-(\d{1,2})$/);
    if (hour === '*') return t('Every {minutes} minutes', { minutes: every[1] });
    if (span) return t('Every {minutes} minutes, from {start} to {end}', { minutes: every[1], start: time('0', span[1]!), end: time('0', span[2]!) });
    return expression;
  }
  if (/^\d{1,2}$/.test(minute) && hour === '*' && dayOfMonth === '*' && dayOfWeek === '*') return t('Every hour');
  if (!fixedTime) return expression;
  const at = time(minute, hour);
  if (dayOfMonth === '*' && dayOfWeek === '*') return t('Every day at {time}', { time: at });
  if (dayOfMonth === '*' && dayOfWeek === '1-5') return t('On weekdays at {time}', { time: at });
  if (dayOfMonth === '*') {
    const range = dayOfWeek.match(/^([0-7])-([0-7])$/);
    if (range) return t('{start} to {end} at {time}', { start: day(range[1]!), end: day(range[2]!), time: at });
    const dayList = days(dayOfWeek);
    return dayList ? t('Every {days} at {time}', { days: dayList, time: at }) : expression;
  }
  if (/^\d{1,2}$/.test(dayOfMonth) && dayOfWeek === '*') {
    const day = Number(dayOfMonth);
    return day === 1 ? t('On the first of the month at {time}', { time: at }) : t('On day {day} of the month at {time}', { day, time: at });
  }
  return expression;
}
