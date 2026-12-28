// Round 19 · Happier Growth (/features/growth).
// Product truth: .project/plans/2026-12-02-growth-pack/PLAN.md (F1–F6: a site with its history Machine, the crawl after each
// successful deploy and its diff against the previous crawl, one-tap "Fix with agent" into a session that opens a draft PR,
// Search Console daily history with deploy markers and per-deploy search impact, growth opportunities, agent-drafted posts
// approved in place, scheduled posts on one-shot Automations, replies), packages/plugins/seo (manifest, crawler, audit,
// history, gsc), packages/plugins/social (providers: X, LinkedIn, Bluesky), packages/plugins/seo-dataforseo, and the approved
// lab .happier/design-lab/growth-pack-1202/. Copy: R19 copy deck § 4 (social accounts follow the plan and the plugin code:
// Bluesky, X and LinkedIn). Every demo shows one fictional site, northwind.coffee (Northwind, the coffee roaster /features/design, /features/insights and
// /use-cases/marketing also draw), so the page reads as one piece of work.
import { icon, mark } from '../engines/aui.js';

const SVG = (d, s = 14, w = 1.9) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const FILL = (d, s = 14) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${d}</svg>`;
const I = {
  plus: SVG('<path d="M12 5v14M5 12h14"/>', 15),
  more: SVG(
    '<circle cx="5.5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="18.5" cy="12" r="1.3" fill="currentColor"/>',
    16,
  ),
  refresh: SVG('<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4.5V11h-6.5"/>', 14),
  rocket: SVG(
    '<path d="M12 15l-3-3c1.5-4.5 4.5-8 10-8.5-.5 5.5-4 8.5-7 11.5zM9 12l-3.5.5L4 15l4 .5M12 15l-.5 3.5L9 20l-.5-4"/>',
    15,
  ),
  clock: SVG('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>', 15),
  spark: SVG(
    '<path d="M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4M6 6l2.6 2.6M15.4 15.4 18 18M6 18l2.6-2.6M15.4 8.6 18 6"/>',
    14,
  ),
  chevR: SVG('<path d="m9.5 6 6 6-6 6"/>', 13, 2),
  arrowR: SVG('<path d="M5 12h13M13 6.5l5.5 5.5-5.5 5.5"/>', 12, 2),
  ext: SVG('<path d="M8 6h10v10M18 6 6 18"/>', 12, 2),
  branch: SVG(
    '<circle cx="6" cy="5.5" r="2"/><circle cx="6" cy="18.5" r="2"/><circle cx="18" cy="7.5" r="2"/><path d="M6 7.5v9M18 9.5c0 4-4 4.5-10.5 7"/>',
    14,
  ),
  file: SVG('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>', 13),
  check: SVG('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 13, 2.4),
  lock: SVG(
    '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
    14,
  ),
  cal: SVG(
    '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
    13,
  ),
  layers: SVG(
    '<path d="m12 3 9 4.5-9 4.5-9-4.5z"/><path d="m3 12 9 4.5 9-4.5"/>',
    14,
  ),
  globe: SVG(
    '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>',
    14,
  ),
  posts: SVG(
    '<path d="M4 5.5h16v10H9.5L5 19.5v-4H4z"/><path d="M8 9.5h8M8 12.5h5"/>',
    14,
  ),
  reply: SVG('<path d="M9.5 7 4 12l5.5 5M4 12h10a6 6 0 0 1 6 6"/>', 13),
  pen: SVG(
    '<path d="M16.5 3.5a2.5 2.5 0 0 1 3.5 3.5L7.5 19.5 3 21l1.5-4.5z"/>',
    13,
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

/* ── northwind.coffee: the one site every demo shows ──────────────────────────────────────────────────────────────────── */

const site = (letter = 'N') =>
  `<span class="gr-site" aria-hidden="true">${letter}</span>`;
const path = (p) => `<code class="gr-path">${p}</code>`;
const dot = (tone) =>
  `<i class="gr-dot gr-dot--${tone}" aria-hidden="true"></i>`;
const btn = (label, kind = '', glyph = '') =>
  `<span class="gr-btn${kind ? ` gr-btn--${kind}` : ''}">${glyph}${label}</span>`;

/** Daily Search Console totals for Nov 2 – Nov 29: v1.4.1 (Nov 12) lifts both, v1.4.2 (Nov 19) costs impressions. */
const DAYS = 28;
const SERIES = (() => {
  const clicks = [];
  const impr = [];
  for (let i = 0; i < DAYS; i++) {
    const wk = [0.82, 1.04, 1.08, 1.06, 1.02, 0.94, 0.78][i % 7]; // Nov 2 is a Monday-ish rhythm: weekends dip
    const wob = Math.sin(i * 1.7) * 0.04 + Math.sin(i * 0.6) * 0.03;
    const lift = i >= 10 ? 1.12 : 1;
    const drop = i >= 17 ? 0.86 : 1;
    clicks.push(Math.round(372 * wk * lift * (i >= 17 ? 0.95 : 1) * (1 + wob)));
    impr.push(Math.round(15800 * wk * lift * drop * (1 + wob * 0.8)));
  }
  return { clicks, impr };
})();
const DEPLOYS = [
  {
    id: 'v140',
    v: 'v1.4.0',
    name: 'Brew guides',
    day: 3,
    when: 'Thu, Nov 5',
    sha: '2d8b41e',
    site: '+3%',
    rows: [
      ['/brew-guides/espresso', 1320, 1860],
      ['/brew-guides', 4210, 4590],
      ['/subscriptions', 7980, 8060],
      ['/journal/harvest-notes', 2040, 1990],
    ],
  },
  {
    id: 'v141',
    v: 'v1.4.1',
    name: 'Faster shop pages',
    day: 10,
    when: 'Thu, Nov 12',
    sha: '9c1e07b',
    site: '+9%',
    rows: [
      ['/shop/house-espresso', 2650, 3660],
      ['/journal/grind-size', 1810, 2210],
      ['/subscriptions', 8020, 8140],
      ['/shop', 6140, 6020],
    ],
  },
  {
    id: 'v142',
    v: 'v1.4.2',
    name: 'Subscriptions redesign',
    day: 17,
    when: 'Thu, Nov 19',
    sha: '4f2a91c',
    site: '−11%',
    crit: true,
    rows: [
      ['/subscriptions', 8140, 3090],
      ['/brew-guides/pour-over', 2410, 0],
      ['/journal/harvest-notes', 1980, 1120],
      ['/shop', 6020, 6310],
    ],
  },
];

const fmt = (n) => n.toLocaleString('en-US');
const pct = (a, b) => {
  if (!a) return '+100%';
  const v = Math.round(((b - a) / a) * 100);
  return v > 0 ? `+${v}%` : v === 0 ? '0%' : `−${Math.abs(v)}%`;
};

/** A sparkline path through `vals`, in a w×h box. */
const spark = (vals, w = 120, h = 26) => {
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const pts = vals.map((v, i) => [
    (i / (vals.length - 1)) * w,
    h - 2 - ((v - lo) / (hi - lo || 1)) * (h - 4),
  ]);
  const d = pts
    .map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`)
    .join('');
  const [lx, ly] = pts[pts.length - 1];
  return `<svg class="gr-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><path d="${d}" vector-effect="non-scaling-stroke"/></svg><i class="gr-spark__end" style="--y:${((ly / h) * 100).toFixed(1)}%" aria-hidden="true"></i>`;
};

/* ── Hero: Growth for northwind.coffee, the site after its latest crawl────────────────────────────────────────────────── */

const KPIS = [
  { k: 'Clicks', v: '11.7k', d: '↑ 6%', vals: SERIES.clicks },
  { k: 'Impressions', v: '462k', d: '↓ 4%', vals: SERIES.impr, down: true },
  {
    k: 'Avg. CTR',
    v: '2.5%',
    d: '↑ 0.2 pt',
    vals: SERIES.clicks.map((c, i) => c / SERIES.impr[i]),
  },
  {
    k: 'Avg. position',
    v: '14.3',
    d: '↑ 1.8',
    vals: SERIES.impr.map((v, i) => 16 + i * 0.07 + Math.sin(i) * 0.4),
  },
];

const HERO_STAGE = `<div class="gr-hero">
  <div class="aui gr-win gr-app" role="img" aria-label="Happier Growth for northwind.coffee: Search Console totals for 28 days, site health from the crawl after the latest deploy with three critical issues, and the list of crawls and deploys.">
    <aside class="gr-side" aria-hidden="true">
      <p class="gr-side__h"><b>Growth</b>${I.plus}</p>
      <p class="gr-cap">Sites</p>
      <ul class="gr-nav">
        <li class="is-on">${site()}<span>Northwind</span><small class="gr-crit">${dot('crit')}3 critical</small></li>
        <li>${site('W')}<span>Wholesale</span><small>Weekly crawl</small></li>
        <li>${site('C')}<span>Café</span><small>No Search Console</small></li>
      </ul>
      <p class="gr-cap">Social</p>
      <ul class="gr-nav">
        <li>${I.posts}<span>Posts</span><small class="gr-warn">${dot('warn')}1 needs you</small></li>
        <li>${I.x}<span>@northwindcoffee</span><small>X</small></li>
        <li>${I.bluesky}<span>@northwind.coffee</span><small>Bluesky</small></li>
      </ul>
    </aside>
    <div class="gr-main" aria-hidden="true">
      <div class="gr-id">
        ${site()}
        <p class="gr-id__t"><b>northwind.coffee</b><small>Production · History on dev-box-2 · Search Console through Nov 29</small></p>
        ${btn('Crawl now', '', I.refresh)}<span class="gr-btn gr-btn--icon">${I.more}</span>
      </div>
      <div class="ed-seg gr-tabs"><span data-on>Overview</span><span>Audit</span><span>Growth</span></div>
      <ul class="gr-kpis">${KPIS.map(
        (k) =>
          `<li><small>${k.k}</small><b class="tnum">${k.v}<em class="${k.down ? 'is-down' : ''}">${k.d}</em></b><span class="gr-kpis__sp">${spark(k.vals)}</span></li>`,
      ).join('')}</ul>
      <div class="gr-cols">
        <section class="gr-card gr-health">
          <p class="gr-card__h"><b>Site health</b><small>Crawl after v1.4.2 · 138 pages</small></p>
          <p class="gr-health__n tnum"><b>134</b><span>/ 138 indexable</span><em>97.1%</em></p>
          <p class="gr-meter" aria-hidden="true"><i style="--w:96.4%"></i><i class="w" style="--w:1.4%"></i><i class="c" style="--w:2.2%"></i></p>
          <ul class="gr-issues">
            <li>${dot('crit')}<p><span>${path('/subscriptions')} is hidden from search</span><small><code>noindex</code> since v1.4.2</small></p></li>
            <li>${dot('crit')}<p><span>${path('/brew-guides/pour-over')} returns 404</span><small>Linked from 14 pages</small></p></li>
            <li>${dot('crit')}<p><span>${path('/journal/harvest-notes')} points its canonical away</span><small>To <code>/journal</code> since v1.4.2</small></p></li>
          </ul>
          <p class="gr-card__acts">${btn('Fix 3 critical with agent', 'solid', I.spark)}${btn('Open audit', 'quiet')}</p>
        </section>
        <section class="gr-card gr-crawls">
          <p class="gr-card__h"><b>Crawls and deploys</b><small>Each Production deploy starts a crawl</small></p>
          <ul class="gr-rows">
            <li>${I.clock}<p>Weekly crawl<small>Sun, Nov 29 · 138 pages</small></p><em class="gr-crit">${dot('crit')}3 critical</em></li>
            <li>${I.rocket}<p>After v1.4.2 deploy<small>Thu, Nov 19 · 138 pages · 4f2a91c</small></p><em class="gr-crit">${dot('crit')}+3 critical</em></li>
            <li>${I.rocket}<p>After v1.4.1 deploy<small>Thu, Nov 12 · 135 pages · 9c1e07b</small></p><em>No changes</em></li>
            <li>${I.rocket}<p>After v1.4.0 deploy<small>Thu, Nov 5 · 135 pages · 2d8b41e</small></p><em>6 pages added</em></li>
          </ul>
        </section>
      </div>
    </div>
  </div>
</div>`;

/* ── 4.1 The crawl after a deploy, compared with the one before ───────────────────────────────────────────────────────── */

const DIFF_ROWS = [
  {
    p: '/subscriptions',
    t: 'became hidden from search',
    s: 'Robots meta changed in this deploy',
    a: 'index',
    b: 'noindex',
  },
  {
    p: '/brew-guides/pour-over',
    t: 'stopped loading',
    s: 'Linked from 14 pages, still in the sitemap',
    a: '200',
    b: '404',
  },
  {
    p: '/journal/harvest-notes',
    t: 'points its canonical away',
    s: 'Search may drop it in favour of /journal',
    a: 'self',
    b: '/journal',
  },
];
const DIFF_HTML = `<div class="aui gr-win gr-diff" role="img" aria-label="The crawl after the v1.4.2 deploy of northwind.coffee compared with v1.4.1: three critical changes on /subscriptions, /brew-guides/pour-over and /journal/harvest-notes, two warnings, and a button to inspect the three pages.">
  <div class="gr-diff__h" aria-hidden="true">
    <span class="gr-diff__ic">${I.rocket}</span>
    <p><b>After the v1.4.2 deploy</b><small>Production · compared with v1.4.1 · 138 pages</small></p>
    <em class="gr-crit">${dot('crit')}3 critical</em>
  </div>
  <ul class="gr-diff__rows" aria-hidden="true">${DIFF_ROWS.map(
    (r) =>
      `<li>${dot('crit')}<p><span>${path(r.p)} ${r.t}</span><small>${r.s}</small></p><span class="gr-chg"><s>${r.a}</s>${I.chevR}<code>${r.b}</code></span></li>`,
  ).join('')}
    <li class="is-warn">${dot('warn')}<p>2 warnings<small>Title changed on ${path('/shop')} · description removed on ${path('/wholesale')}</small></p>${I.chevR}</li>
  </ul>
  <div class="gr-diff__f" aria-hidden="true">
    ${btn('Inspect 3 pages', 'line')}
    <small>Commit <code>4f2a91c</code> · crawled on dev-box-2 two minutes after the deploy</small>
  </div>
</div>`;

/* ── 4.2 TRY IT: a finding becomes a session, then a draft pull request ───────────────────────────────────────────────── */

const FIX = [
  {
    id: 'subscriptions',
    p: '/subscriptions',
    t: 'became hidden from search',
    short: 'noindex',
    facts: [
      ['Robots meta', '<s>index, follow</s> → <code>noindex</code>'],
      ['Impressions', '8,140 in the week before'],
      ['Found by', 'the crawl after v1.4.2 · <code>4f2a91c</code>'],
    ],
    session: 'Fix noindex on /subscriptions',
    tools: [
      ['Read', 'crawl diff v1.4.1 → v1.4.2'],
      ['Read', 'app/subscriptions/page.tsx'],
      ['Opened', 'draft pull request'],
    ],
    pr: {
      n: 318,
      title: 'Restore indexing on /subscriptions',
      file: 'app/subscriptions/page.tsx',
      del: 'robots: { index: false },',
      add: 'robots: { index: true },',
    },
  },
  {
    id: 'pour-over',
    p: '/brew-guides/pour-over',
    t: 'stopped loading',
    short: '404',
    facts: [
      ['Status', '<s>200</s> → <code>404</code>'],
      ['Links in', '14 pages and the sitemap'],
      ['Found by', 'the crawl after v1.4.2 · <code>4f2a91c</code>'],
    ],
    session: 'Fix 404 on /brew-guides/pour-over',
    tools: [
      ['Read', 'crawl diff v1.4.1 → v1.4.2'],
      ['Searched', 'content/guides for pour-over'],
      ['Opened', 'draft pull request'],
    ],
    pr: {
      n: 319,
      title: 'Bring back /brew-guides/pour-over after the guides move',
      file: 'next.config.ts',
      del: '',
      add: "{ source: '/brew-guides/pour-over', destination: '/journal/brew-guides/pour-over' },",
    },
  },
  {
    id: 'canonical',
    p: '/journal/harvest-notes',
    t: 'points its canonical away',
    short: 'canonical',
    facts: [
      ['Canonical', '<s>self</s> → <code>/journal</code>'],
      ['Impressions', '1,980 in the week before'],
      ['Found by', 'the crawl after v1.4.2 · <code>4f2a91c</code>'],
    ],
    session: 'Fix canonical on /journal/harvest-notes',
    tools: [
      ['Read', 'crawl diff v1.4.1 → v1.4.2'],
      ['Read', 'app/journal/[slug]/page.tsx'],
      ['Opened', 'draft pull request'],
    ],
    pr: {
      n: 320,
      title: 'Point journal post canonicals at the post',
      file: 'app/journal/[slug]/page.tsx',
      del: "alternates: { canonical: '/journal' },",
      add: 'alternates: { canonical: `/journal/${slug}` },',
    },
  },
];

const fixPane = (
  f,
  i,
) => `<div class="gr-fix__pane" data-gr-pane="${f.id}" data-done="false"${i ? ' hidden' : ''}>
  <p class="gr-fix__t">${path(f.p)} ${f.t}</p>
  <dl class="gr-fix__facts">${f.facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
  <div class="gr-fix__slot">
    <div class="gr-fix__ask">
      <button type="button" class="gr-btn gr-btn--solid" data-gr-go>${I.spark}Fix with agent</button>
      <p class="gr-cap">The agent gets</p>
      <ul class="gr-fix__gets">
        <li>${I.layers}The before-and-after crawl diff</li>
        <li>${I.rocket}Commit <code>4f2a91c</code> from the deployment receipt</li>
        <li>${I.branch}The northwind-web repository</li>
      </ul>
    </div>
    <div class="gr-fix__run" aria-live="polite">
      <p class="gr-fix__sess">${mark('claude', 16)}<b>${f.session}</b><small>northwind-web · dev-box-2</small></p>
      <ul class="gr-fix__tools">${f.tools.map(([a, b]) => `<li>${icon('circleCheck', 13)}<b>${a}</b><span>${b}</span></li>`).join('')}</ul>
      <div class="gr-pr">
        <p class="gr-pr__h">${I.branch}<b>Draft PR #${f.pr.n}</b><span>${f.pr.title}</span></p>
        <p class="gr-pr__file">${I.file}<code>${f.pr.file}</code><em class="tnum">${f.pr.del ? '+1 −1' : '+1'}</em></p>
        <pre class="gr-pr__diff">${f.pr.del ? `<del>- ${f.pr.del}</del>` : ''}<ins>+ ${f.pr.add}</ins></pre>
        <p class="gr-pr__wait">Waiting for your review. Nothing merges or deploys until you approve it.</p>
      </div>
    </div>
  </div>
</div>`;

const FIX_HTML = `<div class="ed-plate gr-stage" data-palette="moss" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
  <div class="aui gr-win gr-fix" data-gr-fix>
    <div class="gr-fix__list">
      <p class="gr-fix__lh"><b>Deploy diff</b><small>v1.4.2 compared with v1.4.1</small></p>
      <div class="gr-fix__rows" role="radiogroup" aria-label="Critical findings after v1.4.2">${FIX.map(
        (f, i) =>
          `<button type="button" role="radio" aria-checked="${i === 0}" data-gr-pick="${f.id}">${dot('crit')}<span>${path(f.p)}<small>${f.t}</small></span><em>${f.short}</em></button>`,
      ).join('')}</div>
    </div>
    <div class="gr-fix__side">${FIX.map(fixPane).join('')}</div>
  </div>
</div>`;

function mountFix(sec) {
  const root = sec.querySelector('[data-gr-fix]');
  if (!root) return;
  const picks = [...root.querySelectorAll('[data-gr-pick]')];
  const panes = [...root.querySelectorAll('[data-gr-pane]')];
  picks.forEach((b) =>
    b.addEventListener('click', () => {
      picks.forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      panes.forEach((p) => {
        p.hidden = p.dataset.grPane !== b.dataset.grPick;
      });
    }),
  );
  panes.forEach((p) =>
    p.querySelector('[data-gr-go]')?.addEventListener('click', () => {
      p.dataset.done = 'true';
    }),
  );
}

/* ── 4.3 Search Console history with deploy markers, and what each deploy did to search ───────────────────────────────── */

const CH = { w: 640, h: 220, top: 14, bottom: 22 };
const yScale = (vals, max) => (v) =>
  CH.top + (1 - v / max) * (CH.h - CH.top - CH.bottom);
const xAt = (i) => (i / (DAYS - 1)) * CH.w;
const chartPaths = () => {
  const yc = yScale(SERIES.clicks, 600);
  const yi = yScale(SERIES.impr, 24000);
  const line = (vals, y) =>
    vals
      .map((v, i) => `${i ? 'L' : 'M'}${xAt(i).toFixed(1)} ${y(v).toFixed(1)}`)
      .join('');
  const base = CH.h - CH.bottom;
  const area = `${line(SERIES.impr, yi)}L${CH.w} ${base}L0 ${base}Z`;
  return {
    clicks: line(SERIES.clicks, yc),
    impr: line(SERIES.impr, yi),
    area,
    base,
  };
};

const impactRows = (d) =>
  d.rows
    .map(([p, a, b]) => {
      const max = Math.max(...d.rows.flatMap((r) => [r[1], r[2]]));
      const c = pct(a, b);
      return `<li><code>${p}</code><span class="gr-bars" aria-hidden="true"><i style="--w:${((a / max) * 100).toFixed(1)}%"></i><i style="--w:${((b / max) * 100).toFixed(1)}%"></i></span><span class="tnum">${fmt(a)}</span><span class="tnum">${fmt(b)}</span><b class="tnum${c.startsWith('−') ? ' is-down' : ''}">${c}</b></li>`;
    })
    .join('');

const impactPanel = (
  d,
  on,
) => `<div class="gr-imp" data-gr-imp="${d.id}"${on ? '' : ' hidden'}>
  <p class="gr-imp__h"><b>${d.v} · ${d.name}</b><small>${d.when} · <code>${d.sha}</code></small></p>
  <p class="gr-imp__sub">Impressions in the 7 days before and after</p>
  <ul class="gr-imp__rows"><li class="gr-imp__th"><span>Page</span><span></span><span>Before</span><span>After</span><span>Change</span></li>${impactRows(d)}</ul>
  <p class="gr-imp__f">Site-wide impressions <b class="tnum${d.site.startsWith('−') ? ' is-down' : ''}">${d.site}</b></p>
</div>`;

const SEARCH_HTML = (() => {
  const P = chartPaths();
  const ticks = [
    [0, 'Nov 2'],
    [7, 'Nov 9'],
    [14, 'Nov 16'],
    [21, 'Nov 23'],
    [27, 'Nov 29'],
  ];
  return `<div class="ed-plate gr-stage" data-palette="moss" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
  <div class="aui gr-win gr-sc" data-gr-sc>
    <div class="gr-sc__chart">
      <div class="gr-sc__h">
        <p><b>northwind.coffee</b><small>Search Console · last 28 days</small></p>
        <ul class="gr-legend" aria-hidden="true"><li><i class="l"></i>Clicks</li><li><i class="a"></i>Impressions</li></ul>
      </div>
      <div class="gr-plot">
        <div class="gr-plot__marks" role="radiogroup" aria-label="Deploys on the chart">${DEPLOYS.map(
          (d) =>
            `<button type="button" role="radio" aria-checked="${!!d.crit}" data-gr-dep="${d.id}" style="--x:${((d.day / (DAYS - 1)) * 100).toFixed(2)}%"${d.crit ? ' data-crit' : ''}><span>${d.v}</span></button>`,
        ).join('')}</div>
        <svg class="gr-plot__svg" viewBox="0 0 ${CH.w} ${CH.h}" preserveAspectRatio="none" role="img" aria-label="Daily clicks and impressions for northwind.coffee from November 2 to November 29, with deploy markers at v1.4.0, v1.4.1 and v1.4.2. Impressions fall after v1.4.2.">
          ${[0.25, 0.5, 0.75].map((f) => `<line class="gr-plot__grid" x1="0" x2="${CH.w}" y1="${(CH.top + f * (CH.h - CH.top - CH.bottom)).toFixed(1)}" y2="${(CH.top + f * (CH.h - CH.top - CH.bottom)).toFixed(1)}" vector-effect="non-scaling-stroke"/>`).join('')}
          ${DEPLOYS.map((d) => `<line class="gr-plot__dep${d.crit ? ' is-crit' : ''}" data-gr-line="${d.id}" x1="${xAt(d.day).toFixed(1)}" x2="${xAt(d.day).toFixed(1)}" y1="0" y2="${P.base}" vector-effect="non-scaling-stroke"/>`).join('')}
          <path class="gr-plot__area" d="${P.area}"/>
          <path class="gr-plot__impr" d="${P.impr}" vector-effect="non-scaling-stroke"/>
          <path class="gr-plot__clicks" d="${P.clicks}" vector-effect="non-scaling-stroke"/>
        </svg>
        <p class="gr-plot__x" aria-hidden="true">${ticks.map(([i, t]) => `<span style="--x:${((i / (DAYS - 1)) * 100).toFixed(2)}%">${t}</span>`).join('')}</p>
      </div>
      <p class="gr-sc__f">Final data through Sun, Nov 29<span>${dot('crit')}Deploy with critical issues</span></p>
    </div>
    <div class="gr-sc__side" aria-live="polite">${DEPLOYS.map((d) => impactPanel(d, d.crit)).join('')}</div>
  </div>
</div>`;
})();

function mountSearch(sec) {
  const root = sec.querySelector('[data-gr-sc]');
  if (!root) return;
  const btns = [...root.querySelectorAll('[data-gr-dep]')];
  const panels = [...root.querySelectorAll('[data-gr-imp]')];
  const lines = [...root.querySelectorAll('[data-gr-line]')];
  const pick = (id) => {
    btns.forEach((b) =>
      b.setAttribute('aria-checked', String(b.dataset.grDep === id)),
    );
    panels.forEach((p) => {
      p.hidden = p.dataset.grImp !== id;
    });
    lines.forEach((l) => l.classList.toggle('is-on', l.dataset.grLine === id));
  };
  btns.forEach((b) => b.addEventListener('click', () => pick(b.dataset.grDep)));
  pick('v142');
}

/* ── 4.4 An agent-drafted thread, approved in place ───────────────────────────────────────────────────────────────────── */

const X_MAX = 280;
const PARTS = [
  'Subscriptions got simpler. Pick a roast and a size, choose every one, two or four weeks, and skip or pause any delivery from your account.',
  'Every bag is roasted on Monday and at your door by Thursday. Start yours: northwind.coffee/subscriptions',
];
const ring = (n) => {
  const r = 6.5;
  const c = 2 * Math.PI * r;
  return `<svg class="gr-ring" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="${r}"/><circle class="gr-ring__v" cx="8" cy="8" r="${r}" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - Math.min(n, X_MAX) / X_MAX)).toFixed(2)}"/></svg>`;
};
const postPart = (text, i) => `<li class="gr-part" data-gr-part>
  <span class="gr-av" aria-hidden="true">N</span>
  <div class="gr-part__b">
    <p class="gr-part__who"><b>Northwind</b><small>@northwindcoffee</small><span class="gr-part__n tnum"><span data-gr-ring>${ring(text.length)}</span><span><span data-gr-count>${text.length}</span>/${X_MAX}</span><i>${i + 1}/2</i></span></p>
    <p class="gr-part__txt" data-gr-text spellcheck="false">${text}</p>
    ${
      i === 0
        ? `<div class="gr-media"><div class="gr-shot" aria-hidden="true"><b>New subscriptions</b><span><i></i><i class="on"></i><i></i></span></div><p class="gr-alt"><em>${dot('ok')}ALT</em>Three Northwind bags with the new subscription sizes</p></div>`
        : ''
    }
  </div>
</li>`;

const POST_HTML = `<div class="gr-post" data-gr-post data-state="ask">
  <p class="gr-post__say">I read the v1.4.2 release notes and checked X’s limits for <b>@northwindcoffee</b>: 280 characters a post, up to 4 images. It goes out once you approve.</p>
  <div class="aui gr-win gr-card gr-approve">
    <p class="gr-approve__h">${I.lock}<span><b>Post a 2-part thread on X</b><small>${I.x}@northwindcoffee · 1 image</small></span></p>
    <ol class="gr-thread">${PARTS.map(postPart).join('')}</ol>
    <div class="gr-approve__f">
      <div class="gr-approve__ask">
        <button type="button" class="gr-btn gr-btn--line" data-gr-edit aria-pressed="false">${I.pen}<span>Edit</span></button>
        <button type="button" class="gr-btn gr-btn--solid" data-gr-pub>Publish 2 posts</button>
      </div>
      <div class="gr-approve__done" aria-live="polite">
        <p>${icon('circleCheck', 15)}<span><b>Published 2 posts on X</b><small>10:14 · from the text you approved</small></span></p>
        <button type="button" class="gr-btn gr-btn--quiet" data-gr-again>Show again</button>
      </div>
    </div>
  </div>
</div>`;

function mountPost(sec) {
  const root = sec.querySelector('[data-gr-post]');
  if (!root) return;
  const edit = root.querySelector('[data-gr-edit]');
  const texts = [...root.querySelectorAll('[data-gr-text]')];
  const setEditing = (on) => {
    edit.setAttribute('aria-pressed', String(on));
    edit.querySelector('span').textContent = on ? 'Done' : 'Edit';
    texts.forEach((t) => {
      if (on) t.setAttribute('contenteditable', 'plaintext-only');
      else t.removeAttribute('contenteditable');
    });
    if (on) texts[0].focus();
  };
  texts.forEach((t) =>
    t.addEventListener('input', () => {
      const part = t.closest('[data-gr-part]');
      const n = [...t.textContent].length;
      part.querySelector('[data-gr-count]').textContent = String(n);
      part.querySelector('[data-gr-ring]').innerHTML = ring(n);
      part.toggleAttribute('data-over', n > X_MAX);
      const over = root.querySelector('[data-over]');
      root.querySelector('[data-gr-pub]').disabled = !!over;
    }),
  );
  edit.addEventListener('click', () =>
    setEditing(edit.getAttribute('aria-pressed') !== 'true'),
  );
  root.querySelector('[data-gr-pub]').addEventListener('click', () => {
    setEditing(false);
    root.dataset.state = 'done';
  });
  root.querySelector('[data-gr-again]').addEventListener('click', () => {
    root.dataset.state = 'ask';
  });
}

/* ── 4.5 The queue: what goes out, when, and what came back ───────────────────────────────────────────────────────────── */

const TIMES = ['Wed, 9:00', 'Wed, 13:00', 'Thu, 9:00'];
const QUEUE_HTML = `<div class="aui gr-win gr-queue" data-gr-queue>
  <div class="gr-queue__h">
    <p><b>Social</b><small>What your agents post, when it goes out, and what comes back</small></p>
  </div>
  <div class="ed-seg gr-queue__tabs" role="tablist" aria-label="Posts">
    <button type="button" role="tab" aria-selected="true" data-gr-tab="queue">Queue <i class="tnum">2</i></button>
    <button type="button" role="tab" aria-selected="false" data-gr-tab="published">Published</button>
    <button type="button" role="tab" aria-selected="false" data-gr-tab="replies">Replies <i class="tnum">2</i></button>
  </div>
  <div class="gr-queue__body">
    <div role="tabpanel" data-gr-panel="queue">
      <p class="gr-group">Tomorrow <small>Wed, Dec 3</small></p>
      <article class="gr-qcard" data-gr-sched data-state="on">
        <p class="gr-qcard__who">${I.x}<b>@northwindcoffee</b><span class="gr-chip">3 posts</span><small class="tnum">${I.cal}<span data-gr-time>Wed, 9:00</span></small></p>
        <p class="gr-qcard__txt">Subscriptions got simpler. Pick a roast and a size, choose every one, two or four weeks…</p>
        <p class="gr-qcard__media" aria-hidden="true"><i class="gr-thumb gr-thumb--rel"></i><i class="gr-thumb gr-thumb--vid"></i></p>
        <div class="gr-qcard__acts">
          <div class="gr-qcard__on">
            <button type="button" class="gr-btn gr-btn--line" data-gr-resched aria-expanded="false">Reschedule</button>
            <button type="button" class="gr-btn gr-btn--quiet" data-gr-cancel>Cancel post</button>
          </div>
          <div class="ed-seg gr-qcard__times" role="radiogroup" aria-label="New time" hidden>${TIMES.map(
            (t, i) =>
              `<button type="button" role="radio" aria-checked="${i === 0}" data-gr-t="${t}">${t}</button>`,
          ).join('')}</div>
          <p class="gr-qcard__off">Cancelled. It will not post.<button type="button" class="gr-btn gr-btn--quiet" data-gr-undo>Undo</button></p>
        </div>
      </article>
      <p class="gr-group">Next week <small>Thu, Dec 10</small></p>
      <article class="gr-qcard">
        <p class="gr-qcard__who">${I.bluesky}<b>@northwind.coffee</b><small class="tnum">${I.cal}Thu, 14:00</small></p>
        <p class="gr-qcard__txt">New pour-over guide: 15 grams, 250 of water, three minutes, and why the bloom matters.</p>
      </article>
    </div>
    <div role="tabpanel" data-gr-panel="published" hidden>
      <p class="gr-group">This week</p>
      <article class="gr-qcard">
        <p class="gr-qcard__who">${I.x}<b>@northwindcoffee</b><small class="tnum">Mon, Nov 30, 14:02</small></p>
        <p class="gr-qcard__txt">This week’s single origin: a washed Ethiopia from Guji, with peach and black tea. Roasting Monday.</p>
        <p class="gr-qcard__link">View on X${I.ext}</p>
      </article>
      <article class="gr-qcard">
        <p class="gr-qcard__who">${I.linkedin}<b>Northwind Coffee</b><small class="tnum">Fri, Nov 27, 8:30</small></p>
        <p class="gr-qcard__txt">What we learned shipping 4,000 subscriptions a month from one small roastery.</p>
        <p class="gr-qcard__link">View on LinkedIn${I.ext}</p>
      </article>
    </div>
    <div role="tabpanel" data-gr-panel="replies" hidden>
      <p class="gr-group">To “Subscriptions got simpler”</p>
      <article class="gr-qcard">
        <p class="gr-qcard__who">${I.bluesky}<b>@mira.bsky.social</b><small class="tnum">2 h</small></p>
        <p class="gr-qcard__txt">Can I switch roasts between deliveries, or only when I skip one?</p>
        <p class="gr-qcard__acts">${btn('Draft reply with agent', 'line', I.reply)}</p>
      </article>
      <article class="gr-qcard">
        <p class="gr-qcard__who">${I.x}<b>@tomasz_brews</b><small class="tnum">5 h</small></p>
        <p class="gr-qcard__txt">Skipping a week from the app is exactly what I needed over the holidays.</p>
        <p class="gr-qcard__acts">${btn('Draft reply with agent', 'line', I.reply)}</p>
      </article>
    </div>
  </div>
</div>`;

function mountQueue(sec) {
  const root = sec.querySelector('[data-gr-queue]');
  if (!root) return;
  const tabs = [...root.querySelectorAll('[data-gr-tab]')];
  const panels = [...root.querySelectorAll('[data-gr-panel]')];
  tabs.forEach((t) =>
    t.addEventListener('click', () => {
      tabs.forEach((x) => x.setAttribute('aria-selected', String(x === t)));
      panels.forEach((p) => {
        p.hidden = p.dataset.grPanel !== t.dataset.grTab;
      });
    }),
  );
  const card = root.querySelector('[data-gr-sched]');
  if (!card) return;
  const re = card.querySelector('[data-gr-resched]');
  const times = card.querySelector('.gr-qcard__times');
  const timeEl = card.querySelector('[data-gr-time]');
  re.addEventListener('click', () => {
    const open = re.getAttribute('aria-expanded') !== 'true';
    re.setAttribute('aria-expanded', String(open));
    times.hidden = !open;
  });
  times.querySelectorAll('[data-gr-t]').forEach((b) =>
    b.addEventListener('click', () => {
      times
        .querySelectorAll('[data-gr-t]')
        .forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      timeEl.textContent = b.dataset.grT;
      times.hidden = true;
      re.setAttribute('aria-expanded', 'false');
    }),
  );
  card.querySelector('[data-gr-cancel]').addEventListener('click', () => {
    times.hidden = true;
    re.setAttribute('aria-expanded', 'false');
    card.dataset.state = 'off';
  });
  card.querySelector('[data-gr-undo]').addEventListener('click', () => {
    card.dataset.state = 'on';
  });
}

/* ── Speed and Core Web Vitals: one route next to v1.4.2, read from three labelled sources. Field is the Chrome UX Report,
   real visitors are first-party browser RUM from Happier Telemetry, Lab is a three-run local Lighthouse median. Lab has no
   interactions, so its third row is Total Blocking Time, never INP. Every source has the same three rows, so switching
   keeps the window's height. Values are a seeded example. ────────────────────────────────────────────────────────── */
const CWV = [
  { id: 'field', label: 'Field', tag: 'CrUX', src: 'Chrome UX Report · p75 of real Chrome visits, 28 days',
    rows: [['LCP', '2.1 s', '3.4 s', 'warn'], ['CLS', '0.04', '0.05', 'ok'], ['INP', '160 ms', '180 ms', 'ok']] },
  { id: 'rum', label: 'Real visitors', tag: 'RUM', src: 'Happier Telemetry in your site · p75, 7 days each side',
    rows: [['LCP', '2.0 s', '3.6 s', 'warn'], ['CLS', '0.03', '0.04', 'ok'], ['INP', '150 ms', '170 ms', 'ok']] },
  { id: 'lab', label: 'Lab', tag: 'Lighthouse', src: 'Local Lighthouse on vps-ams · median of 3 runs, mobile',
    rows: [['LCP', '2.4 s', '4.3 s', 'crit'], ['CLS', '0.02', '0.02', 'ok'], ['TBT', '120 ms', '340 ms', 'warn']] },
];
const CWV_WORD = { ok: 'Good', warn: 'Needs work', crit: 'Poor' };
const cwvRows = (c, on) => `<ul class="gr-cwv__rows" data-gr-cwv="${c.id}"${on ? '' : ' hidden'}>${c.rows
  .map(([m, a, b, tone]) => `<li><b>${m}</b><span class="tnum">${a}</span><span class="tnum">${b}</span><em class="gr-cwv__st gr-cwv__st--${tone}">${dot(tone)}${CWV_WORD[tone]}</em></li>`)
  .join('')}</ul>`;
const CWV_HTML = `<div class="aui gr-win gr-cwv" data-gr-cwvw>
  <p class="gr-cwv__h"><span class="gr-site" aria-hidden="true">N</span><span><b class="gr-path">/subscriptions</b><small>northwind.coffee · after v1.4.2, Nov 19</small></span></p>
  <div class="ed-seg gr-cwv__seg" role="radiogroup" aria-label="Source">${CWV.map((c, i) => `<button type="button" role="radio" data-gr-src="${c.id}" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${c.label}<span class="gr-cwv__tag"> (${c.tag})</span></button>`).join('')}</div>
  <p class="gr-cwv__src ed-reserve"><span aria-live="polite" data-gr-srcl>${CWV[0].src}</span>${CWV.map((c) => `<span class="ed-ghost" aria-hidden="true">${c.src}</span>`).join('')}</p>
  <p class="gr-cwv__th" aria-hidden="true"><span></span><span>v1.4.1</span><span>v1.4.2</span><span></span></p>
  ${CWV.map((c, i) => cwvRows(c, i === 0)).join('')}
  <p class="gr-cwv__f"><small>Route and release attached</small><span class="gr-btn">Open in a session</span></p>
</div>`;

function mountCwv(sec) {
  const root = sec.querySelector('[data-gr-cwvw]');
  if (!root) return;
  const btns = [...root.querySelectorAll('[data-gr-src]')];
  const src = root.querySelector('[data-gr-srcl]');
  const pick = (b) => {
    btns.forEach((x) => { const on = x === b; x.setAttribute('aria-checked', String(on)); x.tabIndex = on ? 0 : -1; });
    root.querySelectorAll('[data-gr-cwv]').forEach((u) => { u.hidden = u.dataset.grCwv !== b.dataset.grSrc; });
    src.textContent = CWV.find((c) => c.id === b.dataset.grSrc).src;
  };
  btns.forEach((b, i) => {
    b.addEventListener('click', () => pick(b));
    b.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return;
      e.preventDefault(); const nb = btns[(i + d + btns.length) % btns.length]; pick(nb); nb.focus();
    });
  });
}

/* ── Page ─────────────────────────────────────────────────────────────────────────────────────────────────────────── */

const spot = ({ id, eyebrow, title, text, points, fig, flip = false, links = [] }) =>
  `<div class="ed-spot${flip ? ' ed-spot--flip' : ''} gr-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">${eyebrow}</p><h3 id="${id}-h">${title}</h3><p>${text}</p>${
    points?.length
      ? `<ul class="ed-spot__pts">${points.map((t) => `<li>${t}</li>`).join('')}</ul>`
      : ''
  }${
    links.length
      ? `<p class="gr-links">${links.map(([href, label]) => `<a class="ed-quiet" href="${href}">${label} <span class="arrow" aria-hidden="true">→</span></a>`).join('')}</p>`
      : ''
  }</div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage gr-stage" data-palette="moss" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${fig}</div></figure></div>`;

export default {
  hero: {
    layout: 'center',
    title: 'Catch SEO regressions after deploys and publish with approval',
    lede: 'Crawl a linked site on demand or after a supported deploy. Track Search Console history against deploys, reuse saved keyword priorities in matched sessions, and approve agent-drafted social posts before they publish.',
    stage: HERO_STAGE,
    cap: 'Growth for northwind.coffee: 28 days of Search Console, the crawl after the latest deploy, and what it found.',
    disc: '0.5,0.12,1.15',
  },
  sections: [
    {
      type: 'custom',
      id: 'deploy-crawls',
      label: 'Post-deploy SEO crawls',
      html: spot({
        id: 'deploy-crawls',
        eyebrow: 'AFTER DEPLOY',
        title: 'Post-deploy SEO crawls that catch mistakes early',
        text: 'Link a site to a deployment Environment to run a crawl after a successful supported deploy. Happier checks status codes, accidental <code>noindex</code> tags, broken canonicals, missing titles or H1s, Open Graph cards, JSON-LD and <code>robots.txt</code> rules including AI search bots.',
        points: [
          'Use your own Machine or Happier Cloud to crawl a site, following <code>robots.txt</code>',
          'Publish an IndexNow key to submit changed URLs after deploy and keep the provider receipts. Happier Cloud verifies the key file before submitting for a Cloud-placed site',
          'Critical regressions land in your Inbox to inspect, hand to an agent, or pair with our <a href="/tools">free SEO &amp; GEO tools</a>',
        ],
        fig: DIFF_HTML,
      }),
    },
    {
      type: 'custom',
      id: 'fix-with-agent',
      eyebrow: 'TRY IT',
      title: 'Turn an SEO regression into a draft pull request',
      lede: 'Instead of filing a ticket and copying URLs by hand, hand a critical regression straight to your coding agent. The agent sees the before-and-after crawl diff, the commit SHA from the deployment receipt, and your repository context, then opens a draft pull request for you to review. Nothing merges or deploys without your approval.',
      html: FIX_HTML,
      mount: mountFix,
    },
    {
      type: 'custom',
      id: 'search-console',
      eyebrow: 'SEARCH CONSOLE',
      title: 'Search Console history aligned with your releases',
      lede: 'Connect Google Search Console with Google sign-in, or use a service account JSON key for a team or CI setup. Machine-placed sites sync final daily totals, top queries and pages into local SQLite; Cloud-placed sites keep syncing while your Machines are offline once you opt in. Filter Overview and deploy Search impact by country. Happier notifies you when clicks drop across finalized Search Console reporting windows. Inspect rendered page and structured-data issues, Open Graph previews, keyword maps and cannibalization, connect organic, AI, social and campaign attribution, and turn on the opt-in SEO deploy-impact learning workflow to save editable takeaways after releases.',
      html: SEARCH_HTML,
      mount: mountSearch,
    },
    {
      type: 'custom',
      id: 'speed-cwv',
      label: 'Page speed and Core Web Vitals',
      html: spot({
        id: 'speed-cwv',
        eyebrow: 'SPEED',
        title: 'Page speed and Core Web Vitals beside every deploy',
        text: 'See whether real visits slowed down, reproduce the change in a lab run, and hand the affected route and release to an agent.',
        points: [
          'Inspect Chrome UX Report field history, first-party browser RUM from Happier Telemetry, and lab runs (a three-run local Lighthouse median on your Machine or PageSpeed Insights) on one route view, with each source clearly labelled.',
          'Compare speed readings next to your deploy markers so you can spot an LCP regression on a landing page and open a coding Session with the URL and release context attached.',
          'Run local Lighthouse and first-party RUM on your own Machine and collector, or use hosted Analytics allowances on Happier Cloud when you do not want to run a collector yourself.',
          'Move a site to Happier Cloud to reopen saved Speed history and request fresh PageSpeed Insights and CrUX measurements with the original Machine offline. Fresh measurements use the configured provider and your Account allowance.',
        ],
        links: [['/features/insights', 'See Product Analytics']],
        fig: CWV_HTML,
      }),
      mount: mountCwv,
    },
    {
      type: 'custom',
      id: 'social-approval',
      label: 'Agent-drafted social posts',
      html: spot({
        id: 'social-approval',
        eyebrow: 'SOCIAL POSTS',
        title: 'Agent-drafted social posts, approved by you',
        text: 'Ask an agent to write a launch thread or update from a recent release. Before drafting, the agent reads the target platform’s character limits, media rules, and thread support, then presents an in-place preview card with media thumbnails, alt-text status, and character rings. Every outward post waits for your explicit approval, and if a network timeout leaves a post’s status uncertain, Happier tells you honestly instead of retrying and double-posting.',
        points: [
          'You see the exact account, text, images and alt text you are approving',
          'Press Edit to change the words; the rings count as you type',
          'Make the image in Happier Design and Send to Social: a new post opens with the image and its alt text attached',
          'Posts you haven’t sent wait as drafts on all your devices; turn on weekly proposals and an agent adds a few marked ideas for you to edit, schedule or delete',
          'Review editable weekly takeaways before drafting your next posts, including visits from tagged links when Site Analytics is configured. On Always-On Cloud, the report can run while your Machines are offline',
          'Instagram, Threads and Facebook images publish when the post is scheduled from Home, which gives each one a short-lived public link',
        ],
        fig: POST_HTML,
        flip: true,
      }),
      mount: mountPost,
    },
    {
      type: 'custom',
      id: 'social-queue',
      label: 'Scheduled posts',
      html: spot({
        id: 'social-queue',
        eyebrow: 'SCHEDULE',
        title: 'Schedule posts across your connected accounts',
        text: 'Connect Bluesky with an app password, or X and LinkedIn with your own developer app. Review, edit or cancel queued posts and triage replies under the same approvals. Posts go out from your chosen machine or, if you opt in for a Cloud-placed site, from Home while every machine is offline, once you allow it to read the approved post and media and use a consented publishing credential.',
        points: [
          'Review each account’s copy together and approve one scheduled time for the group',
          'Machine schedules show a missed post when their machine sleeps; Cloud schedules run on Home',
          'Open Side Chat on any scheduled post to revise its copy in place, or reuse evergreen posts; updated posts still wait for your confirmation before they go out.',
        ],
        fig: QUEUE_HTML,
      }),
      mount: mountQueue,
    },
    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'FAQ',
      title: 'Questions about Happier Growth',
      items: [
        [
          'Where is my SEO crawl and Search Console history stored?',
          'Machine-placed sites keep history in local SQLite on the chosen machine with import and export. Cloud-placed sites keep hosted crawl and consented Search Console history in Home’s encrypted Growth store, preserving history through moves so deploy-triggered crawls and Search Console sync keep running while your machines are offline, with remaining allowance and partial results shown clearly. On a Home you run yourself, private consent for scheduled Search Console sync needs a private Broker.',
        ],
        [
          'Which social platforms are supported and what credentials do they need?',
          'Growth supports Bluesky, X, LinkedIn, Instagram professional accounts, Facebook Pages, Threads, Mastodon, and Dev.to. Credential setup, media rules, and Machine vs Cloud scheduling vary by platform and your account tier.',
        ],
        [
          'Can an agent publish a social post without asking me?',
          'Outward posts, replies, and schedules default to Ask, showing the exact account, text, media, and time before anything goes out. You can configure scoped Allow rules where you want them; scheduled posts run once at their approved time using that saved consent.',
        ],
        [
          'What happens if my computer is offline when a scheduled post is due?',
          'A post scheduled on that machine is marked Missed and never publishes late by surprise. You can post it immediately or reschedule it. For a Cloud-placed site, you can explicitly opt in to Cloud publishing so Home runs the approved schedule while your machines are offline.',
        ],
        [
          'Can I use Growth for a site that is not deployed through Happier?',
          'Yes. You can add any site URL, run manual or scheduled crawls, audit pages, and sync Search Console history even if you deploy elsewhere. Optional DataForSEO credentials enable keyword volume and backlink checks. From the Site’s Keywords tab, approve a paid competitor comparison and add suggested terms to an attached list without another paid request. You can also approve a broken-backlink check and review suggested 301 destinations before changing your site, or measure in how many AI answers to your questions your site appears.',
        ],
      ],
    },
  ],
  close: {
    title: 'Ship it, check it, then tell people about it.',
    text: 'Join the Happier 0.3 Alpha to crawl your site after every deploy, see search history beside your releases, and publish only the posts you approve.',
  },
};
