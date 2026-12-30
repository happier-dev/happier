// The hybrid wrap as a coconut: a coat of fibre outside, a hard shell inside, and they give way to different tools. A crowd of monkeys stands
// round it. One of them gets through one layer and stands in front of the other. Never say that it withstood anybody: that would hint at an audit. The names on the layers are the page's own and claim no more.
import { STILL, clamp, ease, timeline } from '../scene.js';
import { line, put, range, reach, show, stage, tell } from './parts.js';

const FUR = ['#8a5a3a', '#a97142', '#6d4a35', '#94694a'];
/** What each one brought. Somebody brought a spoon. */
const TOOL = {
  stone: '<path d="M-17 4c-4-18 6-26 18-25c14 0 20 12 16 25c-6 9-28 9-34 0z" fill="#aab0b8"/>', hammer: '<path d="M-4 6l8-50" stroke="#c08a4e" stroke-width="8" stroke-linecap="round"/><path d="M-16-56l42 7l-3 17l-42-7z" fill="#8b95a3"/>',
  saw: '<path d="M-6 2l16-4l10-62l-22 5z" fill="#cdd4dc"/><path d="M-6 2l-5-6l5-6l-4-6l6-6l-3-6l5-6l-3-7l6-6l-2-6l4-6" fill="none" stroke="#cdd4dc" stroke-width="4"/><path d="M-10 10a12 12 0 0 1 20-14z" fill="#c0573f"/>', spoon: '<path d="M0 8V-28" stroke="#e8edf2" stroke-width="5" stroke-linecap="round"/><ellipse cy="-40" rx="9" ry="13" fill="#e8edf2"/>', none: '',
};
const monkey = (hue, tool) => `<path d="M30-14c44 4 48-52 22-54c-18 0-14 24 0 20" fill="none" stroke="${hue}" stroke-width="8" stroke-linecap="round"/><path d="M-30-8c0-46 60-46 60 0c0 12-60 12-60 0z" fill="${hue}"/><path d="M-17-8c0-26 34-26 34 0c0 7-34 7-34 0z" fill="#e6c39a"/><path d="M-30 0h22M8 0h22" stroke="${hue}" stroke-width="13" stroke-linecap="round"/>
  <g class="se-coc__ar"><path d="M-24-34C-44-40-52-62-48-82" fill="none" stroke="${hue}" stroke-width="11" stroke-linecap="round"/><g transform="translate(-48 -84)">${TOOL[tool]}<circle r="8" fill="#e6c39a"/></g></g><path d="M24-34C40-30 42-16 32-8" fill="none" stroke="${hue}" stroke-width="11" stroke-linecap="round"/>
  <circle cx="-32" cy="-70" r="13" fill="${hue}"/><circle cx="32" cy="-70" r="13" fill="${hue}"/><circle cx="-32" cy="-70" r="7" fill="#e6c39a"/><circle cx="32" cy="-70" r="7" fill="#e6c39a"/><circle cy="-72" r="33" fill="${hue}"/><path d="M0-84c10-16 28-6 24 10c-2 8-6 10-6 16c0 24-36 24-36 0c0-6-4-8-6-16c-4-16 14-26 24-10z" fill="#e6c39a"/>
  <g class="se-coc__ey" fill="#221814"><circle cx="-10" cy="-76" r="3.800"/><circle cx="10" cy="-76" r="3.800"/></g><path class="se-coc__sm" d="M-9-56q9 7 18 0" fill="none" stroke="#221814" stroke-width="3" stroke-linecap="round"/><circle class="se-coc__oh" cy="-54" r="6" fill="#5a2a22"/>`;
/** Where they stand and what they hold: the two next to the coconut do the work. */
const CREW = [[-1130, 'stone'], [-990, 'none'], [-850, 'saw'], [-700, 'hammer'], [-560, 'none'], [-400, 'spoon'], [-186, 'stone'], [186, 'hammer'], [400, 'saw'], [570, 'none'], [700, 'stone'], [850, 'hammer'], [990, 'none'], [1130, 'saw']];
const fibre = (n, r, f) => range(n, (i) => { const a = (i / n) * Math.PI * 2; return f(Math.cos(a) * r, Math.sin(a) * r * 0.94, a); });
const husk = `<ellipse rx="112" ry="104" fill="#a98645"/><g stroke="#7f6230" stroke-width="4" stroke-linecap="round">${fibre(30, 104, (x, y, a) => `<path d="M${x.toFixed(0)} ${y.toFixed(0)}l${(Math.cos(a + 0.4) * 18).toFixed(0)} ${(Math.sin(a + 0.4) * 18).toFixed(0)}"/>`)}<path d="M-70-50q34 40 24 110M-20-90q30 80 10 176M36-84q30 70 2 164M80-46q12 44-14 92" fill="none" opacity=".7"/></g>`;
const shell = `<ellipse rx="74" ry="70" fill="#6a4128"/><path d="M-54-30q20-26 52-26" stroke="#8d5b3a" stroke-width="8" fill="none" stroke-linecap="round"/><path d="M-60 14q20 34 58 40M-30 34q30 18 60 8" stroke="#553220" stroke-width="4" fill="none" stroke-linecap="round"/><g fill="#2c1810"><circle cx="-17" cy="-10" r="8"/><circle cx="17" cy="-10" r="8"/><ellipse cy="16" rx="8" ry="10"/></g>`;
const half = (d) => `<path d="M0-70A74 70 0 0 ${d < 0 ? 0 : 1} 0 70z" fill="#6a4128"/><path d="M${d * 3}-60A62 58 0 0 ${d < 0 ? 0 : 1} ${d * 3} 60z" fill="#fdfaf2"/>`;

const NAMES = ['Break the classical lock', 'Break the post-quantum lock'];
const SAY = [
  '<b>Two protections in one wrap.</b> A coat of fibre outside, a shell inside.', '<b>Through the classical one.</b> And in front of the other.',
  '<b>Through the post-quantum one.</b> The other still holds it shut.', '<b>Both, for the same key.</b> That is what it would take.',
];

export const html = `<div class="se se-coc">${stage(452, `${range(17, (i) => `<g transform="translate(${-1280 + i * 160} -14) rotate(${(i % 2 ? 1 : -1) * (14 + ((i * 7) % 20))}) scale(${1 + (i % 3) * 0.22})"><path d="M0 0C44 26 50 86 0 142C-50 86-44 26 0 0z" class="se-coc__lf${i % 2}"/><path d="M0 8v122M0 40l24-10M0 40l-24-10M0 70l27-10M0 70l-27-10M0 98l20-8M0 98l-20-8" stroke="#000" stroke-opacity=".16" stroke-width="3" fill="none"/></g>`)}
  <path d="M-3000 404h6000v80h-6000z" class="se-coc__gr"/>${range(26, (i) => `<path transform="translate(${-1270 + i * 101} 408)" d="M-12 0l3-18l6 14l5-22l4 20l8-13l-2 19z" class="se-coc__tu"/>`)}
  ${CREW.map(([x, tool], i) => `<g class="se-coc__m" transform="translate(${x} 404)">${monkey(FUR[i % 4], tool)}</g>`).join('')}
  <path d="M-92 336h184l14 90h-212z" fill="#7b5233"/><ellipse cy="338" rx="92" ry="17" fill="#c79a63"/><ellipse cy="338" rx="52" ry="9" fill="none" stroke="#a87c4a" stroke-width="3"/>
  <g class="se-coc__o"><g class="se-coc__in">${half(-1)}</g><g class="se-coc__in">${half(1)}</g><g class="se-coc__k"><circle cx="-20" r="13" fill="none" stroke="#e0a02c" stroke-width="8"/><path d="M-6 0h38M20 0v12M31 0v10" stroke="#e0a02c" stroke-width="8" stroke-linecap="round" fill="none"/></g><g class="se-coc__sh">${shell}</g><path class="se-coc__cr" d="M-6-68l14 30l-20 22l22 24l-16 26l12 34" fill="none" stroke="#fdfaf2" stroke-width="5" stroke-linejoin="round"/><g class="se-coc__hu">${husk}</g></g>
  <g class="se-coc__n"><text y="-22"><tspan class="se-bo">Classical lock</tspan></text><text y="0">X25519</text></g><g class="se-coc__n"><text y="-22"><tspan class="se-bo">Post-quantum lock</tspan></text><text y="0">ML-KEM-768</text></g>`)}
  <div class="se-keys" role="group" aria-label="What somebody has broken">${NAMES.map((n) => `<button type="button" aria-pressed="false">${n}</button>`).join('')}</div>${line(SAY)}
  <p class="se-coc__c"><b>Session key</b> opens one session, nothing else. A hybrid wrap protects a copy of the Session key for an eligible recipient.</p></div>`;

export function mount(host) {
  const el = host.querySelector('.se-coc'), q = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], buttons = all('.se-keys button'), say = q('.se-say span'), crew = all('.se-coc__m'), arms = crew.map((m) => m.querySelector('.se-coc__ar')), eyes = crew.map((m) => m.querySelector('.se-coc__ey')), smiles = crew.map((m) => m.querySelector('.se-coc__sm')), ohs = crew.map((m) => m.querySelector('.se-coc__oh')), nut = q('.se-coc__o'), coat = q('.se-coc__hu'), stone = q('.se-coc__sh'), crack = q('.se-coc__cr'), halves = all('.se-coc__in'), key = q('.se-coc__k'), names = all('.se-coc__n');
  const gone = [false, false], v = [0, 0]; let since = 0, held = false, now = 0, turn = 0;
  const pick = () => { const at = +gone[0] + 2 * +gone[1]; since = now; buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(gone[i]))); names.forEach((n, i) => n.toggleAttribute('data-off', gone[i])); tell(say, SAY[at]); };
  const api = timeline({ el, still: 0, frame(t, dt) {
    now = t; const any = gone[0] || gone[1], both = gone[0] && gone[1], u = t - since;
    // By itself one layer gives, never both.
    if (!STILL && !held && u > (any ? 3.8 : 2.2)) { if (any) gone.fill(false); else { gone[turn % 2] = true; turn += 1; } pick(); }
    v.forEach((_, i) => { v[i] = STILL ? +gone[i] : clamp(v[i] + (gone[i] ? dt : -dt) / 0.45); });
    const a = ease(v[0]), b = ease(v[1]), open = a * b, beat = both || (any && u < 1.4) || STILL ? 0 : Math.max(0, Math.sin(t * 7)) ** 6, near = reach(el) < 330;
    put(nut, Math.sin(t * 44) * beat * 3, 232 + a * 32 + open * 4, Math.sin(t * 38) * beat * 1.6, near ? 0.84 : 1);
    put(coat, 0, a * 88, 0, 1 + a * 0.32, 1 - a * 0.86); show(coat, (1 - ease((a - 0.4) / 0.6)) * (1 - b * 0.42));
    show(stone, open > 0.2 ? 0 : 1); show(crack, b * (1 - open)); halves.forEach((h, i) => put(h, (i ? 1 : -1) * open * 42, open * 10, (i ? 1 : -1) * open * 26)); halves.forEach((h) => show(h, open > 0.2 ? 1 : 0)); put(key, 0, 10 - open * 66, 0, Math.max(0.01, open));
    names.forEach((n, i) => put(n, (i ? 1 : -1) * (near ? 150 : 214), near ? 84 : 150));
    crew.forEach((m, i) => { const [x] = CREW[i], here = near ? x * 0.62 + (x < 0 ? -20 : 20) : x, w = i === 6 || i === 7, glad = any && u < 1.3, jump = glad ? Math.abs(Math.sin(u * 9 + i)) * 26 : Math.abs(Math.sin(t * 2 + i * 1.7)) * 3; put(m, here, 412 - jump, 0, (x < 0 ? -1 : 1) * (near ? 0.86 : 1.06), near ? 0.86 : 1.06); arms[i].setAttribute('transform', `rotate(${(w || i % 3 === 0 ? -beat * 34 + 10 : Math.sin(t * 2.4 + i) * 8 - (glad ? 14 : 0)).toFixed(1)} -24 -34)`); eyes[i].setAttribute('transform', `translate(-3 ${any && !glad ? 1 : -1})`); const o = any && !glad && !both; show(smiles[i], o ? 0 : 1); show(ohs[i], o ? 1 : 0); });
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; gone[i] = !gone[i]; pick(); if (STILL) api.redraw(); }; });
}
