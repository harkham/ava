// The demo at the top of the website, and the Copy button. Loaded in the head: the class is there before the first
// paint, and without JavaScript the page shows the request and its call one after the other (style.css).
document.documentElement.classList.add('js');

/** The call takes 41 seconds, and is told four times faster. */
const SPEED = 4;
const LENGTH = 41;

document.addEventListener('DOMContentLoaded', () => {
  const request = document.getElementById('request');
  const lines = [...request.querySelectorAll('.said li')];
  const said = request.querySelector('.said');
  const report = request.querySelector('.report');
  const timer = request.querySelector('.timer');
  let ticking = 0;

  const show = (seconds) => {
    timer.textContent = `0:${String(seconds).padStart(2, '0')}`;
    for (const line of lines) {
      if (Number(line.dataset.at) > seconds || line.classList.contains('heard')) continue;
      line.classList.add('heard');
      said.scrollTop = said.scrollHeight;
    }
    if (seconds < LENGTH) return;
    // The report takes room at the bottom: the last words stay in sight.
    report.classList.add('ready');
    said.scrollTop = said.scrollHeight;
  };

  const call = () => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return show(LENGTH);
    const start = performance.now();
    show(0);
    ticking = setInterval(() => {
      const seconds = Math.min(LENGTH, Math.floor(((performance.now() - start) / 1000) * SPEED));
      show(seconds);
      if (seconds === LENGTH) clearInterval(ticking);
    }, 100);
  };

  request.addEventListener('click', (event) => {
    const action = event.target.closest('[data-do]')?.dataset.do;
    if (!action) return;
    clearInterval(ticking);
    if (action === 'again') {
      delete request.dataset.state;
      for (const line of lines) line.classList.remove('heard');
      report.classList.remove('ready');
      request.querySelector('[data-do="accept"]').focus({ preventScroll: true });
      return;
    }
    request.dataset.state = action === 'accept' ? 'call' : 'declined';
    // The button that was pressed is gone: the keyboard goes on from what replaced it.
    request.querySelector(action === 'accept' ? '.call' : '.declined').focus({ preventScroll: true });
    if (action === 'accept') call();
  });

  for (const button of document.querySelectorAll('[data-copy]')) {
    const label = button.textContent;
    button.addEventListener('click', async () => {
      await navigator.clipboard.writeText(document.getElementById(button.dataset.copy).textContent);
      button.textContent = button.dataset.done;
      setTimeout(() => (button.textContent = label), 2000);
    });
  }
});
