// The supporter planet, shared by /supporters (and /s/<n>) and /open: a disc of dots where each supporter number lights one
// dot, in the order the smile grows, the first at the lower limb. Static art that any supporters.json can draw; the only
// state is the file and, on /s/<n>, the holder's own entry. Markup from supporterPlanetHTML, behaviour from
// mountSupporterPlanet; the look lives in support.css (.wp).
import { prep, disc } from './badge-art.js';
import { reduced } from './lab-shim.js';
import { PLANET_SAMPLER } from './planet.mjs';
import { escapeHtml as esc } from './publicWalls.ts';

const { PLANET_PALETTES, gradient, BAYER } = PLANET_SAMPLER;
const SMILE = [0, 0.6, -0.8];
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * The numbers to light, of the first `capacity`. `total` counts active supporters, and numbers are permanent, so a refund
 * leaves a gap and a supporter can hold a number above `total`. The listed numbers are lit first; a file that lists
 * fewer supporters than it counts fills up with the lowest numbers, so `total` dots are lit.
 */
export function litSupporterNumbers(file, capacity) {
  const beyond = file.entries.filter((e) => e.number > capacity).length;
  const want = Math.min(file.total - beyond, capacity);
  const lit = new Set();
  for (const e of file.entries) if (e.number <= capacity && lit.size < want) lit.add(e.number);
  for (let n = 1; lit.size < want; n++) lit.add(n);
  return lit;
}

/** The figure: the square art (canvas and hover tip) and its caption. `id` names the caption for aria-labelledby. */
export function supporterPlanetHTML({ id = 'wp-cap', className = '', label = 'A planet of dots. Each supporter number lights one dot, starting at the lower edge, so the lit edge widens with every person.' } = {}) {
  return `<figure class="wp${className ? ` ${className}` : ''}" data-supporter-planet aria-labelledby="${id}">
      <div class="wp__art"><canvas data-wp-canvas role="img" aria-label="${esc(label)}"></canvas><div class="dot-tip glass glass--strong" data-tip hidden></div></div>
      <figcaption id="${id}" data-wp-cap></figcaption>
    </figure>`;
}

const defaultCaption = (file) => {
  if (file === null) return 'The supporter wall is temporarily unavailable.';
  return file.total === 0
    ? 'Every supporter lights one dot, and the first waits at the edge.'
    : 'Every supporter lights one dot. The lit edge widens with each person.';
};

/**
 * Arms one planet figure. `show(file, { entry })` paints the published supporters, or an unlit planet if the wall is
 * unavailable. `repaint()` follows a theme change and `resize()` a new width.
 */
export function mountSupporterPlanet(
  figure,
  { caption = defaultCaption, supporterLabel } = {},
) {
  const cv = figure.querySelector('[data-wp-canvas]');
  const tip = figure.querySelector('[data-tip]');
  const cap = figure.querySelector('[data-wp-cap]');
  let file;
  let entry = null;
  let wp = null;
  let risen = false;
  let seen = false;
  let baseCanvas = null;
  let baseBuilt = false;
  let cvRect = null;
  let cvRectDirty = true;
  const invalidateRect = () => {
    cvRectDirty = true;
  };
  addEventListener('scroll', invalidateRect, { passive: true });
  const readRect = () => {
    if (!cvRect || cvRectDirty) {
      cvRect = cv.getBoundingClientRect();
      cvRectDirty = false;
    }
    return cvRect;
  };

  function build() {
    const S = cv.parentElement.clientWidth;
    if (!S || file === undefined) {
      wp = null;
      return;
    }
    const r = S * 0.46;
    const pitch = Math.max(5, S / 92);
    const n = Math.ceil(r / pitch);
    const lat = [];
    for (let j = -n; j <= n; j++)
      for (let i = -n; i <= n; i++) {
        const x = i * pitch,
          y = j * pitch;
        const px = x / r,
          py = y / r,
          d2 = px * px + py * py;
        if (d2 >= 1) continue;
        const lambert =
          px * SMILE[0] + py * SMILE[1] + Math.sqrt(1 - d2) * SMILE[2];
        lat.push({
          x,
          y,
          order: lambert + BAYER[(j & 3) * 4 + (i & 3)] * 0.05,
        });
      }
    lat.sort((a, b) => b.order - a.order);
    const names = new Map(
      file?.entries.filter((e) => e.name).map((e) => [e.number, e]),
    );
    const lit = file && litSupporterNumbers(file, lat.length);
    lat.forEach((d, k) => {
      d.number = k + 1;
      d.lit = lit?.has(d.number) ?? false;
      d.entry = names.get(d.number) || null;
      d.rgb = gradient(
        PLANET_PALETTES.dark.body,
        clamp01(k / lat.length) * 0.96,
      ).map((v) => v | 0);
      d.fill = `rgb(${d.rgb})`;
    });
    baseBuilt = false;
    cvRectDirty = true;
    wp = { S, r, pitch, lat, litDots: lat.filter((d) => d.lit), cx: S / 2, cy: S / 2 };
  }

  function paintBase(c, progress) {
    const { r, pitch, lat, litDots, cx, cy } = wp;
    disc(c, cx, cy, r + pitch * 0.5, 'night');
    // night dots: everyone who could still come
    c.fillStyle = 'rgba(92,106,186,.26)';
    c.beginPath();
    for (const d of lat) {
      if (d.lit) continue;
      c.moveTo(cx + d.x + pitch * 0.2, cy + d.y);
      c.arc(cx + d.x, cy + d.y, pitch * 0.2, 0, 7);
    }
    c.fill();
    const upto = Math.floor(litDots.length * progress);
    const byFill = new Map();
    for (let k = 0; k < upto; k++) {
      const d = litDots[k];
      let bucket = byFill.get(d.fill);
      if (!bucket) {
        bucket = [];
        byFill.set(d.fill, bucket);
      }
      bucket.push(d);
    }
    for (const [fill, bucket] of byFill) {
      c.fillStyle = fill;
      c.beginPath();
      for (const d of bucket) {
        const rad = pitch * (d.entry ? 0.42 : 0.3);
        c.moveTo(cx + d.x + rad, cy + d.y);
        c.arc(cx + d.x, cy + d.y, rad, 0, 7);
      }
      c.fill();
    }
    if (entry && progress >= 1) {
      const d = lat[entry.number - 1];
      if (d) {
        c.strokeStyle = 'rgba(255,233,160,.95)';
        c.lineWidth = 1.5;
        c.beginPath();
        c.arc(cx + d.x, cy + d.y, pitch * 1.05, 0, 7);
        c.stroke();
      }
    }
    // No one yet: the first dot waits at the limb
    if (file?.total === 0) {
      const d = lat[0];
      c.strokeStyle = 'rgba(255,196,84,.9)';
      c.lineWidth = 1.25;
      c.beginPath();
      c.arc(cx + d.x, cy + d.y, pitch * 0.62, 0, 7);
      c.stroke();
    }
  }

  function ensureBase() {
    if (!baseCanvas) baseCanvas = document.createElement('canvas');
    if (baseBuilt) return baseCanvas;
    const bc = prep(baseCanvas, wp.S, wp.S, { css: false });
    paintBase(bc, 1);
    baseBuilt = true;
    return baseCanvas;
  }

  function draw(progress = 1, hover = null) {
    if (!wp) return;
    const { S, pitch, cx, cy } = wp;
    const c = prep(cv, S, S, { css: false });
    if (progress >= 1) {
      const base = ensureBase();
      c.drawImage(base, 0, 0, S, S);
    } else {
      paintBase(c, progress);
    }
    if (hover) {
      c.strokeStyle = 'rgba(255,255,255,.9)';
      c.lineWidth = 1.25;
      c.beginPath();
      c.arc(cx + hover.x, cy + hover.y, pitch * 1.05, 0, 7);
      c.stroke();
    }
  }

  // The dots light once, the first time the planet is on screen. Until then the disc waits unlit; under reduced motion, or
  // with no one to light, it is drawn whole at once.
  const still = () => reduced() || !file?.total;
  const rest = () => draw(risen || still() ? 1 : 0);
  function rise() {
    if (!wp) return;
    if (risen || !seen || still() || document.hidden) { if (seen) risen = true; rest(); return; }
    risen = true;
    const t0 = performance.now(); const D = 1400;
    const tick = (now) => {
      if (document.hidden) { draw(1); return; }
      const p = Math.min(1, (now - t0) / D);
      draw(1 - Math.pow(1 - p, 3));
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  if (typeof IntersectionObserver !== 'undefined') {
    const io = new IntersectionObserver(
      (list) => {
        if (list.some((e) => e.isIntersecting)) {
          seen = true;
          io.disconnect();
          rise();
        }
      },
      { threshold: 0.35 },
    );
    io.observe(cv);
  } else seen = true;

  let cur = null;
  const at = (e) => {
    const b = readRect();
    const x = e.clientX - b.left - wp.cx,
      y = e.clientY - b.top - wp.cy;
    let best = null,
      bd2 = (wp.pitch * 0.9) ** 2;
    for (const d of wp.litDots) {
      const dx = d.x - x,
        dy = d.y - y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bd2) {
        bd2 = d2;
        best = d;
      }
    }
    return best;
  };
  cv.addEventListener('pointermove', (e) => {
    if (!wp) return;
    const d = at(e);
    if (d === cur) return;
    cur = d;
    draw(1, d);
    if (!d) {
      tip.hidden = true;
      return;
    }
    tip.hidden = false;
    const label = supporterLabel?.(d.number) ?? `No. ${d.number}`;
    const detail = d.entry?.name ?? (supporterLabel ? '' : 'Name not shown');
    tip.innerHTML = `<b>${esc(label)}</b>${esc(detail)}`;
    const pad = 90;
    tip.style.left = `${Math.max(pad, Math.min(wp.S - pad, wp.cx + d.x))}px`;
    tip.style.top = `${wp.cy + d.y - wp.pitch * 1.4}px`;
  }, { passive: true });
  cv.addEventListener('pointerleave', () => {
    cur = null;
    tip.hidden = true;
    draw(1);
  });

  return {
    show(next, { entry: holder = null } = {}) {
      file = next;
      entry = holder;
      risen = false;
      cap.innerHTML = caption(file);
      build();
      rise();
    },
    repaint() {
      baseBuilt = false;
      if (wp) rest();
    },
    resize() {
      build();
      if (wp) rest();
    },
  };
}
