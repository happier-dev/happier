// Four servers, one band. The shop sings, the database keeps the beat, the machine where the agents work has the guitar, and your own
// Home sits at the keys. In front of them stand your customers. Press one for its solo, and read what it does all day.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, hash, press, set, timeline } from '../scene.js';

const PLAYERS = [
  { name: 'dev-box', job: 'Agent sessions', hue: '#5f8fd0', says: 'Codex and Claude work here. You start them from your phone, and they run as happier-agent, without sudo.' },
  { name: 'shop-prod', job: 'Your apps', hue: '#e0784f', says: 'Web and worker, in Docker behind Caddy, with HTTPS.' },
  { name: 'db-primary', job: 'The database', hue: '#59a27c', says: 'Postgres 17 on a protected volume. Only shop-prod reaches it, and restic backs it up.' },
  { name: 'home-vps', job: 'Your own Home', hue: '#9a78bd', says: 'Your self-hosted Happier Home. It lends your team’s sessions the accounts they need, so nobody copies a raw API key.' },
];
const ALL = 'Apps, databases, agent sessions and your own Home, over one private, end-to-end encrypted path.', ALONE = 5.2, TOGETHER = 6;

/** A server that stands or sits: a box with two lights for eyes, and arms where its instrument needs them. */
const body = (hue, legs = true) => `${legs ? '<path d="M88 176v40H76M112 176v40h12" stroke="#1b1c22" stroke-width="13" stroke-linecap="round" stroke-linejoin="round" fill="none"/>' : ''}<rect x="62" y="56" width="76" height="124" rx="12" fill="${hue}"/><rect x="72" y="70" width="56" height="26" rx="8" fill="#17181f"/><circle class="bd__e" cx="89" cy="83" r="5"/><circle class="bd__e" cx="111" cy="83" r="5"/>${[0, 1, 2].map((i) => `<rect x="74" y="${106 + i * 22}" width="52" height="13" rx="5" fill="rgba(20,22,30,.28)"/>`).join('')}`;
const arm = (d, hue, k = '') => `<path class="bd__a${k}" d="${d}" stroke="${hue}" stroke-width="12" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
const DRAW = [
  (h) => `${body(h)}<g><path d="M118 150L196 96" stroke="#6b3a22" stroke-width="10" stroke-linecap="round"/><path d="M190 92l18-8 4 14-16 6z" fill="#3f2415"/><path d="M60 170q-14-34 22-34 14 0 22-12 26-4 28 18 2 14-14 20-6 24-30 26-22 0-28-18z" fill="#f4c534"/><circle cx="98" cy="160" r="9" fill="#3f2415"/></g>${arm('M64 112q-20 26 20 44', h, ' bd__a--1')}${arm('M136 112q24 8 32 -2', h)}`,
  (h) => `${body(h)}<path d="M36 216h40M56 216V74" stroke="#8a909c" stroke-width="6" stroke-linecap="round"/><path d="M50 78l-4-22q0-12 13-12t13 12l-8 22z" fill="#d6dade"/>${arm('M64 118q-16 2-10 -12', h)}${arm('M136 116q28-8 32-46', h, ' bd__a--2')}<ellipse class="bd__m" cx="100" cy="116" rx="12" ry="8" fill="#17181f"/>`,
  (h) => `${body(h, false)}<path d="M30 118L16 216M170 112l16 104" stroke="#8a909c" stroke-width="5"/><ellipse class="bd__c" cx="30" cy="114" rx="34" ry="6" fill="#f4c534"/><ellipse class="bd__c" cx="172" cy="108" rx="32" ry="6" fill="#f4c534"/><rect x="34" y="146" width="46" height="34" rx="6" fill="#d9412c"/><rect x="122" y="146" width="46" height="34" rx="6" fill="#d9412c"/><ellipse cx="57" cy="146" rx="23" ry="6" fill="#fffaf0"/><ellipse cx="145" cy="146" rx="23" ry="6" fill="#fffaf0"/><circle cx="100" cy="184" r="38" fill="#d9412c"/><circle cx="100" cy="184" r="30" fill="#fffaf0"/>${arm('M66 110q-18 6-18 18', h)}${arm('M134 110q18 6 18 18', h)}<g class="bd__s"><path d="M50 128l16 16" stroke="#e9c48a" stroke-width="5" stroke-linecap="round"/></g><g class="bd__s bd__s--2"><path d="M152 128l-14 16" stroke="#e9c48a" stroke-width="5" stroke-linecap="round"/></g>`,
  (h) => `${body(h)}<path d="M42 218l116-52M158 218L42 166" stroke="#8a909c" stroke-width="6" stroke-linecap="round"/><rect x="14" y="146" width="172" height="26" rx="6" fill="#24262e"/><path d="M20 158h160v10H20z" fill="#fffaf0"/>${Array.from({ length: 15 }, (_, i) => `<path d="M${30 + i * 10} 158v6" stroke="#24262e" stroke-width="4"/>`).join('')}${arm('M64 112q-16 14-10 40', h, ' bd__a--1')}${arm('M136 112q16 14 10 40', h, ' bd__a--3')}`,
];
const CROWD = 46;
export const html = `<div class="bd"><div class="bd__v"><div class="bd__f" aria-hidden="true"></div><ul>${PLAYERS.map((p, i) => `<li style="--i:${i}"><button type="button" aria-label="${p.name}: ${p.job}"><svg viewBox="0 0 216 224" aria-hidden="true">${DRAW[i](p.hue)}</svg></button><p><b>${p.name}</b><span>${p.job}</span></p>${'<i class="bd__n" aria-hidden="true"></i>'.repeat(2)}</li>`).join('')}</ul>
    <div class="bd__p" aria-hidden="true">${Array.from({ length: CROWD }, (_, i) => `<i style="--x:${((i + hash(i, 2) * 0.6) / CROWD).toFixed(3)};--h:${(0.7 + hash(i, 5) * 0.5).toFixed(2)};--k:${(hash(i, 8) * 1).toFixed(2)}"></i>`).join('')}</div></div>
  <p class="bd__l ed-reserve" aria-live="polite"><span>${ALL}</span>${reserveHTML([ALL, ...PLAYERS.map((p) => p.says)])}</p><div class="bd__k" role="group" aria-label="Who plays">${['Everybody', ...PLAYERS.map((p) => p.name)].map((n, i) => `<button type="button" aria-pressed="${!i}">${n}</button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.bd'), all = [...el.querySelectorAll('li')], keys = [...el.querySelectorAll('.bd__k button')], says = el.querySelector('.bd__l > span'); let at = 0, since = 0, now = 0, held = false;
  const go = (i) => { at = i; since = now; press(keys, i); set(says, i ? PLAYERS[i - 1].says : ALL); el.toggleAttribute('data-solo', i > 0); all.forEach((n, k) => n.toggleAttribute('data-on', !i || k === i - 1)); };
  keys.forEach((key, i) => { key.onclick = () => { held = true; go(i); }; }); all.forEach((n, i) => { n.firstElementChild.onclick = () => { held = true; go(at === i + 1 ? 0 : i + 1); }; }); go(0);
  timeline({ el, frame(t) { now = t; if (!STILL && !held && t - since > (at ? ALONE : TOGETHER)) go((at + 1) % keys.length); } });
}
