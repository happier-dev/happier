// What people say, in their own words and languages. Three stay in front, side by side, one a little larger; the others you can read
// drift by below, and behind them all stands a crowd: one small bubble for every other good word we found (said.js, MORE). Stop a row
// with the mouse, a finger or the keyboard, pull it along, and read any of them in English. Quiet on purpose: these are real people, so no drawn ones.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, hash, isDark, outExpo, rgb, timeline } from '../../scenes/scene.js';
import { MORE, SAID, said } from '../../shared/said.js';

/** The three that stay: a store review, somebody who makes such a tool, somebody on the way to work. */
const FRONT = ['k394', 'theo', 'commute'];
/** Everybody else, in four rows, each with a mix of languages and lengths. They come with this module, when the scene is near (like the larger drawings,
 *  html.js): the page keeps their place, and all of them stand in /community's own HTML, for search engines and for a page without JavaScript. */
const ROWS = [
  ['hhh', 'lantictac', 'brophion', 'serge', 'camping', 'hazem', 'approving', 'treasure', 'daily', 'haselmond', 'walking', 'thanks'],
  ['louis', 'train', 'aplus', 'selfhost', 'romain', 'beyond', 'fellows', 'away', 'terminalwork', 'mcp', 'will', 'product'],
  ['unraid', 'switching', 'heavy', 'krzysztof', 'yannik', 'tether', 'k394switch', 'oliver', 'friction', 'pete', 'loveit', 'naveen'],
  ['oneplace', 'inception', 'hq', 'tinker', 'onthego', 'clean', 'best', 'messaging', 'theoAgain', 'minakoto', 'jacob', 'loveusing'],
];
const PAUSE = '<svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true"><path class="sd__ii" d="M3 2h3v10H3zM8 2h3v10H8z"/><path class="sd__go" d="M3 1.500l9 5.500-9 5.500z"/></svg>';

export const html = ({ id, more }) => `${head({ id, more, h2: 'What people say.<br>In&nbsp;their&nbsp;own&nbsp;words.', p: `You can read ${Object.keys(SAID).length} of them here. The small bubbles behind are ${MORE} more, most of them from our&nbsp;Discord.` })}
  <canvas class="sd__sky" aria-hidden="true"></canvas>
  <div class="sd">
    <div class="sd__front">${FRONT.map((who) => said(who)).join('')}</div>
    ${ROWS.map(() => '<div class="sd__r"><ul class="sd__in"></ul></div>').join('')}
  </div>
  <div class="sd__do"><button type="button" class="sd__all" aria-pressed="false">Everything in English</button><button type="button" class="sd__stop" aria-pressed="false">${PAUSE}<span>Hold still</span></button></div>`;

/** The crowd. Its bubbles stand as close to the three in front as there is room, never on the heading, and get smaller and paler the further back they are. */
const COLOURS = ['#a9d8c4', '#ffd663', '#c9c0f2', '#f4b7a4', '#a5cdf0', '#e9e2d4'].map(rgb), NIGHT = rgb('#0d0c0b'), DAY = rgb('#ffffff'), INK = rgb('#141008');
const mix = (a, b, k) => `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * clamp(k))).join()})`;
function crowd(el) {
  const canvas = el.querySelector('.sd__sky'), g = canvas.getContext?.('2d'); if (!g) return;
  let all = [], W = 0, H = 0, step = 0, mouse = null;
  const place = () => {
    const at = el.getBoundingClientRect(), box = (r, pad) => [r.left - at.left - pad, r.top - at.top - pad, r.right - at.left + pad, r.bottom - at.top + pad];
    const front = [...el.querySelectorAll('.sd__front .said')].map((s) => box(s.getBoundingClientRect(), -12)), range = document.createRange();
    const words = [...el.querySelectorAll('.sc__h h2, .sc__h p')].map((n) => { range.selectNodeContents(n); return box(range.getBoundingClientRect(), 30); });
    const inside = (x, y, [l, t, r, b]) => x > l && x < r && y > t && y < b, top = Math.min(...front.map((f) => f[1])), far = Math.max(150, top - 70), scale = Math.min(2, devicePixelRatio || 1);
    W = at.width; H = Math.max(...(W < 1020 ? front.slice(0, 1) : front).map((f) => f[3])) + 26; canvas.width = W * scale; canvas.height = H * scale; canvas.style.height = `${H}px`; g.setTransform(scale, 0, 0, scale, 0, 0);
    for (step = W > 1500 ? 66 : 54; step > 12; step -= 1.5) {
      all = [];
      for (let row = 0, y = H - step * 0.86; y > 74; y -= step * 0.8, row++) for (let k = 0, x = (row % 2) * step / 2; x < W + step / 2; x += step, k++) {
        const n = row * 97 + k, px = x + (hash(n, 1) - 0.5) * step * 0.34, py = y + (hash(n, 2) - 0.5) * step * 0.26;
        if (front.some((f) => inside(px, py, f)) || words.some((w) => inside(px, py, w))) continue;
        const back = Math.hypot(Math.max(0, top - py), Math.max(0, Math.abs(px - W / 2) - W * 0.34) * 0.5) / far; if (back < 1) all.push({ x: px, y: py, back, n });
      }
      if (all.length >= MORE) break;
    }
    // From the back to the front, so whoever stands nearer is drawn over the others.
    all = all.sort((a, b) => a.back - b.back).slice(0, MORE).map((b, i) => ({ ...b, i })).reverse();
  };
  const bubble = ({ x, y, back, n, i }, t) => {
    const come = STILL ? 1 : clamp((t - 0.1 - (i / MORE) * 0.9) / 0.4); if (!come) return;
    const near = mouse ? clamp(1 - Math.hypot(mouse[0] - x, mouse[1] - y) / 110) : 0, turn = Math.floor(t * 0.7 + hash(n, 6) * 9), talks = STILL ? 0 : hash(turn + n, 7) > 0.86 ? Math.sin(((t * 0.7 + hash(n, 6) * 9) % 1) * Math.PI) : 0;
    const w = step * (0.98 - back * 0.42) * (0.86 + hash(n, 3) * 0.26) * outExpo(come) * (1 + near * 0.3 + talks * 0.12), h = w * 0.68, left = hash(n, 4) > 0.5 ? 1 : -1;
    g.save(); g.translate(x, y + Math.sin(t * 0.9 + n) * step * 0.05); g.scale(left, 1); const pale = 1 - (isDark() ? 0.76 : 0.96) * (1 - back * 0.62) - (near + talks) * 0.22, colour = COLOURS[Math.floor(hash(n, 5) * COLOURS.length)], ground = isDark() ? NIGHT : DAY; g.fillStyle = mix(colour, ground, pale);
    g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, h * 0.42); g.fill(); g.beginPath(); g.moveTo(-w * 0.26, h * 0.42); g.quadraticCurveTo(-w * 0.2, h * 0.7, -w * 0.38, h * 0.84); g.quadraticCurveTo(-w * 0.04, h * 0.74, w * 0.02, h * 0.42); g.fill();
    g.fillStyle = mix(colour, INK, 0.45 + (isDark() ? pale * 0.6 : -pale * 0.25)); for (let l = 0, lines = hash(n, 8) > 0.45 ? 2 : 1; l < lines; l++) { g.beginPath(); g.roundRect(-w * 0.28, h * (lines > 1 ? l * 0.26 - 0.18 : -0.05), w * (l ? 0.34 : 0.56), h * 0.1, h * 0.05); g.fill(); }
    g.restore();
  };
  const scene = timeline({ el: canvas, frame(t) { g.clearRect(0, 0, W, H); for (const b of all) bubble(b, t); } });
  new ResizeObserver(() => { place(); scene.redraw(); }).observe(el); place();
  el.addEventListener('pointermove', (e) => { const r = canvas.getBoundingClientRect(); mouse = e.pointerType === 'mouse' ? [e.clientX - r.left, e.clientY - r.top] : null; });
  el.addEventListener('pointerleave', () => { mouse = null; });
}

/** Pixels a second, by row: neighbours go different ways. */
const PACE = [26, -22, 24, -20];
export function mount(el) {
  crowd(el);
  const box = el.querySelector('.sd'), all = el.querySelector('.sd__all'), stop = el.querySelector('.sd__stop'); let held = false;
  const rows = [...box.querySelectorAll('.sd__r')].map((view, i) => {
    const track = view.firstElementChild; track.innerHTML = ROWS[i].map((who) => said(who, { tag: 'li' })).join(''); const first = [...track.children];
    if (STILL) return { view, track };
    // The same people once more, so a row has no end: for the eye, the mouse and a finger; the keyboard and a screen reader meet everybody once.
    for (const one of first) { const again = one.cloneNode(true); again.setAttribute('aria-hidden', 'true'); for (const part of again.querySelectorAll('a, input')) part.tabIndex = -1; track.append(again); }
    const row = { view, track, pace: PACE[i], x: 0, speed: PACE[i], over: false, drag: null, len: 0, wait: 0 };
    const measure = () => { row.len = track.children[first.length].offsetLeft - first[0].offsetLeft; };
    new ResizeObserver(measure).observe(track); measure();
    view.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') row.over = true; });
    view.addEventListener('pointerleave', () => { row.over = false; });
    // A finger can't rest on a row: touching it stops it long enough to read.
    view.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') row.wait = 9; if (e.button === 0 && !e.target.closest('a, label')) { row.drag = { at: e.clientX, x: row.x }; view.setPointerCapture(e.pointerId); } });
    view.addEventListener('pointermove', (e) => { if (row.drag) row.x = row.drag.x - (e.clientX - row.drag.at); });
    for (const end of ['pointerup', 'pointercancel']) view.addEventListener(end, () => { row.drag = null; });
    // Reached with the keyboard: the row stops and shows whoever it is.
    view.addEventListener('focusin', (e) => {
      if (!e.target.matches(':focus-visible')) return;
      view.scrollLeft = 0; row.speed = 0; row.x = Math.max(0, e.target.closest('.said').offsetLeft - Math.max(16, (view.clientWidth - 340) / 2));
    });
    return row;
  });
  // Switched one by one or all at once; the copies follow, so nobody changes language at the seam.
  box.addEventListener('change', (e) => { const who = e.target.closest('.said').dataset.said; for (const input of box.querySelectorAll(`[data-said="${who}"] input`)) input.checked = e.target.checked; tell(); });
  const boxes = () => [...box.querySelectorAll('input')], tell = () => all.setAttribute('aria-pressed', String(boxes().every((b) => b.checked)));
  all.onclick = () => { const on = all.getAttribute('aria-pressed') !== 'true'; for (const b of boxes()) b.checked = on; tell(); };
  if (STILL) { stop.hidden = true; box.dataset.still = ''; return; }
  stop.onclick = () => { held = !held; stop.setAttribute('aria-pressed', String(held)); };
  timeline({ el: box, frame(_, dt) {
    for (const row of rows) {
      row.wait -= dt;
      const rest = held || row.wait > 0 || row.over || row.drag || row.view.matches(':focus-within:has(:focus-visible)');
      row.speed += ((rest ? 0 : row.pace) - row.speed) * Math.min(1, dt * 7);
      if (!row.drag) row.x += row.speed * dt;
      if (row.len) row.track.style.transform = `translate3d(${-(((row.x % row.len) + row.len) % row.len).toFixed(2)}px, 0, 0)`;
    }
  } });
}
