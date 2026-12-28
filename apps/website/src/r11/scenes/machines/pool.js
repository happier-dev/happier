// A Machine Pool taken at its word, seen from above: every computer is a lane as wide as the screen, every session a swimmer. A new one
// jumps in where there is room, and when your own computers are full another lane opens.
import { STILL, TAU, bitmap, clamp, ease, hash, lerp, press, run, set } from '../scene.js';

const LANE = 86, ROOM = 4, EVERY = 2.5, AGENTS = ['claude', 'codex', 'antigravity'];
/** Your own computers come first; the others are started from the preset when they are needed. */
const LANES = [{ name: 'build-01', sub: 'Your machine' }, { name: 'vps-1', sub: 'Your machine' }, { name: 'cloud-7f2', sub: 'Started by this pool', preset: 1 }, { name: 'cloud-9c1', sub: 'Started by this pool', preset: 2 }];
const START = [3, 1, 0, 0], WAYS = ['Least busy', 'Fill one first'];
const sub = (l, open) => (!l.preset || open ? l.sub : 'Standard preset · Happier Cloud, up to 3');
const name = (l, open) => (open || !l.preset ? l.name : 'Not started');

export const html = `<div class="po"><div class="po__v"><canvas aria-hidden="true"></canvas><ul class="po__l">${LANES.map((l, i) => `<li style="--i:${i}"${l.preset ? ' data-shut' : ''}><b><i>${name(l, !l.preset)}</i><em>${l.preset ? '' : `${START[i]} of ${ROOM} sessions`}</em></b><span>${sub(l, false)}</span></li>`).join('')}</ul></div>
  <div class="po__c"><div role="group" aria-label="How the pool chooses">${WAYS.map((w, i) => `<button type="button" aria-pressed="${!i}">${w}</button>`).join('')}</div><button type="button" class="po__go">Send one more session</button></div>
  <p class="po__w" role="status">The next session goes to vps-1: it has the most room.</p></div>`;

/** Light on the floor of a pool: the seams between cells, made once as a tile that repeats. */
function ripples(size, ink) {
  const tile = document.createElement('canvas'); tile.width = tile.height = size; const c = tile.getContext('2d'), out = c.createImageData(size, size), points = Array.from({ length: 26 }, (_, i) => [hash(i, 1) * size, hash(i, 2) * size]);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { let a = 1e9, b = 1e9; for (const [px, py] of points) { let dx = Math.abs(px - x), dy = Math.abs(py - y); if (dx > size / 2) dx = size - dx; if (dy > size / 2) dy = size - dy; const d = Math.sqrt(dx * dx + dy * dy); if (d < a) { b = a; a = d; } else if (d < b) b = d; } const n = (y * size + x) * 4; out.data[n] = out.data[n + 1] = out.data[n + 2] = ink; out.data[n + 3] = Math.max(0, 1 - (b - a) / 9) ** 2 * 120; }
  c.putImageData(out, 0, 0); return tile;
}

export function mount(host) {
  const el = host.querySelector('.po'), canvas = el.querySelector('canvas'), rows = [...el.querySelectorAll('.po__l li')], ways = [...el.querySelectorAll('.po__c [role="group"] button')], more = el.querySelector('.po__go'), say = el.querySelector('.po__w');
  let W, small, left, icons, light, swimmers = [], open = LANES.map((l) => (l.preset ? 0 : 1)), quiet = [0, 0, 0, 0], way = 0, n = 0, due = 3.2, now = 0;
  const inLane = (i) => swimmers.filter((s) => s.lane === i && !s.out).length;
  const add = (lane, t, born) => { swimmers.push({ lane, id: n, agent: n % 3, born, until: t + 17 + hash(n, 6) * 12, at: 0.08 + hash(n, 1) * 0.84, speed: 0.045 + hash(n, 2) * 0.03, turn: hash(n, 3) < 0.5 ? 1 : -1, out: 0 }); n += 1; };
  START.forEach((count, i) => { for (let k = 0; k < count; k++) add(i, 4, -9); });
  function choose() {
    const mine = LANES.map((l, i) => i).filter((i) => !LANES[i].preset && inLane(i) < ROOM), free = mine.length ? mine : LANES.map((l, i) => i).filter((i) => LANES[i].preset && open[i] && inLane(i) < ROOM);
    if (free.length) { const i = way ? free[0] : free.reduce((a, b) => (inLane(b) < inLane(a) ? b : a)), left = ROOM - inLane(i); return [i, way ? `${LANES[i].name} still has room for ${left}, so it is filled first.` : `To ${LANES[i].name}: the least busy, with ${inLane(i)} of ${ROOM} sessions.`]; }
    const next = LANES.findIndex((l, i) => l.preset && !open[i]); return next < 0 ? null : [next, `Your own machines are full. The pool starts ${LANES[next].name} from the preset.`];
  }
  function arrive(t) { const to = choose(); if (!to) { set(say, 'Every lane is full. The next session waits until one is done.'); return; } if (!open[to[0]]) open[to[0]] = t || 0.01; add(to[0], t, t + (LANES[to[0]].preset && t - open[to[0]] < 0.1 ? 0.9 : 0)); set(say, to[1]); label(); }
  function label() { rows.forEach((row, i) => { const l = LANES[i], on = !!open[i]; row.toggleAttribute('data-shut', !on); const [title, count] = row.querySelector('b').children; set(title, name(l, on)); set(count, on ? `${inLane(i)} of ${ROOM} sessions` : ''); set(row.lastElementChild, sub(l, on)); }); }
  const scene = {
    el, canvas, still: 5,
    async layout(w, h, phone, dpr) { W = w; small = phone; left = small ? 104 : (W - Math.min(1200, W - 2 * Math.max(20, W * 0.05))) / 2 + 220; icons = await Promise.all(AGENTS.map((id) => bitmap(id, 22 * dpr, '#ffffff'))); light = c2d(canvas).createPattern(ripples(220, 255), 'repeat'); },
    frame(c, t) {
      now = t; if (!STILL && t > due) { due = t + EVERY; if (swimmers.filter((s) => !s.out).length < 13) arrive(t); }
      // Water: two layers of light that drift past each other.
      for (const [dx, dy, s, a] of [[t * 9, t * 5, 1.5, 0.5], [-t * 7, t * 4, 1.05, 0.34]]) { light.setTransform(new DOMMatrix().translate(dx, dy).scale(s)); c.globalAlpha = a; c.fillStyle = light; c.fillRect(0, 0, W, LANE * 4); } c.globalAlpha = 1;
      LANES.forEach((l, i) => {
        const y = i * LANE, up = open[i] ? (STILL || !l.preset ? 1 : ease((t - open[i]) / 0.9)) : 0; c.fillStyle = '#0b5a70'; c.globalAlpha = 0.34 * up; c.fillRect(left, y + LANE / 2 - 3, W - left, 6); c.globalAlpha = 1;
        // A lane that is not needed is under its cover, which rolls away to the right.
        if (up < 1) { const x = lerp(0, W + 60, up); c.fillStyle = 'rgba(6,64,80,.64)'; c.fillRect(x, y + 7, W, LANE - 14); c.fillStyle = 'rgba(255,255,255,.12)'; for (let k = 0; k < W / 52 + 1; k++) c.fillRect(x + k * 52, y + 7, 2, LANE - 14); if (up > 0.01) { c.fillStyle = '#0d4b5c'; c.beginPath(); c.roundRect(x - 14, y + 3, 26, LANE - 6, 13); c.fill(); } }
        if (l.preset && open[i] && !STILL) { if (inLane(i)) quiet[i] = t; else if (t - quiet[i] > 6 && t - open[i] > 6) { open[i] = 0; label(); } }
      });
      for (let i = 0; i <= 4; i++) for (let x = (i % 2) * 11; x < W; x += 22) { c.fillStyle = Math.floor(x / 22) % 6 < 3 ? '#ffffff' : '#ef6b57'; c.beginPath(); c.roundRect(x + 2, i * LANE - 3.5 + Math.sin(t * 1.6 + x * 0.02 + i) * 1.4, 18, 7, 3.5); c.fill(); }
      let changed = false;
      for (const s of swimmers) {
        if (!s.out && t > s.until && !STILL) { s.out = t; changed = true; }
        const age = STILL ? 9 : t - s.born, a = clamp(age / 0.35) * (s.out ? 1 - clamp((t - s.out) / 0.7) : 1); if (age < 0) continue;
        const mate = swimmers.filter((o) => o.lane === s.lane && o.id < s.id && !o.out).length, room = W - left - (small ? 64 : 90), p = s.at + (STILL ? 0.3 : t) * s.speed * s.turn, tri = Math.abs(((p % 2) + 2) % 2 - 1), x = left + 40 + tri * room, ahead = Math.floor(((p % 2) + 2) % 2) ? s.turn : -s.turn, y = s.lane * LANE + LANE / 2 + (mate % 2 ? 19 : -19), r = 15 * (1 + 0.55 * (1 - ease(age / 0.5)));
        // The wake, the head with its cap, and an arm that comes over.
        c.globalAlpha = a; c.strokeStyle = 'rgba(255,255,255,.72)'; c.lineWidth = 2; c.lineCap = 'round'; for (const side of [-1, 1]) { c.beginPath(); c.moveTo(x - ahead * 12, y + side * 9); c.quadraticCurveTo(x - ahead * 34, y + side * 13, x - ahead * (58 + Math.sin(t * 5 + s.id) * 6), y + side * 17); c.stroke(); }
        for (let k = 0; k < 4; k++) { const u = (t * 1.1 + k / 4 + s.id * 0.3) % 1; c.globalAlpha = a * (1 - u) * 0.8; c.fillStyle = '#fff'; c.beginPath(); c.arc(x - ahead * (20 + u * 44), y + Math.sin(k * 4 + s.id) * 6, 2.6 * (1 - u) + 0.6, 0, TAU); c.fill(); }
        const stroke = t * 4.4 + s.id; c.globalAlpha = a; c.strokeStyle = '#f7d9b8'; c.lineWidth = 6; for (const side of [-1, 1]) { const k = Math.sin(stroke + (side > 0 ? Math.PI : 0)); c.beginPath(); c.moveTo(x, y + side * 11); c.lineTo(x + ahead * k * 17, y + side * 21); c.stroke(); }
        c.fillStyle = ['#c65c34', '#10201f', '#2f5bd8'][s.agent]; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); c.drawImage(icons[s.agent], x - 9.5, y - 9.5, 19, 19);
        for (const from of [age, s.out ? t - s.out : 9]) if (from < 1.1) for (let k = 0; k < 2; k++) { const u = clamp((from - k * 0.18) / 0.9); if (u <= 0) continue; c.globalAlpha = (1 - u) * 0.85; c.strokeStyle = '#fff'; c.lineWidth = 2.4; c.beginPath(); c.arc(x, y, 14 + u * 44, 0, TAU); c.stroke(); }
      }
      c.globalAlpha = 1; if (changed) { swimmers = swimmers.filter((s) => !s.out || t - s.out < 1.2); label(); }
    },
  };
  ways.forEach((b, i) => { b.onclick = () => { way = i; press(ways, i); const next = choose(); set(say, next ? next[1].replace('To ', 'Next to ') : ''); due = now + 1.2; }; });
  more.onclick = () => { arrive(now); due = now + EVERY * 2; if (STILL) scene.redraw(); };
  return run(scene);
}
const c2d = (canvas) => canvas.getContext('2d');
