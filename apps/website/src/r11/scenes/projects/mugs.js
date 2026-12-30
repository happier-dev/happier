// A desk full of mugs: a fresh one for every task, and nobody brings them back. Then a tray comes along. What is empty hops on, what is merged; the
// mug that is still full jumps over the tray and stays, and says why. In one of them something is growing.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { badge, says, stage, wide } from './parts.js';

const TOP = 352, COLOURS = ['#e06a4f', '#f2c14e', '#4f9d8c', '#5a7fc7', '#efe6d6', '#a86bb0', '#7fb069', '#d98aa0'];
const PRINT = {
  heart: '<path d="M37 62c-16-10-18-26-7-26 5 0 7 5 7 5s2-5 7-5c11 0 9 16-7 26z" fill="#fff" opacity=".9"/>', stripes: '<path d="M4 38h66M4 50h66M4 62h66" stroke="#fff" stroke-width="5" opacity=".65"/>', dots: '<g fill="#fff" opacity=".75"><circle cx="20" cy="40" r="5"/><circle cx="37" cy="56" r="5"/><circle cx="54" cy="40" r="5"/><circle cx="20" cy="70" r="5"/><circle cx="54" cy="70" r="5"/></g>', one: '<text x="37" y="66" text-anchor="middle" font-size="30" font-weight="700" fill="#fff" opacity=".9">#1</text>', none: '', cat: '<path d="M22 66V36l9 8h12l9-8v30q-15 8-30 0z" fill="#2a2430"/><circle cx="31" cy="54" r="2.4" fill="#ffd98a"/><circle cx="43" cy="54" r="2.4" fill="#ffd98a"/>',
};
/** From left to right. `stays` is why; everything else is merged, or, for the one with the plant, empty and forgotten. */
const MUGS = [
  { x: -900, print: 'dots' }, { x: -772, print: 'heart' }, { x: -640, print: 'one' }, { x: -520, print: 'stripes' }, { x: -398, print: 'cat' }, { x: -286, print: 'none' },
  { x: -168, full: true, print: 'heart', stays: '3 changes aren’t committed yet.' }, { x: -34, print: 'none', grows: true }, { x: 92, full: true, by: 'codex', stays: 'Codex is still at it.' }, { x: 214, print: 'stripes' }, { x: 336, print: 'one' }, { x: 462, full: true, print: 'dots', stays: 'Not merged yet.' }, { x: 590, print: 'heart' }, { x: 716, print: 'cat' }, { x: 844, print: 'dots' },
];
const mug = (m, i) => { const c = COLOURS[(i * 3) % 8]; return `<div class="mg__m" style="transform:translateX(${m.x}px)"${m.stays ? ' data-stays' : ''}><svg viewBox="0 0 100 92" aria-hidden="true">${m.full ? '<path class="mg-steam" d="M26-6q8-10 0-18t4-18M46-6q8-10 0-18t4-18" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".6"/>' : ''}${m.grows ? '<path d="M37 12q-3-26 1-52M37-10q-16-2-22-18M38-22q14-4 18-20" fill="none" stroke="#4f8c49" stroke-width="4" stroke-linecap="round"/><path d="M15-28c-14-2-16-18-6-22 8 4 12 12 6 22zM56-42c-4-14 8-22 18-16 0 10-8 18-18 16zM38-40c-10-8-6-22 4-24 8 8 6 20-4 24z" fill="#6cc06a"/>' : ''}
    <path d="M70 32c26-6 28 34-2 32" fill="none" stroke="${c}" stroke-width="10"/><path d="M4 14v62q0 14 14 14h38q14 0 14-14V14z" fill="${c}"/><path d="M4 14v62q0 14 14 14h6V14z" fill="#000" opacity=".1"/><ellipse cx="37" cy="14" rx="33" ry="9" fill="${c}"/><ellipse cx="37" cy="14" rx="28" ry="6.500" fill="${m.full ? '#4a2a18' : m.grows ? '#4a3526' : '#f7f1e6'}"/>${m.full || m.grows ? '' : '<path d="M11 15q26 9 52 0" fill="none" stroke="#a9805a" stroke-width="2.500"/>'}${m.by ? `<circle cx="37" cy="54" r="19" fill="#fffaf0"/>${badge(m.by, 26, 43, 22, '#241a16')}` : PRINT[m.print]}</svg></div>`.replace('6.500', '6.5').replace('2.500', '2.5'); };
const RINGS = MUGS.map((m) => `<ellipse class="mg-ring" cx="${m.x}" cy="${TOP + 4}" rx="35" ry="7" fill="none" stroke="#5e3a20" stroke-width="3" opacity=".4"/>`).join('');
const CODE = [[0, 60, 1], [16, 110, 0], [16, 84, 2], [32, 120, 0], [32, 66, 1], [16, 40, 0], [0, 24, 0], [0, 96, 2], [16, 72, 0]].map(([x, w, c], i) => `<rect x="${-196 + x * 1.4}" y="${70 + i * 15}" width="${w * 1.5}" height="6" rx="3" fill="${['#8f98b8', '#e58a63', '#7fc9a4'][c]}" opacity=".8"/>`).join('');
const ROOM = `<rect x="-1300" width="2600" height="330" fill="var(--wall)"/><g><rect x="-34" y="226" width="68" height="100" fill="#3a3f50"/><rect x="-96" y="316" width="192" height="14" rx="6" fill="#4a5066"/><rect x="-236" y="36" width="472" height="206" rx="14" fill="#2a2e3c"/><rect x="-222" y="50" width="444" height="178" rx="6" fill="#171a24"/>${CODE}<rect x="60" y="66" width="146" height="146" rx="8" fill="#222635"/><g fill="#5c6480"><rect x="76" y="84" width="96" height="6" rx="3"/><rect x="76" y="102" width="114" height="6" rx="3"/><rect x="76" y="120" width="70" height="6" rx="3"/><rect x="76" y="186" width="114" height="12" rx="6"/></g></g>
  <g transform="translate(-640 0)"><path d="M0 326l-26-130 88-84" fill="none" stroke="#d9a94a" stroke-width="9" stroke-linejoin="round"/><ellipse cy="328" rx="54" ry="9" fill="#d9a94a"/><path d="M44 78l70 58-20 28q-44-6-66-58z" fill="#e06a4f"/><path d="M90 166l30-30 70 194H-20z" fill="#fff" opacity=".22"/></g>
  <g transform="translate(640 0)"><rect x="-90" y="292" width="190" height="36" rx="4" fill="#4f7fae"/><rect x="-74" y="260" width="168" height="32" rx="4" fill="#c9764f"/><rect x="-84" y="232" width="152" height="28" rx="4" fill="#e6d6b4"/><path d="M-60 304h60M-50 272h44" stroke="#fff" stroke-width="5" opacity=".6"/></g>
  <rect x="-1300" y="322" width="2600" height="112" fill="var(--desk)"/><rect x="-1300" y="434" width="2600" height="26" fill="var(--edge)"/><path d="M-1300 348h900M-200 366h1100M-900 412h1500M300 340h1000" stroke="var(--edge)" stroke-width="3" opacity=".35"/>`;

const FULL = '<b>A fresh one for every task.</b> And nobody brings them back.', DONE = '<b>12 go, 3 stay.</b> They go to the Trash first, so you can take one back out.', PRESS = ['Clear the desk', 'Three weeks later'];
export const html = `<div class="mg" data-clear>${stage('mg__s', `${wide('', 460, `${ROOM}${RINGS}`)}${MUGS.map(mug).join('')}<div class="mg__tray" aria-hidden="true"><i></i></div>
  ${MUGS.map((m) => (m.stays ? says(m.stays, m.x + 6, 214, { cls: `mg__why${m.by ? ' mg__why--by' : m.x < 0 ? ' mg__why--1' : ''}` }) : m.grows ? says('Nobody has been here for 6 weeks.', m.x + 40, 186, { cls: 'mg__old' }) : '')).join('')}`)}
  <div class="pj-f"><button type="button" class="pj-go">${PRESS[1]}</button><p class="ed-reserve"><span aria-live="polite">${DONE}</span>${reserveHTML([FULL, DONE])}</p></div></div>`;

const SPEED = 640;
/** Where the empty ones stand on the tray: five, four, three. */
const SLOTS = [[-124, 0], [-62, 0], [0, 0], [62, 0], [124, 0], [-93, 1], [-31, 1], [31, 1], [93, 1], [-62, 2], [0, 2], [62, 2]].map(([x, r]) => [x, -14 - r * 66]);
export function mount(host) {
  const el = host.querySelector('.mg'), mugs = [...el.querySelectorAll('.mg__m')].map((n, i) => ({ ...MUGS[i], n })), rings = [...el.querySelectorAll('.mg-ring')], tray = el.querySelector('.mg__tray'), go = el.querySelector('.pj-go'), line = el.querySelector('.pj-f p span'), why = [...el.querySelectorAll('.mg__why')], old = el.querySelector('.mg__old');
  let k = 0; mugs.forEach((m) => { if (!m.stays) m.slot = SLOTS[k++]; });
  let clear = true, held = false, since = STILL ? 99 : 0;
  const be = (v) => { if (v === clear) return; clear = v; since = 0; el.toggleAttribute('data-clear', v); set(go, PRESS[+v]); line.innerHTML = v ? DONE : FULL; };
  const scene = timeline({ el, len: 1e6, still: 0, frame(t, dt) {
    since += dt; if (!held && !STILL) be(t % 17 > 5.4);
    const half = Math.min(1100, innerWidth / 2 / (innerWidth < 820 ? 0.7 : 1) + 220), x = clear ? -half + since * SPEED : -half, last = x > half + 40;
    tray.style.transform = `translateX(${x.toFixed(1)}px)`; tray.style.visibility = clear && !last ? 'visible' : 'hidden';
    mugs.forEach((m, i) => {
      let mx = m.x, my = 0, turn = 0, seen = 1;
      if (!clear) { const d = Math.abs(m.x) / 900, u = clamp((since - 0.15 - d * 2.2) / 0.34); my = -(1 - ease(u)) * 260; seen = u > 0 || m.stays ? 1 : 0; if (m.stays) my = 0; }
      else { const due = (m.x - 150 + half) / SPEED, u = since - Math.max(0, due);
        if (m.stays) { const j = clamp((u - 0.02) / 0.62); my = -Math.sin(j * Math.PI) * 205; turn = Math.sin(j * Math.PI * 2) * 9; }
        else if (u > 0) { const j = clamp(u / 0.3); mx = m.x + (x + m.slot[0] - m.x) * j; my = m.slot[1] * j - Math.sin(j * Math.PI) * 70; turn = Math.sin(j * Math.PI) * 14; seen = last ? 0 : 1; } }
      m.n.style.transform = `translate(${mx.toFixed(1)}px, ${my.toFixed(1)}px) rotate(${turn.toFixed(1)}deg)`; m.n.style.opacity = seen; m.n.style.zIndex = clear && m.slot && mx !== m.x ? 4 : 3; rings[i].style.opacity = clear ? (m.stays ? 0 : clamp(3 - (since - (m.x + half) / SPEED)) * 0.4) : 0;
    });
    why.forEach((w) => w.toggleAttribute('data-on', clear && last)); old.toggleAttribute('data-on', !clear && since > 1.6 && since < 5);
  } });
  go.onclick = () => { held = true; be(!clear); if (STILL) { since = 99; scene.redraw(); } };
}
