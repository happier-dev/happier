// Round 12 · Boards, widgets & custom pages (/features/boards).
// Grounded in apps/ui boards/ (BoardByStatus, BoardCardView, BoardCanvas; boardsTranslations),
// packages/protocol/src/widgets/widgetInstanceV1.ts (widget surfaces),
// packages/plugin-ui/src/hostedHtml/hostedHtmlKit.ts (happier-* controls),
// apps/cli/src/agent/tools/happierTools/runtime/visualActionPromptGuidance.ts (agent-built visuals),
// apps/ui/sources/components/sessions/companion (SessionCompanionHost, Session summary, Plan) and
// apps/docs sessions/session-board.mdx. Artifacts live on /features/artifacts (data/artifacts.js); this page links there.
// The interactive showcase carries the Work board, Canvas and agent-built review stories; the only
// screenshot on the page is the customized Home, which is what it shows.
import { theme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';

const WIDGETS_HOME = {
  r11: 'monitoring/widgets-home',
  size: [2880, 1920],
  alt: 'A Happier Home page arranged from widgets: machines, local services, latest runs, Billing app vitals, p95 request time and a key flow card.',
};
const WIDGETS_DETAIL = {
  ...WIDGETS_HOME,
  crop: [740, 440, 2100, 1310],
  alt: 'Close-up of Home page widgets: machines, local services, latest runs, Billing app vitals, request time and a key flow card.',
};

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const reduced = () =>
  typeof matchMedia === 'function' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches;
const paint = (el) => {
  try {
    paintMarks(el, theme())?.catch?.(() => {});
  } catch {
    /* marks are decoration; the text label carries the meaning */
  }
};

/* Small line icons for app chrome (the dotted marks stay for brands and agents). */
const SVG = (d, s = 14, w = 1.9) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  check: SVG('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 12, 2.6),
  x: SVG('<path d="M7 7l10 10M17 7L7 17"/>', 12, 2.4),
  sort: SVG('<path d="M8 10l4-4 4 4M8 14l4 4 4-4"/>', 11, 2),
  doc: SVG(
    '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/>',
    16,
  ),
  diff: SVG(
    '<path d="M6 3v12M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9v3a4 4 0 0 1-4 4H9"/>',
    16,
  ),
  globe: SVG(
    '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/>',
    15,
  ),
  team: SVG(
    '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c.6-3.4 3-5.4 6-5.4s5.4 2 6 5.4"/><path d="M16 4.8a3.2 3.2 0 0 1 0 6.4M18 14.8c1.6.7 2.6 2.4 3 5.2"/>',
    15,
  ),
  copy: SVG(
    '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    13,
  ),
  pin: SVG('<path d="M12 17v5M8 3h8l-1.5 6 3.5 3.5V14H6v-1.5L9.5 9z"/>', 13),
  sparkle: SVG(
    '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
    13,
  ),
  history: SVG(
    '<path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6M12 8v4.5l3 2"/>',
    15,
  ),
  play: SVG('<path d="M8 5.6v12.8l10.4-6.4z"/>', 11, 2),
  comment: SVG('<path d="M5 5h14v10H10l-5 4z"/>', 13),
  lock: SVG(
    '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    13,
  ),
};

/* ── Tiny inline charts (SVG, theme tokens through currentColor / CSS) ───────────────────── */

/** A smooth area + line chart from values, in a 100×H viewBox. */
const areaPath = (vals, H = 32, pad = 2) => {
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const pts = vals.map((v, i) => [
    (i / (vals.length - 1)) * 100,
    H - pad - ((v - lo) / (hi - lo || 1)) * (H - pad * 2),
  ]);
  const line = pts
    .map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`)
    .join(' ');
  return {
    line,
    area: `${line} L100 ${H} L0 ${H} Z`,
    last: pts[pts.length - 1],
  };
};
let gradSeq = 0;
const areaHTML = (vals, cls = '', H = 32) => {
  const p = areaPath(vals, H);
  const id = `bxg${++gradSeq}`;
  return `<svg class="bx-area ${cls}" viewBox="0 0 100 ${H}" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".32"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs><path class="bx-area__fill" d="${p.area}" fill="url(#${id})"/><path class="bx-area__line" d="${p.line}"/></svg>`;
};

/** A thin progress bar. */
const meterHTML = (pct, cls = '') =>
  `<span class="bx-meter ${cls}" aria-hidden="true"><i style="--p:${Math.max(0, Math.min(100, pct))}%"></i></span>`;

/* ── 1 · Work board, By status ───────────────────────────────────────────────────────────────
   Mirrors apps/ui boards/byStatus/BoardByStatus.tsx + cards/BoardCardView.tsx: five columns from one
   status vocabulary (Needs you · Working · Finished · Idle · Offline) holding every kind together
   (sessions, runs, tasks, workflows, machines). A card is the shared widget-frame card: kind glyph,
   title, a status word only when it qualifies the column, the live description, a quiet facts line,
   and one secondary action (Review a held run, Run now a workflow). The Board's widgets lead as their
   own group. Copy follows boardsTranslations (Add to board, Board settings, "2 need you · 9 items"). */

const COLUMNS = [
  { id: 'needs', label: 'Needs you', tone: 'attn' },
  { id: 'working', label: 'Working', tone: 'live' },
  { id: 'finished', label: 'Finished', tone: 'done' },
  { id: 'idle', label: 'Idle', tone: 'idle' },
  { id: 'offline', label: 'Offline', tone: 'off' },
];
const KIND = {
  session: ['Session', '<path d="M4 5.5h16v10.5H9.5L5 20v-4H4z"/>'],
  run: ['Run', '<circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="12" r="2.2"/><path d="M8.2 6H12a2 2 0 0 1 2 2v2.4M8.2 18H12a2 2 0 0 0 2-2v-2.4M14 12h1.8"/>'],
  task: ['Task', '<rect x="4" y="4" width="16" height="16" rx="3.5"/><path d="M8.5 12.2l2.4 2.4 4.6-5"/>'],
  workflow: ['Workflow', '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>'],
  machine: ['Machine', '<rect x="4" y="4.5" width="16" height="6" rx="1.8"/><rect x="4" y="13.5" width="16" height="6" rx="1.8"/><path d="M8 7.5h.01M8 16.5h.01"/>'],
};
const kindIcon = (k, s = 16) => SVG(KIND[k][1], s, 1.7);
const AGENT_MARK = { 'Claude Code': 'claude', Codex: 'codex' };

const seedCards = () => [
  {
    id: 'pay', status: 'needs', kind: 'session', agent: 'Claude Code',
    title: 'Retry payment intents on 409 conflicts',
    body: 'Wants to run <code>pnpm test:e2e</code>',
    facts: 'payments-api',
    inbox: 'Permission request',
    ask: {
      q: 'Allow <code>pnpm test:e2e</code>?', yes: 'Allow', no: 'Deny',
      yesBody: 'Running <code>pnpm test:e2e</code> · 12 of 38', noBody: 'Running the unit suite instead',
    },
    thread: [
      ['agent', 'The retry now reuses the idempotency key, so a 409 replays the first result instead of charging twice.'],
      ['agent', 'I’d like to run the end-to-end suite against the local Stripe mock before I open the pull request.'],
    ],
  },
  {
    id: 'rel', status: 'needs', kind: 'run', word: 'Waiting for your review', action: 'Review',
    title: 'Release checklist · v2.14',
    body: 'Step 3 of 5 · Started 12m ago',
    facts: 'Run',
    inbox: 'Review request',
    thread: [['agent', 'Typecheck, unit and e2e passed. The changelog draft is ready for your review before tagging.']],
    ask: { q: 'Approve the changelog and tag v2.14?', yes: 'Approve', no: 'Ask for changes', yesBody: 'Step 4 of 5 · Tagging v2.14', noBody: 'Step 3 of 5 · Revising the changelog' },
  },
  {
    id: 'hook', status: 'working', kind: 'session', agent: 'Claude Code',
    title: 'Refactor billing webhooks',
    body: 'Editing <code>stripe.ts</code> · 4 of 7 handlers moved',
    facts: 'payments-api',
    thread: [['agent', 'Splitting the handler per event type. 4 of 7 handlers moved, tests still green.']],
  },
  {
    id: 'idx', status: 'working', kind: 'session', agent: 'Codex',
    title: 'Add a Postgres index for invoice lookups',
    body: 'Running tests · 84 of 142',
    facts: 'billing',
    thread: [['agent', 'Migration written. The lookup drops from a sequential scan to an index scan on the test data.']],
  },
  {
    id: 'vps', status: 'working', kind: 'machine',
    title: 'build-vps',
    body: '2 sessions running',
    facts: 'Machine',
  },
  {
    id: 'cart', status: 'finished', kind: 'session', agent: 'Claude Code',
    title: 'Move cart totals to server-side rounding',
    body: '6 files · <span class="bx-add">+212</span> <span class="bx-del">−48</span> · 142 tests pass',
    facts: 'shop-web',
    thread: [['agent', 'Totals are rounded once on the server now, so the cart, invoice and receipt always agree. All 142 tests pass.']],
  },
  {
    id: 'pdf', status: 'finished', kind: 'task',
    title: 'Invoice PDFs show the wrong VAT line',
    body: 'Done · Billing bugs',
    facts: 'Task',
  },
  {
    id: 'deps', status: 'idle', kind: 'workflow', action: 'Run now',
    title: 'Nightly dependency check',
    body: 'Every day at 06:00 · Last run 9h ago',
    facts: 'Workflow',
  },
  {
    id: 'mini', status: 'offline', kind: 'machine',
    title: 'studio-mini',
    body: 'Its sessions wait until it is back.',
    facts: 'Machine',
  },
];

const colOf = (status) => COLUMNS.find((k) => k.id === status);
const agentAv = (agent, size = 16) =>
  `<span class="bx-av" aria-hidden="true"><canvas data-mark="${AGENT_MARK[agent] || 'claude'}" data-size="${size}"></canvas></span>`;
const opensPreview = (c) => !!c.thread;

const cardHTML = (c) => {
  const open = opensPreview(c);
  const tag = open ? 'button type="button"' : 'div';
  const end = open ? 'button' : 'div';
  return `<li class="bx-card${c.status === 'offline' ? ' is-quiet' : ''}"><${tag} class="bx-card__hit" ${open ? `data-bx-card="${c.id}" aria-haspopup="dialog"` : ''} aria-label="${esc(c.title)}, ${colOf(c.status).label}${c.word ? `, ${esc(c.word)}` : ''}"></${end}>
  <span class="bx-card__top"><span class="bx-card__g" aria-hidden="true">${kindIcon(c.kind)}</span><span class="bx-card__t">${esc(c.title)}</span>${c.action ? `<span class="bx-card__act" aria-hidden="true">${esc(c.action)}</span>` : ''}</span>
  ${c.word ? `<span class="bx-card__w">${esc(c.word)}</span>` : ''}
  <span class="bx-card__b">${c.body}</span>
  <span class="bx-card__f">${c.kind === 'session' ? `Session · ${esc(c.facts)}` : esc(c.facts)}</span>
</li>`;
};

const boardHTML = (cards) =>
  COLUMNS.map((col) => {
    const list = cards.filter((c) => c.status === col.id);
    return `<section class="bx-col bx-col--${col.tone}" aria-label="${col.label}, ${list.length}">
  <h4 class="bx-col__h">${col.label}<span class="bx-col__n">${list.length}</span></h4>
  <ul class="bx-col__list">${list.map(cardHTML).join('') || '<li class="bx-col__empty">Nothing here</li>'}</ul>
</section>`;
  }).join('');

const ERRORS = [6, 9, 7, 12, 8, 5, 4, 7, 3, 2, 3, 2];
const boardWidgetsHTML = () => `<div class="bx-wgroup" aria-label="Widgets">
  <h4 class="bx-col__h">Widgets<span class="bx-col__n">2</span></h4>
  <div class="bx-wgroup__row">
    <article class="bx-wcard"><p class="bx-wcard__h"><b>Open errors</b><span>shop-web · 24h</span></p><p class="bx-wcard__big">2<em class="bx-up">−5 since yesterday</em></p>${areaHTML(ERRORS, 'bx-area--attn', 26)}</article>
    <article class="bx-wcard"><p class="bx-wcard__h"><b>Checks on main</b><span>shop-web</span></p><ul class="bx-wcard__checks"><li class="is-ok">${I.check}Typecheck</li><li class="is-ok">${I.check}Unit · 142</li><li class="is-ok">${I.check}E2E · 38</li><li class="is-run"><i aria-hidden="true"></i>Preview deploy</li></ul></article>
  </div>
</div>`;

const needCount = (cards) => cards.filter((c) => c.status === 'needs').length;
const boardMeta = (cards) => {
  const n = needCount(cards);
  return `<b>${n} ${n === 1 ? 'needs' : 'need'} you</b> · ${cards.length} items`;
};

/* The board header both layouts share: name, live meta, the real layout switch, Add and settings. */
const boardBar = (layout) => `<div class="bx-win__bar bx-bbar">
  <span class="bx-bbar__name"><b>Payments</b><span class="bx-bbar__meta" ${layout === 'status' ? 'data-bx-meta' : ''}>${boardMeta(seedCards())}</span></span>
  <span class="bx-bbar__acts">
    <span class="bx-seg bx-seg--sm" role="radiogroup" aria-label="Board layout">
      <button type="button" role="radio" aria-checked="${layout === 'status'}" data-bx-layout="work">By status</button>
      <button type="button" role="radio" aria-checked="${layout === 'canvas'}" data-bx-layout="canvas">Canvas</button>
    </span>
    <span class="bx-ibtn" title="Add to board" aria-hidden="true">${SVG('<path d="M12 5v14M5 12h14"/>', 15, 2)}</span>
    <span class="bx-ibtn" title="Board settings" aria-hidden="true">${SVG('<circle cx="6" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18" cy="12" r="1.3"/>', 15, 2)}</span>
  </span>
</div>`;

/* ── 2 · Canvas: the same board, placed by hand ───────────────────────────────────────────────
   The Board's other layout (boards/canvas/BoardCanvas.tsx): cards and widgets on a snapping grid. */

const GRID = { cols: 8, rows: 4 };
const seedLayout = () => ({
  pay: { c: 1, r: 1, w: 3, h: 1 },
  rel: { c: 1, r: 2, w: 3, h: 1 },
  usage: { c: 4, r: 1, w: 5, h: 2 },
  machines: { c: 1, r: 3, w: 3, h: 2 },
  snap: { c: 4, r: 3, w: 3, h: 2 },
});
const WIDGET_NAMES = {
  pay: 'Retry payment intents card',
  rel: 'Release checklist card',
  usage: 'Daily usage',
  machines: 'Machines',
  snap: 'Release gate snapshot',
};

const USAGE = [38, 52, 30, 44, 61, 72, 48, 57, 66, 81, 59, 70, 88, 64];
const MACHINES = [
  ['mac-studio', 'live', 64, '3 sessions'],
  ['build-vps', 'live', 41, '2 sessions'],
  ['studio-mini', 'off', 0, 'Offline'],
];

const canvasCard = (c) => `<span class="bx-card__top"><span class="bx-card__g" aria-hidden="true">${kindIcon(c.kind)}</span><span class="bx-card__t">${esc(c.title)}</span>${c.action ? `<span class="bx-card__act" aria-hidden="true">${esc(c.action)}</span>` : `<span class="bx-card__w bx-card__w--inline">${colOf(c.status).label}</span>`}</span>
<span class="bx-card__b">${c.body}</span>`;

const canvasWidgets = (cards, layout) => {
  const byId = Object.fromEntries(cards.map((c) => [c.id, c]));
  const body = {
    pay: canvasCard(byId.pay),
    rel: canvasCard(byId.rel),
    usage: `<div class="bx-w__h"><b>Daily usage</b><span class="bx-chip">14 days</span></div>
<p class="bx-figure"><b>$4.12</b> today <span>· 418k tokens · <em class="bx-up">−8% vs average</em></span></p>
<div class="bx-w__chart"><div class="bx-bars" aria-hidden="true">${USAGE.map((h, i) => `<i style="--h:${h}%"${i === USAGE.length - 1 ? ' class="is-now"' : ''}></i>`).join('')}</div></div>`,
    machines: `<div class="bx-w__h"><b>Machines</b><span class="bx-chip">CPU</span></div>
<ul class="bx-rows">${MACHINES.map(
      ([m, tone, cpu, s]) =>
        `<li><i class="bx-dot bx-dot--${tone}" aria-hidden="true"></i><span class="bx-rows__n">${m}<small>${s}</small></span>${meterHTML(cpu, `bx-meter--${tone === 'off' ? 'idle' : 'review'}`)}</li>`,
    ).join('')}</ul>`,
    snap: `<div class="bx-w__h"><b>Release gate</b><span class="bx-tag">Snapshot</span></div>
<ul class="bx-checks"><li>${I.check}Typecheck</li><li>${I.check}Unit · 142</li><li>${I.check}E2E · 38</li></ul>
<p class="bx-w__foot">As of 14:28 · posted by Maya</p>`,
  };
  const cells = [];
  for (let r = 1; r <= GRID.rows; r++)
    for (let c = 1; c <= GRID.cols; c++)
      cells.push(`<i class="bx-cell" style="--c:${c};--r:${r}"></i>`);
  return `${cells.join('')}${Object.entries(layout)
    .map(
      ([id, p]) =>
        `<article class="bx-w${byId[id] ? ' bx-w--card' : ''}" tabindex="0" data-bx-w="${id}" style="--c:${p.c};--r:${p.r};--w:${p.w};--h:${p.h}" aria-roledescription="movable widget" aria-label="${WIDGET_NAMES[id]}, column ${p.c}, row ${p.r}">${body[id]}</article>`,
    )
    .join('')}`;
};

/* ── 3 · Agent-built UI in the session ───────────────────────────────────────────────────────
   A Session visual (sessions/session-board.mdx; agent guidance in visualActionPromptGuidance.ts): the agent
   posts self-contained HTML built from Happier's own controls (happier-stats, happier-tabs, happier-table,
   happier-toggle, happier-slider, happier-button, happier-legend) plus its own SVG. It lands in the
   transcript; Pin to Board puts the same item on the session's Board. Selecting files in the table
   marks them on the change map, so the picture and the checklist are one control. */

const FILES = [
  { id: 'totals', p: 'src/cart/totals.ts', n: 'cart/totals.ts', a: 96, d: 31 },
  { id: 'round', p: 'src/cart/round.ts', n: 'cart/round.ts', a: 41, d: 0, isNew: true },
  { id: 'render', p: 'src/invoices/render.ts', n: 'invoices/render.ts', a: 18, d: 11 },
  { id: 'email', p: 'src/receipts/email.ts', n: 'receipts/email.ts', a: 9, d: 6 },
  { id: 'test', p: 'test/cart/totals.test.ts', n: 'totals.test.ts', a: 44, d: 0, isNew: true },
  { id: 'docs', p: 'docs/money.md', n: 'docs/money.md', a: 4, d: 0 },
];
const MAXCH = Math.max(...FILES.map((f) => f.a + f.d));
const NODE_AT = {
  round: [148, 14], docs: [0, 108], totals: [148, 108], test: [296, 108], render: [30, 204], email: [266, 204],
};
const COVERAGE = [81.2, 81.9, 82.4, 82.1, 84.0, 85.3, 86.1, 88.4];
const LOAD_X = [50, 100, 150, 200, 250, 300, 350, 400];
const LAT = [
  ['main', [96, 112, 140, 182, 236, 298, 371, 452]],
  ['this branch', [92, 98, 108, 121, 138, 160, 187, 219]],
];

const mapSVG = () => {
  const node = (f) => {
    const [x, y] = NODE_AT[f.id];
    return `<g class="bxv-n${f.isNew ? ' is-new' : ''}" data-bxv-node="${f.id}" transform="translate(${x} ${y})">
  <rect width="124" height="44" rx="10"/><text class="t" x="12" y="19">${esc(f.n)}</text>
  <text class="s" x="12" y="34"><tspan class="a">+${f.a}</tspan> <tspan class="d">−${f.d}</tspan>${f.isNew ? ' · new' : ''}</text>
  <g class="ok" transform="translate(106 8)"><circle r="7" cx="5" cy="5"/><path d="M1.8 5.2l2.2 2.2 4-4.4"/></g>
</g>`;
  };
  return `<svg class="bxv-map" viewBox="0 0 420 256" role="img" aria-label="Change map: cart/totals.ts now calls the new cart/round.ts; invoices/render.ts, receipts/email.ts and the totals test all read totals; docs/money.md documents the rounding rule.">
  <defs><marker id="bxv-ah" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L8 4L0 8z"/></marker></defs>
  <g class="bxv-e">
    <path d="M210 108V62"/><path d="M92 204C92 178 186 180 186 156"/><path d="M328 204C328 178 234 180 234 156"/><path d="M296 130H276"/>
    <path class="is-doc" d="M62 108C62 62 106 36 144 36"/>
  </g>
  <text class="bxv-l" x="216" y="88">calls</text><text class="bxv-l" x="70" y="58">documents</text>
  ${FILES.map(node).join('')}
</svg>`;
};

const latencySVG = (at) => {
  const L = 44, R = 990, T = 16, B = 196, max = 480;
  const x = (i) => L + ((R - L) * i) / (LOAD_X.length - 1);
  const y = (v) => B - (v / max) * (B - T);
  const grid = [0, 160, 320, 480].map((v) => `<line x1="${L}" x2="${R}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${L - 8}" y="${y(v) + 4}">${v}</text>`).join('');
  const xs = LOAD_X.map((l, i) => `<text class="ax ax--x" x="${x(i)}" y="${B + 18}">${l}</text>`).join('');
  const lines = LAT.map(([, vs], si) => {
    const pts = vs.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    return `<path class="s${si} ar" d="M${x(0)},${B} L${pts.replace(/ /g, ' L')} L${x(vs.length - 1)},${B} Z"/><polyline class="s${si} ln" points="${pts}"/>${vs.map((v, i) => `<circle class="s${si}${i === at ? ' is-at' : ''}" cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${i === at ? 4.5 : 2.6}"/>`).join('')}`;
  }).join('');
  return `<svg class="bxv-ch" viewBox="0 0 1000 236" role="img" aria-label="p95 latency by load: main climbs to 452 ms at 400 requests per second, this branch stays under 220 ms.">
  <g class="grid">${grid}</g><line class="at" x1="${x(at)}" x2="${x(at)}" y1="${T - 4}" y2="${B}"/>${lines}${xs}
  <text class="ax ax--u" x="${R}" y="${B + 34}">requests per second</text>
</svg>`;
};
const latencyRead = (at) =>
  `At <b>${LOAD_X[at]} rps</b>: main <b>${LAT[0][1][at]} ms</b>, this branch <b class="bx-tone--live">${LAT[1][1][at]} ms</b>`;

const reviewWidgetHTML = () => `<article class="bxv" data-bx-widget>
  <header class="bxv__h"><span class="bxv__kind">${I.sparkle}Interactive · built by Claude</span><b class="bxv__title">Review · server-side rounding</b>
    <button type="button" class="bxv__pin" data-bx-pin aria-pressed="false">${I.pin}<span>Pin to Board</span></button></header>
  <div class="bxv__stats">
    <p><small>Tests</small><b>142 / 142</b><span class="bx-up">all passing</span></p>
    <p><small>Changed</small><b>6 files</b><span><span class="bx-add">+212</span> <span class="bx-del">−48</span></span></p>
    <p><small>Coverage</small><b>88.4%</b><span class="bx-up">+7.2 pts</span></p>
    <p><small>Checkout p95</small><b>412 ms</b><span class="bx-up">−12%</span></p>
  </div>
  <div class="bxv__tabs" role="tablist" aria-label="Review views">
    <button type="button" role="tab" aria-selected="true" data-bx-wt="map">Change map</button>
    <button type="button" role="tab" aria-selected="false" tabindex="-1" data-bx-wt="perf">Latency</button>
    <button type="button" role="tab" aria-selected="false" tabindex="-1" data-bx-wt="cov">Coverage</button>
  </div>
  <div class="bxv__p bxv__p--map" data-bx-wp="map" role="tabpanel">
    <div class="bxv__map">${mapSVG()}<ul class="bx-legend"><li><i class="is-before"></i>Changed</li><li><i class="is-live"></i>New file</li><li><i class="is-done"></i>Reviewed</li></ul></div>
    <div class="bxv__files">
      <div class="bxv__bar"><span>Tick each file once you’ve read it</span><label class="bx-toggle"><input type="checkbox" role="switch" data-bx-hide><span aria-hidden="true"></span>Hide reviewed</label></div>
      <table class="bx-ftable">
        <thead><tr><th scope="col"><span class="bx-sr">Reviewed</span></th><th scope="col">File</th><th scope="col">Change</th></tr></thead>
        <tbody>${FILES.map((f, i) => `<tr data-bx-row="${f.id}">
          <td><input type="checkbox" data-bx-file="${i}" aria-label="Reviewed ${esc(f.p)}"></td>
          <td class="bx-ftable__p">${esc(f.p)}</td>
          <td class="bx-ftable__ch"><span class="bx-churn" aria-hidden="true"><i class="bx-add-bg" style="--w:${(f.a / MAXCH) * 100}%"></i><i class="bx-del-bg" style="--w:${(f.d / MAXCH) * 100}%"></i></span><span class="bx-ftable__n"><span class="bx-add">+${f.a}</span> <span class="bx-del">−${f.d}</span></span></td>
        </tr>`).join('')}</tbody>
      </table>
    </div>
  </div>
  <div class="bxv__p" data-bx-wp="perf" role="tabpanel" hidden>
    <div class="bxv__bar"><span data-bx-lat-read>${latencyRead(3)}</span><label class="bx-slider"><span>Load</span><input type="range" min="0" max="${LOAD_X.length - 1}" step="1" value="3" data-bx-load aria-label="Requests per second"></label></div>
    <div data-bx-perf>${latencySVG(3)}</div>
    <ul class="bx-legend"><li><i class="is-before"></i>main</li><li><i class="is-live"></i>this branch</li></ul>
  </div>
  <div class="bxv__p" data-bx-wp="cov" role="tabpanel" hidden>
    <div class="bx-cov">
      <div class="bx-cov__chart">${areaHTML(COVERAGE, 'bx-area--live', 44)}<span class="bx-cov__goal" aria-hidden="true"><em>Goal 85%</em></span></div>
      <ul class="bx-legend"><li><i class="is-live"></i>Line coverage, last 8 commits</li><li><i class="is-goal"></i>Team goal</li></ul>
      <ul class="bx-cov__mods">${[['src/cart', 96], ['src/invoices', 84], ['src/receipts', 79]]
        .map(([m, v]) => `<li><span>${m}</span>${meterHTML(v, v >= 85 ? 'bx-meter--live' : 'bx-meter--attn')}<b>${v}%</b></li>`)
        .join('')}</ul>
    </div>
  </div>
  <footer class="bxv__foot" data-bx-foot>
    <span class="bx-widget__count"><span class="bx-ring-mini" data-bx-ring style="--p:0%"></span><span data-bx-count>0 of ${FILES.length} reviewed</span></span>
    <div class="bx-widget__acts">
      <button type="button" class="bx-btn" data-bx-changes>Ask for changes</button>
      <button type="button" class="bx-btn bx-btn--primary" data-bx-approve disabled>Approve &amp; merge</button>
    </div>
  </footer>
</article>`;

const SESSION_SEED = `<div class="bx-msg bx-msg--you">Is this ready? Show me what changed before I merge.</div>
<div class="bx-msg bx-msg--agent"><p class="bx-msg__by">${agentAv('Claude Code', 12)}Claude Code</p>Yes. Totals are rounded once on the server, so cart, invoice and receipt agree. Here is a review you can work through: tick each file as you read it, check latency under load, then approve or send it back.</div>
${reviewWidgetHTML()}`;

/* ── Showcase markup ─────────────────────────────────────────────────────────────────────── */

const TABS = [
  { id: 'work', title: 'Work board', sub: 'Fills itself from your sessions' },
  { id: 'canvas', title: 'Canvas', sub: 'The same board, placed by hand' },
];

const NOTES = {
  work: 'Sessions, runs, tasks, workflows and machines sort themselves by status as they change. Open a card to read where it stands; a card that needs you opens its Inbox item right over the board, so you answer without leaving it.',
  canvas:
    'Switch the same board to Canvas and place cards and widgets where you want them. Drag one, or focus it and use the arrow keys; it snaps to the grid. On a phone the board stacks by status.',
};
const AGENT_NOTE =
  'Ask for a review and the agent builds one from Happier’s own controls and its own drawing. It follows your theme, your choices go straight back to the agent, and Pin keeps it on the session’s Board.';

const SHOWCASE_HTML = `<div class="bx" data-bx>
  <div class="bx-tabs" role="tablist" aria-label="Boards showcase">
    ${TABS.map(
      (t, i) =>
        `<button type="button" role="tab" id="bx-t-${t.id}" aria-controls="bx-p-${t.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-bx-tab="${t.id}"><span class="bx-tabs__n">${i + 1}</span><span class="bx-tabs__t"><b>${esc(t.title)}</b><span>${t.sub}</span></span></button>`,
    ).join('')}
  </div>

  <div class="ed-plate bx-stage" data-palette="glacier" data-disc="0.5,0.18,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="bx-panel" role="tabpanel" id="bx-p-work" aria-labelledby="bx-t-work" data-bx-panel="work">
      <div class="bx-win bx-glass bx-win--board">
        ${boardBar('status')}
        <div class="bx-boardwrap">
          ${boardWidgetsHTML()}
          <div class="bx-board" data-bx-board>${boardHTML(seedCards())}</div>
          <div class="bx-over" data-bx-over role="dialog" aria-modal="false" aria-labelledby="bx-over-t" hidden></div>
        </div>
      </div>
      <p class="bx-note">${NOTES.work}</p>
    </div>

    <div class="bx-panel" role="tabpanel" id="bx-p-canvas" aria-labelledby="bx-t-canvas" data-bx-panel="canvas" hidden>
      <div class="bx-win bx-glass">
        ${boardBar('canvas')}
        <div class="bx-canvas" data-bx-canvas style="--cols:${GRID.cols};--rows:${GRID.rows}">${canvasWidgets(seedCards(), seedLayout())}</div>
        <div class="bx-canvas__foot"><span>Snap to grid · on</span><button type="button" class="bx-link" data-bx-reset-layout>Reset layout</button></div>
        <p class="bx-sr" aria-live="polite" data-bx-canvas-live></p>
      </div>
      <p class="bx-note">${NOTES.canvas}</p>
    </div>

  </div>
</div>`;

/* The agent-built review gets its own section: the Sessions page shows the kinds of visuals (Mermaid, charts,
   live widgets); this one shows an interactive app the agent built, and where it goes next. */
const AGENT_HTML = `<div class="bx" data-bxa>
  <div class="ed-plate bx-stage" data-palette="glacier" data-disc="0.5,0.18,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="bx-panel">
      <div class="bx-win bx-glass bx-win--session">
        <div class="bx-win__bar">
          ${agentAv('Claude Code', 16)}
          <span class="bx-win__title">Move cart totals to server-side rounding</span>
          <span class="bx-win__meta">Claude Code · shop-web · mac-studio</span>
          <button type="button" class="bx-link" data-bx-replay>Replay</button>
        </div>
        <div class="bx-thread" data-bx-thread aria-live="polite">${SESSION_SEED}</div>
      </div>
    </div>
  </div>
  <ul class="bx-facts" data-quiet>
    <li>${I.check}Tabs, sliders, tables, toggles and buttons from Happier</li>
    <li>${I.check}Follows your light or dark theme</li>
    <li>${I.check}Runs sandboxed on web, desktop, iOS and Android</li>
    <li>${I.check}Pin to board, save as an Artifact or as your widget</li>
  </ul>
</div>`;

/* ── Widget gallery: "Add to Home" ────────────────────────────────────────────────────────────
   Mirrors the add surface (widgetAddTranslations): "Search widgets", Built in grouped by where the data lives
   (titles from builtinWidgetDescriptorV1), Your widgets, Make one (Markdown / HTML), Find more widgets
   (Plugins), Ask the agent for a widget ("Drafts it in the composer; nothing is sent until you do"), and a
   "Preview · live" of the picked widget with your own data before anything is added. */

const WG = [
  ['Session details', [
    ['summary', 'Session summary', 'Approvals waiting, subagents, changed files and context for the session you choose.'],
    ['plan', 'Agent plan', 'The agent’s to-do list for the session you choose.'],
    ['changes', 'Changes', 'Review file changes in the session you choose.'],
  ]],
  ['Projects', [
    ['readiness', 'Readiness', 'What a Project still needs before agents can work in it.'],
    ['psessions', 'Sessions', 'Sessions running in this Project right now.'],
    ['lchanges', 'Local changes', 'Uncommitted work in each checkout.'],
  ]],
  ['Usage', [
    ['daily', 'Usage over time', 'Tokens and cost per day across your agents.'],
    ['limits', 'Limits', 'How close each account is to its plan limit, and when it resets.'],
    ['coach', 'Coach', 'One suggestion to get more from your plan this week.'],
  ]],
  ['Machines', [
    ['vitals', 'Vitals', 'CPU, memory and disk for the machine you choose.'],
    ['fleet', 'Machines', 'Every machine, online or not, and what runs on it.'],
    ['left', 'Left behind', 'Worktrees and processes nobody is using any more.'],
  ]],
  ['Your widgets', [
    ['mine-review', 'Release review', 'Saved from a session · HTML'],
    ['mine-p95', 'Checkout p95', 'Saved by you · Chart'],
  ]],
];
const WG_DAILY = [44, 61, 38, 72, 55, 80, 66, 92, 58, 70, 84, 63, 77, 88];
const WG_PREV = {
  summary: () => `<p class="bwg-k"><i class="bx-dot bx-dot--live"></i>Step 3 of 5 in the plan</p><dl class="bwg-facts"><div><dd>1</dd><dt>approval waiting</dt></div><div><dd>6</dd><dt>changed</dt></div><div><dd>38%</dd><dt>context</dt></div></dl>`,
  plan: () => `<ol class="bsd-plan">${PLAN.map(([t, st]) => `<li class="${st ? `is-${st}` : ''}"><i aria-hidden="true">${st === 'done' ? I.check : ''}</i>${t}</li>`).join('')}</ol>`,
  changes: () => `<ul class="bwg-rows">${FILES.slice(0, 4).map((f) => `<li><code>${esc(f.n)}</code><span><span class="bx-add">+${f.a}</span> <span class="bx-del">−${f.d}</span></span></li>`).join('')}</ul>`,
  readiness: () => `<ul class="bwg-checks"><li class="is-ok">${I.check}Repository connected</li><li class="is-ok">${I.check}Install script works</li><li class="is-ok">${I.check}Tests run on a machine</li><li class="is-todo"><i></i>Add a deploy target</li></ul>`,
  psessions: () => `<ul class="bwg-rows"><li><span><i class="bx-dot bx-dot--live"></i>Refactor billing webhooks</span><small>Working</small></li><li><span><i class="bx-dot bx-dot--attn"></i>Retry payment intents</span><small>Needs you</small></li><li><span><i class="bx-dot bx-dot--idle"></i>Invoice PDFs VAT line</span><small>Finished</small></li></ul>`,
  lchanges: () => `<ul class="bwg-rows"><li><span>main</span><small>Clean</small></li><li><span>fix/rounding</span><small><span class="bx-add">+212</span> <span class="bx-del">−48</span></small></li><li><span>feat/retries</span><small>3 files</small></li></ul>`,
  daily: () => `<p class="bwg-big">$4.12 <small>today · 418k tokens</small></p><div class="bx-bars bwg-bars" aria-hidden="true">${WG_DAILY.map((h, i) => `<i style="--h:${h}%"${i === WG_DAILY.length - 1 ? ' class="is-now"' : ''}></i>`).join('')}</div>`,
  limits: () => `<ul class="bwg-meters"><li><span>Claude Max · work</span>${meterHTML(72, 'bx-meter--attn')}<small>72% · resets in 2h</small></li><li><span>Claude Max · personal</span>${meterHTML(18, 'bx-meter--live')}<small>18%</small></li><li><span>Codex Pro</span>${meterHTML(41, 'bx-meter--review')}<small>41% · resets Fri</small></li></ul>`,
  coach: () => `<p class="bwg-tip">${I.sparkle}<span>Most of your long sessions start after 18:00, when your work account is near its limit. Starting them on the personal account first would save a reset wait.</span></p>`,
  vitals: () => `<ul class="bwg-meters"><li><span>CPU</span>${meterHTML(64, 'bx-meter--review')}<small>64%</small></li><li><span>Memory</span>${meterHTML(52, 'bx-meter--review')}<small>33 of 64 GB</small></li><li><span>Disk</span>${meterHTML(81, 'bx-meter--attn')}<small>81%</small></li></ul>`,
  fleet: () => `<ul class="bx-rows">${MACHINES.map(([m, tone, cpu, s]) => `<li><i class="bx-dot bx-dot--${tone}" aria-hidden="true"></i><span class="bx-rows__n">${m}<small>${s}</small></span>${meterHTML(cpu, `bx-meter--${tone === 'off' ? 'idle' : 'review'}`)}</li>`).join('')}</ul>`,
  left: () => `<ul class="bwg-rows"><li><span>fix/old-tax</span><small>Worktree · 9 days</small></li><li><span>vite dev :5173</span><small>Process · 2 days</small></li><li><span>feat/webhooks-v1</span><small>Worktree · 3 weeks</small></li></ul>`,
  'mine-review': () => `<div class="bxv__stats bwg-stats"><p><small>Tests</small><b>142 / 142</b></p><p><small>Changed</small><b>6 files</b></p><p><small>Coverage</small><b>88.4%</b></p></div>`,
  'mine-p95': () => `<p class="bwg-big">412 <small>ms · −12%</small></p>${areaHTML(P95, 'bx-area--review', 34)}`,
};
const WG_ALL = WG.flatMap(([g, items]) => items.map(([id, t, d]) => ({ id, t, d, g })));
const wgPreview = (id) => {
  const w = WG_ALL.find((x) => x.id === id);
  return `<p class="bwg-pv__h"><b>${esc(w.t)}</b><span>${w.g === 'Your widgets' ? 'Your widget' : 'Built in'}</span></p>
  <article class="bwg-card">${WG_PREV[id]()}</article>
  <p class="bwg-pv__d">${esc(w.d)}</p>`;
};
const WGALLERY_HTML = `<div class="bwg" data-bwg>
  <div class="ed-plate bx-stage" data-palette="sand" data-disc="0.5,0.18,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="bwg-sheet bx-glass" role="dialog" aria-label="Add to Home (illustration)">
      <div class="bwg-top"><span><b>Add to Home</b><small>Only you see your Home · on every device</small></span><span class="bx-ibtn" aria-hidden="true">${I.x}</span></div>
      <div class="bwg-cols">
        <div class="bwg-list">
          <label class="bwg-search">${SVG('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4-4"/>', 14, 2)}<span class="bx-sr">Search widgets</span><input type="search" placeholder="Search widgets" autocomplete="off" data-bwg-q></label>
          <div class="bwg-scroll" data-bwg-list>
            ${WG.map(([g, items]) => `<section class="bwg-g" data-bwg-g><h5>${g === 'Your widgets' ? g : `${g}`}</h5><ul>${items.map(([id, t]) => `<li><button type="button" class="bwg-item${id === 'daily' ? ' is-on' : ''}" data-bwg-pick="${id}" aria-pressed="${id === 'daily'}">${esc(t)}</button></li>`).join('')}</ul></section>`).join('')}
            <section class="bwg-g bwg-g--more"><ul>
              <li><span class="bwg-item bwg-item--quiet">${I.doc}Make one<small>Markdown · HTML</small></span></li>
              <li><span class="bwg-item bwg-item--quiet">${SVG('<path d="M12 5v14M5 12h14"/>', 14, 2)}Find more widgets<small>Plugins</small></span></li>
              <li><span class="bwg-item bwg-item--quiet">${I.sparkle}Ask the agent for a widget<small>Drafts it in the composer</small></span></li>
            </ul></section>
          </div>
        </div>
        <div class="bwg-pv">
          <p class="bwg-live"><i class="bx-dot bx-dot--live"></i>Preview · live</p>
          <div data-bwg-pv>${wgPreview('daily')}</div>
          <div class="bwg-add"><span class="bwg-hint">It shows your own data before anything is added.</span><button type="button" class="bx-btn bx-btn--primary" data-bwg-add>Add to Home</button></div>
        </div>
      </div>
    </div>
  </div>
</div>`;

function mountGallery(sec) {
  const root = sec.querySelector('[data-bwg]');
  if (!root) return;
  const pv = root.querySelector('[data-bwg-pv]');
  const add = root.querySelector('[data-bwg-add]');
  let cur = 'daily';
  const added = new Set();
  const syncAdd = () => {
    add.textContent = added.has(cur) ? 'Added' : 'Add to Home';
    add.disabled = added.has(cur);
  };
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-bwg-pick]');
    if (b) {
      cur = b.dataset.bwgPick;
      root.querySelectorAll('[data-bwg-pick]').forEach((x) => {
        const on = x === b;
        x.classList.toggle('is-on', on);
        x.setAttribute('aria-pressed', String(on));
      });
      pv.innerHTML = wgPreview(cur);
      syncAdd();
      return;
    }
    if (e.target.closest('[data-bwg-add]') && !added.has(cur)) {
      added.add(cur);
      syncAdd();
    }
  });
  root.querySelector('[data-bwg-q]')?.addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    root.querySelectorAll('[data-bwg-g]').forEach((g) => {
      let any = false;
      g.querySelectorAll('[data-bwg-pick]').forEach((x) => {
        const hit = !q || x.textContent.toLowerCase().includes(q);
        x.parentElement.hidden = !hit;
        any = any || hit;
      });
      g.hidden = !any;
    });
  });
}

/* ── Beside every session: the shared Session board and your Companion ──────────────────────
   The Companion is not a panel. It reserves an inset beside the transcript inside the session pane and
   stacks a few cards there, on the edge you choose (SessionCompanionHost: "never floats over the transcript
   or composer"; 12px rail padding, no surface of its own). Copy follows sessionCompanionTranslations and
   sessionBoardTranslations: Session summary, Plan ("Claude’s to-do list for this session"), board widgets
   ("· on the board"), Add to companion / Remove from companion, "Only you see your Companion". */

const P95 = [468, 455, 461, 440, 436, 429, 431, 420, 418, 414, 416, 412];
const PLAN = [
  ['Read the cart, invoice and receipt totals', 'done'],
  ['Add one rounding helper on the server', 'done'],
  ['Move every total onto it', 'cur'],
  ['Run the full test suite', ''],
  ['Open the pull request', ''],
];
const COMPANION = {
  summary: () => `<div class="bsd-w__h"><b>Session summary</b></div>
  <p class="bsd-status"><i aria-hidden="true"></i>Step 3 of 5 in the plan</p>
  <dl class="bsd-facts">
    <div><dd>1 of 2</dd><dt>subagents</dt></div>
    <div><dd>6</dd><dt>changed</dt></div>
    <div><dd>38%</dd><dt>context</dt></div>
  </dl>`,
  plan: () => `<div class="bsd-w__h"><b>Plan</b><span>3 of 5</span></div>
  <p class="bsd-sub">Claude’s to-do list for this session</p>
  <ol class="bsd-plan">${PLAN.map(([t, st]) => `<li class="${st ? `is-${st}` : ''}"><i aria-hidden="true">${st === 'done' ? I.check : ''}</i>${t}</li>`).join('')}</ol>`,
  p95: () => `<div class="bsd-w__h"><b>Checkout p95</b><span>On the board</span></div>
  <p class="bsd-big">412<small> ms</small><em class="bx-up">−12%</em></p>
  ${areaHTML(P95, 'bx-area--review bsd-spark', 30)}`,
  rule: () => `<div class="bsd-w__h"><b>Rounding rule</b><span>On the board</span></div>
  <p class="bsd-note">Round half-even, once, on the server. Clients only display the total.</p>`,
};
const compWidget = (id) =>
  `<article class="bsd-w" data-bsd-w="${id}">${COMPANION[id]()}<button type="button" class="bsd-w__x" data-bsd-remove="${id}" aria-label="Remove from companion">${I.x}</button></article>`;

const BESIDE_HTML = `<div class="bsd" data-bsd data-side="right" data-view="chat">
  <div class="bsd-top" data-quiet>
    <div class="bx-seg" role="radiogroup" aria-label="Companion side">
      <span class="bsd-top__l">Companion on the</span>
      <button type="button" role="radio" aria-checked="false" data-bsd-side="left">Left</button>
      <button type="button" role="radio" aria-checked="true" data-bsd-side="right">Right</button>
    </div>
    <p class="bsd-top__hint">${I.lock}Only you see your Companion</p>
  </div>
  <div class="ed-plate bsd-stage" data-palette="sand" data-disc="0.5,0.18,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="bx-win bx-glass bsd-win">
      <div class="bx-win__bar">
        ${agentAv('Claude Code', 16)}
        <span class="bx-win__title">Move cart totals to server-side rounding</span>
        <button type="button" class="bsd-fold" data-bsd-fold aria-expanded="false" aria-label="Show companion, 3 items">${SVG('<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M14.5 4.5v15"/>', 14, 1.8)}<small data-bsd-n>3</small></button>
        <div class="bx-seg bx-seg--sm" role="radiogroup" aria-label="Session view">
          <button type="button" role="radio" aria-checked="true" data-bsd-view="chat">Chat</button>
          <button type="button" role="radio" aria-checked="false" data-bsd-view="board">Board <small>3</small></button>
        </div>
      </div>
      <div class="bsd-body">
        <div class="bsd-chat" data-bsd-pane="chat">
          <div class="bsd-feed">
            <div class="bx-msg bx-msg--you">Round totals once, on the server. Cart, invoice and receipt must agree.</div>
            <div class="bx-msg bx-msg--agent"><p class="bx-msg__by">${agentAv('Claude Code', 12)}Claude Code</p>I’ll add one rounding helper on the server and move every total onto it.</div>
            <div class="bsd-tool"><i>${I.play}</i><span>Edited</span><code>src/cart/round.ts</code><span class="bx-add">+41</span></div>
            <div class="bsd-tool"><i>${I.play}</i><span>Edited</span><code>src/cart/totals.ts</code><span><span class="bx-add">+96</span> <span class="bx-del">−31</span></span></div>
            <div class="bx-msg bx-msg--you">Pin the rounding rule to the board so Sam sees it.</div>
            <div class="bx-msg bx-msg--agent"><p class="bx-msg__by">${agentAv('Claude Code', 12)}Claude Code</p>Pinned to the session’s Board, next to the latency chart.</div>
          </div>
          <div class="bsd-composer" aria-hidden="true"><span>Message Claude Code…</span><i>${SVG('<path d="M12 19V5M6 11l6-6 6 6"/>', 14, 2.2)}</i></div>
        </div>
        <aside class="bsd-float" data-bsd-float aria-label="Companion, only you see it">
          ${['summary', 'plan', 'p95'].map(compWidget).join('')}
        </aside>
        <div class="bsd-board" data-bsd-pane="board" hidden>
          <p class="bsd-board__h"><b>Board</b><span>${I.team}Shared with everyone here</span></p>
          <div class="bsd-board__grid">
            <article class="bsd-card"><span class="bsd-kind">Note · pinned by Claude</span><p>Round half-even, once, on the server. Clients only display the total.</p><button type="button" class="bsd-add" data-bsd-add="rule">${I.pin}Add to companion</button></article>
            <article class="bsd-card"><span class="bsd-kind">Snapshot by you · 14:02</span><div class="bsd-snap"><span>Tests <b>142 / 142</b></span><span>Files <b>6</b></span></div>${meterHTML(100, 'bx-meter--live')}</article>
            <article class="bsd-card bsd-card--wide"><span class="bsd-kind">Checkout p95 · Production · live for each viewer</span>${areaHTML(P95, 'bx-area--review', 26)}<button type="button" class="bsd-add" data-bsd-add="p95">${I.pin}Add to companion</button></article>
          </div>
        </div>
      </div>
    </div>
  </div>
  <div class="bsd-notes">
    <p><b>Session board.</b> Pin notes, charts, tables and live views to the session. Everyone in it sees the same board, and a snapshot shows who posted it and when.</p>
    <p><b>Companion.</b> Keep the session summary, the agent’s plan or any board widget beside your chat, on the side you choose. It never covers the transcript, it folds into a header button on narrow windows and phones, and only you see it.</p>
  </div>
</div>`;

function mountBeside(sec) {
  const root = sec.querySelector('[data-bsd]');
  if (!root) return;
  const q = (s) => root.querySelector(s);
  const qa = (s) => [...root.querySelectorAll(s)];
  const float = q('[data-bsd-float]');
  const setRadio = (attr, val) =>
    qa(`[${attr}]`).forEach((b) =>
      b.setAttribute('aria-checked', String(b.getAttribute(attr) === val)),
    );
  qa('[data-bsd-side]').forEach((b) =>
    b.addEventListener('click', () => {
      root.dataset.side = b.dataset.bsdSide;
      setRadio('data-bsd-side', b.dataset.bsdSide);
    }),
  );
  qa('[data-bsd-view]').forEach((b) =>
    b.addEventListener('click', () => {
      const v = b.dataset.bsdView;
      root.dataset.view = v;
      setRadio('data-bsd-view', v);
      qa('[data-bsd-pane]').forEach(
        (p) => (p.hidden = p.dataset.bsdPane !== v),
      );
    }),
  );
  const fold = q('[data-bsd-fold]');
  fold?.addEventListener('click', () => {
    const open = root.dataset.fold !== 'open';
    root.dataset.fold = open ? 'open' : '';
    fold.setAttribute('aria-expanded', String(open));
  });
  const syncAdd = () => {
    const n = float.querySelectorAll('[data-bsd-w]').length;
    const nEl = q('[data-bsd-n]');
    if (nEl) nEl.textContent = String(n);
    fold?.setAttribute('aria-label', `${root.dataset.fold === 'open' ? 'Hide' : 'Show'} companion, ${n} items`);
    syncAddButtons();
  };
  const syncAddButtons = () =>
    qa('[data-bsd-add]').forEach((b) => {
      const on = !!float.querySelector(`[data-bsd-w="${b.dataset.bsdAdd}"]`);
      b.toggleAttribute('data-on', on);
      b.innerHTML = on
        ? `${I.check}In your companion`
        : `${I.pin}Add to companion`;
    });
  root.addEventListener('click', (e) => {
    const add = e.target.closest('[data-bsd-add]');
    if (add && !add.hasAttribute('data-on')) {
      float.insertAdjacentHTML('afterbegin', compWidget(add.dataset.bsdAdd));
      const w = float.firstElementChild;
      if (!reduced()) {
        w.classList.add('is-new');
        requestAnimationFrame(() =>
          requestAnimationFrame(() => w.classList.remove('is-new')),
        );
      }
      syncAdd();
      return;
    }
    const rm = e.target.closest('[data-bsd-remove]');
    if (rm) {
      rm.closest('[data-bsd-w]')?.remove();
      syncAdd();
    }
  });
  syncAdd();
}

/* ── Behaviour ───────────────────────────────────────────────────────────────────────────── */

function mountShowcase(el) {
  const root = el.querySelector('[data-bx]');
  if (!root) return;
  const reduce = reduced();
  const narrow = window.matchMedia('(max-width: 720px)');
  let cards = seedCards();

  // Tabs: click, and arrow/Home/End keys across the tablist.
  const tabs = [...root.querySelectorAll('[data-bx-tab]')];
  const panels = [...root.querySelectorAll('[data-bx-panel]')];
  const select = (id, focus) => {
    tabs.forEach((t) => {
      const on = t.dataset.bxTab === id;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    });
    panels.forEach((p) => (p.hidden = p.dataset.bxPanel !== id));
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(t.dataset.bxTab));
    t.addEventListener('keydown', (e) => {
      const k = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (k === undefined) return;
      e.preventDefault();
      select(tabs[(k + tabs.length) % tabs.length].dataset.bxTab, true);
    });
  });
  // The board's own layout switch moves between its two layouts (tabs 1 and 2).
  root.addEventListener('click', (e) => {
    const lay = e.target.closest('[data-bx-layout]');
    if (!lay || lay.getAttribute('aria-checked') === 'true') return;
    select(lay.dataset.bxLayout);
    root.querySelector(`[data-bx-panel="${lay.dataset.bxLayout}"] [data-bx-layout="${lay.dataset.bxLayout}"]`)?.focus();
  });

  // 1 · By status: open a card to read and answer it without leaving the board.
  const board = root.querySelector('[data-bx-board]');
  const over = root.querySelector('[data-bx-over]');
  const meta = root.querySelector('[data-bx-meta]');
  const needsPin = root.querySelector('[data-bx-needs]');
  let openId = null;
  let opener = null;

  const renderBoard = () => {
    board.innerHTML = boardHTML(cards);
    board.querySelectorAll('[data-bx-card]').forEach((b) => b.closest('.bx-card').classList.toggle('is-open', b.dataset.bxCard === openId));
    if (meta) meta.innerHTML = boardMeta(cards);
    const n = needCount(cards);
    if (needsPin) needsPin.textContent = `${n} ${n === 1 ? 'needs' : 'need'} you`;
    paint(board);
  };
  const renderOver = () => {
    const c = cards.find((x) => x.id === openId);
    if (!c) return;
    const col = colOf(c.status);
    const asking = c.ask && c.status === 'needs';
    over.innerHTML = `<div class="bx-over__head">
  <span class="bx-card__g" aria-hidden="true">${kindIcon(c.kind, 18)}</span><div>${asking && c.inbox ? `<p class="bx-over__from">Inbox · ${esc(c.inbox)}</p>` : ''}<h5 id="bx-over-t">${esc(c.title)}</h5><p>${c.agent ? `${esc(c.agent)} · ` : ''}${esc(c.facts)} · <span class="bx-tone--${col.tone}">${c.word && c.status === 'needs' ? esc(c.word) : col.label}</span></p></div>
  <button type="button" class="bx-x" data-bx-close aria-label="Close">${I.x}</button>
</div>
<div class="bx-over__thread">${c.thread.map(([who, t]) => `<div class="bx-msg bx-msg--${who}">${t}</div>`).join('')}</div>
${asking ? `<div class="bx-ask"><p>${c.ask.q}</p><div><button type="button" class="bx-btn" data-bx-ans="no">${esc(c.ask.no)}</button><button type="button" class="bx-btn bx-btn--primary" data-bx-ans="yes">${esc(c.ask.yes)}</button></div></div>` : ''}
<form class="bx-compose" data-bx-compose><label class="bx-sr" for="bx-compose-in">Reply</label><input id="bx-compose-in" autocomplete="off" placeholder="${c.agent ? `Reply to ${esc(c.agent)}…` : 'Add a note…'}"><button type="submit" class="bx-btn bx-btn--primary">Send</button></form>`;
    paint(over);
    const th = over.querySelector('.bx-over__thread');
    if (th) th.scrollTop = th.scrollHeight;
  };
  const openCard = (id, from) => {
    openId = id;
    opener = from || null;
    over.hidden = false;
    renderOver();
    renderBoard();
    requestAnimationFrame(() => over.classList.add('is-in'));
    over.querySelector('[data-bx-close]')?.focus();
  };
  const closeCard = () => {
    if (!openId) return;
    const id = openId;
    openId = null;
    over.classList.remove('is-in');
    const done = () => { if (!openId) over.hidden = true; };
    reduce ? done() : setTimeout(done, 220);
    renderBoard();
    (board.querySelector(`[data-bx-card="${id}"]`) || opener)?.focus();
  };
  board.addEventListener('click', (e) => {
    const b = e.target.closest('[data-bx-card]');
    if (b) openCard(b.dataset.bxCard, b);
  });
  over.addEventListener('click', (e) => {
    if (e.target.closest('[data-bx-close]')) return closeCard();
    const ans = e.target.closest('[data-bx-ans]');
    if (!ans) return;
    const c = cards.find((x) => x.id === openId);
    if (!c?.ask) return;
    const yes = ans.dataset.bxAns === 'yes';
    c.thread = [...c.thread, ['you', esc(yes ? c.ask.yes : c.ask.no)], ['agent', yes ? 'Thanks. Starting now.' : 'Understood. I’ll take the other route.']];
    c.status = 'working';
    delete c.word;
    delete c.action;
    c.body = yes ? c.ask.yesBody : c.ask.noBody;
    renderOver();
    renderBoard();
    over.querySelector('[data-bx-close]')?.focus();
  });
  over.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = over.querySelector('#bx-compose-in');
    const text = input?.value.trim();
    const c = cards.find((x) => x.id === openId);
    if (!text || !c) return;
    c.thread = [...c.thread, ['you', esc(text)], ['agent', 'Got it. I’ll fold that in next.']];
    renderOver();
    over.querySelector('#bx-compose-in')?.focus();
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openId) closeCard();
  });
  renderBoard();

  // 2 · Canvas: drag or arrow keys, snapping to the grid, never overlapping.
  const canvas = root.querySelector('[data-bx-canvas]');
  const live = root.querySelector('[data-bx-canvas-live]');
  let layout = seedLayout();
  const fits = (id, c, r) => {
    const p = layout[id];
    if (c < 1 || r < 1 || c + p.w - 1 > GRID.cols || r + p.h - 1 > GRID.rows) return false;
    return Object.entries(layout).every(
      ([o, qq]) => o === id || c + p.w - 1 < qq.c || qq.c + qq.w - 1 < c || r + p.h - 1 < qq.r || qq.r + qq.h - 1 < r,
    );
  };
  const place = (id, c, r) => {
    if (!fits(id, c, r)) return false;
    Object.assign(layout[id], { c, r });
    const w = canvas.querySelector(`[data-bx-w="${id}"]`);
    w.style.setProperty('--c', c);
    w.style.setProperty('--r', r);
    w.setAttribute('aria-label', `${WIDGET_NAMES[id]}, column ${c}, row ${r}`);
    return true;
  };
  const say = (t) => live && (live.textContent = t);
  canvas.addEventListener('keydown', (e) => {
    const w = e.target.closest('[data-bx-w]');
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!w || !d || narrow.matches) return;
    e.preventDefault();
    const id = w.dataset.bxW;
    const p = layout[id];
    say(place(id, p.c + d[0], p.r + d[1]) ? `${WIDGET_NAMES[id]} moved to column ${layout[id].c}, row ${layout[id].r}` : `${WIDGET_NAMES[id]} can’t move there`);
  });
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    const w = e.target.closest('[data-bx-w]');
    if (!w || narrow.matches || e.button !== 0) return;
    const rect = canvas.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(canvas).columnGap) || 0;
    const id = w.dataset.bxW;
    drag = { id, w, x: e.clientX, y: e.clientY, c: layout[id].c, r: layout[id].r, px: (rect.width + gap) / GRID.cols, py: (rect.height + gap) / GRID.rows };
    w.setPointerCapture(e.pointerId);
    w.classList.add('is-drag');
    canvas.classList.add('is-arranging');
    w.focus({ preventScroll: true });
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const c = drag.c + Math.round((e.clientX - drag.x) / drag.px);
    const r = drag.r + Math.round((e.clientY - drag.y) / drag.py);
    const p = layout[drag.id];
    if (c !== p.c || r !== p.r) place(drag.id, c, r);
  });
  const endDrag = () => {
    if (!drag) return;
    drag.w.classList.remove('is-drag');
    canvas.classList.remove('is-arranging');
    const p = layout[drag.id];
    if (p.c !== drag.c || p.r !== drag.r) say(`${WIDGET_NAMES[drag.id]} moved to column ${p.c}, row ${p.r}`);
    drag = null;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  root.querySelector('[data-bx-reset-layout]')?.addEventListener('click', () => {
    layout = seedLayout();
    canvas.innerHTML = canvasWidgets(cards, layout);
    say('Layout reset');
  });
}


function mountAgent(el) {
  const root = el.querySelector('[data-bxa]');
  if (!root) return;
  // Agent-built review: the table, the change map and the footer share one selection.
  const thread = root.querySelector('[data-bx-thread]');
  const wireReview = () => {
    const boxes = [...thread.querySelectorAll('[data-bx-file]')];
    const count = thread.querySelector('[data-bx-count]');
    const ring = thread.querySelector('[data-bx-ring]');
    const approve = thread.querySelector('[data-bx-approve]');
    const foot = thread.querySelector('[data-bx-foot]');
    const hide = thread.querySelector('[data-bx-hide]');
    const nodeOf = (id) => thread.querySelector(`[data-bxv-node="${id}"]`);
    const update = () => {
      const n = boxes.filter((b) => b.checked).length;
      if (count) count.textContent = `${n} of ${boxes.length} reviewed`;
      if (ring) ring.style.setProperty('--p', `${(n / boxes.length) * 100}%`);
      if (approve) approve.disabled = n < boxes.length;
      boxes.forEach((b) => {
        const tr = b.closest('tr');
        tr.classList.toggle('is-done', b.checked);
        tr.hidden = !!hide?.checked && b.checked;
        nodeOf(tr.dataset.bxRow)?.classList.toggle('is-done', b.checked);
      });
    };
    boxes.forEach((b) => b.addEventListener('change', update));
    hide?.addEventListener('change', update);
    // Hovering or focusing a row lights its file on the map; clicking a node ticks its row.
    const hot = (id, on) => nodeOf(id)?.classList.toggle('is-hot', on);
    thread.querySelectorAll('[data-bx-row]').forEach((tr) => {
      const id = tr.dataset.bxRow;
      tr.addEventListener('pointerenter', () => hot(id, true));
      tr.addEventListener('pointerleave', () => hot(id, false));
      tr.addEventListener('focusin', () => hot(id, true));
      tr.addEventListener('focusout', () => hot(id, false));
    });
    thread.querySelectorAll('[data-bxv-node]').forEach((g) =>
      g.addEventListener('click', () => {
        const box = thread.querySelector(`[data-bx-row="${g.dataset.bxvNode}"] [data-bx-file]`);
        if (!box || box.disabled) return;
        box.checked = !box.checked;
        update();
      }),
    );
    const wt = [...thread.querySelectorAll('[data-bx-wt]')];
    const pickWt = (id, focus) => {
      wt.forEach((t) => {
        const on = t.dataset.bxWt === id;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        if (on && focus) t.focus();
      });
      thread.querySelectorAll('[data-bx-wp]').forEach((p) => (p.hidden = p.dataset.bxWp !== id));
    };
    wt.forEach((t, i) => {
      t.addEventListener('click', () => pickWt(t.dataset.bxWt));
      t.addEventListener('keydown', (e) => {
        const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (!k) return;
        e.preventDefault();
        pickWt(wt[(i + k + wt.length) % wt.length].dataset.bxWt, true);
      });
    });
    const load = thread.querySelector('[data-bx-load]');
    load?.addEventListener('input', () => {
      const at = +load.value;
      thread.querySelector('[data-bx-lat-read]').innerHTML = latencyRead(at);
      thread.querySelector('[data-bx-perf]').innerHTML = latencySVG(at);
    });
    const pin = thread.querySelector('[data-bx-pin]');
    pin?.addEventListener('click', () => {
      const on = pin.getAttribute('aria-pressed') !== 'true';
      pin.setAttribute('aria-pressed', String(on));
      pin.querySelector('span').textContent = on ? 'Pinned to Board' : 'Pin to Board';
    });
    const finish = (label, reply) => {
      boxes.forEach((b) => (b.disabled = true));
      foot.innerHTML = `<span class="bx-widget__done">${label}</span>`;
      const m = document.createElement('div');
      m.className = 'bx-msg bx-msg--agent bx-msg--new';
      m.innerHTML = reply;
      thread.appendChild(m);
    };
    approve?.addEventListener('click', () => finish('Approved by you · just now', 'Merged #2476 into <code>main</code> and removed the worktree.'));
    thread.querySelector('[data-bx-changes]')?.addEventListener('click', () => finish('Sent back to Claude', 'Sure. What should change? I’ll keep the branch open.'));
    update();
  };
  wireReview();
  root.querySelector('[data-bx-replay]')?.addEventListener('click', () => {
    thread.innerHTML = SESSION_SEED;
    paint(thread);
    wireReview();
  });
  paint(thread);
}

/* ── Page ────────────────────────────────────────────────────────────────────────────────── */

export default {
  hero: {
    layout: 'center',
    title: 'See all your agents’ work at a glance, and arrange it your way',
    lede: 'Boards keep every session, run and machine live and sorted by what needs you. Arrange Home and your Projects from widgets, keep the plan beside each chat, and let agents answer with charts and apps you can click.',
    desk: WIDGETS_HOME,
    cap: 'A Home page arranged from widgets: app vitals, request time, a failing key flow, open errors, usage and cost.',
  },
  sections: [
    {
      type: 'ecosystem',
      id: 'surfaces',
      label: 'One widget system, eight places to use it',
      items: [
        { icon: 'homes', label: 'Home' },
        { icon: 'folder', label: 'Project dashboards' },
        { icon: 'workflow', label: 'Work Boards' },
        { icon: 'sessions', label: 'Session board' },
        { icon: 'chat', label: 'Companion' },
        { icon: 'team', label: 'Shared boards' },
        { icon: 'bookmark', label: '@handle profile' },
        { icon: 'cube', label: 'Plugin pages' },
      ],
    },
    {
      type: 'custom',
      id: 'board-studio',
      eyebrow: 'TRY IT',
      title: 'One live board for every agent, sorted by what needs you',
      lede: 'Sessions, runs, workflows and machines land on the board by themselves and move between columns as they change. Open a card to read and answer it, or switch the same board to Canvas and arrange it by hand. Start a Side Chat about the open board, or send it as a digest on a schedule, with widgets that would send names left out until you choose them. Estimate the cost of the selected data Views before saving the schedule.',
      html: SHOWCASE_HTML,
      mount: mountShowcase,
    },
    {
      type: 'custom',
      id: 'widgets',
      eyebrow: 'WIDGETS',
      title: 'Add a widget for anything you want to keep an eye on',
      lede: 'Dozens of built-in widgets cover your sessions, Projects, usage and machines, next to widgets from plugins and the ones you and your agents made. Each one previews live with your own data before you add it, and the same widget works on Home, a Project, a board or your Companion. Set a Board filter once to change every widget that follows it. For your own numbers, start with <a href="/features/data-views">shared data</a>.',
      html: WGALLERY_HTML,
      mount: mountGallery,
    },
    {
      type: 'custom',
      id: 'agent-app',
      eyebrow: 'BUILT BY YOUR AGENT',
      title: 'Ask a question, get an answer you can click through',
      lede: 'Agents can reply with a working review, a chart or a small app instead of a wall of text. Tick files on the map, drag the load slider, then approve or send it back. Diagrams, charts and live widgets also render right in the <a href="/features/sessions#rich-transcript">session transcript</a>.',
      html: AGENT_HTML,
      mount: mountAgent,
    },
    {
      type: 'custom',
      id: 'beside-session',
      eyebrow: 'BESIDE EVERY SESSION',
      title: 'Keep the plan and live numbers beside your chat',
      lede: 'Pin what the session needs to its Board, where everyone in it can see it. Keep your own Companion next to the transcript: the session summary, the agent’s plan and any board widget, just for you.',
      html: BESIDE_HTML,
      mount: mountBeside,
    },
    {
      type: 'benefits',
      id: 'artifacts',
      eyebrow: 'KEEP WHAT THEY MAKE',
      title: 'Save the good ones as Artifacts',
      items: [
        {
          icon: 'bookmark',
          title: 'Keep any visual or widget',
          text: 'Save a chart, a review app or a widget an agent built. It keeps its versions, and you can put it on any board.',
          href: '/features/artifacts',
        },
        {
          icon: 'file',
          title: 'Specs and reports, kept alive',
          text: 'Comment on a passage, accept the edits an agent suggests and go back to any version.',
          href: '/features/artifacts#living-doc',
        },
        {
          icon: 'team',
          title: 'Share them safely',
          text: 'Give people and Teams their own level of access, or turn on a read-only public link that can expire.',
          href: '/features/artifacts#sharing',
        },
      ],
    },
    {
      type: 'spotlights',
      id: 'highlights',
      label: 'Keep what works and make it yours',
      items: [
        {
          id: 'keep-agent-widgets',
          title: 'Keep the widget an agent built',
          text: 'An agent writes plain HTML with Happier’s own controls, and they follow your theme with no styling of its own. Save the result to your Widget Library and it can sit on Home, a Project, or a Work Board.',
          points: [
            'Eight controls: tabs, slider, select, toggle, button, stats, legend and table',
            'You choose which sites a widget may reach: none, a few, or any',
            'Edit the saved definition once and every place that shows it updates',
          ],
          code: {
            title: 'review.html · written by the agent',
            html: `<span class="c-dim">&lt;!-- no imports, no theme CSS --&gt;</span>
&lt;<span class="c-sun">happier-stats</span>&gt;
  &lt;<span class="c-sun">happier-stat</span>&gt;Tests &lt;b&gt;142 / 142&lt;/b&gt;
    &lt;small&gt;passing&lt;/small&gt;&lt;/<span class="c-sun">happier-stat</span>&gt;
  &lt;<span class="c-sun">happier-stat</span>&gt;Files &lt;b&gt;6&lt;/b&gt;&lt;/<span class="c-sun">happier-stat</span>&gt;
&lt;/<span class="c-sun">happier-stats</span>&gt;

&lt;<span class="c-sun">happier-tabs</span>&gt;…&lt;/<span class="c-sun">happier-tabs</span>&gt;
&lt;<span class="c-sun">happier-toggle</span>&gt;Hide reviewed&lt;/<span class="c-sun">happier-toggle</span>&gt;
&lt;<span class="c-sun">happier-table</span>&gt;&lt;table&gt;…&lt;/table&gt;&lt;/<span class="c-sun">happier-table</span>&gt;
&lt;<span class="c-sun">happier-slider</span> min="50" max="200"&gt;&lt;/<span class="c-sun">happier-slider</span>&gt;

&lt;<span class="c-sun">happier-button</span> variant="primary"&gt;
  &lt;button&gt;Approve &amp;amp; merge&lt;/button&gt;
&lt;/<span class="c-sun">happier-button</span>&gt;`,
          },
          cap: 'The markup behind the agent’s review above.',
        },
        {
          id: 'custom-pages',
          title: 'Your Home and every Project, arranged your way',
          text: 'Press Customize and add built-in, plugin or saved widgets. Give a Project several named dashboards and switch between them, or put the same widgets on your @handle profile.',
          points: [
            'Half-width and full-width groups with shared filters',
            'Reset any layout, then Undo if you change your mind',
            'Save a group as a fragment and reuse it on another page',
          ],
          pic: WIDGETS_DETAIL,
          cap: 'Home page widgets, with Customize in the corner.',
        },
      ],
    },
    {
      type: 'gets',
      id: 'details',
      eyebrow: 'SHARING & SAFETY',
      title: 'Share a board without sharing your accounts',
      items: [
        {
          icon: 'bookmark',
          href: '/features/artifacts',
          title: 'Artifacts',
          text: 'Save widgets, specs and agent-built apps with versions, passage comments, suggested edits and safe sharing.',
        },
        {
          icon: 'capture',
          title: 'Live status & frozen views',
          text: 'Pin a Task or a live status, open what it is based on, or share the board as it stood at that moment, with the time and the evidence.',
        },
        {
          icon: 'key',
          title: 'Each viewer sees their own data',
          text: 'A live shared widget connects through each teammate’s own accounts, never yours. Widget settings can’t hold secrets.',
        },
        {
          icon: 'lock',
          title: 'End-to-end encrypted',
          text: 'On an end-to-end encrypted Account, your own widget definitions, session boards and Artifacts are encrypted on your device before they are saved.',
        },
        {
          icon: 'check',
          title: 'Edits don’t collide',
          text: 'Two people or an agent changing the same board at once get a clear conflict instead of silently overwriting each other.',
        },
        {
          icon: 'team',
          title: 'A card is not a key',
          text: 'Putting a session or workflow on a shared board, or sharing the board, never gives anyone access to the work behind the card.',
        },
        {
          icon: 'agent',
          title: 'Agents arrange boards too',
          text: 'Ask an agent to add widgets to your Home or a board. They arrive with an Undo, and an agent’s widget request only drafts in the composer until you send it.',
        },
        {
          icon: 'sessions',
          title: 'A board above your sessions',
          text: 'Turn on Show in the Sessions list and a board sits above the list with its needs-you count, so the work that waits for you is one glance away.',
        },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'FAQ',
      title: 'Questions about boards and widgets',
      items: [
        [
          'Where do Work Board cards come from?',
          'From your live sessions: the ones that need you, the ones running now, your machines, and any Sessions filter you save. Cards move between columns on their own as sessions change.',
        ],
        [
          'Can I lay a board out by hand instead of by status?',
          'Yes. Switch the board to Canvas to place cards and widgets anywhere on a snapping grid, with arrow-key moves. Switch back to By status and your Canvas positions are kept.',
        ],
        [
          'What can an agent build inside a session?',
          'Charts, tables, diagrams and small HTML apps made with Happier’s own controls. They appear in the transcript, and Pin puts the same one on the session’s Board; they follow your light or dark theme and send your choices back to the agent.',
        ],
        [
          'What is the Companion?',
          'Your own cards beside a session’s chat: the session summary, the agent’s plan or any board widget, on the side you choose. It never covers the transcript, only you see it, and removing a card never touches the shared Board.',
        ],
        [
          'What is an Artifact?',
          'Something worth keeping, saved to your Artifacts: a document, a report, an agent-built HTML app or a widget. It keeps every version, takes passage comments and suggested edits, and can be shared by role or with a read-only public link. See the <a href="/features/artifacts">Artifacts page</a> for the full tour.',
        ],
        [
          'How do boards work on a phone?',
          'A board shows its By status view, stacked by column, and a card opens its own page. Canvas layouts are kept for wider screens. Your Home shows its widgets in one column, and the Companion opens from the session header.',
        ],
        [
          'Which widgets come built in?',
          'Widgets for sessions (summary, plan, changes, what is running), Projects (readiness, sessions, local changes, scripts), usage (over time, limits, cost, coach and more) and machines (vitals, storage, worktrees, what was left behind), plus widgets from plugins and the ones you save.',
        ],
        [
          'How is a snapshot different from sharing a live widget?',
          'A snapshot is fixed at the moment you post it and never reads anything again. A live widget keeps updating, using each viewer’s own connected accounts.',
        ],
      ],
    },
  ],
  close: {
    guide: 'https://docs.happier.dev/organize/work-boards',
    title: 'Shape your workspace around the way you ship.',
    text: 'Join the Happier 0.3 Alpha for live boards, widgets on every page, a Companion beside every chat, and answers your agents draw for you.',
    gaTitle: 'Install Happier and build your first board.',
    gaText:
      'One MIT open-source workspace for all your agents, machines, and custom dashboards.',
  },
};
