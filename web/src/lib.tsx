// Small tools shared by the pages: navigation, data loading, formatting, common components.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import hljs from 'highlight.js/lib/core';
import typescript from 'highlight.js/lib/languages/typescript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import type { Provider, RunStatus } from './api';
import { currentRoute } from './routes';
import { codes, LANGUAGES, language, locale, t, tn, type Language } from './language';

hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('markdown', markdown);

// ---- Navigation through the URL hash (#/agents/carnet, #/runs/12…)
export function useRoute(): string[] {
  const read = () => currentRoute(window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent));
  const [parts, setParts] = useState(read);
  useEffect(() => {
    const onChange = () => setParts(read());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return parts;
}

export const go = (path: string) => {
  window.location.hash = path;
};

// ---- Data loading, with optional periodic refresh
export function useData<T>(load: () => Promise<T>, deps: unknown[], refreshMs?: number) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const loadRef = useRef(load);
  loadRef.current = load;
  // A slow response to an old filter must not replace the results of the new one.
  const sequence = useRef(0);
  const reload = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const result = await loadRef.current();
      if (current !== sequence.current) return;
      setData(result);
      setError(undefined);
    } catch (e) {
      if (current !== sequence.current) return;
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    setData(undefined);
    void reload();
    if (!refreshMs) return;
    const timer = setInterval(reload, refreshMs);
    return () => clearInterval(timer);
  }, deps);
  return { data, error, reload, setData };
}

// ---- Formatting
const relative = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
export function ago(iso: string | null | undefined): string {
  if (!iso) return '—';
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(seconds);
  if (abs < 45) return seconds < 0 ? t('just now') : t('in a moment');
  if (abs < 3600) return relative.format(Math.round(seconds / 60), 'minute');
  if (abs < 86400) return relative.format(Math.round(seconds / 3600), 'hour');
  return relative.format(Math.round(seconds / 86400), 'day');
}
export const dateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'medium' }) : '—';
export function duration(start: string, end: string | null): string {
  const ms = (end ? new Date(end).getTime() : Date.now()) - new Date(start).getTime();
  return ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;
}
export const dollars = (amount: string) => t('${amount}', { amount });
export const usd = (n: number) => (n === 0 ? dollars('0') : n < 0.01 ? `${(n * 100).toFixed(2)} ¢` : dollars(n.toFixed(2)));
/** With one decimal, and the language's comma or point. */
export const decimal = (n: number) => n.toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const TRIGGER_LABEL: Record<string, string> = {
  manuel: t('Interface'),
  planifie: t('Schedule##trigger'),
  nouveaute: t('New content'),
  // Only for the runs left by scenarios, which no longer exist.
  scenario: t('Scenario'),
  webhook: t('External call'),
  cli: t('Terminal'),
  test: t('Test and lab'),
  chat: 'Chat',
  agent: t('Another agent'),
};
export const tokens = (n: number) => (n >= 1000 ? t('{n}k', { n: (n / 1000).toFixed(1) }) : String(n));

// ---- Components
export const STATUS: Record<RunStatus, { label: string; tone: string }> = {
  en_cours: { label: t('Running'), tone: 'info' },
  termine: { label: t('Done'), tone: 'ok' },
  erreur: { label: t('Error'), tone: 'bad' },
  annule: { label: t('Stopped'), tone: 'muted' },
  interrompu: { label: t('Interrupted'), tone: 'warn' },
};
export function StatusBadge({ status }: { status: RunStatus }) {
  const s = STATUS[status] ?? { label: status, tone: 'muted' };
  return <span className={`badge ${s.tone}`}>{s.label}</span>;
}

const ACCESS: Record<string, { label: string; tone: string; hint: string }> = {
  lecture: { label: t('Read'), tone: 'muted', hint: t('Runs directly, even in a simulation') },
  ecriture: { label: t('Write'), tone: 'write', hint: t('Runs directly, except in a simulation') },
  validation: { label: t('With your approval'), tone: 'honey', hint: t('Held in “Approvals”') },
  api: { label: t('Run by the API'), tone: 'muted', hint: t('Run by the model’s API itself: Ava can neither simulate it nor hold it') },
};
export function AccessBadge({ access }: { access: string }) {
  const a = ACCESS[access] ?? { label: access, tone: 'muted', hint: '' };
  return (
    <span className={`badge ${a.tone}`} title={a.hint}>
      {a.label}
    </span>
  );
}

export function Code({ code, language }: { code: string; language: 'typescript' | 'json' | 'markdown' }) {
  const html = hljs.highlight(code, { language }).value;
  return (
    <pre className="code">
      <code dangerouslySetInnerHTML={{ __html: html }} />
    </pre>
  );
}

export function Json({ value }: { value: unknown }) {
  return <Code code={JSON.stringify(value, null, 2) ?? 'undefined'} language="json" />;
}

export function Fold({ summary, children, open }: { summary: ReactNode; children: ReactNode; open?: boolean }) {
  return (
    <details className="fold" open={open}>
      <summary>{summary}</summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}

/** An empty screen: what is missing, in one sentence, and what to do. compact: inside a section, under a heading. */
export function EmptyState({
  icon,
  title,
  children,
  action,
  compact,
}: {
  icon: keyof typeof ICONS;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={compact ? 'empty-state compact' : 'empty-state'}>
      <span className="empty-icon" aria-hidden>
        <Icon name={icon} size={compact ? 18 : 22} />
      </span>
      <strong className="empty-title">{title}</strong>
      {children && <p className="empty-text">{children}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function ErrorBox({ message }: { message?: string }) {
  return message ? <div className="error-box">{message}</div> : null;
}

export const languageOf = (file: string) => (file.endsWith('.ts') ? 'typescript' : file.endsWith('.json') ? 'json' : 'markdown');

// ---- Icons (thin lines, drawn for Ava)
const ICONS = {
  grid: 'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z',
  list: 'M4 6h1 M9 6h11 M4 12h1 M9 12h11 M4 18h1 M9 18h11',
  calendar: 'M4 5.5h16v15H4z M4 10h16 M8 3v4 M16 3v4 M8 14h2 M14 14h2 M8 17h2',
  library: 'M4 4h4v16H4z M10 4h4v16h-4z M16.2 5l3.6-.9 3.6 14.8-3.6.9z',
  shield: 'M12 3 4.5 6v5.5c0 4.6 3.2 8.2 7.5 9.5 4.3-1.3 7.5-4.9 7.5-9.5V6z',
  swap: 'M4 8h15 M15 4l4 4-4 4 M20 16H5 M9 12l-4 4 4 4',
  copy: 'M8.5 8.5h11v11h-11z M5 15.5H4V4h11.5v1',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v5l3 2',
  mail: 'M3 6q0-1 1-1h16q1 0 1 1v12q0 1-1 1H4q-1 0-1-1Z M3 6l9 7 9-7',
  chart: 'M3 20h18 M5 16v-5h2v5z M11 16V4h2v12z M17 16V8h2v8z',
  pie: 'M10 3.5a8.6 8.6 0 1 0 10.5 10H10z M14 2.5a8 8 0 0 1 7.5 7.5H14z',
  pulse: 'M2 12h5l3-8 4 16 3-8h5',
  warning: 'M12 3 2 20h20z M12 9v4 M12 16v.2',
  refresh: 'M20 5v5h-5 M4 19v-5h5 M20 10a8.2 8.2 0 0 0-15-2 M4 14a8.2 8.2 0 0 0 15 2',
  radar: 'M20.5 10a8.8 8.8 0 1 1-6.5-6.5 M16.5 11a4.6 4.6 0 1 1-3.5-3.5 M12 12l8-8',
  book: 'M5 5a2 2 0 0 1 2-2h12v18H7a2 2 0 0 1-2-2z M5 19a2 2 0 0 1 2-2h12 M9 3v7l2-1.6 2 1.6V3',
  document: 'M6 3h8l5 5v13H5V3z M14 3v5h5 M9 12h6 M9 16h4',
  agents: 'M12 2.8 19.8 7.3v9.4L12 21.2l-7.8-4.5V7.3z M12 8.6l3 1.7v3.4L12 15.4l-3-1.7v-3.4z',
  approve: 'M12 3 4.5 6v5.5c0 4.6 3.2 8.2 7.5 9.5 4.3-1.3 7.5-4.9 7.5-9.5V6z M8.8 12.2l2.2 2.2 4.4-4.6',
  notes: 'M6 3.5h10.5A1.5 1.5 0 0 1 18 5v15.5H7.5A1.5 1.5 0 0 1 6 19z M9.5 8h5 M9.5 11.5h5 M18 20.5H7.5A1.5 1.5 0 0 1 6 19',
  history: 'M12 20.5a8.5 8.5 0 1 0-8.5-8.5 M3.5 12V7.5 M3.5 12h4.5 M12 7.5V12l3 2',
  back: 'M14.5 6 8.5 12l6 6',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M12 2.5v2 M12 19.5v2 M4.6 4.6l1.4 1.4 M18 18l1.4 1.4 M2.5 12h2 M19.5 12h2 M4.6 19.4 6 18 M18 6l1.4-1.4',
  moon: 'M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10z',
  play: 'M8 5.5v13l10.5-6.5z',
  pause: 'M9 6v12M15 6v12',
  tools: 'M9 3.5v4 M15 3.5v4 M7 7.5h10v3.5a5 5 0 0 1-10 0z M12 16v4.5',
  lock: 'M7 10.5V8a5 5 0 0 1 10 0v2.5 M5.5 10.5h13v10h-13z M12 14.5v2.5',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z M15.5 15.5l5 5',
  plus: 'M12 5v14 M5 12h14',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.6-2-3.4-2.4.9a7.5 7.5 0 0 0-2.6-1.5L14 2.5h-4l-.4 2.4A7.5 7.5 0 0 0 7 6.4l-2.4-.9-2 3.4 2 1.6a7.6 7.6 0 0 0 0 3l-2 1.6 2 3.4 2.4-.9a7.5 7.5 0 0 0 2.6 1.5l.4 2.4h4l.4-2.4a7.5 7.5 0 0 0 2.6-1.5l2.4.9 2-3.4z',
  key: 'M14.5 9.5a4.5 4.5 0 1 1-1.3-3.2 4.5 4.5 0 0 1 1.3 3.2z M13.2 12.7 20.5 20 M17.5 17l2-2 M15.5 15l1.5-1.5',
  star: 'M12 3.8l2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z',
  download: 'M12 4v11 M7.5 10.5 12 15l4.5-4.5 M5 19.5h14',
  external: 'M14 4.5h5.5V10 M19.5 4.5 11 13 M17 13.5v5a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 4 18.5v-10A1.5 1.5 0 0 1 5.5 7h5',
  stop: 'M7 7h10v10H7z',
  pin: 'M9 3.5h6 M10 3.5v5.5L7 12.5h10L14 9V3.5 M12 12.5v8',
  chat: 'M12 3.2 19.6 7.6v8.8L12 20.8l-2.2-1.3L6 21.2v-3.5L4.4 16.4V7.6z M8.5 10.5h7 M8.5 13.5h4.5',
  send: 'M4.5 12h13 M12.5 6.5 18 12l-5.5 5.5',
  voice: 'M4 10v4 M8 7v10 M12 4v16 M16 7v10 M20 10v4',
  mic: 'M12 3.5a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-5 0V6A2.5 2.5 0 0 1 12 3.5z M6.5 11a5.5 5.5 0 0 0 11 0 M12 16.5v4 M9 20.5h6',
  clip: 'M19.5 11.5l-7.4 7.4a4.6 4.6 0 0 1-6.5-6.5l7.7-7.7a3.1 3.1 0 0 1 4.4 4.4l-7.7 7.7a1.5 1.5 0 0 1-2.2-2.2l7-7',
  web: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17z M3.5 12h17 M12 3.5c2.4 2.3 3.5 5.2 3.5 8.5s-1.1 6.2-3.5 8.5c-2.4-2.3-3.5-5.2-3.5-8.5s1.1-6.2 3.5-8.5z',
  // Three linked honeycomb cells, one after the other.
  flow: 'M6 2.8 9 4.5v3.4L6 9.6 3 7.9V4.5z M18 8.3 21 10v3.4l-3 1.7-3-1.7V10z M6 14.4 9 16.1v3.4L6 21.2l-3-1.7v-3.4z M9 6.6l6 4.6 M15 13.2l-6 4.4',
  up: 'M6 14.5 12 8.5l6 6',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  edit: 'M4.5 19.5l1-4L16 5l3 3L8.5 18.5z M13.8 7.2l3 3',
  close: 'M6.5 6.5l11 11 M17.5 6.5l-11 11',
  menu: 'M4.5 7h15 M4.5 12h15 M4.5 17h15',
  info: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17z M12 11.2v5 M12 7.8v.2',
  bell: 'M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 2h-14z M10 21h4',
  down: 'M6 9.5 12 15.5l6-6',
  phone: 'M8.5 2.8h7A1.7 1.7 0 0 1 17.2 4.5v15a1.7 1.7 0 0 1-1.7 1.7h-7a1.7 1.7 0 0 1-1.7-1.7v-15a1.7 1.7 0 0 1 1.7-1.7z M10.8 18.2h2.4',
} as const;

export function Icon({ name, size = 18 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
      <path d={ICONS[name]} />
    </svg>
  );
}

// The same marker in the list, the agent's page and the dashboard. For created agents, the pattern depends on the
// identifier.
const emblems = new Map<string, [keyof typeof ICONS, string]>([
  ['hive', ['agents', 'honey']], ['carnet', ['book', 'violet']], ['courrier', ['mail', 'blue']],
  ['depenses', ['pie', 'mint']], ['veille', ['radar', 'cyan']], ['rapports', ['document', 'rose']],
  ['coach', ['pulse', 'mint']], ['offres', ['search', 'blue']],
  ['briefing', ['sun', 'honey']], ['bilan-hebdo', ['calendar', 'violet']], ['coach-sportif', ['pulse', 'mint']],
  ['finances', ['pie', 'mint']], ['administratif', ['document', 'rose']], ['infrastructure', ['tools', 'blue']], ['veille-perso', ['radar', 'cyan']],
]);

export function AgentEmblem({ id }: { id: string }) {
  const hash = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0);
  const [icon, tone] = emblems.get(id) ?? [
    (['flow', 'agents', 'star', 'chart', 'web', 'pulse', 'radar'] as const)[hash % 7],
    ['cyan', 'rose', 'violet', 'mint', 'blue', 'honey'][hash % 6],
  ];
  return <span className={`agent-emblem ${tone}`} aria-hidden><Icon name={icon} size={23} /></span>;
}

/** The phone's bell (top bar, Chat bar): to the Notifications page, with the number of unread ones. */
export function NotificationBell({ count, active }: { count: number; active?: boolean }) {
  const label = count ? tn(count, 'Notifications, {n} unread', 'Notifications, {n} unread') : t('Notifications');
  return (
    <a className="bell" href="#/notifications" aria-label={label} aria-current={active ? 'page' : undefined}>
      <Icon name="bell" size={21} />
      {count ? (
        <span className="bell-count" aria-hidden>
          {count}
        </span>
      ) : null}
    </a>
  );
}

export const AVA_MARK = 'M0 27 10 5h5L5 27zM10 5h5l9 22h-5z';
export const AVA_FOLD = 'M19 27 27 5h5l-8 22z';

export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <path d={AVA_MARK} fill="var(--honey)" />
      <path d={AVA_FOLD} fill="var(--claude)" />
    </svg>
  );
}

/** An agent's state, as a honeycomb cell: filled when it is working, outlined when it is waiting. */
export type AgentState = 'running' | 'scheduled' | 'manual' | 'error';
export function HexGlyph({ state, size = 14 }: { state: AgentState; size?: number }) {
  return (
    <svg className={`hex-glyph ${state}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M8 1.2 14 4.6v6.8L8 14.8 2 11.4V4.6z" />
    </svg>
  );
}

// ---- Theme: the system's by default, or the chosen one (kept in this browser)
export type Theme = 'light' | 'dark';
const systemTheme = (): Theme => (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
/** Applies and remembers a theme; null: back to the system's. */
export function chooseTheme(next: Theme | null): void {
  if (next) document.documentElement.dataset.theme = next;
  else delete document.documentElement.dataset.theme;
  try {
    if (next) localStorage.setItem('hive-theme', next);
    else localStorage.removeItem('hive-theme');
  } catch {
    // Storage unavailable: the choice only applies to this page.
  }
  window.dispatchEvent(new Event('hive:theme'));
}

/** The theme displayed, a way to toggle it, and the one chosen (null: the system is followed). */
export function useTheme(): [Theme, () => void, Theme | null] {
  const chosen = () => (document.documentElement.dataset.theme as Theme | undefined) ?? null;
  const [state, setState] = useState(() => ({ choice: chosen(), theme: chosen() ?? systemTheme() }));
  useEffect(() => {
    const update = () => setState({ choice: chosen(), theme: chosen() ?? systemTheme() });
    // The system can change while the page is open (dark theme in the evening).
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    window.addEventListener('hive:theme', update);
    system.addEventListener('change', update);
    return () => {
      window.removeEventListener('hive:theme', update);
      system.removeEventListener('change', update);
    };
  }, []);
  return [state.theme, () => chooseTheme(state.theme === 'dark' ? 'light' : 'dark'), state.choice];
}

// ---- Palette: Ava (by default) or another one, chosen for each device (kept in this browser).
// fond: the palette's dark background, shown in its swatches; favicon: the color of the honeycomb cell in the tab.
export const PALETTES = {
  ava: { label: 'Ava', detail: t('Midnight blue, violet and icy blue.'), fond: '#10132a', accent: '#a892ff', second: '#78caff', favicon: '#b7a4ff' },
  miel: { label: t('Honey'), detail: t('Honey for what needs you, periwinkle for Claude.'), fond: '#101116', accent: '#ffbd42', second: '#3d4bd6', favicon: '#ffbf4a' },
  fuchsia: { label: t('Fuchsia and cyan'), detail: t('Fuchsia for what needs you, cyan for Claude.'), fond: '#101116', accent: '#c2187f', second: '#0b6b86', favicon: '#f472b6' },
  palenight: { label: 'Palenight', detail: t('Inspired by the editor theme: an indigo background, purple for what needs you, blue for Claude.'), fond: '#292d3e', accent: '#c792ea', second: '#82aaff', favicon: '#c792ea' },
  catppuccin: { label: 'Catppuccin', detail: t('Mocha in dark, Latte in light: mauve for what needs you, blue for Claude.'), fond: '#1e1e2e', accent: '#cba6f7', second: '#89b4fa', favicon: '#cba6f7' },
  tokyo: { label: 'Tokyo Night', detail: t('Night in dark, Day in light: blue for what needs you, magenta for Claude.'), fond: '#1a1b26', accent: '#7aa2f7', second: '#d2a6f7', favicon: '#7aa2f7' },
  rosepine: { label: 'Rosé Pine', detail: t('Main in dark, Dawn in light: rose for what needs you, iris for Claude.'), fond: '#191724', accent: '#ebbcba', second: '#c4a7e7', favicon: '#ebbcba' },
  menthe: { label: t('Mint and pink'), detail: t('A slate background, mint for what needs you, pink for Claude.'), fond: '#272930', accent: '#5dcdbb', second: '#e09bb8', favicon: '#5dcdbb' },
} as const;
export type Palette = keyof typeof PALETTES;

/** The favicon follows the palette (the icon of the installed app, a PNG, keeps Ava's colors). */
const faviconSvg = (fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#10132a"/><path transform="translate(3.2 3.2) scale(.8)" d="${AVA_MARK}${AVA_FOLD}" fill="${fill}"/></svg>`;

export function storedPalette(): Palette {
  try {
    const value = localStorage.getItem('hive-palette');
    return value && Object.hasOwn(PALETTES, value) ? (value as Palette) : 'ava';
  } catch {
    return 'ava';
  }
}

/** Applies the palette to the page: data-palette attribute (styles.css) and favicon. */
export function applyPalette(palette: Palette): void {
  if (palette === 'miel') delete document.documentElement.dataset.palette;
  else document.documentElement.dataset.palette = palette;
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (icon) icon.href = palette === 'ava' ? '/favicon.svg' : `data:image/svg+xml,${encodeURIComponent(faviconSvg(PALETTES[palette].favicon))}`;
}

export function usePalette(): [Palette, (palette: Palette) => void] {
  const [palette, setPalette] = useState<Palette>(storedPalette);
  const choose = (next: Palette) => {
    setPalette(next);
    applyPalette(next);
    try {
      if (next === 'ava') localStorage.removeItem('hive-palette');
      else localStorage.setItem('hive-palette', next);
    } catch {
      // storage unavailable: the choice only applies to this page
    }
  };
  return [palette, choose];
}

// ---- Settings: groups of rows (Settings page, Settings tab of an agent)
export type RowState = 'ok' | 'honey' | 'bad' | 'neutre';

export interface SettingsGroup {
  id: string;
  label: string;
  icon: keyof typeof ICONS;
  /** A short sentence next to the title: what the group covers, or who it applies to. */
  scope: string;
  content: ReactNode;
}

/**
 * Settings in groups, with their table of contents. path: their address, which each group completes (“/settings” gives
 * #/settings/data). section: the group to show on arrival.
 */
export function SettingsGroups({ groups, section, path }: { groups: SettingsGroup[]; section?: string; path: string }) {
  const [current, setCurrent] = useState(section ?? groups[0]!.id);
  const ids = groups.map((group) => group.id).join(' ');

  // The requested group stays marked until you scroll yourself: the last ones cannot go all the way up to the top.
  const asked = useRef<string | null>(null);

  function show(id: string, behavior: ScrollBehavior) {
    if (!groups.some((group) => group.id === id)) return;
    asked.current = id;
    setCurrent(id);
    document.getElementById(`group-${id}`)?.scrollIntoView({ block: 'start', behavior });
  }
  useEffect(() => {
    if (!section) return;
    // After App's return to the top of the page, and long enough for the rows above to have their data.
    const timer = setTimeout(() => show(section, 'auto'), 350);
    return () => clearTimeout(timer);
  }, [section]);

  // The group on screen, marked in the table of contents: the last one whose title has passed the top (at the bottom of
  // the page, the last one).
  useEffect(() => {
    const all = ids.split(' ');
    const update = () => {
      if (asked.current) return;
      const bottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      const passed = all.filter((id) => (document.getElementById(`group-${id}`)?.getBoundingClientRect().top ?? Infinity) < 160);
      setCurrent((bottom && window.scrollY > 0 ? all.at(-1) : passed.at(-1)) ?? all[0]!);
    };
    const release = () => {
      asked.current = null;
    };
    const gestures = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;
    window.addEventListener('scroll', update, { passive: true });
    for (const gesture of gestures) window.addEventListener(gesture, release, { passive: true });
    return () => {
      window.removeEventListener('scroll', update);
      for (const gesture of gestures) window.removeEventListener(gesture, release);
    };
  }, [ids]);

  function goTo(id: string) {
    // No hashchange: the page does not reload, but the address can still be shared.
    history.replaceState(null, '', `#${path}/${id}`);
    show(id, matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
  }

  return (
    <div className="settings">
      <nav className="settings-contents" aria-label={t('Settings groups')}>
        {groups.map(({ id, label, icon }) => (
          <button key={id} type="button" aria-current={current === id ? 'true' : undefined} onClick={() => goTo(id)}>
            <Icon name={icon} size={17} />
            {label}
          </button>
        ))}
      </nav>
      <div className="settings-groups">
        {groups.map(({ id, label, scope, content }) => (
          <section key={id} id={`group-${id}`} aria-labelledby={`heading-${id}`}>
            <header>
              <h2 id={`heading-${id}`}>{label}</h2>
              <span>{scope}</span>
            </header>
            <div className="settings-card">{content}</div>
          </section>
        ))}
      </div>
    </div>
  );
}

/**
 * An “i” next to a name: the explanation opens on hover, on keyboard focus or on a tap (a phone has no hover), and closes
 * with Escape or a tap elsewhere. The popover attribute draws it above the page: the card of the settings cuts off
 * whatever sticks out of it.
 */
export function InfoTip({ name, children }: { name: string; children: ReactNode }) {
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const hovering = useRef(false);
  const timer = useRef(0);
  const [open, setOpen] = useState(false);

  // A short delay: crossing the “i” opens nothing, and the mouse has time to reach the text.
  const hover = (event: PointerEvent, inside: boolean) => {
    if (event.pointerType !== 'mouse') return;
    hovering.current = inside;
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(inside), 150);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  useLayoutEffect(() => {
    const box = tip.current;
    if (!open || !box || !root.current) return;
    box.showPopover?.();
    const margin = 12;
    const anchor = root.current.getBoundingClientRect();
    const left = anchor.left + anchor.width / 2 - box.offsetWidth / 2;
    const below = anchor.bottom + 8;
    const fits = below + box.offsetHeight <= innerHeight - margin;
    box.style.left = `${Math.max(margin, Math.min(left, innerWidth - margin - box.offsetWidth))}px`;
    box.style.top = `${fits ? below : Math.max(margin, anchor.top - 8 - box.offsetHeight)}px`;

    const close = () => setOpen(false);
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    // It does not follow the page: scrolling closes it.
    document.addEventListener('scroll', outside, true);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    addEventListener('resize', close);
    return () => {
      document.removeEventListener('scroll', outside, true);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      removeEventListener('resize', close);
      box.hidePopover?.();
    };
  }, [open]);

  return (
    <span className="info-tip" ref={root} onPointerEnter={(e) => hover(e, true)} onPointerLeave={(e) => hover(e, false)}>
      <button
        type="button"
        aria-label={t('About “{name}”', { name })}
        aria-describedby={id}
        onClick={() => setOpen(hovering.current || !open)}
        onFocus={(e) => e.currentTarget.matches(':focus-visible') && setOpen(true)}
        onBlur={() => !hovering.current && setOpen(false)}
      >
        <Icon name="info" size={17} />
      </button>
      <div className="info-tip-text" id={id} role="tooltip" popover="manual" ref={tip}>
        {children}
      </div>
    </span>
  );
}

/**
 * A setting: its name, its current state, and on the right a way to change it (control). Without control, the row
 * unfolds to show children; with it, children stays visible below. The tip needs a control: without one, the row is
 * already a button.
 */
export function Setting({
  id,
  name,
  info,
  state = 'neutre',
  tip,
  control,
  defaultOpen = false,
  children,
}: {
  id: string;
  name: string;
  info: ReactNode;
  tip?: ReactNode;
  state?: RowState;
  control?: ReactNode;
  defaultOpen?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const text = (
    <span className="setting-text">
      <strong>
        {name}
        {control && tip && <InfoTip name={name}>{tip}</InfoTip>}
      </strong>
      <span className={state}>{info}</span>
    </span>
  );
  return (
    <div className={`setting${open ? ' open' : ''}`}>
      {control ? (
        <div className="setting-line">
          {text}
          <div className="setting-control">{control}</div>
        </div>
      ) : (
        <button type="button" className="setting-line" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {text}
          <span className="source-chevron" aria-hidden />
        </button>
      )}
      {(control ? children : open) && (
        <div className="setting-detail" id={id}>
          {children}
        </div>
      )}
    </div>
  );
}

export function Toggle({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="switch">
      <input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch-track" aria-hidden />
    </label>
  );
}

/** Saves what a row changed, and says how it went next to the button. */
export function useSaver(onSaved: () => void) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  async function run(action: () => Promise<unknown>, success = t('Saved.')) {
    setBusy(true);
    setMessage(undefined);
    try {
      await action();
      setMessage({ ok: true, text: success });
      onSaved();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
  }
  // Without text (a switch already shows it), nothing to say.
  const feedback = message?.text && <span className={message.ok ? 'muted small' : 'bad-text small'}>{message.text}</span>;
  return { busy, run, feedback };
}

/** A line to copy, a command to run for example. */
export function LineToCopy({ text }: { text: string }) {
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

/** Who the models come from, and where to create a key. */
export const PROVIDERS: Array<{ id: Provider; name: string; env: string; example: string; site: string; url: string }> = [
  { id: 'anthropic', name: 'Claude', env: 'ANTHROPIC_API_KEY', example: 'sk-ant-…', site: 'platform.claude.com', url: 'https://platform.claude.com/settings/keys' },
  { id: 'openai', name: 'OpenAI', env: 'OPENAI_API_KEY', example: 'sk-…', site: 'platform.openai.com', url: 'https://platform.openai.com/api-keys' },
];

/** Ava's languages, each by its own name. A list, not buttons: it fits however many there are. */
export function LanguageSelect({ label, disabled, onChange }: { label?: string; disabled?: boolean; onChange: (choice: Language) => void }) {
  return (
    <select aria-label={label} value={language()} disabled={disabled} onChange={(e) => onChange(e.target.value as Language)}>
      {codes.map((code) => (
        <option key={code} value={code} lang={code}>
          {LANGUAGES[code].name}
        </option>
      ))}
    </select>
  );
}

// ---- Attached files (chat, Mail form)
export function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    // “data:<type>;base64,<data>”: only the data is kept.
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '');
    reader.onerror = () => reject(reader.error ?? new Error(t('Could not read {name}', { name: file.name })));
    reader.readAsDataURL(file);
  });
}

export function fileSize(bytes: number): string {
  return bytes < 1024 * 1024 ? t('{bytes} KB', { bytes: Math.max(1, Math.round(bytes / 1024)) }) : t('{bytes} MB', { bytes: decimal(bytes / 1024 / 1024) });
}

/** Attached files: sent (under your message) or to be sent (above the input box, with onRemove). */
export function FileChips({ files, onRemove }: { files: Array<{ name: string; size: number }>; onRemove?: (index: number) => void }) {
  return (
    <ul className="chat-files">
      {files.map((file, i) => (
        <li key={`${file.name}-${i}`}>
          <Icon name="clip" size={14} />
          <span className="chat-file-name">{file.name}</span>
          <span className="chat-file-size">{fileSize(file.size)}</span>
          {onRemove && (
            <button className="ghost" onClick={() => onRemove(i)} aria-label={t('Remove {name}', { name: file.name })} title={t('Remove')}>
              ×
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
