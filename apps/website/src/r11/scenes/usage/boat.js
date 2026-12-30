// One boat with twelve in it: a lead at the back with a megaphone, and eleven helpers at the oars. The lake is the account they all use, its water is
// what is left. It runs dry, and everybody sits in the mud with what they made. One press: all twelve lift the boat over their heads and walk it over
// the bank to the full lake next door. Or they wait, and a gull sits down on the lead until the water comes back.
import { STILL, clamp, ease, isDark, lerp, run, set } from '../scene.js';
import { box, disc, line, logos, oval, patience, poly, robot, sayHTML, speak } from '../providers/parts.js';
import { piece } from '../software-factory/parts.js';

const LAKES = ['Personal', 'Work'], CREW = 12;
const other = (i) => LAKES[1 - i];
const LINE = {
  row: (i) => `<b>Twelve agents, one account.</b> A lead and eleven helpers work on ${LAKES[i]}.`,
  dry: (i) => `<b>${LAKES[i]} is used up, and all twelve stand still.</b> They keep what they made.`,
  walk: (i) => `<b>One press, and all twelve go on with ${LAKES[i]}.</b>`,
  wait: (i, at) => `<b>They wait for the reset at ${at}.</b> They keep what they made.`,
  back: (i, at) => `<b>${at}. ${LAKES[i]} is free again, and they go on by themselves.</b>`,
};
const ALL = [0, 1].flatMap((i) => [LINE.row(i), LINE.dry(i), LINE.walk(i), LINE.wait(i, '14:00'), LINE.back(i, '14:00')]);
const hour = (m) => `${Math.floor(m / 60) % 24}:${String(Math.floor(m) % 60).padStart(2, '0')}`;
const GO = ['Let it run dry', 'Use Work for all twelve', 'Use Personal for all twelve'];
export const html = `<div class="us-w"><canvas aria-hidden="true"></canvas><p class="us-w__c" aria-hidden="true">11:20</p>${LAKES.map((n, i) => `<p class="us-w__n"><b>${n}</b><span><i>${i ? 78 : 46}%</i> left</span></p>`).join('')}
  ${sayHTML(ALL, 0, 'mp-say')}<div class="us-b__b"><button type="button" class="us-go ed-reserve"><span>${GO[0]}</span>${GO.map((g) => `<span class="ed-ghost" aria-hidden="true">${g}</span>`).join('')}</button><button type="button" class="us-no" disabled>Wait until 14:00</button></div></div>`;

/** Seconds: how long the crew sits in the mud before it goes on by itself, the walk to the other lake, and the wait. */
const SITS = 1.5, WALK = 2.5, WAIT = 2.6;
export function mount(host) {
  const el = host.querySelector('.us-w'), canvas = el.querySelector('canvas'), clock = el.querySelector('.us-w__c'), tags = [...el.querySelectorAll('.us-w__n')], text = el.querySelector('.mp-say span'), [go, wait] = el.querySelectorAll('button'), label = go.firstElementChild, quiet = patience(6);
  let W, H, k, small, wide, flat, bank, deep, faces, at = 'row', on = 0, since = 0, left = [46, 78], resets = [840, 990], cam = 0, beat = 0, bx = null, tilt = 0, by = null, backs = false, fills = [false, false], minutes = 680, said = '14:00', until = 840;
  const show = (s) => {
    at = s; since = 0; go.disabled = s === 'walk' || s === 'wait'; wait.disabled = s !== 'dry';
    set(label, s === 'dry' || s === 'wait' ? GO[1 + on] : s === 'walk' ? GO[2 - on] : GO[0]);
    set(wait, `Wait until ${hour(resets[on])}`); if (s === 'wait') { until = resets[on]; said = hour(until); }
    speak(text, s === 'row' ? (backs ? LINE.back(on, said) : LINE.row(on)) : LINE[s](on, said)); if (s !== 'row') backs = false;
  };
  const move = () => { on = 1 - on; if (left[on] < 40) left[on] = 100; show('walk'); if (STILL) { left[on] = 78; show('row'); bx = by = null; speak(text, LINE.walk(on)); } };
  go.onclick = () => { quiet.wait(text); if (at === 'dry') move(); else { left[on] = Math.min(left[on], STILL ? 0 : 5); if (STILL) { bx = by = null; show('dry'); } } scene.redraw(); };
  wait.onclick = () => { quiet.wait(text); show('wait'); if (STILL) { left[on] = 100; minutes = resets[on]; backs = true; bx = by = null; show('row'); } scene.redraw(); };

  // The lakes: a basin on each side of the bank. ground(x) is how high the earth is there.
  let basins;
  const ground = (x) => { for (const [a, b, slope] of basins) if (x > a && x < b) return bank + deep * ease(clamp(Math.min(x - a, b - x) / slope)); return bank; };
  const water = (i) => bank + 14 * k + (1 - left[i] / 100) * (deep - 14 * k);
  function gull(c, x, y, s) { c.save(); c.translate(x, y); c.scale(s, s); line(c, [[-3, 0], [-3, -9]], '#e8a13a', 2.4); line(c, [[4, 0], [4, -9]], '#e8a13a', 2.4); oval(c, 0, -18, 19, 11, '#fff'); poly(c, [[-6, -25], [-30, -14], [-8, -12]], '#9aa7b5'); disc(c, 14, -31, 8.5, '#fff'); poly(c, [[21, -33], [33, -29], [21, -27]], '#f0a53a'); disc(c, 16, -33, 1.7, '#1c1f26'); c.restore(); }
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = w < 820; k = small ? 0.62 : clamp(W / 1700, 0.76, 1.05); wide = small ? W * 2.05 : w < 1100 ? W * 1.45 : W; bank = H * (small ? 0.36 : 0.37); deep = H - bank - (small ? 84 : 92); const gap = small ? 34 : 56 * k, slope = small ? 52 : 92 * k; basins = [[-slope * 1.6, wide / 2 - gap, slope], [wide / 2 + gap, wide + slope * 1.6, slope]]; flat = (wide / 2 - gap - slope * 0.8) / 2; faces = await logos(50 * dpr); bx = by = null; },
    frame(c, t, dt) {
      const night = isDark(), calm = quiet.over(dt); since += dt;
      if (!STILL) {
        if (at === 'row') { beat += dt * 4.4; left[on] = Math.max(0, left[on] - dt * (left[on] > 50 ? 15 : 27)); minutes += dt * 32; if (left[on] <= 0) show('dry'); }
        else if (at === 'dry') { if (since > SITS && calm) move(); }
        else if (at === 'walk') { if (since > WALK) show('row'); }
        else if (at === 'wait') { minutes += (until - minutes) * (since > WAIT ? 1 : clamp(dt * 2.2)); if (since > WAIT && left[on] >= 100) { backs = true; show('row'); } }
        // A reset fills a lake again, whoever is on it; the next one comes five hours later.
        for (const i of [0, 1]) { if (minutes >= resets[i] - 0.01) { resets[i] += 300; fills[i] = true; } if (fills[i]) { left[i] = Math.min(100, left[i] + dt * 90); fills[i] = left[i] < 100; } }
      }
      const length = (small ? 314 : Math.min(wide * 0.345, 760 * k)), gapX = length / (CREW + 1.2), size = Math.min(gapX * 1.62, 88 * k), home = (on ? wide - flat : flat) + Math.sin(beat * 0.22 + 1) * (small ? 5 : 16) * k;
      // Where the boat is: on the water, in the mud, or over twelve heads.
      const u = at === 'walk' ? clamp(since / WALK) : 1, over = at === 'walk' ? Math.min(clamp(since / 0.4), clamp((WALK - since) / 0.35)) : 0, start = on ? flat : wide - flat;
      if (bx === null) bx = home; if (at === 'walk') { if (since < 0.05) scene.from = bx; bx = lerp(scene.from ?? start, home, ease((u - 0.1) / 0.82)); } else bx = lerp(bx, home, clamp(dt * 3));
      const hull = 22 * k, bottom = bank + deep - hull * 0.35, floats = Math.min(water(on) - hull * 0.3, bottom - hull * 0.35), seat = (i) => (i - (CREW - 1) / 2 - (i ? 0 : 0.35)) * gapX, floor = (x) => (at === 'walk' && (x > wide / 2) === (on === 1) ? Math.min(ground(x), water(on) + size * 0.62) : ground(x)), tall = size * 1.14;
      let slopeNow = 0, y = floats + (at === 'row' ? Math.sin(t * 2.2) * 1.6 * k : 0);
      if (at === 'walk') { const a = floor(bx + seat(0)), b = floor(bx + seat(CREW - 1)); slopeNow = clamp((b - a) / (seat(CREW - 1) - seat(0)), -0.1, 0.1); let top = Infinity; for (let i = 0; i < CREW; i++) top = Math.min(top, floor(bx + seat(i)) - tall - slopeNow * seat(i)); y = top; }
      else if (at !== 'row') slopeNow = 0.035;
      tilt = lerp(tilt, slopeNow, STILL ? 1 : clamp(dt * 9)); by = by === null || STILL ? y : lerp(by, y, clamp(dt * (at === 'walk' ? 13 : 8)));
      const goal = wide > W ? clamp(bx - W / 2, 0, wide - W) : 0; cam = STILL ? goal : lerp(cam, goal, clamp(dt * 5)); c.save(); c.translate(-cam, 0);

      // Far hills, reeds, the earth with its two lakes.
      for (const [n, hue] of (night ? ['#2a565a', '#24494b'] : ['#a6d2c8', '#8cc3b2']).entries()) { c.fillStyle = hue; c.beginPath(); c.moveTo(0, bank + 6); for (let x = 0; x <= wide + 16; x += 16) c.lineTo(x, bank - (66 - n * 32 + Math.sin(x / (170 + n * 60) + 1 + n * 2.4) * 20 + Math.sin(x / 61 + n) * 5) * k); c.lineTo(wide, bank + 6); c.fill(); }
      const wall = night ? '#5b4432' : '#c39a6b', earth = night ? '#3b2b22' : '#6f4f35', grass = night ? '#4f7d4a' : '#6aa85a', wetHue = night ? '#2b86a0' : '#3aa3bd', deepHue = night ? '#1f6d87' : '#2b8ba6';
      const land = new Path2D(); land.moveTo(0, ground(0)); for (let x = 0; x <= wide + 8; x += 8) land.lineTo(x, ground(x)); land.lineTo(wide + 8, H); land.lineTo(0, H); land.closePath();
      const open = new Path2D(); open.moveTo(0, 0); for (let x = 0; x <= wide + 8; x += 8) open.lineTo(x, ground(x)); open.lineTo(wide + 8, 0); open.closePath();
      for (const [i, [a, b]] of basins.entries()) { box(c, Math.max(0, a), bank, Math.min(wide, b) - Math.max(0, a), deep, wall); const top = water(i); if (left[i] > 0.3) { c.fillStyle = wetHue; c.beginPath(); c.moveTo(Math.max(0, a), H); for (let x = Math.max(0, a); x <= Math.min(wide + 20, b); x += 10) c.lineTo(x, top + Math.sin(x / (38 * k) + t * 2.4) * 2.4 * k); c.lineTo(Math.min(wide + 20, b), H); c.fill(); } }
      const aboard = 1 - over, legs = over > 0.02, along = (d) => by + tilt * d;
      // The crew. In the boat it sits behind the rim; on land everybody holds it up, and who is over a dip has no ground under the feet.
      const sitters = (front) => { for (let i = 0; i < CREW; i++) {
        const d = seat(i), x = bx + d, stroke = at === 'row' ? Math.sin(beat - i * 0.05) : 0, rim = along(d), lead = i === 0, s = size * (lead ? 1.14 : 1);
        if (!front && legs) continue; if (front && !legs) continue;
        const under = Math.min(floor(x) + 2, rim + tall + 7 * k), feet = lerp(rim + 5 * k, under, over), leg = size * 0.17 * over, run1 = Math.sin(t * 15 + i * 1.7), air = under < floor(x) - 6 * k;
        if (legs) for (const e of [-1, 1]) { const q = run1 * e; line(c, [[x + e * size * 0.09, feet - leg - 2], [x + e * size * 0.1 + q * size * 0.12, feet - Math.max(0, q) * size * (air ? 0.02 : 0.08)]], '#2c2f45', size * 0.1); }
        const hold = lerp(rim + 1, rim + hull * 0.55, over), arms = lead && !legs ? [[x - s * 0.34, rim - s * 0.1], [x + s * 0.4, rim - s * 0.62]] : [[x - s * (legs ? 0.24 : 0.16), hold], [x + s * (legs ? 0.24 : 0.3 + stroke * 0.12), hold]];
        robot(c, 'claude', x, feet - leg, s, faces, { arms, lean: legs ? 0 : stroke * (lead ? 0.04 : 0.17) });
        if (lead && !legs) { const mx = x + s * 0.42, my = rim - s * 0.64; poly(c, [[mx, my - 3 * k], [mx + 24 * k, my - 13 * k], [mx + 24 * k, my + 13 * k], [mx, my + 3 * k]], '#ffd873'); if (at === 'row') for (const q of [0, 1]) { c.strokeStyle = night ? 'rgba(255,230,160,.8)' : 'rgba(120,70,10,.55)'; c.lineWidth = 2.4 * k; c.globalAlpha = clamp(Math.sin(beat) * 1.6); c.beginPath(); c.arc(mx + 22 * k, my, (12 + q * 8) * k, -0.6, 0.6); c.stroke(); c.globalAlpha = 1; } }
      } };
      const shore = () => { c.fillStyle = earth; c.fill(land); c.save(); c.clip((() => { const p = new Path2D(); p.rect(0, 0, wide, bank + deep * 0.3); return p; })()); c.strokeStyle = grass; c.lineWidth = 9 * k; c.stroke(land); c.restore(); }; if (legs) shore();
      sitters(false);
      // The boat, with what they made in its bow and stern.
      c.save(); c.translate(bx, by); c.rotate(Math.atan(tilt)); const h = length / 2 + 8 * k; for (const [px, kind] of [[-h - 6 * k, 2], [h - 2 * k, 1]]) piece(c, kind, px, 3 * k, 30 * k, faces);
      c.fillStyle = '#d9432f'; c.beginPath(); c.moveTo(-h - 44 * k, -7 * k); c.quadraticCurveTo(-h, 0, -h + 30 * k, 0); c.lineTo(h - 30 * k, 0); c.quadraticCurveTo(h, 0, h + 44 * k, -7 * k); c.quadraticCurveTo(h + 16 * k, hull, h - 40 * k, hull); c.lineTo(-h + 40 * k, hull); c.quadraticCurveTo(-h - 16 * k, hull, -h - 44 * k, -7 * k); c.fill(); box(c, -h + 14 * k, 4 * k, 2 * h - 28 * k, 4 * k, '#fff3df', 2); c.restore();
      sitters(true);
      // Oars: they pull together, hang when nothing moves, and ride along on the boat.
      if (aboard > 0.5) for (let i = 1; i < CREW; i++) { const d = seat(i), x = bx + d + gapX * 0.28, rim = along(d) + 2 * k, a = at === 'row' ? Math.sin(beat - i * 0.05) * 0.62 : 0.5 + (i % 3) * 0.1, dip = at === 'row' ? Math.max(0, Math.cos(beat - i * 0.05)) * 5 * k : 0, ex = x + Math.sin(a) * 34 * k, ey = Math.min(rim + Math.cos(a) * 34 * k - dip, bank + deep + 2); line(c, [[x, rim], [ex, ey]], night ? '#f2d9ad' : '#fff3df', 3.4 * k); oval(c, ex, ey, 4.6 * k, 8 * k, '#ffd873'); }
      // Water in front of the hull, then the earth. A dry lake keeps a puddle, and a frog on the bank follows it all.
      for (const [i, [a, b]] of basins.entries()) if (left[i] > 0.3) { const top = water(i) + 7 * k; c.save(); c.clip(open); c.globalAlpha = 0.72; c.fillStyle = deepHue; c.beginPath(); c.moveTo(Math.max(0, a), H); for (let x = Math.max(0, a); x <= Math.min(wide + 20, b); x += 10) c.lineTo(x, top + Math.sin(x / (46 * k) - t * 2) * 2.6 * k); c.lineTo(Math.min(wide + 20, b), H); c.fill(); c.restore(); }
      if (!legs) shore();
      for (const [i, [a, b]] of basins.entries()) { const dry = clamp(1 - left[i] / 9); if (dry > 0) { c.globalAlpha = dry; oval(c, lerp(a, b, i ? 0.72 : 0.36), bank + deep + 1, 34 * k, 5 * k, wetHue); c.globalAlpha = 1; } }
      const fx = wide / 2, look = clamp((bx - fx) / (90 * k), -1, 1), duck = at === 'walk' ? 1 - clamp((Math.abs(bx - fx) - length * 0.5) / (30 * k)) : 0, fy = bank + 2 * k + duck * 22 * k, g = '#8ad060', lids = Math.sin(t * 1.3) > 0.985;
      c.save(); c.beginPath(); c.rect(fx - 40 * k, bank - 70 * k, 80 * k, 68 * k); c.clip(); oval(c, fx, fy - 11 * k, 20 * k, 14 * k, g); for (const e of [-1, 1]) { disc(c, fx + e * 10 * k, fy - 24 * k, 7 * k, g); if (!lids) { disc(c, fx + e * 10 * k, fy - 25 * k, 4.6 * k, '#fff'); disc(c, fx + (e * 10 + look * 2) * k, fy - 25 * k, 2.4 * k, '#14210f'); } } line(c, [[fx - 9 * k, fy - 11 * k], [fx, fy - 7.5 * k], [fx + 9 * k, fy - 11 * k]], '#38692a', 2.2 * k); c.restore();
      // Whoever waits long enough gets a visitor.
      if (at === 'wait' || (at === 'row' && backs && since < 0.9)) { const come = at === 'wait' ? ease((since - 0.5) / 0.9) : 1 - ease(since / 0.8), gx = bx + seat(0), gy = along(seat(0)) - size * 1.17; gull(c, lerp(gx - 220 * k, gx, come), lerp(gy - 130 * k, gy, come) - Math.sin(come * Math.PI) * 16 * k, 0.86 * k); }
      c.restore();
      tags.forEach((n, i) => { n.style.left = `${((i ? wide - flat : flat) - cam).toFixed(1)}px`; set(n.children[1].firstChild, `${Math.round(left[i])}%`); n.toggleAttribute('data-low', left[i] < 1); n.toggleAttribute('data-on', i === on && left[i] >= 1); });
      set(clock, hour(Math.floor(minutes / 5) * 5));
    },
  };
  if (STILL) left[0] = 0; show(STILL ? 'dry' : 'row');
  return run(scene);
}
