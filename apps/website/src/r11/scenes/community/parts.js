// What the scenes of /community share. The page is about people, so a room full of them has to be light: a guest is one <use> of eight heads,
// in his own colours, and only whoever does something has hands that move (shared-access/parts.js, `actor` and `rig`). The stage, the keys and the
// line under it are the Store's (store/parts.js), its styles are in shared/stage.css.
import { figure } from '../../home/scenes/crew/parts.js';

export { actor, on, rig } from '../shared-access/parts.js';
export { keys, move, quote, range, say, stage, tell, words } from '../store/parts.js';
export { arm } from '../../home/scenes/crew/parts.js';

/** A phone shows the middle of a stage: whoever matters stands closer there (`near`), and what is said stays on the screen, its tip where it was. */
export const near = (wide, small) => (typeof innerWidth === 'number' && innerWidth < 820 ? small : wide);
export function inside(el) {
  const said = [...el.querySelectorAll('.sg-q')].map((q) => [q, parseFloat(q.style.left)]);
  const fit = () => { const css = getComputedStyle(el), k = parseFloat(css.getPropertyValue('--k')) || 1, cam = parseFloat(css.getPropertyValue('--cam')) || 0; said.forEach(([q, x]) => { const room = Math.max(0, el.clientWidth / 2 / k - q.offsetWidth / 2 - 14), to = Math.min(room - cam, Math.max(-room - cam, x)), tip = q.offsetWidth / 2 - 26; q.style.left = `${to}px`; q.style.setProperty('--tip', `${Math.min(tip, Math.max(-tip, x - to))}px`); }); };
  fit(); addEventListener('resize', fit);
}

const CUTS = ['long', 'bob', 'bun', 'short', 'curls', 'swoop', 'beanie', 'bald'], SKIN = ['#f3cfb3', '#e0a87e', '#b97a50', '#8a5636', '#f0c19c', '#cf946a'], HAIR = ['#3b2a20', '#1d1a1c', '#7a4a26', '#c98b3f', '#a63f2a', '#8d8a88'];
export const CLOTH = ['#e8a13a', '#3f9b74', '#4a7fd6', '#e07a6a', '#8d6bd1', '#2f9aa8', '#c05f8a', '#d8d2c4'];
const paint = (art) => art.replaceAll('#3b2a20', 'var(--k)').replaceAll('#f3cfb3', 'var(--s)');
const look = (hair) => ({ hair, tint: 0, skin: 0, cloth: 'var(--c)' });

/** The eight heads and their backs. Once a page, in the opening's drawing. */
export const heads = (id = 'cm') => `<defs>${CUTS.map((hair) => `<symbol id="${id}-${hair}" viewBox="-60 -236 120 240" overflow="visible">${paint(figure(look(hair), { legs: false }))}</symbol><symbol id="${id}-${hair}-l" viewBox="-60 -236 120 240" overflow="visible">${paint(figure(look(hair)))}</symbol>`).join('')}</defs>`;
/** The same somebody for the same number. */
export const traits = (n) => ({ hair: CUTS[(n * 5 + (n >> 2)) % 8], skin: SKIN[(n * 7 + 2) % 6], tint: HAIR[(n * 5 + (n >> 3)) % 6], cloth: CLOTH[(n * 3 + (n >> 2)) % 8] });
export const colours = ({ skin, tint, cloth }) => `--s:${skin};--k:${tint};--c:${cloth}`;
/** Somebody in the room, feet on (0, 0), without arms. */
/** `hold`: both hands in front, for whatever is drawn there. */
export const guest = (n, { legs = false, cloth, hold = false, id = 'cm' } = {}) => { const t = traits(n), c = cloth || t.cloth, arms = !legs ? '' : `<path d="${hold ? 'M-28-130q-20 34 14 40M28-130q20 34-14 40' : 'M-28-130q-9 24-7 52M28-130q9 24 7 52'}" fill="none" stroke="${c}" stroke-width="15" stroke-linecap="round"/>${(hold ? [[-12, -90], [12, -90]] : [[-35, -76], [35, -76]]).map(([x, y]) => `<circle cx="${x}" cy="${y}" r="8" fill="${t.skin}"/>`).join('')}`; return `<use href="#${id}-${t.hair}${legs ? '-l' : ''}" x="-60" y="-236" width="120" height="240" style="${colours({ ...t, cloth: c })}"/>${arms}`; };
/** An arm that goes up, to wave with: it turns round the shoulder (CSS). */
export const waver = (n, side = 1) => { const t = traits(n); return `<g class="cm-w" style="${colours(t)}"><path d="M${28 * side} -130q${30 * side} -22 ${26 * side} -66" fill="none" stroke="var(--c)" stroke-width="15" stroke-linecap="round"/><circle cx="${54 * side}" cy="-202" r="8" fill="var(--s)"/></g>`; };
/** Somebody from behind, feet on (0, 0). `hair`, `skin`, `cloth` are colours; `cut` is 'short', 'long', 'bun', 'curls' or 'cap'. */
export function behind({ hair, skin, cloth, cut = 'short' }) {
  const h = { short: '', long: `<path d="M-27-186c-3-40 57-40 54 0l5 48c-14 10-50 10-64 0z" fill="${hair}"/>`, bun: `<circle cy="-220" r="13" fill="${hair}"/>`, curls: `<g fill="${hair}"><circle cx="-20" cy="-198" r="13"/><circle cx="20" cy="-198" r="13"/><circle cx="-10" cy="-212" r="13"/><circle cx="9" cy="-213" r="13"/><circle cx="-23" cy="-180" r="11"/><circle cx="23" cy="-180" r="11"/></g>`, cap: `<path d="M-25-184c-3-38 53-38 50 0z" fill="#d8574b"/><path d="M-26-190h52v9h-52z" fill="#b8423a"/>` }[cut];
  return `<path d="M-10-90V-10M11-90V-10" stroke="#2c3242" stroke-width="18" stroke-linecap="round"/><path d="M-20 0c0-10 20-10 20 0zM1 0c0-10 20-10 20 0z" fill="#17161a"/><rect x="-8" y="-168" width="16" height="24" rx="8" fill="${skin}"/><path d="M-34-86v-52c0-14 14-19 26-19 3 4 13 4 16 0 12 0 26 5 26 19v52c0 14-68 14-68 0z" fill="${cloth}"/><circle cx="-24" cy="-182" r="5" fill="${skin}"/><circle cx="24" cy="-182" r="5" fill="${skin}"/><path d="M-23-190c0-34 46-34 46 0v10c0 28-46 28-46 0z" fill="${skin}"/><path d="M-24-184c-3-42 51-42 48 0v10q-24 14-48 0z" fill="${hair}"/>${h}`;
}
