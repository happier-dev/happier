// Hide and seek at home. The models on your own computers are llamas, and they are not good at hiding: you see the ears. Happier counts,
// shines its torch along the room and finds them all, with what each one can do. Press a computer to send its llamas back, or call them.
import { STILL, clamp, ease, hash, isDark, lerp, run } from '../scene.js';
import { box, disc, line, oval, patience, plate, poly, put, sayHTML, signs, speak, words } from './parts.js';

const DENS = [
  { name: 'mac-studio', by: 'ollama', of: 'Ollama', n: 6, kind: 'studio', say: 'Six models. Four can call tools, two can think.' },
  { name: 'MacBook Pro', by: 'lmstudio', of: 'LM Studio', n: 3, kind: 'laptop', say: 'Three models, one of them loaded. Load another from your phone.' },
  { name: 'dev-box', by: 'ollama', of: 'Ollama', n: 2, kind: 'tower', say: 'Two models on a remote computer. You can start Ollama there from the app.' },
  { name: 'gaming-pc', by: 'lmstudio', of: 'LM Studio', n: 3, kind: 'tower', say: 'Three models. Unload one from the same list.' },
];
const total = DENS.reduce((s, d) => s + d.n, 0), says = (d) => `<b>${d.of} on ${d.name}.</b> ${d.say}`, COUNT = '<b>Three, two, one…</b> Ready or not.', FOUND = `<b>Found all ${total}.</b> They are in the model picker, and nobody typed an address.`;
export const html = `<div class="mp-h"><canvas aria-hidden="true"></canvas><div role="group" aria-label="Your computers">${DENS.map((d) => `<button type="button" aria-pressed="true"><b>${d.name}</b><span>${d.of} · ${d.n} models</span></button>`).join('')}</div>${sayHTML([COUNT, FOUND, ...DENS.map(says)], 1)}</div>`;

const WOOL = ['#fff4e0', '#e3c08e', '#f3dcc0', '#b98a5a', '#fffaf0', '#d9a877'], SEEK = 1.5, SWEEP = 2.6, LEN = 9.5;

export function mount(host) {
  const el = host.querySelector('.mp-h'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], text = el.querySelector('p span'), quiet = patience(9);
  let W, H, k, small, badges, back, floor, dens = [], clock = STILL ? 6 : 0, up = DENS.map(() => 0), called = DENS.map(() => null), seeker;
  keys.forEach((b, i) => { b.onclick = () => { const want = !(called[i] ?? up[i] > 0.5); called[i] = want; if (STILL) up[i] = +want; b.setAttribute('aria-pressed', String(want)); speak(text, says(DENS[i])); quiet.wait(text); scene.redraw(); }; });

  function llama(c, x, y, s, v, n, t) {
    const peek = 26, wool = WOOL[n % 6], sway = Math.sin(t * 1.3 + n * 1.7) * 0.05 * v, side = n % 2 ? -1 : 1; c.save(); c.translate(x, y + (1 - v) * (118 - peek) * s); c.scale(s * side, s); c.rotate(sway);
    // Neck, ears, head with its muzzle, and the tuft between the ears.
    box(c, -17, -92, 34, 120, wool, 16); for (let i = 0; i < 4; i++) disc(c, i % 2 ? 15 : -15, -64 + i * 20, 9, wool);
    const flick = Math.sin(t * 3 + n * 2.1) > 0.86 ? 0.22 : 0; for (const d of [-1, 1]) { c.save(); c.translate(d * 12, -114); c.rotate(d * (0.2 + flick)); oval(c, 0, -13, 6, 18, wool); oval(c, 0, -12, 2.6, 11, '#e79a9a'); c.restore(); }
    oval(c, 3, -98, 25, 24, wool); oval(c, 14, -88, 17, 13, '#fffaf0'); oval(c, 25, -92, 3, 2.4, '#5a3a2a'); line(c, [[16, -82], [21, -80], [26, -83]], '#5a3a2a', 2.2); disc(c, 3, -119, 9, wool); disc(c, -6, -116, 7, wool); disc(c, 11, -116, 7, wool);
    const blink = Math.sin(t * 0.9 + n * 5) > 0.985; if (blink) line(c, [[2, -101], [9, -101]], '#2a1c18', 2.6); else { disc(c, 5, -101, 4, '#2a1c18'); disc(c, 6.4, -102.4, 1.3, '#fff'); } c.restore();
  }
  function build(c) {
    const night = isDark(), wall = night ? '#40316d' : '#c5b8ee', dot = night ? 'rgba(255,255,255,.05)' : 'rgba(255,255,255,.4)'; box(c, 0, 0, W, H, wall); for (let y = 58, r = 0; y < floor; y += 40, r++) for (let x = (r % 2) * 32 + 10; x < W; x += 64) disc(c, x, y, 4, dot);
    box(c, 0, floor - 16 * k, W, 16 * k, night ? '#59488c' : '#efeafc'); box(c, 0, floor, W, H - floor, night ? '#2c2150' : '#b3a0e3');
    if (!small) { // A lamp, two pictures and a plant, so it is a room.
      const lx = W - 62 * k; line(c, [[lx, floor + 6 * k], [lx, floor - 210 * k]], '#2b2140', 5 * k); oval(c, lx, floor + 6 * k, 26 * k, 6 * k, '#2b2140'); poly(c, [[lx - 26 * k, floor - 268 * k], [lx + 26 * k, floor - 268 * k], [lx + 46 * k, floor - 206 * k], [lx - 46 * k, floor - 206 * k]], '#f4b942'); c.fillStyle = 'rgba(255,214,120,.16)'; c.beginPath(); c.moveTo(lx - 44 * k, floor - 204 * k); c.lineTo(lx + 44 * k, floor - 204 * k); c.lineTo(lx + 150 * k, floor); c.lineTo(lx - 150 * k, floor); c.fill();
    }
  }
  function den(c, d, t) {
    const { x, w, h } = d, y = floor + 22 * k, top = y - h;
    if (d.kind === 'studio') { box(c, x - w / 2, top, w, h, '#d9dde6', 16 * k); box(c, x - w / 2, y - 14 * k, w, 14 * k, '#b6bccb', [0, 0, 16 * k, 16 * k]); for (let i = 0; i < 9; i++) for (let r = 0; r < 2; r++) disc(c, x - w * 0.3 + (i * w * 0.6) / 8, top + 22 * k + r * 10 * k, 2.4 * k, '#9aa2b5'); disc(c, x + w / 2 - 20 * k, y - 32 * k, 4 * k, '#5fd08a'); }
    if (d.kind === 'laptop') { box(c, x - w / 2 + 12 * k, top, w - 24 * k, h - 12 * k, '#2b2f45', [12 * k, 12 * k, 0, 0]); box(c, x - w / 2 + 20 * k, top + 8 * k, w - 40 * k, h - 26 * k, '#1a1d30', 5 * k); box(c, x - w / 2, y - 14 * k, w, 14 * k, '#c4cad8', [3, 3, 10 * k, 10 * k]); box(c, x - 26 * k, y - 14 * k, 52 * k, 5 * k, '#99a1b5', [0, 0, 5, 5]); }
    if (d.kind === 'tower') { box(c, x - w / 2, top, w, h, '#2f3654', 9 * k); box(c, x - w / 2 + 12 * k, top + 12 * k, w - 24 * k, 9 * k, '#495280', 4 * k); box(c, x - w / 2 + 12 * k, top + 27 * k, w - 24 * k, 9 * k, '#495280', 4 * k); for (let i = 0; i < 4; i++) box(c, x - w / 2 + 14 * k + i * 11 * k, y - 20 * k, 6 * k, 6 * k, Math.sin(t * 4 + i * 2) > 0 ? '#5fd08a' : '#495280', 2); }
    disc(c, x, top + h * 0.56, 24 * k, '#fffaf0'); put(c, badges[d.by], x, top + h * 0.56, 29 * k);
  }
  /** Happier counts with its hands over its eyes, then looks around. */
  function seek(c, x, y, s, t, hide) {
    c.save(); c.translate(x, y); c.scale(s, s); box(c, -18, -14, 13, 14, '#2c2f45', 4); box(c, 5, -14, 13, 14, '#2c2f45', 4); box(c, -28, -56, 56, 46, '#fffaf0', 15); box(c, -36, -110, 72, 58, '#fffaf0', 17); box(c, -29, -103, 58, 44, '#1a1c2e', 11);
    if (hide > 0.5) { for (const d of [-1, 1]) line(c, [[d * 26, -40], [d * 44, -62], [d * 14, -84]], '#e9e2d2', 11); for (const d of [-1, 1]) disc(c, d * 13, -85, 11, '#e9e2d2'); } else { for (const d of [-11, 11]) disc(c, d, -87, 4.6, '#ffd873'); c.strokeStyle = '#ffd873'; c.lineWidth = 4; c.lineCap = 'round'; c.beginPath(); c.arc(0, -80, 11, 0.35, Math.PI - 0.35); c.stroke(); line(c, [[26, -40], [46, -46]], '#e9e2d2', 11); box(c, 44, -54, 26, 13, '#e0694b', 4); poly(c, [[68, -58], [80, -63], [80, -33], [68, -38]], '#c9563a'); line(c, [[-26, -40], [-38, -22]], '#e9e2d2', 11); } c.restore();
  }
  const scene = {
    el, canvas, still: 5, threshold: 0.3,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = w < 820; k = small ? 0.74 : clamp(W / 1700, 0.78, 1); floor = H - (small ? 76 : 96 * k); badges = await signs(['ollama', 'lmstudio'], 60 * dpr, '#1d2140');
      const show = small ? DENS.slice(0, 2) : DENS, span = small ? W : Math.min(W - 260 * k, 1500), a = small ? 0 : (W - span) / 2 + 70 * k; seeker = { x: small ? W / 2 : Math.max(60 * k, a - 86 * k), y: floor + 44 * k };
      dens = show.map((d, i) => ({ ...d, i, x: a + ((i + 0.5) / show.length) * span, w: { studio: 214, laptop: 196, tower: 156 }[d.kind] * k * (small ? 0.78 : 1), h: { studio: 116, laptop: 128, tower: 152 }[d.kind] * k }));
      back = plate(W, H, dpr, build); keys.forEach((b, i) => { const d = dens[i]; b.hidden = !d; if (d) Object.assign(b.style, { left: `${d.x - 88 * k}px`, width: `${176 * k}px`, top: `${floor + 22 * k - d.h - 70 * k}px`, height: `${d.h + 70 * k + (small ? 50 : 62 * k)}px` }); });
    },
    frame(c, t, dt) {
      const calm = quiet.over(dt); if (!STILL) { if (calm && called.some((v) => v !== null)) { called = called.map(() => null); clock = 0; } if (calm) clock = (clock + dt) % LEN; }
      const counting = clock < SEEK, swept = clamp((clock - SEEK) / SWEEP), beam = small ? W * swept : lerp(seeker.x, W, swept); c.drawImage(back, 0, 0, W, H);
      if (calm || STILL && called.every((v) => v === null)) speak(text, counting ? COUNT : swept >= 1 ? FOUND : says(DENS[Math.max(0, dens.findLastIndex((d) => beam > d.x - 90 * k))] ?? DENS[0]));
      dens.forEach((d) => { const want = called[d.i] ?? (!counting && beam > d.x - 40 * k && clock < LEN - 0.7); up[d.i] = STILL && called[d.i] === null ? 1 : clamp(up[d.i] + (want ? dt / 0.36 : -dt / 0.22)); if (called[d.i] === null) keys[d.i].setAttribute('aria-pressed', String(want)); });
      if (!counting && swept < 1 && !small) { const g = c.createLinearGradient(seeker.x, 0, beam + 120 * k, 0); g.addColorStop(0, 'rgba(255,232,160,.5)'); g.addColorStop(1, 'rgba(255,232,160,.05)'); poly(c, [[seeker.x + 74 * k, seeker.y - 50 * k], [beam + 120 * k, floor - 250 * k], [beam + 120 * k, floor + 40 * k]], g); }
      for (const d of dens) { const top = floor + 22 * k - d.h, room = d.w * (d.kind === 'tower' ? 0.94 : 1.02), s = 0.92 * k * (d.n > 4 ? 0.86 : 1); for (let j = 0; j < d.n; j++) { const v0 = clamp(up[d.i] * 1.7 - j * 0.12), v = v0 >= 1 ? 1 : ease(v0) * (1 + 0.14 * Math.sin(v0 * Math.PI)), back2 = j % 2; llama(c, d.x + ((j + 0.5) / d.n - 0.5) * room, top + 34 * s + (back2 ? -16 * s * v : 0), s, v, j + d.i * 3, t); } den(c, d, t); }
      if (!small) { seek(c, seeker.x, seeker.y, 1.2 * k, t, counting ? 1 : 0); if (counting) { const n = 3 - Math.floor(clock / 0.5), p = (clock / 0.5) % 1; c.globalAlpha = 1 - p * 0.4; words(c, String(n), seeker.x + 64 * k, seeker.y - 150 * k - p * 8, 44 * k, '#ffd873', { weight: 700 }); c.globalAlpha = 1; } }
    },
  };
  return run(scene);
}
