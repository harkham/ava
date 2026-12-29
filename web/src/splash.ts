// The end of the opening screen of the installed app. The screen itself is in index.html: it shows before any script.

/** When the light reaches the end of the logo, in milliseconds (index.html). Closed sooner, it would only be a flash. */
export const FULL_PASS = 780;

/** Ava is ready: the logo lights up and gives way to the page. Without the animation (browser tab, reduced motion), at once. */
export function closeSplash(): void {
  const splash = document.getElementById('splash');
  if (!splash || splash.dataset.closing) return;
  splash.dataset.closing = 'true';
  const light = splash.getAnimations({ subtree: true }).find((a) => (a as CSSAnimation).animationName === 'splash-light');
  if (!light) return splash.remove();
  // Counted from the first image, not from the request: on a slow network, the light has already gone through.
  setTimeout(() => {
    // Fading, it must not catch a touch meant for the page.
    splash.style.pointerEvents = 'none';
    splash.querySelector('svg')!.animate({ opacity: 1 }, { duration: 100, fill: 'forwards' });
    splash.firstElementChild!.animate({ transform: 'scale(1.18)' }, { duration: 240, easing: 'ease-in', fill: 'forwards' });
    splash.animate({ opacity: 0 }, { duration: 200, delay: 40, easing: 'ease-out', fill: 'forwards' }).onfinish = () => splash.remove();
  }, Math.max(0, FULL_PASS - Number(light.currentTime ?? 0)));
}
