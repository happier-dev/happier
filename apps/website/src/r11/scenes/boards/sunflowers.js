// A field of sunflowers, as wide as the screen, and the Board filter as the sun over it. Move the sun and every flower turns its head
// and shows its number for that time. One was told to look its own way, and does.
import { STILL, TAU, clamp, hash, isDark, lerp, press, run, set } from '../scene.js';

const TIMES = ['Last 24 hours', 'Last 7 days', 'Last 30 days'], X = [0.2, 0.5, 0.8], START = 1;
/** `own` is the time a flower keeps, whatever the sun does. */
const FLOWERS = [
  { name: 'Orders', says: ['48', '331', '1,402'], high: 236 }, { name: 'Requests', says: ['12k', '86k', '371k'], high: 286 }, { name: 'Errors today', says: ['3', '3', '3'], own: 0, high: 206 },
  { name: 'Response time', says: ['412', '436', '461'], unit: 'ms', high: 272 }, { name: 'Agent cost', says: ['$4', '$31', '$118'], high: 226 },
];
const petals = (n, r, len, wide, fill, off = 0) => Array.from({ length: n }, (_, i) => `<path d="M0 ${-r}c${wide} ${-len * 0.35} ${wide * 0.8} ${-len * 0.8} 0 ${-len}c${-wide * 0.8} ${len * 0.2} ${-wide} ${len * 0.65} 0 ${len}z" fill="${fill}" transform="rotate(${(i + off) * (360 / n)})"/>`).join('');
const HEAD = `${petals(18, 46, 48, 13, '#e79a12', 0.5)}${petals(18, 44, 46, 13, '#ffc62e')}`;
const DISC = '<circle r="52" fill="#4a2a17"/><circle r="52" fill="none" stroke="#6f431f" stroke-width="7" stroke-dasharray="3 5"/><circle r="42" fill="#3a2012"/>';

export const html = `<div class="sn"><canvas aria-hidden="true"></canvas><i class="sn__o" style="--x:${X[START]}" aria-hidden="true"></i>
  <div class="sn__k" role="group" aria-label="Board filter: period">${TIMES.map((n, i) => `<button type="button" aria-pressed="${i === START}" style="--x:${X[i]}">${n}</button>`).join('')}</div>
  <ul>${FLOWERS.map((f) => `<li${'own' in f ? ' data-own' : ''} style="--high:${f.high}px;--turn:${'own' in f ? -0.9 : 0}"><i class="sn__s"></i><span class="sn__h"><svg viewBox="-100 -100 200 200" aria-hidden="true">${HEAD}${DISC}</svg><b>${f.says[START]}</b>${f.unit ? `<small>${f.unit}</small>` : ''}</span><p><b>${f.name}</b><span>${'own' in f ? 'Keeps its own period' : TIMES[START]}</span></p></li>`).join('')}</ul></div>`;

export function mount(host) {
  const el = host.querySelector('.sn'), canvas = el.querySelector('canvas'), sun = el.querySelector('.sn__o'), keys = [...el.querySelectorAll('button')], items = [...el.querySelectorAll('li')]; let at = START, x = X[START], put = -1, goal = x, since = 0, held = false, W = 1, H = 1, field = [], head = null, mids = [], turns = FLOWERS.map(() => 0), phone = false;
  const show = (i) => { at = i; press(keys, i); FLOWERS.forEach((f, k) => { set(items[k].querySelector('.sn__h b'), f.says[f.own ?? i]); if (!('own' in f)) set(items[k].querySelector('p span'), TIMES[i]); }); };
  const go = (i) => { goal = X[i]; if (i !== at) show(i); };
  const near = (v) => X.reduce((b, p, i) => (Math.abs(p - v) < Math.abs(X[b] - v) ? i : b), 0);
  keys.forEach((k, i) => { k.onclick = () => { held = true; go(i); if (STILL) { x = goal; scene.redraw(); } }; });
  let pulling = false; const pull = (e) => { const b = el.getBoundingClientRect(); goal = clamp((e.clientX - b.left) / b.width, 0.06, 0.94); x = goal; const i = near(goal); if (i !== at) show(i); };
  sun.addEventListener('pointerdown', (e) => { pulling = held = true; sun.setPointerCapture(e.pointerId); e.preventDefault(); }); sun.addEventListener('pointermove', (e) => pulling && pull(e)); const leave = () => { if (pulling) { pulling = false; go(near(goal)); } }; sun.addEventListener('pointerup', leave); sun.addEventListener('pointercancel', leave);
  /** A drawing as a small bitmap: a hundred flowers copy it in every frame. */
  const sprite = (inside, size) => { const im = new Image(); im.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="-100 -100 200 200">${inside}</svg>`)}`; const paint = () => { const k = document.createElement('canvas'); k.width = k.height = size; k.getContext('2d').drawImage(im, 0, 0, size, size); return k; }; return im.decode().then(paint, paint); };
  const scene = { el, canvas, still: 0, threshold: 0.2,
    async layout(w, h, small) { W = w; H = h; phone = small; head ||= await Promise.all([sprite(HEAD, 160), sprite(DISC, 160)]); mids = items.map((li) => li.offsetLeft + li.offsetWidth / 2); const step = small ? 46 : 74; field = []; for (let r = 0; r < 4; r++) { const s = lerp(0.34, 0.66, r / 3), gap = step * (0.75 + s); for (let i = -1; i < w / gap + 1; i++) field.push({ x: (i + (r % 2) / 2 + (hash(i, r) - 0.5) * 0.5) * gap, y: h - lerp(small ? 250 : 210, small ? 96 : 56, r / 3) + hash(i, r + 9) * 16, s: s * (small ? 0.75 : 1), late: hash(i, r + 4) }); } },
    frame(c, t, dt) {
      if (!STILL && !held && t - since > 3.2) { since = t; go((at + 1) % 3); } x = STILL ? goal : lerp(x, goal, 1 - Math.exp(-dt * 4.5)); const up = Math.sin(clamp((x - 0.02) / 0.96) * Math.PI);
      if (x !== put) { put = x; sun.style.setProperty('--x', x.toFixed(4)); sun.style.setProperty('--up', up.toFixed(4)); }
      items.forEach((li, i) => { const own = FLOWERS[i].own, b = mids[i], want = own !== undefined ? -0.9 : clamp((x * W - b) / (W * 0.36), -1, 1); const was = turns[i]; turns[i] = STILL ? want : lerp(was, want, 1 - Math.exp(-dt * (3 + i * 0.5))); if (was !== turns[i]) li.style.setProperty('--turn', turns[i].toFixed(3)); });
      const dark = isDark(), hill = (y, high, fill, off) => { c.fillStyle = fill; c.beginPath(); c.moveTo(0, H); for (let px = 0; px <= W + 24; px += 24) c.lineTo(px, y - Math.sin(px * 0.0032 + off) * high); c.lineTo(W, H); c.fill(); };
      hill(H - (phone ? 268 : 236), 16, dark ? '#2f6a4d' : '#7fbb6a', 0.6); hill(H - (phone ? 226 : 190), 10, dark ? '#255a40' : '#5fa355', 2.4);
      for (const f of field) { const turn = clamp((x * W - f.x) / (W * 0.36), -1, 1), sx = Math.cos(turn * 0.95), r = 52 * f.s, sway = STILL ? 0 : Math.sin(t * 1.2 + f.x * 0.02 + f.late * 3) * 2;
        c.strokeStyle = dark ? '#1f4d33' : '#3f7f3c'; c.lineWidth = 6 * f.s; c.beginPath(); c.moveTo(f.x, f.y + 220); c.quadraticCurveTo(f.x, f.y + 60, f.x + sway, f.y); c.stroke(); c.fillStyle = c.strokeStyle; c.beginPath(); c.ellipse(f.x + 16 * f.s, f.y + 88 * f.s, 24 * f.s, 9 * f.s, -0.5, 0, TAU); c.ellipse(f.x - 16 * f.s, f.y + 116 * f.s, 24 * f.s, 9 * f.s, 0.5, 0, TAU); c.fill();
        c.save(); c.translate(f.x + sway, f.y); c.rotate(turn * 0.16); c.scale(sx, 1); c.drawImage(head[0], -r, -r, 2 * r, 2 * r); c.restore(); c.save(); c.translate(f.x + sway + turn * r * 0.2, f.y); c.scale(lerp(1, sx, 0.7), 1); c.drawImage(head[1], -r, -r, 2 * r, 2 * r); c.restore(); }
      c.fillStyle = dark ? '#1c4a32' : '#37783a'; c.fillRect(0, H - (phone ? 30 : 26), W, 40);
    } };
  return run(scene);
}
