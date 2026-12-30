// Two wishes that pull against each other: a very long dachshund under a blanket that is too short. Pull it up and the paws are cold, pull it
// down and the nose is. No version wins on both, so the page keeps each one that is best in its own way, and you choose.
import { STILL, clamp, ease, hash, lerp, run, set } from '../scene.js';
import { box, line, oval, says } from './parts.js';

/** How warm each end is at a place of the blanket, and what that means for the page. */
const load = (v) => (1.2 + v * 1.4).toFixed(1), detail = (v) => Math.round(40 + v * 60);
const say = (v) => (v < 0.34 ? '<b>Fast page, small pictures.</b> Warm nose, cold paws.' : v > 0.66 ? '<b>Beautiful pictures, slow page.</b> Warm paws, cold nose.' : '<b>A bit of both.</b> Nobody can tell you which is right. That’s why it asks.');
export const html = `<div class="gx gx-dog"><canvas aria-hidden="true"></canvas><div class="gx-ends"><p><b>Fast page</b><span><i data-load>${load(0.5)}</i> s to load</span></p><p><b>Sharp pictures</b><span><i data-detail>${detail(0.5)}</i>% of the detail</span></p></div>
  <div class="gx-f"><input type="range" min="0" max="100" value="50" aria-label="Move the blanket between a fast page and sharp pictures">${says(say(0.5), [say(0), say(0.5), say(1)])}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.gx-dog'), canvas = el.querySelector('canvas'), range = el.querySelector('input'), text = el.querySelector('.gx-say span'), a = el.querySelector('[data-load]'), b = el.querySelector('[data-detail]');
  let W, H, k, F, L, R, v = STILL ? 0.5 : 0, held = false, said = '', drag = false;
  const read = () => { const s = say(v); if (s !== said) { said = s; text.innerHTML = s; } set(a, load(v)); set(b, String(detail(v))); };
  range.oninput = () => { held = true; v = range.value / 100; read(); scene.redraw(); };
  // The blanket itself can be pulled, too.
  const pull = (e) => { const r = canvas.getBoundingClientRect(), w = (R - L) * 0.6; held = true; v = clamp((e.clientX - r.left - L - w / 2) / (R - L - w)); range.value = v * 100; read(); scene.redraw(); };
  canvas.onpointerdown = (e) => { drag = true; canvas.setPointerCapture(e.pointerId); pull(e); }; canvas.onpointermove = (e) => { if (drag) pull(e); }; canvas.onpointerup = canvas.onpointercancel = () => { drag = false; };
  const scene = {
    el, canvas, still: 0, threshold: 0.3,
    layout(w, h, phone) { W = w; H = h; const small = phone; k = small ? 0.72 : clamp(H / 400, 0.85, 1.1); F = H - 54 * k; const wide = Math.min(W * (small ? 0.92 : 0.84), 1420); L = (W - wide) / 2 + 40 * k; R = (W + wide) / 2 - 40 * k; read(); },
    frame(c, t) {
      if (!STILL && !held) { const q = (t % 11) / 11; v = q < 0.42 ? ease(q / 0.3) : q < 0.8 ? 1 - ease((q - 0.42) / 0.3) * 0.98 : ease((q - 0.8) / 0.18) * 0.02; range.value = v * 100; read(); }
      const w = (R - L) * 0.6, bx = lerp(L, R - w, v), nose = clamp((v - 0.12) * 1.6), paws = clamp((0.88 - v) * 1.6), bed = F - 62 * k, body = bed - 40 * k, shake = (cold) => (STILL ? 0 : Math.sin(t * 46) * 1.8 * k * (cold > 0.55 ? 1 : 0));
      // The room: a floor from edge to edge, a rug, the moon in a window.
      c.fillStyle = 'rgba(0,0,0,.16)'; c.fillRect(0, F, W, H); oval(c, W / 2, F + 20 * k, (R - L) * 0.5, 15 * k, 'rgba(255,255,255,.08)');
      // The bed.
      box(c, L - 34 * k, bed - 150 * k, 26 * k, 214 * k, '#8a4f2c', 9 * k); box(c, R + 8 * k, bed - 78 * k, 26 * k, 142 * k, '#8a4f2c', 9 * k); box(c, L - 20 * k, bed + 2 * k, R - L + 40 * k, 36 * k, '#a8683c', 6); box(c, L - 8 * k, bed - 20 * k, R - L + 16 * k, 28 * k, '#f3ead8', 10 * k); box(c, L - 4 * k, bed - 52 * k, 128 * k, 42 * k, '#fffaf0', 18 * k);
      // The dog, on its back: a head on the pillow, a great deal of dog, four paws in the air.
      const fur = '#b5652f', dark = '#7d3f1a', hx = L + 74 * k + shake(nose), px = R - 40 * k + shake(paws); c.fillStyle = fur; c.beginPath(); c.roundRect(hx, body - 32 * k, px - hx, 62 * k, 31 * k); c.fill(); c.fillStyle = '#e2a878'; c.beginPath(); c.roundRect(hx + 40 * k, body - 32 * k, px - hx - 90 * k, 26 * k, 13 * k); c.fill();
      const leg = (x, wob) => { line(c, [[x, body - 18 * k], [x + wob, body - 66 * k]], fur, 21 * k); oval(c, x + wob + 3 * k, body - 72 * k, 14 * k, 10 * k, dark); }; leg(hx + 120 * k, 4 * k); leg(hx + 156 * k, -3 * k); leg(px - 70 * k, shake(paws) * 2); leg(px - 30 * k, -shake(paws) * 2); line(c, [[px, body - 4 * k], [px + 34 * k, body - 24 * k - Math.sin(t * 5) * 6 * k * (1 - paws)]], fur, 12 * k);
      // Snow where it is cold.
      const flakes = (x, much, s) => { for (let i = 0; i < 9; i++) { const q = (t * 0.28 + hash(i, s)) % 1; c.fillStyle = `rgba(214,232,255,${Math.sin(q * Math.PI) * clamp((much - 0.4) * 2)})`; c.font = `${(15 + hash(i, s + 1) * 10) * k}px Inter, sans-serif`; c.textAlign = 'center'; c.fillText('❄', x + (hash(i, s + 2) - 0.5) * 190 * k + Math.sin(t + i) * 7 * k, body - (178 - q * 150) * k); } };
      flakes(hx + 30 * k, nose, 3); flakes(px - 60 * k, paws, 7);
      // The head comes over the blanket's edge or under it.
      const head = () => { c.save(); c.translate(hx + 26 * k, body - 12 * k); c.scale(k, k); c.rotate(-0.08); oval(c, 0, 0, 44, 34, fur); oval(c, -46, 3, 34, 19, fur); oval(c, -78, -1, 9, 8, nose > 0.55 ? '#5b8fe0' : '#2c1c14'); oval(c, 25, 16, 17, 32, dark); c.strokeStyle = '#2c1c14'; c.lineWidth = 3.4; c.lineCap = 'round'; c.beginPath(); if (nose > 0.55) { c.moveTo(-16, -11); c.lineTo(-7, -7); c.lineTo(-16, -3); } else c.arc(-11, -9, 6, 0.2, 2.9); c.stroke(); c.beginPath(); if (nose > 0.55) { c.moveTo(-64, 13); c.quadraticCurveTo(-54, 8, -46, 14); c.quadraticCurveTo(-40, 18, -34, 13); } else c.arc(-50, 6, 13, 0.4, 2.3); c.stroke(); c.restore(); }; head();
      // The blanket, with its squares.
      const lift = body - 44 * k, hang = bed + 30 * k; c.save(); c.beginPath(); c.moveTo(bx, lift + 12 * k); c.quadraticCurveTo(bx + 4 * k, lift, bx + 26 * k, lift - 4 * k); for (let i = 1; i <= 8; i++) c.lineTo(bx + 26 * k + ((w - 52 * k) * i) / 8, lift - (4 + Math.sin(i * 1.3 + v * 5) * 5) * k); c.quadraticCurveTo(bx + w - 4 * k, lift, bx + w, lift + 12 * k); c.lineTo(bx + w - 3 * k, hang); for (let i = 0; i < 12; i++) c.quadraticCurveTo(bx + w - ((i + 0.5) * w) / 12, hang + 10 * k, bx + w - ((i + 1) * w) / 12, hang); c.closePath(); c.fillStyle = '#e8a53a'; c.fill(); c.clip(); const s = 62 * k; for (let x = 0, i = 0; x < w; x += s, i++) for (let y = 0, j = 0; y < 150 * k; y += s * 0.8, j++) if ((i + j) % 2) { c.fillStyle = ['#d9663f', '#f3cf7a', '#c9503f'][(i + j * 2) % 3]; c.fillRect(bx + x, lift - 12 * k + y, s, s * 0.8); } c.fillStyle = 'rgba(255,250,240,.9)'; c.fillRect(bx, lift - 14 * k, 15 * k, 200 * k); c.fillRect(bx + w - 15 * k, lift - 14 * k, 15 * k, 200 * k); c.restore();
    },
  };
  return run(scene);
}
