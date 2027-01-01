// The key board behind the desk of an old hotel, with two hundred hooks. A key goes out when an agent leaves with its branch, and it hangs here again when that branch is
// in. You look up once, and the three empty hooks tell you who is still out. (A worktree, a branch and a pull request each; its session sees it through its checks.)
import { STILL, clamp, hash, press, timeline } from '../scene.js';
import { T, at, bot, keys, line, on, put, quote, say, stage } from './parts.js';

const COLS = 25, ROWS = 8, DX = 45, DY = 38, X0 = -((COLS - 1) / 2) * DX, Y0 = 76, room = (i) => (Math.floor(i / COLS) + 1) * 100 + (i % COLS) + 1;
/** Who is still out, and why. */
const OUT = [
  [58, 'Room 309 waits for you', '<b>309 is ready.</b> Its checks are green. Whether it goes in is up to you.'],
  [87, 'Room 413', '<b>413 came back red.</b> Two tests failed, and the session that wrote it is on it.'],
  [141, 'Room 617', '<b>617 is still at work.</b> Nobody waits for it.'],
];
const SAYS = ['<b>197 of 200 are in.</b> Three hooks are empty.', ...OUT.map((o) => o[2])], LATE = OUT.map((o) => o[0]);
const place = (i) => [X0 + (i % COLS) * DX, Y0 + Math.floor(i / COLS) * DY];
const KEY = '<path d="M0 2v7" stroke="#8a6a2c" stroke-width="2"/><circle cy="12" r="5" fill="none" stroke="var(--brass)" stroke-width="3.200"/><path d="M0 17v13M0 25h5M0 29h4" fill="none" stroke="var(--brass)" stroke-width="3.200"/>';
const BACK = `<path d="M-1300-80h2600v760h-2600z" fill="var(--wall)"/>${Array.from({ length: 35 }, (_, i) => `<path d="M${-1290 + i * 76}-80v560" stroke="var(--stripe)" stroke-width="22"/>`).join('')}
  ${[-860, 860].map((x) => `<g transform="translate(${x} 120)"><rect x="-86" y="-64" width="172" height="136" rx="6" fill="var(--wood-2)"/><rect x="-74" y="-52" width="148" height="112" fill="var(--mat)"/>${x < 0 ? '<path d="M-74 44l44-44 30 26 34-48 40 66v16H-74z" fill="#7fa98c"/><circle cx="-40" cy="-26" r="11" fill="#f2b64a"/>' : '<path d="M-74 20q36-22 74 0t74 0v40H-74z" fill="#5f8fb8"/><path d="M-22 14h50l-9 15h-32zM2 12v-44l26 38z" fill="#fff"/>'}</g><g transform="translate(${x + (x < 0 ? 190 : -190)} 210)"><path d="M0 0v34" stroke="var(--brass)" stroke-width="6"/><path d="M-26 0h52l-12-40h-28z" fill="#ffe3a0"/><circle cy="-6" r="66" fill="#ffe3a0" opacity=".12"/></g>`).join('')}
  <rect x="${X0 - 46}" y="26" width="${(COLS - 1) * DX + 92}" height="${ROWS * DY + 74}" rx="12" fill="var(--wood)"/><rect x="${X0 - 34}" y="60" width="${(COLS - 1) * DX + 68}" height="${ROWS * DY + 28}" rx="6" fill="var(--felt)"/>${T(0, 49, 'Branches', { size: 19, fill: 'var(--sign)', weight: 600 })}
  <g font-size="9.500" font-family="Inter, sans-serif" font-weight="600" text-anchor="middle" fill="var(--num)">${Array.from({ length: COLS * ROWS }, (_, i) => { const [x, y] = place(i); return `<circle cx="${x}" cy="${y}" r="2.800" fill="var(--brass)"/><text x="${x + 12}" y="${y + 3}">${room(i)}</text>`; }).join('')}</g>
  ${LATE.map((i) => { const [x, y] = place(i); return `<rect class="kb-gap" data-n="${i}" x="${x - 17}" y="${y - 9}" width="43" height="43" rx="9"/>`; }).join('')}<g class="kb-keys">${Array.from({ length: COLS * ROWS }, (_, i) => { const [x, y] = place(i); return `<g transform="translate(${x} ${y})"><g class="kb-k" data-i="${i}"${LATE.includes(i) ? ' style="opacity:0"' : ''}>${KEY}</g></g>`; }).join('')}</g>`;
const FRONT = `<path d="M-1300 510h2600v160h-2600z" fill="var(--wood)"/><path d="M-1300 498h2600v15h-2600z" fill="var(--wood-3)"/>${Array.from({ length: 14 }, (_, i) => `<path d="M${-1276 + i * 188} 532h160v80h-160z" fill="none" stroke="var(--wood-2)" stroke-width="4"/>`).join('')}<g transform="translate(-196 498)"><path d="M-30 0a30 27 0 0 1 60 0z" fill="var(--brass)"/><path d="M-38 0h76v6h-76z" fill="#3a2a1c"/><circle cy="-29" r="5" fill="#3a2a1c"/></g><g transform="translate(214 498)"><path d="M-62 0l8-20H46l12 20z" fill="#fff"/><path d="M-2-20v20M-44-13h30M-44-6h32M14-13h28M14-6h32" stroke="#b9bfcd" stroke-width="2.500"/></g>`;
const CAP = '<path d="M27 14q23-15 46 0l2 7H25z" fill="#8f2f3f"/><path d="M25 19h50v6H25z" fill="#5e1c28"/><circle cx="50" cy="16" r="3.500" fill="#ffd45a"/><path d="M42 70l8 6 8-6v12l-8-6-8 6z" fill="#8f2f3f"/>';

export const html = `<div class="kb">${stage(600, BACK, `${put('kb__p', 0, 540, 122, bot('claude', CAP))}
    ${quote('kb__q', 44, 400, 'Three are still out.')}
    ${LATE.map((i, k) => { const [x, y] = place(i); return `<button type="button" class="kb__b" style="left:${x - 18}px;bottom:calc(var(--h) * 1px - ${y + 35}px)" aria-label="${OUT[k][1]}"></button>`; }).join('')}`, FRONT)}
  ${keys('Who you want to know about', ['All of them', 'Ready', 'Came back red', 'Still at work'])}${line(SAYS[0], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.kb'), all = (s) => [...el.querySelectorAll(s)], ring = all('.kb-k'), gaps = all('.kb-gap'), hooks = all('.kb__b'), clerk = el.querySelector('.kb__p'), quoteOf = el.querySelector('.kb__q'), buttons = all('.pa-k button'), text = el.querySelector('.pa-say > span');
  let at1 = 0, since = STILL ? 9 : 0, mine = false; const was = ring.map(() => -1);
  const show = () => { press(buttons, at1); say(text, SAYS[at1]); gaps.forEach((g, i) => on(g, 'data-on', at1 ? i === at1 - 1 : since > 3.6)); };
  const go = (n, by) => { at1 = n; mine ||= by; if (by || STILL) since = Math.max(since, 9); show(); if (STILL) frame(0, 0); };
  buttons.forEach((b, i) => { b.onclick = () => go(i, true); }); hooks.forEach((b, i) => { b.onclick = () => go(i + 1, true); });
  function frame(t, dt) {
    since += dt;
    // They come in from the left in a shower, most of them soon, the last ones one by one.
    ring.forEach((k, i) => { const late = LATE.includes(i), v = late ? 0 : STILL ? 1 : clamp((since - 0.15 - (hash(i, 6) ** 2) * 2.7) * 2.6), key = Math.round(v * 40) + (v === 1 && since < 4 ? Math.round(Math.sin(t * 9 + i) * 3) * 0.01 : 0); if (was[i] === key) return; was[i] = key; const e = 1 - (1 - v) ** 3; k.style.opacity = v > 0 ? 1 : 0; k.style.transform = `translate(${((e - 1) * (700 + hash(i, 2) * 500)).toFixed(0)}px, ${(Math.sin(e * Math.PI) * -46 + (1 - e) * 210).toFixed(0)}px) rotate(${((1 - e) * -400).toFixed(0)}deg)`; });
    at(clerk, `rotate(${(Math.sin(t * 1.5) * 1.6).toFixed(1)}deg)`); on(quoteOf, 'data-on', at1 === 0 && since > 3.6);
    if (!STILL && !mine && since > 3.6) { const step = Math.floor((since - 3.6) / 2.8); if (step > 3) { since = 0; go(0); } else if (step !== at1) go(step); else show(); }
  }
  show(); frame(0, 0); timeline({ el, frame });
}
