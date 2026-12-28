// The people and agents of the Teams page. Every scene draws them from here, so Maya is the same Maya at the table, in the queue
// and in the photo. A figure is 120 wide: 240 tall standing, or its upper 132 when something stands in front of it.
import { TREE_MARKS_URL } from '../../engines/tree-mark.js';

const SKIN = ['#f3cfb3', '#e0a87e', '#b97a50', '#8a5636', '#f0c19c', '#cf946a'];
const HAIR = ['#3b2a20', '#1d1a1c', '#7a4a26', '#c98b3f', '#a63f2a', '#8d8a88', '#59382a'];
/** Each hair is [what is behind the head, what is on it]; `C` is its colour. */
const CUTS = {
  long: ['<path d="M33 52c-3-40 57-40 54 0l5 42c-14 9-50 9-64 0z" fill="C"/>', '<path d="M37 49c-1-31 47-31 46 0-9-3-19-9-24-18-4 9-12 15-22 18z" fill="C"/>'],
  bob: ['<path d="M34 50c-3-38 55-38 52 0l2 24c-8 5-48 5-56 0z" fill="C"/>', '<path d="M37 47c2-27 44-27 46 0-15-1-28-6-33-13-3 6-7 10-13 13z" fill="C"/>'],
  bun: ['<circle cx="60" cy="16" r="12" fill="C"/>', '<path d="M37 48c-3-32 49-32 46 0-5-12-15-16-23-16s-18 4-23 16z" fill="C"/>'],
  short: ['', '<path d="M36 47c-5-34 49-38 49-4 0 3-1 5-2 7-2-9-7-14-12-15-10 4-22 3-29-1-3 3-5 7-6 13z" fill="C"/>'],
  curls: ['<g fill="C"><circle cx="38" cy="40" r="12"/><circle cx="82" cy="40" r="12"/><circle cx="46" cy="26" r="13"/><circle cx="62" cy="21" r="14"/><circle cx="77" cy="28" r="12"/></g>', '<path d="M39 43c3-15 39-16 42 0-13-6-29-6-42 0z" fill="C"/>'],
  beanie: ['', '<path d="M35 43c-3-34 53-34 50 0z" fill="#d8574b"/><rect x="32" y="37" width="56" height="11" rx="5.5" fill="#b8423a"/>'],
  bald: ['', '<path d="M37 56c1 26 45 26 46 0 2 34-14 32-23 32S35 90 37 56z" fill="C"/>'],
  swoop: ['', '<path d="M36 46c-3-20 12-28 26-28 15 0 26 12 22 29-3-8-8-12-14-12-14 1-26 1-34 11z" fill="C"/>'],
};
const EXTRA = {
  glasses: '<g fill="none" stroke="#1f1c1a" stroke-width="2.2"><circle cx="51" cy="52" r="7"/><circle cx="69" cy="52" r="7"/><path d="M58 52h4"/></g>',
  beard: '<path d="M39 56c2 23 40 23 42 0 0 26-10 30-21 30S39 82 39 56zm12 8c5-4 13-4 18 0-4 5-14 5-18 0z" fill="C"/>',
  phones: '<path d="M35 52c-4-42 54-42 50 0" fill="none" stroke="#1f1c1a" stroke-width="5"/><rect x="29" y="44" width="11" height="20" rx="5.5" fill="#1f1c1a"/><rect x="80" y="44" width="11" height="20" rx="5.5" fill="#1f1c1a"/>',
};
export const PEOPLE = {
  maya: { name: 'Maya', hair: 'long', tint: 0, skin: 1, cloth: '#e8a13a' }, jules: { name: 'Jules', hair: 'curls', tint: 1, skin: 2, cloth: '#3f9b74' }, ben: { name: 'Ben', hair: 'bald', tint: 1, skin: 3, cloth: '#4a7fd6', extra: 'glasses' },
  sam: { name: 'Sam', hair: 'beanie', tint: 2, skin: 0, cloth: '#e07a6a' }, priya: { name: 'Priya', hair: 'bun', tint: 1, skin: 5, cloth: '#8d6bd1' }, ana: { name: 'Ana', hair: 'bob', tint: 4, skin: 4, cloth: '#2f9aa8' },
  jonas: { name: 'Jonas', hair: 'swoop', tint: 3, skin: 0, cloth: '#5b6b7d', extra: 'beard' }, alex: { name: 'Alex', hair: 'short', tint: 0, skin: 4, cloth: '#c05f8a' },
};
const CUT_LIST = Object.keys(CUTS).filter((k) => k !== 'beanie'), CLOTH = ['#c9764f', '#5d8f5a', '#4f7fae', '#b58a35', '#9a5f86', '#3e8d8d', '#7a6fb5', '#8b8175'];
/** Somebody without a name, the same for the same number. */
export const somebody = (n) => ({ hair: CUT_LIST[(n * 5) % CUT_LIST.length], tint: (n * 3) % HAIR.length, skin: (n * 7 + 2) % SKIN.length, cloth: CLOTH[(n * 3 + 1) % CLOTH.length], extra: n % 5 === 2 ? 'glasses' : n % 7 === 3 ? 'phones' : '' });

/** `arm` is what the right arm does: 'down', 'hold' (forward, for a cone) or 'up'. */
const ARMS = { down: 'M90 106c7 16 8 30 5 46', hold: 'M90 108c6 14 14 20 24 6', up: 'M90 106c14-6 18-26 16-46' };
export function person(who, { full = false, arm = 'down', hold = '' } = {}) {
  const p = typeof who === 'string' ? PEOPLE[who] : who, skin = SKIN[p.skin], tint = HAIR[p.tint], [back, top] = CUTS[p.hair].map((s) => s.replaceAll('C"', `${tint}"`)), extra = (EXTRA[p.extra] || '').replaceAll('C"', `${tint}"`);
  const hand = { down: [95, 154], hold: [114, 112], up: [106, 58] }[arm];
  return `<svg class="pp" viewBox="0 0 120 ${full ? 240 : 132}" aria-hidden="true">${full ? '<path d="M50 150v76M71 150v76" stroke="#2c3242" stroke-width="18" stroke-linecap="round"/><path d="M41 236c0-9 18-9 18 0zM62 236c0-9 19-9 19 0z" fill="#17161a"/>' : ''}
    ${back}<rect x="52" y="68" width="16" height="22" rx="8" fill="${skin}"/><rect x="52" y="70" width="16" height="10" fill="#000" opacity=".12"/>
    ${full ? `<path d="M31 106c-7 16-8 30-5 46" fill="none" stroke="${p.cloth}" stroke-width="15" stroke-linecap="round"/><circle cx="26" cy="154" r="7.5" fill="${skin}"/>` : ''}
    <path d="M26 ${full ? 150 : 134}v-36c0-14 14-19 26-19 3 6 13 6 16 0 12 0 26 5 26 19v36${full ? 'c0 14-68 14-68 0' : ''}z" fill="${p.cloth}"/>
    ${full ? `${hold}<path d="${ARMS[arm]}" fill="none" stroke="${p.cloth}" stroke-width="15" stroke-linecap="round"/><circle cx="${hand[0]}" cy="${hand[1]}" r="7.5" fill="${skin}"/>` : ''}
    <circle cx="37" cy="54" r="5" fill="${skin}"/><circle cx="83" cy="54" r="5" fill="${skin}"/><path d="M38 48c0-34 44-34 44 0v8c0 30-44 30-44 0z" fill="${skin}"/>
    ${p.extra === 'beard' ? extra : ''}${top}<g class="pp__e"><circle cx="51.5" cy="53" r="2.7" fill="#221d1b"/><circle cx="68.5" cy="53" r="2.7" fill="#221d1b"/></g><path d="M54 66c3 3.6 9 3.6 12 0" fill="none" stroke="#221d1b" stroke-width="2" stroke-linecap="round"/>${p.extra === 'beard' ? '' : extra}</svg>`;
}

export const INK = { claude: '#e58a63', codex: '#f2efe9', antigravity: '#7c9cff', opencode: '#f2efe9', docker: '#5aa9f5', hetzner: '#f0604a', vercel: '#f2efe9' };
/** An agent's logo inside a drawing. */
export const sign = (id, x, y, size, ink = INK[id]) => `<svg x="${x}" y="${y}" width="${size}" height="${size}" fill="${ink}" color="${ink}"><use href="${TREE_MARKS_URL}#${id}"/></svg>`;
/** An agent at the same table: its logo is its face. */
export const agent = (id, { full = false } = {}) => `<svg class="pp pp--a" viewBox="0 0 120 ${full ? 240 : 132}" aria-hidden="true"><path d="M60 24V12" stroke="#6b655d" stroke-width="3"/><circle cx="60" cy="10" r="4.5" fill="${INK[id]}"/>
    <path d="M32 134v-28c0-12 10-17 18-17h20c8 0 18 5 18 17v28z" fill="#3b3833"/><rect x="52" y="78" width="16" height="12" fill="#2a2825"/><rect x="29" y="24" width="62" height="56" rx="18" fill="#3b3833"/><rect x="34" y="29" width="52" height="46" rx="14" fill="#1b1a18"/>${sign(id, 45, 37, 30)}</svg>`;
/** A round portrait for a row in a list. */
export const face = (id) => `<i class="pf" style="--c:${PEOPLE[id].cloth}">${person(id)}</i>`;
