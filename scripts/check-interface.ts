// A walk through the throwaway Ava of the screenshots. The clicks go through the components and the real routes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

/** The ElevenLabs voices of an account, in the page: nothing is asked of ElevenLabs. */
const fakeVoices = `
  const realFetch = window.fetch.bind(window);
  window.fetch = (url, init) => (url === '/api/voice/eleven' ? Promise.resolve(Response.json({
    configured: true, error: null, budget: 5, spent: 0.42,
    voices: [{ id: 'camille1', name: 'Camille', accent: 'parisian', speaks: true, calls: true }, { id: 'brian1', name: 'Brian', accent: null, speaks: false, calls: false }],
  })) : realFetch(url, init));`;

export async function checkInterface({ send, evaluate, address, conversation, report, improvement }: {
  send: (method: string, params: Record<string, unknown>) => Promise<any>;
  evaluate: (expression: string) => Promise<any>;
  address: string;
  conversation: number;
  report: number;
  improvement: number;
}) {
  const wait = async (condition: string) => {
    for (let i = 0; i < 120; i++) {
      if (await evaluate(condition)) return;
      await pause(100);
    }
    throw new Error(condition + ': ' + await evaluate('document.body.innerText.slice(-650)'));
  };
  const page = async (route: string, selector: string) => {
    await evaluate(`location.hash = ${JSON.stringify(route)}`);
    await wait(`!!document.querySelector('${selector}')`);
  };
  const click = async (label: string) => {
    const button = `[...document.querySelectorAll('button,a')].find(b => b.innerText.trim() === ${JSON.stringify(label)} && !b.disabled)`;
    await wait(`!!${button}`);
    await evaluate(`${button}.click()`);
  };
  const input = async (selector: string, value: string) => {
    await evaluate(`(() => {
      const field = document.querySelector('${selector}');
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
  };
  for (const width of [1280, 390]) {
    const mobile = width === 390;
    const inspect = async (name: string) => {
      await pause(200);
      assert.equal(await evaluate('document.documentElement.scrollWidth - innerWidth'), 0, name + ' overflows at ' + width);
      const tight = `[...document.querySelectorAll('select')].filter((s) => { const c = getComputedStyle(s); return c.appearance !== 'none' || parseFloat(c.paddingRight) < 30 || c.backgroundImage === 'none' }).length`;
      assert.equal(await evaluate(tight), 0, name + ': a list without its arrow, or without room for it, at ' + width);
      if (process.env.HIVE_SCREENSHOTS_TEST) {
        const image = await send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(process.env.HIVE_SCREENSHOTS_TEST, name + '-' + width + '.png'), Buffer.from(image.data, 'base64'));
      }
    };
    // The “i” of the protection: closed at first, opened by a real tap or by the mouse, whole on the screen, then closed.
    const infoTip = async (name: string) => {
      const tip = 'document.querySelector(".info-tip-text")';
      await wait('!!' + tip);
      assert.equal(await evaluate(tip + '.matches(":popover-open")'), false, name + ' opens by itself at ' + width);
      await evaluate('document.querySelector(".info-tip > button").scrollIntoView({ block: "center" })');
      await pause(200);
      const { x, y } = JSON.parse(await evaluate('(() => { const r = document.querySelector(".info-tip > button").getBoundingClientRect(); return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 }) })()'));
      if (mobile) {
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await wait(tip + '.matches(":popover-open")');
      const outside = `(() => { const r = ${tip}.getBoundingClientRect(); return r.width < 200 || r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight })()`;
      assert.equal(await evaluate(outside), false, name + ' is cut off at ' + width);
      await inspect(name);
      if (mobile) {
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 8, y: 80 }] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
      await wait('!' + tip + '.matches(":popover-open")');
      if (mobile) return;
      // With the keyboard: it opens when Tab reaches it, and Escape closes it.
      const press = async (key: string, code: number) => {
        for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code });
      };
      await evaluate('document.querySelector("[aria-controls=agent-cap]").focus()');
      await press('Tab', 9);
      await wait(tip + '.matches(":popover-open")');
      await press('Escape', 27);
      await wait('!' + tip + '.matches(":popover-open")');
    };
    await send('Emulation.setDeviceMetricsOverride', { width, height: mobile ? 844 : 960, deviceScaleFactor: 1, mobile });
    await evaluate(`localStorage.setItem('hive-theme','${mobile ? 'light' : 'dark'}')`);
    await send('Page.navigate', { url: address + '/?test=' + width + '#/agents/news' });
    await wait('!!document.querySelector(".last-answer")');
    assert.equal(await evaluate('document.title'), 'Ava');
    await wait('!!document.querySelector(".build-info")');
    assert.match(await evaluate('document.querySelector(".build-info").textContent'), /^(Development|v\d+\.\d+\.\d+)/);
    await inspect('agent');
    await click('Instructions');
    await wait('!!document.querySelector(".instructions textarea")');
    const original = await evaluate('document.querySelector(".instructions textarea").value');
    await input('.instructions textarea', 'Temporary role ' + width);
    await click('Save the instructions');
    await wait('document.querySelector(".instructions .fold summary")?.innerText.includes("(' + (mobile ? 3 : 1) + ')")');
    await evaluate('document.querySelector(".instructions summary").click(); document.querySelector(".instructions .fold .fold summary").click()');
    await click('Restore into the draft');
    assert.equal(await evaluate('document.querySelector(".instructions textarea").value'), original);
    await click('Save the instructions');
    await wait('document.querySelector(".instructions .fold summary")?.innerText.includes("(' + (mobile ? 4 : 2) + ')")');
    await inspect('instructions');
    await click('Memory');
    await wait('document.body.innerText.includes("Available notes")');
    await evaluate('document.querySelector(".agent-tabs button:last-child").click()');
    await wait('!!document.querySelector(".runs-table")');
    await inspect('history');
    await evaluate('document.querySelector(".agent-tabs button:nth-child(3)").click()');
    await wait('!!document.querySelector("[aria-controls=agent-launch]")');
    await evaluate('document.querySelector("[aria-controls=agent-launch]").click()');
    await wait('!!document.querySelector(".setup.watch") || !!document.querySelector(".setting.open .field .switch input:not(:disabled)")');
    await evaluate('if(!document.querySelector(".setup.watch")) document.querySelector(".setting.open .field .switch input").click()');
    await wait('!!document.querySelector(".setup.watch")');
    await evaluate(`const choix${width} = document.querySelector('.watch option[value="items"]').parentElement;
      choix${width}.value='items'; choix${width}.dispatchEvent(new Event('change',{bubbles:true}))`);
    await wait('!!document.querySelector(".field-pair")');
    await inspect('watch');
    await infoTip('protection-tip');
    await page('#/today', '.widget-nouveautes .today-row');
    // The notice of a new version, hidden on the phone at the end; it stays next to the version number.
    await wait('document.querySelector(".update-notice")?.innerText.includes("Ava 99.0.0 is available")');
    assert.equal(await evaluate('document.querySelector(".build-update").textContent'), '99.0.0 is available');
    assert.match(await evaluate('document.querySelector(".pause-card").parentElement.innerText'), /News: an old mistake is back/);
    await inspect('today');
    if (mobile) {
      await evaluate('document.querySelector(".update-notice button").click()');
      await wait('!document.querySelector(".update-notice")');
      await wait('fetch("/api/settings/updates").then((r) => r.json()).then((u) => u.available.hidden)');
    }
    // Two requests from the same run: the list to confirm, canceled on the computer, accepted on the phone.
    await page('#/approvals', '.approval-job');
    await inspect('approvals');
    await click('Accept all (2)');
    await wait('document.querySelectorAll("form.decide-all li").length === 2');
    await inspect('accept-all');
    if (mobile) {
      await evaluate('document.querySelector("form.decide-all button.primary").click()');
      await wait('!document.querySelector(".approval-job") && document.querySelectorAll(".table .badge.ok").length === 2');
    } else {
      await evaluate('document.querySelector("form.decide-all .ghost").click()');
      await click('Decline all');
      await wait('!!document.querySelector("form.decide-all input")');
      await inspect('decline-all');
    }
    // An agent that Ava wants to change: what changes, then the lines that go and those that come.
    await wait('!!document.querySelector(".approval .changes .ajout")');
    assert.match(await evaluate('document.querySelector(".approval:has(.changes)").innerText'), /Schedule: 0 7 \* \* 1 → 0 7 \* \* 1-5/);
    await evaluate('document.querySelector(".approval:has(.changes)").scrollIntoView()');
    await evaluate('scrollBy(0, -80)');
    await inspect('agent-change');
    // A reminder added by hand, another one already sent: “again in…”, then both deleted.
    await page('#/reminders', '.reminders form');
    await input('.reminders form input:not([type])', 'Take out the bins ' + width);
    await click('Add');
    await wait('document.querySelector(".reminder-row strong")?.textContent === "Take out the bins ' + width + '"');
    // The calendar and Today have it too.
    await page('#/calendar', '.calendar-day[aria-label*="Take out the bins"]');
    await evaluate(`document.querySelector('.calendar-day[aria-label*="Take out the bins"]').click()`);
    await wait(`!!document.querySelector('.calendar-detail a[href^="#/reminders/"]')`);
    await inspect('calendar');
    await page('#/today', '.today-row[href^="#/reminders/"]');
    await evaluate(`document.querySelector('.today-row[href^="#/reminders/"]').scrollIntoView({ block: 'center' })`);
    await inspect('today-reminder');
    const sent = await evaluate(`fetch('/api/reminders').then((r) => r.json()).then((view) => view.sent[0].id)`);
    await page('#/reminders/' + sent, '.reminder-open');
    await inspect('reminders');
    await click('In 1 hour');
    await wait('document.querySelectorAll(".reminders > section:nth-of-type(2) .reminder-row").length === 2');
    for (let left = 2; left > 0; left--) {
      await evaluate('document.querySelector(".reminders > section:nth-of-type(2) .reminder-row button").click()');
      await wait('document.querySelectorAll(".reminders > section:nth-of-type(2) .reminder-row").length === ' + (left - 1));
    }
    await page('#/settings', 'select:has(option[lang])');
    await evaluate('document.querySelector("select:has(option[lang])").scrollIntoView({ block: "center" })');
    await inspect('settings');
    await page('#/settings/data', '#setting-updates');
    await evaluate('document.querySelector("#setting-updates").scrollIntoView({ block: "center" })');
    await inspect('settings-updates');
    // One of the first steps on its own, on an Ava without HTTPS: how to get an address, then back to Today.
    await page('#/start/phone', '.start-note');
    await evaluate('document.querySelectorAll(".start-more").forEach((d) => (d.open = true))');
    await inspect('start-phone');
    await click('Close');
    await wait('!!document.querySelector(".today-grid")');
    // What Ava may do with an account: the boxes ticked are what is asked of Google; a reading server for SMTP.
    const source = (name: string) => `[...document.querySelectorAll('.source-row-head')].find((b) => b.querySelector('.source-name').textContent === '${name}')`;
    const tickedRights = async () => new URL(await evaluate('document.querySelector(".google-rights a.primary").href')).searchParams.get('rights');
    await page('#/tools', '.source-row-head');
    await evaluate(source('Mail') + '.click()');
    await click('Access');
    assert.equal(await tickedRights(), 'send,read');
    await evaluate('document.querySelector(".google-rights").scrollIntoView({ block: "center" })');
    await inspect('mail-rights');
    await click('Cancel');
    await click('Add an SMTP account');
    await evaluate('document.querySelector(".mail-form input[type=checkbox]").click()');
    await wait('!!document.querySelector(".mail-form input[placeholder=\\"imap.example.com\\"]")');
    await evaluate('document.querySelector(".mail-form input[type=checkbox]").scrollIntoView({ block: "center" })');
    await inspect('mail-reading');
    await evaluate(source('Mail') + '.click()');
    await evaluate(source('Google Calendar') + '.click()');
    await evaluate(source('Google Calendar') + '.scrollIntoView()');
    await evaluate('scrollBy(0, -80)');
    await inspect('google-calendar');
    await click('Allow the calendar');
    assert.equal(await tickedRights(), 'send,read,calendar');
    // Changing events goes with the calendar: ticked with it, and unticked with it.
    const right = (name: string) => `[...document.querySelectorAll('.google-rights label')].find((l) => l.innerText.includes(${JSON.stringify(name)})).querySelector('input')`;
    await evaluate(right('Add and change events') + '.click()');
    assert.equal(await tickedRights(), 'send,read,calendar,events');
    await evaluate('document.querySelector(".google-rights").scrollIntoView({ block: "center" })');
    await inspect('calendar-rights');
    await evaluate(right('Read the calendar') + '.click()');
    assert.equal(await tickedRights(), 'send,read');
    await evaluate(source('Google Calendar') + '.click()');
    // The corrections of an agent: what the last check gave, then a rule rewritten, and the proposal that breaks one.
    await page('#/agents/news/code', '.correction-list');
    assert.deepEqual(await evaluate('[...document.querySelectorAll(".correction-list summary .badge")].map((b) => b.innerText)'), ['Is back', 'Not every time', 'Holds', 'Not checked']);
    assert.equal(await evaluate('document.querySelector(".corrections .row.between .small").innerText.split(" · ")[0]'), '1 of 3 hold');
    await evaluate('document.querySelector(".correction-list li:first-child details").open = true');
    await evaluate('document.querySelector(".corrections").scrollIntoView()');
    await evaluate('scrollBy(0, -80)');
    await inspect('corrections');
    await evaluate(`document.querySelector('.correction-list li:first-child .row button').click()`);
    await wait('!!document.querySelector(".correction-body textarea")');
    await evaluate('document.querySelector(".correction-body textarea").scrollIntoView({ block: "center" })');
    await inspect('correction-rule');
    await page('#/improvements/' + improvement, '.improvement-decision');
    assert.match(await evaluate('document.querySelector(".corrections").innerText'), /1 of 2 hold[\s\S]*Is back[\s\S]*five points at most/);
    await evaluate('document.querySelector(".corrections").scrollIntoView()');
    await evaluate('scrollBy(0, -80)');
    await inspect('corrections-proposal');
    // The corrections not checked yet with the general model, and what checking them would cost.
    await page('#/settings/data', '.unchecked button');
    assert.match(await evaluate('document.querySelector(".unchecked").innerText'), /^1 correction you accepted was not checked with this model: Notebook\.\s+Check now\s+About /);
    await evaluate('document.querySelector(".unchecked").scrollIntoView({ block: "center" })');
    await inspect('general-model');
    // An address from before version 0.3, as in an old notification.
    await page('#/laboratoire/' + report, '.lab-source');
    await click('+ Add a variant');
    await click('Compare the 2 variants');
    if (mobile) await wait('!!document.querySelector("select[aria-label=Comparison]")');
    await wait('document.querySelectorAll(".lab-rating").length === 2');
    await evaluate('document.querySelector(".lab-rating button").click()');
    await wait('!!document.querySelector(".lab-rating [aria-pressed=true]")');
    await inspect('lab');
    await page('#/chat/' + conversation, '.exchange');
    await evaluate('document.querySelector("[aria-controls=chat-list]").click()');
    await click('Rename');
    await input('.chat-list-foot input', 'Trial ' + width);
    await click('Save');
    await wait('document.querySelector(".chat-bar-title").textContent === "Trial ' + width + '"');
    await click(mobile ? 'Unpin' : 'Pin');
    await click('Archive');
    await wait('document.body.innerText.includes("Unarchive")');
    await inspect('conversations');
    if (!mobile) {
      // A narrow window, just above the phone layout: a long title is cut, without covering the buttons.
      await send('Emulation.setDeviceMetricsOverride', { width: 880, height: 700, deviceScaleFactor: 1, mobile });
      await evaluate('document.querySelector(".chat-bar-title").textContent = "A long title ".repeat(12)');
      const bar = JSON.parse(await evaluate(`JSON.stringify([...document.querySelectorAll('.chat-bar-button, .chat-bar-title')].map((e) => e.getBoundingClientRect()).sort((a, b) => a.x - b.x))`));
      for (const [i, box] of bar.entries()) if (i > 0) assert.ok(box.x >= bar[i - 1].right, 'the chat title covers a button');
      assert.ok(bar.every((box: { height: number }) => box.height < 45), 'a button of the chat bar is on two lines');
      await evaluate(`document.querySelector(".chat-bar-title").textContent = "Trial ${width}"`);
      await send('Emulation.setDeviceMetricsOverride', { width, height: 960, deviceScaleFactor: 1, mobile });
    }
    await click('Unarchive');
    await click('Create an agent');
    await wait('document.querySelector(".chat-composer textarea").value.includes("creating an agent")');
    await input('.chat-composer textarea', '@ca');
    await wait('!!document.querySelector(".mention-list button")');
    await evaluate('document.querySelector(".mention-list button").click()');
    assert.equal(await evaluate('document.querySelector(".chat-composer textarea").value'), '@carnet ');
    await input('.chat-composer textarea', 'Test review');
    await evaluate('document.querySelector("button[aria-label=Send]").click()');
    await wait('!!document.querySelector(".chat-reply.en_cours")');
    await wait('!!document.querySelector(".exchange:last-child .chat-reply.termine")');
    await wait('performance.getEntriesByType("resource").some(r => r.name.includes("/stream?"))');
    await inspect('chat');
    // “Share” → Ava, as Android sends it: the form goes to the service worker, and the Chat has it in its message box.
    await evaluate('new Promise((ready) => { const check = () => (navigator.serviceWorker.controller ? ready(true) : setTimeout(check, 100)); check(); })');
    await evaluate(`(() => {
      const form = Object.assign(document.createElement('form'), { method: 'POST', action: '/share', enctype: 'multipart/form-data' });
      const field = (name, value) => form.append(Object.assign(document.createElement('input'), { name, value }));
      field('title', 'Opening hours');
      field('text', 'https://library.example.org/hours');
      const files = Object.assign(document.createElement('input'), { type: 'file', name: 'files' });
      const chosen = new DataTransfer();
      chosen.items.add(new File(['Open on Saturday'], 'hours.txt', { type: 'text/plain' }));
      files.files = chosen.files;
      form.append(files);
      document.body.append(form);
      form.submit();
    })()`);
    await wait('document.querySelector(".chat-composer textarea")?.value.includes("library.example.org")');
    assert.equal(await evaluate('document.querySelector(".chat-composer textarea").value'), 'Opening hours\nhttps://library.example.org/hours');
    assert.match(await evaluate('document.querySelector(".chat-composer").innerText'), /hours\.txt/);
    assert.equal(await evaluate('location.hash'), '#/chat');
    await click('Remind me tomorrow');
    assert.match(await evaluate('document.querySelector(".chat-composer textarea").value'), /^Remind me of this tomorrow at 9 am\.\n\nOpening hours/);
    await inspect('share');
    // Without a press, with the fake microphone, in a page that believes it is the installed app: the shortcut, then the
    // opening on the Chat once it is turned on in Settings, but not a reload.
    const handsFree = await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `${fs.readFileSync(path.join(import.meta.dirname, 'screenshots-fake-mic.js'), 'utf8')}
        const media = window.matchMedia.bind(window);
        window.matchMedia = (query) => (query.includes('standalone') ? { matches: true, addEventListener() {}, removeEventListener() {} } : media(query));
        Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getTracks: () => [] }) } });
        ${mobile ? fakeVoices : ''}`,
    });
    const opening = async (name: string, route: string) => send('Page.navigate', { url: `${address}/?test=${width}-${name}${route}` });
    const stage = '!!document.querySelector(".voice-stage")';
    await opening('shortcut', '#/chat/voice');
    await wait('!!document.querySelector(".voice-stage.is-listening")');
    // The address is used once: the voice conversation goes on, going back or reloading does not start another.
    assert.equal(await evaluate('location.hash'), '#/chat');
    await inspect('voice');
    await click('End');
    await wait('!!document.querySelector(".chat-composer")');
    await opening('off', '#/chat');
    await wait('!!document.querySelector(".chat-composer")');
    await pause(400);
    assert.equal(await evaluate(stage), false, 'the voice conversation starts by itself without being asked to');
    await page('#/settings/ava', '[aria-label="Listen on opening"]');
    await evaluate('document.querySelector("[aria-controls=setting-voice]").click()');
    if (mobile) {
      // With a key, the voice of the calls first. The real server has none: “Listen” says why another voice is heard.
      await wait('document.querySelector(".voice-fields optgroup option")?.textContent === "Camille (parisian), the voice of your calls"');
      await evaluate(`(() => { const list = document.querySelector('.voice-fields select'); list.value = 'eleven:camille1'; list.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await wait('document.querySelector("[aria-controls=setting-voice]").innerText.includes("Camille (ElevenLabs)")');
      await click('Listen');
      await wait('document.body.innerText.includes("Another voice was used. No ElevenLabs key")');
      await evaluate('localStorage.removeItem("hive-voix")');
    } else await wait('document.querySelectorAll(".voice-source input[type=password]").length === 2');
    await evaluate('document.querySelector("[aria-controls=setting-voice]").scrollIntoView()');
    await inspect('settings-voice');
    await evaluate('document.querySelector("[aria-label=\\"Listen on opening\\"]").click()');
    await wait('localStorage.getItem("ava-listen-on-open") === "1"');
    await opening('on', '#/chat');
    await wait(stage);
    await click('End');
    await send('Page.reload', {});
    await pause(300);
    await wait('document.readyState === "complete" && !!document.querySelector(".chat-composer")');
    await pause(400);
    assert.equal(await evaluate(stage), false, 'a reload starts the voice conversation');
    // Back on the screen: after a while only, and never over a message being written.
    const back = async (away: number) => {
      await evaluate(`(() => {
        const at = (state) => { Object.defineProperty(document, 'visibilityState', { value: state, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); };
        const now = Date.now;
        at('hidden');
        Date.now = () => now() + ${away};
        at('visible');
        Date.now = now;
      })()`);
      await pause(1000);
      return evaluate(stage);
    };
    assert.equal(await back(5_000), false, 'a look at another app starts the voice conversation');
    await input('.chat-composer textarea', 'A message being written');
    assert.equal(await back(120_000), false, 'the voice conversation covers a message being written');
    await input('.chat-composer textarea', '');
    assert.equal(await back(120_000), true, 'coming back to the Chat does not listen');
    await click('End');
    await evaluate('localStorage.removeItem("ava-listen-on-open")');
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: handsFree.identifier });
    // French has its own dictionary, loaded separately: the page follows it after the language change, then goes back.
    const language = async (choice: string, expected: string) => {
      await evaluate(`fetch('/api/settings/language', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ language: '${choice}' }) }).then((r) => r.status)`);
      await send('Page.navigate', { url: `${address}/?test=${width}-${choice}#/today` });
      await wait(`document.documentElement.lang === '${choice}' && document.querySelector('.widget-nouveautes .today-row') && document.body.innerText.includes(${JSON.stringify(expected)})`);
    };
    await language('fr', 'Aujourd’hui');
    await inspect('french');
    await page('#/agents/news', '.agent-tabs button:nth-child(3)');
    await evaluate('document.querySelector(".agent-tabs button:nth-child(3)").click()');
    await infoTip('protection-tip-french');
    await language('en', 'Today');
    console.log('Walkthrough checked at ' + width + ' px.');
  }
}
