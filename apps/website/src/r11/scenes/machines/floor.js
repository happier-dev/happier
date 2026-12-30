// Every computer you use on one dark floor, as wide as the screen. One session moves between them: where it works the light is on, and
// what it left goes to sleep. Press a computer to send it there; your phone in front stays connected all the time.
import { mark } from '../markup.js';
import { STILL, TAU, bitmap, clamp, ease, ink, isDark, lerp, press, run, set } from '../scene.js';
import { AX, AY, pen, placeOf } from './iso.js';

/** u, v: the place on a wide screen, in px from the middle and from the top; pu, pv: on a phone, u as a share of the width. */
const PLACES = [
  { kind: 'laptop', name: 'maya-mbp', what: 'Your laptop', at: 'on your laptop', u: -430, v: 240, pu: -0.25, pv: 128 },
  { kind: 'rack', name: 'shop-box', what: 'A rented server', at: 'on your rented server', u: -88, v: 204, pu: 0.25, pv: 160 },
  { kind: 'box', name: 'Sandbox', what: 'Room for a few agents', at: 'in a cloud sandbox', u: 246, v: 254, pu: -0.25, pv: 280 },
  { kind: 'cloud', name: 'Cloud computer', what: 'Started from your phone', at: 'on a cloud computer', u: 566, v: 190, pu: 0.25, pv: 310 },
  { kind: 'home', name: 'home-server', what: 'Under the stairs', at: 'on your home server', u: -722, v: 160, pu: 0.02, pv: 430 },
];
const CROWD = [['desktop', -900, 260], ['rack', -1010, 130], ['box', -560, 96], ['old', -250, 96], ['laptop', 118, 92], ['cloud', 330, 96], ['desktop', 400, 372], ['rack', 800, 104], ['box', 760, 300], ['laptop', 930, 232], ['old', -640, 366], ['box', -300, 366], ['home', 1060, 356], ['desktop', 1080, 130], ['cloud', -1130, 330], ['home', -400, 66], ['desktop', 640, 60]];
/** Other agents at work in the crowd: which computer, and who. */
const OTHERS = { 1: 'codex', 8: 'antigravity', 6: 'codex', 10: 'claude', 13: 'antigravity' };
const PHONE = { u: 40, v: 342, pu: -0.36, pv: 446 }, HOP = 1.5, STAY = 3.6, SETTLED = 1, TASK = 'Add gift cards to the shop', H = 540;
const LOOK = {
  dark: { body: ['#5d564c', '#3f3a33', '#2c2823'], sky: ['#6377a8', '#42517a', '#2f3a59'], rim: '#6d665b', keys: '#24211d', screen: '#14120f', off: '#1b1916', slot: '#1d1a17', text: 'rgba(255,255,255,.34)', live: '#4f9e70', glass: 'rgba(255,226,170,.05)', glass2: 'rgba(255,226,170,.09)', edge: 'rgba(255,232,196,.42)', shadow: 'rgba(0,0,0,.7)', hues: { claude: '#e58a63', codex: '#f2efe9', antigravity: '#7c9cff' } },
  light: { body: ['#eef0f5', '#d6dae3', '#bec3cf'], sky: ['#f2f6ff', '#d5e0f8', '#bccdf0'], rim: '#aab0bc', keys: '#d0d3db', screen: '#23252b', off: '#9aa0ad', slot: '#b4b9c4', text: 'rgba(255,255,255,.5)', live: '#2f8a57', glass: 'rgba(60,80,140,.05)', glass2: 'rgba(60,80,140,.1)', edge: 'rgba(40,50,80,.38)', shadow: 'rgba(40,50,80,.2)', hues: { claude: '#d9683c', codex: '#111111', antigravity: '#2f5bd8' } },
};

export const html = `<div class="mf"><canvas aria-hidden="true"></canvas>
  <div class="mf__k" role="group" aria-label="Send the session to another computer">${PLACES.map((p, i) => `<button type="button" aria-pressed="${i === SETTLED}" style="--u:${p.u};--v:${p.v};--pu:${p.pu};--pv:${p.pv}"><b>${p.name}</b><span>${p.what}</span></button>`).join('')}</div>
  <p class="mf__t card" style="--u:${PLACES[SETTLED].u};--v:${PLACES[SETTLED].v};--pu:${PLACES[SETTLED].pu};--pv:${PLACES[SETTLED].pv}">${mark('claude')}<b>${TASK}</b><span aria-live="polite">Running ${PLACES[SETTLED].at}</span></p></div>`;

export function mount(host) {
  const el = host.querySelector('.mf'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('.mf__k button')], tag = el.querySelector('.mf__t'), say = tag.querySelector('span');
  let W, k, wide, small, P, at, order, crowd, others, icons, floor, busy, painted = -1, here = STILL ? SETTLED : 0, from = here, left = -9, now = 0, held = false, said = -1;
  const spot = (p) => (small ? [W / 2 + p.pu * W, p.pv] : [W / 2 + p.u * wide, p.v]);
  const TALL = { laptop: 62, rack: 138, box: 66, cloud: 104, home: 66 };
  /** The way a session takes: along the lines of the floor, with one corner. */
  const way = (a, b, v) => { const p = placeOf(a[0], a[1]), q = placeOf(b[0], b[1]), dx = Math.abs(q[0] - p[0]), dy = Math.abs(q[1] - p[1]), d = v * (dx + dy), x = lerp(p[0], q[0], clamp(d / (dx || 1))), y = lerp(p[1], q[1], clamp((d - dx) / (dy || 1))); return [(x - y) * AX, (x + y) * AY]; };
  const draw = (c, kind, [x, y], size, ...args) => { c.save(); c.translate(x, y); const tools = pen(c, size, P); tools.DRAW[kind](...args); if (kind === 'box') { if (typeof args[3] === 'object' && args[3]) c.drawImage(args[3], -13 * size, -40 * size, 26 * size, 26 * size); tools.DRAW.boxFront(); } c.restore(); };
  const send = (i) => { if (i === here) return; from = here; here = i; left = now; };
  const scene = {
    el, canvas, still: 9, threshold: 0.2,
    async layout(w, h, phone, dpr) {
      W = w; small = phone; k = clamp(W / 1760, 0.7, 1); wide = clamp(W / 1640, 0.47, 1); el.style.setProperty('--s', wide); el.style.setProperty('--k', k); P = LOOK[isDark() ? 'dark' : 'light']; at = PLACES.map(spot); order = PLACES.map((p, i) => ({ kind: p.kind, at: at[i], i })).sort((a, b) => a.at[1] - b.at[1]);
      icons = Object.fromEntries(await Promise.all(Object.entries(P.hues).map(async ([id, hue]) => [id, await bitmap(id, 26 * dpr * 2, hue)])));
      crowd = small ? [] : CROWD.map(([kind, u, v]) => ({ kind, at: [W / 2 + u * wide, v] })); others = small ? {} : OTHERS;
      // The floor and everybody who sleeps on it are painted once.
      floor = document.createElement('canvas'); floor.width = canvas.width; floor.height = canvas.height; const f = floor.getContext('2d'); f.setTransform(dpr, 0, 0, dpr, 0, 0); f.lineWidth = 1; f.strokeStyle = ink(isDark() ? 0.055 : 0.07); f.beginPath();
      const step = 72 * AX * 2 * k, slope = AY / AX, span = H / slope; for (let x = -span; x < W + span; x += step) { f.moveTo(x, 0); f.lineTo(x + span, H); f.moveTo(x, 0); f.lineTo(x - span, H); } f.stroke();
      busy = document.createElement('canvas'); busy.width = canvas.width; busy.height = canvas.height; painted = -1;
      crowd.map((m, i) => ({ ...m, i })).filter((m) => !others[m.i]).sort((a, b) => a.at[1] - b.at[1]).forEach((m) => { f.globalAlpha = 0.5; draw(f, m.kind, m.at, 0.8 * k, m.i * 3, 0, P.live, 0.02); }); f.globalAlpha = 1;
    },
    frame(c, t) {
      now = t; if (held && t > left + HOP + STAY * 3) held = false;
      if (!held && !STILL && t > left + HOP + STAY) send((here + 1) % PLACES.length);
      const v = STILL ? 1 : clamp((t - left) / HOP), moving = v < 1, size = small ? 0.72 : k, hue = P.hues.claude, dpr = c.getTransform().a;
      // The others at work change a few times a second, which is enough for a screen far away.
      if (!small && Math.floor(t * 5) !== painted) {
        painted = Math.floor(t * 5); const o = busy.getContext('2d'); o.setTransform(dpr, 0, 0, dpr, 0, 0); o.clearRect(0, 0, W, H); o.globalAlpha = 0.72;
        for (const i of Object.keys(others)) { const m = crowd[i], who = others[i], size = 0.8 * k; draw(o, m.kind, m.at, size, t + i * 2, 1, P.hues[who], m.kind === 'box' ? icons[who] : 1); if (m.kind !== 'box') o.drawImage(icons[who], m.at[0] - 9 * k, m.at[1] - (TALL[m.kind] ?? 76) * size - 26 * k, 18 * k, 18 * k); }
      }
      c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(floor, 0, 0); if (!small) c.drawImage(busy, 0, 0); c.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Light on the floor around whoever works.
      const pool = (p, a, r) => { if (a < 0.02) return; c.save(); c.translate(p[0], p[1]); c.scale(1, AY / AX); const g = c.createRadialGradient(0, 0, 0, 0, 0, r); g.addColorStop(0, `${hue}${isDark() ? '3a' : '30'}`); g.addColorStop(1, `${hue}00`); c.globalAlpha = a; c.fillStyle = g; c.fillRect(-r, -r, r * 2, r * 2); c.restore(); };
      pool(at[from], moving ? 1 - ease(v * 2) : 0, 190 * size); pool(at[here], ease((v - 0.7) / 0.3), 190 * size);
      // The phone hears from the session wherever it is: small lights that run along the floor to it.
      const phone = spot(PHONE); for (let i = 0; i < 10; i++) { const u = (t * 0.16 + i / 10) % 1, [x, y] = way(at[here], phone, STILL ? (i + 0.5) / 10 : u); c.globalAlpha = Math.sin(Math.PI * u) * 0.8 * ease((v - 0.8) / 0.2); c.fillStyle = hue; c.beginPath(); c.ellipse(x, y, 2.6, 1.6, 0, 0, TAU); c.fill(); }
      if (moving) for (let i = 0; i < 26; i++) { const u = clamp(ease(v) - i * 0.012), [x, y] = way(at[from], at[here], u); c.globalAlpha = (1 - i / 26) * Math.min(1, v * 5, (1 - v) * 5); c.fillStyle = hue; c.beginPath(); c.ellipse(x, y, 7 - i * 0.2, 4.4 - i * 0.13, 0, 0, TAU); c.fill(); }
      c.globalAlpha = 1;
      for (const m of order) {
        const lit = m.i === here ? ease((v - 0.75) / 0.25) : m.i === from && moving ? 1 - ease(v * 4) : 0, lid = m.i === here ? ease((v - 0.45) / 0.4) : m.i === from ? 1 - ease((t - left - 0.2) / 0.9) : 0;
        draw(c, m.kind, m.at, size, t, lit, hue, m.kind === 'box' ? (lit > 0.5 ? icons.claude : null) : lid);
      }
      // Your phone, standing in front.
      c.save(); c.translate(...phone); const { block, front } = pen(c, size, P); block(-17, -3, 0, 34, 5, 64); front(-14.5, 2.1, 3.5, 29, 57, P.screen); front(-9, 2.2, 46, 18, 3, P.text); front(-9, 2.2, 39, 12, 3, P.text); front(-9, 2.2, 14, 18 * (0.25 + 0.75 * ((t * 0.12) % 1)), 4, hue); c.restore();
      const [x, y] = moving ? way(at[from], at[here], ease(v)) : at[here], tall = lerp(TALL[PLACES[from].kind], TALL[PLACES[here].kind], moving ? ease(v) : 1) * size, half = tag.offsetWidth / 2, edge = small ? 12 : 24;
      tag.style.transform = `translate(${clamp(x - half, edge, W - half * 2 - edge).toFixed(1)}px, ${(y - tall - 58 - Math.sin(Math.PI * v) * 8).toFixed(1)}px)`;
      const word = moving ? -2 - here : here; if (word !== said) { said = word; set(say, moving ? 'Moving, with everything it knows' : `Running ${PLACES[here].at}`); press(keys, here); }
    },
  };
  keys.forEach((b, i) => { b.onclick = () => { held = true; send(i); if (STILL) scene.redraw(); }; });
  return run(scene);
}
