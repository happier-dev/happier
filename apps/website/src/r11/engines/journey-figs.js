// The sheet that shows Happier with some built-in plugins switched off and your own tools kept: the your-stack story's Trim
// step (useCaseDemos/stories.js). Strings only; styles: public/r11/styles/components/journey-figs.css.
const svg = (d, s = 14) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const G = {
  pen: '<path d="M12 19l7-7 3 3-7 7z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18z"/><path d="M2 2l7.6 7.6"/><circle cx="11" cy="11" r="2"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  diff: '<path d="M6 3v12"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  inbox: '<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5 5h14l2 8v6H3v-6z"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.8 7.6-4.6M8.2 13.2l7.6 4.6"/>',
};

const PLUGINS = [
  {
    id: 'design',
    name: 'Design',
    say: 'Canvas, variants and templates',
    glyph: 'pen',
  },
  { id: 'seo', name: 'SEO', say: 'Crawls and Search Console', glyph: 'search' },
  {
    id: 'social',
    name: 'Social',
    say: 'Drafts and publishing',
    glyph: 'share',
  },
];
const RAIL = [
  { id: 'sessions', name: 'Sessions', glyph: 'chat' },
  { id: 'reviews', name: 'Reviews', glyph: 'diff' },
  { id: 'triage', name: 'Triage', glyph: 'inbox', meta: 'Sentry · PostHog' },
  ...PLUGINS.map((p) => ({
    id: p.id,
    name: p.name,
    glyph: p.glyph,
    plugin: true,
  })),
];
/** `off`: plugin ids that start switched off (a still figure of the result, as the your-stack story's Trim step shows). */
function modHTML({ off = [] } = {}) {
  return `<div class="jf jf--mod" data-jf="mod"${off.length ? ' data-some-off' : ''} role="group" aria-label="Built-in plugins switched on and off, and the workspace they appear in">
    <div class="jf-mod">
      <div class="jf-mod__set">
        <p class="jf-mod__t">Built-in plugins</p>
        <ul class="jf-mod__list">${PLUGINS.map((p) => `<li><span><b>${p.name}</b><i>${p.say}</i></span><button type="button" class="jf-sw" role="switch" aria-checked="${!off.includes(p.id)}" data-jf-switch="${p.id}" aria-label="${p.name}"><i></i></button></li>`).join('')}</ul>
        <p class="jf-mod__t">Your tools</p>
        <ul class="jf-mod__tools"><li><b>Sentry</b><i>Connected</i></li><li><b>PostHog</b><i>Connected</i></li><li><b>Linear</b><i>Through MCP</i></li></ul>
      </div>
      <div class="jf-mod__ws">
        <p class="jf-mod__t">Your workspace</p>
        <ul class="jf-mod__rail">${RAIL.map((r) => `<li data-rail="${r.id}"${r.plugin ? ' data-plugin' : ''}${off.includes(r.id) ? ' data-off' : ''}>${svg(G[r.glyph], 15)}<b>${r.name}</b>${r.meta ? `<i>${r.meta}</i>` : ''}</li>`).join('')}</ul>
        <p class="jf-mod__kept" aria-live="polite"><span>Saved data kept · turn back on anytime.</span></p>
      </div>
    </div>
  </div>`;
}

/** It sits in its own size container, so it recomposes by the width it is given, not by the viewport. */
export const modularFigHTML = (opts) => `<div class="jfw">${modHTML(opts)}</div>`;
