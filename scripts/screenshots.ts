// The README screenshots (docs/*.jpg), retaken with one command:
//   npm run screenshots
//   npm run screenshots -- --site      only those of the website, in both languages (site/images/<language>/*.webp)
// On a throwaway Ava: a temporary folder (deleted at the end), the made-up data of screenshots-data.ts and a fake
// Claude, so nothing is billed or sent. The interface is first rebuilt (web/dist, what the server serves), then
// headless Chrome, driven through its debugging protocol, photographs each page and assembles the phone sheets. It
// needs Google Chrome, or CHROME=<path> for another one (Chromium). Ports 3999 (Ava), 8766 (fake Claude) and 9341
// (Chrome) must be free. docs/ is only changed at the end, if all the screenshots succeeded.
//
// The pages and their framing are in the lists below: a page that grows is adjusted there.
import { checkInterface } from './check-interface.ts';
import { codes, type Language } from '../languages/languages.ts';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const PORT_HIVE = 3999;
const PORT_CLAUDE = 8766;
const PORT_CHROME = 9341;
const ADDRESS = `http://localhost:${PORT_HIVE}`;
const PASSWORD = 'screenshots-of-ava';
// The README images: 1600 px wide for the pages, 1500 for the phone sheets.
const PAGE_WIDTH = 1600;
const SHEET_WIDTH = 1500;

// The website: one Ava per language, one after the other, since they use the same ports.
const site = process.argv.find((a) => a.startsWith('--site='))?.slice('--site='.length) as Language | undefined;
if (process.argv.includes('--site')) {
  for (const language of codes) execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', import.meta.filename, `--site=${language}`], { cwd: root, stdio: 'inherit' });
  process.exit();
}

// The interface as it is in the repository: a version built earlier would show old screens.
execFileSync(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'build', '--config', 'web/vite.config.ts', '--logLevel', 'warn'], {
  cwd: root,
  stdio: 'inherit',
});

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-screenshots-'));
const images = path.join(data, 'images');
fs.mkdirSync(images);
// Set before the first import from src/ (the configuration is read on import), and before the repository's .env, which
// does not replace a variable that is already there: no real key and no real data.
Object.assign(process.env, {
  DATA_DIR: data,
  PORT: String(PORT_HIVE),
  HIVE_URL: ADDRESS,
  ANTHROPIC_API_KEY: '',
  OPENAI_API_KEY: '',
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT_CLAUDE}`,
});

const { FAKE_SERVER_DELAY, fakeClaudeServer, fill, fillCorrections, fillForWalkthrough, say } = await import('./screenshots-data.ts');
await fakeClaudeServer(PORT_CLAUDE);
const { setPassword } = await import('../src/core/auth.ts');
await setPassword(PASSWORD);
const walkthrough = process.argv.includes('--test-interface');
// No question to GitHub. The walkthrough looks at the notice of a new version; the README images do not show it.
const { saveUpdateState } = await import('../src/core/hive-settings.ts');
saveUpdateState(walkthrough ? { latest: '99.0.0', checkedAt: new Date().toISOString() } : { check: false });
await import('../src/server.ts');
if (site) await (await import('../src/core/registry.ts')).changeLanguage(site);
const ids = await fill();
if (walkthrough) {
  // A Google account, to look at what it may do. Nothing is asked of Google: the walkthrough stops before.
  const { saveGoogleClient } = await import('../src/tools/google-drive.ts');
  const { connectGoogleMailAccount } = await import('../src/core/mail.ts');
  saveGoogleClient('fake', 'fake');
  connectGoogleMailAccount('alex@example.org', 'fake', { send: true, read: true, calendar: false, events: false });
  await fillForWalkthrough();
  fillCorrections(ids.news, ids.improvement);
}

// ---- What is photographed. A page: the desktop, as a JPEG in docs/. A screen: the phone, for a sheet.
interface Capture {
  name: string;
  route: string;
  width: number;
  height: number;
  phone?: boolean;
  theme?: 'dark' | 'light';
  palette?: string;
  /**
   * The voice conversation: the setting of the fake microphone (screenshots-fake-mic.js), and the button that opens it.
   */
  voice?: string;
  /** Only this part of the page. */
  clip?: { x: number; y: number; width: number; height: number };
  /** How far down the page is scrolled, in pixels. */
  scroll?: number;
  /** The time given to the page before the photo (after the voice conversation opens, if there is one). */
  wait?: number;
}
const page = (name: string, route: string, height: number): Capture => ({ name, route, width: 1280, height });
const screen = (name: string, route: string, other: Partial<Capture> = {}): Capture => ({ name, route, width: 390, height: 844, phone: true, ...other });

const pages = [
  page('chat', `#/chat/${ids.conversation}`, 1300),
  page('agents', '#/', 780),
  page('today', '#/today', 990),
  page('daily', '#/daily', 1000),
  page('improvement', `#/improvements/${ids.improvement}`, 860),
  page('calendar', '#/calendar', 860),
  page('library', '#/library', 900),
  page('spending', '#/costs', 1110),
  page('run', `#/runs/${ids.news}`, 720),
  page('approvals', '#/approvals', 800),
  page('call', `#/calls/${ids.call}`, 860),
  page('notebook', '#/notebook', 760),
  page('tools', '#/agents/news/tools', 760),
];
// The question said to Ava, word by word. It is only sent (finish) for the last two screens: each send creates a
// conversation and runs, which is why the voice comes last (the menu counts the day's runs).
const question = `window.__voice.words = ${JSON.stringify(say('How much did I spend going out?', 'Combien ai-je dépensé en sorties ?'))}.split(' ');`;
const sent = `${question} window.__voice.finish = true; window.__voice.hold = true;`;
// The timings, from the press: “I'm listening” (0.4 s), then the words (0.5 s + 0.28 s per word); the question goes out
// at about 3.2 s, and each reply of the fake server takes FAKE_SERVER_DELAY (Ava, Spending, then Ava).
const screens = [
  screen('today', '#/today'),
  screen('approvals', '#/approvals', { theme: 'light' }),
  screen('calendar', '#/calendar', { palette: 'catppuccin' }),
  // Just after the last word: the last cells that lit up are still glowing.
  screen('listening', '#/chat', { voice: question, wait: 3000 }),
  // While Spending is working: “Handing a task to Spending” under the question.
  screen('thinking', '#/chat', { voice: sent, wait: 3200 + 2.3 * FAKE_SERVER_DELAY }),
  // The reply has arrived: Ava reads it aloud, endlessly (hold).
  screen('speaking', '#/chat', { voice: sent, wait: 3200 + 3 * FAKE_SERVER_DELAY + 2700 }),
];
const sheets = [
  { file: 'voice.jpg', screens: ['listening', 'thinking', 'speaking'] },
  { file: 'phone.jpg', screens: ['today', 'approvals', 'calendar'] },
];

// The website (site/): dark screens, as the page. What only the README shows stays in English.
const sitePages: Capture[] = [page('run', `#/runs/${ids.news}`, 760)];
const siteScreens: Capture[] = [
  screen('daily', '#/daily'),
  screen('approvals', '#/approvals', { scroll: 690 }),
  screen('improvement', `#/improvements/${ids.improvement}`),
  screen('speaking', '#/chat', { voice: sent, wait: 3200 + 3 * FAKE_SERVER_DELAY + 2700 }),
];

// ---- Headless Chrome, through its debugging protocol (a WebSocket).
const profile = path.join(data, 'chrome');
const binary = process.env.CHROME ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const chrome = spawn(binary, ['--headless=new', `--remote-debugging-port=${PORT_CHROME}`, `--user-data-dir=${profile}`, '--hide-scrollbars', '--lang=en-GB', 'about:blank'], { stdio: 'ignore' });
const waitFor = (ms: number) => new Promise((r) => setTimeout(r, ms));
let code = 0;
async function checkOrCapture() {
  const absent = new Promise<never>((_, reject) =>
    chrome.once('error', () => reject(new Error('Chrome not found: install Google Chrome, or give the path of a Chromium browser in CHROME.'))),
  );
  const browser = await Promise.race([connect(), absent]);
  const send = browser.send;
  const evaluate = async (expression: string) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`In the page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  };
  let visit = 0;
  const open = async (url: string) => {
    await send('Page.navigate', { url });
    await waitFor(1800);
  };

  await send('Page.enable');
  await open(`${ADDRESS}/`);
  const connection = await evaluate(
    `fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: '${PASSWORD}' }) }).then((r) => r.status)`,
  );
  if (connection !== 200) throw new Error(`Sign-in refused by the throwaway Ava (${connection})`);

  if (walkthrough) {
    await checkInterface({ send, evaluate, address: ADDRESS, conversation: ids.conversation, report: ids.news, improvement: ids.improvement });
    browser.close();
    return;
  }

  if (process.argv.includes('--demo')) {
    // Imported here: it reads the database, whose folder is set above.
    const { recordDemo } = await import('./demo.ts');
    await recordDemo({ send, evaluate, address: ADDRESS, folder: images, output: path.join(root, 'docs/demo.webp') });
    browser.close();
    return;
  }

  const takeShot = async (c: Capture, scale: number, format: 'jpeg' | 'png' | 'webp') => {
    await send('Emulation.setDeviceMetricsOverride', { width: c.width, height: c.height, deviceScaleFactor: scale, mobile: !!c.phone });
    await send('Emulation.setTouchEmulationEnabled', { enabled: !!c.phone });
    await evaluate(`localStorage.setItem('hive-theme', '${c.theme ?? 'dark'}'); localStorage.setItem('hive-palette', '${c.palette ?? 'ava'}')`);
    const micro = c.voice
      ? (await send('Page.addScriptToEvaluateOnNewDocument', { source: `${fs.readFileSync(path.join(import.meta.dirname, 'screenshots-fake-mic.js'), 'utf8')}\n${c.voice}` })).identifier
      : null;
    // A new address each time: the page reloads in full, even when only the route changes.
    await open(`${ADDRESS}/?capture=${++visit}${c.route}`);
    if (c.voice) {
      await evaluate(`document.querySelector('[aria-label="${site === 'fr' ? 'Conversation vocale' : 'Voice conversation'}"]').click()`);
      await waitFor(c.wait ?? 0);
      await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: micro });
    } else if (c.wait) await waitFor(c.wait);
    if (c.scroll) {
      await evaluate(`scrollTo({ top: ${c.scroll}, behavior: 'instant' })`);
      await waitFor(300);
    }
    if (!(await evaluate('document.querySelector("#root")?.innerText.trim()'))) {
      throw new Error(`Empty screen when taking the screenshot “${c.name}”`);
    }
    const clip = c.clip && { clip: { ...c.clip, scale: 1 } };
    const photo = await send('Page.captureScreenshot', { format, ...(format !== 'png' && { quality: 84 }), ...clip });
    return Buffer.from(photo.data, 'base64');
  };

  if (site) {
    for (const c of [...sitePages, ...siteScreens]) fs.writeFileSync(path.join(images, `${c.name}.webp`), await takeShot(c, c.phone ? 2 : 1.5, 'webp'));
    browser.close();
    const folder = path.join(root, 'site/images', site);
    fs.mkdirSync(folder, { recursive: true });
    for (const c of [...sitePages, ...siteScreens]) fs.copyFileSync(path.join(images, `${c.name}.webp`), path.join(folder, `${c.name}.webp`));
    console.log(`Screenshots retaken in site/images/${site}/: look at them before committing them.`);
    return;
  }

  for (const c of pages) {
    fs.writeFileSync(path.join(images, `${c.name}.jpg`), await takeShot(c, PAGE_WIDTH / c.width, 'jpeg'));
    console.log(`  ${c.name}.jpg`);
  }
  for (const c of screens) fs.writeFileSync(path.join(images, `screen-${c.name}.png`), await takeShot(c, 2, 'png'));

  // The sheets: the screens side by side, rounded and outlined with a thin border (so that dark screens do not get lost
  // in the background), assembled by Chrome in a local page.
  for (const p of sheets) {
    const margin = 35;
    const width = margin * 2 + 390 * p.screens.length + margin * (p.screens.length - 1);
    const html = path.join(images, `${p.file}.html`);
    fs.writeFileSync(
      html,
      `<!doctype html><body style="margin:0;padding:${margin}px;display:flex;gap:${margin}px;background:#070c16">` +
        p.screens.map((n) => `<img src="screen-${n}.png" style="width:390px;height:844px;border-radius:22px;outline:1.5px solid #34405c;outline-offset:1px">`).join('') +
        '</body>',
    );
    await send('Emulation.setDeviceMetricsOverride', { width, height: 844 + margin * 2, deviceScaleFactor: SHEET_WIDTH / width, mobile: false });
    await send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await send('Page.navigate', { url: `file://${html}` });
    await waitFor(500);
    await evaluate('Promise.all([...document.images].map((i) => i.decode()))');
    const photo = await send('Page.captureScreenshot', { format: 'jpeg', quality: 86 });
    fs.writeFileSync(path.join(images, p.file), Buffer.from(photo.data, 'base64'));
    console.log(`  ${p.file}`);
  }
  browser.close();

  for (const file of [...pages.map((c) => `${c.name}.jpg`), ...sheets.map((p) => p.file)]) {
    fs.copyFileSync(path.join(images, file), path.join(root, 'docs', file));
  }
  console.log('Screenshots retaken in docs/: look at them before committing them.');
}

try {
  await checkOrCapture();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  code = 1;
} finally {
  chrome.kill();
  // Chrome must have let go of its profile before the folder is deleted.
  await waitFor(800);
  fs.rmSync(data, { recursive: true, force: true });
  process.exit(code);
}

/** Connects to the Chrome tab as soon as it responds, and returns what is needed to send it commands. */
async function connect() {
  let tabs: Array<{ type: string; webSocketDebuggerUrl: string }> | undefined;
  for (let trial = 0; trial < 60 && !tabs; trial++) {
    try {
      tabs = (await (await fetch(`http://127.0.0.1:${PORT_CHROME}/json/list`)).json()) as typeof tabs;
    } catch {
      await waitFor(250);
    }
  }
  const tab = tabs?.find((o) => o.type === 'page');
  if (!tab) throw new Error(`Chrome does not answer on port ${PORT_CHROME}`);
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let numero = 0;
  // The protocol's responses are free-form: any, rather than copying its types.
  const pending = new Map<number, (message: { result?: any; error?: { message: string } }) => void>();
  ws.addEventListener('message', (e) => {
    const message = JSON.parse(String(e.data));
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  return {
    send: (method: string, params: Record<string, unknown> = {}): Promise<any> =>
      new Promise((resolve, reject) => {
        const id = ++numero;
        pending.set(id, (m) => (m.error ? reject(new Error(`${method} : ${m.error.message}`)) : resolve(m.result)));
        ws.send(JSON.stringify({ id, method, params }));
      }),
    close: () => ws.close(),
  };
}
