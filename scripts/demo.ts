// The README animation (docs/demo.webp), recorded with one command:
//   npm run demo
// On the throwaway Ava of the screenshots (made-up data, fake Claude, nothing sent): a question typed in the chat, the
// Spending agent at work, then the email accepted from the phone. The screens are photographed while the real interface
// runs, then placed one by one on a stage (the computer, the phone, the caption of the step). img2webp assembles them: it
// comes with the WebP tools (brew install webp, apt install webp).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { db } from '../src/core/db.ts';
import { setMailSender } from '../src/core/mail.ts';
import { DEMO_QUESTION } from './screenshots-data.ts';

const FRAME_MS = 80;
const STAGE = { width: 1200, height: 700 };
const COMPUTER = { width: 1000, height: 612 };
const PHONE = { width: 360, height: 612 };
const STEPS = ['Ask Ava', 'Your agents do the work', 'You approve, from your phone'];

/** What the stage shows from this moment on: the last photo of each screen, and the state of the scene. */
interface Frame {
  at: number;
  computer?: string;
  phone?: string;
  step: number;
  /** The finger on the phone. */
  tap?: { x: number; y: number };
  /** The notification at the top of the phone. */
  notice?: boolean;
}

export async function recordDemo({ send, evaluate, address, folder, output }: {
  send: (method: string, params?: Record<string, unknown>) => Promise<any>;
  evaluate: (expression: string) => Promise<any>;
  address: string;
  folder: string;
  output: string;
}) {
  // Only the email of the demo waits for an answer; accepted, it goes nowhere.
  db().exec("DELETE FROM approvals WHERE status = 'en_attente'; DELETE FROM questions WHERE status = 'en_attente'");
  setMailSender(async () => ({ messageId: null }));

  const wait = async (condition: string) => {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(condition)) return;
      await pause(50);
    }
    throw new Error(`${condition}: ${await evaluate('document.body.innerText.slice(-400)')}`);
  };
  const screen = async (size: { width: number; height: number }, mobile: boolean, route: string, ready: string) => {
    await send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 1, mobile });
    await send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
    await evaluate("localStorage.setItem('hive-theme', 'dark')");
    await send('Page.navigate', { url: `${address}/?demo=${mobile}${route}` });
    await wait(`!!document.querySelector(${JSON.stringify(ready)})`);
    await pause(700);
  };

  // ---- The photos, at a regular pace, while the scene plays.
  const frames: Frame[] = [];
  let clock = 0;
  const film = async (which: 'computer' | 'phone', step: () => number, scene: () => Promise<unknown>, overlay: () => Pick<Frame, 'tap' | 'notice'> = () => ({})) => {
    let playing = true;
    const start = performance.now();
    const camera = (async () => {
      while (playing) {
        const at = performance.now() - start;
        const { data } = await send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
        frames.push({ at: clock + at, [which]: data, step: step(), ...overlay() });
        await pause(Math.max(0, FRAME_MS - (performance.now() - start - at)));
      }
    })();
    try {
      await scene();
    } finally {
      playing = false;
      await camera;
    }
    clock += performance.now() - start;
  };

  let step = 0;
  await screen(COMPUTER, false, '#/chat', '.chat-composer textarea');
  await film('computer', () => step, async () => {
    await evaluate('document.querySelector(".chat-composer textarea").focus()');
    await pause(500);
    // Typed in small groups of letters, at the pace of someone who types fast.
    for (let i = 0; i < DEMO_QUESTION.length; i += 3) {
      await send('Input.insertText', { text: DEMO_QUESTION.slice(i, i + 3) });
      await pause(75);
    }
    await pause(400);
    await evaluate('document.querySelector("button[aria-label=Send]").click()');
    await pause(500);
    step = 1;
    await wait('!!document.querySelector(".exchange:last-child .chat-reply.termine")');
    // The answer first, then the email that waits below it.
    const answer = 'document.querySelector(".exchange:last-child")';
    await pause(300);
    await evaluate(`${answer}.scrollIntoView({ block: "start", behavior: "smooth" })`);
    await pause(2600);
    await evaluate('scrollTo({ top: document.body.scrollHeight, behavior: "smooth" })');
    await pause(1700);
  });

  step = 2;
  // The notification is the one Ava sends (src/core/notifications.ts); a tap on it opens the approvals.
  let finger: Frame['tap'];
  let notice = false;
  const summary = (db().prepare("SELECT summary FROM approvals WHERE status = 'en_attente'").get() as { summary: string }).summary;
  await screen(PHONE, true, '#/today', '.widget-nouveautes .today-row');
  await film('phone', () => step, async () => {
    await pause(800);
    notice = true;
    await pause(1500);
    finger = { x: PHONE.width / 2, y: 50 };
    await pause(300);
    finger = undefined;
    notice = false;
    await evaluate('location.hash = "#/approvals"');
    const accept = '[...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "Accept and run")';
    await wait(`!!${accept}`);
    await pause(900);
    await evaluate(`${accept}.scrollIntoView({ block: "center", behavior: "smooth" })`);
    await pause(1500);
    finger = JSON.parse(await evaluate(`(() => { const r = ${accept}.getBoundingClientRect(); return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 }) })()`));
    await pause(350);
    finger = undefined;
    await evaluate(`${accept}.click()`);
    await wait(`!${accept}`);
    await evaluate('document.querySelector(".table").scrollIntoView({ block: "center" })');
    await pause(1500);
  }, () => ({ ...(finger ? { tap: finger } : {}), ...(notice ? { notice } : {}) }));

  // ---- The stage: a page of its own, where each photo is placed, then photographed.
  const stage = path.join(folder, 'stage.html');
  fs.writeFileSync(
    stage,
    `<!doctype html><meta charset="utf-8"><style>
      body { margin: 0; width: ${STAGE.width}px; height: ${STAGE.height}px; overflow: hidden; background: #070c16; font: 600 19px 'Archivo Variable', 'Helvetica Neue', Arial, sans-serif; color: #8d94ad; }
      .screen { position: absolute; top: 18px; overflow: hidden; border: 1.5px solid #34405c; background: #0b0d1a; }
      .screen img { display: block; }
      #computer { left: 0; width: ${COMPUTER.width}px; height: ${COMPUTER.height}px; border-radius: 14px; }
      #phone { width: ${PHONE.width}px; height: ${PHONE.height}px; left: ${STAGE.width - PHONE.width - 30}px; border-radius: 26px; box-shadow: 0 10px 50px #000; }
      #notice { position: absolute; top: 10px; left: 10px; right: 10px; display: flex; gap: 11px; align-items: center; padding: 11px 13px; border-radius: 18px; background: #2b3047; box-shadow: 0 8px 26px #000a; font-size: 13px; font-weight: 400; line-height: 1.35; color: #d6d9e6; }
      #notice img { width: 38px; border-radius: 9px; } #notice strong { display: block; color: #fff; font-weight: 650; }
      #finger { position: absolute; width: 44px; height: 44px; margin: -22px; border-radius: 50%; background: #ffffff66; border: 2px solid #ffffffcc; }
      ol { position: absolute; bottom: 14px; left: 0; right: 0; display: flex; justify-content: center; gap: 34px; margin: 0; padding: 0; list-style: none; }
      li b { display: inline-grid; place-items: center; width: 26px; height: 26px; margin-right: 9px; border-radius: 50%; background: #1d2338; font-size: 15px; }
      li.on { color: #fff; } li.on b { background: #a996ff; color: #14102b; }
    </style>
    <div class="screen" id="computer"><img></div>
    <div class="screen" id="phone"><img><div id="notice"><img src="data:image/png;base64,${fs.readFileSync(path.join(import.meta.dirname, '../web/public/icons/icon-192.png')).toString('base64')}"><span><strong>Ava is waiting for your decision</strong>${summary}</span></div><div id="finger"></div></div>
    <ol>${STEPS.map((text, i) => `<li><b>${i + 1}</b>${text}</li>`).join('')}</ol>
    <script>
      const $ = (s) => document.querySelector(s);
      async function show({ computer, phone, step, tap, slide, notice }) {
        for (const [id, data] of [['#computer', computer], ['#phone', phone]]) {
          if (!data) continue;
          $(id + ' > img').src = 'data:image/png;base64,' + data;
          await $(id + ' > img').decode();
        }
        // slide, from 0 to 1: the computer steps aside, the phone comes in.
        $('#computer').style.left = 100 - 80 * slide + 'px';
        $('#computer').style.filter = 'brightness(' + (1 - 0.55 * slide) + ')';
        $('#phone').style.transform = 'translateY(' + (1 - slide) * ${STAGE.height} + 'px)';
        $('#notice').style.visibility = notice ? 'visible' : 'hidden';
        $('#finger').style.display = tap ? '' : 'none';
        if (tap) { $('#finger').style.left = tap.x + 'px'; $('#finger').style.top = tap.y + 'px'; }
        document.querySelectorAll('li').forEach((li, i) => li.classList.toggle('on', i === step));
      }
    </script>`,
  );
  await send('Emulation.setDeviceMetricsOverride', { ...STAGE, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Page.navigate', { url: `file://${stage}` });
  await wait('typeof show === "function"');

  const firstPhone = frames.findIndex((f) => f.phone);
  const SLIDE_MS = 480;
  const images: Array<{ file: string; ms: number }> = [];
  let last = '';
  let shown = '';
  for (const [i, frame] of frames.entries()) {
    const progress = i < firstPhone ? 0 : Math.min(1, (frame.at - frames[firstPhone]!.at) / SLIDE_MS);
    const slide = 1 - (1 - progress) ** 3;
    const ms = Math.round((frames[i + 1]?.at ?? frame.at + 1500) - frame.at);
    // Nothing has moved: the previous image stays longer.
    const key = JSON.stringify([frame.computer ?? frame.phone, frame.step, frame.tap, frame.notice, slide]);
    if (key === shown) {
      images.at(-1)!.ms += ms;
      continue;
    }
    shown = key;
    await evaluate(`show(${JSON.stringify({ ...frame, slide })})`);
    const { data } = await send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
    if (data === last) {
      images.at(-1)!.ms += ms;
      continue;
    }
    last = data;
    const file = path.join(folder, `frame-${String(i).padStart(4, '0')}.png`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    images.push({ file, ms });
  }
  try {
    execFileSync('img2webp', ['-loop', '0', '-kmax', '0', ...images.flatMap(({ file, ms }, i) => ['-d', String(ms), ...(i === 0 ? ['-lossy', '-q', '82', '-m', '4'] : []), file]), '-o', output], { stdio: ['ignore', 'ignore', 'inherit'] });
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') throw new Error('img2webp not found: install the WebP tools (brew install webp, or apt install webp).');
    throw error;
  }
  const seconds = images.reduce((sum, { ms }) => sum + ms, 0) / 1000;
  console.log(`${path.basename(output)}: ${images.length} images, ${seconds.toFixed(1)} s, ${(fs.statSync(output).size / 1e6).toFixed(1)} MB. Look at it before committing it.`);
}
