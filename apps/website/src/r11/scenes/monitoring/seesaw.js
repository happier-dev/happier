// Before and after a release, on one long plank. Every request of the same half hour rolls onto it from the edge, as heavy as it was slow. If the new
// side goes down further than you allow, an agent starts looking. Choose what is weighed, and how much you put up with.
import { STILL, TAU, clamp, ease, hash, isDark, lerp, press, run, set } from '../scene.js';
import { box, dot, line, shape } from './paint.js';

const WEIGH = [
  { name: 'Response time', unit: 'p95', before: '310 ms', after: '420 ms', more: 35, word: 'slower' },
  { name: 'Errors', unit: 'of requests', before: '0.4%', after: '0.4%', more: 0, word: 'worse' },
  { name: 'AI spend', unit: 'per 1,000 requests', before: '$1.20', after: '$1.42', more: 18, word: 'more expensive' },
];
const LIMITS = [10, 25, 50], N = 15, T = { fall: 2.6, tip: 3.4, say: 4.6, lap: 10 }, MAX = 50;
const verdict = (m, limit) => (!m.more ? ['No difference', 'Same as before. Nobody is bothered.'] : m.more > limit ? [`${m.more}% ${m.word}, and your limit is ${limit}%`, 'A diagnosis session is open, with both half hours attached.'] : [`${m.more}% ${m.word}, within your ${limit}%`, 'It’s in the comparison if you want to see it. No alarm.']);

export const html = `<div class="ss"><canvas aria-hidden="true"></canvas><p class="ss__p ss__p--a"><span>30 minutes before</span><b class="tnum">${WEIGH[0].before}</b><em>${WEIGH[0].unit}</em></p><p class="ss__p ss__p--b"><span>30 minutes after</span><b class="tnum">${WEIGH[0].after}</b><em>${WEIGH[0].unit}</em></p>
  <div class="ss__s" data-s="bad" aria-live="polite"><h3>${verdict(WEIGH[0], 25)[0]}</h3><p>${verdict(WEIGH[0], 25)[1]}</p></div>
  <div class="ss__k"><div role="group" aria-label="What is weighed">${WEIGH.map((m, i) => `<button type="button" aria-pressed="${!i}">${m.name}</button>`).join('')}</div><div role="group" aria-label="Your limit"><span>Tell me from</span>${LIMITS.map((n) => `<button type="button" aria-pressed="${n === 25}">${n}%</button>`).join('')}</div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.ss'), canvas = el.querySelector('canvas'), [what, limits] = [...el.querySelectorAll('.ss__k > div')].map((d) => [...d.querySelectorAll('button')]), [a, b] = [...el.querySelectorAll('.ss__p')], say = el.querySelector('.ss__s');
  let W, H, k, P, pivot, reach, metric = 0, limit = 1, held = 0, tilt = 0, shown = '';
  const spots = []; for (let row = 0, n = 0; n < N; row++) for (let i = 0; i < 6 - row && n < N; i++, n++) spots.push([i - (5 - row) / 2, row]);
  const words = (ready) => { const m = WEIGH[metric], [h, p] = ready ? verdict(m, LIMITS[limit]) : ['Weighing the same half hour twice', 'As many minutes before the release as after it.'], s = !ready ? '' : m.more > LIMITS[limit] ? 'bad' : 'ok', key = h + m.name; if (key === shown) return; shown = key; set(say.children[0], h); set(say.children[1], p); say.dataset.s = s; set(a.children[1], m.before); set(b.children[1], m.after); set(a.children[2], m.unit); set(b.children[2], m.unit); press(what, metric); press(limits, limit); };
  function load(c, side, at, t, from) {
    const m = WEIGH[metric], big = side > 0 ? 1 + m.more / 100 : 1, r0 = 15 * k;
    spots.forEach(([col, row], i) => {
      const r = r0 * (side > 0 ? big ** 0.75 : 1) * (0.9 + hash(i, 4 + side) * 0.2), v = STILL ? 1 : clamp((t - from - i * 0.1) / 0.9), go = ease(v), x = lerp(side * (W / 2 - (W < 820 ? 14 : 70) - r), at + col * r0 * 2.05 * (side > 0 ? big ** 0.75 : 1), go), rest = -7 * k - r - row * r * 1.72, y = lerp(-7 * k - r, rest, ease((v - 0.45) / 0.5)); if (v <= 0) return; c.globalAlpha = clamp(v * 6);
      if (metric === 2) { dot(c, x, y, r, P.coin); c.strokeStyle = P.coin2; c.lineWidth = 2; c.beginPath(); c.arc(x, y, r * 0.68, 0, TAU); c.stroke(); } else dot(c, x, y, r, metric === 1 ? (i === 7 ? P.bad : P.stone) : side > 0 ? P.after : P.stone);
      c.globalAlpha = 1;
    });
  }
  const scene = {
    el, canvas, still: 6,
    layout(w, h, phone) { W = w; H = h; k = phone ? 0.62 : clamp(W / 1500, 0.8, 1.08); pivot = [W / 2, H * (phone ? 0.63 : 0.66)]; reach = phone ? W * 0.27 : Math.min(W * 0.29, 520); P = isDark() ? { plank: '#7d5636', edge: '#a0744c', foot: '#3b352e', foot2: '#2b2722', stone: '#cfc6b8', after: '#e58a63', bad: '#ef7f7f', live: '#5ad38c', coin: '#e3b466', coin2: '#b98436', ground: '#211e1a', needle: '#f5efe6', scale: 'rgba(255,255,255,.22)' } : { plank: '#b98457', edge: '#d3a277', foot: '#5a6070', foot2: '#454a57', stone: '#9ba2b0', after: '#cb5a2e', bad: '#c8362b', live: '#17733f', coin: '#e0a53a', coin2: '#a8741c', ground: '#dcdfe5', needle: '#1c1e24', scale: 'rgba(0,0,0,.2)' }; shown = ''; },
    frame(c, now, dt) {
      if (!STILL && now > T.lap + (held ? 5 : 0)) { scene.restart(); now = 0; if (!held) metric = (metric + 1) % WEIGH.length; held = 0; tilt = 0; }
      const t = STILL ? scene.still : now, more = WEIGH[metric].more, goal = t > T.tip - 1 ? (more / MAX) * 0.115 : 0, wobble = t > T.tip - 1 && !STILL ? Math.sin((t - T.tip) * 4.2) * 0.02 * Math.exp(-(t - T.tip + 1) * 0.9) * (more ? 1 : 0.5) : 0; tilt = STILL ? goal : tilt + (goal - tilt) * Math.min(1, dt * 2.6); const angle = tilt + wobble; words(STILL || t > T.say);
      const [px, py] = pivot, floor = py + 96 * k; box(c, 0, floor, W, H - floor, P.ground); shape(c, [[px, py - 4], [px + 62 * k, floor + 1], [px - 62 * k, floor + 1]], P.foot); shape(c, [[px, py - 4], [px + 62 * k, floor + 1], [px + 16 * k, floor + 1]], P.foot2);
      // The scale behind the needle: green as far as you allow, red beyond.
      const R = 118 * k, full = 0.62, dir = -Math.PI / 2, top = py - 10 * k; c.lineCap = 'butt'; for (let i = -10; i <= 10; i++) { const v = i / 10, s = dir + v * full, over = v * MAX > LIMITS[limit] - 0.1, long = i % 5 ? 8 : 14; c.strokeStyle = v < 0 ? P.scale : over ? P.bad : P.live; c.lineWidth = i % 5 ? 2 : 3; c.beginPath(); c.moveTo(px + Math.cos(s) * R, top + Math.sin(s) * R); c.lineTo(px + Math.cos(s) * (R + long * k), top + Math.sin(s) * (R + long * k)); c.stroke(); }
      const n = dir + (angle / 0.115) * full; line(c, [[px, top], [px + Math.cos(n) * (R - 9 * k), top + Math.sin(n) * (R - 9 * k)]], P.needle, 3.5 * k);
      c.save(); c.translate(px, py); c.rotate(angle); const half = W * 0.5 - (W < 820 ? 14 : 70); box(c, -half, -7 * k, half * 2, 14 * k, P.plank, 4); box(c, -half, -7 * k, half * 2, 4 * k, P.edge, 3); load(c, -1, -reach, t, 0.2); load(c, 1, reach, t, 0.35); c.restore(); dot(c, px, py, 9 * k, P.foot2); dot(c, px, py, 4 * k, P.edge);
      if (!STILL && more > LIMITS[limit] && t > T.tip && t < T.tip + 1.4) { const v = (t - T.tip) / 1.4; c.globalAlpha = 1 - ease(v); c.strokeStyle = P.bad; c.lineWidth = 3; c.beginPath(); c.arc(px + Math.cos(n) * R, top + Math.sin(n) * R, 10 + v * 44, 0, TAU); c.stroke(); c.globalAlpha = 1; }
    },
  };
  const again = (fn, keep) => () => { fn(); held = 1; if (keep) shown = ''; else { scene.restart(); tilt = 0; } scene.redraw(); };
  what.forEach((n, i) => { n.onclick = again(() => { metric = i; }); }); limits.forEach((n, i) => { n.onclick = again(() => { limit = i; }, true); });
  return run(scene);
}
