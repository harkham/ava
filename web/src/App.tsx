import { BuildInfo } from './version';
import { Fragment, lazy, Suspense, useCallback, useEffect, useRef, useState, type TouchEvent } from 'react';
import { api, type AuthState } from './api';
import { ErrorBox, go, Icon, Logo, NotificationBell, usd, useData, useRoute, useTheme } from './lib';
import { Search } from './Search';
import { closeSplash } from './splash';
import { AgentsPage } from './pages/Agents';
import { NewAgentPage } from './pages/NewAgent';
import { ApprovalsPage } from './pages/Approvals';
import { LoginPage } from './pages/Login';
import { CalendarPage } from './pages/Calendar';
import { ChatPage } from './pages/Chat';
import { CostsPage } from './pages/Costs';
import { DailyPage } from './pages/Daily';
import { HistoryPage } from './pages/History';
import { ReconnectPage } from './pauses';
import { NotesPage } from './pages/Notes';
import { NotificationsPage } from './pages/Notifications';
import { RemindersPage } from './pages/Reminders';
import { SharedFilesPage } from './pages/SharedFiles';
import { TemplatesPage } from './pages/Templates';
import { expectedLanguage, followLanguage, t, tn, tr } from './language';

const LaboratoryPage = lazy(() => import('./pages/Laboratory').then(m => ({ default: m.LaboratoryPage })));
const RunPage = lazy(() => import('./pages/Run').then(m => ({ default: m.RunPage })));
const ToolsPage = lazy(() => import('./pages/Tools').then(m => ({ default: m.ToolsPage })));
const AgentPage = lazy(() => import('./pages/Agent').then(m => ({ default: m.AgentPage })));
const CallPage = lazy(() => import('./pages/Call').then(m => ({ default: m.CallPage })));
const ImprovementPage = lazy(() => import('./pages/Improvement').then(m => ({ default: m.ImprovementPage })));
const TodayPage = lazy(() => import('./pages/Today').then(m => ({ default: m.TodayPage })));
const StartPage = lazy(() => import('./pages/Start').then(m => ({ default: m.StartPage })));
const SettingsPage = lazy(() => import('./pages/Settings').then(m => ({ default: m.SettingsPage })));

/** The sign-in screen as long as there is no session; it comes back as soon as a request finds the session closed. */
export function App() {
  const [auth, setAuth] = useState<AuthState>();
  const [error, setError] = useState<string>();
  const check = useCallback(() => {
    api.authState().then(
      (state) => {
        // The language changed from another device. Not at the first sign-in: it is chosen on this screen.
        if (state.passwordSet && followLanguage(expectedLanguage(state))) return location.reload();
        setAuth(state);
        setError(undefined);
      },
      (e: Error) => setError(e.message),
    );
  }, []);
  useEffect(() => {
    check();
    const closed = () => setAuth((state) => (state ? { ...state, connected: false } : state));
    window.addEventListener('hive:signed-out', closed);
    return () => window.removeEventListener('hive:signed-out', closed);
  }, [check]);
  useEffect(() => {
    if (auth || error) closeSplash();
  }, [auth, error]);

  if (!auth) {
    return error ? (
      <main className="login-screen">
        <ErrorBox message={t('Ava is not responding: {error}', { error })} />
      </main>
    ) : null;
  }
  if (!auth.connected) return <LoginPage state={auth} onConnected={check} />;
  return <Shell />;
}

/** The bottom panel follows the finger, and closes when you pull it down. */
// Outside the component: a refresh in the middle of the gesture must not lose where the finger started.
let start: number | undefined;
function swipeDown(close: () => void) {
  const distance = (e: TouchEvent) => Math.max(0, e.changedTouches[0]!.clientY - start!);
  return {
    onTouchStart: (e: TouchEvent<HTMLElement>) => {
      // A menu taller than the screen scrolls first.
      start = e.currentTarget.scrollTop > 0 ? undefined : e.touches[0]!.clientY;
    },
    onTouchMove: (e: TouchEvent<HTMLElement>) => {
      if (start !== undefined) e.currentTarget.style.translate = `0 ${distance(e)}px`;
    },
    onTouchCancel: (e: TouchEvent<HTMLElement>) => {
      e.currentTarget.style.translate = '';
      start = undefined;
    },
    onTouchEnd: (e: TouchEvent<HTMLElement>) => {
      if (start === undefined) return;
      if (distance(e) > 70) close();
      else e.currentTarget.style.translate = '';
      start = undefined;
    },
  };
}

const START_SEEN = 'ava-first-steps';

function Shell() {
  const route = useRoute();
  const [theme, toggleTheme] = useTheme();
  const themeLabel = theme === 'dark' ? t('Switch to the light theme') : t('Switch to the dark theme');
  const themeButton = (
    <button className="theme-toggle ghost" onClick={toggleTheme} title={themeLabel} aria-label={themeLabel}>
      <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={19} />
    </button>
  );
  const { data: overview, reload } = useData(api.overview, [route.join('/')], 5000);
  const [section, param, sub] = route;
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    window.scrollTo(0, 0);
    // Opacity only: a movement would shift the fixed bars during the animation. Not on the Chat, where going from a new
    // conversation to its number would make the reply being written flicker.
    if (section === 'chat' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    main.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
  }, [section, param]);
  // The number of pending decisions, on the icon of the installed app (no effect elsewhere).
  const pending = (overview?.pendingApprovals ?? 0) + (overview?.pendingQuestions ?? 0) + (overview?.pendingImprovements ?? 0);
  useEffect(() => {
    if (!('setAppBadge' in navigator)) return;
    void (pending ? navigator.setAppBadge(pending) : navigator.clearAppBadge()).catch(() => undefined);
  }, [pending]);

  // Three groups: the work (what you start and what is waiting for you), what your agents use, activity and settings.
  const nav = [
    { href: '#/today', label: t('Today'), icon: 'sun', active: section === 'today' || section === 'daily' },
    { href: '#/chat', label: 'Chat', icon: 'chat', active: section === 'chat' },
    { href: '#/', label: t('Agents'), icon: 'agents', active: !section || section === 'agents' || section === 'new-agent' },
    { href: '#/approvals', label: t('Approvals'), icon: 'approve', active: section === 'approvals' || section === 'improvements', count: pending },
    { href: '#/notebook', label: t('Notebook'), icon: 'notes', active: section === 'notebook' },
    { href: '#/tools', label: t('Tools'), icon: 'tools', active: section === 'tools' || section === 'calls' },
    { href: '#/library', label: t('Library'), icon: 'library', active: section === 'library' },
    { href: '#/calendar', label: t('Calendar'), icon: 'calendar', active: section === 'calendar' || section === 'reminders' },
    { href: '#/notifications', label: t('Notifications'), icon: 'bell', active: section === 'notifications', count: overview?.unreadNotifications ?? 0, countLabel: t('unread') },
    { href: '#/history', label: t('History'), icon: 'history', active: section === 'history' || section === 'runs' || section === 'laboratory' },
    { href: '#/settings', label: t('Settings'), icon: 'settings', active: section === 'settings', alert: !!overview && !overview.modelReady },
  ] as const;
  const groups = [nav.slice(0, 4), nav.slice(4, 7), nav.slice(7)];
  // Phone: four shortcuts at the bottom of the screen, the rest behind “More”.
  const primary = nav.slice(0, 4);
  const more = nav.slice(4);
  const [moreOpen, setMoreOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  const openSearch = () => {
    setMoreOpen(false);
    setSearchOpen(true);
  };
  useEffect(() => {
    const open = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openSearch();
      }
    };
    const close = () => setSearchOpen(false);
    window.addEventListener('keydown', open);
    window.addEventListener('hashchange', close);
    return () => {
      window.removeEventListener('keydown', open);
      window.removeEventListener('hashchange', close);
    };
  }, []);
  useEffect(() => setMoreOpen(false), [route.join('/')]);
  useEffect(() => {
    if (!moreOpen) return;
    const close = (e: KeyboardEvent) => e.key === 'Escape' && setMoreOpen(false);
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [moreOpen]);
  // The first steps, as long as they are open: once per tab, and only from the pages Ava opens on (the installed app starts
  // on the Chat). Then you go where you want, and Today lists what is left.
  const home = !param && (!section || section === 'today' || section === 'chat');
  const firstSteps = !!overview?.setup?.open;
  useEffect(() => {
    if (section === 'start') sessionStorage.setItem(START_SEEN, '1');
    else if (firstSteps && home && !sessionStorage.getItem(START_SEEN)) go('/start');
  }, [firstSteps, home, section]);
  const moreAlert = more.some((item) => 'alert' in item && item.alert);

  // Alone on the screen: nothing else is of use yet.
  if (section === 'start') return <Suspense><StartPage param={param} onChange={reload} /></Suspense>;

  let page;
  if (section === 'today') page = <TodayPage setup={overview?.setup} onChange={reload} />;
  else if (section === 'daily') page = <DailyPage onChange={reload} />;
  else if (section === 'agents' && param) page = <AgentPage key={param} id={param} tab={sub} section={route[3]} overview={overview} />;
  else if (section === 'reconnect' && param) page = <ReconnectPage key={param} connection={param} />;
  else if (section === 'improvements' && param) page = <ImprovementPage key={param} id={Number(param)} onChange={reload} />;
  else if (section === 'new-agent') page = <NewAgentPage />;
  else if (section === 'laboratory' && param) page = <LaboratoryPage key={param} id={Number(param)} overview={overview} />;
  else if (section === 'runs' && param) page = <RunPage key={param} id={Number(param)} />;
  else if (section === 'calls' && param) page = <CallPage key={param} id={Number(param)} />;
  else if (section === 'library') page = <TemplatesPage />;
  else if (section === 'calendar') page = <CalendarPage />;
  else if (section === 'reminders') page = <RemindersPage focus={param ? Number(param) : undefined} />;
  else if (section === 'approvals') page = <ApprovalsPage onChange={reload} focus={Number(param)} />;
  else if (section === 'notebook' && param === 'files') page = <SharedFilesPage />;
  else if (section === 'notebook') page = <NotesPage />;
  // #/chat/report/<no.>: a new conversation about the report of a run (“Discuss”).
  else if (section === 'chat' && param === 'report' && sub) page = <ChatPage aboutRunId={Number(sub)} overview={overview} />;
  // #/chat/voice: a new conversation, by voice, right away (the “Talk to Ava” shortcut).
  else if (section === 'chat' && param === 'voice') page = <ChatPage listen overview={overview} />;
  // #/chat/share: a new conversation with what another app shared (web/src/share.ts).
  else if (section === 'chat' && param === 'share') page = <ChatPage shared overview={overview} />;
  else if (section === 'chat') page = <ChatPage id={param ? Number(param) : undefined} overview={overview} />;
  else if (section === 'tools') page = <ToolsPage param={param} message={sub} />;
  else if (section === 'history') page = <HistoryPage preset={param} />;
  else if (section === 'costs') page = <CostsPage />;
  else if (section === 'settings') page = <SettingsPage section={param} onChange={reload} />;
  else if (section === 'notifications') page = <NotificationsPage onSeen={reload} />;
  else page = <AgentsPage overview={overview} />;

  return (
    <div className="layout">
      {searchOpen && <Search close={() => setSearchOpen(false)} />}
      <aside className="sidebar">
        <div className="brand-row">
          <a className="brand" href="#/" aria-label={t('Ava, home')}>
            <Logo size={32} />
            <span>Ava</span>
          </a>
          {themeButton}
        </div>
        <button className="open-search" onClick={openSearch} aria-keyshortcuts={'Meta+k Control+k'}>
          <Icon name="search" size={17} /> {tr('Search <kbd>{shortcut}</kbd>', { shortcut, kbd: (x) => <kbd>{x}</kbd> })}
        </button>
        <nav aria-label={t('Main navigation')}>
          {groups.map((group, g) => (
            <Fragment key={g}>
              <span className="nav-group">{[t('Workspace'), t('Resources'), t('Activity and settings')][g]}</span>
              {group.map((item) => (
                <a key={item.href} href={item.href} className={item.active ? 'active' : ''} aria-current={item.active ? 'page' : undefined}>
                  <Icon name={item.icon} />
                  <span className="nav-label">{item.label}</span>
                  {'alert' in item && item.alert ? <span className="dot" aria-label={t('To complete')} /> : null}
                  {'count' in item && item.count ? (
                    <span className="count" aria-label={`${item.count} ${'countLabel' in item ? item.countLabel : t('pending')}`}>
                      {item.count}
                    </span>
                  ) : null}
                </a>
              ))}
            </Fragment>
          ))}
        </nav>
        <div className="sidebar-foot">
          <BuildInfo update={overview?.update} />
          {/* The day and the month in two boxes: the whole box leads to History or to Spending. */}
          {overview && (
            <div className="ledger">
              <a href="#/history/today" title={t('Today’s runs##link title')}>
                <span className="ledger-label"><Icon name="pulse" size={16} /> {t('Today’s runs')}</span>
                <span className="ledger-value">
                  <strong>{overview.runsToday}</strong>
                </span>
                {overview.errorsToday ? (
                  <span className="ledger-alert">
                    <span className="sr-only">, </span>
                    {t('{errorsToday} failed', { errorsToday: overview.errorsToday })}
                  </span>
                ) : null}
              </a>
              <a href="#/costs" title={t('What each agent has spent')}>
                <span className="ledger-label"><Icon name="chart" size={16} /> {t('Cost this month')}</span>
                <span className="ledger-value">
                  <strong>{usd(overview.costMonth)}</strong>
                </span>
              </a>
            </div>
          )}
        </div>
      </aside>
      {/* Phone: a thin bar at the top, with the bell. Not on the Chat, which already has its own (the bell is in it). */}
      {section !== 'chat' && (
        <header className="topbar">
          <a className="brand" href="#/" aria-label={t('Ava, home')}>
            <Logo size={22} />
            <span>Ava</span>
          </a>
          <button className="ghost open-search-mobile" onClick={openSearch} aria-label={t('Search Ava')}><Icon name="search" size={20} /></button>
          {themeButton}
          <NotificationBell count={overview?.unreadNotifications ?? 0} active={section === 'notifications'} />
        </header>
      )}
      <main className="main" ref={main}>
        <Suspense fallback={<p className="muted">{t('Loading…')}</p>}>{page}</Suspense>
      </main>

      {/* Phone: the navigation under the thumb. */}
      <nav className="tabbar" aria-label={t('Main navigation')}>
        {primary.map((item) => (
          <a key={item.href} href={item.href} className={item.active ? 'tab active' : 'tab'} aria-current={item.active ? 'page' : undefined}>
            <span className="tab-icon">
              <Icon name={item.icon} size={22} />
              {'count' in item && item.count ? (
                <span className="tab-count" aria-label={t('{count} pending', { count: item.count })}>
                  {item.count}
                </span>
              ) : null}
            </span>
            <span className="tab-label">{item.label}</span>
          </a>
        ))}
        <button
          type="button"
          className={more.some((item) => item.active) || moreOpen ? 'tab active' : 'tab'}
          aria-expanded={moreOpen}
          aria-controls="more-menu"
          onClick={() => setMoreOpen(!moreOpen)}
        >
          <span className="tab-icon">
            <Icon name="menu" size={22} />
            {moreAlert && <span className="tab-dot" aria-label={t('A setting needs completing')} />}
          </span>
          <span className="tab-label">{t('More')}</span>
        </button>
      </nav>
      {moreOpen && (
        <>
          <div className="sheet-backdrop" onClick={() => setMoreOpen(false)} aria-hidden />
          <div className="sheet" id="more-menu" role="dialog" aria-label={t('More')} {...swipeDown(() => setMoreOpen(false))}>
            <span className="sheet-handle" aria-hidden />
            {section === 'chat' && (
              <button className="sheet-link" onClick={openSearch}><Icon name="search" />{t('Search Ava')}</button>
            )}
            {more.map((item) => (
              <a
                key={item.href}
                href={item.href}
                className={item.active ? 'sheet-link active' : 'sheet-link'}
                aria-current={item.active ? 'page' : undefined}
                onClick={() => setMoreOpen(false)}
              >
                <Icon name={item.icon} />
                <span>{item.label}</span>
                {'alert' in item && item.alert ? <span className="dot" aria-label={t('To complete')} /> : null}
                {'count' in item && item.count ? (
                  <span className="count" aria-label={`${item.count} ${'countLabel' in item ? item.countLabel : t('pending')}`}>
                    {item.count}
                  </span>
                ) : null}
              </a>
            ))}
            <div className="sheet-foot">
              {overview && (
                <span className="muted small">
                  {t('Today')}{' '}
                  <a href="#/history" onClick={() => setMoreOpen(false)}>
                    {tn(overview.runsToday, '{n} run', '{n} runs')}
                    {overview.errorsToday ? <span className="bad-text">{t(', {errorsToday} failed', { errorsToday: overview.errorsToday })}</span> : null}
                  </a>
                  {tr(', this month <a>{costMonth}</a>', { costMonth: usd(overview.costMonth), a: (x) => <a href="#/costs" onClick={() => setMoreOpen(false)}>{x}</a> })}
                </span>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
