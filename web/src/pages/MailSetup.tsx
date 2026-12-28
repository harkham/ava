// Tools → Mail: your accounts (Google, connected in one click, or SMTP), what Ava may do with each one (send, read) and
// the last emails sent. The attachments come from each email (Mail's form, files of the run, shared folder), not from
// here.
import { useState } from 'react';
import { toolsApi, type MailAccount, type MailAccountInput, type MailView } from '../api';
import { ago, dateTime, ErrorBox, useData } from '../lib';
import { GoogleClientSetup, GoogleRights } from './GoogleAccess';
import { t } from '../language';

// The settings of the common providers (the password itself is often an “app password”).
const PROVIDERS: Array<{ name: string; host: string; port: number; security: 'ssl' | 'starttls'; imap: string; hint?: string }> = [
  { name: 'Gmail', host: 'smtp.gmail.com', port: 465, security: 'ssl', imap: 'imap.gmail.com', hint: t('App password: Google Account → Security → 2-Step Verification → App passwords.') },
  { name: 'OVH', host: 'ssl0.ovh.net', port: 465, security: 'ssl', imap: 'ssl0.ovh.net' },
  { name: 'Infomaniak', host: 'mail.infomaniak.com', port: 465, security: 'ssl', imap: 'mail.infomaniak.com' },
];

const empty = (): MailAccountInput => ({ label: '', fromAddress: '', fromName: '', host: '', port: 465, security: 'ssl', username: '', password: '', dailyLimit: 20, imapHost: null, imapPort: 993 });
const fromAccount = (a: MailAccount): MailAccountInput => ({
  label: a.label,
  fromAddress: a.from_address,
  fromName: a.from_name ?? '',
  host: a.host,
  port: a.port,
  security: a.security,
  username: a.username,
  password: '',
  dailyLimit: a.daily_limit,
  imapHost: a.imap_host,
  imapPort: a.imap_port ?? 993,
});

export function MailSetup({ onChange }: { onChange: () => void }) {
  const { data, error, setData } = useData(toolsApi.mail, []);
  // google: editing a Google account (name, display name, limit; no server or password).
  const [form, setForm] = useState<{ id: number | null; value: MailAccountInput; hint?: string; google?: boolean }>();
  const [result, setResult] = useState<{ ok: boolean; message: string }>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<string>();
  // The Google account whose rights are being chosen, or a new one (first, once, the Google OAuth client ID).
  const [access, setAccess] = useState<MailAccount | 'new'>();
  if (!data) return <ErrorBox message={error} />;

  async function act(call: () => Promise<MailView | { ok: boolean; message: string }>) {
    setBusy(true);
    setResult(undefined);
    try {
      const value = await call();
      if ('accounts' in value) {
        setData(value);
        if (value.notice) setResult({ ok: true, message: value.notice });
      } else setResult(value);
      onChange();
    } catch (e) {
      setResult({ ok: false, message: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
    setConfirm(undefined);
  }

  const save = () =>
    act(async () => {
      const value = { ...form!.value, fromName: form!.value.fromName?.trim() || null, imapHost: form!.value.imapHost?.trim() || null, ...(form!.value.password ? {} : { password: undefined }) };
      const view = form!.google
        ? await toolsApi.updateGoogleMailAccount(form!.id!, { label: value.label, fromName: value.fromName, dailyLimit: value.dailyLimit })
        : form!.id === null
          ? await toolsApi.createMailAccount(value)
          : await toolsApi.updateMailAccount(form!.id, value);
      setForm(undefined);
      return view;
    });

  const set = (patch: Partial<MailAccountInput>) => setForm({ ...form!, value: { ...form!.value, ...patch } });

  return (
    <div className="mail-setup">
      <h3>{t('Mail accounts')}</h3>
      {data.accounts.length === 0 && !form && <p className="muted small">{t('No accounts: add the one agents will send their emails from, or read.')}</p>}
      {data.accounts.map((account) => (
        <div key={account.id} className="mail-account">
          <span>
            <strong>{account.label}</strong> {account.label !== account.from_address && <span className="muted">{account.from_address}</span>}{' '}
            {account.provider === 'google' && <span className="badge info">Google</span>}
          </span>
          <span className="muted small">
            {account.provider === 'google' && !account.hasPassword
              ? t('to reconnect')
              : [
                  account.rights.read && t('reading allowed'),
                  !account.rights.send && !account.rights.read && t('calendar only'),
                  account.rights.send && t('{sentLastDay} of {daily_limit} in 24 h', { sentLastDay: account.sentLastDay, daily_limit: account.daily_limit }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
          </span>
          <span className="row">
            {account.rights.send && (
              <button disabled={busy} onClick={() => act(() => toolsApi.testMailAccount(account.id))}>
                {t('Send a test')}
              </button>
            )}
            {account.rights.read && (
              <button disabled={busy} onClick={() => act(() => toolsApi.testMailReading(account.id))}>
                {t('Test reading')}
              </button>
            )}
            <button className="ghost" onClick={() => setForm({ id: account.id, value: fromAccount(account), google: account.provider === 'google' })}>
              {t('Edit')}
            </button>
            {account.provider === 'google' && (
              <button className="ghost" title={t('What Ava may do, or grant access again at Google')} onClick={() => setAccess(account)}>
                {t('Access##Google account')}
              </button>
            )}
            {confirm === `compte-${account.id}` ? (
              <button className="danger" disabled={busy} onClick={() => act(() => toolsApi.deleteMailAccount(account.id))}>
                {t('Confirm')}
              </button>
            ) : (
              <button className="ghost" onClick={() => setConfirm(`compte-${account.id}`)}>
                {t('Delete')}
              </button>
            )}
          </span>
        </div>
      ))}
      {form ? (
        <form
          className="panel form compact-form mail-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {form.google ? (
            <>
              <div className="row form-pair">
                <label className="field">
                  <span>{t('Account name (the one the agent uses)')}</span>
                  <input value={form.value.label} onChange={(e) => set({ label: e.target.value })} required maxLength={60} />
                </label>
                <label className="field">
                  <span>{t('Display name (optional)')}</span>
                  <input value={form.value.fromName ?? ''} onChange={(e) => set({ fromName: e.target.value })} placeholder={t('e.g. First Last')} />
                </label>
                <label className="field narrow">
                  <span>{t('Emails per 24 h, at most')}</span>
                  <input type="number" min={1} max={500} value={form.value.dailyLimit} onChange={(e) => set({ dailyLimit: Number(e.target.value) })} />
                </label>
              </div>
              <p className="muted small">{t('The sending address is that of the Google account ({fromAddress}).', { fromAddress: form.value.fromAddress })}</p>
            </>
          ) : (
            <>
              <div className="row form-pair">
                <label className="field">
                  <span>{t('Account name (the one the agent uses)')}</span>
                  <input value={form.value.label} onChange={(e) => set({ label: e.target.value })} placeholder={t('e.g. Personal')} required maxLength={60} />
                </label>
                <label className="field">
                  <span>{t('Provider')}</span>
                  <select
                    value=""
                    onChange={(e) => {
                      const provider = PROVIDERS.find((p) => p.name === e.target.value);
                      if (provider) setForm({ ...form, value: { ...form.value, host: provider.host, port: provider.port, security: provider.security, ...(form.value.imapHost !== null ? { imapHost: provider.imap } : {}) }, hint: provider.hint });
                    }}
                  >
                    <option value="">{t('Fill in for…')}</option>
                    {PROVIDERS.map((p) => (
                      <option key={p.name}>{p.name}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="row form-pair">
                <label className="field">
                  <span>{t('Sending address')}</span>
                  <input
                    type="email"
                    value={form.value.fromAddress}
                    onChange={(e) => set({ fromAddress: e.target.value, ...(form.value.username === form.value.fromAddress ? { username: e.target.value } : {}) })}
                    required
                  />
                </label>
                <label className="field">
                  <span>{t('Display name (optional)')}</span>
                  <input value={form.value.fromName ?? ''} onChange={(e) => set({ fromName: e.target.value })} placeholder={t('e.g. First Last')} />
                </label>
              </div>
              <div className="row form-pair">
                <label className="field">
                  <span>{t('SMTP server')}</span>
                  <input value={form.value.host} onChange={(e) => set({ host: e.target.value })} placeholder={t('smtp.example.com')} required />
                </label>
                <label className="field narrow">
                  <span>{t('Port')}</span>
                  <input type="number" value={form.value.port} onChange={(e) => set({ port: Number(e.target.value) })} required />
                </label>
                <label className="field narrow">
                  <span>{t('Security')}</span>
                  <select value={form.value.security} onChange={(e) => set({ security: e.target.value as 'ssl' | 'starttls' })}>
                    <option value="ssl">{t('SSL/TLS (465)')}</option>
                    <option value="starttls">{t('STARTTLS (587)')}</option>
                  </select>
                </label>
              </div>
              <div className="row form-pair">
                <label className="field">
                  <span>{t('Username')}</span>
                  <input value={form.value.username} onChange={(e) => set({ username: e.target.value })} autoComplete="off" required />
                </label>
                <label className="field">
                  <span>{t('Password')}</span>
                  <input
                    type="password"
                    value={form.value.password ?? ''}
                    onChange={(e) => set({ password: e.target.value })}
                    autoComplete="new-password"
                    placeholder={form.id === null ? '' : t('Unchanged if empty')}
                    required={form.id === null}
                  />
                </label>
                <label className="field narrow">
                  <span>{t('Emails per 24 h, at most')}</span>
                  <input type="number" min={1} max={500} value={form.value.dailyLimit} onChange={(e) => set({ dailyLimit: Number(e.target.value) })} />
                </label>
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={form.value.imapHost !== null}
                  onChange={(e) => set({ imapHost: e.target.checked ? (PROVIDERS.find((p) => p.host === form.value.host)?.imap ?? '') : null })}
                />
                <span>
                  {t('Ava may also read the emails received')} <small className="muted">{t('search and read, never change or delete')}</small>
                </span>
              </label>
              {form.value.imapHost !== null && (
                <div className="row form-pair">
                  <label className="field">
                    <span>{t('IMAP server (same username and password)')}</span>
                    <input value={form.value.imapHost} onChange={(e) => set({ imapHost: e.target.value })} placeholder={t('imap.example.com')} required />
                  </label>
                  <label className="field narrow">
                    <span>{t('Port (SSL/TLS)')}</span>
                    <input type="number" min={1} max={65535} value={form.value.imapPort} onChange={(e) => set({ imapPort: Number(e.target.value) })} required />
                  </label>
                </div>
              )}
              {form.hint && <p className="muted small">{form.hint}</p>}
              <p className="muted small">{t('The password is kept in Ava’s vault; it never appears here again.')}</p>
            </>
          )}
          <div className="row">
            <button className="primary" type="submit" disabled={busy}>
              {form.id === null ? t('Add the account') : t('Save')}
            </button>
            <button type="button" className="ghost" onClick={() => setForm(undefined)}>
              {t('Cancel')}
            </button>
          </div>
        </form>
      ) : access && data.googleReady ? (
        <GoogleRights
          key={access === 'new' ? 'new' : access.id}
          {...(access === 'new' ? {} : { account: access })}
          initial={access === 'new' ? { send: true, read: false, calendar: false, events: false } : access.rights}
          onClose={() => setAccess(undefined)}
        />
      ) : (
        <>
          <div className="row">
            <button className="primary" onClick={() => setAccess(access ? undefined : 'new')} aria-expanded={!!access}>
              {t('Add a Google account')}
            </button>
            <button onClick={() => setForm({ id: null, value: empty() })}>{t('Add an SMTP account')}</button>
          </div>
          <p className="muted small">
            {t('SMTP: nothing to set up in Google Cloud. For a Gmail address, with an app password; also works with OVH, Infomaniak or any other mail server.')}
          </p>
          <p className="muted small">
            {data.googleReady
              ? t('Google: you choose your address and accept at Google, without a password. You choose what Ava may do: send, read, or both. Ava can never change or delete your emails.')
              : t('Google: you choose your address and accept at Google, without a password. First, once, you need a Google OAuth client ID.')}
          </p>
          {!data.googleReady && access && <GoogleClientSetup onSaved={() => act(toolsApi.mail)} />}
        </>
      )}
      {result && <p className={result.ok ? 'notice' : 'error-box'}>{result.message}</p>}

      {data.recent.length > 0 && (
        <>
          <h3>{t('Last emails sent')}</h3>
          <ul className="mail-recent">
            {data.recent.map((mail) => (
              <li key={mail.id}>
                <span className="muted small" title={dateTime(mail.sent_at)}>
                  {ago(mail.sent_at)}
                </span>{' '}
                <strong>{mail.subject}</strong> <span className="muted">{t('to {recipients}', { recipients: mail.to.join(', ') })}</span>
                {mail.attachments.length > 0 && <span className="muted small">{t(', with {attachments}', { attachments: mail.attachments.join(', ') })}</span>}
                {mail.run_id !== null && (
                  <>
                    {' '}
                    <a className="small" href={`#/runs/${mail.run_id}`}>
                      {t('run {run_id}', { run_id: mail.run_id })}
                    </a>
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
