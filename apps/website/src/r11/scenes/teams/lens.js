// A page of signs nobody can read, from edge to edge: that is what is stored. Hold somebody's glass over it. With Maya's or Jules's the
// words are there; with the Home's glass it is the same page as before.
import { icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, hash, press, run } from '../scene.js';
import { person } from './people.js';

const TALK = ['Maya: Make checkout retry with backoff, three tries at most.', 'Claude Code: Added exponential backoff to retryCheckout, capped at three attempts.', 'Jules: Also cover the 502 the payments proxy sends.', 'Claude Code: Good catch. The 502 now retries too. Running the checkout tests.', 'Maya: Keep retry backoff at 30s. Then prepare the release notes.', 'Claude Code: The backoff test passes at 30s on staging.', 'Priya: Send rc.2 to the external testers tonight.', 'Claude Code: Build 412 passed every check. One choice before it goes out.'];
const LOOKS = [
  { name: 'You', role: 'Keyholder', say: 'You hold a key to this Session, so your devices can open it.' }, { name: 'Maya', role: 'Team Owner', say: 'Maya was given access, so Maya’s devices hold a key.' },
  { name: 'Jules', role: 'Member · Ready', say: 'Jules’s access was prepared by somebody who already had it. Ready means it opens.' }, { name: 'Happier Home', role: 'no Session keys', say: 'The Home stores this Session and passes it on. It has no key, so this is all it sees.' },
];
const FACES = [person('alex'), person('maya'), person('jules'), `<i class="ln__h">${icon('server', 26)}</i>`];
const SIGNS = 'abcdefghkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789+/=%#&*';
const START = 1, HOME = 3;

export const html = `<div class="ln"><canvas aria-hidden="true"></canvas><p class="ln__t">The page under the glass: ${TALK.slice(0, 4).join(' ')}</p>
  <div class="ln__k" role="group" aria-label="Whose glass">${LOOKS.map((l, i) => `<button type="button" aria-pressed="${i === START}">${FACES[i]}<span><b>${l.name}</b><small>${l.role}</small></span></button>`).join('')}</div>
  <p class="ln__s ed-reserve"><span>${LOOKS[START].say}</span>${reserveHTML(LOOKS.map((l) => l.say))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.ln'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('.ln__k button')], say = el.querySelector('.ln__s span'); const FONT = '"JetBrains Mono", ui-monospace, monospace', COLS = 22;
  let W, H, px, cw, lh, cols, rows, left, words, signs, sheet, r, x = 0, y = 0, tx = null, ty, who = START, held = false, beat = -1;
  const wrap = (text) => { const out = ['']; text.split(' ').forEach((w) => { const last = out.at(-1); if (`${last} ${w}`.trim().length > COLS) out.push(w); else out[out.length - 1] = `${last} ${w}`.trim(); }); return out; };
  const scramble = (row, col, n) => { let s = ''; for (let i = 0; i < COLS; i++) s += SIGNS[Math.floor(hash(row * 131 + col * 977 + i, n) * SIGNS.length)]; return s; };
  const paint = (rowsToPaint) => { const c = sheet.getContext('2d'); c.font = `${px}px ${FONT}`; c.textBaseline = 'middle'; rowsToPaint.forEach((k) => { c.clearRect(0, k * lh, W, lh); c.fillStyle = `rgba(146, 132, 100, ${Math.min(1, 0.2 + Math.min(k, rows - 1 - k) * 0.32) * 0.86})`; signs[k].forEach((s, col) => c.fillText(s, left + col * (COLS + 3) * cw, (k + 0.5) * lh)); }); };
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) {
      W = w; H = h; px = phone ? 15 : 18; lh = px * 1.72; await document.fonts.load(`${px}px "JetBrains Mono"`).catch(() => {}); const c = canvas.getContext('2d'); c.font = `${px}px ${FONT}`; cw = c.measureText('m').width;
      cols = Math.ceil(W / ((COLS + 3) * cw)) + 1; if (cols % 2 === 0) cols += 1; rows = Math.floor((H - 56) / lh); left = W / 2 - (cols * (COLS + 3) - 3) * cw / 2; r = phone ? 112 : 142;
      words = Array.from({ length: cols }, (_, col) => { const lines = []; let n = col * 3 + 1; while (lines.length < rows) { lines.push(...wrap(TALK[n % TALK.length]), ''); n += 1; } return lines; });
      signs = Array.from({ length: rows }, (_, row) => Array.from({ length: cols }, (_, col) => scramble(row, col, 0)));
      sheet = document.createElement('canvas'); sheet.width = W * dpr; sheet.height = H * dpr; sheet.getContext('2d').scale(dpr, dpr); paint(signs.map((_, k) => k)); x ||= W / 2; y ||= H * 0.43;
    },
    frame(c, t, dt) {
      if (!STILL && Math.floor(t * 5) !== beat) { beat = Math.floor(t * 5); const k = Math.floor(hash(beat, 4) * rows), col = Math.floor(hash(beat, 5) * cols); signs[k][col] = scramble(k, col, beat); paint([k]); }
      if (!held && !STILL && Math.floor(t / 6) % 4 !== [START, 2, HOME, 0].indexOf(who)) look([START, 2, HOME, 0][Math.floor(t / 6) % 4]);
      const goX = tx ?? W / 2 + (W < 820 ? 0 : [0, 1, 2, 1, 0, -1, -2, -1][Math.floor(t / 3.2) % 8]) * (COLS + 3) * cw, goY = tx === null ? H * 0.43 + Math.sin(t * 0.71) * H * 0.09 : ty, k = STILL ? 1 : 1 - Math.exp(-dt * (tx === null ? 2.4 : 9)); x += (goX - x) * k; y += (goY - y) * k;
      c.drawImage(sheet, 0, 0, W, H);
      // The glass: its handle, its shadow, and the page as its owner sees it, a little larger.
      c.save(); c.translate(x, y); c.rotate(Math.PI / 4); c.fillStyle = who === HOME ? '#5a5f6b' : '#8a4b2a'; c.beginPath(); c.roundRect(r + 8, -13, r * 0.78, 26, 13); c.fill(); c.fillStyle = '#2a211b'; c.fillRect(r + 2, -8, 14, 16); c.restore();
      c.save(); c.shadowColor = 'rgba(60,40,15,.45)'; c.shadowBlur = 34; c.shadowOffsetY = 16; c.fillStyle = who === HOME ? '#ece4d2' : '#fffdf7'; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); c.restore();
      c.save(); c.beginPath(); c.arc(x, y, r, 0, TAU); c.clip(); const z = 1.12; c.translate(x, y); c.scale(z, z); c.translate(-x, -y); c.font = `${who === HOME ? 400 : 500} ${px}px ${FONT}`; c.textBaseline = 'middle';
      for (let row = Math.max(0, Math.floor((y - r) / lh)); row <= Math.min(rows - 1, Math.floor((y + r) / lh)); row++) for (let col = 0; col < cols; col++) { const at = left + col * (COLS + 3) * cw; if (at > x + r || at + COLS * cw < x - r) continue; const line = who === HOME ? signs[row][col] : words[col][row], [name] = line.match(/^(Maya|Jules|Priya|Claude Code):/) || ['']; c.fillStyle = who === HOME ? '#8d8268' : '#2b2118'; c.fillText(line, at, (row + 0.5) * lh); if (name) { c.fillStyle = '#b4512a'; c.fillText(name, at, (row + 0.5) * lh); } }
      c.restore(); c.strokeStyle = who === HOME ? '#5a5f6b' : '#2a211b'; c.lineWidth = 9; c.beginPath(); c.arc(x, y, r, 0, TAU); c.stroke(); c.strokeStyle = 'rgba(255,255,255,.7)'; c.lineWidth = 3; c.beginPath(); c.arc(x, y, r - 14, Math.PI * 1.08, Math.PI * 1.36); c.stroke();
    },
  };
  function look(n) { if (n === who) return; who = n; press(keys, n); say.textContent = LOOKS[n].say; if (STILL) scene.redraw(); }
  keys.forEach((k, i) => { k.onclick = () => { held = true; say.setAttribute('aria-live', 'polite'); look(i); }; });
  canvas.onpointermove = canvas.onpointerdown = (e) => { const b = canvas.getBoundingClientRect(); tx = e.clientX - b.left; ty = e.clientY - b.top; if (STILL) scene.redraw(); };
  canvas.onpointerleave = () => { tx = null; };
  run(scene);
}
