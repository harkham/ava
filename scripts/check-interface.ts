// A walk through the throwaway Ava of the screenshots. The clicks go through the components and the real routes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

export async function checkInterface({ send, evaluate, address, conversation, report }: {
  send: (method: string, params: Record<string, unknown>) => Promise<any>;
  evaluate: (expression: string) => Promise<any>;
  address: string;
  conversation: number;
  report: number;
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
    await evaluate(source('Google Calendar') + '.click()');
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
