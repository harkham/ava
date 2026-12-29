// A day of the agents. The hour goes by, the sun crosses the sky and its shadows turn, and each agent lights up at its
// hour on the hive (hive.js). The day goes on by itself, at the pace of reading, until someone chooses an hour: then it
// stays there. The scroll of the page has no part in it: tied to it, a single gesture skipped one hour or two.
// The stops are those of page.ts, in the same order. Without WebGL, or for those who prefer less movement, they stay a
// plain list.
import { BLUE, VIOLET, clamp, createHive, mix } from './hive.js';

const smooth = (t) => t * t * (3 - 2 * t);
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

// By day, the lit cells are darker: on white, the colors of the night would not show.
const DAYLIGHT = new Map([[BLUE, rgb('#2f7be8')], [VIOLET, rgb('#6f4ee0')]]);

/** The sky, hour by hour: its top, its horizon, how much it is day, and the light of the sun or the moon. */
const SKY = [
  [0, '#070a1a', '#10143a', 0, [0.4, 0.42, 0.66]],
  [5, '#0a0d24', '#1b1a52', 0, [0.4, 0.42, 0.66]],
  [6.3, '#2a2168', '#9a80f0', 0.16, [0.62, 0.48, 0.92]],
  [7, '#9280f2', '#e4dbff', 0.6, [0.8, 0.66, 0.86]],
  [7.6, '#a894f6', '#f1ebff', 0.88, [0.56, 0.48, 0.5]],
  [10, '#c3dcff', '#f7f8ff', 1, [0.46, 0.45, 0.42]],
  [15.5, '#a9d4ff', '#f3f6ff', 1, [0.46, 0.45, 0.42]],
  [18, '#4f97ea', '#cfeaff', 0.82, [0.5, 0.56, 0.68]],
  [18.7, '#5a9ff0', '#bfe3ff', 0.7, [0.5, 0.6, 0.78]],
  [19.4, '#2f6cc8', '#a4d8ff', 0.52, [0.56, 0.7, 0.95]],
  [20.2, '#152a66', '#3f78c8', 0.16, [0.42, 0.52, 0.86]],
  [21.6, '#0a0d24', '#171c4c', 0, [0.4, 0.42, 0.66]],
  [24, '#070a1a', '#10143a', 0, [0.4, 0.42, 0.66]],
].map(([hour, top, low, day, sun]) => ({ hour, top: rgb(top), low: rgb(low), day, sun }));

const NIGHT = { face: [0.11, 0.125, 0.25], side: [0.075, 0.088, 0.19], line: [0.3, 0.27, 0.5], ambient: [0.62, 0.62, 0.74], ink: [0.04, 0.05, 0.125] };
const DAY = { face: [0.95, 0.955, 0.995], side: [0.72, 0.74, 0.9], line: [0.12, 0.1, 0.2], ambient: [0.62, 0.64, 0.76], ink: [1, 1, 1] };

const AGENTS = {
  ava: { row: 20, column: 18 }, backup: { row: 17, column: 20 }, news: { row: 18, column: 16 }, web: { row: 15, column: 17 }, daily: { row: 22, column: 20 }, spending: { row: 22, column: 16 },
  phone: { row: 20, column: 21 }, documents: { row: 23, column: 18 }, sms: { row: 22, column: 22 }, quiet: { row: 18, column: 20 }, mail: { row: 19, column: 23 }, calendar: { row: 24, column: 21 },
  servers: { row: 20, column: 14 }, coach: { row: 24, column: 15 }, notebook: { row: 14, column: 20 }, bell: { row: 18, column: 17 },
};

export function runDay(section) {
  const canvas = section.querySelector('#hive');
  const hive = createHive(canvas, { rows: 36, columns: 38, agents: AGENTS, relief: 0.55, maxDensity: 1.75 });
  if (!hive) return;
  section.classList.add('live');

  const stage = section.querySelector('.day-stage');
  const clock = section.querySelector('.clock');
  const tag = section.querySelector('.tag');
  const sun = section.querySelector('.sun');
  const play = section.querySelector('.play');
  const choices = [...section.querySelectorAll('.hour')];
  const stops = [...section.querySelectorAll('.stops li')];
  const hours = stops.map((s) => {
    const [h, m] = s.querySelector('time').dateTime.split(':').map(Number);
    return h + m / 60;
  });
  // The transition is part of the four seconds. Use wall time for the story: the hive caps its own
  // animation step on slow devices, which would otherwise make the slides last much longer.
  const interval = 4000;

  let day = 0;
  let current = -1;
  let visit = 0;
  let tagWidth = 0;
  const color = (c) => (day > 0.5 ? DAYLIGHT.get(c) : c);
  const lit = new Map();
  const light = (name, c, options) => (lit.set(name, [c, options]), hive.light(name, color(c), options));

  // What happens at each stop. The cell that is talked about first: the camera goes to it, and its name shows there.
  const scenes = [
    ['daily', async (go) => {
      light('news', BLUE, { power: 0.6, rise: 0.3 });
      light('spending', BLUE, { power: 0.6, rise: 0.3 });
      await Promise.all([go('news', 'daily', BLUE), go('spending', 'daily', BLUE)]);
      light('daily', VIOLET, { rise: 1.1 });
      hive.ripple('daily', color(VIOLET), 0.9);
    }],
    ['phone', async (go, here) => {
      light('ava', VIOLET, { power: 0.8, rise: 0.6 });
      light('phone', BLUE, { rise: 1 });
      while (here()) {
        hive.ripple('phone', color(BLUE), 0.6);
        await go('ava', 'phone', VIOLET, 1.6);
      }
    }],
    ['sms', async (go) => {
      light('phone', BLUE, { power: 0.6, rise: 0.4 });
      await go('phone', 'sms', VIOLET);
      light('sms', VIOLET);
      hive.ripple('sms', color(VIOLET), 0.8);
    }],
    ['bell', async (go) => {
      light('web', BLUE);
      await go('web', 'bell', BLUE);
      light('bell', BLUE, { rise: 1.1 });
      hive.ripple('bell', color(BLUE), 0.9);
    }],
    ['spending', async (go) => {
      light('ava', VIOLET, { rise: 0.9 });
      await go('ava', 'spending', VIOLET);
      light('spending', BLUE);
      await go('spending', 'ava', BLUE);
      hive.ripple('ava', color(BLUE), 0.6);
    }],
    ['quiet', async () => {
      light('ava', VIOLET, { power: 0.6, rise: 0.5 });
      light('quiet', VIOLET);
    }],
  ];

  const enter = (index) => {
    current = index;
    for (const name of lit.keys()) hive.dim(name);
    lit.clear();
    stops.forEach((s, i) => s.classList.toggle('now', i === index));
    tag.textContent = stops[index].dataset.who;
    tagWidth = tag.offsetWidth;
    const id = ++visit;
    const here = () => visit === id;
    // A task that lands after the page has moved on changes nothing.
    const go = async (from, to, c, seconds = 0.75) => {
      await hive.fly(from, to, color(c), seconds);
      if (!here()) throw new Error('moved on');
    };
    scenes[index][1](go, here).catch(() => {});
  };

  // The time runs from one hour to another, forwards or backwards. Past 24, it is the next day.
  let hour = hours[0];
  let run = { from: hour, to: hour, spent: 1, lasts: 1 };
  let playing = true;
  let elapsed = 0;
  let last = null;
  const travel = (index, tomorrow = false) => {
    hour %= 24;
    const to = hours[index] + (tomorrow ? 24 : 0);
    run = { from: hour, to, spent: 0, lasts: 0.75 };
    elapsed = 0;
    enter(index);
    choices.forEach((c, i) => {
      c.classList.toggle('past', i < index);
      if (i === index) c.setAttribute('aria-current', 'step');
      else c.removeAttribute('aria-current');
    });
  };
  const next = () => travel((current + 1) % stops.length, current === stops.length - 1);
  const keepPlaying = (yes) => {
    playing = yes;
    last = null;
    play.setAttribute('aria-pressed', String(yes));
    // What someone chose is read out; what goes by itself is not.
    stops[0].parentElement.setAttribute('aria-live', yes ? 'off' : 'polite');
  };
  const choose = (index) => {
    keepPlaying(false);
    if (index !== current) travel(index);
  };
  play.addEventListener('click', () => keepPlaying(!playing));
  choices.forEach((c, i) => c.addEventListener('click', () => choose(i)));
  choices[0].parentElement.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    const index = clamp(current + step, 0, stops.length - 1);
    if (!step) return;
    event.preventDefault();
    choose(index);
    choices[index].focus();
  });
  // On a touch screen, a swipe to the side changes the hour too. Up and down, it still scrolls the page (touch-action).
  let touch = null;
  stage.addEventListener('pointerdown', (event) => (touch = event.pointerType === 'mouse' ? null : [event.clientX, event.clientY]));
  stage.addEventListener('pointerup', (event) => {
    if (!touch) return;
    const [x, y] = [event.clientX - touch[0], event.clientY - touch[1]];
    touch = null;
    if (Math.abs(x) > 40 && Math.abs(x) > Math.abs(y) * 1.4) choose(clamp(current - Math.sign(x), 0, stops.length - 1));
  });
  travel(0);

  // Under a day sky, the bar of the page is light too.
  const bar = document.querySelector('.top');

  const wide = () => canvas.clientWidth > 900;
  let yaw = -0.32;
  const first = hive.agent(scenes[0][0]);
  const aim = [first.x, first.z];
  hive.onframe = (time, dt) => {
    const box = stage.getBoundingClientRect();
    const seen = Math.min(box.bottom, innerHeight) - Math.max(box.top, 0);
    if (playing && seen > Math.min(box.height, innerHeight) * 0.35) {
      const now = performance.now();
      if (last !== null) elapsed += now - last;
      last = now;
      if (elapsed >= interval) next();
    } else last = null;
    choices[current].style.setProperty('--gone', String(playing || elapsed ? elapsed / interval : 1));
    run.spent += dt;
    hour = mix(run.from, run.to, smooth(clamp(run.spent / run.lasts))) % 24;

    const after = SKY.findIndex((k) => k.hour > hour);
    const [a, b] = [SKY[after - 1], SKY[after]];
    const t = (hour - a.hour) / (b.hour - a.hour);
    const before = day;
    day = mix(a.day, b.day, t);
    if (before > 0.5 !== day > 0.5) {
      stage.classList.toggle('bright', day > 0.5);
      for (const [name, [c, options]] of lit) hive.light(name, color(c), options);
    }
    bar.classList.toggle('daylight', day > 0.5 && box.top < 30 && box.bottom > 30);
    const [top, low] = [mix(a.top, b.top, t), mix(a.low, b.low, t)];
    const css = (c) => `rgb(${c.map((v) => Math.round(v * 255)).join(' ')})`;
    stage.style.setProperty('--sky', css(top));
    stage.style.setProperty('--horizon', css(low));

    // The sun rises on the left, a little behind the field: the long shadows of the morning come towards you.
    const turn = clamp((hour - 5.6) / 15) * Math.PI;
    const night = clamp(1 - day * 3);
    hive.look.sunDirection = [mix(-Math.cos(turn), 0.5, night), mix(Math.sin(turn) * 0.85 + 0.16, 0.62, night), -0.42];
    hive.look.sun = mix(a.sun, b.sun, t);
    for (const key of Object.keys(NIGHT)) hive.look[key] = mix(NIGHT[key], DAY[key], day);
    // The icons never go through grey: on a lit cell, they are dark at night and white by day.
    hive.look.ink = day > 0.5 ? DAY.ink : NIGHT.ink;
    hive.look.fog = low;
    hive.look.halo = mix(1, 0.32, day);
    hive.look.shadow = mix(0.7, 0.62, day);
    const across = (hour - 5.6) / 14.6;
    // It rises behind the field, on the side that the words leave free.
    const large = wide();
    const [left, foot, high] = large ? [47, 30, 8] : [73, 7, 3];
    sun.style.transform = `translate(${mix(left, large ? 92 : 84, clamp(across, -0.1, 1.1))}cqw, ${mix(foot, high, Math.sin(clamp(across) * Math.PI))}cqh)`;
    sun.style.opacity = String(clamp(Math.min(hour - 5.8, 20.4 - hour) * 1.4));

    const place = hive.agent(scenes[current][0]);
    const center = hive.agent('ava');
    const soft = 1 - Math.exp(-dt * 3.5);
    const near = large ? 0.6 : 0.85;
    yaw += (mix(-0.32, 0.3, current / (stops.length - 1)) - yaw) * soft;
    aim[0] += (mix(center.x, place.x, near) - aim[0]) * soft;
    aim[1] += (mix(center.z, place.z, near) - aim[1]) * soft;
    hive.camera = {
      target: [aim[0], 0, aim[1]],
      yaw: yaw + Math.sin(time * 0.16) * 0.02,
      pitch: large ? 0.47 : 0.62,
      distance: large ? 22 : 27,
      view: 0.5,
      shift: large ? [0.39, -0.14] : [0, -0.54],
    };
    hive.look.fade = [aim[0], aim[1], large ? 7 : 5, large ? 17 : 12];

    const minutes = Math.round(hour * 60) % 1440;
    clock.textContent = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    const [x, y] = hive.place(scenes[current][0], 0.2);
    // The name stays on the screen, its line stays on the cell.
    const pole = clamp(x - (stage.clientWidth - 14 - tagWidth), 18, tagWidth - 18);
    tag.style.setProperty('--pole', `${Math.round(pole)}px`);
    tag.style.transform = `translate(${Math.round(x - pole)}px, ${Math.round(y)}px)`;
  };

  document.addEventListener('visibilitychange', () => { last = null; });

  // The hive draws only while it is on screen.
  new IntersectionObserver(
    (entries) => {
      // The last one: while the page loads, several can arrive at once.
      if (entries.at(-1).isIntersecting) return hive.start();
      last = null;
      hive.stop();
      bar.classList.remove('daylight');
    },
    { rootMargin: '20% 0%' },
  ).observe(stage);
}
