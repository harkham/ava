// Settings: one page in five groups. What changes in one gesture (theme, quiet hours, logs) is directly on its line;
// the rest unfolds. Each group says whether it applies to this device or to all of Ava.
import { BuildInfo, HOW_TO_UPDATE } from '../version';
import { useEffect, useState, type ReactNode } from 'react';
import { api, backupApi, chatApi, pushApi, settingsApi, activityApi, voiceApi, type ApiKeyStatus, type ElevenSpeech, type Personality, type Provider, type PushTopic } from '../api';
import { ago, chooseTheme, dateTime, decimal, ErrorBox, Icon, LanguageSelect, PALETTES, PROVIDERS, Setting, SettingsGroups, Toggle, usd, useData, usePalette, useSaver, useTheme, type Palette, type RowState, type SettingsGroup, type Theme } from '../lib';
import { UncheckedWithModel } from '../corrections';
import { isOwnModel, ModelOptions, modelName } from '../models';
import { ModelServerRows, WebNotice } from '../model-servers';
import { currentSubscription, deviceIdOf, deviceLabel, pushSupported, subscribe, useInstall } from '../push';
import { useDeviceVoices, useServerVoices } from '../speech';
import { listensOnOpen, setListensOnOpen, useVoicePrefs, VoiceFields, voiceSummary, voiceSupported } from '../voice';
import { rememberLanguage, t, tn, tr } from '../language';

/** section: the group to show on arrival (#/settings/data, the link of a backup notification). */
export function SettingsPage({ section, onChange }: { section?: string; onChange: () => void }) {
  const groups: SettingsGroup[] = [
    {
      id: 'appearance',
      label: t('Appearance'),
      icon: 'sun',
      scope: t('On this device'),
      content: (
        <>
          <ThemeRow />
          <PaletteRow />
          <AppRow />
        </>
      ),
    },
    {
      id: 'ava',
      label: 'Ava',
      icon: 'agents',
      scope: t('How she talks to you'),
      content: (
        <>
          <LanguageRow />
          <PersonalityRow />
          <VoiceRow />
          {voiceSupported && <ListenRow />}
        </>
      ),
    },
    {
      id: 'notifications',
      label: t('Notifications'),
      icon: 'bell',
      scope: t('What notifies you, and when'),
      content: (
        <>
          <DeviceRows />
          <QuietRows />
        </>
      ),
    },
    {
      id: 'data',
      label: t('Models and data'),
      icon: 'key',
      scope: t('For all devices'),
      content: (
        <>
          <ModelsRows onChange={onChange} />
          <BackupRow />
          <JournalRow />
          <UpdatesRow />
        </>
      ),
    },
    { id: 'security', label: t('Security'), icon: 'lock', scope: t('Your sign-in to Ava'), content: <SecurityRows /> },
  ];

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>{t('Settings')}</h1>
          <BuildInfo />
        </div>
      </header>
      <SettingsGroups groups={groups} section={section} path="/settings" />
    </>
  );
}

// ---- Appearance

const THEMES: Array<[Theme | null, string]> = [
  [null, t('System')],
  ['light', t('Light')],
  ['dark', t('Dark')],
];

function ThemeRow() {
  const [theme, , choice] = useTheme();
  return (
    <Setting
      id="setting-theme"
      name={t('Theme')}
      info={choice ? t('Always {extra}', { extra: choice === 'dark' ? t('dark') : t('light') }) : t('Follows this device: {extra} right now', { extra: theme === 'dark' ? t('dark') : t('light') })}
      control={
        <div className="agent-filters" role="group" aria-label={t('Theme')}>
          {THEMES.map(([value, label]) => (
            <button key={label} type="button" aria-pressed={choice === value} onClick={() => chooseTheme(value)}>
              {label}
            </button>
          ))}
        </div>
      }
    />
  );
}

function PaletteRow() {
  const [palette, choose] = usePalette();
  return (
    <div className="setting">
      <div className="setting-line">
        <span className="setting-text">
          <strong>{t('Palette')}</strong>
          <span>{PALETTES[palette].detail}</span>
        </span>
      </div>
      <fieldset className="setting-detail palette-choice">
        <legend className="sr-only">{t('Interface palette')}</legend>
        {(Object.keys(PALETTES) as Palette[]).map((id) => (
          <label key={id} className={`palette-option${palette === id ? ' chosen' : ''}`} title={PALETTES[id].detail}>
            <input type="radio" className="sr-only" name="palette" checked={palette === id} onChange={() => choose(id)} />
            <span className="palette-swatches" aria-hidden>
              <span style={{ background: PALETTES[id].fond }} />
              <span style={{ background: PALETTES[id].accent }} />
              <span style={{ background: PALETTES[id].second }} />
            </span>
            {PALETTES[id].label}
          </label>
        ))}
      </fieldset>
    </div>
  );
}

/** The app on the home screen. */
function AppRow() {
  const install = useInstall();
  const info = install.installed
    ? t('Installed: Ava opens like an app')
    : install.canInstall
      ? t('An icon on the home screen, and Ava opens full screen')
      : t('To install it, open the browser menu, then “Add to Home screen”');
  return (
    <Setting
      id="setting-app"
      name={t('App')}
      info={info}
      state={install.installed ? 'ok' : 'neutre'}
      control={install.canInstall && !install.installed ? <button onClick={() => void install.install()}>{t('Install')}</button> : <span />}
    />
  );
}

// ---- Ava

/** Ready-made styles: one click fills in the text, which you can then adjust. */
const STYLES: Array<{ name: string } & Personality> = [
  {
    name: t('Direct'),
    ecrit: t('Get straight to the point: the answer first, then only the useful detail. No pleasantries, no conclusion.'),
    oral: t('One sentence, the answer first, with nothing around it.'),
  },
  {
    name: t('Warm'),
    ecrit: t('Warm and encouraging, with a personal touch when it comes naturally, without overdoing it.'),
    oral: t('The tone of a friend answering with a smile, in one or two sentences.'),
  },
  {
    name: t('Deadpan'),
    ecrit: t('A touch of deadpan humor when the subject allows, never at the expense of the answer.'),
    oral: t('A short answer, with a touch of deadpan humor when the subject allows.'),
  },
  {
    name: t('Butler'),
    ecrit: t('The tone of a stylish butler: polite, composed, a little ceremonious. Address me formally.'),
    oral: t('Like a stylish butler: polite and composed, in one sentence. Address me formally.'),
  },
];
const PERSONALITY_FIELDS = [
  { key: 'ecrit', label: t('In writing, in the chat'), placeholder: t('Empty: the tone of her role (direct, concise, informal).') },
  { key: 'oral', label: t('Out loud, in a voice conversation'), placeholder: t('Empty: one sentence, the answer first.') },
] as const;

/** The name of the ready-made style that the text uses as is, “custom” if it was written or adjusted. */
function personalityLabel(text: string, key: keyof Personality): string {
  if (!text) return t('default');
  return STYLES.find((style) => style[key] === text)?.name ?? t('custom');
}

/** Ava's language, a single one for the whole server. The page is reloaded: its texts are read at startup. */
function LanguageRow() {
  const { busy, run, feedback } = useSaver(() => undefined);
  return (
    <Setting
      id="setting-language"
      name={t('Language')}
      info={feedback || t('The interface, notifications and what your agents write to you, on all your devices')}
      control={
        <LanguageSelect
          label={t('Language')}
          disabled={busy}
          onChange={(choice) =>
            void run(async () => {
              await settingsApi.saveLanguage(choice);
              rememberLanguage(choice);
              location.reload();
            }, '')
          }
        />
      }
    />
  );
}

/** Ava's personality, in writing and in speech: kept on the server, it applies to all devices. */
function PersonalityRow() {
  const { data, reload } = useData(chatApi.personality, []);
  const [draft, setDraft] = useState<Personality>();
  const { busy, run, feedback } = useSaver(() => undefined);
  if (!data) return null;
  const current = draft ?? data;
  const changed = current.ecrit.trim() !== data.ecrit || current.oral.trim() !== data.oral;
  const edit = (patch: Partial<Personality>) => setDraft({ ...current, ...patch });
  const save = () =>
    run(async () => {
      await chatApi.savePersonality(current);
      await reload();
      setDraft(undefined);
    }, t('Saved: it applies from your next message.'));

  return (
    <Setting
      id="setting-personality"
      name={t('Personality')}
      info={t('In writing: {written} · Out loud: {spoken}', { written: personalityLabel(data.ecrit, 'ecrit'), spoken: personalityLabel(data.oral, 'oral') })}
    >
      {PERSONALITY_FIELDS.map(({ key, label, placeholder }) => (
        <div className="personality-field" key={key}>
          <label className="field">
            <span>{label}</span>
            <textarea rows={3} maxLength={2000} placeholder={placeholder} value={current[key]} onChange={(e) => edit({ [key]: e.target.value })} />
          </label>
          <div className="row personality-styles" role="group" aria-label={t('Ready-made styles, {label}', { label: label.toLowerCase() })}>
            {STYLES.map((style) => (
              <button
                key={style.name}
                type="button"
                className="small-button"
                aria-pressed={current[key] === style[key]}
                onClick={() => edit({ [key]: style[key] })}
              >
                {style.name}
              </button>
            ))}
          </div>
        </div>
      ))}
      <p className="muted small">{t('A style fills in the text: adjust it to your taste. Leave everything empty and Ava keeps the tone of her role.')}</p>
      <div className="row">
        <button className="primary" disabled={!changed || busy} onClick={save}>
          {busy ? t('Saving…') : t('Save')}
        </button>
        {changed && (
          <button className="ghost" disabled={busy} onClick={() => setDraft(undefined)}>
            {t('Cancel')}
          </button>
        )}
        {feedback}
      </div>
    </Setting>
  );
}

/** The voice of the voice conversation: the choice applies to this device, the keys to all. */
function VoiceRow() {
  const voices = useDeviceVoices();
  const [server, reloadServer] = useServerVoices();
  const { data: eleven, reload: reloadEleven } = useData(voiceApi.eleven, []);
  const [prefs, update] = useVoicePrefs();
  return (
    <Setting id="setting-voice" name={t('Voice')} info={t('{prefs}, on this device', { prefs: voiceSummary(prefs, voices, server, eleven?.voices) })}>
      <VoiceFields prefs={prefs} voices={voices} server={server} eleven={eleven?.voices} onChange={update} onTried={() => void reloadEleven()} />
      <GoogleVoiceKey onChange={reloadServer} />
      {eleven && <ElevenVoices speech={eleven} onChange={() => void reloadEleven()} />}
    </Setting>
  );
}

/** The voice conversation starts by itself when the installed app opens: for this device. */
function ListenRow() {
  const { installed } = useInstall();
  const [on, setOn] = useState(listensOnOpen);
  const { busy, run, feedback } = useSaver(() => setOn(listensOnOpen()));
  return (
    <Setting
      id="setting-listen"
      name={t('Listen on opening')}
      info={installed ? t('Opening Ava starts the voice conversation, on this device') : t('In the installed app only: install Ava on this device first')}
      tip={t('When you open Ava from her icon, or come back to the Chat after more than a minute. A message you started is left alone. A voice assistant that opens apps can then do it for you, without touching the screen.')}
      control={<Toggle label={t('Listen on opening')} checked={on && installed} disabled={busy || !installed} onChange={(next) => void run(() => setListensOnOpen(next), '')} />}
    >
      {feedback}
    </Setting>
  );
}

/**
 * The Google key of the Chirp 3 HD voices, for all devices: checked by asking Google for the list of its voices,
 * encrypted in the vault, never shown again.
 */
function GoogleVoiceKey({ onChange }: { onChange: () => void }) {
  const { data: status, reload } = useData(voiceApi.googleKey, []);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();

  async function act(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setMessage(undefined);
    try {
      await action();
      setMessage({ ok: true, text: success });
      setKey('');
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
    await reload();
    onChange();
  }
  const save = () => act(() => voiceApi.saveGoogleKey(key), t('Key checked and saved: Google’s voices are in the list above.'));

  if (!status) return null;
  return (
    <div className="voice-source">
      <p className="small">
        {tr('<strong>Google voices</strong>, for all devices: {extra}', { strong: (x) => <strong>{x}</strong>, extra: status.configured ? t('key saved in the vault.') : t('the most natural ones, with a Google API key.') })}
      </p>
      {!status.configured && (
        <>
          <label className="field">
            <span>{t('Google API key (Text-to-Speech)')}</span>
            <input
              type="password"
              autoComplete="off"
              placeholder="AIza…"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && key && save()}
            />
          </label>
          <p className="muted small">
            {t('In the Google Cloud console, enable the Cloud Text-to-Speech API: billing must be enabled, but the first million characters per month is free. Then create an API key restricted to this API. Ava checks it by asking for the available voices, then encrypts it in the vault.')}
          </p>
        </>
      )}
      {message && (message.ok ? <p className="success-box">{message.text}</p> : <ErrorBox message={message.text} />)}
      <div className="row">
        {status.configured ? (
          <button className="ghost" disabled={busy} onClick={() => act(() => voiceApi.deleteGoogleKey(), t('Key removed from the vault.'))}>
            {t('Remove the key')}
          </button>
        ) : (
          <button className="primary" disabled={!key || busy} onClick={save}>
            {busy ? t('Checking…') : t('Check and save')}
          </button>
        )}
      </div>
    </div>
  );
}

/** The ElevenLabs voices: the key, shared with the calls, and what they may cost in a month. */
function ElevenVoices({ speech, onChange }: { speech: ElevenSpeech; onChange: () => void }) {
  const [key, setKey] = useState('');
  const [budget, setBudget] = useState(speech.budget);
  const { busy, run, feedback } = useSaver(onChange);
  const strong = (x: ReactNode) => <strong>{x}</strong>;
  return (
    <form
      className="voice-source"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          if (speech.configured) return voiceApi.saveElevenBudget(budget);
          await voiceApi.saveElevenKey(key);
          setKey('');
        });
      }}
    >
      {speech.configured ? (
        <>
          <p className="small">
            {tr('<strong>ElevenLabs voices</strong>, for all devices: with the key of <a>Tools → Phone</a>, which needs the “Text to Speech” right for this.', { strong, a: (x) => <a href="#/tools">{x}</a> })}
          </p>
          <ErrorBox message={speech.error ?? undefined} />
          <div className="row form-pair with-action">
            <label className="field narrow">
              <span>{t('Budget per month, in dollars')}</span>
              <input type="number" min={1} max={1000} step="any" value={budget} onChange={(e) => setBudget(Number(e.target.value))} required />
            </label>
            <button disabled={busy || budget === speech.budget}>{t('Save')}</button>
          </div>
          <p className="muted small">
            {t('{spent} spent this month, by Ava’s estimate ($0.04 per 1,000 characters, about a minute of speech). Once the budget is reached, Google’s voice takes over, or the device’s. The calls have their own budget.', { spent: usd(speech.spent) })}
          </p>
        </>
      ) : (
        <>
          <p className="small">{tr('<strong>ElevenLabs voices</strong>, for all devices: your own voices, billed by ElevenLabs.', { strong })}</p>
          <label className="field">
            <span>{t('ElevenLabs API key')}</span>
            <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} required minLength={10} />
          </label>
          <p className="muted small">
            {tr('In <a>your ElevenLabs account</a>, create an API key with two rights only: “Text to Speech” and “Read” on Voices. About $0.04 per 1,000 characters read, a minute of speech. The same key is used for the calls.', { a: (x) => <a href="https://elevenlabs.io/app/developers/api-keys" target="_blank" rel="noreferrer">{x}</a> })}
          </p>
          <div className="row">
            <button className="primary" disabled={busy || !key.trim()}>
              {busy ? t('Checking…') : t('Check and save')}
            </button>
          </div>
        </>
      )}
      <p className="muted small">{t('With the free plan of ElevenLabs, only its default voices can read the chat, not those of its library, even if your calls use one.')}</p>
      {feedback}
    </form>
  );
}

// ---- Notifications

/** The notifications of this device, then the other subscribed devices. */
function DeviceRows() {
  const { data: info, reload } = useData(pushApi.info, []);
  // The identifier of this device if it is subscribed (computed from the browser's subscription).
  const [thisId, setThisId] = useState<string | null>();
  const { busy, run, feedback } = useSaver(() => void reload());

  useEffect(() => {
    void currentSubscription().then(async (sub) => setThisId(sub ? await deviceIdOf(sub.endpoint) : null));
  }, [info]);

  const supported = pushSupported();
  const device = info?.devices.find((d) => d.id === thisId);
  const others = info?.devices.filter((d) => d.id !== thisId) ?? [];
  const blocked = supported && Notification.permission === 'denied' && !device;

  const enable = () =>
    run(async () => {
      const subscription = await subscribe(info!.publicKey);
      await pushApi.register(subscription.toJSON(), deviceLabel());
    }, t('Notifications enabled.'));
  const disable = () =>
    run(async () => {
      await (await currentSubscription())?.unsubscribe();
      if (device) await pushApi.remove(device.id);
      setThisId(null);
    }, t('Notifications disabled.'));
  const toggle = (topic: PushTopic, on: boolean) =>
    device && run(() => pushApi.setTopics(device.id, on ? [...device.topics, topic] : device.topics.filter((t) => t !== topic)));

  const [state, summary]: [RowState, string] = !supported
    ? ['neutre', t('This browser does not support them. On Android, open Ava in Chrome')]
    : blocked
      ? ['bad', t('Blocked by the browser: allow them in the site settings (to the left of the address)')]
      : !device
        ? ['neutre', t('Decisions to make, answers, errors: end-to-end encrypted')]
        : device.last_error
          ? ['bad', t('Last send failed: {last_error}', { last_error: device.last_error })]
          : ['ok', t('Enabled on {label}', { label: device.label })];

  return (
    <>
      <Setting
        id="setting-notifications"
        name={t('On this device')}
        state={state}
        info={summary}
        control={
          supported && !blocked ? (
            <Toggle
              label={t('Notifications on this device')}
              checked={!!device}
              disabled={busy || !info || thisId === undefined}
              onChange={(on) => void (on ? enable() : disable())}
            />
          ) : (
            <span />
          )
        }
      >
        {device ? (
          <>
            <div className="topic-list">
              {info!.topics.map((topic) => (
                <label key={topic.id} className="check">
                  <input type="checkbox" checked={device.topics.includes(topic.id)} disabled={busy} onChange={(e) => toggle(topic.id, e.target.checked)} />
                  <span>{topic.label}</span>
                </label>
              ))}
            </div>
            <div className="row">
              <button disabled={busy} onClick={() => run(() => pushApi.test(device.id), t('Sent: it should arrive within a few seconds.'))}>
                {t('Send a test')}
              </button>
              {feedback}
            </div>
          </>
        ) : (
          feedback
        )}
      </Setting>

      <Setting
        id="setting-phone"
        name={t('Add a phone')}
        info={t('A code to scan with its camera, then two taps')}
        control={<a className="button" href="#/start/phone">{t('Add')}</a>}
      />

      {others.length > 0 && (
        <Setting id="setting-devices" name={t('Other devices')} info={others.map((d) => d.label).join(', ')}>
          <ul className="device-list">
            {others.map((d) => (
              <li key={d.id}>
                <span>
                  <strong>{d.label}</strong>
                  <small className={d.last_error ? 'bad-text' : 'muted'}>
                    {d.last_error ? t('Failing: {last_error}', { last_error: d.last_error }) : d.last_success_at ? t('Last notification {last_success_at}', { last_success_at: ago(d.last_success_at) }) : t('Added {created_at}', { created_at: ago(d.created_at) })}
                  </small>
                </span>
                <button className="ghost" disabled={busy} onClick={() => run(() => pushApi.remove(d.id), t('Device removed.'))}>
                  {t('Remove')}
                </button>
              </li>
            ))}
          </ul>
          {feedback}
        </Setting>
      )}
    </>
  );
}

/** The message of the day, the quiet hours and the grouping: for all devices. */
function QuietRows() {
  const { data, reload } = useData(activityApi.notificationPrefs, []);
  const { busy, run, feedback } = useSaver(() => void reload());
  if (!data) return null;
  const { quiet, group, daily } = data;
  const save = (patch: Partial<typeof data>) => run(() => activityApi.saveNotificationPrefs({ quiet, group, daily, ...patch }), '');
  return (
    <>
      <Setting
        id="setting-daily"
        name={t('Message of the day')}
        info={tr('What is new and what is waiting for you, in one notification. Nothing is sent if there is nothing to say. <a>See it</a>', { a: (x) => <a href="#/daily">{x}</a> })}
        control={<Toggle label={t('Message of the day')} checked={!!daily} disabled={busy} onChange={(on) => save({ daily: on ? '07:30' : null })} />}
      >
        {daily ? (
          <div className="row setting-hours">
            <label>
              <span>{t('At')}</span>
              <input type="time" value={daily} disabled={busy} onChange={(e) => e.target.value && save({ daily: e.target.value })} />
            </label>
          </div>
        ) : null}
      </Setting>
      <Setting
        id="setting-quiet"
        name={t('Quiet hours')}
        state={data.quietNow ? 'honey' : 'neutre'}
        info={
          data.quietNow
            ? t('Right now, until {to}. Decisions and urgent messages still get through', { to: quiet!.to })
            : t('Decisions and urgent messages still get through; the rest arrives in one summary at the end')
        }
        control={<Toggle label={t('Quiet hours')} checked={!!quiet} disabled={busy} onChange={(on) => save({ quiet: on ? { from: '22:00', to: '07:00' } : null })} />}
      >
        {quiet ? (
          <div className="row setting-hours">
            <label>
              <span>{t('From##time')}</span>
              <input type="time" value={quiet.from} disabled={busy} onChange={(e) => e.target.value && save({ quiet: { ...quiet, from: e.target.value } })} />
            </label>
            <label>
              <span>{t('to')}</span>
              <input type="time" value={quiet.to} disabled={busy} onChange={(e) => e.target.value && save({ quiet: { ...quiet, to: e.target.value } })} />
            </label>
          </div>
        ) : null}
      </Setting>
      <Setting
        id="setting-grouping"
        name={t('Group repeats')}
        info={t('The same message coming back within 6 hours is sent only once, and counted')}
        control={<Toggle label={t('Group repeats')} checked={group} disabled={busy} onChange={(on) => save({ group: on })} />}
      >
        {feedback}
      </Setting>
    </>
  );
}

// ---- Models and data

/** The model the agents follow, then the key of each provider, and your own servers. */
function ModelsRows({ onChange }: { onChange: () => void }) {
  const { data: keys, reload: reloadKeys } = useData(settingsApi.apiKeys, []);
  const { data: general, reload: reloadModel } = useData(settingsApi.model, []);
  const { data: overview, reload: reloadModels } = useData(api.overview, []);
  // A key added or removed can change the default model.
  const changed = () => {
    void reloadModels();
    void reloadKeys();
    void reloadModel();
    onChange();
  };
  const { busy, run, feedback } = useSaver(changed);
  // A model without the web, chosen but not confirmed yet.
  const [asked, setAsked] = useState<string>();
  if (!keys || !general || !overview) return null;
  const { model, exceptions, web } = general;
  const save = (next: string) => run(() => settingsApi.saveModel(next).finally(() => setAsked(undefined)), '');
  const choose = (next: string) => (isOwnModel(next) && !isOwnModel(model) ? setAsked(next) : void (setAsked(undefined), save(next)));
  const staying = isOwnModel(model) && web.model ? web.agents : [];
  const used = (id: Provider) =>
    [model, ...(staying.length ? [web.model!] : []), ...exceptions.map((e) => e.model)].some((m) => !isOwnModel(m) && m.startsWith('gpt-') === (id === 'openai'));
  return (
    <>
      <Setting
        id="setting-model"
        name={t('General model')}
        info={
          exceptions.length + staying.length === 0
            ? t('All agents follow it')
            : t('Followed by the agents, except {exceptions}', { exceptions: [...exceptions, ...staying.map((a) => ({ ...a, model: web.model! }))].map((e) => `${e.name} (${modelName(e.model)})`).join(', ') })
        }
        control={
          <select aria-label={t('General model')} value={asked ?? model} disabled={busy} onChange={(e) => choose(e.target.value)}>
            <ModelOptions models={overview.models} current={model} />
          </select>
        }
      >
        {asked && <WebNotice name={modelName(asked)} web={web} busy={busy} onConfirm={() => void save(asked)} onCancel={() => setAsked(undefined)} />}
        {feedback}
        <UncheckedWithModel model={model} />
      </Setting>
      {PROVIDERS.map((provider) => (
        <KeyRow key={provider.id} provider={provider} status={keys[provider.id]} needed={used(provider.id)} onChange={changed} />
      ))}
      <ModelServerRows onChange={changed} />
    </>
  );
}

/** A provider's key: stored in the vault, never shown again. needed: at least one agent uses one of its models. */
function KeyRow({ provider, status, needed, onChange }: { provider: (typeof PROVIDERS)[number]; status: ApiKeyStatus; needed: boolean; onChange: () => void }) {
  const [key, setKey] = useState('');
  const { busy, run, feedback } = useSaver(() => {
    setKey('');
    onChange();
  });
  const missing = status.source === 'aucune';
  const info = {
    interface: t('In the vault{extra}', { extra: status.updatedAt ? t(', since {updatedAt}', { updatedAt: dateTime(status.updatedAt) }) : '' }),
    environnement: t('Read from the server ({env})', { env: provider.env }),
    aucune: needed ? t('No key: the agents that use it cannot work') : t('No key, add one to use its models'),
  }[status.source];
  const save = () => run(() => settingsApi.saveApiKey(provider.id, key), t('Key checked and saved.'));
  return (
    <Setting id={`setting-key-${provider.id}`} name={t('{name} API key', { name: provider.name })} state={!missing ? 'ok' : needed ? 'bad' : 'neutre'} info={info} defaultOpen={missing && needed}>
      <div className="row">
        <input
          className="wide-input"
          type="password"
          autoComplete="off"
          aria-label={missing ? t('Your {name} key', { name: provider.name }) : t('New {name} key', { name: provider.name })}
          placeholder={missing ? provider.example : t('New key ({example})', { example: provider.example })}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && key && !busy && save()}
        />
        <button className="primary" disabled={!key || busy} onClick={save}>
          {busy ? t('Checking…') : missing ? t('Save') : t('Replace')}
        </button>
      </div>
      <p className="muted small">
        {tr('Create it at <a>{site}</a> (API Keys). Ava checks it with a free call, encrypts it, and never shows it again.{x}', { site: provider.site, a: (x) => <a href={provider.url}>{x}</a>, x: provider.id === 'openai' && t(' A ChatGPT subscription is not enough: the API is billed separately.') })}
      </p>
      {!missing && (
        <div className="row">
          <button disabled={busy} onClick={() => run(() => settingsApi.testApiKey(provider.id), t('The active key works.'))}>
            {t('Test the active key')}
          </button>
          {status.source === 'interface' && (
            <button className="ghost" disabled={busy} onClick={() => run(() => settingsApi.deleteApiKey(provider.id), t('Key removed from the vault.'))}>
              {t('Remove this key')}
            </button>
          )}
        </div>
      )}
      {feedback}
    </Setting>
  );
}

const KEEP = [30, 90, 180, 365];

/** How long to keep the technical detail of the logs. */
function JournalRow() {
  const { data, reload } = useData(activityApi.journals, []);
  const { busy, run, feedback } = useSaver(() => void reload());
  if (!data) return null;
  return (
    <Setting
      id="setting-journals"
      name={t('Log detail')}
      info={t('{bytes}. Beyond this duration it is erased for good; reports, costs and the copies kept by your corrections stay', { bytes: megabytes(data.bytes) })}
      control={
        <select
          aria-label={t('Keep log detail for')}
          value={data.days ?? ''}
          disabled={busy}
          onChange={(e) => run(() => activityApi.saveJournals(e.target.value ? Number(e.target.value) : null), '')}
        >
          <option value="">{t('Keep everything')}</option>
          {[...new Set([...KEEP, ...(data.days ? [data.days] : [])])]
            .sort((a, b) => a - b)
            .map((days) => (
              <option key={days} value={days}>
                {t('{days} days', { days })}
              </option>
            ))}
        </select>
      }
    >
      {feedback}
    </Setting>
  );
}

/** A new version of Ava: a daily question to GitHub, never an installation. */
function UpdatesRow() {
  const { data, reload } = useData(activityApi.updates, []);
  const { busy, run, feedback } = useSaver(() => void reload());
  if (!data) return null;
  const { check, available, error, checkedAt, current } = data;
  return (
    <Setting
      id="setting-updates"
      name={t('New versions')}
      info={
        !check ? t('Ava does not tell you about new versions')
        : available ? t('Ava {version} is available.', { version: available.version })
        : error ? t('The last check failed: {error}', { error })
        : checkedAt ? t('Version {current} is the latest, checked {at}', { current, at: ago(checkedAt) })
        : t('Not checked yet')
      }
      state={check && available ? 'honey' : 'neutre'}
      tip={
        <>
          <p>{t('Once a day, Ava asks GitHub for the number of the latest version. She sends nothing about you or your installation.')}</p>
          <p>{t('She never installs anything by herself: the notice on Today links to what is new and to how to update.')}</p>
        </>
      }
      control={<Toggle label={t('Look for new versions')} checked={check} disabled={busy} onChange={(on) => run(() => activityApi.saveUpdates({ check: on }), '')} />}
    >
      {feedback}
      {check && available && (
        <p className="row">
          <a href={available.url} target="_blank" rel="noreferrer">{t('What’s new')}</a>
          <a href={HOW_TO_UPDATE} target="_blank" rel="noreferrer">{t('How to update')}</a>
        </p>
      )}
    </Setting>
  );
}

const megabytes = (bytes = 0) => t('{bytes} MB', { bytes: decimal(bytes / 1024 / 1024) });

/** The nightly backup to a Google Drive folder, encrypted with the vault key. */
function BackupRow() {
  const { data, reload } = useData(backupApi.state, []);
  const [link, setLink] = useState('');
  const { busy, run, feedback } = useSaver(() => {
    setLink('');
    void reload();
  });
  if (!data) return null;

  const { folder, last, lastOk, check } = data;
  const failed = !!last && !last.ok;
  const [state, info]: [RowState, string] = !folder
    ? ['honey', t('None: choose a Google Drive folder')]
    : failed
      ? ['bad', t('Failed {at}', { at: ago(last.at) })]
      : check && !check.ok
        ? ['bad', t('The last one cannot be restored')]
        : data.overdue
          ? ['bad', lastOk ? t('Late: last one {at}', { at: ago(lastOk.at) }) : t('Late: none has been made yet')]
          : last
            ? ['ok', t('Every night, last one {at}', { at: ago(last.at) })]
            : ['honey', t('Every night at 3: not done yet')];

  return (
    <Setting id="setting-backup" name={t('Backup')} state={state} info={info} defaultOpen={state === 'bad'}>
      {!data.googleConnected ? (
        <p className="warning-box">
          {tr('Connect Google Drive first, in <a>Tools</a>.', { a: (x) => <a href="#/tools">{x}</a> })}
        </p>
      ) : (
        failed ? (
          <p className="warning-box">
            {last.error}
            {last.retryAt && <> {t('Ava will try again on {at}.', { at: dateTime(last.retryAt) })}</>}
            {/* What Google answers when the access has expired or was removed: the only remedy is to reconnect. */}
            {last.error?.startsWith('Google OAuth') && (
              <>
                {' '}
                {tr('Google no longer lets Ava in: reconnect Google Drive in <a>Tools</a>.', { a: (x) => <a href="#/tools">{x}</a> })}
              </>
            )}
          </p>
        ) : (
          data.overdue && <p className="warning-box">{t('Ava was probably stopped at 3:00, the time of the backup. Click “Back up now”.')}</p>
        )
      )}
      {folder && (
        <>
          <dl className="setting-facts">
            <dt>{t('Folder')}</dt>
            <dd>{folder.name}</dd>
            {lastOk && (
              <>
                <dt>{failed ? t('Last good one') : t('Last one')}</dt>
                <dd>
                  {dateTime(lastOk.at)}, {megabytes(lastOk.size)}
                </dd>
              </>
            )}
            {check && (
              <>
                <dt>{t('Restore test')}</dt>
                <dd className={check.ok ? undefined : 'bad-text'}>
                  {check.ok
                    ? t('Tested {at}: {agents} agents, {notes} notes, {conversations} conversations and {runs} runs recovered', { at: ago(check.at), agents: check.content!.agents, notes: check.content!.notes, conversations: check.content!.conversations, runs: check.content!.runs })
                    : t('Failed {at}: {error}', { at: ago(check.at), error: check.error })}
                </dd>
              </>
            )}
          </dl>
          <div className="row">
            <button className="primary" disabled={busy || !data.googleConnected} onClick={() => run(() => backupApi.run(), '')}>
              {busy ? t('In progress…') : t('Back up now')}
            </button>
            <button disabled={busy || !data.googleConnected} onClick={() => run(() => backupApi.verify(), '')}>
              {t('Test the restore')}
            </button>
            <button className="ghost" disabled={busy} onClick={() => run(() => backupApi.clearFolder(), t('Backups stopped.'))}>
              {t('Stop backups')}
            </button>
          </div>
        </>
      )}
      <div className="row">
        <input
          className="wide-input"
          aria-label={t('Google Drive folder link')}
          placeholder={folder ? t('Change folder: its Google Drive link') : t('Folder link (drive.google.com/drive/folders/…)')}
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
        <button disabled={!link.trim() || busy} onClick={() => run(() => backupApi.setFolder(link), t('Folder saved.'))}>
          {folder ? t('Change') : t('Choose this folder')}
        </button>
      </div>
      {feedback}
      <p className="muted small">
        {tr('<strong>Keep the vault key somewhere other than the server</strong> (HIVE_VAULT_KEY, or the data/vault.key file): without it, a backup cannot be read.', { strong: (x) => <strong>{x}</strong> })}
      </p>
      <details className="setting-help">
        <summary>{t('What is kept, and for how long')}</summary>
        <p className="muted small">
          {t('The database (agents, notebook, conversations, history, vault), the agents’ instructions and the Files space. Ava keeps the last 7 backups, then one per week for a month. On the 1st of the month, she restores the latest one separately, to check that it works. To restore: docs/installation.md, “Backups”.')}
        </p>
      </details>
    </Setting>
  );
}

// ---- Security

/** The password, the other signed-in devices, and signing out. */
function SecurityRows() {
  const { data, reload } = useData(api.authState, []);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const password = useSaver(() => {
    setCurrent('');
    setNext('');
    void reload();
  });
  const devices = useSaver(() => void reload());
  const others = (data?.sessions ?? 1) - 1;

  async function logout() {
    await api.logout().catch(() => undefined);
    window.dispatchEvent(new Event('hive:signed-out'));
  }

  return (
    <>
      <Setting id="setting-password" name={t('Password')} info={t('Changing it signs out the other devices')}>
        <form
          className="row form-pair with-action"
          onSubmit={(e) => {
            e.preventDefault();
            void password.run(() => api.changePassword(current, next), t('Password changed: the other devices are signed out.'));
          }}
        >
          <input type="text" name="username" autoComplete="username" value="hive" readOnly hidden />
          <label className="field">
            <span>{t('Current password')}</span>
            <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
          </label>
          <label className="field">
            <span>{t('New one (at least 12 characters)')}</span>
            <input type="password" autoComplete="new-password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} required />
          </label>
          <button type="submit" className="primary" disabled={password.busy}>
            {t('Change')}
          </button>
        </form>
        {password.feedback}
        <p className="muted small">
          {tr('Forgotten? On the server, <code>npm run forgot-password</code> erases it; Ava then asks for the first sign-in code, written in its logs.', { code: (x) => <code>{x}</code> })}
        </p>
      </Setting>
      <Setting
        id="setting-sessions"
        name={t('Signed-in devices')}
        info={others > 0 ? tn(others, 'This one and {n} other', 'This one and {n} others') : t('Only this one')}
        control={
          <button disabled={devices.busy || others < 1} onClick={() => devices.run(api.logoutOthers, t('The other devices are signed out.'))}>
            {t('Sign out the others')}
          </button>
        }
      >
        {devices.feedback}
      </Setting>
      <Setting
        id="setting-sign-out"
        name={t('Sign out')}
        info={t('If you do nothing, the session lasts 30 days and is extended at each visit')}
        control={<button onClick={logout}>{t('Sign out')}</button>}
      />
    </>
  );
}
