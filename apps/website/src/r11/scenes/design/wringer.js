// An old laundry wringer. A copy of what you already have goes between the two rollers: your code, your website, a few screenshots. Its
// colours and letters run off along the gutter, each into its own jar, and the page comes out grey. The jars are your brand kit.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, timeline } from '../scene.js';

const S = 'font-family="Inter, sans-serif"';
/** What can go in. `gives` are the jars it fills. */
const SOURCES = [
  { id: 'site', name: 'Your website', gives: ['soft', 'letters'], say: 'northwind.coffee gives you <code>accent.soft</code>, Newsreader for headlines, and cards that round to 18.',
    art: `<rect width="380" height="250" fill="#fff7ee"/><circle cx="34" cy="28" r="8" fill="#c8553d"/><text x="50" y="33" font-size="14" ${S} font-weight="600" fill="#3a1c14">Northwind</text><rect x="300" y="17" width="54" height="22" rx="11" fill="#3a1c14"/><rect x="24" y="56" width="332" height="118" rx="16" fill="#f0b8a2"/><text x="42" y="103" font-family="Instrument Serif, Georgia, serif" font-size="34" fill="#3a1c14">Fresh coffee,</text><text x="42" y="135" font-family="Instrument Serif, Georgia, serif" font-size="34" fill="#3a1c14">on your schedule</text><g transform="translate(300 118)"><path d="M-30-16h54q-2 40-20 40h-14q-18 0-20-40z" fill="#c8553d"/><path d="M22-10c20-4 22 24-6 24" fill="none" stroke="#c8553d" stroke-width="6"/></g><g fill="#fff"><rect x="24" y="186" width="102" height="48" rx="11"/><rect x="139" y="186" width="102" height="48" rx="11"/><rect x="254" y="186" width="102" height="48" rx="11"/></g><g fill="#c8553d"><rect x="36" y="200" width="44" height="8" rx="4"/><rect x="151" y="200" width="60" height="8" rx="4"/><rect x="266" y="200" width="38" height="8" rx="4"/></g>` },
  { id: 'repo', name: 'Your code', gives: ['accent', 'ink', 'paper'], say: '<code>tokens.css</code> and <code>tailwind.config.ts</code> give you <code>accent</code>, <code>ink</code> and <code>paper</code>, Inter for text, and six steps of space.',
    art: `<rect width="380" height="250" fill="#231c33"/><g font-family="JetBrains Mono, monospace" font-size="15">${[['--accent', '#C8553D', '#ff8a6b'], ['--ink', '#221C18', '#b9a7ff'], ['--paper', '#FBF7F1', '#ffe7a6'], ['--space', '4 8 12 16 28 56', '#7ee0b0'], ['--text', 'Inter', '#8fd3ff']].map(([a, b, c], i) => `<text x="26" y="${76 + i * 32}" fill="#efe9ff">${a}: <tspan fill="${c}">${b}</tspan>;</text><rect x="334" y="${64 + i * 32}" width="15" height="15" rx="4" fill="${i < 3 ? b : c}"/>`).join('')}</g><text x="26" y="36" font-size="13" ${S} font-weight="500" fill="#9f95bb">tokens.css</text>` },
  { id: 'shots', name: 'Screenshots', gives: ['sage'], say: 'Three pictures of the old checkout give you <code>sage</code>, and two rules: one accent per screen, generous room around prices.',
    art: `<rect width="380" height="250" fill="#e9efe2"/>${[[24, -5, '#8a9a7b'], [140, 3, '#b9c9a5'], [250, -2, '#6f8360']].map(([x, r, f], i) => `<g transform="translate(${x} 34) rotate(${r} 54 90)"><rect width="108" height="182" rx="14" fill="#fff"/><rect x="9" y="9" width="90" height="${66 + i * 12}" rx="8" fill="${f}"/><rect x="9" y="${90 + i * 10}" width="58" height="8" rx="4" fill="#4b5a40"/><rect x="9" y="150" width="90" height="22" rx="11" fill="${f}"/></g>`).join('')}` },
];
/** The jars, from the left. */
const JARS = [['sage', '#8a9a7b', 'sage'], ['soft', '#f0b8a2', 'soft'], ['accent', '#d2553a', 'accent'], ['ink', '#2c211c', 'ink'], ['paper', '#fbf3e6', 'paper'], ['letters', '#fff', 'type']];
const LETTERS = [['A', 14, 74, -14], ['g', 46, 82, 10], ['R', 66, 70, 22], ['a', 24, 48, 16], ['&amp;', 54, 50, -18], ['e', 78, 46, 8], ['k', 12, 26, -8], ['Q', 40, 22, 12], ['s', 72, 22, -20]];
const jar = ([id, hex, name], i) => `<div class="wr__j" data-jar="${id}" style="--c:${hex};--s:${i < 3 ? -1 : 1};--n:${i < 3 ? 2 - i : i - 3}"><i class="wr__run"></i><i class="wr__pour"></i><span class="wr__glass">${id === 'letters' ? `<svg viewBox="0 0 100 100">${LETTERS.map(([c, x, y, r], k) => `<text x="${x}" y="${y}" font-size="34" font-family="${k % 2 ? 'Inter, sans-serif' : 'Instrument Serif, Georgia, serif'}" font-weight="${k % 2 ? 600 : 400}" fill="#3a1c14" transform="rotate(${r} ${x} ${y})" style="--i:${9 - k}">${c}</text>`).join('')}</svg>` : '<em></em>'}</span><b>${name}</b></div>`;
const sheet = (cls) => `<div class="wr__cut ${cls}"><div class="wr__sheet">${SOURCES.map((x, i) => `<svg viewBox="0 0 380 250" data-art="${x.id}"${i ? ' hidden' : ''}>${x.art}</svg>`).join('')}</div></div>`;

export const html = `<div class="wr">
  <div class="wr__in" aria-hidden="true"><i class="wr__gut"></i>${sheet('wr__cut--in')}${sheet('wr__cut--out')}
    <div class="wr__m"><i class="wr__post"></i><i class="wr__post wr__post--r"></i><i class="wr__roll"></i><i class="wr__roll wr__roll--b"></i><svg class="wr__crank" viewBox="-70 -70 140 140"><circle r="16" fill="#1d3a5f"/><path d="M0 0V-52" stroke="#1d3a5f" stroke-width="13" stroke-linecap="round"/><rect x="-9" y="-70" width="18" height="38" rx="9" fill="#ff7a4d"/></svg></div>
    ${JARS.map(jar).join('')}<i class="wr__floor"></i></div>
  <div class="dsk" role="group" aria-label="What goes in">${SOURCES.map((x, i) => `<button type="button" aria-pressed="${!i}">${x.name}</button>`).join('')}</div>
  <p class="ds-say wr__say ed-reserve"><span aria-live="polite">${SOURCES[0].say}</span>${reserveHTML(SOURCES.map((x) => x.say))}</p>
</div>`;

export function mount(host) {
  const el = host.querySelector('.wr'), $$ = (s) => [...el.querySelectorAll(s)], buttons = $$('.dsk button'), jars = Object.fromEntries($$('[data-jar]').map((j) => [j.dataset.jar, j])), sheets = $$('.wr__sheet'), rolls = $$('.wr__roll'), crank = el.querySelector('.wr__crank'), say = el.querySelector('.wr__say span');
  let now = 0, start = 0, used = false, seen = new Set(), wet = false, api = null;
  const fill = (id, on) => { jars[id].classList.toggle('is-full', on); };
  function put(i, by) {
    if (by) used = true; if (!by && i === 0 && seen.size) { seen.clear(); Object.keys(jars).forEach((id) => fill(id, false)); }
    now = i; start = api ? api.t : 0; wet = false; seen.add(i); press(buttons, i); say.innerHTML = SOURCES[i].say; Object.values(jars).forEach((j) => j.classList.remove('is-wet'));
    $$('[data-art]').forEach((a) => a.toggleAttribute('hidden', a.dataset.art !== SOURCES[i].id));
    if (STILL) SOURCES.slice(0, i + 1).forEach((x) => x.gives.forEach((id) => fill(id, true)));
  }
  const at = (k) => { const y = k < 0.15 ? 0 : Math.min(1, (k - 0.15) / 1.9), turn = y * 560; sheets.forEach((s) => { s.style.transform = `translateY(${(y * 100).toFixed(2)}%)`; }); rolls.forEach((r) => r.style.setProperty('--turn', `${turn.toFixed(1)}px`)); crank.style.transform = `rotate(${(turn * 1.4).toFixed(1)}deg)`; };
  api = timeline({ el, still: 1.4, frame(t) {
    const k = t - start; at(STILL ? 1.3 : k); if (STILL) return;
    if (k > 0.4 && !wet) { wet = true; SOURCES[now].gives.forEach((id) => { fill(id, false); jars[id].classList.add('is-wet'); void jars[id].offsetWidth; fill(id, true); }); }
    if (k > 2.5) SOURCES[now].gives.forEach((id) => jars[id].classList.remove('is-wet'));
    if (!used && k > (now === 2 ? 5 : 2.9)) put((now + 1) % SOURCES.length);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { put(i, true); api.redraw(); }; });
  if (STILL) { SOURCES.forEach((x) => x.gives.forEach((id) => fill(id, true))); at(1.3); }
}
