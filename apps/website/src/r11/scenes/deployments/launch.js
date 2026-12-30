// A launch pad at night, and a baguette for a rocket. Three agents go through their part and say Go; then everybody looks at you, because
// only you have the button. After the start one of them stays and watches the sky.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, TAU, clamp, hash, run } from '../scene.js';

const CREW = [['claude', 'Claude', 'Writes the setup'], ['codex', 'Codex', 'Tries the preview'], ['antigravity', 'Antigravity', 'Reads the logs']], EACH = 1.5, READY = 0.6 + CREW.length * EACH, FLY = 4.2;
const SAYS = { check: '<b>Version 43 of Rye &amp; Co.</b> The agents go through their list.', wait: '<b>Waiting for you.</b> Rye &amp; Co. version 43, on your own server.', fly: '<b>Live. You approved it at 22:40.</b> Claude stays and watches.', stop: '<b>Nothing was deployed.</b> It stays on the pad until you say so.' };
const ROCKET = '<svg class="la__r" viewBox="0 0 120 262" aria-hidden="true"><path d="M34 168L8 214v26l30-20zM86 168l26 46v26l-30-20z" fill="#d9603b"/><path d="M60 4c26 26 34 66 34 108v84c0 18-14 28-34 28s-34-10-34-28v-84C26 70 34 30 60 4z" fill="#d1914a"/><path d="M46 30c-10 24-13 52-13 82v84" fill="none" stroke="#e9b671" stroke-width="8" stroke-linecap="round"/><path d="M44 74l34-18M38 106l46-22M36 172l48-22M38 202l46-22" stroke="#f8e2b6" stroke-width="7" stroke-linecap="round"/><circle cx="60" cy="130" r="17" fill="#fbf3e2"/><circle cx="60" cy="130" r="11.5" fill="#2b4b7c"/><path d="M55 126q3-5 8-5" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/><path d="M42 224h36l5 16H37z" fill="#4b4f5c"/></svg>';
const TOWER = '<svg class="la__t" viewBox="0 0 90 290" aria-hidden="true"><g fill="none" stroke="#8391ad" stroke-width="4"><path d="M20 290V14M62 290V14M20 14h42M20 60l42 46M62 60L20 106M20 106l42 46M62 106L20 152M20 152l42 46M62 152l-42 46M20 198l42 46M62 198l-42 46M20 60h42M20 106h42M20 152h42M20 198h42M20 244h42"/></g><path d="M62 92h28v7H62zM62 176h28v7H62z" fill="#c4cde0"/><circle class="la__beacon" cx="41" cy="7" r="6" fill="#ff6f52"/></svg>';

export const html = `<div class="la" data-s="wait"><div class="la__g"><canvas aria-hidden="true"></canvas><ol>${CREW.map(([id, name, does]) => `<li data-ok><i>${mark(id)}</i><b>${does}</b><span>${name}</span></li>`).join('')}</ol>
    <div class="la__pad">${TOWER}${ROCKET}</div>
    <div class="la__b"><p>Put it live?</p><button type="button" class="la__go">Deploy</button><button type="button">Not yet</button></div></div>
  <p class="la__s ed-reserve"><span aria-live="polite">${SAYS.wait}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.la'), canvas = el.querySelector('canvas'), crew = [...el.querySelectorAll('li')], rocket = el.querySelector('.la__r'), [yes, no] = el.querySelectorAll('button'), line = el.querySelector('.la__s > span'); let state = 'wait', since = 0, start = 0, now = 0, pad, W, H;
  const show = (next) => { if (state === next) return; state = el.dataset.s = next; since = now; line.innerHTML = SAYS[next]; yes.inert = next !== 'wait'; no.inert = next !== 'wait'; };
  /** How far up the rocket is, in px, `u` seconds after the start. */
  const height = (u) => (u < 0.7 ? 0 : 150 * (u - 0.7) ** 2.1);
  const scene = {
    el, canvas, still: READY + 1, threshold: 0.25,
    layout(w, h) { W = w; H = h; const b = canvas.getBoundingClientRect(), r = rocket.parentElement.getBoundingClientRect(); pad = [r.left - b.left + r.width / 2, r.bottom - b.top - 10]; },
    frame(c, t) {
      now = t; const u = t - start, v = t - since, fly = state === 'fly';
      if (!STILL) { if (state === 'check' && u > READY) show('wait'); else if (state === 'wait' && v > 7) show('fly'); else if ((fly && v > FLY + 4) || (state === 'stop' && v > 5)) { start = t; show('check'); } }
      crew.forEach((li, i) => { const ok = STILL || state !== 'check' || u > 0.6 + (i + 1) * EACH - 0.3; if (li.hasAttribute('data-ok') !== ok) li.toggleAttribute('data-ok', ok); const busy = state === 'check' && !ok && u > 0.6 + i * EACH - 0.3; if (li.hasAttribute('data-busy') !== busy) li.toggleAttribute('data-busy', busy); });
      const up = STILL ? (fly ? 900 : 0) : fly ? height(v) : 0, shake = fly && !STILL && v < 1.7 ? Math.sin(t * 70) * 1.6 : 0, rise = state === 'check' && !STILL ? clamp(u / 0.8) : 1; rocket.style.transform = `translate(${shake.toFixed(1)}px, ${(-up + (1 - rise) * 40).toFixed(1)}px)`; rocket.style.opacity = up > 860 ? 0 : rise;
      const [x, y] = pad, far = H * 0.02; for (let i = 0; i < 60; i++) { const sx = hash(i, 2) * W, sy = hash(i, 3) * (H - 130) + far; c.fillStyle = `rgba(255,255,255,${0.16 + 0.3 * Math.abs(Math.sin(t * 0.7 + i))})`; c.beginPath(); c.arc(sx, sy, 0.8 + hash(i, 4), 0, TAU); c.fill(); }
      const smoke = (n, life, spread, lift, size, alpha) => { for (let i = 0; i < n; i++) { const p = ((t * (0.7 + hash(i, 6) * 0.6)) / life + hash(i, 7)) % 1, side = hash(i, 8) * 2 - 1; c.globalAlpha = alpha * (1 - p); c.fillStyle = '#dfe6f2'; c.beginPath(); c.arc(x + side * spread * p + side * 14, y - lift * p * hash(i, 9), size * (0.4 + p), 0, TAU); c.fill(); } c.globalAlpha = 1; };
      if (STILL) return; if (state === 'wait' || state === 'check') smoke(9, 3, 60, 20, 15, state === 'wait' ? 0.24 : 0.12);
      if (fly) {
        const flame = clamp(v / 0.4), foot = y - up; if (foot > -80) { const long = (54 + up * 0.12) * flame * (0.85 + 0.15 * Math.sin(t * 50)); for (const [w, l, hue] of [[19, 1, '#ff8a3c'], [12, 0.72, '#ffd36e'], [6, 0.45, '#fff8e0']]) { c.fillStyle = hue; c.beginPath(); c.moveTo(x - w, foot); c.quadraticCurveTo(x - w * 0.7, foot + long * l * 0.7, x, foot + long * l); c.quadraticCurveTo(x + w * 0.7, foot + long * l * 0.7, x + w, foot); c.fill(); } }
        smoke(46, 2.2, 300 + v * 30, 70, 38, 0.6 * clamp(v * 2) * clamp((6.5 - v) / 3)); for (let i = 0; i < 26; i++) { const h = (i / 26) * Math.min(up, H + 200); c.globalAlpha = 0.34 * clamp((5 - v) / 3) * clamp(up / 80); c.fillStyle = '#dfe6f2'; c.beginPath(); c.arc(x + Math.sin(i * 2.4 + t * 0.6) * (5 + v * 3), y - h, 11 + v * 5, 0, TAU); c.fill(); } c.globalAlpha = 1;
      }
    },
  };
  yes.onclick = () => { show('fly'); scene.redraw(); }; no.onclick = () => { show('stop'); scene.redraw(); };
  return run(scene);
}
