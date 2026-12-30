// It rains questions. Every lead holds an umbrella over its crew's share of them and answers what lands on it; the lead above catches the
// rest. You sit underneath, dry, and one question at a time reaches you. Fold an umbrella and feel the difference.
import { mark } from '../markup.js';
import { STILL, TAU, bitmap, clamp, ease, hash, lerp, run, set } from '../scene.js';
import { PAINT } from './crowd.js';

const LEADS = [{ name: 'Docs lead', e: 'antigravity' }, { name: 'Web lead', e: 'claude' }, { name: 'API lead', e: 'codex' }, { name: 'Test lead', e: 'antigravity' }, { name: 'Data lead', e: 'claude' }, { name: 'Release lead', e: 'claude', top: true }];
const TOP = LEADS.length - 1;
const ASK = [['Which port?', '8081'], ['Tabs or spaces?', 'As the repo does'], ['Rename this file?', 'Yes'], ['Is this test flaky?', 'Run it twice more'], ['Which API version?', 'v2'], ['Old icon or new?', 'The new one'], ['Who reviews this?', 'Codex'], ['Skip the slow tests?', 'No, run them'], ['Split the pull request?', 'Yes, in two'], ['A changelog line?', 'Yes, one'], ['Is staging free?', 'After four']];
/** What only you decide. */
const YOURS = [['API lead', 'Keep the old API for 30 days?', ['Keep it', 'Remove it']], ['Test lead', 'Should CHF refunds round the same way?', ['Yes', 'No']], ['Web lead', 'Which country goes first?', ['Germany', 'Japan']]];
const START = 38, words = (n, extra) => (extra ? `<b>${extra} more for you.</b> With no lead there, its questions come to you.` : `<b>${n} questions answered by your leads.</b> One needs you.`);

export const html = `<div class="sw-um"><canvas aria-hidden="true"></canvas>${LEADS.map((l, i) => `<button type="button" class="sw-um__u" aria-pressed="false" data-i="${i}">${mark(l.e)}<span>${l.name}</span></button>`).join('')}
  <div class="sw-um__q card"><small>${YOURS[0][0]} asks you</small><b>${YOURS[0][1]}</b><p>${YOURS[0][2].map((o, i) => `<button type="button"${i ? '' : ' class="go"'}>${o}</button>`).join('')}</p></div><p class="sw-say" role="status">${words(START, 0)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-um'), canvas = el.querySelector('canvas'), names = [...el.querySelectorAll('.sw-um__u')], card = el.querySelector('.sw-um__q'), [from, ask, options] = card.children, says = el.querySelector('.sw-say');
  let W, H, k, tall, roofs = [], ground, you, white, drops = [], streaks = [], next = 0.3, count = 0, answered = START, extra = 0, mine = 0, now = 0, thanks = -9; const open = LEADS.map(() => 1), want = LEADS.map(() => 1), hit = LEADS.map(() => 0);
  const tell = () => { const text = words(answered, extra); if (says.innerHTML !== text) says.innerHTML = text; };
  names.forEach((b, i) => { b.onclick = () => { want[i] = want[i] ? 0 : 1; b.setAttribute('aria-pressed', String(!want[i])); if (want[i] && want.every(Boolean)) extra = 0; else if (STILL && !want[i]) extra += 4; if (STILL) open[i] = want[i]; tell(); if (STILL) scene.redraw(); }; });
  options.addEventListener('click', (e) => { if (!e.target.closest('button') || now - thanks < 2) return; thanks = STILL ? -9 : now; card.dataset.s = 'sent'; const turn = () => { mine = (mine + 1) % YOURS.length; const [who, q, a] = YOURS[mine]; set(from, `${who} asks you`); set(ask, q); [...options.children].forEach((b, i) => set(b, a[i])); card.dataset.s = ''; }; if (STILL) turn(); else { set(from, 'Sent. Everyone who waited is working again.'); setTimeout(turn, 2200); } });
  /** How high a canopy is at x, or nothing beside it. */
  const roof = (i, x) => { const r = roofs[i], w = r.w * open[i], d = Math.abs(x - r.x) / (w / 2 || 1); return d < 1 && open[i] > 0.3 ? r.y - r.h * Math.sqrt(1 - d * d * 0.92) + r.h * 0.28 : null; };
  const under = (x) => { for (let i = 0; i < TOP; i++) { const y = roof(i, x); if (y !== null) return y; } return roof(TOP, x) ?? ground; };
  function umbrella(c, i, t) {
    const r = roofs[i], o = open[i], w = lerp(18 * k, r.w, o), h = lerp(r.h * 1.5, r.h, o), y = r.y + Math.sin(t * 1.1 + i) * 2, n = r.top ? 6 : 4, tint = LEADS[i].e === 'codex' ? '#1f1d1b' : PAINT[LEADS[i].e]; hit[i] = Math.max(0, hit[i] - 0.03);
    c.strokeStyle = '#d8c3a0'; c.lineWidth = (r.top ? 5 : 3.5) * k; c.lineCap = 'round'; c.beginPath(); c.moveTo(r.x, y - h); c.lineTo(r.x, y + r.pole); c.arc(r.x + 7 * k, y + r.pole, 7 * k, Math.PI, 0, true); c.stroke();
    c.fillStyle = tint; c.beginPath(); c.moveTo(r.x - w / 2, y); c.bezierCurveTo(r.x - w / 2, y - h * 1.28, r.x + w / 2, y - h * 1.28, r.x + w / 2, y); for (let j = n; j > 0; j--) { const a = r.x - w / 2 + (w * j) / n, b = r.x - w / 2 + (w * (j - 1)) / n; c.quadraticCurveTo((a + b) / 2, y - 16 * k * o, b, y); } c.fill();
    c.strokeStyle = `rgba(255,255,255,${0.2 + hit[i] * 0.5})`; c.lineWidth = 1.5; for (let j = 1; j < n; j++) { const a = r.x - w / 2 + (w * j) / n; c.beginPath(); c.moveTo(a, y); c.quadraticCurveTo(lerp(a, r.x, 0.25), y - h * 0.62, r.x, y - h * 0.96); c.stroke(); }
    if (o > 0.6) { const s = (r.top ? 42 : 30) * k; c.globalAlpha = (o - 0.6) * 2.5; c.drawImage(white[LEADS[i].e], r.x - s / 2, y - h * 0.62 - s / 2, s, s); c.globalAlpha = 1; }
  }
  /** You, on a bench, with a cup of coffee. */
  function person(c, t) {
    const { x, y } = you, s = k; c.fillStyle = '#7b5b3c'; c.fillRect(x - 62 * s, y - 34 * s, 124 * s, 7 * s); c.fillRect(x - 52 * s, y - 28 * s, 6 * s, 28 * s); c.fillRect(x + 46 * s, y - 28 * s, 6 * s, 28 * s); c.fillRect(x - 62 * s, y - 64 * s, 124 * s, 6 * s); c.fillRect(x - 62 * s, y - 52 * s, 124 * s, 6 * s);
    c.strokeStyle = '#26354f'; c.lineWidth = 13 * s; c.lineCap = c.lineJoin = 'round'; for (const d of [0, 11]) { c.beginPath(); c.moveTo(x - 14 * s, y - 40 * s); c.lineTo(x + (16 + d) * s, y - 41 * s); c.lineTo(x + (18 + d) * s, y - 6 * s); c.stroke(); } c.fillStyle = '#f0ece2'; c.beginPath(); c.ellipse(x + 24 * s, y - 3 * s, 9 * s, 4.5 * s, 0, 0, TAU); c.ellipse(x + 35 * s, y - 3 * s, 9 * s, 4.5 * s, 0, 0, TAU); c.fill();
    c.fillStyle = '#e2b04a'; c.beginPath(); c.roundRect(x - 30 * s, y - 90 * s, 32 * s, 56 * s, 14 * s); c.fill(); c.fillStyle = '#f3c9a4'; c.beginPath(); c.arc(x - 13 * s, y - 106 * s, 15 * s, 0, TAU); c.fill(); c.fillStyle = '#4a2f22'; c.beginPath(); c.arc(x - 16 * s, y - 110 * s, 15.5 * s, Math.PI * 0.75, Math.PI * 1.98); c.fill();
    c.strokeStyle = '#c9962f'; c.lineWidth = 9 * s; c.beginPath(); c.moveTo(x - 16 * s, y - 78 * s); c.lineTo(x - 2 * s, y - 60 * s); c.lineTo(x + 15 * s, y - 68 * s); c.stroke(); c.fillStyle = '#fff'; c.beginPath(); c.roundRect(x + 12 * s, y - 82 * s, 13 * s, 15 * s, 3 * s); c.fill(); c.strokeStyle = 'rgba(255,255,255,.6)'; c.lineWidth = 1.6; for (const d of [0, 6]) { c.beginPath(); for (let i = 0; i < 9; i++) c.lineTo(x + (15 + d) * s + Math.sin(i * 0.9 + t * 2 + d) * 2.4, y - (86 + i * 2.4) * s); c.stroke(); }
  }
  function pill(c, x, y, text, good, o) { c.globalAlpha = o; c.font = `500 ${tall ? 12 : 13.5}px Inter, sans-serif`; const w = c.measureText(text).width + 20, a = clamp(x, w / 2 + 4, W - w / 2 - 4); c.fillStyle = good ? '#2f9a66' : '#f4f6fa'; c.beginPath(); c.roundRect(a - w / 2, y - 13, w, 26, 13); c.fill(); c.fillStyle = good ? '#fff' : '#1c2636'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(text, a, y + 0.5); c.globalAlpha = 1; }
  const scene = { el, canvas, still: 6, threshold: 0.25,
    async layout(w, h, phone, dpr) {
      W = w; H = h; tall = phone; k = phone ? 0.7 : clamp(H / 590, 0.84, 1); ground = H - 34 * k; you = { x: W / 2 - (phone ? 0 : 88 * k), y: ground }; const span = phone ? W * 0.8 : Math.min(W * 0.93, 1720), wide = phone ? span / 3 * 1.02 : Math.min(236, span / 5 - 26);
      roofs = LEADS.map((l, i) => (l.top ? { x: W / 2, y: H * (phone ? 0.5 : 0.535), w: phone ? 300 : 580, h: phone ? 78 : 98, pole: phone ? 40 : 46, top: true } : { x: W / 2 + (i - 2) * (phone ? span / 2.6 : span / 5), y: H * (phone ? 0.235 : 0.23) + Math.abs(i - 2) * (phone ? 10 : 12), w: wide, h: phone ? 44 : 62, pole: phone ? 26 : 38 }));
      white = Object.fromEntries(await Promise.all(['claude', 'codex', 'antigravity'].map(async (e) => [e, await bitmap(e, 80 * dpr, '#ffffff')]))); streaks = Array.from({ length: Math.round(W / 6) }, (_, i) => ({ x: hash(i, 1) * W, v: 420 + hash(i, 2) * 260, at: hash(i, 3), l: 10 + hash(i, 4) * 14 }));
      names.forEach((n, i) => { const r = roofs[i]; n.hidden = r.x < -10 || r.x > W + 10; n.style.width = `${r.w}px`; n.style.height = `${r.h + r.pole + 30}px`; n.style.transform = `translate(${(r.x - r.w / 2).toFixed(1)}px, ${(r.y - r.h).toFixed(1)}px)`; });
    },
    frame(c, t, dt) {
      now = t; open.forEach((o, i) => { open[i] = STILL ? want[i] : lerp(o, want[i], 1 - Math.exp(-dt * 7)); });
      c.fillStyle = 'rgba(255,255,255,.12)'; c.fillRect(0, ground, W, 2); c.strokeStyle = 'rgba(190,212,240,.4)'; c.lineWidth = 1.3; c.beginPath(); const marksAt = [];
      for (const s of streaks) { const end = under(s.x), y = ((t * s.v + s.at * (H + 200)) % (H + 200)) - 40; if (y < end) { c.moveTo(s.x, y - s.l); c.lineTo(s.x, Math.min(y, end)); } else if (y < end + 34) marksAt.push([s.x, end, (y - end) / 34]); } c.stroke();
      c.strokeStyle = 'rgba(200,220,245,.55)'; for (const [x, y, u] of marksAt) { c.globalAlpha = 1 - u; c.beginPath(); c.moveTo(x - 2 - u * 5, y - u * 5); c.lineTo(x - 3 - u * 7, y - 2 - u * 6); c.moveTo(x + 2 + u * 5, y - u * 5); c.lineTo(x + 3 + u * 7, y - 2 - u * 6); c.stroke(); } c.globalAlpha = 1;
      person(c, t); umbrella(c, TOP, t); for (let i = 0; i < TOP; i++) umbrella(c, i, t);
      const shut = want.some((v) => !v); if (!shut && extra) { extra = 0; tell(); }
      if (!STILL && t > next) { next = t + (tall ? 1.1 : 0.62); const i = tall ? 1 + (count % 3) : (count * 3) % 5, [q, a] = ASK[count % ASK.length]; drops.push({ i, q, a, x: roofs[i].x + (hash(count, 6) - 0.5) * roofs[i].w * 0.6, y: -20, far: count % 6 === 4, s: 'fall', at: t }); count += 1; }
      if (STILL) { [[1, 0], [2, 3], [3, 5], [0, 9], [4, 2]].forEach(([i, n]) => { if (tall && (i === 0 || i === 4)) return; const r = roofs[i]; pill(c, r.x, 26 + n * 2, ASK[n][0], false, 1); }); return; }
      // A question lands on its lead's umbrella and rolls off as an answer; a harder one rolls on to the lead above. With no umbrella it falls to you.
      drops = drops.filter((d) => {
        const age = t - d.at; if (d.s === 'fall') {
          d.y += (tall ? 150 : 190) * dt; const y = roof(d.i, d.x); if (y !== null && d.y > y - 14) { hit[d.i] = 1; d.s = d.far ? 'on' : 'done'; d.at = t; d.y = y - 14; if (!d.far) { answered += 1; tell(); } } else if (y === null && d.y > roofs[d.i].y) { d.s = 'you'; d.at = t; }
          pill(c, d.x, d.y, d.q, false, clamp(age * 4)); return true;
        }
        if (d.s === 'on') { const u = age / 1.1, b = roof(TOP, W / 2 + (d.i - 2) * 60); if (u >= 1) { d.x = W / 2 + (d.i - 2) * 60; if (b === null) { d.s = 'you'; d.at = t; return true; } d.y = b - 14; d.i = TOP; d.s = 'done'; d.at = t; hit[TOP] = 1; answered += 1; tell(); return true; } const side = Math.sign(W / 2 - roofs[d.i].x) || 1, mid = [roofs[d.i].x + side * roofs[d.i].w * 0.56, roofs[d.i].y + 10], end = [W / 2 + (d.i - 2) * 60, (b ?? roofs[TOP].y) - 14], v = ease(u); pill(c, (1 - v) ** 2 * d.x + 2 * v * (1 - v) * mid[0] + v * v * end[0], (1 - v) ** 2 * d.y + 2 * v * (1 - v) * mid[1] + v * v * end[1], d.q, false, 1); return true; }
        if (d.s === 'you') { const u = age / 1.2; if (u >= 1) { extra += 1; tell(); return false; } const v = ease(u), end = [card.offsetLeft + card.offsetWidth / 2, card.offsetTop + 10]; pill(c, lerp(d.x, end[0], v), lerp(d.y, end[1], v), d.q, false, clamp((1 - u) * 5)); return true; }
        const u = age / 1.5; if (u >= 1) return false; const dir = d.x < roofs[d.i].x ? -1 : 1; pill(c, d.x + dir * ease(u) * 34, d.y + u * u * 22, `✓ ${d.a}`, true, clamp((1 - u) * 3)); return true;
      });
    } };
  return run(scene);
}
