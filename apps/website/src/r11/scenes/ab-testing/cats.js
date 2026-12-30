// The front of a house, cut open, and a cat in every flat. Half the flats got the beautiful cat bed, half the cardboard box it came in, and
// no cat sees the other one: that is an A/B test. You say what your cat would take, and then the cats decide.
import { STILL, clamp, ease, hash, set, timeline } from '../scene.js';

const COLS = 14, ROOMS = COLS * 2, ROUND = 9.5, NEED = { bed: 0.2, box: 0.86 };
/** What a flat got was drawn by lot. */
export const lot = (i) => (hash(i, 21) < 0.5 ? 'bed' : 'box');
const FUR = [['#e39a4f', '#c47a33', '#fbe7cd'], ['#5c5a66', '#45434e', '#d9d6de'], ['#f3ede2', '#d9cfbf', '#ffffff'], ['#a98a6d', '#7f6249', '#eadbc8'], ['#2f2d35', '#232129', '#f1eee9']];
const EAR = (x, y, s) => `<path d="M${x} ${y}l${2 * s}-14 ${10 * s} 8z" fill="var(--fur)"/>`;
const FACE = (x, y) => `<circle cx="${x}" cy="${y}" r="15" fill="var(--fur)"/><path d="M${x - 14} ${y - 6}l1-14 11 7zM${x + 14} ${y - 6}l-1-14-11 7z" fill="var(--fur)"/><path d="M${x - 11.500} ${y - 10}l1-5 5 4zM${x + 11.500} ${y - 10}l-1-5-5 4z" fill="#e9a3a0"/><ellipse cx="${x}" cy="${y + 6}" rx="8" ry="6" fill="var(--soft-fur)"/><g class="ct-eye"><circle cx="${x - 6}" cy="${y - 1}" r="2.500" fill="var(--eye)"/><circle cx="${x + 6}" cy="${y - 1}" r="2.500" fill="var(--eye)"/></g><path d="M${x - 2} ${y + 3}h4l-2 2.500z" fill="#d9807c"/><path d="M${x - 9} ${y + 6}l-11-2M${x - 9} ${y + 8}l-10 2M${x + 9} ${y + 6}l11-2M${x + 9} ${y + 8}l10 2" stroke="#8b8178" stroke-width=".8"/>`;
const CAT = `<g class="ct-walk"><path class="ct-tail" d="M-28-28c-16-2-16-22-8-30" fill="none" stroke="var(--fur)" stroke-width="6" stroke-linecap="round"/>${[-22, -13, 11, 20].map((x, i) => `<path class="ct-leg${i % 2 ? ' ct-leg--2' : ''}" d="M${x}-20v18" stroke="${i % 2 ? 'var(--fur)' : 'var(--fur-2)'}" stroke-width="6.500" stroke-linecap="round" style="transform-origin:${x}px -20px"/>`).join('')}<rect x="-31" y="-38" width="58" height="23" rx="11.500" fill="var(--fur)"/><path d="M-14-38v9M-4-38v10M6-38v9" stroke="var(--fur-2)" stroke-width="3" stroke-linecap="round"/><g class="ct-nod"><circle cx="35" cy="-41" r="13.500" fill="var(--fur)"/>${EAR(24, -49, 1)}${EAR(37, -52, 0.900)}<ellipse cx="44" cy="-36" rx="6" ry="4.500" fill="var(--soft-fur)"/><circle cx="39" cy="-43" r="2.200" fill="var(--eye)"/><circle cx="49" cy="-37.500" r="1.800" fill="#d9807c"/></g></g>
  <g class="ct-sit"><path class="ct-tail" d="M12-5c18 2 22-10 14-20" fill="none" stroke="var(--fur)" stroke-width="6" stroke-linecap="round"/><path d="M-18 0c-4-28 6-40 18-40s22 12 18 40z" fill="var(--fur)"/><path d="M-8 0c-3-18 2-26 8-26s11 8 8 26z" fill="var(--soft-fur)"/>${FACE(0, -49)}</g>`;
const HEAD = `<g class="ct-in"><path class="ct-tail" d="M24 6c10-10-2-22 8-34" fill="none" stroke="var(--fur)" stroke-width="6" stroke-linecap="round"/>${FACE(0, -12)}</g>`;
const PAWS = `<g class="ct-paws"><rect x="-17" y="-5" width="11" height="12" rx="5.500" fill="var(--fur)"/><rect x="6" y="-5" width="11" height="12" rx="5.500" fill="var(--fur)"/></g>`;
/** What stands in the flat: what is behind the cat, and what is in front of it. */
const THING = {
  bed: ['<path d="M80 136V104c0-16 18-24 42-24s42 8 42 24v32z" fill="var(--plush-2)"/><path d="M88 132v-26c0-11 14-17 34-17s34 6 34 17v26z" fill="var(--plush)"/><g fill="#e3b04b"><circle cx="104" cy="101" r="2"/><circle cx="122" cy="98" r="2"/><circle cx="140" cy="101" r="2"/></g><path d="M108 82l-4-15 9 6 9-10 9 10 9-6-4 15z" fill="#e3b04b"/><circle cx="122" cy="75" r="2.600" fill="#c9576b"/><rect x="90" y="106" width="34" height="16" rx="8" fill="#fff6e6"/>', '<rect x="76" y="117" width="92" height="22" rx="8" fill="#f3c3c9"/><path d="M76 125q0-8 8-8h76q8 0 8 8v3q-11.500 8-23 0-11.500 8-23 0-11.500 8-23 0-11.500 8-23 0z" fill="#fff6e6"/><path d="M78 137h88v6H78z" fill="#e3b04b"/><path d="M84 143v5M160 143v5" stroke="#e3b04b" stroke-width="7" stroke-linecap="round"/>'],
  box: ['<path d="M88 112l8-14h52l8 14z" fill="#6f4f2f"/><path d="M96 98l-7-9 48-2 11 11z" fill="#c4965c"/>', '<path d="M86 110h72v34H86z" fill="#d3a468"/><path d="M158 110l15 9-4 5-11-7zM86 110l-15 9 4 5 11-7z" fill="#bd8c52"/><path d="M116 110h12v11h-12z" fill="#eacb9a"/><path d="M96 130h18M96 136h12" stroke="#a87a45" stroke-width="2.500" stroke-linecap="round"/><path d="M142 128l5-5 5 5M147 124v12" stroke="#a87a45" stroke-width="2.500" fill="none" stroke-linecap="round"/>'],
};
const WALL = [
  '<rect x="24" y="24" width="38" height="46" rx="3" fill="var(--frame)"/><rect x="28" y="28" width="30" height="38" fill="var(--sky)"/><path d="M43 28v38M28 47h30" stroke="var(--frame)" stroke-width="3"/>',
  '<path d="M40 0v22" stroke="var(--frame)" stroke-width="2.500"/><path d="M24 40q16-32 32 0z" fill="var(--lamp)"/><rect x="146" y="26" width="28" height="22" rx="2" fill="var(--frame)"/><path d="M150 44l7-9 5 6 4-4 4 7z" fill="var(--leaf)"/>',
  '<rect x="18" y="56" width="50" height="5" rx="2" fill="var(--frame)"/><path d="M23 56V38h7v18zM31 56V34h8v22zM40 56V40h6v16z" fill="var(--leaf)"/><circle cx="58" cy="49" r="7" fill="#d98a5c"/>',
  '<path d="M34 128v-28h20v28z" fill="#c9764f"/><path d="M44 102c-22-12-20-34-14-40 6 8 12 18 14 28 0-18 6-34 14-38 6 14 4 38-14 50z" fill="var(--leaf)"/>',
];
const room = (i) => {
  const kind = lot(i), [fur, dark, soft] = FUR[Math.floor(hash(i, 5) * 5)], flip = hash(i, 9) < 0.45, [back, front] = THING[kind];
  return `<svg class="ct__r" viewBox="0 0 190 150" data-kind="${kind}" style="--fur:${fur};--fur-2:${dark};--soft-fur:${soft};--eye:${fur === '#2f2d35' ? '#f2d26a' : '#221d1b'};--wall:var(--w${i % 5})" aria-hidden="true"><rect width="190" height="150" fill="var(--wall)"/><rect y="126" width="190" height="24" fill="var(--floor)"/><g${flip ? ' transform="matrix(-1 0 0 1 190 0)"' : ''}>${WALL[(i * 3 + (i > 13 ? 1 : 0)) % 4]}
    ${back}<g class="ct__in" transform="translate(122 ${kind === 'bed' ? 117 : 110})">${HEAD}</g>${front}<g class="ct__in" transform="translate(122 ${kind === 'bed' ? 119 : 111})">${PAWS}</g><g class="ct__c" transform="translate(40 144)">${CAT}</g></g></svg>`;
};
const COUNT = (kind, n, of) => `<p class="ct__n"><svg width="58" height="46" viewBox="68 58 108 88" aria-hidden="true">${THING[kind].join('')}</svg><span><b data-n="${kind}">${n} of ${of}</b><small>${kind === 'bed' ? 'took the bed' : 'took the box'}</small></span></p>`;
const SAY = { none: 'Half the flats got the bed, half the box it came in. What would your cat take?', bed: '<b>You say the bed.</b> So did we, and we paid for it.', box: '<b>You say the box.</b> You have a cat.' };

export const html = `<div class="ct"><div class="ct__h">${Array.from({ length: ROOMS }, (_, i) => room(i)).join('')}</div><i class="ct__g"></i>
  <div class="ct__s">${COUNT('bed', 3, 14)}${COUNT('box', 12, 14)}</div>
  <p class="ab-t" data-say>${SAY.none}</p><div class="ab-k"><button type="button" aria-pressed="false" data-guess="bed">The bed</button><button type="button" aria-pressed="false" data-guess="box">The box</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.ct'), rooms = [...el.querySelectorAll('.ct__r')], says = el.querySelector('[data-say]'), guess = [...el.querySelectorAll('[data-guess]')], n = { bed: el.querySelector('[data-n="bed"]'), box: el.querySelector('[data-n="box"]') };
  const all = rooms.map((r, i) => ({ r, i, kind: lot(i), cat: r.querySelector('.ct__c'), at: 1.3 - hash(i, 33) * 6.4, round: -1, shown: '' }));
  const past = { bed: [0, 0], box: [0, 0] };
  const wants = (c, round) => hash(c.i * 7 + round * 13, 51) < NEED[c.kind];
  guess.forEach((b) => { b.onclick = () => { guess.forEach((g) => g.setAttribute('aria-pressed', String(g === b))); says.innerHTML = SAY[b.dataset.guess]; }; });
  timeline({ el, still: 6, frame(t) {
    const now = { bed: [...past.bed], box: [...past.box] };
    all.forEach((c) => {
      if (c.r.offsetParent === null) return;
      const own = t - c.at, round = Math.max(0, Math.floor(own / ROUND)), u = own - round * ROUND, yes = wants(c, round); let x = 36, y = 144, pose = 'walk', step = false;
      if (round !== c.round) { if (c.round >= 0) { past[c.kind][1] += 1; past[c.kind][0] += wants(c, c.round) ? 1 : 0; } c.round = round; const [f, d, s] = FUR[Math.floor(hash(c.i + round * 5, 5) * 5)]; c.r.style.setProperty('--fur', f); c.r.style.setProperty('--fur-2', d); c.r.style.setProperty('--soft-fur', s); c.r.style.setProperty('--eye', f === '#2f2d35' ? '#f2d26a' : '#221d1b'); }
      if (u < 1.5) { x = -46 + 82 * clamp(u / 1.5); step = u > 0; } else if (u < 2.3) pose = 'sniff'; else if (yes) { const q = clamp((u - 2.3) / 0.42); x = 36 + 86 * q; y = 144 - Math.sin(q * Math.PI) * 58 - 14 * q; if (q >= 1) pose = 'in'; } else { pose = 'sit'; x = 40; }
      if (u > 8) { pose = 'walk'; step = true; x = 40 - 90 * ease((u - 8) / 1.5); }
      if (STILL) { pose = yes ? 'in' : 'sit'; x = 40; y = 144; }
      const key = `${pose}|${step}`; if (key !== c.shown) { c.shown = key; c.r.dataset.pose = pose; c.r.toggleAttribute('data-step', step); }
      if (pose !== 'in') c.cat.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})${u > 8 && !STILL ? ' scale(-1 1)' : ''}`);
      if (u > 2.6 || STILL) { now[c.kind][1] += 1; now[c.kind][0] += yes ? 1 : 0; }
    });
    for (const k of ['bed', 'box']) set(n[k], `${now[k][0]} of ${now[k][1]}`);
  } });
}
