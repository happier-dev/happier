// The whole codebase from above: every small page is a file. A change touches three of them. A hunt goes through all of it, part by
// part, and says how to see each problem for yourself. You can stop it on the way; a retry reads what is left.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, ink, press, rgb, run, set } from '../scene.js';
import { who } from './read.js';

/** `files` sets how much of the screen a part takes. A part without `found` is clean. */
const PARTS = [
  { name: 'Checkout', files: 46, found: ['A voucher works after it ran out', 'Open a basket from last month and pay with its voucher.'] },
  { name: 'Orders', files: 58, found: ['No test for a cancelled order', 'Cancel an order twice. Both cancellations go through.'] },
  { name: 'Accounts', files: 40, found: ['Old sign-in links still open the door', 'Sign out, then press the link from yesterday’s email.'] },
  { name: 'Search', files: 28 },
  { name: 'Emails', files: 34, found: ['Unsubscribe fails for some addresses', 'Use an address with a plus sign and press Unsubscribe.'] },
  { name: 'Images', files: 22 },
  { name: 'Reports', files: 36, found: ['The export forgets the last day', 'Export March and look for the 31st.'] },
  { name: 'Settings', files: 26 },
];
const EVERY = 2.1, FILE = 36, START = 2.6, LEN = START + PARTS.length * EVERY + 6, FILES = PARTS.reduce((n, p) => n + p.files, 0), CHANGED = [[0, 11], [0, 12], [1, 20]];
const FOUND = PARTS.filter((p) => p.found).length;
const SAY = {
  change: `<b>Your change touches 3 files.</b><span>There are ${FILES - CHANGED.length} more. When did somebody last read those?</span>`,
  part: (p) => (p.found ? `<b>${p.name}: ${p.found[0]}.</b><span>See it yourself: ${p.found[1]}</span>` : `<b>${p.name}: nothing found.</b><span>All ${p.files} files read.</span>`),
  stopped: (p) => `<b>Stopped in ${p.name}.</b><span>What it found so far is still here. Retry goes on from there.</span>`,
  all: `<b>All ${FILES} files read. ${FOUND} problems.</b><span>Press a part to see what was found there.</span>`,
};

export const html = `<div class="hu"><div class="hu__g"><canvas aria-hidden="true"></canvas>${PARTS.map((p) => `<button type="button" style="--files: ${p.files}" aria-pressed="false"><b>${p.name}</b><span>${p.found ? '1 problem' : 'Clean'}</span></button>`).join('')}</div>
  <div class="hu__s"><p class="hu__w">${who('clawpatch')}Clawpatch <i></i>Your change <i></i>A problem<button type="button">Stop</button></p><p class="hu__t ed-reserve"><span>${SAY.all}</span>${reserveHTML([SAY.change, SAY.all, ...PARTS.map(SAY.part), SAY.stopped(PARTS[0])])}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.hu'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('.hu__g button')], stop = el.querySelector('.hu__w button'), says = el.querySelector('.hu__t span'); let parts = [], dim, lit, warn, live, mine, picked = -1, paused = false, now = STILL ? LEN - 1 : 0, said = SAY.all, W, H;
  const say = (text) => { if (said !== text) { said = text; says.innerHTML = text; } };
  /** Every file as a small page of text, drawn once into a layer; a hunt then only uncovers the brighter layer. */
  function paint(alpha, dpr) {
    const layer = document.createElement('canvas'); layer.width = canvas.width; layer.height = canvas.height; const c = layer.getContext('2d'); c.scale(dpr, dpr);
    for (const p of parts) for (const f of p.boxes) {
      c.fillStyle = ink(alpha * 0.22); c.beginPath(); c.roundRect(f.x, f.y, f.w, f.h, 3); c.fill(); c.fillStyle = ink(alpha);
      for (let y = 5, n = 0; y < f.h - 4; y += 4, n++) { const indent = 3 + Math.floor(hash(f.id, n) * 3) * 3; if (hash(n, f.id) > 0.16) c.fillRect(f.x + indent, f.y + y, Math.max(3, (f.w - indent - 4) * (0.25 + hash(f.id + n, 9) * 0.75)), 1.4); }
    }
    return layer;
  }
  const scene = { el, canvas, threshold: 0.25, still: LEN - 1,
    layout(w, h, phone, dpr) {
      W = w; H = h; const css = getComputedStyle(el); warn = css.getPropertyValue('--warn').trim(); live = css.getPropertyValue('--live').trim(); mine = css.getPropertyValue('--azure').trim(); const box = canvas.getBoundingClientRect();
      parts = PARTS.map((p, i) => {
        // A part's files stand in columns under its name and fill its place exactly.
        const r = keys[i].getBoundingClientRect(), label = phone ? 48 : 64, x = r.left - box.left, y = r.top - box.top + label, w1 = r.width, h1 = r.height - label, columns = Math.max(3, Math.round(w1 / (phone ? 20 : FILE))), cw = w1 / columns, boxes = [];
        for (let col = 0; col < columns; col++) {
          const from = Math.round((col * p.files) / columns), to = Math.round(((col + 1) * p.files) / columns), sizes = Array.from({ length: to - from }, (_, k) => 0.6 + hash(from + k, i) * 0.8), sum = sizes.reduce((a, b) => a + b, 0); let top = y;
          sizes.forEach((s, k) => { const fh = (s / sum) * h1; boxes.push({ id: i * 100 + from + k, x: x + col * cw + 1.5, y: top + 1.5, w: cw - 3, h: fh - 3 }); top += fh; });
        }
        return { ...p, x, y, w: w1, h: h1, boxes, bug: boxes[Math.floor(boxes.length * (0.3 + hash(i, 5) * 0.45))] };
      });
      dim = paint(0.15, dpr); lit = paint(0.62, dpr);
    },
    frame(c, _, dt) {
      if (!STILL && !paused) { now += dt; if (now > LEN) { now = 0; picked = -1; press(keys, -1); } }
      const t = now;
      const at = (t - START) / EVERY, all = picked >= 0 || at >= PARTS.length;
      c.drawImage(dim, 0, 0, W, H);
      parts.forEach((p, i) => {
        const k = all ? 1 : clamp((at - i) / 0.72); if (keys[i].dataset.s !== (k >= 1 ? (p.found ? 'found' : 'clean') : '')) keys[i].dataset.s = k >= 1 ? (p.found ? 'found' : 'clean') : '';
        if (!k) return;
        const wide = p.w * k, r = canvas.width / W; c.globalAlpha = picked >= 0 && picked !== i ? 0.4 : 1; c.drawImage(lit, p.x * r, p.y * r, wide * r, p.h * r, p.x, p.y, wide, p.h); c.globalAlpha = 1;
        if (k < 1) { const [r1, g, b] = rgb(live), glow = c.createLinearGradient(p.x + wide - 70, 0, p.x + wide, 0); glow.addColorStop(0, `rgba(${r1},${g},${b},0)`); glow.addColorStop(1, `rgba(${r1},${g},${b},.4)`); c.fillStyle = glow; c.fillRect(Math.max(p.x, p.x + wide - 70), p.y, Math.min(70, wide), p.h); c.fillStyle = live; c.fillRect(p.x + wide - 1, p.y, 2, p.h); }
        if (p.found && p.x + wide > p.bug.x + p.bug.w) {
          const { x, y, w, h } = p.bug, pulse = STILL ? 0 : ease(1 - ((t * 0.7 + i * 0.3) % 1)); c.globalAlpha = picked >= 0 && picked !== i ? 0.5 : 1; c.fillStyle = warn; c.beginPath(); c.roundRect(x, y, w, h, 3); c.fill();
          c.strokeStyle = warn; c.lineWidth = 1.5; c.globalAlpha *= pulse * 0.8; const out = 4 + (1 - pulse) * 14; c.beginPath(); c.roundRect(x - out, y - out, w + out * 2, h + out * 2, 5 + out / 2); c.stroke(); c.globalAlpha = 1;
        }
      });
      // The change you are working on: three files, and the reason to look at the rest.
      c.fillStyle = mine; for (const [p, f] of CHANGED) { const b = parts[p].boxes[f]; c.beginPath(); c.roundRect(b.x, b.y, b.w, b.h, 3); c.fill(); }
      const working = at >= 0 && at < PARTS.length; stop.style.opacity = working || paused ? 1 : 0; stop.inert = !(working || paused);
      say(picked >= 0 ? SAY.part(PARTS[picked]) : paused ? SAY.stopped(PARTS[Math.floor(at)]) : at < 0.7 ? SAY.change : at >= PARTS.length ? SAY.all : SAY.part(PARTS[Math.floor(at - 0.7)]));
    } };
  keys.forEach((key, i) => { key.onclick = () => { says.setAttribute('aria-live', 'polite'); picked = picked === i ? -1 : i; press(keys, picked); scene.redraw(); }; });
  stop.onclick = () => { says.setAttribute('aria-live', 'polite'); paused = !paused; picked = -1; press(keys, -1); set(stop, paused ? 'Retry' : 'Stop'); scene.redraw(); };
  return run(scene);
}
