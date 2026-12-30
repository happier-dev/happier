// The Sunday crossword, from one edge of the screen to the other. The agent fills it in until it comes to the one answer only you know.
// There is one pencil: take control and it is yours, write, hand it back, and it reads the page again before it goes on.
import { STILL, clamp, ease, isDark, run, set } from '../scene.js';
import { pill } from './parts.js';

const GRID = [
  '..S.GRAPH...MENU..S.P...TEA.TAP..K.....M..L.DRAFT', '.SEE..L..B.I..I.S.PRINTER...A.RELEASE..UPDATE.G.R', 'I.L.U.A.WARNING.H.E.N...YES.X.O..Y.E.BUG..P.S.E.A', 'N.EXPORT.K.P..H.O.L...........F....N....R.T.K.N.I', 'F.C.L.M..EMULATOR.L.********.SIMULATOR.REPORT.T.N',
  'OUT.O..C.R.T.S..T.I...........L..A.E....P.P.O..S.', '.S.BATTERY...K.SCANNER.ENVELOPE..MINUTE.E...PASTE', '.E..D..L........U.G..O.Y..N....MAP.C....A......E.', 'DRAG...L.CHECKOUT...OWNER.DARK....RESTART....TYPE',
];
const COLS = 49, ROWS = 9, SLOT = { r: 4, c: 20, n: 8 };
/** What gets written while you look: [row, column, letters], before the hard one and after it. */
const BEFORE = [[1, 18, 7], [4, 9, 8]], AFTER = [[4, 29, 9], [6, 23, 8], [8, 20, 5]];
const WRITE = 0.085, HOP = 0.45;
const plan = (words) => { let t = 0.35; const cells = []; for (const [r, c, n] of words) { for (let i = 0; i < n; i++) { cells.push([r, c + i, t]); t += WRITE; } t += HOP; } return { cells, len: t }; };
const PLAN = { before: plan(BEFORE), after: plan(AFTER) };
const LIVE = new Set([...PLAN.before.cells, ...PLAN.after.cells].map(([r, c]) => r * COLS + c));
const SAYS = {
  before: ['Claude is using Safari', 'Filling in what it knows', 'Take control'], stuck: ['Claude is using Safari', 'Stuck: “Only you know it”, 8 letters', 'Take control'],
  you: ['You have control', 'Claude is paused until you hand back', 'Hand back'], looks: ['Claude is using Safari', 'Looking at the page again', 'Take control'], after: ['Claude is using Safari', 'Going on where it left off', 'Take control'],
};
const PENCIL = '<svg viewBox="0 0 190 190" aria-hidden="true"><path d="M4 186l10-34 24 24z" fill="#f0d9b6"/><path d="M4 186l4-13 9 9z" fill="#2a2722"/><path d="M14 152L142 24l24 24L38 176z" fill="var(--lead)"/><path d="M22 160L150 32" stroke="rgba(255,255,255,.35)" stroke-width="6"/><path d="M142 24l9-9 24 24-9 9z" fill="#c9ccd2"/><path d="M151 15l7-7q9-5 17 3t3 16l-7 8z" fill="#e58a9a"/></svg>';

export const html = `<div class="cux" data-s="stuck"><div class="cux__p"><canvas aria-hidden="true"></canvas><div class="cux__pen" aria-hidden="true">${PENCIL}</div></div>${pill(...SAYS.stuck)}</div>`;

export function mount(host) {
  const el = host.querySelector('.cux'), canvas = el.querySelector('canvas'), pen = el.querySelector('.cux__pen'), title = el.querySelector('.cu-pill b'), sub = el.querySelector('.cu-pill p span'), button = el.querySelector('.cu-pill button'), word = button.querySelector('span');
  let S = 44, X = 0, base = null, phase = 'before', since = 0, now = 0, held = false, dots = 0, hand = null;
  const go = (next) => { phase = next; since = now; el.dataset.s = next; const [a, b, c] = SAYS[next]; set(title, a); set(sub, b); set(word, c); if (next === 'before') dots = 0; };
  const spot = (r, c) => [X + c * S + S * 0.42, r * S + S * 0.7];
  const cell = (c, r, col, ch, ink) => { c.fillStyle = ink; c.fillText(ch, X + col * S + S / 2, r * S + S * 0.56); };
  const scene = {
    el, canvas, still: 0, threshold: 0.3,
    layout(W, H, phone, dpr) {
      S = H / ROWS; X = Math.round(W / 2 - (SLOT.c + SLOT.n / 2) * S);
      base = document.createElement('canvas'); base.width = canvas.width; base.height = canvas.height; const c = base.getContext('2d'); c.scale(dpr, dpr);
      c.fillStyle = '#26231f'; c.fillRect(0, 0, W, H); c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = `500 ${S * 0.56}px Inter, sans-serif`;
      let n = 0; const has = (r, col) => GRID[r]?.[col] && GRID[r][col] !== '.';
      for (let r = 0; r < ROWS; r++) for (let col = 0; col < COLS; col++) {
        if (!has(r, col)) continue;
        c.fillStyle = isDark() ? '#e6dcc6' : '#fffaf0'; c.fillRect(X + col * S + 0.75, r * S + 0.75, S - 1.5, S - 1.5);
        if ((!has(r, col - 1) && has(r, col + 1)) || (!has(r - 1, col) && has(r + 1, col))) { n++; c.save(); c.font = `400 ${Math.max(8, S * 0.21)}px Inter, sans-serif`; c.textAlign = 'left'; c.fillStyle = '#6b6457'; c.fillText(n, X + col * S + 3.5, r * S + S * 0.18); c.restore(); }
        if (!LIVE.has(r * COLS + col) && GRID[r][col] !== '*') cell(c, r, col, GRID[r][col], '#26231f');
      }
      if (STILL) { go('stuck'); } else if (!since) go(phase);
    },
    frame(c, t, dt) {
      if (!base) return; now = t; const u = t - since, W = canvas.clientWidth, H = canvas.clientHeight;
      if (!STILL) {
        if (phase === 'before' && u > PLAN.before.len) go('stuck');
        else if (phase === 'stuck' && !held && u > 3.2) go('you');
        else if (phase === 'you' && !held && u > 2.9) go('looks');
        else if (phase === 'looks' && u > 1.1) go('after');
        else if (phase === 'after' && u > PLAN.after.len + 3.2) { held = false; go('before'); }
      }
      c.drawImage(base, 0, 0, W, H); c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = `500 ${S * 0.56}px Inter, sans-serif`;
      const past = phase === 'before' ? 0 : 1, u2 = t - since, key = phase === 'after' ? 'after' : 'before'; let to = null;
      for (const [r, col, w] of PLAN.before.cells) if (past || u2 > w) { cell(c, r, col, GRID[r][col], '#b4512a'); }
      if (phase === 'after') for (const [r, col, w] of PLAN.after.cells) if (u2 > w) cell(c, r, col, GRID[r][col], '#b4512a');
      if (phase === 'before' || phase === 'after') { const next = PLAN[key].cells.find((x) => u2 < x[2] + WRITE) ?? PLAN[key].cells.at(-1); to = spot(next[0], next[1]); }
      // The one row that waits for you, and your dots in it.
      const wait = phase === 'stuck' || phase === 'you'; if (wait) { c.fillStyle = phase === 'you' ? '#bcd6ff' : `rgba(255,196,92,${(0.62 + 0.3 * Math.sin(t * 4)).toFixed(2)})`; for (let i = 0; i < SLOT.n; i++) c.fillRect(X + (SLOT.c + i) * S + 0.75, SLOT.r * S + 0.75, S - 1.5, S - 1.5); }
      if (phase === 'you' && u > 0.6 && dots < SLOT.n) dots = Math.min(SLOT.n, dots + dt * 6.5);
      const full = phase === 'looks' || phase === 'after' ? SLOT.n : Math.floor(dots); c.fillStyle = '#1d4fc4'; for (let i = 0; i < full; i++) { c.beginPath(); c.arc(X + (SLOT.c + i + 0.5) * S, (SLOT.r + 0.54) * S, S * 0.13, 0, 7); c.fill(); }
      if (phase === 'stuck') to = [X + (SLOT.c - 0.1) * S, SLOT.r * S + S * (0.62 + 0.1 * Math.sin(t * 5))]; if (phase === 'you') to = spot(SLOT.r, SLOT.c + Math.min(dots, SLOT.n - 0.4)); if (phase === 'looks') to = [X + (SLOT.c + SLOT.n + 0.4) * S, SLOT.r * S];
      // Before it goes on, its eyes pass over the whole page once more.
      if (phase === 'looks') { const x = ease(u / 1) * (W + 260) - 130, g = c.createLinearGradient(x - 130, 0, x + 130, 0); g.addColorStop(0, 'rgba(229,138,99,0)'); g.addColorStop(0.5, 'rgba(229,138,99,.6)'); g.addColorStop(1, 'rgba(229,138,99,0)'); c.fillStyle = g; c.fillRect(x - 130, 0, 260, H); }
      if (!hand || STILL) hand = to; const k = clamp(dt * 11); hand = [hand[0] + (to[0] - hand[0]) * k, hand[1] + (to[1] - hand[1]) * k];
      const writes = phase === 'before' || phase === 'after' || (phase === 'you' && dots > 0 && dots < SLOT.n); pen.style.transform = `translate(${hand[0].toFixed(1)}px,${hand[1].toFixed(1)}px) rotate(${(writes ? Math.sin(t * 34) * 3 : 0).toFixed(1)}deg)`;
    },
  };
  const press = () => { held = true; if (phase === 'you') { dots = SLOT.n; go('looks'); if (STILL) go('after'); } else { dots = STILL ? SLOT.n : 0; go('you'); } if (STILL) { since = now - 60; } scene.redraw(); };
  button.onclick = press; el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && phase !== 'you') press(); });
  return run(scene);
}
