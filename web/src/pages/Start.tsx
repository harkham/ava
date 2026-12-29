// The first steps of a new Ava (#/start): the key of a model, the phone, a first agent that does something useful at once.
// Opens by itself after the first sign-in (App.tsx). A step also opens alone, from Today or Settings (#/start/phone).
import { useEffect, useState, type ReactNode } from 'react';
import { activityApi, api, modelServersApi, pushApi, settingsApi, setupApi, type Provider, type SetupView } from '../api';
import { Honeycomb } from '../Honeycomb';
import { duration, ErrorBox, go, Icon, LineToCopy, Logo, PROVIDERS, StatusBadge, usd, useData, useSaver } from '../lib';
import { Markdown } from '../markdown';
import { ServerForm, ServerModels } from '../model-servers';
import { currentSubscription, deviceIdOf, deviceLabel, onPhone, pushSupported, subscribe, useInstall } from '../push';
import { qrCode } from '../qr';
import { t, tr } from '../language';
import { DOCS } from '../version';

const STEPS = ['key', 'phone', 'agent'] as const;
type Step = (typeof STEPS)[number];
const LABELS: Record<Step, string> = { key: t('Model'), phone: t('Phone'), agent: t('Agent') };
const HTTPS_GUIDE = DOCS + t('installation.md#an-https-address');

export function StartPage({ param, onChange }: { param?: string; onChange: () => void }) {
  // Also how the page learns that the phone has just subscribed.
  const { data: view, error, reload } = useData(setupApi.view, [], 3000);
  const asked = STEPS.find((step) => step === param);
  const [step, setStep] = useState<Step | undefined>(asked);
  useEffect(() => setStep(asked), [asked]);
  useEffect(() => {
    if (view && !step) setStep(STEPS.find((s) => !view.done[s]) ?? 'agent');
  }, [view, step]);

  if (!view || !step) return error ? <main className="start-screen"><ErrorBox message={error} /></main> : null;
  // Opened later for one step: neither the progress nor what comes next.
  const alone = !view.open;
  const leave = async (path: string) => {
    if (view.open) await setupApi.close().catch(() => undefined);
    onChange();
    go(path);
  };
  const next = alone ? undefined : STEPS[STEPS.indexOf(step) + 1];
  const forward = () => {
    window.scrollTo(0, 0);
    if (next) setStep(next);
    else void leave('/today');
  };

  return (
    <main className="start-screen">
      <div className="panel login-card start-card">
        <div className="brand login-brand">
          <Honeycomb />
          <Logo size={34} />
          <span>Ava</span>
        </div>
        {!alone && (
          <ol className="start-progress">
            {STEPS.map((s, i) => (
              <li key={s} className={s === step ? 'current' : view.done[s] ? 'done' : ''} aria-current={s === step ? 'step' : undefined}>
                <button className="ghost" onClick={() => setStep(s)}>
                  <span className="start-number">{view.done[s] && s !== step ? <Icon name="check" size={14} /> : i + 1}</span>
                  <span>{LABELS[s]}</span>
                </button>
              </li>
            ))}
          </ol>
        )}
        <ErrorBox message={error} />
        {step === 'key' && <KeyStep view={view} onSaved={reload} onNext={forward} />}
        {step === 'phone' && <PhoneStep view={view} alone={alone} onChange={reload} onNext={forward} />}
        {step === 'agent' && <AgentStep view={view} onChange={reload} onKey={() => setStep('key')} onLeave={leave} />}
      </div>
      {/* What is left then waits on Today. */}
      <button className="ghost" onClick={() => void leave('/today')}>{alone ? t('Close') : t('Finish later')}</button>
    </main>
  );
}

function Foot({ children }: { children: ReactNode }) {
  return <div className="start-foot">{children}</div>;
}

// ---- 1. The key

function KeyStep({ view, onSaved, onNext }: { view: SetupView; onSaved: () => void; onNext: () => void }) {
  const [id, setId] = useState<Provider | 'own'>('anthropic');
  const [key, setKey] = useState('');
  const provider = PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0]!;
  const { busy, run, feedback } = useSaver(() => {
    onSaved();
    onNext();
  });
  const save = () => run(() => settingsApi.saveApiKey(provider.id, key.trim()), '');
  const link = (x: ReactNode) => <a href={provider.url} target="_blank" rel="noreferrer">{x}</a>;

  return (
    <>
      <h1>{t('Connect a model')}</h1>
      <p>{t('Your agents think with Claude or OpenAI, through your own key, or with a model on your machine. You pay the provider for what they use, and nothing to Ava.')}</p>
      {view.done.key && (
        <p className="start-ok"><Icon name="check" /> {t('Your model is in place. You can change it in Settings.')}</p>
      )}
      {!view.done.key && (
        <>
          <div className="start-choice" role="radiogroup" aria-label={t('Provider')}>
            {PROVIDERS.map((p) => (
              <label key={p.id} className={p.id === id ? 'chosen' : ''}>
                <input type="radio" name="provider" checked={p.id === id} onChange={() => setId(p.id)} />
                <span>
                  <strong>{p.name}</strong>
                  <small>{p.id === 'anthropic' ? t('By Anthropic. Best tested with Ava.') : t('The GPT models.')}</small>
                </span>
              </label>
            ))}
            <label className={`wide${id === 'own' ? ' chosen' : ''}`}>
              <input type="radio" name="provider" checked={id === 'own'} onChange={() => setId('own')} />
              <span>
                <strong>{t('Another server')}</strong>
                <small>{t('Ollama or LM Studio on your machine, OpenRouter… Without web search.')}</small>
              </span>
            </label>
          </div>
        </>
      )}
      {!view.done.key && id === 'own' && <OwnServer onSaved={onSaved} />}
      {!view.done.key && id !== 'own' && (
        <>
          <ol className="steps">
            <li>{tr('Sign in to <a>{site}</a>, or create an account there.', { site: provider.site, a: link })}</li>
            <li>
              {t('Add a little credit in its billing page: without it, the key is accepted but your agents cannot work.')}
              {id === 'openai' && t(' A ChatGPT subscription is not enough: the API is billed separately.')}
            </li>
            <li>{t('Create a key, copy it and paste it here.')}</li>
          </ol>
          <label className="field">
            <span>{t('Your {name} key', { name: provider.name })}</span>
            <input
              type="password"
              autoComplete="off"
              placeholder={provider.example}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && key.trim() && !busy && void save()}
            />
          </label>
          <p className="muted small">{t('Ava checks it with a free call, encrypts it, and never shows it again.')}</p>
          {feedback}
        </>
      )}
      <Foot>
        {view.done.key ? (
          <button className="primary" onClick={onNext}>{t('Continue')}</button>
        ) : id !== 'own' && (
          <button className="primary" disabled={!key.trim() || busy} onClick={() => void save()}>
            {busy ? t('Checking…') : t('Check and continue')}
          </button>
        )}
      </Foot>
    </>
  );
}

/** A server of yours instead of a key: its first model becomes the one all agents follow. */
function OwnServer({ onSaved }: { onSaved: () => void }) {
  const { data, error, reload } = useData(modelServersApi.list, []);
  if (!data) return <ErrorBox message={error} />;
  const server = data.servers[0];
  if (!server) return <ServerForm container={data.container} onSaved={() => void reload()} />;
  return (
    <>
      <p className="start-ok"><Icon name="check" /> {t('{name} is connected.', { name: server.name })}</p>
      <ServerModels server={server} onChange={() => { void reload(); onSaved(); }} />
    </>
  );
}

// ---- 2. The phone

function PhoneStep({ view, alone, onChange, onNext }: { view: SetupView; alone: boolean; onChange: () => void; onNext: () => void }) {
  const phone = onPhone();
  return (
    <>
      <h1>{t('Ava on your phone')}</h1>
      <p>{t('An agent asks you something, finishes its work or needs your approval: your phone tells you, and you answer from there. Notifications are end-to-end encrypted.')}</p>
      {view.reach !== 'https' ? <NoHttps view={view} /> : phone ? <ThisPhone view={view} alone={alone} onChange={onChange} /> : <Scan address={view.address} />}
      {!phone && view.reach !== 'network' && <ThisComputer view={view} onChange={onChange} />}
      <Devices view={view} />
      <Foot>
        {view.done.phone ? (
          <button className="primary" onClick={onNext}>{alone ? t('Done##button') : t('Continue')}</button>
        ) : (
          !alone && <button onClick={onNext}>{t('Skip this step')}</button>
        )}
      </Foot>
    </>
  );
}

/** The address to open on the phone, as a code for its camera. Black on white in both themes: some readers need it. */
function Scan({ address }: { address: string }) {
  const url = `${address}/#/start/phone`;
  const cells = qrCode(url);
  const size = cells.length + 8;
  const path = cells.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x + 4} ${y + 4}h1v1h-1z` : ''))).join('');
  return (
    <div className="start-scan">
      <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={t('QR code of {url}', { url })} shapeRendering="crispEdges">
        <rect width={size} height={size} fill="#fff" />
        <path d={path} fill="#000" />
      </svg>
      <ol className="steps">
        <li>{t('Scan this code with your phone’s camera.')}</li>
        <li>{t('Sign in with the password you chose.')}</li>
        <li>{t('Follow what your phone shows: it then appears here.')}</li>
      </ol>
    </div>
  );
}

/** On the phone itself: the app on the home screen, then the notifications. */
function ThisPhone({ view, alone, onChange }: { view: SetupView; alone: boolean; onChange: () => void }) {
  const { installed, canInstall, install } = useInstall();
  // Safari only offers notifications to an app on the Home Screen, which has its own session.
  if (/iPhone|iPod|iPad|Macintosh/.test(navigator.userAgent) && !installed) {
    return (
      <ol className="steps">
        <li>{t('In Safari, tap the Share button (the square with an arrow).')}</li>
        <li>{t('Choose “Add to Home Screen”.')}</li>
        <li>
          {t('Open Ava from her new icon and sign in again.')}{' '}
          {alone ? t('Then turn notifications on in Settings → Notifications.') : t('This page comes back there, with the last step.')}
        </li>
      </ol>
    );
  }
  return (
    <>
      {canInstall && !installed && (
        <div className="start-line">
          <span>{t('Put Ava on the home screen: she opens like an app.')}</span>
          <button onClick={() => void install()}>{t('Install')}</button>
        </div>
      )}
      <Subscribe view={view} label={t('Allow notifications')} primary onChange={onChange} />
    </>
  );
}

function ThisComputer({ view, onChange }: { view: SetupView; onChange: () => void }) {
  if (!pushSupported()) return null;
  return (
    <details className="start-more">
      <summary>{t('Be notified on this computer')}</summary>
      <Subscribe view={view} label={t('Allow notifications here')} onChange={onChange} />
    </details>
  );
}

/** Asks this browser for permission, then subscribes it. */
function Subscribe({ view, label, primary, onChange }: { view: SetupView; label: string; primary?: boolean; onChange: () => void }) {
  const [thisId, setThisId] = useState<string>();
  const { busy, run, feedback } = useSaver(onChange);
  useEffect(() => {
    void currentSubscription().then(async (sub) => sub && setThisId(await deviceIdOf(sub.endpoint)));
  }, []);
  if (!pushSupported()) return <p className="muted">{t('This browser does not support them. On Android, open Ava in Chrome')}</p>;
  if (view.devices.some((d) => d.id === thisId)) return <p className="muted">{t('This device is subscribed.')}</p>;
  if (Notification.permission === 'denied') return <p className="muted">{t('Blocked by the browser: allow them in the site settings (to the left of the address)')}</p>;
  const enable = () =>
    run(async () => {
      const { publicKey } = await pushApi.info();
      const subscription = await subscribe(publicKey);
      const device = await pushApi.register(subscription.toJSON(), deviceLabel());
      setThisId(device.id);
    }, '');
  return (
    <div className="start-line">
      <button className={primary ? 'primary' : ''} disabled={busy} onClick={() => void enable()}><Icon name="bell" /> {busy ? t('One moment…') : label}</button>
      {feedback}
    </div>
  );
}

/** The subscribed devices, each with a test: a notification that arrives says more than a check mark. */
function Devices({ view }: { view: SetupView }) {
  const { busy, run, feedback } = useSaver(() => undefined);
  if (!view.devices.length) return null;
  return (
    <div className="start-devices" role="status">
      {view.devices.map((device) => (
        <div className="start-line" key={device.id}>
          <span className="start-ok"><Icon name="check" /> {t('{label} is connected.', { label: device.label })}</span>
          <button disabled={busy} onClick={() => void run(() => pushApi.test(device.id), t('Sent: it should arrive within a few seconds.'))}>{t('Send a test')}</button>
        </div>
      ))}
      {feedback}
    </div>
  );
}

/** Ava only answers on this computer, or without encryption: browsers then refuse notifications to a phone. */
function NoHttps({ view }: { view: SetupView }) {
  // In development, the interface has its own port, which only answers on localhost.
  const { port } = new URL(view.address);
  const listen = port === '5173' ? '3000' : port || '80';
  return (
    <>
      <p className="start-note">
        <Icon name="info" />
        <span>
          {view.reach === 'computer'
            ? tr('For now, Ava only answers on this computer (<code>{address}</code>). A phone needs a secure address, in <code>https</code>. Two ways to get one, to do now or later:', { address: view.address, code: (x) => <code>{x}</code> })
            : tr('Ava’s address (<code>{address}</code>) is not encrypted, and phones only allow notifications over <code>https</code>. Two ways to get there, now or later:', { address: view.address, code: (x) => <code>{x}</code> })}
        </span>
      </p>
      <details className="start-more">
        <summary>{t('With Tailscale, for your devices only')}</summary>
        <p className="muted small">{t('A private network between your computer and your phone. Free for personal use, and nothing is open to the internet. The computer must stay on.')}</p>
        <ol className="steps">
          <li>{tr('Install <a>Tailscale</a> on this computer and on your phone, with the same account.', { a: (x) => <a href="https://tailscale.com/download" target="_blank" rel="noreferrer">{x}</a> })}</li>
          <li>
            {t('Give Ava an address on it. The command shows it, and may first ask you to allow HTTPS:')}
            <LineToCopy text={`tailscale serve --bg ${listen}`} />
          </li>
          <li>
            {t('Tell Ava, in her folder, with the address shown:')}
            <LineToCopy text="echo 'HIVE_URL=https://my-computer.my-network.ts.net' >> .env" />
            <LineToCopy text="docker compose up -d" />
          </li>
          <li>{t('Open Ava at her new address and sign in: this page comes back, with a code for your phone.')}</li>
        </ol>
      </details>
      <details className="start-more">
        <summary>{t('With a domain name, on a server')}</summary>
        <p className="muted small">{t('Ava runs all the time and answers from everywhere. She takes care of the certificate.')}</p>
        <ol className="steps">
          <li>{t('Point the domain to the server, and open ports 80 and 443.')}</li>
          <li>
            {t('Tell Ava, in her folder on the server, with your domain:')}
            <LineToCopy text="echo 'HIVE_URL=https://ava.example.org' >> .env" />
            <LineToCopy text="docker compose --profile https up -d" />
          </li>
          <li>{t('Open Ava at her new address and sign in: this page comes back, with a code for your phone.')}</li>
        </ol>
      </details>
      <p className="muted small">{tr('These commands are for an installation with Docker. For the others, see <a>the guide</a>.', { a: (x) => <a href={HTTPS_GUIDE} target="_blank" rel="noreferrer">{x}</a> })}</p>
    </>
  );
}

// ---- 3. The first agent

function AgentStep({ view, onChange, onKey, onLeave }: { view: SetupView; onChange: () => void; onKey: () => void; onLeave: (path: string) => Promise<void> }) {
  const [topics, setTopics] = useState('');
  const [time, setTime] = useState('08:00');
  const { busy, run, feedback } = useSaver(onChange);
  const [started, setStarted] = useState<number>();
  const runId = started ?? view.agent?.runId;
  if (view.agent && runId) return <FirstRun key={runId} runId={runId} agent={view.agent} onRetry={setStarted} onLeave={onLeave} />;

  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const create = () => run(async () => setStarted((await setupApi.watch(topics.trim(), time)).runId), '');
  return (
    <>
      <h1>{t('A first agent')}</h1>
      <p>{t('A news watch on what matters to you: it searches the web, keeps five items at most, says what they change for you and gives its sources. No account to connect.')}</p>
      <label className="field">
        <span>{t('Your topics')}</span>
        <textarea
          rows={4}
          maxLength={2000}
          value={topics}
          onChange={(e) => setTopics(e.target.value)}
          placeholder={t('For example: electric bikes, exhibitions in my city, news about my job (school teacher).')}
        />
      </label>
      <label className="field start-time">
        <span>{t('Every weekday at')}</span>
        <input type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
      </label>
      {!sameClock(view.timezone, here) && (
        <p className="start-note">
          <Icon name="clock" />
          <span>{tr('Ava’s clock is set to {timezone}, and yours to {here}. To change hers, add <code>FUSEAU={here}</code> to her <code>.env</code> file, then start her again.', { timezone: view.timezone, here, code: (x) => <code>{x}</code> })}</span>
        </p>
      )}
      <p className="muted small">{t('It does its first watch right away. It stops by itself at $10 per month, and everything can be changed on its page.')}</p>
      {view.done.key && !view.web && (
        <p className="start-note">
          <Icon name="info" />
          <span>
            {tr('Your model cannot search the web. Add a Claude or OpenAI key for this agent in <a>Settings</a>, or start with another one from the <b>library</b>.', {
              a: (x) => <button onClick={() => void onLeave('/settings/data')}>{x}</button>,
              b: (x) => <button onClick={() => void onLeave('/library')}>{x}</button>,
            })}
          </span>
        </p>
      )}
      {!view.done.key && (
        <p className="start-note">
          <Icon name="key" />
          <span>{tr('It needs a model first: <a>add your key</a>.', { a: (x) => <button onClick={onKey}>{x}</button> })}</span>
        </p>
      )}
      {feedback}
      <Foot>
        <button className="primary" disabled={busy || !view.done.key || !view.web || topics.trim().length < 2 || !time} onClick={() => void create()}>
          {busy ? t('One moment…') : t('Create it and start')}
        </button>
      </Foot>
    </>
  );
}

/** Two time zones that show the same time all year round, whatever their names. */
function sameClock(a: string, b: string): boolean {
  const at = (zone: string, month: number) => new Date(Date.UTC(2026, month, 1, 12)).toLocaleString('en-GB', { timeZone: zone });
  return a === b || [0, 6].every((month) => at(a, month) === at(b, month));
}

/** The agent at work, then what it found: the first thing Ava does for you. */
function FirstRun({ runId, agent, onRetry, onLeave }: { runId: number; agent: { id: string; name: string }; onRetry: (runId: number) => void; onLeave: (path: string) => Promise<void> }) {
  const { data, error } = useData(async () => {
    // Its events are not needed here, only its status and its report.
    const { run } = await api.run(runId, Number.MAX_SAFE_INTEGER);
    const live = run.status === 'en_cours' ? await activityApi.live() : [];
    return { run, doing: live.find((r) => r.id === runId)?.doing };
  }, [runId], 2500);
  const { busy, run: act, feedback } = useSaver(() => undefined);
  if (!data) return <ErrorBox message={error} />;
  const { run, doing } = data;
  if (run.status === 'en_cours') {
    return (
      <>
        <h1>{t('{name} is at work', { name: agent.name })}</h1>
        <p className="start-working" role="status"><StatusBadge status={run.status} /> <span>{doing || t('Starting…')}</span></p>
        <p className="muted">{t('It searches, reads and checks its sources: a few minutes. You can leave this page, its report will be on Today.')}</p>
        <Foot>
          <button onClick={() => void onLeave('/today')}>{t('Go to Today')}</button>
        </Foot>
      </>
    );
  }
  if (run.status !== 'termine') {
    return (
      <>
        <h1>{t('It did not work')}</h1>
        <ErrorBox message={run.error ?? t('The run was stopped before the end.')} />
        {feedback}
        <Foot>
          <button className="primary" disabled={busy} onClick={() => void act(async () => onRetry((await api.startRun(agent.id, run.task, false)).runId), '')}>{t('Try again')}</button>
          <button onClick={() => void onLeave(`/runs/${runId}`)}>{t('See what happened')}</button>
        </Foot>
      </>
    );
  }
  return (
    <>
      <h1>{t('Ava is ready')}</h1>
      <p>{t('Here is the first report of {name}. It took {time} and cost {cost}.', { name: agent.name, time: duration(run.started_at, run.ended_at), cost: usd(run.cost_usd) })}</p>
      <div className="start-report"><Markdown text={run.result ?? ''} /></div>
      <h2>{t('And now')}</h2>
      <ul className="start-next">
        <li><button onClick={() => void onLeave('/chat')}><Icon name="chat" /><span><strong>{t('Talk to Ava')}</strong><small>{t('Ask her anything, or have her hand a task to your agent.')}</small></span></button></li>
        <li><button onClick={() => void onLeave('/library')}><Icon name="library" /><span><strong>{t('Choose other agents')}</strong><small>{t('Ready-made, or described in your own words.')}</small></span></button></li>
        <li><button onClick={() => void onLeave('/tools')}><Icon name="tools" /><span><strong>{t('Connect your mail, your calendar, your files')}</strong><small>{t('Only when an agent needs them.')}</small></span></button></li>
      </ul>
      <Foot>
        <button className="primary" onClick={() => void onLeave('/today')}>{t('Go to Today')}</button>
      </Foot>
    </>
  );
}
