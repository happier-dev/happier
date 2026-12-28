// A telephone exchange from edge to edge: what can go wrong comes in at the top, every place you can be told is at the bottom, and you
// plug the cables. A check may fail many times in a night; through each cable goes one message. Your own deploys have no cable at all.
import { MARKS } from '../../engines/marks-r11.js';
import { STILL, TAU, clamp, ease, hash, isDark, lerp, press, run, set } from '../scene.js';
import { box, dot } from './paint.js';

const CHECKS = [
  { name: 'Checkout', what: 'is slow', to: [0, 1, 4], failed: 14 },
  { name: 'Website', what: 'is down', to: [0, 2, 10], failed: 9 },
  { name: 'Certificate', what: 'runs out in 6 days', to: [4], failed: 1 },
  { name: 'Nightly backup', what: 'didn’t call', to: [0, 3], failed: 1 },
  { name: 'Staging', what: 'is down', to: [6], failed: 22 },
  { name: 'Your own deploy', what: 'takes the site down for 10 seconds', to: [], failed: 2 },
];
const bell = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a6 6 0 0 0-6 6c0 6-2.5 7-2.5 7h17S18 15 18 9a6 6 0 0 0-6-6zm-2 16a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const phone = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="2.5" width="10" height="19" rx="2.6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M11 18.6h2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const hook = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 8 5 12l4 4m6-8 4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const PLACES = [['Your phone', phone], ['Slack', 'slack'], ['Discord', 'discord'], ['Telegram', 'telegram'], ['Email', 'email'], ['ntfy', 'ntfy'], ['Teams', 'msteams'], ['Mattermost', 'mattermost'], ['Gotify', bell], ['Pushover', bell], ['Webhook', hook]];
const logo = (id) => `<svg viewBox="${MARKS[id].viewBox}" aria-hidden="true">${MARKS[id].markup}</svg>`;
const HUES = ['#e58a63', '#ef7f7f', '#f0c05c', '#5fc4a0', '#7c9cff', '#a29a90'], CALL = 5.2, FLY = 1.3;
const times = (n) => (n === 1 ? 'once' : `${n} times`), list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const verdict = (check, to) => (to.length ? `Failed ${times(check.failed)} tonight. ${list(to.map((i) => PLACES[i][0]))} heard it once.` : check.failed === 2 ? 'You did that yourself, so nobody is called. It’s noted in Updates.' : 'No cable, no call. It stays in your Inbox.');

export const html = `<div class="bo"><canvas aria-hidden="true"></canvas>
  <ul class="bo__a" role="group" aria-label="What can go wrong">${CHECKS.map((c, i) => `<li><button type="button" aria-pressed="${i === 0}" style="--hue:${HUES[i]}"><b>${c.name}</b><i></i></button></li>`).join('')}</ul>
  <p class="bo__s" aria-live="polite"><b>Checkout is slow.</b> <span>${verdict(CHECKS[0], CHECKS[0].to)}</span></p>
  <ul class="bo__b" role="group" aria-label="Where you are told. Press one to plug the cable in or out">${PLACES.map(([name, icon], i) => `<li><button type="button" aria-pressed="${CHECKS[0].to.includes(i)}"><i></i><i class="mk">${icon.startsWith('<') ? icon : logo(icon)}</i><b>${name}</b></button></li>`).join('')}</ul></div>`;

export function mount(host) {
  const el = host.querySelector('.bo'), canvas = el.querySelector('canvas'), checks = [...el.querySelectorAll('.bo__a button')], places = [...el.querySelectorAll('.bo__b button')], [title, text] = el.querySelectorAll('.bo__s > *'), to = CHECKS.map((c) => [...c.to]), swing = CHECKS.map(() => PLACES.map(() => 0));
  let W, H, from, into, tops, chosen = 0, since = 0, held = 0, dark, quiet, small, words = el.querySelector('.bo__s');
  const centre = (node, box0) => { const r = node.getBoundingClientRect(); return [r.left + r.width / 2 - box0.left, r.top + r.height / 2 - box0.top]; };
  /** A point on a cable. On a phone one jack stands on the left and the places are a list beside it. */
  const at = (a, b, sag, v) => { if (small) { const u = 1 - v, x1 = a[0] + (b[0] - a[0]) * 0.35; return [u ** 3 * a[0] + 3 * u * u * v * a[0] + 3 * u * v * v * x1 + v ** 3 * (b[0] - 28), u ** 3 * (a[1] + 20) + 3 * u * u * v * lerp(a[1], b[1], 0.75) + 3 * u * v * v * b[1] + v ** 3 * b[1]]; }
    const y0 = a[1] + 20, y1 = b[1] - 28, u = 1 - v, p = u * u * u, q = 3 * u * u * v, r = 3 * u * v * v, s = v ** 3; return [p * a[0] + q * lerp(a[0], b[0], 0.12) + r * lerp(b[0], a[0], 0.1) + s * b[0], p * y0 + q * (a[1] + sag) + r * (b[1] - sag * 0.55) + s * y1]; };
  const tell = () => { const c = CHECKS[chosen]; press(checks, chosen); places.forEach((b, i) => { b.setAttribute('aria-pressed', String(to[chosen].includes(i))); b.style.setProperty('--hue', HUES[chosen]); }); set(title, `${c.name} ${c.what}.`); set(text, verdict(c, to[chosen])); };
  const scene = {
    el, canvas, still: 2,
    layout(w, h, phone) { W = w; H = h; small = phone; dark = isDark(); const b = canvas.getBoundingClientRect(); from = checks.map((n) => centre(n.querySelector('i'), b)); tops = checks.map((n) => n.querySelector('b').getBoundingClientRect().top - b.top - 7); into = places.map((n) => centre(n.querySelector('i'), b)); if (small) from = from.map(() => [34, into[0][1]]); const r = words.getBoundingClientRect(); quiet = [W / 2, r.bottom - b.top - 58, 390, 54]; },
    frame(c, now, dt) {
      if (!STILL && now > CALL + (held ? 4 : 0)) { scene.restart(); now = 0; if (held) held = 0; chosen = (chosen + 1) % CHECKS.length; tell(); }
      const t = STILL ? FLY : now;
      // The lines that come in from everything you run.
      if (!small) from.forEach(([x, y], i) => { c.strokeStyle = dark ? `rgba(255,255,255,${i === chosen ? 0.34 : 0.13})` : `rgba(0,0,0,${i === chosen ? 0.34 : 0.13})`; c.lineWidth = 1.5; const left = i < CHECKS.length / 2, edge = left ? 0 : W; for (let n = 0; n < 4; n++) { const o = 9 + n * 7 + i * 3, y0 = 12 + n * 7 + (left ? i : CHECKS.length - 1 - i) * 3; c.beginPath(); c.moveTo(edge, y0); c.lineTo(x + (left ? -o : o), y0); c.quadraticCurveTo(x, y0, x, y0 + 18); c.lineTo(x, Math.max(y0 + 18, tops[i])); c.stroke(); } });
      const order = CHECKS.map((_, i) => i).filter((i) => i !== chosen && !small).concat(chosen);
      for (const i of order) for (const p of to[i]) {
        const on = i === chosen, a = from[i], b = into[p], s = (swing[i][p] = Math.max(0, swing[i][p] - dt)), sag = (b[1] - a[1]) * (0.66 + hash(i * 11 + p, 2) * 0.24) + Math.sin(performance.now() / 180) * 12 * s, plug = ease(1 - clamp(s - 0.6, 0, 1)), end = small ? [b[0] - (1 - plug) * 26, b[1]] : [b[0], b[1] + (1 - plug) * 30];
        c.lineCap = 'round'; for (const [w, stroke] of [[on ? 8 : 6, dark ? 'rgba(0,0,0,.42)' : 'rgba(20,20,40,.1)'], [on ? 5 : 3.5, HUES[i]]]) { c.globalAlpha = on || w > 5 ? 1 : dark ? 0.32 : 0.4; c.lineWidth = w; c.strokeStyle = stroke; c.beginPath(); for (let n = 0; n <= 28; n++) { const [x, y] = at(a, end, sag, n / 28); c.lineTo(x, y + (w > 5 ? 3 : 0)); } c.stroke(); } c.globalAlpha = 1;
        if (on) { const v = clamp((t - 0.35) / FLY); if (v > 0 && v < 1 && !STILL) for (let n = 0; n < 9; n++) { const u = ease(v) - n * 0.012; if (u <= 0) break; const [x, y] = at(a, end, sag, u); c.globalAlpha = 1 - n / 9; dot(c, x, y, 7 - n * 0.55, dark ? '#fff' : '#111'); } c.globalAlpha = 1; }
        const [x, y] = end; c.globalAlpha = on ? 1 : 0.45; if (small) box(c, x - 24, y - 8, 24, 16, HUES[i], 4); else { box(c, x - 8, y - 22, 16, 22, HUES[i], 4); box(c, x - 5, y - 28, 10, 8, dark ? '#0d0c0b' : '#fff', 2); } c.globalAlpha = 1;
      }
      // The words in the middle stay readable: the cables fade behind them.
      if (!small) { const [x, y, rx, ry] = quiet; c.save(); c.globalCompositeOperation = 'destination-out'; c.translate(x, y); c.scale(rx, ry); const g = c.createRadialGradient(0, 0, 0.45, 0, 0, 1); g.addColorStop(0, 'rgba(0,0,0,.94)'); g.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = g; c.fillRect(-1, -1, 2, 2); c.restore(); }
      from.forEach(([x, y], i) => { if (small && i !== chosen) return; const wait = i === chosen && !to[i].length ? 0.5 + 0.5 * Math.sin(t * 5) : 1; if (to[i].length) box(c, x - 8, y, 16, 20, HUES[i], 4); else { c.globalAlpha = 0.35 + 0.3 * wait; c.strokeStyle = HUES[i]; c.lineWidth = 2; c.beginPath(); c.arc(x, y, 15, 0, TAU); c.stroke(); c.globalAlpha = 1; } });
      places.forEach((b, i) => { const rings = to[chosen].includes(i) && t > FLY + 0.3 && t < CALL - 0.3; if (b.hasAttribute('data-ring') !== rings) b.toggleAttribute('data-ring', rings); });
    },
  };
  checks.forEach((b, i) => { b.onclick = () => { chosen = i; held = 1; scene.restart(); tell(); scene.redraw(); }; });
  places.forEach((b, i) => { b.onclick = () => { const mine = to[chosen], k = mine.indexOf(i); if (k < 0) { mine.push(i); mine.sort((x, y) => x - y); swing[chosen][i] = STILL ? 0 : 1.6; } else mine.splice(k, 1); held = 1; scene.restart(); tell(); scene.redraw(); }; });
  return run(scene);
}
