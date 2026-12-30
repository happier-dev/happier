// A pavement of wet cement, from one side of the screen to the other. What you decide you press into it with your hand: what, why, and who. An
// agent that comes along looks down, and walks on without asking. The lead's decisions have the print of its own hand; when you correct one,
// the trowel goes over it. Take one back, and the next agent stops there and asks.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { robot } from './parts.js';

const HAND = '<svg viewBox="0 0 90 100" aria-hidden="true"><g class="ce-p"><path d="M26 50V24M42 46V14M58 47V18M72 54V32" stroke-width="13"/><path d="M20 72L8 54" stroke-width="13"/><path d="M20 52h58v18q-2 24-28 24T20 74z" stroke-width="3"/></g></svg>', GRIP = '<svg viewBox="0 0 90 100" aria-hidden="true"><g class="ce-p"><path d="M30 46V20h-12M60 46V20h12" stroke-width="12" stroke-linejoin="round"/><path d="M22 48h46v34H22z" stroke-width="10" stroke-linejoin="round"/></g></svg>';
/** From the page's own history: what was decided, why, and who gave the answer. */
const SLABS = [
  { what: 'Clear a saved cart at sign-out', why: 'Shared devices', who: 'You', at: 'Mon 09:06' },
  { what: 'Stripe’s gift card field', why: 'No card data on our side', who: 'You', at: 'Mon 09:06' },
  { what: 'Round refunds half-up', why: 'Half-even was a cent off', who: 'Corrected by you', at: 'Mon 09:11', was: 'Round refunds half-even' },
  { what: 'Balances in the cart’s currency', why: 'One total, one currency', who: 'You', at: 'Mon 09:08' },
  { what: '“Sold out”, not “unavailable”', why: 'Your words for the shop', who: 'The lead', at: 'Mon 08:40', robot: true },
];
const mark = (s) => `<div class="ce__m">${s.robot ? GRIP : HAND}<p><b>${s.what}</b><span>${s.why}</span><small>${s.who}, ${s.at}</small></p></div>`;
const TROWEL = '<svg viewBox="0 0 130 90" aria-hidden="true"><path d="M4 62l80-22 22 22-22 22z" fill="#c3c9d2"/><path d="M4 62l80-22 22 22z" fill="#e3e7ec"/><path d="M80 60q16-34 30-34" fill="none" stroke="#8b94a6" stroke-width="7"/><path d="M100 30l22-16" stroke="#a5552f" stroke-width="15" stroke-linecap="round"/></svg>';
const SAY = { read: 'It looks down, finds the answer, and walks on.', back: 'Taken back. The next agent that needs it asks you again.', again: 'Decided again. The earlier answer stays in History.' }, KEY = ['Take it back', 'Decide it again'], MID = 2;

export const html = `<div class="ce" data-s="read"><div class="ce__s"><i class="ce__road" aria-hidden="true"></i><ol>${SLABS.map((s, i) => `<li data-n="${i}">${mark(s)}</li>`).join('')}</ol>
    ${['codex', 'claude', 'antigravity'].map((id, i) => `<div class="ce__a" data-w="${i}" aria-hidden="true"><i>${robot(id)}</i><p></p></div>`).join('')}<i class="ce__t" aria-hidden="true">${TROWEL}</i><i class="ce__h" aria-hidden="true">${HAND}</i></div>
  <p class="ce__go"><button type="button" class="go"><span class="ed-reserve"><span>${KEY[0]}</span>${reserveHTML(KEY)}</span></button></p><p class="dc-t ed-reserve"><span aria-live="polite">${SAY.read}</span>${reserveHTML(Object.values(SAY))}</p></div>`;

const THINKS = ['Clear it. Good.', 'Stripe’s, then.', 'Half-up. Good to know.', 'The cart’s currency.', '“Sold out” it is.'];
export function mount(host) {
  const el = host.querySelector('.ce'), $ = (s) => el.querySelector(s), slabs = [...el.querySelectorAll('li')], mid = slabs[MID].firstElementChild, walkers = [...el.querySelectorAll('.ce__a')].map((n, i) => ({ n, bot: n.querySelector('i'), legs: n.querySelectorAll('.ao-r__l'), says: n.querySelector('p'), i })), trowel = $('.ce__t'), hand = $('.ce__h'), key = $('button'), label = key.querySelector('span > span'), told = $('.dc-t span');
  let state = 'read', since = 0, held = false, empty = false, xs = null, wide = 0, size = 0, spot = [];
  const go = (s) => { state = s; since = 0; el.dataset.s = s; empty = s === 'back'; set(told, SAY[s]); set(label, KEY[empty ? 1 : 0]); if (STILL) mid.style.opacity = empty ? 0 : 1; };
  key.onclick = () => { held = true; go(empty ? 'again' : 'back'); scene.redraw(); };
  const scene = timeline({ el, frame(t, dt) {
    since += dt; const W = el.clientWidth; if (W !== wide) { const o = el.getBoundingClientRect().left; wide = W; size = slabs[0].offsetWidth; spot = slabs.map((s) => s.getBoundingClientRect().left - o + size / 2); }
    if (!STILL && !held) { if (state === 'read' && since > 4.8) go('back'); else if (state === 'back' && since > 6) go('again'); else if (state === 'again' && since > 7) go('read'); }
    // The trowel wipes the middle slab from left to right; the hand comes down on it.
    const wipe = state === 'back' ? clamp(since / 0.9) : state === 'again' ? 1 : 0, press = state === 'again' ? clamp((since - 0.3) / 0.35) : 0, up = state === 'again' ? ease((since - 0.95) / 0.35) : 0;
    if (!STILL) { mid.style.clipPath = state === 'back' ? `inset(0 0 0 ${(ease(wipe) * 100).toFixed(1)}%)` : 'none'; mid.style.opacity = state === 'again' ? (press >= 1 ? 1 : 0) : 1; trowel.style.opacity = state === 'back' && since < 1.05 ? 1 : 0; trowel.style.transform = `translate(${(spot[MID] - size / 2 + ease(wipe) * size - 60).toFixed(1)}px, ${(Math.sin(wipe * 9) * 26).toFixed(1)}px)`; hand.style.opacity = state === 'again' && since < 1.4 ? 1 - up : 0; hand.style.transform = `translate(${(spot[MID] - 55).toFixed(1)}px, ${(-120 * (1 - ease(press)) - 60 * up).toFixed(1)}px)`; }
    if (!xs) xs = walkers.map((_, i) => (STILL ? spot[[0, MID, 4][i]] : W * 0.62 - i * Math.max(W * 0.34, 270)));
    walkers.forEach(({ n, bot, legs, says, i }) => {
      const near = spot.reduce((b, s, k) => (Math.abs(s - xs[i]) < Math.abs(spot[b] - xs[i]) ? k : b), 0), off = xs[i] - spot[near], hole = near === MID && empty && !(state === 'back' && since < 0.9), stops = hole && off > -14 && off < 40, looks = Math.abs(off) < size * 0.3;
      const pace = STILL ? 0 : stops ? 0 : looks ? 58 : 150; xs[i] += pace * dt; if (xs[i] > W + 90) xs[i] = Math.min(-90, Math.min(...xs) - Math.max(W * 0.3, 270)); const s = Math.sin(t * (pace > 100 ? 12 : 7) + i);
      n.style.transform = `translateX(${xs[i].toFixed(1)}px)`; bot.style.transform = `translateY(${(pace ? -Math.abs(s) * 4 : 0).toFixed(1)}px) rotate(${(stops ? Math.sin(t * 3) * 3 : looks ? 9 : 2).toFixed(1)}deg)`; legs.forEach((l, k) => { l.style.transform = pace ? `rotate(${(s * (k ? -18 : 18)).toFixed(1)}deg)` : ''; });
      const text = stops ? 'How do we round refunds?' : near === MID && empty ? '' : THINKS[near]; says.toggleAttribute('data-on', (stops || (looks && off > -size * 0.14)) && !!text); says.toggleAttribute('data-ask', stops); if (text) set(says, text);
    });
  } });
}
