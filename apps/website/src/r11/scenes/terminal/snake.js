// Snake, played in the terminal on your phone. The snake doesn't stop at the phone's edge: the whole section is its field, and the arrow
// pad steers it. It plays by itself until you press an arrow. ⌃C quits, the up arrow brings the command back, as in any terminal.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, hash, run, isDark } from '../scene.js';
import { disc, line, oval } from '../software-factory/parts.js';
import { CURSOR, phoneHTML } from './parts.js';

const SAY = { auto: '<b>Press an arrow,</b> and the snake is yours.', you: '<b>It’s yours.</b> Quit with ⌃C, as you always do.', quit: '<b>⌃C did that.</b> The up arrow brings the last command back.', back: '<b>There it is.</b> Press ↑ once more to run it.', pause: '<b>Esc.</b> It waits for you.', other: '<b>Another tab.</b> The game waits in its own.' };
const HEAD = (n) => `<i g>$</i> snake   <i y>score ${n}</i>`;
const OTHER = { Claude: '<i o>●</i> The arrow pad works in vim, too.\n\n&gt; ' + CURSOR, vite: '  <i p>VITE</i>  ready in 412 ms\n\n  <i g>➜</i>  Local: <i b>localhost:5173</i>\n  <i d>9:41 hmr update /src/Cakes.tsx</i>' };
export const html = `<div class="sn"><canvas aria-hidden="true"></canvas><div class="sn__p">${phoneHTML({ title: 'Sunday pick-up', sub: 'shop · studio-mac', live: true, on: 1, tabs: [{ name: 'Claude', by: 'claude' }, { name: 'snake' }, { name: 'vite', dot: 'live' }], body: `<canvas aria-hidden="true"></canvas><pre class="tx">${HEAD(7)}</pre>` })}</div><p class="tm-say ed-reserve"><span aria-live="polite">${SAY.auto}</span>${reserveHTML(Object.values(SAY))}</p></div>`;

const DIR = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
export function mount(host) {
  const el = host.querySelector('.sn'), canvas = el.querySelector(':scope > canvas'), inner = el.querySelector('.tp-body canvas'), g = inner.getContext('2d'), out = el.querySelector('.tp-body pre'), text = el.querySelector('.tm-say > span'), chips = [...el.querySelectorAll('.tp-chips button')], keys = [...el.querySelectorAll('[data-key]')], ctrl = keys.find((b) => b.dataset.key === 'Ctrl');
  let W, H, s, cols, rows, box, dpr, snake = [], dir = [1, 0], turns = [], bugs = [], grow = 0, score = 7, clock = 0, mode = 'play', idle = 99, page = 1, typed = '', fade = 1, n = 0, made = 0;
  const say = (k) => { text.innerHTML = SAY[k]; };
  const show = () => { out.innerHTML = page !== 1 ? OTHER[page ? 'vite' : 'Claude'] : mode === 'shell' ? `${HEAD(score)}\n^C\n<i d>Bye. ${score} bugs eaten.</i>\n<i b>~/shop</i> <i d>on</i> <i p>main</i>\n<i g>$</i> ${typed}${CURSOR}` : HEAD(score); };
  const wrap = (v, m) => ((v % m) + m) % m, at = (x, y) => snake.some((q) => q[0] === x && q[1] === y);
  const bug = () => { for (let k = 0; k < 30; k++) { n += 1; const turn = made % 3, near = turn !== 1, out = Math.min(15, (cols - box.w / s) / 2 - 1), x = near ? Math.floor((box.x + (0.1 + 0.8 * hash(n)) * box.w) / s) : Math.floor(made % 2 ? (box.x + box.w) / s + 2 + hash(n) * (out - 3) : box.x / s - 2 - hash(n) * (out - 3)), y = near ? Math.floor((box.y + 40 + hash(n, 3) * (box.h * 0.62)) / s) : Math.floor(hash(n, 3) * (rows - 2)) + 1; if (!at(x, y) && x >= 0 && x < cols) { made += 1; return bugs.push([x, y, n]); } } };
  /** The way to the oldest bug that doesn't bite itself. */
  function pilot() { const [hx, hy] = snake[0], gap = (a, b, m) => Math.min(wrap(a - b, m), wrap(b - a, m)), far = ([x, y]) => gap(bugs[0][0], x, cols) + gap(bugs[0][1], y, rows); return Object.values(DIR).filter((d) => d[0] !== -dir[0] || d[1] !== -dir[1]).map((d) => ({ d, x: wrap(hx + d[0], cols), y: wrap(hy + d[1], rows) })).filter((o) => !at(o.x, o.y)).sort((a, b) => far([a.x, a.y]) - far([b.x, b.y]) + (a.d === dir ? -0.4 : 0))[0]?.d ?? dir; }
  function move() {
    if (turns.length) dir = turns.shift(); else if (idle > 6) dir = pilot(); const h = [wrap(snake[0][0] + dir[0], cols), wrap(snake[0][1] + dir[1], rows)], hit = snake.findIndex((q) => q[0] === h[0] && q[1] === h[1]); if (hit > 0) snake.length = Math.max(6, hit);
    snake.unshift(h); const b = bugs.findIndex((q) => q[0] === h[0] && q[1] === h[1]); if (b >= 0) { bugs.splice(b, 1); bug(); grow += 2; score += 1; show(); } if (grow > 0 && snake.length < 64) grow -= 1; else snake.pop();
  }
  const steer = (d) => { const last = turns.at(-1) ?? dir; if (d[0] === -last[0] && d[1] === -last[1]) return; turns.push(d); if (turns.length > 3) turns.shift(); };
  function key(k) {
    if (k !== 'Ctrl') ctrl.setAttribute('aria-pressed', 'false'); if (page !== 1) turn(1);
    if (k === 'Ctrl') ctrl.setAttribute('aria-pressed', String(ctrl.getAttribute('aria-pressed') !== 'true'));
    else if (mode === 'shell') { if (k === 'up') { if (typed === 'snake') { mode = 'play'; idle = 0; typed = ''; score = 0; snake = snake.slice(0, 8); say('you'); } else { typed = 'snake'; say('back'); } } else if (k === '⌃C') typed = ''; else if ('|~/'.includes(k)) typed += k; else if (k === 'down') typed = ''; }
    else if (DIR[k]) { mode = 'play'; if (idle > 6) say('you'); idle = 0; steer(DIR[k]); } else if (k === '⌃C' || k === '⌃D') { mode = 'shell'; typed = ''; say('quit'); } else if (k === 'Esc') { mode = mode === 'pause' ? 'play' : 'pause'; say(mode === 'pause' ? 'pause' : 'you'); }
    show(); if (STILL) { if (mode === 'play' && DIR[k]) for (let q = 0; q < 4; q++) move(); fade = mode === 'shell' ? 0 : 1; scene.redraw(); }
  }
  function turn(i) { page = i; chips.forEach((b, q) => { b.setAttribute('aria-pressed', String(q === i)); b.firstElementChild.toggleAttribute('data-on', q === i); }); say(i === 1 ? (mode === 'shell' ? 'quit' : 'you') : 'other'); idle = Math.min(idle, 5); show(); scene.redraw(); }
  keys.forEach((b) => { b.onclick = () => key(b.dataset.key); }); chips.forEach((b, i) => { b.onclick = () => turn(i); });
  el.addEventListener('keydown', (e) => { const k = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Escape: 'Esc' }[e.key] ?? (e.ctrlKey && e.key === 'c' ? '⌃C' : null); if (k) { e.preventDefault(); key(k); } });
  function draw(c, skin, lead) {
    for (const [x, y, id] of bugs) { const cx = (x + 0.5) * s, cy = (y + 0.5) * s, r = s * 0.3, a = hash(id) * 6; c.save(); c.translate(cx, cy); c.rotate(a + Math.sin(clock * 30 + id) * 0.1); for (const q of [-1, 0, 1]) line(c, [[-r * 1.25, q * r * 0.7], [r * 1.25, q * r * 0.7]], skin.leg, Math.max(1.4, s * 0.07)); oval(c, 0, 0, r * 0.82, r, skin.bug); disc(c, 0, -r * 0.95, r * 0.44, skin.leg); line(c, [[0, -r * 0.6], [0, r]], skin.leg, 1.4); c.restore(); }
    snake.forEach(([x, y], i) => { c.fillStyle = i ? skin.body : skin.head; const m = s * 0.06; c.beginPath(); c.roundRect(x * s + m, y * s + m, s - 2 * m, s - 2 * m, s * (i ? 0.16 : 0.3)); c.fill(); }); if (!lead) return; const [hx, hy] = snake[0], cx = (hx + 0.5) * s, cy = (hy + 0.5) * s, [dx, dy] = dir; for (const q of [-1, 1]) disc(c, cx + dx * s * 0.16 + dy * q * s * 0.2, cy + dy * s * 0.16 + dx * q * s * 0.2, s * 0.09, skin.eye);
  }
  const scene = {
    el, canvas, still: 0, threshold: 0.25,
    layout(w, h, phone, ratio) {
      W = w; H = h; dpr = ratio; s = phone ? 17 : 24; cols = Math.max(12, Math.floor(W / s)); rows = Math.floor(H / s); const a = canvas.getBoundingClientRect(), r = inner.parentElement.getBoundingClientRect(); box = { x: r.left - a.left, y: r.top - a.top, w: r.width, h: r.height }; inner.width = Math.round(r.width * dpr); inner.height = Math.round(r.height * dpr);
      const y = Math.floor((box.y + box.h * 0.36) / s), x0 = Math.floor((box.x + box.w * 0.7) / s); snake = Array.from({ length: 34 }, (_, i) => [wrap(x0 - i, cols), y]); dir = [1, 0]; turns = []; bugs = []; made = 1; for (let i = 0; i < (phone ? 4 : 9); i++) bug(); show();
    },
    frame(c, t, dt) {
      idle += dt; const live = mode === 'play' && page === 1; fade = clamp(fade + (mode === 'shell' ? -dt : dt) * 4); if (live) { clock += dt; if (clock > 0.105) { clock %= 0.105; move(); } }
      const night = isDark(); c.fillStyle = night ? 'rgba(190,230,130,.045)' : 'rgba(28,38,16,.055)'; for (let y = 0; y < rows; y++) for (let x = y % 2; x < cols + 1; x += 2) c.fillRect(x * s, y * s, s, s);
      c.globalAlpha = 0.25 + 0.75 * fade; draw(c, night ? { body: '#7cb850', head: '#b4ec84', bug: '#ef7460', leg: '#a8432f', eye: '#17220d' } : { body: '#25331a', head: '#16200d', bug: '#8e2f22', leg: '#25331a', eye: '#dcea9c' }, true); c.globalAlpha = 1;
      g.setTransform(dpr, 0, 0, dpr, -box.x * dpr, -box.y * dpr); g.clearRect(box.x, box.y, box.w, box.h); if (page === 1 && fade > 0.02) { g.globalAlpha = fade; draw(g, { body: '#4cc26c', head: '#8ff3ac', bug: '#ef7f6c', leg: '#c9563f', eye: '#0f2415' }, true); g.globalAlpha = 1; }
    },
  };
  return run(scene);
}
