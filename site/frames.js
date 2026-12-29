// The frames of a moving picture of the website (sign.js, hive.js). Both draw every pixel again each time: on a machine
// that cannot follow, the picture gets a little less fine until the movement is smooth again.

/** About two thirds of a second at 60 frames per second: enough to judge, short enough to react. */
const WATCHED = 40;
/** Above this average, in milliseconds, the movement is seen to jerk. */
const SLOW = 23;

/** Calls `draw(seconds since the last frame)` for each frame of the screen, between start() and stop(). */
export function frames(draw) {
  let request = 0;
  let last = 0;
  let count = 0;
  let spent = 0;
  /** The average before the last change of fineness: no better after it, the drawing was not what slowed the page. */
  let before = 0;
  let settled = false;

  const judge = (elapsed) => {
    // A pause (another tab, a long task) says nothing about the drawing.
    if (settled || elapsed > 200) return;
    count++;
    spent += elapsed;
    if (count < WATCHED) return;
    const average = spent / count;
    count = spent = 0;
    if (before && average > before * 0.92) {
      // A screen at 30 frames per second, or a phone saving its battery: keep the picture fine.
      loop.fineness /= 0.75;
      settled = true;
    } else if (average > SLOW && loop.fineness > 0.5) {
      loop.fineness *= 0.75;
      before = average;
    } else before = 0;
  };

  const loop = {
    /** From 1 down to about 0.4: what to multiply the resolution by. */
    fineness: 1,
    start() {
      if (request) return;
      last = performance.now();
      const next = (now) => {
        request = requestAnimationFrame(next);
        judge(now - last);
        // After a pause, time goes on from where it stopped.
        draw(Math.min(0.05, Math.max(0, now - last) / 1000));
        last = now;
      };
      request = requestAnimationFrame(next);
    },
    stop() {
      cancelAnimationFrame(request);
      request = 0;
      count = spent = 0;
    },
  };
  return loop;
}
