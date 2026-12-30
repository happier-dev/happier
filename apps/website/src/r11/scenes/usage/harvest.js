// The harvest before the rain. Each field is an account, what stands on it is what is left, and the rain is the reset: what still stands then is lost,
// and afterwards the field is full again. An agent on a combine harvester cuts the field first that the rule names. The same day's work every time;
// only what lies flat in the rain differs. At 15% it moves on, and that rest belongs to the hare.
import { STILL, clamp, ease, hash, isDark, lerp, rgb, run, set } from '../scene.js';
import { box, disc, keysHTML, line, logos, oval, patience, poly, robot, sayHTML, speak } from '../providers/parts.js';

const ENOUGH = 15, WORK = 55, RAIN = 2.6, DRIVE = 0.5, POUR = 1.4, GROW = 1.5, LEN = 7.6, BEGIN = 0.4;
export const FIELDS = [{ name: 'Personal', left: 60 }, { name: 'Work', left: 80 }];
export const RULES = ['Soonest first', 'Most left'];
/** Which account comes next: one with more than 15% left goes before one without; then the rule; then the one with more left. `due` is the one that resets tomorrow. */
export const next = (left, rule, due) => [0, 1].sort((a, b) => (left[b] > ENOUGH) - (left[a] > ENOUGH) || (rule === 0 && left[a] > ENOUGH ? (b === due) - (a === due) : 0) || left[b] - left[a])[0];
/** One day's work until the rain: [field, percent] in the order it is done, and what is lost at the reset. */
export function day(rule, due) {
  const left = FIELDS.map((f) => f.left), first = next(left, rule, due), one = Math.min(WORK, left[first] - ENOUGH), legs = [[first, one]];
  left[first] -= one; if (one < WORK) { const second = next(left, rule, due); left[second] -= WORK - one; legs.push([second, WORK - one]); }
  return { legs, left, lost: left[due] };
}
const other = (i) => FIELDS[1 - i].name;
const BEFORE = (rule, due) => (rule === 0 ? `<b>${FIELDS[due].name} goes first: it resets tomorrow.</b> ${other(due)} can wait, it has six days.` : due === 1 ? '<b>Work goes first: it has the most left.</b> This time it is also the one that resets tomorrow.' : '<b>Work goes first: it has the most left.</b> But Personal resets tomorrow.');
const AFTER = (rule, due) => { const { lost } = day(rule, due); return `<b>The same work is done, and ${lost < 30 ? 'only ' : ''}${lost}% was lost.</b> ${FIELDS[due].name} starts again at 100%.`; };
const ALL = [0, 1].flatMap((r) => [0, 1].flatMap((d) => [BEFORE(r, d), AFTER(r, d)])), SWAP = (due) => `Rain on ${FIELDS[1 - due].name} first`;

export const html = `<div class="us-x"><canvas aria-hidden="true"></canvas><p class="us-x__d" aria-hidden="true"><b>Today</b></p><p class="us-x__l" aria-hidden="true"><b>15%</b> lost</p>
  ${FIELDS.map((f, i) => `<p class="us-x__n" style="--at:${i ? 75 : 25}%"><b>${f.name}</b><span><i>${f.left}%</i> left</span><small>${i ? 'resets in 6 days' : 'resets tomorrow'}</small></p>`).join('')}
  <div class="us-x__k">${keysHTML('Which account goes next', RULES, 0, 'us-keys')}<div class="us-keys"><button type="button" class="us-x__s">${SWAP(0)}</button></div></div>${sayHTML(ALL, 0, 'mp-say')}</div>`;

const mix = (a, b, v) => { const [x, y] = [rgb(a), rgb(b)]; return `rgb(${x.map((n, i) => Math.round(lerp(n, y[i], v))).join()})`; };
export function mount(host) {
  const el = host.querySelector('.us-x'), canvas = el.querySelector('canvas'), when = el.querySelector('.us-x__d b'), lostTag = el.querySelector('.us-x__l'), tags = [...el.querySelectorAll('.us-x__n')], rules = [...el.querySelectorAll('.us-keys')[0].children], swap = el.querySelector('.us-x__s'), text = el.querySelector('.mp-say span'), quiet = patience(7.4);
  let W, H, k, small, soil, half, faces, rule = 0, due = 0, plan = day(0, 0), t = BEGIN, from = FIELDS.map((f) => f.left), mx = null, face = -1, reel = 0;
  const start = (r, d, at = 0) => { from = levels(t); rule = r; due = d; plan = day(r, d); t = at; rules.forEach((b, i) => b.setAttribute('aria-pressed', String(i === r))); set(swap, SWAP(d)); };
  const settle = () => { quiet.wait(text); if (STILL) { t = RAIN + 0.6; speak(text, AFTER(rule, due)); } scene.redraw(); };
  rules.forEach((b, i) => { b.onclick = () => { start(i, due); settle(); }; });
  swap.onclick = () => { start(rule, 1 - due); settle(); };

  /** What stands on both fields at second `at`, and where the harvester is at work. */
  function levels(at) {
    if (at < BEGIN) { const v = ease(at / BEGIN); return FIELDS.map((f, i) => lerp(from[i], f.left, v)); }
    const left = FIELDS.map((f) => f.left), two = plan.legs.length > 1, rate = WORK / (RAIN - 0.15 - BEGIN - (two ? DRIVE : 0)); let time = at - BEGIN;
    for (const [i, amount] of plan.legs) { const cut = clamp(time * rate, 0, amount); left[i] -= cut; time -= amount / rate + DRIVE; }
    if (at > RAIN + POUR) left[due] = 100 * ease((at - RAIN - POUR) / GROW);
    const now = plan.legs.at(-1)[0]; if (now !== due && at > RAIN) left[now] = Math.max(ENOUGH, left[now] - (at - RAIN) * 2.2);
    return left;
  }
  const busy = (at) => { const [one, two] = plan.legs, rate = WORK / (RAIN - 0.15 - BEGIN - (two ? DRIVE : 0)); return two && at - BEGIN > one[1] / rate ? two[0] : one[0]; };

  /** A combine harvester that faces left (-1) or right (1), its wheels on y, the cutter at x. */
  function harvester(c, x, y, s, dir) {
    c.save(); c.translate(x, y); c.scale(-dir * s, s); const red = '#d9432f', dark = '#a92e20';
    box(c, 118, -92, 34, 12, dark, 4); line(c, [[138, -88], [160, -74]], '#55585f', 7);
    robot(c, 'codex', 58, -66, 74, faces, { arms: [[30, -92], [40, -84]] });
    c.fillStyle = 'rgba(210,236,250,.18)'; c.beginPath(); c.roundRect(26, -148, 64, 86, [12, 8, 0, 0]); c.fill(); c.strokeStyle = dark; c.lineWidth = 5; c.stroke(); box(c, 20, -153, 78, 9, red, 5);
    box(c, 30, -72, 126, 46, red, [6, 14, 10, 10]); box(c, 88, -96, 62, 28, red, [8, 10, 0, 0]); box(c, 30, -46, 126, 6, '#ffd873'); box(c, 104, -88, 32, 12, dark, 3);
    poly(c, [[36, -44], [36, -24], [0, -8], [-4, -20]], dark); box(c, -12, -14, 30, 12, '#55585f', 3);
    c.save(); c.translate(-6, -32); c.rotate(-reel); for (let i = 0; i < 6; i++) { c.rotate(Math.PI / 3); line(c, [[0, 0], [0, -23]], '#ffd873', 3.4); line(c, [[-7, -23], [7, -23]], '#ffd873', 4.4); } disc(c, 0, 0, 4, dark); c.restore();
    for (const [wx, r] of [[56, 27], [132, 18]]) { disc(c, wx, -r, r, '#23252b'); disc(c, wx, -r, r * 0.52, '#ffd873'); c.save(); c.translate(wx, -r); c.rotate(-reel * 0.6); box(c, -2, -r * 0.42, 4, r * 0.84, '#b98227', 2); c.restore(); }
    c.restore();
  }
  /** The hare that lives in the last 15% of a field; in the rain it holds a leaf over its head. */
  function hare(c, i, x, wet, tick, night) { const up = wet, y = soil - lerp(small ? 74 : 70, 22, up) * k, tw = Math.sin(tick * 3 + i * 2) > 0.86 ? 0.22 : 0, fur = night ? '#a88462' : '#a67c55'; for (const e of [-1, 1]) { c.save(); c.translate(x + e * 6 * k, y - 8 * k); c.rotate(e * (0.16 + (e > 0 ? tw : 0))); oval(c, 0, -16 * k, 5 * k, 17 * k, fur); oval(c, 0, -15 * k, 2.3 * k, 12 * k, '#e9b9a4'); c.restore(); } oval(c, x, y, 14 * k, 13 * k, fur); for (const e of [-1, 1]) disc(c, x + e * 5.4 * k, y - 2 * k, 2 * k, '#1c1410'); oval(c, x, y + 4 * k, 2.6 * k, 1.8 * k, '#e08f86'); if (up > 0.3) { oval(c, x, y + 22 * k, 17 * k, 16 * k, fur); line(c, [[x + 15 * k, y + 16 * k], [x + 17 * k, y - 40 * k]], '#4d7d36', 3 * k); c.fillStyle = '#6fae4e'; c.beginPath(); c.moveTo(x - 34 * k, y - 32 * k); c.quadraticCurveTo(x, y - 66 * k, x + 40 * k, y - 34 * k); c.quadraticCurveTo(x, y - 44 * k, x - 34 * k, y - 32 * k); c.fill(); }
  }
  function cloud(c, x, y, s, tall, hue) { c.fillStyle = hue; c.beginPath(); for (const [dx, dy, a, b] of [[-1, 0.06, 0.42, 0.24], [-0.55, -0.12, 0.44, 0.36], [0, -0.2, 0.5, 0.44], [0.5, -0.1, 0.46, 0.36], [0.98, 0.06, 0.4, 0.24], [0, 0.12, 1.2, 0.24]]) { c.moveTo(x + (dx + a) * s, y + dy * tall); c.ellipse(x + dx * s, y + dy * tall, a * s, b * tall, 0, 0, Math.PI * 2); } c.fill(); }
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = w < 820; k = small ? 0.58 : clamp(W / 1700, 0.8, 0.96); soil = H - (small ? 92 : 98); half = W / 2 - (small ? 8 : 34) * k; faces = await logos(50 * dpr); if (STILL) t = RAIN + 0.6; mx = null; },
    frame(c, clock, dt) {
      const night = isDark(), calm = quiet.over(dt);
      if (!STILL) { t += dt; if (t > LEN) { const again = calm ? 1 - rule : rule; start(again, due); } }
      const left = levels(t), rain = clamp((t - RAIN) / 0.35) * (1 - clamp((t - RAIN - POUR) / 0.4)), wet = clamp((t - RAIN) / 0.45), grown = clamp((t - RAIN - POUR) / GROW), after = t > RAIN;
      const edge = (i, l) => (i ? W - half * (l / 100) : half * (l / 100)), at = busy(t), goal = edge(at, left[at]); if (mx === null || STILL) { mx = goal; face = at ? 1 : -1; }
      const far = goal - mx, step = Math.min(Math.abs(far), W * 1.5 * dt); mx += Math.sign(far) * step; const drives = Math.abs(far) > 30 * k, dir = drives ? Math.sign(far) : at ? 1 : -1; face = STILL ? dir : lerp(face, dir, clamp(dt * 16)); if (!STILL) reel += dt * (drives ? 15 : 10);

      // The sky, the hills, the lane between the fields.
      const s = due ? -1 : 1, sun = night ? '#ffd98a' : '#fff6d6', hill = night ? ['#23485a', '#2a5550'] : ['#b5d6cf', '#97c3a1']; disc(c, W * (due ? 0.24 : 0.76), soil - 214 * k, 40 * k, sun);
      for (const [n, hue] of hill.entries()) { c.fillStyle = hue; c.beginPath(); c.moveTo(0, soil); for (let x = 0; x <= W + 16; x += 16) c.lineTo(x, soil - (112 - n * 40 + Math.sin(x / (190 + n * 70) + n * 2) * 22 + Math.sin(x / 83 + n) * 7) * k); c.lineTo(W, soil); c.fill(); }
      const gold = night ? '#d59b35' : '#eab045', back = night ? '#b07d27' : '#d59a31', stub = night ? '#8d6a35' : '#d9b774'; box(c, 0, soil - 5 * k, W, H - soil + 5 * k, night ? '#46301f' : '#6d4a2c'); for (const i of [0, 1]) box(c, i ? W - half : 0, soil - 9 * k, half, 12 * k, stub);
      c.strokeStyle = back; c.lineWidth = 2 * k; c.beginPath(); for (const i of [0, 1]) for (let x = 6 * k; x < half; x += 11 * k) { const px = i ? W - x : x; if (x > half * (left[i] / 100)) { c.moveTo(px, soil - 6 * k); c.lineTo(px + 1.5 * k, soil - 17 * k); } } c.stroke();
      // Bales: work that is done.
      for (const i of [0, 1]) for (let b = 1; b < 7; b++) { const l = b * 14 + 9, was = i === due && grown > 0; if (l > left[i] + 9 && !was) { const x = edge(i, l), age = clamp((l - left[i] - 9) / 5); disc(c, x, soil - 17 * k * age, 17 * k * age, night ? '#c99a4b' : '#f0c878'); c.strokeStyle = night ? '#8d6a35' : '#c9953f'; c.lineWidth = 2 * k; for (const r of [6, 11]) { c.beginPath(); c.arc(x, soil - 17 * k * age, r * k * age, 0.4, 5.2); c.stroke(); } } }
      // What still stands. In the rain it lies down, afterwards it comes up green and turns gold.
      for (const row of [1, 0]) for (const i of [0, 1]) {
        const mine = i === due, lie = mine && !grown ? wet : 0, g = mine && grown ? ease(grown) : 1, tall = (small ? 86 : 84) * k * lerp(0.12, 1, g), reach = mine && grown ? half : half * (left[i] / 100), stems = new Path2D(), ears = new Path2D();
        for (let n = 0, x = (row ? 3 : 7) * k; x < reach; x += 7.6 * k, n++) { const px = i ? W - x : x, sway = Math.sin(clock * 2.1 + px / (70 * k)) * 0.09 + (hash(n, i + row * 3) - 0.5) * 0.16, a = lerp(sway, (i ? -1 : 1) * (1.36 + hash(n, 7) * 0.12), lie), h = tall * (0.88 + hash(n, 4) * 0.22 + row * 0.12), y0 = soil - (row ? 9 : 4) * k, x1 = px + Math.sin(a) * h, y1 = y0 - Math.cos(a) * h; stems.moveTo(px, y0); stems.quadraticCurveTo(px + Math.sin(a) * h * 0.4, y0 - Math.cos(a) * h * 0.6, x1, y1); ears.moveTo(px + Math.sin(a) * h * 0.76, y0 - Math.cos(a) * h * 0.76); ears.lineTo(x1, y1); }
        let hue = row ? back : gold; if (lie) hue = mix(hue, night ? '#5a4a3a' : '#8a7355', lie * 0.85); if (mine && grown) hue = mix('#6fae4e', hue, clamp((grown - 0.45) / 0.55));
        c.fillStyle = hue; c.globalAlpha = 0.62; c.beginPath(); c.moveTo(i ? W : 0, soil - 3 * k); const crop = tall * lerp(0.66, 0.16, lie); for (let x = 0; x <= reach + 8 * k; x += 8 * k) { const q = Math.min(x, reach); c.lineTo(i ? W - q : q, soil - 6 * k - crop * (1 + Math.sin(q / (24 * k) + clock * 2) * 0.05)); } c.lineTo(i ? W - reach : reach, soil - 3 * k); c.fill(); c.globalAlpha = 1;
        c.lineCap = 'round'; c.strokeStyle = hue; c.lineWidth = 2.4 * k; c.stroke(stems); c.lineWidth = 7 * k; c.stroke(ears); if (row) hare(c, i, edge(i, 7.5), mine ? wet * (1 - grown) : 0, clock, night);
      }
      oval(c, mx - face * 88 * k, soil + 1, 100 * k, 6 * k, 'rgba(30,16,6,.3)'); if (!STILL && !after) for (let i = 0; i < 7; i++) { const q = (clock * 1.8 + i / 7) % 1; disc(c, mx - face * (176 + q * 60) * k, soil - (86 - q * 74) * k + Math.sin(i * 3) * 6 * k, (2 + hash(i, 1) * 3) * k, gold); } harvester(c, mx, soil + 3 * k, k * (small ? 1 : 1.2), Math.abs(face) < 0.1 ? 0.1 : face);
      // Rain clouds: one comes tomorrow, and far away, small, the one that comes in six days.
      const grey = night ? '#5b6b80' : '#5a6678', come = ease(clamp(t / RAIN) * 0.5 + 0.5) * 2 - 1, gone = clamp((t - RAIN - POUR) / 0.7), cx = due ? W + W * 0.24 - W * 0.5 * come : -W * 0.24 + W * 0.5 * come, size = Math.min(half * 0.44, 400 * k), high = Math.min(size * 0.62, (soil - (small ? 164 : 190) * k) / 1.1), cy = high * 0.74 + (small ? 30 : 0);
      cloud(c, W * (due ? 0.06 : 0.94), soil - 150 * k, 34 * k, 21 * k, night ? '#7f93a8' : '#8d9cad');
      if (rain) { c.strokeStyle = night ? 'rgba(190,222,248,.7)' : 'rgba(74,112,156,.75)'; c.lineWidth = 2.4 * k; c.globalAlpha = rain; c.beginPath(); for (let i = 0; i < (small ? 60 : 130); i++) { const q = (clock * (1.7 + hash(i, 2) * 0.5) + hash(i, 1)) % 1, x = (due ? W - half : 0) + hash(i, 5) * half + 14 * k, y = lerp(cy + 20 * k, soil - 6 * k, q); c.moveTo(x, y); c.lineTo(x - 5 * k, y + 20 * k); } c.stroke(); c.globalAlpha = 1; }
      if (gone < 1) { c.globalAlpha = 1 - gone; cloud(c, cx + s * gone * 40 * k, cy, size, high, grey); c.globalAlpha = 1; }

      left.forEach((l, i) => { const mine = i === due, [, n, m] = tags[i].children, lost = mine && after && !grown; set(n.firstChild, `${Math.round(mine && grown ? 100 : l)}%`); set(m, mine ? (after ? (grown ? 'resets in 7 days' : 'resets now') : 'resets tomorrow') : after ? 'resets in 5 days' : 'resets in 6 days'); tags[i].toggleAttribute('data-low', lost); tags[i].toggleAttribute('data-on', i === at && !lost); });
      set(when, after ? (small ? 'Tomorrow' : 'Tomorrow, 09:00') : 'Today'); lostTag.style.left = `${(due ? 1 - half / 2 / W : half / 2 / W) * 100}%`; lostTag.style.top = `${cy}px`; const seen = clamp((t - RAIN) / 0.2) * (1 - clamp((t - RAIN - POUR) / 0.3)); lostTag.style.opacity = STILL ? 1 : seen; set(lostTag.firstChild, `${plan.lost}%`);
      speak(text, after ? AFTER(rule, due) : BEFORE(rule, due));
    },
  };
  return run(scene);
}
