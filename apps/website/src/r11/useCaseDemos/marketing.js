// Round 19 · the Marketing use case (/use-cases/marketing): one launch for Northwind, a coffee roaster, from three landing
// page directions to the next change. Copy: R19 copy deck § 2. Every figure is an HTML recreation drawn with the classes of
// the feature page it belongs to (styles/features/design.css, growth.css, insights.css, linked by the use case record), so
// the Studio frames, the crawl diff, the approval card and the Insights cards look exactly like /features/design, growth and
// insights. Northwind and northwind-web are the same fictional project those pages show. Product truth: the Happier Design,
// Growth Pack and Native Analytics plans (2026-12-01-happier-design, 2026-12-02-growth-pack, 2026-12-02-native-analytics).
// Social accounts are the ones the Growth plan and plugin have: Bluesky, X and LinkedIn.
import { head, mark, say, state, tools, you } from '../engines/aui.js';

const SVG = (d, s = 14, w = 1.9) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const FILL = (d, s = 14) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${d}</svg>`;
export const I = {
  hashf: SVG('<path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16"/>', 13),
  layers: SVG(
    '<path d="m12 3 9 4.5-9 4.5-9-4.5z"/><path d="m3 12 9 4.5 9-4.5"/>',
    14,
  ),
  share: SVG(
    '<circle cx="18" cy="5.5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="18.5" r="2.5"/><path d="m8.2 10.8 7.6-4M8.2 13.2l7.6 4"/>',
    14,
  ),
  hammer: SVG('<path d="m14 6 4 4M4 20l9-9M12 5l3-2 6 6-2 3z"/>', 14),
  rocket: SVG(
    '<path d="M12 15l-3-3c1.5-4.5 4.5-8 10-8.5-.5 5.5-4 8.5-7 11.5zM9 12l-3.5.5L4 15l4 .5M12 15l-.5 3.5L9 20l-.5-4"/>',
    15,
  ),
  chevR: SVG('<path d="m9.5 6 6 6-6 6"/>', 13, 2),
  arrowR: SVG('<path d="M5 12h13M13 6.5l5.5 5.5-5.5 5.5"/>', 13, 2),
  arrowD: SVG('<path d="M12 5v13M6.5 13l5.5 5.5 5.5-5.5"/>', 13, 2),
  check: SVG('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 13, 2.4),
  branch: SVG(
    '<circle cx="6" cy="5.5" r="2"/><circle cx="6" cy="18.5" r="2"/><circle cx="18" cy="7.5" r="2"/><path d="M6 7.5v9M18 9.5c0 4-4 4.5-10.5 7"/>',
    14,
  ),
  globe: SVG(
    '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>',
    13,
  ),
  link: SVG(
    '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    13,
  ),
  lock: SVG(
    '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
    14,
  ),
  cal: SVG(
    '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
    13,
  ),
  laptop: SVG(
    '<rect x="4" y="5" width="16" height="11" rx="1.6"/><path d="M2.5 19h19"/>',
    14,
  ),
  phone: SVG(
    '<rect x="7" y="3" width="10" height="18" rx="2.2"/><path d="M11 18h2"/>',
    14,
  ),
  server: SVG(
    '<rect x="4" y="4" width="16" height="7" rx="1.6"/><rect x="4" y="13" width="16" height="7" rx="1.6"/><path d="M8 7.5h.01M8 16.5h.01"/>',
    14,
  ),
  up: SVG('<path d="M12 19V5M6 11l6-6 6 6"/>', 11, 2.2),
  comp: SVG(
    '<path d="M12 3.5 15.5 7 12 10.5 8.5 7zM12 13.5l3.5 3.5-3.5 3.5L8.5 17zM7 8.5l3.5 3.5L7 15.5 3.5 12zM17 8.5l3.5 3.5-3.5 3.5-3.5-3.5z"/>',
    13,
  ),
  search: SVG('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>', 14),
  chart: SVG('<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>', 14),
  chat: SVG(
    '<path d="M4 5.5h16a1 1 0 0 1 1 1V16a1 1 0 0 1-1 1h-9l-5 3.5V17H4a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1z"/>',
    14,
  ),
  x: FILL(
    '<path d="M18.9 1.2h3.7l-8 9.2L24 22.8h-7.4l-5.8-7.6-6.6 7.6H.5l8.6-9.8L0 1.2h7.6l5.2 6.9zm-1.3 19.4h2L6.5 3.2H4.3z"/>',
    13,
  ),
  bluesky: FILL(
    '<path d="M5.2 2.8C7.9 4.8 10.9 8.7 12 10.8c1.1-2.1 4.1-6 6.8-8 2-1.5 5.2-2.6 5.2 1 0 .7-.4 5.7-.6 6.5-.8 2.8-3.7 3.5-6.3 3.1 4.6.8 5.7 3.4 3.2 6-4.8 4.9-6.9-1.2-7.4-2.8l-.9-2.6-.9 2.6c-.5 1.6-2.6 7.7-7.4 2.8-2.5-2.6-1.4-5.2 3.2-6C4.3 13.8 1.4 13.1.6 10.3.4 9.5 0 4.5 0 3.8c0-3.6 3.2-2.5 5.2-1z"/>',
    13,
  ),
  linkedin: FILL(
    '<path d="M20.4 20.5h-3.6v-5.6c0-1.3 0-3-1.8-3s-2.1 1.4-2.1 2.9v5.7H9.4V9h3.4v1.6c.5-.9 1.6-1.9 3.4-1.9 3.6 0 4.3 2.4 4.3 5.5zM5.3 7.4a2 2 0 1 1 0-4.1 2 2 0 0 1 0 4.1zm1.8 13.1H3.6V9h3.5zM22.2 0H1.8C.8 0 0 .8 0 1.7v20.6c0 .9.8 1.7 1.8 1.7h20.4c1 0 1.8-.8 1.8-1.7V1.7C24 .8 23.2 0 22.2 0z"/>',
    13,
  ),
};

/* ── Northwind's winter launch page, drawn with the Design page's frame and page classes ─────────────────────────────── */

const nwNav = (vp) =>
  `<div class="nw-nav"><b class="nw-logo"><i></i>Northwind</b>${
    vp === 'phone'
      ? '<span class="nw-burger"><i></i><i></i></span>'
      : '<span>Coffee</span><span>Subscriptions</span><span>Journal</span><em>Sign in</em>'
  }</div>`;
const nwHero = (kind, vp) => {
  const words = `<h4>Winter Reserve, roasted on Monday</h4><p>A dark, sweet blend for cold mornings. At your door by Thursday, skip any week.</p><span class="nw-btns"><em class="nw-btn">Start a subscription</em>${
    vp === 'phone' ? '' : '<em class="nw-btn nw-btn--ghost">See the beans</em>'
  }</span>`;
  if (kind === 'split')
    return `<div class="nw-hero nw-hero--split"><div class="nw-hero__w">${words}</div><div class="nw-bag" aria-hidden="true"><i></i></div></div>`;
  return `<div class="nw-hero nw-hero--${kind}">${words}</div>`;
};
const PLANS = [
  {
    n: 'Taster',
    p: '$14',
    u: '/ bag',
    t: 'One bag, any roast.',
    b: 'Try a bag',
  },
  {
    n: 'Regular',
    p: '$26',
    u: '/ month',
    t: 'Two bags a month. Skip any week.',
    b: 'Choose Regular',
    pop: true,
  },
  {
    n: 'Office',
    p: '$79',
    u: '/ month',
    t: 'Six bags and a grinder on loan.',
    b: 'Talk to us',
  },
];
const nwPlans = (kind) =>
  `<div class="nw-plans nw-plans--${kind}">${PLANS.map(
    (p) =>
      `<div class="nw-card${p.pop ? ' is-pop' : ''}"><small>${p.n}${p.pop ? '<i>Most popular</i>' : ''}</small><b>${p.p}<span>${p.u}</span></b><p>${p.t}</p><em class="nw-btn${p.pop ? '' : ' nw-btn--ghost'}">${p.b}</em></div>`,
  ).join('')}</div>`;
/** The /launch page at one width: `vp` desk | phone, `hero` center | split | band. */
export const launchPage = ({ vp = 'desk', hero = 'split', plans = 'row' } = {}) =>
  `<div class="nw nw--${vp}" data-hero="${hero}" data-plans="${plans}">${nwNav(vp)}${nwHero(hero, vp)}${nwPlans(plans)}</div>`;
export const frameBox = (page, { vp = 'desk', cls = '', extra = '' } = {}) =>
  `<div class="dz-frame dz-frame--${vp}${cls ? ` ${cls}` : ''}"><div class="dz-frame__box">${page}${extra}</div></div>`;
/** The campaign visual: the launch page's band hero cut to a 1.91:1 social card. */
const campaign = (cls = '') =>
  `<div class="mk-social${cls ? ` ${cls}` : ''}" aria-hidden="true"><div class="nw nw--desk mk-social__nw" data-hero="band"><div class="nw-hero nw-hero--band"><h4>Winter Reserve</h4><p>Roasted on Monday, at your door by Thursday.</p></div><div class="nw-bag"><i></i></div></div></div>`;
export const pin = (letter, color, text, cls = '') =>
  `<span class="mk-pin${cls ? ` ${cls}` : ''}" aria-hidden="true"><i style="--c:${color}">${letter}</i><span>${text}</span></span>`;

/* ── Hero: the launch page in Studio, desktop and phone side by side, a comment pinned to the phone hero ──────────────── */

const HERO = `<div class="nwf ed--design mk-hero">
  <div class="aui dz-win mk-studio" role="img" aria-label="Happier Design Studio with Northwind’s winter launch page open at desktop and phone widths, Mika’s comment pinned to the phone hero, and Implement ready.">
    <div class="dz-bar mk-bar" aria-hidden="true">
      <span class="dz-bar__id">${I.hashf}<b>Winter launch</b><small>northwind-web · revision 9</small></span>
      <span class="dz-faces"><i style="--c:#7a7cf0">Y</i><i style="--c:#d9653b">M</i><i class="is-agent">${mark('claude', 12)}</i></span>
      <span class="dz-btn mk-hide-n">${I.share}Share</span>
      <span class="dz-btn dz-btn--solid">${I.hammer}Implement</span>
    </div>
    <div class="mk-canvas" aria-hidden="true">
      <div class="mk-pair">
        <div class="mk-col mk-col--desk"><p class="dz-frame__l">${I.hashf}<b>Launch · Desktop</b><span class="tnum">1440</span></p>${frameBox(launchPage({ hero: 'split' }))}</div>
        <div class="mk-col mk-col--phone"><p class="dz-frame__l">${I.phone}<b>Phone</b><span class="tnum">390</span></p>${frameBox(launchPage({ vp: 'phone', hero: 'center' }), { vp: 'phone' })}${pin('M', '#d9653b', 'Bag first on phones too?', 'mk-pin--hero')}</div>
      </div>
    </div>
  </div>
</div>`;

/* ── 2.1 Design: three directions on Northwind's tokens, one comment pinned ─────────────────────────────────────────── */

const VARIANTS = [
  { hero: 'center', label: 'Centered' },
  { hero: 'split', label: 'Split', on: true },
  { hero: 'band', label: 'Bold band' },
];
const DESIGN = `<div class="nwf ed--design mk-dsg">
  <div class="aui dz-win mk-card" role="img" aria-label="A design panel with three directions for the winter launch page, Centered, Split and Bold band, each with its social card. Split is chosen, and Mika’s comment asks for the bag photo first on phones.">
    <div class="mk-card__h" aria-hidden="true">
      <p>${I.layers}<b>3 directions</b><span>Launch page and social card · Northwind design system</span></p>
      <span class="ed-seg mk-seg mk-hide-n"><span class="is-on">1440</span><span>390</span></span>
    </div>
    <p class="ed-seg mk-seg mk-tabs mk-only-n" aria-hidden="true">${VARIANTS.map((v, i) => `<span${v.on ? ' class="is-on"' : ''}>${i + 1} ${v.label}</span>`).join('')}</p>
    <ol class="mk-vars" aria-hidden="true">${VARIANTS.map(
      (v, i) => `<li class="mk-var${v.on ? ' is-on' : ''}">
        <div class="mk-var__page">${frameBox(`<div class="nw nw--desk" data-hero="${v.hero}" data-plans="row">${nwNav('desk')}${nwHero(v.hero, 'desk')}</div>`, { cls: 'mk-var__frame mk-hero-only' })}${v.on ? pin('M', '#d9653b', 'Bag first on phones too?', 'mk-pin--var') : ''}</div>
        <div class="mk-var__soc">${campaign(`mk-social--${v.hero}`)}</div>
        <p class="dz-var__n"><span class="tnum">${i + 1}</span>${v.label}${v.on ? `<em>${I.check}Chosen</em>` : ''}</p>
      </li>`,
    ).join('')}</ol>
  </div>
</div>`;

/* ── Canvas: the chosen direction in Studio, one layer selected, its values read as Northwind's tokens ──────────────────── */
// The Design page's Studio inspector (hero) and Try the canvas: a selection shows its fill, border, radius and padding as
// project tokens, and one token change lands on every card in both frames. Nothing here is interactive: the walkthrough is.

const CANVAS_PROPS = [
  ['Fill', '<i style="background:#fbe9e2"></i>accent.soft'],
  ['Border', '<i style="background:#C8553D"></i>accent'],
  ['Radius', 'radius.card · 18'],
  ['Padding', 'space.4 · 28'],
];
const CANVAS = `<div class="nwf ed--design mk-cvs">
  <div class="aui dz-win mk-cvs__win" role="img" aria-label="The Split direction open in Studio at desktop and phone widths with the Regular card selected in both. The inspector shows its fill, border, radius and padding as Northwind style values, and radius.card has just changed from 14 to 18 on all three cards in both frames.">
    <div class="dz-bar mk-bar" aria-hidden="true">
      <span class="dz-bar__id">${I.hashf}<b>Winter launch</b><small>northwind-web · revision 10</small></span>
      <span class="dz-faces mk-hide-n"><i style="--c:#7a7cf0">Y</i><i style="--c:#d9653b">M</i></span>
      <span class="dz-btn dz-btn--solid">${I.hammer}Implement</span>
    </div>
    <div class="mk-cvs__body" aria-hidden="true">
      <div class="mk-canvas mk-cvs__canvas">
        <div class="mk-pair">
          <div class="mk-col mk-col--desk mk-hide-n"><p class="dz-frame__l">${I.hashf}<b>Launch · Desktop</b><span class="tnum">1440</span></p>${frameBox(launchPage({ hero: 'split' }), { cls: 'is-sel-pop' })}</div>
          <div class="mk-col mk-col--phone"><p class="dz-frame__l">${I.phone}<b>Phone</b><span class="tnum">390</span></p>${frameBox(launchPage({ vp: 'phone', hero: 'split' }), { vp: 'phone', cls: 'is-sel-pop' })}</div>
        </div>
      </div>
      <aside class="dz-rail dz-rail--insp mk-cvs__insp">
        <p class="dz-sel">${I.comp}<span><b>Regular card</b><small>Plans · linked in 2 viewports</small></span></p>
        <p class="dz-cap mk-hide-n">Style</p>
        <ul class="dz-props">${CANVAS_PROPS.map(([k, v], i) => `<li${i < 2 ? ' class="mk-hide-n"' : ''}><span>${k}</span><b class="tnum">${v}</b></li>`).join('')}</ul>
        <div class="mk-cvs__chg"><p class="tnum"><code>radius.card</code> <s>14</s>${I.arrowR}18</p><small>3 cards in 2 frames</small></div>
      </aside>
    </div>
  </div>
</div>`;

/* ── 2.2 Ship: the chosen frame goes to a coding agent, then a pull request with a preview, then production ──────────── */

const SHIP = `<div class="nwf ed--design mk-ship">
  <div class="aui dz-win mk-card" role="img" aria-label="The approved Split frame sent to Claude Code with Implement; pull request 318 with a preview of the launch page that passed its checks; then v1.5.0 live in Production with the previous release ready to roll back to.">
    <div class="mk-step" aria-hidden="true">
      <div class="mk-step__pic">${frameBox(`<div class="nw nw--desk" data-hero="split" data-plans="row">${nwNav('desk')}${nwHero('split', 'desk')}</div>`, { cls: 'mk-hero-only' })}</div>
      <div class="mk-step__t">
        <p class="mk-k">Approved in Design</p>
        <p class="mk-step__h"><b>Launch · Split</b><small class="mk-hide-n">Desktop 1440 and Phone 390 · revision 9</small></p>
        <p class="mk-sent">${mark('claude', 13)}<span>Sent to <b>Claude Code</b> with the design system, layout and both widths</span></p>
      </div>
    </div>
    <span class="mk-join" aria-hidden="true">${I.arrowD}</span>
    <div class="mk-pr" aria-hidden="true">
      <p class="mk-pr__h">${I.branch}<b>#318 Winter launch page</b><small>winter-launch → main · 6 files</small></p>
      <ul class="mk-pr__rows">
        <li class="mk-hide-n">${I.check}<span>Built <code>LaunchPage.tsx</code> and <code>CampaignCard.tsx</code> from <code>tokens.css</code></span></li>
        <li>${I.check}<span>Checks passed · 48 tests</span></li>
        <li>${I.globe}<span>Preview <code>pr-318.northwind.coffee/launch</code></span><em class="mk-hide-n">Open in browser</em></li>
      </ul>
    </div>
    <span class="mk-join" aria-hidden="true">${I.arrowD}</span>
    <div class="mk-dep" aria-hidden="true">
      <span class="mk-dep__ic">${I.rocket}</span>
      <p><b>Production · v1.5.0</b><small>Deployed Tue 15:32 · v1.4.2 ready to roll back to</small></p>
      <em class="mk-live"><i></i>Live</em>
    </div>
  </div>
</div>`;

/* ── 2.3 Crawl: the diff Growth draws after the launch deploy ────────────────────────────────────────────────────────── */

const dot = (tone) =>
  `<i class="gr-dot gr-dot--${tone}" aria-hidden="true"></i>`;
const path = (p) => `<code class="gr-path">${p}</code>`;
const CRAWL_ROWS = [
  {
    p: '/launch',
    t: 'has no social card',
    s: 'og:image is missing, so shared links show no picture',
    a: 'card',
    b: 'none',
  },
  {
    p: '/pricing',
    t: 'became hidden from search',
    s: 'Robots meta changed in this deploy',
    a: 'index',
    b: 'noindex',
  },
];
const CRAWL = `<div class="nwf ed--growth mk-crawl">
  <div class="aui gr-win gr-diff" role="img" aria-label="The crawl after the v1.5.0 deploy of northwind.coffee compared with v1.4.2: /launch has no social card and /pricing became hidden from search, one warning, and a Fix with agent button.">
    <div class="gr-diff__h" aria-hidden="true">
      <span class="gr-diff__ic">${I.rocket}</span>
      <p><b>After the v1.5.0 deploy</b><small>Production · compared with v1.4.2 · 138 pages</small></p>
      <em class="gr-crit">${dot('crit')}2 critical</em>
    </div>
    <ul class="gr-diff__rows" aria-hidden="true">${CRAWL_ROWS.map(
      (r) =>
        `<li>${dot('crit')}<p><span>${path(r.p)} ${r.t}</span><small>${r.s}</small></p><span class="gr-chg"><s>${r.a}</s>${I.chevR}<code>${r.b}</code></span></li>`,
    ).join('')}
      <li class="is-warn mk-hide-n">${dot('warn')}<p>1 warning<small>Title is 71 characters on ${path('/launch')}</small></p>${I.chevR}</li>
    </ul>
    <div class="gr-diff__f" aria-hidden="true">
      <span class="gr-btn gr-btn--solid">Fix with agent</span>
      <small>Commit <code>9c1e04b</code> · crawled two minutes after the deploy</small>
    </div>
  </div>
</div>`;

/* ── 2.4 Post: a two-part Bluesky thread waits for approval, with its campaign visual ─────────────────────────────────── */

const BSKY_MAX = 300;
const ring = (n) => {
  const r = 6.5;
  const c = 2 * Math.PI * r;
  return `<svg class="gr-ring" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="${r}"/><circle class="gr-ring__v" cx="8" cy="8" r="${r}" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - Math.min(n, BSKY_MAX) / BSKY_MAX)).toFixed(2)}"/></svg>`;
};
const PARTS = [
  'Winter Reserve is roasting. A dark, sweet blend for cold mornings, roasted on Monday and at your door by Thursday.',
  'Two bags a month on Regular, and you can skip any week. northwind.coffee/launch',
];
const part = (text, i) => `<li class="gr-part${i ? ' mk-hide-n' : ''}">
  <span class="gr-av" aria-hidden="true">N</span>
  <div class="gr-part__b">
    <p class="gr-part__who"><b>Northwind</b><small>@northwind.coffee</small><span class="gr-part__n tnum">${ring(text.length)}<span>${text.length}/${BSKY_MAX}</span><i>${i + 1}/2</i></span></p>
    <p class="gr-part__txt">${text}</p>
    ${i === 0 ? `<div class="gr-media">${campaign('mk-social--post')}<p class="gr-alt"><em>${dot('ok')}ALT</em><span class="mk-hide-n">A dark bag of Winter Reserve on terracotta</span></p></div>` : ''}
  </div>
</li>`;
const POST = `<div class="nwf ed--growth ed--design mk-post">
  <div class="aui gr-win gr-card gr-approve" role="img" aria-label="An approval card for a two-part Bluesky thread from @northwind.coffee: ${PARTS[0].length} and ${PARTS[1].length} of ${BSKY_MAX} characters, the campaign visual with alt text, and Approve and schedule for Wednesday at 9:00.">
    <p class="gr-approve__h" aria-hidden="true">${I.lock}<span><b>Post a 2-part thread on Bluesky</b><small>${I.bluesky}@northwind.coffee · 1 image</small></span></p>
    <ol class="gr-thread" aria-hidden="true">${PARTS.map(part).join('')}</ol>
    <div class="gr-approve__f mk-post__f" aria-hidden="true">
      <span class="mk-when tnum">${I.cal}Wed<span class="mk-hide-n">, Dec 9 ·</span> 9:00</span>
      <span class="gr-btn gr-btn--line mk-hide-n">Publish now</span>
      <span class="gr-btn gr-btn--solid">Approve and schedule</span>
    </div>
  </div>
</div>`;

/* ── Search: Growth's Search Console history, the launch deploy marked, and what it did to search ────────────────────── */
// The Growth page's 4.3 chart and impact panel, carried two weeks on: final data through Wed, Dec 9, with v1.4.2 (the
// subscriptions redesign that cost impressions on the Growth page) and the v1.5.0 launch marked.

const SC_DAYS = 28; // Nov 12 – Dec 9
const SC_LAUNCH = 26; // Tue, Dec 8
const SC = (() => {
  const clicks = [];
  const impr = [];
  for (let i = 0; i < SC_DAYS; i++) {
    const wk = [1.04, 1.08, 1.06, 1.02, 0.94, 0.78, 0.82][i % 7];
    const wob = Math.sin(i * 1.7) * 0.04 + Math.sin(i * 0.6) * 0.03;
    const dip = i >= 7 && i < 13 ? 0.86 : i >= 13 && i < SC_LAUNCH ? 0.95 : 1;
    const lift = i >= SC_LAUNCH ? 1.18 : 1;
    clicks.push(Math.round(390 * wk * dip * (i >= SC_LAUNCH ? 1.12 : 1) * (1 + wob)));
    impr.push(Math.round(16200 * wk * dip * lift * (1 + wob * 0.8)));
  }
  return { clicks, impr };
})();
const SC_MARKS = [
  { v: 'v1.4.2', day: 7, crit: true },
  { v: 'v1.5.0', day: SC_LAUNCH, on: true },
];
const SC_ROWS = [
  ['/launch', 0, 4120],
  ['/subscriptions', 5180, 5960],
  ['/pricing', 2240, 2190],
  ['/brew-guides', 3020, 2990],
];
const scChart = (() => {
  const w = 640;
  const h = 220;
  const top = 14;
  const base = h - 22;
  const x = (i) => (i / (SC_DAYS - 1)) * w;
  const y = (max) => (v) => top + (1 - v / max) * (base - top);
  const line = (vals, f) => vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${f(v).toFixed(1)}`).join('');
  const impr = line(SC.impr, y(26000));
  return {
    w,
    h,
    base,
    x,
    clicks: line(SC.clicks, y(640)),
    impr,
    area: `${impr}L${w} ${base}L0 ${base}Z`,
  };
})();
const scPct = (a, b) => {
  if (!a) return 'New';
  const v = Math.round(((b - a) / a) * 100);
  return v > 0 ? `+${v}%` : v === 0 ? '0%' : `−${Math.abs(v)}%`;
};
const scMax = Math.max(...SC_ROWS.flatMap((r) => [r[1], r[2]]));
const SEARCH = `<div class="nwf ed--growth mk-sc">
  <div class="aui gr-win gr-sc mk-sc__win" role="img" aria-label="Search Console history for northwind.coffee, November 12 to December 9, with v1.4.2 and the v1.5.0 launch marked. In the two days after v1.5.0, /launch earned 4,120 impressions as a new page and site-wide impressions rose 24%, but only 0.9% of those impressions became clicks because its title is cut off in results.">
    <div class="gr-sc__chart" aria-hidden="true">
      <div class="gr-sc__h">
        <p><b>northwind.coffee</b><small>Search Console · last 28 days</small></p>
        <ul class="gr-legend mk-hide-n"><li><i class="l"></i>Clicks</li><li><i class="a"></i>Impressions</li></ul>
      </div>
      <div class="gr-plot">
        <div class="gr-plot__marks">${SC_MARKS.map(
          (d) =>
            `<button type="button" tabindex="-1" aria-checked="${!!d.on}" style="--x:${((d.day / (SC_DAYS - 1)) * 100).toFixed(2)}%"${d.crit ? ' data-crit' : ''}><span>${d.v}</span></button>`,
        ).join('')}</div>
        <svg class="gr-plot__svg" viewBox="0 0 ${scChart.w} ${scChart.h}" preserveAspectRatio="none">
          ${[0.25, 0.5, 0.75].map((f) => `<line class="gr-plot__grid" x1="0" x2="${scChart.w}" y1="${(14 + f * (scChart.base - 14)).toFixed(1)}" y2="${(14 + f * (scChart.base - 14)).toFixed(1)}" vector-effect="non-scaling-stroke"/>`).join('')}
          ${SC_MARKS.map((d) => `<line class="gr-plot__dep${d.crit ? ' is-crit' : ''}${d.on ? ' is-on' : ''}" x1="${scChart.x(d.day).toFixed(1)}" x2="${scChart.x(d.day).toFixed(1)}" y1="0" y2="${scChart.base}" vector-effect="non-scaling-stroke"/>`).join('')}
          <path class="gr-plot__area" d="${scChart.area}"/>
          <path class="gr-plot__impr" d="${scChart.impr}" vector-effect="non-scaling-stroke"/>
          <path class="gr-plot__clicks" d="${scChart.clicks}" vector-effect="non-scaling-stroke"/>
        </svg>
        <p class="gr-plot__x">${[
          [0, 'Nov 12'],
          [7, 'Nov 19'],
          [14, 'Nov 26'],
          [21, 'Dec 3'],
          [27, 'Dec 9'],
        ]
          .map(([i, t]) => `<span style="--x:${((i / (SC_DAYS - 1)) * 100).toFixed(2)}%">${t}</span>`)
          .join('')}</p>
      </div>
      <p class="gr-sc__f mk-hide-n">Final data through Wed, Dec 9<span>${dot('crit')}Deploy with critical issues</span></p>
    </div>
    <div class="gr-sc__side" aria-hidden="true">
      <div class="gr-imp">
        <p class="gr-imp__h mk-hide-n"><b>v1.5.0 · Winter launch</b><small>Tue, Dec 8 · <code>9c1e04b</code></small></p>
        <p class="gr-imp__sub mk-hide-n">Impressions in the 2 days before and after</p>
        <ul class="gr-imp__rows mk-hide-n"><li class="gr-imp__th"><span>Page</span><span></span><span>Before</span><span>After</span><span>Change</span></li>${SC_ROWS.map(
          ([p, a, b], i) =>
            `<li><code>${p}</code><span class="gr-bars"><i style="--w:${((a / scMax) * 100).toFixed(1)}%"></i><i style="--w:${((b / scMax) * 100).toFixed(1)}%"></i></span><span class="tnum">${a.toLocaleString('en-US')}</span><span class="tnum">${b.toLocaleString('en-US')}</span><b class="tnum${scPct(a, b).startsWith('−') ? ' is-down' : ''}">${scPct(a, b)}</b></li>`,
        ).join('')}</ul>
        <p class="gr-imp__f mk-hide-n">Site-wide impressions <b class="tnum">+24%</b></p>
        <p class="mk-sc__hl">${dot('warn')}<span><b><code>/launch</code> gets few clicks</b><small>0.9% of 4,120 impressions. Its title is cut off in results.</small></span></p>
      </div>
    </div>
  </div>
</div>`;

/* ── 2.5 Measure: Insights' live card and the signup funnel since the launch ─────────────────────────────────────────── */

const noise = (i, k = 1) => {
  const s = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return s - Math.floor(s);
};
const BARS = Array.from(
  { length: 30 },
  (_, i) => 26 + Math.round(8 * Math.sin(i / 3.4) + noise(i, 5) * 12 + i * 0.9),
);
const BAR_MAX = Math.max(...BARS) * 1.12;
const SOURCES = [
  ['bsky.app', 64, 'utm_campaign=winter-launch'],
  ['google.com', 41],
  ['x.com', 29],
  ['linkedin.com', 17],
];
/** The signup funnel in the 3 days since v1.5.0, with the 3 days before it (v1.4.2) behind each bar, as Insights draws
 *  a funnel against its previous period. More people start signing up; fewer finish. */
const FUNNEL = [
  { t: 'Visited the site', s: '$pageview · northwind.coffee', n: 3184, p: 2140 },
  { t: 'Started signup', n: 702, p: 428, med: 'median 1m 12s' },
  { t: 'Created account', n: 219, p: 163, med: 'median 2m 40s' },
];
const fnPct = (v) => `${v.toFixed(1)}%`;
const MEASURE = `<div class="nwf ed--insights mk-meas">
  <div class="aui ins-win mk-meas__live mk-hide-n" role="img" aria-label="Live now on northwind-web: 168 active visitors over the last 30 minutes, mostly from bsky.app with the winter-launch campaign, then google.com, x.com and linkedin.com.">
    <div class="ins-win__top" aria-hidden="true"><p class="ins-env"><b>Live now</b><span>northwind-web · last 30 min</span></p></div>
    <div class="ins-live__nums" aria-hidden="true">
      <p><b class="tnum">168</b><span>active visitors</span></p>
      <p class="ins-live__last"><i></i><span>last event 2 s ago</span></p>
    </div>
    <div class="ins-bars" aria-hidden="true">${BARS.map((v) => `<i style="--h:${((v / BAR_MAX) * 100).toFixed(1)}"></i>`).join('')}</div>
    <p class="ins-bars__x mk-hide-n" aria-hidden="true"><span>−30m</span><span>−15m</span><span>now</span></p>
    <div class="mk-src mk-hide-n" aria-hidden="true"><p class="ins-k">Incoming</p><ul class="ins-rows ins-rows--quiet">${SOURCES.map(
      ([n, c, utm]) =>
        `<li><span class="ins-row" style="--w:${((c / SOURCES[0][1]) * 100).toFixed(1)}%"><span class="ins-row__n">${n}${utm ? `<small>${utm}</small>` : ''}</span><span class="ins-row__c tnum">${c}</span></span></li>`,
    ).join('')}</ul></div>
  </div>
  <div class="aui ins-win ins-fn mk-meas__fn" role="img" aria-label="The signup funnel in the 3 days since v1.5.0 against the 3 days before it on v1.4.2: 3,184 visitors against 2,140, 702 started signup against 428, and 219 created an account against 163. Starts rose 2 points; finished signups fell 0.7 points to 6.9%.">
    <div class="ins-fn__head" aria-hidden="true">
      <p class="ins-env"><b>Signup funnel</b><span>3 days on each release</span></p>
      <p class="ins-fn__legend mk-meas__legend"><span><i></i>v1.5.0</span><span><i class="is-prev"></i>v1.4.2</span></p>
    </div>
    <ol class="ins-fn__steps" aria-hidden="true">${FUNNEL.map((st, i) => {
      const share = (st.n / FUNNEL[0].n) * 100;
      const pShare = (st.p / FUNNEL[0].p) * 100;
      const d = share - pShare;
      return `<li class="ins-fn__step" style="--w:${share.toFixed(2)}%;--pw:${pShare.toFixed(2)}%">
        <p class="ins-fn__t"><span class="ins-fn__i tnum">${i + 1}</span><span><b>${st.t}</b>${st.s ? `<small>${st.s}</small>` : ''}</span></p>
        <div class="ins-fn__track"><i class="ins-fn__prev"></i><i class="ins-fn__now"></i></div>
        <p class="ins-fn__n tnum"><b>${st.n.toLocaleString('en-US')}</b><span>${fnPct(share)}</span>${i ? `<em class="${d < 0 ? 'is-drop' : 'is-up'}">${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(1)} pts</em>` : '<em></em>'}</p>
        ${i < FUNNEL.length - 1 ? `<p class="ins-fn__drop tnum"><span>${fnPct(100 - (FUNNEL[i + 1].n / st.n) * 100)} drop</span><span>${FUNNEL[i + 1].med}</span></p>` : ''}
      </li>`;
    }).join('')}</ol>
  </div>
</div>`;

/* ── 2.6 Next change: the deploy comparison shows the plan step stalling, and an agent proposes the next variant ──────── */

/** The Regular card at phone width, as it is and as the agent proposes it. */
const regularCard = ({ line, button }) =>
  `<div class="nw nw--phone" data-hero="center" data-plans="row"><div class="nw-plans nw-plans--row"><div class="nw-card is-pop"><small>Regular<i>Most popular</i></small><b>$26<span>/ month</span></b><p>${line}</p><em class="nw-btn">${button}</em></div></div></div>`;
const NEXT = `<div class="nwf ed--insights ed--design mk-next">
  <div class="aui ins-win mk-card" role="img" aria-label="After v1.5.0, Started signup to Created account fell from 38% to 31%, most of it on phones. Claude read the shifts and the commits and proposes a Regular card that names Winter Reserve, beside the current one, to open in Design or as a draft pull request.">
    <div class="mk-next__cmp" aria-hidden="true">
      <div class="ins-dp__cell ins-dp__lead"><span>Started signup → Created account</span><b class="tnum"><s>38%</s>${I.arrowR}31%</b><em class="is-drop">−7 pts</em></div>
      <div class="ins-dp__cell mk-hide-n"><span>v1.4.2 → v1.5.0 · 3 days each side</span><b class="tnum">Phones 41% ${I.arrowR} 29%</b><em>Biggest shift: <code>/pricing</code> plan picker</em></div>
    </div>
    <div class="mk-next__agent" aria-hidden="true">
      <p class="mk-sent">${mark('claude', 13)}<span><b>Claude</b> <span class="mk-hide-n">read the shifts and the 6 commits in v1.5.0</span><span class="mk-only-n">proposes a change</span></span></p>
      <p class="mk-next__say mk-hide-n">People arriving from /launch stall on the plan picker: the Regular card never mentions Winter Reserve. I made a variant that names it on the card and the button.</p>
      <p class="ed-seg mk-seg mk-tabs mk-only-n" aria-hidden="true"><span>Now</span><span class="is-on">Proposed</span></p>
      <div class="mk-diff">
        <div class="mk-diff__now"><p class="mk-k">Now</p>${frameBox(regularCard({ line: 'Two bags a month. Skip any week.', button: 'Choose Regular' }), { vp: 'phone', cls: 'mk-diff__frame' })}</div>
        <div><p class="mk-k">Proposed</p>${frameBox(regularCard({ line: 'Two bags of Winter Reserve a month. Skip any week.', button: 'Start with Winter Reserve' }), { vp: 'phone', cls: 'mk-diff__frame' })}</div>
      </div>
      <p class="mk-next__acts"><span class="dz-btn mk-hide-n">Open in Design</span><span class="dz-btn dz-btn--solid">Draft pull request</span></p>
    </div>
  </div>
</div>`;

/* ── Spotlight: a frozen preview link for a client, comments pinned to elements ──────────────────────────────────────── */

const REVIEW = `<div class="nwf ed--design mk-rev">
  <div class="mk-rev__page" aria-hidden="true">${frameBox(
    launchPage({ vp: 'phone', hero: 'center' }),
    {
      vp: 'phone',
      extra: `${pin('M', '#d9653b', 'Bag first on phones too?', 'mk-pin--a')}${pin('A', '#3f9c7a', 'Can “Start a subscription” say the price?', 'mk-pin--b')}`,
    },
  )}</div>
  <div class="aui dz-win mk-share" role="img" aria-label="Share sheet for Winter launch: the Northwind studio Team can edit, Ana from the client can comment, and a public preview of revision 9 is published, frozen, with drafts and private comments left out.">
    <p class="mk-share__h" aria-hidden="true"><b>Share Winter launch</b><small>northwind-web</small></p>
    <ul class="mk-share__rows" aria-hidden="true">
      <li><span class="mk-share__av" style="--c:#7a7cf0">N</span><p><b>Northwind studio</b><small>Team · 4 people</small></p><em>Can edit</em></li>
      <li><span class="mk-share__av" style="--c:#3f9c7a">A</span><p><b>Ana Ruiz</b><small>Client</small></p><em>Can comment</em></li>
    </ul>
    <div class="mk-share__pub" aria-hidden="true">
      <p>${I.globe}<span><b>Public preview</b><small>Revision 9, frozen. Drafts, later revisions and private comments stay in the project.</small></span></p>
      <p class="mk-share__acts"><span class="dz-btn">${I.link}Copy link</span><span class="dz-btn">Unpublish</span></p>
    </div>
  </div>
</div>`;

/* ── Spotlight: the queue and where it runs ───────────────────────────────── */

const QUEUE = `<div class="nwf ed--growth mk-runs">
  <div class="aui gr-win gr-queue mk-runs__win" role="img" aria-label="The Growth queue for northwind.coffee: three approved posts for Wednesday on Bluesky, X and LinkedIn. Crawls, Search Console history and scheduled posts run on office-mini, a Mac mini that stays on.">
    <div class="gr-queue__h" aria-hidden="true"><p><b>Social</b><small>Approved posts and when they go out</small></p></div>
    <div class="gr-queue__body mk-runs__list" aria-hidden="true">
      <p class="gr-group">Wednesday <small>Dec 9</small></p>
      <article class="gr-qcard"><p class="gr-qcard__who">${I.bluesky}<b>@northwind.coffee</b><span class="gr-chip">2 posts</span><small class="tnum">${I.cal}9:00</small></p><p class="gr-qcard__txt">Winter Reserve is roasting. A dark, sweet blend for cold mornings…</p></article>
      <article class="gr-qcard"><p class="gr-qcard__who">${I.x}<b>@northwindcoffee</b><small class="tnum">${I.cal}9:05</small></p><p class="gr-qcard__txt">Winter Reserve: roasted Monday, at your door Thursday.</p></article>
      <article class="gr-qcard mk-hide-n"><p class="gr-qcard__who">${I.linkedin}<b>Northwind Coffee</b><small class="tnum">${I.cal}11:30</small></p><p class="gr-qcard__txt">How we roast a winter blend for 4,000 subscribers.</p></article>
    </div>
    <div class="mk-runs__on" aria-hidden="true">
      <p class="mk-k">Runs on</p>
      <ul>
        <li class="is-on"><span class="mk-runs__ic">${I.laptop}</span><p><b>office-mini</b><small>Your Mac mini, always on</small></p><em class="mk-live"><i></i>Online</em></li>
      </ul>
    </div>
  </div>
</div>`;

/* ── Where it all meets: the launch's six sources around one agent session, and what waits for a person ─────────────── */
// Each source card is a fact the walkthrough already showed. The session is the app's own transcript (engines/aui.js),
// the Insights page's "Investigate" shape: one question, tool calls into every plugin's Actions, an answer, and the two
// results that need a person before anything ships or publishes.

const SOURCES_L = [
  { g: I.layers, name: 'Design', fact: 'Winter launch · revision 10', tail: 'Approved' },
  { g: I.branch, name: 'Code', fact: '#318 merged · 6 commits', tail: 'main' },
  { g: I.rocket, name: 'Deployments', fact: 'v1.5.0 in Production', live: true },
];
const SOURCES_R = [
  { g: I.chart, name: 'Insights', fact: 'Signup funnel since v1.5.0', tail: '−0.7 pts', tone: 'drop' },
  { g: I.search, name: 'Growth', fact: 'Crawl clean · /launch in search', tail: 'Few clicks', tone: 'warn' },
  { g: I.chat, name: 'Social', fact: '3 posts · 112 visits', tail: 'Sent' },
];
const srcCard = (c, side) =>
  `<li class="mk-tg__card mk-tg__card--${side}"><div class="aui mk-tg__chip"><span class="mk-tg__ic">${c.g}</span><p><b>${c.name}</b><small>${c.fact}</small></p>${
    c.live ? '<em class="mk-live"><i></i>Live</em>' : `<em class="mk-tg__tail${c.tone ? ` is-${c.tone}` : ''}">${c.tail}</em>`
  }</div></li>`;
const TG_TOOLS = [
  { g: 'hash', name: 'Design', detail: 'Winter launch, revision 10' },
  { g: 'branch', name: 'Git', detail: 'v1.4.2..v1.5.0 · 6 commits' },
  { g: 'globe', name: 'Deployments', detail: 'v1.5.0 · Production' },
  { g: 'chart', name: 'Insights', detail: 'Signup funnel, v1.5.0 against v1.4.2' },
  { g: 'search', name: 'Growth', detail: 'Crawl and Search Console since v1.5.0' },
  { g: 'chat', name: 'Social', detail: 'Sent posts and their visits' },
].map((t) => ({ ...t, attrs: 'data-state="done"', tail: state({ run: 'Reading', done: 'Done' }) }));
const WAITING = [
  { g: I.branch, t: 'Draft pull request #331', s: 'The /launch title and the Regular card', b: 'Review' },
  { g: I.bluesky, t: 'Thread on Bluesky', s: 'Thu 9:00 · 2 posts · 1 image', b: 'Approve' },
];
const TOGETHER = `<div class="nwf ed--growth mk-tg">
  <ul class="mk-tg__src mk-hide-n" aria-hidden="true">${SOURCES_L.map((c) => srcCard(c, 'l')).join('')}</ul>
  <div class="aui mk-tg__sess" role="img" aria-label="An agent session on northwind-web. Asked how the winter launch went, Claude reads the Design project, the Git history, the v1.5.0 deployment, the Insights funnel, the Growth crawl and Search Console history, and the sent social posts. It answers that visits are up 49% since v1.5.0, mostly from the Bluesky thread, and that two things hold signups back. Two results wait for a person: a draft pull request to review and a Bluesky thread to approve.">
    <div aria-hidden="true">${head({ mark: 'm:claude', title: 'Winter launch, first week', sub: 'northwind-web · Claude Code', more: false })}</div>
    <div class="mk-tg__feed" aria-hidden="true">
      <div class="mk-hide-n">${you('How did the winter launch go? Suggest what to change next.')}</div>
      ${tools(TG_TOOLS, { attrs: 'data-state="done"' })}
      ${say('<b>Visits are up 49% since v1.5.0</b>, mostly from the Bluesky thread. Two things hold signups back: the plan step on phones, and a <code>/launch</code> title that search results cut off.')}
      <div class="mk-tg__wait">
        <p class="mk-k">Waiting for you · 2</p>
        <ul>${WAITING.map((w) => `<li><span class="mk-tg__ic">${w.g}</span><p><b>${w.t}</b><small>${w.s}</small></p><span class="gr-btn gr-btn--line">${w.b}</span></li>`).join('')}</ul>
      </div>
    </div>
  </div>
  <ul class="mk-tg__src mk-hide-n" aria-hidden="true">${SOURCES_R.map((c) => srcCard(c, 'r')).join('')}</ul>
</div>`;

/** Use-case demos by id, rendered through editorialRenderer `fitted()` like any other figure (UseCaseShot kind 'demo'). */
export default {
  'marketing/hero': HERO,
  'marketing/design': DESIGN,
  'marketing/canvas': CANVAS,
  'marketing/ship': SHIP,
  'marketing/crawl': CRAWL,
  'marketing/post': POST,
  'marketing/search': SEARCH,
  'marketing/measure': MEASURE,
  'marketing/next': NEXT,
  'marketing/review': REVIEW,
  'marketing/runs': QUEUE,
  'marketing/together': TOGETHER,
};
