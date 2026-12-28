// A petrol station at night, and the key to its toilet: chained to a block of wood nobody could lose, with the one thing on it that it
// opens. The robot carries it from door to door. One opens. Press a door to send it there, or revoke the key: then even that one stays shut.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, lerp, press, run, set } from '../scene.js';
import { box, disc, faces, line, oval, poly, robot, tell, words } from './parts.js';

const MINE = 2;
const DOORS = [
  { name: 'Start agents', no: '<b>Start agents?</b> Not on this key.' },
  { name: 'Deploy to Staging', no: '<b>Deploy to Staging?</b> Another environment, another key.' },
  { name: 'Deploy to Production web', yes: '<b>Deploy to Production web.</b> That is what is written on it.', no: '<b>Revoked.</b> Its next request is refused.' },
  { name: 'Answer approvals', no: '<b>Answer approvals?</b> That is a separate choice, and it is off.' },
  { name: 'Read encrypted content', no: '<b>Read encrypted content?</b> Only if you switch that on for this key.' },
  { name: 'Security settings', no: '<b>Security settings?</b> No API key opens those.' },
];
const FRESH = ['Revoke the key', 'Make a new one'], ROUND = [1, MINE, 3, 5, MINE, 0, 4, MINE];
export const html = `<div class="cx cx-gas"><canvas aria-hidden="true"></canvas>
  <div class="cx-gas__k" role="group" aria-label="Try the key on a door">${DOORS.map((d, i) => `<button type="button" aria-pressed="${i === MINE}"><span>${d.name}</span></button>`).join('')}</div>
  <p class="cx-say ed-reserve"><span aria-live="polite">${DOORS[MINE].yes}</span>${reserveHTML(DOORS.flatMap((d) => [d.no, d.yes]).filter(Boolean))}</p>
  <button type="button" class="cx-go cx-go--red ed-reserve" data-revoke><span>${FRESH[0]}</span>${reserveHTML(FRESH)}</button></div>`;

export function mount(host) {
  const el = host.querySelector('.cx-gas'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('.cx-gas__k button')], text = el.querySelector('.cx-say span'), revoke = el.querySelector('[data-revoke]');
  let W, H, k, small, art, floor, door, xs = [], shown = [], at = STILL ? MINE : 1, x = null, since = STILL ? 2 : 0, extra = 0, open = STILL ? 1 : 0, dead = false, step = 0, turn = 0, said = false;
  const go = (i, mine) => { at = i; since = 0; said = false; extra = mine ? 3 : 0; press(keys, i); if (STILL) { x = xs[at]; since = 2; answer(); open = +fits(); } };
  const fits = () => at === MINE && !dead, answer = () => { said = true; tell(text, fits() ? DOORS[at].yes : dead ? DOORS[MINE].no : DOORS[at].no); };
  keys.forEach((b, i) => { b.onclick = () => { go(i, true); scene.redraw(); }; });
  revoke.onclick = () => { dead = !dead; set(revoke.firstElementChild, FRESH[+dead]); go(MINE, true); if (Math.abs(x - xs[MINE]) < 8) since = 0.2; scene.redraw(); };

  const scene = {
    el, canvas, still: 2, threshold: 0.3,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = phone; k = small ? 0.66 : clamp(W / 1560, 0.8, 1); art = await faces(['github'], 64 * dpr); floor = H - (small ? 58 : 66 * k); shown = small ? [1, 2, 3, 5] : DOORS.map((_, i) => i); const gap = small ? W / 4 : Math.min(226, (W - 60) / 6); xs = DOORS.map((_, i) => { const p = shown.indexOf(i); return p < 0 ? -999 : W / 2 + (p - (shown.length - 1) / 2) * gap; }); door = { w: small ? 62 : 118 * k, h: small ? 128 : 214 * k };
      keys.forEach((b, i) => { b.hidden = !shown.includes(i); b.style.left = `${xs[i].toFixed(1)}px`; b.style.width = `${(gap - (small ? 4 : 12)).toFixed(0)}px`; b.style.top = `${(floor - door.h - (small ? 62 : 74 * k)).toFixed(0)}px`; b.style.height = `${(door.h + (small ? 62 : 74 * k)).toFixed(0)}px`; }); if (x === null || STILL) x = STILL ? xs[MINE] : xs[1] - 150 * k;
    },
    frame(c, t, dt) {
      const goal = xs[at], gone = Math.abs(goal - x) < 3; if (!gone) { const v = Math.sign(goal - x) * Math.min(Math.abs(goal - x), dt * (small ? 330 : 520) * k); x += v; step += dt * 15; since = 0; } else { step = 0; since += dt; }
      if (!STILL) { if (gone && since > 0.55 && !said) answer(); open = clamp(open + (gone && fits() && since > 0.55 ? 1 : -1) * dt * 4); if (since > (fits() ? 3.2 : 1.9) + extra) { do turn += 1; while (!shown.includes(ROUND[turn % ROUND.length])); go(ROUND[turn % ROUND.length], false); } }
      const roof = floor - door.h - (small ? 96 : 118 * k), wall = roof + 22 * k;
      // The night behind it, the wall, the roof with its light, the ground.
      for (let i = 0; i < 46; i++) disc(c, hash(i, 1) * W, hash(i, 2) * (roof - 6), 0.8 + hash(i, 3) * 1.2, `rgba(255,246,224,${0.35 + 0.35 * Math.sin(t * 1.2 + i)})`); disc(c, W * 0.86, roof * 0.42, (small ? 13 : 24) * k, '#fff0c9');
      box(c, 0, wall, W, floor - wall, '#e4d5b7'); c.fillStyle = 'rgba(120,80,30,.09)'; for (let y = wall; y < floor; y += 26 * k) c.fillRect(0, y, W, 2); box(c, 0, floor - 34 * k, W, 34 * k, '#c7603f'); box(c, 0, roof, W, 26 * k, '#c7402f'); box(c, 0, roof + 26 * k, W, 7 * k, '#ffe9ae'); box(c, 0, roof + 8 * k, W, 6 * k, '#fff3dc');
      box(c, 0, floor, W, H - floor, '#2b2f4c'); box(c, 0, floor, W, 5 * k, '#4a4f74');
      DOORS.forEach((d, i) => {
        const dx = xs[i]; if (dx < -500) return; const mine = i === at && gone, rattle = mine && !fits() && since < 1.1 ? Math.sin(since * 46) * 2.6 * k * (since > 0.1) : 0, o = i === MINE ? open : 0, l = dx - door.w / 2, y = floor - door.h;
        const lamp = mine && since > 0.5 ? (fits() ? '#5fe08d' : '#ff6a52') : '#fbe3a3'; if (mine && since > 0.5) { c.globalAlpha = 0.22; disc(c, dx, y - 12 * k, 28 * k, lamp); c.globalAlpha = 1; } disc(c, dx, y - 12 * k, 7 * k, lamp);
        box(c, l - 7 * k, y - 5 * k, door.w + 14 * k, door.h + 5 * k, '#7b5e42', 4); box(c, l, y, door.w, door.h, o ? '#fff0c4' : '#1a1c2e');
        if (o > 0.02) { poly(c, [[l, floor], [l + door.w, floor], [l + door.w + 70 * k * o, H], [l - 50 * k * o, H]], 'rgba(255,240,196,.25)'); // The live shop is in there.
          box(c, l + 12 * k, y + 52 * k, door.w - 24 * k, 64 * k, '#fff', 5 * k); for (let q = 0; q < 6; q++) box(c, l + 12 * k + (q * (door.w - 24 * k)) / 6, y + 52 * k, (door.w - 24 * k) / 6, 15 * k, q % 2 ? '#ffe3b8' : '#e9795a', [0, 0, 4 * k, 4 * k]); disc(c, dx, y + 90 * k, 12 * k, '#2f9e64'); line(c, [[dx - 5 * k, y + 90 * k], [dx - k, y + 94 * k], [dx + 6 * k, y + 86 * k]], '#fff', 2.8 * k); }
        const wide = lerp(door.w, door.w * 0.16, ease(o)); c.save(); c.translate(l + rattle, y); poly(c, [[0, 0], [wide, -o * 9 * k], [wide, door.h + o * 9 * k], [0, door.h]], ['#4f7f78', '#5676a8', '#3f8a66', '#a8763f', '#7d5f94', '#8c4a45'][i]); if (o < 0.5) { box(c, wide * 0.16, door.h * 0.1, wide * 0.68, door.h * 0.3, 'rgba(255,255,255,.13)', 4 * k); box(c, wide * 0.16, door.h * 0.62, wide * 0.68, door.h * 0.28, 'rgba(0,0,0,.12)', 4 * k); disc(c, wide - 13 * k, door.h * 0.52, 6 * k, '#f4d58a'); } c.restore();
      });
      // The robot, the key in its hand, and the block of wood on its chain.
      const s = (small ? 118 : 108) * k, y = floor + 26 * k, bx = Math.max(x - 34 * k, 112 * k), hand = gone && since < 1.4 ? [bx + 60 * k + Math.sin(since * 46) * 2, y - 70 * k] : [bx + 34 * k, y - 34 * k], sway = gone ? Math.sin(t * 3) * 0.05 : Math.sin(step) * 0.16;
      oval(c, bx, y + 2, 34 * k, 6 * k, 'rgba(0,0,0,.28)'); const load = [bx - 58 * k, y - 66 * k]; robot(c, 'github', bx, y, s, art, { step, arms: [load, hand], eyes: gone && since > 0.55 && since < 1.6 ? (fits() ? 'glad' : 'shut') : '' });
      const tone = dead ? '#8b8fa8' : '#f4c84f'; c.save(); c.translate(hand[0] + 6 * k, hand[1]); c.strokeStyle = tone; c.lineWidth = 4 * k; c.beginPath(); c.arc(0, 0, 7 * k, 0, TAU); c.stroke(); line(c, [[7 * k, 0], [27 * k, 0], [27 * k, 7 * k]], tone, 4 * k); line(c, [[20 * k, 0], [20 * k, 6 * k]], tone, 4 * k); c.restore();
      c.save(); c.translate(...load); c.rotate(sway); for (let q = 0; q < 3; q++) { c.strokeStyle = '#c9cdd9'; c.lineWidth = 2.4 * k; c.beginPath(); c.ellipse(0, (8 + q * 8) * k, 3.2 * k, 5 * k, 0, 0, TAU); c.stroke(); } const bw = 132 * k, bh = 66 * k; c.translate(0, 28 * k); box(c, -bw / 2, 0, bw, bh, dead ? '#8d857c' : '#d59a55', 9 * k); box(c, -bw / 2, bh - 9 * k, bw, 9 * k, 'rgba(80,40,10,.22)', [0, 0, 9 * k, 9 * k]); disc(c, 0, 7 * k, 3.4 * k, '#5c3b1c'); words(c, dead ? 'Revoked' : 'Deploy', 0, 25 * k, 17 * k, '#3a2208', { weight: 700 }); words(c, dead ? 'hap_v1_7Q2c…' : 'Production web', 0, 44 * k, 13.5 * k, '#3a2208'); c.restore();
    },
  };
  return run(scene);
}
