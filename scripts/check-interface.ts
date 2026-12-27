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
    await page('#/today', '.widget-nouveautes .today-row');
    await inspect('today');
    await page('#/settings', 'select:has(option[lang])');
    await evaluate('document.querySelector("select:has(option[lang])").scrollIntoView({ block: "center" })');
    await inspect('settings');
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
    await click('Unarchive');
    await click('Create a scenario');
    await wait('document.querySelector(".chat-composer textarea").value.includes("scenario")');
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
    await language('en', 'Today');
    console.log('Walkthrough checked at ' + width + ' px.');
  }
}
