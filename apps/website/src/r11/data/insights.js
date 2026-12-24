// Round 19 · Happier Insights (/features/insights), lane R19-PAGES-P3.
// Product truth: .project/plans/2026-12-02-native-analytics/PLAN.md (flows F1–F5: Product events on an Environment,
// browser and server ingest with a cookieless daily visitor hash, the Insights rail destination and the Environment
// Product tab, Live now over the last 30 minutes, trends with deploy markers from deployment receipts, click-to-filter
// breakdowns, ordered funnels per Environment, and the live release compared with the one before it on equal windows),
// packages/plugins/telemetry (analytics store: SQLite by default, optional single-node ClickHouse) and the UI under
// apps/ui/sources/components/projects/deployments/productAnalytics/ (labels from deploymentTelemetryTranslations.shared.ts).
// Approved lab: .happier/design-lab/native-analytics-1202/. Copy: R19 copy deck § 3.
// Every demo draws one fictional app (northwind-web, a coffee roaster's shop) so the page reads as one story: the
// v1.4.2 release went out 14 minutes ago and broke postcodes with a space at checkout.
import { icon, mark, say, state, tools } from '../engines/aui.js';
import { reserveHTML } from '../engines/reserve.js';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const SVG = (d, s = 14, w = 1.9) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  plus: SVG('<path d="M12 5v14M5 12h14"/>', 13, 2),
  x: SVG('<path d="M6 6l12 12M18 6 6 18"/>', 12, 2.2),
  check: SVG('<path d="m5 12.5 4.5 4.5L19 7.5"/>', 13, 2.4),
  up: SVG('<path d="M12 19V5M6 11l6-6 6 6"/>', 11, 2.4),
  down: SVG('<path d="M12 5v14M6 13l6 6 6-6"/>', 11, 2.4),
  arrow: SVG('<path d="M5 12h14M13 6l6 6-6 6"/>', 12, 2.2),
  tag: SVG(
    '<path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3-8.7 8.7z"/><circle cx="8" cy="8" r="1.3"/>',
    13,
  ),
  chevD: SVG('<path d="m6 9.5 6 6 6-6"/>', 12, 2),
  db: SVG(
    '<ellipse cx="12" cy="6" rx="7.5" ry="3"/><path d="M4.5 6v12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3"/>',
    18,
    1.7,
  ),
  grid: SVG(
    '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
    18,
    1.7,
  ),
};
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const short = (n) =>
  n >= 1000
    ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}<small>k</small>`
    : fmt(n);
const pct = (n, d = 1) => `${n.toFixed(d)}%`;
const reduced = () =>
  typeof matchMedia === 'function' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Runs `fn` every `ms` only while `el` is on screen (and never under reduced motion). */
function whileVisible(el, ms, fn) {
  if (reduced() || typeof IntersectionObserver !== 'function') return;
  let t = 0;
  new IntersectionObserver(([e]) => {
    clearInterval(t);
    if (e.isIntersecting) t = setInterval(fn, ms);
  }).observe(el);
}

/* ── Series: a deterministic week of hourly traffic (Thu 26 Nov 00:00 → Wed 2 Dec 15:00, "now" is 15:16) ───────────── */
const noise = (i, k = 1) => {
  const x = Math.sin(i * 12.9898 * k + 78.233) * 43758.5453;
  return x - Math.floor(x) - 0.5;
};
const HOURS = 6 * 24 + 16; // 160 hourly buckets up to Wed 15:00
const DAYS = [
  'Thu 26',
  'Fri 27',
  'Sat 28',
  'Sun 29',
  'Mon 30',
  'Tue 1',
  'Wed 2',
];
const shape = (i) => {
  const day = Math.floor(i / 24);
  const hr = i % 24;
  const wk = day === 2 || day === 3 ? 0.66 : 1;
  const evening = Math.exp(-((hr - 20) ** 2) / 8) * 0.28; // coffee orders after work
  return wk * (0.16 + 0.84 * Math.exp(-((hr - 13.5) ** 2) / 15) + evening);
};
const SERIES = {
  visitors: Array.from(
    { length: HOURS },
    (_, i) => 520 * shape(i) * (1 + noise(i) * 0.12) + 22,
  ),
  pageviews: Array.from(
    { length: HOURS },
    (_, i) => 2350 * shape(i) * (1 + noise(i, 2) * 0.14) + 90,
  ),
  bounce: Array.from(
    { length: HOURS },
    (_, i) => 41.3 + noise(i, 3) * 5 + (shape(i) < 0.3 ? 3 : 0),
  ),
  conversion: Array.from({ length: HOURS }, (_, i) => 4.5 + noise(i, 4) * 0.12 + 0.18 * Math.sin(i / 3.7) + (i > 4 * 24 + 11 ? 0.18 : -0.06) - (shape(i) < 0.3 ? 0.25 : 0)),
};
const PREV = Array.from(
  { length: HOURS },
  (_, i) => 505 * shape(i) * (1 + noise(i, 7) * 0.12) + 20,
);
// Deploy receipts on the week (hour index of the boundary).
const DEPLOYS = [
  { v: 'v1.3.9', at: 1 * 24 + 10.5 },
  { v: 'v1.4.1', at: 4 * 24 + 11.3 },
  { v: 'v1.4.2', at: HOURS - 1 + 2 / 60, live: true },
];

/* A chart is an SVG (lines, area, hairlines; non-scaling strokes) with HTML labels laid over it by percentage. */
const VW = 1000;
const VH = 260;
// Three gridlines on round values: the top is three equal round steps (100, 200, 250, 300, 500 × 10^k).
function niceMax(max) {
  const raw = max / 3;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 3, 5, 10].map((m) => m * p).find((v) => v >= raw);
  return step * 3;
}
function scale(pts, { min = 0, max } = {}) {
  const hi = max ?? niceMax(Math.max(...pts) * 1.08);
  const x = (i) => (i / (pts.length - 1)) * VW;
  const y = (v) => VH - ((v - min) / (hi - min)) * (VH - 8);
  return { hi, x, y };
}
function paths(pts, opts) {
  const { x, y, hi } = scale(pts, opts);
  // A gentle monotone-ish curve: midpoints as control points.
  let line = `M${x(0).toFixed(1)},${y(pts[0]).toFixed(1)}`;
  for (let i = 1; i < pts.length; i += 1) {
    const cx = ((x(i - 1) + x(i)) / 2).toFixed(1);
    line += `C${cx},${y(pts[i - 1]).toFixed(1)} ${cx},${y(pts[i]).toFixed(1)} ${x(i).toFixed(1)},${y(pts[i]).toFixed(1)}`;
  }
  return { line, area: `${line}L${VW},${VH}L0,${VH}Z`, hi };
}
const yLabel = (v, unit) => (unit === '%' ? `${+v.toFixed(1)}%` : fmt(v));
function yTicks(hi, min, unit) {
  const out = [];
  for (let k = 1; k <= 3; k += 1) {
    const v = min + ((hi - min) * k) / 3;
    out.push({
      v,
      top: 100 - ((((v - min) / (hi - min)) * (VH - 8)) / VH) * 100,
      label: yLabel(v, unit),
    });
  }
  return out;
}

/* ── Hero: the Product tab of an Environment, KPIs over a week of traffic with every deploy marked ─────────────────── */
const KPIS = [
  {
    id: 'visitors',
    label: 'Unique visitors',
    value: '41.2',
    unit: 'k',
    delta: '+1.9%',
    dir: 'up',
    per: 'per hour',
  },
  {
    id: 'pageviews',
    label: 'Pageviews',
    value: '186',
    unit: 'k',
    delta: '+1.8%',
    dir: 'up',
    per: 'per hour',
  },
  {
    id: 'bounce',
    label: 'Bounce rate',
    value: '41.3',
    unit: '%',
    delta: '−0.2 pts',
    dir: 'down',
    per: 'per hour',
    min: 30,
  },
  {
    id: 'conversion',
    label: 'Conversion rate',
    value: '4.6',
    unit: '%',
    delta: 'No change',
    dir: '',
    per: 'per hour',
    min: 3,
  },
];
const kpiSpark = (pts) => {
  const daily = DAYS.map(
    (_, d) =>
      pts.slice(d * 24, d * 24 + 24).reduce((a, b) => a + b, 0) /
      Math.min(24, pts.length - d * 24 || 1),
  );
  const lo = Math.min(...daily);
  const hi = Math.max(...daily);
  const d = daily
    .map(
      (v, i) =>
        `${i ? 'L' : 'M'}${((i / (daily.length - 1)) * 64).toFixed(1)},${(22 - ((v - lo) / (hi - lo || 1)) * 18).toFixed(1)}`,
    )
    .join('');
  return `<svg class="ins-kpi__spark" viewBox="0 0 64 24" aria-hidden="true"><path d="${d}"/></svg>`;
};
const CHART_SETS = Object.fromEntries(
  KPIS.map((k) => {
    const unit = k.unit === '%' ? '%' : '';
    const min = k.min ?? 0;
    const p = paths(SERIES[k.id], { min });
    const prev =
      k.id === 'visitors' ? paths(PREV, { min, max: p.hi }).line : '';
    return [
      k.id,
      {
        ...p,
        prev,
        ticks: yTicks(p.hi, min, unit),
        label: `${k.label} · ${k.per}`,
      },
    ];
  }),
);
const xPct = (h) => ((h / (HOURS - 1)) * 100).toFixed(2);
function trendChart({ id, set, deploys, tagsAs = 'span', aria }) {
  const gid = `${id}-g`;
  return `<div class="ins-chart" role="img" aria-label="${esc(aria)}">
    <svg viewBox="0 0 ${VW} ${VH}" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--azure);stop-opacity:.26"/><stop offset="1" style="stop-color:var(--azure);stop-opacity:0"/></linearGradient></defs>
      ${set.ticks.map((t) => `<line class="ins-chart__grid" x1="0" x2="${VW}" y1="${((t.top / 100) * VH).toFixed(1)}" y2="${((t.top / 100) * VH).toFixed(1)}"/>`).join('')}
      ${deploys.map((d) => `<line class="ins-chart__hair${d.live ? ' is-live' : ''}" x1="${((d.at / (HOURS - 1)) * VW).toFixed(1)}" x2="${((d.at / (HOURS - 1)) * VW).toFixed(1)}" y1="0" y2="${VH}"/>`).join('')}
      <path class="ins-chart__prev" data-prev d="${set.prev}"/>
      <path class="ins-chart__area" data-area d="${set.area}" fill="url(#${gid})"/>
      <path class="ins-chart__line" data-line d="${set.line}"/>
    </svg>
    <div class="ins-chart__y" data-y>${set.ticks.map((t) => `<span style="top:${t.top.toFixed(1)}%">${t.label}</span>`).join('')}</div>
    <div class="ins-chart__tags">${deploys
      .map((d) => {
        const inner = `${d.live ? '<i></i>' : ''}${d.v}`;
        const cls = `ins-tag${d.live ? ' is-live' : ''}${d.hideNarrow ? ' ins-hide-n' : ''}`;
        return tagsAs === 'button' && d.live
          ? `<button type="button" class="${cls}" style="--x:${xPct(d.at)}%" data-ins-compare aria-pressed="false" aria-label="Compare ${d.v} with the release before">${inner}</button>`
          : `<span class="${cls}" style="--x:${xPct(d.at)}%">${inner}</span>`;
      })
      .join('')}</div>
    <div class="ins-chart__x" aria-hidden="true">${DAYS.map((d, i) => `<span style="left:${xPct(i === DAYS.length - 1 ? i * 24 + 7 : i * 24 + 12)}%"${i % 2 ? ' class="ins-hide-n"' : ''}>${d}</span>`).join('')}</div>
  </div>`;
}

const HERO_HTML = `<div class="aui ins-win ins-hero" data-ins-hero>
  <div class="ins-win__top">
    <p class="ins-env"><b>northwind-web</b><span>Production</span><span class="ins-hide-n">· v1.4.2 deployed 14 min ago</span></p>
    <p class="ins-live"><i></i><b>142</b> live now</p>
    <div class="ed-seg ins-win__range" aria-hidden="true"><span>24 h</span><span data-on>7 d</span><span class="ins-hide-n">30 d</span></div>
  </div>
  <div class="ins-kpis" role="tablist" aria-label="Metric on the chart">${KPIS.map(
    (
      k,
      i,
    ) => `<button type="button" role="tab" class="ins-kpi" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-kpi="${k.id}">
      <span class="ins-kpi__l">${k.label}</span>
      <span class="ins-kpi__v"><b>${k.value}<small>${k.unit}</small></b>${kpiSpark(SERIES[k.id])}</span>
      <span class="ins-kpi__d">${k.dir ? I[k.dir] : ''}${k.delta}<span class="ins-hide-n"> vs previous 7 d</span></span>
    </button>`,
  ).join('')}</div>
  <div class="ins-chart__head"><span class="ins-legend"><i></i><span data-chart-label>${CHART_SETS.visitors.label}</span></span><span class="ins-legend ins-legend--deploy ins-hide-n"><i></i>Deploy</span><span class="ins-legend ins-legend--prev ins-hide-n" data-prev-legend><i></i>Previous 7 d</span></div>
  ${trendChart({ id: 'ins-hero', set: CHART_SETS.visitors, deploys: DEPLOYS.map((d, i) => ({ ...d, hideNarrow: i === 0 })), aria: 'Unique visitors per hour over the last 7 days, with the v1.3.9, v1.4.1 and v1.4.2 deploys marked on the chart.' })}
</div>`;

function mountHero(stage) {
  const root = stage.querySelector('[data-ins-hero]');
  if (!root) return;
  const tabs = [...root.querySelectorAll('[data-kpi]')];
  const line = root.querySelector('[data-line]');
  const area = root.querySelector('[data-area]');
  const prev = root.querySelector('[data-prev]');
  const yBox = root.querySelector('[data-y]');
  const label = root.querySelector('[data-chart-label]');
  const prevLegend = root.querySelector('[data-prev-legend]');
  const select = (btn, focus) => {
    const set = CHART_SETS[btn.dataset.kpi];
    tabs.forEach((b) => {
      const on = b === btn;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    line.setAttribute('d', set.line);
    area.setAttribute('d', set.area);
    prev.setAttribute('d', set.prev || 'M0,0');
    prev.style.opacity = set.prev ? '' : '0';
    if (prevLegend) prevLegend.hidden = !set.prev;
    yBox.innerHTML = set.ticks
      .map((t) => `<span style="top:${t.top.toFixed(1)}%">${t.label}</span>`)
      .join('');
    label.textContent = set.label;
    if (focus) btn.focus();
  };
  tabs.forEach((b, i) => {
    b.addEventListener('click', () => select(b, false));
    b.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      select(tabs[(i + d + tabs.length) % tabs.length], true);
    });
  });
}

/* ── 3.1 Live now: the last 30 minutes in one-minute bars, pushed as events arrive; a page row filters the numbers ── */
const LIVE_BARS = Array.from(
  { length: 30 },
  (_, i) =>
    30 + Math.round(9 * Math.sin(i / 3.1) + noise(i, 9) * 14 + i * 0.35),
);
const LIVE_PAGES = [
  ['/', 41],
  ['/pricing', 33],
  ['/shop/house-espresso', 26],
  ['/blog/cold-brew-at-home', 19],
  ['/checkout', 12],
];
const LIVE_IN = [
  ['google.com', 38],
  ['Direct', 34],
  ['instagram.com', 21],
  ['reddit.com', 9],
];
const LIVE_TOTAL = 142;
const liveRow = ([name, n], i, rows, attr) => {
  const w = (n / rows[0][1]) * 100;
  return `<li><button type="button" class="ins-row" ${attr}="${esc(name)}" aria-pressed="false" style="--w:${w.toFixed(1)}%"><span class="ins-row__n">${esc(name)}</span><span class="ins-row__c tnum" data-c>${n}</span></button></li>`;
};
const LIVE_HTML = `<div class="aui ins-win ins-live-card" data-ins-live>
  <div class="ins-win__top">
    <p class="ins-env"><b>Live now</b><span>northwind-web · last 30 min</span></p>
    <p class="ins-filterline" data-pill-line aria-live="polite"></p>
  </div>
  <div class="ins-live__nums">
    <p><b class="tnum" data-live-n>${LIVE_TOTAL}</b><span>active visitors</span></p>
    <p><b class="tnum" data-live-epm>38</b><span>events/min</span></p>
    <p class="ins-live__last"><i></i><span data-live-last>last event 2 s ago</span></p>
  </div>
  <div class="ins-bars" aria-hidden="true">${LIVE_BARS.map((v) => `<i style="--h:${((v / (Math.max(...LIVE_BARS) * 1.12)) * 100).toFixed(1)}"></i>`).join('')}</div>
  <p class="ins-bars__x" aria-hidden="true"><span>−30m</span><span>−15m</span><span>now</span></p>
  <div class="ins-live__lists">
    <div><p class="ins-k">Active pages</p><ul class="ins-rows" data-live-pages>${LIVE_PAGES.map((r, i, a) => liveRow(r, i, a, 'data-page')).join('')}</ul></div>
    <div class="ins-hide-n"><p class="ins-k">Incoming</p><ul class="ins-rows ins-rows--quiet">${LIVE_IN.map(([n, c]) => `<li><span class="ins-row" style="--w:${((c / LIVE_IN[0][1]) * 100).toFixed(1)}%"><span class="ins-row__n">${esc(n)}</span><span class="ins-row__c tnum">${c}</span></span></li>`).join('')}</ul></div>
  </div>
</div>`;

function mountLive(sec) {
  const root = sec.querySelector('[data-ins-live]');
  if (!root) return;
  const bars = [...root.querySelectorAll('.ins-bars i')];
  const nEl = root.querySelector('[data-live-n]');
  const epm = root.querySelector('[data-live-epm]');
  const last = root.querySelector('[data-live-last]');
  const pillLine = root.querySelector('[data-pill-line]');
  const rows = [...root.querySelectorAll('[data-page]')];
  const S = { bars: [...LIVE_BARS], total: LIVE_TOTAL, page: null, tick: 0 };
  const share = () =>
    S.page ? LIVE_PAGES.find(([p]) => p === S.page)[1] / LIVE_TOTAL : 1;
  const paint = () => {
    const k = share();
    const vals = S.bars.map((v, i) => v * k * (S.page ? 1 + noise(i, S.page.length) * 0.35 : 1));
    const top = Math.max(...vals) * 1.12;
    bars.forEach((b, i) => b.style.setProperty('--h', Math.max(3, (vals[i] / top) * 100).toFixed(1)));
    nEl.textContent = String(Math.round(S.total * k));
    epm.textContent = String(Math.round((S.bars[29] + 8) * k));
    root.toggleAttribute('data-filtered', !!S.page);
    rows.forEach((r) =>
      r.setAttribute('aria-pressed', String(r.dataset.page === S.page)),
    );
    pillLine.innerHTML = S.page
      ? `<span class="ins-pill"><b>Page</b><span>${esc(S.page)}</span><button type="button" data-unpill aria-label="Remove the Page filter">${I.x}</button></span>`
      : '';
  };
  rows.forEach((r) =>
    r.addEventListener('click', () => {
      S.page = S.page === r.dataset.page ? null : r.dataset.page;
      paint();
    }),
  );
  pillLine.addEventListener('click', (e) => {
    if (!e.target.closest('[data-unpill]')) return;
    S.page = null;
    paint();
    rows[0].focus();
  });
  // A new minute arrives by push: every bar takes its neighbour's height, the newest bar comes in at the right.
  whileVisible(root, 3200, () => {
    S.tick += 1;
    S.bars.push(
      30 +
        Math.round(
          9 * Math.sin((30 + S.tick) / 3.1) + noise(30 + S.tick, 9) * 14 + 10,
        ),
    );
    S.bars.shift();
    S.total = LIVE_TOTAL + Math.round(noise(S.tick, 5) * 10);
    last.textContent = `last event ${1 + (S.tick % 3)} s ago`;
    paint();
  });
}

/* ── 3.2 Breakdowns: press a row to filter everything; one filter per dimension, each a removable pill ───────────── */
const BREAKDOWN = {
  page: {
    tab: 'Pages',
    dim: 'Page',
    col: 'Visitors',
    rows: [
      ['/', 18240],
      ['/pricing', 6422],
      ['/shop/house-espresso', 4187],
      ['/blog/cold-brew-at-home', 2831],
      ['/subscribe', 1548],
    ],
  },
  source: {
    tab: 'Sources',
    dim: 'Source',
    col: 'Visitors',
    rows: [
      ['Direct', 12144],
      ['google.com', 8821],
      ['instagram.com', 4190],
      ['reddit.com', 3012],
      ['duckduckgo.com', 1240],
    ],
  },
  event: {
    tab: 'Events',
    dim: 'Event',
    col: 'Actors',
    mono: true,
    rows: [
      ['signup_completed', 1438],
      ['checkout_started', 1102],
      ['checkout_completed', 949],
      ['newsletter_joined', 612],
      ['plan_changed', 120],
    ],
  },
};
const BD_TOTAL = 41200;
const bdSpark = (seed) => {
  const pts = Array.from({ length: 28 }, (_, i) => {
    const d = Math.floor(i / 4);
    const wk = d === 2 || d === 3 ? 0.7 : 1;
    return (
      wk *
      (0.6 + 0.4 * Math.sin((i % 4) * 1.4 + 0.6)) *
      (1 + noise(i, seed) * 0.35)
    );
  });
  const p = paths(pts, { min: 0 });
  return p;
};
const BD_BASE = bdSpark(1);
const bdRows = (k) =>
  BREAKDOWN[k].rows
    .map(
      ([name, n]) =>
        `<li><button type="button" class="ins-row" data-dim="${k}" data-val="${esc(name)}" aria-pressed="false" style="--w:${((n / BREAKDOWN[k].rows[0][1]) * 100).toFixed(1)}%"><span class="ins-row__n${BREAKDOWN[k].mono ? ' is-mono' : ''}"><span class="ins-row__tick" aria-hidden="true">${I.check}</span>${esc(name)}</span><span class="ins-row__c tnum">${fmt(n)}</span><span class="ins-row__s tnum">${Math.round((n / BD_TOTAL) * 100)}%</span></button></li>`,
    )
    .join('');
const BREAKDOWN_HTML = `<div class="aui ins-win ins-bd" data-ins-bd>
  <div class="ins-bd__head">
    <p class="ins-bd__metric"><span>Unique visitors · 7 d</span><b class="tnum" data-bd-v>41.2<small>k</small></b></p>
    <svg class="ins-bd__spark" viewBox="0 0 ${VW} ${VH}" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="ins-bd-g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--azure);stop-opacity:.24"/><stop offset="1" style="stop-color:var(--azure);stop-opacity:0"/></linearGradient></defs><path class="ins-chart__area" data-bd-area d="${BD_BASE.area}" fill="url(#ins-bd-g)"/><path class="ins-chart__line" data-bd-line d="${BD_BASE.line}"/></svg>
  </div>
  <div class="ins-filterline ins-filterline--bd" data-bd-pills aria-live="polite"><span class="ins-addfilter">${I.plus}Filter</span></div>
  <div class="ins-bd__card">
    <div class="ins-bd__bar"><div class="ed-seg" role="tablist" aria-label="Breakdown">${Object.entries(
      BREAKDOWN,
    )
      .map(
        ([k, b], i) =>
          `<button type="button" role="tab" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-bd-tab="${k}">${b.tab}</button>`,
      )
      .join(
        '',
      )}</div><span class="ins-bd__col" data-bd-col>Visitors</span></div>
    <ul class="ins-rows ins-rows--bd" data-bd-rows>${bdRows('page')}</ul>
  </div>
</div>`;

function mountBreakdown(sec) {
  const root = sec.querySelector('[data-ins-bd]');
  if (!root) return;
  const list = root.querySelector('[data-bd-rows]');
  const col = root.querySelector('[data-bd-col]');
  const pills = root.querySelector('[data-bd-pills]');
  const vEl = root.querySelector('[data-bd-v]');
  const line = root.querySelector('[data-bd-line]');
  const area = root.querySelector('[data-bd-area]');
  const tabs = [...root.querySelectorAll('[data-bd-tab]')];
  const S = { tab: 'page', f: {} };
  const paint = () => {
    const keys = Object.keys(S.f);
    let v = BD_TOTAL;
    keys.forEach((k) => {
      const hit = BREAKDOWN[k].rows.find(([n]) => n === S.f[k]);
      v *= hit[1] / BD_TOTAL;
    });
    vEl.innerHTML =
      v >= 1000 ? `${(v / 1000).toFixed(1)}<small>k</small>` : fmt(v);
    const seed = keys.reduce((a, k) => a + S.f[k].length * (k.length + 1), 1);
    const p = keys.length ? bdSpark(seed) : BD_BASE;
    line.setAttribute('d', p.line);
    area.setAttribute('d', p.area);
    pills.innerHTML =
      keys
        .map(
          (k) =>
            `<span class="ins-pill"><b>${BREAKDOWN[k].dim}</b><span>${esc(S.f[k])}</span><button type="button" data-unpill="${k}" aria-label="Remove the ${BREAKDOWN[k].dim} filter">${I.x}</button></span>`,
        )
        .join('') +
      (keys.length ? '' : `<span class="ins-addfilter">${I.plus}Filter</span>`);
    list.toggleAttribute('data-filtered', !!S.f[S.tab]);
    list
      .querySelectorAll('[data-val]')
      .forEach((r) =>
        r.setAttribute('aria-pressed', String(S.f[S.tab] === r.dataset.val)),
      );
  };
  const showTab = (k, focus) => {
    S.tab = k;
    tabs.forEach((t) => {
      const on = t.dataset.bdTab === k;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    });
    col.textContent = BREAKDOWN[k].col;
    list.innerHTML = bdRows(k);
    paint();
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => showTab(t.dataset.bdTab, false));
    t.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      showTab(tabs[(i + d + tabs.length) % tabs.length].dataset.bdTab, true);
    });
  });
  list.addEventListener('click', (e) => {
    const r = e.target.closest('[data-val]');
    if (!r) return;
    const k = r.dataset.dim;
    if (S.f[k] === r.dataset.val) delete S.f[k];
    else S.f[k] = r.dataset.val;
    paint();
  });
  pills.addEventListener('click', (e) => {
    const b = e.target.closest('[data-unpill]');
    if (!b) return;
    delete S.f[b.dataset.unpill];
    paint();
  });
}

/* ── 3.3 Funnel: the Environment's one ordered funnel, with the previous period behind each bar ─────────────────────── */
const FUNNEL = {
  '24 h': {
    steps: [941, 203, 39],
    prev: [902, 199, 41],
    med: ['1m 38s', '3m 12s'],
    total: '4m 55s',
  },
  '7 d': {
    steps: [6422, 1438, 296],
    prev: [6105, 1288, 254],
    med: ['1m 42s', '3m 06s'],
    total: '4m 48s',
  },
  '30 d': {
    steps: [27310, 6118, 1229],
    prev: [25980, 5640, 1117],
    med: ['1m 45s', '3m 01s'],
    total: '4m 46s',
  },
};
const STEPS = [
  { t: 'Visited /pricing', s: '$pageview · path = /pricing' },
  { t: 'signup_completed', mono: true },
  { t: 'checkout_completed', mono: true },
];
const funnelBody = (w) => {
  const F = FUNNEL[w];
  const first = F.steps[0];
  const pFirst = F.prev[0];
  return STEPS.map((st, i) => {
    const n = F.steps[i];
    const share = (n / first) * 100;
    const pShare = (F.prev[i] / pFirst) * 100;
    const dPts = share - pShare;
    const drop = i < STEPS.length - 1 ? 100 - (F.steps[i + 1] / n) * 100 : 0;
    return `<li class="ins-fn__step" style="--w:${share.toFixed(2)}%;--pw:${pShare.toFixed(2)}%">
      <p class="ins-fn__t"><span class="ins-fn__i tnum">${i + 1}</span><span><b${st.mono ? ' class="is-mono"' : ''}>${esc(st.t)}</b>${st.s ? `<small>${esc(st.s)}</small>` : ''}</span></p>
      <div class="ins-fn__track"><i class="ins-fn__prev"></i><i class="ins-fn__now"></i></div>
      <p class="ins-fn__n tnum"><b>${fmt(n)}</b><span>${pct(share)}</span>${i ? `<em>${dPts >= 0 ? '+' : '−'}${Math.abs(dPts).toFixed(1)} pts</em>` : '<em></em>'}</p>
      ${i < STEPS.length - 1 ? `<p class="ins-fn__drop tnum"><span>${pct(drop)} drop</span><span>median ${F.med[i]}</span></p>` : ''}
    </li>`;
  }).join('');
};
const funnelFoot = (w) => {
  const F = FUNNEL[w];
  return `<p><span>Converted</span><b class="tnum">${pct((F.steps[2] / F.steps[0]) * 100)}</b></p><p><span>Median time to convert</span><b class="tnum">${F.total}</b></p><p class="ins-fn__scope ins-hide-n">Visitors who did each step in order · last ${w}</p>`;
};
const FUNNEL_HTML = `<div class="ed-plate ins-plate" data-palette="indigo" data-disc="0.5,0.25,1.05"><canvas class="art" aria-hidden="true"></canvas>
  <div class="aui ins-win ins-fn" data-ins-fn>
    <div class="ins-fn__head">
      <p class="ins-env"><b>Funnel</b><span>3 steps, in order</span></p>
      <p class="ins-fn__legend ins-hide-n"><span><i></i>This period</span><span><i class="is-prev"></i>Previous period</span></p>
      <div class="ed-seg ins-fn__range" role="radiogroup" aria-label="Time window">${Object.keys(
        FUNNEL,
      )
        .map(
          (w) =>
            `<button type="button" role="radio" aria-checked="${w === '7 d'}" data-fn-w="${w}">${w}</button>`,
        )
        .join('')}</div>
    </div>
    <ol class="ins-fn__steps" data-fn-steps>${funnelBody('7 d')}</ol>
    <div class="ins-fn__foot" data-fn-foot>${funnelFoot('7 d')}</div>
  </div>
</div>`;

function mountFunnel(sec) {
  const root = sec.querySelector('[data-ins-fn]');
  if (!root) return;
  const steps = root.querySelector('[data-fn-steps]');
  const foot = root.querySelector('[data-fn-foot]');
  const opts = [...root.querySelectorAll('[data-fn-w]')];
  opts.forEach((b) =>
    b.addEventListener('click', () => {
      opts.forEach((o) => o.setAttribute('aria-checked', String(o === b)));
      steps.innerHTML = funnelBody(b.dataset.fnW);
      foot.innerHTML = funnelFoot(b.dataset.fnW);
    }),
  );
}

/* ── 3.4 Deploy impact: press the live release to compare equal windows before and after it ───────────────────────── */
const CONV_SET = (() => {
  const p = paths(SERIES.conversion, { min: 3, max: 6 });
  return { ...p, prev: '', ticks: yTicks(6, 3, '%') };
})();
// The comparison: one-minute conversion, 14 minutes each side of 15:02.
const CMP_N = 29;
const CMP = Array.from({ length: CMP_N }, (_, i) =>
  i < 14 ? 4.8 + noise(i, 11) * 0.5 : i === 14 ? 4.4 : 3.9 + noise(i, 12) * 0.4,
);
const CMP_SET = paths(CMP, { min: 3, max: 6 });
const yOf = (v) => VH - ((v - 3) / 3) * (VH - 8);
const COMMITS = [
  ['8a3f9c1', 'Validate postcodes on the address step', '3 files'],
  ['2be41d0', 'Move delivery dates under the plan picker', '4 files'],
  ['c91e7a2', 'Cache the shipping estimate', '2 files'],
  ['5d03f88', 'Update the cold brew photography', '2 files'],
];
const DEPLOY_HTML = `<div class="ed-plate ins-plate" data-palette="indigo" data-disc="0.5,0.2,1.1"><canvas class="art" aria-hidden="true"></canvas>
  <div class="aui ins-win ins-dp" data-ins-dp data-mode="trend">
    <div class="ins-dp__slot">
      <div class="ins-dp__layer ins-dp__kpis" data-layer="trend">
        <p class="ins-dp__kpi is-on"><span>Conversion rate</span><b class="tnum">4.6<small>%</small></b><em>No change vs previous 7 d</em></p>
        <p class="ins-dp__kpi"><span>Unique visitors</span><b class="tnum">41.2<small>k</small></b><em>${I.up}+1.9%</em></p>
        <p class="ins-dp__hint">Press <b>v1.4.2</b> to see what the release changed.</p>
      </div>
      <div class="ins-dp__layer ins-dp__impact" data-layer="compare" aria-live="polite">
        <div class="ins-dp__cell ins-dp__lead"><span>Conversion rate</span><b class="tnum"><s>4.8%</s>${I.arrow}3.9%</b><em class="is-drop">−0.9 pts</em></div>
        <div class="ins-dp__cell"><span>Visitors</span><b class="tnum"><s>1,204</s>${I.arrow}1,187</b><em>−1% · 14 min each side</em></div>
        <div class="ins-dp__cell ins-dp__shifts"><span>Biggest shifts</span><ul><li><code>checkout_started</code><em class="is-drop tnum">−22%</em></li><li><code>/checkout</code><em class="is-drop tnum">−14%</em></li></ul></div>
        <div class="ins-dp__cell ins-dp__commits"><span>v1.4.1 → v1.4.2</span><b>4 commits · 11 files</b><button type="button" class="ins-btn" data-ins-diff aria-expanded="false">View commit diff</button></div>
      </div>
    </div>
    <div class="ins-dp__chart">
      <div class="ins-dp__layer" data-layer="trend">
        <div class="ins-chart__head"><span class="ins-legend"><i></i>Conversion rate · per hour</span><span class="ins-legend ins-legend--deploy ins-hide-n"><i></i>Deploy</span></div>
        ${trendChart({ id: 'ins-dp', set: CONV_SET, deploys: DEPLOYS.slice(1), tagsAs: 'button', aria: 'Conversion rate per hour over the last 7 days, with the v1.4.1 and v1.4.2 deploys marked.' })}
      </div>
      <div class="ins-dp__layer" data-layer="compare">
        <div class="ins-chart__head"><span class="ins-legend"><i></i>Conversion rate · each window 14 min</span><button type="button" class="ins-back" data-ins-back>Back to trend</button></div>
        <div class="ins-chart ins-chart--cmp" role="img" aria-label="Conversion rate fell from 4.8% in the 14 minutes before v1.4.2 to 3.9% in the 14 minutes after it.">
          <svg viewBox="0 0 ${VW} ${VH}" preserveAspectRatio="none" aria-hidden="true">
            <defs><linearGradient id="ins-cmp-g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--azure);stop-opacity:.22"/><stop offset="1" style="stop-color:var(--azure);stop-opacity:0"/></linearGradient></defs>
            <rect class="ins-cmp__after" x="${VW / 2}" y="0" width="${VW / 2}" height="${VH}"/>
            ${CONV_SET.ticks.map((t) => `<line class="ins-chart__grid" x1="0" x2="${VW}" y1="${((t.top / 100) * VH).toFixed(1)}" y2="${((t.top / 100) * VH).toFixed(1)}"/>`).join('')}
            <path class="ins-chart__area" d="${CMP_SET.area}" fill="url(#ins-cmp-g)"/>
            <path class="ins-chart__line" d="${CMP_SET.line}"/>
            <line class="ins-cmp__avg" x1="0" x2="${VW / 2}" y1="${yOf(4.8).toFixed(1)}" y2="${yOf(4.8).toFixed(1)}"/>
            <line class="ins-cmp__avg is-drop" x1="${VW / 2}" x2="${VW}" y1="${yOf(3.9).toFixed(1)}" y2="${yOf(3.9).toFixed(1)}"/>
            <line class="ins-chart__hair is-live" x1="${VW / 2}" x2="${VW / 2}" y1="0" y2="${VH}"/>
          </svg>
          <div class="ins-chart__y">${CONV_SET.ticks.map((t) => `<span style="top:${t.top.toFixed(1)}%">${t.label}</span>`).join('')}</div>
          <span class="ins-cmp__lbl is-before" style="left:49%;top:${((yOf(4.8) / VH) * 100).toFixed(1)}%">before 4.8%</span>
          <span class="ins-cmp__lbl is-drop" style="left:99%;top:${((yOf(3.9) / VH) * 100).toFixed(1)}%">after 3.9%</span>
          <span class="ins-cmp__win">Before · v1.4.1</span><span class="ins-cmp__win is-after">After · v1.4.2</span>
          <div class="ins-chart__tags"><button type="button" class="ins-tag is-live is-raised" style="--x:50%" data-ins-back aria-label="Close the comparison"><i></i>v1.4.2 · 8a3f9c1<span class="ins-hide-n"> · 14 min ago</span>${I.x}</button></div>
          <div class="ins-chart__x" aria-hidden="true"><span style="left:0%">14:48</span><span style="left:50%">15:02 · deploy</span><span class="ins-chart__now" style="left:100%">15:16 now</span></div>
        </div>
      </div>
      <div class="ins-dp__layer ins-dp__diff" data-layer="diff">
        <div class="ins-chart__head"><span class="ins-legend ins-legend--plain">v1.4.1 → v1.4.2 · 4 commits</span><button type="button" class="ins-back" data-ins-diff-close>Hide commit diff</button></div>
        <ul class="ins-commits">${COMMITS.map(([sha, msg, files]) => `<li><code>${sha}</code><span>${esc(msg)}</span><small class="tnum">${files}</small></li>`).join('')}</ul>
      </div>
    </div>
  </div>
</div>`;

function mountDeploy(sec) {
  const root = sec.querySelector('[data-ins-dp]');
  if (!root) return;
  const open = root.querySelector('[data-ins-compare]');
  const diffBtn = root.querySelector('[data-ins-diff]');
  const setMode = (m) => {
    root.dataset.mode = m;
    open.setAttribute('aria-pressed', String(m !== 'trend'));
    diffBtn.setAttribute('aria-expanded', String(m === 'diff'));
    root.querySelectorAll('[data-layer]').forEach((l) => {
      const on =
        l.dataset.layer === m ||
        (m === 'diff' &&
          l.dataset.layer === 'compare' &&
          l.classList.contains('ins-dp__impact'));
      l.toggleAttribute('inert', !on);
      l.setAttribute('aria-hidden', String(!on));
    });
  };
  open.addEventListener('click', () => setMode('compare'));
  diffBtn.addEventListener('click', () =>
    setMode(root.dataset.mode === 'diff' ? 'compare' : 'diff'),
  );
  root
    .querySelector('[data-ins-diff-close]')
    .addEventListener('click', () => setMode('compare'));
  root.querySelectorAll('[data-ins-back]').forEach((b) =>
    b.addEventListener('click', () => {
      setMode('trend');
      open.focus();
    }),
  );
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && root.dataset.mode !== 'trend') {
      setMode('trend');
      open.focus();
    }
  });
  setMode('trend');
}

/* ── 3.5 Investigate: the comparison goes to an agent with the window, shifts and commits attached ─────────────────── */
const AGENTS = [
  ['claude', 'Claude Code'],
  ['codex', 'Codex'],
  ['antigravity', 'Antigravity'],
];
const TOOL_STATE = state({ run: 'Reading', done: 'Done', idle: 'Queued' });
const INV_TOOLS = [
  {
    g: 'chart',
    name: 'Insights',
    detail: 'Deploy impact, v1.4.1 → v1.4.2',
    attrs: 'data-state="done"',
    tail: TOOL_STATE,
  },
  {
    g: 'branch',
    name: 'Git diff',
    detail: 'v1.4.1..v1.4.2 · 4 commits',
    attrs: 'data-state="done"',
    tail: TOOL_STATE,
  },
  {
    g: 'activity',
    name: 'Telemetry',
    detail: 'Exceptions on POST /checkout/address since 15:02',
    attrs: 'data-state="done"',
    tail: TOOL_STATE,
  },
];
const INV_HTML = `<div class="aui ins-win ins-inv" data-ins-inv>
  <div class="ins-inv__src">
    <p class="ins-inv__drop"><span>v1.4.1 → v1.4.2</span><b class="tnum">Conversion 4.8% ${I.arrow} 3.9%</b><em class="is-drop">−0.9 pts</em></p>
    <div class="ins-inv__go">
      <div class="ed-seg ins-inv__agents" role="radiogroup" aria-label="Agent">${AGENTS.map(([id, name], i) => `<button type="button" role="radio" aria-checked="${i === 0}" data-agent="${id}" aria-label="${name}" title="${name}">${mark(id, 15)}</button>`).join('')}</div>
      <button type="button" class="ins-btn ins-btn--solid" data-inv-go>Investigate drop</button>
    </div>
  </div>
  <div class="ins-inv__sess">
    <div class="aui-head"><span class="aui-head__mark" data-inv-mark>${mark('claude', 18)}</span><span class="aui-head__t"><b>Why did checkout drop after v1.4.2?</b><small data-inv-sub>northwind-web · Claude Code</small></span><span class="aui-pill aui-pill--ok" data-inv-pill><i></i>Fix ready to review</span></div>
    <div class="ins-inv__feed" data-inv-feed>
      <div class="aui-you"><small>From Insights</small><p>Investigate the conversion drop after v1.4.2.</p><span class="ins-inv__att"><span>${icon('clock', 12)}14:48–15:16</span><span>${icon('chart', 12)}3 event shifts</span><span>${icon('branch', 12)}4 commits</span><span class="ins-hide-n">${icon('activity', 12)}Telemetry errors</span></span></div>
      <div class="ins-inv__step" data-inv-step="1">${tools(INV_TOOLS, { attrs: 'data-inv-tools' })}</div>
      <div class="ins-inv__step" data-inv-step="2">${say('<b>Found it.</b> <code>8a3f9c1</code> validates postcodes on the address step and rejects any with a space, so <code>SW1A 1AA</code> fails. Telemetry has <b>212</b> <code>ValidationError: postcode</code> since 15:02, which matches the −22% on <code>checkout_started</code>.')}${say('I fixed the pattern on <code>fix/postcode-space</code> and added a test for spaced postcodes. Open a draft pull request?')}</div>
    </div>
  </div>
</div>`;

function mountInvestigate(sec) {
  const root = sec.querySelector('[data-ins-inv]');
  if (!root) return;
  const go = root.querySelector('[data-inv-go]');
  const agents = [...root.querySelectorAll('[data-agent]')];
  const markEl = root.querySelector('[data-inv-mark]');
  const sub = root.querySelector('[data-inv-sub]');
  const pill = root.querySelector('[data-inv-pill]');
  const steps = [...root.querySelectorAll('[data-inv-step]')];
  const toolRows = [...root.querySelectorAll('[data-inv-tools] .aui-tool')];
  let timers = [];
  agents.forEach((a) =>
    a.addEventListener('click', () => {
      agents.forEach((o) => o.setAttribute('aria-checked', String(o === a)));
      markEl.innerHTML = mark(a.dataset.agent, 18);
      sub.textContent = `northwind-web · ${AGENTS.find(([id]) => id === a.dataset.agent)[1]}`;
    }),
  );
  // Replays the run in place: the feed keeps its height, rows go Queued → Running → Completed, then the finding.
  go.addEventListener('click', () => {
    timers.forEach(clearTimeout);
    timers = [];
    if (reduced()) return;
    root.dataset.run = '';
    steps[1].dataset.hidden = '';
    pill.dataset.hidden = '';
    toolRows.forEach((r) => (r.dataset.state = 'idle'));
    const at = (ms, fn) => timers.push(setTimeout(fn, ms));
    toolRows.forEach((r, i) => {
      at(350 + i * 750, () => (r.dataset.state = 'run'));
      at(350 + i * 750 + 650, () => (r.dataset.state = 'done'));
    });
    at(350 + toolRows.length * 750 + 200, () => {
      delete steps[1].dataset.hidden;
      delete pill.dataset.hidden;
      delete root.dataset.run;
    });
  });
}

/* ── 3.6 Storage: SQLite on the Home by default, single-node ClickHouse when an app grows ─────────────────────────── */
const STORES = [
  {
    id: 'sqlite',
    g: I.db,
    t: 'SQLite',
    s: 'On the collector Machine · default',
    m: 'Nothing to install',
    facts: [
      '<b>0</b> extra containers',
      'Its own database, apart from traces and logs',
      'Kept on <b>vps-ams</b>, your collector machine',
    ],
  },
  {
    id: 'clickhouse',
    g: I.grid,
    t: 'ClickHouse',
    s: 'Self-hosted, single node · optional',
    m: 'For millions of events',
    facts: [
      '<b>1</b> ClickHouse container you run',
      'The same views, funnel and deploy impact',
      'Traces and logs stay where they are',
    ],
  },
];
const storeFacts = (s) =>
  s.facts.map((f) => `<li>${I.check}<span>${f}</span></li>`).join('');
const STORE_HTML = `<div class="aui ins-win ins-st" data-ins-st>
  <p class="ins-env ins-st__h"><b>Product events</b><span>northwind-web · Production</span></p>
  <div class="ins-st__opts" role="radiogroup" aria-label="Where product events are stored">${STORES.map(
    (s, i) =>
      `<button type="button" role="radio" class="ins-st__opt" aria-checked="${i === 0}" data-store="${s.id}"><span class="ins-st__g">${s.g}</span><span class="ins-st__t"><b>${s.t}</b><small>${s.s}</small></span><span class="ins-st__m">${s.m}</span><span class="ins-st__r" aria-hidden="true"></span></button>`,
  ).join('')}</div>
  <div class="ed-reserve"><ul class="ins-st__facts" data-st-facts aria-live="polite">${storeFacts(STORES[0])}</ul>${reserveHTML(STORES.map((st) => `<ul class="ins-st__facts">${storeFacts(st)}</ul>`), 'div')}</div>
</div>`;

function mountStore(sec) {
  const root = sec.querySelector('[data-ins-st]');
  if (!root) return;
  const opts = [...root.querySelectorAll('[data-store]')];
  const facts = root.querySelector('[data-st-facts]');
  opts.forEach((o) =>
    o.addEventListener('click', () => {
      opts.forEach((x) => x.setAttribute('aria-checked', String(x === o)));
      facts.innerHTML = storeFacts(
        STORES.find((s) => s.id === o.dataset.store),
      );
    }),
  );
}

/* ── Agent data: one Session reads a named funnel and a deploy comparison through built-in Actions it is allowed to use,
   then stops at a rollback that needs your approval. Static: the three rows are the whole idea. ──────────────────── */
const AD_TOOLS = [
  { g: 'chart', name: 'Insights', detail: 'Funnel “Signup → Checkout” · 7 days', tail: '<span class="ins-ad__ok">Allowed</span>' },
  { g: 'activity', name: 'Deploy impact', detail: 'p95 POST /checkout · v1.4.1 → v1.4.2', tail: '<span class="ins-ad__ok">Allowed</span>' },
  { g: 'shield', name: 'Roll back v1.4.2', detail: 'northwind-web · Production', attrs: 'data-ask', tail: '<span class="ins-ad__ask">Needs approval</span>' },
];
const AGENT_DATA_HTML = `<div class="aui ins-win ins-ad" role="img" aria-label="A Claude Code session reads the Signup to Checkout funnel and the p95 comparison for POST /checkout through Happier’s built-in Actions, both allowed, then waits for approval before rolling back v1.4.2.">
  <div class="aui-head"><span class="aui-head__mark">${mark('claude', 18)}</span><span class="aui-head__t"><b>Speed up checkout</b><small>northwind-web · Claude Code</small></span><span class="aui-pill aui-pill--needs"><i></i>Needs you</span></div>
  <div class="ins-ad__feed">
    ${tools(AD_TOOLS, { status: '' })}
    ${say('Checkout p95 went from <b>410 ms</b> to <b>1.2 s</b> after v1.4.2, and the funnel lost <b>0.9 pts</b> at Checkout. I can roll back while I work on the fix.')}
  </div>
</div>`;

/* A text-and-figure spotlight inside a custom section (custom sections are the ones that mount). */
const spot = ({
  id,
  eyebrow,
  title,
  text,
  points = [],
  fig,
  flip = false,
  cap = '',
  links = [],
}) =>
  `<div class="ed-spot${flip ? ' ed-spot--flip' : ''} ins-split"><div class="ed-spot__text" data-quiet><p class="ed-eyebrow">${eyebrow}</p><h3 id="${id}-h">${title}</h3><p>${text}</p>${
    points.length
      ? `<ul class="ed-spot__pts">${points.map((p) => `<li>${p}</li>`).join('')}</ul>`
      : ''
  }${
    links.length
      ? `<p class="ins-links">${links.map(([href, label]) => `<a class="ed-quiet" href="${href}">${label} <span class="arrow" aria-hidden="true">→</span></a>`).join('')}</p>`
      : ''
  }</div><figure class="ed-spot__fig"><div class="ed-plate ed-spot__stage ins-stage" data-palette="indigo" data-disc="0.5,0.2,1"><canvas class="art" aria-hidden="true"></canvas>${fig}</div>${
    cap ? `<figcaption class="ed-cap"><span>${cap}</span></figcaption>` : ''
  }</figure></div>`;

/* ── Page ─────────────────────────────────────────────────────────────────────────────────────────────────────────── */

export default {
  hero: {
    layout: 'center',
    title: 'Product analytics tied to every deploy, on your own Home',
    lede: 'Track pageviews, sources, trends, breakdowns, and named funnels beside your errors and traces, open the live release marker to compare equal windows before and after it, and let an agent investigate when a metric moves. Create a Data View from a Product trend or breakdown, including visits, bounce rate, or a named funnel’s conversion, and reuse it on a Board.',
    stage: HERO_HTML,
    mount: mountHero,
    cap: 'The Product tab of an Environment: a week of visitors with every deploy on the chart. Pick a number to chart it.',
    disc: '0.5,0.12,1.15',
  },
  sections: [
    {
      type: 'custom',
      id: 'live',
      label: 'Pageviews, sources and live traffic',
      html: spot({
        id: 'live',
        eyebrow: 'Live traffic',
        title: 'Pageviews, sources, and live traffic without cookies',
        text: 'Enable Product events on any deployed Environment to start tracking pageviews, referrers, UTM campaigns, devices, browsers, and custom named events. Visitors are counted using a cookieless daily-rotating hash, and a live 30-minute bar graph pushes updates straight to your screen without polling. Everything sits in the Insights view alongside your existing <a href="/features/telemetry">Telemetry</a> traces, logs, and exceptions.',
        points: [
          'No cookie banner: a visitor is a hash that changes every day',
          'Raw IP addresses are never stored',
          'Press a page to see only its visitors',
        ],
        fig: LIVE_HTML,
      }),
      mount: mountLive,
    },
    {
      type: 'custom',
      id: 'breakdowns',
      label: 'Trends and breakdowns',
      html: spot({
        id: 'breakdowns',
        flip: true,
        eyebrow: 'Trends and breakdowns',
        title: 'Trends and click-to-filter breakdowns',
        text: 'Inspect event counts and unique actors over an hour, a day, a week, or a month. Tap any path, referrer, event name, or custom property row to cross-filter the view with clear filter pills, ask an Agent in Side Chat with the current view and selection attached, or share a governed Data View on a Board.',
        points: [
          'One filter per dimension; press another row to swap it',
          'Filters live in the link, so a teammate opens the same view',
          'Pin an event count or conversion as a Home widget',
        ],
        fig: BREAKDOWN_HTML,
      }),
      mount: mountBreakdown,
    },
    {
      type: 'custom',
      id: 'funnel',
      eyebrow: 'Funnel',
      title: 'Track distinct journeys with named funnels',
      lede: 'Define named funnels for journeys like signup or checkout. Each funnel has two or more ordered events, with optional property filters on any step. Happier calculates step counts, overall conversion from step one, drop-off at each transition, and median time to convert. Send an optional <code>actorId</code> on your events to measure unique people across steps without building a separate identity-tracking database.',
      html: FUNNEL_HTML,
      mount: mountFunnel,
    },
    {
      type: 'custom',
      id: 'deploy-impact',
      eyebrow: 'Deploy impact',
      title: 'Compare before and after the live release',
      lede: 'Happier draws release markers from your deployment receipts. Tap the live release marker to compare equal windows and see the measured conversion rates. Open the commit diff when both releases came from the same repository and you have a checkout.',
      html: DEPLOY_HTML,
      mount: mountDeploy,
    },
    {
      type: 'custom',
      id: 'investigate',
      label: 'Ask an agent to investigate a drop',
      html: spot({
        id: 'investigate',
        eyebrow: 'Agents',
        title: 'Ask an agent to investigate a drop',
        text: 'When a release brings slower routes or lower conversion, you never copy numbers into a chat. An armed regression Workflow—or your own tap—starts a diagnosis Session with the before-and-after windows, release receipt, and <a href="/features/telemetry">Telemetry</a> errors attached so Claude Code, Codex, or Antigravity can inspect the evidence and propose a fix.',
        points: [
          'The deploy window, event shifts and commits come attached',
          'Backtest a metric threshold, change or unusual range, and send an authorized frozen snapshot on schedule or on change',
          'Agents read the same numbers you see, through the same Actions',
          'Any code change, rollback, or deploy waits for your review and approval',
        ],
        fig: INV_HTML,
      }),
      mount: mountInvestigate,
    },
    {
      type: 'custom',
      id: 'agent-data',
      label: 'Data your agents can use',
      html: spot({
        id: 'agent-data',
        flip: true,
        eyebrow: 'Agent access',
        title: 'Data your agents can use, without separate MCP wiring',
        text: 'Connect product analytics, funnels, SEO audits, and Search Console once; coding agents read what you allow through built-in Actions, and ask before doing the rest.',
        points: [
          'Agents working on a feature or bug can query your named funnels, deploy comparisons, crawl diffs, and Search Console history directly through Happier’s built-in Actions—no per-session MCP servers or API keys to wire up.',
          'Access follows your existing policy: read the metrics and views you permit, while writes, outward posts, and production changes pause for your approval.',
          'Keep the stack you already use. Connect PostHog or Sentry alongside Insights, or turn off built-in Growth and Analytics plugins whenever you do not need them.',
        ],
        links: [
          ['/features/growth', 'Explore Growth &amp; Search Console'],
          ['/features/databases#data-views', 'See Database Data Views'],
        ],
        fig: AGENT_DATA_HTML,
      }),
    },
    {
      type: 'custom',
      id: 'storage',
      label: 'Self-hosted by default',
      html: spot({
        id: 'storage',
        eyebrow: 'Where events live',
        title: 'Self-run collector storage or hosted Cloud Environments',
        text: 'By default, Product events stay in a dedicated SQLite database on your collector machine—kept separate from OTLP traces and logs—with optional single-node self-hosted ClickHouse for higher-volume apps. Prefer not to run a collector? Opt a supported Environment into hosted product analytics on Happier Cloud with included catalog allowances (250,000 events/month on Pro and 500,000 pooled on paid Team, 90-day retention; see <a href="/plans">Plans</a>). PostHog and Sentry stay first-class alongside Insights.',
        fig: STORE_HTML,
      }),
      mount: mountStore,
    },
    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'FAQ',
      title: 'Questions about Insights',
      items: [
        [
          'How does Insights relate to Telemetry and Errors?',
          'Insights lives inside Happier’s bundled Telemetry plugin. Product events, errors, traces, logs, and metrics share the same Environment. When your plan includes Hosted Analytics, you can enable Product events on their own and see them in Insights as they arrive. Collector-backed signals are available from the same Insights rail and <a href="/features/telemetry">Telemetry</a> page.',
        ],
        [
          'Does Insights require cookies or a third-party analytics account?',
          'No. Pageviews use a cookieless daily-rotating hash, and events are collected on your own Home or collector machine—or in a supported Happier Cloud Environment when you opt in.',
        ],
        [
          'Can I send events from a browser, a React Native app, and my backend?',
          'Browsers use an events-only public write key scoped to your Environment domains, and React Native apps can use the same key with the example in Telemetry setup. Backend services use the server-side Bearer token. The public write key is scoped to product events.',
        ],
        [
          'Does Insights replace PostHog or record session replays?',
          'No. Insights focuses on lightweight, deploy-aware product analytics without session replays or person-profile databases. Happier’s PostHog and Sentry integrations remain first-class if you want them.',
        ],
        [
          'Do I need to run ClickHouse to use Insights?',
          'A collector stores Product events in SQLite by default and can use single-node ClickHouse. Collectorless Hosted Analytics uses the Home’s configured ClickHouse store.',
        ],
      ],
    },
  ],
  close: {
    title: 'Compare signup conversion around the live release.',
    text: 'Join the Happier 0.3 Alpha to keep visits, funnels and deploy impact next to your traces, on your own Home.',
  },
};
