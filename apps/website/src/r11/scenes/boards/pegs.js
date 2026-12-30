// A workshop wall made of pegboard, as wide as the screen, and the app's own widgets hanging on it. Its holes are the grid a board snaps
// to. Take a part from the shelf below and it swings into place and wakes up; drag it, or move it with the arrow keys. "Ask Claude"
// puts the whole wall in order, and Undo puts it back.
import { mark } from '../markup.js';
import { STILL, hash, timeline } from '../scene.js';
import { PARTS, glyph, wake, widget } from './parts.js';

const TALL = 4, ROWS = 9, HOLE = 50, part = (id) => PARTS.find((p) => p.id === id);
/** How the wall looks before a script runs: tidy, on 24 holes. */
const START = [['limits', 0, 0], ['summary', 8, 0], ['daily', 14, 0], ['psessions', 1, 4], ['mine-p95', 9, 4], ['plan', 15, 4]];
const X = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const card = (p, c, r, live) => `<article class="wg" tabindex="0" data-w="${p.id}"${live ? ' data-live' : ''} style="--w:${p.w};--c:${c};--r:${r}" aria-label="${p.name}. Arrow keys move it, Delete takes it down.">${widget(p, `<button type="button" aria-label="Take ${p.name} down">${X}</button>`)}</article>`;
const HINT = '<b>Take a part from the shelf.</b> It shows your own data before you add it, and it stays where you put it.', TIDY = '<b>Claude put it in order.</b> Not what you had in mind? Undo.';
const LINES = [HINT, TIDY, ...PARTS.map((p) => `<b>${p.name}.</b> ${p.says}`)];

export const html = `<div class="pg"><div class="pg__w" style="--cols:24">${START.map(([id, c, r]) => card(part(id), c, r, true)).join('')}<i class="pg__h" hidden></i></div>
  <div class="pg__s"><ul aria-label="Widgets to add">${PARTS.map((p) => `<li><button type="button" data-p="${p.id}" aria-pressed="${START.some(([id]) => id === p.id)}">${glyph(p.icon, 15)}${p.name}</button></li>`).join('')}</ul></div>
  <div class="pg__k"><button type="button" class="go">${mark('claude')}<span>Ask Claude to tidy up</span></button><p aria-live="polite">${LINES.map((l, i) => `<span${i ? '' : ' data-on'}>${l}</span>`).join('')}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.pg'), wall = el.querySelector('.pg__w'), ghost = el.querySelector('.pg__h'), tray = el.querySelector('.pg__s ul'), ask = el.querySelector('.go'), askText = ask.querySelector('span'), lines = [...el.querySelectorAll('.pg__k p span')];
  /** id → { c, r, w, el }, in holes from the left edge of the grid. */
  const up = new Map(); let cols = 24, rows = ROWS, hole = HOLE, before = null, touched = false, act = 0;
  const say = (text) => lines.forEach((l, i) => l.toggleAttribute('data-on', LINES[i] === text));
  const free = (id, c, r, w) => c >= 0 && r >= 0 && c + w <= cols && r + TALL <= rows && [...up].every(([o, p]) => o === id || c + w <= p.c || p.c + p.w <= c || r + TALL <= p.r || p.r + TALL <= r);
  const put = (id, c, r) => { const p = up.get(id); p.c = c; p.r = r; p.el.style.setProperty('--c', c); p.el.style.setProperty('--r', r); };
  const nearest = (id, c, r, w) => { let best = null, near = 1e9; for (let y = 0; y <= rows - TALL; y++) for (let x = 0; x <= cols - w; x++) { const d = (x - c) ** 2 + (y - r) ** 2; if (d < near && free(id, x, y, w)) { near = d; best = [x, y]; } } return best; };
  const width = (p) => Math.min(p.w, cols);
  const undoes = (on) => { before = on; askText.textContent = on ? 'Undo' : 'Ask Claude to tidy up'; ask.toggleAttribute('data-undo', !!on); };
  /** Where everything goes when it is in order: rows from the top, each in the middle of the wall. Null when it can't all fit. */
  function order(list) {
    const deep = Math.floor(rows / TALL), sorted = [...list].sort((a, b) => b[1] - a[1]);
    for (const each of [Math.ceil(list.length / deep), 99]) {
      const lines = []; const ok = sorted.every(([id, w]) => { let l = lines.find((x) => x.sum + w <= cols && x.ids.length < each); if (!l) { if (lines.length === deep) return false; lines.push(l = { ids: [], sum: 0 }); } l.ids.push([id, w]); l.sum += w; return true; });
      if (ok) return lines.flatMap((l, r) => { let c = Math.floor((cols - l.sum) / 2); return l.ids.map(([id, w]) => { c += w; return [id, c - w, r * TALL]; }); });
    }
    return null;
  }
  const all = () => [...up].map(([id, p]) => [id, p.w]);
  /** Hangs a part near a place, or somewhere that looks like a person did it. When there is no gap, the others move up first, and on a full wall the oldest comes down. */
  function hang(id, at) {
    const p = part(id), w = width(p), n = up.size; let spot = nearest(id, ...(at || [Math.round(hash(n, 3) * (cols - w)), Math.round(hash(n, 8) * (rows - TALL))]), w);
    if (!spot) { let room = order([...all(), [id, w]]); while (!room) { down(up.keys().next().value); room = order([...all(), [id, w]]); } room.forEach(([o, c, r]) => { if (o === id) spot = [c, r]; else put(o, c, r); }); }
    ghost.insertAdjacentHTML('beforebegin', card(p, ...spot)); const node = ghost.previousElementSibling; node.style.setProperty('--w', w); up.set(id, { c: spot[0], r: spot[1], w, el: node });
    tray.querySelector(`[data-p="${id}"]`).setAttribute('aria-pressed', 'true'); undoes(null); node.classList.add('is-new'); setTimeout(() => wake(node, STILL), STILL ? 0 : 260); return node;
  }
  function down(id) { up.get(id)?.el.remove(); up.delete(id); tray.querySelector(`[data-p="${id}"]`).setAttribute('aria-pressed', 'false'); undoes(null); }
  function tidy() { const was = [...up].map(([id, p]) => [id, p.c, p.r]), next = order(all()); if (!next || !was.length) return; next.forEach((p) => put(...p)); undoes(was); say(TIDY); }
  /** The wall has as many holes as fit. What hangs there keeps its place, or the nearest one. */
  function measure() {
    const W = wall.clientWidth, phone = innerWidth < 820; hole = phone ? (W - 28) / 8 : HOLE; cols = phone ? 8 : Math.floor((W - 48) / HOLE / 2) * 2; rows = phone ? 12 : ROWS;
    wall.style.setProperty('--hole', `${hole}px`); wall.style.setProperty('--cols', cols); wall.style.setProperty('--rows', rows);
    const kept = [...up]; up.clear(); kept.forEach(([id, p]) => { const w = width(part(id)), spot = nearest(id, p.c, p.r, w); if (spot) { p.w = w; p.el.style.setProperty('--w', w); up.set(id, p); put(id, ...spot); } else { p.el.remove(); tray.querySelector(`[data-p="${id}"]`).setAttribute('aria-pressed', 'false'); } });
  }
  wall.querySelectorAll('article').forEach((n) => { if (STILL) { const [id, c, r] = START.find(([i]) => i === n.dataset.w); up.set(id, { c, r, w: part(id).w, el: n }); } else { n.remove(); tray.querySelector(`[data-p="${n.dataset.w}"]`).setAttribute('aria-pressed', 'false'); } });
  measure(); let timer = 0, wide = innerWidth; addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => { if (innerWidth !== wide) { wide = innerWidth; measure(); } }, 150); });

  // Dragging: from the shelf onto the wall, or along it.
  let drag = null; const at = (e) => { const b = wall.getBoundingClientRect(); return [Math.round((e.clientX - b.left - (b.width - cols * hole) / 2 - drag.dx) / hole), Math.round((e.clientY - b.top - parseFloat(getComputedStyle(wall).paddingTop) - drag.dy) / hole)]; };
  const begin = (e, id, node) => { const b = node.getBoundingClientRect(); drag = { id, node, dx: e.clientX - b.left, dy: e.clientY - b.top, x: e.clientX, y: e.clientY, c: up.get(id).c, r: up.get(id).r }; node.classList.add('is-drag'); touched = true; };
  const move = (e) => {
    if (drag?.tile) { if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 8) return; const { id, tile } = drag; const b = wall.getBoundingClientRect(); const node = hang(id, [Math.round((e.clientX - b.left - (b.width - cols * hole) / 2) / hole) - 3, rows]); drag = null; tile.dataset.dragged = ''; begin(e, id, node); drag.dx = 60; drag.dy = 24; const n = node.getBoundingClientRect(); drag.x = n.left + 60; drag.y = n.top + 24; }
    if (!drag) return; e.preventDefault(); const p = up.get(drag.id), spot = nearest(drag.id, ...at(e), p.w); drag.spot = spot;
    drag.node.style.translate = `${e.clientX - drag.x}px ${e.clientY - drag.y}px`; ghost.hidden = !spot; if (spot) ghost.style.cssText = `--w:${p.w};--c:${spot[0]};--r:${spot[1]}`;
  };
  const drop = () => { if (!drag) return; const { node, id, spot, tile } = drag; drag = null; if (tile) return; node.classList.remove('is-drag', 'is-new'); node.style.translate = ''; ghost.hidden = true; if (spot) { put(id, ...spot); undoes(null); } void node.offsetWidth; node.classList.add('is-new'); };
  wall.addEventListener('pointerdown', (e) => { const n = e.target.closest('article'); if (!n || e.button || e.target.closest('button') || (e.pointerType === 'touch' && !e.target.closest('header'))) return; begin(e, n.dataset.w, n); n.focus({ preventScroll: true }); });
  tray.addEventListener('pointerdown', (e) => { const b = e.target.closest('button'); if (b && !e.button && e.pointerType !== 'touch' && !up.has(b.dataset.p)) { e.preventDefault(); drag = { tile: b, id: b.dataset.p, x: e.clientX, y: e.clientY }; } });
  addEventListener('pointermove', move, { passive: false }); addEventListener('pointerup', drop); addEventListener('pointercancel', drop);

  tray.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; if ('dragged' in b.dataset) { delete b.dataset.dragged; return; } touched = true; const p = part(b.dataset.p); if (up.has(p.id)) { down(p.id); say(HINT); } else { hang(p.id); say(`<b>${p.name}.</b> ${p.says}`); } });
  wall.addEventListener('click', (e) => { const b = e.target.closest('article button'); if (b) { touched = true; down(b.closest('article').dataset.w); } });
  wall.addEventListener('keydown', (e) => { const n = e.target.closest('article'); if (!n || e.target !== n) return; const id = n.dataset.w, p = up.get(id), d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (d) { e.preventDefault(); touched = true; undoes(null); if (free(id, p.c + d[0], p.r + d[1], p.w)) put(id, p.c + d[0], p.r + d[1]); } else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); touched = true; down(id); tray.querySelector(`[data-p="${id}"]`).focus(); } });
  ask.onclick = () => { touched = true; if (before) { const was = before; was.forEach(([id, c, r]) => up.has(id) && put(id, c, r)); undoes(null); say(HINT); } else tidy(); };

  // By itself: five parts go up, a bit crooked, and Claude puts them in order.
  const FIRST = ['limits', 'summary', 'mine-p95', 'psessions', 'daily', 'vitals', 'plan'].slice(0, cols > 30 ? 7 : cols > 8 ? 5 : 2), PLAY = [...FIRST.map((id, i) => [0.4 + i * 0.55, () => hang(id)]), [FIRST.length * 0.55 + 2.2, tidy], [10, () => { const p = part('fleet'); hang(p.id); say(`<b>${p.name}.</b> ${p.says}`); }], [13, tidy]];
  timeline({ el: wall, frame(t) { if (STILL || touched) return; while (act < PLAY.length && t > PLAY[act][0]) PLAY[act++][1](); } });
}
