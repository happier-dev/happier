// The ground plan of the roller coaster in program.js: three maps of the same ride (a wide screen, a narrow one, a phone), and the way
// one car takes through it. A row leaves the screen on the right and comes back in on the left of the next one, like lines of text.
import { ease, lerp } from '../scene.js';

const ROW = '|', off = 90; // the next row; how far outside the screen a row begins and ends
/** A stretch of level track is [from x, to x, y, name?]; it rises and falls in between. x is in units of `unit`, y in pixels. `way` is the
 *  whole ride with two gaps in it: `fan` (a lane for each package) and `side` (straight on, or down to the Task). `stops` says where the
 *  train halts, by its first car when it pulls packages. `quiet` is the short cut to the end. */
export const MAPS = {
  wide: { unit: 1840, h: 620, gap: 61, long: 55, loop: 31, clock: [108, 108, 40], ground: [306, 606], shop: [66, 326, 454], bar: [842, 454], flag: [1808, 606], live: [1320, 1440, 356],
    way: [[-off, 200, 212, 'start'], [335, 530, 118, 'list'], [640, 1040, 118, 'check'], 'fan', ROW, [-off, 330, 454, 'try'], [440, 850, 454, 'ask'], 'side', [1190, 1225, 454, 'base'], [1320, 1440, 356, 'live'], [1525, 1640, 460, 'tell'], [1735, 1990, 606, 'always']],
    fan: [[1200, 1690, 84, 1400], [1200, 1690, 166, 1500], [1200, 1690, 248, 1445], [1800, 1990, 166]], side: [[950, 1110, 420], [940, 1100, 528, 'task']], quiet: [[1190, 1990, 306, 'low'], ROW, [-off, 1990, 606, 'always']],
    stops: { start: 108, list: 432, check: 676, before: 1010, lane: 1650, try: 292, ask: 812, task: 1080, base: 1212, live: 1424, tell: 1625, always: 1760 } },
  mid: { unit: 1240, h: 620, gap: 51, long: 46, loop: 28, clock: [66, 108, 34], ground: [306, 606], shop: [16, 208, 454], bar: [584, 454], flag: [1209, 606], live: [880, 968, 356],
    way: [[-off, 130, 212, 'start'], [200, 322, 118, 'list'], [384, 736, 118, 'check'], 'fan', ROW, [-off, 214, 454, 'try'], [268, 590, 454, 'ask'], 'side', [806, 822, 454, 'base'], [880, 968, 356, 'live'], [1004, 1066, 460, 'tell'], [1122, 1390, 606, 'always']],
    fan: [[836, 1150, 84, 1062], [836, 1150, 166, 1000], [836, 1150, 248, 1032], [1226, 1390, 166]], side: [[660, 752, 420], [654, 748, 528, 'task']], quiet: [[836, 1390, 306, 'low'], ROW, [-off, 1390, 606, 'always']],
    stops: { start: 66, list: 262, check: 408, before: 716, lane: 1120, try: 186, ask: 556, task: 734, base: 816, live: 956, tell: 1056, always: 1160 } },
  tall: { unit: 390, h: 1650, gap: 50, long: 45, loop: 27, clock: [62, 60, 34], ground: [220, 476, 776, 974, 1200, 1400, 1630], shop: [40, 270, 876], bar: [352, 1032], flag: [352, 1630], live: [84, 180, 1452],
    way: [[-off, 122, 160, 'start'], [214, 322, 84, 'list'], [452, 480, 84], ROW, [-off, 346, 290, 'check'], [452, 480, 290], ROW, [-off, -60, 658], 'fan', ROW, [-off, 480, 876, 'try'], ROW, [-off, 480, 1032, 'ask'], ROW, [-off, 40, 1260], 'side', [340, 480, 1260, 'base'], ROW, [-off, 10, 1510], [84, 180, 1452, 'live'], [250, 306, 1510, 'tell'], [352, 480, 1630, 'always']],
    fan: [[46, 318, 580, 240], [46, 318, 658, 190], [46, 318, 736, 216], [452, 480, 658]], side: [[130, 260, 1230], [130, 250, 1328, 'task']], quiet: [[358, 480, 476, 'low'], ...[776, 974, 1200, 1400, 1630].flatMap((y) => [ROW, [-off, 480, y, 'always']])],
    stops: { start: 62, list: 268, check: 52, before: 320, lane: 292, try: 244, ask: 324, task: 236, base: 350, live: 170, tell: 300, always: 356 } },
};
export const mapFor = (w) => MAPS[w >= 1500 ? 'wide' : w >= 1100 ? 'mid' : 'tall'];

/** The points of one way in screen pixels, with the length up to each of them, and `at(name, x)`: how far along a stop is. A stretch with a
 *  fourth number goes round a loop there, `rounds` times. */
export function trace(map, W, stretches, rounds = 1) {
  const k = W / map.unit, x = [], y = [], s = [], cut = [], named = {}; let long = 0, fresh = true;
  const add = (px, py) => { const n = x.length; if (n && !fresh) long += Math.hypot(px - x[n - 1], py - y[n - 1]); x.push(px); y.push(py); s.push(long); cut.push(fresh); fresh = false; };
  for (const item of stretches) {
    if (item === ROW) { fresh = true; continue; }
    const [a, b, level, what] = item, from = a * k, to = b * k;
    if (!fresh) { const n = x.length - 1, x0 = x[n], y0 = y[n], steps = Math.max(2, Math.ceil(Math.abs(from - x0) / 5)); for (let i = 1; i <= steps; i++) add(lerp(x0, from, i / steps), lerp(y0, level, ease(i / steps))); } else add(from, level);
    if (typeof what === 'string') named[what] = [long, from];
    if (typeof what === 'number' && rounds) { const c = what * k, r = map.loop; add(c, level); for (let i = 1; i <= rounds * 48; i++) { const turn = (i / 48) * Math.PI * 2; add(c + r * Math.sin(turn), level - r * (1 - Math.cos(turn))); } }
    if (typeof what === 'number') named.lane = [long - (rounds ? what * k - from : 0), from];
    for (let px = x.at(-1) + 24; px < to; px += 24) add(px, level); add(to, level);
  }
  named.before = named.check;
  const at = (name) => named[name] && named[name][0] + map.stops[name] * k - named[name][1];
  return { x, y, s, cut, long, at };
}
/** Where a car is after `d` pixels: x, y and how the track leans there. */
export function spot({ x, y, s, cut }, d) {
  let lo = 0, hi = s.length - 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (s[mid] <= d) lo = mid; else hi = mid; }
  if (cut[hi]) return [x[hi], y[hi], 0]; const f = s[hi] > s[lo] ? (d - s[lo]) / (s[hi] - s[lo]) : 0;
  return [lerp(x[lo], x[hi], f), lerp(y[lo], y[hi], f), Math.atan2(y[hi] - y[lo], x[hi] - x[lo])];
}
/** Every stretch of a car's own ride: the lane it takes (-1: past the loops), and whether it turns off to the Task. */
export const ride = (map, lane, aside) => map.way.flatMap((item) => (item === 'fan' ? [map.fan[Math.max(0, lane < 0 ? 1 : lane)], map.fan[3]] : item === 'side' ? [map.side[aside ? 1 : 0]] : [item]));
export const shortcut = (map) => [...map.way.slice(0, map.way.findIndex((item) => item[3] === 'check') + 1), ...map.quiet];
