// What moves on the website: the window at the top, where an agent works by itself and Ava waits for your answer, the
// sign that follows it (sign.js), the day of the agents (day.js), what each one knows (memory.js), the door of the vault
// (locks.js), the other tools (versus.js), the parts that come to life when they are reached, and the Copy button.
import { runDay } from './day.js';
import { runImprove } from './improve.js';
import { runLocks } from './locks.js';
import { runMemory } from './memory.js';
import { runModels } from './models.js';
import { runNotices } from './notices.js';
import { createSign } from './sign.js';
import { runVersus } from './versus.js';

const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (selector, from = document) => from.querySelector(selector);
const $$ = (selector, from = document) => [...from.querySelectorAll(selector)];

// ---- The sign

const canvas = $('#sign');
const state = $('.state');
const sign = attempt(() => createSign(canvas));
if (sign) {
  $('.hero > .logo').remove();
  const frame = () => {
    const wide = canvas.clientWidth > 900;
    // On a phone or a tablet, the sign stands above the title: its middle 210 pixels from the top, 240 pixels high at most.
    const high = Math.min(240, canvas.clientWidth * 0.57);
    // On a small laptop, it steps back to leave room for the title.
    const back = Math.max(1, 1300 / canvas.clientWidth);
    sign.frame = wide ? { shift: [0.46 + (back - 1) * 0.22, -0.02], distance: 7.6 * back, focus: 0.1 } : { shift: [0, 1 - 420 / canvas.clientHeight], distance: (3.83 * canvas.clientHeight) / high, focus: 1.2 };
  };
  frame();
  addEventListener('resize', () => (frame(), calm && sign.settle()));
  if (calm) sign.settle();
  else {
    addEventListener('pointermove', (e) => sign.look((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2), { passive: true });
    new IntersectionObserver((entries) => (entries.at(-1).isIntersecting ? sign.start() : sign.stop())).observe(canvas);
  }
}

/** What Ava or an agent is doing: the sign and its words follow. */
function show(what) {
  sign?.show(what === 'alone' ? 'work' : what);
  if (calm) sign?.settle();
  state.dataset.now = what;
  state.textContent = state.dataset[what];
}

// The bar has no background as long as it is over the sign.
const bar = $('.top');
const leave = () => bar.classList.toggle('away', scrollY > 24);
addEventListener('scroll', leave, { passive: true });
leave();

// ---- The window: what an agent does by itself, or a question to Ava and a request that really waits for an answer

/** The call takes 41 seconds, and is told four times faster. */
const SPEED = 4;
const LENGTH = 41;
const talks = $$('.talk');
let waiting = [];
const later = (ms, action) => waiting.push(setTimeout(action, calm ? 0 : ms));
const stopWaiting = () => {
  for (const timer of waiting) clearTimeout(timer), clearInterval(timer);
  waiting = [];
};
const parts = (talk) => [...$$('.doing li', talk), ...$$('.says, .told, .request', talk)];
/** The light that goes through the sign when it is over. */
const YES = [0.72, 1, 0.62];
const NO = [1, 0.5, 0.58];

function appear(talk, part) {
  part.classList.add('on');
  talk.scrollTo({ top: talk.scrollHeight, behavior: calm ? 'auto' : 'smooth' });
}

function ask(id) {
  stopWaiting();
  for (const talk of talks) talk.hidden = talk.id !== `scene-${id}`;
  for (const button of $$('.choices button')) button.setAttribute('aria-pressed', String(button.dataset.scene === id));
  const talk = talks.find((other) => !other.hidden);
  const waits = $('.request', talk) !== null;
  for (const page of $$('.side [data-page]')) page.classList.toggle('here', page.dataset.page === (waits ? 'chat' : 'history'));
  delete talk.dataset.answer;
  for (const part of $$('.on', talk)) part.classList.remove('on');
  talk.scrollTop = 0;
  $('.count').hidden = true;
  show(waits ? 'work' : 'alone');
  const all = parts(talk);
  all.forEach((part, i) => later(350 + i * 650, () => appear(talk, part)));
  later(350 + all.length * 650, () => {
    $('.count').hidden = !waits;
    if (!waits) sign?.flash(YES);
    show(waits ? 'ask' : 'free');
  });
}

function call(talk) {
  const lines = $$('.said li', talk);
  const tell = (seconds) => {
    $('.timer', talk).textContent = `0:${String(seconds).padStart(2, '0')}`;
    for (const line of lines) if (Number(line.dataset.at) <= seconds && !line.classList.contains('on')) appear(talk, line);
    if (seconds < LENGTH) return;
    appear(talk, $('.report', talk));
    show('done');
  };
  if (calm) return tell(LENGTH);
  const start = performance.now();
  tell(0);
  const ticking = setInterval(() => {
    const seconds = Math.min(LENGTH, Math.floor(((performance.now() - start) / 1000) * SPEED));
    tell(seconds);
    if (seconds === LENGTH) clearInterval(ticking);
  }, 100);
  waiting.push(ticking);
}

$('.try').addEventListener('click', (event) => {
  const chosen = event.target.closest('[data-scene]');
  if (chosen) {
    ask(chosen.dataset.scene);
    // The question at the end of a scene goes away with it: the keyboard goes on from the next one.
    if (!chosen.closest('.choices')) $('.talk:not([hidden])').focus({ preventScroll: true });
    return;
  }
  const action = event.target.closest('[data-do]')?.dataset.do;
  if (!action) return;
  const talk = event.target.closest('.talk');
  // The button that was pressed goes away: the keyboard goes on from the conversation.
  talk.focus({ preventScroll: true });
  if (action === 'again') return ask(talk.id.slice('scene-'.length));
  stopWaiting();
  $('.count').hidden = true;
  talk.dataset.answer = action === 'accept' ? 'accepted' : 'declined';
  sign?.flash(action === 'accept' ? YES : NO);
  if (action === 'accept' && $('.call', talk)) {
    show('work');
    call(talk);
  } else show('done');
  talk.scrollTo({ top: talk.scrollHeight });
});
for (const link of $$('a[data-scene]')) {
  link.addEventListener('click', () => {
    ask(link.dataset.scene);
    $('.choices [aria-pressed="true"]').focus({ preventScroll: true });
  });
}
ask('news');

// ---- The day of the agents

if (!calm) attempt(() => runDay($('#day')));

// ---- The agents that improve

attempt(() => runImprove($('.improve'), calm));

// ---- What each agent knows

attempt(() => runMemory($('.memory'), calm));

// ---- The notifications

runNotices($('.alerting'), calm);

// ---- The model of each agent

runModels($('.bench'));

// ---- The door of the vault, and its locks

// It is far down the page: its metal is cut when the browser has nothing better to do.
(window.requestIdleCallback ?? ((action) => setTimeout(action, 800)))(() => attempt(() => runLocks($('.vault'), calm)), { timeout: 2500 });

// ---- The other tools

runVersus($('.why'));

// ---- The parts that come to life once, when they are reached

const reached = new IntersectionObserver(
  (entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      target.classList.add('reached');
      reached.unobserve(target);
    }
  },
  { threshold: 0.35 },
);
for (const part of $$('.mailbox, .rights, .exchange, .terminal, .plan')) reached.observe(part);

for (const button of $$('[data-copy]')) {
  const label = button.textContent;
  button.addEventListener('click', async () => {
    await navigator.clipboard.writeText($(`#${button.dataset.copy}`).textContent);
    button.textContent = button.dataset.done;
    setTimeout(() => (button.textContent = label), 2000);
  });
}

/** WebGL can be there and fail all the same (an old driver): the page goes on without the scene. */
function attempt(action) {
  try {
    return action();
  } catch (error) {
    console.warn(error);
    return null;
  }
}
