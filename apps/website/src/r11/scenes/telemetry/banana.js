// One banana peel on the pavement, and everybody slips on it. Happier doesn't open a new issue for each of them: it's one, with the count
// on it. Claude sweeps the peel up. When a later release drops another one, the same issue comes back.
import { helper } from '../issues/parts.js';
import { PEOPLE, person, somebody } from '../teams/people.js';
import { STILL, clamp, ease, hash, lerp, set, timeline } from '../scene.js';

const CROWD = 14, GAP = 1.4, DOWN = 1.15, T = { open: 7.5, walk: 1.2, sweep: 1.1, calm: 5, back: 4.6 };
const STATE = {
  open: ['Open', 'Everybody lands in the same issue.'], walk: ['Claude is on it', 'It has the stack, the requests and the release.'], sweep: ['Claude is on it', 'Fixed in v1.43, after your yes.'],
  ok: ['Resolved', 'Fixed in v1.43. Nobody falls.'], back: ['Regressed', 'v1.44 brought it back. Same issue, open again.'],
};
const PEEL = '<svg viewBox="0 0 92 44" aria-hidden="true"><path d="M46 8C40 24 22 34 4 34c-4 0-4 6 1 6 18 2 34-2 43-12z" fill="#e2ad1f"/><path d="M46 8c6 16 24 26 42 26 4 0 4 6-1 6-18 2-34-2-43-12z" fill="#eebd2c"/><path d="M40 10c-2 14-6 24-14 31 10 2 18-4 21-11 4 7 10 12 20 12-8-8-13-18-14-31z" fill="#ffd84a"/><path d="M41 12l2-10h7l3 10z" fill="#7a5a18"/></svg>';
const BUG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M8 9a4 4 0 0 1 8 0M7 10h10v5a5 5 0 0 1-10 0zM3 8l4 3M21 8l-4 3M3 14h4M17 14h4M4 20l4-3M20 20l-4-3M12 11v9"/></svg>';
const BROOM = '<path d="M80 34L86 128" stroke="#c99a5a" stroke-width="5" stroke-linecap="round"/><path d="M76 116h20l5 20H73z" fill="#e8b24c"/>';
const WALKERS = [...Object.keys(PEOPLE), ...Array.from({ length: CROWD }, (_, i) => somebody(i + 3))].slice(0, CROWD);

export const html = `<div class="tl-bn"><div class="tl-bn__c card" data-s="open"><i aria-hidden="true">${BUG}</i><div><b>TypeError: Cannot read properties of undefined (reading 'total')</b><p><em>Open</em><span>POST /checkout, billing-api, Production</span></p></div><p class="tl-bn__n"><b class="tnum">103</b><span>times</span></p>
    <pre><code>at applyCoupon (src/checkout/coupons.ts:88:21)
at handler (src/routes/checkout.ts:41:9)</code></pre><div class="tl-bn__a"><span aria-live="polite">${STATE.open[1]}</span><button type="button" class="go">Investigate with Claude</button></div></div>
  <div class="tl-bn__s" aria-hidden="true">${WALKERS.map((w) => `<i class="tl-bn__p">${person(w, { full: true })}</i>`).join('')}<i class="tl-bn__x"><small>v1.44</small>${PEEL}</i><i class="tl-bn__h">${helper('claude', { hold: BROOM })}</i></div></div>`;

export function mount(host) {
  const el = host.querySelector('.tl-bn'), card = el.querySelector('.tl-bn__c'), [em] = card.querySelectorAll('em'), says = card.querySelector('.tl-bn__a span'), go = card.querySelector('button'), count = card.querySelector('.tl-bn__n b'), street = el.querySelector('.tl-bn__s'), folk = [...el.querySelectorAll('.tl-bn__p')], peel = el.querySelector('.tl-bn__x'), claude = el.querySelector('.tl-bn__h');
  let W = 0, v = 150, state = 'open', since = 0, slips = 97, ready = false; const walkers = folk.map((node, i) => ({ node, i, x: 0, down: -1, met: false }));
  const go_ = (next) => { state = next; since = 0; card.dataset.s = next === 'sweep' ? 'walk' : next; set(em, STATE[next][0]); set(says, STATE[next][1]); go.toggleAttribute('inert', next === 'walk' || next === 'sweep' || next === 'ok'); };
  function place() { W = street.clientWidth; v = W < 820 ? 122 : 180; const step = v * GAP; walkers.forEach((p, i) => { p.x = W / 2 + 34 - i * step + Math.ceil(W / 2 / step) * step; p.met = p.x > W / 2; }); ready = true; }
  const draw = (p, t) => {
    const u = p.down < 0 ? -1 : p.down / DOWN; let y = -Math.abs(Math.sin(t * 7 + p.i * 2)) * 4, a = Math.sin(t * 7 + p.i * 2) * 3.4, x = p.x;
    if (u >= 0) { // off the feet, a moment on the ground, and up again
      const up = clamp(u / 0.32), rest = clamp((u - 0.32) / 0.34), rise = ease((u - 0.68) / 0.32); a = u < 0.68 ? lerp(0, -84, ease(up * 1.15)) : lerp(-84, 0, rise); y = u < 0.32 ? -Math.sin(up * Math.PI) * 62 - ease(up) * 16 : u < 0.68 ? -16 - Math.sin(rest * Math.PI * 2) * 3 : lerp(-16, 0, rise); x += 18 * ease(up);
    }
    p.node.style.zIndex = u < 0 ? '' : '3'; p.node.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${a.toFixed(1)}deg)`;
  };
  if (STILL) { place(); const first = Math.ceil(W / 2 / (v * GAP)); walkers.forEach((p, i) => { p.down = i === first ? DOWN * 0.2 : -1; draw(p, 0); }); }
  const scene = timeline({ el, frame(t, dt) {
    if (!ready || Math.abs(street.clientWidth - W) > 1) place(); since += dt; const mid = W / 2, slippery = state === 'open' || state === 'walk' || (state === 'back' && since > 1);
    if (!STILL) for (const p of walkers) {
      if (p.down >= 0) { p.down += dt; if (p.down > DOWN) { p.down = -1; p.x += 18; } } else p.x += v * dt;
      if (!p.met && p.x >= mid) { p.met = true; if (slippery) { p.down = 0; slips += 1; set(count, String(slips)); } }
      if (p.x > W + 90) { p.x = Math.min(...walkers.map((o) => o.x)) - v * GAP; p.x = Math.min(p.x, -90); p.met = false; }
      draw(p, t);
    }
    if (state === 'open' && since > T.open && !STILL) go_('walk'); else if (state === 'walk' && since > T.walk) go_('sweep'); else if (state === 'sweep' && since > T.sweep) go_('ok'); else if (state === 'ok' && since > T.calm && !STILL) go_('back'); else if (state === 'back' && since > T.back && !STILL) go_('walk');
    // The peel: on the ground, swept away, or falling in with the next release.
    const s = state === 'sweep' ? clamp((since - 0.45) / 0.5) : 0, drop = state === 'back' ? clamp(since / 0.9) : 1, gone = state === 'ok' ? 0 : 1; peel.style.opacity = gone * (1 - s); peel.toggleAttribute('data-new', state === 'back');
    peel.style.transform = `translate(${(mid + s * 170).toFixed(1)}px, ${(-(1 - drop * drop) * 330 - Math.sin(s * Math.PI) * 60).toFixed(1)}px) rotate(${(s * 260 + (1 - drop) * 200).toFixed(0)}deg)`;
    const far = mid + 760, near = mid + 92, x = state === 'walk' ? lerp(far, near, ease(since / T.walk)) : state === 'sweep' ? near : state === 'ok' ? lerp(near, far, clamp((since - 0.3) / 1.6)) : far, step = state === 'walk' || state === 'ok';
    claude.style.opacity = x >= far - 2 ? 0 : 1; claude.style.transform = `translate(${x.toFixed(1)}px, ${(step ? -Math.abs(Math.sin(t * 12)) * 6 : 0).toFixed(1)}px) scaleX(${state === 'ok' ? 1 : -1}) rotate(${(state === 'sweep' ? Math.sin(since * 13) * 9 : step ? Math.sin(t * 12) * 3 : 0).toFixed(1)}deg)`;
  } });
  go.onclick = () => { if (state !== 'open' && state !== 'back') return; go_(STILL ? 'ok' : 'walk'); scene.redraw(); };
}
