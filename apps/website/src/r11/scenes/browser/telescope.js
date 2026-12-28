// Night on a small planet. Somebody stands there with a telescope, and out in the sky float the computers they left behind. Whatever the
// telescope is pointed at, the phone shows the page that runs there. One of them has stopped, and starts again with a tap.
import { deviceHTML, screenOf } from '../../engines/phone.js';
import { STILL, clamp, hash, timeline } from '../scene.js';
import { BUN, CROISSANT, ICON, shop } from './parts.js';

/** x and y are where a planet floats, in hundredths of the sky; on a phone they float closer together. */
const FAR = [
  { machine: 'MacBook Pro', run: 'web', port: 5173, by: 'Vite', x: 63, y: 25, px: 16, py: 15 },
  { machine: 'build-box', run: 'storybook', port: 6006, by: 'Storybook', x: 80, y: 60, px: 50, py: 9 },
  { machine: 'Mac Studio', run: 'docs', port: 4321, by: 'Next.js', x: 91, y: 21, px: 84, py: 17, off: true },
];
const laptop = '<path d="M74 22h52a4 4 0 0 1 4 4v32H70V26a4 4 0 0 1 4-4z" fill="#d9dee8"/><rect x="75" y="27" width="50" height="27" rx="1.5" fill="var(--lit)"/><path d="M62 58h76l5 7H57z" fill="#aab3c4"/>';
const tower = '<rect x="80" y="4" width="40" height="62" rx="5" fill="#77839c"/><path d="M87 15h26M87 24h26" stroke="#4d5870" stroke-width="4" stroke-linecap="round"/><circle cx="89" cy="54" r="3.5" fill="var(--lit)"/><circle cx="100" cy="54" r="3.5" fill="var(--lit)"/>';
const studio = '<path d="M66 8h68a4 4 0 0 1 4 4v34a4 4 0 0 1-4 4H66a4 4 0 0 1-4-4V12a4 4 0 0 1 4-4z" fill="#2c3346"/><rect x="67" y="13" width="66" height="32" rx="1" fill="var(--lit)"/><path d="M96 50h8l3 14H93z" fill="#aab3c4"/><path d="M84 63h32v4H84z" fill="#aab3c4"/>';
const GROUND = [['#e58a63', '#c96f4a', '#f3b08e'], ['#6fbf9b', '#4d9c7a', '#9bdcbf'], ['#a08be0', '#7f69c4', '#c4b4f3']];
const planet = (i) => `<svg viewBox="0 0 200 190" aria-hidden="true"><g>${[laptop, tower, studio][i]}</g><circle cx="100" cy="124" r="60" fill="${GROUND[i][0]}"/><path d="M100 184a60 60 0 0 0 43-102 70 70 0 0 1-76 92 60 60 0 0 0 33 10z" fill="${GROUND[i][1]}"/><ellipse cx="76" cy="104" rx="11" ry="7" fill="${GROUND[i][2]}"/><ellipse cx="104" cy="139" rx="15" ry="9" fill="${GROUND[i][1]}"/><circle cx="66" cy="135" r="5" fill="${GROUND[i][1]}"/>${i === 1 ? `<ellipse cx="100" cy="126" rx="94" ry="17" fill="none" stroke="${GROUND[i][2]}" stroke-width="6" stroke-dasharray="150 128 400" transform="rotate(-14 100 126)" opacity=".85"/>` : ''}</svg>`;
const sky = Array.from({ length: 110 }, (_, i) => `<circle cx="${(hash(i, 1) * 1600).toFixed(0)}" cy="${(hash(i, 2) * 620).toFixed(0)}" r="${(0.7 + hash(i, 3) * 1.4).toFixed(1)}"${i % 7 ? '' : ` class="is-lit" style="animation-delay:-${(hash(i, 4) * 4).toFixed(1)}s"`}/>`).join('');
/** The person at the eyepiece, on a planet of their own. The tube turns round the top of the tripod. */
const you = `<svg class="tl__you" viewBox="0 0 420 450" aria-hidden="true"><circle cx="210" cy="312" r="130" fill="#5566a6"/><path d="M210 442a130 130 0 0 0 98-215 150 150 0 0 1-170 194 130 130 0 0 0 72 21z" fill="#3f4d86"/><ellipse cx="150" cy="262" rx="24" ry="12" fill="#6f80c0"/><ellipse cx="224" cy="336" rx="30" ry="17" fill="#46558f"/><circle cx="142" cy="334" r="11" fill="#46558f"/>
  <path d="M232 98l-34 92M236 98l4 94M240 98l40 90" stroke="#c39b62" stroke-width="7" stroke-linecap="round"/>
  <g transform="translate(118 70)"><path d="M26 82h12l3 33H30zM42 82h12l6 33H48z" fill="#1c2340"/><path d="M27 113h17v6H25zM47 113h17v6H45z" fill="#0d1126"/><path d="M22 44q14-10 28 0l8 42H18z" fill="#f0b64a"/><circle cx="44" cy="26" r="15" fill="#f0c39b"/><path d="M28 24q0-18 17-18 15 0 16 15-12-5-19-2-3 9-9 11z" fill="#d8412f"/><circle cx="43" cy="4" r="5" fill="#fff3e0"/><path d="M28 20q15-7 33 0" stroke="#fff3e0" stroke-width="5" fill="none" stroke-linecap="round"/><path d="M34 52q18 14 40-8" fill="none" stroke="#d99a2e" stroke-width="10" stroke-linecap="round"/><circle cx="75" cy="43" r="6" fill="#f0c39b"/></g></svg>`;
const tube = '<svg class="tl__tube" viewBox="0 0 240 60" aria-hidden="true"><path d="M8 20h34v20H8z" fill="#2c3557"/><path d="M40 15h72v30H40z" fill="#c8d0e6"/><path d="M110 9h104v42H110z" fill="#f2f4fb"/><path d="M110 9h9v42h-9zM206 5h20v50h-20z" fill="#d8a04c"/><path d="M40 36h72v9H40zM119 40h87v11h-87z" fill="#000" opacity=".12"/><rect x="0" y="6" width="9" height="46" rx="3.5" fill="#0e1122"/></svg>';

/** The phone's own browser: the address on top, and what a thumb needs at the bottom. */
const phonePage = (i, body) => `<div class="tl__pg" data-page="${i}"${i ? '' : ' data-on'}>${body}</div>`;
const story = `<div class="tl__sb"><p><b>Button</b><span>Rye &amp; Co. components</span></p>${[['Primary', 'background:#3a2314;color:#fff'], ['Quiet', 'background:#eadcc6;color:#3a2314'], ['Sold out', 'background:#e9e6e1;color:#a09a90']].map(([n, st]) => `<div><small>${n}</small><span style="${st}">Order</span></div>`).join('')}</div>`;
const docs = `<div class="tl__dc"><b>How we bake</b><p>The dough rests for 14 hours. Then it goes in at five.</p>${CROISSANT}<b>Buns</b><p>Roll, cut, wait, bake.</p>${BUN}</div>`;
const screen = `<div class="tl__sc"><p class="tl__ad">${ICON.lock}<span>localhost:<b>${FAR[0].port}</b></span></p><div class="tl__pgs">${phonePage(0, shop())}${phonePage(1, story)}${phonePage(2, docs)}
    <div class="tl__stop" hidden><b>docs has stopped</b><span>on Mac Studio</span><button type="button">Start</button></div><div class="tl__stars"></div></div>
  <p class="tl__bar" aria-hidden="true">${[ICON.back, ICON.next, ICON.reload, ICON.point, ICON.clip, ICON.more].join('')}</p></div>`;

export const html = `<div class="tl"><svg class="tl__sky" viewBox="0 0 1600 620" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${sky}</svg><i class="tl__beam" aria-hidden="true"></i>
  <div class="tl__me">${you}${tube}</div><div class="tl__ph">${deviceHTML(screenOf('x'), screen)}</div>
  <div class="tl__far" role="group" aria-label="Point the telescope at">${FAR.map((f, i) => `<button type="button" class="tl__p" aria-pressed="${!i}"${f.off ? ' data-off' : ''} style="--x:${f.x};--y:${f.y};--px:${f.px};--py:${f.py};--n:${i}">${planet(i)}<b>${f.machine}</b><small>${f.run} · localhost:${f.port}</small></button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.tl'), far = [...el.querySelectorAll('.tl__p')], pages = [...el.querySelectorAll('.tl__pg')], tubeEl = el.querySelector('.tl__tube'), beam = el.querySelector('.tl__beam'), port = el.querySelector('.tl__ad b'), stop = el.querySelector('.tl__stop'), view = el.querySelector('.tl__pgs');
  let on = 0, free = null, angle = null, shown = -1, held = false, asleep = true, pivot = { x: 0, y: 0 }, spots = [], since = 0;
  const measure = () => { const a = el.getBoundingClientRect(), m = el.querySelector('.tl__me').getBoundingClientRect(); pivot = { x: m.left - a.left + m.width * 0.562, y: m.top - a.top + m.height * 0.218 }; spots = far.map((f) => { const r = f.firstElementChild.getBoundingClientRect(); return { x: r.left - a.left + r.width / 2, y: r.top - a.top + r.height * 0.55 }; }); };
  const to = (p) => Math.atan2(p.y - pivot.y, p.x - pivot.x);
  function show(i) { if (shown === i) return; shown = i; pages.forEach((p, n) => p.toggleAttribute('data-on', n === i)); if (i >= 0) port.textContent = FAR[i].port; stop.hidden = !(i === 2 && asleep); }
  const choose = (i) => { on = i; free = null; since = 0; far.forEach((f, n) => f.setAttribute('aria-pressed', String(n === i))); if (STILL) { angle = to(spots[i]); show(i); draw(0); } };
  const wake = () => { asleep = false; far[2].removeAttribute('data-off'); stop.hidden = true; };
  function draw(dt) {
    if (!spots.length) measure();
    const goal = to(free || spots[on]); if (angle === null) angle = goal; const gap = goal - angle; angle += gap * (1 - Math.exp(-dt * 5));
    const off = Math.abs(angle - to(spots[on])), sharp = free ? 0 : 1 - clamp((off - 0.012) / 0.14);
    tubeEl.style.rotate = `${angle}rad`; const len = free ? 700 : Math.hypot(spots[on].x - pivot.x, spots[on].y - pivot.y);
    beam.style.cssText = `left:${pivot.x.toFixed(1)}px;top:${pivot.y.toFixed(1)}px;width:${len.toFixed(0)}px;rotate:${angle}rad;opacity:${(0.35 + 0.65 * sharp).toFixed(2)}`;
    if (sharp > 0.02) show(on); view.style.setProperty('--blur', `${((1 - sharp) * 9).toFixed(1)}px`); view.style.setProperty('--dark', (1 - sharp).toFixed(2));
  }
  far.forEach((f, i) => { f.onclick = () => { held = true; choose(i); }; });
  stop.querySelector('button').onclick = () => { held = true; wake(); };
  // A mouse moves the telescope itself: over a planet it finds the page, over the empty sky only stars.
  el.addEventListener('pointermove', (e) => { if (e.pointerType !== 'mouse' || STILL) return; const a = el.getBoundingClientRect(), p = { x: e.clientX - a.left, y: e.clientY - a.top }; if (p.x < pivot.x + 60) { free = null; return; } held = true; const near = spots.findIndex((s) => Math.hypot(s.x - p.x, s.y - p.y) < 130); if (near < 0) free = p; else if (near !== on || free) choose(near); });
  el.addEventListener('pointerleave', () => { free = null; });
  addEventListener('resize', () => { setTimeout(() => { measure(); if (STILL) { angle = to(spots[on]); draw(0); } }, 160); });
  timeline({ el, frame(t, dt) {
    if (STILL) { measure(); wake(); draw(0); return; } if (!dt) measure();
    since += dt; if (!held && since > (on === 2 ? 4.6 : 3)) choose((on + 1) % 3); if (!held && on === 2 && asleep && since > 2) wake(); draw(dt);
  } });
}
