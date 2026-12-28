// The garden, on a warm afternoon. The mouse hangs in a hammock with a mask over its eyes, because the keys do the work: press one and it hops
// to its job. The four are the app's own shortcuts, written the way your computer writes them.
import { STILL, clamp, hash, press, set, timeline } from '../scene.js';
import { label } from './keys.js';

const KEYS = [
  { id: 'commandPalette.open', does: 'Finds any Action, session or file' }, { id: 'session.pending.next', does: 'Jumps to whatever needs you' },
  { id: 'workspace.tab.select1', does: 'Switches between your tabs' }, { id: 'shell.column.toggle', does: 'Hides the sidebar, and brings it back' },
];
const leaves = (x, y, n, s) => Array.from({ length: n }, (_, i) => { const a = hash(i, s) * 6.3, d = Math.sqrt(hash(i, s + 1)) * 120; return `<circle cx="${(x + Math.cos(a) * d).toFixed(0)}" cy="${(y + Math.sin(a) * d * 0.62).toFixed(0)}" r="${(38 + hash(i, s + 2) * 26).toFixed(0)}" fill="var(--l${1 + (i % 3)})"/>`; }).join('');
const TREE = (x, s) => `<path d="M${x - 20} 372c10-90 8-170 2-250h36c-6 80-8 160 4 250z" fill="var(--trunk)"/>${leaves(x, 82, 12, s)}`;
const BED = '<path d="M-250 -96C-150 -30 -110 0 0 2S150 -30 250 -96" fill="none" stroke="#f4efe4" stroke-width="4"/><path d="M-172 -48C-110 -8 -70 4 0 4S110 -8 172 -48C130 40 70 52 0 52S-130 40 -172 -48z" fill="#e2674a"/><path d="M-120 -16C-80 26 -40 40 0 40M120 -16C80 26 40 40 0 40M-60 -2q20 40 60 50M60 -2Q40 38 0 48" fill="none" stroke="#f7c9a8" stroke-width="5" opacity=".8"/>';
/** A computer mouse as everybody knows it from above, lying down: buttons and wheel on the left, and a mask over its eyes. */
const MOUSE = '<g><path d="M-118 -26c-46 0-58 34-46 70 6 18-4 34-22 36" fill="none" stroke="#c9ccd6" stroke-width="6" stroke-linecap="round"/><rect x="-122" y="-86" width="244" height="116" rx="58" fill="#f3f4f8"/><path d="M-30 -86v116M-122 -28h92" fill="none" stroke="#b9bfce" stroke-width="3.5"/><rect x="-98" y="-39" width="42" height="22" rx="11" fill="#5b6275"/><path d="M-88 -39v22M-77 -39v22M-66 -39v22" stroke="#8f96a8" stroke-width="2.5"/><path d="M-8 -52q48 -10 96 0 8 22-4 30H4q-14-8-12-30z" fill="#5b4fb0"/><path d="M8 -40q12 9 24 0M50 -40q12 9 24 0" fill="none" stroke="#fff" stroke-width="3.6" stroke-linecap="round"/><path d="M30 -8q11 8 22 0" fill="none" stroke="#23262f" stroke-width="3.6" stroke-linecap="round"/></g>';

export const html = `<div class="ha"><div class="ha__s"><svg class="ha__v" viewBox="0 0 1200 420" aria-hidden="true"><path d="M-900 372h3000v80H-900z" fill="var(--grass)"/><g class="far">${[-560, -330, 1530, 1790].map((x, i) => leaves(x, 330, 5, 40 + i)).join('')}</g>${TREE(330, 3)}${TREE(870, 9)}<g class="ha__bed">${BED}${MOUSE}<path d="M-150 -30C-100 20 -60 34 0 34S100 20 150 -30C120 40 70 52 0 52S-120 40 -150 -30z" fill="#c9502f"/></g></svg>
    <span class="ha__z" aria-hidden="true"><i>z</i><i>z</i><i>z</i></span></div>
  <div class="ha__k" role="group" aria-label="Shortcuts">${KEYS.map((k, i) => `<button type="button" aria-pressed="${!i}"><kbd data-id="${k.id}">${label(k.id, true)}</kbd><span>${k.does}</span></button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.ha'), bed = el.querySelector('.ha__bed'), buttons = [...el.querySelectorAll('.ha__k button')], mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  buttons.forEach((b) => { const k = b.querySelector('kbd'); set(k, label(k.dataset.id, mac)); }); let at = 0, hop = -9, held = false, scene;
  const go = (i) => { at = i; hop = scene ? scene.t : -9; press(buttons, i); };
  scene = timeline({ el, still: 0, frame(t) {
    if (!STILL && !held && t - Math.max(hop, 0) > 1.9) go((at + 1) % buttons.length);
    bed.style.transform = `translate(600px, 236px) rotate(${(Math.sin(t * 1.15) * 4).toFixed(2)}deg)`;
    buttons.forEach((b, i) => { const u = i === at ? clamp((t - hop) / 0.42) : 1; b.firstElementChild.style.transform = `translateY(${(-Math.sin(u * Math.PI) * 30).toFixed(1)}px)${u < 1 ? '' : i === at && t - hop < 0.6 ? ' scale(.96)' : ''}`; });
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });
}
