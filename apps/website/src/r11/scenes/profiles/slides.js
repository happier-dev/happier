// A slide evening. The light is off, friends sit on the sofa, and every click of the projector draws the same ninety days another way. The
// slides are the real charts of the public page. Pick one from the tray, or let the evening take its course; one friend always falls asleep.
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { esc, pic } from './pics.js';

/** Public when you first prepare a page (DEFAULT_PUBLIC_PROFILE_POLICY_V1); everything else starts private. */
const OPEN = new Set(['Activity levels', 'Agent mix', 'Tokens', 'Active days', 'Agent hours', 'Linked merged pull requests', 'Streaks', 'Peak parallel']);
const SLIDES = [
  ['orbit', 'Orbit', ['Agent mix']], ['ninety', 'Ninety planets', ['Activity levels']], ['tide', 'Week tide', ['Hours of the week']], ['skyline', 'Weeks skyline', ['Activity levels']], ['rings', 'Ringed by streaks', ['Activity levels']],
  ['river', 'Agent river', ['Weekly agent mix']], ['constellation', 'Constellation', ['Agent mix']], ['moons', 'Moons', ['Agent mix', 'Days per agent']], ['galaxy', 'Galaxy', ['Turn lengths']], ['runLength', 'Run length', ['Turn lengths']],
  ['records', 'Personal records', ['Active days', 'Streaks', 'Peak parallel', 'Turn lengths']], ['totals', 'Totals', ['Tokens', 'Active days', 'Agent hours', 'Linked merged pull requests', 'Streaks', 'Peak parallel']],
  ['planet', 'Your planet', ['Active days', 'Peak parallel', 'Streaks']], ['atmosphere', 'Atmosphere', ['Weekly peaks']], ['machines', 'Machines', ['Kinds of machines']], ['surface', 'Days on the surface', ['Activity levels']],
];
const says = ([, name, uses]) => { const off = uses.filter((u) => !OPEN.has(u)); return `<b>${name}</b> draws from ${esc(uses.join(', '))}. ${off.length ? `${off.join(' and ')} ${off.length > 1 ? 'start' : 'starts'} private until you share ${off.length > 1 ? 'them' : 'it'}.` : 'On by default.'}`; };
/** Seen from behind: hair, ears and shoulders. [skin, hair, jumper, how the hair falls, where on the sofa]. */
const FRIENDS = [['#f3cfb3', '#c98b3f', '#5b6b7d', '', 24], ['#f0c19c', '#a63f2a', '#2f9aa8', 'M32 50v34c10 9 46 9 56 0V50z', 41], ['#8a5636', '#8a5636', '#4a7fd6', '', 59], ['#e0a87e', '#3b2a20', '#e8a13a', 'M31 50v52c10 9 48 9 58 0V50z', 76]];
const back = ([skin, hair, cloth, fall]) => `<svg viewBox="0 0 120 132" aria-hidden="true"><rect x="51" y="68" width="18" height="24" rx="8" fill="${skin}"/><path d="M24 134v-36c0-14 14-19 28-19h16c14 0 28 5 28 19v36z" fill="${cloth}"/><circle cx="36" cy="54" r="6" fill="${skin}"/><circle cx="84" cy="54" r="6" fill="${skin}"/><path d="M36 50c0-40 48-40 48 0v8c0 28-48 28-48 0z" fill="${hair}"/><path d="${fall}" fill="${hair}"/></svg>`;
const SOFA = '<svg class="psl__sofa" viewBox="0 0 700 150" aria-hidden="true"><path d="M40 150V46q0-22 24-22h572q24 0 24 22v104z" fill="var(--sofa)"/><path d="M0 150V84q0-20 22-20h34q22 0 22 20v66zM622 150V84q0-20 22-20h34q22 0 22 20v66z" fill="var(--sofa-2)"/><path d="M350 28v122M190 28v122M510 28v122" stroke="var(--sofa-2)" stroke-width="5"/></svg>';
const PROJECTOR = '<svg viewBox="0 0 200 130" aria-hidden="true"><path d="M20 110l-6 20M180 110l6 20" stroke="#15131c" stroke-width="8"/><rect x="10" y="44" width="180" height="68" rx="14" fill="#54505f"/><rect x="10" y="44" width="180" height="16" rx="8" fill="#6b6678"/><g class="tray"><ellipse cx="108" cy="38" rx="66" ry="17" fill="#2c2935"/><g stroke="#8d879d" stroke-width="3">' + Array.from({ length: 16 }, (_, i) => { const a = (i / 16) * Math.PI * 2; return `<path d="M${(108 + Math.cos(a) * 40).toFixed(1)} ${(35 + Math.sin(a) * 10).toFixed(1)}L${(108 + Math.cos(a) * 60).toFixed(1)} ${(35 + Math.sin(a) * 15).toFixed(1)}"/>`; }).join('') + '</g></g><circle cx="38" cy="82" r="19" fill="#2c2935"/><circle class="lens" cx="38" cy="82" r="12" fill="#fff3cf"/><circle cx="160" cy="88" r="6" fill="#ef7f7f"/></svg>';

export const html = `<div class="psl"><div class="psl__s"><i class="psl__beam" aria-hidden="true"></i><div class="psl__wall">${SLIDES.map(([id, name], i) => `<figure${i ? '' : ' data-on'}><div class="only-wide">${pic(`g-${id}-wide`, `${name} on a public profile.`)}</div><div class="only-narrow">${pic(`g-${id}-phone`, `${name} on a public profile.`)}</div></figure>`).join('')}</div>
    <div class="psl__room" aria-hidden="true">${FRIENDS.map((f) => `<i class="psl__f" style="left:${f[4]}%">${back(f)}</i>`).join('')}${SOFA}<b class="psl__z">z z z</b><span class="psl__box">${PROJECTOR}</span></div></div>
  <div class="psl__tray" role="group" aria-label="Slides">${SLIDES.map(([, name], i) => `<button type="button" aria-pressed="${!i}">${name}</button>`).join('')}</div>
  <p class="p-told ed-reserve"><span aria-live="polite">${says(SLIDES[0])}</span>${reserveHTML(SLIDES.map(says).sort((a, b) => b.length - a.length).slice(0, 3))}</p>
  <ul class="p-sr">${SLIDES.map((s) => `<li>${says(s)}</li>`).join('')}</ul></div>`;

const STAY = 3;
export function mount(host) {
  const el = host.querySelector('.psl'), slides = [...el.querySelectorAll('figure')], buttons = [...el.querySelectorAll('.psl__tray button')], folk = [...el.querySelectorAll('.psl__f')], beam = el.querySelector('.psl__beam'), wall = el.querySelector('.psl__wall'), line = el.querySelector('.p-told span'), tray = el.querySelector('.tray g'), zz = el.querySelector('.psl__z');
  let at = 0, began = 0, held = false; const seen = new Set([0]);
  const load = (i) => slides[i].querySelectorAll('img').forEach((im) => { im.loading = 'eager'; });
  const show = (i, t) => { at = i; began = t; seen.add(i); slides.forEach((s, n) => s.toggleAttribute('data-on', n === i)); press(buttons, i); line.innerHTML = says(SLIDES[i]); load((i + 1) % SLIDES.length); };
  const scene = timeline({ el, still: 9, frame(t) {
    if (!STILL && !held && t - began > STAY) show((at + 1) % SLIDES.length, t);
    const u = STILL ? 9 : t - began, dark = u < 0.16 ? 1 : 1 - ease((u - 0.16) / 0.2); wall.style.setProperty('--in', (1 - dark).toFixed(2)); wall.style.setProperty('--slip', `${(dark * -26).toFixed(1)}px`); beam.style.opacity = (0.34 + 0.66 * (1 - dark) + (STILL ? 0 : Math.sin(t * 31) * 0.03)).toFixed(2); tray.style.transform = `rotate(${(at + 1 - dark) * 22.5}deg)`;
    // Everybody leans in at a new slide, except the one who has seen enough.
    folk.forEach((f, i) => { const asleep = i === 0 && (STILL || seen.size > 3), up = u < 0.9 && !asleep ? Math.sin(clamp(u / 0.9) * Math.PI) * (6 + i * 3) : 0; f.style.transform = `translate(-50%, ${(-up + (asleep ? 10 + Math.sin(t * 1.3) * 2.5 : 0)).toFixed(1)}px) rotate(${(asleep ? 20 : Math.sin(t * 0.7 + i * 2) * 3).toFixed(1)}deg)`; if (!i) zz.style.opacity = asleep ? 0.55 + Math.sin(t * 1.3) * 0.4 : 0; });
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; show(i, scene.t); scene.redraw(); }; }); load(1);
}
