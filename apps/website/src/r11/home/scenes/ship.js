// One line is your live product. You deploy, it climbs, an agent finds out why, and the fix waits for your press.
import { head, mark } from '../../scenes/markup.js';
import { STILL, TAU, clamp, colour, dotIcon, ease, hash, ink, lerp, run, set } from '../../scenes/scene.js';

const T = { deploy: 1.4, up: 4.2, seen: 6, fix: 8.6, auto: 15 }, SPEED = 74; // px a second
const ALSO = [['rocket', 'Deployments'], ['server', 'Servers'], ['database', 'Databases'], ['pulse', 'Monitoring'], ['chart', 'Insights'], ['search', 'Growth']];
const SAY = {
  looking: ['Looking into it', 'Checkout got slow after version 42.', 'Comparing the deploy, the logs and the database…'],
  you: ['Needs you', 'Checkout got slow after version 42.', 'A new query reads the whole orders table. I added the missing index, and all tests pass.'],
  ok: ['Fixed', 'Checkout is fast again.', 'Back to normal in under a minute. I’ll keep watching.'],
};

export const html = ({ id, more }) => `${head({ id, more, h2: 'Ship it. Then let your agents<br>watch over it.', p: 'Deploy to your own servers or the cloud. When something breaks, an agent already knows why, and brings you the fix.' })}
  <div class="sh"><canvas class="sc__c" aria-hidden="true"></canvas><div class="sh__c card"><header>${mark('codex')}<b>Codex</b><em data-s="you">${SAY.you[0]}</em></header><p class="sh__t">${SAY.you[1]}</p><p class="sh__d">${SAY.you[2]}</p><button type="button" class="act">Ship the fix</button></div></div>
  <ul class="sh__l">${ALSO.map(([icon, name]) => `<li><canvas data-icon="${icon}" width="24" height="24" aria-hidden="true"></canvas>${name}</li>`).join('')}</ul>`;

export function mount(el) {
  const canvas = el.querySelector('.sc__c'), card = el.querySelector('.sh__c'), state = card.querySelector('em'), title = card.querySelector('.sh__t'), text = card.querySelector('.sh__d'), button = card.querySelector('button'), icons = [...el.querySelectorAll('[data-icon]')];
  let W, H, small, X, floor, fixed = 0, now = 0;
  button.onclick = () => { if (!fixed) { fixed = now; if (STILL) scene.redraw(); } };
  // How slow the product is at second s, 0..1.
  const slow = (s) => {
    const up = ease((s - T.up) / 1.7), down = fixed ? (STILL ? 1 : ease((s - fixed - 0.5) / 1.8)) : 0, high = up * (1 - down);
    return 0.13 + Math.sin(s * 3.1) * 0.02 + Math.sin(s * 7.3 + 1) * 0.013 + (hash(Math.floor(s * 9), 2) - 0.5) * 0.014 * (1 + 3 * high) + 0.6 * high;
  };
  const bad = (s) => clamp((slow(s) - 0.24) / 0.2) > 0.5;
  const scene = {
    el, canvas, still: 11,
    layout(w, h, phone) { W = w; H = h; small = phone; X = small ? W * 0.8 : Math.min(W * 0.6, W / 2 + 150); floor = H - (small ? 60 : 70); icons.forEach((c) => dotIcon(c, 24)); },
    frame(c, t) {
      if (!STILL) { if (!fixed && t > T.auto) fixed = t; if (fixed && t > fixed + 6) { fixed = 0; scene.restart(); return; } }
      now = t; const rose = colour('rose'), green = colour('live'), high = H - (small ? 100 : 130), y = (s) => floor - slow(s) * high, x = (s) => X + (s - t) * SPEED, first = t - X / SPEED;
      c.strokeStyle = ink(0.08); c.lineWidth = 1; c.beginPath(); c.moveTo(0, floor + 0.5); c.lineTo(W, floor + 0.5); c.stroke();
      const trace = () => { c.beginPath(); for (let s = first - 0.2; s < t; s += 0.05) c.lineTo(x(s), y(s)); c.lineTo(X, y(t)); };
      const hue = c.createLinearGradient(0, 0, X, 0); for (let i = 0; i <= 40; i++) { const s = lerp(first, t, i / 40); hue.addColorStop(i / 40, bad(s) ? rose : fixed && s > fixed + 1 ? green : ink(0.75)); }
      trace(); c.strokeStyle = hue; c.lineWidth = 2.5; c.lineJoin = 'round'; c.stroke();
      const under = c.createLinearGradient(0, floor - high * 0.8, 0, floor); under.addColorStop(0, ink(0.1)); under.addColorStop(1, ink(0)); trace(); c.lineTo(X, floor); c.lineTo(0, floor); c.closePath(); c.fillStyle = under; c.fill();
      const good = fixed && (STILL || t > fixed + 2); c.fillStyle = bad(t) ? rose : good ? green : ink(0.9);
      c.globalAlpha = STILL ? 0.18 : 0.12 + 0.1 * Math.sin(t * 4); c.beginPath(); c.arc(X, y(t), 13, 0, TAU); c.fill(); c.globalAlpha = 1; c.beginPath(); c.arc(X, y(t), 5.5, 0, TAU); c.fill();
      c.font = `500 ${small ? 20 : 26}px Inter, sans-serif`; c.textAlign = 'right'; c.textBaseline = 'alphabetic'; c.fillText(`${Math.round((90 + slow(t) * 1150) / 10) * 10} ms`, X - 18, Math.min(...[0, 0.3, 0.6, 0.9, 1.2, 1.5].map((d) => y(t - d))) - 16);
      const flag = (s, label, fill) => {
        const at = x(s); if (t < s || at < -120) return;
        c.globalAlpha = ease((t - s) / 0.4); c.strokeStyle = ink(0.3); c.setLineDash([2, 4]); c.lineWidth = 1; c.beginPath(); c.moveTo(at, y(s) + 6); c.lineTo(at, floor); c.stroke(); c.setLineDash([]);
        c.fillStyle = fill; c.beginPath(); c.arc(at, y(s), 5, 0, TAU); c.fill(); c.font = '500 14px Inter, sans-serif'; c.textAlign = 'center'; c.fillStyle = ink(0.7); c.fillText(label, clamp(at, 60, W - 60), floor + 26); c.globalAlpha = 1;
      };
      flag(T.deploy, 'Version 42 deployed', ink(0.9)); if (fixed && !STILL) flag(fixed + 0.3, 'Fix deployed', green);
      const seen = ease((t - T.seen) / 0.5), key = good ? 'ok' : t > T.fix ? 'you' : 'looking', ready = key === 'you' && !fixed;
      card.style.opacity = seen; card.style.transform = `translateY(${((1 - seen) * 14).toFixed(1)}px)`; card.inert = seen < 0.5;
      [state, title, text].forEach((n, i) => set(n, SAY[key][i])); state.dataset.s = key; button.style.opacity = ready ? 1 : 0; button.inert = !ready;
    },
  };
  return run(scene);
}
