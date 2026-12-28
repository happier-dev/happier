// The dashboard, taken at its word: the front of a car at dusk, as wide as the screen. Its sockets are empty at first; then the parts
// drop in and wake up. Press one to swap it for another. The red one is a button that does something: press it, and off you go.
import { sign } from '../teams/people.js';
import { STILL, TAU, clamp, ease, hash, isDark, lerp, run, timeline } from '../scene.js';

const TEXT = '#f3ead9', DIM = '#a99f94', HOT = '#ff8a4c', FACE = '#17151a';
const t = (x, y, size, text, fill = TEXT, weight = 500) => `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="middle">${text}</text>`;
const round = (inside) => `<circle cx="100" cy="100" r="98" fill="#4b444c"/><circle cx="100" cy="100" r="92" fill="${FACE}"/>${inside}<path d="M34 62A76 76 0 0 1 128 30" fill="none" stroke="#fff" stroke-opacity=".12" stroke-width="7" stroke-linecap="round"/>`;
const ticks = (n, hot = 0) => Array.from({ length: n }, (_, i) => { const a = lerp(-120, 120, i / (n - 1)); return `<path d="M100 18v${i % 2 ? 9 : 15}" transform="rotate(${a} 100 100)" stroke="${i >= n - hot ? HOT : TEXT}" stroke-width="3.4" stroke-linecap="round"/>`; }).join('');
/** A needle at `v`, 0 to 1. */
const needle = (v) => `<g class="ds__n" style="--v:${v}"><path d="M97 104 99 34h2l2 70z" fill="${HOT}"/></g><circle cx="100" cy="100" r="11" fill="#4b444c"/>`;
/** id → what it is called, what it says, how it looks. */
const PARTS = {
  speed: ['Agents working', '7 agents working', round(`${ticks(11)}${needle(0.52)}${t(100, 146, 34, 7)}${t(100, 168, 20, 'working', DIM)}`)],
  fuel: ['Plan left', 'Claude Max, 62% left', round(`${ticks(9)}${t(57, 138, 18, 'E', HOT)}${t(143, 138, 18, 'F')}${needle(0.62)}${sign('claude', 91, 52, 18, '#e58a63')}${t(100, 148, 27, '62%')}${t(100, 169, 20, 'plan left', DIM)}`)],
  temp: ['build-vps', 'build-vps, CPU at 64%', round(`${ticks(9, 2)}${needle(0.64)}${t(100, 146, 27, '64%')}${t(100, 168, 20, 'build-vps', DIM)}`)],
  need: ['Needs you', '1 session needs you', round(`<g class="ds__a"><circle cx="100" cy="84" r="46" fill="#ffb648" opacity=".18"/><path d="M100 47l39 66H61z" fill="#ffb648" stroke="#ffb648" stroke-width="9" stroke-linejoin="round"/></g><path d="M100 72v20M100 103v.2" stroke="${FACE}" stroke-width="8" stroke-linecap="round"/>${t(100, 158, 22, '1 needs you')}`)],
  ship: ['Release', 'Release v2.14', `<circle cx="100" cy="100" r="98" fill="#4b444c"/><circle cx="100" cy="104" r="84" fill="#7d1f1a"/><g class="ds__r"><circle cx="100" cy="96" r="84" fill="#e2473a"/><path d="M34 62A76 76 0 0 1 128 26" fill="none" stroke="#fff" stroke-opacity=".34" stroke-width="8" stroke-linecap="round"/><g class="ds__r1">${t(100, 97, 29, 'Release', '#fff')}${t(100, 124, 21, 'v2.14', '#ffd3cd')}</g><g class="ds__r2">${t(100, 104, 27, 'Shipping', '#fff')}</g><g class="ds__r3">${t(100, 104, 29, 'Live', '#fff')}</g></g>`],
  clock: ['Next run', 'Next run at 06:00', round(`${Array.from({ length: 12 }, (_, i) => `<path d="M100 18v${i % 3 ? 8 : 15}" transform="rotate(${i * 30} 100 100)" stroke="${TEXT}" stroke-width="3.4" stroke-linecap="round"/>`).join('')}${t(100, 160, 20, 'next run', DIM)}<path d="M100 100v36" stroke="${TEXT}" stroke-width="7" stroke-linecap="round"/><path d="M100 100V34" stroke="${TEXT}" stroke-width="4.5" stroke-linecap="round"/><g class="ds__s"><path d="M100 112V30" stroke="${HOT}" stroke-width="2.5" stroke-linecap="round"/></g><circle cx="100" cy="100" r="6" fill="${HOT}"/>`)],
  note: ['Note', 'Note: no deploys on Fridays', `<g transform="rotate(-4 100 100)"><path d="M18 18h164v132l-32 32H18z" fill="#ffd84f"/><path d="M182 150h-32v32z" fill="#dcae22"/><path d="M66 8h68v24H66z" fill="#fff" opacity=".45"/>${t(100, 82, 25, 'No deploys', '#3a2c07')}${t(100, 114, 25, 'on Fridays', '#3a2c07')}</g>`],
  odo: ['Merged this week', '14 pull requests merged this week', round(`${t(100, 58, 20, 'merged', DIM)}${[0, 1, 4].map((n, i) => `<rect x="${34 + i * 46}" y="74" width="40" height="56" rx="6" fill="#f3ead9"/><path d="M${34 + i * 46} 102h40" stroke="#b7ad9d" stroke-width="1.5"/>${t(54 + i * 46, 115, 37, n, '#1b181c')}`).join('')}${t(100, 156, 20, 'this week', DIM)}`)],
  scope: ['Checkout p95', 'Checkout p95, 412 ms', round(`<clipPath id="ds-c"><circle cx="100" cy="100" r="86"/></clipPath><g clip-path="url(#ds-c)"><path d="M0 60h200M0 100h200M50 0v200M100 0v200M150 0v200" stroke="#2f5b4a" stroke-width="1"/><path class="ds__w" d="M-200 98q12-30 24 0t24 0q10 0 14-34t14 34 24 0 24 0q10 0 14-42t14 42 24 0 24 0q12-30 24 0t24 0q10 0 14-34t14 34 24 0 24 0q10 0 14-42t14 42 24 0 24 0" fill="none" stroke="#6fe0a4" stroke-width="4" stroke-linecap="round"/></g>${t(100, 146, 26, '412 ms')}${t(100, 167, 20, 'checkout', DIM)}`)],
  checks: ['Checks on main', 'Checks on main: all green', round(`${['Types', 'Unit', 'E2E'].map((n, i) => `<g class="ds__c" style="--i:${i}"><circle cx="${48 + i * 52}" cy="86" r="17" fill="#54d08a"/><path d="M${40 + i * 52} 86l6 6 10-11" fill="none" stroke="#0f2a1b" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></g>${t(48 + i * 52, 124, 18, n)}`).join('')}${t(100, 154, 20, 'main', DIM)}`)],
};
const SEATS = ['note', 'need', 'fuel', 'speed', 'temp', 'ship', 'clock'], SPARE = ['odo', 'scope', 'checks'];
const art = (id) => `<i class="ds__p" data-g="${id}"><svg viewBox="0 0 200 200" aria-hidden="true">${PARTS[id][2]}</svg></i>`, label = (id) => (id === 'ship' ? 'Release v2.14' : `${PARTS[id][1]}. Swap it`);
const HAND = (x, flip) => `<g transform="translate(${x} 92)${flip ? ' scale(-1 1)' : ''}"><path d="M-54 210c-24-60-26-110-4-156l48 14c-12 40-10 86 6 128z" fill="#e8a13a"/><path d="M-62 60l56 18 7-22-54-20z" fill="#c9842a"/><path d="M-52 38c-6-24 6-46 30-46 8-10 26-8 30 4 14 2 18 18 8 26 4 12-6 20-16 18L2 60z" fill="#e0a87e"/><path d="M-20-6c12 0 22 6 28 14M-28 8c14-2 26 4 32 14M-30 24c12-2 20 2 26 10" fill="none" stroke="#b97a50" stroke-width="3" stroke-linecap="round"/></g>`;
const die = (id, x, r) => `<g transform="translate(${x} 74) rotate(${r})"><rect x="-19" y="-19" width="38" height="38" rx="9" fill="#f6efe2"/>${sign(id, -12, -12, 24, id === 'claude' ? '#c8592c' : '#1b181c')}</g>`;

export const html = `<div class="ds"><canvas aria-hidden="true"></canvas>
  <svg class="ds__m" viewBox="0 0 300 120" aria-hidden="true"><path d="M150 0v16" stroke="#17141a" stroke-width="12"/><rect x="66" y="12" width="168" height="38" rx="17" fill="#17141a"/><rect x="73" y="18" width="154" height="26" rx="12" fill="#8c7a9a"/><g class="ds__d"><path d="M150 48q-8 6-13 12M150 48q10 6 17 14" stroke="#17141a" stroke-width="2.4" fill="none"/>${die('claude', 131, -8)}${die('codex', 173, 9)}</g></svg>
  <div class="ds__b"><ul aria-label="Parts of the dashboard">${SEATS.map((id) => `<li><button type="button" aria-label="${label(id)}">${art(id)}</button></li>`).join('')}</ul>
    <svg class="ds__w0" viewBox="0 0 900 330" aria-hidden="true"><path d="M60 330C60 120 230 34 450 34s390 86 390 296" fill="none" stroke="#0e0c10" stroke-width="40"/><path d="M52 330C52 114 226 26 450 26s398 88 398 304" fill="none" stroke="#3d363f" stroke-width="6"/>${HAND(152)}${HAND(748, true)}</svg></div></div>
  <p class="ds__t">Press a gauge to swap it. Press the red one to ship.</p>`;

export function mount(host) {
  const el = host.querySelector('.ds'), canvas = el.querySelector('canvas'), seats = [...el.querySelectorAll('li')], spare = [...SPARE], now = [...SEATS]; let held = 0, turn = 0, fast = 0, far = 0, W = 0, H = 0, hills = [];
  const seat = (i, id, late = 0) => {
    const b = seats[i].querySelector('button'), old = b.querySelector('.ds__p:not(.is-out)'); now[i] = id; b.setAttribute('aria-label', label(id));
    if (old) { old.classList.add('is-out'); setTimeout(() => old.remove(), STILL ? 0 : 420); }
    b.insertAdjacentHTML('beforeend', art(id)); const p = b.lastElementChild; p.style.animationDelay = `${late}s`; if (!STILL) p.classList.add('is-in');
  };
  const swap = (i) => { const next = spare.shift(); spare.push(now[i]); seat(i, next, 0.12); };
  const ship = (i) => { const p = seats[i].querySelector('.ds__p:not(.is-out)'); if (p.dataset.s) return; p.dataset.s = 'go'; fast = 1; setTimeout(() => { p.dataset.s = 'live'; }, STILL ? 0 : 1700); setTimeout(() => { delete p.dataset.s; }, 4600); };
  seats.forEach((li, i) => { li.querySelector('button').onclick = () => { held = 12; if (now[i] === 'ship') ship(i); else swap(i); }; });
  if (!STILL) seats.forEach((li) => { li.querySelector('.ds__p').remove(); });
  let filled = STILL, last = 0; const order = [3, 2, 4, 1, 5, 0, 6];
  timeline({ el, frame(s, dt) {
    if (STILL) return; if (!filled && s > 0.4) { filled = true; order.forEach((i, k) => seat(i, SEATS[i], k * 0.24)); last = s + 3; }
    held = Math.max(0, held - dt); if (filled && !held && s - last > 4.2) { last = s; const i = [2, 4, 1, 5][turn++ % 4]; if (now[i] === 'ship') ship(i); else swap(i); }
    fast = Math.max(0, fast - dt / 3.4); el.style.setProperty('--fast', ease(fast * 1.6).toFixed(3));
  } });
  // The road ahead: it runs faster while something ships.
  return run({ el, canvas, still: 3, threshold: 0.1,
    layout(w, h) { W = w; H = h; hills = [[0.30, 26, 0.006], [0.36, 18, 0.012]]; },
    frame(c, s, dt) {
      far += dt * (1 + ease(fast * 1.6) * 5); const dark = isDark(), y0 = H * 0.27, x0 = W / 2, sky = c.createLinearGradient(0, 0, 0, y0);
      (dark ? ['#2b2350', '#8a4568', '#e58052'] : ['#6a63b8', '#e58b8b', '#ffd08a']).forEach((v, i) => sky.addColorStop(i / 2, v)); c.fillStyle = sky; c.fillRect(0, 0, W, H);
      c.fillStyle = dark ? '#ffcf8a' : '#fff1c4'; c.beginPath(); c.arc(x0 + Math.min(W * 0.2, 290), y0 - 10, 36, 0, TAU); c.fill();
      hills.forEach(([lift, high, slow], k) => { c.fillStyle = (dark ? ['#5b355f', '#3f2a50'] : ['#a9668f', '#7b4f86'])[k]; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 20; x += 20) c.lineTo(x, y0 - high * (0.8 + Math.sin(x * slow + k * 2 + 1) * 0.6 + Math.sin(x * slow * 2.3) * 0.3)); c.lineTo(W, H); c.fill(); });
      c.fillStyle = dark ? '#33284a' : '#54406f'; c.fillRect(0, y0, W, H - y0);
      // The road and what stands beside it, in perspective: z runs from 0 (far) to 1 (here).
      const bottom = H - y0, road = (z, side) => [x0 + side * lerp(5, W * 0.42, z), y0 + bottom * z]; c.fillStyle = dark ? '#221c30' : '#3b3150'; c.beginPath(); c.moveTo(...road(0, -1)); c.lineTo(...road(0, 1)); c.lineTo(...road(1, 1)); c.lineTo(...road(1, -1)); c.fill();
      c.fillStyle = '#ffe3b0'; for (let i = 0; i < 9; i++) { const z = ((i + far * 1.5) % 9) / 9, a = z ** 2.6, b = (z + 0.05) ** 2.6; c.globalAlpha = clamp(z * 3); c.beginPath(); c.moveTo(x0 - 1 - a * 9, y0 + bottom * a); c.lineTo(x0 + 1 + a * 9, y0 + bottom * a); c.lineTo(x0 + 1 + b * 9, y0 + bottom * b); c.lineTo(x0 - 1 - b * 9, y0 + bottom * b); c.fill(); }
      for (let i = 0; i < 12; i++) { const z = ((i + far * 1.5) % 12) / 12, a = z ** 2.6; if (z < 0.04) continue; for (const side of [-1, 1]) { const x = x0 + side * lerp(16, W * 0.62, a), y = y0 + bottom * a, h = lerp(3, 330, a), id = Math.floor(hash(i, side + 2) * 3); c.globalAlpha = clamp(z * 3); c.fillStyle = dark ? '#1d1830' : '#37294f'; c.fillRect(x - h * 0.02, y - h * 0.5, h * 0.04, h * 0.5); c.beginPath(); if (id) { c.moveTo(x, y - h * (0.8 + id * 0.15)); c.lineTo(x + h * 0.2, y - h * 0.2); c.lineTo(x - h * 0.2, y - h * 0.2); } else c.arc(x, y - h * 0.6, h * 0.24, 0, TAU); c.fill(); } }
      c.globalAlpha = 1;
    } });
}
