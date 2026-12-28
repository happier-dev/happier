// A long drive, and the back seat keeps asking whether you are there yet: that is an assistant that has to check. Then the driver, who is
// Happier, says when there is something to say, and everybody in the back can sleep. The road signs are the three moments it tells.
import { STILL, clamp, hash, press, timeline } from '../scene.js';
import { buddy, keys, whoIs } from './parts.js';

const NEWS = [
  { sign: 'A session needs you', at: '09:12', says: '<b>Import speed-up needs you.</b> Keep the old CSV format?', who: 0 },
  { sign: 'A session finished', at: '09:40', says: '<b>Fix the flaky login test finished.</b> Pull request #318 is ready.', who: 1 },
  { sign: 'A workflow run finished', at: '10:05', says: '<b>Nightly dependency run finished.</b> 9 updated, 412 tests pass.', who: 2 },
];
const BACK = ['chatgpt', 'claude', 'grok-bot'], NAG = ['Are we there yet?', 'Is it done?', 'And now?', 'What about now?', 'Are we there yet?', 'Now?'];
const wheel = (x) => `<g class="wheel" style="transform-origin:${x}px 228px"><circle cx="${x}" cy="228" r="34" fill="#1d1c20"/><circle cx="${x}" cy="228" r="16" fill="#e9e2d2"/><path d="M${x} 214v28M${x - 14} 228h28" stroke="#8c8577" stroke-width="4"/></g>`;
const INSIDE = '<svg class="ccq__i" viewBox="0 0 640 264" aria-hidden="true"><rect x="40" y="40" width="560" height="110" rx="20" fill="#241a22"/><path d="M518 150l22-44" stroke="#0e0b0e" stroke-width="7"/><path d="M528 96l24 14" stroke="#0e0b0e" stroke-width="8" stroke-linecap="round"/></svg>';
/** A camper van with its windows cut out, so whoever sits inside looks through them. */
const VAN = `<svg class="ccq__v" viewBox="0 0 640 264" aria-hidden="true"><path fill="var(--van2)" d="M60 20h470q30 0 44 22l28 48h-30V56H40V40q0-20 20-20z"/><path fill="var(--van)" fill-rule="evenodd" d="M36 48q0-14 14-14h500q22 0 34 20l34 60q12 20 12 44v44q0 26-26 26H36q-20 0-20-20V90q0-24 20-42zM58 56q-10 0-10 10v62q0 10 10 10h104q10 0 10-10V66q0-10-10-10zM200 56q-10 0-10 10v62q0 10 10 10h104q10 0 10-10V66q0-10-10-10zM342 56q-10 0-10 10v62q0 10 10 10h104q10 0 10-10V66q0-10-10-10zM486 56q-10 0-10 10v62q0 10 10 10h112q8 0 4-10l-34-62q-6-10-18-10z"/>
  <path d="M16 160h614v18H16z" fill="var(--van2)"/><path d="M468 146v76" stroke="rgba(0,0,0,.18)" stroke-width="3"/><circle cx="614" cy="192" r="11" fill="#ffe7a0"/><rect x="14" y="182" width="12" height="22" rx="3" fill="#d9483c"/><path d="M10 214h626v12H10z" fill="#d9d2c4"/>${wheel(132)}${wheel(508)}
  <path d="M96 18h180v-10H96zM300 18h90V2h-90z" fill="#8c5a34"/></svg>`;
const hills = (n, s, base, amp) => { let d = `M0 200V${base}`; for (let i = 0; i < n; i++) d += `Q${(i + 0.5) * (1200 / n)} ${base - amp * (0.6 + hash(i, s))} ${(i + 1) * (1200 / n)} ${base}`; return `${d}V200z`; };
const strip = (cls, inner) => `<div class="ccq__h ${cls}" aria-hidden="true">${[0, 1, 2, 3].map(() => `<svg viewBox="0 0 1200 200">${inner}</svg>`).join('')}</div>`;
const pine = (x, h) => `<path transform="translate(0 -46)" d="M${x} ${200 - h}l${h * 0.28} ${h * 0.86}h-${h * 0.22}V200h-${h * 0.12}v-${h * 0.14}h-${h * 0.22}z"/>`;

export const html = `<article id="events" class="ccq" data-m="tell" data-n="0"><div class="ccq__s"><i class="ccq__u" aria-hidden="true"></i>${strip('ccq__h1', `<path d="${hills(3, 2, 150, 120)}"/>`)}${strip('ccq__h2', `<path d="${hills(5, 5, 170, 90)}"/>${[90, 130, 410, 640, 676, 990, 1120].map((x, i) => pine(x, 62 + hash(i, 4) * 40)).join('')}`)}
    ${NEWS.map((n) => `<p class="ccq__n"><span>${n.sign}</span></p>`).join('')}<i class="ccq__r" aria-hidden="true"></i>
    <div class="ccq__c">${INSIDE}${BACK.map((id, i) => `<div class="ccq__k" style="--i:${i};--c:${whoIs(id).hue}">${buddy(whoIs(id).mark)}</div>`).join('')}<div class="ccq__k ccq__d" style="--i:3;--c:#f0ece2">${buddy('happier')}</div>${VAN}
      ${BACK.map((_, i) => `<q class="ccq__q" style="--i:${i}">Are we there yet?</q>`).join('')}${BACK.map((_, i) => `<i class="ccq__z" style="--i:${i}" aria-hidden="true">z</i>`).join('')}
      <div class="ccq__t">${NEWS.map((n, i) => `<p data-i="${i}"><small>${n.at}</small>${n.says}</p>`).join('')}</div></div></div>
  ${keys('How your assistant finds out', ['It keeps asking', 'Happier tells it'], 1)}</article>`;

/** Seconds: first the back seat asks, then the three signs go by. */
const ASK = 3.6, GAP = 3.9, LAP = ASK + GAP * NEWS.length + 0.4;
export function mount(host) {
  const el = host.querySelector('.ccq'), stage = el.querySelector('.ccq__s'), car = el.querySelector('.ccq__c'), [far, near] = el.querySelectorAll('.ccq__h'), signs = [...el.querySelectorAll('.ccq__n')], kids = [...el.querySelectorAll('.ccq__k')], asks = [...el.querySelectorAll('.ccq__q')], wheels = [...el.querySelectorAll('.wheel')], buttons = [...el.querySelectorAll('.ca-k button')];
  let mode = null, began = 0, held = false, way = 0, scene, last = -1;
  const pick = (m) => { if (mode === m) return; mode = m; el.dataset.m = m ? 'tell' : 'ask'; press(buttons, m); };
  scene = timeline({ el, still: 0, frame(t, dt) {
    const W = stage.clientWidth, phone = innerWidth < 820; let u = t - began; if (STILL) u = mode === 0 ? 1 : ASK + 2.2;
    if (!STILL && u > LAP) { began = held ? t - ASK : t; u = t - began; } if (!STILL && held && mode === 0 && u > ASK - 0.2) { began = t; u = 0; } pick(u < ASK ? 0 : 1);
    way += dt * (phone ? 210 : 330); const k = Math.max(1, W / 1920);
    far.style.transform = `translateX(${(-(way * 0.12) % 1200).toFixed(1)}px)`; near.style.transform = `translateX(${(-(way * 0.45) % 1200).toFixed(1)}px)`; wheels.forEach((w) => { w.style.transform = `rotate(${(way * 1.5 % 360).toFixed(0)}deg)`; });
    car.style.transform = `translateX(-50%) translateY(${(Math.sin(t * 9) * 1 + Math.sin(t * 5.3) * 1.1).toFixed(1)}px)`;
    // A sign goes by behind the van; as it does, the driver says it and one of the back seat wakes up.
    let now = -1; signs.forEach((s, i) => { const v = (u - ASK - i * GAP) / GAP, x = W * 0.5 + (0.32 - v) * (W * 0.9 + 700) * k; s.style.transform = `translateX(${x.toFixed(1)}px)`; s.style.opacity = u > ASK - 1 || STILL ? 1 : 0; if (v > 0.12 && v < 0.96) now = i; }); el.dataset.n = now;
    const n = Math.floor(u / 0.62); asks.forEach((q, i) => { const on = mode === 0 && (STILL ? i !== 1 : n % 3 === i || (n + 3 - i) % 3 === 1); q.toggleAttribute('data-on', on); if (on && n % 3 === i && n !== last) { last = n; q.textContent = NAG[n % NAG.length]; } });
    kids.forEach((c, i) => { const wakes = mode === 1 && now === i, up = mode === 0 && i < 3 ? Math.abs(Math.sin(t * 7 + i * 1.3)) * 9 : wakes ? 4 : i < 3 ? -10 : 0; c.style.transform = `translateY(${(-up).toFixed(1)}px) rotate(${(mode === 0 && i < 3 ? Math.sin(t * 7 + i) * 6 : i < 3 && !wakes ? 11 + Math.sin(t * 1.3 + i) * 2 : Math.sin(t * 2) * 2).toFixed(1)}deg)`; c.toggleAttribute('data-sleeps', mode === 1 && i < 3 && !wakes); });
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; mode = null; began = scene.t - (i ? ASK : 0); if (STILL) { pick(i); } scene.redraw(); }; });
}
