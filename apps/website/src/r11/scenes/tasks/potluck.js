// A dinner where everybody brings something, in their own plastic box with their own name on it. Your issues are the food: they stand on one table,
// next to what you made yourself. What is eaten is done, and the box goes back to whoever brought it. Only one lid is always left over.
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { say, tell, whole } from './parts.js';

/** Who brought it, its number there, what it is about, the food as [box colour, food], and what its owner hears when it is done. */
const DISHES = [
  { by: 'github', name: 'GitHub', no: '#212', what: 'Pay button works twice', tint: '#5aa9f5', food: '<path d="M14 50c6-22 22-14 28-24 8 6 18-4 26 6 12-8 22 2 26 18z" fill="#e2674a"/><path d="M26 40l10 4M52 34l8 6M74 40l9 3" stroke="#ffd76a" stroke-width="4" stroke-linecap="round"/>', end: 'is closed on GitHub' },
  { by: 'linear', name: 'Linear', no: 'SHOP-44', what: 'Old order numbers stay', tint: '#a58bf0', food: '<path d="M12 50c2-16 12-24 20-20 6-10 18-10 22-1 10-6 18 0 18 8 12-2 18 4 18 13z" fill="#79b85a"/><circle cx="34" cy="38" r="6" fill="#e2503f"/><circle cx="62" cy="36" r="6" fill="#e2503f"/><circle cx="80" cy="44" r="5" fill="#f6efdf"/>', end: 'moves to Done in Linear' },
  { by: '', name: 'You', no: '', what: 'Choose a quiet hour', tint: '', food: '', end: 'is ticked off' },
  { by: 'jira', name: 'Jira', no: 'WEB-87', what: 'Add up both and compare', tint: '#5fc9a8', food: '<path d="M12 50V34h80v16z" fill="#c98a4b"/><path d="M12 34c10-10 70-10 80 0z" fill="#f2c36b"/><path d="M30 30l6 6M50 28l5 6M70 30l5 6" stroke="#fff3cd" stroke-width="4" stroke-linecap="round"/>', end: 'is Done in Jira' },
  { by: 'gitlab', name: 'GitLab', no: '#64', what: 'Speed up the basket page', tint: '#f29a5a', food: '<path d="M12 50c0-14 10-24 40-24s40 10 40 24z" fill="#f4e6c0"/><path d="M22 44c10-14 20 8 30-6s20 8 30-4" fill="none" stroke="#e8a13a" stroke-width="5" stroke-linecap="round"/><circle cx="42" cy="32" r="5" fill="#c93f4f"/><circle cx="66" cy="33" r="5" fill="#79b85a"/>', end: 'is closed on GitLab' },
];
const BOX = (d) => (d.by ? `<svg viewBox="0 0 104 104" aria-hidden="true"><g class="pl__food" transform="translate(0 22)">${d.food}</g><path d="M4 50h96l-7 44c-1 6-4 8-9 8H20c-5 0-8-2-9-8z" fill="${d.tint}" opacity=".62"/><path d="M14 60l5 32" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".5"/><path d="M2 46h100v8H2z" fill="${d.tint}"/><g class="pl__lid"><path d="M0 34h104v12H0z" fill="${d.tint}"/><path d="M12 28h80v7H12z" fill="${d.tint}" opacity=".7"/></g><rect x="16" y="66" width="72" height="24" rx="2" fill="#fdf9ef" transform="rotate(-2 52 78)"/><text x="52" y="83" text-anchor="middle" font-size="15" font-weight="600" fill="#2b2620" transform="rotate(-2 52 78)">${d.no}</text></svg>`
  : '<svg viewBox="0 0 104 104" aria-hidden="true"><g class="pl__food"><path d="M22 62c0-20 60-20 60 0z" fill="#fbf7ee"/><path d="M52 40c-9-6-9-16 0-20 9 4 9 14 0 20z" fill="#c93f4f"/><path d="M30 56q8 8 14 0t14 0 14 0" stroke="#f0b7c4" stroke-width="6" fill="none" stroke-linecap="round"/></g><path d="M8 62h88l-8 30c-2 7-6 10-12 10H28c-6 0-10-3-12-10z" fill="#d9574a"/><path d="M0 62h104v9H0z" fill="#b8423a"/><circle cx="34" cy="85" r="5" fill="#fff"/><circle cx="52" cy="88" r="5" fill="#fff"/><circle cx="70" cy="85" r="5" fill="#fff"/></svg>');
const ready = (d) => `<b>${d.what}${d.no ? `, ${d.no}` : ''}.</b> ${d.by ? 'Eaten, washed and on its way home.' : 'That one was yours anyway.'}`;
const done = (d) => (d.by ? `<b>${d.no} ${d.end}.</b> One press, from the same page.` : '<b>Yours is done, too.</b> It counts like all the others.');
const FIRST = '<b>Four brought something along.</b> It all stands in one plan, with its number on it.';
export const html = `<div class="pl"><div class="pl__s"><ul>${DISHES.map((d, i) => `<li data-i="${i}"><svg class="pl__who" viewBox="0 0 120 240" aria-hidden="true">${whole(d.by || 'maya')}</svg><button type="button" aria-label="${d.what}${d.no ? `, ${d.no}` : ''}: done"><span class="pl__box">${BOX(d)}</span><b>${d.what}</b></button></li>`).join('')}</ul>
    <svg class="pl__lone" viewBox="0 0 120 40" aria-hidden="true"><path d="M4 20h112v11H4z" fill="#e58fb4"/><path d="M16 12h88v9H16z" fill="#f2b3cc"/></svg><p class="pl__q" aria-hidden="true"><span class="tk-b">Whose lid is this?</span></p></div>
  <i class="pl__t" aria-hidden="true"></i><div class="tk-f">${say(FIRST, [FIRST, ...DISHES.map(ready), ...DISHES.map(done)])}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.pl'), items = [...el.querySelectorAll('li')].map((li, i) => ({ d: DISHES[i], button: li.querySelector('button'), box: li.querySelector('.pl__box'), food: li.querySelector('.pl__food'), lid: li.querySelector('.pl__lid'), li, u: -1 })), says = el.querySelector('.tk-say span'), alone = el.querySelector('.pl__q');
  const ORDER = [0, 1, 3, 2, 4]; let held = false, auto = 0.3, n = 0, talk = FIRST, rest = 0, scene;
  const eat = (it) => { if (it.u >= 0) { it.u = -1; talk = FIRST; return; } it.u = STILL ? 9 : 0; talk = STILL ? done(it.d) : ready(it.d); };
  scene = timeline({ el, still: 0, frame(t, dt) {
    if (!held && !STILL) { auto -= dt; if (auto < 0) { if (n < 5) { eat(items[ORDER[n]]); n += 1; auto = n === 5 ? 6 : 2.3; } else { items.forEach((it) => { it.u = -1; }); n = 0; auto = 1.6; talk = FIRST; } } }
    items.forEach((it) => {
      if (it.u >= 0) { const was = it.u; it.u += dt; if (was < 1.35 && it.u >= 1.35) talk = done(it.d); } const u = it.u, eaten = u < 0 ? 0 : clamp(u / 0.6), shut = u < 0 ? 0 : clamp((u - 0.6) / 0.25), home = u < 0 ? 0 : ease((u - 0.95) / 0.5);
      it.food.style.transform = `scale(${(1 - eaten).toFixed(3)})`; it.food.style.opacity = eaten >= 1 ? 0 : 1; if (it.lid) { it.lid.style.opacity = u < 0 ? 0 : clamp(shut * 3); it.lid.style.transform = `translateY(${lerp(-26, 5, shut).toFixed(1)}px)`; }
      it.box.style.transform = it.d.by ? `translateY(${(-home * 38).toFixed(1)}px) scale(${(1 - home * 0.22).toFixed(3)})` : ''; it.li.toggleAttribute('data-home', u > 1.3); it.li.toggleAttribute('data-eat', u >= 0 && u < 0.6);
    });
    rest = items.filter((it) => it.u > 1.6).length; alone.toggleAttribute('data-on', rest >= 4); tell(says, talk);
  } });
  items.forEach((it) => { it.button.onclick = () => { held = true; eat(it); scene.redraw(); }; });
}
