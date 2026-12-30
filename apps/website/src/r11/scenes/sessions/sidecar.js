// A motorbike with a sidecar on a coast road. You ride from page to page, and the chat comes along in the sidecar: it sees the page you
// stop at and says what waits for you there. The pages stand at the road like billboards.
import { mark } from '../markup.js';
import { STILL, ease, press, set, timeline } from '../scene.js';

const PAGES = [
  { name: 'Sessions', sees: 'Sessions', says: 'Update Stripe SDK is waiting for your approval.', rows: [['Fix flaky checkout test', 'Running'], ['Update Stripe SDK', 'Needs you'], ['Refund rounding spec', 'Done']] },
  { name: 'Release workflow', sees: 'Release workflow, step Approve release', says: 'Approve release is waiting for you. Its 142 tests passed in my session.', rows: [['Run checkout tests', 'Done'], ['Approve release', 'Needs you'], ['Deploy to production', 'Queued']] },
  { name: 'Design', sees: 'Design, layer Order button', says: 'You picked the order button. Shall I make it easier to find?', rows: [['Page title', ''], ['Order button', 'Selected'], ['Opening hours', '']] },
];
const RIDE = 2.6, STAY = 6.4;

const wheel = (x, y, r) => `<g transform="translate(${x} ${y})"><circle r="${r}" fill="#1c1b1a"/><circle r="${r - 8}" fill="#d9d3c7"/><g class="zs__r"><path d="M${-(r - 9)} 0H${r - 9}M0 ${-(r - 9)}V${r - 9}M${-(r - 9) * 0.7} ${-(r - 9) * 0.7}L${(r - 9) * 0.7} ${(r - 9) * 0.7}M${(r - 9) * 0.7} ${-(r - 9) * 0.7}L${-(r - 9) * 0.7} ${(r - 9) * 0.7}" stroke="#6f695f" stroke-width="2.4"/></g><circle r="6" fill="#1c1b1a"/></g>`;
const BIKE = `<svg viewBox="0 0 340 214" aria-hidden="true">${wheel(70, 156, 36)}${wheel(278, 156, 36)}
  <path d="M232 66L278 156" stroke="#c9c2b4" stroke-width="9" stroke-linecap="round"/><path d="M206 60h34l8 12" stroke="#2a2826" stroke-width="7" fill="none" stroke-linecap="round" stroke-linejoin="round"/><circle cx="252" cy="84" r="13" fill="#ffe9a8"/><path d="M60 126q8-26 42-26h54q12-20 44-20h30l10 26-30 40H110z" fill="#2a2826"/><path d="M150 100q10-24 46-24h30l-8 26q-30 14-68-2z" fill="#f2efe6"/>
  <path class="zs__sc" d="M88 52q-30-4-52 10 26 0 50 10z" fill="#f4c534"/><path d="M84 118V80q0-30 28-30t30 30v38z" fill="#33547f"/><path d="M118 72q40 16 88-8" stroke="#33547f" stroke-width="16" fill="none" stroke-linecap="round"/><circle cx="114" cy="30" r="27" fill="#f2efe6"/><path d="M114 20h28q2 18-10 22h-18z" fill="#1d2a3d"/>
  <g class="zs__pa"><path d="M172 150v-26q0-22 24-22t24 22v26z" fill="#d9774f"/><circle cx="196" cy="82" r="29" fill="#fffaf0"/></g>
  <path d="M104 126h160q34 4 44 22-10 36-62 36H146q-38 0-42-58z" fill="#d9412c"/><path d="M106 140h196" stroke="#fff4e0" stroke-width="5"/>${wheel(178, 184, 28)}<path d="M142 178q4-34 36-34t36 34" fill="none" stroke="#a52a1a" stroke-width="9"/></svg>`;
const boat = (x, y, s) => `<svg class="zs__b" style="left:${x}%;top:${y}px;width:${s}px" viewBox="0 0 60 56" aria-hidden="true"><path d="M30 4v34H8z" fill="#fffaf0"/><path d="M33 12v26h16z" fill="#f4c534"/><path d="M4 42h52l-8 12H12z" fill="#8c3b2a"/></svg>`;
const board = (p, i) => `<div class="zs__p" style="--i:${i}"><p>${p.name}</p><ul>${p.rows.map(([a, b]) => `<li${b === 'Needs you' || b === 'Selected' ? ' data-on' : ''}><b>${a}</b><span>${b}</span></li>`).join('')}</ul></div>`;

export const html = `<div class="zs"><div class="zs__v" style="--d:0"><div class="zs__sea" aria-hidden="true">${boat(12, 18, 44)}${boat(47, 4, 28)}${boat(88, 26, 52)}</div>${PAGES.map(board).join('')}<div class="zs__road" aria-hidden="true"></div>
    <div class="zs__m">${BIKE}${mark('claude')}<p class="zs__t" aria-live="polite"><span>${PAGES[0].says}</span></p></div></div>
  <p class="zs__e" aria-hidden="true">Sees <b>${PAGES[0].sees}</b></p><div class="zs__s" role="group" aria-label="Ride to a page">${PAGES.map((p, i) => `<button type="button" aria-pressed="${!i}">${p.name}</button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.zs'), view = el.querySelector('.zs__v'), bike = el.querySelector('.zs__m'), says = el.querySelector('.zs__t'), sees = el.querySelector('.zs__e b'), keys = [...el.querySelectorAll('.zs__s button')], boards = [...el.querySelectorAll('.zs__p')], wheels = [...el.querySelectorAll('.zs__r')];
  let at = 0, leg = 0, from = 0, d = 0, since = -RIDE, held = false, shown = -1;
  const gap = () => Math.max(view.clientWidth * 1.05, 900), go = (i, t) => { from = d; leg += ((i - at + PAGES.length) % PAGES.length) || 0; at = i; since = t; press(keys, i); };
  const scene = timeline({ el, frame(t) {
    const k = STILL ? 1 : Math.min(1, (t - since) / RIDE), G = gap(); if (!STILL && k >= 1 && t - since > RIDE + (held ? STAY * 2.4 : STAY)) { held = false; go((at + 1) % PAGES.length, t); }
    const was = d; d = from + (leg - from) * ease(k); const px = d * G, there = k > 0.96;
    boards.forEach((b, i) => { const x = ((i - d) % PAGES.length + PAGES.length + 1) % PAGES.length - 1; b.style.transform = `translateX(${(x * G).toFixed(1)}px)`; b.style.visibility = Math.abs(x) < 1.01 ? 'visible' : 'hidden'; });
    if (was !== d || shown < 0) { view.style.setProperty('--d', px.toFixed(1)); wheels.forEach((w) => w.setAttribute('transform', `rotate(${((px / 36) * 57.3 % 360).toFixed(1)})`)); }
    if (!STILL) { const speed = Math.abs(d - was) * G; bike.style.transform = `translate(${(Math.min(speed, 30) * 1.4).toFixed(1)}px, ${(Math.sin(t * 27) * (0.5 + Math.min(1.6, speed * 0.08))).toFixed(2)}px)`; }
    says.toggleAttribute('data-off', !there); if (there && shown !== at) { shown = at; set(says.firstElementChild, PAGES[at].says); set(sees, PAGES[at].sees); }
  } });
  keys.forEach((key, i) => { key.onclick = () => { held = true; if (i !== at) go(i, scene.t); scene.redraw(); }; });
}
