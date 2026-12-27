// Tools: what is installed (built-in packs, MCP servers), the catalog to add more, and the vault of secrets.
import { useEffect, useState } from 'react';
import {
  registryApi,
  toolsApi,
  type BrowseItem,
  type BrowseSort,
  type CatalogEntry,
  type GoogleStatus,
  type InstallField,
  type InstallRequest,
  type RegistrySync,
  type ToolSource,
} from '../api';
import { AccessBadge, ago, dateTime, EmptyState, ErrorBox, Fold, go, Icon, useData } from '../lib';
import { CalendarSetup } from './CalendarSetup';
import { MailSetup } from './MailSetup';
import { PhoneSetup } from './PhoneSetup';
import { ServersSetup } from './ServersSetup';
import { GoogleClientForm } from './GoogleClient';
import { locale, t, tn, tr } from '../language';

const TABS = [
  ['installed', t('Installed')],
  ['catalog', t('MCP catalog')],
  ['vault', t('Vault')],
] as const;
type Tab = (typeof TABS)[number][0];

export function ToolsPage({ param, message }: { param?: string; message?: string }) {
  const tab: Tab = param === 'catalog' || param === 'vault' ? param : 'installed';
  const notice =
    param === 'google-ok'
      ? { ok: true, text: t('Google Drive is connected.') }
      : param === 'mail-ok'
        ? { ok: true, text: message ?? t('Google account added.') }
        : param === 'mcp-ok'
          ? { ok: true, text: t('The MCP server is connected (OAuth).') }
          : param === 'google-error' || param === 'mcp-error'
            ? { ok: false, text: message ?? t('Connection failed.') }
            : null;

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>{t('Tools')}</h1>
          <p className="lead">
            {t('What your agents can use. Install a source here, then enable its tools agent by agent, in each agent’s Tools tab.')}
          </p>
        </div>
      </header>
      {notice && (notice.ok ? <p className="success-box">{notice.text}</p> : <ErrorBox message={notice.text} />)}
      <div className="tabs" role="tablist">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            className={tab === key ? 'active' : ''}
            onClick={() => go(`/tools${key === 'installed' ? '' : `/${key}`}`)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'installed' && <InstalledTab />}
      {tab === 'catalog' && <CatalogTab />}
      {tab === 'vault' && <VaultTab />}
    </>
  );
}

// ---- Installed: one row per source (status, name, summary, number of tools), expanded to configure it.
function InstalledTab() {
  const { data: sources, error, reload } = useData(toolsApi.sources, []);
  const all = sources ?? [];
  const integrated = all.filter((s) => s.kind === 'integre');
  const mcp = all.filter((s) => s.kind === 'mcp');
  const toolCount = all.reduce((n, s) => n + s.tools.length, 0);
  const toConfigure = all.filter((s) => !s.ready && !s.error).length;
  const failing = all.filter((s) => s.error).length;
  const attention = [toConfigure && t('{toConfigure} to set up', { toConfigure }), failing && t('{failing} failing', { failing })].filter(Boolean).join(', ');
  return (
    <>
      <ErrorBox message={error} />
      {sources && (
        <p className="source-summary">
          {tn(all.length, '{n} source', '{n} sources')}, {tn(toolCount, '{n} tool', '{n} tools')}.{attention && ` ${attention}.`}
        </p>
      )}
      <h2 className="section-title first">{t('Built into Ava')}</h2>
      <div className="source-list">
        {integrated.map((source) => (
          <SourceRow key={source.id} source={source} onChange={reload} />
        ))}
      </div>
      <h2 className="section-title">{t('MCP servers')}</h2>
      {sources && mcp.length === 0 ? (
        <EmptyState
          compact
          icon="tools"
          title={t('No servers installed')}
          action={
            <a className="button" href="#/tools/catalog">
              {t('Browse the catalog')}
            </a>
          }
        >
          {t('An MCP server gives your agents new tools: a calendar, a budget, a code repository…')}
        </EmptyState>
      ) : (
        <div className="source-list">
          {mcp.map((source) => (
            <SourceRow key={source.id} source={source} onChange={reload} />
          ))}
        </div>
      )}
    </>
  );
}

/** The useful message of an MCP server error, often buried in JSON (“Missing authentication token.”). */
const shortError = (error: string) => error.match(/"message"\s*:\s*"([^"]+)"/)?.[1] ?? error.split('\n')[0]!;

function SourceRow({ source, onChange }: { source: ToolSource; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
    onChange();
  }

  const state = source.error ? 'bad' : source.ready ? 'ok' : 'honey';
  const room = source.details ? (source.details.transport === 'http' ? t('Remote server') : t('Runs on this server')) : undefined;
  // On the row: what matters now (the error, what is missing, the status), otherwise what the source is for.
  const info = source.error
    ? shortError(source.error)
    : (source.message ?? (source.ready ? source.description || room : t('To set up')));
  const bodyId = `source-${source.id}`;

  return (
    <div className={`source-row${open ? ' open' : ''}`}>
      <button type="button" className="source-row-head" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
        <span className={`source-dot ${state}`} aria-hidden />
        <span className="source-name">{source.name}</span>
        <span className={`source-info ${state}`}>{info}</span>
        <span className="source-count">{tn(source.tools.length, '{n} tool', '{n} tools')}</span>
        <span className="source-chevron" aria-hidden />
      </button>
      {open && (
        <div className="source-body" id={bodyId}>
          {source.description && info !== source.description && <p className="muted small">{source.description}</p>}
          {source.details && (
            <p className="source-target">
              <span className="muted">{room}</span>
              <code>{source.details.target}</code>
            </p>
          )}
          {source.error && <div className="error-box">{source.error}</div>}
          <ErrorBox message={error} />
          {source.id === 'google-drive' && <GoogleSetup onChange={onChange} />}
          {source.id === 'mail' && <MailSetup onChange={onChange} />}
          {source.id === 'agenda' && <CalendarSetup onChange={onChange} />}
          {source.id === 'serveurs' && <ServersSetup onChange={onChange} />}
          {source.id === 'phone' && <PhoneSetup onChange={onChange} />}
          {source.details?.oauth && <McpOAuth id={source.id} oauth={source.details.oauth} onChange={onChange} />}
          {source.tools.length > 0 && (
            <ul className="source-tool-list" aria-label={t('Tools of {name}', { name: source.name })}>
              {source.tools.map((tool) => (
                <li key={tool.key}>
                  <code>{tool.name}</code>
                  <p title={tool.description}>{tool.description}</p>
                  <AccessBadge access={tool.choices.length > 0 ? tool.defaultAccess : 'api'} />
                </li>
              ))}
            </ul>
          )}
          {source.kind === 'mcp' && (
            <div className="row">
              <button disabled={busy} onClick={() => act(() => toolsApi.refresh(source.id))}>
                {busy ? t('Connecting…') : t('Reconnect##MCP server')}
              </button>
              {confirmDelete ? (
                <>
                  <button className="danger" disabled={busy} onClick={() => act(() => toolsApi.remove(source.id))}>
                    {t('Confirm deletion')}
                  </button>
                  <button className="ghost" onClick={() => setConfirmDelete(false)}>
                    {t('Cancel')}
                  </button>
                </>
              ) : (
                <button className="ghost" onClick={() => setConfirmDelete(true)}>
                  {t('Delete')}
                </button>
              )}
              {source.details?.toolsAt && <span className="muted small">{t('Tools updated {toolsAt}', { toolsAt: ago(source.details.toolsAt) })}</span>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function GoogleSetup({ onChange }: { onChange: () => void }) {
  const { data: status, reload } = useData(toolsApi.google, []);
  const [editing, setEditing] = useState(false);
  if (!status) return null;

  if (status.connected) {
    return (
      <>
        <div className="row">
          <span>
            {tr('Saved account · <strong>{account}</strong>', { account: status.account || 'Google', strong: (x) => <strong>{x}</strong> })}
          </span>
          <a className="button ghost" href="/api/oauth/google/start">{t('Reconnect')}</a>
          <button
            className="ghost"
            onClick={async () => {
              await toolsApi.disconnectGoogle();
              reload();
              onChange();
            }}
          >
            {t('Disconnect')}
          </button>
        </div>
        <GoogleFolder
          folder={status.folder}
          onChange={() => {
            reload();
            onChange();
          }}
        />
      </>
    );
  }

  return (
    <div className="setup">
      {(!status.configured || editing) && (
        <GoogleClientForm
          redirectUri={status.redirectUri}
          enableApi={
            <>
              {tr('In the <a>Google Cloud console</a>, enable the Google Drive API for a project (create one if needed).', { a: (x) => <a href="https://console.cloud.google.com/apis/library/drive.googleapis.com">{x}</a> })}
            </>
          }
          onSaved={() => {
            setEditing(false);
            reload();
            onChange();
          }}
        />
      )}
      {status.configured && !editing && (
        <div className="row">
          <a className="button primary" href="/api/oauth/google/start">
            {t('Connect Google Drive')}
          </a>
          <button className="ghost" onClick={() => setEditing(true)}>
            {t('Change client ID')}
          </button>
          <span className="muted small">{t('Permissions requested: read your Drive, and create files (Ava only edits those it created).')}</span>
        </div>
      )}
    </div>
  );
}

/**
 * OAuth connection of a remote MCP server: the app given by the service (identifier, secret), then your approval on its
 * page. Without an app, Ava tries to register by herself, if the service allows it.
 */
function McpOAuth({ id, oauth, onChange }: { id: string; oauth: NonNullable<NonNullable<ToolSource['details']>['oauth']>; onChange: () => void }) {
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function act(call: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await call();
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }

  return (
    <Fold summary={oauth.connected ? t('OAuth connection: connected') : oauth.configured ? t('OAuth connection: to connect') : t('OAuth connection')}>
      <p className="muted small">
        {tr('For a service that asks for your authorization (e.g. Runalyze, MCP menu). If it asks you for a redirect address, give it: <code>{redirectUri}</code>', { redirectUri: oauth.redirectUri, code: (x) => <code>{x}</code> })}
      </p>
      {oauth.configured && (
        <p className="small">
          {tr('Registered application: <code>{clientId}</code>', { clientId: oauth.clientId, code: (x) => <code>{x}</code> })}
        </p>
      )}
      <div className="row">
        <input placeholder={t('Client ID##MCP server')} value={clientId} onChange={(e) => setClientId(e.target.value)} />
        <input placeholder={t('Client secret##MCP server')} type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
        <button
          disabled={busy || !clientId.trim()}
          onClick={() =>
            act(async () => {
              await toolsApi.saveOAuthClient(id, clientId, clientSecret);
              setClientId('');
              setClientSecret('');
            })
          }
        >
          {oauth.configured ? t('Replace') : t('Save')}
        </button>
      </div>
      <div className="row">
        <button
          className="primary"
          disabled={busy}
          onClick={() =>
            act(async () => {
              const result = await toolsApi.startOAuth(id);
              if (result.url) window.location.href = result.url; // the service's approval page, which then comes back here
            })
          }
        >
          {oauth.connected ? t('Reconnect') : t('Connect with OAuth')}
        </button>
        {oauth.connected && (
          <button className="ghost" disabled={busy} onClick={() => act(() => toolsApi.disconnectOAuth(id))}>
            {t('Disconnect')}
          </button>
        )}
      </div>
      <ErrorBox message={error} />
    </Fold>
  );
}

/** The folder the Drive tools are limited to: without it, agents see the whole Drive. */
function GoogleFolder({ folder, onChange }: { folder: GoogleStatus['folder']; onChange: () => void }) {
  const [link, setLink] = useState('');
  const [error, setError] = useState<string>();

  async function act(call: () => Promise<unknown>) {
    try {
      await call();
      setLink('');
      setError(undefined);
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <>
      {folder ? (
        <div className="row">
          <span>
            {tr('Limited to the folder <strong>“{name}”</strong> and its subfolders.', { name: folder.name, strong: (x) => <strong>{x}</strong> })}
          </span>
          <button className="ghost" onClick={() => act(toolsApi.clearGoogleFolder)}>
            {t('Remove the limit')}
          </button>
        </div>
      ) : (
        <>
          <p className="muted small">{t('Agents see your whole Drive. To limit them to a folder, paste its link (copied from Drive):')}</p>
          <div className="row">
            <input
              placeholder="https://drive.google.com/drive/folders/…"
              aria-label={t('Link to the allowed folder')}
              value={link}
              onChange={(e) => setLink(e.target.value)}
            />
            <button onClick={() => act(() => toolsApi.setGoogleFolder(link))} disabled={!link.trim()}>
              {t('Limit to this folder')}
            </button>
          </div>
        </>
      )}
      <ErrorBox message={error} />
    </>
  );
}

// ---- Catalog
function CatalogTab() {
  const { data: entries, error, reload } = useData(toolsApi.catalog, []);
  const [selected, setSelected] = useState<CatalogEntry | 'manuel'>();

  if (selected) {
    return (
      <InstallPanel
        entry={selected === 'manuel' ? undefined : selected}
        onCancel={() => setSelected(undefined)}
        onInstalled={() => {
          setSelected(undefined);
          reload();
          go('/tools');
        }}
      />
    );
  }

  return (
    <>
      <p className="muted intro">
        {tr('Each entry, a package built into Ava or an MCP server, gives your agents tools: it does not add an agent. To create an agent: <a>Agents → New agent</a>.', { a: (x) => <a href="#/new-agent">{x}</a> })}
      </p>
      <ErrorBox message={error} />
      <div className="row between section-title first">
        <h2>{t('Verified selection')}</h2>
        <button className="ghost" onClick={() => setSelected('manuel')}>
          <Icon name="plus" size={16} />
          {t('Add a server manually')}
        </button>
      </div>
      <div className="catalog">
        {entries?.map((entry) => (
          <CatalogRow key={entry.id} entry={entry} onInstall={() => (entry.kind === 'integre' ? go('/tools') : setSelected(entry))} />
        ))}
      </div>

      <RegistryBrowser onInstall={setSelected} />
    </>
  );
}

/**
 * One row per server: name, publisher, description on one line, popularity and button. Clicking the text expands it:
 * full description, installation method, date, link to the source. The “same package” warning stays on the row.
 */
function CatalogRow({ entry, onInstall }: { entry: CatalogEntry | BrowseItem; onInstall: () => void }) {
  const [open, setOpen] = useState(false);
  const metrics = 'stars' in entry ? entry : null;
  const how = entry.kind === 'integre' ? t('Built into Ava##one tool pack') : entry.install?.transport === 'http' ? t('Remote server') : entry.install ? t('npm package, runs on this server') : null;
  const stars = metrics?.stars != null && (
    <span className="metric" title={t('GitHub stars of the repository')}>
      <Icon name="star" size={13} />
      {compact(metrics.stars)}
    </span>
  );
  const downloads = metrics?.downloads != null && (
    <span className="metric" title={t('npm downloads over the last 7 days')}>
      <Icon name="download" size={13} />
      {t('{downloads} / week', { downloads: compact(metrics.downloads) })}
    </span>
  );
  const bodyId = `catalog-${entry.id}`;
  return (
    <div className={`catalog-row${open ? ' open' : ''}`}>
      <div className="catalog-line">
        <button type="button" className="catalog-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
          <span className="source-chevron" aria-hidden />
          <span className="catalog-name">{entry.name}</span>
          <span className="catalog-by">{t('by {publisher}', { publisher: entry.publisher })}</span>
          <span className="catalog-desc">{entry.description}</span>
        </button>
        {metrics && metrics.samePackage > 0 && (
          <span className="badge bad" title={t('Other registry entries install exactly the same package: check who the original publisher is.')}>
            {tn(metrics.samePackage, 'Same package from {n} other publisher', 'Same package from {n} other publishers')}
          </span>
        )}
        <span className="catalog-metric">{stars || downloads}</span>
        <div className="catalog-action">
          {entry.installed ? (
            <span className="badge ok">{t('Installed##MCP server')}</span>
          ) : entry.kind === 'integre' ? (
            <button onClick={onInstall}>{t('Set up')}</button>
          ) : entry.install ? (
            <button onClick={onInstall}>{t('Install')}</button>
          ) : entry.unsupported ? (
            // The reason is in the details of the row.
            <span className="muted small">{t('Cannot be installed')}</span>
          ) : null}
        </div>
      </div>
      {open && (
        <div className="catalog-details" id={bodyId}>
          <p>{entry.description}</p>
          <p className="catalog-meta">
            {!entry.verified && <span className="badge honey">{t('Not verified by Ava')}</span>}
            <span>{t('Publisher: {publisher}', { publisher: entry.publisher })}</span>
            {stars}
            {downloads}
            {how && <span>{how}</span>}
            {metrics?.publishedAt && <span title={dateTime(metrics.publishedAt)}>{t('Published {publishedAt}', { publishedAt: ago(metrics.publishedAt) })}</span>}
            {entry.homepage && (
              <a href={entry.homepage} target="_blank" rel="noreferrer">
                {t('Source')} <Icon name="external" size={13} />
              </a>
            )}
          </p>
          {entry.unsupported && <p className="muted small">{entry.unsupported}</p>}
        </div>
      )}
    </div>
  );
}

const compactNumber = new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: 1 });
const compact = (n: number) => compactNumber.format(n);

const SORTS: Array<[BrowseSort, string]> = [
  ['popularite', t('Popularity')],
  ['telechargements', t('npm downloads')],
  ['recents', t('Most recent')],
  ['nom', t('Name')],
];

/** The whole official registry, from the local index: search, sort, filters, 50 entries at a time. */
function RegistryBrowser({ onInstall }: { onInstall: (entry: BrowseItem) => void }) {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<BrowseSort>('popularite');
  const [kind, setKind] = useState('tous');
  const [items, setItems] = useState<BrowseItem[]>([]);
  const [total, setTotal] = useState(0);
  const [sync, setSync] = useState<RegistrySync>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  // The search starts 300 ms after the last keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(q), 300);
    return () => clearTimeout(timer);
  }, [q]);

  async function load(offset: number) {
    setLoading(true);
    try {
      const data = await registryApi.browse({ q: query, sort, kind, offset });
      setItems((current) => (offset === 0 ? data.items : [...current, ...data.items]));
      setTotal(data.total);
      setSync(data.sync);
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setLoading(false);
  }

  useEffect(() => {
    void load(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, sort, kind]);

  // During an index update: follow the progress, then reload the list.
  useEffect(() => {
    if (!sync?.running) return;
    const timer = setInterval(async () => {
      const next = await registryApi.status();
      setSync(next);
      if (!next.running) void load(0);
    }, 3000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sync?.running]);

  const startSync = async () => setSync(await registryApi.sync());

  return (
    <>
      <div className="row between section-title">
        <h2>{t('The whole official MCP registry')}</h2>
        <span className="registry-status">
          {sync?.running ? (
            <span className="muted">
              {sync.phase === 'copie' ? t('Updating the index: {seen} servers copied…', { seen: compact(sync.seen) }) : t('Fetching popularity…')}
            </span>
          ) : sync?.lastSuccessAt ? (
            <>
              <span className="muted">{t('Index of {lastSuccessAt}', { lastSuccessAt: dateTime(sync.lastSuccessAt) })}</span>
              <button className="ghost" onClick={startSync}>
                {t('Update')}
              </button>
            </>
          ) : null}
        </span>
      </div>
      <p className="muted intro">
        {t('An open directory: anyone can publish to it. The publisher shown is verified by the registry (domain or GitHub account): check it before installing. Popularity measures the repository or the package, not necessarily the MCP server itself.')}
      </p>
      {sync && !sync.starsAvailable && (
        <p className="hint">
          {tr('To sort by GitHub stars too, add a GitHub token to the <a>vault</a> under the name <code>github.token</code> (a fine-grained token with no permissions is enough: it reads public repositories). In the meantime, popularity relies on npm downloads.', { a: (x) => <a href="#/tools/vault">{x}</a>, code: (x) => <code>{x}</code> })}
        </p>
      )}
      {sync?.lastError && <ErrorBox message={t('Last update failed: {lastError}', { lastError: sync.lastError })} />}

      <div className="browse-bar">
        <label className="search-bar">
          <Icon name="search" />
          <input placeholder={t('Search by name, description or publisher')} value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <select value={sort} onChange={(e) => setSort(e.target.value as BrowseSort)} aria-label={t('Sort by')}>
          {SORTS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label={t('Type')}>
          <option value="tous">{t('Everything installable')}</option>
          <option value="distant">{t('Remote servers')}</option>
          <option value="npm">{t('npm packages')}</option>
        </select>
      </div>
      <ErrorBox message={error} />

      {sync && sync.count === 0 && !sync.running ? (
        <div className="empty-state">
          <h2>{t('The index has not been built yet')}</h2>
          <p>{t('Ava copies the registry (about 80,000 entries) so it can sort and filter it. Allow 2 to 3 minutes.')}</p>
          <button className="primary" onClick={startSync}>
            {t('Build the index')}
          </button>
        </div>
      ) : (
        <>
          <p className="muted result-count">
            {tn(total, '{total} server{extra}', '{total} servers{extra}', { total: compact(total), extra: query ? t(' for “{query}”', { query }) : '' })}
          </p>
          {items.length > 0 && (
            <div className="catalog">
              {items.map((entry) => (
                <CatalogRow key={entry.id} entry={entry} onInstall={() => onInstall(entry)} />
              ))}
            </div>
          )}
          {items.length < total && (
            <div className="more">
              <button onClick={() => load(items.length)} disabled={loading}>
                {loading ? t('Loading…') : t('Show the next 50 ({total} left)', { total: compact(total - items.length) })}
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}

const slug = (text: string) =>
  (text.split('/').pop() ?? text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 31) || 'serveur';

function InstallPanel({ entry, onCancel, onInstalled }: { entry?: CatalogEntry; onCancel: () => void; onInstalled: () => void }) {
  const spec = entry?.install;
  const [id, setId] = useState(slug(entry?.id ?? ''));
  const [name, setName] = useState(entry?.name ?? '');
  const [transport, setTransport] = useState<'http' | 'stdio'>(spec?.transport ?? 'http');
  const [url, setUrl] = useState(spec?.transport === 'http' ? spec.url : '');
  const [command, setCommand] = useState(spec?.transport === 'stdio' ? spec.command : 'npx');
  const [args, setArgs] = useState(spec?.transport === 'stdio' ? spec.args.join('\n') : '');
  const fields: InstallField[] = spec ? (spec.transport === 'http' ? spec.headers : spec.env) : [];
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.name, f.default ?? ''])));
  // Adding by hand: a token (http) or NAME=value variables (stdio), stored in the vault.
  const [token, setToken] = useState('');
  const [envLines, setEnvLines] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => setError(undefined), [transport]);

  async function install() {
    const body: InstallRequest = {
      id,
      name: name || id,
      description: entry?.description ?? '',
      source: entry?.id ?? 'manuel',
      transport,
      url: transport === 'http' ? url : undefined,
      command: transport === 'stdio' ? command : undefined,
      args: transport === 'stdio' ? args.split('\n').map((a) => a.trim()).filter(Boolean) : [],
      fields: [],
    };
    if (spec) {
      for (const field of fields) {
        body.fields.push({ kind: transport === 'http' ? 'header' : 'env', name: field.name, value: values[field.name] ?? '', secret: field.secret, format: field.format });
      }
    } else if (transport === 'http' && token) {
      body.fields.push({ kind: 'header', name: 'Authorization', value: token, secret: true, format: 'Bearer {{value}}' });
    } else if (transport === 'stdio') {
      for (const line of envLines.split('\n').map((l) => l.trim()).filter(Boolean)) {
        const at = line.indexOf('=');
        if (at > 0) body.fields.push({ kind: 'env', name: line.slice(0, at).trim(), value: line.slice(at + 1), secret: true });
      }
    }
    const missing = fields.filter((f) => f.required && !values[f.name]);
    if (missing.length) return setError(t('To fill in: {missing}', { missing: missing.map((f) => f.label).join(', ') }));
    setBusy(true);
    setError(undefined);
    try {
      const server = await toolsApi.install(body);
      if (server.last_error) setError(t('Installed, but the connection fails: {last_error}', { last_error: server.last_error }));
      else onInstalled();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }

  return (
    <section className="panel install">
      <div className="row between">
        <h2>{entry ? t('Install {name}', { name: entry.name }) : t('Add an MCP server')}</h2>
        <button className="ghost" onClick={onCancel}>
          {t('Cancel')}
        </button>
      </div>
      {entry && !entry.verified && (
        <p className="warning-box">
          {tr('Published by <strong>{publisher}</strong>, not verified by Ava. Its tools will run as soon as you enable them for an agent (you can set them to “with your approval”), and what you entrust to it (tokens, data) goes through it.', { publisher: entry.publisher, strong: (x) => <strong>{x}</strong> })}
        </p>
      )}
      {transport === 'stdio' && (
        <p className="warning-box">{t('This server will be downloaded and run on the machine that hosts Ava. Only install code you trust.')}</p>
      )}
      {entry?.notes && <p className="muted">{entry.notes}</p>}

      <div className="row">
        <label className="field">
          <span>{t('Identifier (tool prefix)')}</span>
          <input className="mono" value={id} onChange={(e) => setId(slug(e.target.value))} />
        </label>
        <label className="field">
          <span>{t('Display name')}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {!spec && (
          <label className="field">
            <span>{t('Type')}</span>
            <select value={transport} onChange={(e) => setTransport(e.target.value as 'http' | 'stdio')}>
              <option value="http">{t('Remote server (address)')}</option>
              <option value="stdio">{t('Local program (command)')}</option>
            </select>
          </label>
        )}
      </div>

      {transport === 'http' ? (
        <label className="field">
          <span>{t('Server address')}</span>
          <input className="mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://exemple.fr/mcp" />
        </label>
      ) : (
        <div className="row">
          <label className="field narrow">
            <span>{t('Command')}</span>
            <input className="mono" value={command} onChange={(e) => setCommand(e.target.value)} />
          </label>
          <label className="field">
            <span>{t('Arguments (one per line; {{data}} = Ava’s data folder)')}</span>
            <textarea className="mono" rows={3} value={args} onChange={(e) => setArgs(e.target.value)} />
          </label>
        </div>
      )}

      {fields.map((field) => (
        <label key={field.name} className="field">
          <span>
            {field.label} <code>{field.name}</code>
            {field.secret && t(' (kept in the vault)')}
            {!field.required && t(' (optional)')}
          </span>
          <input
            type={field.secret ? 'password' : 'text'}
            className={field.secret ? '' : 'mono'}
            placeholder={field.placeholder}
            value={values[field.name] ?? ''}
            onChange={(e) => setValues({ ...values, [field.name]: e.target.value })}
          />
        </label>
      ))}
      {!spec && transport === 'http' && (
        <label className="field">
          <span>{t('Access token, sent as “Authorization: Bearer …” (optional, kept in the vault)')}</span>
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} />
        </label>
      )}
      {!spec && transport === 'stdio' && (
        <label className="field">
          <span>{t('Environment variables, one per line NAME=value (kept in the vault)')}</span>
          <textarea className="mono" rows={3} value={envLines} onChange={(e) => setEnvLines(e.target.value)} />
        </label>
      )}
      <ErrorBox message={error} />
      <div className="row">
        <button className="primary" onClick={install} disabled={busy || !id || (transport === 'http' ? !url : !command)}>
          {busy ? t('Connecting to the server…') : t('Install and connect')}
        </button>
        <span className="muted small">{t('Ava connects right away to get the list of tools.')}</span>
      </div>
    </section>
  );
}

// ---- Vault
function VaultTab() {
  const { data: secrets, error, reload } = useData(toolsApi.vault, []);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [actionError, setActionError] = useState<string>();
  const [pendingDelete, setPendingDelete] = useState<string>();

  async function run(action: () => Promise<unknown>) {
    try {
      await action();
      setActionError(undefined);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    }
    reload();
  }

  return (
    <>
      <p className="muted intro">
        {t('Secrets are encrypted in the database. Neither the interface nor Claude ever sees their value: only the names are shown. The tokens of MCP servers and Google are stored here automatically.')}
      </p>
      <ErrorBox message={error ?? actionError} />
      {secrets && secrets.length === 0 && <p className="muted empty-line">{t('The vault is empty.')}</p>}
      {secrets && secrets.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('Name')}</th>
                <th>{t('Modified')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {secrets.map((s) => (
                <tr key={s.name}>
                  <td className="mono">
                    <Icon name="lock" size={14} /> {s.name}
                  </td>
                  <td title={dateTime(s.updated_at)}>{ago(s.updated_at)}</td>
                  <td className="num">
                    {pendingDelete === s.name ? (
                      <button className="danger" onClick={() => run(() => toolsApi.deleteSecret(s.name))}>
                        {t('Confirm')}
                      </button>
                    ) : (
                      <button className="ghost" onClick={() => setPendingDelete(s.name)}>
                        {t('Delete')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h2 className="section-title">{t('Add or replace a secret')}</h2>
      <div className="row">
        <input className="mono" placeholder={t('secret.name')} value={name} onChange={(e) => setName(e.target.value)} />
        <input type="password" placeholder={t('Value')} value={value} onChange={(e) => setValue(e.target.value)} />
        <button
          disabled={!name || !value}
          onClick={() =>
            run(async () => {
              await toolsApi.setSecret(name, value);
              setName('');
              setValue('');
            })
          }
        >
          {t('Save')}
        </button>
      </div>
    </>
  );
}
