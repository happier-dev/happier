// One night. The sun goes down, the Bot stays at its desk, small lights mark each thing it did, and the report waits in the morning.
import { paintBot } from '../../engines/cast.js';
import { head } from '../../scenes/markup.js';
import { STILL, TAU, clamp, ease, hash, isDark, lerp, rgb, run, set } from '../../scenes/scene.js';

const LENGTH = 22, NIGHT = 18.4; // seconds: the whole scene, and 19:00 to 08:00
// The sky at a share of the night: at the horizon, half way up, at the top. The top stays dark enough for the words on it.
const SKY = [[0, '#f2a66b', '#7a4a86', '#2b2350'], [0.16, '#a4507a', '#3a2a63', '#141634'], [0.3, '#1c2350', '#0f1430', '#080a1a'], [0.7, '#1b2656', '#0e1534', '#070a1c'], [0.86, '#e58a7a', '#6d5a9c', '#27305e'], [1, '#ffd9a0', '#6d95cd', '#2c568f']];
const share = (time) => { const [h, m] = time.split(':').map(Number); return clamp(((h < 12 ? h + 24 : h) + m / 60 - 19) / 13); };
const LOG = [['19:30', 'You leave. Atlas starts.'], ['22:10', 'Updated three packages, tests pass'], ['01:45', 'The nightly build broke. Fixed it.'], ['04:20', 'Answered Jonas in Slack'], ['06:50', 'Wrote the morning report']].map(([time, text]) => ({ at: share(time), text }));
const mix = (a, b, k) => { const x = rgb(a), y = rgb(b); return `rgb(${x.map((v, i) => Math.round(lerp(v, y[i], k)))})`; };

export const html = ({ id, more }) => `<canvas class="sc__c" aria-hidden="true"></canvas>${head({ id, more, h2: 'Hire one for the night shift.', p: 'A Bot has its own job, its own memory and its own computer. It works while you sleep and tells you what happened.' })}
  <div class="nt__b"><canvas aria-hidden="true"></canvas></div><p class="nt__l" style="opacity:0"><time>08:00</time><span>${LOG.at(-1).text}</span></p>
  <div class="nt__r card"><header><canvas width="30" height="30" aria-hidden="true"></canvas><b>Atlas</b><em>08:00</em></header><p><b>Good morning. A quiet night.</b></p><ul><li>Three packages updated</li><li>Nightly build fixed</li><li class="is-you">One thing for you: approve the release</li></ul></div>`;

export function mount(el) {
  const canvas = el.querySelector('.sc__c'), bot = el.querySelector('.nt__b'), face = bot.querySelector('canvas'), report = el.querySelector('.nt__r'), log = el.querySelector('.nt__l'), [clock, line] = log.children;
  let W, H, small, mood = '';
  const paint = (m) => { if (m === mood) return; mood = m; paintBot(face, 'atlas', { size: small ? 120 : 168, mood: m, theme: 'dark' }); };
  const glow = (c, x, y, r, stops) => { const g = c.createRadialGradient(x, y, 0, x, y, r); stops.forEach((s, i) => g.addColorStop(i, s)); c.fillStyle = g; };
  const disc = (c, x, y, r, fill) => { c.fillStyle = fill; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); };
  return run({
    el, canvas, still: 19,
    layout(w, h, phone) { W = w; H = h; small = phone; mood = ''; paintBot(report.querySelector('canvas'), 'atlas', { size: 30, mood: 'quiet', theme: isDark() ? 'dark' : 'light' }); },
    frame(c, time) {
      const t = STILL ? time : time % LENGTH, u = clamp(t / NIGHT), i = Math.max(1, SKY.findIndex((s) => s[0] >= u)), a = SKY[i - 1], b = SKY[i], k = clamp((u - a[0]) / (b[0] - a[0])), night = clamp(Math.min((u - 0.14) / 0.14, (0.86 - u) / 0.12));
      const sky = c.createLinearGradient(0, H, 0, 0); [0.12, 0.5, 1].forEach((at, n) => sky.addColorStop(at, mix(a[n + 1], b[n + 1], k))); c.fillStyle = sky; c.fillRect(0, 0, W, H);
      for (let n = 0; n < (small ? 70 : 190); n++) { c.globalAlpha = night * (0.25 + 0.6 * hash(n, 3)) * (STILL ? 0.8 : 0.7 + 0.3 * Math.sin(t * (0.6 + hash(n, 4)) + n)); disc(c, hash(n, 1) * W, hash(n, 2) * H * 0.78, 0.6 + hash(n, 5) * 1.1, '#fff'); }
      c.globalAlpha = 1;

      const R = Math.max(W * 0.9, 900), horizon = H - (small ? 120 : 130), cy = horizon + R;
      const sun = (x, y) => { glow(c, x, y, 260, ['rgba(255,214,150,.75)', 'rgba(255,190,120,0)']); c.fillRect(0, 0, W, H); disc(c, x, y, small ? 26 : 38, '#ffe6bd'); };
      if (u < 0.22) sun(W * 0.17, horizon - 90 + u * 1000); if (u > 0.8) sun(W * 0.83, horizon + 130 - (u - 0.8) * 1250);
      if (night > 0) { const v = clamp((u - 0.12) / 0.76); c.globalAlpha = night; disc(c, W * lerp(-0.05, 1.05, v), horizon + 40 - Math.sin(Math.PI * v) * H * 0.42, small ? 15 : 22, '#f3efe2'); c.globalAlpha = 1; }
      const land = c.createLinearGradient(0, horizon, 0, H); land.addColorStop(0, mix('#0b0d1c', '#33405f', u > 0.86 ? (u - 0.86) / 0.14 : u < 0.14 ? ((0.14 - u) / 0.14) * 0.5 : 0)); land.addColorStop(1, '#0a0a10'); disc(c, W / 2, cy, R, land);

      const ground = (v) => { const x = W * lerp(small ? 0.12 : 0.16, small ? 0.88 : 0.84, v), dx = x - W / 2; return [x, cy - Math.sqrt(R * R - dx * dx)]; }; let current = LOG[0];
      for (const entry of LOG) {
        const [x, y] = ground(entry.at), lit = ease((u - entry.at) / 0.03); if (u >= entry.at) current = entry; disc(c, x, y + 26, 3, 'rgba(255,255,255,.22)');
        if (lit > 0) { glow(c, x, y + 26, 26, [`rgba(255,205,120,${0.55 * lit})`, 'rgba(255,205,120,0)']); c.fillRect(x - 26, y, 52, 52); disc(c, x, y + 26, 4, '#ffd68a'); }
      }
      const [bx, by] = ground(0.5); bot.style.transform = `translate(-50%, -100%) translate(${bx.toFixed(1)}px, ${(by + 4 + (STILL ? 0 : Math.sin(t * 2.2) * 1.5)).toFixed(1)}px)`; paint(u > 0.9 ? 'quiet' : 'working');
      const minutes = Math.floor((19 * 60 + u * 13 * 60) / 5) * 5, two = (n) => String(n).padStart(2, '0'); set(clock, `${two(Math.floor(minutes / 60) % 24)}:${two(minutes % 60)}`); set(line, current.text);
      const morning = ease((t - 17.6) / 0.6); report.style.opacity = morning; report.style.transform = `translate(-50%, ${((1 - morning) * 20).toFixed(1)}px)`; log.style.opacity = 1 - morning;
      const dim = STILL ? 0 : 1 - clamp(Math.min((LENGTH - t) / 0.7, time < LENGTH ? 1 : t / 0.7)); if (dim > 0) { c.globalAlpha = dim; c.fillStyle = '#0c0b0a'; c.fillRect(0, 0, W, H); c.globalAlpha = 1; } // one night fades into the next
    },
  });
}
