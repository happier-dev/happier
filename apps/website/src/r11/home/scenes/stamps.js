// Happier in six postage stamps: what a stamp says first is a number, and it goes on something that is sealed. Value and words read as one line,
// "40+ coding agents", with the picture below them. The last one gets its postmark, "post-quantum ready", with a thump. Each leads to its page.
import { logo } from '../../scenes/markup.js';
import { STILL } from '../../scenes/scene.js';
import { BUNDLED_PLUGIN_COUNT } from '../../generated/bundled-plugins';
import { DOWNLOAD_TOTAL, LICENSE_URL } from '../../../data/downloads';

const art = (inner) => `<svg class="stp__a" viewBox="0 0 160 150" aria-hidden="true">${inner}</svg>`;
/** An agent's logo on a round badge, at x, y. */
const badge = (id, x, y, r = 19) => `<g transform="translate(${x} ${y})"><circle r="${r}" fill="#fffaf0"/><svg x="${-r * 0.58}" y="${-r * 0.58}" width="${r * 1.16}" height="${r * 1.16}" color="#1d1712" overflow="visible">${logo(id)}</svg></g>`;
/** A brick with studs, from above and in front. */
const brick = (x, y, studs, fill, top) => `<g transform="translate(${x} ${y})"><path d="M0 0h${studs * 20}v22H0z" fill="${fill}"/>${Array.from({ length: studs }, (_, i) => `<path d="M${i * 20 + 4}-6h12v7h-12z" fill="${top}"/>`).join('')}<path d="M0 0h${studs * 20}v5H0z" fill="${top}"/></g>`;
const parcel = (x, y, k, cloth) => `<g class="stp__fall" transform="translate(${x} ${y}) scale(${k})"><path d="M-30-22c0-36 60-36 60 0-8-7-12-7-20 0-6-7-14-7-20 0-8-7-12-7-20 0z" fill="${cloth}"/><path d="M-30-22L-9 12M30-22L9 12M-10-22L-4 12M10-22L4 12" stroke="#fff6e6" stroke-width="1.600" fill="none"/><path d="M-13 11h26v22h-26z" fill="#d79a54"/><path d="M-3 11h6v22h-6z" fill="#fff1d6"/></g>`;

const AGENTS = art(`${badge('codex', 28, 34)}${badge('cursor', 80, 26)}${badge('copilot', 132, 34)}${badge('opencode', 26, 82)}${badge('antigravity', 134, 82)}${badge('kimi', 44, 126, 17)}${badge('qwen', 116, 126, 17)}<g class="stp__big">${badge('claude', 80, 80, 29)}</g>`);
const PLUGINS = art(`<path d="M-2 142h164v10H-2z" fill="#174f41"/>${brick(20, 122, 6, '#d9534f', '#ef7a70')}${brick(40, 94, 5, '#f0b73e', '#ffd36b')}${brick(20, 66, 4, '#4f86d9', '#7aa8ef')}<g class="stp__drop">${brick(80, 24, 3, '#fff3dd', '#ffffff')}</g>`);
const ANYWHERE = art(`<circle cx="124" cy="34" r="20" fill="#ffe08a"/><path d="M-2 120q20.500-9 41 0t41 0 41 0 41 0c0 40-164 40-164 0z" fill="#1f8fa6"/><path d="M18 122c14-34 110-34 126 0z" fill="#f7d9a0"/><path d="M52 98c-3-26-1-42 6-60" fill="none" stroke="#8a5a34" stroke-width="8" stroke-linecap="round"/><path d="M58 38c-22-12-38-4-44 12 14-8 28-8 44-12zM58 38c4-20 22-24 38-14-12 2-26 6-38 14zM58 38c20-4 32 8 34 24-10-10-20-18-34-24zM58 38c-16 4-24 16-22 32 6-12 12-22 22-32z" fill="#2f8f5b"/><g class="stp__lap"><path d="M82 76h44v28H82z" fill="#221f1c"/><path d="M85 79h38v22H85z" fill="#ffb36b"/><path d="M76 104h56l4 6H72z" fill="#e9e3da"/></g><rect x="66" y="88" width="13" height="23" rx="3" fill="#221f1c"/><rect x="68" y="91" width="9" height="16" fill="#8fe0c4"/>`);
const DOWNLOADS = art(`<path d="M-4 150c30-34 138-34 168 0z" fill="#8fc7a0"/><path d="M118 126h22v14h-22z" fill="#fff3dd"/><path d="M114 127l15-12 15 12z" fill="#d9534f"/><g>${parcel(46, 62, 1.2, '#ffb347')}${parcel(116, 44, 0.86, '#ff7f7f')}${parcel(96, 96, 0.6, '#fff0b8')}</g>`);
const OPEN = art(`<path d="M-2 136q82-14 164 0v16H-2z" fill="#d9688a"/><path d="M24 84h112v52a8 8 0 0 1-8 8H32a8 8 0 0 1-8-8z" fill="#8f5733"/><path d="M24 84h112v12H24z" fill="#b57a48"/><path d="M70 90h20v22H70z" fill="#ffd34d"/><circle cx="80" cy="100" r="4" fill="#8f5733"/><path d="M28 78l-8-32c30-20 90-20 120 0l-8 32z" fill="#6b3f24"/><path d="M36 76l-5-24c24-14 74-14 98 0l-5 24z" fill="#3f2415"/><g class="stp__up"><path d="M58 14c-12 0-10 8-10 16 0 6-2 9-8 9 6 0 8 3 8 9 0 8-2 16 10 16M102 14c12 0 10 8 10 16 0 6 2 9 8 9-6 0-8 3-8 9 0 8 2 16-10 16" fill="none" stroke="#fff3dd" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><path d="M80 54c-22-14-14-28-5-27 3 0 5 3 5 5 0-2 2-5 5-5 9-1 17 13-5 27z" fill="#fff3dd"/></g>`);
const SEALED = art(`<g transform="translate(0 -20)"><g class="stp__env"><path d="M12 44h136v92H12z" fill="#fffaf0"/><path d="M12 136l54-50M148 136L94 86" stroke="#d9cdb8" stroke-width="3" fill="none"/><path d="M12 44h136L86 98q-6 5-12 0z" fill="#f1e6d2" stroke="#d9cdb8" stroke-width="3" stroke-linejoin="round"/><path d="M80 74c5 4 11-1 15 4s0 9 3 14-3 9-7 12-9 6-13 3-10 1-13-4 0-9-2-14 3-9 7-11 6-6 10-4z" fill="#c8343f"/><path d="M74 90v-4a6 6 0 0 1 12 0v4" fill="none" stroke="#ffd9d2" stroke-width="3"/><path d="M71 90h18v11H71z" fill="#ffd9d2"/></g></g>`);
const POSTMARK = `<svg class="stp__m" viewBox="0 0 130 130" aria-hidden="true"><defs><path id="stp-ring" d="M65 65m-46 0a46 46 0 1 1 92 0a46 46 0 1 1-92 0"/></defs><g fill="none" stroke="currentColor" stroke-width="3.500"><circle cx="65" cy="65" r="61"/><circle cx="65" cy="65" r="38" stroke-width="2.500"/></g><text fill="currentColor"><textPath href="#stp-ring" textLength="284">POST-QUANTUM&#160;&#160;READY&#160;·&#160;POST-QUANTUM&#160;&#160;READY&#160;·&#160;</textPath></text><path d="M47 66l12 13 25-29" fill="none" stroke="currentColor" stroke-width="7.500" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/** [what it is worth, what of, its picture, its page, its colour's name]. Value and words are read together, so they have to make one phrase. */
const STAMPS = [
  ['40+', 'coding agents, in one app', AGENTS, '/agents', 'agents'],
  [BUNDLED_PLUGIN_COUNT, 'plugins built in', PLUGINS, '/features/plugins', 'plugins'],
  ['Anywhere', 'phone, browser and desktop', ANYWHERE, '/download', 'anywhere'],
  [`<span data-downloads>${DOWNLOAD_TOTAL.toLocaleString('en')}</span>`, 'downloads', DOWNLOADS, 'https://github.com/happier-dev/happier/releases', 'downloads'],
  ['Open source', 'client apps, MIT&nbsp;license', OPEN, LICENSE_URL, 'open'],
  ['End-to-end', 'encrypted Accounts<i>, post-quantum ready</i>', SEALED, '/security#post-quantum', 'sealed'],
];

export const html = () => `<h2 class="stp__h">Happier in six stamps</h2><ul class="stp">${STAMPS.map(([value, label, picture, href, name]) => `<li class="stp__i stp__i--${name}"><a href="${href}"${/^http/.test(href) ? ' target="_blank" rel="noopener"' : ''}><span class="stp__p"><b>${value}</b> <span>${label}</span>${picture}</span>${name === 'sealed' ? POSTMARK : ''}</a></li>`).join('')}</ul>`;

/** They are stuck on one after the other when they come into view, and the postmark comes down last. */
export function mount(el) {
  if (STILL) return;
  const list = el.querySelector('.stp'); list.dataset.at = 'waiting';
  new IntersectionObserver(([entry], seen) => { if (entry.isIntersecting) { list.dataset.at = 'stuck'; seen.disconnect(); } }, { threshold: 0.3 }).observe(list);
}
