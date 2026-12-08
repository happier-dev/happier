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

/** The figure: the square art (canvas and hover tip) and its caption. `id` names the caption for aria-labelledby. */
export function supporterPlanetHTML({ id = 'wp-cap', className = '' } = {}) {
  return `<figure class="wp${className ? ` ${className}` : ''}" data-supporter-planet aria-labelledby="${id}">
      <div class="wp__art"><canvas data-wp-canvas role="img" aria-label="A planet of dots. Each supporter number lights one dot, starting at the lower edge, so the lit edge widens with every person."></canvas><div class="dot-tip glass glass--strong" data-tip hidden></div></div>
      <figcaption id="${id}" data-wp-cap></figcaption>
    </figure>`;
}

const defaultCaption = (file) =>
  file.total === 0
    ? 'Every supporter lights one dot, and the first waits at the edge.'
    : 'Every supporter lights one dot. The lit edge widens with each person.';

/**
 * Arms one planet figure. `show(file, { entry })` paints a parsed supporters file (the dots light up once, the first time
 * the planet is on screen); `repaint()` follows a theme change and `resize()` a new width.
 */
export function mountSupporterPlanet(
  figure,
  { caption = defaultCaption } = {},
) {
  const cv = figure.querySelector('[data-wp-canvas]');
  const tip = figure.querySelector('[data-tip]');
  const cap = figure.querySelector('[data-wp-cap]');
  let file = null;
  let entry = null;
  let wp = null;
  let risen = false;
  let seen = false;

  function build() {
    const S = cv.parentElement.clientWidth;
    if (!S || !file) {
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
      file.entries.filter((e) => e.name).map((e) => [e.number, e]),
    );
    lat.forEach((d, k) => {
      d.number = k + 1;
      d.entry = names.get(d.number) || null;
      d.rgb = gradient(
        PLANET_PALETTES.dark.body,
        clamp01(k / lat.length) * 0.96,
      ).map((v) => v | 0);
    });
    wp = { S, r, pitch, lat, cx: S / 2, cy: S / 2 };
  }

  function draw(progress = 1, hover = null) {
    if (!wp) return;
    const { S, r, pitch, lat, cx, cy } = wp;
    const c = prep(cv, S, S, { css: false });
    disc(c, cx, cy, r + pitch * 0.5, 'night');
    // night dots: everyone who could still come
    c.fillStyle = 'rgba(92,106,186,.26)';
    c.beginPath();
    for (let k = file.total; k < lat.length; k++) {
      const d = lat[k];
      c.moveTo(cx + d.x + pitch * 0.2, cy + d.y);
      c.arc(cx + d.x, cy + d.y, pitch * 0.2, 0, 7);
    }
    c.fill();
    const upto = Math.floor(Math.min(file.total, lat.length) * progress);
    for (let k = 0; k < upto; k++) {
      const d = lat[k];
      c.fillStyle = `rgb(${d.rgb})`;
      c.beginPath();
      c.arc(cx + d.x, cy + d.y, pitch * (d.entry ? 0.42 : 0.3), 0, 7);
      c.fill();
    }
    const mark = (d, col, w) => {
      c.strokeStyle = col;
      c.lineWidth = w;
      c.beginPath();
      c.arc(cx + d.x, cy + d.y, pitch * 1.05, 0, 7);
      c.stroke();
    };
    if (entry && progress >= 1) {
      const d = lat[entry.number - 1];
      if (d) mark(d, 'rgba(255,233,160,.95)', 1.5);
    }
    if (hover) mark(hover, 'rgba(255,255,255,.9)', 1.25);
    // No one yet: the first dot waits at the limb
    if (file.total === 0) {
      const d = lat[0];
      c.strokeStyle = 'rgba(255,196,84,.9)';
      c.lineWidth = 1.25;
      c.beginPath();
      c.arc(cx + d.x, cy + d.y, pitch * 0.62, 0, 7);
      c.stroke();
    }
  }

  // The dots light once, the first time the planet is on screen. Until then the disc waits unlit; under reduced motion, or
  // with no one to light, it is drawn whole at once.
  const still = () => reduced() || !file.total;
  const rest = () => draw(risen || still() ? 1 : 0);
  function rise() {
    if (!wp) return;
    if (risen || !seen || still()) { if (seen) risen = true; rest(); return; }
    risen = true;
    const t0 = performance.now(); const D = 1400;
    const tick = (now) => { const p = Math.min(1, (now - t0) / D); draw(1 - Math.pow(1 - p, 3)); if (p < 1) requestAnimationFrame(tick); };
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
    const b = cv.getBoundingClientRect();
    const x = e.clientX - b.left - wp.cx,
      y = e.clientY - b.top - wp.cy;
    let best = null,
      bd = wp.pitch * 0.9;
    for (let k = 0; k < Math.min(file.total, wp.lat.length); k++) {
      const d = wp.lat[k];
      const q2 = Math.hypot(d.x - x, d.y - y);
      if (q2 < bd) {
        bd = q2;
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
    tip.innerHTML = `<b>No. ${d.number}</b>${d.entry?.name ? esc(d.entry.name) : 'Name not shown'}`;
    const pad = 90;
    tip.style.left = `${Math.max(pad, Math.min(wp.S - pad, wp.cx + d.x))}px`;
    tip.style.top = `${wp.cy + d.y - wp.pitch * 1.4}px`;
  });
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
      if (wp) rest();
    },
    resize() {
      build();
      if (wp) rest();
    },
  };
}
