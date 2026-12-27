// An update as one long wave. It passes under the servers one after another, each rides over it with its lights on, and the water behind
// it is the new version. The computer that is switched off waits at the end.
import { STILL, TAU, clamp, ease, hash, run, set } from '../scene.js';

const BOATS = [['home-server', 74], ['dev-box', 82], ['shop-prod', 104], ['db-primary', 92], ['shop-staging', 78], ['studio', 64]], ONLINE = BOATS.length - 1, OFF = 'Off. Gets it when it’s back';
const T = { auto: 3.2, cross: 11, rest: 6 }, SEA = ['#1b6f9f', '#1f9490'], version = (lap) => `0.3.${lap ? lap + 3 : 2}`;
const SAYS = { ready: (lap) => `Happier ${version(lap + 1)} is ready for 5 servers`, done: (lap) => `All 5 servers run ${version(lap + 1)}. Nothing went dark` };

export const html = `<div class="wv"><div class="wv__h"><p class="wv__s" aria-live="polite">${SAYS.done(0)}</p><p class="wv__o"><i></i>Rye &amp; Co. is open. <span class="tnum">14 orders came in meanwhile</span></p><button type="button">Update all</button></div>
  <canvas aria-hidden="true"></canvas><ul>${BOATS.map(([name], i) => `<li style="left:${((i + 0.5) / BOATS.length) * 100}%"${i === ONLINE ? ' data-s="off"' : ''}><b>${name}</b><span>${i === ONLINE ? OFF : version(1)}</span></li>`).join('')}</ul></div>`;

export function mount(host) {
  const el = host.querySelector('.wv'), canvas = el.querySelector('canvas'), says = el.querySelector('.wv__s'), orders = el.querySelector('.wv__o span'), button = el.querySelector('button'), names = [...el.querySelectorAll('li')]; let W, H, k, world, base, started = 0, lap = 0, now = 0, cam = 0, taken = 0, last = 0;
  const flat = (x, t, n) => Math.sin(x * 0.0052 + t * 0.8 + n * 2) * 11 * k + Math.sin(x * 0.0121 - t * 1.2 + n) * 5 * k;
  const scene = {
    el, canvas, still: 0,
    layout(w, h, phone) { W = w; H = h; world = phone ? 960 : W; k = phone ? 0.86 : clamp(W / 1440, 0.62, 1.2); base = H * 0.72; },
    frame(c, time) {
      now = time; if (!STILL) { if (!started && time > T.auto) started = time; else if (started && time > started + T.cross + T.rest) { started = 0; lap += 1; scene.restart(); time = 0; taken = 0; } }
      const u = STILL ? (started ? 1 : 0) : started ? clamp((time - started) / T.cross) : 0, crest = -260 * k + u * (world + 520 * k), over = started && u >= 1, tall = started && !over ? 96 * k * Math.min(1, u * 8, (1 - u) * 8) : 0;
      const swell = (x) => tall * Math.exp(-(((x - crest) / (150 * k)) ** 2)), y = (x, n, depth) => base + depth * k + flat(x, time, n) - swell(x) * (1 - n * 0.22), aim = world > W ? clamp((started && !over ? crest : over ? world : world * 0.42) - W / 2, 0, world - W) : 0; cam += (aim - cam) * (STILL ? 1 : 0.07);
      const water = (n, depth, fill, to = world) => { if (to <= 0) return; c.fillStyle = fill; c.beginPath(); c.moveTo(0, H); for (let x = 0; x < to; x += 10) c.lineTo(x, y(x, n, depth)); const edge = y(to, n, depth); c.lineTo(to, edge); if (to < world) c.bezierCurveTo(to - 24 * k, edge + 46 * k, to + 34 * k, edge + 96 * k, to - 120 * k, H); else c.lineTo(to, H); c.fill(); };
      c.save(); c.translate(-cam, 0); water(2, -46, 'rgba(255,255,255,.05)'); water(1, -22, 'rgba(255,255,255,.08)');
      let busy = -1, ready = 0;
      BOATS.forEach(([name, width], i) => {
        const x = ((i + 0.5) / BOATS.length) * world, off = i === ONLINE, near = !off && tall > 0 && Math.abs(crest - x) < 105 * k, done = !off && started > 0 && (over || crest > x + 105 * k), top = y(x, 0, 0), tilt = Math.atan((y(x + 30, 0, 0) - y(x - 30, 0, 0)) / 60) * 0.7, w = width * k, h = (i === 2 ? 112 : 58 + hash(i, 4) * 34) * k;
        if (near) busy = i; if (done) ready += 1;
        c.save(); c.translate(x, top + 19 * k); c.rotate(tilt);
        c.fillStyle = '#0a2436'; c.beginPath(); c.moveTo(-w * 0.78, -14 * k); c.lineTo(w * 0.78, -14 * k); c.lineTo(w * 0.6, 24 * k); c.lineTo(-w * 0.6, 24 * k); c.fill();
        c.fillStyle = off ? '#57788c' : '#eef5f8'; c.beginPath(); c.roundRect(-w / 2, -14 * k - h, w, h, [7 * k, 7 * k, 0, 0]); c.fill();
        const rows = Math.floor((h - 12 * k) / (19 * k)), slots = Math.floor((w - 34 * k) / (11 * k));
        for (let r = 0; r < rows; r++) { const ry = -14 * k - h + 10 * k + r * 19 * k; c.fillStyle = off ? '#48677a' : '#d3e1e8'; c.beginPath(); c.roundRect(-w / 2 + 7 * k, ry, w - 14 * k, 13 * k, 3 * k); c.fill(); if (off) continue; for (let n = 0; n < slots; n++) { c.globalAlpha = STILL ? 0.9 : 0.45 + 0.55 * Math.abs(Math.sin(time * (1.4 + hash(n, r) * 3) + hash(r, n) * 6)); c.fillStyle = '#17a05a'; c.fillRect(-w / 2 + 12 * k + n * 11 * k, ry + 4.5 * k, 5 * k, 4 * k); } c.globalAlpha = 1; if (!r) { c.fillStyle = near ? (Math.sin(time * 14) > 0 ? '#f0a02c' : '#8fa5b1') : done ? SEA[(lap + 1) % 2] : SEA[lap % 2]; c.beginPath(); c.arc(w / 2 - 14 * k, ry + 6.5 * k, 4 * k, 0, TAU); c.fill(); } }
        c.restore();
        names[i].style.transform = `translate(${(x - cam - ((i + 0.5) / BOATS.length) * W).toFixed(1)}px, ${(top - h - 26 * k).toFixed(1)}px) translate(-50%, -100%)`;
        if (!off) { const s = near ? 'busy' : done ? 'done' : ''; if (names[i].dataset.s !== s) names[i].dataset.s = s; set(names[i].lastElementChild, near ? 'Happier restarts' : version(done ? lap + 1 : lap)); }
      });
      const split = started ? clamp(over ? world : crest, 0, world) : 0; water(0, 14, SEA[lap % 2]); water(0, 14, SEA[(lap + 1) % 2], split);
      if (tall > 4) for (let i = 0; i < 34; i++) { const x = crest + (hash(i, 1) - 0.62) * 190 * k, v = (time * (0.7 + hash(i, 2)) + hash(i, 3)) % 1; c.globalAlpha = (1 - v) * 0.8; c.fillStyle = '#ffffff'; c.beginPath(); c.arc(x, y(x, 0, 14) - 4 - v * 20 * k, (1 - v) * 3 * k + 0.5, 0, TAU); c.fill(); } c.globalAlpha = 1;
      c.restore();
      if (started && !over && !STILL && time - last > 0.75) { last = time; if (hash(Math.floor(time * 4), 8) > 0.15) taken += 1; } if (time < last) last = 0; if (STILL) taken = started ? 14 : 0;
      set(orders, taken ? `${taken} ${taken === 1 ? 'order' : 'orders'} came in meanwhile` : 'Customers notice nothing'); set(says, over ? SAYS.done(lap) : busy >= 0 ? `Updating ${BOATS[busy][0]}, ${ready + 1} of ${ONLINE}` : started ? `${ready} of ${ONLINE} updated` : SAYS.ready(lap)); button.inert = started > 0;
    },
  };
  button.onclick = () => { started = Math.max(now, 0.01); scene.redraw(); };
  return run(scene);
}
