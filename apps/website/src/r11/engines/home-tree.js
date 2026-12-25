// The home tree at work: its lines, the mark between the two sides, and the light on what you look at. The words, links and
// logos are the page's own (home-tree-html.js) and are laid out by components/home-tree.css; this reads where they stand and
// draws behind them, so nothing moves when it starts. The loop runs only while the tree is on screen.
import { DOT_ICONS, dotInk, paintDotIcon } from './doticon.js';
import { markSdfAt } from './glyph-mark.mjs';
import { RAMP, RAMP_FONT, rampFace } from './intro-field.js';
import { isDark, onTheme, reduced } from './lab-shim.js';

const TAU = Math.PI * 2;
const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, k) => a + (b - a) * k;
const outExpo = (v) => (v >= 1 ? 1 : 1 - 2 ** (-10 * clamp(v)));
const hash = (n, s = 0) => { const x = Math.sin(n * 127.1 + s * 311.7) * 43758.5453; return x - Math.floor(x); };
const ink = (a) => `rgba(${dotInk(isDark() ? 'dark' : 'light').join()},${a})`;
const tint = (hex, a) => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join()},${a})`;

/** A cubic as points; `swing` leaves flat and arrives flat. */
const bez = (a, b, c, d, n = 30) => Array.from({ length: n + 1 }, (_, i) => {
  const t = i / n, u = 1 - t, at = (k) => u ** 3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * d[k];
  return [at(0), at(1)];
});
const swing = (a, b) => bez(a, [lerp(a[0], b[0], 0.55), a[1]], [lerp(a[0], b[0], 0.45), b[1]], b);

/** The structure is a hairline in ink; `lit` (0..1) lays the verb's colour over it. `to` grows it from its start. */
function strand(c, pts, hue, lit, to) {
  const n = Math.round((pts.length - 1) * to); if (n < 1) return;
  const path = () => { c.beginPath(); c.moveTo(...pts[0]); for (let i = 1; i <= n; i++) c.lineTo(...pts[i]); c.stroke(); };
  c.lineWidth = 1; c.strokeStyle = ink(isDark() ? 0.17 : 0.2); path();
  if (lit > 0.01) { c.lineWidth = 1.5; c.strokeStyle = hue ? tint(hue, lit) : ink(0.7 * lit); path(); }
}
function spark(c, pts, k, hue, a) {
  const f = clamp(k) * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(f)), u = f - i;
  c.fillStyle = hue ? tint(hue, a) : ink(a); c.beginPath(); c.arc(lerp(pts[i][0], pts[i + 1][0], u), lerp(pts[i][1], pts[i + 1][1], u), 1.9, 0, TAU); c.fill();
}

/** The Happier mark as dots, with a slow band of light; `t` null is the still. */
function markDots(R) {
  const pitch = Math.max(2.1, R / 13), n = Math.ceil(R / pitch) + 1, out = [];
  for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
    const d = markSdfAt((i * pitch) / R, (j * pitch) / R) * R;
    if (d > -pitch * 0.12) out.push([i * pitch, j * pitch, pitch * 0.5 * Math.min(0.94, Math.max(0.42, 0.42 + d / (pitch * 2.4)))]);
  }
  return out;
}
function drawMark(c, dots, R, [cx, cy], t) {
  const band = t === null ? 9 : ((t * 0.16) % 1) * 4 - 2;
  for (const lit of [false, true]) {
    c.fillStyle = ink(lit ? 1 : 0.86); c.beginPath();
    for (const [x, y, r] of dots) if ((Math.abs((x + y) / R - band) < 0.34) === lit) { const k = lit ? r * 1.12 : r; c.moveTo(cx + x + k, cy + y); c.arc(cx + x, cy + y, k, 0, TAU); }
    c.fill();
  }
}
function drawFloats(c, [cx, cy], r0, r1, n, t) {
  c.font = `500 13px "${RAMP_FONT}", monospace`; c.textAlign = 'center'; c.textBaseline = 'middle';
  for (let i = 0; i < n; i++) {
    const life = t === null ? 0.25 + hash(i, 2) * 0.6 : (hash(i, 2) + t * 0.05 * (0.6 + hash(i, 6))) % 1, now = t ?? 14;
    const an = hash(i, 1) * TAU + now * (0.03 + hash(i, 3) * 0.05) * (hash(i, 5) < 0.5 ? -1 : 1), r = lerp(r0, r1, life);
    c.fillStyle = ink(0.42 * Math.sin(Math.PI * life)); c.fillText(RAMP[Math.floor((hash(i, 7) + now * 0.12) * RAMP.length) % RAMP.length], cx + Math.cos(an) * r, cy + Math.sin(an) * r);
  }
}

/** The site's dot icon in the verb's colour: the colour lives in the feature, not in the structure. */
function paintIcon(cv, hue) {
  const dark = isDark();
  paintDotIcon(cv, DOT_ICONS[cv.dataset.treeIcon], { size: 23, theme: dark ? 'dark' : 'light', pitch: 1.5, depth: 1, weight: 2.5 });
  const c = cv.getContext('2d'); c.save(); c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalCompositeOperation = 'source-in'; c.fillStyle = hue; c.fillRect(0, 0, cv.width, cv.height);
  if (dark) { c.globalCompositeOperation = 'source-atop'; c.fillStyle = 'rgba(255,255,255,.22)'; c.fillRect(0, 0, cv.width, cv.height); }
  c.restore();
}

export function mountHomeTree(host) {
  const bg = host.querySelector('.tr__bg'), c = bg.getContext('2d'), nameEl = host.querySelector('[data-tree-name]'), lineEl = host.querySelector('[data-tree-line]');
  const wide = matchMedia('(min-width: 1160px)');
  const REST = [nameEl.textContent, lineEl.textContent];
  const verbs = [...host.querySelectorAll('[data-verb]')].map((el) => ({ el, id: el.dataset.verb, label: el.querySelector('h3 > span'), list: el.querySelector('ul'), icons: [...el.querySelectorAll('canvas')], lit: 0, hue: '' }));
  const rows = [...host.querySelectorAll('[data-row]')].map((el) => ({ el, feeds: el.dataset.feeds.split(' '), lit: 0 }));
  let W = 0, H = 0, dpr = 1, at = [0, 0], R = 27, dots = [], painted = false;
  let near = false, visible = false, raf = 0, t0 = null, last = 0, looking = false, idle = 0, tourAt = 0, tourI = -1;

  // ── What is lit: a feature or a verb and the rows that feed it, or a row and the verbs it feeds ────────────────────
  function light(target, by) {
    const link = target?.closest('a'), row = rows.find((r) => r.el === link), verb = verbs.find((v) => v.el === target?.closest('[data-verb]'));
    const on = new Set(row ? row.feeds : verb ? [verb.id] : []);
    for (const v of verbs) { v.on = on.has(v.id); v.el.classList.toggle('is-lit', v.on); }
    for (const r of rows) { r.on = row ? r === row : r.feeds.some((id) => on.has(id)); r.el.classList.toggle('is-lit', r.on); }
    host.classList.toggle('is-looking', by === 'person' && on.size > 0);
    const [name, line] = link ? [link.querySelector('.tr-nd__n, .tr-row__n').textContent, link.querySelector('.tr-line').textContent] : verb ? [verb.label.textContent, verb.el.dataset.say] : REST;
    nameEl.textContent = name; lineEl.textContent = line;
    nameEl.classList.toggle('has-hue', !!verb); nameEl.style.setProperty('--h', verb?.el.style.getPropertyValue('--h') ?? ''); nameEl.style.setProperty('--hl', verb?.el.style.getPropertyValue('--hl') ?? '');
    if (!raf) draw(performance.now());
  }
  const rest = () => { looking = false; clearTimeout(idle); light(null, 'rest'); };
  const look = (e) => {
    const target = e.target.closest('a, h3 > span'); if (!target) return;
    looking = true; clearTimeout(idle); light(target, 'person');
    if (e.type === 'pointerover') idle = setTimeout(rest, 9000); // a pointer left lying there
  };
  host.addEventListener('pointerover', (e) => { if (e.pointerType === 'mouse') look(e); });
  host.addEventListener('pointerleave', rest);
  host.addEventListener('focusin', (e) => { if (e.target.matches(':focus-visible')) look(e); });
  host.addEventListener('focusout', (e) => { if (!host.contains(e.relatedTarget)) rest(); });

  // ── Where everything stands ─────────────────────────────────────────────────────────────────────────────────────────
  function measure() {
    const o = host.getBoundingClientRect(); if (!o.width) return;
    const box = (el) => { const r = el.getBoundingClientRect(); return { l: r.left - o.left, r: r.right - o.left, y: r.top - o.top + r.height / 2, t: r.top - o.top }; };
    W = o.width; H = o.height; dpr = Math.min(2, devicePixelRatio || 1); bg.width = Math.round(W * dpr); bg.height = Math.round(H * dpr);
    if (wide.matches) {
      R = 27; const rowBox = rows.map((r) => box(r.el)), labels = verbs.map((v) => box(v.label)), lists = verbs.map((v) => box(v.list));
      at = [lerp(rowBox[0].r, labels[0].l, 0.49), H / 2];
      rows.forEach((r, i) => { r.root = swing([rowBox[i].r + 6, rowBox[i].y], [at[0] - 40, at[1]]); });
      verbs.forEach((v, i) => { const y = labels[i].y; v.branch = swing([at[0] + 40, at[1]], [labels[i].l - 8, y]); v.twig = [[labels[i].r + 8, y], [lists[i].l - 8, y]]; });
    } else {
      R = 18; const verbsBox = box(verbs[0].el.parentElement); at = [verbsBox.l + R, verbsBox.t + R];
      for (const v of verbs) { const b = box(v.label), x = verbsBox.l + 1; v.branch = bez([x, b.y - 12], [x, b.y - 3], [x + 4, b.y], [x + 18, b.y], 10); }
    }
    dots = markDots(R);
  }
  const hues = () => { for (const v of verbs) v.hue = v.el.style.getPropertyValue(isDark() ? '--h' : '--hl').trim(); };
  const paint = () => { hues(); for (const v of verbs) for (const cv of v.icons) paintIcon(cv, v.hue); painted = true; };

  function draw(now) {
    if (!W || !painted) return;
    const still = reduced(), t = still || t0 === null ? null : (now - t0) / 1000, p = still ? 1 : t === null ? 0 : clamp(t / 1.5);
    const k = still ? 1 : 1 - Math.exp(-Math.min(0.05, (now - last) / 1000) * 9); last = now;
    for (const x of [...verbs, ...rows]) x.lit = lerp(x.lit, x.on ? 1 : 0, k);
    c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H); c.lineCap = 'round';
    if (wide.matches) {
      rows.forEach((r, i) => strand(c, r.root, null, r.lit, outExpo(clamp(p * 2.2 - i * 0.06))));
      verbs.forEach((v, i) => { const on = clamp(p * 2.4 - 0.7 - i * 0.05); strand(c, v.branch, v.hue, v.lit, outExpo(on)); strand(c, v.twig, v.hue, v.lit, outExpo(on * 1.4 - 0.4)); });
      if (t !== null && p >= 1) for (let i = 0; i < 3; i++) { // something goes in on the left and comes out as work on the right
        const u = t * 0.22 + i / 3, n = Math.floor(u), s = (u - n) * 2, v = verbs[(n * 7 + i * 3) % verbs.length];
        if (s < 1) spark(c, rows[(n * 3 + i * 5) % rows.length].root, s, null, 0.7 * Math.sin(Math.PI * s)); else spark(c, v.branch, s - 1, v.hue, Math.sin(Math.PI * (s - 1)));
      }
      drawFloats(c, at, 34, 62, 8, t);
    } else {
      const x = verbs[0].branch[0][0]; strand(c, [[x, at[1] + 34], [x, verbs.at(-1).branch[0][1]]], null, 0, 1);
      for (const v of verbs) strand(c, v.branch, v.hue, 1, 1);
      drawFloats(c, [at[0] + 6, at[1]], 26, 44, 5, t);
    }
    drawMark(c, dots, R, at, t);
  }
  function loop(now) {
    raf = 0; if (!visible || document.hidden) return;
    draw(now);
    // Untouched, it walks its own verbs, one at a time, so the picture explains itself.
    if (wide.matches && !looking && now - t0 > 3000 && now - tourAt > 3600) { tourAt = now; tourI = (tourI + 1) % verbs.length; light(verbs[tourI].label, 'tour'); }
    raf = requestAnimationFrame(loop);
  }
  const run = () => { if (!near) return; if (reduced()) { draw(performance.now()); return; } if (visible && !document.hidden && !raf) { t0 ??= performance.now(); raf = requestAnimationFrame(loop); } };

  hues();
  const ahead = new IntersectionObserver(([e]) => { // the icons are ready a screen before they are read
    if (!e.isIntersecting) return;
    ahead.disconnect(); near = true; paint(); measure(); draw(performance.now()); run();
    void rampFace().then(() => { if (!raf) draw(performance.now()); });
  }, { rootMargin: '900px 0px' });
  ahead.observe(host);
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; run(); }, { threshold: 0.08 }).observe(host);
  new ResizeObserver(() => { if (near) { measure(); draw(performance.now()); } }).observe(host);
  document.addEventListener('visibilitychange', run);
  onTheme(() => { if (near) { paint(); draw(performance.now()); } });
}
