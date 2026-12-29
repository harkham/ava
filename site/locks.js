// The section on security: the door of the vault (vault.js) closes when it is reached, then its bolts light up one
// after the other, once, each next to the text that explains it. After that, a lock lights up again by choosing it, and
// the door closes again by pressing it. The texts are those of page.ts, in the order of BOLTS. Without WebGL there is a picture of the
// door, and for those who prefer less movement, the door closed and lit.
import { createVault } from './vault.js';

export function runLocks(section, calm) {
  const canvas = section.querySelector('#vault');
  const vault = createVault(canvas);
  if (!vault) return;
  const door = section.querySelector('.door');
  const reclose = section.querySelector('.reclose');
  const trial = section.querySelector('.trial');
  const [risk, answer] = trial.children;
  const locks = [...section.querySelectorAll('.locks > li')];
  section.querySelector('.door img').remove();
  section.classList.add('drawn');

  // The canvas is as wide as the page: the light goes behind the texts. The door stays in its place between them.
  const frame = () => {
    const [here, whole] = [door.getBoundingClientRect(), canvas.getBoundingClientRect()];
    vault.frame = { x: here.left + here.width / 2 - whole.left, y: here.top + here.height / 2 - whole.top, radius: Math.min(here.width, here.height) / 2 };
  };
  new ResizeObserver(() => (frame(), calm ? vault.settle() : vault.draw())).observe(canvas);
  frame();
  if (calm) return vault.settle();

  section.classList.add('live');
  reclose.hidden = false;
  /** What goes on now: a choice puts an end to what was going on before. */
  let turn = 0;
  /** Open at first, then in movement each time it closes: nothing can be tried until it is shut. */
  let shut = false;
  let moving = false;

  const say = (state, first = '', second = '') => {
    trial.dataset.state = state;
    risk.textContent = first;
    answer.textContent = second;
  };
  const hold = (lock) => locks.forEach((other) => other.classList.toggle('held', other === lock));

  async function test(lock, mine) {
    hold(null);
    say('risk', lock.dataset.risk, lock.dataset.held);
    // The time to read the risk, then what stops it.
    await vault.after(1.1);
    if (mine !== turn) return false;
    vault.light(locks.indexOf(lock));
    hold(lock);
    say('held', lock.dataset.risk, lock.dataset.held);
    await vault.after(2.5);
    return mine === turn;
  }
  function rest() {
    hold(null);
    say('rest', trial.dataset.rest);
  }
  async function close() {
    if (moving) return;
    moving = true;
    const mine = ++turn;
    hold(null);
    say('closing');
    await vault.close();
    [moving, shut] = [false, true];
    await vault.after(1.1);
    for (const lock of locks) if (mine !== turn || !(await test(lock, mine))) return;
    rest();
  }

  for (const lock of locks) {
    const title = lock.querySelector('h3');
    const button = document.createElement('button');
    button.type = 'button';
    button.append(...title.childNodes);
    title.append(button);
    lock.addEventListener('click', async () => {
      if (moving || !shut) return;
      const mine = ++turn;
      if (await test(lock, mine)) rest();
    });
  }
  reclose.addEventListener('click', close);
  section.addEventListener('pointermove', (e) => vault.look((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2), { passive: true });

  new IntersectionObserver((entries) => (entries.at(-1).isIntersecting ? vault.start() : vault.stop())).observe(canvas);
  // Once, when most of the door can be seen.
  const reached = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      reached.disconnect();
      close();
    },
    { threshold: 0.6 },
  );
  reached.observe(door);
}
