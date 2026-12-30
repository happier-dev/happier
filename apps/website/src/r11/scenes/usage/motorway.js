// A motorway junction at night, as a photograph with a long exposure. Every light is one percent of what a month used: it comes from an
// agent, drives through a project and leaves at what became of it. One car goes round the roundabout and can't decide. Press a sign, and
// only its lights stay on. On a phone the road runs down the page.
import { mark } from '../markup.js';
import { STILL, TAU, clamp, ease, hash, run } from '../scene.js';

const AGENTS = [['claude', 'Claude Code', '#ff7437'], ['codex', 'Codex', '#f4efe2'], ['antigravity', 'Antigravity', '#7fa6ff'], ['opencode', 'OpenCode', '#67d6b0']];
const PROJECTS = ['Web shop', 'Phone app', 'Website'], ENDS = ['Merged', 'Still open', 'Closed'];
/** [agent, project, end, how many of a hundred]. An example month. */
const TRIPS = [[0, 0, 0, 14], [0, 0, 1, 3], [0, 0, 2, 2], [0, 1, 0, 12], [0, 1, 1, 3], [0, 1, 2, 2], [0, 2, 0, 4], [0, 2, 1, 1], [1, 0, 0, 10], [1, 0, 1, 2], [1, 1, 0, 8], [1, 1, 1, 2], [1, 1, 2, 3], [1, 2, 0, 3], [1, 2, 2, 1],
  [2, 0, 0, 5], [2, 0, 1, 2], [2, 0, 2, 1], [2, 1, 0, 1], [2, 1, 1, 1], [2, 2, 0, 5], [2, 2, 1, 2], [2, 2, 2, 1], [3, 0, 0, 4], [3, 0, 1, 1], [3, 0, 2, 2], [3, 1, 0, 1], [3, 1, 1, 1], [3, 2, 0, 2], [3, 2, 2, 1]];
const sum = (k, i, also = () => true) => TRIPS.reduce((n, t) => n + (t[k] === i && also(t) ? t[3] : 0), 0);
const SIGNS = [...AGENTS.map(([id, name], i) => ({ k: 0, i, name, id })), ...PROJECTS.map((name, i) => ({ k: 1, i, name })), ...ENDS.map((name, i) => ({ k: 2, i, name }))];
const ALL = '<b>A hundred lights, one month.</b> Press a sign to follow only its cars.';
function tell({ k, i, name }) {
  const n = sum(k, i), merged = sum(k, i, (t) => t[2] === 0);
  if (k < 2) return `<b>${name}: ${n} of 100.</b> ${merged} of them ended in merged work.`;
  const most = PROJECTS.map((p, q) => [sum(1, q, (t) => t[2] === i), p]).sort((a, b) => b[0] - a[0])[0];
  return `<b>${['Merged', 'Still open', 'Closed without merging'][i]}: ${n} of 100.</b> Most of it in ${most[1]}, ${most[0]}.`;
}

export const html = `<div class="us-m"><canvas aria-hidden="true"></canvas><div role="group" aria-label="Follow one agent, project or outcome">${SIGNS.map((s, n) => `<button type="button" data-k="${s.k}" data-n="${n}" aria-pressed="false">${s.id ? mark(s.id) : ''}<b>${s.name}</b><span>${sum(s.k, s.i)}</span></button>`).join('')}</div>
  <p class="mp-say"><span aria-live="polite">${ALL}</span></p></div>`;

export function mount(host) {
  const el = host.querySelector('.us-m'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], text = el.querySelector('p span');
  let W, H, tall, u, lights = [], photo, focus = -1, was = -1, mix = 1, held = false, turn = -1, ring;
  const pick = (n) => { if (n === focus) return; was = focus; focus = n; mix = 0; keys.forEach((b, i) => b.setAttribute('aria-pressed', String(i === n))); text.innerHTML = n < 0 ? ALL : tell(SIGNS[n]); };
  keys.forEach((b, n) => { b.onclick = () => { held = true; pick(n === focus ? -1 : n); if (STILL) { mix = 1; scene.redraw(); } }; });
  const on = (l, n) => n < 0 || l.t[SIGNS[n].k] === SIGNS[n].i;
  /** A place along the road (0 to 1) and across it, on a wide screen from left to right, on a phone from top to bottom. */
  const at = (along, across) => (tall ? [across, along * H] : [along * W, across]);
  function curve(c, l) { const [x0, y0] = at(-0.03, l.a), [x1, y1] = at(0.5, l.p), [x2, y2] = at(1.03, l.o), [p, q] = at(0.27, l.a), [r, s] = at(0.27, l.p), [e, f] = at(0.74, l.p), [g, h] = at(0.74, l.o); c.beginPath(); c.moveTo(x0, y0); c.bezierCurveTo(p, q, r, s, x1, y1); c.bezierCurveTo(e, f, g, h, x2, y2); }
  const bez = (a, b, c, d, k) => { const m = 1 - k; return m * m * m * a + 3 * m * m * k * b + 3 * m * k * k * c + k * k * k * d; };
  function spot(l, k) { const first = k < 0.5, q = first ? k * 2 : k * 2 - 1, along = first ? bez(-0.03, 0.27, 0.27, 0.5, q) : bez(0.5, 0.74, 0.74, 1.03, q), across = first ? bez(l.a, l.a, l.p, l.p, q) : bez(l.p, l.p, l.o, l.o, q); return at(along, across); }
  /** The photograph itself, once with every light and once for each sign. */
  function expose(n, dpr) {
    const cv = document.createElement('canvas'), c = cv.getContext('2d'); cv.width = W * dpr; cv.height = H * dpr; c.scale(dpr, dpr); c.lineCap = 'round';
    c.strokeStyle = '#1b2446'; c.lineWidth = u + 13; for (const l of lights) { curve(c, l); c.stroke(); }
    c.globalCompositeOperation = 'lighter'; for (const wide of [u * 3.4, u * 0.62]) for (const l of lights) { const lit = on(l, n); c.globalAlpha = lit ? (wide > u ? 0.055 : 0.9) : (wide > u ? 0 : 0.09); c.strokeStyle = l.hue; c.lineWidth = wide; curve(c, l); c.stroke(); }
    return cv;
  }
  const scene = {
    el, canvas, still: 1, threshold: 0.2,
    async layout(w, h, phone, dpr) {
      W = w; H = h; tall = phone; const room = tall ? W : H, edge = tall ? 26 : 46; u = tall ? 1.7 : clamp(W / 1100, 1.35, 1.9);
      // Three columns; in each, a sign's lights lie together, as wide as its share.
      const place = (k, count) => { const gap = (room - edge * 2 - 100 * u) / (count - 1 || 1); let y = edge; return Array.from({ length: count }, (_, i) => { const top = y; y += sum(k, i) * u + gap; return { top, next: top, mid: top + (sum(k, i) * u) / 2 }; }); };
      const cols = [place(0, 4), place(1, 3), place(2, 3)]; lights = [];
      const units = TRIPS.flatMap((t) => Array.from({ length: t[3] }, () => ({ t, hue: AGENTS[t[0]][2] })));
      const lay = (key, k, order) => { [...units].sort(order).forEach((l) => { l[key] = cols[k][l.t[k]].next; cols[k][l.t[k]].next += u; }); cols[k].forEach((c) => { c.next = c.top; }); };
      lay('a', 0, (a, b) => a.t[1] - b.t[1] || a.t[2] - b.t[2]); lay('p', 1, (a, b) => a.t[0] - b.t[0] || a.t[2] - b.t[2]); lay('o', 2, (a, b) => a.t[1] - b.t[1] || a.t[0] - b.t[0]);
      lights = units; const seen = Math.min(2, dpr); photo = new Map([-1, ...SIGNS.keys()].map((n) => [n, null])); photo.make = (n) => { if (!photo.get(n)) photo.set(n, expose(n, seen)); return photo.get(n); };
      keys.forEach((b, n) => { const s = SIGNS[n], [x, y] = at([0, 0.5, 1][s.k], cols[s.k][s.i].mid); b.style.cssText = tall ? `left:${clamp(x, s.k ? 58 : 42, W - (s.k ? 58 : 42))}px;top:${[8, H / 2 - 24, H - 56][s.k]}px` : `${s.k === 2 ? `right:${Math.max(26, W * 0.03)}px` : `left:${s.k ? x : Math.max(26, W * 0.03)}px`};top:${y}px`; });
      const [rx, ry] = at(tall ? 0.76 : 0.8, cols[2][1].mid - (tall ? 0 : 52)); ring = [rx + (tall ? 46 : 0), ry, tall ? 13 : 19];
    },
    frame(c, t, dt) {
      if (!held && !STILL) { const step = Math.floor(t / 2.8), show = [-1, 7, 0, 5, 9, 2]; if (step !== turn) { turn = step; pick(show[step % show.length]); } }
      mix = clamp(mix + dt / 0.35); if (mix < 1) { c.globalAlpha = 1 - ease(mix); c.drawImage(photo.make(was), 0, 0, W, H); } c.globalAlpha = STILL ? 1 : ease(mix); c.drawImage(photo.make(focus), 0, 0, W, H); c.globalAlpha = 1;
      // The cars themselves, a few at a time.
      for (let i = 0; i < lights.length; i += tall ? 3 : 2) { const l = lights[i]; if (!on(l, focus)) continue; const k = (t * (0.13 + hash(i, 2) * 0.05) + hash(i, 5)) % 1, [x, y] = spot(l, k), [bx, by] = spot(l, Math.max(0, k - 0.012)); c.strokeStyle = '#fffaf0'; c.lineWidth = u * 1.5; c.lineCap = 'round'; c.beginPath(); c.moveTo(bx, by); c.lineTo(x, y); c.stroke(); }
      // The roundabout, and the one who can't decide.
      const [x, y, r] = ring; c.strokeStyle = '#1b2446'; c.lineWidth = 13; c.beginPath(); c.arc(x, y, r, 0, TAU); c.stroke(); c.fillStyle = '#2f6b4d'; c.beginPath(); c.arc(x, y, r - 6, 0, TAU); c.fill();
      const a = STILL ? 1 : t * 2.6; c.lineWidth = 2; for (let i = 0; i < 14; i++) { c.globalAlpha = 1 - i / 14; c.strokeStyle = '#ff6a55'; c.beginPath(); c.arc(x, y, r, a - (i + 1) * 0.16, a - i * 0.16); c.stroke(); } c.globalAlpha = 1; c.fillStyle = '#fffaf0'; c.beginPath(); c.arc(x + Math.cos(a) * r, y + Math.sin(a) * r, 3, 0, TAU); c.fill();
    },
  };
  run(scene);
}
