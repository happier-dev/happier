// A parachute jump into a file. Your words are on the canopy, and they come down with you: you land on the very line, the canopy folds itself
// into Find, and the next match is one hop away. Two others jumped without words. One hangs in a tree, one asks a cow.
import { reserveHTML } from '../../engines/reserve.js';
import { logo } from '../markup.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { find } from './parts.js';

const WORD = 'routeKey', M = '<mark>', N = '</mark>';
/** useSettingsRouteKey.ts, the file in the screenshots further down; `h` says how many matches a line has. */
const LINES = [
  [9, `<i>export function</i> useSettings${M}RouteKey${N}(route) {`, 1], [10, '  <s>// The window may change its size. The key may not.</s>'], [11, '  <i>return</i> useMemo(() =&gt; {'], [12, '    <i>if</i> (page !== <u>\'search\'</u>) <i>return</i> page;'],
  [13, '    <s>// Every search is a page of its own.</s>'], [14, `    <i>return</i> <u>\`search:\${query ?? ''}\`</u>; <s>// ${M}routeKey${N} for search</s>`, 1], [15, '  }, [route]);'], [16, '}'], [17, ''], [18, `<i>export type</i> ${M}RouteKey${N} = ReturnType&lt;<i>typeof</i> useSettings${M}RouteKey${N}&gt;;`, 2],
];
/** The four matches in reading order: which line, and the how manieth on it. Enter lands on the second. */
const MATCHES = LINES.flatMap(([, , many = 0], line) => Array.from({ length: many }, (_, k) => ({ line, k }))), LAND = 1;
const says = (i) => (i === LAND ? 'You pressed Enter on line 14, so that is where you land. No scrolling.' : `⌘G, and you’re at match ${i + 1} of ${MATCHES.length}.`);
const canopy = (word, a, b) => `<svg class="sju__can" viewBox="0 0 260 150" aria-hidden="true"><path d="M8 84L118 146M88 92l34 54M172 92l-34 54M252 84L142 146" stroke="currentColor" stroke-width="2" opacity=".55"/><path d="M4 86C8-26 252-26 256 86c-18-14-38-14-52 4-16-18-40-18-50 0-14-18-34-18-48 0-12-18-36-18-50 0-14-18-34-18-52-4z" fill="${a}"/><path d="M56 90C58 20 96 4 130 4c-24 10-34 40-24 86-12-18-36-18-50 0zM204 90c-2-70-40-86-74-86 24 10 34 40 24 86 14-18 34-18 50 0z" fill="${b}"/>${word ? `<text x="130" y="60" text-anchor="middle" fill="#fff">${word}</text>` : ''}</svg>`;
const jumper = `<svg viewBox="0 0 90 120" aria-hidden="true"><path d="M34 74l-6 34M56 74l6 34" stroke="#2b3350" stroke-width="13" stroke-linecap="round"/><path d="M20 112h12M58 112h12" stroke="#15182a" stroke-width="9" stroke-linecap="round"/><path class="arms" d="M28 50L12 22M62 50l16-28" stroke="#e8773a" stroke-width="12" stroke-linecap="round"/><rect x="25" y="40" width="40" height="44" rx="14" fill="#e8773a"/><path d="M30 46v34M60 46v34" stroke="#2b3350" stroke-width="4"/><circle cx="45" cy="25" r="20" fill="#f0c19c"/><path d="M24 24c0-28 42-28 42 0z" fill="#2f7fd1"/><rect x="28" y="20" width="34" height="13" rx="6.5" fill="#1d2336"/><path d="M33 24h9" stroke="#8fc6ff" stroke-width="3" stroke-linecap="round"/><path d="M39 38c4 3 8 3 12 0" stroke="#8a4b2a" stroke-width="2.4" stroke-linecap="round" fill="none"/></svg>`;
const cloud = (cls) => `<svg class="sju__cl ${cls}" viewBox="0 0 200 70" aria-hidden="true"><path d="M30 66a26 26 0 0 1 4-51 44 44 0 0 1 78-3 32 32 0 0 1 46 20 18 18 0 0 1 8 34z"/></svg>`;
const TREE = '<svg viewBox="0 0 200 260" aria-hidden="true"><path d="M92 260c4-50 2-90-2-130h22c-4 40-6 80 0 130z" fill="#6b4a33"/><circle cx="58" cy="110" r="48" fill="#3f8a5c"/><circle cx="144" cy="116" r="46" fill="#3f8a5c"/><circle cx="100" cy="66" r="60" fill="#56a56f"/><circle cx="126" cy="46" r="28" fill="#74bd86"/></svg>';
const COW = '<svg viewBox="0 0 190 130" aria-hidden="true"><path d="M44 78v44M66 80v42M124 80v42M146 78v44" stroke="#f4efe6" stroke-width="13"/><path d="M38 124h13M60 124h13M118 124h13M140 124h13" stroke="#3a3032" stroke-width="9"/><rect x="28" y="28" width="130" height="62" rx="26" fill="#f4efe6"/><path d="M60 28c22 0 26 24 8 30s-32-8-26-24zM112 60c14-8 34 0 30 16-6 12-26 14-34 10s-6-20 4-26z" fill="#3a3032"/><path d="M158 44c8 4 12 20 6 40" fill="none" stroke="#f4efe6" stroke-width="5" stroke-linecap="round"/><path d="M4 34c0-20 42-20 42 0v20c0 18-42 18-42 0z" fill="#f4efe6"/><path d="M2 50c2-8 44-8 46 0 0 20-46 20-46 0z" fill="#eaa7a0"/><circle cx="14" cy="34" r="3.4" fill="#2a2224"/><circle cx="35" cy="34" r="3.4" fill="#2a2224"/><circle cx="17" cy="52" r="2.4" fill="#a8625c"/><circle cx="32" cy="52" r="2.4" fill="#a8625c"/><path d="M6 24L-4 18M44 24l10-6" stroke="#e2d3b8" stroke-width="6" stroke-linecap="round"/></svg>';

export const html = `<div class="sju"><div class="sju__w" aria-hidden="true">${cloud('is-a')}${cloud('is-b')}${cloud('is-c')}<svg class="sju__hill" viewBox="0 0 2400 200" preserveAspectRatio="none"><path d="M0 110C300 10 560 60 860 96s700-90 1000-40 420 30 540-6v150H0z" class="a"/><path d="M0 150c420-70 900 10 1300-14s800-50 1100 4v60H0z" class="b"/></svg>
    <div class="sju__o is-l"><i>${TREE}</i><span class="sju__x">${canopy('', '#d9574a', '#f0ece2')}${jumper}</span><em>Somewhere in the folder</em></div><div class="sju__o is-r"><i>${COW}</i><span>${person('ben', { full: true })}</span><em>“Excuse me, is this line 14?”</em></div></div>
  <div class="sju__p" aria-hidden="true"><div>${canopy(WORD, '#e8773a', '#c95a24')}</div>${jumper}</div>
  <div class="aui sju__f"><p class="sju__h"><i>${logo('claude')}</i><b>useSettingsRouteKey.ts</b><small>rye-shop · MacBook Pro</small></p><div class="sju__find">${find(WORD, `${LAND + 1} of ${MATCHES.length}`)}</div>
    <ol>${LINES.map(([n, code]) => `<li><small>${n}</small><code>${code}</code></li>`).join('')}</ol></div>
  <div class="se-keys sju__k"><button type="button" class="sju__n">Next match <kbd>⌘G</kbd></button><button type="button">Jump again</button></div>
  <p class="sju__s ed-reserve"><span aria-live="polite">${says(LAND)}</span>${reserveHTML([says(LAND), says(2)])}</p></div>`;

/** Seconds: under the canopy, folding it, and a stop at each match. */
const FALL = 2.1, FOLD = 0.45, STOP = 1.7;
export function mount(host) {
  const el = host.querySelector('.sju'), me = el.querySelector('.sju__p'), can = me.firstElementChild, bar = el.querySelector('.sju__find'), count = el.querySelector('[data-count]'), rows = [...el.querySelectorAll('li')], marks = [...el.querySelectorAll('mark')], say = el.querySelector('.sju__s span'), [next, again] = el.querySelectorAll('.sju__k button');
  let spots = null, at = LAND, since = 0, from = null, held = false, seen = 0, own = null;
  const measure = () => { const b = el.getBoundingClientRect(); own = me.offsetHeight; spots = marks.map((m) => { const r = m.getBoundingClientRect(); return [r.right - b.left - 14, r.top - b.top + 3]; }); };
  const sit = (i) => { at = i; set(count, `${i + 1} of ${MATCHES.length}`); set(say, says(i)); rows.forEach((r, n) => r.toggleAttribute('data-on', n === MATCHES[i].line)); marks.forEach((m, n) => m.toggleAttribute('data-on', n === i)); };
  const clear = () => { rows.forEach((r) => r.removeAttribute('data-on')); marks.forEach((m) => m.removeAttribute('data-on')); };
  const scene = timeline({ el, frame(t) {
    if (!spots) { measure(); if (STILL) sit(at); }
    const u = STILL ? 60 : t - since, falling = !from && u < FALL, k = clamp(u / FALL), to = spots[at]; let x = to[0], y = to[1], lean = 0;
    if (falling) { const e = 1 - (1 - k) ** 1.6, sway = Math.sin(u * 2.6) * (1 - k); const far = Math.min(760, el.clientWidth * 0.42), up = el.clientWidth < 1100 ? 20 : -300; x += sway * 60 - (1 - e) ** 1.2 * far; y = up + (to[1] - up) * e; lean = Math.cos(u * 2.6) * 9 * (1 - k); if (seen !== 1) { seen = 1; clear(); set(count, ''); } }
    else if (from) { const h = clamp(u / 0.42), e = ease(h); x = from[0] + (to[0] - from[0]) * e; y = from[1] + (to[1] - from[1]) * e - Math.sin(h * Math.PI) * 54; if (h >= 1 && seen !== 3) { seen = 3; sit(at); } }
    else if (seen !== 2) { seen = 2; sit(at); }
    const fold = from ? 1 : clamp((u - FALL) / FOLD); el.toggleAttribute('data-down', fold > 0.5);
    me.style.transform = `translate(${x.toFixed(1)}px, ${(y - own).toFixed(1)}px) translateX(-50%) rotate(${lean.toFixed(1)}deg)`; can.style.opacity = 1 - fold; can.style.transform = `translate(${(fold * 60).toFixed(0)}px, ${(fold * 34).toFixed(0)}px) scale(${(1 - fold * 0.6).toFixed(2)}, ${(1 - fold * 0.8).toFixed(2)})`; bar.style.opacity = STILL ? 1 : clamp(fold * 2 - 1);
    if (STILL || held) return;
    if (!from && u > FALL + FOLD + STOP) go((at + 1) % MATCHES.length); else if (from && u > STOP) { if (at === LAND) jump(); else go((at + 1) % MATCHES.length); }
  } });
  function go(i) { from = spots[at]; at = i; since = scene.t; seen = 0; if (STILL) sit(i); }
  function jump() { from = null; at = LAND; since = scene.t; seen = 0; if (STILL) sit(LAND); }
  next.onclick = () => { held = true; go((at + 1) % MATCHES.length); scene.redraw(); }; again.onclick = () => { held = false; jump(); scene.redraw(); };
  const anew = () => { spots = null; from = null; scene.redraw(); };
  addEventListener('resize', () => setTimeout(anew, 140)); document.fonts?.ready.then(anew);
}
