// Round 11 · Number-assembly icon & brand-mark morphs.
// Brings the step-rail digit-assembly animation (r10/engines/stepmorph.js) across all R11 feature pages:
//   - Ecosystem brand walls & strips (agents, providers, clouds, tools: canvas[data-mark] & canvas[data-dot-icon])
//   - Feature summary / index rows ("Everything Happier takes off your plate" .ed-gets__list, .ed-bn, .ed-ex)
//   - Loop stops (.ed-loop__stops), spotlight marks (.ed-spot__marks), closing icon (.ed-close__in)
//
// Scroll timing: waits until each element is comfortably inside the viewport (22% above the bottom edge) so visitors
// scrolling down actually see the digits lift and settle into the halftone dots rather than missing them at the fold.
// Zero DOM wrapping (one shared fixed overlay canvas that lives only while icons are mid-flight -> 0 idle CPU).
import { dotIconDots, markDots, DOT_ICONS, dotInk } from './doticon.js';
import { attachStepMorph } from './stepmorph.js';
import { isDark, reduced, onTheme } from './runtime.ts';
import { MARKS } from './marks-r11.js';

const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const seg = (t, a, b) => clamp((t - a) / (b - a));
const mix = (a, b, k) => a + (b - a) * k;
const hash = (i, k) => {
  let x = Math.imul((i + 1) * 2654435761 ^ (k + 7) * 40503, 1597334677);
  x ^= x >>> 15; x = Math.imul(x, 2246822519); x ^= x >>> 13;
  return (x >>> 0) / 4294967296;
};
const crit = (u) => {
  const w = 6.6, f = (x) => 1 - (1 + w * x) * Math.exp(-w * x);
  return clamp(f(clamp(u)) / f(1));
};
const still = () => reduced() || document.documentElement.dataset.motion === 'off';

// Soft critically-damped flight parameters matching stepmorph.js.
const M = { d: 0.94, travel: 0.6, stagger: 0.22 };

// Comfortably inside the viewport: waits until the target is ~22% up from the bottom edge.
const SCROLL_MARGIN = '-4% 0px -22% 0px';

let numeralCanvas = null;
let numeralCtx = null;
const numeralSrcCache = new Map();

function sampleNumeralSource(fromChar, size) {
  const key = `${fromChar}|${size}`;
  if (numeralSrcCache.has(key)) return numeralSrcCache.get(key);
  const S = 64;
  if (!numeralCanvas) {
    numeralCanvas = document.createElement('canvas');
    numeralCanvas.width = S;
    numeralCanvas.height = S;
    numeralCtx = numeralCanvas.getContext('2d', { willReadFrequently: true });
  }
  numeralCtx.clearRect(0, 0, S, S);
  numeralCtx.font = `400 ${Math.round(S * 0.52)}px "JetBrains Mono", ui-monospace, monospace`;
  numeralCtx.textAlign = 'center';
  numeralCtx.textBaseline = 'middle';
  numeralCtx.fillStyle = '#fff';
  numeralCtx.fillText(fromChar, S / 2, S / 2 + 1);
  const px = numeralCtx.getImageData(0, 0, S, S).data;
  const pts = [];
  const step = Math.max(2, Math.round((S / Math.max(20, size)) * 2));
  for (let y = step / 2; y < S; y += step) {
    for (let xx = step / 2; xx < S; xx += step) {
      if (px[(Math.floor(y) * S + Math.floor(xx)) * 4 + 3] > 90) {
        pts.push([(xx / S) * size, (y / S) * size]);
      }
    }
  }
  let src = null;
  if (pts.length) {
    let a = 1e9, b = 1e9, c = -1e9, d = -1e9;
    for (const [px2, py] of pts) { a = Math.min(a, px2); b = Math.min(b, py); c = Math.max(c, px2); d = Math.max(d, py); }
    const sw = Math.max(1, c - a), sh = Math.max(1, d - b);
    src = pts
      .map(([X, Y]) => [X, Y, (X - a) / sw, (Y - b) / sh])
      .sort((p, q) => (Math.round(p[3] * 8) - Math.round(q[3] * 8)) || p[2] - q[2]);
  }
  numeralSrcCache.set(key, src);
  return src;
}

/** Build flying-digit particles from a tight center cluster (or numeral) to the destination halftone dots. */
function buildParticles(dots, size, seed, fromChar = '') {
  if (!dots || !dots.length) return [];
  const cap = size >= 44 ? 26 : size >= 32 ? 22 : 16;
  const min = size >= 44 ? 16 : 12;

  // Normalise destination points row-major so flights feel coherent instead of chaotic.
  let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
  for (const [x, y] of dots) {
    if (x < minX) minX = x; if (y < minY) minY = y;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  }
  const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
  const dst = dots
    .map(([x, y]) => [x, y, (x - minX) / bw, (y - minY) / bh])
    .sort((a, b) => (Math.round(a[3] * 8) - Math.round(b[3] * 8)) || a[2] - b[2]);

  // Optional numeral source points (used when `fromChar` is provided, e.g. numbered summary rows).
  const src = fromChar ? sampleNumeralSource(fromChar, size) : null;

  const n = Math.max(Math.min(min, dst.length), Math.min(cap, dst.length));
  const pick = (arr, i) => arr[Math.min(arr.length - 1, Math.floor((i * arr.length) / n))];
  const cx = size / 2, cy = size / 2;
  const spread = size * 0.22;

  return Array.from({ length: n }, (_, i) => {
    const b = pick(dst, i);
    const hh = hash(i + seed * 31, 17);
    let ax, ay, ayNorm;
    if (src) {
      const a = pick(src, i);
      ax = a[0] + (hash(i + seed, 3) - 0.5) * 2;
      ay = a[1] + (hash(i + seed, 5) - 0.5) * 2;
      ayNorm = a[3];
    } else {
      // Soft constellation around center so brand marks & icons emerge gracefully from a cluster of digits.
      const ang = hh * Math.PI * 2 + i * 0.7;
      const rad = spread * (0.25 + 0.75 * hash(i + seed * 13, 7));
      ax = cx + Math.cos(ang) * rad;
      ay = cy + Math.sin(ang) * rad;
      ayNorm = b[3];
    }
    return {
      ax, ay, bx: b[0], by: b[1],
      h: hh,
      d: M.stagger * (0.65 * hh + 0.35 * ayNorm),
      g: String(Math.floor(hash(i + seed * 19, 9) * 10)),
    };
  });
}

async function resolveDots(canvas) {
  const size = +(canvas.dataset.size || 32);
  if (canvas.dataset.mark) {
    const m = MARKS[canvas.dataset.mark];
    if (!m) return { dots: [], size };
    const pitch = +(canvas.dataset.pitch || (size <= 24 ? 1.5 : 1.6));
    const res = await markDots(m.markup, m.viewBox, { size, pitch, src: m.src }); // image-sourced marks carry `src`, as in paintMarks
    const pts = [];
    for (let k = 0; k < res.dots.length; k += 4) pts.push([res.dots[k], res.dots[k + 1]]);
    return { dots: pts, size };
  }
  if (canvas.dataset.dotIcon) {
    const markup = DOT_ICONS[canvas.dataset.dotIcon];
    if (!markup) return { dots: [], size };
    const pitch = +(canvas.dataset.pitch || (size < 40 ? 1.8 : 2.4));
    const depth = +(canvas.dataset.depth || 0.9);
    const accent = +(canvas.dataset.accent || 0.5);
    const res = dotIconDots(markup, { size, theme: isDark() ? 'dark' : 'light', pitch, depth, accent });
    return { dots: res.map((d) => [d.x, d.y]), size };
  }
  return { dots: [], size };
}

/** Shared fixed overlay that exists ONLY while >=1 icon is mid-assembly. Zero idle CPU & zero layout shift. */
function createOverlay() {
  const fx = document.createElement('canvas');
  fx.className = 'r11-icon-morph-fx';
  fx.setAttribute('aria-hidden', 'true');
  Object.assign(fx.style, {
    position: 'fixed', inset: '0', width: '100vw', height: '100vh',
    pointerEvents: 'none', zIndex: '4', visibility: 'hidden',
  });
  document.body.appendChild(fx);
  const ctx = fx.getContext('2d');
  const active = new Set();
  let raf = 0, theme = isDark() ? 'dark' : 'light';
  onTheme((t) => { theme = t; });

  function syncSize() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    const w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
    if (fx.width !== w || fx.height !== h) { fx.width = w; fx.height = h; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  const finishAll = () => {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    for (const item of [...active]) item.finish();
    active.clear();
    fx.width = fx.height = 0;
    fx.style.visibility = 'hidden';
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && active.size) finishAll();
  });

  function frame(now) {
    raf = 0;
    if (!active.size) {
      fx.width = fx.height = 0;
      fx.style.visibility = 'hidden';
      return;
    }
    syncSize();
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    const ink = dotInk(theme);
    const inkStr = `rgb(${ink[0]},${ink[1]},${ink[2]})`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Phase 1: Batch all DOM geometry reads before any style writes to prevent layout thrashing.
    const toDraw = [];
    const toFinish = [];
    for (const item of [...active]) {
      const p = (now - item.t0) / 1000 / M.d;
      if (p >= 1 || document.hidden || !item.canvas.isConnected) {
        toFinish.push(item);
        continue;
      }
      const rect = item.canvas.getBoundingClientRect();
      // If scrolled completely offscreen, finish cleanly.
      if (rect.bottom < -40 || rect.top > innerHeight + 40 || !rect.width) {
        if (rect.bottom < -40) toFinish.push(item);
        continue;
      }
      toDraw.push({ item, p, rect });
    }

    // Phase 2: Paint overlay canvas and apply batched opacity writes.
    for (const item of toFinish) {
      item.finish();
      active.delete(item);
    }
    for (const { item, p, rect } of toDraw) {
      const scale = rect.width / Math.max(1, item.size);
      const lift = rect.width * 0.34;
      const gsize = Math.max(6, Math.round(rect.width * 0.21));
      ctx.font = `500 ${gsize}px "JetBrains Mono", ui-monospace, monospace`;
      ctx.fillStyle = inkStr;

      const fadeIn = seg(p, 0, 0.08);
      const resolve = 1 - seg(p, 0.78, 0.96);
      for (const q of item.parts) {
        const u = crit(seg(p, 0.03 + q.d, 0.03 + q.d + M.travel));
        const s = Math.sin(Math.PI * u);
        const dx = q.bx - q.ax, dy = q.by - q.ay, len = Math.hypot(dx, dy) || 1;
        const bow = (q.h - 0.5) * Math.min(item.size * 0.52, len * 0.34) * s;
        const lx = mix(q.ax, q.bx, u) + (-dy / len) * bow;
        const ly = mix(q.ay, q.by, u) + (dx / len) * bow;
        const X = rect.left + lx * scale;
        const Y = rect.top + ly * scale - lift * (0.55 + 0.45 * q.h) * s;
        const a = mix(0.84, 0.52, u) * fadeIn * resolve * (0.75 + 0.25 * q.h);
        if (a < 0.01) continue;
        ctx.globalAlpha = a;
        ctx.fillText(q.g, X, Y);
      }
      ctx.globalAlpha = 1;
      item.canvas.style.opacity = seg(p, 0.72, 0.92).toFixed(3);
    }

    if (active.size) raf = requestAnimationFrame(frame);
    else { fx.width = fx.height = 0; fx.style.visibility = 'hidden'; }
  }

  return {
    start(item) {
      active.add(item);
      fx.style.visibility = 'visible';
      if (!raf) raf = requestAnimationFrame(frame);
    },
    remove(item) { active.delete(item); },
  };
}

/** Arm number-assembly morphs across all eligible icons and brand marks in `root`. */
export function armR11IconMorphs(root) {
  if (!root) return;

  if (still()) return;

  const overlay = createOverlay();
  let seedCounter = 1;
  const remaining = new Set();
  let sweepT = 0;
  let scrollAttached = false;
  const detachScroll = () => {
    if (!scrollAttached) return;
    scrollAttached = false;
    clearTimeout(sweepT);
    removeEventListener('scroll', onScroll);
  };
  const markSettled = (item) => {
    remaining.delete(item);
    if (remaining.size === 0) detachScroll();
  };

  const registerCanvas = (canvas, { fromChar = '' } = {}) => {
    if (!canvas || canvas.dataset.r11Morph) return null;
    canvas.dataset.r11Morph = '1';
    const seed = seedCounter++;
    const item = {
      canvas,
      seed,
      fromChar,
      state: 'before',
      timer: 0,
      t0: 0,
      size: +(canvas.dataset.size || 32),
      parts: null,
      finish() {
        clearTimeout(item.timer);
        item.state = 'done';
        markSettled(item);
        canvas.style.opacity = '';
        overlay.remove(item);
      },
      play(delay = 0) {
        if (item.state !== 'before') return;
        markSettled(item);
        if (still()) { item.finish(); return; }
        item.state = 'waiting';
        item.timer = setTimeout(async () => {
          if (item.state !== 'waiting') return;
          const { dots, size } = await resolveDots(canvas);
          if (item.state !== 'waiting') return;
          if (!dots.length) { item.finish(); return; }
          item.size = size;
          item.parts = buildParticles(dots, size, seed, fromChar);
          item.state = 'playing';
          item.t0 = performance.now();
          overlay.start(item);
        }, delay);
      },
    };
    canvas.style.opacity = '0';
    remaining.add(item);
    return item;
  };

  // 2. Compact horizontal groups (ecosystem walls/strips, loop stops, spotlight marks): wave across the group.
  const groupSelectors = [
    { sel: '.ed-eco__wall', stagger: 52, maxTotal: 650, initialDelay: 180 },
    { sel: '.ed-eco__list', stagger: 48, maxTotal: 520, initialDelay: 160 },
    { sel: '.ed-loop__stops', stagger: 115, maxTotal: 700, initialDelay: 80 },
    { sel: '.ed-spot__marks', stagger: 55, maxTotal: 450, initialDelay: 80 },
  ];
  for (const cfg of groupSelectors) {
    root.querySelectorAll(cfg.sel).forEach((group) => {
      const canvases = [...group.querySelectorAll('canvas[data-mark], canvas[data-dot-icon]')];
      const items = canvases.map((c) => registerCanvas(c)).filter(Boolean);
      if (!items.length) return;
      const step = items.length > 1 ? Math.min(cfg.stagger, Math.floor(cfg.maxTotal / (items.length - 1))) : 0;
      const io = new IntersectionObserver((es) => {
        const hit = es.find((e) => e.isIntersecting);
        if (!hit) return;
        io.disconnect();
        const extra = scrollY < 40 ? cfg.initialDelay : 60;
        items.forEach((it, idx) => it.play(extra + idx * step));
      }); // as soon as the row shows: its names are readable at once, so its logos must not stay blank under them
      io.observe(group);
    });
  }

  // 3. Multi-row grids ("Everything Happier takes off your plate" .ed-gets__list, .ed-bn, .ed-ex):
  //    observe each row/tile individually so lower rows assemble right as you scroll to them.
  const rowBatchIO = new IntersectionObserver((entries) => {
    const hits = entries.filter((e) => e.isIntersecting);
    if (!hits.length) return;
    hits.sort((a, b) => (a.boundingClientRect.top - b.boundingClientRect.top) || (a.boundingClientRect.left - b.boundingClientRect.left));
    hits.forEach((e, idx) => {
      rowBatchIO.unobserve(e.target);
      const item = e.target.__r11MorphItem;
      if (item) item.play(60 + idx * 80);
    });
  }, { rootMargin: SCROLL_MARGIN, threshold: 0.3 });

  // Feature index (.ed-gets__list): assemble from row numeral (1, 2, 3...) into the 36px dot-icon.
  root.querySelectorAll('.ed-gets__list > li').forEach((li, idx) => {
    const cv = li.querySelector('canvas[data-dot-icon], canvas[data-mark]');
    const item = registerCanvas(cv, { fromChar: String(idx + 1) });
    if (item) { li.__r11MorphItem = item; rowBatchIO.observe(li); }
  });

  // Benefits strip (.ed-bn) & "Everything else" big-icon tiles (.ed-ex) & closing icon (.ed-close__in).
  root.querySelectorAll('.ed-bn > li, .ed-ex > li').forEach((li) => {
    const cv = li.querySelector('canvas[data-dot-icon], canvas[data-mark]');
    const item = registerCanvas(cv);
    if (item) { li.__r11MorphItem = item; rowBatchIO.observe(li); }
  });

  const closeCv = root.querySelector('.ed-close__in canvas[data-dot-icon]');
  if (closeCv) {
    const item = registerCanvas(closeCv);
    if (item) {
      closeCv.__r11MorphItem = item;
      rowBatchIO.observe(closeCv);
    }
  }

  // Safety sweep: if the visitor jumps via anchor link or scrolls past an item quickly, finish anything above viewport.
  // Self-removes once every registered icon has started or finished (0 permanent post-morph scroll listeners).
  function onScroll() {
    if (remaining.size === 0) { detachScroll(); return; }
    clearTimeout(sweepT);
    sweepT = setTimeout(() => {
      for (const item of [...remaining]) {
        if (item.state !== 'before') { markSettled(item); continue; }
        const r = item.canvas.getBoundingClientRect();
        if (r.width && r.bottom < 0) item.finish();
      }
    }, 180);
  }
  if (remaining.size > 0) {
    scrollAttached = true;
    addEventListener('scroll', onScroll, { passive: true });
  }
}
