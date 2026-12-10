export const ALPHA_MODE = true;
// The quiet line under every 0.3 call to action (home, feature, use-case, /why and /plans pages) for visitors who came for the released
// app: it sends them to the 0.2 site. One owner, so the pages cannot drift apart.
export const ZERO_TWO = { href: 'https://happier.dev', ask: 'Looking for 0.2?', go: 'Go to happier.dev' };

const CTA_ARROW = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
// The home's call to action while the alpha is not out (home.js ctaHTML): Join 0.3 Alpha and the quiet 0.2 line. The page's HTML
// (pages/html/home.ts) renders it into each `[data-dl]` slot, so the first paint already holds it and nothing moves when home.js
// paints the slot again.
export const alphaCtaHTML = (place) =>
  `<div class="dla"><div class="dla__row"><div class="dlb dlb--lead"><button type="button" class="dlb__go" data-open-waitlist="home-${place}"><span>Join 0.3 Alpha</span></button></div></div><a class="dla__web" href="${ZERO_TWO.href}" target="_blank" rel="noopener">${ZERO_TWO.ask} ${ZERO_TWO.go} ${CTA_ARROW}</a></div>`;

export function wireR11Chrome() {}
export function mountAlphaChrome() {}
export function mountAlphaBar() {}
export function armAlphaControls() {}
