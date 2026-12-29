// The agents that improve. Each one is a column of the hive (hive.js) made of its versions, one slab each: a remark, or
// three failures in a row, and it proposes the next one. It waits in violet until you decide, then it turns blue or goes
// away. The texts are those of page.ts, and the four turns of a change play once, when they are reached. Without WebGL,
// the versions stay a plain list; for those who prefer less movement, everything is there at once.
import { BLUE, GREEN, VIOLET, createHive } from './hive.js';

const LAYER = 0.86;
/** The columns, and the past runs that the new instructions are tried on. */
const CELLS = {
  news: { row: 13, column: 12 }, documents: { row: 9, column: 17 }, servers: { row: 17, column: 18 },
  pastNews: { row: 14, column: 14 }, olderNews: { row: 15, column: 11 }, pastDocuments: { row: 10, column: 19 }, olderDocuments: { row: 11, column: 16 },
  pastServers: { row: 18, column: 20 }, olderServers: { row: 19, column: 17 },
};
const capital = (word) => word[0].toUpperCase() + word.slice(1);
/** When each turn starts, in seconds: the time to read the one before. */
const TURNS = [0.3, 1.7, 3.6, 5.6];

export function runImprove(section, calm) {
  const stage = section.querySelector('.improving');
  const tower = section.querySelector('.tower');
  const names = section.querySelector('.improving > .wrap');
  const choices = [...section.querySelectorAll('.reasons button')];
  const changes = [...section.querySelectorAll('.change')];
  const canvas = section.querySelector('#versions');
  const hive = attempt(() => createHive(canvas, { rows: 30, columns: 32, agents: CELLS, relief: 0.42, layer: LAYER, maxDensity: 1.75 }));
  section.classList.add('played');
  if (hive) stage.classList.add('drawn');
  else canvas.remove();

  const agentOf = (change) => change.dataset.agent;
  const settled = (change) => change.querySelectorAll('.versions li:not(.next)').length;
  const light = (name, color, power, slabs) => hive?.light(name, color, { power, rise: slabs * LAYER });

  let current = changes[0];
  /** Which change is being told: a choice puts an end to the one before. */
  let turn = 0;
  let waiting = [];
  /** Plays the first change when it is reached, unless someone has already chosen. */
  let reached = null;
  const later = (seconds, action) => (calm ? action() : waiting.push(setTimeout(action, seconds * 1000)));
  const refresh = () => calm && hive?.settle();

  function play(change) {
    for (const timer of waiting.splice(0)) clearTimeout(timer);
    const mine = ++turn;
    const agent = agentOf(change);
    const slabs = settled(change);
    const alone = change.classList.contains('alone');
    const turns = [...change.querySelectorAll('.turns > li')];
    delete change.dataset.verdict;
    change.classList.remove('ready');
    for (const t of turns) t.classList.remove('on');
    light(agent, BLUE, 1, slabs);

    const tells = [
      // Paused, it goes out. After a remark, it takes it in.
      () => (alone ? light(agent, BLUE, 0.18, slabs) : hive?.ripple(agent, VIOLET, 0.7)),
      () => {
        light(agent, BLUE, 1, slabs);
        if (alone) hive?.ripple(agent, BLUE, 0.7);
      },
      () => {
        if (calm) return;
        for (const [i, past] of ['past', 'older'].entries()) later(i * 0.45, () => mine === turn && hive?.fly(`${past}${capital(agent)}`, agent, BLUE, 1));
      },
      () => {
        change.classList.add('ready');
        light(agent, VIOLET, 1, slabs + 1);
      },
    ];
    turns.forEach((t, i) => later(TURNS[i], () => (t.classList.add('on'), tells[i]())));
    refresh();
  }

  function decide(change, verdict) {
    const agent = agentOf(change);
    const slabs = settled(change);
    change.dataset.verdict = verdict;
    // The button that was pressed goes away: the keyboard goes on from what came of it.
    change.querySelector(`.${verdict}`).focus({ preventScroll: true });
    if (verdict === 'applied') {
      light(agent, BLUE, 1, slabs + 1);
      hive?.ripple(agent, GREEN, 1.1);
    } else {
      change.classList.remove('ready');
      light(agent, BLUE, change.classList.contains('alone') ? 0.18 : 1, slabs);
    }
    refresh();
  }

  function choose(change) {
    for (const other of changes) other.classList.toggle('now', other === change);
    choices.forEach((button, i) => button.setAttribute('aria-pressed', String(changes[i] === change)));
    // The others stay in the field, in the dark, with the versions they already had.
    for (const other of changes) if (other !== change) light(agentOf(other), BLUE, 0.16, settled(other) + (other.dataset.verdict === 'applied' ? 1 : 0));
    current = change;
    play(change);
  }

  choices.forEach((button, i) => button.addEventListener('click', () => (reached?.disconnect(), choose(changes[i]))));
  section.addEventListener('click', (event) => {
    const action = event.target.closest('[data-verdict-is]')?.dataset.verdictIs;
    if (action) decide(current, action);
    else if (event.target.closest('.replay')) play(current);
  });

  if (hive) frame(hive);
  for (const other of changes) light(agentOf(other), BLUE, other === current ? 1 : 0.16, settled(other));
  current.classList.add('now');
  if (calm) play(current);
  else {
    reached = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        reached.disconnect();
        choose(current);
      },
      { rootMargin: '0% 0% -35%' },
    );
    reached.observe(section.querySelector('.changes'));
  }

  /** The column stands in its place in the page (.tower), and the name of each version next to its slab. */
  function frame(hive) {
    const aim = [hive.agent(agentOf(current)).x, hive.agent(agentOf(current)).z];
    let box = {};
    const measure = () => {
      const [whole, here] = [canvas.getBoundingClientRect(), tower.getBoundingClientRect()];
      box = { width: whole.width, height: whole.height, x: here.left + here.width / 2 - whole.left, y: here.top + here.height / 2 - whole.top, tall: here.height, left: whole.left - names.getBoundingClientRect().left, top: whole.top - names.getBoundingClientRect().top };
    };
    hive.onframe = (time, dt) => {
      const place = hive.agent(agentOf(current));
      const near = calm ? 1 : 1 - Math.exp(-dt * 3.6);
      aim[0] += (place.x - aim[0]) * near;
      aim[1] += (place.z - aim[1]) * near;
      // Four slabs and the field at their feet fill the height of the place.
      const unit = Math.min(118, box.tall / 5.3);
      hive.camera = {
        target: [aim[0], 1.6, aim[1]],
        yaw: -0.3 + Math.sin(time * 0.2) * 0.03,
        pitch: 0.42,
        distance: box.height / (unit * 2 * Math.tan(0.21)),
        view: 0.42,
        shift: [(box.x / box.width) * 2 - 1, 1 - (box.y / box.height) * 2],
      };
      hive.look.fade = [aim[0], aim[1], 3.2, 10.5];
    };
    // Once drawn, the places are known.
    const label = () => {
      const { x, z } = hive.agent(agentOf(current));
      const { yaw } = hive.camera;
      for (const [i, name] of [...current.querySelectorAll('.versions li')].entries()) {
        const [left, top] = hive.project([x + Math.cos(yaw) * 0.98, (i + 0.5) * LAYER, z - Math.sin(yaw) * 0.98]);
        name.style.transform = `translate(${(left + box.left).toFixed(1)}px, ${(top + box.top).toFixed(1)}px) translateY(-50%)`;
      }
    };
    const draw = hive.draw;
    hive.draw = () => (draw(), label());
    new ResizeObserver(() => (measure(), calm ? hive.settle() : hive.draw())).observe(stage);
    measure();
    if (!calm) new IntersectionObserver((entries) => (entries.at(-1).isIntersecting ? hive.start() : hive.stop()), { rootMargin: '15% 0%' }).observe(canvas);
  }
}

function attempt(action) {
  try {
    return action();
  } catch (error) {
    console.warn(error);
    return null;
  }
}
