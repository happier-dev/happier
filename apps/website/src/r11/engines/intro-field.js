// The intro's floating field (design lab loading-mark-1205, website-intro/field.js, approved by the owner 12-08).
// Sparse ramp characters (. · : - = + *) in the Loading mark's grey ink, at the mark's own glyph cell (8 × 16 css px, the
// app's mono at 0.94 of the cell height), drifting slowly with a gentle sway and retyping through the ramp. Every value
// comes from a hash of the particle's id, so every load is the same.
//  - The field is there at full strength on the intro's first frame; it feeds the mark (markFeed: every body cell is
//    built by an arriving character) and a share of the era line's glyphs leave from it (gathers).
//  - It leaves with the line, except one ambient particle in four: the remnant, which stays behind the settled hero on
//    empty page only, slowed to 35% of its drift, on its own canvas at 15 fps, paused while hidden or scrolled away.
// The mark itself is drawn by intro-mark.js; this module has no dependency, so the intro engine can plan with it at once.

export const RAMP = '.·:-=+*';
export const CELL = [8, 16];
/** The app's mono (IBM Plex Mono), subset to Brand's ramp characters: the face the Loading mark's glyphs are set in. */
export const RAMP_FONT = 'HappierRampMono';
let face = null;
/** Loads the ramp face once. Resolves false where fonts cannot load (the page then draws no field and no mark). */
export function rampFace() {
  face ??= (async () => {
    if (typeof FontFace === 'undefined' || !document.fonts) return false;
    const f = new FontFace(
      RAMP_FONT,
      'url(/fonts/ibm-plex-mono-ramp.woff2) format("woff2")',
    );
    document.fonts.add(await f.load());
    return true;
  })().catch(() => false);
  return face;
}

/** Integer hash → [0, 1). */
export const h = (n, salt) => {
  let x = (Math.imul(n | 0, 374761393) + Math.imul(salt | 0, 668265263)) | 0;
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
};
const clamp = (v) => Math.min(1, Math.max(0, v));
const smooth = (v) => {
  const k = clamp(v);
  return k * k * (3 - 2 * k);
};

/** One particle per 7 500 css px² (1440 × 900: 173, 390 × 844: 44). */
export const fieldCount = (W, H) => Math.round((W * H) / 7500);
/** The share of the field that is ambient (C, tuned); the rest are the mark's feeders and the line's gatherers. */
export const AMBIENT = 0.6;
export function particle(id, W) {
  const k = W < 600 ? 0.75 : 1;
  const s = (5 + 9 * h(id, 3)) * k,
    th = h(id, 4) * Math.PI * 2;
  const a0 = 0.16 + 0.36 * h(id, 7) ** 1.3;
  return {
    id,
    bx: h(id, 1),
    by: h(id, 2),
    // Slow drift (5–14 px/s at 1440) with a slight rise, like dust in still air.
    vx: s * Math.cos(th),
    vy: s * Math.sin(th) - 3 * k,
    amp: (3 + 5 * h(id, 5)) * k,
    per: 3.5 + 3 * h(id, 6),
    ph: h(id, 8) * Math.PI * 2,
    a0,
    lvl: 1 + Math.round((5 * (a0 - 0.16)) / 0.36),
    step: 0.55 + 0.6 * h(id, 9),
  };
}
/** Position at website time wt (css px); wraps around the viewport with a margin, so the field never empties. */
export function pos(p, wt, W, H) {
  const m = 24,
    sw = Math.sin((wt / p.per) * Math.PI * 2 + p.ph) * p.amp;
  const x =
    ((((p.bx * (W + 2 * m) + p.vx * (wt + 1) + sw) % (W + 2 * m)) +
      (W + 2 * m)) %
      (W + 2 * m)) -
    m;
  const y =
    ((((p.by * (H + 2 * m) + p.vy * (wt + 1) + sw * 0.6) % (H + 2 * m)) +
      (H + 2 * m)) %
      (H + 2 * m)) -
    m;
  return [x, y];
}
/** The ramp level shown now: the particle's own density, retyping a step around it. */
export const level = (p, wt) =>
  Math.max(
    0,
    Math.min(
      RAMP.length - 1,
      p.lvl + Math.floor(h(p.id, 100 + Math.floor((wt + 5) / p.step)) * 3) - 1,
    ),
  );
/** Whether the line's glyph n leaves from the field: a third of them on a wide screen, a fifth on a phone. */
export const gatherShare = (W) => (W < 600 ? 0.2 : 0.3);
export const gathers = (n, share) => h(n, 31) < share;
export const GATHER_ID = 1000000;
const FEED_ID = 4000000,
  ORIGIN_ID = 3000000;

/** The line leaves (site clock), the field leaves with it, and a gathered glyph cross-fades out of the field over XFADE. */
export const LEAVE0 = 1.85;
const LEAVE = 0.3,
  XFADE = 0.3;
const REMNANT = { dark: 0.4, light: 0.34 },
  REMNANT_SLOW = 0.35;
const isRemnant = (p) => p.id % 4 === 0;
/** The remnant's clock: it slows to REMNANT_SLOW of its drift over the second after the line leaves (continuous). */
export function remnantTime(wt) {
  if (wt <= LEAVE0) return wt;
  const x = wt - LEAVE0;
  return (
    LEAVE0 +
    REMNANT_SLOW * x +
    (1 - REMNANT_SLOW) * (x < 1 ? x - x ** 3 + x ** 4 / 2 : 0.5)
  );
}
/** The ambient particles (ids 0..n-1) and, of those, the remnant's. */
export const ambientCount = (W, H) => Math.round(fieldCount(W, H) * AMBIENT);
export const remnantCount = (W, H) => {
  let n = 0;
  for (let i = 0; i < ambientCount(W, H); i++) if (isRemnant({ id: i })) n++;
  return n;
};

/** A particle anchored to pass through (ax, ay) at time ta (no wrap): the field's drift and sway around that point. */
function anchored(p, t, ta, ax, ay) {
  const sw = (u) => Math.sin((u / p.per) * Math.PI * 2 + p.ph) * p.amp;
  return [
    ax + p.vx * (t - ta) + sw(t) - sw(ta),
    ay + p.vy * (t - ta) + (sw(t) - sw(ta)) * 0.6,
  ];
}

/**
 * The plan for the field feeding the mark (every cell): each body cell waits until its character lands, 0.04–0.14 s
 * after the decode front would resolve it; the character leaves a field position 1.7–3.7 R out near its cell's bearing
 * and flies 0.45–0.75 s on a slight arc. The mark's own gathering glyphs leave from field particles just beyond the
 * kernel's start ring. cells: the mark's body cells in its 320 px box ({ i, j, x, y, frontS }); box: that box's top-left
 * in the viewport; mark: { cx, cy, R }; gather(index, cycle): the kernel's gathering flight.
 */
export function markFeed({ cells, box, mark, W, H, gather, gatherCount }) {
  const flights = [],
    waits = new Map();
  cells.forEach((c, k) => {
    const land = c.frontS + 0.04 + 0.1 * h(k, 55);
    const D = 0.45 + 0.3 * h(k, 52);
    const tx = box.x + c.x,
      ty = box.y + c.y;
    const th = Math.atan2(ty - mark.cy, tx - mark.cx) + (h(k, 54) - 0.5) * 1.0,
      dist = mark.R * (1.7 + 2.0 * h(k, 53));
    const lx = Math.min(W - 12, Math.max(12, mark.cx + Math.cos(th) * dist)),
      ly = Math.min(H - 12, Math.max(12, mark.cy + Math.sin(th) * dist));
    flights.push({
      p: particle(FEED_ID + k, W),
      tx,
      ty,
      lx,
      ly,
      land,
      emit: land - D,
      D,
      arc: (h(k, 56) - 0.5) * 0.5,
    });
    waits.set(c.j * 40 + c.i, land);
  });
  const origins = new Map();
  const originOf = (index, cycle, emitS) => {
    const key = index * 16 + cycle;
    if (origins.has(key)) return origins.get(key).box;
    const f = gather(index, cycle);
    const fx = box.x + f.from.x,
      fy = box.y + f.from.y;
    const dx = fx - mark.cx,
      dy = fy - mark.cy,
      d = Math.hypot(dx, dy) || 1;
    const out = mark.R * (0.3 + 0.9 * h(key, 61)),
      side = (h(key, 62) - 0.5) * mark.R * 0.6;
    const ax = fx + (dx / d) * out - (dy / d) * side,
      ay = fy + (dy / d) * out + (dx / d) * side;
    const o = {
      p: particle(ORIGIN_ID + key, W),
      ax,
      ay,
      emit: emitS,
      box: { x: ax - box.x, y: ay - box.y },
    };
    origins.set(key, o);
    return o.box;
  };
  for (let index = 0; index < gatherCount; index++)
    for (let cycle = 0; cycle < 3; cycle++)
      originOf(index, cycle, gather(index, cycle).emitS);
  return {
    flights,
    waits,
    gatherFrom: originOf,
    origins: [...origins.values()],
  };
}

const sheets = new Map();
/** The ramp in the mark's grey (the theme's secondary ink), one tile per character at the device cell. */
function sheetFor(theme, dpr) {
  const key = `${theme}|${dpr}`;
  if (sheets.has(key)) return sheets.get(key);
  if (!document.fonts?.check(`12px "${RAMP_FONT}"`)) return null;
  const cw = Math.round(CELL[0] * dpr),
    ch = Math.round(CELL[1] * dpr);
  const c = document.createElement('canvas');
  c.width = cw * RAMP.length;
  c.height = ch;
  const x = c.getContext('2d');
  if (!x) return null;
  x.fillStyle = theme === 'dark' ? '#A6A39F' : '#58585D';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.font = `${Math.round(ch * 0.94)}px "${RAMP_FONT}"`;
  [...RAMP].forEach((g, i) =>
    x.fillText(g, i * cw + cw / 2, ch / 2 + ch * 0.04),
  );
  const s = { c, cw, ch };
  sheets.set(key, s);
  return s;
}
const putter = (ctx, sheet, dpr) => (lv, x, y, a) => {
  if (a < 0.01) return 0;
  ctx.globalAlpha = Math.min(1, a);
  ctx.drawImage(
    sheet.c,
    lv * sheet.cw,
    0,
    sheet.cw,
    sheet.ch,
    Math.round((x - CELL[0] / 2) * dpr),
    Math.round((y - CELL[1] / 2) * dpr),
    sheet.cw,
    sheet.ch,
  );
  return 1;
};

/**
 * The field during the intro, drawn into `ctx` (device pixels, no transform) under the mark.
 * plan: { W, H, gather: [{ n, emit }] }. o: { theme, dpr, t (scene clock), wt (site clock), quiet: { line, mark, Q },
 * free(x, y), feed: markFeed() or null, markAlpha }. Returns the glyphs drawn, or -1 while the face is loading.
 */
export function createIntroField(plan) {
  const parts = Array.from(
    { length: ambientCount(plan.W, plan.H) },
    (_, i) => ({ p: particle(i, plan.W), gather: null }),
  );
  for (const g of plan.gather)
    parts.push({ p: particle(GATHER_ID + g.n, plan.W), gather: g });
  function quiet(x, y, q) {
    const dx = Math.max(q.line.x0 - x, 0, x - q.line.x1),
      dy = Math.max(q.line.y0 - y, 0, y - q.line.y1);
    const dLine = Math.hypot(dx, dy);
    const dMark = q.mark
      ? Math.max(0, Math.hypot(x - q.mark.cx, y - q.mark.cy) - 1.6 * q.mark.R)
      : 1e9;
    return smooth(Math.min(dLine, dMark) / q.Q);
  }
  return function draw(ctx, o) {
    const sheet = sheetFor(o.theme, o.dpr);
    if (!sheet) return -1;
    const put = putter(ctx, sheet, o.dpr);
    const lightK = o.theme === 'light' ? 1.2 : 1;
    const leave = 1 - smooth((o.wt - LEAVE0) / LEAVE);
    let drawn = 0;
    for (const { p, gather } of parts) {
      let a = p.a0 * lightK;
      const remnant = !gather && isRemnant(p);
      if (gather) {
        // The line's glyph: drawn until it leaves the field; it fades as the line's flyer fades in at the same spot.
        if (o.wt >= gather.emit + XFADE) continue;
        a *= 1 - smooth((o.wt - gather.emit) / XFADE);
      } else if (remnant) {
        a =
          p.a0 * (lightK + ((REMNANT[o.theme] ?? 0.4) - lightK) * (1 - leave));
      } else a *= leave;
      if (a < 0.01) continue;
      const [x, y] = pos(p, remnant ? remnantTime(o.wt) : o.wt, plan.W, plan.H);
      // Quiet around the lock-up while it stands; once the line has left the remnant keeps to empty page instead.
      if (remnant && o.wt > LEAVE0) {
        if (o.free && !o.free(x, y)) continue;
      } else a *= quiet(x, y, o.quiet);
      const lv =
        remnant && o.wt > LEAVE0
          ? Math.min(4, Math.max(1, level(p, remnantTime(o.wt))))
          : level(p, o.wt);
      drawn += put(lv, x, y, a);
    }
    if (o.feed) {
      // The mark's own gathering glyphs wait as field particles until the kernel's flight takes them.
      for (const g of o.feed.origins) {
        if (o.t >= g.emit + 0.2 || o.t < -1) continue;
        const [x, y] = anchored(g.p, o.t, g.emit, g.ax, g.ay);
        drawn += put(
          level(g.p, o.t),
          x,
          y,
          Math.max(0.25, g.p.a0) *
            lightK *
            o.markAlpha *
            (1 - smooth((o.t - g.emit) / 0.2)),
        );
      }
      // The feed: drift, then fly to the cell, brightening and densifying, and hand over to the cell as it resolves.
      for (const f of o.feed.flights) {
        if (o.t >= f.land + 0.05) continue;
        const pre = Math.max(0.25, f.p.a0) * lightK;
        if (o.t < f.emit) {
          const [x, y] = anchored(f.p, o.t, f.emit, f.lx, f.ly);
          drawn += put(level(f.p, o.t), x, y, pre);
          continue;
        }
        const u = clamp((o.t - f.emit) / f.D),
          e = u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) ** 2;
        const dx = f.tx - f.lx,
          dy = f.ty - f.ly;
        const cx = (f.lx + f.tx) / 2 - dy * f.arc,
          cy = (f.ly + f.ty) / 2 + dx * f.arc;
        const x = (1 - e) ** 2 * f.lx + 2 * (1 - e) * e * cx + e * e * f.tx,
          y = (1 - e) ** 2 * f.ly + 2 * (1 - e) * e * cy + e * e * f.ty;
        const a =
          (pre + (0.85 - pre) * e) *
          (1 - smooth((o.t - (f.land - 0.05)) / 0.1));
        drawn += put(
          Math.round(level(f.p, o.t) + (6 - level(f.p, o.t)) * e),
          x,
          y,
          a,
        );
      }
    }
    ctx.globalAlpha = 1;
    return drawn;
  };
}

/** The remnant's frame interval: at 2–5 px/s a step is under 0.4 px. */
export const REMNANT_FPS = 15;

/**
 * The remnant after the intro: its own canvas over the first viewport of the page (it scrolls with it), drawing the
 * quarter of the ambient field that stays, on empty page only (`free`), at REMNANT_FPS. Its loop stops while the
 * document is hidden or `hero` is out of the viewport and resumes where it was. Never under reduced motion.
 * start: the site clock (s) to continue from. theme(): the page's theme now. free(): a fresh empty-page test (layout).
 */
export function createRemnant({ start, theme, free, hero }) {
  if (matchMedia?.('(prefers-reduced-motion: reduce)').matches) return null;
  const canvas = document.createElement('canvas');
  canvas.className = 'intro-remnant';
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  let W = 0,
    H = 0,
    dpr = 1,
    parts = [],
    isFree = free();
  const size = () => {
    W = innerWidth;
    H = innerHeight;
    dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    parts = [];
    for (let i = 0; i < ambientCount(W, H); i++) {
      const p = particle(i, W);
      if (isRemnant(p)) parts.push(p);
    }
    isFree = free();
  };
  size();
  let wt = start,
    last = 0,
    due = 0,
    timer = 0,
    onScreen = true,
    running = false,
    frames = 0;
  function paint() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    frames++;
    const th = theme(),
      sheet = sheetFor(th, dpr);
    if (!sheet) return;
    const put = putter(ctx, sheet, dpr),
      rt = remnantTime(wt);
    for (const p of parts) {
      const [x, y] = pos(p, rt, W, H);
      if (!isFree(x, y)) continue;
      put(
        Math.min(4, Math.max(1, level(p, rt))),
        x,
        y,
        p.a0 * (REMNANT[th] ?? 0.4),
      );
    }
    ctx.globalAlpha = 1;
  }
  // A timer, not a frame loop: nothing wakes between its frames. Each frame is due a fixed interval after the last one
  // was due, so a late timer does not slow the rate.
  const STEP = 1000 / REMNANT_FPS;
  function frame() {
    timer = 0;
    if (!running) return;
    const now = performance.now();
    wt += Math.min(0.25, (now - last) / 1000);
    last = now;
    paint();
    due = Math.max(now - STEP, due + STEP);
    timer = setTimeout(frame, Math.max(0, due + STEP - now));
  }
  function sync() {
    const want = onScreen && !document.hidden && !!canvas.isConnected;
    if (want === running) return;
    running = want;
    if (running) {
      last = due = performance.now();
      timer = setTimeout(frame, STEP);
    } else {
      clearTimeout(timer);
      timer = 0;
    }
  }
  const io =
    typeof IntersectionObserver === 'function' && hero
      ? new IntersectionObserver((es) => {
          onScreen = es[es.length - 1].isIntersecting;
          sync();
        })
      : null;
  io?.observe(hero);
  const onResize = () => {
    size();
    paint();
  };
  document.addEventListener('visibilitychange', sync);
  addEventListener('resize', onResize);
  return {
    canvas,
    /** Mounts it (painted at once, so the hand-off from the intro shows no gap) and starts its loop. */
    mount(parent = document.body) {
      parent.appendChild(canvas);
      paint();
      sync();
    },
    /** Re-reads the layout (the hero settled or reflowed). */
    relayout() {
      isFree = free();
      paint();
    },
    destroy() {
      running = false;
      clearTimeout(timer);
      io?.disconnect();
      document.removeEventListener('visibilitychange', sync);
      removeEventListener('resize', onResize);
      canvas.remove();
    },
    get running() {
      return running;
    },
    get time() {
      return wt;
    },
    get frames() {
      return frames;
    },
    get count() {
      return parts.length;
    },
  };
}
