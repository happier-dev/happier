// One night as a lake. A notification falls in and makes a ring as loud as its tone; in your quiet hours it goes under without one and keeps
// glowing. Drag the two posts to choose the hours, and see what wakes you.
import { STILL, TAU, clamp, ease, hash, press, run, set } from '../scene.js';

/** From six in the evening to noon, in hours. */
const FROM = 18, TO = 36, LAP = 26;
const FALLS = [
  [18.6, 0, 'Claude finished the search page.'], [19.5, 1, 'A Codex session asks to run a migration.'], [20.9, 0, 'The nightly tests started.'], [21.8, 0, 'Antigravity finished the invoices.'], [23.6, 0, 'A Bot wrote the evening report.'], [24.8, 0, 'Claude finished the retries.'], [26.23, 1, 'A Codex session asks to run a migration at 2 in the morning.'], [27.6, 0, 'The backup is done.'], [29.1, 0, 'Codex reviewed three changes.'], [30.6, 0, 'The preview is ready.'], [32.2, 1, 'Claude asks which name you like better.'], [33.6, 0, 'The docs site is live.'], [34.9, 0, 'OpenCode finished its task.'],
];
const CHANNELS = [
  ['Notifications on your phone', 'Urgent tone', 'Not sent, waits in your Inbox'], ['Lock-screen Live Activity', 'Updates', 'Updates silently'], ['Home Screen widgets', 'Updates', 'Updates silently'],
  ['App badge', 'Counts', 'Keeps counting'], ['Desktop notch', 'Shows', 'Keeps showing'], ['Webhooks', 'Delivered', 'Delivered'],
];
const hour = (h) => `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`, place = (h) => (h - FROM) / (TO - FROM);
const NIGHT = 26.23, DAY = 19.5;

export const html = `<div class="qh"><div class="qh__now"><p class="qh__t tnum" data-clock>02:14</p><p class="qh__e" aria-live="off"><b data-what>A Codex session asks to run a migration at 2 in the morning.</b><span data-how>Not sent. It waits in your Inbox.</span></p></div>
  <div class="qh__w"><canvas aria-hidden="true"></canvas>${[['Quiet from', 23], ['Quiet until', 31.5]].map(([name, h], i) => `<button type="button" class="qh__p" role="slider" aria-label="${name}" aria-valuemin="${FROM}" aria-valuemax="${TO}" aria-valuenow="${h}" aria-valuetext="${hour(h)}" style="left:${(place(h) * 100).toFixed(2)}%" data-i="${i}"><span class="tnum">${hour(h)}</span></button>`).join('')}</div>
  <div class="qh__b"><p class="qh__i"><b class="tnum" data-count>3</b> waiting in your Inbox, <b class="tnum" data-rang>2</b> that rang</p><div class="ed-seg" role="group" aria-label="Time of day"><button type="button" aria-pressed="false">Daytime</button><button type="button" aria-pressed="true">Quiet hours</button></div></div>
  <ul class="qh__c">${CHANNELS.map(([name, , night]) => `<li><b>${name}</b><span>${night}</span></li>`).join('')}</ul>
  <dl class="qh__s"><div><dt>Quiet hours</dt><dd>Alerts stay silent in these windows. Live surfaces keep updating.</dd></div><div><dt>Weeknights</dt><dd>Mon to Fri · 23:00 to 07:30 · Amsterdam</dd></div><div><dt>Weekends</dt><dd>Sat and Sun · 00:30 to 09:30 · Amsterdam</dd></div><div><dt>Sounds</dt><dd><b>Urgent</b> for permission requests and questions. <b>Soft</b> for everything else: finished turns, started sessions, tasks.</dd></div></dl></div>`;

export function mount(host) {
  const el = host.querySelector('.qh'), water = el.querySelector('.qh__w'), posts = [...el.querySelectorAll('.qh__p')], [clock, what, how, count, rang] = ['clock', 'what', 'how', 'count', 'rang'].map((k) => el.querySelector(`[data-${k}]`)), modes = [...el.querySelectorAll('.ed-seg button')], rows = [...el.querySelectorAll('.qh__c li')], says = rows.map((li) => li.querySelector('span'));
  const quiet = [23, 31.5]; let W = 0, H = 0, now = 0, base = 0, drag = -1, wasNight = null;
  const isQuiet = (h) => h >= quiet[0] && h < quiet[1], at = () => FROM + (((now + base) % LAP) / LAP) * (TO - FROM);
  const post = (i, h) => { quiet[i] = i ? clamp(h, quiet[0] + 2, TO - 0.5) : clamp(h, FROM + 0.5, quiet[1] - 2); const p = posts[i]; p.style.left = `${(place(quiet[i]) * 100).toFixed(2)}%`; p.firstElementChild.textContent = hour(quiet[i]); p.setAttribute('aria-valuenow', quiet[i]); p.setAttribute('aria-valuetext', hour(quiet[i])); wasNight = null; scene.redraw(); };
  posts.forEach((p, i) => {
    p.onpointerdown = (e) => { drag = i; p.setPointerCapture(e.pointerId); }; p.onpointerup = p.onpointercancel = () => { drag = -1; };
    p.onpointermove = (e) => { if (drag !== i) return; const r = water.getBoundingClientRect(); post(i, Math.round((FROM + ((e.clientX - r.left) / r.width) * (TO - FROM)) * 2) / 2); };
    p.onkeydown = (e) => { const step = { ArrowRight: 0.5, ArrowUp: 0.5, ArrowLeft: -0.5, ArrowDown: -0.5 }[e.key]; if (step) { e.preventDefault(); post(i, quiet[i] + step); } };
  });
  modes.forEach((b, i) => { b.onclick = () => { const h = i ? NIGHT : DAY; base = ((h + 0.35 - FROM) / (TO - FROM)) * LAP - (now % LAP) + LAP; scene.redraw(); }; });
  const scene = {
    el, canvas: water.querySelector('canvas'), threshold: 0.15, still: (place(NIGHT) + 0.02) * LAP,
    layout(w, h) { W = w; H = h; },
    frame(c, t) {
      now = t; const h = at(), top = H * 0.36, x = (v) => place(v) * W, [a, b] = quiet.map(x), scale = W < 820 ? 0.62 : 1;
      // Evening on the left, morning on the right, and your night between the two posts.
      const g = c.createLinearGradient(0, 0, W, 0); g.addColorStop(0, '#6a4466'); g.addColorStop(clamp(a / W), '#1c2150'); g.addColorStop(clamp((a + b) / 2 / W), '#11163a'); g.addColorStop(clamp(b / W), '#2b3368'); g.addColorStop(1, '#d08e6c'); c.fillStyle = g; c.fillRect(0, 0, W, H);
      const shade = c.createLinearGradient(0, top, 0, H); shade.addColorStop(0, 'rgba(9,12,36,.12)'); shade.addColorStop(1, 'rgba(9,12,36,.62)'); c.fillStyle = shade; c.fillRect(0, top, W, H);
      const sky = c.createLinearGradient(0, 0, 0, top); sky.addColorStop(0, '#11143a'); sky.addColorStop(1, 'rgba(17,20,58,0)'); c.fillStyle = sky; c.fillRect(0, 0, W, top); const low = c.createLinearGradient(0, H * 0.72, 0, H); low.addColorStop(0, 'rgba(17,20,58,0)'); low.addColorStop(1, '#11143a'); c.fillStyle = low; c.fillRect(0, H * 0.72, W, H);
      for (let i = 0; i < 90; i++) { const sx = hash(i, 1) * W, dim = clamp((sx - a) / 90) * clamp((b - sx) / 90); if (dim > 0) { c.fillStyle = `rgba(255,255,255,${(dim * (0.25 + 0.5 * hash(i, 4)) * (0.75 + 0.25 * Math.sin(t * 1.3 + i))).toFixed(3)})`; c.fillRect(sx, hash(i, 2) * top * 0.86, 1.7, 1.7); } }
      const mx = (a + b) / 2, my = top * 0.42; c.fillStyle = '#f3ead2'; c.beginPath(); c.arc(mx, my, 21, 0.6, 5.1, false); c.arc(mx + 10.4, my - 6.6, 17.4, 4.62, 1.09, true); c.fill();
      for (let i = 0; i < 26; i++) { const wy = top + 6 + i * i * 0.4 * scale + i * 3, half = (14 + i * 3.2) * (0.6 + 0.4 * Math.sin(t * 1.1 + i * 1.7)); if (wy > H * 0.86) break; c.fillStyle = `rgba(243,234,210,${(0.3 - i * 0.011).toFixed(3)})`; c.fillRect(mx - half + Math.sin(t + i) * 5, wy, half * 2, 1.6); }
      // The water itself: short glints, calm at the far shore and longer close by.
      for (let i = 0; i < W / 9; i++) { const k = hash(i, 11) ** 1.5, wy = top + 10 + k * (H * 0.92 - top), wx = ((hash(i, 12) * (W + 80) + t * (2 + k * 9)) % (W + 80)) - 40, long = 7 + k * 40; c.fillStyle = `rgba(255,255,255,${(0.05 + 0.07 * (0.5 + 0.5 * Math.sin(t * 0.8 + i * 2.1))).toFixed(3)})`; c.fillRect(wx, wy, long, 1.3); }
      c.strokeStyle = 'rgba(255,255,255,.12)'; c.beginPath(); c.moveTo(0, top); c.lineTo(W, top); c.stroke();
      // What fell, and what it did.
      let last = null, kept = 0, loud = 0; const second = LAP / (TO - FROM);
      FALLS.forEach(([v, urgent, text], i) => {
        const since = (h - v) * second, still = isQuiet(v), px = x(v), py = top + (0.16 + hash(i, 6) * 0.42) * (H - top); if (since > 0) { last = [v, urgent, text, still]; still ? kept++ : loud++; } if (since < -0.6) return;
        const hue = urgent ? '255,196,102' : '214,226,255';
        if (since < 0) { const k = 1 + since / 0.6; c.fillStyle = `rgba(${hue},${k.toFixed(2)})`; c.beginPath(); c.arc(px, py - (1 - k) * (1 - k) * 190, 4 * scale, 0, TAU); c.fill(); return; }
        if (still) { const glow = 11 + 3 * Math.sin(t * 1.4 + i); c.fillStyle = `rgba(${hue},.12)`; c.beginPath(); c.ellipse(px, py + 8, glow * 2.4 * scale, glow * scale, 0, 0, TAU); c.fill(); c.fillStyle = `rgba(${hue},.72)`; c.beginPath(); c.ellipse(px, py + 8, 4.6 * scale, 2.8 * scale, 0, 0, TAU); c.fill(); return; }
        const R = (urgent ? 250 : 116) * scale; for (let ring = 0; ring < (urgent ? 5 : 3); ring++) { const k = (since - ring * 0.34) / 3.4; if (k <= 0 || k >= 1) continue; const r2 = R * ease(k ** 0.7); c.strokeStyle = `rgba(${hue},${((1 - k) * 0.85).toFixed(3)})`; c.lineWidth = urgent ? 2.6 : 1.8; c.beginPath(); c.ellipse(px, py, r2, r2 * 0.3, 0, 0, TAU); c.stroke(); }
        c.fillStyle = `rgba(${hue},.28)`; c.beginPath(); c.ellipse(px, py, 4 * scale, 2 * scale, 0, 0, TAU); c.fill();
      });
      c.fillStyle = 'rgba(255,255,255,.5)'; c.fillRect(x(h) - 0.5, top - 7, 1, 14);
      const night = isQuiet(h); set(clock, last && (h - last[0]) * second < 1.6 ? hour(last[0]) : hour(Math.floor(h * 6) / 6)); set(what, last ? last[2] : 'The evening starts.'); set(how, !last ? 'Your phone is listening for you.' : last[3] ? 'Not sent. It waits in your Inbox.' : last[1] ? 'Your phone rings with the Urgent tone.' : 'Your phone plays the Soft tone.'); set(count, String(kept)); set(rang, String(loud));
      if (night !== wasNight) { wasNight = night; press(modes, night ? 1 : 0); rows.forEach((li, i) => { li.toggleAttribute('data-night', night && CHANNELS[i][1] !== CHANNELS[i][2]); set(says[i], CHANNELS[i][night ? 2 : 1]); }); }
    },
  };
  run(scene);
}
