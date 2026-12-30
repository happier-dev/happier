// Higher, and nothing broken: a suitcase that is too heavy, open on the scale at check-in. Every try takes something out. Lighter is good, but the
// teddy, the swimsuit and the present have to stay in, and that is looked at every time. Take something out yourself.
import { STILL, clamp, ease, hash, isDark, lerp, run, set } from '../scene.js';
import { box, disc, figure, line, logos, mind, oval, robot, says, sheet, sign, spoken, words } from './parts.js';

const THINGS = [
  { id: 'stones', name: 'Stones from the beach', kg: 4.2, say: 'The stones stay behind.' }, { id: 'iron', name: 'The iron', kg: 1.6, say: 'Nobody irons on holiday.' }, { id: 'boots', name: 'Ski boots', kg: 3.9, say: 'It’s July.' },
  { id: 'teddy', name: 'Teddy', kg: 0.4, stay: 'Teddy is in' }, { id: 'swim', name: 'The swimsuit', kg: 0.2, stay: 'The swimsuit is in' }, { id: 'gift', name: 'Grandma’s present', kg: 1.1, stay: 'Grandma’s present is in' },
];
const REST = 17.1, LIMIT = 23, STAY = THINGS.filter((x) => x.stay), weigh = (out) => THINGS.reduce((s, x) => s + (out.has(x.id) ? 0 : x.kg), REST), kilos = (v) => `${v.toFixed(1)} kg`;
/** What it tries by itself. The teddy is a mistake, and comes back. */
const AUTO = ['stones', 'teddy', 'boots'], AT = [0.35, 2.7, 6.2], END = 11.5;
const told = (id, out) => { const x = THINGS.find((q) => q.id === id), kg = kilos(weigh(out)); return x.stay ? `<b>${x.name} is out: ${kg}.</b> Lighter, and it doesn’t count. Back in it goes.` : out.has(id) ? `<b>${kg}.</b> ${x.say} ${weigh(out) < LIMIT ? 'Light enough, and everything that matters is in.' : 'All three are still in.'}` : `<b>${kg}.</b> ${x.name} ${id === 'iron' ? 'is' : 'are'} back in.`; };
const DONE = new Set(['stones', 'boots']);
export const html = `<div class="gx gx-case"><canvas aria-hidden="true"></canvas>${sign('Goal: it may fly', [['Under 23 kg', kilos(weigh(DONE)), 'ok'], ...STAY.map((x) => [x.stay, '', 'ok'])])}
  <div class="gx-f"><div class="gx-keys" role="group" aria-label="What is in the suitcase">${THINGS.map((x) => `<button type="button" aria-pressed="${!DONE.has(x.id)}">${x.name}</button>`).join('')}</div>${says(told('boots', DONE), [told('boots', DONE), told('gift', new Set(['gift'])), told('stones', new Set(['stones']))])}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.gx-case'), canvas = el.querySelector('canvas'), goals = [...el.querySelectorAll('.gx-sign li')], buttons = [...el.querySelectorAll('button')], text = el.querySelector('.gx-say span');
  let W, H, k, G, cx, small, faces, people, back, out = new Set(STILL ? DONE : []), moved = {}, clock = 0, step = 0, held = false, shown = weigh(out), now = 0;
  const show = (id) => { buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(!out.has(THINGS[i].id)))); const kg = weigh(out); set(goals[0].querySelector('em'), kilos(kg)); mind(goals[0], kg < LIMIT ? 'ok' : 'no'); STAY.forEach((x, i) => mind(goals[i + 1], out.has(x.id) ? 'no' : 'ok')); if (id) text.innerHTML = told(id, out); };
  const flip = (id) => { if (out.has(id)) out.delete(id); else out.add(id); moved[id] = now; show(id); };
  // What has to stay comes back by itself, a moment later.
  const press = (id) => { const x = THINGS.find((q) => q.id === id), was = out.has(id); flip(id); if (x.stay && !was) { moved[`${id}!`] = now; } };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; const x = THINGS[i]; if (x.stay && out.has(x.id)) return; press(x.id); if (STILL && x.stay) out.delete(x.id); if (STILL) { shown = weigh(out); show(); } scene.redraw(); }; });

  const draw = {
    stones(c) { for (const [x, y, r, h] of [[-17, 0, 15, '#8f97a8'], [8, 2, 13, '#b0a796'], [-3, -13, 13, '#737c90'], [22, -3, 9, '#a3abba']]) { oval(c, x, y, r, r * 0.8, h); oval(c, x - r * 0.25, y - r * 0.25, r * 0.4, r * 0.22, 'rgba(255,255,255,.3)'); } },
    iron(c) { c.fillStyle = '#4a7fd6'; c.beginPath(); c.moveTo(-26, 8); c.quadraticCurveTo(-20, -12, 6, -13); c.lineTo(28, -13); c.lineTo(28, 8); c.fill(); box(c, -30, 8, 59, 6, '#cfd6e4', 2); line(c, [[-8, -16], [2, -26], [24, -25], [26, -13]], '#2d3760', 6); },
    boots(c) { for (const d of [-15, 13]) { box(c, d - 11, -30, 22, 36, d < 0 ? '#e0523f' : '#c9402f', 5); box(c, d - 11, -2, 32, 14, d < 0 ? '#e0523f' : '#c9402f', 5); for (const y of [-22, -12, -2]) line(c, [[d - 8, y], [d + 10, y - 2]], '#fff', 3); } },
    teddy(c) { for (const d of [-1, 1]) { disc(c, 10 * d, -27, 6, '#a8703f'); disc(c, 15 * d, 0, 6.5, '#a8703f'); disc(c, 10 * d, 14, 7.5, '#a8703f'); } oval(c, 0, 3, 14, 15, '#b97e4a'); disc(c, 0, -16, 13, '#b97e4a'); oval(c, 0, -12, 6, 5, '#efd2a8'); for (const [x, y] of [[-5, -19], [5, -19], [0, -14]]) disc(c, x, y, 1.9, '#2c1c10'); },
    swim(c) { c.fillStyle = '#e8568a'; c.beginPath(); c.moveTo(-15, -25); c.lineTo(-9, -25); c.quadraticCurveTo(0, -8, 9, -25); c.lineTo(15, -25); c.quadraticCurveTo(9, -4, 17, 10); c.quadraticCurveTo(6, 12, 4, 21); c.lineTo(-4, 21); c.quadraticCurveTo(-6, 12, -17, 10); c.quadraticCurveTo(-9, -4, -15, -25); c.fill(); for (const [x, y] of [[-6, -3], [5, 1], [-3, 9], [7, 10]]) disc(c, x, y, 2.4, '#ffe08a'); },
    gift(c) { box(c, -21, -17, 42, 33, '#2fa394', 3); box(c, -4, -17, 8, 33, '#ffe08a'); box(c, -21, -5, 42, 7, '#ffe08a'); for (const d of [-1, 1]) { c.strokeStyle = '#ffe08a'; c.lineWidth = 5; c.beginPath(); c.ellipse(d * 9, -22, 8, 5, d * -0.5, 0, 7); c.stroke(); } },
  };
  /** Where a thing lies in the suitcase, and where it lies on the floor. */
  const IN = { stones: [-66, -14], iron: [44, -16], boots: [-12, -20], teddy: [82, -26], swim: [14, -30], gift: [-96, -24] }, OUT = { stones: [-262, -10], iron: [262, -14], boots: [-330, -12], teddy: [196, -17], swim: [186, -20], gift: [205, -16] };
  function paint(dpr) {
    const night = isDark(); let c; [back, c] = sheet(W, H, dpr); const wall = night ? '#24564e' : '#bfe0d3', floor = night ? '#183e39' : '#a5cfbf', desk = night ? '#e8a53a' : '#f4b942';
    // Desks from one edge to the other, a belt behind them, and a board above.
    c.fillStyle = wall; for (let i = 0; i < W / 230 + 1; i++) { const x = cx + (i - Math.ceil(W / 460)) * 230 * k; if (Math.abs(x - cx) < 60 * k || (!small && x > cx + 60 * k && x < cx + 460 * k)) continue; box(c, x - 92 * k, G - 318 * k, 184 * k, 44 * k, night ? '#12302c' : '#2c5a50', 6 * k); words(c, ['Lisbon', 'Oslo', 'Naples', 'Tokyo', 'Nairobi', 'Lima', 'Hanoi'][(i + 3) % 7], x, G - 296 * k, 18 * k, '#ffd98a', { weight: 600 }); }
    c.fillStyle = floor; c.fillRect(0, G - 26 * k, W, H); for (let i = 0; i < W / 230 + 1; i++) { const x = cx + (i - Math.ceil(W / 460)) * 230 * k; if (Math.abs(x - cx) < 40 * k) continue; box(c, x - 76 * k, G - 126 * k, 152 * k, 100 * k, wall, 7 * k); box(c, x - 84 * k, G - 134 * k, 168 * k, 14 * k, desk, 5 * k); }
    // The scale.
    box(c, cx - 172 * k, G - 12 * k, 344 * k, 24 * k, night ? '#8b94ac' : '#5d6680', 5 * k); box(c, cx - 164 * k, G - 18 * k, 328 * k, 9 * k, '#cfd6e4', 3 * k);
  }
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = phone; k = small ? Math.min(0.72, W / 560) : clamp(W / 1450, 0.82, 1.08); G = H - 32 * k; cx = small ? W / 2 : W / 2 - 60 * k; [faces, ...people] = await Promise.all([logos(46 * dpr), figure('ana', 80 * k * dpr, { full: true }), figure('ben', 80 * k * dpr, { full: true }), figure('sam', 80 * k * dpr, { full: true }), figure('priya', 80 * k * dpr, { full: true })]); paint(dpr); show(STILL ? '' : ''); if (!STILL && !clock) text.innerHTML = `<b>${kilos(weigh(new Set()))}.</b> 23 are allowed. Something has to go.`; },
    frame(c, t, dt) {
      now += dt; if (!STILL && !held) { clock += dt; while (step < AUTO.length && clock > AT[step]) press(AUTO[step++]); if (clock > END) { clock = 0; step = 0; out = new Set(); moved = {}; show(); text.innerHTML = `<b>${kilos(weigh(out))}.</b> 23 are allowed. Something has to go.`; } }
      for (const x of STAY) if (out.has(x.id) && !STILL && now - (moved[`${x.id}!`] ?? 0) > 2.1) { flip(x.id); text.innerHTML = `<b>${kilos(weigh(out))}.</b> ${x.name} is back in. Something else, then.`; }
      const kg = weigh(out); shown = STILL ? kg : shown + (kg - shown) * Math.min(1, dt * 9); c.drawImage(back, 0, 0, W, H); const wrong = STAY.some((x) => out.has(x.id)), sad = wrong && !STILL;
      // The queue behind you has seen this before.
      if (!small) [[people[0], -640, '#7a5bd0'], [people[1], -540, '#2f66c4'], [people[2], 540, '#e0523f'], [people[3], 650, '#2fa394']].forEach(([im, x, hue]) => { const px = cx + x * k; if (px < -40 * k || px > W + 40 * k) return; c.drawImage(im, px - 40 * k, G - 162 * k, 80 * k, 160 * k); box(c, px + 32 * k, G - 60 * k, 40 * k, 56 * k, hue, 6 * k); line(c, [[px + 42 * k, G - 60 * k], [px + 42 * k, G - 82 * k], [px + 62 * k, G - 82 * k], [px + 62 * k, G - 60 * k]], '#59607a', 3 * k); });
      // The suitcase, open: its lid, its lining, what is in it, its front.
      const sink = Math.sin(t * 2) * 0.6 * k, by = G - 18 * k + sink; c.save(); c.translate(cx, by); c.scale(k * 1.12, k * 1.12); box(c, -134, -146, 268, 92, '#a8482f', [16, 16, 0, 0]); box(c, -122, -134, 244, 80, '#e9b48c', [9, 9, 0, 0]); line(c, [[-122, -64], [122, -122]], '#d49b72', 5); line(c, [[-122, -122], [122, -64]], '#d49b72', 5); box(c, -130, -58, 260, 18, '#7d3220'); for (let i = 0; i < 9; i++) box(c, -118 + i * 26, -60 - hash(i) * 12, 30, 28, ['#8fb6e8', '#f3efe4', '#f4b942', '#b7d6b0', '#e8a0a8'][i % 5], 7); c.restore();
      const item = (x) => { const q = STILL ? 1 : clamp((now - (moved[x.id] ?? -9)) / 0.55), a = out.has(x.id) ? IN[x.id] : OUT[x.id], b = out.has(x.id) ? OUT[x.id] : IN[x.id], inside = (p) => p === IN[x.id], pos = (p) => [cx + p[0] * k * (inside(p) ? 1.12 : small ? 0.82 : 1), inside(p) ? by + (p[1] - 48) * k * 1.12 : G + p[1] * k], [ax, ay] = pos(a), [bx, b2] = pos(b), e = ease(q), px = lerp(ax, bx, e), py = lerp(ay, b2, e) - Math.sin(e * Math.PI) * 150 * k; c.save(); c.translate(px, py); c.rotate(q < 1 ? q * 6.283 : x.id === 'teddy' && !out.has(x.id) ? 0.16 : 0); c.scale(k * 1.15, k * 1.15); draw[x.id](c); c.restore(); };
      const flying = (x) => out.has(x.id) || now - (moved[x.id] ?? -9) < 0.55; THINGS.filter((x) => !flying(x)).forEach(item);
      c.save(); c.translate(cx, by); c.scale(k * 1.12, k * 1.12); box(c, -138, -56, 276, 56, '#c65d43', [4, 4, 14, 14]); for (const d of [-92, 78]) { box(c, d, -56, 15, 56, '#8c3a26'); box(c, d - 3, -46, 21, 11, '#f0d9a0', 2); } box(c, -24, -40, 48, 11, '#8c3a26', 5); words(c, 'LIS', 40, -18, 13, '#ffe9cd'); c.restore(); THINGS.filter(flying).forEach(item);
      // The number everybody looks at.
      const dx = cx - (small ? 0 : 0), dy = by - 214 * k * 1.12; box(c, dx - 92 * k, dy - 30 * k, 184 * k, 60 * k, '#12181f', 10 * k); line(c, [[dx, dy + 30 * k], [dx, dy + 74 * k]], isDark() ? '#8b94ac' : '#5d6680', 7 * k); words(c, `${shown.toFixed(1)} kg`, dx, dy + 1, 32 * k, kg < LIMIT && !wrong ? '#6fe08f' : '#ff8d7c', { font: 'ui-monospace, Menlo, monospace', weight: 700 });
      // The one who packs, and the one who looks each time.
      const s = 98 * k, rx = cx - 206 * k, ry = G + 4 * k, busy = THINGS.some((x) => now - (moved[x.id] ?? -9) < 0.5), jy = busy ? Math.abs(Math.sin(t * 14)) * 5 * k : 0; robot(c, 'codex', rx, ry - jy, s, faces, { legs: true, lean: busy ? 0.1 : 0, arms: [[rx - 28 * k, ry - 42 * k], [rx + (busy ? 58 : 34) * k, ry - (busy ? 74 : 44) * k]] });
      const lx = cx + (small ? 232 : 330) * k; robot(c, 'claude', lx, ry, s, faces, { legs: true, arms: [[lx - (sad ? 44 : 30) * k, ry - (sad ? 84 : 52) * k], [lx + 28 * k, ry - 46 * k]] }); box(c, lx - 14 * k, ry - 44 * k, 28 * k, 34 * k, '#fffaf0', 3 * k); for (let i = 0; i < 3; i++) line(c, [[lx - 8 * k, ry - (36 - i * 9) * k], [lx + 8 * k, ry - (36 - i * 9) * k]], '#c3b9a6', 2.4 * k);
      const last = Math.max(...STAY.map((x) => moved[`${x.id}!`] ?? -9)); if (sad) spoken(c, 'Not without that one.', lx - 6 * k, ry - 112 * k, (small ? 20 : 18) * k, now - last, 0.5, 1.95, { side: -1 }); if (!wrong && kg < LIMIT) spoken(c, 'Have a good flight!', lx - 6 * k, ry - 112 * k, (small ? 20 : 18) * k, STILL ? 3 : now - Math.max(...THINGS.map((x) => moved[x.id] ?? -9)), 0.8, 99, { side: -1 });
    },
  };
  return run(scene);
}
