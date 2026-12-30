// A record shop, one bin for each kind of thing you can keep, from edge to edge. Flick through a bin, or type a name: the right sleeve
// comes to the front of its bin and jumps out. Everything under it is what the app's own library knows about each one.
import { icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, timeline } from '../scene.js';
import { thing } from './things.js';

/** [name, picture, sleeve colour, who saved it, when, size, kind if it isn't the bin's] */
const YOU = 'Saved by you', AGENT = 'Saved by agent session', FROM = (who) => `Shared with you by ${who}`;
const BINS = [
  ['Documents &amp; files', 'Document', [['Opening party', 'doc', '#c9563f', YOU, '1 hour ago', '14 KB'], ['Payment retries runbook', 'list', '#4f7fae', FROM('Support'), '3 hours ago', '22 KB'], ['round.ts', 'code', '#6f63b8', 'From src/cart/round.ts', '3 hours ago', '2 KB', 'TypeScript'], ['Price list', 'table', '#6b8f62', 'From docs/prices.csv', 'yesterday', '6 KB', 'File'], ['The way to the shop', 'map', '#d39a3c', AGENT, '2 days ago', '340 KB', 'Image']]],
  ['Widgets &amp; apps', 'Widget', [['Pizza for everyone', 'app', '#d98a35', AGENT, '2 hours ago', '41 KB', 'App'], ['What sells when', 'chart', '#35506f', YOU, 'yesterday', '9 KB'], ['Shop wallpaper', 'picture', '#93683f', AGENT, 'last week', '88 KB']]],
  ['Boards', 'Board', [['Opening week', 'board', '#4d8a7b', YOU, 'today', '6 KB'], ['Payments', 'board', '#b2574b', FROM('Payments'), 'yesterday', '6 KB'], ['Shop at a glance', 'board', '#54709e', YOU, 'last week', '5 KB']]],
  ['Prompts', 'Prompt', [['Release reviewer', 'prompt', '#8a6cc0', YOU, '3 days ago', '3 KB'], ['Answer a customer', 'prompt', '#d07a52', FROM('Priya'), 'last week', '2 KB'], ['Short and kind', 'prompt', '#4e8c9a', YOU, 'last month', '1 KB']]],
  ['Workflows', 'Workflow', [['Nightly dependency check', 'flow2', '#2f6b5a', FROM('Platform'), 'last week', '5 KB'], ['From order to oven', 'flow2', '#c28a2e', YOU, 'last week', '4 KB'], ['Monday report', 'flow2', '#5b62a8', YOU, 'last month', '4 KB']]],
  ['Roles', 'Role', [['Security reviewer', 'role', '#a34a5e', FROM('Platform'), 'last week', '2 KB'], ['Proofreader', 'role', '#577a4c', YOU, 'last week', '2 KB'], ['Shopkeeper', 'role', '#c4853f', YOU, 'last month', '2 KB']]],
  ['Presets', 'Preset', [['Codex on build-vps', 'preset', '#3e6f98', YOU, '2 weeks ago', '1 KB'], ['Claude on the laptop', 'preset', '#b8653d', YOU, '2 weeks ago', '1 KB'], ['Quick fixes', 'preset', '#7a7a3e', FROM('Jonas'), 'last month', '1 KB']]],
  ['Memory', 'Memory', [['Payments conventions', 'memory', '#6d5aa6', AGENT, 'last week', '4 KB'], ['How we write', 'memory', '#3f8a86', YOU, 'last month', '3 KB'], ['Shop facts', 'memory', '#b7485a', AGENT, 'last month', '2 KB']]],
];
const GLYPH = { board: 'table', prompt: 'chat', flow2: 'workflow', role: 'user', preset: 'sliders', memory: 'book' };
const sleeve = ([name, art, hue], k) => `<li style="--r:${k};--hue:${hue}"><button type="button"${k ? ' disabled' : ''}><b>${name}</b><i>${GLYPH[art] ? icon(GLYPH[art], 62) : thing(art)}</i></button></li>`;
const line = (b, k) => { const [name, , , who, when, size, kind] = BINS[b][2][k]; return `<b>${name}.</b> ${kind || BINS[b][1]}, ${who[0].toLowerCase()}${who.slice(1)}, ${when}, ${size}`; };
const SOURCES = ['Everything', 'Saved by you', 'Shared with you'], none = (q) => `No artifacts match “${q}”`, WORDS = ['pizza', 'nightly', 'way', 'release'];

export const html = `<div class="bn"><div class="bn__f"><label>${icon('search', 17)}<input type="search" placeholder="Search artifacts" aria-label="Search artifacts" autocomplete="off" maxlength="40"></label><div role="group" aria-label="Who saved it">${SOURCES.map((s, i) => `<button type="button" aria-pressed="${!i}">${s}</button>`).join('')}</div></div>
  <div class="bn__s"><div class="bn__b">${BINS.map(([kind, , list]) => `<section><ul>${list.map(sleeve).join('')}</ul><p><b>${kind}</b></p></section>`).join('')}</div></div>
  <p class="bn__t ed-reserve"><span aria-live="polite">${line(1, 0)}</span>${reserveHTML([line(0, 1), line(4, 0), none('something you never saved')])}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.bn'), input = el.querySelector('input'), sources = [...el.querySelectorAll('.bn__f button')], bins = [...el.querySelectorAll('section')].map((s) => [...s.querySelectorAll('li')]), text = el.querySelector('.bn__t span'), front = bins.map(() => 0);
  let out = null, held = false, source = 0, word = -1; // `out` is the sleeve that stands out of its bin
  const tell = (inner) => { if (text.innerHTML !== inner) text.innerHTML = inner; };
  const fits = (b, k) => { const who = BINS[b][2][k][3]; return !source || (source === 2) === who.startsWith('Shared'); };
  const lay = () => bins.forEach((list, b) => list.forEach((li, k) => { const r = (k - front[b] + list.length) % list.length; li.style.setProperty('--r', r); li.toggleAttribute('data-out', !!out && out[0] === b && out[1] === k); li.toggleAttribute('data-low', !fits(b, k)); li.firstElementChild.disabled = r > 0; }));
  const pull = (b, k) => { front[b] = k; out = [b, k]; lay(); tell(line(b, k)); const s = bins[b][0].closest('section'), box = el.querySelector('.bn__s'); if (box.scrollWidth > box.clientWidth + 4) box.scrollTo({ left: s.offsetLeft - (box.clientWidth - s.offsetWidth) / 2, behavior: STILL ? 'auto' : 'smooth' }); };
  const flick = (b) => { let k = front[b]; for (let i = 0; i < bins[b].length; i++) { k = (k + 1) % bins[b].length; if (fits(b, k)) break; } pull(b, k); };
  function find(q) { const want = q.trim().toLowerCase(); if (!want) { out = null; lay(); return; } for (let b = 0; b < bins.length; b++) for (let k = 0; k < bins[b].length; k++) if (fits(b, k) && BINS[b][2][k][0].toLowerCase().includes(want)) { pull(b, k); return; } out = null; lay(); tell(none(q.trim().replace(/&/g, '&amp;').replace(/</g, '&lt;'))); }
  const mine = () => { held = true; };
  bins.forEach((list, b) => list.forEach((li, k) => { li.firstElementChild.onclick = () => { mine(); if (out && out[0] === b && out[1] === k) flick(b); else pull(b, k); }; }));
  input.onfocus = () => { if (!held) { mine(); input.value = ''; } }; input.oninput = () => { mine(); find(input.value); };
  sources.forEach((s, i) => { s.onclick = () => { mine(); source = i; press(sources, i); out = null; bins.forEach((list, b) => { const k = list.findIndex((_, n) => fits(b, n)); if (k >= 0) front[b] = k; }); if (input.value.trim()) find(input.value); else lay(); }; });
  pull(1, 0); if (STILL) input.value = 'pizza';
  timeline({ el, frame(t) {
    if (STILL || held) return; const at = (t + 3.1) / 3.2, i = Math.floor(at), u = (at - i) * 3.2, w = WORDS[i % WORDS.length], n = Math.min(w.length, Math.floor(Math.max(0, u - 0.3) / 0.11));
    const shown = t < 0.3 ? 'pizza' : w.slice(0, n); if (input.value !== shown) input.value = shown; if (n >= 3 && word !== i) { word = i; find(w); }
  } });
}
