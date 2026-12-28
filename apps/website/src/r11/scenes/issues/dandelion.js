// The backlog as a dandelion clock. Every seed is something that waits, with the logo of the place it comes from. One breath, and all of them are in
// the air; where they land is up to you: each in a pot of its own, all in one, or in a draft that is not sent. One is unclear, and says so.
import { composer, icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, bitmap, clamp, ease, hash, lerp, press, run } from '../scene.js';
import { keys } from './parts.js';

const FROM = ['sentry', 'github', 'linear', 'posthog', 'sentry', 'jira', 'github', 'sentry', 'gitlab', 'linear', 'github', 'posthog'], N = FROM.length, LOST = 8;
const WHO = ['claude', 'codex', 'antigravity'];
const WAYS = [
  { name: 'A session each', say: '<b>11 started, 1 is unclear.</b> Happier says so, and you can try that one again.' },
  { name: 'One session for all', say: '<b>One session</b> starts with all 12, and sees what they have in common.' },
  { name: 'Attach to New Session', say: '<b>All 12 wait in one draft.</b> Nothing is sent until you press Send.' },
];
const FOUND = '<b>All 12 started.</b> Each agent has one thing to do.';
/** Seconds: the breath, the flight of one seed, everything down, the next breath. */
const PUFF = 0.8, FLY = 2.3, DOWN = 4.1, LAP = 9.5;


export const html = `<div class="dl" data-way="0" data-down><canvas aria-hidden="true"></canvas>
  <button type="button" class="dl__try">${icon('hourglass', 15)}Outcome unknown. <b>Try again</b></button>
  <div class="aui dl__new"><p><b>New Session</b><span>12 attached</span></p>${composer({ value: 'Find what these have in common, then fix them.', chips: [{ g: 'm:claude', label: 'Claude Code' }] })}</div>
  <div class="dl__f">${keys('Where they start', WAYS.map((w) => w.name))}<p class="is-say ed-reserve"><span aria-live="polite">${WAYS[0].say}</span>${reserveHTML([...WAYS.map((w) => w.say), FOUND])}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.dl'), canvas = el.querySelector('canvas'), again = el.querySelector('.dl__try'), draft = el.querySelector('.dl__new'), buttons = [...el.querySelectorAll('.is-keys button')], say = el.querySelector('.is-say span');
  let way = 0, since = 0, now = 0, held = false, found = -1, W = 0, H = 0, ground = 0, k1 = 1, phone = false, head = [0, 0], pots = [], big = [0, 0], logo = {}, face = {}, side = 0;
  const tell = () => { const text = way === 0 && found >= 0 ? FOUND : WAYS[way].say; if (say.innerHTML !== text) say.innerHTML = text; };
  const go = (i, t = now) => { way = i; since = t; found = -1; press(buttons, i); el.dataset.way = i; if (!STILL) el.removeAttribute('data-down'); tell(); };
  const goal = (i) => (way === 0 ? (i === LOST && found < 0 ? [pots[i][0] + 6, pots[i][2] + 6] : [pots[i][0], pots[i][1] - 16 * k1]) : way === 1 ? [big[0] + ((i % 6) - 2.5) * 15 * k1, big[1] - (18 + (i > 5 ? 22 : 0)) * k1] : [draft.offsetLeft + draft.offsetWidth / 2 + ((i % 6) - 2.5) * 40 * k1, draft.offsetTop + 24]);
  /** One seed: a small umbrella of hairs, a thin stem and the logo hanging from it. */
  function seed(c, x, y, a, s, id, open = 1) {
    c.save(); c.translate(x, y); c.rotate(a); c.scale(s, s); c.strokeStyle = 'rgba(255,255,255,.92)'; c.lineWidth = 1.3; c.beginPath(); c.moveTo(0, -4); c.lineTo(0, -34);
    for (let i = 0; i < 11; i++) { const q = ((i / 10) * 2 - 1) * 1.15 * open; c.moveTo(0, -34); c.lineTo(Math.sin(q) * 25, -34 - Math.cos(q) * 23); } c.stroke(); c.fillStyle = '#fff'; for (let i = 0; i < 11; i++) { const q = ((i / 10) * 2 - 1) * 1.15 * open; c.beginPath(); c.arc(Math.sin(q) * 25, -34 - Math.cos(q) * 23, 1.7, 0, TAU); c.fill(); }
    c.fillStyle = '#fffaf0'; c.beginPath(); c.arc(0, 6, 13, 0, TAU); c.fill(); c.rotate(-a); if (logo[id]) c.drawImage(logo[id], -8.5, 6 * Math.cos(a) - 8.5, 17, 17); c.restore();
  }
  function pot(c, x, y, s, hue) { c.save(); c.translate(x, y); c.scale(s, s); c.fillStyle = 'rgba(20,30,40,.2)'; c.beginPath(); c.ellipse(0, 1, 28, 5, 0, 0, TAU); c.fill(); c.fillStyle = hue; c.beginPath(); c.moveTo(-23, -34); c.lineTo(23, -34); c.lineTo(17, 0); c.lineTo(-17, 0); c.closePath(); c.fill(); c.beginPath(); c.roundRect(-27, -42, 54, 12, 3); c.fill(); c.fillStyle = 'rgba(0,0,0,.16)'; c.fillRect(-23, -30, 46, 4); c.restore(); }
  /** What grows: an agent as a flower, its logo in the middle. */
  function flower(c, x, y, s, g, who, sway) {
    if (g <= 0) return; const h = 62 * g, tip = Math.sin(sway) * 5 * g; c.save(); c.translate(x, y); c.scale(s, s); c.lineCap = 'round'; c.strokeStyle = '#4f9a5a'; c.lineWidth = 5; c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(0, -h * 0.6, tip, -h); c.stroke(); c.fillStyle = '#4f9a5a'; if (g > 0.5) { c.beginPath(); c.ellipse(12, -h * 0.42, 12, 5, -0.6, 0, TAU); c.fill(); }
    const r = clamp((g - 0.4) / 0.6); c.translate(tip, -h); c.scale(r, r); c.fillStyle = { claude: '#f0906a', codex: '#ffe08a', antigravity: '#8fa8ff' }[who]; for (let i = 0; i < 8; i++) { const a = (i / 8) * TAU + sway * 0.1; c.beginPath(); c.ellipse(Math.cos(a) * 17, Math.sin(a) * 17, 12, 8, a, 0, TAU); c.fill(); } c.fillStyle = '#fffaf0'; c.beginPath(); c.arc(0, 0, 14.5, 0, TAU); c.fill(); if (face[who]) c.drawImage(face[who], -9.5, -9.5, 19, 19); c.restore();
  }
  /** Somebody with puffed cheeks, from the side. */
  function blower(c, x, y, s, u) {
    const p = u < PUFF ? ease(u / 0.45) * (1 - ease((u - 0.5) / 0.3)) : 0, blow = u > 0.45 && u < 1.7; c.save(); c.translate(x, y); c.scale(s, s); c.translate(p * -9 + (blow ? 7 : 0), 0);
    c.fillStyle = '#e8a13a'; c.beginPath(); c.moveTo(-92, 330); c.quadraticCurveTo(-96, 62, -26, 56); c.lineTo(14, 58); c.quadraticCurveTo(48, 78, 52, 330); c.fill(); c.fillStyle = '#d99c72'; c.fillRect(-26, 34, 32, 34);
    c.fillStyle = '#e8b088'; c.beginPath(); c.moveTo(-44, -20); c.bezierCurveTo(-44, -66, 38, -66, 40, -18); c.lineTo(54, -2); c.quadraticCurveTo(56, 5, 45, 6); c.lineTo(45, 14); c.lineTo(blow ? 55 : 49, 19); c.lineTo(45, 25); c.quadraticCurveTo(44, 48, 14, 47); c.bezierCurveTo(-30, 50, -44, 20, -44, -20); c.fill(); c.fillStyle = '#e38f74'; c.beginPath(); c.arc(25, 21, 10 + p * 8 + (blow ? 4 : 0), 0, TAU); c.fill();
    c.fillStyle = '#4a2c20'; c.beginPath(); c.moveTo(38, -28); c.bezierCurveTo(34, -78, -54, -84, -60, -24); c.bezierCurveTo(-76, 20, -70, 66, -84, 84); c.bezierCurveTo(-52, 92, -30, 70, -30, 30); c.bezierCurveTo(-30, 4, -12, -6, -8, -26); c.bezierCurveTo(6, -20, 24, -22, 38, -28); c.fill();
    c.strokeStyle = '#2a1a14'; c.lineWidth = 3; c.lineCap = 'round'; c.beginPath(); if (p > 0.2 || blow) c.arc(24, -8, 6, 0.2, Math.PI - 0.2); else { c.moveTo(24, -12); c.lineTo(24, -5); } c.stroke(); c.restore();
  }
  const scene = {
    el, canvas, still: 8, threshold: 0.25,
    async layout(w, h, small) {
      W = w; H = h; phone = small; k1 = phone ? 0.72 : clamp(w / 1500, 0.86, 1.1); ground = H - (phone ? 64 : 74); side = phone ? 54 : clamp(w * 0.12, 110, 260); head = [side + (phone ? 96 : 160 * k1), ground - (phone ? 236 : 218 * k1)];
      const left = phone ? head[0] + 46 : head[0] + 170 * k1, room = w - left - (phone ? 34 : 60); pots = Array.from({ length: N }, (_, i) => (phone ? [left + (room / 3) * (i % 4), ground - 104 + Math.floor(i / 4) * 78] : [left + (room / (N - 1)) * i, ground + (i % 2 ? 14 : -4)]).map(Math.round)).map(([x, y]) => [x, y - 34 * k1, y]); big = [phone ? w * 0.6 : w * 0.62, ground - 64 * k1];
      again.style.left = `${phone ? w * 0.62 : clamp(pots[LOST][0], 120, w - 130)}px`; again.style.top = `${phone ? ground - 262 : ground + 24}px`;
      await Promise.all([...new Set(FROM)].map(async (id) => { logo[id] = await bitmap(id, 48, '#2a2230'); })); await Promise.all(WHO.map(async (id) => { face[id] = await bitmap(id, 48, '#2a2230'); }));
    },
    frame(c, t) {
      now = t; if (!STILL && t - since > (held ? 60 : LAP) && found < 0) go((way + 1) % 3, t); const u = STILL ? 8 : t - since, m = clamp((u - LAP + 0.5) / 0.5) * (held ? 0 : 1);
      blower(c, side - (phone ? 52 : 40), head[1] + 4, k1 * (phone ? 0.72 : 0.95), u);
      const turf = ground - (phone ? 124 : 0); c.fillStyle = '#377340'; c.beginPath(); c.moveTo(0, turf - 14); c.quadraticCurveTo(W * 0.3, turf - 40, W * 0.6, turf - 14); c.quadraticCurveTo(W * 0.84, turf + 6, W, turf - 20); c.lineTo(W, H); c.lineTo(0, H); c.fill();
      // The stem, and the head it leaves behind.
      const lean = Math.sin(t * 1.3) * 3 + (u > 0.45 && u < 1.9 ? 16 * Math.sin((u - 0.45) * 7) * Math.exp(-(u - 0.45) * 2) + 8 : 0), hx = head[0] + lean, hy = head[1]; c.strokeStyle = '#8fc07a'; c.lineWidth = 7 * k1; c.lineCap = 'round'; c.beginPath(); c.moveTo(head[0] - 14, H); c.quadraticCurveTo(head[0] - 18, (hy + H) / 2, hx, hy); c.stroke();
      if (u > 0.5 && u < 1.7) { c.strokeStyle = 'rgba(255,255,255,.75)'; c.lineWidth = 3; for (let i = 0; i < 4; i++) { const q = ((u - 0.5) * 1.6 + i * 0.27) % 1; c.globalAlpha = Math.sin(q * Math.PI) * 0.8; const x = side + (phone ? 0 : 30) + q * 120 * k1; c.beginPath(); c.moveTo(x, hy + (i - 1.5) * 13); c.quadraticCurveTo(x + 20, hy + (i - 1.5) * 15 - 5, x + 38, hy + (i - 1.5) * 17); c.stroke(); } c.globalAlpha = 1; }
      if (way === 0) pots.forEach(([x, , y], i) => { const at = PUFF + i * 0.1 + FLY, g = i === LOST ? (found < 0 ? 0 : clamp(((STILL ? 9 : t) - found - 0.6) / 0.9)) : clamp((u - at) / 0.8); flower(c, x, y - 34 * k1, k1, ease(g) * (1 - m), WHO[(i * 2) % 3], t * 1.4 + i); pot(c, x, y, k1, ['#d9714c', '#c98a4b', '#b8594a'][i % 3]); });
      if (way === 1) { const g = ease((u - DOWN + 0.5) / 1); flower(c, big[0], big[1], k1 * 2.3, g * (1 - m), 'claude', t); pot(c, big[0], ground + 12, k1 * 2.1, '#d9714c'); }
      // The seeds: on the head, in the air, down.
      for (let i = 0; i < N; i++) {
        const a = (i / N) * TAU + 0.26, home = [hx + Math.sin(a) * 13 * k1, hy - Math.cos(a) * 13 * k1], start = PUFF - 0.25 + i * 0.1, f = clamp((u - start) / FLY);
        if (f === 0) { c.save(); c.translate(hx, hy); c.rotate(a); c.strokeStyle = 'rgba(255,255,255,.85)'; c.lineWidth = 1.2 * k1; c.beginPath(); c.moveTo(0, 0); c.lineTo(0, -50 * k1); for (let q = -4; q <= 4; q++) { c.moveTo(0, -50 * k1); c.lineTo(q * 5.6 * k1, (-68 + Math.abs(q) * 1.6) * k1); } c.stroke(); c.restore(); }
        const [gx, gy] = goal(i), e = ease(f), x = lerp(home[0], gx, 0.3 * f + 0.7 * e), y = lerp(home[1], gy, f * f) - Math.sin(f * Math.PI) * (60 + hash(i, 3) * 120) * k1 + Math.sin(t * 2.2 + i) * 9 * (1 - f) * f * 4, gone = f === 1 ? (way === 0 && i !== LOST ? clamp((u - start - FLY) / 0.4) : way === 1 ? clamp((u - DOWN + 0.2) / 0.5) : way === 2 ? clamp((u - start - FLY) / 0.3) : found >= 0 ? clamp((t - found) / 0.6) : 0) : 0;
        if (f > 0 && gone < 1) { c.globalAlpha = 1 - gone; seed(c, x, y, f < 1 ? Math.sin(t * 1.8 + i) * 0.3 * (1 - f) + 0.2 : i === LOST && way === 0 ? 1.15 : 0.1, k1 * (phone ? 0.86 : 1), FROM[i], 1); c.globalAlpha = 1; }
        else if (f === 0) { const bx = hx + Math.sin(a) * 33 * k1, by = hy - Math.cos(a) * 33 * k1; c.fillStyle = '#fffaf0'; c.beginPath(); c.arc(bx, by, 9.5 * k1, 0, TAU); c.fill(); if (logo[FROM[i]]) c.drawImage(logo[FROM[i]], bx - 6 * k1, by - 6 * k1, 12 * k1, 12 * k1); }
      }
      c.fillStyle = '#7a8c4e'; c.beginPath(); c.arc(hx, hy, 9 * k1, 0, TAU); c.fill(); el.toggleAttribute('data-down', u > DOWN && !m); el.toggleAttribute('data-lost', way === 0 && found < 0 && u > DOWN && !m); again.inert = !(way === 0 && found < 0 && u > DOWN);
    },
  };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });
  again.onclick = () => { held = true; found = STILL ? 0 : now; tell(); scene.redraw(); };
  return run(scene);
}
