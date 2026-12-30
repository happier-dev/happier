// A phone that buzzes, and a baby asleep beside it. At the hour you choose a glass comes down over the phone: it still rings, but
// nobody hears it, and everything that arrives piles up inside. In the morning the glass lifts. Drag the two hours; before and after
// them, the baby wakes up.
import { facts } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, lerp, run } from '../scene.js';

/** From six in the evening to noon, in hours. */
const FROM = 18, TO = 36, LAP = 30, SPAN = TO - FROM;
const FALLS = [
  [18.6, 0, 'Claude finished the search page.'], [19.5, 1, 'A Codex session asks to run a migration.'], [21.4, 0, 'Antigravity finished the invoices.'], [23.6, 0, 'A Bot wrote the evening report.'], [24.8, 0, 'Claude finished the retries.'], [26.23, 1, 'A Codex session asks to run a migration.'],
  [27.6, 0, 'The backup is done.'], [29.1, 0, 'Codex reviewed three changes.'], [30.6, 0, 'The preview is ready.'], [32.4, 1, 'Claude asks which name you like better.'], [34.2, 0, 'The docs site is live.'],
];
const HOW = ['Not sent. It waits in your Inbox.', 'Your phone rings with the Urgent tone.', 'Your phone plays the Soft tone.'], EVENING = 'The evening starts. Your phone is listening for you.', NIGHT = 26.23;
const hour = (h) => `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`, place = (h) => (h - FROM) / SPAN, line = ([v, , text], how) => `<b class="tnum">${hour(v)}</b> <b>${text}</b> ${how}`;

export const html = `<div class="qh"><canvas aria-hidden="true"></canvas>
  <p class="qh__e ed-reserve"><span aria-live="off">${line(FALLS[5], HOW[0])}</span>${reserveHTML([line(FALLS[5], HOW[1])])}</p>
  <div class="qh__w"><i class="qh__q"></i><i class="qh__n"></i>${[['Quiet from', 23], ['Quiet until', 31.5]].map(([name, h], i) => `<button type="button" class="qh__p" role="slider" aria-label="${name}" aria-valuemin="${FROM}" aria-valuemax="${TO}" aria-valuenow="${h}" aria-valuetext="${hour(h)}" style="left:${(place(h) * 100).toFixed(2)}%"><span class="tnum">${hour(h)}</span></button>`).join('')}</div>
  ${facts([['Silent', 'Notifications on your phone. Not sent, each one waits in your Inbox.'], ['Still up to date', 'Your Live Activity, Home Screen widgets, app badge and desktop notch, without a sound. Webhooks are delivered as always.'], ['Several windows a week', 'Mon to Fri 23:00 to 07:30, Sat and Sun 00:30 to 09:30, in your own time zone, such as Amsterdam.'], ['Two tones by day', 'Urgent for permission requests and questions. Soft for finished turns, started sessions and tasks.']])}</div>`;

export function mount(host) {
  const el = host.querySelector('.qh'), track = el.querySelector('.qh__w'), band = el.querySelector('.qh__q'), needle = el.querySelector('.qh__n'), posts = [...el.querySelectorAll('.qh__p')], says = el.querySelector('.qh__e > span');
  const quiet = [23, 31.5]; let W = 0, H = 0, k = 1, now = 0, base = 0, drag = -1, told = '', glass = 0, wake = 0;
  const isQuiet = (h) => h >= quiet[0] && h < quiet[1], at = () => FROM + ((((now + base) % LAP) + LAP) % LAP / LAP) * SPAN;
  const strip = () => { band.style.left = `${place(quiet[0]) * 100}%`; band.style.right = `${100 - place(quiet[1]) * 100}%`; };
  const post = (i, h) => { quiet[i] = i ? clamp(h, quiet[0] + 2, TO - 0.5) : clamp(h, FROM + 0.5, quiet[1] - 2); const p = posts[i]; p.style.left = `${(place(quiet[i]) * 100).toFixed(2)}%`; p.firstElementChild.textContent = hour(quiet[i]); p.setAttribute('aria-valuenow', quiet[i]); p.setAttribute('aria-valuetext', hour(quiet[i])); strip(); scene.redraw(); };
  const hourAt = (e) => { const r = track.getBoundingClientRect(); return clamp(FROM + ((e.clientX - r.left) / r.width) * SPAN, FROM, TO - 0.1); };
  posts.forEach((p, i) => {
    p.onpointerdown = (e) => { drag = i; p.setPointerCapture(e.pointerId); }; p.onpointerup = p.onpointercancel = () => { drag = -1; };
    p.onpointermove = (e) => { if (drag === i) post(i, Math.round(hourAt(e) * 2) / 2); }; p.onclick = (e) => e.stopPropagation();
    p.onkeydown = (e) => { const step = { ArrowRight: 0.5, ArrowUp: 0.5, ArrowLeft: -0.5, ArrowDown: -0.5 }[e.key]; if (step) { e.preventDefault(); post(i, quiet[i] + step); } };
  });
  track.onclick = (e) => { base += (place(hourAt(e)) - place(at())) * LAP; scene.redraw(); };
  const box = (c, x, y, w, h, fill, r = 0) => { c.fillStyle = fill; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); };
  /** A baby in a cradle. `up` is how much of it is awake: eyes open, fists up, and you know the rest. */
  function baby(c, x, y, up, t) {
    const line = (fill, width) => { c.strokeStyle = fill; c.lineWidth = width; c.lineCap = 'round'; }, breath = Math.sin(t * 1.5) * 2 * (1 - up); c.save(); c.translate(x, y); c.scale(k, k);
    c.fillStyle = 'rgba(0,0,0,.22)'; c.beginPath(); c.ellipse(0, 0, 118, 7, 0, 0, TAU); c.fill(); c.rotate(STILL ? 0 : Math.sin(t * (up > 0.4 ? 10 : 1.15)) * (up > 0.4 ? 0.022 : 0.045));
    line('#a5683a', 9); c.beginPath(); c.arc(0, -176, 172, Math.PI * 0.3, Math.PI * 0.7); c.stroke(); for (const s of [-1, 1]) { c.beginPath(); c.moveTo(s * 62, -14); c.lineTo(s * 56, -40); c.stroke(); }
    c.fillStyle = '#c98d57'; c.beginPath(); c.arc(-58, -74, 62, Math.PI * 0.93, Math.PI * 1.72); c.lineTo(-58, -74); c.closePath(); c.fill(); line('#a5683a', 5); c.beginPath(); c.arc(-58, -74, 62, Math.PI * 0.93, Math.PI * 1.72); c.stroke();
    if (up > 0.25) { line('#f3c6a5', 11); for (const s of [0, 1]) { c.beginPath(); c.moveTo(-14 + s * 30, -84); c.lineTo(-8 + s * 34, -84 - 34 * up + Math.sin(t * 17 + s * 2) * 5); c.stroke(); } }
    c.fillStyle = '#fff'; c.beginPath(); c.ellipse(-56, -78, 42, 18, 0, 0, TAU); c.fill(); c.save(); c.translate(-54, -98 - up * 8); c.rotate(-0.12 + 0.12 * up); c.fillStyle = '#f3c6a5'; c.beginPath(); c.arc(0, 0, 29, 0, TAU); c.fill(); c.beginPath(); c.arc(29, 3, 6, 0, TAU); c.fill(); line('#8a5230', 3.5); c.beginPath(); c.moveTo(-3, -28); c.quadraticCurveTo(6, -44, 13, -34); c.stroke();
    c.fillStyle = 'rgba(232,110,96,.4)'; for (const s of [-1, 1]) { c.beginPath(); c.arc(s * 16, 8, 6, 0, TAU); c.fill(); }
    if (up > 0.4) { c.fillStyle = '#2a1712'; for (const s of [-1, 1]) { c.beginPath(); c.arc(s * 11, -5, 3.6, 0, TAU); c.fill(); } line('#8a5230', 2.6); for (const s of [-1, 1]) { c.beginPath(); c.moveTo(s * 17, -16); c.lineTo(s * 7, -13); c.stroke(); } c.fillStyle = '#7d2222'; c.beginPath(); c.ellipse(0, 13, 9, 8 * up, 0, 0, TAU); c.fill(); c.fillStyle = '#f08a86'; c.beginPath(); c.ellipse(0, 17, 5, 3, 0, 0, TAU); c.fill(); c.fillStyle = '#9fd4f2'; if (!STILL) for (let i = 0; i < 4; i++) { const p = (t * 1.5 + i / 4) % 1, s = i % 2 ? 1 : -1; c.beginPath(); c.arc(s * (17 + p * 22), -4 - Math.sin(p * Math.PI) * 14 + p * 20, 3.4 * (1 - p * 0.5), 0, TAU); c.fill(); } }
    else { line('#6b3a22', 2.8); for (const s of [-1, 1]) { c.beginPath(); c.arc(s * 11, -6, 6, 0.25, Math.PI - 0.25); c.stroke(); } c.fillStyle = '#7fc4e8'; c.beginPath(); c.ellipse(0, 12, 9, 7, 0, 0, TAU); c.fill(); line('#fff', 2.4); c.beginPath(); c.arc(0, 13, 4, 0, TAU); c.stroke(); }
    c.restore();
    c.fillStyle = '#8fa2ff'; c.beginPath(); c.moveTo(-26, -60); c.bezierCurveTo(-28, -104 - breath, 26, -112 - breath, 96, -84); c.lineTo(96, -60); c.closePath(); c.fill(); c.fillStyle = '#c9d2ff'; for (const [dx, dy] of [[2, -86], [26, -92], [50, -86], [74, -80], [14, -74], [40, -74], [64, -70]]) { c.beginPath(); c.arc(dx, dy - breath * 0.6, 3.4, 0, TAU); c.fill(); }
    c.fillStyle = '#e3b57c'; c.beginPath(); c.moveTo(-104, -72); c.lineTo(104, -72); c.quadraticCurveTo(98, -30, 72, -30); c.lineTo(-72, -30); c.quadraticCurveTo(-98, -30, -104, -72); c.fill(); line('#c98d57', 3); for (let i = 0; i < 3; i++) { c.beginPath(); c.moveTo(-96 + i * 6, -60 + i * 11); c.lineTo(96 - i * 6, -60 + i * 11); c.stroke(); } line('#c98d57', 8); c.beginPath(); c.moveTo(-104, -72); c.lineTo(104, -72); c.stroke(); c.restore();
    if (up < 0.2) for (let i = 0; i < 3; i++) { const p = (t / 3.6 + i / 3) % 1; c.globalAlpha = Math.sin(p * Math.PI) * 0.8; c.fillStyle = '#fff'; c.font = `600 ${(12 + p * 12) * k}px Inter, system-ui, sans-serif`; c.fillText('z', x - (16 - p * 26) * k, y - (128 + p * 62) * k); } c.globalAlpha = 1;
  }
  const scene = {
    el, canvas: el.querySelector('canvas'), threshold: 0.15, still: (place(NIGHT) + 0.012) * LAP,
    layout(w, h, phone) { W = w; H = h; k = phone ? 0.62 : clamp(w / 1500, 0.86, 1); strip(); },
    frame(c, t, dt) {
      now = t; const h = at(), night = isQuiet(h), second = LAP / SPAN, floor = H - 74 * k, X = W * (W < 820 ? 0.36 : 0.44), dark = clamp(h < 24 ? (h - 19) / 2.5 : (32 - h) / 2.5); needle.style.left = `${place(h) * 100}%`;
      glass += ((night ? 1 : 0) - glass) * (STILL ? 1 : 1 - Math.exp(-dt * 5.5));
      // The window, and the light of the hour in the room
      const g = c.createLinearGradient(0, 0, 0, floor); g.addColorStop(0, '#11143a'); g.addColorStop(1, `rgba(${lerp(170, 34, dark) | 0},${lerp(104, 38, dark) | 0},${lerp(112, 92, dark) | 0},1)`); c.fillStyle = g; c.fillRect(0, 0, W, floor);
      for (let i = 0; i < W / 16; i++) { c.globalAlpha = dark * (0.25 + 0.55 * hash(i, 4)) * (0.75 + 0.25 * Math.sin(t * 1.3 + i)); c.fillStyle = '#fff'; c.fillRect(hash(i, 1) * W, hash(i, 2) * floor * 0.7, 1.8, 1.8); } c.globalAlpha = 1;
      const m = place(h), mx = W * (0.08 + m * 0.84), my = floor * (0.42 - 0.26 * Math.sin(m * Math.PI)); c.globalAlpha = dark; c.fillStyle = '#f3ead2'; c.beginPath(); c.arc(mx, my, 21, 0.6, 5.1, false); c.arc(mx + 10.4, my - 6.6, 17.4, 4.62, 1.09, true); c.fill(); c.globalAlpha = 1;
      box(c, 0, floor, W, H - floor, '#4a2f3c'); box(c, 0, floor, W, 5, '#7d5363'); box(c, 0, floor + 5, W, 5, '#3a2430');
      // What arrived: how loud it is now, and what waits under the glass
      let last = null, loud = 0, urgentNow = 0, kept = []; FALLS.forEach(([v, urgent, text], i) => { const s = (h - v) * second; if (s < 0) return; const still = isQuiet(v); last = [v, urgent, text, still]; if (still) kept.push([i, urgent, s]); if (s < 2.6) { loud = (1 - s / 2.6) * (still ? 0.8 : 1); urgentNow = urgent; } });
      const ringing = loud > 0, shut = glass > 0.6; wake += ((ringing && !shut ? 1 : 0) - wake) * (STILL ? 1 : 1 - Math.exp(-dt * (ringing && !shut ? 14 : 2)));
      const hue = urgentNow ? '255,190,96' : '190,206,255', py = floor - 78 * k;
      if (ringing) for (let i = 0; i < (shut ? 4 : 9); i++) { const p = ((t * (urgentNow ? 1.1 : 0.75) + i / (shut ? 4 : 9)) % 1), R = (shut ? 40 + p * 74 : 60 + p * Math.max(W * 0.62, 420)) * (shut ? k : 1); c.strokeStyle = `rgba(${hue},${((1 - p) * loud * (shut ? 0.75 : 0.6)).toFixed(3)})`; c.lineWidth = urgentNow ? 4 : 2.4; c.beginPath(); c.arc(X, py, R, Math.PI * 1.02, -Math.PI * 0.02); c.stroke(); }
      const jump = ringing && !STILL ? Math.abs(Math.sin(t * 34)) * loud * (urgentNow ? 7 : 3.5) * k : 0, tilt = ringing && !STILL ? Math.sin(t * 41) * loud * (urgentNow ? 0.07 : 0.03) : 0;
      // Everything that waits: a pile of small cards round the phone, straightened out when the glass is gone
      const pile = (front) => kept.forEach(([i, urgent, s], n) => { if ((n % 2 === 0) !== front) return; const side = n % 2 ? 1 : -1, row = Math.floor(n / 2), fall = STILL ? 1 : ease(s / 0.5), x = X + side * (40 + row * 5) * k + (hash(i, 2) - 0.5) * 16 * k, y = lerp(py - 60 * k, floor - (8 + row * 13) * k, fall); c.save(); c.translate(x, y); c.rotate((hash(i, 3) - 0.5) * 0.5 * glass); box(c, -27 * k, -7 * k, 54 * k, 14 * k, urgent ? '#ffd08a' : '#f4f1ff', 4 * k); box(c, -21 * k, -2 * k, (urgent ? 30 : 24) * k, 3 * k, 'rgba(30,24,60,.5)', 2); c.restore(); });
      pile(false);
      c.save(); c.translate(X, floor - 3 - jump); c.rotate(tilt); box(c, -29 * k, -124 * k, 58 * k, 124 * k, '#0c0c12', 12 * k); box(c, -25 * k, -120 * k, 50 * k, 116 * k, ringing ? `rgb(${urgentNow ? '120,82,48' : '58,68,128'})` : '#3a4488', 9 * k); box(c, -9 * k, -116 * k, 18 * k, 5 * k, '#0c0c12', 3 * k); if (ringing) { box(c, -21 * k, -92 * k, 42 * k, 24 * k, '#f4f1ff', 5 * k); box(c, -16 * k, -86 * k, 24 * k, 3.4 * k, '#3a3558', 2); box(c, -16 * k, -79 * k, 30 * k, 3.4 * k, '#9a94b8', 2); } else if (kept.length) { c.fillStyle = '#fff'; c.font = `600 ${25 * k}px Inter, system-ui, sans-serif`; c.textAlign = 'center'; c.fillText(String(kept.length), 0, -54 * k); c.textAlign = 'left'; } c.restore();
      pile(true);
      // The glass, on its way down or up
      const up = (1 - glass) * (floor + 40), gw = 112 * k, gh = 236 * k; if (glass > 0.01) { c.save(); c.translate(X, floor - up); const path = () => { c.beginPath(); c.moveTo(-gw, 0); c.lineTo(-gw, -gh + gw); c.arc(0, -gh + gw, gw, Math.PI, 0); c.lineTo(gw, 0); c.closePath(); }; path(); c.fillStyle = 'rgba(200,220,255,.09)'; c.fill(); c.strokeStyle = 'rgba(226,236,255,.75)'; c.lineWidth = 2.5; c.stroke(); c.strokeStyle = 'rgba(255,255,255,.55)'; c.lineWidth = 7 * k; c.lineCap = 'round'; c.beginPath(); c.arc(0, -gh + gw, gw - 16 * k, Math.PI * 1.08, Math.PI * 1.34); c.stroke(); c.beginPath(); c.moveTo(-gw + 16 * k, -gh + gw + 12 * k); c.lineTo(-gw + 16 * k, -gh + gw + 46 * k); c.stroke(); c.fillStyle = 'rgba(226,236,255,.85)'; c.beginPath(); c.arc(0, -gh - 12 * k, 12 * k, 0, TAU); c.fill(); box(c, -gw - 7 * k, -5, (gw + 7 * k) * 2, 8, 'rgba(226,236,255,.6)', 4); c.restore(); }
      baby(c, X + (W < 820 ? 205 : 330) * k + (W < 820 ? 50 : 30), floor + 2, clamp(wake * 1.4), t);
      const words = last ? line(last, HOW[last[3] ? 0 : last[1] ? 1 : 2]) : EVENING; if (told !== words) { told = words; says.innerHTML = words; }
    },
  };
  run(scene);
}
