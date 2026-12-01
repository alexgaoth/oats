// A speed curve over a clip, for the film's fast stretches.
//
// Each point names a moment of the clip (`at`, seconds) and how fast the film
// plays it there (`speed`, clip seconds per film second). Between two points
// the speed changes on an S-curve over the clip's position, so a stretch can
// be fast through what does not matter and slow, but never stopped, around
// what does: the time-lapse lingers where the room comes back to the launch
// date, and the question scene where the card turns Unknown.
//
// Shared by director/bake-lapse.mjs (which bakes the time-lapse's frames) and
// the film (which plays a scene on it and places a moment by the clip).

/**
 * @param {{ at: number, speed: number }[]} points in clip order
 * @returns {{ start: number, end: number, seconds: number,
 *   clipAt: (filmSeconds: number) => number, filmAt: (clipSeconds: number) => number }}
 */
export function speedCurve(points, step = 1 / 600) {
  const smooth = (u) => u * u * (3 - 2 * u);
  const speedAt = (x) => {
    if (x <= points[0].at) return points[0].speed;
    for (let i = 1; i < points.length; i += 1) {
      const a = points[i - 1];
      const b = points[i];
      if (x <= b.at) return a.speed + (b.speed - a.speed) * smooth((x - a.at) / (b.at - a.at));
    }
    return points[points.length - 1].speed;
  };
  const start = points[0].at;
  const end = points[points.length - 1].at;
  // Film time along the clip, in small steps of film time.
  const clips = [start];
  const films = [0];
  let x = start;
  let t = 0;
  while (x < end) {
    x = Math.min(end, x + speedAt(x) * step);
    t += step;
    clips.push(x);
    films.push(t);
  }
  const seconds = t;
  const lastSpeed = points[points.length - 1].speed;
  const lerp = (xs, ys, value) => {
    let lo = 0;
    let hi = xs.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] <= value) lo = mid;
      else hi = mid;
    }
    const span = xs[hi] - xs[lo] || 1;
    return ys[lo] + ((ys[hi] - ys[lo]) * (value - xs[lo])) / span;
  };
  return {
    start,
    end,
    seconds,
    clipAt: (filmSeconds) =>
      filmSeconds <= 0 ? start : filmSeconds >= seconds ? end + (filmSeconds - seconds) * lastSpeed : lerp(films, clips, filmSeconds),
    filmAt: (clipSeconds) =>
      clipSeconds <= start ? 0 : clipSeconds >= end ? seconds + (clipSeconds - end) / lastSpeed : lerp(clips, films, clipSeconds),
  };
}

/**
 * A speed ramp, as a time map: the clip plays at `from` times until `start`
 * seconds into the scene, then speeds up to `to` times over `over` seconds (an
 * S-curve), and holds there. Returns clip seconds past the scene's start. The
 * clip time is the integral of the speed, so it never jumps. Shared by the
 * film (the record scene) and director/loops.mjs.
 *
 * @returns {(sceneSeconds: number) => number}
 */
export const ramp = (from, to, start, over) => (t) => {
  const gain = to - from;
  if (t <= start) return from * t;
  const u = Math.min(1, (t - start) / over);
  // The integral of the smoothstep 3u² - 2u³ is u³ - u⁴/2.
  const during = over * (u * u * u - (u * u * u * u) / 2);
  const after = Math.max(0, t - start - over);
  return from * t + gain * (during + after);
};
