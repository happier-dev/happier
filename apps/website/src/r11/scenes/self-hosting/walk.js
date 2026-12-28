// Your Home walks to the computer you choose: the little box under the stairs, your laptop, or a server in a rack. There it sits down,
// and its windows light up. The line below is the command that did it.
import { STILL, clamp, ease, press, timeline, typed } from '../scene.js';
import { home, pose } from './parts.js';

/** Where it sits, in px from the middle of the floor: `x` across, `y` up. */
const PLACES = [
  { x: -590, y: 38, name: 'The box under the stairs', run: 'happier home relocate --target me@cupboard' },
  { x: 0, y: 128, name: 'Your laptop', run: 'happier home create' },
  { x: 470, y: 118, name: 'A server in a rack', run: 'happier home relocate --target me@my-vps' },
];
const FLOOR = 380, START = 1, STEP = 120;
const steps = Array.from({ length: 10 }, () => 'h-38v-26').join('');
const rack = (x, h, w = 104) => `<g transform="translate(${x} ${FLOOR - h})"><rect width="${w}" height="${h}" rx="5" fill="#2b2f3a"/><rect x="6" y="6" width="${w - 12}" height="${h - 12}" rx="3" fill="#171a22"/>${Array.from({ length: Math.floor((h - 14) / 22) }, (_, i) => `<path d="M10 ${11 + i * 22}h${w - 20}v17H10z" fill="#232733"/><path d="M${w - 46} ${19.5 + i * 22}h26" stroke="#3b4151" stroke-width="3" stroke-dasharray="3 3"/><circle class="sh-led" style="--i:${(x + i * 7) % 11}" cx="20" cy="${19.5 + i * 22}" r="2.8" fill="#5fd39a"/><circle class="sh-led" style="--i:${(x + i * 5) % 7}" cx="30" cy="${19.5 + i * 22}" r="2.8" fill="${i % 4 ? '#5fd39a' : '#f4b860'}"/>`).join('')}</g>`;
const SET = `<svg class="sh-walk__set" viewBox="-1200 0 2400 430" aria-hidden="true">
  <path d="M-244 ${FLOOR}${steps}H-1200V${FLOOR}z" fill="var(--wood)"/><path d="M-298 ${FLOOR}L-630 ${FLOOR - 227}H-1200V${FLOOR}z" fill="var(--cup)"/>
  <path d="M-244 ${FLOOR}${steps}H-1200" fill="none" stroke="var(--wood-2)" stroke-width="7"/>
  <path d="M-262 ${FLOOR - 26}V${FLOOR - 118}L-628 ${FLOOR - 260 - 78}H-1200" fill="none" stroke="var(--wood-2)" stroke-width="9" stroke-linejoin="round" stroke-linecap="round"/>${Array.from({ length: 9 }, (_, i) => `<path d="M${-307 - i * 38} ${FLOOR - 54 - i * 26}v-88" stroke="var(--wood-2)" stroke-width="4"/>`).join('')}
  <path d="M-690 ${FLOOR - 227}v34" stroke="#1b1512" stroke-width="3"/><circle cx="-690" cy="${FLOOR - 185}" r="9" fill="#ffd98a"/><circle cx="-690" cy="${FLOOR - 185}" r="70" fill="#ffd98a" opacity=".1"/>
  <rect x="-640" y="${FLOOR - 36}" width="100" height="36" rx="6" fill="#30343f"/><path d="M-628 ${FLOOR - 22}h40M-628 ${FLOOR - 14}h40" stroke="#4a5060" stroke-width="3"/><circle class="sh-led" cx="-556" cy="${FLOOR - 18}" r="4" fill="#5fd39a"/><path d="M-640 ${FLOOR - 12}c-34 0-20-46-60-46" fill="none" stroke="#1b1512" stroke-width="4"/>
  <g transform="translate(-452 ${FLOOR})"><path d="M0-8c-4-34 6-52 40-52s36 22 34 52z" fill="#c8503f"/><circle cx="16" cy="-9" r="9" fill="#1f1b1c"/><circle cx="62" cy="-9" r="9" fill="#1f1b1c"/><path d="M8-46C-14-70-30-70-34-34l-4 26" fill="none" stroke="#1f1b1c" stroke-width="7" stroke-linecap="round"/><path d="M-52-4h30" stroke="#1f1b1c" stroke-width="9" stroke-linecap="round"/><circle cx="44" cy="-34" r="4" fill="#fff"/><circle cx="58" cy="-34" r="4" fill="#fff"/></g>
  <g transform="translate(-722 ${FLOOR})" fill="#e3b341"><path d="M0-62h24v40l16 10v12H0zM-46-62h24v40l16 10v12h-40z"/><path d="M0-62h24v9H0zM-46-62h24v9h-24z" fill="#b98a24"/></g>
  <g transform="translate(-900 ${FLOOR - 190})"><path d="M-60 0H80" stroke="var(--wood-2)" stroke-width="8" stroke-linecap="round"/><path d="M-30 6c-22 10-26 60-24 120h52c2-60-4-110-28-120z" fill="#4f7fae"/><path d="M42 6c-20 10-24 50-24 90h48c2-46-4-80-24-90z" fill="#c9764f"/></g>
  <g transform="translate(0 ${FLOOR})"><path d="M-190-120h380v13h-380z" fill="var(--desk)"/><path d="M-168-107v107M168-107v107" stroke="var(--desk)" stroke-width="12"/><rect x="-122" y="-276" width="244" height="150" rx="10" fill="#3b3f4b"/><rect x="-114" y="-268" width="228" height="134" rx="5" fill="#16171d"/><path d="M-60-268v134" stroke="#2a2c36" stroke-width="2"/><path d="M-102-250h28M-102-236h20M-102-222h30M-102-208h16" stroke="#575b69" stroke-width="4" stroke-linecap="round"/><path d="M44-250h54" stroke="#6d7bf2" stroke-width="9" stroke-linecap="round"/><path d="M-46-230h70M-46-218h40M66-190h32M66-178h20" stroke="#8a8d99" stroke-width="4" stroke-linecap="round"/><path d="M-140-126h280l8 7h-296z" fill="#c9ccd4"/>
    <path d="M150-120v-26h22v26z" fill="#e07a6a"/><path d="M172-141c12-1 12 14 0 13" fill="none" stroke="#e07a6a" stroke-width="4"/><path d="M-176-120l4-24h20l4 24z" fill="#c9764f"/><path d="M-162-144c-2-24-16-30-22-32 0 16 8 28 22 32zM-162-144c0-30 10-40 20-44 2 18-4 36-20 44z" fill="#5fa06a"/></g>
  ${rack(418, 116)}${Array.from({ length: 9 }, (_, i) => rack(560 + i * 112, 292)).join('')}
  <path d="M-1200 ${FLOOR}h2400v50h-2400z" fill="var(--floor)"/><path d="M-1200 ${FLOOR}h2400v4h-2400z" fill="#fff" opacity=".07"/></svg>`;

export const html = `<div class="sh sh-walk" data-at="${START}"><div class="sh-walk__s"><div class="sh-walk__w">${SET}<div class="sh-walk__h" style="transform:translate(${PLACES[START].x}px, ${-PLACES[START].y}px)">${home()}</div></div></div>
  <div class="sh-walk__k" role="group" aria-label="Where your Home lives">${PLACES.map((p, i) => `<button type="button" aria-pressed="${i === START}" style="--x:${p.x}">${p.name}</button>`).join('')}</div>
  <p class="sh-cmd"><span aria-hidden="true">$ </span><span class="ed-reserve"><code>${PLACES[START].run}</code>${PLACES.map((p) => `<span class="ed-ghost" aria-hidden="true">${p.run}</span>`).join('')}</span></p></div>`;

export function mount(host) {
  const el = host.querySelector('.sh-walk'), world = el.querySelector('.sh-walk__w'), node = el.querySelector('.sh-walk__h'), buttons = [...el.querySelectorAll('.sh-walk__k button')], code = el.querySelector('code');
  let from = PLACES[START], to = START, since = STILL ? -99 : -0.4, now = 0, held = false, face = 1, view = 0, tour = 0, x = from.x, y = from.y, moved = false;
  const go = (i, t = now) => { if (i === to) return; from = { x, y }; to = i; since = t; moved = true; press(buttons, i); };
  const scene = timeline({ el, frame(t, dt) {
    now = t; if (!held && !STILL && t - since > (tour ? 3.8 : 1.1)) { go([2, 0, 1][tour % 3], t); tour += 1; }
    const a = from, b = PLACES[to], dir = Math.sign(b.x - a.x) || 1, x0 = a.x + dir * STEP * clamp(a.y / 60), x1 = b.x - dir * STEP, len = Math.abs(x1 - x0) / 560, u = STILL || !moved ? 99 : t - since; let walking = 0, sit = 0;
    if (u < 0.3) { sit = a.y > 20 ? 1 - u / 0.3 : 0; x = a.x; y = a.y; }
    else if (u < 0.65) { const k = (u - 0.3) / 0.35; x = a.x + (x0 - a.x) * k; y = a.y * (1 - k * k) + Math.sin(k * Math.PI) * 34; }
    else if (u < 0.65 + len) { x = x0 + (x1 - x0) * ((u - 0.65) / len); y = 0; walking = 1; }
    else if (u < 1.05 + len) { const k = (u - 0.65 - len) / 0.4; x = x1 + (b.x - x1) * k; y = b.y * (1 - (1 - k) ** 2) + Math.sin(k * Math.PI) * 40; }
    else { x = b.x; y = b.y; sit = ease((u - 1.1 - len) / 0.3); }
    if (u < 1.05 + len) face = dir;
    pose(node, t, walking, sit, 40); node.style.transform = `translate(${x.toFixed(1)}px, ${(-y).toFixed(1)}px) scaleX(${face})`; el.toggleAttribute('data-home', sit > 0.6);
    if (el.dataset.at !== String(to)) el.dataset.at = to;
    typed(code, b.run, STILL ? 1 : moved ? clamp((u - 0.1) / 0.8) : 1);
    // On a phone the room slides along, so the Home stays in sight.
    const want = innerWidth < 820 ? -x : 0; view = STILL || !dt ? want : view + (want - view) * Math.min(1, dt * 7); world.style.setProperty('--view', `${view.toFixed(1)}px`);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });
}
