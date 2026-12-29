// A village street on a winter night, as wide as the screen. At four o'clock a measuring stick in the snow is read, by a few lines of
// code. Too little snow, and the agents who drive the ploughs sleep on. Enough, and the lights go on, the ploughs come out, clear the
// street from one edge to the other and go back to bed. Press the button and it snows.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, bitmap, clamp, ease, hash, lerp, run } from '../scene.js';

const MARK = 8, WAIT = 0.9, FALL = 1.1, UP = 0.7, DRIVE = 3.4, BED = 1.2; // the red mark in cm, then seconds: until it is read, for the snow, to get up, for the street, back to bed
const DRIVERS = [['codex', '#ffc34d'], ['claude', '#ef7d4f'], ['antigravity', '#7fc8a9']];
const NIGHTS = [2, 14, 1, 0, 11, 3];
const SAYS = {
  quiet: (cm) => `<b>${cm} cm of snow. Nothing to do.</b> 0 agent turns.`,
  snow: () => '<b>It’s snowing.</b> The stick is read at four.',
  up: (cm) => `<b>${cm} cm of snow. That’s work.</b> Three agents get up.`,
  bed: () => '<b>The street is clear.</b> Everybody back to bed.',
};

export const html = `<div class="plw"><canvas aria-hidden="true"></canvas><code class="plw__c" aria-label="The step’s code: read the stick, and say whether to plough"><i>const</i> cm = <i>await</i> readStick()\n<i>return</i> { plough: cm &gt;= ${MARK} }</code>
  <p class="plw__s ed-reserve"><span aria-live="polite">${SAYS.quiet(2)}</span>${reserveHTML([SAYS.up(14), SAYS.snow(), SAYS.bed()])}</p>
  <button type="button" class="plw__b">Let it snow</button></div>`;

export function mount(host) {
  const el = host.querySelector('.plw'), canvas = el.querySelector('canvas'), line = el.querySelector('.plw__s > span'), code = el.querySelector('.plw__c'), key = el.querySelector('.plw__b');
  let W = 0, H = 0, ground = 0, phone = false, still, marks = [], houses = [], n = 0, cm = NIGHTS[0], since = 0.5, said = '', asked = false;
  const say = (k) => { if (said === k + cm) return; said = k + cm; line.innerHTML = SAYS[k](cm); };
  const box = (c, x, y, w, h, fill, r = 0) => { c.fillStyle = fill; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); };
  const night = (depth) => { n += 1; cm = depth ?? NIGHTS[n % NIGHTS.length]; since = 0; };
  key.onclick = () => { asked = true; night(14); if (STILL) scene.redraw(); };

  /** One house, asleep: its colour, its roof with snow on it, two dark windows, and a door, or the garage of a plough. */
  function house(c, { x, w, tall, hue, who }) {
    const y = ground - tall, m = marks[who], s = w * 0.17;
    box(c, x + w * 0.68, y - tall * 0.52, w * 0.12, tall * 0.4, '#2a2238'); box(c, x + w * 0.66, y - tall * 0.55, w * 0.16, 6, '#e9eefb', 3);
    box(c, x, y, w, tall, hue);
    c.fillStyle = '#e9eefb'; c.beginPath(); c.moveTo(x - 13, y + 5); c.quadraticCurveTo(x + w * 0.24, y - tall * 0.3, x + w / 2, y - tall * 0.52); c.quadraticCurveTo(x + w * 0.76, y - tall * 0.3, x + w + 13, y + 5); c.quadraticCurveTo(x + w / 2, y - 7, x - 13, y + 5); c.fill();
    for (const k of [0.16, 0.6]) {
      const wx = x + w * k, wy = y + tall * 0.24, ww = w * 0.24, wh = tall * 0.27; box(c, wx - 3, wy - 3, ww + 6, wh + 6, 'rgba(0,0,0,.22)', 4);
      box(c, wx, wy, ww, wh, '#211b30', 2); c.fillStyle = 'rgba(0,0,0,.25)'; c.fillRect(wx + ww / 2 - 1, wy, 2, wh);
    }
    if (who === undefined) { box(c, x + w * 0.4, ground - tall * 0.36, w * 0.2, tall * 0.36, 'rgba(0,0,0,.3)', 3); return; }
    box(c, x + w * 0.26, ground - tall * 0.4, w * 0.48, tall * 0.4, 'rgba(0,0,0,.3)', 5); c.globalAlpha = 0.85; c.drawImage(m.light, x + w / 2 - s * 0.62, ground - tall * 0.33, s * 1.24, s * 1.24); c.globalAlpha = 1;
  }
  /** A driver's house: the light in its windows and who stands there, or three z over the roof. */
  function driver(c, { x, w, tall, who }, lit, t) {
    const m = marks[who], y = ground - tall, s = w * 0.17; if (lit > 0.02) for (const k of [0.16, 0.6]) { const ww = w * 0.24, wh = tall * 0.27; box(c, x + w * k, y + tall * 0.24, ww, wh, `rgba(255,205,110,${(0.2 + lit * 0.8).toFixed(2)})`, 2); c.fillStyle = 'rgba(0,0,0,.25)'; c.fillRect(x + w * k + ww / 2 - 1, y + tall * 0.24, 2, wh); }
    const wx = x + w * 0.28, wy = y + tall * 0.24 + tall * 0.135; if (m && lit > 0.3) { c.globalAlpha = clamp((lit - 0.3) * 2); c.drawImage(m.dark, wx - s / 2, wy - s / 2, s, s); c.globalAlpha = 1; }
    if (lit < 0.1) { c.fillStyle = '#cdd6f5'; for (let i = 0; i < 3; i++) { const k = (t * 0.32 + i / 3) % 1; c.globalAlpha = Math.sin(k * Math.PI) * 0.9; c.font = `500 ${11 + k * 10}px Inter, sans-serif`; c.fillText('z', x + w * 0.52 + Math.sin(k * 5) * 5 + k * 16, y + tall * 0.2 - k * tall * 0.9); } c.globalAlpha = 1; }
  }
  function plough(c, x, y, i, t) {
    const s = phone ? 0.66 : 1, [, hue] = DRIVERS[i], m = marks[i]; c.save(); c.translate(x, y + Math.sin(t * 17 + i) * 0.7); c.scale(s, s);
    const g = c.createRadialGradient(86, -30, 4, 150, -16, 150); g.addColorStop(0, 'rgba(255,238,180,.5)'); g.addColorStop(1, 'rgba(255,238,180,0)'); c.fillStyle = g; c.beginPath(); c.moveTo(70, -34); c.lineTo(290, -64); c.lineTo(290, 10); c.lineTo(70, -20); c.fill();
    box(c, -62, -46, 74, 34, hue, 5); box(c, 4, -76, 62, 64, hue, 9); box(c, 15, -68, 43, 29, '#dcefff', 5); if (m) c.drawImage(m.dark, 25, -65, 23, 23);
    box(c, -62, -22, 128, 5, 'rgba(0,0,0,.18)'); const on = Math.sin(t * 9 + i * 2) > 0; box(c, 28, -86, 14, 11, on ? '#ffe37a' : '#c9772e', 4); if (on) { const b = c.createRadialGradient(35, -80, 2, 35, -80, 54); b.addColorStop(0, 'rgba(255,190,70,.55)'); b.addColorStop(1, 'rgba(255,190,70,0)'); c.fillStyle = b; c.fillRect(-25, -140, 120, 120); }
    c.fillStyle = '#17131f'; for (const wx of [-40, -8, 44]) { c.beginPath(); c.arc(wx, -10, 13, 0, TAU); c.fill(); } c.fillStyle = '#8b8798'; for (const wx of [-40, -8, 44]) { c.beginPath(); c.arc(wx, -10, 5, 0, TAU); c.fill(); }
    c.fillStyle = '#e8504a'; c.beginPath(); c.moveTo(72, -44); c.quadraticCurveTo(88, -18, 100, 3); c.lineTo(82, 3); c.quadraticCurveTo(72, -18, 66, -40); c.fill(); box(c, 60, -22, 14, 6, '#17131f');
    c.fillStyle = '#fff'; for (let k = 0; k < 9; k++) { const a = (t * 2.4 + hash(k, i)) % 1; c.globalAlpha = 1 - a; c.beginPath(); c.arc(100 + a * 62 + hash(k, 3) * 12, -4 - Math.sin(a * Math.PI) * (26 + hash(k, 9) * 34), 4.5 - a * 2.5, 0, TAU); c.fill(); } c.globalAlpha = 1;
    c.restore();
  }

  const scene = {
    el, canvas, still: 0, threshold: 0.2,
    async layout(w, h, ph, dpr) {
      W = w; H = h; phone = ph; ground = h - (phone ? 96 : 104);
      marks = await Promise.all(DRIVERS.map(async ([id]) => ({ light: await bitmap(id, 96, '#f4efe6'), dark: await bitmap(id, 96, '#33230f') })));
      const each = phone ? 118 : 178, count = Math.ceil(W / each) + 1, HUES = ['#5b4a78', '#6d4d6b', '#4c5583', '#745a5e', '#4d6076'], home = phone ? [0, 2, 3] : [Math.floor(count * 0.17), Math.floor(count * 0.36), Math.floor(count * 0.79)];
      houses = Array.from({ length: count }, (_, i) => ({ x: i * each - each * 0.34 + hash(i, 2) * 16, w: each * (0.68 + hash(i, 4) * 0.14), tall: (phone ? 82 : 118) + hash(i, 7) * (phone ? 24 : 40), hue: HUES[i % 5], who: home.indexOf(i) < 0 ? undefined : home.indexOf(i) }));
      // What never moves is painted once: stars, the moon, the wood behind the village, the houses.
      still = document.createElement('canvas'); still.width = W * dpr; still.height = H * dpr; const c = still.getContext('2d'); c.scale(dpr, dpr);
      for (let i = 0; i < W / 26; i++) { c.fillStyle = `rgba(255,255,255,${(0.2 + 0.5 * hash(i, 7)).toFixed(2)})`; c.beginPath(); c.arc(hash(i, 1) * W, hash(i, 2) * ground * 0.62, 0.6 + hash(i, 3), 0, TAU); c.fill(); }
      c.fillStyle = '#fdf3d3'; c.beginPath(); c.arc(W * 0.86, phone ? 40 : 58, phone ? 17 : 26, 0, TAU); c.fill();
      c.fillStyle = '#3b3158'; for (let i = 0; i < W / 34; i++) { const x = i * 34 + hash(i, 5) * 22, high = (phone ? 120 : 170) + hash(i, 6) * 80; c.beginPath(); c.moveTo(x, ground - high); c.lineTo(x + 25, ground); c.lineTo(x - 25, ground); c.fill(); }
      houses.forEach((one) => house(c, one));
      code.style.left = `${phone ? W / 2 : W * 0.5 + 34}px`;
    },
    frame(c, t, dt) {
      since += dt; const work = cm >= MARK, fall = work ? FALL : 0, read = WAIT + fall, up = read + UP, done = up + DRIVE, total = work ? done + BED : read + 1.7;
      if (STILL && asked) since = up + DRIVE * 0.45;
      const at = since; if (!STILL && at > total) { asked = false; night(); return; }
      const lit = work ? (at < done ? ease((at - read) / 0.5) : 1 - ease((at - done) / 0.8)) : 0, drive = work ? (at - up) / DRIVE : -1;
      if (!work) say('quiet'); else if (at < read) say('snow'); else if (at < done) say('up'); else say('bed');
      c.drawImage(still, 0, 0, W, H); for (const one of houses) if (one.who !== undefined) driver(c, one, clamp(lit * 1.6 - one.who * 0.3), t);
      // The street, and the snow on it: as deep as the stick says, gone behind the ploughs.
      const scale = phone ? 3 : 3.7, grown = work ? lerp(1.4, cm, ease((at - 0.35) / (FALL + 0.3))) : cm, deep = grown * scale, front = drive > 0 ? lerp(-180, W + 420, drive) : -999, base = ground + 34;
      box(c, 0, ground - 4, W, H, '#dfe6f7'); box(c, 0, base - 4, W, 56, '#4b4660');
      c.fillStyle = 'rgba(255,255,255,.4)'; for (let x = 0; x < W; x += 74) c.fillRect(x, base + 26, 34, 3);
      const from = drive > 0 ? clamp(front + 60, 0, W) : 0; if (from < W && deep > 0.5) { c.fillStyle = '#f6f9ff'; c.beginPath(); c.moveTo(from, base + 52); for (let x = from; x <= W + 16; x += 16) c.lineTo(x, base + 30 - deep + Math.sin(x * 0.02) * 2.5); c.lineTo(W, base + 52); c.fill(); }
      box(c, 0, base + 50, W, H, '#dfe6f7');
      if (drive > 0 && drive < 1) DRIVERS.forEach((_, i) => plough(c, front - i * (phone ? 105 : 190), base + 34 + (i % 2) * 8, i, t));
      // The stick, in front of everything. Its lamp blinks when it is read.
      const sx = W / 2, sy = base + 62, tall = phone ? 96 : 122, glow = at > read - 0.25 && at < read + 0.7;
      box(c, sx - 8, sy - tall, 16, tall, '#fffdf6', 3); for (let k = 1; k * 2 * scale < tall - 14; k++) { c.fillStyle = '#5d5670'; c.fillRect(sx - 8, sy - 30 - k * 2 * scale + 2 * scale, k % 2 ? 6 : 10, 1.6); }
      // The red mark: buried when there is enough snow.
      box(c, sx - 15, sy - 32 - MARK * scale, 30, 5, '#e8504a', 2);
      { const top = sy - 32 - (drive > 0.4 ? 0 : deep); c.fillStyle = '#f6f9ff'; c.beginPath(); c.moveTo(sx - 96, H + 6); c.quadraticCurveTo(sx - 34, top + 2, sx, top); c.quadraticCurveTo(sx + 34, top + 2, sx + 96, H + 6); c.fill(); }
      if (glow) { const g = c.createRadialGradient(sx, sy - tall - 6, 2, sx, sy - tall - 6, 56); g.addColorStop(0, 'rgba(150,255,190,.7)'); g.addColorStop(1, 'rgba(150,255,190,0)'); c.fillStyle = g; c.fillRect(sx - 60, sy - tall - 66, 120, 120); } c.fillStyle = glow ? '#b8ffcf' : '#6b6480'; c.beginPath(); c.arc(sx, sy - tall - 6, 7, 0, TAU); c.fill();
      code.toggleAttribute('data-on', glow);
      // It snows before a night with work.
      const snow = work ? ease(at / 0.4) * (1 - ease((at - read - 0.6) / 1.2)) : 0.12; c.fillStyle = 'rgba(255,255,255,.9)'; c.beginPath(); for (let i = 0; i < W / 5; i++) { if (hash(i, 8) > snow) continue; const v = 60 + hash(i, 4) * 90, y = (hash(i, 9) * H + t * v) % (base + 20), x = (hash(i, 1) * W + Math.sin(t * 0.9 + i) * 16 + W) % W; const size = 1.2 + hash(i, 6) * 2; c.moveTo(x + size, y); c.arc(x, y, size, 0, TAU); } c.fill();
    },
  };
  run(scene);
}
