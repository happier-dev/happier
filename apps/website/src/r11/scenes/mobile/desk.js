// You sit at the computer, and it has just told you. So the phone beside it keeps its mouth shut, with both hands, however much it would like
// to say it too. Get up for a coffee and it comes along: the next one it may tell you out loud.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, lerp, press, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';

const F = (d, hue) => `<path d="${d}" fill="${hue}"/>`, L = (d, w, hue, more = '') => `<path d="${d}" fill="none" stroke="${hue}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${more}/>`, R = (x, y, w, h, r, hue) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${hue}"/>`;
const MAYA = person('maya', { full: true }).replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
/** The phone, standing on y = 0 in the middle. Its hands are drawn twice: over the mouth, and in the air. */
const PHONE = `<g class="dq-b">${L('M-17-12v10M17-12v10', 9, 'var(--dq-ink)')}${R(-43, -150, 86, 142, 19, 'var(--dq-ink)')}${R(-36, -143, 72, 128, 13, 'var(--dq-face)')}${R(-12, -139, 24, 7, 3.5, '#17161a')}
  <g class="dq-eyes"><circle cx="-15" cy="-98" r="9" fill="#fff"/><circle cx="15" cy="-98" r="9" fill="#fff"/><g class="dq-look"><circle cx="-15" cy="-98" r="4.600" fill="#17161a"/><circle cx="15" cy="-98" r="4.600" fill="#17161a"/></g></g>
  <g class="dq-shut">${`<circle cx="-22" cy="-72" r="9" fill="#ef8f86"/><circle cx="22" cy="-72" r="9" fill="#ef8f86"/>`}${L('M-43-78c-22 14-14 34 22 14M43-78c22 14 14 34-22 14', 10, 'var(--dq-ink)')}<circle cx="-13" cy="-66" r="11" fill="var(--dq-ink)"/><circle cx="13" cy="-66" r="11" fill="var(--dq-ink)"/></g>
  <g class="dq-out">${F('M-14-76h28c2 22-30 22-28 0z', '#7a2f2a')}${F('M-8-64c4-5 12-5 16 0-4 6-12 6-16 0z', '#ef8f86')}${L('M-43-76c-18-4-24-16-24-32M43-76c18-4 24-16 24-32', 10, 'var(--dq-ink)')}</g></g>`;
const LAPTOP = `<g>${R(-94, -138, 188, 126, 11, '#2b2c33')}${R(-86, -130, 172, 110, 5, 'var(--dq-win)')}${R(-86, -130, 46, 110, 5, 'var(--dq-side)')}${[0, 1, 2, 3].map((i) => R(-79, -116 + i * 17, 32, 6, 3, 'var(--dq-line)')).join('')}${R(-28, -112, 74, 7, 3.5, 'var(--dq-line)')}${R(-28, -98, 96, 7, 3.5, 'var(--dq-line)')}${R(-28, -84, 58, 7, 3.5, 'var(--dq-line)')}${F('M-112-12h224l-8 12h-208z', '#8d95a0')}</g>`;
const MACHINE = `<g>${R(-52, -128, 104, 128, 13, '#d9472f')}${R(-38, -112, 76, 20, 7, '#fff4e6')}<circle cx="-24" cy="-102" r="5" fill="#4f9d5b"/>${R(-36, -78, 72, 68, 8, '#5e1e14')}${R(-9, -78, 18, 13, 3, '#2b2c33')}<path class="dq-pour" d="M0-64v26" stroke="#8a5a34" stroke-width="5"/>${F('M-14-38h28l-3 24h-22z', '#fff')}${L('M14-33c10 0 10 13-1 13', 3.5, '#fff')}</g>`;

const NEWS = ['Cake photos has a question', 'Gift cards is done', 'Search is fast now'], HERE = '<b>At your desk:</b> it is on the screen in front of you, and only there.', AWAY = '<b>Up for a coffee:</b> the next one comes to your phone.';
export const html = `<div class="dq" data-shut><div class="dq__v"><svg viewBox="0 44 1100 380" aria-hidden="true"><g class="dq-kitchen" transform="translate(850 0)"><path d="M-130 268h360v14h-360z" fill="var(--dq-wood)"/><path d="M-116 282h332v132h-332z" fill="var(--dq-cup)"/><path d="M50 292v112" stroke="var(--dq-wood)" stroke-width="3"/><circle cx="38" cy="340" r="4" fill="var(--dq-wood)"/><circle cx="62" cy="340" r="4" fill="var(--dq-wood)"/><g transform="translate(150 268)">${MACHINE}</g></g>
    <g class="dq-maya" transform="translate(150 56)"><g transform="scale(1.5)">${MAYA}</g></g><g class="dq-table" transform="translate(60 0)"><path d="M0 298h590v18H0z" fill="var(--dq-wood)"/><path d="M34 316h16v98H34zM540 316h16v98h-16z" fill="var(--dq-leg)"/><g transform="translate(300 298)">${LAPTOP}</g><g transform="translate(66 298)">${F('M-17-30h34l-5 30h-24z', '#c9764f')}${L('M0-30c-4-26-20-30-24-40M0-30c2-30 16-36 26-42M0-30v-52', 5, '#4f8f74')}<ellipse cx="-25" cy="-74" rx="8" ry="14" fill="#5fa88a"/><ellipse cx="27" cy="-76" rx="8" ry="14" fill="#5fa88a"/><ellipse cx="0" cy="-88" rx="9" ry="16" fill="#5fa88a"/></g></g><g class="dq-phone" transform="translate(560 298)">${PHONE}</g><path d="M-40 414h1200" stroke="var(--dq-leg)" stroke-width="3"/></svg>
    <p class="dq__n" data-on><i></i><span>${NEWS[0]}</span></p><p class="dq__q" aria-hidden="true">${NEWS[2]}!</p></div>
  <div class="dq__f"><div class="dq__k" role="group" aria-label="Where are you?"><button type="button" aria-pressed="true">Stay at the desk</button><button type="button" aria-pressed="false">Get a coffee</button></div><p class="dq__s ed-reserve"><span role="status">${HERE}</span>${reserveHTML([HERE, AWAY])}</p></div></div>`;

const LEN = 12.6, UP = 4.6, BACK = 10.6;
export function mount(host) {
  const el = host.querySelector('.dq'), q = (s) => el.querySelector(s), svg = q('svg'), maya = q('.dq-maya'), phone = q('.dq-phone'), look = q('.dq-look'), body = q('.dq-b'), note = q('.dq__n'), call = q('.dq__q'), keys = [...el.querySelectorAll('.dq__k button')], says = q('.dq__s span');
  let u = 0, held = false, away = false, k = 0, since = 9, rang = 9, n = 0, calls = 0, scene, wide = 1100;
  /** The whole room, or on a phone a part of it that goes along with her. */
  const MAYA_AT = [150, 812], PHONE_AT = [560, 764], fit = () => { wide = el.clientWidth < 700 ? 500 : 1100; };
  const go = (v) => { if (away === v) return; away = v; since = 0; calls = 0; press(keys, v ? 1 : 0); says.innerHTML = v ? AWAY : HERE; };
  const draw = (t) => {
    const walk = ease(k), step = k > 0 && k < 1 ? Math.abs(Math.sin(k * Math.PI * 5)) * 9 : 0, pan = wide === 1100 ? 0 : lerp(150, 590, walk); maya.setAttribute('transform', `translate(${lerp(...MAYA_AT, walk).toFixed(1)} ${(56 - step).toFixed(1)})`); svg.setAttribute('viewBox', `${pan.toFixed(1)} 44 ${wide} 380`);
    const pk = away ? ease((k - 0.25) / 0.75) : ease(k), hops = pk > 0 && pk < 1 ? Math.abs(Math.sin(pk * Math.PI * 4)) * 46 : 0, wants = !away && rang < 1.3 && !STILL, talking = away && k >= 1 && rang < 3;
    phone.setAttribute('transform', `translate(${lerp(...PHONE_AT, pk).toFixed(1)} ${(lerp(298, 268, pk) - hops - (wants ? Math.abs(Math.sin(rang * 13)) * 5 : 0) - (talking && !STILL ? Math.abs(Math.sin(rang * 9)) * 9 : 0)).toFixed(1)}) scale(${pk > 0.5 ? 0.92 : 1})`);
    body.setAttribute('transform', `rotate(${(wants ? Math.sin(rang * 40) * 3 : talking && !STILL ? Math.sin(rang * 22) * 4 : 0).toFixed(2)})${wants ? ` scale(${(1.05 + Math.sin(rang * 13) * 0.03).toFixed(3)} 1)` : ''}`);
    look.setAttribute('transform', `translate(${away ? 3.4 : wants ? -3.6 : Math.sin(t * 0.8) > 0 ? -3.6 : 0} ${away ? -3 : 0})`); el.toggleAttribute('data-shut', !away || k < 0.3);
    const box = svg.getBoundingClientRect(), s = box.width / wide; note.style.left = `${(288 - pan) * s}px`; note.style.top = `${88 * s}px`; call.style.left = `${(lerp(...PHONE_AT, pk) - pan) * s}px`; call.style.top = `${66 * s}px`; call.toggleAttribute('data-on', talking); note.toggleAttribute('data-on', STILL || (!away && rang < 2.4));
  };
  const ring = () => { rang = 0; if (away) set(call, `${NEWS[2]}!`); else { set(note.lastElementChild, NEWS[n % 2]); n += 1; } };
  scene = timeline({ el, still: 0, frame(t, dt) {
    if (STILL) { draw(0); return; } u += dt; since += dt; rang += dt; const was = k; k = clamp(k + (away ? dt : -dt) / 1.25);
    if (!held) { if (u > LEN) u = 0; go(u > UP && u < BACK); }
    if (away ? k >= 1 && (was < 1 || rang > 5) && calls < 9 : k <= 0 && rang > 2.7) { calls += 1; ring(); }
    draw(t);
  } });
  keys.forEach((b, i) => { b.onclick = () => { held = true; go(!!i); if (STILL) { k = i; rang = i ? 0 : 9; draw(0); } }; });
  addEventListener('resize', () => { fit(); scene.redraw(); }); fit(); rang = 2; scene.redraw();
}
