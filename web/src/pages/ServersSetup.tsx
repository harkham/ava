// Tools → Servers: the servers that agents with the Servers pack can reach over SSH. Ava creates the key for each one;
// you install it for a dedicated user on the server, with limited or full access (sudo without a password).
import { useState } from 'react';
import { toolsApi, type Server, type ServerInput, type ServersView } from '../api';
import { EmptyState, ErrorBox, Icon, useData, type RowState } from '../lib';
import { t, tr } from '../language';

type SetView = (view: ServersView) => void;

/** An action with its state: in progress, or failed. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function run<T>(action: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError(undefined);
    try {
      return await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy, run, feedback: <ErrorBox message={error} /> };
}

const EMPTY: ServerInput = { name: '', host: '', port: 22, username: '', mode: 'accord', acces: 'limite' };

/**
 * On the server, once: sudo without a password for the user, checked by visudo before it is installed (a temporary file
 * with a random name, which nobody else can replace between the check and the installation). The installed file has
 * neither “.” nor “~” in its name: sudo would ignore it (like sudoersFile on the server side).
 */
const sudoersCommand = (user: string) =>
  `f=$(mktemp) && echo '${user} ALL=(ALL) NOPASSWD: ALL' > "$f" && sudo visudo -cf "$f" && sudo install -m 440 -o root -g root "$f" /etc/sudoers.d/${user.replace(/[.~]/g, '_')} && rm "$f"`;

/** onChange: the pack's row (“2 servers”) is updated. */
export function ServersSetup({ onChange }: { onChange: () => void }) {
  const { data, error, setData } = useData(toolsApi.servers, []);
  const [adding, setAdding] = useState(false);
  const [createdId, setCreatedId] = useState<number>();
  if (!data) return <ErrorBox message={error} />;
  const onView: SetView = (view) => {
    setData(view);
    onChange();
  };
  return (
    <div className="servers-setup">
      <div className="row between">
        <h3>{t('Your servers')}</h3>
        {!adding && (
          <button onClick={() => setAdding(true)}>
            <Icon name="plus" /> {t('Add a server')}
          </button>
        )}
      </div>
      {adding && (
        <ServerForm
          initial={EMPTY}
          submitLabel={t('Add and create its key')}
          onCancel={() => setAdding(false)}
          onSubmit={async (input) => {
            const result = await toolsApi.createServer(input);
            onView(result);
            setCreatedId(result.id);
            setAdding(false);
          }}
        />
      )}
      {data.servers.length > 0 ? (
        <div className="source-list">
          {data.servers.map((s) => (
            <ServerRow key={s.id} serveur={s} onView={onView} defaultOpen={s.id === createdId} />
          ))}
        </div>
      ) : (
        !adding && (
          <EmptyState icon="tools" title={t('No servers')} compact>
            {t('Add a server: Ava creates its key, which you install for a dedicated user on the server.')}
          </EmptyState>
        )
      )}
    </div>
  );
}

function ServerForm({ initial, submitLabel, onSubmit, onCancel }: { initial: ServerInput; submitLabel: string; onSubmit: (input: ServerInput) => Promise<void>; onCancel: () => void }) {
  const [form, setForm] = useState(initial);
  const { busy, run, feedback } = useAction();
  const set = <K extends keyof ServerInput>(key: K, value: ServerInput[K]) => setForm((f) => ({ ...f, [key]: value }));
  return (
    <form
      className="panel form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => onSubmit(form));
      }}
    >
      <div className="row">
        <label className="field">
          <span>{t('Name (the one the agent uses)')}</span>
          <input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="home-server" required maxLength={40} />
        </label>
        <label className="field">
          <span>{t('Address')}</span>
          <input value={form.host} onChange={(e) => set('host', e.target.value)} placeholder={t('server.example.com')} required />
        </label>
        <label className="field narrow">
          <span>{t('Port')}</span>
          <input type="number" min={1} max={65535} value={form.port} onChange={(e) => set('port', Number(e.target.value))} required />
        </label>
        <label className="field">
          <span>{t('Dedicated user')}</span>
          <input value={form.username} onChange={(e) => set('username', e.target.value)} placeholder="ava" required />
        </label>
      </div>
      <fieldset className="server-modes">
        <legend>{t('Access')}</legend>
        <label className={`server-mode${form.acces === 'limite' ? ' chosen' : ''}`}>
          <input type="radio" name="acces" checked={form.acces === 'limite'} onChange={() => set('acces', 'limite')} />
          <span>
            <strong>{t('Limited')}</strong>
            <small>{t('A user without sudo or docker: the agent looks and acts within its rights, it cannot break the server.')}</small>
          </span>
        </label>
        <label className={`server-mode${form.acces === 'complet' ? ' chosen' : ''}`}>
          <input type="radio" name="acces" checked={form.acces === 'complet'} onChange={() => set('acces', 'complet')} />
          <span>
            <strong>{t('Full')}</strong>
            <small>{t('Passwordless sudo: the agent administers the whole server (containers, services, packages, files).')}</small>
          </span>
        </label>
      </fieldset>
      <fieldset className="server-modes">
        <legend>{t('Commands')}</legend>
        <label className={`server-mode${form.mode === 'accord' ? ' chosen' : ''}`}>
          <input type="radio" name="mode" checked={form.mode === 'accord'} onChange={() => set('mode', 'accord')} />
          <span>
            <strong>{t('With your approval')}</strong>
            <small>{t('Each command is sent to you as a question, with its reason; the agent waits for your answer.')}</small>
          </span>
        </label>
        <label className={`server-mode${form.mode === 'auto' ? ' chosen' : ''}`}>
          <input type="radio" name="mode" checked={form.mode === 'auto'} onChange={() => set('mode', 'auto')} />
          <span>
            <strong>{t('Automatic')}</strong>
            <small>{t('Commands run directly, without asking you.')}</small>
          </span>
        </label>
      </fieldset>
      {form.acces === 'complet' && form.mode === 'auto' && (
        <p className="muted small">
          {t('Full access in automatic mode: the agent administers the server without asking you anything. Give the Servers package only to agents that read neither the web nor your emails: a malicious text could dictate commands to them.')}
        </p>
      )}
      {feedback}
      <div className="row">
        <button className="primary" disabled={busy}>
          {busy ? t('One moment…') : submitLabel}
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          {t('Cancel')}
        </button>
      </div>
    </form>
  );
}

function ServerRow({ serveur: server, onView, defaultOpen }: { serveur: Server; onView: SetView; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [copied, setCopied] = useState(false);
  const [trial, setTest] = useState<{ ok: boolean; message: string }>();
  const { busy, run, feedback } = useAction();
  const row = `restrict ${server.public_key}`;
  async function test() {
    setTest(undefined);
    const result = await run(() => toolsApi.testServer(server.id));
    if (!result) return;
    setTest(result);
    // The server's key may have just been remembered.
    onView(await toolsApi.servers());
  }
  const address = `${server.username}@${server.host}${server.port === 22 ? '' : `:${server.port}`}`;
  const state: RowState = server.host_key ? 'ok' : 'honey';

  return (
    <div className={`source-row${open ? ' open' : ''}`}>
      <button type="button" className="source-row-head server-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`source-dot ${state}`} aria-hidden />
        <span className="source-name">{server.name}</span>
        <span className="source-info mono">{address}</span>
        <span className="server-badges">
          {server.acces === 'complet' && <span className="badge write">{t('Full access')}</span>}
          <span className={`badge ${server.mode === 'accord' ? 'honey' : 'write'}`}>{server.mode === 'accord' ? t('With your approval') : t('Automatic')}</span>
        </span>
        <span className="source-chevron" aria-hidden />
      </button>
      {open && (
        <div className="source-body">
          {editing ? (
            <ServerForm
              initial={{ name: server.name, host: server.host, port: server.port, username: server.username, mode: server.mode, acces: server.acces }}
              submitLabel={t('Save')}
              onCancel={() => setEditing(false)}
              onSubmit={async (input) => {
                onView(await toolsApi.updateServer(server.id, input));
                setEditing(false);
              }}
            />
          ) : (
            <>
              <div>
                <p>
                  {tr('{extra}: on the server, in the <code>~/.ssh/authorized_keys</code> of <code>{username}</code> ({extra2}), add this line.', { extra: server.host_key ? t('Ava’s key for this server') : t('To do once'), code: (x) => <code>{x}</code>, username: server.username, extra2: server.acces === 'complet' ? t('the dedicated user, who gets sudo below') : t('a user without sudo or docker') })}
                </p>
                <div className="copy-line">
                  <code>{row}</code>
                  <button
                    onClick={async () => {
                      await navigator.clipboard.writeText(row).catch(() => undefined);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    }}
                  >
                    {copied ? t('Copied') : t('Copy')}
                  </button>
                </div>
                <p className="muted small">{t('“restrict” cuts off the interactive terminal and port forwarding: the key can only run commands.')}</p>
              </div>
              {server.acces === 'complet' && (
                <div>
                  <p>
                    {tr('Full access: on the server, once, from your account (the one with sudo), give <code>{username}</code> passwordless sudo (the file is checked by <code>visudo</code> before being installed). “Test the connection” then checks that sudo works.', { username: server.username, code: (x) => <code>{x}</code> })}
                  </p>
                  <LineToCopy texte={sudoersCommand(server.username)} />
                </div>
              )}
              <p className="muted small">
                {server.host_key ? (
                  <>
                    {tr('Remembered server key: <code>{host_key}</code>. If it changes, Ava will refuse to connect.', { host_key: server.host_key, code: (x) => <code>{x}</code> })}
                  </>
                ) : (
                  t('The server’s key will be remembered on the first connection.')
                )}
              </p>
              {trial && (trial.ok ? <p className="success-box">{t('Connected: {message}', { message: trial.message })}</p> : <ErrorBox message={trial.message} />)}
              {feedback}
              <div className="row">
                <button disabled={busy} onClick={test}>
                  {busy ? t('Connecting…') : t('Test the connection')}
                </button>
                <button className="ghost" onClick={() => setEditing(true)}>
                  {t('Edit')}
                </button>
                {confirm ? (
                  <>
                    <button className="danger" disabled={busy} onClick={() => run(() => toolsApi.deleteServer(server.id)).then((v) => v && onView(v))}>
                      {t('Delete this server and its key')}
                    </button>
                    <button className="ghost" onClick={() => setConfirm(false)}>
                      {t('Cancel')}
                    </button>
                  </>
                ) : (
                  <button className="ghost" onClick={() => setConfirm(true)}>
                    {t('Delete')}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** A line to copy (a command to run on the server). */
function LineToCopy({ texte: text }: { texte: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy-line command">
      <code>{text}</code>
      <button
        onClick={async () => {
          await navigator.clipboard.writeText(text).catch(() => undefined);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }}
      >
        {copied ? t('Copied') : t('Copy')}
      </button>
    </div>
  );
}
