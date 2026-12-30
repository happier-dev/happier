// The weather on television. Every month the same map, the same jumper, the same wave of the arm at the same moment; only the numbers are
// new. One town hasn't rung in, so you are asked once. Then it is said as always, and a month later it is all there again.
import { robot } from '../../scenes/always-on/parts.js';
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, hash, set, timeline } from '../../scenes/scene.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** The air of each month, and what is over the five towns: sun, a cloud, rain or snow. */
const AIR = [3, 4, 8, 12, 17, 21, 24, 25, 19, 13, 8, 4], SKY = ['wcwrc', 'cwrcs', 'rcscr', 'srcrs', 'scsrs', 'ssscs', 'sssss', 'sscsr', 'scsrs', 'rccsr', 'rrcrc', 'wwcrw'];
/** Where a town is on the map, and how much warmer it is than the others. The last one is the island that forgets to ring. */
const TOWNS = [[150, 104, -2], [286, 118, 0], [120, 214, 2], [262, 232, 1], [74, 318, 4]], ISLAND = 4, NOW = 7, BEFORE = 4;
/** Seconds: a number every so often, the island, it rings, said as always, the next month. */
const AT = { first: 0.5, each: 0.34, ask: 2.3, rings: 5.6, end: 11 };
const warm = (m, i) => AIR[m] + TOWNS[i][2] + Math.round(hash(m, i + 3) * 3) - 1, name = (m) => MONTHS[(m + 12) % 12];

const CLOUD = '<path d="M-17 11a10 10 0 0 1-1-20 14 14 0 0 1 26-5 11 11 0 0 1 11 11 7 7 0 0 1-3 14z" fill="#fff"/>';
const sky = { s: '<circle r="13" fill="#ffd34d"/><path d="M0-24v5M0 19v5M-24 0h5M19 0h5M-17-17l4 4M13 13l4 4M17-17l-4 4M-13 13l-4 4" stroke="#ffd34d" stroke-width="4" stroke-linecap="round"/>', c: CLOUD, r: `${CLOUD}<path d="M-9 18l-4 9M3 18l-4 9M15 18l-4 9" stroke="#a5dcff" stroke-width="4" stroke-linecap="round"/>`, w: `${CLOUD}<path d="M-10 21h0M3 25h0M14 20h0" stroke="#fff" stroke-width="7" stroke-linecap="round"/>` };
const MAP = `<path d="M0 0h640v400H0z" fill="#2c6ea8"/><path d="M0 0h640v400H0z" fill="none"/><path d="M30 60q24-10 48 0t48 0M380 330q24-10 48 0t48 0M330 44q20-9 40 0t40 0" fill="none" stroke="#5b9bd0" stroke-width="5" stroke-linecap="round"/><path d="M96 78c40-36 96-20 130-30 44-14 98 0 118 38 16 32-8 52 2 82 14 40-6 92-52 112-38 16-60-6-98 2-44 10-94 8-108-32-12-34 14-52 6-88-6-30-26-60 2-84z" fill="#6fb068"/><path d="M118 92c34-26 78-14 108-22" fill="none" stroke="#8cc77f" stroke-width="7" stroke-linecap="round"/><path d="M206 96c-10 36 26 50 14 84s-22 40-16 92" fill="none" stroke="#5b9bd0" stroke-width="6" stroke-linecap="round"/><ellipse cx="78" cy="336" rx="56" ry="30" fill="#6fb068"/>`;
const CAT = '<g transform="translate(410 366)"><path class="hwx__tail" d="M32 14q26 2 22-20" fill="none" stroke="#23263a" stroke-width="9" stroke-linecap="round"/><path d="M-34 20c-4-26 14-38 36-38s38 14 34 38z" fill="#23263a"/><path d="M-44 0l-2-22 13 9h12l12-9 0 22c0 14-35 14-35 0z" fill="#23263a"/><path d="M-37-1q4 4 8 0M-24-1q4 4 8 0" fill="none" stroke="#f3e6c8" stroke-width="2.400" stroke-linecap="round"/></g>';
/** The same presenter, every time: its arm goes to the map, and the jumper has the same three stripes. */
const PRESENTER = robot('claude').replace('<svg class="ao-r"', '<svg class="ao-r" x="428" y="118" width="216" height="281"').replace('<g class="ao-r__a">', '<path d="M25.500 77h49M25 87h50M25.500 97h49" stroke="#fff4dc" stroke-width="4.500"/><path d="M50 65l-9-5v11zm0 0l9-5v11z" fill="#2c2f45"/><g class="ao-r__a">');
const town = (m, i, there = true) => `<g class="hwx__t" transform="translate(${TOWNS[i][0]} ${TOWNS[i][1]})"${there ? '' : ' data-missing'}><g transform="translate(-22 0) scale(1.150)">${sky[SKY[m][i]]}</g><text x="12" y="13">${warm(m, i)}°</text></g>`;
const report = (m) => `${MAP}${CAT}${PRESENTER}<g class="hwx__n">${TOWNS.map((_, i) => town(m, i)).join('')}</g>`;
const screen = (m) => `<div class="hwx__s"><svg viewBox="0 0 640 400" aria-hidden="true">${report(m)}</svg></div>`;
const SAYS = { hello: 'Same map, new numbers.', ask: 'The island hasn’t rung. How warm is it?', done: (m) => `That was ${name(m)}. Same jumper next month.` };

export const html = ({ id, more }) => `${head({ id, more, h2: 'The same again, with this month’s&nbsp;numbers.', p: 'Run a job you liked for a new month, or let it come back by itself. It asks you once if something is&nbsp;missing.' })}
  <div class="hwx"><ul>${Array.from({ length: BEFORE }, (_, i) => NOW - BEFORE + i).map((m) => `<li>${screen(m)}<b>${name(m)}</b></li>`).join('')}</ul>
    <div class="hwx__tv"><i class="hwx__ear" aria-hidden="true"></i>${screen(NOW)}<p class="hwx__say">${SAYS.done(NOW)}</p><p class="hwx__m"><b>${name(NOW)}</b><button type="button" class="act">Next month</button></p></div></div>`;

export function mount(el) {
  const stage = el.querySelector('.hwx'), list = [...stage.querySelectorAll('li')], tv = stage.querySelector('.hwx__tv'), numbers = tv.querySelector('.hwx__n'), arm = tv.querySelector('.ao-r__a'), say = tv.querySelector('.hwx__say'), month = tv.querySelector('.hwx__m b'), button = tv.querySelector('button');
  let m = NOW, towns = [], scene;
  function show(next) {
    m = next % 12; numbers.innerHTML = TOWNS.map((_, i) => town(m, i, i !== ISLAND)).join(''); towns = [...numbers.children]; set(month, name(m));
    list.forEach((li, i) => { const was = (m - BEFORE + i + 12) % 12; if (li.dataset.m === String(was)) return; li.dataset.m = was; li.querySelector('.hwx__n').innerHTML = TOWNS.map((_, k) => town(was, k)).join(''); set(li.querySelector('b'), name(was)); });
  }
  const pose = (t) => {
    const rung = t > AT.rings, asks = t > AT.ask && !rung;
    towns.forEach((g, i) => { const on = t > (i === ISLAND ? AT.first + AT.each * i : AT.first + AT.each * i); g.toggleAttribute('data-on', on); if (i === ISLAND) { g.toggleAttribute('data-missing', !rung); set(g.lastChild, rung ? `${warm(m, i)}°` : '?'); } });
    // The wave: up at the first town, along the map with the numbers, and down again. It is the same every month.
    const up = ease((t - 0.1) / 0.4) * (1 - ease((t - AT.rings - 1.2) / 0.5)), along = clamp((t - AT.first) / (AT.each * 4)); arm.style.transform = `rotate(${(up * (118 - along * 62) + (up ? Math.sin(t * 5) * 3 : 0)).toFixed(1)}deg)`;
    set(say, t < AT.ask ? SAYS.hello : asks ? SAYS.ask : SAYS.done(m)); say.dataset.is = asks ? 'ask' : ''; set(button, asks ? `${warm(m, ISLAND)}°, says the island` : t < AT.ask ? 'And the island?' : 'Next month'); button.toggleAttribute('data-wants', asks);
    tv.toggleAttribute('data-cut', !STILL && (t < 0.12 || t > AT.end - 0.1));
  };
  let was = 0; show(NOW);
  scene = timeline({ el: stage, len: AT.end, still: AT.end - 0.2, frame(t) { if (t < was - 1 && was > AT.end - 1) show(m + 1); was = t; pose(t); } });
  // Asked: you say it. Not asked yet: to the question. All said: a month later.
  button.onclick = () => { const t = scene.t; say.setAttribute('aria-live', 'polite'); if (t > AT.rings) { show(m + 1); scene.t = STILL ? AT.ask + 0.1 : 0; } else scene.t = t > AT.ask ? (STILL ? AT.end - 0.2 : AT.rings + 0.01) : AT.ask + 0.01; was = scene.t; scene.redraw(); };
}
