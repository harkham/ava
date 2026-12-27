// The schedule of an automatic launch (an agent, a scenario): the cron expression, examples, and what it means in plain
// words, with the next dates.
import { useEffect, useState } from 'react';
import { api } from './api';
import { describeCron } from './cron-text';
import { dateTime } from './lib';
import { t } from './language';

const PRESETS = ['0 8 * * *', '0 8 * * 1-5', '0 * * * *', '*/15 * * * *', '0 9 * * 1', '0 9 1 * *'];

export function ScheduleField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [preview, setPreview] = useState<{ next: string[] } | { error: string }>();

  useEffect(() => {
    if (!value.trim()) return setPreview(undefined);
    const timer = setTimeout(() => api.previewSchedule(value.trim()).then(setPreview), 300);
    return () => clearTimeout(timer);
  }, [value]);

  return (
    <>
      <div className="row">
        <input
          className="mono wide-input"
          value={value}
          placeholder={t('Cron schedule, e.g. 0 8 * * *')}
          aria-label={t('Schedule (cron expression, Paris time)')}
          onChange={(e) => onChange(e.target.value)}
        />
        <select className="presets-select" value="" onChange={(e) => e.target.value && onChange(e.target.value)} aria-label={t('Example schedules')}>
          <option value="">{t('Examples…')}</option>
          {PRESETS.map((preset) => (
            <option key={preset} value={preset}>
              {describeCron(preset)}
            </option>
          ))}
        </select>
      </div>
      {value.trim() && (
        <p className="muted small">
          {preview && 'error' in preview ? (
            <span className="bad-text">{preview.error}</span>
          ) : (
            <>
              {describeCron(value)}
              {preview && 'next' in preview && preview.next.length > 0 && t(': {dates}', { dates: preview.next.map((d) => dateTime(d)).join(', ') })}
            </>
          )}
        </p>
      )}
    </>
  );
}
