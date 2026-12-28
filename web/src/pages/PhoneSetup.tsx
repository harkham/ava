// Tools → Phone: the two services (ElevenLabs for the calls, Twilio for the SMS), what Ava says and may spend, a test to
// your own phone, and the last calls and SMS. The keys go to the vault and never come back.
import { useEffect, useRef, useState } from 'react';
import { phoneApi, type PhoneAccount, type PhoneSettings, type PhoneView } from '../api';
import { ago, dateTime, ErrorBox, usd, useData } from '../lib';
import { language, locale, t, tr } from '../language';
import { callTone } from './Call';

/** The languages offered for the calls: those of Ava, then others the voices speak well. */
const SPOKEN = ['en', 'fr', 'de', 'es', 'it', 'nl', 'pl', 'pt', 'sv'];
const spokenName = (code: string) => new Intl.DisplayNames([locale()], { type: 'language' }).of(code) ?? code;

const SMS_STATUS = { sent: [t('Sent'), 'info'], delivered: [t('Delivered'), 'ok'], failed: [t('Failed'), 'bad'], unknown: [t('Unknown'), 'muted'] } as const;

export function PhoneSetup({ onChange }: { onChange: () => void }) {
  const { data, error, setData, reload } = useData(phoneApi.view, []);
  const [account, setAccount] = useState<PhoneAccount>();
  const [failure, setFailure] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const eleven = data?.eleven;
  useEffect(() => {
    setAccount(undefined);
    if (eleven) phoneApi.account().then(setAccount, (e: Error) => setFailure(e.message));
  }, [eleven]);
  // A call in progress: its report arrives by itself.
  const running = data?.calls.some((c) => c.status === 'starting' || c.status === 'running');
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(reload, 4000);
    return () => clearInterval(timer);
  }, [running, reload]);
  if (!data) return <ErrorBox message={error} />;

  async function act(action: () => Promise<PhoneView>, done?: string): Promise<boolean> {
    setBusy(true);
    setFailure(undefined);
    setNotice(undefined);
    try {
      setData(await action());
      setNotice(done);
      onChange();
      return true;
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="phone-setup">
      <ElevenKey saved={data.eleven} busy={busy} act={act} />
      <TwilioKey account={data.twilio} busy={busy} act={act} />
      {(data.eleven || data.twilio) && (
        <SettingsForm key={`${data.eleven}-${data.twilio}`} view={data} account={account} busy={busy} onSave={(settings) => act(() => phoneApi.save(settings), t('Saved.'))} />
      )}
      {(!data.missing.calls || !data.missing.sms) && <Tests view={data} busy={busy} act={act} />}
      <ErrorBox message={failure} />
      {notice && <p className="success-box">{notice}</p>}
      <Recent view={data} />
    </div>
  );
}

type Act = (action: () => Promise<PhoneView>, done?: string) => Promise<boolean>;

/** A saved key: what it opens, and how to remove it. */
function SavedKey({ children, busy, onForget }: { children: React.ReactNode; busy: boolean; onForget: () => void }) {
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="row between">
      <span>{children}</span>
      {confirm ? (
        <span className="row">
          <button className="danger" disabled={busy} onClick={onForget}>
            {t('Remove the key')}
          </button>
          <button className="ghost" onClick={() => setConfirm(false)}>
            {t('Cancel')}
          </button>
        </span>
      ) : (
        <button className="ghost" onClick={() => setConfirm(true)}>
          {t('Remove')}
        </button>
      )}
    </div>
  );
}

function ElevenKey({ saved, busy, act }: { saved: boolean; busy: boolean; act: Act }) {
  const [key, setKey] = useState('');
  return (
    <section>
      <h3>{t('Calls, with ElevenLabs')}</h3>
      {saved ? (
        <SavedKey busy={busy} onForget={() => void act(phoneApi.forgetEleven)}>
          {t('The key is in Ava’s vault.')}
        </SavedKey>
      ) : (
        <form
          className="setup"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => phoneApi.saveEleven(key)).then((ok) => ok && setKey(''));
          }}
        >
          <p className="muted small">
            {tr('ElevenLabs gives Ava her voice on the phone, and calls from your Twilio number. In <a>your ElevenLabs account</a>, link this number, without giving it an agent, then create an API key with two rights only: “Write” on ElevenAgents and “Read” on Voices.', { a: (x) => <a href="https://elevenlabs.io/app/agents/phone-numbers" target="_blank" rel="noreferrer">{x}</a> })}
          </p>
          <div className="row form-pair with-action">
            <label className="field">
              <span>{t('ElevenLabs API key')}</span>
              <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} required minLength={10} />
            </label>
            <button className="primary" disabled={busy || !key.trim()}>{t('Save')}</button>
          </div>
        </form>
      )}
    </section>
  );
}

function TwilioKey({ account, busy, act }: { account: string | null; busy: boolean; act: Act }) {
  const [form, setForm] = useState({ account: '', key: '', secret: '' });
  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });
  return (
    <section>
      <h3>{t('SMS, with Twilio')}</h3>
      {account ? (
        <>
          <SavedKey busy={busy} onForget={() => void act(phoneApi.forgetTwilio)}>
            {tr('Account <code>{account}</code>. The key is in Ava’s vault.', { account: `${account.slice(0, 6)}…${account.slice(-4)}`, code: (x) => <code>{x}</code> })}
          </SavedKey>
          {/* Not shown here: no right of a restricted key reads the balance, and a key that can do more is not worth it. */}
          <p className="muted small">{tr('Your balance is in <a>the Twilio console</a>, under “Billing”.', { a: (x) => <a href="https://console.twilio.com/" target="_blank" rel="noreferrer">{x}</a> })}</p>
        </>
      ) : (
        <form
          className="setup"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => phoneApi.saveTwilio(form)).then((ok) => ok && setForm({ account: '', key: '', secret: '' }));
          }}
        >
          <p className="muted small">
            {tr('In <a>the Twilio console</a>, under “API keys & auth tokens”, create a restricted API key with these rights only: Messaging → Messages (read, list, create) and Voice → Calls (read, for the cost of each call). Ava never asks for the main token of the account.', { a: (x) => <a href="https://console.twilio.com/" target="_blank" rel="noreferrer">{x}</a> })}
          </p>
          <div className="row form-pair">
            <label className="field">
              <span>{t('Account SID')}</span>
              <input value={form.account} onChange={(e) => set({ account: e.target.value })} placeholder="AC…" autoComplete="off" required />
            </label>
            <label className="field">
              <span>{t('API key SID')}</span>
              <input value={form.key} onChange={(e) => set({ key: e.target.value })} placeholder="SK…" autoComplete="off" required />
            </label>
            <label className="field">
              <span>{t('Secret of the key')}</span>
              <input type="password" value={form.secret} onChange={(e) => set({ secret: e.target.value })} autoComplete="off" required minLength={10} />
            </label>
          </div>
          <div className="row">
            <button className="primary" disabled={busy}>{t('Save')}</button>
          </div>
        </form>
      )}
    </section>
  );
}

function SettingsForm({ view, account, busy, onSave }: { view: PhoneView; account?: PhoneAccount; busy: boolean; onSave: (settings: PhoneSettings) => void }) {
  const [form, setForm] = useState(view.settings);
  const set = (patch: Partial<PhoneSettings>) => setForm((f) => ({ ...f, ...patch }));
  const speaks = (voice: PhoneAccount['voices'][number]) => voice.languages.find((l) => l.language.startsWith(form.language));
  const voices = account?.voices ?? [];
  const groups = [
    { label: t('Checked in {language}', { language: spokenName(form.language) }), voices: voices.filter(speaks) },
    { label: t('Other voices'), voices: voices.filter((v) => !speaks(v)) },
  ].filter((g) => g.voices.length > 0);
  const number = account?.numbers.find((n) => n.id === form.numberId);
  const voice = voices.find((v) => v.id === form.voiceId);
  // In the language of the calls when there is one: the main recording of many voices is in English.
  const sample = voice && (speaks(voice)?.sample ?? voice.sample);
  return (
    <form
      className="panel form compact-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ ...form, smsSender: form.smsSender?.trim() || null });
      }}
    >
      {view.eleven && (
        <>
          <div className="row form-pair">
            <label className="field">
              <span>{t('Number Ava calls from')}</span>
              <select
                value={form.numberId ?? ''}
                onChange={(e) => {
                  const chosen = account?.numbers.find((n) => n.id === e.target.value);
                  // The country of the number is the first one to allow.
                  const countries = form.countries.length === 0 && chosen?.country ? [chosen.country] : form.countries;
                  set({ numberId: chosen?.id ?? null, number: chosen?.number ?? null, countries });
                }}
              >
                <option value="">{account && account.numbers.length === 0 ? t('No number linked at ElevenLabs') : t('Choose…')}</option>
                {form.numberId && !number && <option value={form.numberId}>{form.number}</option>}
                {account?.numbers.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label && n.label !== n.number ? `${n.readable} (${n.label})` : n.readable}
                  </option>
                ))}
              </select>
            </label>
            <label className="field narrow">
              <span>{t('Language of the calls')}</span>
              <select value={form.language} onChange={(e) => set({ language: e.target.value })}>
                {[...new Set([language(), ...SPOKEN, form.language])].map((code) => (
                  <option key={code} value={code}>
                    {spokenName(code)}
                  </option>
                ))}
              </select>
            </label>
            <div className="field">
              <label htmlFor="phone-voice">{t('Voice')}</label>
              <div className="phone-voice">
                <select id="phone-voice" value={form.voiceId ?? ''} onChange={(e) => set({ voiceId: e.target.value || null, voiceName: voices.find((v) => v.id === e.target.value)?.name ?? null })}>
                  <option value="">{t('Choose…')}</option>
                  {form.voiceId && !voices.some((v) => v.id === form.voiceId) && <option value={form.voiceId}>{form.voiceName ?? form.voiceId}</option>}
                  {groups.map((group) => (
                    <optgroup key={group.label} label={group.label}>
                      {group.voices.map((v) => {
                        const accent = speaks(v)?.accent;
                        return (
                          <option key={v.id} value={v.id}>
                            {accent ? `${v.name} (${accent})` : v.name}
                          </option>
                        );
                      })}
                    </optgroup>
                  ))}
                </select>
                {/* Another voice or language: another recording, and the one being played stops. */}
                {sample && <VoiceSample key={sample} url={sample} />}
              </div>
            </div>
          </div>
          {number?.answeredBy && (
            <p className="muted small">{t('At ElevenLabs, the agent “{name}” answers whoever calls this number. Ava never answers: to be called back yourself, remove this agent and forward the number to your phone, in Twilio.', { name: number.answeredBy.name })}</p>
          )}
          <p className="muted small">
            {tr('A voice of <a>the ElevenLabs library</a> appears here once you add it to your voices. Check its accent: “canadian” and “parisian” are both French. “Listen” plays its recording, for free: on the phone, the sound is less clear.', { a: (x) => <a href="https://elevenlabs.io/app/voice-library" target="_blank" rel="noreferrer">{x}</a> })}
          </p>
          <div className="row form-pair">
            <label className="field">
              <span>{t('First words of every call')}</span>
              <input value={form.introduction} onChange={(e) => set({ introduction: e.target.value })} placeholder={t('Hello, I am Camille’s AI assistant.')} maxLength={200} />
            </label>
            <label className="field narrow">
              <span>{t('Minutes per call, at most')}</span>
              <input type="number" min={1} max={30} value={form.maxMinutes} onChange={(e) => set({ maxMinutes: Number(e.target.value) })} required />
            </label>
          </div>
          <p className="muted small">{t('Say who is calling, and that it is an AI: the person must know they are talking to a machine. The agent then says why it is calling.')}</p>
        </>
      )}
      {view.twilio && (
        <>
          <div className="row form-pair">
            <label className="field narrow">
              <span>{t('Sender of the SMS')}</span>
              <input value={form.smsSender ?? ''} onChange={(e) => set({ smsSender: e.target.value })} placeholder="Camille" maxLength={20} />
            </label>
            <label className="field">
              <span>{t('Added at the end of every SMS (optional)')}</span>
              <input value={form.smsSignature} onChange={(e) => set({ smsSignature: e.target.value })} placeholder={t('To answer me: 555 0100')} maxLength={120} />
            </label>
          </div>
          <p className="muted small">{t('A name of 11 characters at most, without accents: nobody can answer it, so give your own number at the end. Or one of your Twilio numbers that can send SMS, where names are not allowed (the United States, for example).')}</p>
        </>
      )}
      <fieldset className="phone-countries">
        <legend>{t('Countries Ava may call and write to')}</legend>
        {view.countries.map(({ code, name }) => (
          <label key={code} className="check">
            <input
              type="checkbox"
              checked={form.countries.includes(code)}
              onChange={(e) => set({ countries: e.target.checked ? [...form.countries, code] : form.countries.filter((c) => c !== code) })}
            />
            <span>{name}</span>
          </label>
        ))}
      </fieldset>
      <div className="row form-pair">
        <label className="field narrow">
          <span>{t('Your number')}</span>
          <input type="tel" value={form.ownNumber} onChange={(e) => set({ ownNumber: e.target.value })} placeholder={t('+1 555 0100')} autoComplete="tel" maxLength={30} />
        </label>
      </div>
      <p className="muted small">{t('Your agents then know where to reach you: ask them to “send me an SMS” or to “call me”.')}</p>
      {view.twilio && form.ownNumber.trim() && (
        <div className="phone-direct">
          <label className="check">
            <input type="checkbox" checked={form.smsToMe} onChange={(e) => set({ smsToMe: e.target.checked })} />
            <span>{t('Send me SMS without my approval')}</span>
          </label>
          <p className="muted small">{t('From every agent that has the Phone pack, even on a schedule, and only to this number. Beyond {n} SMS a day, they wait for your approval.', { n: view.freeSmsPerDay })}</p>
        </div>
      )}
      <fieldset className="phone-contacts">
        <legend>{t('Contacts')}</legend>
        {form.contacts.map((contact, i) => {
          const edit = (patch: Partial<typeof contact>) => set({ contacts: form.contacts.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
          return (
            <div key={i} className="phone-contact">
              <input aria-label={t('Name')} value={contact.name} onChange={(e) => edit({ name: e.target.value })} placeholder="Camille" maxLength={80} required />
              <input aria-label={t('Number')} type="tel" value={contact.number} onChange={(e) => edit({ number: e.target.value })} placeholder={t('+1 555 0100')} minLength={3} maxLength={30} required />
              <button type="button" className="ghost" aria-label={t('Remove {name}', { name: contact.name || t('this contact') })} onClick={() => set({ contacts: form.contacts.filter((_, j) => j !== i) })}>
                {t('Remove')}
              </button>
            </div>
          );
        })}
        <div className="row">
          <button type="button" disabled={form.contacts.length >= 50} onClick={() => set({ contacts: [...form.contacts, { name: '', number: '' }] })}>
            {t('Add a contact')}
          </button>
        </div>
        <p className="muted small">{t('Ava can then call them and write to them by their name.')}</p>
      </fieldset>
      <div className="phone-direct">
        <label className="check">
          <input type="checkbox" checked={form.directChat} onChange={(e) => set({ directChat: e.target.checked })} />
          <span>{t('Call and write without my approval when I ask for it in the chat')}</span>
        </label>
        <p className="muted small">
          {t('You have 5 seconds to cancel. It takes a message you typed, with the number or the name of a contact (nothing more for your own number). Ava still waits for your approval by voice, for a scheduled agent, and once the conversation has read something from outside (a web page, an email, a file, another agent).')}
        </p>
        {view.eleven && form.directChat && (
          <>
            <label className="check">
              <input type="checkbox" checked={form.anyChatCall} onChange={(e) => set({ anyChatCall: e.target.checked })} />
              <span>{t('In the chat, never wait for my approval to call')}</span>
            </label>
            <p className="muted small">
              {t('Even if the number is not in your messages, and after a web page, an email or a file. A trapped page could then make Ava call a stranger and tell them what she knows: watch the 5 seconds. Calls only: the SMS keep the rule above. By voice and for a scheduled agent, Ava still waits for your approval.')}
            </p>
          </>
        )}
        <p className="muted small">{t('Some countries only allow automated calls from certain numbers, or not at all: check the rules of yours first.')}</p>
      </div>
      <div className="row form-pair with-action">
        <label className="field narrow">
          <span>{t('Budget per month, in dollars')}</span>
          <input type="number" min={1} max={1000} step="any" value={form.monthlyBudget} onChange={(e) => set({ monthlyBudget: Number(e.target.value) })} required />
        </label>
        <p className="muted small">{t('{spent} spent this month. Once the budget is reached, calls and SMS wait. The rent of the number is not counted.', { spent: usd(view.spent) })}</p>
      </div>
      <div className="row">
        <button className="primary" disabled={busy}>
          {busy ? t('One moment…') : t('Save')}
        </button>
        <span className="muted small">
          {[view.eleven && view.missing.calls && t('Calls: {missing} is missing.', { missing: view.missing.calls }), view.twilio && view.missing.sms && t('SMS: {missing} is missing.', { missing: view.missing.sms })].filter(Boolean).join(' ')}
        </span>
      </div>
    </form>
  );
}

/** Plays the recording ElevenLabs provides with a voice: no call, nothing billed. */
function VoiceSample({ url }: { url: string }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => () => audio.current?.pause(), []);

  function toggle() {
    if (playing) return audio.current?.pause();
    setFailed(false);
    const player = (audio.current ??= new Audio(url));
    player.onplay = () => setPlaying(true);
    player.onpause = () => setPlaying(false); // also at the end
    player.currentTime = 0;
    player.play().catch((e: Error) => {
      // Stopped before it started: not a failure.
      if (e.name === 'AbortError') return;
      audio.current = null; // the next try downloads it again
      setPlaying(false);
      setFailed(true);
    });
  }
  return (
    <>
      <button type="button" onClick={toggle}>
        {playing ? t('Stop') : t('Listen')}
      </button>
      {failed && <p className="muted small" role="alert">{t('This recording could not be played.')}</p>}
    </>
  );
}

function Tests({ view, busy, act }: { view: PhoneView; busy: boolean; act: Act }) {
  // Your own number, once saved: another one can still be typed.
  const [typed, setTo] = useState<string>();
  const to = typed ?? view.settings.ownNumber;
  return (
    <section>
      <h3>{t('Try it on your own phone')}</h3>
      <div className="row form-pair with-action">
        <label className="field narrow">
          <span>{t('Your number')}</span>
          <input type="tel" value={to} onChange={(e) => setTo(e.target.value)} placeholder={t('+1 555 0100')} autoComplete="tel" />
        </label>
        <span className="row">
          {!view.missing.calls && (
            <button disabled={busy || !to.trim()} onClick={() => void act(() => phoneApi.testCall(to), t('Your phone is about to ring.'))}>
              {t('Call me')}
            </button>
          )}
          {!view.missing.sms && (
            <button disabled={busy || !to.trim()} onClick={() => void act(() => phoneApi.testSms(to), t('SMS sent.'))}>
              {t('Send me an SMS')}
            </button>
          )}
        </span>
      </div>
      <p className="muted small">{t('A test is real: it is billed like any other call or SMS.')}</p>
    </section>
  );
}

function Recent({ view }: { view: PhoneView }) {
  return (
    <>
      {view.calls.length > 0 && (
        <section>
          <h3>{t('Last calls')}</h3>
          <ul className="phone-recent">
            {view.calls.map((call) => (
              <li key={call.id}>
                <span className={`badge ${callTone(call)}`}>{call.outcome}</span>
                <span>
                  <a href={`#/calls/${call.id}`}>{call.callee}</a> <span className="muted small" title={dateTime(call.started_at)}>{ago(call.started_at)}{call.cost > 0 && ` · ${usd(call.cost)}`}</span>
                  {(call.summary ?? call.error) && <p className="muted small">{call.summary ?? call.error}</p>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {view.sms.length > 0 && (
        <section>
          <h3>{t('Last SMS')}</h3>
          <ul className="phone-recent">
            {view.sms.map((sms) => (
              <li key={sms.id}>
                <span className={`badge ${SMS_STATUS[sms.status][1]}`}>{SMS_STATUS[sms.status][0]}</span>
                <span>
                  {sms.readable} <span className="muted small" title={dateTime(sms.sent_at)}>{ago(sms.sent_at)}{sms.cost ? ` · ${usd(sms.cost)}` : ''}{sms.parts > 1 && ` · ${t('billed as {n} SMS', { n: sms.parts })}`}</span>
                  <p className="muted small">{sms.error ?? sms.text}</p>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
