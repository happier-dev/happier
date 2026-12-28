// The thread taken at its word: one long scarf that runs in from the left edge of the screen and is still on the needles. Every agent
// is a ball of yarn with its logo on it. Press another ball and the next stitches are in its colour, with its logo knitted in; the
// scarf stays one piece.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, TAU, bitmap, clamp, hash, isDark, press, run, set } from '../scene.js';

/** `did` is what each stretch of the scarf was, one after another; `yarn` is the agent's colour, `in` the colour of its knitted logo. */
const AGENTS = [
  { id: 'claude', name: 'Claude Code', yarn: '#d9683c', in: '#ffe9d6', did: ['Fixed the redirect', 'Took over again', 'Tidied up the guard'] },
  { id: 'codex', name: 'Codex', yarn: '#efe9dc', in: '#2b2722', did: ['Added a test for it', 'Made it faster', 'Fixed a flaky test'] },
  { id: 'antigravity', name: 'Antigravity', yarn: '#5478f0', in: '#eaf0ff', did: ['Checked it in a browser', 'Tried odd addresses', 'Checked it on a phone'] },
  { id: 'opencode', name: 'OpenCode', yarn: '#2f9a63', in: '#e4ffef', did: ['Wrote the release note', 'Updated the docs', 'Cleaned the changelog'] },
];
const ORDER = [0, 1, 0, 2, 0, 3], TURN = 8.5, SAYS = {
  start: 'Press another agent, and it carries on with the same thread.',
  to: (a) => `${a.name} has the thread. It starts with a recap of what came before.`,
  back: 'Back to Claude Code. It resumes its own session, not a copy.',
};
const LABELS = 6;

export const html = `<div class="knt"><canvas aria-hidden="true"></canvas><div class="knt__l" aria-hidden="true">${Array.from({ length: LABELS }, () => '<p><b></b><span></span></p>').join('')}</div>
  <div class="knt__k" role="group" aria-label="Who carries on">${AGENTS.map((a, i) => `<button type="button" data-e="${a.id}" aria-pressed="${!i}"><i>${mark(a.id)}</i><span>${a.name}</span></button>`).join('')}</div></div>
  <p class="knt__s ed-reserve"><span aria-live="polite">${SAYS.start}</span>${reserveHTML([SAYS.start, SAYS.back, ...AGENTS.map(SAYS.to)])}</p>`;

export function mount(host) {
  const el = host.querySelector('.knt'), keys = [...el.querySelectorAll('.knt__k button')], labels = [...el.querySelectorAll('.knt__l p')], says = host.querySelector('.knt__s span');
  let W, H, small, S, ROWS, X, top, balls, sprites = [], logos = [], rowsMade = new Map(), scale = 1, bands, held = false, turn = 0, since = 0, done = 0, spin = AGENTS.map((_, i) => i * 2), hop = AGENTS.map(() => 9);
  const times = AGENTS.map(() => 0), begin = (who, at) => ({ who, at, did: AGENTS[who].did[times[who]++ % 3] });
  const last = () => bands[bands.length - 1];
  /** One stitch: two strands that meet on the left, where the row before holds them. */
  const stitch = (hue, dpr) => { const c = document.createElement('canvas'), n = Math.ceil(S * dpr) + 2; c.width = n; c.height = n; const g = c.getContext('2d'); g.scale(dpr, dpr); g.lineCap = 'round'; for (const [w, a] of [[S * 0.5, '#000'], [S * 0.44, hue]]) { g.strokeStyle = a; g.globalAlpha = a === '#000' ? 0.34 : 1; g.lineWidth = w; for (const y of [0.25, 0.75]) { g.beginPath(); g.moveTo(S * 0.2, S * 0.5 + (y - 0.5) * S * 0.24); g.lineTo(S * 0.92, S * (y < 0.5 ? 0.2 : 0.8)); g.stroke(); } } g.globalAlpha = 0.22; g.strokeStyle = '#fff'; g.lineWidth = 1; for (const s of [-1, 1]) { g.beginPath(); g.moveTo(S * 0.3, S * (0.5 + s * 0.1)); g.lineTo(S * 0.86, S * (0.5 + s * 0.27)); g.stroke(); } return c; };
  /** The logo in stitches. A cell is knitted in the second colour when the logo covers half of it. */
  const pattern = async (id, n) => { const im = await bitmap(id, n * 6, '#000'), c = document.createElement('canvas'); c.width = c.height = n * 6; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0, n * 6, n * 6); const d = g.getImageData(0, 0, n * 6, n * 6).data; return Array.from({ length: n * n }, (_, i) => { let sum = 0; for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) sum += d[(((i / n | 0) * 6 + y) * n * 6 + (i % n) * 6 + x) * 4 + 3]; return sum > 36 * 118; }); };
  const inLogo = (who, col, row, n) => { const pad = (ROWS - n) / 2, x = (col - 5) % (n + 16), y = row - pad; return col >= 5 && x < n && y >= 0 && y < n && logos[who]?.[y * n + x]; };
  /** A finished row of stitches, from top to bottom. Drawn once and kept, so a frame is a few dozen pictures. */
  const column = (who, col) => { const key = `${who}|${col}`; if (!rowsMade.has(key)) { const m = document.createElement('canvas'); m.width = Math.ceil((S + 1) * scale); m.height = Math.ceil((ROWS * S + 1) * scale); const g = m.getContext('2d'); g.scale(scale, scale); for (let r = 0; r < ROWS; r++) { const edge = (r === 1 || r === ROWS - 2) && col % 4 < 2; g.drawImage(sprites[who][inLogo(who, col, r, 13) || edge ? 1 : 0], 0, r * S, S + 1, S + 1); } rowsMade.set(key, m); } return rowsMade.get(key); };
  const change = (who, line) => { if (last().who === who) return; bands = [...bands.filter((b, i) => i > bands.length - LABELS), begin(who, Math.ceil(done))]; hop[who] = 0; press(keys, who); set(says, line); since = 0; };
  const scene = {
    el, canvas: el.querySelector('canvas'), threshold: 0.2, still: 6,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = phone; scale = dpr; S = small ? 11 : 13; ROWS = small ? 15 : 17; X = small ? W * 0.76 : W * (W > 1500 ? 0.575 : 0.56); top = small ? 74 : 62;
      const box = scene.canvas.getBoundingClientRect(); balls = keys.map((k) => { const r = k.firstElementChild.getBoundingClientRect(); return [r.left - box.left + r.width / 2, r.top - box.top + r.height / 2, r.width / 2]; });
      sprites = AGENTS.map((a) => [stitch(a.yarn, dpr), stitch(a.in, dpr)]); logos = await Promise.all(AGENTS.map((a) => pattern(a.id, 13).catch(() => null))); rowsMade.clear();
      if (!bands) { done = 200; bands = [begin(3, 95), begin(2, 122), begin(1, 149), begin(0, 176)]; }
    },
    frame(c, t, dt) {
      since += dt; done += dt * 2.7; if (!held && since > TURN) { turn = (turn + 1) % ORDER.length; const who = ORDER[turn]; change(who, who ? SAYS.to(AGENTS[who]) : SAYS.back); }
      const now = last().who, n = Math.floor(done), slip = (done - n) * S, high = ROWS * S, sway = (x) => Math.sin(x * 0.0052 - t * 0.55) * (small ? 5 : 9) * clamp((X - x) / 260);
      c.fillStyle = isDark() ? 'rgba(0,0,0,.34)' : 'rgba(40,28,14,.10)'; c.beginPath(); for (let x = -10; x <= X; x += 30) c.lineTo(x, top + high + 11 + sway(x)); for (let x = X; x >= -10; x -= 30) c.lineTo(x, top + 14 + sway(x)); c.fill();
      let b = bands.length - 1;
      for (let i = n; i >= 0; i--) {
        const x = X - (n - i) * S - slip; if (x < -S) break; while (b > 0 && i < bands[b].at) b--; const { who, at } = bands[b], y0 = top + sway(x), rows = i === n ? Math.ceil((done - n) * ROWS) : ROWS;
        const strip = column(who, i - at); if (rows) c.drawImage(strip, 0, 0, strip.width, Math.ceil(rows * S * scale), x, y0, strip.width / scale, Math.ceil(rows * S * scale) / scale);
      }
      // The needles: one holds the last row, the other makes the next stitch.
      const tip = top + ((done % 1) * ROWS) * S, wood = (x0, y0, x1, y1) => { c.lineCap = 'round'; for (const [w, hue] of [[9, '#8d6a3f'], [6.5, '#d9b684'], [2, 'rgba(255,255,255,.4)']]) { c.lineWidth = w; c.strokeStyle = hue; c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke(); } c.fillStyle = '#b5834b'; c.beginPath(); c.arc(x0, y0, 10, 0, TAU); c.fill(); };
      const [bx, by, br] = balls[now], jig = Math.sin(t * 9) * 4;
      // The yarn runs from the stitch down to the ball that is in use.
      c.strokeStyle = AGENTS[now].yarn; c.lineWidth = small ? 4 : 5; c.beginPath(); c.moveTo(X + 4, tip); if (small) c.bezierCurveTo(X + 70, top + high + 70, bx + 20, top + high + 50, bx, by - br + 4); else c.bezierCurveTo(X + 60, tip + 150, bx - 90, by - 190 + jig, bx, by - br + 4); c.stroke();
      wood(X + 16, top - 46, X - 5, top + high + 26); wood(X + (small ? 76 : 150), tip + 52 + jig, X - 9, tip - 9 + jig * 0.5);
      AGENTS.forEach((a, i) => {
        const [x, y0, r] = balls[i], up = hop[i] < 0.62 ? Math.sin((hop[i] / 0.62) * Math.PI) * 30 : 0, y = y0 - up; hop[i] += dt; if (i === now) spin[i] += dt * 0.9;
        c.fillStyle = isDark() ? 'rgba(0,0,0,.4)' : 'rgba(40,28,14,.13)'; c.beginPath(); c.ellipse(x, y0 + r + 2, r * (0.86 - up / 90), 7, 0, 0, TAU); c.fill();
        c.save(); c.translate(x, y); c.rotate(spin[i]); c.beginPath(); c.arc(0, 0, r, 0, TAU); c.fillStyle = a.yarn; c.fill(); c.clip(); c.lineWidth = 1.6;
        for (let k = 0; k < 4; k++) { c.rotate(1.1 + hash(k, i)); for (let j = -3; j <= 3; j++) { c.strokeStyle = j % 2 ? 'rgba(0,0,0,.17)' : 'rgba(255,255,255,.22)'; c.beginPath(); c.ellipse(j * 5 + (k % 2 ? r * 0.36 : -r * 0.4), 0, r * 0.4, r * 1.14, 0, 0, TAU); c.stroke(); } }
        c.restore(); c.fillStyle = a.yarn; c.beginPath(); c.arc(x, y, r * 0.56, 0, TAU); c.fill(); keys[i].firstElementChild.style.transform = up ? `translateY(${-up.toFixed(1)}px)` : '';
      });
      labels.forEach((p, i) => {
        // A label stands where its stretch begins, held at the edge of the screen until the next one needs the place.
        const at = (b) => X - (done - b.at) * S, band = bands[bands.length - 1 - i]; if (!band) { p.style.opacity = 0; return; } const x = Math.max(at(band) + 4, small ? 14 : 24), room = (i ? at(bands[bands.length - i]) : X) - x; p.style.opacity = clamp((room - (i ? 150 : 0)) / 30);
        set(p.firstChild, AGENTS[band.who].name); set(p.lastChild, band.did); p.style.transform = `translate(${x.toFixed(1)}px, ${(top + high + 24).toFixed(1)}px)`;
      });
    },
  };
  keys.forEach((k, i) => { k.onclick = () => { held = true; change(i, i ? SAYS.to(AGENTS[i]) : SAYS.back); if (STILL) { done += 26; scene.redraw(); } }; });
  return run(scene);
}
