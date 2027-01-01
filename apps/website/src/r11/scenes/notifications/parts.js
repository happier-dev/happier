// What the scenes about being told share: a stage 2000 wide with its middle at x = 0, things that are said at their moment, one row of keys and one line. The people,
// their arms and the small tools are the ones of "Agents that ask". On a phone the picture is larger than the screen and follows what happens (--cam).
// CSS: .nf-* in styles/shared/notify.css; the pages Notifications, Agents that ask and Decisions load it.
import { reserveHTML } from '../../engines/reserve.js';
import { on, tell } from '../agent-communication/parts.js';
import { STILL, press, timeline } from '../scene.js';

export { arm, arms, figure, limbs, move, n, on, reach, round, shadow, sign } from '../agent-communication/parts.js';

export const stage = (name, h, drawing, words = '') => `<div class="nf-s ${name}" style="--h:${h}"><svg viewBox="-1000 0 2000 ${h}" aria-hidden="true">${drawing}</svg>${words}</div>`;
/** Something said; (x, y) is the tip of the bubble. `when` is a list of "moment from to", in seconds of that moment: "0 .3 2" or "1 .4;2 0". */
export const says = (text, x, y, when, cls = '') => `<p class="nf-q ${cls}" style="--x:${x};--y:${y}" data-w="${when}" aria-hidden="true">${text}</p>`;
export const keys = (label, names, at = 0) => `<div class="nf-k" role="group" aria-label="${label}">${names.map((t, i) => `<button type="button" aria-pressed="${i === at}">${t}</button>`).join('')}</div>`;
export const line = (all, i = 0) => `<p class="nf-l ed-reserve"><span>${all[i]}</span>${reserveHTML(all)}</p>`;

/** A scene in moments. It goes through them by itself until somebody presses a key; from then on it stays with what was pressed. frame(t, dt, at, since). */
export function moments(el, { long, lines, start = 0, still = 0, keyOf = (i) => i, momentOf = (i) => i, frame }) {
  const ks = [...el.querySelectorAll('.nf-k button')], text = el.querySelector('.nf-l > span'), said = [...el.querySelectorAll('.nf-q[data-w]')].map((p) => [p, p.dataset.w.split(';').map((w) => w.trim().split(' ').map(Number))]);
  let at = STILL ? still : start, since = STILL ? 99 : 0, held = false, scene;
  const put = (i, by) => { at = i; since = STILL ? 99 : 0; held ||= !!by; el.dataset.at = i; press(ks, keyOf(i)); tell(text, lines[i], held); scene?.redraw(); };
  ks.forEach((k, i) => { k.onclick = () => put(momentOf(i), true); });
  put(at);
  scene = timeline({ el, frame(t, dt) {
    since += dt; if (!STILL && since > long[at] && (!held || keyOf((at + 1) % long.length) === keyOf(at))) put((at + 1) % long.length);
    frame(t, dt, at, since); said.forEach(([p, all]) => on(p, 'data-on', all.some(([m, a = 0, b = Infinity]) => m === at && since >= a && (STILL ? b === Infinity : since < b))));
  } });
  return { put, get at() { return at; } };
}
/** Where you are after `u` (0 to 1) of the way along some points. */
export function along(points, u) {
  const len = points.slice(1).map(([x, y], i) => Math.hypot(x - points[i][0], y - points[i][1])), all = len.reduce((a, b) => a + b, 0); let d = Math.max(0, Math.min(1, u)) * all, i = 0;
  while (i < len.length - 1 && d > len[i]) d -= len[i++];
  const k = d / len[i], [a, b] = [points[i], points[i + 1]]; return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
}
