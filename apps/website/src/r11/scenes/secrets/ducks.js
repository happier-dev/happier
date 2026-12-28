// One saved secret and everything that uses it, as a duck with her ducklings. She gets another hat; each duckling dives, and comes up with
// the same one. That is when a replaced value counts: at the next launch or deploy of whatever uses it.
import { masked } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { tell } from './parts.js';

const HATS = [
  '<path d="M-25 3c-2-34 52-34 50 0z" fill="#d9483b"/><rect x="-28" y="-3" width="56" height="12" rx="6" fill="#f7efe0"/><circle cy="-26" r="8" fill="#f7efe0"/>',
  '<path d="M-20 0c0-34 40-34 40 0z" fill="#f5c23c"/><path d="M-36 8c4-12 68-12 72 0-18-5-54-5-72 0z" fill="#e0a91f"/><path d="M-20-3h40v5h-40z" fill="#2a4d80"/>',
  '<path d="M-19 1l2-36h34l2 36z" fill="#3a3350"/><rect x="-31" y="-2" width="62" height="8" rx="4" fill="#3a3350"/><path d="M-19-9h38v8h-38z" fill="#b678d8"/>',
];
const hats = (i) => HATS.map((h, k) => `<g class="dk__h" data-k="${k}"${k === i ? ' data-on' : ''}>${h}</g>`).join('');
/** A duck that swims to the left, 160 by 130; everything under y 98 is under water. */
const duck = (body, wing, hat) => `<svg viewBox="0 0 160 130" aria-hidden="true"><g class="dk__b"><path d="M28 40L3 47c2 10 18 14 30 9z" fill="#f08a2c"/><path d="M36 54C34 78 20 84 26 102 38 128 116 130 138 102 146 90 150 72 157 60 138 68 122 74 104 70 86 66 74 66 70 52z" fill="${body}"/><path d="M66 88c14-14 44-14 62-4-10 20-44 26-62 4z" fill="${wing}"/><circle cx="50" cy="42" r="24" fill="${body}"/><circle cx="42" cy="38" r="3.600" fill="#26221d"/><g transform="translate(53 24) rotate(6)">${hats(hat)}</g></g></svg>`.replace('3.600', '3.6');
const YOUNG = [['Production API', 'deploy'], ['web · staging', 'launch'], ['Preview deploys', 'deploy'], ['Checkout tests', 'launch'], ['Credential prompts', 'prompt']];
const SAYS = ['<b>Everything uses the same saved secret.</b> Replace the value, and watch.', '<b>One new value.</b> Each of them picks it up at its next launch or deploy.', '<b>All on the new value,</b> and you changed it in one place.'];
/** Seconds after the press: the hat lands, the first one dives, the step to the next, how long a dive takes. */
const T = { hat: 0.45, first: 1, step: 0.6, dive: 0.95 }, DONE = T.first + T.step * (YOUNG.length - 1) + T.dive, REST = 3.4;

const reeds = (n, turn) => `<svg class="dk__g" viewBox="0 0 200 190" aria-hidden="true">${Array.from({ length: n }, (_, i) => { const x = 14 + i * 27, h = 70 + ((i * 47) % 80), lean = ((i * 31) % 30) - 15 + turn; return `<path d="M${x} 190Q${x} ${190 - h / 2} ${x + lean} ${190 - h}" fill="none" stroke="#7fae6a" stroke-width="5" stroke-linecap="round"/>${i % 2 ? `<path d="M${x + lean} ${182 - h}v-26" stroke="#6d4526" stroke-width="11" stroke-linecap="round"/>` : ''}`; }).join('')}</svg>`;

export const html = `<div class="dk"><div class="dk__r">${reeds(7, 8)}${reeds(6, -8)}<ul><li class="dk__m">${duck('#fbf7ee', '#e6dcc8', 0)}<p><b>Stripe live key</b><span>${masked(14)}</span></p></li>${YOUNG.map(([name, when], i) => `<li>${duck('#ffd75e', '#f0bd36', i < 3 ? 0 : 1)}<p><b>${name}</b><span>${i < 3 ? 'New value' : `Next ${when}`}</span></p></li>`).join('')}</ul><i class="dk__w"></i></div>
  <div class="sx-f"><div class="sx-k"><button type="button" class="is-go">Replace the value</button></div><p class="ed-reserve"><span aria-live="polite">${SAYS[1]}</span>${reserveHTML(SAYS)}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.dk'), birds = [...el.querySelectorAll('li')].map((li) => ({ li, body: li.querySelector('.dk__b'), hats: [...li.querySelectorAll('.dk__h')], word: li.querySelector('p span'), hat: 0 })), [mum, ...young] = birds, says = el.querySelector('.sx-f p span');
  let hat = 0, at = -99, now = 0;
  const wear = (b, i) => { if (b.hat === i && b.worn) return; b.hat = i; b.worn = true; b.hats.forEach((h, k) => h.toggleAttribute('data-on', k === i)); };
  const replace = () => { young.forEach((b) => wear(b, hat)); hat = (hat + 1) % HATS.length; at = now; wear(mum, hat); if (STILL) young.forEach((b) => { wear(b, hat); set(b.word, 'New value'); }); };
  el.querySelector('button').onclick = replace; birds.forEach((b) => wear(b, 0));
  timeline({ el, frame(t) {
    if (STILL) { tell(says, SAYS[2]); young.forEach((b) => set(b.word, 'New value')); return; }
    now = t; if (at < -9) at = t - DONE - REST + 0.7; if (t - at > DONE + REST) replace();
    const u = t - at; tell(says, u < DONE ? SAYS[1] : u < DONE + REST - 1 ? SAYS[2] : SAYS[0]);
    // Her hat comes down from above.
    const fall = clamp(u / T.hat); mum.hats[hat].style.transform = `translateY(${(-(1 - fall * fall) * 150).toFixed(1)}px)`;
    birds.forEach((b, i) => {
      const start = T.first + (i - 1) * T.step, k = i ? clamp((u - start) / T.dive) : 0, bob = Math.sin(t * 2 + i * 1.3) * 2.4;
      // Head down, tail up, under, and back the same way.
      const d = k < 0.5 ? ease(k / 0.42) : 1 - ease((k - 0.55) / 0.42), nod = i ? 0 : u < T.hat + 0.3 && u > T.hat ? Math.sin((u - T.hat) * 21) * 5 : 0;
      b.body.style.transform = `translate(0, ${(bob + nod + d * 96).toFixed(1)}px) rotate(${(-d * 88 + Math.sin(t * 1.6 + i) * 1.5).toFixed(1)}deg)`;
      if (i) { if (k > 0.46) wear(b, hat); set(b.word, k > 0.6 ? 'New value' : `Next ${YOUNG[i - 1][1]}`); b.li.toggleAttribute('data-new', k > 0.6); b.li.toggleAttribute('data-dip', k > 0.15 && k < 0.95); }
    });
  } });
}
