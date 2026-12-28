// You are at the beach, your computer is at home, and your arm is long enough. What your finger does on the phone, the hand does at the desk:
// labels come out of the printer, the lamp goes off. Move your finger over the phone and the hand comes along.
import { STILL, TAU, clamp, ease, press, run, set } from '../scene.js';
import { keys } from '../voice/parts.js';

const BEACH = `<svg viewBox="0 0 520 420" aria-hidden="true"><circle cx="352" cy="212" r="36" fill="var(--late)"/><path d="M0 214h452q44 0 44 44v20H0z" fill="var(--sea)"/><path d="M0 254q60-12 120 0t120 0 120 0 136 4v8H0z" fill="#fff" opacity=".6"/><path d="M0 262q250-6 420 4 100 22 92 154H0z" fill="var(--sand)"/><path d="M118 60L96 340" stroke="#efe6d6" stroke-width="7" stroke-linecap="round"/><path d="M8 102Q48 22 128 34t104 96q-54-22-104-28T8 102z" fill="#e9573f"/><path d="M48 62q30-26 80-28-28 26-28 66l-38 1q-22 0-14-39zM128 34q48 26 48 74l-38-7q12-34-10-67z" fill="#fff4e0"/>
  <path d="M150 330l42-96M150 330l126-14M264 318l24 46M168 296l-18 66" stroke="#8a5a34" stroke-width="7" stroke-linecap="round"/><path d="M190 238q-14 60-4 72 44 14 92 6" fill="none" stroke="#4c7fc0" stroke-width="13" stroke-linecap="round"/>
  <path d="M206 306q20-14 62-2l54 16" fill="none" stroke="#f0c39b" stroke-width="17" stroke-linecap="round"/><path d="M196 300q-8-46 22-50 26 2 26 32l-4 24z" fill="#e8b04a"/><circle cx="220" cy="222" r="23" fill="#f0c39b"/><path d="M196 222q-4-30 24-30t24 20q-16 2-24-3-6 10-14 9v10z" fill="#3a2a22"/><path d="M226 222h18" stroke="#1d2233" stroke-width="8" stroke-linecap="round"/><path d="M212 268q-22 20 6 28 14 2 26-6" fill="none" stroke="#c98f2c" stroke-width="12" stroke-linecap="round"/><rect x="238" y="262" width="17" height="30" rx="4" fill="#14161f" transform="rotate(16 246 277)"/></svg>`;
const HOME = `<svg viewBox="0 0 520 420" aria-hidden="true"><path d="M20 90L270 0l250 90v330H20z" fill="var(--wall)"/><path d="M0 98L270 0l250 90v22L270 24 6 122z" fill="#7d3b2c"/><path class="var__room" d="M44 122h456v266H44z" fill="var(--room)"/><path d="M44 388h476v32H44z" fill="#6b4a33"/><path d="M80 300h400v13H80z" fill="#8a5a34"/><path d="M96 313v75M464 313v75" stroke="#6b4a33" stroke-width="11"/><path d="M262 272h36l8 28h-52z" fill="#3a3f4b"/><rect x="376" y="262" width="92" height="38" rx="8" fill="#e6e2da"/><rect x="386" y="252" width="72" height="12" rx="3" fill="#bdb8ae"/><path d="M388 292h68" stroke="#4b4e56" stroke-width="4"/><g class="var__lamp"><path d="M98 300v-56l28-26" fill="none" stroke="#3a3f4b" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><path d="M112 200l36 30-32 4z" fill="#e9a13b"/><path class="var__glow" d="M140 224l110 76H96z" fill="#ffe08a" opacity=".5"/></g></svg>`;
/** The same small program on the computer and on the phone. */
const WINDOW = (big) => `<div class="var__p"${big ? '' : ' data-touch'}><p><i></i><i></i><i></i>Shop</p><div><span>Labels</span><b data-n>0</b><em data-print>Print</em></div><div><span>Lamp</span><u></u></div><svg class="var__c" width="16" height="18" viewBox="0 0 18 20"><path d="M2 1.6 15.6 9.3 9.4 10.9 6.3 16.6z" fill="#1f5fd0" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg></div>`;
const SAY = ['Print forty labels for tomorrow.', 'Turn the lamp off, please.'];
/** Where the finger goes, in hundredths of the small program: the number, Print, the lamp. */
const STOPS = { rest: [52, 88], n: [55, 44], print: [84, 44], lamp: [84, 74] };

export const html = `<div class="var"><div class="var__beach" aria-hidden="true">${BEACH}</div><div class="var__home" aria-hidden="true">${HOME}<div class="var__screen">${WINDOW(true)}</div><div class="var__out">${'<i></i>'.repeat(6)}</div></div><canvas aria-hidden="true"></canvas>
  <div class="var__phone"><p>Your computer at home</p>${WINDOW(false)}<span class="var__say">“${SAY[0]}”</span></div></div>
  ${keys('Say it from the beach', SAY.map((s) => `“${s}”`))}`;

export function mount(host) {
  const el = host.querySelector('.var'), canvas = el.querySelector('canvas'), programs = [...el.querySelectorAll('.var__p')], [far, near] = programs, screen = el.querySelector('.var__screen'), beach = el.querySelector('.var__beach'), words = el.querySelector('.var__say'), cursors = programs.map((p) => p.querySelector('.var__c')), asks = [...host.querySelectorAll('.v-keys button')];
  let W, H, on = 0, start = 0, now = 0, at = [...STOPS.rest], from = at, own = 0, n = 0, dark = false, printed = false;
  const go = (i) => { on = i; start = now; own = 0; press(asks, i); set(words, `“${SAY[i]}”`); dark = false; if (!i) { n = 0; printed = false; } };
  const show = () => { programs.forEach((p) => { set(p.querySelector('[data-n]'), String(n)); p.toggleAttribute('data-dark', dark); }); el.toggleAttribute('data-dark', dark); el.toggleAttribute('data-printed', printed); };
  const scene = {
    el, canvas, still: 6, threshold: 0.3, layout(w, h) { W = w; H = h; },
    frame(c, t) {
      now = t; const u = STILL ? 6 : t - start; if (!own) { if (!STILL && u > 7.4) { go(1 - on); }
        const plan = on ? [[0.5, 'rest'], [1.5, 'lamp'], [6, 'lamp']] : [[0.4, 'rest'], [1.2, 'n'], [2.1, 'n'], [2.9, 'print'], [6, 'print']]; let k = plan.findIndex(([s]) => u < s); if (k < 0) k = plan.length - 1; const a = STOPS[plan[Math.max(0, k - 1)][1]], b = STOPS[plan[k][1]], s0 = k ? plan[k - 1][0] : 0, q = ease((u - s0) / Math.min(0.8, plan[k][0] - s0)); at = [a[0] + (b[0] - a[0]) * q, a[1] + (b[1] - a[1]) * q];
        if (!on) { n = Math.round(clamp((u - 1.25) / 0.7) * 40); printed = u > 3; } else dark = u > 1.6; show(); } else if (!STILL && t - own > 6) { go(0); }
      cursors.forEach((g, i) => { const p = programs[i]; g.style.transform = `translate(${((p.offsetWidth * at[0]) / 100).toFixed(1)}px, ${((p.offsetHeight * at[1]) / 100).toFixed(1)}px)`; });
      // The arm: out of the deckchair, over everything, down to the desk.
      const o = canvas.getBoundingClientRect(), s = screen.getBoundingClientRect(), b = beach.getBoundingClientRect(), phone = W < 820, x0 = b.left - o.left + b.width * 0.44, y0 = b.top - o.top + b.height * 0.645, x1 = s.left - o.left + (s.width * at[0]) / 100 + 12, y1 = s.top - o.top + (s.height * at[1]) / 100 + 14, wave = STILL ? 0 : Math.sin(t * 1.5) * 5;
      const p = phone ? [[x0, y0], [x0 + 120, y0 - 20], [W - 6, y0 + 40 + wave], [W - 16, (y0 + y1) / 2 + 20], [W * 0.94, y1 + 70], [x1 + 34, y1 + 44], [x1 + 4, y1 + 6]] : [[x0, y0], [x0 + W * 0.05, y0 + 14], [W * 0.36, H * 0.6 + wave], [W * 0.44, H * 0.16 - wave], [W * 0.55, H * 0.14 + wave], [W * 0.6, H * 0.66 - wave], [x1 - 60, y1 + 74], [x1 + 2, y1 + 12]];
      const line = () => { c.beginPath(); c.moveTo(...p[0]); for (let i = 1; i < p.length - 1; i++) { const m = [(p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2]; c.quadraticCurveTo(...p[i], ...(i === p.length - 2 ? p[i + 1] : m)); } };
      c.lineCap = c.lineJoin = 'round'; line(); c.strokeStyle = '#c98f2c'; c.lineWidth = phone ? 17 : 23; c.stroke(); line(); c.strokeStyle = '#e8b04a'; c.lineWidth = phone ? 11 : 15; c.stroke();
      const [ax, ay] = p.at(-2), [hx, hy] = p.at(-1), a = Math.atan2(hy - ay, hx - ax), r = phone ? 9 : 12; c.save(); c.translate(hx, hy); c.rotate(a); c.fillStyle = '#fff4e0'; c.beginPath(); c.roundRect(-r * 2.6, -r * 1.15, r * 1.1, r * 2.3, 4); c.fill(); c.fillStyle = '#f0c39b'; c.beginPath(); c.arc(-r * 0.7, 0, r * 1.15, 0, TAU); c.fill(); c.strokeStyle = '#f0c39b'; c.lineWidth = r * 0.72; c.beginPath(); c.moveTo(-r * 0.4, -r * 0.4); c.lineTo(r * 1.1, -r * 0.3); c.stroke(); c.restore();
      // Somebody found a place to sit.
      if (!phone) { const gx = W * 0.495, gy = H * 0.152 - 25 + wave * 0.1; c.fillStyle = '#fff'; c.beginPath(); c.ellipse(gx, gy, 21, 11, -0.12, 0, TAU); c.fill(); c.beginPath(); c.arc(gx + 19, gy - 10, 8, 0, TAU); c.fill(); c.fillStyle = '#9aa7b4'; c.beginPath(); c.ellipse(gx - 7, gy - 1, 15, 6, -0.3, 0, TAU); c.fill(); c.fillStyle = '#f08c2e'; c.beginPath(); c.moveTo(gx + 26, gy - 12); c.lineTo(gx + 37, gy - 8); c.lineTo(gx + 26, gy - 6); c.fill(); c.fillStyle = '#1d2233'; c.beginPath(); c.arc(gx + 21, gy - 12, 1.6, 0, TAU); c.fill(); }
    },
  };
  const move = (e) => { const r = near.getBoundingClientRect(); own = now || 1; at = [clamp(((e.clientX - r.left) / r.width) * 100, 4, 94), clamp(((e.clientY - r.top) / r.height) * 100, 8, 92)]; if (STILL) scene.redraw(); };
  near.addEventListener('pointermove', move); near.addEventListener('click', (e) => { move(e); const [x, y] = at; if (y > 60) dark = !dark; else if (x > 68) { n = n || 40; printed = false; show(); void el.offsetWidth; printed = true; } else n = n >= 40 ? 0 : n + 10; show(); });
  asks.forEach((b, i) => { b.onclick = () => { go(i); scene.redraw(); }; });
  return run(scene);
}
