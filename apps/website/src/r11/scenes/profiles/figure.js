// A parade figure full of air. It lies flat on the square until you blow it up; you can throw a sheet over it, or let the air out again. The
// people round it have their phones out, and the pictures they take are theirs: that is the one thing you can't take back.
import { STILL, clamp, press, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { person, somebody } from '../teams/people.js';

const STATES = [
  ['Publish', 'Everybody with the link can see it. New figures arrive every day; new items never do by themselves.'],
  ['Pause', 'The link stays yours, and visitors see a paused page. Nothing switches it back on but you.'],
  ['Unpublish', 'Page, JSON, badges and card are gone. Pictures somebody already took are theirs, so look before you publish.'],
];
/** The bird from the top of the page, as a balloon: round, shiny, with a valve at its foot. */
const BIRD = `<g fill="#46a877">${[-62, -38, -14, 14, 38, 62].map((r) => `<g transform="translate(0 -120) rotate(${r})"><path d="M-26 0C-52-120-40-186 0-196 40-186 52-120 26 0z"/><circle cy="-146" r="22" fill="#e5743f"/><circle cy="-146" r="11" fill="#17336e"/><path d="M-26-110q-8-34 0-58" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".35"/></g>`).join('')}</g><path d="M0 0C-92 0-112-84-76-142-50-180-46-206-46-236c0-60 92-60 92 0 0 30 4 56 30 94C112-84 92 0 0 0z" fill="#2a74dc"/><path d="M-66-60c-6-30 4-62 22-86" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" opacity=".35"/><path d="M0-14C-54-14-66-58-46-100c14 18 78 18 92 0C66-58 54-14 0-14z" fill="#1a9a8a"/><circle cx="-18" cy="-244" r="14" fill="#fff"/><circle cx="18" cy="-244" r="14" fill="#fff"/><circle cx="-16" cy="-242" r="6.500" fill="#111"/><circle cx="20" cy="-242" r="6.500" fill="#111"/><path d="M-11-228h22L0-206z" fill="#e8a63c"/><path d="M-20-284q20-26 40 0" fill="none" stroke="#1a9a8a" stroke-width="12" stroke-linecap="round"/>`;
const SHEET = '<path d="M-196 0C-190-120-176-250-92-300-50-336 50-336 92-300 176-250 190-120 196 0c-18-14-34-14-49 0-16-14-33-14-49 0-16-14-33-14-49 0-16-14-33-14-49 0-16-14-33-14-49 0-16-14-33-14-49 0-16-14-33-14-49 0-15-14-31-14-49 0z" fill="#ece7dc"/><path d="M-120-250c-16 70-28 150-32 232M-40-314c-8 90-14 190-14 296M40-314c8 90 14 190 14 296M120-250c16 70 28 150 32 232" fill="none" stroke="#cfc8b8" stroke-width="7" stroke-linecap="round"/>';
const PUMP = `<g transform="translate(-372 0)"><path d="M54-8C150 34 230 20 330-4" fill="none" stroke="#2c3242" stroke-width="9" stroke-linecap="round"/><path d="M30 0v-104h36V0z" fill="#c94f3d"/><path d="M14 0h68v10H14z" fill="#8f3426"/><g class="push"><path d="M48-104v-52" stroke="#d6dbe2" stroke-width="7"/><path d="M20-158h56" stroke="#2c3242" stroke-width="11" stroke-linecap="round"/></g>${person('maya', { full: true, arm: 'hold' }).replace('<svg class="', '<svg x="-66" y="-196" width="100" height="200" class="')}</g>`;
/** Everybody with a phone up; the picture on it is empty until there was something to photograph. */
const CROWD = [-900, -790, -676, -566, 330, 440, 556, 668, 784, 896].map((x, i) => { const who = somebody(i * 2 + 1), h = 176 + ((i * 37) % 26); return `<g class="pif__m" data-m="${i}" transform="translate(${x} ${i % 2 ? 22 : 6})">${person(who, { full: true, arm: 'up' }).replace('<svg class="', `<svg x="${-h / 4}" y="${-h}" width="${h / 2}" height="${h}" class="`)}<g transform="translate(${h * 0.2} ${-h * 0.86})"><rect x="-17" y="-34" width="34" height="58" rx="7" fill="#15161b"/><rect x="-13" y="-30" width="26" height="50" rx="4" fill="#cfe4ea"/><g class="shot" transform="translate(0 14) scale(.1)">${BIRD}</g><rect class="flash" x="-60" y="-80" width="120" height="120" rx="60" fill="#fff"/></g></g>`; }).join('');

export const html = `<div class="pif"><div class="pif__s"><svg viewBox="-960 -430 1920 500" aria-hidden="true"><path class="town" d="M-2000 0V-150h140v-60h120v90h150v-120h90v-30h60v30h80v130h170v-60h150v40h110v-90h130v110h180v-70h110v130h400v-110h130v-50h120v80h140v-120h100v90h170v-70h120v110h150v-130h90v60h160V0z"/><path class="plaza" d="M-2000-2h4000v160h-4000z"/>
      <g class="pif__a"><ellipse class="shade" rx="210" ry="20" cy="6"/><g class="air">${BIRD}</g><g class="sheet">${SHEET}</g></g>${PUMP}${CROWD}</svg><p class="pif__l"><b>happier.dev/@mira</b><span data-is>Published</span></p></div>
  <div class="p-keys" role="group" aria-label="Your page">${STATES.map(([t], i) => `<button type="button" aria-pressed="${!i}">${t}</button>`).join('')}</div>
  <p class="p-told ed-reserve"><span aria-live="polite">${STATES[0][1]}</span>${reserveHTML(STATES.map((s) => s[1]))}</p></div>`;

const IS = ['Published', 'Paused', 'Not published'], STAY = [4.6, 3, 3.6];
export function mount(host) {
  const el = host.querySelector('.pif'), air = el.querySelector('.air'), sheet = el.querySelector('.sheet'), shade = el.querySelector('.shade'), push = el.querySelector('.push'), folk = [...el.querySelectorAll('.pif__m')], shots = folk.map((f) => f.querySelector('.shot')), flashes = folk.map((f) => f.querySelector('.flash')), buttons = [...el.querySelectorAll('.p-keys button')], line = el.querySelector('.p-told span'), is = el.querySelector('[data-is]');
  let at = 0, began = 0, held = false, full = STILL ? 1 : 0, speed = 0, cover = 0; const took = new Set(STILL ? folk.map((_, i) => i) : []);
  const show = (n, t) => { at = n; began = t; press(buttons, n); set(line, STATES[n][1]); set(is, IS[n]); };
  const scene = timeline({ el, still: 3, frame(t, dt) {
    if (!STILL && !held && t - began > STAY[at]) show((at + 1) % 3, t);
    const u = t - began, goal = at === 2 ? 0 : 1, wants = at === 1 ? 1 : 0; if (STILL) { full = goal; cover = wants; } else { speed += ((goal - full) * (goal ? 11 : 7) - speed * (goal ? 3.4 : 3)) * dt; full = Math.max(0, full + speed * dt); cover += clamp(wants - cover, -dt * 3, dt * 3); }
    // Blowing up it wobbles into shape; letting go it flaps and lies down.
    const loose = clamp(1 - full), flap = Math.sin(t * (goal ? 7 : 13)) * loose * (full > 0.08 ? 16 : 0), sway = Math.sin(t * 1.3) * 1.6 * full; air.style.transform = `rotate(${(flap + sway).toFixed(1)}deg) scale(${(1.34 - 0.34 * Math.min(1, full) + Math.sin(t * 9) * 0.03 * loose).toFixed(3)}, ${Math.max(0.07, full).toFixed(3)}) skewX(${(flap * 0.8).toFixed(1)}deg)`; shade.setAttribute('rx', (150 + 70 * full).toFixed(0));
    sheet.style.opacity = cover > 0.02 ? 1 : 0; sheet.style.transform = `translateY(${((1 - cover) * -260).toFixed(0)}px) scale(${(0.7 + cover * 0.3).toFixed(3)}, ${(0.4 + cover * 0.6).toFixed(3)}) rotate(${((1 - cover) * 14 + Math.sin(t * 1.3) * 0.8).toFixed(1)}deg)`; sheet.style.opacity = Math.min(1, cover * 3).toFixed(2);
    push.style.transform = `translateY(${at === 0 && full < 0.96 && !STILL ? (Math.abs(Math.sin(t * 7)) * 40).toFixed(1) : 0}px)`;
    folk.forEach((f, i) => { const click = at === 0 && full > 0.9 ? (u - 1.5 - ((i * 7) % 10) * 0.16) : -1, flash = click > 0 && click < 0.28 && !STILL ? 1 - click / 0.28 : 0; if (click > 0) took.add(i); flashes[i].style.opacity = flash.toFixed(2); shots[i].style.opacity = took.has(i) ? 1 : 0; const hop = Math.abs(Math.sin(t * 2.1 + i * 1.7)) * 3; f.style.translate = `0 ${(-hop).toFixed(1)}px`; });
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; show(i, scene.t); scene.redraw(); }; });
}
