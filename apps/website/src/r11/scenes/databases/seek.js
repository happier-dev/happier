// One order among 19,344, twice. Without an index the database reads its way past every single row. With one it asks three times which
// way to go. The index is drawn as a dotted line because that is all it is: a test in the planner's head, with nothing built.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, ink, lerp, press, rgb, run, set } from '../scene.js';
import { sql } from './shop.js';

const WAYS = [
  { name: 'Read every row', cost: 494, plan: 'Seq Scan on orders', says: '19,344 rows read, to find four.' },
  { name: 'Test an index', cost: 19, plan: 'Index Scan by customer_id', says: 'Three steps down, then straight to the four rows. Nothing was built.' },
], FOUND = [0.12, 0.31, 0.58, 0.86], SCAN = 4.4, LEN = [8.5, 8];

export const html = `<div class="se" data-w="1"><p class="se__q"><code>${sql('SELECT * FROM orders WHERE customer_id = 2718;')}</code></p>
  <div class="se__c"><canvas aria-hidden="true"></canvas></div>
  <div class="se__f"><div class="se__n"><span>Estimated cost</span><b class="tnum">${WAYS[1].cost}</b><small class="ed-reserve"><span>${WAYS[1].plan}</span>${reserveHTML(WAYS.map((w) => w.plan))}</small></div><div><div class="se__k" role="group" aria-label="How to find it">${WAYS.map((w, i) => `<button type="button" aria-pressed="${i === 1}">${w.name}</button>`).join('')}</div>
  <p class="se__s ed-reserve"><span aria-live="polite">${WAYS[1].says}</span>${reserveHTML(WAYS.map((w) => w.says))}</p></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.se'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], cost = el.querySelector('.se__n b'), plan = el.querySelector('.se__n small span'), says = el.querySelector('.se__s > span'); let W, H, bars, tree, found, path, floor, small, blue, amber, way = STILL ? 1 : 0, since = 0, held = false, now = 0, shown = WAYS[way].cost, tall = way ? 0 : 1;
  const show = () => { press(keys, way); el.dataset.w = way; set(plan, WAYS[way].plan); set(says, WAYS[way].says); };
  const curve = (c, a, b) => { const y = (a[1] + b[1]) / 2; c.moveTo(a[0], a[1]); c.bezierCurveTo(a[0], y, b[0], y, b[0], b[1]); };
  const scene = {
    el, canvas, still: 7,
    layout(w, h, phone) {
      W = w; H = h; small = phone; const css = getComputedStyle(el); blue = rgb(css.getPropertyValue('--azure').trim()); amber = css.getPropertyValue('--attention').trim(); floor = H - (phone ? 84 : 116);
      const n = Math.floor(W / (phone ? 5 : 6)), step = W / n; bars = Array.from({ length: n }, (_, i) => ({ x: i * step, h: 0.45 + hash(i, 3) * 0.5 })); found = FOUND.map((f) => Math.round(f * n));
      // Root, branches, leaves: each a page of the index that says which way to go next.
      const wide = phone ? [1, 4, 12] : [1, 6, 36], ys = [22, H * 0.27, H * 0.52]; tree = wide.map((count, l) => Array.from({ length: count }, (_, i) => [((i + 0.5) / count) * W, ys[l]])); const leaf = phone ? 7 : 22; path = [0, Math.floor(leaf / (wide[2] / wide[1])), leaf];
    },
    frame(c, t) {
      now = t; if (!STILL && !held && t - since > LEN[way]) { way = 1 - way; since = t; show(); }
      const u = STILL ? 99 : t - since, step = W / bars.length, w = Math.max(2, step - 2.4), head = way ? 0 : clamp((u - 0.3) / SCAN), seen = head * bars.length, tint = `rgb(${blue.join()})`, down = way ? clamp((u - 0.9) / 0.5, 0, 4) : 0;
      shown = lerp(shown, WAYS[way].cost, STILL ? 1 : 0.12); set(cost, String(Math.round(shown)));
      // Reading everything, the rows fill the picture; with an index they make room for it.
      tall += ((way ? 0 : 1) - tall) * (STILL ? 1 : 0.09); const high = lerp(H - floor, H * 0.8, tall), top = H - high;
      if (way) { // the index that isn't there
        c.globalAlpha = ease(u / 0.6); c.setLineDash([2, 5]); c.lineWidth = 1; c.strokeStyle = ink(0.32); c.beginPath(); for (let l = 1; l < 3; l++) tree[l].forEach((p, i) => curve(c, tree[l - 1][Math.floor(i / (tree[l].length / tree[l - 1].length))], p)); c.stroke(); c.setLineDash([]);
        tree.flat().forEach(([x, y]) => { c.fillStyle = ink(0.5); c.beginPath(); c.arc(x, y, 3, 0, TAU); c.fill(); }); c.globalAlpha = 1;
      }
      bars.forEach((b, i) => { const hit = found.includes(i), lit = hit && (way ? down >= 3.8 : seen > i), read = !way && i < seen; c.fillStyle = lit ? tint : read ? ink(0.5) : ink(0.19); const h = high * (lit ? 1 : b.h); c.fillRect(b.x, H - h, lit ? w + 1 : w, h); });
      if (!way && head < 1 && head > 0) { const x = seen * step, glow = c.createLinearGradient(x - 160, 0, x, 0); c.fillStyle = amber; c.fillRect(x, top - 20, 2.5, high + 20); glow.addColorStop(0, 'rgba(255,190,92,0)'); glow.addColorStop(1, 'rgba(255,190,92,.26)'); c.fillStyle = glow; c.fillRect(Math.max(0, x - 160), top, Math.min(160, x), high); }
      if (way && down > 0) {
        const at = path.map((p, l) => tree[l][p]); c.strokeStyle = tint; c.lineWidth = 2.5; c.lineCap = 'round';
        for (let l = 0; l < 2; l++) { const k = clamp(down - l); if (!k) continue; c.save(); c.beginPath(); c.rect(0, 0, W, lerp(at[l][1], at[l + 1][1], ease(k))); c.clip(); c.beginPath(); curve(c, at[l], at[l + 1]); c.stroke(); c.restore(); }
        const k = ease(clamp(down - 2)); if (k) { c.save(); c.beginPath(); c.rect(0, 0, W, lerp(at[2][1], floor, k)); c.clip(); c.lineWidth = 1.8; c.beginPath(); found.forEach((i) => curve(c, at[2], [bars[i].x + w / 2, floor])); c.stroke(); c.restore(); }
        at.forEach(([x, y], l) => { if (down < l) return; c.fillStyle = tint; c.beginPath(); c.arc(x, y, small ? 6 : 8, 0, TAU); c.fill(); });
      }
    },
  };
  keys.forEach((b, i) => { b.onclick = () => { way = i; held = true; since = now; show(); if (STILL) shown = WAYS[i].cost; scene.redraw(); }; });
  show(); return run(scene);
}
