// "It's on me!": a lemonade bar as wide as the screen, everybody has a glass, and a slate counts what it costs you. At the limit you get a note, a
// question, or the taps stay shut. Whoever has a glass finishes it, and what is being poured is poured, so the slate ends a little above the forty.
// (WorkSpendingLimit.tsx: tell, ask, pause; Allow lets it go on, and it is held again once more was used.)
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, bitmap, clamp, hash, isDark, lerp, press, run } from '../scene.js';
import { CREW, FACE, box, line, oval, robot } from './robots.js';

const LIMIT = 40, GLASS = 0.4, KEYS = ['Tell me', 'Ask me', 'Pause new work'];
const FIRST = '<b>It’s on you.</b> And you’re not even there.', AGAIN = '<b>Another round.</b> Once more has been used, it stops and asks again.';
const SAYS = ['<b>$40: you get a note.</b> And the work goes on.', '<b>$40. Go on?</b> What’s under way is finished, and the rest waits for your answer.', '<b>$40: new work is paused.</b> Nothing new begins until you allow it.'];
const NOTES = ['The tab is at $40.', '$40. Go on?', 'Taps closed at $40.'];
const money = (v) => `$${(Math.round(v * 10) / 10).toFixed(2)}`;

export const html = `<div class="sw-tb" data-held><canvas aria-hidden="true"></canvas><p class="sw-tb__n"><small>Your tab</small><b>$40.80</b><span>of $${LIMIT}</span></p><p class="sw-tb__m" aria-hidden="true">${NOTES[1]}</p>
  <div class="sw-tb__f"><div class="sw-k" role="group" aria-label="When the limit is reached">${KEYS.map((k, i) => `<button type="button" aria-pressed="${i === 1}">${k}</button>`).join('')}</div><p class="sw-say ed-reserve"><span aria-live="polite">${SAYS[1]}</span>${reserveHTML([FIRST, AGAIN, ...SAYS])}</p><button type="button" class="sw-tb__go">Another round</button></div></div>`;

const DRINK = ['#ffd257', '#ff9b6a', '#9fe08a', '#ff86a6', '#8fdcf0'];
export function mount(host) {
  const el = host.querySelector('.sw-tb'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('.sw-k button')], go = el.querySelector('.sw-tb__go'), say = el.querySelector('.sw-say > span'), note = el.querySelector('.sw-tb__m'), sum = el.querySelector('.sw-tb__n b');
  let W, H, u, faces = {}, guests = [], way = 1, total = STILL ? 40.8 : 36.4, until = LIMIT, held = STILL, since = 0, mine = false, rounds = 0;
  const tell = (text) => { if (say.said !== text) { say.said = text; say.innerHTML = text; } };
  const write = () => { const t = money(total); if (sum.textContent !== t) sum.textContent = t; el.toggleAttribute('data-over', total >= LIMIT); el.toggleAttribute('data-held', held); el.toggleAttribute('data-note', total >= LIMIT && (held || way === 0)); if (note.textContent !== NOTES[way]) note.textContent = NOTES[way]; go.disabled = !held; };
  function pick(i) { way = i; press(keys, i); rounds = 0; since = 0; until = LIMIT; if (STILL) { held = i > 0; total = i ? 40.8 : 47.2; tell(SAYS[i]); } else { held = false; total = 37.2; tell(FIRST); } write(); if (STILL) scene.redraw(); }
  function more() { if (!held) return; held = false; since = 0; rounds++; until = total + 5; tell(AGAIN); write(); if (STILL) scene.redraw(); }
  keys.forEach((k, i) => { k.onclick = () => { mine = true; pick(i); }; }); go.onclick = () => { mine = true; more(); };

  function glass(c, x, y, s, colour, level, sip) {
    c.save(); c.translate(x, y); c.scale(s, s); line(c, 3.200, '#fff', [3, 6], [8, -22], [sip ? 2 : 17, -31]); c.fillStyle = 'rgba(255,255,255,.34)'; c.beginPath(); c.moveTo(-12, -16); c.lineTo(12, -16); c.lineTo(9, 16); c.lineTo(-9, 16); c.fill();
    if (level > 0.03) { const top = lerp(15, -11, level), w = lerp(9, 11.600, level); c.fillStyle = colour; c.beginPath(); c.moveTo(-w, top); c.lineTo(w, top); c.lineTo(8.600, 15); c.lineTo(-8.600, 15); c.fill(); } oval(c, 12, -16, 6, 6, '#ffe58a'); oval(c, 12, -16, 3.600, 3.600, '#fff6cf'); c.restore();
  }
  const scene = { el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) {
      W = w; H = h; u = phone ? 0.78 : clamp(W / 1280, 0.94, 1.32); await Promise.all([...new Set(CREW)].map(async (id) => { faces[id] = await bitmap(id, Math.round(44 * u * dpr), FACE[id]); }));
      guests = [[0.80, 0.66, 74], [0.995, 0.86, 98]].flatMap(([y, s, gap], row) => Array.from({ length: Math.ceil(W / (gap * u)) + 1 }, (_, i) => { const n = i * 2 + row; return { x: (i + (row ? 0.1 : 0.6)) * gap * u + (hash(n, 1) - 0.5) * 16 * u, y: y * H + (hash(n, 2) - 0.5) * 8, s: s * u, id: CREW[(i * 5 + row * 3) % CREW.length], colour: DRINK[(i * 3 + row) % 5], level: STILL ? hash(n, 4) * 0.34 : 0.1 + hash(n, 3) * 0.9, rate: 0.13 + hash(n, 5) * 0.12, pour: 0, n }; }));
    },
    frame(c, t, dt) {
      const dark = isDark(), bar = H * 0.6; let poured = 0;
      if (!STILL && dt) {
        since += dt;
        for (const g of guests) { if (g.pour > 0) { g.pour -= dt; g.level = clamp(1 - g.pour / 0.45); if (g.pour <= 0) { poured++; g.level = 1; } } else { g.level = Math.max(0, g.level - g.rate * dt); if (g.level < 0.04 && !held && hash(g.n, Math.floor(t * 4)) > 0.5) g.pour = 0.45; } }
        if (poured) total += poured * GLASS * 0.62; if (!held && total >= until && way > 0) { held = true; since = 0; tell(SAYS[way]); } if (way === 0 && total >= LIMIT) tell(SAYS[0]);
        if (!mine) { if (way === 1 && held && since > 3) { if (rounds) pick(2); else more(); } else if (way === 2 && held && since > 4) pick(0); else if (way === 0 && total > LIMIT + 9) pick(1); } else if (way === 0 && total > 99) total = 37.2;
        write();
      }
      // A summer evening behind the bar: lanterns, shelves of bottles, and three who pour.
      c.fillStyle = dark ? '#3b2350' : '#ffd9a8'; c.fillRect(0, 0, W, bar); c.fillStyle = dark ? '#4a2c60' : '#ffcb8c'; for (let x = -20; x < W; x += 92 * u) c.fillRect(x, 0, 46 * u, bar);
      const span = 260 * u; for (let j = -1; j * span < W; j++) { c.strokeStyle = dark ? '#8a6aa6' : '#b9774a'; c.lineWidth = 1.6; c.beginPath(); for (let i = 0; i <= 14; i++) c.lineTo((j + i / 14) * span, 8 + Math.sin((i / 14) * Math.PI) * 30 * u); c.stroke(); for (let i = 0; i < 4; i++) { const k = (i + 0.5) / 4, x = (j + k) * span, y = 8 + Math.sin(k * Math.PI) * 30 * u, on = 0.8 + 0.2 * Math.sin(t * 2 + i + j); c.globalAlpha = 0.25 * on; oval(c, x, y + 15 * u, 25 * u, 25 * u, '#ffe08a'); c.globalAlpha = 1; box(c, x - 9 * u, y, 18 * u, 26 * u, ['#ff7f6b', '#ffd257', '#7fd1c1', '#ff9ec2'][(i + j + 8) % 4], 8 * u); } }
      const shelf = bar - 74 * u; c.fillStyle = dark ? '#6b4326' : '#a8653a'; c.fillRect(0, shelf, W, 8 * u); for (let i = 0; i * 25 * u < W; i++) { if (hash(i, 7) < 0.14) continue; const x = (i + 0.4) * 25 * u, h = (26 + hash(i, 8) * 15) * u; box(c, x, shelf - h, 14 * u, h, DRINK[(i * 7) % 5], 3 * u); box(c, x + 4 * u, shelf - h - 8 * u, 6 * u, 10 * u, '#fff4dc', 2 * u); }
      const pouring = guests.some((g) => g.pour > 0), stands = W < 820 ? [0.18, 0.82] : [0.14, 0.32, 0.7, 0.88]; stands.forEach((k, i) => { const x = k * W, id = ['opencode', 'grok', 'cursor', 'antigravity'][i], up = held ? 0 : Math.sin(t * 7 + i * 2) * 5; robot(c, id, faces[id], x, bar + 34 * u, 0.82 * u, { arms: held ? [[-13, -45], [13, -43]] : [[-36, -48 + up], [36, -48 - up]], hat: (k2) => { box(k2, -20, -140, 40, 18, '#fff', 7); box(k2, -25, -126, 50, 8, '#fff', 4); } }); });
      c.fillStyle = dark ? '#7a4a2c' : '#b8733f'; c.fillRect(0, bar, W, H - bar); c.fillStyle = dark ? '#94603c' : '#d18f57'; c.fillRect(0, bar - 6 * u, W, 16 * u); c.fillStyle = dark ? '#6a3f25' : '#a86434'; for (let x = 0; x < W; x += 64 * u) c.fillRect(x, bar + 10 * u, 3 * u, H);
      stands.forEach((k, i) => { const x = k * W + 78 * u; box(c, x - 6 * u, bar - 58 * u, 12 * u, 54 * u, '#d9dee4', 4 * u); box(c, x - 26 * u, bar - 60 * u, 52 * u, 11 * u, '#eef1f4', 5 * u); for (const q of [-18, 0, 18]) { line(c, 6 * u, held ? '#d8483b' : '#3f8f6c', [x + q * u, bar - 58 * u], [x + q * u + (held ? 0 : 7 * u), bar - 78 * u]); if (!held && pouring && Math.sin(t * 6 + q + i) > 0) line(c, 4 * u, DRINK[(i + q + 18) % 5], [x + q * u, bar - 48 * u], [x + q * u, bar - 6 * u]); } });
      for (const g of guests) { const merry = held ? 0 : Math.sin(t * 5 + g.n) * 0.035, sip = g.level > 0.04 && Math.sin(t * 1.3 + g.n * 2.1) > 0, hop = g.pour > 0 ? Math.sin((g.pour / 0.45) * Math.PI) * 9 : 0, hand = sip ? [30, -66] : held && g.level < 0.05 ? [37, -84] : [36, -50]; robot(c, g.id, faces[g.id], g.x, g.y - hop, g.s, { lean: merry, arms: [[-33, -36], hand] }); glass(c, g.x + (hand[0] + 4) * g.s, g.y - hop + (hand[1] - 6) * g.s, g.s * 1.18, g.colour, g.level, sip); }
    } };
  if (!STILL) tell(FIRST); write();
  return run(scene);
}
