// The three moments of Insights that this page shows as the app draws them: a week of numbers with every release on it (the Product tab
// of an Environment), the session that looks into a drop, and the session that reads your numbers and then asks. Labels follow
// apps/ui/sources/components/projects/deployments/productAnalytics. One example app, northwind-web, a coffee roaster's shop: v1.4.2 went
// out 14 minutes ago and refuses postcodes with a space.
import { icon, mark, say, state, tools } from '../../engines/aui.js';
import { reduced } from '../../engines/runtime.ts';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const SVG = (d, s = 14, w = 1.9) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  up: SVG('<path d="M12 19V5M6 11l6-6 6 6"/>', 11, 2.4),
  down: SVG('<path d="M12 5v14M6 13l6 6 6-6"/>', 11, 2.4),
  arrow: SVG('<path d="M5 12h14M13 6l6 6-6 6"/>', 12, 2.2),
};
const fmt = (n) => Math.round(n).toLocaleString('en-US');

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

export const week = `<div class="aui ins-win ins-hero" data-ins-hero>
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

export function mountWeek(stage) {
  const root = stage.querySelector('[data-ins-hero]');
  if (!root) return;
  const tabs = [...root.querySelectorAll('[data-kpi]')];
  const line = root.querySelector('[data-line]');
  const area = root.querySelector('[data-area]');
  const prev = root.querySelector('[data-prev]');
  const yBox = root.querySelector('[data-y]');
  const label = root.querySelector('[data-chart-label]');
  const prevLegend = root.querySelector('[data-prev-legend]');
  // The week draws itself once, when you arrive.
  if (!reduced() && line.animate && typeof IntersectionObserver === 'function') { const seen = new IntersectionObserver((es) => { if (!es.at(-1).isIntersecting) return; seen.disconnect(); [line, area].forEach((n) => n.animate([{ clipPath: 'inset(-10% 100% -10% 0)' }, { clipPath: 'inset(-10% 0 -10% 0)' }], { duration: 1600, easing: 'cubic-bezier(.4,0,.3,1)' })); }, { threshold: 0.4 }); seen.observe(line.ownerSVGElement); }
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
export const investigate = `<div class="aui ins-win ins-inv" data-ins-inv>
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

export function mountInvestigate(sec) {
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
  // Plays the run in place, once by itself when it comes into view: the feed keeps its height, rows go Queued, Running, Done, then the finding.
  const play = () => {
    timers.forEach(clearTimeout);
    timers = [];
    if (reduced()) return;
    root.dataset.run = '';
    steps[1].dataset.hidden = '';
    pill.dataset.hidden = '';
    toolRows.forEach((r) => (r.dataset.state = 'idle'));
    const at = (ms, fn) => timers.push(setTimeout(fn, ms));
    toolRows.forEach((r, i) => {
      at(150 + i * 480, () => (r.dataset.state = 'run'));
      at(150 + i * 480 + 400, () => (r.dataset.state = 'done'));
    });
    at(150 + toolRows.length * 480 + 150, () => {
      delete steps[1].dataset.hidden;
      delete pill.dataset.hidden;
      delete root.dataset.run;
    });
  };
  go.addEventListener('click', play);
  if (typeof IntersectionObserver === 'function') { const seen = new IntersectionObserver(([e]) => { if (e.isIntersecting) { seen.disconnect(); play(); } }, { threshold: 0.6 }); seen.observe(root); }
}

/* ── Agent data: one Session reads a named funnel and a deploy comparison through built-in Actions it is allowed to use,
   then stops at a rollback that needs your approval. Static: the three rows are the whole idea. ──────────────────── */
const AD_TOOLS = [
  { g: 'chart', name: 'Insights', detail: 'Funnel “Signup → Checkout” · 7 days', tail: '<span class="ins-ad__ok">Allowed</span>' },
  { g: 'activity', name: 'Deploy impact', detail: 'p95 POST /checkout · v1.4.1 → v1.4.2', tail: '<span class="ins-ad__ok">Allowed</span>' },
  { g: 'shield', name: 'Roll back v1.4.2', detail: 'northwind-web · Production', attrs: 'data-ask', tail: '<span class="ins-ad__ask">Needs approval</span>' },
];
export const agentData = `<div class="aui ins-win ins-ad" role="img" aria-label="A Claude Code session reads the Signup to Checkout funnel and the p95 comparison for POST /checkout through Happier’s built-in Actions, both allowed, then waits for approval before rolling back v1.4.2.">
  <div class="aui-head"><span class="aui-head__mark">${mark('claude', 18)}</span><span class="aui-head__t"><b>Speed up checkout</b><small>northwind-web · Claude Code</small></span><span class="aui-pill aui-pill--needs"><i></i>Needs you</span></div>
  <div class="ins-ad__feed">
    ${tools(AD_TOOLS, { status: '' })}
    ${say('Checkout p95 went from <b>410 ms</b> to <b>1.2 s</b> after v1.4.2, and the funnel lost <b>0.9 pts</b> at Checkout. I can roll back while I work on the fix.')}
  </div>
</div>`;

