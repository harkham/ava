// The sign-in screen: Ava's password, or, the first time, choosing the password with the code written in the server
// logs (src/core/auth.ts).
import { useState, type FormEvent } from 'react';
import { api, type AuthState } from '../api';
import { Honeycomb } from '../Honeycomb';
import { ErrorBox, go, Icon, LanguageSelect, Logo } from '../lib';
import { language, rememberLanguage, t } from '../language';

export function LoginPage({ state, onConnected }: { state: AuthState; onConnected: () => void }) {
  const first = !state.passwordSet;
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (first && password !== confirm) return setError(t('The two passwords are not the same.'));
    setBusy(true);
    setError(undefined);
    try {
      if (!first) await api.login(password);
      // A new Ava opens on its first steps.
      else if ((await api.firstLogin(code, password, language())).setup) go('/start');
      onConnected();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <main className="login-screen">
      <form className="panel login-card" onSubmit={submit}>
        <div className="brand login-brand">
          <Honeycomb />
          <Logo size={34} />
          <span>Ava</span>
        </div>
        <h1>{first ? t('Choose your password') : t('Sign in')}</h1>
        {first && (
          <p className="muted small">
            {t('First sign-in: the code is written in the server logs, and changes on every restart.')}
          </p>
        )}
        {first && (
          <label className="field">
            <span>{t('Language')}</span>
            {/* The screen comes back in the chosen language, which becomes Ava's along with the password. */}
            <LanguageSelect onChange={(choice) => rememberLanguage(choice) && location.reload()} />
          </label>
        )}
        {/* For password managers: a fixed username, next to the password. */}
        <input type="text" name="username" autoComplete="username" value="hive" readOnly hidden />
        {first && (
          <label className="field">
            <span>{t('First sign-in code')}</span>
            <input
              className="mono"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="XXXX-XXXX-XXXX"
              autoComplete="one-time-code"
              spellCheck={false}
              required
              autoFocus
            />
          </label>
        )}
        <label className="field">
          <span>{first ? t('Password (at least 12 characters)') : t('Password')}</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={first ? 'new-password' : 'current-password'}
            minLength={first ? 12 : undefined}
            required
            autoFocus={!first}
          />
        </label>
        {first && (
          <label className="field">
            <span>{t('Once more')}</span>
            <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
          </label>
        )}
        <ErrorBox message={error} />
        <button className="primary" type="submit" disabled={busy}>
          {busy ? t('One moment…') : first ? t('Choose this password') : t('Sign in##button')} <Icon name="send" />
        </button>
      </form>
    </main>
  );
}
