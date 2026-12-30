// Everything known about one crash, poured through a sieve. What helps to find the cause falls through and lands in the message; who it happened to
// stays in the sieve. Pour another occurrence, or look into the sieve yourself: the agent still gets nothing of it.
import { icon, mark as flat } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, hash, lerp, press, timeline } from '../scene.js';
import { CHECK, keys } from './parts.js';

/** What passes, for each occurrence; `kept` is what never does: [what it is, what it says, for your eyes only]. */
const POURS = [
  { name: 'Latest', when: '2 min ago, iOS Safari', good: ['TypeError in formatTotal', 'CartSummary.tsx:88', '14 steps before the crash', 'Release 4.12.0', 'Safari 18'], kept: ['Priya R.', 'priya@example.com', '203.0.113.7'] },
  { name: 'Occurrence 3 of 1.2k', when: 'Restored v1 cart, 4.12.0', good: ['TypeError in formatTotal', 'CartSummary.tsx:88', '9 steps before the crash', 'Release 4.12.0', 'Chrome 131'], kept: ['Jonas K.', 'jonas@example.com', '198.51.100.24'] },
  { name: 'First seen', when: '2 h ago, release 4.12.0', good: ['TypeError in formatTotal', 'CartSummary.tsx:88', '22 steps before the crash', 'Release 4.12.0', 'Firefox 133'], kept: ['Maya O.', 'maya@example.com', '192.0.2.61'] },
];
const WHAT = ['Name', 'Email', 'IP address'], ALSO = ['Frame local variables', 'Raw request data'], PICK = 1;
const SAYS = { pour: '<b>Five things that help</b> reach the agent. Who it happened to stays with you.', look: '<b>You can look.</b> It is shown on your screen, and still never sent.' };
/** Where each piece lies in the sieve, and where it falls through, in hundredths of the bowl. */
const LIES = [[21, 30], [77, 29], [49, 27], [34, 57], [69, 60]], FALLS = [36, 63, 37, 66, 50];

const good = (p) => p.good.map((t, i) => `<li style="--x:${FALLS[i]}">${CHECK}${t}</li>`).join('');
const kept = (p, open) => [...WHAT.map((w, i) => [open ? p.kept[i] : w, true]), ...ALSO.map((w) => [w])].map(([t, who], i) => `<li style="--x:${LIES[i][0]};--y:${LIES[i][1]};--r:${[-6, 5, 2, 4, -5][i]}deg"${open && who ? ' data-open' : ''}>${icon(who ? 'lock' : 'terminal', 13)}${t}</li>`).join('');
const MESH = `<svg class="sv__b" viewBox="0 0 560 250" aria-hidden="true"><defs><pattern id="sv-m" width="13" height="13" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0H13M0 0V13" stroke="var(--wire)" stroke-width="1.7"/></pattern></defs>
  <path d="M22 26C30 160 150 236 280 236S530 160 538 26z" fill="var(--in)"/><path d="M22 26C30 160 150 236 280 236S530 160 538 26z" fill="url(#sv-m)"/><path d="M22 26C30 160 150 236 280 236S530 160 538 26" fill="none" stroke="var(--rim-2)" stroke-width="5"/></svg>`;
const RIM = '<svg class="sv__o" viewBox="0 0 560 250" aria-hidden="true"><rect x="6" y="12" width="548" height="24" rx="12" fill="var(--rim)"/><rect x="18" y="16" width="524" height="6" rx="3" fill="#fff" opacity=".45"/></svg>';
const HAND = '<svg class="sv__h" viewBox="0 0 700 110" preserveAspectRatio="xMinYMid slice" aria-hidden="true"><rect x="-10" y="40" width="190" height="22" rx="11" fill="#c98a4b"/><rect x="-10" y="44" width="190" height="6" rx="3" fill="#fff" opacity=".25"/><path d="M168 30h60v46h-60z" fill="#f0c39b"/><path d="M120 34c0-12 14-14 22-12h50v58h-46c-18 2-28-8-26-22z" fill="#f0c39b"/><path d="M128 38h34M126 51h36M129 64h32" stroke="#d9a47a" stroke-width="3" stroke-linecap="round"/><path d="M212 18h488v72H212z" fill="#5878e0"/><path d="M206 14h26v80h-26z" fill="#4563c6"/></svg>';

export const html = `<div class="sv">${keys('Which occurrence', POURS.map((p) => p.name), PICK)}
  <div class="sv__a"><div class="sv__s">${MESH}<ul class="sv__k" aria-label="Stays with you">${kept(POURS[PICK])}</ul>${RIM}${HAND}</div><button type="button" class="sv__eye" aria-pressed="false">${icon('eye', 16)}<span>Show event user details</span></button>
    <ul class="sv__d" aria-hidden="true">${good(POURS[PICK])}</ul>
    <div class="aui sv__m"><p class="sv__t"><span>${mark('sentry')}CHECKOUT-WEB-4F2</span><small>${POURS[PICK].when}</small></p><ul aria-label="Goes to the agent">${good(POURS[PICK])}</ul><p class="sv__q">Why do restored carts crash in formatTotal?</p><p class="sv__r"><span>${flat('antigravity', 15)}Antigravity</span><i>${icon('arrowUp', 15)}</i></p></div></div>
  <p class="is-say ed-reserve"><span aria-live="polite">${SAYS.pour}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.sv'), buttons = [...el.querySelectorAll('.is-keys button')], bowl = el.querySelector('.sv__s'), inside = el.querySelector('.sv__k'), drops = el.querySelector('.sv__d'), msg = el.querySelector('.sv__m'), list = msg.querySelector('ul'), when = msg.querySelector('small'), eye = el.querySelector('.sv__eye'), say = el.querySelector('.is-say span');
  let cur = PICK, since = 0, now = 0, held = false, open = false, drop = 0, tall = 0, bits = [], rows = [];
  const measure = () => { const a = bowl.getBoundingClientRect(), b = list.getBoundingClientRect(); tall = a.height; drop = b.top - a.top; };
  const look = (on) => { open = on; eye.setAttribute('aria-pressed', String(on)); eye.lastElementChild.textContent = on ? 'Hide event user details' : 'Show event user details'; inside.innerHTML = kept(POURS[cur], on); bits = [...inside.children]; say.innerHTML = on ? SAYS.look : SAYS.pour; };
  const pour = (i, t = now) => { cur = i; since = t; press(buttons, i); look(false); drops.innerHTML = good(POURS[i]); list.innerHTML = good(POURS[i]); when.textContent = POURS[i].when; rows = [...list.children]; bits = [...inside.children]; };
  function frame(t) {
    now = t; if (STILL) return; if (!held && t - since > 9) pour((cur + 1) % POURS.length, t);
    const u = t - since, shake = u > 0.5 && u < 2.7 ? Math.sin(u * 26) * 6 * Math.min(1, (2.7 - u) * 2) : 0; bowl.style.transform = `translateX(${shake.toFixed(1)}px) rotate(${(shake * 0.12).toFixed(2)}deg)`;
    // Everything falls in from above; what is kept bounces once and stays.
    bits.forEach((li, i) => { const k = clamp((u - 0.06 * i) / 0.5), jig = shake && k === 1 ? Math.abs(Math.sin(u * 19 + i * 2)) * 9 : 0; li.style.transform = `translate(-50%, -50%) translateY(${(-(1 - k * k) * 240 - jig).toFixed(1)}px) rotate(${(k < 1 ? hash(i) * 80 - 40 : [-6, 5, 2, 4, -5][i]).toFixed(1)}deg)`; li.style.opacity = clamp(k * 5); });
    [...drops.children].forEach((li, i) => {
      const inn = clamp((u - 0.04 - 0.07 * i) / 0.5), out = clamp((u - 1 - i * 0.3) / 0.52), y = out ? lerp(tall * 0.62, drop, out * out) : lerp(-150, tall * 0.62, inn * inn);
      li.style.transform = `translate(-50%, ${(y - (inn === 1 && !out ? Math.abs(Math.sin(u * 21 + i)) * 10 : 0)).toFixed(1)}px)`; li.style.opacity = out < 1 && inn > 0 ? 1 : 0; rows[i]?.toggleAttribute('data-in', out >= 1);
    });
  }
  buttons.forEach((b, i) => { b.onclick = () => { held = true; if (STILL) { pour(i); return; } pour(i); }; });
  eye.onclick = () => { held = true; look(!open); };
  measure(); addEventListener('resize', measure); el.toggleAttribute('data-live', !STILL); pour(PICK, 0);
  return timeline({ el, frame });
}
