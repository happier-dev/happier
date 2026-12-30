// Six things under dust sheets. Choose who looks, and only what was shared with them is uncovered; everything else stays under its
// cloth. That is the whole rule: each thing is shared on its own, and nothing comes along with it.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, timeline } from '../scene.js';
import { person, sign } from './people.js';

const LOOKS = [
  { id: 'maya', name: 'Maya', role: 'Owner · Team admin', say: 'Maya shared each thing on its own: the checkout session with the Team, build-box-01 with Jules and Sam, the Anthropic account through the broker. Jules’s private session stays Jules’s to share.' },
  { id: 'jules', name: 'Jules', role: 'Member · Frontend', say: 'Jules steers Maya’s session, works on build-box-01, runs models on the Team account without ever seeing the key, holds the staging Stripe key as an encrypted share, and edits the release workflow.' },
  { id: 'ben', name: 'Ben', role: 'Member · Mobile', say: 'Ben follows Maya’s session through the Mobile Group and can use the Team account and the release workflow. Nothing else came along: no machine, no secrets.' },
  { id: 'sam', name: 'Sam', role: 'Guest · contractor', say: 'Sam, a guest, works on build-box-01 with a separate Linux user and runs models with a limit of 100 requests a day. Team sessions stay out of reach.' },
];
/** Things 160 by 150 on the floor, and what each person may do with them; '' is nothing. */
const laptop = (ink, lines) => `<rect x="24" y="44" width="112" height="78" rx="9" fill="#2c313c"/><rect x="31" y="51" width="98" height="62" rx="4" fill="#12151c"/>${lines}<path d="M10 124h140l-10 22H20z" fill="#424957"/><path d="M62 124h36l-3 6H65z" fill="#2c313c"/><circle cx="116" cy="60" r="4" fill="${ink}"/>`;
const THINGS = [
  { name: 'Fix checkout retries', kind: 'Maya’s session', may: ['Owner', 'Can steer', 'Can view', ''], art: laptop('#58d68d', '<path d="M42 68h40M42 79h64M42 90h30" stroke="#e58a63" stroke-width="5" stroke-linecap="round"/>') },
  { name: 'Ship rc.2', kind: 'Jules’s private session', may: ['', 'Owner', '', ''], art: laptop('#58d68d', '<path d="M80 60c14 9 15 25 9 37H71c-6-12-5-28 9-37z" fill="#f2efe9"/><path d="M71 86l-8 13 8-1zM89 86l8 13-8-1z" fill="#7c9cff"/><path d="M75 99h10l-5 10z" fill="#f0b64a"/><circle cx="80" cy="77" r="5" fill="#7c9cff"/>') },
  { name: 'build-box-01', kind: 'Maya’s machine', may: ['Owner', 'Can use', '', 'Can use'], art: '<rect x="42" y="14" width="76" height="132" rx="10" fill="#586274"/><path d="M54 32h52M54 46h52" stroke="#2c313c" stroke-width="8" stroke-linecap="round"/><circle cx="62" cy="122" r="6" fill="#58d68d"/><circle cx="80" cy="122" r="6" fill="#f0b64a"/><path d="M56 68h48M56 78h48M56 88h48" stroke="#6d788b" stroke-width="4" stroke-linecap="round"/>' },
  { name: 'Anthropic Team account', kind: 'Model account · brokered', may: ['Holds the key', 'Uses it · key hidden', 'Uses it · key hidden', '100 requests a day'], art: `<rect x="66" y="112" width="28" height="22" fill="#6a4a34"/><rect x="44" y="130" width="72" height="16" rx="6" fill="#8a6247"/><circle cx="80" cy="66" r="52" fill="#f3e3d3"/>${sign('claude', 48, 34, 64, '#c8603a')}` },
  { name: 'STAGING_STRIPE_KEY', kind: 'Saved secret', may: ['Owner', 'Has the value', '', ''], art: '<rect x="22" y="38" width="116" height="102" rx="12" fill="#6b7585"/><rect x="32" y="48" width="96" height="82" rx="7" fill="#8b95a5"/><circle cx="80" cy="89" r="23" fill="#555f6e"/><circle cx="80" cy="89" r="9" fill="#c9d0da"/><path d="M80 72v34M63 89h34" stroke="#c9d0da" stroke-width="5" stroke-linecap="round"/><path d="M34 140v7M126 140v7" stroke="#555f6e" stroke-width="12"/>' },
  { name: 'Prepare a release', kind: 'Workflow', may: ['Admin', 'Can edit', 'Can use', ''], art: '<g transform="translate(14 8) scale(.94)"><path d="M30 128h100" stroke="#5a6272" stroke-width="7" stroke-linecap="round"/><g stroke="#23272f" stroke-width="3"><rect x="12" y="86" width="34" height="38" rx="7" fill="#e58a63"/><rect x="51" y="66" width="34" height="58" rx="7" fill="#f0b64a"/><rect x="90" y="46" width="34" height="78" rx="7" fill="#58b58a"/></g><path d="M22 105l5 6 10-12M61 95l5 6 10-12M100 85l5 6 10-12" stroke="#fff" stroke-width="4.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><circle cx="29" cy="136" r="9" fill="#2c313c"/><circle cx="68" cy="136" r="9" fill="#2c313c"/><circle cx="107" cy="136" r="9" fill="#2c313c"/></g>' },
];
/** A cloth over something: two shapes in turn, with its folds. */
const CLOTHS = [
  '<path d="M18 48c8-16 41-20 63-20s53 4 61 20c6 30 10 60 18 96-13 8-21 0-29 4-10 5-19-2-29 1-12 4-21-3-31 0-13 3-19-4-29-1-13 3-25-1-38-4 6-36 9-62 14-96z" fill="#e6dfd0"/><path d="M32 60c-4 30-7 56-14 86M62 46c4 34 0 66 4 100M98 48c-2 30 6 66 2 98M124 58c0 30 10 50 10 88" stroke="#bdb39e" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M18 48c8-16 41-20 63-20s53 4 61 20c-30-10-94-10-124 0z" fill="#f6f1e6"/>',
  '<path d="M36 26c6-16 26-18 44-18s40 4 46 18c4 40 14 76 26 118-10 8-20 0-30 4-10 5-18-2-28 1-10 4-22-3-32 0-12 3-20-4-28-1-10 2-20 0-28-4C16 104 32 66 36 26z" fill="#ddd6c6"/><path d="M46 40c0 40-8 70-14 106M70 26c0 44 4 80-2 120M98 28c0 40 10 76 8 118M118 40c4 40 14 66 22 104" stroke="#b3a993" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M36 26c6-16 26-18 44-18s40 4 46 18c-26-9-64-9-90 0z" fill="#f0eadc"/>',
];
const cloth = (i) => `<svg class="dust__c" viewBox="0 0 160 152" aria-hidden="true">${CLOTHS[[0, 0, 1, 1, 0, 0][i]]}</svg>`;
const lead = (say) => say.replace(/^(\w+)/, '<b>$1</b>');
const START = 2;

export const html = `<div class="dust"><ul class="dust__r">${THINGS.map((t, i) => `<li${t.may[START] ? '' : ' data-off'} style="--n:${i}"><div><svg viewBox="0 0 160 152" aria-hidden="true">${t.art}</svg>${cloth(i)}</div><b>${t.name}</b><span>${t.kind}</span><em>${t.may[START] || 'No access'}</em></li>`).join('')}</ul>
  <div class="dust__k" role="group" aria-label="Look as">${LOOKS.map((p, i) => `<button type="button" aria-pressed="${i === START}">${person(p.id)}<span><b>${p.name}</b><small>${p.role}</small></span></button>`).join('')}</div>
  <p class="dust__s ed-reserve"><span>${lead(LOOKS[START].say)}</span>${reserveHTML(LOOKS.map((p) => lead(p.say)))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.dust'), things = [...el.querySelectorAll('.dust__r li')], keys = [...el.querySelectorAll('.dust__k button')], say = el.querySelector('.dust__s span'); let held = false, on = START;
  const look = (n) => {
    if (n === on) return; on = n; keys.forEach((k, i) => k.setAttribute('aria-pressed', String(i === n))); say.innerHTML = lead(LOOKS[n].say);
    things.forEach((li, i) => { li.toggleAttribute('data-off', !THINGS[i].may[n]); li.querySelector('em').textContent = THINGS[i].may[n] || 'No access'; });
  };
  keys.forEach((k, i) => { k.onclick = () => { held = true; say.setAttribute('aria-live', 'polite'); look(i); }; });
  timeline({ el, len: 17.6, frame(t) { if (!held && !STILL) look([2, 1, 3, 0][Math.floor(((t + 4) % 17.6) / 4.4)]); } });
}
