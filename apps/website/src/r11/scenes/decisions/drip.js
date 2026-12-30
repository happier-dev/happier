// A house cut open, and water on three floors: it rains in Jonas's bed, Ana's soup gets bigger, Ben's piano gurgles. Three messages, and each
// looks like a problem of its own. Go upstairs and there is one bath that runs over. Every floor gets a reply of its own, and you send them.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, hash, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { robot } from './parts.js';

const BED = '<svg viewBox="0 0 230 110" aria-hidden="true"><path d="M6 20v90M224 58v52" stroke="#7a4f33" stroke-width="11" stroke-linecap="round"/><path d="M6 70h218v26H6z" fill="#fff"/><path d="M70 60q70-22 154 0v32H70z" fill="#5b7fc4"/><path d="M70 74q70-18 154 0" fill="none" stroke="#fff" stroke-width="5" opacity=".6"/></svg>';
const BROLLY = '<svg viewBox="0 0 130 120" aria-hidden="true"><path d="M65 22v84q0 11-12 9" fill="none" stroke="#4a3424" stroke-width="5" stroke-linecap="round"/><path d="M4 64Q12 8 65 8t61 56q-10-9-20 0-10-9-20 0-10-9-21 0-10-9-21 0-10-9-20 0-10-9-20 0z" fill="#e4574c"/><path d="M44 64Q46 18 65 8q19 10 21 56" fill="none" stroke="#fff" stroke-width="3" opacity=".5"/></svg>';
const TABLE = '<svg viewBox="0 0 210 100" aria-hidden="true"><path d="M28 50v50M182 50v50" stroke="#8a5f41" stroke-width="10"/><path d="M4 42h202v14H4z" fill="#a8744d"/><path d="M104 12h84q-4 30-42 30t-42-30z" fill="#fff"/><path d="M104 12q42-16 84 0-42 12-84 0z" fill="#e8843c"/><path d="M106 13q-9 12-6 29M186 13q8 13 5 29" fill="none" stroke="#e8843c" stroke-width="6" stroke-linecap="round"/><path d="M60 42l22-26" stroke="#b9c0cc" stroke-width="5" stroke-linecap="round"/></svg>';
const PIANO = '<svg viewBox="0 0 210 110" aria-hidden="true"><path d="M10 8h190v94H10z" fill="#2f2a33"/><path d="M22 20h166v24H22z" fill="#46404d"/><path d="M2 58h206v16H2z" fill="#fff"/><path d="M20 58v9M38 58v9M68 58v9M86 58v9M104 58v9M134 58v9M152 58v9M182 58v9" stroke="#2f2a33" stroke-width="8"/><path d="M2 74h206v8H2z" fill="#1c1920"/></svg>';
const TUB = '<svg viewBox="0 0 300 110" aria-hidden="true"><path d="M262 8v34M262 10h-32v12" fill="none" stroke="#98a3b3" stroke-width="9" stroke-linecap="round"/><path class="dr-tap" d="M232 24v26" stroke="#7cc4e8" stroke-width="8"/><path d="M52 100l-8 10M236 100l8 10" stroke="#98a3b3" stroke-width="9" stroke-linecap="round"/><path d="M12 44h266q-8 58-50 58H62q-42 0-50-58z" fill="#fff"/><path d="M4 38h282v12H4z" fill="#e4e8ee"/><path class="dr-over" d="M16 48q-6 28-3 60M274 48q7 26 4 60M90 48q3 30 0 56" fill="none" stroke="#7cc4e8" stroke-width="8" stroke-linecap="round"/><g fill="#fff"><circle cx="60" cy="34" r="15"/><circle cx="84" cy="28" r="19"/><circle cx="112" cy="34" r="14"/><circle cx="176" cy="32" r="17"/><circle cx="202" cy="36" r="12"/></g></svg>';
/** Three floors from the top down: who lives there, what they wrote, and the reply that is theirs. */
const FLOORS = [
  { who: 'jonas', name: 'Jonas', art: BED, wrote: 'It rains in my bed.', reply: 'It’s off. Dry sheets come at six.' },
  { who: 'ana', name: 'Ana', art: TABLE, wrote: 'My soup is getting bigger.', reply: 'It’s off. Please don’t eat the soup.' },
  { who: 'ben', name: 'Ben', art: PIANO, wrote: 'My piano gurgles.', reply: 'It’s off. A tuner comes tomorrow.' },
];
const KEYS = ['Look into it together', 'Send all 3', 'Start over'], SAY = ['Three messages. Codex can look for what they have in common.', 'One bath, three ceilings. A reply for each, and nothing has gone out.', 'Sent. Everybody has a reply of their own.'];
const STREET = `<svg class="dr-bg" viewBox="-1300 0 2600 520" aria-hidden="true"><path d="M-1300 486h2600v34h-2600z" fill="var(--street)"/>${[-1290, -1030, -790, -560, 372, 600, 850, 1080].map((x, i) => { const h = 250 + ((i * 53) % 130); return `<g transform="translate(${x} ${486 - h})"><path d="M0 0L100-58 200 0v${h}H0z" fill="${['var(--h1)', 'var(--h2)', 'var(--h3)'][i % 3]}"/>${Array.from({ length: Math.floor(h / 82) }, (_, r) => [26, 118].map((wx, k) => `<rect x="${wx}" y="${22 + r * 80}" width="56" height="46" fill="${hash(i * 7 + r, k) > 0.6 ? 'var(--lit)' : 'var(--dim)'}"/>`).join('')).join('')}</g>`; }).join('')}</svg>`;

export const html = `<div class="dr" data-s="0"><div class="dr__s">${STREET}<div class="dr__h"><svg class="dr-roof" viewBox="0 0 660 74" preserveAspectRatio="none" aria-hidden="true"><path d="M0 74L330 0l330 74z" fill="#a8483a"/><path d="M500 60V12h42v52z" fill="#8a3a2f"/></svg>
    <div class="dr__f dr__f--top"><i class="dr__tub" aria-hidden="true"><i>${robot('claude')}</i>${TUB}</i><p class="dr__la" aria-hidden="true">La la laaa!</p><i class="dr__in" aria-hidden="true">${robot('codex')}</i></div>
    ${FLOORS.map((f, i) => `<div class="dr__f" data-f="${i}"><i class="dr__who" aria-hidden="true">${person(f.who)}</i><i class="dr__art" aria-hidden="true">${f.art}</i>${i ? '' : `<i class="dr__um" aria-hidden="true">${BROLLY}</i>`}${[0, 1, 2].map((k) => `<i class="dr__d" style="--k:${k}" aria-hidden="true"></i>`).join('')}<p class="dr__m"><b>${f.name}</b>${f.wrote}</p><p class="dr__a"><small>Reply to ${f.name}</small>${f.reply}</p></div>`).join('')}</div></div>
  <p class="dr__go"><button type="button" class="go"><span class="ed-reserve"><span>${KEYS[0]}</span>${reserveHTML(KEYS)}</span></button></p><p class="dc-t ed-reserve"><span aria-live="polite">${SAY[0]}</span>${reserveHTML(SAY)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.dr'), $ = (s) => el.querySelector(s), key = $('button'), label = key.querySelector('span > span'), told = $('.dc-t span'), drops = [...el.querySelectorAll('.dr__f[data-f]')].map((f) => [...f.querySelectorAll('.dr__d')]), codex = $('.dr__in'), singer = $('.dr__tub > i');
  let step = 0, since = 0, held = false;
  const go = (n) => { step = n; since = STILL ? 99 : 0; el.dataset.s = n; set(label, KEYS[n]); set(told, SAY[n]); };
  key.onclick = () => { held = true; go((step + 1) % 3); scene.redraw(); };
  const scene = timeline({ el, frame(t, dt) {
    since += dt; if (!STILL && !held && since > [3, 5, 4.5][step]) go((step + 1) % 3);
    const dry = step ? clamp((since - 0.8) / 0.6) : 0, still = step === 2 ? 1 : dry;
    drops.forEach((row, f) => row.forEach((d, k) => { const v = STILL ? 0.3 + k * 0.25 : (t * 0.95 + k / 3 + f * 0.21) % 1; d.style.transform = `translateY(${(v * v * 74).toFixed(1)}px)`; d.style.opacity = still >= 1 ? 0 : 1 - clamp((v - 0.85) / 0.15); }));
    const inside = step ? clamp(since / 0.7) + (step === 2 ? 1 : 0) : 0; codex.style.transform = `translate(${((1 - Math.min(1, inside)) * 130).toFixed(1)}px, ${(inside > 0 && inside < 1 ? -Math.abs(Math.sin(t * 13)) * 5 : 0).toFixed(1)}px)`; codex.style.opacity = inside > 0.05 ? 1 : 0;
    singer.style.transform = `rotate(${(Math.sin(t * 3) * (still >= 1 ? 1 : 6)).toFixed(1)}deg)`;
  } });
  go(0);
}
