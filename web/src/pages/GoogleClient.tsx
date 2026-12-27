// The Google OAuth credentials (client ID and secret): a single set for Ava, shared by Google Drive and the Google mail
// accounts. One can be used without the other: they can be saved from the Google Drive card as well as from Tools →
// Mail.
import { useState, type ReactNode } from 'react';
import { toolsApi } from '../api';
import { ErrorBox } from '../lib';
import { t, tr } from '../language';

/** The steps to create the credentials in Google Cloud, and the form that saves them (in the vault). */
export function GoogleClientForm({ redirectUri, enableApi, onSaved }: { redirectUri: string; enableApi: ReactNode; onSaved: () => void }) {
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  // Ava's address (HIVE_URL), from the redirect address: the home page and the privacy policy.
  const home = redirectUri.replace(/\/api\/oauth\/google\/callback$/, '');

  async function save() {
    try {
      await toolsApi.saveGoogleClient(clientId, clientSecret);
      setClientId('');
      setClientSecret('');
      setError(undefined);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <>
      <ol className="steps">
        <li>{enableApi}</li>
        <li>
          {tr('Google Auth Platform: “External” type. In Branding, home page <code>{home}/</code>, privacy policy <code>{home}/privacy</code> and this address’s domain as the authorized domain. Then Audience → “Publish app” (in testing mode, Google cuts access every 7 days; the “unverified app” screen is normal for personal use).', { home, code: (x) => <code>{x}</code> })}
        </li>
        <li>
          {t('Credentials → Create OAuth client ID → Web application, with this authorized redirect URI:')}
          <span className="copy-line">
            <code>{redirectUri}</code>
            <button
              className="ghost"
              onClick={() => {
                void navigator.clipboard?.writeText(redirectUri);
                setCopied(true);
              }}
            >
              {copied ? t('Copied') : t('Copy')}
            </button>
          </span>
        </li>
        <li>{t('Paste the client ID and secret here. They are kept in the vault, and are also used by the other Google tool.')}</li>
      </ol>
      <div className="row">
        <input placeholder={t('Client ID')} value={clientId} onChange={(e) => setClientId(e.target.value)} />
        <input placeholder={t('Client secret')} type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
        <button onClick={save} disabled={!clientId || !clientSecret}>
          {t('Save')}
        </button>
      </div>
      <ErrorBox message={error} />
    </>
  );
}
