// Dinner. Everybody is at the table, except one: devbox is out. Its plate waits under a lid with your answer on a note, and nobody has to think
// of it again. When it comes home with its suitcase, the lid goes up and it eats, as if it had been there all along.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, lerp, press, set, timeline } from '../scene.js';
import { sign } from '../teams/people.js';
import { keys } from './parts.js';

/** A computer that sits down to eat: the screen is its face, with the agent that works on it. 150 by 150, standing on y 150. */
const pc = (id, tint, ink) => `<svg class="dn-pc" viewBox="0 0 150 150" aria-hidden="true"><path class="dn-leg" d="M56 118v24" stroke="#2c2f45" stroke-width="10" stroke-linecap="round"/><path class="dn-leg" d="M94 118v24" stroke="#2c2f45" stroke-width="10" stroke-linecap="round"/><rect x="14" y="10" width="122" height="86" rx="11" fill="${tint}"/><rect x="22" y="18" width="106" height="68" rx="6" fill="#1a1c2e"/>${sign(id, 60, 25, 30, ink)}<path d="M52 66q0-6 6-6t6 6M86 66q0-6 6-6t6 6" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/><path d="M68 73q7 6 14 0" fill="none" stroke="#fff" stroke-width="3.500" stroke-linecap="round"/><path d="M8 98h134l6 14q2 9-8 9H10q-10 0-8-9z" fill="${tint}"/><path d="M8 98h134l3 7H5z" fill="#000" opacity=".16"/></svg>`;
const FOOD = '<svg viewBox="0 0 140 60" aria-hidden="true"><ellipse cx="70" cy="46" rx="66" ry="12" fill="#cfd6de"/><ellipse cx="70" cy="42" rx="66" ry="12" fill="#fff"/><ellipse cx="70" cy="42" rx="46" ry="7" fill="#eaeef2"/><g class="dn-food"><path d="M36 40q0-22 26-22t26 22q-26 7-52 0z" fill="#f0b64a"/><path d="M42 34q10-13 24-10M50 40q14-14 30-6" fill="none" stroke="#d98b2b" stroke-width="3"/><circle cx="58" cy="19" r="7" fill="#c9502f"/><circle cx="72" cy="22" r="7" fill="#b8442a"/><path d="M92 40q-4-12 6-16 12 2 8 16z" fill="#5aa565"/></g></svg>';
const LID = '<svg viewBox="0 0 140 80" aria-hidden="true"><circle cx="70" cy="9" r="7" fill="#8f99a8"/><path d="M12 72q0-56 58-56t58 56z" fill="#c4ccd7"/><path d="M26 66q2-36 34-42" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" opacity=".75"/><path d="M6 70h128v7H6z" fill="#8f99a8"/></svg>';
const CASE = '<svg viewBox="0 0 70 70" aria-hidden="true"><path d="M24 18V8h22v10" fill="none" stroke="#7a4a2c" stroke-width="6"/><rect x="4" y="18" width="62" height="44" rx="7" fill="#c9723f"/><path d="M18 18v44M52 18v44" stroke="#7a4a2c" stroke-width="5"/><circle cx="35" cy="40" r="8" fill="#ffd76a"/></svg>';
const CREW = [{ name: 'studio', id: 'codex', tint: '#3f8fc4', ink: '#f6f3ec', note: 'Stripe’s field' }, { name: 'devbox', id: 'claude', tint: '#e4574c', ink: '#f09a72', note: 'Clear it' }, { name: 'mac-mini', id: 'antigravity', tint: '#5aa56d', ink: '#9db6ff', note: 'The cart’s' }];
const MODES = ['devbox is away', 'devbox is back'], SAY = ['Your answer waits for devbox. The others have theirs.', 'devbox has your answer, and works again. You did nothing.'];
/** The kitchen: a window with the evening in it, a dresser, and three lamps over the table. */
const ROOM = `<svg class="dn-bg" viewBox="-1300 0 2600 460" aria-hidden="true">${[-1080, 440, 1060].map((x) => `<g transform="translate(${x} 60)"><rect width="230" height="200" fill="#fff"/><rect x="11" y="11" width="208" height="178" fill="var(--dusk)"/><circle cx="160" cy="58" r="20" fill="#fff0c4"/><path d="M11 150q50-32 104-10t104-18v67H11z" fill="var(--hill)"/><path d="M115 11v178M11 100h208" stroke="#fff" stroke-width="8"/></g>`).join('')}
  <g transform="translate(-690 92)"><path d="M0 0h190v12H0zM0 92h190v12H0z" fill="var(--wood)"/>${[14, 58, 102, 146].map((x, i) => `<circle cx="${x + 16}" cy="${-22}" r="21" fill="${['#fff', '#f3c4b4', '#fff', '#bcd9e6'][i]}"/><rect x="${x}" y="${56}" width="30" height="36" rx="5" fill="${['#e4574c', '#fff', '#f0b83c', '#5aa56d'][i]}"/>`).join('')}</g>
  ${[-290, 0, 290].map((x) => `<g transform="translate(${x} 0)"><path d="M0 0v62" stroke="var(--cord)" stroke-width="4"/><path d="M-42 98q4-38 42-38t42 38z" fill="var(--shade)"/><ellipse cy="98" rx="42" ry="6" fill="#fff6d6"/><path d="M-42 100L-130 330h260L42 100z" fill="#fff6d6" opacity=".14"/></g>`).join('')}</svg>`;

export const html = `<div class="dn" data-s="back"><div class="dn__s">${ROOM}<div class="dn__w">
    ${CREW.map((c, i) => `<i class="dn__c" data-c="${i}" aria-hidden="true">${pc(c.id, c.tint, c.ink)}</i>`).join('')}<i class="dn__case" aria-hidden="true">${CASE}</i></div>
    <i class="dn__t" aria-hidden="true"></i><div class="dn__w dn__w--2">${CREW.map((c, i) => `<div class="dn__p" data-p="${i}"><i aria-hidden="true">${FOOD}</i>${i === 1 ? `<i class="dn__lid" aria-hidden="true">${LID}</i>` : ''}<p><small>For ${c.name}</small>${c.note}</p></div>`).join('')}</div></div>
  ${keys('Where devbox is', MODES, 1)}<p class="dc-t ed-reserve"><span aria-live="polite">${SAY[1]}</span>${reserveHTML(SAY)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.dn'), $ = (s) => el.querySelector(s), [left, guest, right] = el.querySelectorAll('.dn__c'), legs = guest.querySelectorAll('.dn-leg'), lid = $('.dn__lid'), bag = $('.dn__case'), foods = [...el.querySelectorAll('.dn-food')], buttons = [...el.querySelectorAll('.dc-keys button')], told = $('.dc-t span');
  let home = STILL, since = STILL ? 99 : 0, held = false, eaten = 0;
  const go = (v) => { home = v; since = STILL ? 99 : 0; el.dataset.s = v ? 'back' : 'away'; press(buttons, v ? 1 : 0); set(told, SAY[v ? 1 : 0]); };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; if (home !== !!i) go(!!i); scene.redraw(); }; });
  const scene = timeline({ el, frame(t, dt) {
    since += dt; if (!STILL && !held && since > (home ? 7 : 3.2)) go(!home);
    const far = el.clientWidth / 2 + 130, out = home ? 1 - ease(since / 1.5) : ease(since / 1.3), walks = !STILL && out > 0.001 && out < 0.999, s = Math.sin(t * 15);
    const sits = home ? ease((since - 1.35) / 0.3) : 1 - ease(since / 0.2);
    // It walks in on the floor, and hops up on its chair.
    guest.style.transform = `translate(${(out * far).toFixed(1)}px, ${(lerp(34, 0, sits) - (walks ? Math.abs(s) * 6 : Math.abs(Math.sin(t * 3)) * 2)).toFixed(1)}px)`; guest.style.opacity = out > 0.995 ? 0 : 1; legs.forEach((l, i) => { l.style.transform = walks ? `rotate(${(s * (i ? -22 : 22)).toFixed(1)}deg)` : ''; });
    bag.style.transform = `translate(${(out * far + 74).toFixed(1)}px, ${(walks ? -Math.abs(s) * 4 : 0).toFixed(1)}px)`; bag.style.opacity = out > 0.995 ? 0 : 1;
    const up = home ? ease((since - 1.75) / 0.45) : 1 - ease((since - 0.5) / 0.35); lid.style.transform = `translate(${(up * 66).toFixed(1)}px, ${(-up * 58).toFixed(1)}px) rotate(${(up * 28).toFixed(1)}deg)`; lid.style.opacity = home ? 1 - clamp((since - 2.7) / 0.4) : 1;
    eaten = home ? clamp((since - 2.6) / 3.6) : 0; foods[1].style.transform = `scale(${(1 - eaten * 0.55).toFixed(3)})`;
    left.style.transform = `translateY(${(-Math.abs(Math.sin(t * 3.4)) * 5).toFixed(1)}px) rotate(${(Math.sin(t * 1.7) * 2).toFixed(1)}deg)`; right.style.transform = `translateY(${(-Math.abs(Math.sin(t * 2.9 + 1)) * 5).toFixed(1)}px) rotate(${(Math.sin(t * 1.4 + 2) * 2).toFixed(1)}deg)`;
  } });
  if (!STILL) go(false);
}
