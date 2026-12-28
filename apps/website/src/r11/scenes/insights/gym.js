// A school gym from above, and everybody who came this week stands in it. Ask a question and they line up behind the signs: the people
// are the bars. Press a sign, and only its line stays to answer the next question.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, hash, isDark, press, run } from '../scene.js';
import { COATS, HAIR, box, oval, stamps } from './folk.js';

const ASK = {
  page: { q: 'Which page?', dim: 'Page', rows: [['/', 18240], ['/pricing', 6422], ['/shop/house-espresso', 4187], ['/blog/cold-brew-at-home', 2831], ['/subscribe', 1548]] },
  source: { q: 'Where from?', dim: 'Source', rows: [['Direct', 12144], ['google.com', 8821], ['instagram.com', 4190], ['reddit.com', 3012], ['duckduckgo.com', 1240]] },
  event: { q: 'What did they do?', dim: 'Event', rows: [['signup_completed', 1438], ['checkout_started', 1102], ['checkout_completed', 949], ['newsletter_joined', 612], ['plan_changed', 120]] },
};
const ALL = 41200, IDS = Object.keys(ASK), fmt = (n) => Math.round(n).toLocaleString('en-US'), X = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const sign = ([name, n], share = n / ALL) => `<b>${name}</b><span><em>${fmt(n)}</em> ${share && share < 0.005 ? '&lt;1' : Math.round(share * 100)}%</span>`;
const REST = '<b>41,200 unique visitors</b> in 7 days. Press a sign to keep only its line.';

export const html = `<div class="gy"><div class="gy__k" role="group" aria-label="Ask the crowd">${IDS.map((k, i) => `<button type="button" aria-pressed="${!i}">${ASK[k].q}</button>`).join('')}</div>
  <div class="gy__f"><canvas aria-hidden="true"></canvas><ul>${ASK.page.rows.map((r) => `<li><button type="button" aria-pressed="false">${sign(r)}</button></li>`).join('')}</ul></div>
  <p class="gy__s ed-reserve"><span aria-live="polite">${REST}</span>${reserveHTML([REST])}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.gy'), canvas = el.querySelector('canvas'), tabs = [...el.querySelectorAll('.gy__k button')], signs = [...el.querySelectorAll('li button')], says = el.querySelector('.gy__s span');
  let W, H, P, rows, x0, foot, small, floor, folk = [], tab = 'page', kept = {}, held = false, due = 3.6, now = 0, per = 150, put;
  const left = () => Object.entries(kept).reduce((n, [k, name]) => n * (ASK[k].rows.find((r) => r[0] === name)[1] / ALL), ALL);
  /** Everybody gets a place: in a line of two behind a sign, or with the others at the back wall. */
  function place(jump) {
    const share = left() / ALL, spots = [], one = kept[tab], dx = small ? 12.5 : clamp((W - x0 - 70) / 62, 9, 18.5), dy = small ? 11 : 13;
    ASK[tab].rows.forEach(([name, n], i) => { const many = one ? (one === name ? (left() / per) : 0) : (n * share) / per; for (let k = 0; k < Math.round(many); k++) spots.push({ x: x0 + Math.floor(k / 2) * dx + hash(k, i) * 3, y: rows[i] + (k % 2 ? dy : -dy) / 1.6 + hash(k, i + 9) * 2, on: true }); });
    const rest = Math.max(0, folk.length - spots.length), across = Math.floor((W - 20) / (small ? 15 : 21)); for (let k = 0; k < rest; k++) spots.push({ x: 14 + ((k * 7 + Math.floor(k / across)) % across) * (small ? 15 : 21) + hash(k, 5) * 9, y: foot + Math.floor(k / across) * 17 + hash(k, 6) * 9, on: false });
    folk.sort((a, b) => a.y - b.y || a.x - b.x); spots.slice(0, folk.length).sort((a, b) => a.y - b.y || a.x - b.x).forEach((s, i) => { const p = folk[i]; p.tx = s.x; p.ty = s.y; p.on = s.on; p.wait = hash(p.n, 8) * 0.35; if (jump) { p.x = s.x; p.y = s.y; } });
  }
  function show() {
    const share = left() / ALL, one = kept[tab]; press(tabs, IDS.indexOf(tab)); ASK[tab].rows.forEach((r, i) => { const n = one ? (one === r[0] ? left() : 0) : r[1] * share; signs[i].innerHTML = sign([r[0], n], n / left()); signs[i].setAttribute('aria-pressed', String(one === r[0])); signs[i].toggleAttribute('data-off', !!one && one !== r[0]); });
    const pills = Object.entries(kept); says.innerHTML = pills.length ? `<b>${fmt(left())} visitors</b> with ${pills.map(([k, v]) => `<button type="button" data-k="${k}" aria-label="Remove the ${ASK[k].dim} filter">${ASK[k].dim} <i>${v}</i>${X}</button>`).join(' ')}` : REST; place(STILL); if (STILL) scene.redraw();
  }
  const scene = {
    el, canvas, still: 0, threshold: 0.2,
    layout(w, h, phone) {
      W = w; H = h; small = phone; per = phone ? 300 : 150; const r = canvas.getBoundingClientRect(); rows = signs.map((b) => { const q = b.getBoundingClientRect(); return q.top - r.top + q.height / 2; }); x0 = signs[0].getBoundingClientRect().right - r.left + (phone ? 16 : 30); foot = rows[4] + (phone ? 46 : 62);
      P = isDark() ? { wood: ['#7d5029', '#84562d', '#784b26'], gap: 'rgba(30,14,4,.4)', mark: 'rgba(255,244,226,.34)', key: 'rgba(38,82,130,.42)' } : { wood: ['#dea564', '#e3ad6e', '#d89d5a'], gap: 'rgba(110,60,14,.26)', mark: 'rgba(255,255,255,.72)', key: 'rgba(52,112,176,.5)' };
      floor = document.createElement('canvas'); floor.width = canvas.width; floor.height = canvas.height; const c = floor.getContext('2d'); c.scale(canvas.width / W, canvas.width / W);
      for (let y = 0, i = 0; y < H; y += 17, i++) { let x = -hash(i, 1) * 200; for (let k = 0; x < W; k++) { const n = 130 + hash(i, k + 2) * 170; box(c, x, y, n, 17, P.wood[Math.floor(hash(i, k) * 3)]); box(c, x, y, 1, 17, P.gap); x += n; } box(c, 0, y, W, 1, P.gap); }
      c.lineWidth = 5; c.strokeStyle = P.mark; const m = H / 2, q = Math.min(H * 0.3, 120); c.fillStyle = P.key; c.fillRect(W - q * 1.7, m - q * 0.62, q * 1.7, q * 1.24); c.strokeRect(W - q * 1.7, m - q * 0.62, q * 1.8, q * 1.24); c.beginPath(); c.arc(W - q * 1.7, m, q * 0.62, Math.PI / 2, Math.PI * 1.5); c.stroke(); c.beginPath(); c.arc(W * 0.5, m, q * 0.8, 0, TAU); c.stroke(); c.beginPath(); c.moveTo(W * 0.5, 0); c.lineTo(W * 0.5, H); c.stroke(); c.beginPath(); c.arc(W - 20, m, q * 2, Math.PI * 0.62, Math.PI * 1.38); c.stroke();
      put = stamps((canvas.width / W) * 1.5); const n = Math.round(ALL / per); if (folk.length !== n) folk = Array.from({ length: n }, (_, i) => ({ n: i, x: hash(i, 1) * W, y: 20 + hash(i, 2) * (H - 40), a: Math.PI, coat: COATS[Math.floor(hash(i, 3) * 9)], hair: HAIR[Math.floor(hash(i, 4) * 6)], pace: 0.8 + hash(i, 5) * 0.5 })); place(STILL || now > 0);
    },
    frame(c, t, dt) {
      now = t; if (!STILL && !held && t > due) { due = t + 4; tab = IDS[(IDS.indexOf(tab) + 1) % 3]; show(); }
      c.drawImage(floor, 0, 0, W, H); const s = small ? 0.72 : 1;
      folk.forEach((p) => {
        const gx = p.tx - p.x, gy = p.ty - p.y, d = Math.hypot(gx, gy); let go = 0; p.wait -= dt; if (!STILL && p.wait < 0 && d > 1) { go = Math.min(d, Math.max(150, d * 2.2) * p.pace * dt); p.x += (gx / d) * go; p.y += (gy / d) * go; }
        const look = d > 6 && !STILL ? Math.atan2(gy, gx) : p.on ? Math.PI : -Math.PI / 2 + (hash(p.n, 9) - 0.5) * 2, k = Math.atan2(Math.sin(look - p.a), Math.cos(look - p.a)); p.a += k * (STILL ? 1 : Math.min(1, dt * 9));
        c.save(); c.translate(p.x, p.y); c.rotate(p.a); c.globalAlpha = p.on ? 1 : 0.55; const swing = go > 0.4 ? Math.round(Math.sin(t * 13 * p.pace + p.n) * 3) : 0; put(c, `${p.coat}|${p.hair}|${swing}`, 0, 0, [22 * s, 26 * s, 11 * s, 13 * s], (q) => { oval(q, 1, 2.5, 6 * s, 9.4 * s, 'rgba(40,18,4,.25)'); oval(q, swing * 1.4 * s + 1, 7 * s, 3.6 * s, 2.4 * s, p.coat); oval(q, -swing * 1.4 * s + 1, -7 * s, 3.6 * s, 2.4 * s, p.coat); oval(q, 0, 0, 4.8 * s, 8.4 * s, p.coat); oval(q, 0.4, 0, 4.9 * s, 4.7 * s, p.hair); }); c.restore();
      }); c.globalAlpha = 1;
    },
  };
  tabs.forEach((b, i) => { b.onclick = () => { held = true; tab = IDS[i]; show(); }; });
  signs.forEach((b, i) => { b.onclick = () => { held = true; const name = ASK[tab].rows[i][0]; if (kept[tab] === name) delete kept[tab]; else kept = { ...kept, [tab]: name }; show(); }; });
  says.onclick = (e) => { const b = e.target.closest('[data-k]'); if (!b) return; delete kept[b.dataset.k]; show(); tabs[IDS.indexOf(tab)].focus({ preventScroll: true }); };
  return run(scene);
}
