// The price board over the counter, and the table behind it. An agent wants to change four prices: you see each new one
// on a note beside the old one, and your yes turns all of them in the same moment. When somebody changed a price in between, not one of them turns.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, hash, isDark, run, set } from '../scene.js';
import { PRODUCTS, money } from './shop.js';

const NEW = { 1: 5.8, 2: 6.2, 5: 3.5, 7: 4.9 }, MEANWHILE = { id: 1, price: 5.6 }, WIDE = 25, GLYPHS = ' ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.€';
const edits = PRODUCTS.filter((p) => NEW[p.id]), count = edits.length;
const SAYS = {
  ask: ['Codex wants to change four prices.', 'Nothing has changed. All four apply together, or none of them does.'],
  done: ['Four prices, changed in one moment.', 'One transaction. Nobody ever saw half of it.'],
  no: ['Nothing changed.', 'The edits are gone, the prices are what they were.'],
  rest: ['Three prices, changed in one moment.', `The rye loaf keeps the ${money(MEANWHILE.price)} somebody else gave it.`],
  clash: ['Somebody was faster. Nothing was applied.', `The rye loaf is ${money(MEANWHILE.price)} by now. Reload its price, or take that edit back.`],
};

const says = ([head, line]) => `<b>${head}</b> ${line}`;

export const html = `<div class="bo" data-s="ask"><div class="bo__b"><canvas class="bo__c" role="img" aria-label="Price board: ${PRODUCTS.map((p) => `${p.name} ${money(p.price)}`).join(', ')}"></canvas>
    <ul aria-label="Codex wants to change ${count} rows of products">${edits.map((p, i) => `<li data-p="${p.id}" style="--i:${i}"><span>${money(NEW[p.id])}</span></li>`).join('')}</ul></div>
  <div class="bo__f"><button type="button" class="go">Apply 4 changes</button><button type="button">Decline</button><label class="bo__m"><input type="checkbox"><i></i>Somebody else changes the rye price first</label></div>
  <p class="bo__s ed-reserve"><span aria-live="polite">${says(SAYS.ask)}</span>${reserveHTML(Object.values(SAYS).map(says))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.bo'), canvas = el.querySelector('canvas'), [yes, no] = el.querySelectorAll('button'), first = el.querySelector('input'), line = el.querySelector('.bo__s > span'), notes = [...el.querySelectorAll('li')]; let W, H, cell, tall, across, left, small, ink1, now = 0, state = 'ask', since = -3.3, /* your yes comes soon after you arrive */ held = false, shake = -9;
  const prices = Object.fromEntries(PRODUCTS.map((p) => [p.id, p.price])), turned = new Map(), still = document.createElement('canvas');
  /** What the board says in one place: names on the left, prices on the right, blanks to both edges of the screen. */
  const text = (p) => { const name = p.name.toUpperCase(), price = money(prices[p.id]); return name + ' '.repeat(Math.max(1, (small ? 19 : WIDE) - name.length - price.length)) + price; };
  const turn = (id, price, at) => { const p = PRODUCTS[id - 1], old = text(p); if (prices[id] === price) return; prices[id] = price; const fresh = text(p); [...fresh].forEach((ch, i) => { if (ch !== old[i]) turned.set(`${id}-${i}`, { from: old[i], at: at + i * 0.018 }); }); canvas.setAttribute('aria-label', `Price board: ${PRODUCTS.map((x) => `${x.name} ${money(prices[x.id])}`).join(', ')}`); };
  const show = (next) => { state = el.dataset.s = next; since = now; line.innerHTML = says(SAYS[next]); set(yes, { ask: 'Apply 4 changes', clash: 'Take it back, apply 3' }[next] || 'Start over'); no.toggleAttribute('data-away', next !== 'ask'); };
  const reset = () => { PRODUCTS.forEach((p) => turn(p.id, p.price, now)); show('ask'); };
  const apply = () => { if (first.checked) { turn(MEANWHILE.id, MEANWHILE.price, now); shake = now + 0.7; show('clash'); } else { edits.forEach((p) => turn(p.id, NEW[p.id], now)); show('done'); } };
  const rest = () => { edits.forEach((p) => p.id !== MEANWHILE.id && turn(p.id, NEW[p.id], now)); show('rest'); };
  const flap = (c, x, y, ch, top, squeeze = 1) => { // one half of a leaf
    const h = tall / 2, dark = isDark(); c.save(); c.beginPath(); c.rect(x, top ? y : y + h, cell - 3, h - 0.75); c.clip(); c.translate(0, y + h); c.scale(1, squeeze); c.translate(0, -(y + h));
    c.fillStyle = dark ? (top ? '#211f1c' : '#1a1816') : top ? '#2c2925' : '#24211e'; c.beginPath(); c.roundRect(x, y, cell - 3, tall - 3, 4); c.fill(); if (ch && ch !== ' ') { c.fillStyle = ink1; c.fillText(ch, x + (cell - 3) / 2, y + tall / 2); } c.restore();
  };
  const scene = {
    el: canvas, canvas, still: 1, threshold: 0.2,
    layout(w, h, phone) { W = w; H = h; small = phone; cell = phone ? Math.floor(w / 19.6) : clamp(w / 48, 26, 36); tall = Math.floor((h - 4) / PRODUCTS.length); across = Math.ceil(W / cell) + 2; const span = phone ? 19 : WIDE; left = Math.floor((across - span) / 2); ink1 = '#f6ead6';
      // Each note sticks behind its price, or in front of it where the screen ends too soon.
      const x0 = (W - across * cell) / 2, end = x0 + (left + span) * cell; notes.forEach((n) => { const r = PRODUCTS.findIndex((p) => p.id === +n.dataset.p); n.style.left = `${W - end > 140 ? end + 16 : end - 5 * cell - n.offsetWidth - (phone ? 4 : 16)}px`; n.style.top = `${r * tall + 2}px`; n.style.height = `${tall - 3}px`; }); },
    frame(c, t) {
      now = t; if (!STILL && !held) { if (state === 'ask' && t > since + 4) apply(); else if (state !== 'ask' && t > since + 6) reset(); }
      c.font = `500 ${Math.round(cell * 0.78)}px ${getComputedStyle(el).getPropertyValue('--mono')}`; c.textAlign = 'center'; c.textBaseline = 'middle'; const x0 = (W - across * cell) / 2, jolt = t - shake > 0 && t - shake < 0.5 ? Math.sin((t - shake) * 60) * 5 * (1 - (t - shake) * 2) : 0;
      // The leaves that hang still are painted once; a frame draws only the ones that turn.
      const key = `${W}|${H}|${isDark()}|${JSON.stringify(prices)}`, each = (fn) => PRODUCTS.forEach((p, r) => { const words = text(p); for (let i = 0; i < across; i++) fn(p, r, i - left, words[i - left] || ' ', x0 + i * cell, r * tall + 2); });
      if (key !== still.key) { still.key = key; still.width = canvas.width; still.height = canvas.height; const s = still.getContext('2d'); s.scale(canvas.width / W, canvas.width / W); s.font = c.font; s.textAlign = 'center'; s.textBaseline = 'middle'; each((p, r, k, ch, x, y) => { flap(s, x, y, ch, true); flap(s, x, y, ch, false); }); }
      c.drawImage(still, jolt, 0, W, H);
      if (!STILL && turned.size) each((p, r, k, ch, x, y) => {
        const f = turned.get(`${p.id}-${k}`), v = f ? (t - f.at) / 0.62 : 1, n = 6, step = Math.floor(v * n), w = v * n - step; if (v >= 1) { if (f) turned.delete(`${p.id}-${k}`); return; } if (v < 0) { flap(c, x, y, f.from, true); flap(c, x, y, f.from, false); return; }
        const glyph = (i) => (i <= 0 ? f.from : i >= n ? ch : GLYPHS[Math.floor(hash(i, k + r) * GLYPHS.length)]), a = glyph(step), b = glyph(step + 1); flap(c, x, y, b, true); flap(c, x, y, a, false); if (w < 0.5) flap(c, x, y, a, true, 1 - w * 2); else flap(c, x, y, b, false, w * 2 - 1);
      });
      // A price that is about to change wears a thin amber line until you decide.
      if (state === 'ask') { c.fillStyle = '#ffbe5c'; c.globalAlpha = STILL ? 1 : 0.65 + 0.35 * Math.sin(t * 3); const end = left + (small ? 19 : WIDE) - 5; PRODUCTS.forEach((p, r) => { if (NEW[p.id]) c.fillRect(x0 + end * cell, r * tall + tall - 6, cell * 5 - 3, 3); }); c.globalAlpha = 1; }
    },
  };
  yes.onclick = () => { held = true; if (state === 'ask') apply(); else if (state === 'clash') rest(); else reset(); scene.redraw(); };
  no.onclick = () => { held = true; show('no'); scene.redraw(); };
  first.onchange = () => { held = true; if (state !== 'ask') reset(); scene.redraw(); };
  return run(scene);
}
