// A stadium where exactly one person sits for every Action there is, each with a card. Together the cards make a picture: what the Actions
// are about, which of them ask you first, and who gets up when you look for a word. The numbers are the registry's own.
import { AREAS, HERO_SEARCH, TIER_COUNTS, TOTAL } from '../../generated/actions-catalog.js';
import { STILL, TAU, clamp, hash, isDark, press, run } from '../scene.js';
import { fmt, keys } from './parts.js';

const AREA_HUE = ['#e9b949', '#5b7fd6', '#e2674a', '#2f9a72', '#8d6bd1', '#d65f8f', '#3aa6b9', '#c9d2e4'];
const SHOWS = [
  { key: 'What asks you first', parts: [[TIER_COUNTS.allowed, 'run by themselves', '#2f9a72', '#c9f2d8'], [TIER_COUNTS.some, 'ask sometimes', '#5b7fd6'], [TIER_COUNTS.ask, 'ask you first', '#e39c25', '#fff0c2']] },
  { key: 'What they’re about', parts: AREAS.map((a, i) => [a.n, a.label, AREA_HUE[i]]) },
  { key: `Find “${HERO_SEARCH.query}”`, parts: [[HERO_SEARCH.total, `Actions match “${HERO_SEARCH.query}”`, '#ffffff'], [TOTAL - HERO_SEARCH.total, '', '']] },
];
const legend = (s) => s.parts.filter(([, l]) => l).map(([n, l, c]) => `<li style="--c:${c}"><b class="tnum">${fmt(n)}</b> ${l}</li>`).join('');

export const html = `<div class="st"><canvas role="img" aria-label="${fmt(TOTAL)} people in a stadium, one for each Action, holding up cards"></canvas><i class="st__p" aria-hidden="true"></i>
  <div class="st__l">${SHOWS.map((s, i) => `<ul${i ? '' : ' data-on'}>${legend(s)}</ul>`).join('')}</div>${keys('What the cards show', SHOWS.map((s) => s.key))}</div>`;

const SKINS = ['#f3cfb3', '#e0a87e', '#b97a50', '#8a5636', '#f0c19c'], STAY = 4.6;
export function mount(host) {
  const el = host.querySelector('.st'), canvas = el.querySelector('canvas'), lists = [...el.querySelectorAll('.st__l ul')], buttons = [...el.querySelectorAll('.a-k button')];
  let W, H, seats = [], at = 0, before = 0, turned = -9, held = false, unit = 10, wide1 = 10, still = null;
  /** The colour of seat i in show s; no colour means its card stays down. */
  const shown = (s, seat) => { if (s === 2) return seat.pick < HERO_SEARCH.total ? '#ffffff' : ''; let n = seat.order; for (const [count, , c, lit] of SHOWS[s].parts) { if (n < count) return seat.sign && lit ? lit : c; n -= count; } return ''; };
  const pick = (i, t) => { if (i === at) return; before = at; at = i; turned = t; press(buttons, i); lists.forEach((l, k) => l.toggleAttribute('data-on', k === i)); };
  const scene = { el, canvas, still: 2, threshold: 0.2,
    layout(w, h) {
      W = w; H = h; still = null; unit = Math.sqrt((W * H * 0.86) / TOTAL); const rows = Math.max(9, Math.round((H * 0.9) / (unit * 1.12))), all = []; let left = TOTAL;
      // Rows get longer towards the back, as they do in a stadium; the last one takes what is left.
      for (let r = 0; r < rows; r++) { const share = 0.8 + (0.4 * r) / (rows - 1), n = r === rows - 1 ? left : Math.round((TOTAL / rows) * share); left -= n; for (let i = 0; i < n; i++) all.push([r, (i + 0.5) / n]); }
      const step = (H * 0.89) / rows;
      seats = all.map(([r, u], i) => { const wide = W * (0.985 + 0.05 * (r / rows)), x = W / 2 + (u - 0.5) * wide, bow = Math.cos((u - 0.5) * Math.PI) * H * 0.075; return { x, y: H - step * 0.5 - r * step + bow - H * 0.075, u, r, s: 0.98 - 0.12 * (r / rows), skin: SKINS[Math.floor(hash(i, 3) * 5)], late: hash(i, 7) }; });
      [...seats].sort((a, b) => a.u - b.u || a.r - b.r).forEach((s, i) => { s.order = i; }); [...seats].sort((a, b) => a.late - b.late).forEach((s, i) => { s.pick = i; }); seats.sort((a, b) => b.r - a.r); wide1 = (W * rows) / TOTAL;
      // A tick over the ones that run, a question mark over the ones that ask: drawn once, then read back seat by seat.
      const paper = document.createElement('canvas'); paper.width = Math.ceil(W); paper.height = Math.ceil(H); const p = paper.getContext('2d', { willReadFrequently: true }), half = (W * TIER_COUNTS.allowed) / TOTAL; p.lineWidth = H * 0.12; p.lineCap = p.lineJoin = 'round'; const q = Math.min(H * 0.62, half * 0.5), mid = H * 0.47;
      p.beginPath(); p.moveTo(half / 2 - q * 0.5, mid + q * 0.06); p.lineTo(half / 2 - q * 0.14, mid + q * 0.42); p.lineTo(half / 2 + q * 0.56, mid - q * 0.4); p.stroke(); p.font = `600 ${(q * 1.25).toFixed(0)}px Inter, sans-serif`; p.textAlign = 'center'; p.textBaseline = 'middle'; p.fillText('?', half + (W - half) / 2, mid);
      const ink = p.getImageData(0, 0, paper.width, paper.height).data; seats.forEach((s) => { s.sign = s.x >= 0 && s.x < W && s.y >= 0 && s.y < H && ink[(Math.floor(s.y) * paper.width + Math.floor(s.x)) * 4 + 3] > 90; });
    },
    frame(c, t) {
      if (!STILL && !held && t - Math.max(turned, 0) > STAY) pick((at + 1) % SHOWS.length, t);
      const roll = ((t * 0.34) % 1.6) - 0.15, body = isDark() ? ['#29465f', '#33536e', '#223c53', '#3b4a63'] : ['#3a6a92', '#4a7ba4', '#2f5b80', '#4d6f99'];
      const draw = (g, s) => {
        const k = STILL ? 1 : clamp((t - turned - s.u * 0.75 - s.late * 0.12) / 0.34), now = shown(k < 0.5 ? before : at, s), wave = STILL || g !== c ? 0 : Math.max(0, 1 - Math.abs(s.u - roll) * 11), up = at === 2 && now && g === c ? Math.abs(Math.sin(t * 5 + s.late * 6)) * unit * 0.45 : 0, size = Math.min(wide1, unit * 1.05) * s.s, y = s.y - wave * unit * 0.5 - up;
        g.fillStyle = s.skin; g.beginPath(); g.arc(s.x, y - size * 0.34, size * 0.31, 0, TAU); g.fill(); g.fillStyle = body[Math.floor(s.late * 4)]; g.fillRect(s.x - size * 0.42, y - size * 0.06, size * 0.84, size * 0.66);
        if (now) { const high = size * 0.72 * Math.max(0.08, Math.abs(Math.cos(k * Math.PI))); g.fillStyle = now; g.fillRect(s.x - size * 0.48, y + size * 0.62 - high, size * 0.96, high); }
      };
      if (STILL || t - turned < 1.3) { still = null; for (const s of seats) draw(c, s); return; }
      // Once the cards are up nobody moves but the wave, so the crowd is one picture and only a strip of it is drawn again.
      if (!still) { still = document.createElement('canvas'); still.width = canvas.width; still.height = canvas.height; const g = still.getContext('2d'); g.scale(canvas.width / W, canvas.height / H); for (const s of seats) draw(g, s); }
      c.drawImage(still, 0, 0, W, H); const x = W / 2 + (roll - 0.5) * W * 1.01, wide = W * 0.12;
      if (x > -wide && x < W + wide) { c.save(); c.beginPath(); c.rect(x - wide, 0, wide * 2, H); c.clip(); c.clearRect(x - wide, 0, wide * 2, H); for (const s of seats) if (Math.abs(s.x - x) < wide + unit) draw(c, s); c.restore(); }
      if (at === 2) for (const s of seats) if (s.pick < HERO_SEARCH.total) draw(c, s);
    } };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; pick(i, STILL ? -9 : now()); if (STILL) scene.redraw(); }; }); let last = 0; const now = () => last, draw = scene.frame; scene.frame = (c, t, dt) => { last = t; draw(c, t, dt); };
  return run(scene);
}
