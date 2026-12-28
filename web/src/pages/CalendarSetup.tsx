// Tools → Google Calendar: the Google accounts whose calendar Ava may read, and those where she may add and change events.
// They are the same accounts as in Tools → Mail, each with its own rights.
import { useState } from 'react';
import { toolsApi, type MailAccount } from '../api';
import { ErrorBox, useData } from '../lib';
import { GoogleClientSetup, GoogleRights } from './GoogleAccess';
import { t } from '../language';

export function CalendarSetup({ onChange }: { onChange: () => void }) {
  const { data, error, reload } = useData(toolsApi.mail, []);
  // The account whose rights are being changed, or a new one.
  const [access, setAccess] = useState<MailAccount | 'new'>();
  const [result, setResult] = useState<{ ok: boolean; message: string }>();
  const [busy, setBusy] = useState(false);
  if (!data) return <ErrorBox message={error} />;
  const google = data.accounts.filter((a) => a.provider === 'google');

  async function test(id: number) {
    setBusy(true);
    setResult(await toolsApi.testMailReading(id).catch((e: unknown) => ({ ok: false, message: e instanceof Error ? e.message : String(e) })));
    setBusy(false);
  }

  return (
    <div className="mail-setup">
      <h3>{t('Google accounts')}</h3>
      {google.map((account) => (
        <div key={account.id} className="mail-account">
          <span>
            <strong>{account.label}</strong> {account.label !== account.from_address && <span className="muted">{account.from_address}</span>}
          </span>
          <span className="muted small">{!account.hasPassword ? t('to reconnect') : account.rights.events ? t('read by Ava, changes with your approval') : account.rights.calendar ? t('calendar read by Ava') : t('calendar not allowed')}</span>
          <span className="row">
            {account.rights.calendar ? (
              <>
                <button disabled={busy} onClick={() => test(account.id)}>
                  {t('Test reading')}
                </button>
                {!account.rights.events && (
                  <button onClick={() => setAccess({ ...account, rights: { ...account.rights, events: true } })}>{t('Allow changes')}</button>
                )}
                <button className="ghost" onClick={() => setAccess(account)}>
                  {t('Access##Google account')}
                </button>
              </>
            ) : (
              <button onClick={() => setAccess(account)}>{t('Allow the calendar')}</button>
            )}
          </span>
        </div>
      ))}
      {result && <p className={result.ok ? 'notice' : 'error-box'}>{result.message}</p>}
      {access && data.googleReady ? (
        <GoogleRights
          key={access === 'new' ? 'new' : access.id}
          {...(access === 'new' ? {} : { account: access })}
          initial={access === 'new' ? { send: false, read: false, calendar: true, events: false } : { ...access.rights, calendar: true }}
          onClose={() => setAccess(undefined)}
        />
      ) : (
        <div className="row">
          <button className={google.some((a) => a.rights.calendar) ? '' : 'primary'} onClick={() => setAccess('new')}>
            {t('Add a Google account')}
          </button>
        </div>
      )}
      {access && !data.googleReady && (
        <GoogleClientSetup
          onSaved={() => {
            reload();
            onChange();
          }}
        />
      )}
      <p className="muted small">{t('The agents that use it see the events of the calendars shown in your Google Calendar. If you allow it, Ava can add an event or change one of yours: she shows it to you first, every time. She never deletes one, and never touches an event someone else organizes.')}</p>
    </div>
  );
}
