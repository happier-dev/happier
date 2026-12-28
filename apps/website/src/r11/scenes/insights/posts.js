// The same street twice, and a line you pull across it. On the left are the fourteen minutes before a release, on the right the fourteen
// after it: the same people, the same post boxes. Since the release one letter in five comes back out.
import { STILL, clamp, ease, hash, isDark, run } from '../scene.js';
import { box, dot, figure, line, oval, shape, someone } from './folk.js';

const ROUND = 3.4, BACK = 0.22;

export const html = `<div class="pr"><canvas aria-hidden="true"></canvas><div class="pr__h" role="slider" tabindex="0" aria-label="Before and after v1.4.2" aria-valuemin="12" aria-valuemax="88" aria-valuenow="50"><p class="pr__a"><b>4.8%</b><span>bought in the 14 minutes before</span></p><i><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/></svg></i><p class="pr__b"><b>3.9%</b><span>in the 14 minutes after</span></p><em>v1.4.2, live at 15:02</em></div></div>`;

export function mount(host) {
  const el = host.querySelector('.pr'), canvas = el.querySelector('canvas'), knob = el.querySelector('.pr__h'); let W, H, P, k, base, gap, n, at = 0.5, held = false, homes;
  const put = (v) => { at = clamp(v, 0.12, 0.88); el.style.setProperty('--at', `${(at * 100).toFixed(2)}%`); knob.setAttribute('aria-valuenow', String(Math.round(at * 100))); };
  function houses(after) {
    const cv = document.createElement('canvas'); cv.width = canvas.width; cv.height = canvas.height; const c = cv.getContext('2d'); c.scale(canvas.width / W, canvas.width / W); const Q = after ? P.after : P.before; box(c, 0, 0, W, H, Q.sky);
    for (let i = 0, x = -30; x < W; i++) { const w = (96 + hash(i, 1) * 70) * k, h = (118 + hash(i, 2) * 66) * k; box(c, x, base - h, w - 5 * k, h, Q.walls[i % 4]); shape(c, [[x - 5 * k, base - h], [x + w / 2 - 2 * k, base - h - 34 * k], [x + w, base - h]], Q.roof); const m = Math.floor(w / (34 * k)); for (let r = 0; r < Math.floor(h / (46 * k)); r++) for (let q = 0; q < m; q++) box(c, x + (12 + q * 32) * k, base - h + (14 + r * 44) * k, 17 * k, 24 * k, hash(i * 9 + r, q) > 0.72 ? Q.lit : Q.pane, 2 * k); x += w; }
    box(c, 0, base, W, H - base, Q.path); box(c, 0, base, W, 5 * k, Q.kerb); return cv;
  }
  function post(c, x, after, open) {
    const s = k, y = base + 26 * k; box(c, x - 15 * s, y - 10 * s, 30 * s, 10 * s, '#2a2326', 2); box(c, x - 13 * s, y - 72 * s, 26 * s, 64 * s, '#d8372f'); box(c, x + 5 * s, y - 72 * s, 8 * s, 64 * s, '#b52a26'); box(c, x - 16 * s, y - 78 * s, 32 * s, 8 * s, '#d8372f', 3 * s); c.fillStyle = '#d8372f'; c.beginPath(); c.arc(x, y - 78 * s, 13 * s, Math.PI, 0); c.fill(); box(c, x - 10 * s, y - 62 * s, 16 * s, (after ? 2.4 : 4.6) * s, '#241a1a', 1); box(c, x - 9 * s, y - 50 * s, 13 * s, 17 * s, after ? '#ffd25e' : '#f6efe2', 1.5); if (open) box(c, x - 11 * s, y - 63 * s, 18 * s, 2 * s, '#fff');
  }
  const letter = (c, x, y, turn) => { c.save(); c.translate(x, y); c.rotate(turn); box(c, -9 * k, -6 * k, 18 * k, 12 * k, '#fffdf6', 1.5); c.lineWidth = 1.2; c.strokeStyle = '#a99c86'; c.beginPath(); c.moveTo(-9 * k, -6 * k); c.lineTo(0, 1 * k); c.lineTo(9 * k, -6 * k); c.stroke(); dot(c, 6 * k, 3 * k, 1.8 * k, '#d8372f'); c.restore(); };
  /** One street. Everybody comes out from behind a box, posts a letter in the next one and goes on behind it. */
  function street(c, t, after) {
    c.drawImage(homes[after ? 1 : 0], 0, 0, W, H); const y = base + 26 * k, leg = P.leg;
    for (let i = -1; i <= n; i++) {
      const own = STILL ? 1.5 + (i % 3) * 0.12 : t + hash(i, 61) * ROUND, turn = Math.floor(own / ROUND), u = own - turn * ROUND, p = someone(i * 31 + turn * 7 + 400), x = i * gap + gap * 0.5, stand = x - 27 * k, bad = after && hash(i * 13 + turn, 71) < BACK, slot = [x - 6 * k, y - 60 * k];
      if (after) { let pile = 0; for (let q = Math.max(0, turn - 9); q < turn; q++) if (hash(i * 13 + q, 71) < BACK) pile += 1; for (let q = 0; q < Math.min(4, pile); q++) letter(c, x - (24 + hash(i, q) * 26) * k, y + (1 + q * 2.4) * k, hash(i, q + 5) - 0.5); }
      let px = stand, walk = false, dir = 1, arms = 'out', sad = false; if (u < 0.9) { px = stand - gap * 0.72 * (1 - ease(u / 0.9)); walk = u < 0.85; arms = ''; } else if (u > 2.3) { const q = (u - 2.3) / 1.1; walk = true; arms = ''; if (bad) { dir = -1; sad = true; px = stand - gap * 0.72 * q; } else px = stand + 27 * k * Math.min(1, q * 2); } else if (bad && u > 1.75) { arms = 'up'; sad = true; } else if (!bad && u > 1.7) arms = 'up';
      if (!(u > 2.85 && !bad)) figure(c, p, px, y, 0.92 * k, STILL ? 0 : t, { walk: walk && !STILL, dir, arms, sad, leg });
      post(c, x, after, u > 1.4 && u < 1.8);
      if (u >= 0.9 && u < 1.55) { const q = ease((u - 0.9) / 0.65); letter(c, stand + 14 * k + (slot[0] - stand - 14 * k) * q, y - 33 * k + (slot[1] - y + 33 * k) * q, 0.1); } else if (u < 0.9) letter(c, px + 9 * k, y - 26 * k, 0.1); if (bad && u >= 1.7 && u < 2.6) { const q = (u - 1.7) / 0.9; letter(c, slot[0] - 34 * k * q, slot[1] + (-52 * q + 118 * q * q) * k, -q * 5); }
      if (!bad && u > 1.65 && u < 2.5) { const q = (u - 1.65) / 0.85; c.globalAlpha = 1 - q; dot(c, x, y - (98 + q * 16) * k, 9 * k, '#2f9e62'); line(c, [[x - 4 * k, y - (98 + q * 16) * k], [x - 1 * k, y - (94.6 + q * 16) * k], [x + 4.4 * k, y - (101.6 + q * 16) * k]], '#fff', 2.2 * k); c.globalAlpha = 1; }
    }
  }
  const scene = {
    el, canvas, still: 0, threshold: 0.2,
    layout(w, h, phone) {
      W = w; H = h; k = phone ? 0.86 : clamp(W / 1450, 0.9, 1.16); base = H - 74 * k; gap = (phone ? 98 : 118) * k; n = Math.ceil(W / gap) + 1; gap = W / Math.round(W / gap);
      P = isDark() ? { leg: '#1f2229', before: { sky: '#1d2836', walls: ['#2f3f54', '#35465c', '#2a394d', '#3a4b60'], roof: '#22303f', pane: '#1c2735', lit: '#f2c56b', path: '#39424e', kerb: '#4b5562' }, after: { sky: '#3a2226', walls: ['#573539', '#603b3b', '#4f3034', '#66403f'], roof: '#43282c', pane: '#33201f', lit: '#f2c56b', path: '#4c3d3e', kerb: '#625051' } }
        : { leg: '#454857', before: { sky: '#d8e8f5', walls: ['#b9d0e6', '#c8d9ea', '#a9c4de', '#d3e0ec'], roof: '#8fabc8', pane: '#eaf3fa', lit: '#ffe3a0', path: '#c3cbd4', kerb: '#aab4c0' }, after: { sky: '#fbdcd3', walls: ['#f0bdae', '#f4c9bb', '#e8ad9d', '#f7d3c6'], roof: '#cf8c7b', pane: '#fdeee8', lit: '#ffe3a0', path: '#d9c8c2', kerb: '#c2ada6' } };
      homes = [houses(false), houses(true)];
    },
    frame(c, t) {
      if (!held && !STILL) put(0.5 + Math.sin(t * 0.7) * 0.2); const x = at * W; c.save(); c.beginPath(); c.rect(0, 0, x, H); c.clip(); street(c, t, false); c.restore(); c.save(); c.beginPath(); c.rect(x, 0, W - x, H); c.clip(); street(c, t, true); c.restore();
    },
  };
  const drag = (e) => { const r = canvas.getBoundingClientRect(); put((e.clientX - r.left) / r.width); scene.redraw(); };
  el.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' && e.button) return; held = true; el.setPointerCapture(e.pointerId); drag(e); el.addEventListener('pointermove', drag); });
  ['pointerup', 'pointercancel'].forEach((name) => el.addEventListener(name, () => el.removeEventListener('pointermove', drag)));
  knob.addEventListener('keydown', (e) => { const d = { ArrowLeft: -0.05, ArrowRight: 0.05, Home: -1, End: 1 }[e.key]; if (!d) return; e.preventDefault(); held = true; put(at + d); scene.redraw(); });
  put(0.5); return run(scene);
}
