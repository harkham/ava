// A Google account for mail and the calendar: what Ava may do with it, before going to Google to accept it. Each account
// has its own authorization, separate from Google Drive's.
import { useState } from 'react';
import { toolsApi, type MailAccount, type MailRights } from '../api';
import { useData } from '../lib';
import { GoogleClientForm } from './GoogleClient';
import { t, tr } from '../language';

const RIGHTS: Array<{ key: keyof MailRights; name: string; hint: string }> = [
  { key: 'send', name: t('Send emails'), hint: t('with your approval by default') },
  { key: 'read', name: t('Read emails'), hint: t('search and read, never change or delete') },
  { key: 'calendar', name: t('Read the calendar'), hint: t('events of the calendars shown in Google Calendar') },
  { key: 'events', name: t('Add and change events'), hint: t('always with your approval, never delete') },
];

/** Adding an event needs the list of the calendars, so the right to read them: the two boxes follow each other. */
const withRight = (rights: MailRights, key: keyof MailRights, on: boolean): MailRights => ({
  ...rights,
  [key]: on,
  ...(key === 'events' && on ? { calendar: true } : {}),
  ...(key === 'calendar' && !on ? { events: false } : {}),
});

/** account: to change the rights of an account, or to connect it again; without it, to add one. */
export function GoogleRights({ account, initial, onClose }: { account?: MailAccount; initial: MailRights; onClose: () => void }) {
  const [rights, setRights] = useState(initial);
  const chosen = RIGHTS.filter(({ key }) => rights[key]).map(({ key }) => key);
  const query = new URLSearchParams({ rights: chosen.join(','), ...(account ? { account: String(account.id) } : {}) });
  return (
    <div className="panel form compact-form google-rights">
      <strong>{account ? t('What Ava may do with {address}', { address: account.from_address }) : t('What Ava may do with this account')}</strong>
      {RIGHTS.map(({ key, name, hint }) => (
        <label key={key} className="check">
          <input type="checkbox" checked={rights[key]} onChange={(e) => setRights(withRight(rights, key, e.target.checked))} />
          <span>
            {name} <small className="muted">{hint}</small>
          </span>
        </label>
      ))}
      {rights.read && (
        <p className="muted small">
          {t('An email can contain sentences written to manipulate an agent: turn on the protection of those that read them (agent → Settings).')}
        </p>
      )}
      <p className="muted small">
        {tr('Google then asks you to accept the same thing: check every box on its screen. In your Google Cloud project, the <gmail>Gmail API</gmail> and, for the calendar, the <calendar>Google Calendar API</calendar> must be enabled.', {
          gmail: (x) => <a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com">{x}</a>,
          calendar: (x) => <a href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com">{x}</a>,
        })}
      </p>
      <div className="row">
        {chosen.length > 0 ? (
          <a className="button primary" href={`/api/oauth/google/mail/start?${query}`}>
            {t('Continue at Google')}
          </a>
        ) : (
          <button className="primary" disabled>
            {t('Continue at Google')}
          </button>
        )}
        <button className="ghost" onClick={onClose}>
          {t('Cancel')}
        </button>
      </div>
    </div>
  );
}

/** The Google OAuth client ID, from Tools → Mail or Calendar: the same one as Google Drive's, which is not required. */
export function GoogleClientSetup({ onSaved }: { onSaved: () => void }) {
  const { data: status } = useData(toolsApi.google, []);
  if (!status) return null;
  return (
    <div className="setup">
      <GoogleClientForm
        redirectUri={status.redirectUri}
        enableApi={tr(
          'In the Google Cloud console, enable the <gmail>Gmail API</gmail> for a project (create one if needed) and, for the calendar, the <calendar>Google Calendar API</calendar>. Google Drive is not required.',
          {
            gmail: (x) => <a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com">{x}</a>,
            calendar: (x) => <a href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com">{x}</a>,
          },
        )}
        onSaved={onSaved}
      />
    </div>
  );
}
