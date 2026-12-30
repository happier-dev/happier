// The Studio as the app draws it, with a poster on its canvas. Take the pen and circle something: the agent beside the canvas reads what
// you mean from the mark and changes it. Select, Comment and the layers work too, and the same editor fits beside a session.
import { say as auiSay, you as auiYou } from '../../engines/aui.js';
import { mark } from '../markup.js';
import { STILL, clamp, press, timeline } from '../scene.js';
import { swim } from './works.js';

const ico = (d, s = 18) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  panel: ico('<rect x="4" y="5" width="16" height="14" rx="2.5"/><path d="M9.5 5v14"/>'), down: ico('<path d="m7 10 5 5 5-5"/>', 14), undo: ico('<path d="M8.5 5 4.5 9l4 4M5 9h9a5 5 0 0 1 0 10h-3"/>', 17), redo: ico('<path d="m15.5 5 4 4-4 4M19 9h-9a5 5 0 0 0 0 10h3"/>', 17),
  spark: ico('<path d="M12 4c.8 5 3 7.2 8 8-5 .8-7.2 3-8 8-.8-5-3-7.2-8-8 5-.8 7.2-3 8-8z"/>', 16), share: ico('<path d="M12 15V4M8 7.5 12 4l4 3.5M5 13v5.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V13"/>', 16), code: ico('<path d="m8.5 7.5-4.5 4.5 4.5 4.5M15.5 7.5 20 12l-4.5 4.5"/>', 16),
  select: ico('<path d="M6 4.5 18.5 11l-5.7 1.7L10.5 18.5z"/>'), hand: ico('<path d="M8 12V6.5a1.5 1.5 0 0 1 3 0V11M11 10.5V5a1.5 1.5 0 0 1 3 0v5.5M14 10.5V6.5a1.5 1.5 0 0 1 3 0V14a6 6 0 0 1-6 6h-.6a5 5 0 0 1-4.1-2.2L4 14.5a1.4 1.4 0 0 1 2.2-1.7L8 14.5"/>'), frame: ico('<path d="M8 4v16M16 4v16M4 8h16M4 16h16"/>'), text: ico('<path d="M6 7V5h12v2M12 5v14M10 19h4"/>'), plus: ico('<path d="M12 5v14M5 12h14"/>'), draw: ico('<path d="M5 19l1-4L16.5 4.5l3 3L9 18z"/>'), comment: ico('<path d="M12 4.5a7.5 7.5 0 1 1-3.7 14L4.5 19.5l1-3.8A7.5 7.5 0 0 1 12 4.5z"/>'),
  up: ico('<path d="M12 19V5M6 11l6-6 6 6"/>', 16), eye: ico('<rect x="5" y="5" width="14" height="14" rx="2.5"/>', 15), hash: ico('<path d="M8.5 4v16M15.5 4v16M4 8.5h16M4 15.5h16"/>', 14),
};
/** What can be circled: the note that goes with the mark, what comes back, and where the pen draws it (in the poster, 600 by 800). */
const LAYERS = [
  { id: 'moon', name: 'Moon', note: 'Make the moon huge', done: 'The moon fills half the sky.', at: [404, 236, 166, 158] },
  { id: 'swimmer', name: 'Swimmer', note: 'She needs a friend', done: 'Two swimmers now, a yellow cap behind.', at: [262, 560, 190, 92] },
  { id: 'title', name: 'Title', note: 'Louder', done: 'The title runs across the poster, in yellow.', at: [216, 196, 236, 186] },
  { id: 'water', name: 'Water', note: 'Warmer, like the last light', done: 'Sky and water take the colours of a sunset.', at: [150, 520, 160, 76] },
  { id: 'date', name: 'Date', note: 'Nobody will see the date', done: 'The date is on a ticket of its own.', at: [218, 722, 220, 76] },
];
const layer = (id) => LAYERS.find((x) => x.id === id);
const SAY = { draw: 'Circle something on the poster, or watch.', select: 'Press a part of the poster, and ask for a change.', comment: 'Press a part of the poster to pin a note to it.' };
const tool = (id, name, on) => `<button type="button" aria-pressed="${on}" data-tool="${id}" aria-label="${name}" title="${name}">${I[id]}</button>`;

export const html = `<div class="st" data-tool="draw" data-view="studio">
  <div class="st__w">
    <div class="st__h"><span class="st__i" aria-hidden="true">${I.panel}</span><b>Night swim</b><i class="st__v" aria-hidden="true">${I.down}</i><button type="button" class="st__i" data-undo aria-label="Undo" disabled>${I.undo}</button><span class="st__i is-dim" aria-hidden="true">${I.redo}</span><small>Revision <b>12</b></small><em aria-hidden="true"><span>${I.spark}Edit with an agent</span><span>${I.share}Share</span><span>Play</span><strong>${I.code}Export / Code</strong></em></div>
    <div class="st__m">
      <div class="st__l"><p class="st__seg" aria-hidden="true"><b>Layers</b><span>Comments <i data-count>2</i></span></p><p class="st__cap" aria-hidden="true">Layers</p><p class="st__f" aria-hidden="true">${I.hash}Poster</p><ul>${LAYERS.map((x) => `<li><button type="button" data-layer="${x.id}">${x.id === 'title' || x.id === 'date' ? I.text.replace('width="18" height="18"', 'width="14" height="14"') : I.eye}${x.name}</button></li>`).join('')}</ul></div>
      <div class="st__s" aria-hidden="true"><p class="st__sh">${mark('claude')}<b>Summer programme</b></p>${auiYou('A poster for the night swim. Follow our brand rules.')}${auiSay('It is open beside us. Circle what you’d like to change, and I’ll do it here.')}</div>
      <div class="st__c"><p class="st__n" aria-hidden="true">${I.hash}<b>Poster</b>600</p><div class="st__p">${swim()}<svg class="st__ink" viewBox="0 0 600 800" aria-hidden="true"><path/></svg><i class="st__pick" aria-hidden="true"></i></div>
        <p class="st__note" aria-hidden="true"><i></i><b>1 mark</b><span></span><em>${I.up}Send</em></p>
        <div class="st__t" role="group" aria-label="Canvas tools">${tool('select', 'Select', false)}<span aria-hidden="true">${I.hand}</span><span aria-hidden="true">${I.frame}</span><span aria-hidden="true">${I.text}</span><span aria-hidden="true">${I.plus}</span>${tool('draw', 'Draw', true)}${tool('comment', 'Comment', false)}<small aria-hidden="true">50%</small></div></div>
      <div class="st__a"><p class="st__ah">${mark('claude')}<span><b>Side Chat</b><small>Pinned to Night swim</small></span></p><div class="st__feed" aria-live="polite"></div><p class="st__in"><span>Ask about this design…</span><button type="button" data-ask aria-label="Send">${I.up}</button></p></div>
    </div>
  </div>
  <div class="dsk" role="group" aria-label="Where the editor is open"><button type="button" aria-pressed="true" data-view="studio">In Studio</button><button type="button" aria-pressed="false" data-view="session">Beside a session</button></div>
</div>`;

export function mount(host) {
  const el = host.querySelector('.st'), $ = (s) => el.querySelector(s), $$ = (s) => [...el.querySelectorAll(s)], poster = $('.st__p'), art = $('.dw--swim'), ink = $('.st__ink path'), feed = $('.st__feed'), note = $('.st__note'), pick = $('.st__pick'), ask = $('.st__in'), undo = $('[data-undo]'), rev = $('.st__h small b'), views = $$('[data-view]').slice(1);
  let toolNow = 'draw', done = [], chosen = null, waiting = [], used = false, pins = 2, turn = -1, from = 0;
  const later = (fn, ms) => waiting.push(setTimeout(fn, STILL ? 0 : ms)), calm = () => { waiting.forEach(clearTimeout); waiting = []; };
  const talk = (x, state) => { feed.innerHTML = x ? `<p class="st__ctx">${x.how === 'mark' ? 'Marked' : 'Selected'}, ${x.name}</p><p class="st__you">${x.note}</p>${state === 'done' ? `<p class="st__re">${mark('claude')}<span>${x.done}</span></p>` : '<p class="st__re is-busy"><i></i><i></i><i></i></p>'}` : `<p class="st__re">${mark('claude')}<span>${SAY[toolNow]}</span></p>`; };
  const paint = () => { LAYERS.forEach((x) => art.classList.toggle(`is-${x.id}`, done.includes(x.id))); undo.disabled = !done.length; rev.textContent = String(12 + done.length); };
  const mine = (id) => $$('[data-layer]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.layer === id)));
  const region = (id) => { const [x, y, rx, ry] = layer(id).at; return [x - rx, y - ry, rx * 2, ry * 2]; };
  const outline = (id) => { pick.hidden = !id; if (id) { const [x, y, w, h] = region(id); pick.style.cssText = `left:${Math.max(0, x / 6)}%;top:${Math.max(0, y / 8)}%;width:${Math.min(w, 600 - Math.max(0, x)) / 6}%;height:${Math.min(h, 800 - Math.max(0, y)) / 8}%`; } };
  const clear = () => { calm(); ink.setAttribute('d', ''); note.classList.remove('is-on'); outline(null); chosen = null; ask.classList.remove('is-on'); ask.firstElementChild.textContent = 'Ask about this design…'; };
  /** The agent has the mark and the note: it answers, and the poster changes. */
  const send = (id, how) => { const x = { ...layer(id), how }; note.classList.remove('is-on'); ask.classList.remove('is-on'); ask.firstElementChild.textContent = 'Ask about this design…'; talk(x); later(() => { if (!done.includes(id)) done.push(id); paint(); talk(x, 'done'); ink.setAttribute('d', ''); outline(null); }, 650); };
  const marked = (id, wait) => { mine(id); note.querySelector('span').textContent = layer(id).note; note.classList.add('is-on'); later(() => send(id, 'mark'), wait); };
  const choose = (id) => { clear(); chosen = id; mine(id); outline(id); ask.classList.add('is-on'); ask.firstElementChild.textContent = layer(id).note; };
  const setTool = (t) => { clear(); toolNow = t; el.dataset.tool = t; $$('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === t))); talk(null); };
  /** What a mark or a press means: the part of the poster it lies on. */
  const meant = (x, y) => (y > 650 ? 'date' : y > 500 && x > 90 && x < 480 ? 'swimmer' : y > 440 ? 'water' : x > 390 ? 'moon' : 'title');
  const at = (e) => { const r = poster.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * 600, ((e.clientY - r.top) / r.height) * 800]; };

  poster.addEventListener('pointerdown', (e) => {
    if (e.button) return; const [x, y] = at(e); if (!used) { used = true; } clear();
    if (toolNow === 'select') return choose(meant(x, y));
    if (toolNow === 'comment') { const id = meant(x, y), pin = document.createElement('b'); pin.className = 'st__pin'; pin.textContent = String(++pins - 2); pin.style.cssText = `left:${x / 6}%;top:${y / 8}%`; poster.append(pin); const all = $$('.st__pin'); if (all.length > 4) all[0].remove(); $('[data-count]').textContent = String(pins); mine(id); feed.innerHTML = `<p class="st__ctx">Pinned to ${layer(id).name}</p><p class="st__re"><span>Everybody on the design sees it on the canvas and under Comments.</span></p>`; return; }
    e.preventDefault(); const pts = [[x, y]]; let d = `M${x.toFixed(0)} ${y.toFixed(0)}`;
    const move = (m) => { const q = at(m); if (Math.hypot(q[0] - pts.at(-1)[0], q[1] - pts.at(-1)[1]) < 6) return; pts.push(q); d += `L${q[0].toFixed(0)} ${q[1].toFixed(0)}`; ink.setAttribute('d', d); };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]), mid = (v) => (Math.min(...v) + Math.max(...v)) / 2; if (pts.length < 3) { const [a, b] = pts[0]; ink.setAttribute('d', loopPath(a, b, 60, 50)); } marked(meant(mid(xs), mid(ys)), 1100); };
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  });
  $$('[data-tool]').forEach((b) => { if (b.tagName === 'BUTTON') b.onclick = () => { used = true; setTool(b.dataset.tool); }; });
  $$('[data-layer]').forEach((b) => { b.onclick = () => { used = true; if (toolNow !== 'select') setTool('select'); choose(b.dataset.layer); }; });
  $('[data-ask]').onclick = () => { used = true; const id = chosen || LAYERS.find((x) => !done.includes(x.id))?.id || 'moon'; if (!chosen) choose(id); send(id, chosen === id ? 'pick' : 'mark'); };
  undo.onclick = () => { used = true; clear(); const id = done.pop(); paint(); feed.innerHTML = `<p class="st__ctx">Undone, ${layer(id).name}</p><p class="st__re"><span>It is back as it was. The other changes stay.</span></p>`; };
  views.forEach((b, i) => { b.onclick = () => { used = true; el.dataset.view = b.dataset.view; press(views, i); }; });

  // By itself: the pen goes from one part to the next, until you take over.
  talk(null);
  timeline({ el, frame(t) {
    if (used || STILL) return; const n = Math.floor((t - 0.4) / 3.6), k = t - 0.4 - n * 3.6; if (n < 0) return;
    if (n !== turn) { turn = n; clear(); if (n % (LAYERS.length + 1) === 0 && n) { done = []; paint(); talk(null); from = -1; return; } from = n % (LAYERS.length + 1) - (n >= LAYERS.length + 1 ? 1 : 0); }
    const x = LAYERS[from]; if (!x) return;
    if (k < 0.75) ink.setAttribute('d', loopPath(...x.at, k / 0.7)); else if (!note.classList.contains('is-on') && !waiting.length) marked(x.id, 800);
  } });
  if (STILL) { done = ['moon']; paint(); talk({ ...LAYERS[0], how: 'mark' }, 'done'); }
}
/** A circle the way a hand draws it: not quite round, and its end runs past its start. */
function loopPath(x, y, rx, ry, k = 1) { const n = Math.max(2, Math.round(clamp(k) * 40)); let d = ''; for (let i = 0; i <= n; i++) { const a = -2.1 + (i / 40) * 6.9, r = 1 + 0.05 * Math.sin(a * 2 + 1) - (i / 40) * 0.05; d += `${i ? 'L' : 'M'}${(x + Math.cos(a) * rx * r).toFixed(0)} ${(y + Math.sin(a) * ry * r).toFixed(0)}`; } return d; }
