// The entrance of a fair, as wide as the screen. Everybody who comes in gets a balloon: a fish is the page as it is, a star the new version.
// What you get you keep, also when you come back and when the basket is mixed another way. Who doesn't want one walks on without.
import { STILL, TAU, clamp, hash, isDark, run, set } from '../scene.js';
import { box, dot, figure, line, oval, shape, someone, words } from '../insights/folk.js';

const SAY = {
  10: '<b>10 in 100 get the new version.</b> If it goes wrong, few have seen it.', 30: '<b>30 in 100 get the new version.</b> Whoever has a fish keeps the fish.',
  50: '<b>Half get the new version.</b> That needs the fewest visitors for an answer.', 0: '<b>Nobody new takes part.</b> Whoever has a balloon keeps it.',
};
export const html = `<div class="bl"><canvas aria-hidden="true"></canvas><p class="ab-t">${SAY[50]}</p><div class="ab-k">${[['10', '10 in 100'], ['30', '30 in 100'], ['50', '50 in 100'], ['0', 'Pause']].map(([v, l]) => `<button type="button" aria-pressed="${v === '50'}" data-v="${v}">${l}</button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.bl'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], says = el.querySelector('.ab-t');
  let W, H, k, P, base, door, folk = [], next = 0, born = 0, share = 50, given = 0, stars = 0, cry = null, small;
  /** The lot: a star for `share` in 100, spread evenly so that a small crowd shows the share too. */
  const draw = () => { if (!share) return ''; given += 1; if ((stars + 1) / given <= share / 100 + hash(given, 5) * 0.12) { stars += 1; return 'star'; } return 'fish'; };
  keys.forEach((b) => { b.onclick = () => { share = +b.dataset.v; given = 0; stars = 0; keys.forEach((q) => q.setAttribute('aria-pressed', String(q === b))); says.innerHTML = SAY[share]; if (STILL) fill(); scene.redraw(); }; });
  const spawn = (x) => { const p = { ...someone(born), id: born, x, lane: born % 3, kind: null, back: hash(born, 71) < 0.09, no: hash(born, 72) < 0.035, kid: hash(born, 73) < 0.36, got: 0, v: 46 + hash(born, 74) * 20 }; born += 1; if (p.back && !p.no) p.kind = hash(p.id, 75) < 0.5 ? 'star' : 'fish'; folk.push(p); return p; };
  function fill() { folk = []; for (let x = -30; x < W + 30; x += (small ? 21 : 27) * k) { const p = spawn(x + hash(born, 2) * 16 * k); if (x > door + 20 && !p.no && !p.back) p.kind = draw(); p.got = 1; if (x > door) p.past = true; } }
  function balloon(c, kind, x, y, s, t, n) {
    c.save(); c.translate(x, y); c.rotate(Math.sin(t * 1.4 + n) * 0.1); c.scale(s, s);
    if (kind === 'fish') { shape(c, [[-17, 0], [-34, -14], [-34, 14]], P.fish2); oval(c, 0, 0, 23, 17, P.fish); oval(c, 1, 9, 13, 4, P.fish2); dot(c, 11, -4, 4.2, '#fff'); dot(c, 12, -4, 2.1, '#14263a'); shape(c, [[-3, -15], [6, -24], [9, -14]], P.fish2); } else { c.fillStyle = P.star; c.strokeStyle = P.star; c.lineJoin = 'round'; c.lineWidth = 7; c.beginPath(); for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 ? 11 : 22; c.lineTo(Math.cos(a) * r, Math.sin(a) * r); } c.closePath(); c.fill(); c.stroke(); dot(c, -5, -1, 2, '#5a2408'); dot(c, 5, -1, 2, '#5a2408'); c.lineWidth = 1.8; c.strokeStyle = '#5a2408'; c.beginPath(); c.arc(0, 3, 4, 0.3, Math.PI - 0.3); c.stroke(); }
    oval(c, -8, -9, 4.5, 2.6, 'rgba(255,255,255,.55)', -0.6); c.restore();
  }
  function bubble(c, x, y, text) { const px = Math.max(12.5, 15 * k); c.font = `500 ${px}px Inter, system-ui, sans-serif`; const w = c.measureText(text).width + 24, bx = clamp(x, w / 2 + 8, W - w / 2 - 8); box(c, bx - w / 2, y - px * 2, w, px * 2, '#fff', px * 0.8); shape(c, [[x - 6, y - 1], [x + 6, y - 1], [x, y + 8]], '#fff'); words(c, text, bx, y - px * 0.66, px, '#2b1c10'); }
  function stall(c, t) {
    const x = door, s = k; box(c, x - 62 * s, base - 150 * s, 7 * s, 150 * s, P.post); box(c, x + 55 * s, base - 150 * s, 7 * s, 150 * s, P.post); for (let i = 0; i < 7; i++) { const a = x - 77 * s + i * 22 * s; box(c, a, base - 182 * s, 22 * s, 34 * s, i % 2 ? '#fffaf0' : P.awn); c.fillStyle = i % 2 ? '#fffaf0' : P.awn; c.beginPath(); c.arc(a + 11 * s, base - 148 * s, 11 * s, 0, Math.PI); c.fill(); }
    figure(c, { ...someone(904), coat: '#3a9aa5', cut: 3, tall: 1.12 }, x - 6 * s, base - 12 * s, 1.1 * s, STILL ? 0 : t, { arms: 'out', dir: 1, leg: P.leg }); box(c, x - 52 * s, base - 46 * s, 104 * s, 46 * s, P.awn, 4); box(c, x - 58 * s, base - 53 * s, 116 * s, 10 * s, '#fffaf0', 3);
    for (const [q, kind] of [[-40, 'fish'], [-24, 'star'], [24, 'fish'], [41, 'star']]) { if (!share && kind) continue; const by = base - (210 + Math.abs(q) * 0.5) * s; line(c, [[x + q * s, by + 20 * s], [x + q * 0.7 * s, base - 53 * s]], P.string, 1.3); balloon(c, kind, x + q * 1.3 * s, by, 0.8 * s, t, q); }
  }
  const scene = {
    el, canvas, still: 0, threshold: 0.2,
    layout(w, h, phone) {
      small = phone; W = w; H = h; k = phone ? 0.84 : clamp(W / 1650, 0.9, 1.08); base = H - 40 * k; door = W * (phone ? 0.3 : 0.33);
      P = isDark() ? { hill: '#3b2c08', hill2: '#4a380c', path: '#2b2006', fish: '#4f9be0', fish2: '#2f73b5', star: '#ff8a3d', post: '#8a6a3a', awn: '#c4473a', string: 'rgba(255,255,255,.5)', leg: '#171308', flag: ['#c4473a', '#4f9be0', '#efe2c4'] } : { hill: '#ffc93c', hill2: '#fbbd1f', path: '#f3dc9c', fish: '#2f7fd0', fish2: '#1f5fa5', star: '#f2622a', post: '#8a5a2b', awn: '#d9402f', string: 'rgba(60,35,5,.45)', leg: '#4a3b2a', flag: ['#d9402f', '#2f7fd0', '#fffaf0'] };
      if (!folk.length || STILL) fill();
    },
    frame(c, t, dt) {
      oval(c, W * 0.2, base + 30 * k, W * 0.5, 120 * k, P.hill2); oval(c, W * 0.82, base + 40 * k, W * 0.46, 160 * k, P.hill); box(c, 0, base - 12 * k, W, H - base + 12 * k, P.path);
      for (let i = 0; i * 34 * k < W; i++) { const u = (i * 34 * k) / 330 / k, sag = Math.sin((u % 1) * Math.PI) * 26 * k, x = i * 34 * k; shape(c, [[x, 8 * k + sag], [x + 24 * k, 8 * k + sag], [x + 12 * k, 34 * k + sag]], P.flag[i % 3]); }
      if (!STILL) { next -= dt; if (next < 0) { next = (small ? 0.5 : 0.42) + hash(born, 4) * 0.12; spawn(-24 * k); } folk.forEach((p) => { p.x += p.v * k * dt; if (!p.past && p.x > door + 8 * k) { p.past = true; if (!p.no && !p.kind) { p.kind = draw(); p.got = 0; if (p.kid && !cry && p.kind) cry = { p, at: 0, text: 'I want the other one!' }; } else if (p.back && !cry) cry = { p, at: 0, text: 'I’ve got mine!' }; else if (p.no && !cry) cry = { p, at: 0, text: 'No, thank you.' }; } p.got = clamp(p.got + dt * 2.4); }); folk = folk.filter((p) => p.x < W + 40 * k); if (cry) { cry.at += dt; if (cry.at > 2.6) cry = null; } }
      const at = (p) => base + (4 + p.lane * 10) * k, size = (p) => (p.kid ? 0.72 : 0.98) * k;
      folk.forEach((p) => { if (!p.kind) return; const s = size(p), y = at(p), hx = p.x + 13 * s, top = y - (104 + hash(p.id, 6) * 92) * k - 40 * s, by = y - 40 * s + (top - y + 40 * s) * (p.got * (2 - p.got)), bx = hx - 10 * k + Math.sin(t * 1.2 + p.id) * 5 * k; line(c, [[hx, y - 34 * s], [bx, by + 18 * k]], P.string, 1.3); balloon(c, p.kind, bx, by, 0.98 * k * (0.4 + 0.6 * p.got), t, p.id); });
      for (let d = 0; d < 3; d++) { if (d === 1) stall(c, t); folk.forEach((p) => { if (p.lane === d) figure(c, p, p.x, at(p), size(p), STILL ? 0 : t, { walk: !STILL, dir: 1, arms: p.kind ? 'out' : '', sad: cry?.p === p && cry.text.startsWith('I w'), leg: P.leg }); }); }
      if (cry && cry.at > 0.15) bubble(c, cry.p.x, at(cry.p) - 70 * size(cry.p) - 4 * k, cry.text);
    },
  };
  return run(scene);
}
