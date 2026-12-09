// Provider marks around the planet: the real logos as dots, each on its own small canvas placed by transform.
// Motion is a slow sway along the planet's own arc, so a mark reads as something in orbit and never wanders off its slot.
// Glitch: every so often a few small dots of a mark slip one or two lattice steps sideways for a moment and come back.
// A mark repaints only when its glitch starts or ends; the rest of the time it costs one transform per frame.
// Under reduced motion (or paused) nothing moves and nothing glitches.
// A `float` slot drifts on its own small loop (ax, ay px; period T) around a fixed spot and ignores the planet's growth.
// A slot may carry `spin` (radians per second along its ring, wrapping inside `wrap`) for the orbit, and `dial` slots share one
// offset that eases so the mark named in the headline comes to the top of the planet (the phone's ring, where only a few fit).
// A ring slot with `depth` (the angle where its ring leaves the frame) shrinks and dims toward that angle.
// The named mark also turns warm: a second canvas of the same dots, faded in by opacity, so nothing repaints during the change.
import { markDots, DOT_INK } from './doticon.js';

const TAU = Math.PI * 2;
const INK = { dark: [244, 239, 231], light: DOT_INK.light };
const SPARK = { dark: [255, 196, 128], light: [176, 72, 16] };
const HOT = { dark: ['255,207,134', '240,99,55'], light: ['197,106,0', '200,67,28'] };
const rnd = (a, b) => a + Math.random() * (b - a);

export function createMarks(host, { items, theme = 'dark', motion = true }) {
  const layer = document.createElement('div'); layer.className = 'marks'; layer.setAttribute('aria-hidden', 'true'); host.appendChild(layer);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const list = items.map((it) => {
    const el = document.createElement('div'); el.className = 'hmark'; el.dataset.id = it.id;
    const inner = document.createElement('div'); inner.className = 'hmark__in'; const c = document.createElement('canvas'); const hot = document.createElement('canvas'); hot.className = 'hmark__hot'; inner.append(c, hot); el.appendChild(inner); layer.appendChild(el);
    return { ...it, el, c, hot, ctx: c.getContext('2d'), hctx: hot.getContext('2d'), mark: null, slot: null, gl: [], next: 0, x: 0, y: 0 };
  });
  let raf = 0, on = true, onscreen = true, t0 = performance.now(), geo = null, ringK = 1, token = 0, dial = 0, dialTo = 0, lastT = 0;
  const live = () => motion && !reduce.matches && on && onscreen && !document.hidden;

  function paintHot(m) {
    if (!m.mark) return; const { dots, size } = m.mark; const ctx = m.hctx, a = HOT[theme][0], b = HOT[theme][1];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, size, size);
    const g = ctx.createLinearGradient(0, 0, size, size); g.addColorStop(0, `rgb(${a})`); g.addColorStop(1, `rgb(${b})`); ctx.fillStyle = g; ctx.beginPath();
    for (let k = 0; k < dots.length; k += 4) { ctx.moveTo(dots[k] + dots[k + 2], dots[k + 1]); ctx.arc(dots[k], dots[k + 1], dots[k + 2], 0, TAU); }
    ctx.fill();
  }
  function paint(m, now = 0) {
    if (!m.mark) return; const { dots, size } = m.mark; const ctx = m.ctx, ink = INK[theme], spark = SPARK[theme];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, size, size);
    const hasGlitch = m.gl.length > 0;
    let moved = null;
    if (hasGlitch) { moved = new Set(); for (const g of m.gl) moved.add(g.k); }
    ctx.fillStyle = `rgb(${ink[0]},${ink[1]},${ink[2]})`; ctx.beginPath();
    for (let k = 0; k < dots.length; k += 4) { if (moved && moved.has(k)) continue; ctx.moveTo(dots[k] + dots[k + 2], dots[k + 1]); ctx.arc(dots[k], dots[k + 1], dots[k + 2], 0, TAU); }
    ctx.fill();
    if (hasGlitch) {
      ctx.fillStyle = `rgb(${spark[0]},${spark[1]},${spark[2]})`; ctx.beginPath();
      for (const g of m.gl) { const r = Math.min(dots[g.k + 2], m.mark.pitch * 0.34); const x = dots[g.k] + g.dx, y = dots[g.k + 1] + g.dy; ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU); }
      ctx.fill();
    }
  }
  function glitch(m, now) {
    if (!m.mark) return;
    if (m.gl.length && now > m.until) { m.gl = []; paint(m); }
    if (!m.gl.length && now > m.next) {
      const n = m.mark.dots.length / 4; const count = Math.max(2, Math.min(9, Math.round(n * rnd(0.02, 0.045))));
      const pitch = m.mark.pitch; const seen = new Set(); m.gl = [];
      for (let q = 0; q < count; q++) { const k = Math.floor(Math.random() * n) * 4; if (seen.has(k)) continue; seen.add(k); m.gl.push({ k, dx: pitch * (Math.random() < 0.5 ? -1 : 1) * (1 + Math.floor(Math.random() * 2)), dy: 0 }); }
      m.until = now + rnd(90, 210); m.next = now + rnd(700, 2600); paint(m);
    }
  }
  function place(m, t) {
    const s = m.slot; if (!s) return;
    let x = s.x, y = s.y, a = s.a;
    if (s.float) { if (t !== null) { x += s.ax * Math.sin(TAU * t / s.T + s.ph); y += s.ay * Math.sin(TAU * t / (s.T * 1.31) + s.ph * 1.7); } }
    else if (geo && (t !== null || s.dial || s.depth)) {
      a = s.a + (t === null ? 0 : s.swing * Math.sin(TAU * t / s.T + s.ph)); const r = s.r + (t === null ? 0 : s.wob * Math.sin(TAU * t / (s.T * 0.63) + s.ph * 1.7));
      if (s.spin && t !== null) { const [lo, hi] = s.wrap, span = hi - lo; a = lo + (((a + s.spin * t - lo) % span) + span) % span; }
      if (s.dial) { const span = TAU * 0.8; a = (((a + dial + span / 2) % span) + span) % span - span / 2; }
      x = geo.cx + r * ringK * Math.sin(a); y = geo.cy - r * ringK * Math.cos(a);
    }
    // Depth (the orbit): toward the ends of the visible arc a mark is smaller and dimmer, as if going round the far side.
    // Transform and opacity only, so a drifting ring costs no layout or repaint.
    let k = 1;
    if (s.depth) { const u = Math.min(1, Math.abs(a) / s.depth); k = 1 - u * u; m.el.style.opacity = (0.4 + 0.6 * k).toFixed(3); }
    m.el.style.transform = `translate3d(${(x - m.size / 2).toFixed(2)}px, ${(y - m.size / 2).toFixed(2)}px, 0)${s.depth ? ` scale(${(0.66 + 0.34 * k).toFixed(3)})` : ''}`;
  }
  function frame(now) {
    raf = 0; if (!live()) return; const t = (now - t0) / 1000;
    // The dial follows a low-pass and ends on its own, like the hero.
    const dt = Math.min(0.1, (now - (lastT || now)) / 1000); lastT = now; dial += (dialTo - dial) * (1 - Math.exp(-dt / 0.5));
    for (const m of list) { if (!m.slot) continue; place(m, t); glitch(m, now); }
    raf = requestAnimationFrame(frame);
  }
  const sync = () => {
    if (!live()) {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      return;
    }
    if (!raf) raf = requestAnimationFrame(frame);
  };
  const io = new IntersectionObserver(([e]) => { onscreen = e.isIntersecting; sync(); }); io.observe(host);
  document.addEventListener('visibilitychange', sync);
  reduce.addEventListener?.('change', sync);

  async function setSlots(slots, g, pitch) {
    geo = g; const tk = ++token;
    await Promise.all(list.map(async (m) => {
      const s = slots.find((x) => x.id === m.id);
      m.slot = s || null; m.el.hidden = !s; m.el.style.opacity = ''; if (!s) return;
      m.size = s.size;
      m.mark = await markDots(m.markup, m.viewBox, { size: s.size, pitch });
      if (tk !== token) return;
      const px = Math.round(s.size * dpr);
      if (m.c.width !== px || m.c.height !== px) { m.c.width = px; m.c.height = px; }
      if (m.hot.width !== px || m.hot.height !== px) { m.hot.width = px; m.hot.height = px; }
      m.c.style.width = s.size + 'px'; m.c.style.height = s.size + 'px'; m.hot.style.width = m.c.style.width; m.hot.style.height = m.c.style.height;
      m.gl = []; m.next = performance.now() + rnd(300, 3000); paint(m); paintHot(m); place(m, live() ? (performance.now() - t0) / 1000 : null);
    }));
    sync();
  }
  return {
    layer,
    setSlots,
    highlight(id) {
      for (const m of list) m.el.toggleAttribute('data-on', m.id === id);
      const s = list.find((m) => m.id === id)?.slot;
      if (s?.dial) { const span = TAU * 0.8; const want = -s.a; let d = ((want - dialTo) % span + span) % span; if (d > span / 2) d -= span; dialTo += d; if (!live()) { dial = dialTo; list.forEach((m) => place(m, null)); } }
    },
    set(next) { if ('theme' in next) { theme = next.theme; list.forEach((m) => { paint(m); paintHot(m); }); } if ('motion' in next) { motion = next.motion; if (!motion) { list.forEach((m) => { m.gl = []; paint(m); place(m, null); }); } sync(); } },
    /** The planet grew under the marks: keep their rings around it at the same mark size. */
    follow(cx, cy, k) { if (geo) { geo = { ...geo, cx, cy }; ringK = k; } },
    /** Hide the layer while the window covers it; costs nothing while hidden. */
    setActive(active, opacity = 1) { layer.style.opacity = opacity.toFixed(3); layer.style.visibility = opacity > 0.001 ? '' : 'hidden'; if (active !== on) { on = active; sync(); } },
    get count() { return list.filter((m) => m.slot).length; },
    destroy() {
      on = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      io.disconnect();
      document.removeEventListener('visibilitychange', sync);
      reduce.removeEventListener?.('change', sync);
      layer.remove();
    },
  };
}
