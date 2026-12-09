// Step morph: a step's numeral breaks into a few steady digits that fly to the dots of the step's icon and settle into it.
// The app's step grammar at icon size (the first-open lab's soft morph: pairs by relative place, critically damped flights
// with a small bow and lift, a staggered start, the destination resolving in place as the travellers fade). One bounded
// canvas per step, played once, stopped at rest. The final icon is the real dot icon (doticon.js), painted by its owner.
// Reduced motion, or the lab's motion paused: the icon, at once. Digits never retype, and the area is tiny: no flash.
//
//   attachStepMorph(el, { from: '1', to: 'terminal', size: 30 })  -> { play(delay?), finish(), destroy() }
//     el    the slot: a positioned box `size` px square (the canvases are placed at its top left; flights spill a little past it)
//     from  the numeral (any short text), to: a DOT_ICONS name or icon markup, size: the icon's css px
//   armStepMorphs(list, { size, stagger })  every child with data-step-icon="<name>" gets one; they play in order, once,
//     when the list first comes into view. data-step-from overrides the numeral (default: its position, from 1).
import { dotIconDots, DOT_ICONS, dotInk } from './doticon.js';
import { isDark, reduced, onTheme } from './lab-shim.js';

const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const seg = (t, a, b) => clamp((t - a) / (b - a));
const mix = (a, b, k) => a + (b - a) * k;
const hash = (i, k) => { let x = Math.imul((i + 1) * 2654435761 ^ (k + 7) * 40503, 1597334677); x ^= x >>> 15; x = Math.imul(x, 2246822519); x ^= x >>> 13; return (x >>> 0) / 4294967296; };
const crit = (u) => { const w = 6.6, f = (x) => 1 - (1 + w * x) * Math.exp(-w * x); return clamp(f(clamp(u)) / f(1)); };
const still = () => reduced() || document.documentElement.dataset.motion === 'off';

// One forward step move, as the app's soft variant: 0.92 s, travel 0.6, stagger 0.22, lift scaled to the icon.
const M = { d: 0.92, travel: 0.6, stagger: 0.22, cap: 22, min: 14 }; // a small set: a clump of digits in a 30 px slot reads as a blob
const iconOpts = (size, theme) => ({ size, theme, pitch: size < 40 ? 1.9 : 2.5, depth: size < 40 ? 0.9 : 2 }); // home.js paintIcons' look
let stepScratchCanvas = null;
let stepScratchCtx = null;
const stepNumeralCache = new Map();

export function attachStepMorph(el, { from = '1', to, size = 30 } = {}) {
  const markup = DOT_ICONS[to] || to; const pad = Math.round(size * 0.45); const W = size + 2 * pad;
  const icon = document.createElement('canvas'); const fx = document.createElement('canvas');
  for (const c of [icon, fx]) { c.setAttribute('aria-hidden', 'true'); c.className = 'stepmorph'; c.style.position = 'absolute'; c.style.pointerEvents = 'none'; el.appendChild(c); }
  icon.style.left = '0'; icon.style.top = '0'; fx.style.left = -pad + 'px'; fx.style.top = -pad + 'px'; fx.style.width = W + 'px'; fx.style.height = W + 'px';
  const fxCtx = fx.getContext('2d');
  let state = 'before', raf = 0, playTimer = 0, t0 = 0, parts = null, theme = isDark() ? 'dark' : 'light', quietCache = '';
  const dpr = () => Math.min(2, devicePixelRatio || 1);
  const ink = () => dotInk(theme);
  const quiet = () => {
    if (!quietCache) quietCache = getComputedStyle(el).getPropertyValue('--fg-3').trim() || (theme === 'dark' ? 'rgba(243,241,236,.42)' : 'rgba(25,23,20,.45)');
    return quietCache;
  };

  function paintIcon() { // the destination, by its owner's own dots
    const dots = dotIconDots(markup, iconOpts(size, theme)); const k = dpr();
    const iw = Math.round(size * k);
    if (icon.width !== iw || icon.height !== iw) { icon.width = iw; icon.height = iw; }
    icon.style.width = size + 'px'; icon.style.height = size + 'px';
    const c = icon.getContext('2d'); c.setTransform(k, 0, 0, k, 0, 0); c.clearRect(0, 0, size, size);
    const byFill = new Map();
    for (const d of dots) { let b = byFill.get(d.fill); if (!b) { b = []; byFill.set(d.fill, b); } b.push(d); }
    for (const [fill, b] of byFill) {
      c.fillStyle = fill; c.beginPath();
      for (const d of b) { c.moveTo(d.x + d.r, d.y); c.arc(d.x, d.y, d.r, 0, Math.PI * 2); }
      c.fill();
    }
    return dots;
  }
  const numeralFont = () => `400 ${Math.round(size * 0.52)}px "JetBrains Mono", ui-monospace, monospace`;
  function paintNumeral(alpha = 1) {
    const k = dpr(); const fw = Math.round(W * k);
    if (fx.width !== fw || fx.height !== fw) { fx.width = fw; fx.height = fw; }
    fxCtx.setTransform(k, 0, 0, k, 0, 0); fxCtx.clearRect(0, 0, W, W);
    if (alpha <= 0.01) return fxCtx;
    fxCtx.globalAlpha = alpha; fxCtx.fillStyle = quiet(); fxCtx.font = numeralFont(); fxCtx.textAlign = 'center'; fxCtx.textBaseline = 'middle'; fxCtx.fillText(from, W / 2, W / 2 + 1); fxCtx.globalAlpha = 1;
    return fxCtx;
  }
  // Source: the numeral's own pixels on a 2 px lattice. Target: the icon's dots. Paired by relative place, row-major.
  function pairs(dots) {
    const S = 64;
    const cacheKey = `${from}|${size}|${pad}`;
    let src = stepNumeralCache.get(cacheKey);
    if (!src) {
      if (!stepScratchCanvas) {
        stepScratchCanvas = document.createElement('canvas');
        stepScratchCanvas.width = stepScratchCanvas.height = S;
        stepScratchCtx = stepScratchCanvas.getContext('2d', { willReadFrequently: true });
      }
      stepScratchCtx.clearRect(0, 0, S, S);
      stepScratchCtx.font = numeralFont().replace(/\d+px/, `${Math.round(S * 0.52)}px`);
      stepScratchCtx.textAlign = 'center'; stepScratchCtx.textBaseline = 'middle'; stepScratchCtx.fillStyle = '#fff';
      stepScratchCtx.fillText(from, S / 2, S / 2 + 1);
      const px = stepScratchCtx.getImageData(0, 0, S, S).data;
      src = [];
      const step = Math.max(2, Math.round(S / size * 2));
      for (let y = step / 2; y < S; y += step) for (let xx = step / 2; xx < S; xx += step) if (px[(Math.floor(y) * S + Math.floor(xx)) * 4 + 3] > 90) src.push([pad + (xx / S) * size, pad + (y / S) * size]);
      if (!src.length) src.push([W / 2, W / 2]);
      stepNumeralCache.set(cacheKey, src);
    }
    const box = (pts) => { let a = 1e9, b = 1e9, c = -1e9, d = -1e9; for (const [px2, py] of pts) { a = Math.min(a, px2); b = Math.min(b, py); c = Math.max(c, px2); d = Math.max(d, py); } return [a, b, Math.max(1, c - a), Math.max(1, d - b)]; };
    const norm = (pts) => { const r = box(pts); return pts.map(([X, Y]) => [X, Y, (X - r[0]) / r[2], (Y - r[1]) / r[3]]).sort((p, q) => (Math.round(p[3] * 8) - Math.round(q[3] * 8)) || p[2] - q[2]); };
    const dst = dots.map((d) => [pad + d.x, pad + d.y]); const sp = norm(src), tp = norm(dst.length ? dst : [[W / 2, W / 2]]);
    const n = Math.max(M.min, Math.min(M.cap, tp.length)); const pick = (arr, i) => arr[Math.min(arr.length - 1, Math.floor((i * arr.length) / n))];
    return Array.from({ length: n }, (_, i) => { const a = pick(sp, i), b = pick(tp, i), hh = hash(i, 17);
      return { ax: a[0] + (hash(i, 3) - 0.5) * 2, ay: a[1] + (hash(i, 5) - 0.5) * 2, bx: b[0], by: b[1], h: hh, d: M.stagger * (0.65 * hh + 0.35 * a[3]), g: String(Math.floor(hash(i, 9) * 10)) }; });
  }

  function frame(now) {
    raf = 0; if (state !== 'playing') return;
    const p = (now - t0) / 1000 / M.d; if (p >= 1 || document.hidden) { finish(); return; }
    const c = paintNumeral(1 - seg(p, 0, 0.12)); const k = ink(); const lift = size * 0.32, gsize = Math.max(5, Math.round(size * 0.2));
    c.font = `500 ${gsize}px "JetBrains Mono", ui-monospace, monospace`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = `rgb(${k.join(',')})`;
    const fadeIn = seg(p, 0, 0.06), resolve = 1 - seg(p, 0.8, 0.95);
    for (const q of parts) {
      const u = crit(seg(p, 0.04 + q.d, 0.04 + q.d + M.travel)); const s = Math.sin(Math.PI * u);
      const dx = q.bx - q.ax, dy = q.by - q.ay, len = Math.hypot(dx, dy) || 1, bow = (q.h - 0.5) * Math.min(size * 0.5, len * 0.3) * s;
      const X = mix(q.ax, q.bx, u) + (-dy / len) * bow, Y = mix(q.ay, q.by, u) + (dx / len) * bow - lift * (0.6 + 0.4 * q.h) * s;
      const a = mix(0.8, 0.5, u) * fadeIn * resolve * (0.75 + 0.25 * q.h); if (a < 0.01) continue;
      c.globalAlpha = a; c.fillText(q.g, X, Y);
    }
    c.globalAlpha = 1; icon.style.opacity = seg(p, 0.74, 0.9).toFixed(3);
    raf = requestAnimationFrame(frame);
  }

  const onVis = () => { if (document.hidden && (state === 'playing' || state === 'waiting')) finish(); };
  function finish() {
    clearTimeout(playTimer); playTimer = 0;
    if (raf) cancelAnimationFrame(raf); raf = 0;
    document.removeEventListener('visibilitychange', onVis);
    state = 'done'; paintIcon(); icon.style.opacity = '1'; fx.width = fx.height = 0; fx.style.visibility = 'hidden';
  }
  function play(delay = 0) {
    if (state !== 'before') return;
    if (still() || document.hidden) { finish(); return; }
    state = 'waiting';
    document.addEventListener('visibilitychange', onVis);
    playTimer = setTimeout(() => { playTimer = 0; if (state !== 'waiting') return; if (document.hidden) { finish(); return; } parts = pairs(paintIcon()); icon.style.opacity = '0'; state = 'playing'; t0 = performance.now(); raf = requestAnimationFrame(frame); }, delay);
  }
  // Before it plays: the numeral, quietly, in the icon's place. Theme changes repaint whichever is showing.
  if (still()) finish(); else { paintNumeral(1); icon.style.opacity = '0'; paintIcon(); }
  onTheme((t) => { theme = t; quietCache = ''; if (state === 'done') paintIcon(); else if (state === 'playing') finish(); else { paintNumeral(1); paintIcon(); } });
  return { play, finish, destroy() { clearTimeout(playTimer); playTimer = 0; if (raf) cancelAnimationFrame(raf); raf = 0; document.removeEventListener('visibilitychange', onVis); icon.remove(); fx.remove(); state = 'gone'; }, get state() { return state; } };
}

/** Every child of `list` with data-step-icon gets a morph; they play in order, once, when the list first comes into view. */
export function armStepMorphs(list, { size, stagger = 170 } = {}) {
  if (!list) return [];
  const sz = size ?? (matchMedia('(max-width: 680px)').matches ? 26 : 30);
  const items = [...list.querySelectorAll('[data-step-icon]')];
  const morphs = items.map((li, i) => {
    let slot = li.querySelector('[data-step-slot]'); // the page places the slot (left, top) in its own CSS; it is `size` px square
    if (!slot) { slot = document.createElement('span'); slot.className = 'stepslot'; slot.dataset.stepSlot = ''; slot.setAttribute('aria-hidden', 'true'); li.prepend(slot); }
    Object.assign(slot.style, { position: 'absolute', width: sz + 'px', height: sz + 'px' });
    return attachStepMorph(slot, { from: li.dataset.stepFrom || String(i + 1), to: li.dataset.stepIcon, size: sz });
  });
  const io = new IntersectionObserver((es) => { if (!es.some((e) => e.isIntersecting)) return; io.disconnect(); morphs.forEach((m, i) => m.play(i * stagger)); }, { threshold: 0.35 });
  io.observe(list);
  return morphs;
}
