// The section on memory: choose who reads the notebook, and the notes it does not receive turn over (notes.js). The notes
// and the sentences are those of page.ts. Without WebGL, the notes are a plain list where the ones it does not receive
// are covered. The first agent is chosen once, when the desk is reached: until then, you read everything.
import { createNotes } from './notes.js';

export function runMemory(section, calm) {
  const stage = section.querySelector('.desk');
  const canvas = section.querySelector('#notes');
  const said = section.querySelector('.told');
  const choices = [...section.querySelectorAll('.readers-choice button')];
  const notes = [...section.querySelectorAll('.notes > li')];
  const text = (note, part) => note.querySelector(part).textContent;
  let scene = null;
  try {
    scene = createNotes(canvas, notes.map((note) => ({ title: text(note, 'h3'), text: text(note, 'p'), readers: text(note, '.readers') })));
  } catch (error) {
    console.warn(error);
  }
  section.classList.add('played');
  if (scene) section.classList.add('drawn');
  else canvas.remove();

  /** “you” receives everything. */
  function choose(button) {
    const who = button.dataset.reader;
    for (const other of choices) other.setAttribute('aria-pressed', String(other === button));
    const received = notes.map((note) => who === 'you' || note.dataset.readers.split(' ').includes(who));
    notes.forEach((note, i) => note.classList.toggle('hidden-from', !received[i]));
    said.textContent = button.dataset.says;
    scene?.show(received, who !== 'you');
    if (calm) scene?.settle();
  }

  let reached = null;
  for (const button of choices) button.addEventListener('click', () => (reached?.disconnect(), choose(button)));
  choose(choices[0]);

  if (scene) {
    const frame = () => {
      const [here, whole] = [stage.getBoundingClientRect(), canvas.getBoundingClientRect()];
      scene.frame = { x: here.left + here.width / 2 - whole.left, y: here.top + here.height / 2 - whole.top, width: here.width, height: here.height };
    };
    new ResizeObserver(() => (frame(), calm ? scene.settle() : scene.draw())).observe(section);
    frame();
    // The words are drawn with the fonts of the page.
    Promise.all(['700 88px Archivo', '480 70px Archivo'].map((font) => document.fonts.load(font))).then(scene.rewrite, () => {});
    if (!calm) {
      section.addEventListener('pointermove', (e) => scene.look((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2), { passive: true });
      new IntersectionObserver((entries) => (entries.at(-1).isIntersecting ? scene.start() : scene.stop()), { rootMargin: '10% 0%' }).observe(canvas);
    }
  }
  if (calm) return;
  reached = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      reached.disconnect();
      // The time to see that you read everything.
      const first = setTimeout(() => choose(choices.find((button) => button.dataset.first !== undefined)), 1500);
      for (const button of choices) button.addEventListener('click', () => clearTimeout(first), { once: true });
    },
    { threshold: 0.55 },
  );
  reached.observe(stage);
}
