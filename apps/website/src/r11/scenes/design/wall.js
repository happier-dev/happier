// The canvas itself, as wide as the screen. Finished designs of every kind lie on it, and nobody has it alone: Claude draws what you asked
// for in the middle, Codex tries other colours, Maya tidies up. What is finished moves aside and stays. Pick anything up and move it.
import { mark } from '../markup.js';
import { STILL, clamp, lerp, press, timeline } from '../scene.js';
import * as works from './works.js';

/** Where everything lies: from the middle of the screen to the right, from the top down, and how wide. */
const PIECES = [
  ['chairs', -930, 26, 372, 'Museum home', 1440], ['book', -522, 40, 150, 'Cover', 640], ['lemon', -948, 306, 190, 'Label', 760], ['rain', -728, 290, 138, 'Phone', 390], ['roast', -560, 316, 206, 'Square post', 1080],
  ['jazz', 352, 26, 222, 'Record sleeve', 1000], ['vases', 610, 26, 146, 'Story', 1080], ['parts', 356, 300, 330, 'Components', 900],
];
/** What you can ask for. `at` is its place on the canvas once it is done; in the middle it is `w` wide. */
export const ASKS = [
  { id: 'swim', say: 'A poster for a night swim', label: 'Poster', px: 600, h: 800, w: 306, at: [722, 326, 172], order: ['water', 'moon', 'swimmer', 'title', 'date'] },
  { id: 'plant', say: 'An app that waters my plants', label: 'Phone', px: 390, h: 844, w: 192, at: [932, 270, 126], order: ['pot', 'leaves', 'title', 'card'] },
  { id: 'bikes', say: 'Slides: bikes beat the bus', label: 'Slide', px: 1600, h: 900, w: 620, at: [796, 26, 300], order: ['title', 'chart', 'bike'] },
];
const piece = (id, x, y, w, label, px, cls = '') => `<div class="cv__p cv__p--${id}${cls}" data-p="${id}" style="--x:${x};--y:${y};--w:${w}"><span class="cv__n">${label}<i>${px}</i></span>${works[id]()}</div>`;
const who = (id, name, agent) => `<span class="cv__c cv__c--${id}" data-c="${id}"><svg width="20" height="22" viewBox="0 0 18 20"><path d="M2 1.6 15.6 9.3 9.4 10.9 6.3 16.6z" fill="var(--who)" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg><b>${agent ? mark(agent) : ''}${name}</b></span>`;

export const html = `<div class="cv">
  <div class="cv__ask" role="group" aria-label="Ask for a design">${ASKS.map((a, i) => `<button type="button" aria-pressed="${!i}">${a.say}</button>`).join('')}</div>
  <div class="cv__in" aria-hidden="true">${PIECES.map((p) => piece(...p)).join('')}${ASKS.map((a, i) => (i ? piece(a.id, ...a.at, a.label, a.px) : piece(a.id, -a.w / 2, 26, a.w, a.label, a.px, ' is-mid'))).join('')}
    <i class="cv__sel"></i><i class="cv__line"></i>${who('claude', 'Claude', 'claude')}${who('codex', 'Codex', 'codex')}${who('maya', 'Maya')}</div>
</div>`;

/** What the other two do meanwhile, one after the other: Codex changes a colour, Maya moves a thing. */
const CHORES = [['codex', 'roast', ['--a', ['#1f7a5c', '#5b3fd6', '#d2553a']]], ['maya', 'book', [0, -16]], ['codex', 'parts', ['--a', ['#e8447f', '#0f8f7b', '#6b3df5']]], ['maya', 'jazz', [14, 12]], ['maya', 'rain', [0, 14]], ['codex', 'roast', null], ['maya', 'vases', [0, 18]], ['codex', 'parts', null]];

export function mount(stage) {
  const el = stage.querySelector('.cv'), $ = (s) => el.querySelector(s), inner = $('.cv__in'), sel = $('.cv__sel'), line = $('.cv__line'), buttons = [...el.querySelectorAll('.cv__ask button')];
  const nodes = Object.fromEntries([...el.querySelectorAll('[data-p]')].map((n) => [n.dataset.p, n])), cur = Object.fromEntries([...el.querySelectorAll('[data-c]')].map((n) => [n.dataset.c, { n, x: 0, y: 0 }]));
  let mid = 0, since = 0, drawn = -1, corner = [0, 0], chosen = false, chore = -1, choreAt = 0, held = null, turn = {}, api = null;
  const box = (node) => { const a = node.getBoundingClientRect(), b = inner.getBoundingClientRect(); return [a.left - b.left, a.top - b.top, a.width, a.height]; };
  const go = (id, x, y, k = 0.14) => { const c = cur[id]; c.x = lerp(c.x, x, k); c.y = lerp(c.y, y, k); c.n.style.transform = `translate(${c.x.toFixed(1)}px, ${c.y.toFixed(1)}px)`; };
  const put = (id, x, y, w) => { const s = nodes[id].style; s.setProperty('--x', x); s.setProperty('--y', y); s.setProperty('--w', w); };
  /** The part that is being drawn, as a selection on the canvas: its own shape inside the design, so it is right while the part still moves in. */
  const select = (node, part) => {
    const f = box(node), g = part.getBBox(), v = node.querySelector('.dw').viewBox.baseVal, k = f[2] / v.width, x0 = clamp(g.x, 0, v.width) * k, y0 = clamp(g.y, 0, v.height) * k, x1 = clamp(g.x + g.width, 0, v.width) * k, y1 = clamp(g.y + g.height, 0, v.height) * k;
    sel.style.cssText = `opacity:1;transform:translate(${f[0] + x0}px,${f[1] + y0}px);width:${x1 - x0}px;height:${y1 - y0}px`; return [f[0] + x1, f[1] + y1];
  };
  const parts = ASKS.map((a) => a.order.map((n) => nodes[a.id].querySelector(`[data-l="${n}"]`)));
  const show = (n) => parts[mid].forEach((g, i) => g.classList.toggle('is-out', i >= n));

  function ask(i) {
    ASKS.forEach((a, k) => { nodes[a.id].classList.toggle('is-mid', k === i); parts[k].forEach((g) => g.classList.remove('is-out')); if (k !== i) put(a.id, ...a.at); });
    mid = i; since = api ? api.t : 0; press(buttons, i); drawn = -1; if (!STILL) show(0); put(ASKS[i].id, -ASKS[i].w / 2, 26, ASKS[i].w);
  }
  function step(t, dt) {
    // Claude draws the middle: one part after the other, and the selection goes with it.
    const at = t - since - 0.5, n = clamp(Math.floor(at / 0.5) + 1, 0, parts[mid].length), node = nodes[ASKS[mid].id];
    if (n !== drawn) { drawn = n; show(n); if (n > 0) corner = select(node, parts[mid][n - 1]); }
    if (n > 0 && at < parts[mid].length * 0.5 + 0.5) go('claude', corner[0] - 6, corner[1] - 6, 0.24); else { sel.style.opacity = 0; const b = box(node); go('claude', b[0] + b[2] + 14, b[1] + b[3] * 0.62 + Math.sin(t * 1.3) * 5, 0.05); }
    if (!chosen && t - since > 7) ask((mid + 1) % ASKS.length);
    // The other two.
    if (chore < 0 || t - choreAt > 2) { nodes[CHORES[chore]?.[1]]?.classList.remove('is-on'); chore = (chore + 1) % CHORES.length; choreAt = t; turn.done = false; }
    const [name, id, what] = CHORES[chore], b = box(nodes[id]), k = t - choreAt;
    go(name, b[0] + b[2] * 0.7, b[1] + b[3] * 0.6, k < 0.7 ? 0.1 : 0.3); const idle = name === 'codex' ? 'maya' : 'codex'; go(idle, cur[idle].x, cur[idle].y + Math.sin(t * 1.7) * 0.3, 1);
    if (k > 0.7 && !turn.done && held !== nodes[id]) { turn.done = true; nodes[id].classList.add('is-on'); const s = nodes[id].style;
      if (name === 'codex') { const list = (what || CHORES.find((c) => c[1] === id && c[2])[2])[1], q = (turn[id] = (turn[id] ?? -1) + 1); s.setProperty('--a', list[q % list.length]); }
      else { const back = (turn[id] = !turn[id]) ? 1 : -1; s.setProperty('--x', +s.getPropertyValue('--x') + what[0] * back); s.setProperty('--y', +s.getPropertyValue('--y') + what[1] * back); } }
    line.style.opacity = name === 'maya' && k > 0.7 && k < 1.5 ? 1 : 0; if (name === 'maya' && k > 0.7) line.style.transform = `translateX(${b[0]}px)`;
  }
  for (const c of Object.values(cur)) { c.x = inner.clientWidth * (c === cur.claude ? 0.6 : c === cur.codex ? 0.3 : 0.75); c.y = c === cur.claude ? 300 : 210; c.n.style.transform = `translate(${c.x}px, ${c.y}px)`; }
  buttons.forEach((b, i) => { b.onclick = () => { chosen = true; ask(i); api.redraw(); }; });
  // Yours to move: take any of them.
  inner.addEventListener('pointerdown', (e) => {
    const node = e.target.closest('.cv__p'); if (!node || e.button || (innerWidth < 820 && !node.classList.contains('is-mid'))) return; // on a phone the others have fixed places
    e.preventDefault(); held = node; const scale = +getComputedStyle(el).getPropertyValue('--k'), s = node.style, x = +s.getPropertyValue('--x'), y = +s.getPropertyValue('--y'), k = scale || 1; let moved = false;
    node.classList.add('is-held', 'is-on');
    const move = (m) => { moved = true; s.setProperty('--x', (x + (m.clientX - e.clientX) / k).toFixed(1)); s.setProperty('--y', (y + (m.clientY - e.clientY) / k).toFixed(1)); if (m.cancelable) m.preventDefault(); };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); node.classList.remove('is-held', 'is-on'); held = null; if (moved && node.classList.contains('is-mid')) chosen = true; };
    addEventListener('pointermove', move, { passive: false }); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  });
  api = timeline({ el, still: 6, frame: (t, dt) => { if (api) step(t, dt); else if (STILL) sel.style.opacity = 0; } });
  if (!STILL) { ask(0); since = -0.6; } // Claude is already drawing when you arrive
}
