// An experiment, played again: every arrangement that was compared stands right below its own result, drawn with the number of agents it had. Small agents
// do what they did in the study (alone, side by side without a word, with a lead, all equal, in a row), and the bars grow to what was measured. Pointing at
// a column, or pressing it, says in one sentence what that number means. Used by /studies and /features/orchestration. CSS: styles/shared/studies.css.
import { STILL, clamp, ease } from '../scene.js';

const n = (v) => +v.toFixed(1), W = 150, H = 140;
/** An agent's head, its middle on (x, y). `role`: lead, check (looks at the work of others), '' */
const agent = (x, y, s = 1, role = '') => `<g class="rp-h${role ? ` rp-h--${role}` : ''}" transform="translate(${n(x)} ${n(y)}) scale(${n(s * 10) / 10})"><path d="M0-15v-7" stroke="currentColor" stroke-width="2.600"/><circle cy="-23" r="3.400" fill="currentColor"/><rect x="-18" y="-15" width="36" height="29" rx="10" fill="currentColor"/><rect x="-13.500" y="-10.500" width="27" height="20" rx="6.500" fill="#1a1c2e"/>${role === 'check' ? '<g fill="none" stroke="#fff" stroke-width="2.200"><circle cx="-6" r="4.600"/><circle cx="6" r="4.600"/><path d="M-1.600 0h3.200"/></g>' : '<path d="M-5.500-3v5M5.500-3v5" stroke="#fff" stroke-width="3.200" stroke-linecap="round"/>'}${role === 'lead' ? '<path d="M-13-19h26l3-12-8 5-8-9-8 9-8-5z" fill="#f2b53a"/>' : ''}</g>`;
const person = (x, y, s = 1) => `<g class="rp-p" transform="translate(${n(x)} ${n(y)}) scale(${s})"><path d="M-19 34c0-17 8-22 19-22s19 5 19 22z" fill="currentColor"/><circle cy="-3" r="14" fill="#e3ab83"/><path d="M-15-3c-3-22 33-22 30 0-5-7-9-9-15-9s-11 3-15 9z" fill="#3a2a26"/></g>`;
const row = (k, y, gap) => Array.from({ length: k }, (_, i) => [W / 2 + (i - (k - 1) / 2) * gap, y]);
const wide = (k, max = 46) => Math.min(max, (W - 4) / Math.max(1, k)), size = (k) => (k <= 2 ? 1 : k === 3 ? 0.95 : k <= 4 ? 0.8 : k <= 6 ? 0.6 : 0.45);
const ring = (k, r = 46) => Array.from({ length: k }, (_, i) => { const a = -Math.PI / 2 + (i / k) * Math.PI * 2; return [W / 2 + Math.cos(a) * r, H / 2 + 8 + Math.sin(a) * r * 0.9]; });
const pairs = (at) => at.flatMap((a, i) => at.slice(i + 1).map((b) => [...a, ...b]));
const team = (at, s) => at.map(([x, y]) => agent(x, y, s)).join('');
const DOC = '<rect x="-25" y="-25" width="50" height="46" rx="7" class="rp-doc"/><path d="M-16-13h20M-10-4h24M-10 5h15M-16 13h12" class="rp-ln"/>';
/** Each arrangement: who stands where, and between whom something is said (from, to). */
const KINDS = {
  alone: () => ({ who: agent(W / 2, 78, 1.4), says: [] }),
  apart: (k) => ({ who: team(row(k, 82, wide(k)), size(k)), says: [] }),
  lead: (k) => { const down = row(k, 112, wide(k)); return { who: agent(W / 2, 42, 1, 'lead') + team(down, size(k)), says: down.map(([x, y]) => [W / 2, 46, x, y - 10]) }; },
  talk: (k) => { const down = row(k, 112, wide(k)); return { who: agent(W / 2, 42, 1, 'lead') + team(down, size(k)), says: [...down.map(([x, y]) => [W / 2, 46, x, y - 10]), ...down.slice(1).map(([x, y], i) => [down[i][0], y + 4, x, y + 4])] }; },
  program: (k) => { const down = row(k, 112, wide(k)); return { who: `<g transform="translate(${W / 2} 36)">${DOC}</g>${team(down, size(k))}`, says: down.map(([x, y]) => [W / 2, 50, x, y - 10]) }; },
  equals: (k) => { const at = k === 2 ? [[34, 82], [W - 34, 82]] : ring(k); return { who: team(at, k <= 3 ? 1 : k <= 5 ? 0.8 : 0.55), says: pairs(at) }; },
  shared: (k) => { const at = row(k, 110, wide(k)); return { who: `<g transform="translate(${W / 2} 38)">${DOC}</g>${team(at, size(k))}`, says: at.map(([x, y]) => [x, y - 8, W / 2, 46]) }; },
  /** One agent among four others, of whom `k` have the right answer. */
  among: (k) => { const at = ring(5), me = at[0]; return { who: agent(...me, 0.9) + at.slice(1).map(([x, y], i) => agent(x, y, 0.8, i < k ? 'right' : 'wrong')).join(''), says: at.slice(1).map((a) => [...a, ...me]) }; },
  chain: (k) => { const at = row(k, 82, wide(k, 56)); return { who: team(at, size(k)), says: at.slice(1).map(([x, y], i) => [at[i][0], y, x, y]), one: true }; },
  tree: () => { const mid = [[38, 72], [W - 38, 72]], low = [[20, 120], [56, 120], [W - 56, 120], [W - 20, 120]]; return { who: agent(W / 2, 32, 0.8, 'lead') + mid.map(([x, y]) => agent(x, y, 0.7, 'lead')).join('') + team(low, 0.65), says: [...mid.map(([x, y]) => [W / 2, 34, x, y]), ...low.map(([x, y], i) => [...mid[i >> 1], x, y])] }; },
  check: (k = 1) => ({ who: agent(34, 82, 1.1) + (k === 1 ? agent(W - 34, 82, 1.1, 'check') : agent(W - 34, 52, 0.9, 'check') + agent(W - 34, 110, 0.9, 'check')), says: k === 1 ? [[34, 82, W - 34, 82]] : [[34, 82, W - 34, 52], [W - 34, 56, W - 34, 106]] }),
  self: () => ({ who: `${agent(W / 2, 88, 1.3)}<path d="M${W / 2 - 34} 62c4-46 64-46 68 0M${W / 2 + 26} 52l8 11 10-10" class="rp-back"/>`, says: [] }),
  attempts: (k) => ({ who: row(k, 98, wide(k)).map(([x, y], i) => `${agent(x, y, size(k))}<rect x="${n(x - 13 * size(k))}" y="${n(y - 62 * size(k))}" width="${n(26 * size(k))}" height="${n(30 * size(k))}" rx="4" class="rp-doc${i === Math.floor(k / 2) ? ' rp-doc--yes' : ''}"/>`).join(''), says: [] }),
  person: () => ({ who: person(W / 2, 74, 1.5), says: [] }),
  with: (k = 1) => ({ who: person(36, 76, 1.2) + (k === 1 ? agent(W - 36, 84, 1.1) : team(Array.from({ length: k }, (_, i) => [W - (k > 6 ? 62 : 52) + (i % (k > 6 ? 3 : 2)) * (k > 6 ? 27 : 36), 82 + (Math.floor(i / (k > 6 ? 3 : 2)) - (Math.ceil(k / (k > 6 ? 3 : 2)) - 1) / 2) * (k > 6 ? 29 : 34)]), k > 6 ? 0.6 : 0.75)), says: [[44, 84, W - 44, 84]] }),
  doc: (k = 1) => ({ who: `${Array.from({ length: k }, (_, i) => `<g transform="translate(${n(38 + i * 5)} ${n(78 - i * 7)})">${DOC}</g>`).join('')}${agent(W - 34, 84, 1.1)}`, says: [[52, 78, W - 42, 82]] }),
  crowd: (k) => { const cols = Math.ceil(Math.sqrt(k * 1.35)), rows = Math.ceil(k / cols), g = Math.min(20, (W - 4) / cols, 124 / rows); return { who: `<path d="${Array.from({ length: k }, (_, i) => `M${n(W / 2 + ((i % cols) - (cols - 1) / 2) * g)} ${n(H / 2 + 6 + (Math.floor(i / cols) - (rows - 1) / 2) * g)}h0`).join('')}" fill="none" stroke="currentColor" stroke-width="${n(g * 0.72)}" stroke-linecap="round"/>`, says: [] }; },
};
export const arrangement = (kind, k) => { const { who, says, one } = KINDS[kind](k); return `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true"${one ? ' data-one' : ''}>${says.map((s) => `<path class="rp-e" d="M${s.map(n).slice(0, 2).join(' ')}L${s.map(n).slice(2).join(' ')}"/>`).join('')}${says.map(() => '<circle class="rp-m" r="4.500" opacity="0"/>').join('')}${who}</svg>`; };

const ICON = { yes: 'M4.500 11l4.500 5L17 6', no: 'M6 6l9 9M15 6l-9 9', same: 'M5.500 8.500h10M5.500 13h10', ask: 'M7.500 8.500q0-4 3.500-4t3.500 4q0 2.600-3.500 4.200v1.300M11 17.600v.1' }, SAID = { yes: 'Worked', no: 'Did worse', same: 'No clear difference', ask: 'Uncertain', base: 'For comparison' };
/** How they look about it: eyes that smile, or that hang. Only what worked or didn't has a face of its own. */
const moods = (svg, how) => (how === 'yes' ? svg.replaceAll('<path d="M-5.500-3v5M5.500-3v5"', '<path class="rp-eye" d="M-8.500 2q3-6 6 0M2.500 2q3-6 6 0"') : how === 'no' ? svg.replaceAll('<path d="M-5.500-3v5M5.500-3v5"', '<path class="rp-eye" d="M-8.500-2.500l6 2.500M8.500-2.500l-6 2.500"') : svg);
/** `arms`: [arrangement, how many, its name, the value, what the number says in one sentence, how it did]: 'yes' it worked, 'no' it did worse, 'same' no clear
 *  difference, 'ask' uncertain, 'base' what the others are compared with, '' none of these. Values may lie below zero, or be null if the study gives no numbers. */
export function replay({ title, unit = '', arms, sum, max, min }) {
  const values = arms.map((a) => a[3]).filter((v) => v !== null), top = max ?? Math.max(0, ...values), low = min ?? Math.min(0, ...values), span = top - low || 1;
  const said = (v) => (v === null ? '' : `${typeof unit === 'function' ? unit(v) : `${v}${unit}`}`);
  return `<figure class="rp${values.length ? '' : ' rp--0'}" data-say="${sum.replace(/"/g, '&quot;')}"><figcaption>${title}</figcaption><div class="rp-g" style="--k:${arms.length};--zero:${((top / span) * 100).toFixed(2)}%">${arms.map(([kind, k, name, v, say, how]) => `<button type="button" class="rp-a"${how ? ` data-how="${how}"` : ''} data-say="${say.replace(/"/g, '&quot;')}"><span class="rp-b">${v === null ? '' : `<i class="${v < 0 ? 'rp-neg' : ''}" style="--v:${((Math.abs(v) / span) * 100).toFixed(2)}%"><b>${said(v)}</b></i>`}</span>${moods(arrangement(kind, k), how)}<span class="rp-n">${name}</span>${how ? `<span class="rp-j">${ICON[how] ? `<svg viewBox="0 0 22 22" aria-hidden="true"><path d="${ICON[how]}"/></svg>` : ''}${SAID[how]}</span>` : ''}</button>`).join('')}</div><p class="rp-s"><span>${sum}</span></p></figure>`;
}

/** Plays every experiment inside `root` once it comes into view. */
export function mountReplays(root) {
  for (const el of root.querySelectorAll('.rp')) {
    const line = el.querySelector('.rp-s span'), cols = [...el.querySelectorAll('.rp-a')], plays = cols.map((c) => { const svg = c.querySelector('svg'); return { one: svg.hasAttribute('data-one'), edges: [...svg.querySelectorAll('.rp-e')].map((p) => p.getAttribute('d').match(/[\d.-]+/g).map(Number)), dots: [...svg.querySelectorAll('.rp-m')] }; });
    let held = -1;
    const tell = (i) => { cols.forEach((c, k) => c.toggleAttribute('data-on', k === i)); line.innerHTML = i < 0 ? el.dataset.say : cols[i].dataset.say; };
    cols.forEach((c, i) => { c.onpointerenter = (e) => { if (e.pointerType === 'mouse') tell(i); }; c.onpointerleave = () => tell(held); c.onclick = () => { held = held === i ? -1 : i; line.parentNode.setAttribute('aria-live', 'polite'); tell(held); }; });
    if (STILL) continue;
    el.dataset.at = 'waiting'; let raf = 0, seen = false, t = 0, last = 0;
    const frame = (now) => {
      raf = 0; if (!seen || document.hidden) return; t += clamp((now - last) / 1000, 0, 0.05); last = now;
      for (const { one, edges, dots } of plays) edges.forEach(([ax, ay, bx, by], i) => {
        // In a row one thing is handed on; otherwise everybody speaks in turn, there and back.
        const len = one ? edges.length * 0.7 + 0.8 : 1.7, v = one ? (t % len) - i * 0.7 : (t + i * 0.37) % len, k = one ? v / 0.7 : v < 0.85 ? v / 0.7 : 1 - (v - 0.85) / 0.7, yes = one ? k > 0 && k < 1 : k > 0 && k < 1, e = ease(k), d = dots[i];
        d.setAttribute('opacity', yes ? 1 : 0); if (yes) { d.setAttribute('cx', n(ax + (bx - ax) * e)); d.setAttribute('cy', n(ay + (by - ay) * e)); }
      });
      raf = requestAnimationFrame(frame);
    };
    const wake = () => { if (seen && !document.hidden && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); } };
    new IntersectionObserver((es) => { seen = es.at(-1).isIntersecting; if (seen) el.dataset.at = 'played'; wake(); }, { threshold: 0.25 }).observe(el);
    document.addEventListener('visibilitychange', wake);
  }
}
