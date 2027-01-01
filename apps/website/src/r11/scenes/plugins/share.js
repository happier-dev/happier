// A good joke in a dark hall. You giggle about it alone, you tell it to the five beside you, or the whole room has it: a plugin on your own computer, in
// your team's registry, or published on npm.
import { STILL, hash, timeline } from '../scene.js';
import { PEOPLE, person } from '../teams/people.js';
import { keys, line, speak } from './parts.js';

const CAST = Object.keys(PEOPLE), strip = (s) => s.replace(/^<svg[^>]*>|<\/svg>$/g, '');
const laugh = (s) => s.replace(/<g class="pp__e">.*?<\/g>/, '<path d="M47 54q4.500-6 9 0M64 54q4.500-6 9 0" fill="none" stroke="#221d1b" stroke-width="2.200" stroke-linecap="round"/>').replace(/<path d="M54 66c3 3.6[^>]*>/, '<path d="M50 62h20q0 15-10 15T50 62z" fill="#5c1f22"/><path d="M52 62h16v4H52z" fill="#fff"/><path d="M54 73q6-4 12 0-2 4-6 4t-6-4z" fill="#e2717a"/>');
/** Three rows from edge to edge, each [x, y, size, who, how far from you]. You stand in the middle of the first one. */
const SEATS = [[96, 0.86, 104, 9], [196, 1.02, 126, 7], [312, 1.2, 150, 6]].flatMap(([y, k, gap, n], row) => Array.from({ length: n * 2 + 1 }, (_, i) => { const x = (i - n) * gap + (row === 1 ? gap / 2 : 0) + (hash(i, row) - 0.5) * 12; return { x, y: y + (hash(i, row + 5) - 0.5) * 10, k, who: Math.floor(hash(i * 3 + row, 8) * 8) % 8, far: Math.hypot(x * 0.9, (312 - y) * 1.3) }; })).filter((s) => !(s.y > 290 && Math.abs(s.x) < 172));
const near = [...SEATS].sort((a, b) => a.far - b.far).slice(0, 5), WAIT = 0.16;
const LEVELS = ['me', 'team', 'all'], NAMES = ['Only me', 'My team', 'Everybody'];
const LINES = ['<b>Keep it.</b> It lives on your computer, and nobody else has to like it.', '<b>Tell your team.</b> Pack it into one file, or put it into your own registry.', '<b>Tell everybody.</b> Happier checks it, packs it and publishes it to npm.'];
const seat = (s, i) => `<g class="ha__p" data-i="${i}" transform="translate(${s.x.toFixed(0)} ${s.y.toFixed(0)}) scale(${s.k})"><g transform="translate(-60 -10)"><use href="#ha-${s.who}"/><use href="#ha-${s.who}-l"/></g></g>`;

export const html = `<div class="ha" data-at="all"><div class="ha__st"><svg viewBox="-1000 0 2000 500" aria-hidden="true"><defs>${CAST.map((id, i) => `<g id="ha-${i}">${strip(person(id))}</g><g id="ha-${i}-l">${laugh(strip(person(id)))}</g>`).join('')}</defs>
    ${SEATS.map(seat).join('')}<g class="ha__me" transform="translate(0 322) scale(1.42)"><g transform="translate(-60 -16)">${laugh(strip(person({ hair: 'bun', tint: 4, skin: 1, cloth: '#ffd34d' })))}</g></g><path d="M-1000 474h2000v30h-2000z" fill="var(--floor)"/>
    <g transform="translate(104 372)"><path d="M0 44v130" stroke="#8f8a99" stroke-width="7"/><rect x="-13" y="-10" width="26" height="54" rx="13" fill="#3b3742"/><path d="M-13 8h26M-13 20h26" stroke="#77718a" stroke-width="3"/></g>
    <g class="ha__w">${Array.from({ length: 14 }, (_, i) => `<text x="${(i - 6.5) * 142}" y="${[58, 160, 104][i % 3]}" transform="rotate(${((i * 37) % 30) - 15} ${(i - 6.5) * 142} 90)" data-i="${i}">Ha!</text>`).join('')}</g></svg></div>
  ${keys('Who gets it', NAMES, 2)}${line(LINES, 2)}</div>`;

const STAY = 2.9;
export function mount(host) {
  const el = host.querySelector('.ha'), seats = [...el.querySelectorAll('.ha__p')], words = [...el.querySelectorAll('.ha__w text')], me = el.querySelector('.ha__me'), buttons = [...el.querySelectorAll('.pl-k button')], says = el.querySelector('.pl-s > span');
  const home = seats.map((s) => s.getAttribute('transform')), order = SEATS.map((s) => near.indexOf(s)); let at = STILL ? 2 : 0, since = STILL ? 9 : 0, held = false;
  const go = (i) => { at = i; since = STILL ? 9 : 0; el.dataset.at = LEVELS[i]; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); speak(says, LINES[i], held); };
  if (!STILL) go(0);
  const scene = timeline({ el, frame(t, dt) {
    since += dt; if (!held && !STILL && since > (at === 2 ? STAY + 2 : STAY)) go((at + 1) % 3);
    const shake = (n, amp) => (STILL ? 0 : Math.abs(Math.sin(t * 9 + n * 1.7)) * amp);
    // It goes from one to the next, outwards.
    seats.forEach((s, i) => { const mine = order[i] >= 0, on = at === 2 ? since > (mine ? 0 : 0.1 + SEATS[i].far / 1500) : at === 1 && mine && since > 0.25 + order[i] * WAIT; if (s.classList.contains('is-on') !== on) s.classList.toggle('is-on', on); s.setAttribute('transform', on ? `${home[i]} translate(0 ${(-shake(i, 9)).toFixed(1)}) rotate(${STILL ? 0 : (Math.sin(t * 4 + i * 2) * 5).toFixed(1)})` : home[i]); });
    me.setAttribute('transform', `translate(0 ${(322 - shake(0, at ? 7 : 4)).toFixed(1)}) scale(1.42) rotate(${STILL ? 0 : (Math.sin(t * 3) * 3).toFixed(1)})`);
    words.forEach((w, i) => { const far = Math.abs(i - 6.5), on = at === 2 ? since > 0.3 + far * 0.11 : at === 1 ? far < 1 && since > 0.6 : false; w.style.opacity = on ? (STILL ? 1 : 0.55 + 0.45 * Math.abs(Math.sin(t * 5 + i * 1.3))) : 0; });
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });
}
