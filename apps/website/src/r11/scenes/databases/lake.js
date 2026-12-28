// The morning's orders over still water, and every one of them again underneath: last night's copy. Lose some, and they are still down
// there. Then they come back up, in the six steps every restore takes.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, run } from '../scene.js';
import { ORDERS, breads, money, nameOf } from './shop.js';

const ROWS = ORDERS.slice(0, 7), LOST = [1, 3, 4], STEP = 1.05;
const STEPS = ['A safety copy of what is there', 'Writers stop', 'Restored beside it', 'Integrity checked', 'Swapped in', 'Healthy again'];
const SAYS = {
  calm: '<b>Every row has its double.</b> Copied last night, encrypted, and read back to be sure.',
  lost: `<b>${['', 'One', 'Two', 'Three'][LOST.length]} orders are gone up here.</b> Look down: they are still in last night’s copy.`,
  back: '<b>Coming back.</b> From the copy you picked, never from a guessed “latest”.',
  done: '<b>All here again.</b> What was there a moment ago is kept too, in the safety copy.',
  drill: '<b>A drill.</b> The copy opens in a place of its own, every row is read back, and the place is cleared.',
  passed: '<b>The drill passed.</b> Your shop never noticed. The next one runs on your schedule.',
};

export const html = `<div class="lk" data-s="calm"><ol class="lk__r">${ROWS.map((o, i) => `<li${LOST.includes(i) ? ' data-l' : ''}><span>${o.id}</span><span>${o.pickup}</span><b>${nameOf(o)}</b><span class="lk__i">${breads(o)}</span><span>${money(o.total)}</span></li>`).join('')}</ol>
  <canvas aria-hidden="true"></canvas>
  <div class="lk__f"><p class="lk__s ed-reserve"><span aria-live="polite">${SAYS.calm}</span>${reserveHTML(Object.values(SAYS))}</p><div class="lk__k"><button type="button" data-do="main" class="lk__go">Delete three by mistake</button><button type="button" data-do="drill">Run a drill</button></div>
    <ol class="lk__p" aria-label="How a restore runs">${STEPS.map((s) => `<li data-on>${s}</li>`).join('')}</ol></div></div>`;

export function mount(host) {
  const el = host.querySelector('.lk'), canvas = el.querySelector('canvas'), rows = [...el.querySelectorAll('.lk__r li')], says = el.querySelector('.lk__s > span'), [main, drill] = el.querySelectorAll('button'), steps = [...el.querySelectorAll('.lk__p li')], layer = document.createElement('canvas'); let W, H, dpr1, state = 'calm', since = 0, held = false, now = 0, shine = 0;
  const show = (next) => {
    state = el.dataset.s = next; since = now; says.innerHTML = SAYS[next]; main.textContent = next === 'lost' ? 'Bring them back' : 'Delete three by mistake'; main.disabled = next === 'back' || next === 'drill'; drill.disabled = main.disabled || next === 'lost';
    if (next === 'calm' || next === 'lost') rows.forEach((r, i) => r.toggleAttribute('data-gone', next === 'lost' && LOST.includes(i))); if (next === 'calm' || next === 'done') steps.forEach((s) => s.toggleAttribute('data-on', true)); if (next === 'back') steps.forEach((s) => s.toggleAttribute('data-on', false));
    if (STILL && next === 'back') { rows.forEach((r) => r.removeAttribute('data-gone')); show('done'); } if (STILL && next === 'drill') show('passed');
  };
  const scene = {
    el, canvas, still: 0, threshold: 0.3,
    layout(w, h, phone, dpr) {
      // The rows as they stand above, painted upside down once; every frame only bends them.
      W = w; H = h; dpr1 = dpr; const c = layer.getContext('2d'), box = canvas.getBoundingClientRect(), ink1 = getComputedStyle(el).color; layer.width = canvas.width; layer.height = canvas.height; c.setTransform(dpr, 0, 0, -dpr, 0, 0); c.fillStyle = ink1; c.textBaseline = 'middle';
      rows.forEach((r) => [...r.children].forEach((cell) => { const b = cell.getBoundingClientRect(), css = getComputedStyle(cell); if (!b.width || css.display === 'none') return; c.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`; c.globalAlpha = +css.opacity; const right = css.textAlign === 'right'; c.textAlign = right ? 'right' : 'left'; let words = cell.textContent; if (cell.scrollWidth > cell.clientWidth + 1) while (words.length > 3 && c.measureText(`${words}…`).width > b.width) words = words.slice(0, -1); if (words !== cell.textContent) words += '…'; c.fillText(words, right ? b.right - box.left : b.left - box.left, b.top + b.height / 2 - box.top); }));
    },
    frame(c, t) {
      now = t; const u = t - since;
      if (!STILL) {
        if (!held && state === 'calm' && u > 4) show('lost'); else if (!held && state === 'lost' && u > 4.5) show('back'); else if (!held && (state === 'done' || state === 'passed') && u > 6.5) show('calm');
        if (state === 'back') { const n = Math.floor(u / STEP); steps.forEach((s, i) => s.toggleAttribute('data-on', i < n)); if (n >= 5) LOST.forEach((i, k) => { if (u > 5 * STEP + k * 0.22) rows[i].removeAttribute('data-gone'); }); if (n > 6) show('done'); }
        if (state === 'drill' && u > 4.4) show('passed');
      }
      shine += ((['lost', 'back', 'drill'].includes(state) ? 1 : 0) - shine) * (STILL ? 1 : 0.06);
      const slice = 3, stir = Math.exp(-u * 0.7) * (['lost', 'done'].includes(state) ? 1 : 0), scan = state === 'drill' ? ease(u / 3.6) * H * 1.15 : -99;
      for (let y = 0; y < H; y += slice) { const deep = y / H, wave = Math.sin(y * 0.16 - t * 1.7) * (0.6 + deep * 2.6) + Math.sin(y * 0.055 + t * 1.1) * deep * 3 + Math.sin(y * 0.3 - t * 9) * stir * 7; c.globalAlpha = clamp((0.42 + shine * 0.36 + (Math.abs(y - scan) < 26 ? 0.3 : 0)) * (1 - deep * 0.72)); c.drawImage(layer, 0, y * dpr1, W * dpr1, slice * dpr1, wave, y, W, slice); }
      c.globalAlpha = 1; for (let i = 0; i < 34; i++) { const y = hash(i, 2) ** 1.4 * H, x = (hash(i, 5) * W + Math.sin(t * 0.4 + i) * 24) % W, w = 26 + hash(i, 3) * 120; c.fillStyle = `rgba(255,255,255,${0.1 + 0.16 * Math.abs(Math.sin(t * 0.8 + i * 2))})`; c.fillRect(x, y, w, 1.2); }
      // A row that falls in, or comes out, leaves a ring on the water.
      if (state === 'lost' || state === 'done') LOST.forEach((i, k) => { const v = (u - k * 0.18 - 0.35) / 1.9; if (v <= 0 || v >= 1) return; for (const d of [0, 0.22]) { const q = clamp(v - d); if (!q) continue; c.strokeStyle = `rgba(255,255,255,${0.7 * (1 - v)})`; c.lineWidth = 2; c.beginPath(); c.ellipse(W * (0.3 + k * 0.2), 5, q * 230, q * 34, 0, 0, Math.PI); c.stroke(); } });
      if (scan > 0 && scan < H) { c.fillStyle = 'rgba(255,255,255,.7)'; c.fillRect(0, scan, W, 1.5); }
    },
  };
  main.onclick = () => { held = true; show(state === 'lost' ? 'back' : 'lost'); scene.redraw(); }; drill.onclick = () => { held = true; show('drill'); scene.redraw(); };
  return run(scene);
}
