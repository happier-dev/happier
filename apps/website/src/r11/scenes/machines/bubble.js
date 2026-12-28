// A sandbox that lives for one job, as a soap bubble. Send blows it, the agent works inside, and you say what happens afterwards: keep
// it, stop it (it comes down and waits) or delete it. Around it float the sandboxes of everybody else's sessions.
import { logo, mark } from '../markup.js';
import { STILL, TAU, bitmap, clamp, ease, hash, isDark, lerp, outExpo, press, run, set, typed } from '../scene.js';

const TASK = 'Try the Postgres 17 migration', T = { type: 1.5, send: 2.6, blow: 1.7, work: 5.5 }, R = 104, Y = 124, OTHERS = 16;
const END = { Keep: ['vercel-1 is kept', 'Ready for your next message'], Stop: ['vercel-1 is stopped', 'Its files wait for you'], Delete: ['Gone, with its disk', 'Only the answer stays'] };
const BILL = { draft: '<b>Nothing exists yet, so nothing is billed.</b>', up: 'Vercel starts billing <b>once it exists.</b>', on: 'Vercel bills it <b>from 10:42.</b>', Keep: 'Vercel bills it <b>for as long as it runs.</b>', Stop: 'It no longer runs. <b>What a stopped one costs, you see before you confirm.</b>', Delete: '<b>The bill stops.</b>' };
/** The colours light makes on a thin film. */
const FILM = { dark: ['#7fd6ff', '#c9a2ff', '#ff9fc6', '#ffd58a', '#9df5c8', '#7fd6ff'], light: ['#3f9bd8', '#8d62d9', '#d95f93', '#d99a2e', '#37a878', '#3f9bd8'] };

export const html = `<div class="bb"><canvas aria-hidden="true"></canvas><p class="bb__n" aria-live="polite"><b>vercel-1</b><span>Claude works in here, for this session only</span></p>
  <div class="bb__k" role="group" aria-label="When you archive or delete this session"><span>When you’re done</span>${Object.keys(END).map((k) => `<button type="button" aria-pressed="false">${k}</button>`).join('')}</div>
  <div class="bb__c card"><p>${TASK}</p><small><span>${logo('vercel')}Vercel Sandbox</span><span>${mark('claude')}Claude Code</span></small><button type="button" class="go" aria-label="Send">${'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>'}</button></div>
  <p class="bb__w">${BILL.on}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.bb'), canvas = el.querySelector('canvas'), name = el.querySelector('.bb__n'), [title, under] = name.children, group = el.querySelector('.bb__k'), choices = [...group.querySelectorAll('button')], task = el.querySelector('.bb__c p'), send = el.querySelector('.bb__c button'), bill = el.querySelector('.bb__w');
  let W, H, x0, film, icons, sent = STILL ? 0 : Infinity, ended = Infinity, how = 'Delete', now = 0, drops = [], said = '', began = 0;
  const say = (key, a, b, line) => { if (said === key) return; said = key; set(title, a); set(under, b); bill.innerHTML = line; };
  /** One bubble: a thin coloured edge that is thicker on one side, a pale skin and two reflections. */
  function blow(c, x, y, r, t, seed, a = 1, icon = null, calm = 0) {
    const w = (1 - calm) * 0.028, sx = 1 + Math.sin(t * 1.9 + seed) * w, sy = 1 - Math.sin(t * 1.9 + seed) * w; c.save(); c.translate(x, y); c.rotate(Math.sin(t * 0.4 + seed) * 0.2); c.scale(sx, sy);
    const edge = c.createConicGradient(t * 0.25 + seed, 0, 0); film.forEach((f, i) => edge.addColorStop(i / 5, f)); const skin = c.createRadialGradient(0, 0, r * 0.55, 0, 0, r); skin.addColorStop(0, `${film[1]}00`); skin.addColorStop(1, `${film[1]}${isDark() ? '30' : '24'}`);
    c.fillStyle = skin; c.globalAlpha = a; c.beginPath(); c.arc(0, 0, r, 0, TAU); c.fill(); c.strokeStyle = edge; c.lineWidth = Math.max(1.2, r * 0.02); c.stroke(); c.globalAlpha = a * 0.5; c.lineWidth = r * 0.05; c.lineCap = 'round'; c.strokeStyle = isDark() ? '#ffffff' : '#ffffff'; c.beginPath(); c.arc(0, 0, r * 0.84, -2.65, -1.95); c.stroke(); c.lineWidth = r * 0.03; c.strokeStyle = edge; c.beginPath(); c.arc(0, 0, r * 0.86, 0.5, 1.15); c.stroke(); c.restore();
    if (icon) { const s = r * 0.62; c.globalAlpha = a; c.drawImage(icon, x - s / 2, y - s / 2 + Math.sin(t * 1.3 + seed) * r * 0.05, s, s); } c.globalAlpha = 1;
  }
  const scene = {
    el, canvas, still: 5,
    async layout(w, h, phone, dpr) { W = w; H = h; x0 = W / 2; film = FILM[isDark() ? 'dark' : 'light']; const hues = isDark() ? ['#e58a63', '#f2efe9', '#7c9cff'] : ['#c65c34', '#111111', '#2f5bd8']; icons = await Promise.all(['claude', 'codex', 'antigravity'].map((id, i) => bitmap(id, 64 * dpr, hues[i]))); },
    frame(c, t) {
      now = t; const v = t - sent, e = t - ended, n = W < 820 ? 7 : OTHERS;
      if (!STILL) { if (v < 0 && t > began + T.send && sent === Infinity) { sent = t; } if (ended === Infinity && v > T.blow + T.work) { ended = t; how = 'Delete'; } if (e > (how === 'Delete' ? 4.2 : 7)) { sent = ended = Infinity; began = t; drops = []; } }
      for (let i = 0; i < n; i++) {
        // The others rise slowly at both sides, each at its own pace, and pop near the top.
        const life = 18 + hash(i, 2) * 14, u = (t / life + hash(i, 5)) % 1, r = (18 + hash(i, 1) * 34) * (W < 820 ? 0.7 : 1), side = i % 2 ? 1 : -1, x = x0 + side * lerp(W < 820 ? 128 : 330, W / 2 + 10, (Math.floor(i / 2) + 0.5) / (n / 2)) + Math.sin(t * 0.3 + i) * 16, y = lerp(H + r, r + 16, u), a = Math.min(1, (1 - u) * 26) * 0.62;
        blow(c, x, y, r * Math.min(1, u * 9) * (u > 0.97 ? 1 + (u - 0.97) * 5 : 1), t, i * 3, a, u < 0.965 ? icons[i % 3] : null);
      }
      const up = STILL ? 1 : clamp(v / T.blow), done = ended !== Infinity, drawn = v >= 0 && !(done && how === 'Delete');
      if (drawn) {
        // It grows out of the Send button and lets go. A stopped one sinks to the ground and stands still.
        const go = outExpo(up), sink = done && how === 'Stop' ? ease(e / 1.2) : 0, r = lerp(4, R, go) * (1 - sink * 0.3), from = [x0 + Math.min(310, W / 2 - 24) - 36, H - 116], x = lerp(from[0], x0, ease(up)), y = lerp(from[1], Y, ease(up)) + (STILL ? 0 : Math.sin(t * 0.8) * 5 * (1 - sink)) + sink * 24;
        blow(c, x, y, r, t * (1 - sink * 0.0), 1, 1 - sink * 0.45, icons[0], sink);
      }
      // Deleting it: the skin breaks into drops, and there is nothing left.
      if (done && how === 'Delete' && e < 1.1) { const k = clamp(e / 1.1); if (!drops.length) drops = Array.from({ length: 46 }, (_, i) => [(i / 46) * TAU, 0.6 + hash(i, 3) * 0.9, 1.2 + hash(i, 4) * 2.4, film[i % 5]]); for (const [a, s, size, hue] of drops) { const d = R + outExpo(k) * 74 * s; c.globalAlpha = 1 - k; c.fillStyle = hue; c.beginPath(); c.arc(x0 + Math.cos(a) * d, Y + Math.sin(a) * d + k * k * 60, size, 0, TAU); c.fill(); } c.globalAlpha = 1; }
      typed(task, TASK, STILL || v >= 0 ? 1 : (t - began - 0.3) / T.type); send.disabled = v >= 0;
      if (v < 0) say('draft', '', '', BILL.draft); else if (done) say(how, ...END[how], BILL[how]); else if (up < 1) say('up', 'Creating vercel-1', 'A fresh one, with a copy of your project', BILL.up); else say('on', 'vercel-1', 'Claude works in here, for this session only', BILL.on);
      name.style.opacity = v < 0.25 ? 0 : 1; const can = v > T.blow && !done; group.style.opacity = v > T.blow ? 1 : 0; group.inert = !(v > T.blow) || (done && how === 'Delete'); choices.forEach((b, i) => { if (b.getAttribute('aria-pressed') !== String(done && END[how] === Object.values(END)[i])) b.setAttribute('aria-pressed', String(done && END[how] === Object.values(END)[i])); }); el.dataset.can = can;
    },
  };
  send.onclick = () => { sent = now; ended = Infinity; drops = []; scene.redraw(); };
  choices.forEach((b, i) => { b.onclick = () => { how = Object.keys(END)[i]; ended = now; drops = []; scene.redraw(); }; });
  return run(scene);
}
