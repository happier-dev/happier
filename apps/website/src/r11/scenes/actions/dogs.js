// Dogs in a row, each with a biscuit on its nose. That is what "Ask first" feels like: it sits, it looks at the biscuit, it looks at you, and
// nothing happens until you say so. One Action is allowed, so that dog just eats. One is off, so that biscuit stays where it is.
import { FEATURED, SETTINGS } from '../../generated/actions-catalog.js';
import { STILL, clamp, timeline } from '../scene.js';
import { mark } from '../markup.js';
import { HUE } from './parts.js';

const title = (id) => FEATURED.find((e) => e[0] === id)[1], MODE = Object.fromEntries(SETTINGS.modes);
/** Each dog is an agent that wants to do one thing. `is` is the rule you start with. */
const PACK = [
  { id: 'session.message.send', by: 'claude', is: 'allowed', coat: ['#c98a4b', '#8f5a2b'], ears: 'flop' }, { id: 'scm.commit.create', by: 'codex', is: 'ask', coat: ['#f1ece2', '#3a3633'], ears: 'up' },
  { id: 'scm.pullRequest.openOrReuse', by: 'antigravity', is: 'ask', coat: ['#8f959e', '#5e646d'], ears: 'flop' }, { id: 'deployments.backups.restore', by: 'cursor', is: 'ask', coat: ['#e6b566', '#b9813a'], ears: 'up' },
  { id: 'account.apiTokens.create', by: 'opencode', is: 'off', coat: ['#5b4338', '#38281f'], ears: 'flop' },
];
const NEXT = { allowed: 'ask', ask: 'off', off: 'allowed' };
const EARS = { flop: '<path d="M44 46C22 44 14 78 26 104c12 4 22-10 24-34zM126 46c22-2 30 32 18 58-12 4-22-10-24-34z" fill="var(--c2)"/>', up: '<path d="M46 52L38 8l34 24zM124 52l8-44-34 24z" fill="var(--c2)"/>' };
const BISCUIT = '<path d="M8 6a7 7 0 0 1 12-3h20a7 7 0 1 1 6 10 7 7 0 1 1-6 9H20A7 7 0 1 1 14 13 7 7 0 0 1 8 6z" transform="translate(-4 0)" fill="#f0c98a" stroke="#c48f4a" stroke-width="2"/>';
const dog = (d) => `<svg viewBox="0 0 170 236" aria-hidden="true"><path class="tail" d="M128 196c26 0 34-20 30-40" fill="none" stroke="var(--c1)" stroke-width="13" stroke-linecap="round"/><path d="M36 232c-6-40 4-84 49-92 45 8 55 52 49 92z" fill="var(--c1)"/><path d="M66 148h38c8 26 4 60-19 66-23-6-27-40-19-66z" fill="#fff" opacity=".28"/><path d="M50 176c-4 20-4 40-2 52M120 176c4 20 4 40 2 52" stroke="var(--c2)" stroke-width="3" opacity=".5"/><path d="M40 232q14-14 28 0zM102 232q14-14 28 0z" fill="var(--c2)"/>
  <path d="M48 138q37 18 74 0" fill="none" stroke="${HUE[d.by]}" stroke-width="11" stroke-linecap="round"/><g class="head">${EARS[d.ears]}<path d="M38 74c0-36 22-50 47-50s47 14 47 50c0 34-14 60-47 60S38 108 38 74z" fill="var(--c1)"/><path d="M85 24c-10 10-8 34 0 44 8-10 10-34 0-44z" fill="#fff" opacity=".4"/>
  <ellipse cx="85" cy="108" rx="33" ry="27" fill="#fff" opacity=".55"/><circle cx="64" cy="65" r="10.5" fill="#fff"/><circle cx="106" cy="65" r="10.5" fill="#fff"/><g class="eye"><circle cx="64" cy="65" r="5.4" fill="#1a1512"/><circle cx="106" cy="65" r="5.4" fill="#1a1512"/></g><path class="lid" d="M52 65a12 12 0 0 1 24 0zM94 65a12 12 0 0 1 24 0z" fill="var(--c2)"/>
  <path class="mouth" d="M71 117q14 11 28 0" fill="none" stroke="#1a1512" stroke-width="3.4" stroke-linecap="round"/><ellipse cx="85" cy="103" rx="12" ry="8.5" fill="#1a1512"/><g class="bite">${BISCUIT.replace('translate(-4 0)', 'translate(57 79)')}</g></g></svg><i class="dg__c">${mark(d.by)}</i>`;

export const html = `<div class="dg"><div class="dg__s">${PACK.map((d, i) => `<div class="dg__d" data-is="${d.is}" style="--c1:${d.coat[0]};--c2:${d.coat[1]}">
      <button type="button" class="dg__ok go" aria-label="OK: ${title(d.id)}"${d.is === 'ask' ? '' : ' disabled'}>OK</button><div class="dg__b">${dog(d)}</div>
      <button type="button" class="dg__m" data-i="${i}" aria-label="${title(d.id)}: ${MODE[d.is]}. Change it."><b>${title(d.id)}</b><span>${MODE[d.is]}</span></button></div>`).join('')}</div></div>`;

/** Seconds: a biscuit's flight up, down, and the chewing after it. */
const TOSS = 0.62, CHEW = 1.5, FREE = 3.4;
export function mount(host) {
  const el = host.querySelector('.dg'), pack = [...el.querySelectorAll('.dg__d')].map((n, i) => ({ n, is: PACK[i].is, ok: n.querySelector('.dg__ok'), set: n.querySelector('.dg__m'), head: n.querySelector('.head'), eye: n.querySelector('.eye'), tail: n.querySelector('.tail'), bite: n.querySelector('.bite'), mouth: n.querySelector('.mouth'), ate: -9 }));
  let held = false, tour = 0, scene;
  const paint = (d, i) => { d.n.dataset.is = d.is; d.set.lastElementChild.textContent = MODE[d.is]; d.set.setAttribute('aria-label', `${title(PACK[i].id)}: ${MODE[d.is]}. Change it.`); };
  scene = timeline({ el, still: 0, frame(t) {
    // Nobody there? Then you say OK to one of them now and then.
    if (!STILL && !held && t > 2.2 + tour * 3) { const w = pack.filter((d) => d.is === 'ask'); w[tour % w.length].ate = t; tour += 1; }
    pack.forEach((d, i) => {
      if (d.is === 'allowed' && !STILL && t - d.ate > FREE) d.ate = t; const u = t - d.ate, k = clamp(u / TOSS), eats = u < TOSS + CHEW, chews = u > TOSS && eats, off = d.is === 'off', asks = d.is === 'ask' && !eats;
      const up = u < TOSS ? Math.sin(k * Math.PI) * 58 : 0; d.bite.style.transform = off ? 'translate(0px, 133px)' : `translateY(${(-up + (k > 0.8 && u < TOSS ? 14 * (k - 0.8) * 5 : 0)).toFixed(1)}px) rotate(${(u < TOSS ? k * 360 : asks ? Math.sin(t * 2.3 + i) * 2.4 : 0).toFixed(1)}deg)`; d.bite.style.opacity = chews ? 0 : 1;
      const look = asks && (t * 0.55 + i * 0.37) % 1 > 0.42 && !STILL; d.eye.style.transform = off ? 'translate(-6px, 2px)' : u < TOSS ? 'translateY(-5px)' : asks && !look ? 'translateY(4.5px)' : ''; d.n.querySelectorAll('.eye circle').forEach((c, n) => { c.style.transform = asks && !look ? `translateX(${n ? -4 : 4}px)` : ''; });
      d.head.style.transform = off ? `translate(-4px, 10px) rotate(${(-7 + Math.sin(t * 0.8) * 1.5).toFixed(1)}deg)` : chews ? `translateY(${(Math.abs(Math.sin(t * 11)) * 3).toFixed(1)}px)` : u < TOSS ? `rotate(${(Math.sin(k * Math.PI) * -4).toFixed(1)}deg)` : `rotate(${(Math.sin(t * 1.1 + i * 2) * 1.6).toFixed(1)}deg)`;
      d.mouth.setAttribute('d', u < TOSS && k > 0.45 ? 'M69 114q16 26 32 0z' : chews ? `M72 117q13 ${(4 + Math.abs(Math.sin(t * 11)) * 12).toFixed(0)} 26 0` : off ? 'M74 121q11 -5 22 0' : 'M71 117q14 11 28 0');
      d.tail.style.transform = `rotate(${(off ? 40 : Math.sin(t * (eats ? 20 : 9) + i) * (eats ? 16 : 8)).toFixed(1)}deg)`; d.ok.disabled = !asks; d.n.toggleAttribute('data-asks', asks);
    });
  } });
  pack.forEach((d, i) => { d.ok.onclick = () => { held = true; d.ate = STILL ? -9 : scene.t; scene.redraw(); }; d.set.onclick = () => { held = true; d.is = NEXT[d.is]; d.ate = -9; paint(d, i); scene.redraw(); }; });
}
