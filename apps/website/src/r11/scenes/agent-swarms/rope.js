// A rope team in fresh snow, from one side of the screen to the other. Whoever goes first breaks the trail; the others are on the rope and walk in its
// steps. The first one can change while everybody walks on: another agent, another chat, or a person, who is asked first. The one who led until then
// stays where it is (its chat stays, HandOverPage.tsx), and nobody unties. Far away on the slopes are the other teams.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, bitmap, clamp, ease, hash, isDark, lerp, press, run } from '../scene.js';
import { CREW, FACE, box, line, oval, robot } from './robots.js';

const KEYS = ['Another agent', 'Another chat', 'A person'], FIRST = '<b>Claude goes first and breaks the trail.</b> All the others walk in its steps.';
const SAYS = ['<b>Codex leads now.</b> Everybody else stays on the rope.', '<b>A chat that knows the way.</b> It goes on from there, with everybody.', '<b>Maya has said yes.</b> Until she did, the one before her led on.'];
const ASKED = '<b>Maya is asked first.</b> Until she says yes, nothing changes.';
const WHO = [{ id: 'codex', hat: '#d8483b' }, { id: 'claude', hat: '#3f8f6c', map: true }, { id: 'maya' }], START = { id: 'claude', hat: '#ffd257' };

export const html = `<div class="sw-ro"><canvas aria-hidden="true"></canvas><p class="sw-ro__q" data-q="ask" aria-hidden="true">Will you lead?</p><p class="sw-ro__q" data-q="yes" aria-hidden="true">Yes!</p><p class="sw-ro__q" data-q="odd" aria-hidden="true">Is that a yeti?</p>
  <div class="sw-ro__f"><div class="sw-k" role="group" aria-label="Who leads from here on">${KEYS.map((k) => `<button type="button" aria-pressed="false">${k}</button>`).join('')}</div><p class="sw-say ed-reserve"><span aria-live="polite">${FIRST}</span>${reserveHTML([FIRST, ASKED, ...SAYS])}</p></div></div>`;

const SWAP = 1.1, ASK = 1.5;
export function mount(host) {
  const el = host.querySelector('.sw-ro'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], say = el.querySelector('.sw-say > span'), [ask, yes, odd] = el.querySelectorAll('.sw-ro__q');
  let W, H, u, gap, faces = {}, lead = START, next = null, gone = [], t0 = 0, now = 0, far = 0, mine = false, turn = -1, wait = 0;
  const tell = (text) => { if (say.said !== text) { say.said = text; say.innerHTML = text; } };
  const asks = () => (next?.id === 'maya' && !STILL ? ASK : 0);
  function change(i) { if (next) finish(); next = WHO[i]; t0 = now; turn = i; press(keys, i); tell(next.id === 'maya' && !STILL ? ASKED : SAYS[i]); wait = 0; if (STILL) { finish(); scene.redraw(); } }
  function finish() { gone.push({ ...lead, at: far, side: 1 }); if (gone.length > 3) gone.shift(); lead = next; next = null; }
  keys.forEach((k, i) => { k.onclick = () => { mine = true; change(i); }; });

  const woolly = (colour) => (c) => { c.fillStyle = colour; c.beginPath(); c.moveTo(-34, -112); c.quadraticCurveTo(-30, -146, 0, -146); c.quadraticCurveTo(30, -146, 34, -112); c.fill(); box(c, -38, -117, 76, 12, '#fffaf0', 6); oval(c, 0, -148, 9, 9, '#fffaf0'); };
  const pack = (c, x, y, s, colour) => box(c, x - 38 * s, y - 66 * s, 24 * s, 40 * s, colour, 8 * s);
  function maya(c, x, y, s, step) { c.save(); c.translate(x, y); c.scale(s, s); line(c, 15, '#2c3242', [-8, -62], [-8 + step * 14, -6]); line(c, 15, '#2c3242', [9, -62], [9 - step * 14, -6]); box(c, -25, -124, 50, 68, '#e8a13a', 17); line(c, 12, '#e8a13a', [-20, -112], [-32, -76]); line(c, 12, '#e8a13a', [20, -112], [38, -98]); oval(c, 38, -98, 7, 7, '#e0a87e'); line(c, 4, '#8a5a3a', [38, -122], [46, 0]); box(c, -23, -170, 46, 48, '#3b2a20', 20); oval(c, 0, -149, 20, 22, '#e0a87e'); oval(c, 6, -151, 2.6, 2.6, '#221d1b'); oval(c, 16, -151, 2.6, 2.6, '#221d1b'); c.strokeStyle = '#221d1b'; c.lineWidth = 2; c.beginPath(); c.arc(9, -143, 5, 0.3, 2.6); c.stroke(); c.fillStyle = '#d8483b'; c.beginPath(); c.moveTo(-24, -158); c.quadraticCurveTo(-20, -190, 1, -189); c.quadraticCurveTo(22, -190, 24, -158); c.fill(); box(c, -27, -163, 54, 10, '#fffaf0', 5); c.restore(); }
  const slope = (x) => H * 0.86 - (x - W / 2) * 0.075 + Math.sin((x + far) / (210 * u)) * 5 * u;
  function person(c, who, x, y, step, still = false) { if (who.id === 'maya') return maya(c, x, y, 0.84 * u, still ? 0 : step); pack(c, x, y, u, who.hat); robot(c, who.id, faces[who.id], x, y, u, { step: still ? 0 : step, arms: still ? [[-33, -36], [36, -92 + Math.sin(now * 8) * 7]] : [[-30, -34 + step * 5], [38, -50]], hat: woolly(who.hat) }); if (!still) { line(c, 4 * u, '#8a5a3a', [x + 38 * u, y - 74 * u], [x + 46 * u, y]); if (who.map) { c.save(); c.translate(x - 32 * u, y - 44 * u); c.rotate(-0.2); box(c, -15 * u, -12 * u, 30 * u, 23 * u, '#fff6df', 2); line(c, 2 * u, '#d8483b', [-9 * u, 4 * u], [-2 * u, -3 * u], [6 * u, 2 * u], [10 * u, -6 * u]); c.restore(); } } }
  const put = (node, x, y, on) => { node.style.opacity = on ? 1 : 0; const half = node.offsetWidth / 2 + 8; node.style.transform = `translate(${clamp(x, half, W - half).toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%) scale(${on ? 1 : 0.9})`; };
  const scene = { el, canvas, still: 0.4, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; u = phone ? 0.74 : clamp(W / 1230, 0.94, 1.3); gap = 122 * u; await Promise.all([...new Set(CREW)].map(async (id) => { faces[id] = await bitmap(id, Math.round(48 * u * dpr), FACE[id]); })); },
    frame(c, t, dt) {
      const v = 74 * u; if (!STILL) { now += dt; far += v * dt; wait += dt; }
      const dark = isDark(), S = dark ? { sky: ['#1a2350', '#6a4f8c', '#e88f86'], far: '#4b4f8f', mid: '#6d77b4', snow: '#c4cdee', shade: '#a3aedb', track: '#8f9cce' } : { sky: ['#8fc4ee', '#cfe7f6', '#ffe9cf'], far: '#a9bfe0', mid: '#cfdcf0', snow: '#ffffff', shade: '#e2ebf6', track: '#c9d8ea' };
      const g = c.createLinearGradient(0, 0, 0, H * 0.8); S.sky.forEach((k, i) => g.addColorStop(i / 2, k)); c.fillStyle = g; c.fillRect(0, 0, W, H);
      const ridge = (colour, base, high, long, seed, pace) => { c.fillStyle = colour; c.beginPath(); c.moveTo(0, H); const from = Math.floor((far * pace) / long) - 1; for (let i = from; (i - 1) * long - far * pace < W + long; i++) { const x = i * long - far * pace; c.lineTo(x, base - high * (0.35 + hash(i, seed) * 0.65)); c.lineTo(x + long * 0.55, base - high * 0.12 * hash(i, seed + 1)); } c.lineTo(W + long, H); c.fill(); };
      ridge(S.far, H * 0.58, H * 0.42, 260 * u, 3, 0.04); ridge(S.mid, H * 0.66, H * 0.24, 190 * u, 9, 0.09);
      // The other teams: a dotted line each, their first one with a flag.
      c.fillStyle = S.snow; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 20; x += 20) c.lineTo(x, H * 0.64 + Math.sin(x / (170 * u) + 1) * 13 * u - (x / W - 0.5) * 26 * u); c.lineTo(W, H); c.fill(); const teams = W < 820 ? 3 : 6;
      for (let k = 0; k < teams; k++) { const n = 26 + ((k * 7) % 14), x0 = ((k + 0.75) / teams) * W + ((far * 0.05) % 40), y0 = H * (0.675 + (k % 2) * 0.03); for (let i = 0; i < n; i++) { const x = x0 - i * 6.4 * u, y = y0 + i * 0.5 * u + (STILL ? 0 : Math.abs(Math.sin(now * 5 + i)) * 1.2); if (x < -4) break; box(c, x - 1.7 * u, y - 6 * u, 3.4 * u, 6.4 * u, i % 3 ? (dark ? '#4a4f86' : '#6d7ea8') : '#d8694b', 1.6 * u); } line(c, 1.3 * u, '#7a5236', [x0, y0], [x0, y0 - 17 * u]); c.fillStyle = '#ffd257'; c.beginPath(); c.moveTo(x0, y0 - 17 * u); c.lineTo(x0 + 9 * u, y0 - 13.5 * u); c.lineTo(x0, y0 - 10 * u); c.fill(); }
      c.fillStyle = S.shade; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 16; x += 16) c.lineTo(x, slope(x) - 16 * u); c.lineTo(W, H); c.fill(); c.fillStyle = S.snow; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 16; x += 16) c.lineTo(x, slope(x) - 4 * u); c.lineTo(W, H); c.fill();
      const front = W < 820 ? W * 0.72 : Math.min(W * 0.76, W / 2 + 470 * u), s = next ? now - t0 - asks() : -1, k = next ? ease(s / SWAP) : 0;
      // Footprints as far as somebody has walked.
      const pace = 24 * u; for (let i = 0; i * pace < front + pace; i++) { const x = front - i * pace - (far % pace); if (x < -10) break; oval(c, x, slope(x) + (Math.floor(i + far / pace) % 2 ? 5 : 1) * u, 6.5 * u, 2.3 * u, S.track); }
      const step = (i) => (STILL ? 0.6 : Math.sin(now * 6.2 - i * 1.1)), at = (x) => [x, slope(x)];
      for (const o of gone) { const x = front - (far - o.at) - 6 * u; if (x > -80) person(c, o, x, slope(x) + 26 * u, 0, true); } if (STILL && gone.length) { const o = gone.at(-1); person(c, o, Math.min(front + gap * 0.95, W - 46 * u), slope(front) + 26 * u, 0, true); }
      const waist = (x, y, h = 42) => [x, y - h * u], pos = [], n = Math.ceil(front / gap) + 1; const oldX = front - (next && s > SWAP * 0.35 ? v * (s - SWAP * 0.35) : 0), oldY = slope(oldX) + ease(s / (SWAP * 0.5)) * 26 * u, newX = next ? (asks() && s < 0 ? front + 150 * u : lerp(asks() ? front + 150 * u : W + 90 * u, front, ease(s / SWAP))) : front;
      const hook = next ? [lerp(oldX, newX, ease((s - SWAP * 0.35) / (SWAP * 0.4))), lerp(oldY, slope(newX), ease((s - SWAP * 0.35) / (SWAP * 0.4)))] : at(front); pos.push(waist(...hook)); for (let i = 1; i < n; i++) pos.push(waist(...at(front - i * gap)));
      c.strokeStyle = '#e8682f'; c.lineWidth = 4 * u; c.lineCap = 'round'; c.beginPath(); for (let i = 0; i + 1 < pos.length; i++) { const [ax, ay] = pos[i], [bx, by] = pos[i + 1]; c.moveTo(ax, ay); c.quadraticCurveTo((ax + bx) / 2, (ay + by) / 2 + 24 * u, bx, by); } c.stroke();
      for (let i = n - 1; i > 0; i--) { const [x, y] = at(front - i * gap), id = CREW[i % CREW.length], w = step(i); pack(c, x, y - Math.abs(w) * 3, 0.9 * u, ['#3f7fae', '#8d6bd1', '#3f8f6c', '#c05f8a'][i % 4]); robot(c, id, faces[id], x, y - Math.abs(w) * 3 * u, 0.9 * u, { step: w, lean: 0.05, arms: [[-30, -34 - w * 6], [33, -40 + w * 6]], hat: i % 3 === 1 ? woolly(['#ff9b6a', '#6f92f5', '#d8483b'][i % 3]) : undefined }); }
      if (next) person(c, lead, oldX, oldY, step(0), s > SWAP * 0.35); if (next) person(c, next, newX, slope(newX), s < 0 ? 0 : step(0), false); else person(c, lead, front, slope(front) - Math.abs(step(0)) * 3 * u, step(0));
      // Fresh snow flies before whoever goes first.
      if (!STILL) for (let i = 0; i < 7; i++) { const p = (now * 1.6 + i / 7) % 1; oval(c, front + (18 + p * 34) * u, slope(front) - Math.sin(p * Math.PI) * (12 + hash(i) * 14) * u, 4 * u * (1 - p * 0.5), 4 * u * (1 - p * 0.5), S.snow); }
      const asking = next && asks() > 0 && now - t0 < ASK; put(ask, oldX, slope(front) - 164 * u, asking && now - t0 < 0.95); put(yes, newX, slope(newX) - 178 * u, asking && now - t0 >= 0.95); const third = W < 820 ? 1 : 3, ox = front - third * gap; put(odd, ox, slope(ox) - 150 * u, !asking && (STILL || now % 9 < 5));
      if (next && s > SWAP) { const i = turn; finish(); gone.at(-1).at = far - v * (SWAP * 0.65); tell(SAYS[i]); } if (!STILL && !mine && !next && wait > (turn < 0 ? 0.6 : 3.4)) change((turn + 1) % 3);
    } };
  return run(scene);
}
