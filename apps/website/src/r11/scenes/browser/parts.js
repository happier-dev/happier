// What the Browser scenes share: Happier's own browser (its tab, address bar, Attach page and the capsule that says who is driving, drawn
// from the app) and the page that is open in it, the site of a small bakery that lays itself out by its own width.
import { mark } from '../markup.js';

const line = (d, size = 16, w = 1.7) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const ICON = {
  back: line('<path d="m14.5 5.5-6.5 6.5 6.5 6.5"/>'), next: line('<path d="m9.5 5.5 6.5 6.5-6.5 6.5"/>'), reload: line('<path d="M19.5 5v4.5H15M4.5 19v-4.5H9M19 9.5A7.5 7.5 0 0 0 5.3 9M5 14.5A7.5 7.5 0 0 0 18.7 15"/>'),
  lock: line('<rect x="5.5" y="10.5" width="13" height="9.5" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>', 13), globe: line('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.5 3.6 5.3 3.6 8.5s-1.2 6-3.6 8.5c-2.4-2.5-3.6-5.3-3.6-8.5S9.6 6 12 3.5z"/>', 14),
  point: line('<path d="M5.5 4.5 18.5 10l-5.5 2.2L10.7 18z"/>', 15), clip: line('<path d="M19 11.5 12 18.5a4.2 4.2 0 0 1-6-6l7-7a2.8 2.8 0 0 1 4 4l-7 7a1.4 1.4 0 0 1-2-2l6.2-6.2"/>', 14),
  phone: line('<rect x="7" y="3.5" width="10" height="17" rx="2.2"/><path d="M11 17.5h2"/>', 15), more: line('<path d="M5.5 12h.01M12 12h.01M18.5 12h.01"/>', 16, 2.6), grid: line('<rect x="4.5" y="4.5" width="6" height="6" rx="1.2"/><rect x="13.5" y="4.5" width="6" height="6" rx="1.2"/><rect x="4.5" y="13.5" width="6" height="6" rx="1.2"/><rect x="13.5" y="13.5" width="6" height="6" rx="1.2"/>', 15),
  wide: line('<path d="M13.5 4.5h6v6M10.5 19.5h-6v-6M19.5 4.5l-6.5 6.5M4.5 19.5l6.5-6.5"/>', 14), close: line('<path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/>', 14), hand: line('<path d="M7 12V6.5a1.5 1.5 0 0 1 3 0V11 4.5a1.5 1.5 0 0 1 3 0V11 5.5a1.5 1.5 0 0 1 3 0V12 8.5a1.5 1.5 0 0 1 3 0V14a6.5 6.5 0 0 1-12 3.5L4.7 14a1.5 1.5 0 0 1 2.3-2z"/>', 15),
  key: line('<circle cx="8" cy="15" r="4"/><path d="m11 12 8.5-8.5M16 7l3 3"/>', 16), check: line('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 15, 2.2),
};

/** The browser as it stands beside a conversation. `tools` are the buttons after the address, `foot` floats over the page. */
export const browser = ({ tab, host, path = '', body, tools = `<span class="bz__i">${ICON.point}</span><span class="bz__at">${ICON.clip}<b>Attach page</b></span>`, foot = '', cls = '' }) => `<div class="bz ${cls}">
  <div class="bz__tabs" aria-hidden="true"><span class="bz__tab">${ICON.globe}<b>${tab}</b>${ICON.close}</span><span class="bz__r">${ICON.grid}${ICON.wide}${ICON.close}</span></div>
  <div class="bz__bar" aria-hidden="true"><span class="bz__i">${ICON.back}</span><span class="bz__i is-off">${ICON.next}</span><span class="bz__i">${ICON.reload}</span><span class="bz__url">${ICON.lock}<span><b>${host}</b>${path}</span></span>${tools}<span class="bz__i">${ICON.more}</span></div>
  <div class="bz__page">${body}${foot}</div></div>`;

/** Who is driving: the app's capsule at the foot of the page. `action` is a real button where a scene lets you press it. */
export const capsule = (title, sub, action) => `<div class="cz"><i class="cz__m">${mark('claude')}</i><span class="cz__t"><b>${title}</b><small>${sub}</small></span>${action}</div>`;
/** The agent's own pointer, with its mark at the tip. */
export const agentPointer = `<span class="az" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24"><path d="M4 3.5 20 10l-7 2.6L10.4 20z" fill="#e07a55" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/></svg><i>${mark('claude')}</i></span>`;
/** Yours: the plain black arrow of a computer. */
export const yourPointer = '<span class="yz" aria-hidden="true"><svg width="20" height="26" viewBox="0 0 20 26"><path d="M2 2v18.5l4.8-4.3 3 7 3.3-1.4-3-6.8H17z" fill="#111" stroke="#fff" stroke-width="1.7" stroke-linejoin="round"/></svg></span>';

export const LOAF = '<svg viewBox="0 0 200 124" aria-hidden="true"><ellipse cx="100" cy="112" rx="86" ry="8" fill="#5b2f12" opacity=".16"/><path d="M12 76c0-36 40-60 88-60s88 24 88 60c0 21-14 31-32 31H44C26 107 12 97 12 76z" fill="#b9632a"/><path d="M12 76c0-36 40-60 88-60s88 24 88 60c0 4 0 7-1 10-8-27-44-45-87-45S21 59 13 86c-1-3-1-6-1-10z" fill="#d98c45"/><g fill="none" stroke="#f8e2bd" stroke-width="7" stroke-linecap="round"><path d="M50 43c9 7 14 18 15 30"/><path d="M83 33c9 9 14 21 15 34"/><path d="M118 33c9 9 13 20 14 33"/><path d="M149 43c7 8 11 17 12 28"/></g></svg>';
export const CROISSANT = '<svg viewBox="0 0 120 84" aria-hidden="true"><path d="M7 62C3 38 24 10 60 10s57 28 53 52c-1.5 9-11 11-16 4-7-10-19-17-37-17s-30 7-37 17c-5 7-14.5 5-16-4z" fill="#c8742f"/><path d="M8 52C12 30 32 12 60 12s48 18 52 40c-8-16-28-27-52-27S16 36 8 52z" fill="#e3a052"/><path d="M27 23c2 11 1 20-5 30M45 14c4 11 4 22 1 35M75 14c-4 11-4 22-1 35M93 23c-2 11-1 20 5 30" fill="none" stroke="#9c5420" stroke-width="3.6" stroke-linecap="round"/><path d="M34 26c8-5 16-7 26-7M83 24c5 2 9 5 13 9" fill="none" stroke="#f6cd8e" stroke-width="3.6" stroke-linecap="round"/></svg>';
export const BUN = '<svg viewBox="0 0 120 84" aria-hidden="true"><ellipse cx="60" cy="50" rx="47" ry="30" fill="#c0702f"/><ellipse cx="60" cy="42" rx="47" ry="29" fill="#dd9850"/><path d="M60 42c-4-6 7-10 13-5 8 7-2 18-16 16-17-2-22-17-9-25 15-9 40-3 42 13" fill="none" stroke="#93501f" stroke-width="5" stroke-linecap="round"/><path d="M27 33c6-9 18-13 28-13" fill="none" stroke="#fff4e2" stroke-width="6" stroke-linecap="round"/></svg>';

/** The bakery's page. `press` makes its parts real buttons (the opening); elsewhere it is a picture. */
export function shop({ press = false, extra = '' } = {}) {
  const el = (id, cls, inner, label) => (press ? `<button type="button" class="${cls}" data-el="${id}" aria-label="${label}">${inner}</button>` : `<span class="${cls}">${inner}</span>`);
  const item = (art, name, price) => `<span class="sh__p">${art}</span><span class="sh__n">${name}</span><span class="sh__c">${price}</span>`;
  return `<div class="sh"${press ? '' : ' aria-hidden="true"'}><div class="sh__in">${press ? '<button type="button" class="sh__bg" data-el="ground" aria-label="The page’s background"></button>' : ''}
    <p class="sh__nav"><b>Rye &amp; Co.</b><span>Bread</span><span>Cakes</span><span>Visit</span><i>Basket · 2</i></p>
    <div class="sh__hero">${el('head', 'sh__h', '<span>Fresh at seven.</span>', 'The headline')}<p class="sh__s">Rye, croissants and buns, baked while you sleep.</p>${el('order', 'sh__b', 'Order for tomorrow', 'The order button')}${el('bread', 'sh__a', LOAF, 'The picture of the loaf')}</div>
    <div class="sh__row">${el('card', 'sh__card', item(CROISSANT, 'Croissant', '€2.40'), 'The croissant')}<span class="sh__card">${item(LOAF, 'Rye loaf', '€5.40')}</span><span class="sh__card">${item(BUN, 'Cinnamon bun', '€3.20')}</span></div>${extra}
  </div></div>`;
}
