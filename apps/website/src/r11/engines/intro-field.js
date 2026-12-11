// The intro's floating field (design lab loading-mark-1205, website-intro/field.js, approved by the owner 12-08).
// Sparse ramp characters (. · : - = + *) in the Loading mark's grey ink, at the mark's own glyph cell (8 × 16 css px, the
// app's mono at 0.94 of the cell height), drifting slowly with a gentle sway and retyping through the ramp. Every value
// comes from a hash of the particle's id, so every load is the same.
//  - The field is there at full strength on the intro's first frame; it feeds the mark (markFeed: every body cell is
//    built by an arriving character) and a share of the era line's glyphs leave from it (gathers).
//  - It leaves with the line, except one ambient particle in four: the remnant, which stays behind the settled hero on
//    empty page only, slowed to 35% of its drift, on its own canvas at 15 fps, paused while hidden or scrolled away.
// The mark itself is drawn by intro-mark.js; this module imports only Brand's tiny palette constants so the intro engine
// can plan with it at once without pulling the mark sampler chunk into first paint.
import { loadingMarkInkHex } from '@happier-dev/brand/glyph-palette';

export const RAMP = '.·:-=+*';
export const CELL = [8, 16];
const HALF_CELL_X = CELL[0] / 2;
const HALF_CELL_Y = CELL[1] / 2;
const TWO_PI = Math.PI * 2;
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

/** Integer hash -> [0, 1). */
export const h = (n, salt) => {
  let x = (Math.imul(n | 0, 374761393) + Math.imul(salt | 0, 668265263)) | 0;
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
};
const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (v) => {
  const k = clamp(v);
  return k * k * (3 - 2 * k);
};

/** One particle per 7 500 css px^2 (1440 x 900: 173, 390 x 844: 44). */
export const fieldCount = (W, H) => Math.round((W * H) / 7500);
/** The share of the field that is ambient (C, tuned); the rest are the mark's feeders and the line's gatherers. */
export const AMBIENT = 0.6;
export function particle(id, W) {
  const k = W < 600 ? 0.75 : 1;
  const s = (5 + 9 * h(id, 3)) * k,
    th = h(id, 4) * TWO_PI;
  const a0 = 0.16 + 0.36 * h(id, 7) ** 1.3;
  const per = 3.5 + 3 * h(id, 6);
  const step = 0.55 + 0.6 * h(id, 9);
  return {
    id,
    bx: h(id, 1),
    by: h(id, 2),
    // Slow drift (5-14 px/s at 1440) with a slight rise, like dust in still air.
    vx: s * Math.cos(th),
    vy: s * Math.sin(th) - 3 * k,
    amp: (3 + 5 * h(id, 5)) * k,
    per,
    omega: TWO_PI / per,
    ph: h(id, 8) * TWO_PI,
    a0,
    lvl: 1 + Math.round((5 * (a0 - 0.16)) / 0.36),
    step,
    invStep: 1 / step,
  };
}
/** Position at website time wt (css px); wraps around the viewport with a margin, so the field never empties. */
export function pos(p, wt, W, H) {
  const m = 24,
    spanW = W + 2 * m,
    spanH = H + 2 * m;
  const sw = Math.sin(wt * p.omega + p.ph) * p.amp;
  const x =
    ((((p.bx * spanW + p.vx * (wt + 1) + sw) % spanW) + spanW) % spanW) - m;
  const y =
    ((((p.by * spanH + p.vy * (wt + 1) + sw * 0.6) % spanH) + spanH) % spanH) -
    m;
  return [x, y];
}
/** The ramp level shown now: the particle's own density, retyping a step around it. */
export const level = (p, wt) => {
  const v =
    p.lvl + Math.floor(h(p.id, 100 + Math.floor((wt + 5) * p.invStep)) * 3) - 1;
  return v < 0 ? 0 : v >= RAMP.length ? RAMP.length - 1 : v;
};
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

/**
 * The plan for the field feeding the mark (every cell): each body cell waits until its character lands, 0.04-0.14 s
 * after the decode front would resolve it; the character leaves a field position 1.7-3.7 R out near its cell's bearing
 * and flies 0.45-0.75 s on a slight arc. The mark's own gathering glyphs leave from field particles just beyond the
 * kernel's start ring. cells: the mark's body cells in its 320 px box ({ i, j, x, y, frontS }); box: that box's top-left
 * in the viewport; mark: { cx, cy, R }; gather(index, cycle): the kernel's gathering flight.
 */
export function markFeed({ cells, box, mark, W, H, gather, gatherCount, approach }) {
  const flights = [],
    waits = new Map();
  let maxFlightEnd = -Infinity;
  const lands = new Float64Array(cells.length);
  let lastLand = -Infinity;
  for (let k = 0; k < cells.length; k++) {
    const land = cells[k].frontS + 0.04 + 0.1 * h(k, 55);
    lands[k] = land;
    if (land > lastLand) lastLand = land;
  }
  for (let k = 0; k < cells.length; k++) {
    const c = cells[k];
    const land = lands[k];
    const D = 0.45 + 0.3 * h(k, 52);
    const fullX = box.x + c.x,
      fullY = box.y + c.y;
    // approach(since, endS): how large the mark stands as it comes closer (intro-mark.js). The character lands on the box
    // cell where the growing mark holds its point at its landing.
    const k0 = approach ? approach(land, lastLand) : 1;
    const tx = k0 === 1 ? fullX : box.x + (Math.floor((mark.cx + (fullX - mark.cx) * k0 - box.x) / CELL[0]) + 0.5) * CELL[0],
      ty = k0 === 1 ? fullY : box.y + (Math.floor((mark.cy + (fullY - mark.cy) * k0 - box.y) / CELL[1]) + 0.5) * CELL[1];
    const th = Math.atan2(fullY - mark.cy, fullX - mark.cx) + (h(k, 54) - 0.5) * 1.0,
      dist = mark.R * (1.7 + 2.0 * h(k, 53));
    const lx = Math.min(W - 12, Math.max(12, mark.cx + Math.cos(th) * dist)),
      ly = Math.min(H - 12, Math.max(12, mark.cy + Math.sin(th) * dist));
    const p = particle(FEED_ID + k, W);
    const emit = land - D;
    const dx = tx - lx,
      dy = ty - ly;
    const arc = (h(k, 56) - 0.5) * 0.5;
    flights.push({
      p,
      tx,
      ty,
      lx,
      ly,
      cx: (lx + tx) / 2 - dy * arc,
      cy: (ly + ty) / 2 + dx * arc,
      swEmit: Math.sin(emit * p.omega + p.ph) * p.amp,
      land,
      emit,
      D,
      invD: 1 / D,
      arc,
    });
    if (land + 0.05 > maxFlightEnd) maxFlightEnd = land + 0.05;
    waits.set(c.j * 40 + c.i, land);
  }
  const origins = new Map();
  let maxOriginEnd = -Infinity;
  const originOf = (index, cycle, emitS) => {
    const key = index * 16 + cycle;
    const existing = origins.get(key);
    if (existing) return existing.box;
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
    const p = particle(ORIGIN_ID + key, W);
    const o = {
      p,
      ax,
      ay,
      emit: emitS,
      swEmit: Math.sin(emitS * p.omega + p.ph) * p.amp,
      box: { x: ax - box.x, y: ay - box.y },
    };
    origins.set(key, o);
    if (emitS + 0.2 > maxOriginEnd) maxOriginEnd = emitS + 0.2;
    return o.box;
  };
  for (let index = 0; index < gatherCount; index++)
    for (let cycle = 0; cycle < 3; cycle++)
      originOf(index, cycle, gather(index, cycle).emitS);
  return {
    flights,
    maxFlightEnd,
    maxOriginEnd,
    waits,
    gatherFrom: originOf,
    origins: [...origins.values()],
  };
}

const sheets = new Map();
/** The ramp in the mark's grey (Brand's canonical secondary ink), one tile per character at the device cell. */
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
  x.fillStyle = loadingMarkInkHex(theme).secondary;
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

/**
 * The field during the intro, drawn into `ctx` (device pixels, no transform) under the mark.
 * plan: { W, H, gather: [{ n, emit }] }. o: { theme, dpr, t (scene clock), wt (site clock), quiet: { line, mark, Q },
 * free(x, y), feed: markFeed() or null, markAlpha }. Returns the glyphs drawn, or -1 while the face is loading.
 */
export function createIntroField(plan) {
  const spanW = plan.W + 48;
  const spanH = plan.H + 48;
  const parts = Array.from(
    { length: ambientCount(plan.W, plan.H) },
    (_, i) => {
      const p = particle(i, plan.W);
      return { p, baseX: p.bx * spanW, baseY: p.by * spanH, gather: null, remnant: isRemnant(p) };
    },
  );
  for (const g of plan.gather) {
    const p = particle(GATHER_ID + g.n, plan.W);
    parts.push({ p, baseX: p.bx * spanW, baseY: p.by * spanH, gather: g, remnant: false });
  }

  let cachedTheme = '';
  let cachedDpr = -1;
  let cachedSheet = null;

  return function draw(ctx, o) {
    if (o.theme !== cachedTheme || o.dpr !== cachedDpr || !cachedSheet) {
      cachedSheet = sheetFor(o.theme, o.dpr);
      if (cachedSheet) {
        cachedTheme = o.theme;
        cachedDpr = o.dpr;
      }
    }
    const sheet = cachedSheet;
    if (!sheet) return -1;
    const sheetCanvas = sheet.c;
    const cw = sheet.cw;
    const ch = sheet.ch;
    const dpr = o.dpr;
    const wt = o.wt;
    const rt = remnantTime(wt);
    const pastLeave0 = wt > LEAVE0;
    const lightK = o.theme === 'light' ? 1.2 : 1;
    const leave = 1 - smooth((wt - LEAVE0) / LEAVE);
    const remnantAlphaK =
      lightK + ((REMNANT[o.theme] ?? 0.4) - lightK) * (1 - leave);
    const q = o.quiet;
    const qLine = q.line;
    const qMark = q.mark;
    const qMarkR = qMark ? 1.6 * qMark.R : 0;
    const qMarkR2 = qMarkR * qMarkR;
    const qQ = q.Q;
    const qQ2 = qQ * qQ;
    const qMarkOuter2 = qMark ? (qMarkR + qQ) * (qMarkR + qQ) : 0;
    const invQ = 1 / qQ;
    const free = o.free;

    let drawn = 0;
    let lastAlpha = -1;
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i];
      const p = entry.p;
      const gather = entry.gather;
      const remnant = entry.remnant;
      let a = p.a0 * lightK;
      if (gather) {
        if (wt >= gather.emit + XFADE) continue;
        a *= 1 - smooth((wt - gather.emit) / XFADE);
      } else if (remnant) {
        a = p.a0 * remnantAlphaK;
      } else {
        a *= leave;
      }
      if (a < 0.01) continue;

      const pt = remnant ? rt : wt;
      const sw = Math.sin(pt * p.omega + p.ph) * p.amp;
      let x = (entry.baseX + p.vx * (pt + 1) + sw) % spanW;
      if (x < 0) x += spanW;
      x -= 24;
      let y = (entry.baseY + p.vy * (pt + 1) + sw * 0.6) % spanH;
      if (y < 0) y += spanH;
      y -= 24;

      if (remnant && pastLeave0) {
        if (free && !free(x, y)) continue;
      } else {
        const dx = x < qLine.x0 ? qLine.x0 - x : x > qLine.x1 ? x - qLine.x1 : 0;
        const dy = y < qLine.y0 ? qLine.y0 - y : y > qLine.y1 ? y - qLine.y1 : 0;
        if (dx === 0 && dy === 0) continue;
        let dMin;
        if (dx === 0) dMin = dy;
        else if (dy === 0) dMin = dx;
        else {
          const d2 = dx * dx + dy * dy;
          dMin = d2 >= qQ2 ? qQ : Math.sqrt(d2);
        }
        if (qMark) {
          const mx = x - qMark.cx;
          const my = y - qMark.cy;
          const m2 = mx * mx + my * my;
          if (m2 <= qMarkR2) continue;
          const cap = dMin < qQ ? qMarkR + dMin : qMarkR + qQ;
          if (m2 < cap * cap && m2 < qMarkOuter2) {
            const dMark = Math.sqrt(m2) - qMarkR;
            if (dMark < dMin) dMin = dMark > 0 ? dMark : 0;
          }
        }
        if (dMin < qQ) {
          a *= smooth(dMin * invQ);
          if (a < 0.01) continue;
        }
      }

      let lv = level(p, pt);
      if (remnant && pastLeave0) {
        if (lv < 1) lv = 1;
        else if (lv > 4) lv = 4;
      }
      const na = a > 1 ? 1 : a;
      if (na !== lastAlpha) {
        ctx.globalAlpha = na;
        lastAlpha = na;
      }
      ctx.drawImage(
        sheetCanvas,
        lv * cw,
        0,
        cw,
        ch,
        Math.round((x - HALF_CELL_X) * dpr),
        Math.round((y - HALF_CELL_Y) * dpr),
        cw,
        ch,
      );
      drawn++;
    }

    const feed = o.feed;
    if (feed) {
      const t = o.t;
      const markAlpha = o.markAlpha;
      if (markAlpha > 0.001 && t >= -1 && (feed.maxOriginEnd === undefined || t < feed.maxOriginEnd)) {
        const origins = feed.origins;
        for (let i = 0; i < origins.length; i++) {
          const g = origins[i];
          if (t >= g.emit + 0.2) continue;
          const a =
            Math.max(0.25, g.p.a0) *
            lightK *
            markAlpha *
            (1 - smooth((t - g.emit) / 0.2));
          if (a < 0.01) continue;
          const p = g.p;
          const dsw = Math.sin(t * p.omega + p.ph) * p.amp - g.swEmit;
          const dt = t - g.emit;
          const x = g.ax + p.vx * dt + dsw;
          const y = g.ay + p.vy * dt + dsw * 0.6;
          const na = a > 1 ? 1 : a;
          if (na !== lastAlpha) {
            ctx.globalAlpha = na;
            lastAlpha = na;
          }
          ctx.drawImage(
            sheetCanvas,
            level(p, t) * cw,
            0,
            cw,
            ch,
            Math.round((x - HALF_CELL_X) * dpr),
            Math.round((y - HALF_CELL_Y) * dpr),
            cw,
            ch,
          );
          drawn++;
        }
      }
      if (t < feed.maxFlightEnd) {
        const flights = feed.flights;
        for (let i = 0; i < flights.length; i++) {
          const f = flights[i];
          if (t >= f.land + 0.05) continue;
          const p = f.p;
          const pre = Math.max(0.25, p.a0) * lightK;
          let x;
          let y;
          let a;
          let lv;
          if (t < f.emit) {
            const dsw = Math.sin(t * p.omega + p.ph) * p.amp - f.swEmit;
            const dt = t - f.emit;
            x = f.lx + p.vx * dt + dsw;
            y = f.ly + p.vy * dt + dsw * 0.6;
            a = pre;
            lv = level(p, t);
          } else {
            const u = clamp((t - f.emit) * f.invD);
            const e = u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u);
            const om = 1 - e;
            x = om * om * f.lx + 2 * om * e * f.cx + e * e * f.tx;
            y = om * om * f.ly + 2 * om * e * f.cy + e * e * f.ty;
            a =
              (pre + (0.85 - pre) * e) *
              (1 - smooth((t - (f.land - 0.05)) * 10));
            const baseLv = level(p, t);
            lv = Math.round(baseLv + (6 - baseLv) * e);
          }
          if (a < 0.01) continue;
          const na = a > 1 ? 1 : a;
          if (na !== lastAlpha) {
            ctx.globalAlpha = na;
            lastAlpha = na;
          }
          ctx.drawImage(
            sheetCanvas,
            lv * cw,
            0,
            cw,
            ch,
            Math.round((x - HALF_CELL_X) * dpr),
            Math.round((y - HALF_CELL_Y) * dpr),
            cw,
            ch,
          );
          drawn++;
        }
      }
    }
    ctx.globalAlpha = 1;
    return drawn;
  };
}

/** The remnant's frame interval: at 2-5 px/s a step is under 0.4 px. */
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
    frames = 0,
    needsFullClear = true,
    prevCount = 0,
    prevCw = 0,
    prevCh = 0;
  let prevX = new Int32Array(32);
  let prevY = new Int32Array(32);
  function paint() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (needsFullClear) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      needsFullClear = false;
    } else if (prevCount > 0) {
      for (let i = 0; i < prevCount; i++) {
        ctx.clearRect(prevX[i], prevY[i], prevCw, prevCh);
      }
    }
    prevCount = 0;
    frames++;
    const th = theme(),
      sheet = sheetFor(th, dpr);
    if (!sheet) return;
    const sheetCanvas = sheet.c,
      cw = sheet.cw,
      ch = sheet.ch,
      rt = remnantTime(wt),
      remK = REMNANT[th] ?? 0.4,
      spanW = W + 48,
      spanH = H + 48;
    if (parts.length > prevX.length) {
      prevX = new Int32Array(parts.length);
      prevY = new Int32Array(parts.length);
    }
    prevCw = cw;
    prevCh = ch;
    let lastAlpha = -1;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const sw = Math.sin(rt * p.omega + p.ph) * p.amp;
      let x = (p.bx * spanW + p.vx * (rt + 1) + sw) % spanW;
      if (x < 0) x += spanW;
      x -= 24;
      let y = (p.by * spanH + p.vy * (rt + 1) + sw * 0.6) % spanH;
      if (y < 0) y += spanH;
      y -= 24;
      if (!isFree(x, y)) continue;
      const a = p.a0 * remK;
      if (a < 0.01) continue;
      const na = a > 1 ? 1 : a;
      if (na !== lastAlpha) {
        ctx.globalAlpha = na;
        lastAlpha = na;
      }
      let lv = level(p, rt);
      if (lv < 1) lv = 1;
      else if (lv > 4) lv = 4;
      const dx = Math.round((x - HALF_CELL_X) * dpr);
      const dy = Math.round((y - HALF_CELL_Y) * dpr);
      ctx.drawImage(sheetCanvas, lv * cw, 0, cw, ch, dx, dy, cw, ch);
      prevX[prevCount] = dx;
      prevY[prevCount] = dy;
      prevCount++;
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
    needsFullClear = true;
    prevCount = 0;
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
