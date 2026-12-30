// The same shop door in two versions, seen from inside. Outside an agent sends one visitor to the left, the next to the right. A is a pane
// of glass: they push, they pull, they press their nose to it, shrug and go. B has a big yellow handle and people walk in. Nobody had to be
// asked. Keep B, and A gets the handle, too. After a while the street is empty and only the numbers and one nose are left.
import { robot } from '../../scenes/always-on/parts.js';
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, hash, lerp, set, timeline } from '../../scenes/scene.js';
import { person, somebody } from '../../scenes/teams/people.js';

const N = 16, EVERY = 0.74, CROWD = [30, 14], FLOOR = 0.94; // people on the street, seconds between two of them, how many come before it is quiet (and after Keep B), how far down the street the glass stands
/** The street before anything moves: how far across and down, how large, and what they are doing. */
const SETTLED = [[23, 36, 1, 'nose'], [31, 31, 0.98, 'shrug'], [72, 31, 1, 'in'], [86, 36, 1.02, 'in'], [8, 24, 0.9, 'leave'], [46, 20, 0.55, 'come'], [56, 19, 0.6, 'turn']];
/** What arms and nose do at a door that won't open, over the person: hands flat on the glass, peering in, and a shrug. */
const arm = (d, p) => `<g><path d="${d}" fill="none" stroke="${p.cloth}" stroke-width="15" stroke-linecap="round"/></g>`;
const both = (d, x, y, p, rx = 8, ry = 8) => ['', ' transform="matrix(-1 0 0 1 120 0)"'].map((flip) => `<g${flip}>${arm(d, p)}<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${p.hand}"/></g>`).join('');
const puzzled = (p) => `<svg class="hdo__o" viewBox="0 0 120 240" aria-hidden="true"><g data-o="push">${both('M32 106C14 112 8 92 14 72', 15, 62, p, 11, 14)}</g><g data-o="nose">${both('M32 106C10 104 10 76 28 60', 33, 51, p, 7, 12)}<ellipse cx="60" cy="61" rx="8.500" ry="6.500" fill="${p.hand}" stroke="rgba(60,20,10,.28)" stroke-width="1.500"/><ellipse cx="60" cy="75" rx="13" ry="6" fill="#fff" opacity=".5"/></g><g data-o="shrug">${both('M32 104C18 124 4 118 2 100', 0, 94, p, 9, 6)}</g></svg>`;
const visitor = (i) => { const who = somebody(i + 3), svg = person(who, { full: true }); return svg + puzzled({ cloth: who.cloth, hand: svg.match(/cy="54" r="5" fill="([^"]+)"/)[1] }); };
const HOUSES = [['#e9a08c', 150, 118], ['#f3dfb6', 120, 150], ['#a9c9b4', 170, 104], ['#d9b3cf', 130, 134], ['#f0c98a', 160, 112], ['#b5c6e6', 140, 146], ['#eab7a0', 170, 120]];
const house = ([fill, w, h], x, i) => `<g transform="translate(${x} ${190 - h})"><path d="M-6 0L${w / 2} -${30 + (i % 3) * 10}L${w + 6} 0z" fill="#8f5a4c"/><path d="M0 0h${w}v${h}H0z" fill="${fill}"/>${[0.18, 0.62].map((a) => [18, 62].map((y) => (y + 30 < h ? `<path d="M${w * a} ${y}h${w * 0.2}v28h-${w * 0.2}z" fill="#fff8e6" opacity=".85"/>` : '')).join('')).join('')}</g>`;
const row = (dir) => { let x = dir > 0 ? 150 : -150; return HOUSES.map((h, i) => { const at = dir > 0 ? x : x - h[1]; x += dir * (h[1] + 14); return house(h, at, i); }).join(''); };
const STREET = `<svg class="hdo__bg" viewBox="-1000 0 2000 440" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><path d="M-1000-400h2000v600h-2000z" fill="var(--sky)"/><g fill="#fff" opacity=".7"><path d="M-520 56h130a20 20 0 0 0-14-34 34 34 0 0 0-62-8 26 26 0 0 0-46 12 16 16 0 0 0-8 30zM430 84h110a18 18 0 0 0-12-30 30 30 0 0 0-54-8 24 24 0 0 0-40 14 14 14 0 0 0-4 24z"/></g>${row(1)}${row(-1)}<path d="M-1000 188h2000v260h-2000z" fill="var(--walk)"/><path d="M-120 188h240l520 260H-640z" fill="var(--path)"/><g fill="#5d9a63"><circle cx="-170" cy="150" r="34"/><circle cx="-146" cy="128" r="26"/><circle cx="178" cy="148" r="36"/><circle cx="152" cy="126" r="24"/></g><path d="M-162 176v26M170 176v26" stroke="#6b4a34" stroke-width="9"/></svg>`;
const door = (id, came, into) => `<div class="hdo__d" data-d="${id}"><p><b>${id === 'a' ? 'A' : 'B'}</b><span>${into} of ${came} came in</span></p><div class="hdo__leaf"><svg viewBox="0 0 170 300" preserveAspectRatio="none" aria-hidden="true"><path d="M20 0h34L0 96V34zM74 0h12L0 156v-24z" fill="#fff" opacity=".26"/></svg><i class="hdo__prints" aria-hidden="true"></i><i class="hdo__grip" aria-hidden="true"></i></div></div>`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'Not sure which? Let them show&nbsp;you.', p: 'Two versions, real visitors, and you see which one works. Stop whenever you like, or keep the better&nbsp;one.' })}
  <div class="hdo">${STREET}<div class="hdo__who" aria-hidden="true"><span class="hdo__send">${robot('claude')}<i></i></span>${Array.from({ length: N }, (_, i) => `<span class="hdo__p" ${i < SETTLED.length ? `data-is="${SETTLED[i][3]}" style="left:${SETTLED[i][0]}%;top:${SETTLED[i][1]}%;z-index:${Math.round(SETTLED[i][2] * 30)};transform:translateX(-50%) scale(${SETTLED[i][2]})"` : 'data-is="off"'}>${visitor(i)}</span>`).join('')}</div>${door('a', 14, 3)}${door('b', 14, 13)}<p class="hdo__name" aria-hidden="true">Rye &amp; Co.</p>${'<i class="hdo__sill" aria-hidden="true"></i>'.repeat(3)}</div>
  <div class="hdo__c"><button type="button" class="act">Keep B</button></div>`;

export function mount(el) {
  const stage = el.querySelector('.hdo'), nodes = [...stage.querySelectorAll('.hdo__p')], send = stage.querySelector('.hdo__send'), doors = [...stage.querySelectorAll('.hdo__d')], counts = doors.map((d) => d.querySelector('span')), letter = doors[0].querySelector('b'), button = el.querySelector('.hdo__c button');
  const tally = [[14, 3], [14, 13]], people = nodes.map((node, i) => ({ node, i, state: 'off' })); let W = 0, H, P, D, next = 0, n = 0, kept = false, open = [0, 0], now = 0, coming = CROWD[0];
  nodes.forEach((node) => node.removeAttribute('style'));
  const measure = () => { W = stage.clientWidth || 1440; H = stage.clientHeight || 500; P = nodes[0].offsetWidth || 104; D = doors.map((d) => d.offsetLeft + d.offsetWidth / 2 || W / 2); };
  const go = (p, state) => { p.state = state; p.t = 0; p.x0 = p.x; p.k0 = p.k; };
  const enter = (p) => { open[p.side] = 0.7; tally[p.side][1]++; go(p, 'in'); };
  function start() {
    const p = people.find((q) => q.state === 'off'); if (!p) return;
    Object.assign(p, { side: n % 2, no: n, x: W / 2 + (hash(n, 1) - 0.5) * 30, k: 0, off: ((n >> 1) % 2 ? 0.4 : -0.4) * P }); go(p, 'come'); n++;
  }
  /** At A they try it their own way: [what they do, for how long]. */
  const TRIES = [[['push', 0.95], ['nose', 1], ['shrug', 0.75]], [['push', 1.2], ['shrug', 0.75]], [['nose', 1.25], ['shrug', 0.75]]];
  const last = (p) => coming <= 0 && !people.some((q) => q !== p && q.side === 0 && q.no > p.no && ['come', 'turn', 'push', 'nose'].includes(q.state));
  // Down the street, to the door they are given; at A they try, and give up.
  function live(p, dt) {
    if (p.state === 'off') return; p.t += dt; const walk = P * 2.4 * dt;
    if (p.state === 'come') { p.k = clamp(p.t / 1.5) * 0.42; if (p.t > 1.5) { go(p, 'turn'); send.dataset.to = p.side ? 'b' : 'a'; } }
    else if (p.state === 'turn') { const u = ease(p.t / 1); p.x = lerp(p.x0, D[p.side] + p.off, u); p.k = lerp(p.k0, FLOOR, u); if (p.t > 1) { tally[p.side][0]++; p.tries = TRIES[last(p) ? 2 : (p.no >> 1) % 3]; p.n = 0; if (p.side || kept) enter(p); else go(p, p.tries[0][0]); } }
    else if (['push', 'nose', 'shrug'].includes(p.state)) {
      p.k = lerp(p.k0, p.state === 'shrug' ? FLOOR - 0.03 : FLOOR, ease(p.t / 0.2)); if (kept) { if (p.t > 0.3) go(p, 'again'); return; }
      if (p.t > p.tries[p.n][1] && !(p.state === 'nose' && last(p))) { p.n++; if (p.tries[p.n]) go(p, p.tries[p.n][0]); else go(p, 'leave'); }
    }
    else if (p.state === 'again') { p.k = lerp(p.k0, FLOOR, ease(p.t / 0.4)); if (p.t > 0.4) enter(p); }
    else if (p.state === 'leave') { p.x -= walk; p.k = lerp(p.k0, 0.86, clamp(p.t * 2)); if (p.x < -P) p.state = 'off'; }
    else if (p.state === 'in') { p.k = lerp(FLOOR, 1.12, clamp(p.t / 0.5)); if (p.t > 0.5) p.x += walk * 1.15; if (p.x > W + P) p.state = 'off'; }
  }
  function draw() {
    const horizon = H * 0.46, floor = H - 40;
    for (const p of people) {
      p.node.dataset.is = p.state; if (p.state === 'off') continue;
      const s = lerp(0.3, 1.02, p.k), y = lerp(horizon, floor, p.k ** 1.35), stands = ['push', 'nose', 'shrug'].includes(p.state), strides = stands ? 0 : Math.abs(Math.sin(now * 9 + p.i)) * 7 * s, tilt = stands ? 0 : Math.sin(now * 9 + p.i) * 2.4, heave = p.state === 'push' ? 1 + Math.sin(p.t * 11) * 0.035 : 1;
      p.node.style.transform = `translate(${(p.x - P / 2).toFixed(1)}px, ${(y - P * 2 - strides).toFixed(1)}px) scale(${(s * heave).toFixed(3)}) rotate(${tilt.toFixed(1)}deg)`; p.node.style.zIndex = p.k > 0.96 ? 60 : Math.round(p.k * 30) + 2;
      p.node.style.opacity = p.state === 'come' ? clamp(p.t * 3) : 1;
    }
    send.style.transform = `translate(-50%, ${(-Math.abs(Math.sin(now * 5)) * 3).toFixed(1)}px)`;
    doors.forEach((d, i) => d.toggleAttribute('data-open', open[i] > 0)); counts.forEach((c, i) => set(c, kept ? 'for everybody' : `${tally[i][1]} of ${tally[i][0]} came in`));
  }
  function step(dt) {
    now += dt; next -= dt; if (next <= 0 && coming > 0) { next = EVERY; coming--; start(); } open = open.map((v) => v - dt); people.forEach((p) => live(p, dt));
  }
  function keep(v) { kept = v; coming = CROWD[+v]; stage.toggleAttribute('data-kept', v); set(letter, v ? 'B' : 'A'); set(button, v ? 'Test again' : 'Keep B'); if (!v) { tally[0] = [14, 3]; tally[1] = [14, 13]; } }
  measure(); addEventListener('resize', () => { clearTimeout(measure.t); measure.t = setTimeout(measure, 130); });
  for (let i = 0; i < 150; i++) step(0.04); // the street is busy when you arrive
  timeline({ el: stage, frame(t, dt) { if (dt) step(dt); draw(); } });
  button.onclick = () => { keep(!kept); if (STILL) { for (let i = 0; i < 60; i++) step(0.04); draw(); } };
}
