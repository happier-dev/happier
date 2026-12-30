// Rye & Co., the bakery site every Deployments scene ships. It is the app in the page's real screenshots too.
export const LOCK = '<svg class="lock" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.2" y="7" width="9.6" height="6.6" rx="1.8" fill="currentColor"/><path d="M5.4 7V5.2a2.6 2.6 0 015.2 0V7" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
export const LOAF = '<svg class="loaf" viewBox="0 0 200 120" aria-hidden="true"><ellipse cx="100" cy="106" rx="84" ry="7" fill="#000" opacity=".13"/><path d="M14 74c0-34 40-56 86-56s86 22 86 56c0 20-14 28-30 28H44c-16 0-30-8-30-28z" fill="#c9772f"/><path d="M14 74c0-34 40-56 86-56s86 22 86 56c0 5-1 9-3 13-9-25-43-41-83-41S26 62 17 87c-2-4-3-8-3-13z" fill="#e09a4e"/><g fill="none" stroke="#f7ddb4" stroke-width="7" stroke-linecap="round"><path d="M58 40c8 7 13 17 14 28"/><path d="M93 33c8 8 13 19 14 31"/><path d="M129 36c7 8 11 17 12 28"/></g></svg>';

/** The bakery's page. A class shows what a version changed: is-dark, is-big (the button), is-price (the prices). A picture, so it adds no headings to the page around it. */
export const page = (changes = '', headline = 'Fresh at seven.') => `<div class="mp ${changes}" aria-hidden="true"><p class="mp__n"><b>Rye &amp; Co.</b><span>Basket</span></p><p class="mp__h"><span>${headline}</span></p>${LOAF}<p class="mp__f"><span class="mp__p">€5.40</span><span class="mp__b">Order for tomorrow</span></p></div>`;
/** A browser window with an address. */
export const browser = (address, body) => `<div class="bw"><p class="bw__a">${LOCK}<span>${address}</span></p>${body}</div>`;
