// The notifications, on the locked screen of a phone. By day, they arrive one by one, and a topic turned off takes its own
// away. At night, only what cannot wait gets through: the rest waits for the message of the morning. The texts are those
// of page.ts. For those who prefer less movement, everything has already arrived.

export function runNotices(section, calm) {
  const phone = section.querySelector('.handset');
  const time = phone.querySelector('.time');
  const date = phone.querySelector('.date');
  const waits = phone.querySelector('.waits');
  const modes = [...section.querySelectorAll('.moments button')];
  const switches = [...section.querySelectorAll('[role="switch"]')];
  // The latest is at the top of the screen: they are told from the bottom.
  const lists = Object.fromEntries([...phone.querySelectorAll('.notices')].map((list) => [list.dataset.moment, [...list.children].reverse()]));

  let timers = [];
  /** Plays the day when the phone is reached, unless someone has already chosen. */
  let reached = null;
  const later = (seconds, action) => (calm ? action() : timers.push(setTimeout(action, seconds * 1000)));

  const buzz = () => {
    if (calm) return;
    phone.classList.remove('buzz');
    // Read so that the animation starts again.
    void phone.offsetWidth;
    phone.classList.add('buzz');
  };

  function show(moment) {
    for (const timer of timers.splice(0)) clearTimeout(timer);
    const night = moment === 'night';
    section.dataset.moment = moment;
    for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.moment === moment));
    for (const notice of Object.values(lists).flat()) notice.classList.remove('in');
    phone.classList.toggle('dark', night);
    waits.classList.remove('in');
    date.textContent = date.dataset.today;
    if (night) time.textContent = '22:00';

    let kept = 0;
    lists[moment].forEach((notice, i) =>
      later((night ? 1.3 : 0.4) + i * (night ? 1.15 : 0.95), () => {
        time.textContent = notice.dataset.at;
        if (night && Number.parseInt(notice.dataset.at) < 12) date.textContent = date.dataset.tomorrow;
        if (notice.dataset.kept !== undefined) {
          waits.classList.add('in');
          waits.querySelector('strong').textContent = String(++kept);
          return;
        }
        // The morning: what was kept comes in a single message.
        if (night && notice.dataset.topic === 'daily') {
          phone.classList.remove('dark');
          waits.classList.remove('in');
        }
        notice.classList.add('in');
        if (!notice.classList.contains('off')) buzz();
      }),
    );
  }

  for (const button of modes) button.addEventListener('click', () => (reached?.disconnect(), show(button.dataset.moment)));
  for (const button of switches) {
    button.disabled = false;
    button.addEventListener('click', () => {
      const on = button.getAttribute('aria-checked') !== 'true';
      button.setAttribute('aria-checked', String(on));
      for (const notice of lists.day) if (notice.dataset.topic === button.dataset.topic) notice.classList.toggle('off', !on);
    });
  }

  section.classList.add('told');
  if (calm) return show('day');
  reached = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      reached.disconnect();
      show('day');
    },
    { threshold: 0.45 },
  );
  reached.observe(phone);
}
