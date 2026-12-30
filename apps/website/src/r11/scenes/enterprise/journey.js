// One wish goes through a whole company, as one ball through a minigolf course with thirteen holes, wide as the screen. At every hole other
// people and agents stand by, and in the grass lies what usually gets lost there. The ball takes a colour along from everybody it meets. On other
// courses the last hole keeps the ball. This one gives it back, through a glass pipe under everything, and the next round starts.
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { logo } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { HOLES, ballAt } from './holes.js';
import { tell, walker } from './parts.js';
import { STOPS } from './stops.js';

const HOLE = 640, CUP = 215, FROM = CUP - HOLE, LANE = 292, N = STOPS.length;
const CUSTOMER = { hair: 'bun', tint: 5, skin: 4, cloth: '#c05f8a', extra: 'glasses' }, NAMES = { sam: 'Sam, support', jonas: 'Jonas, the boss', maya: 'Maya, product', ben: 'Ben, engineer', priya: 'Priya, design', ana: 'Ana, engineer', jules: 'Jules, operations', alex: 'Alex, marketing', customer: 'Mrs Okafor, customer', claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode', cursor: 'Cursor', gemini: 'Gemini' };
const isAgent = (id) => ['claude', 'codex', 'antigravity', 'opencode', 'cursor', 'gemini'].includes(id), figure = (id) => (isAgent(id) ? walker(id) : person(id === 'customer' ? CUSTOMER : id, { full: true }));
const PLACES = [-248, -164, 132], HUES = ['#ef6f5a', '#f2b632', '#8d6bd1', '#5aa2f0', '#4fb7a5', '#ffd94d', '#e58a63', '#b388eb', '#7fae52', '#e07aa8', '#4a7fd6', '#f49a3f', '#56c08d'];
const hole = (h, i) => { const { who, says, name } = STOPS[i]; return `<li style="left:${i * HOLE}px" data-i="${i}">${who.map((id, n) => `<i class="en-go__f" style="left:${PLACES[n]}px">${figure(id)}${says[0] === n ? `<b class="en-bub">${says[1]}</b>` : ''}</i>`).join('')}<svg class="en-go__o" viewBox="-200 -260 400 290">${h.art}</svg><span class="en-go__flag"><b>${i + 1}</b></span><u></u></li>`; };
const tree = (x, n) => `<g transform="translate(${x} 0)"><path d="M0 300v-70" stroke="#5a4030" stroke-width="13"/>${n % 3 ? `<circle cx="0" cy="${190 - (n % 4) * 9}" r="${52 + (n % 3) * 9}" class="t${n % 2}"/><circle cx="34" cy="${214 - (n % 4) * 9}" r="34" class="t${n % 2}"/>` : `<path d="M0 60l58 178H-58z" class="t1"/>`}</g>`;
const LEFT = -1400, WIDE = HOLE * (N - 1) + 2800, park = `<svg class="en-go__park" viewBox="${LEFT} 0 ${WIDE} 300" aria-hidden="true">${Array.from({ length: Math.floor(WIDE / 190) }, (_, n) => tree(LEFT + 60 + n * 190 + ((n * 37) % 70), n)).join('')}</svg>`;
const sheetOf = (s, i) => `<li data-i="${i}"${i ? '' : ' data-on'}><div class="en-go__t"><p class="en-go__who">${s.who.map((id) => `<span><i>${isAgent(id) ? logo(id) : person(id === 'customer' ? CUSTOMER : id)}</i>${NAMES[id]}</span>`).join('')}</p><h3>${s.title}</h3><p>${s.text} <a href="${s.link[0]}">${s.link[1]}</a></p><button type="button" class="en-go" data-next>${s.next}</button></div><div class="en-go__app" role="img" aria-label="${s.name}, in Happier">${s.app}</div></li>`;
const LOST = STOPS.map((s) => `Usually lost here: <b>${s.lost}.</b>`);

export const html = `<div class="en en-go-c"><div class="en-stage" style="--h:414"><div class="en-world" aria-hidden="true">${park}<i class="en-go__hedge"></i><i class="en-go__pipe"></i><i class="en-go__lane"></i><ol class="en-go__h">${HOLES.map(hole).join('')}</ol><i class="en-go__ball"></i>${Array.from({ length: 14 }, () => '<i class="en-go__bit"></i>').join('')}</div></div>
  <p class="en-go__lost ed-reserve"><span aria-live="polite">${LOST[0]}</span>${reserveHTML(LOST)}</p>
  <div class="en-go__nav" role="group" aria-label="The way through the company">${STOPS.map((s, i) => `<button type="button" aria-pressed="${!i}"><b>${i + 1}</b>${s.name}</button>`).join('')}</div>
  <ol class="en-go__p">${STOPS.map(sheetOf).join('')}</ol></div>`;

export function mount(host) {
  const el = host.querySelector('.en-go-c'), world = el.querySelector('.en-world'), nav = [...el.querySelectorAll('.en-go__nav button')], strip = el.querySelector('.en-go__nav'), panels = [...el.querySelectorAll('.en-go__p > li')], holes = [...el.querySelectorAll('.en-go__h > li')], ball = el.querySelector('.en-go__ball'), lost = el.querySelector('.en-go__lost span'), bits = [...el.querySelectorAll('.en-go__bit')];
  const eyes = el.querySelector('.en-go__eyes'), gate = el.querySelector('.en-go__gate'), WALK = 1.9, STAY = 3.4;
  // `at` is the hole the ball is in or on its way to, `since` when it set off. Going back rides the pipe under the course.
  let at = 0, since = -0.25, now = 0, cam = 0, held = false, reading = false, pipe = null, seen = 1;
  const colours = () => { const a = 360 / N; ball.style.background = seen < 2 ? '#fff' : `conic-gradient(${Array.from({ length: N }, (_, i) => `${i < seen ? HUES[i] : '#fff'} ${i * a}deg ${(i + 1) * a}deg`).join(',')})`; };
  const show = () => { press(nav, at); panels.forEach((p, i) => p.toggleAttribute('data-on', i === at)); holes.forEach((h) => h.removeAttribute('data-says')); tell(lost, LOST[at]); const b = nav[at]; strip.scrollTo({ left: b.offsetLeft - (strip.clientWidth - b.offsetWidth) / 2, behavior: STILL ? 'auto' : 'smooth' }); };
  const to = (i) => { const from = at; if (i !== from + 1 && !STILL) pipe = { from: from * HOLE + CUP, to: i * HOLE + FROM, long: i === from ? 0.7 : clamp(Math.abs(i - from) * 0.22, 0.8, 1.9) }; else pipe = null; at = i; since = now; seen = i ? Math.max(i + 1, i > from ? 0 : i + 1) : 1; colours(); show(); };
  const scene = timeline({ el: el.querySelector('.en-stage'), frame(t, dt) {
    now = t; let u = t - since; if (!STILL && !held && !reading && u > WALK + STAY + (pipe?.long || 0)) { to((at + 1) % N); u = 0; }
    let x, y, hidden = 0, under = false; const via = pipe ? pipe.long : 0;
    if (pipe && u < via) { const k = u / via; under = true; x = lerp(pipe.from, pipe.to, ease(k)); y = -56; }
    else { const k = STILL ? 1 : clamp((u - via) / WALK); const [bx, by, inside] = ballAt(at, k, FROM); x = at * HOLE + bx; y = by; hidden = inside; if (HOLES[at].shakes && k > 0.32 && k < 0.66) x += Math.sin(t * 34) * 3; if (k === 1) y = -7; }
    ball.style.transform = `translate(${(x - 14).toFixed(1)}px, ${(LANE - 28 - y).toFixed(1)}px) rotate(${(x * 2.1).toFixed(0)}deg)`; ball.style.opacity = hidden ? 0 : 1; ball.toggleAttribute('data-under', under);
    // The view goes along, a little ahead of the ball, and comes to rest with the hole in the middle.
    const goal = under ? x : at * HOLE; cam = STILL || !dt ? goal : cam + (goal - cam) * (1 - Math.exp(-dt * (under ? 12 : 3.4))); world.style.setProperty('--cam', `${(-cam).toFixed(1)}px`);
    const k = clamp((u - via) / WALK); holes[at].toggleAttribute('data-says', STILL || !under && k > 0.12);
    const look = clamp((x - 7 * HOLE) / 200, -1, 1); eyes.style.transform = `translate(${(look * 10).toFixed(1)}px, ${(8 - Math.abs(look) * 5).toFixed(1)}px)`;
    const open = at === 6 ? ease((k - 0.46) / 0.1) : at > 6 ? 1 : 0; gate.style.transform = `translateY(${(-150 * open).toFixed(0)}px)`;
    // Confetti at the gramophone, water at the whale.
    const { cheers, spouts } = HOLES[at], b0 = spouts ? 0.5 : 0.48;
    bits.forEach((b, i) => { const v = (k - b0) * WALK - i * 0.03, on = !STILL && (cheers || spouts) && v > 0 && v < 1.1; b.style.opacity = on ? 1 : 0; if (!on) return; const a = (i / 13 - 0.5) * (spouts ? 1.1 : 1.5) + (spouts ? 0 : 0.7), s = 210 + (i * 53) % 120; b.style.background = spouts ? '#bfe3f7' : HUES[i % N]; b.style.transform = `translate(${(at * HOLE + (spouts ? 26 : 84) + Math.sin(a) * s * v).toFixed(1)}px, ${(LANE - (spouts ? 142 : 126) - Math.cos(a) * s * v + 330 * v * v).toFixed(1)}px) rotate(${(v * 500 + i * 40).toFixed(0)}deg)`; });
  } });
  nav.forEach((b, i) => { b.onclick = () => { held = true; to(i); scene.redraw(); }; });
  panels.forEach((p, i) => { p.querySelector('[data-next]').onclick = () => { held = true; const inside = p.contains(document.activeElement); to((i + 1) % N); scene.redraw(); if (inside) panels[at].querySelector('[data-next]').focus({ preventScroll: true }); }; });
  const box = el.querySelector('.en-go__p'); box.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') reading = true; }); box.addEventListener('pointerleave', () => { reading = false; since = Math.max(since, now - WALK - STAY + 1.5); });
  colours(); show(); scene.redraw();
}
