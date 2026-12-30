// Seven things in the air between somebody and their agent. In the middle of it the evening comes: a colleague steps in, takes the next one
// that comes down, and the first one goes home. Nothing falls and nothing is explained, because the session holds all of it.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, lerp, set, timeline } from '../../scenes/scene.js';
import { arm, arms, at, figure, stage } from './crew/parts.js';

const PEOPLE = ['maya', 'jules', 'ben', 'priya'], NAME = { maya: 'Maya', jules: 'Jules', ben: 'Ben', priya: 'Priya' };
const H = 470, FLOOR = 432, K = 1.18, HERE = -210, THERE = 210, AWAY = -760;
/** What is in the air: a full cup, a bug, a letter, a cactus, an egg, a clock and a page that is half done. */
const THINGS = [
  '<path d="M-20-10h36v17q0 14-14 14h-8q-14 0-14-14z" fill="#f2744f"/><path d="M16-4q13-1 11 9-3 8-13 7" fill="none" stroke="#f2744f" stroke-width="5"/><ellipse cx="-2" cy="-10" rx="18" ry="5" fill="#5b2f1d"/>',
  '<path d="M-15-12l-10-8M-17 1h-12M-14 13l-10 8M15-12l10-8M17 1h12M14 13l10 8" stroke="#2c2f45" stroke-width="4" stroke-linecap="round"/><circle cy="-15" r="10" fill="#2c2f45"/><ellipse cy="3" rx="19" ry="20" fill="#d8483b"/><path d="M0-17v40" stroke="#2c2f45" stroke-width="3"/><g fill="#2c2f45"><circle cx="-9" cy="-3" r="4"/><circle cx="9" cy="-3" r="4"/><circle cx="-8" cy="11" r="3.500"/><circle cx="8" cy="11" r="3.500"/></g>',
  '<rect x="-25" y="-17" width="50" height="34" rx="4" fill="#fff3dc"/><path d="M-24-15L0 5l24-20" fill="none" stroke="#c9a86c" stroke-width="3.500" stroke-linejoin="round"/>',
  '<path d="M-14 6h28l-4 18h-20z" fill="#c9764f"/><rect x="-11" y="-26" width="22" height="34" rx="11" fill="#4f9a62"/><path d="M-11-6h-7v-9M11-10h7v-9" stroke="#4f9a62" stroke-width="8" stroke-linecap="round" fill="none"/><circle cy="-27" r="5" fill="#f08fae"/>',
  '<ellipse rx="15" ry="19.500" fill="#f7ead2"/><path d="M-6-11q-5 5-4 13" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/>',
  '<circle r="21" fill="#f4b93e"/><circle r="15.500" fill="#fffaf0"/><path d="M0-9V0l7 5" fill="none" stroke="#2c2f45" stroke-width="3.500" stroke-linecap="round" stroke-linejoin="round"/>',
  '<rect x="-19" y="-24" width="38" height="48" rx="4" fill="#7dabea"/><path d="M-11-13h22M-11-4h22M-11 5h9" stroke="#fff" stroke-width="4" stroke-linecap="round"/>',
];
const COAT = '<path d="M-36-150c-8 30-12 66-10 92h92c2-26-2-62-10-92-10-8-62-8-72 0z" fill="var(--coat)"/><path d="M0-154v96" stroke="#000" stroke-opacity=".25" stroke-width="3"/><path d="M-24-160q24 16 48 0l3 13q-27 16-54 0z" fill="#d8574b"/><path d="M12-150l10 44h-15z" fill="#b8423a"/>';
const limb = (cls = '') => `<g class="${cls}"><path fill="none" stroke-linecap="round"/><circle/></g>`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'Go home.<br>Nothing drops.', p: 'A colleague steps into the same session and goes on. Everything that was said and tried is there, so nobody has to explain it&nbsp;twice.' })}
  ${stage('hnd', H, `<ellipse cy="${FLOOR}" rx="560" ry="30" fill="var(--light)"/>${PEOPLE.map((who) => `<g class="hnd__p" data-who="${who}"><g class="hnd__b"><g class="hnd__leg">${figure(who)}</g><g class="hnd__coat">${COAT}</g></g>${limb('hnd__a')}${limb('hnd__a')}</g>`).join('')}<g class="hnd__p" data-who="claude"><g class="hnd__b">${figure('claude')}</g>${limb('hnd__a')}${limb('hnd__a')}</g>${THINGS.map((d) => `<g class="hnd__t">${d}</g>`).join('')}`,
    `<p class="hnd__say" style="${at(HERE, 100)}">I read it. Go home.</p>`)}
  <p class="hnd__do"><button type="button">Go home, <span>Jules</span></button></p>
  <p class="hnd__l">A colleague can also take a task along and do it with agents of their own. You get their name and the result, and how they did it stays with them, unless they share it.</p>`;

/** One evening: the colleague walks in, takes over with the next catch, the first one puts on a coat and leaves. Seconds after somebody goes home. */
const IN = [0, 1], TAKE = 1.05, OUT = [1.5, 3.5], LEN = 6.4, LOOP = 3.1, N = THINGS.length;
export function mount(el) {
  const box = el.querySelector('.hnd'), say = el.querySelector('.hnd__say'), button = el.querySelector('.hnd__do button'), next = button.querySelector('span'), things = [...el.querySelectorAll('.hnd__t')];
  const cast = Object.fromEntries([...el.querySelectorAll('.hnd__p')].map((node) => { const id = node.dataset.who, [a, b] = node.querySelectorAll('.hnd__a'), look = arms(id); for (const g of [a, b]) { g.firstChild.setAttribute('stroke', look.sleeve); g.firstChild.setAttribute('stroke-width', look.w); g.lastChild.setAttribute('r', look.w * 0.54); g.lastChild.setAttribute('fill', look.hand); } return [id, { node, body: node.querySelector('.hnd__b'), coat: node.querySelector('.hnd__coat'), hands: [a, b], ...look }]; }));
  let now = 0, turn = 0, from = 0, said = '';

  /** The way of one thing: thrown by the person in a high bow, caught by the agent, handed across, thrown back in a lower one. `u` runs round once. */
  const HAND = { person: [-46, -142], agent: [44, -92] }, CATCH = 0.42, HOLD = 0.08;
  function where(u, x) {
    const out = [x + 46 * K, FLOOR - 142 * K], got = [THERE - 44 * K, FLOOR - 92 * K], back = [THERE + 44 * K, FLOOR - 92 * K], home = [x - 46 * K, FLOOR - 142 * K];
    if (u < CATCH) { const k = u / CATCH; return [lerp(out[0], got[0], k), lerp(out[1], got[1], k) - 4 * k * (1 - k) * 190, k]; }
    if (u < CATCH + HOLD) { const k = (u - CATCH) / HOLD; return [lerp(got[0], back[0], k), got[1] + Math.sin(k * Math.PI) * 26, 0]; }
    if (u < 1 - HOLD) { const k = (u - CATCH - HOLD) / (1 - CATCH - 2 * HOLD); return [lerp(back[0], home[0], k), lerp(back[1], home[1], k) - 4 * k * (1 - k) * 250, k]; }
    const k = (u - 1 + HOLD) / HOLD; return [lerp(home[0], out[0], k), home[1] + Math.sin(k * Math.PI) * 28, 0];
  }
  function reach(p, side, x, y, tx, ty) { const sx = x + side * p.dx * K, sy = y + p.dy * K, long = p.long * K, d = Math.hypot(tx - sx, ty - sy), k = d > long ? long / d : 1, hx = sx + (tx - sx) * k, hy = sy + (ty - sy) * k, g = p.hands[side < 0 ? 0 : 1]; g.firstChild.setAttribute('d', arm(sx, sy, hx, hy, long, side)); g.firstChild.setAttribute('stroke-width', p.w * K); g.lastChild.setAttribute('cx', hx); g.lastChild.setAttribute('cy', hy); }
  /** Where a hand has to be: at the thing it holds, or on its way to the next one. */
  const scoop = (t, shift, x, y, wide) => { const v = ((t * N) / LOOP + shift) * Math.PI * 2; return [x + Math.sin(v) * wide, y + Math.cos(v) * 13]; };
  const place = (p, x, y, lean = 0) => p.body.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${lean.toFixed(1)}) scale(${K})`);

  const scene = timeline({ el: box, still: 1.7, frame(t) {
    now = t; let v = t - from; if (!STILL && v > LEN) { turn++; from = t; v = 0; }
    const was = PEOPLE[turn % 4], is = PEOPLE[(turn + 1) % 4], taken = v > TAKE, walk = ease((v - IN[0]) / (IN[1] - IN[0])), settle = ease((v - TAKE) / 0.6), leave = clamp((v - OUT[0]) / (OUT[1] - OUT[0]));
    const comes = lerp(AWAY, HERE - 120, walk) + 120 * settle, goes = HERE + 34 * settle * (1 - leave) - ease(leave) * 820, holder = taken ? comes : HERE;
    for (const id of PEOPLE) cast[id].node.style.display = id === was || id === is ? '' : 'none';
    const steps = Math.abs(Math.sin(t * 9)), a = cast[was], b = cast[is], c = cast.claude;
    // Whoever has the job throws and catches; the other two arms do what people do on their way in and out.
    const busy = (p, x) => { place(p, x, FLOOR - Math.abs(Math.sin((t * N * Math.PI) / LOOP)) * 4); for (const side of [-1, 1]) { const [hx, hy] = scoop(t, side < 0 ? 0.1 : 0.6, x + side * 46 * K, FLOOR - 142 * K, 15); reach(p, side, x, FLOOR, hx, hy); } };
    if (taken) { busy(b, comes); const bob = leave > 0 && leave < 1 ? steps * 7 : 0; place(a, goes, FLOOR - bob, leave > 0 && leave < 1 ? -3 : 0); const wave = leave > 0.04 && leave < 0.6; reach(a, 1, goes, FLOOR - bob, goes + (wave ? 74 + Math.sin(t * 16) * 12 : 40) * K, FLOOR - bob - (wave ? 206 : 62) * K); reach(a, -1, goes, FLOOR - bob, goes - 38 * K, FLOOR - bob - 62 * K); }
    else { busy(a, HERE); const bob = walk > 0 && walk < 1 ? steps * 7 : 0; place(b, comes, FLOOR - bob, walk < 1 ? 3 : 0); const ready = ease((walk - 0.8) * 5); for (const side of [-1, 1]) reach(b, side, comes, FLOOR - bob, comes + side * lerp(38, 46, ready) * K, FLOOR - bob - lerp(62, 142, ready) * K); }
    const dressed = taken && v > OUT[0] - 0.15; a.coat.style.opacity = dressed ? 1 : 0; b.coat.style.opacity = 0; for (const p of [a, b]) for (const g of p.hands) g.firstChild.style.stroke = p === a && dressed ? 'var(--coat)' : '';
    a.node.parentNode.insertBefore(taken ? a.node : b.node, taken ? b.node : a.node);
    place(c, THERE, FLOOR - Math.abs(Math.sin((t * N * Math.PI) / LOOP + 0.6)) * 5); for (const side of [-1, 1]) { const [hx, hy] = scoop(t, side < 0 ? 0.35 : 0.85, THERE + side * 44 * K, FLOOR - 92 * K, 13); reach(c, side, THERE, FLOOR, hx, hy); }
    things.forEach((g, i) => { const u = (t / LOOP + i / N) % 1, [x, y, k] = where(u, holder); g.setAttribute('transform', `translate(${x.toFixed(1)} ${(y - 22).toFixed(1)}) rotate(${i ? (k * 360 * (u < 0.5 ? 1 : -1)).toFixed(0) : 0}) scale(1.22)`); });
    const words = v > 0.15 && v < 1.1 ? [was, 'So, first you…'] : v > 1.25 && v < 3.1 ? [is, 'I read it. Go home.'] : v > 3.3 && v < 5.2 ? ['claude', `Evening, ${NAME[is]}.`] : null, key = words?.join() ?? '';
    if (key !== said) { said = key; say.toggleAttribute('data-on', !!words); if (words) { set(say, words[1]); say.style.setProperty('--x', words[0] === 'claude' ? THERE : words[0] === was ? HERE : HERE - 60); say.style.setProperty('--y', words[0] === 'claude' ? 196 : 128); } }
    if (v > 3.4 || v < 0.1) set(next, NAME[PEOPLE[(v > 3.4 ? turn + 1 : turn) % 4]]);
  } });
  button.addEventListener('click', () => { if (now - from > 3.4 || STILL) turn++; else if (now - from > 0.1) return; from = now; if (STILL) { from = now - 4; scene.redraw(); } });
  return scene;
}
