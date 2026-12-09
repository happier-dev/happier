// Round 11 · Actions: the catalog, every way in, approval profiles and keyboard-first driving.
// Every number, Action and shortcut on this page comes from ../generated/actions-catalog.js, which
// scripts/generate-actions-catalog.mjs builds from the app's own owners: the protocol Action registry
// (listActionSpecs and its approval-policy defaults), apps/ui/sources/keyboard/commands.ts and the app's
// English Settings copy. Run `pnpm run generate:actions` after the registry or the shortcuts change.
// The full registry (every Action) is a separate generated chunk the catalog loads when it is first used.
// What stays hand-written here is presentation: the invocation examples, the example approval profiles
// (Happier ships no built-in profiles, docs/actions.md "Saved approval profiles") and the demo workspace.

import {
  TOTAL,
  SURFACE_COUNTS,
  TIER_COUNTS,
  AREAS as AREA_LIST,
  FAMILIES,
  FEATURED,
  FEATURED_DEFAULTS,
  HERO_SEARCH,
  SETTINGS,
  KEYBOARD,
} from '../generated/actions-catalog.js';
import { customActionsHTML, mountCustomActions } from '../engines/custom-actions.js';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const fmt = (n) => n.toLocaleString('en-US');
const reduceMotion = () =>
  typeof matchMedia === 'function' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches;
const isMacPlatform = () =>
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');

/* ═══ The registry ═══ */

// Entry tuple: [id, title, description, tier, surfaces (ui agent mcp cli voice api plugin), area, [[input, required]]]
const E = { id: 0, title: 1, desc: 2, tier: 3, surf: 4, area: 5, inputs: 6 };
let ALL = null;
let allLoading = null;
const loadAll = () =>
  (allLoading ||= import('../generated/actions-catalog-entries.js').then(
    (m) => {
      ALL = m.ENTRIES;
      return ALL;
    },
  ));
const FEATURED_BY_ID = Object.fromEntries(FEATURED.map((e) => [e[E.id], e]));
const feat = (id) => FEATURED_BY_ID[id];

const AREAS = [{ id: 'all', label: 'All', n: TOTAL }, ...AREA_LIST];
const AREA = Object.fromEntries(AREAS.map((a) => [a.id, a]));
const AREA_ORDER = Object.fromEntries(AREA_LIST.map((a, i) => [a.id, i]));
const FAMILIES_BY_AREA = FAMILIES.reduce(
  (m, [family, n, area]) => ((m[area] ||= []).push([family, n]), m),
  {},
);

const SURFACES = [
  ['ui', 'App'],
  ['agent', 'Agents'],
  ['mcp', 'MCP'],
  ['cli', 'CLI'],
  ['voice', 'Voice'],
  ['api', 'API'],
  ['plugin', 'Plugins'],
];
const BADGE_SURFACES = [0, 1, 2, 3, 4]; // the five you start Actions from

const TIER = {
  allowed: {
    pill: 'Allowed',
    tone: 'allowed',
    why: 'Agents and MCP clients can run it without asking. You can switch it to Ask first or Off, separately for each surface.',
  },
  ask: {
    pill: 'Ask first',
    tone: 'ask',
    why: 'It changes something that matters, so agents and MCP clients ask you first: you approve or deny each run, or switch it to Allowed in Settings → Actions.',
  },
  person: {
    pill: 'Ask first',
    tone: 'ask',
    why: 'An account-level Action that needs you present. Agents and MCP clients ask you first, and limited API tokens can’t run or approve it.',
  },
  egress: {
    pill: 'Ask first',
    tone: 'ask',
    why: 'It can send what’s on a screen or machine into the session, so agents ask you first.',
  },
  authority: {
    pill: 'Ask first',
    tone: 'ask',
    why: 'It changes what can act on your behalf, so agents ask you first.',
  },
  some: {
    pill: 'Sometimes asks',
    tone: 'some',
    why: 'Agents ask you first only when the input makes it consequential. Otherwise it just runs.',
  },
};
const tierPill = (tier) =>
  `<span class="ac-tier ac-tier--${TIER[tier].tone}">${TIER[tier].pill}</span>`;

const ICON_SEARCH =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>';
const ARROW =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const ICON_SHIELD =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6l-7-3Z"/><path d="m9 12 2 2 4-4"/></svg>';

/* ═══ Keys: labels and matching from the generated shortcut data ═══ */

const KB = new Map(
  KEYBOARD.groups.flatMap((g) => g.rows).map((r) => [r.id, r]),
);
const MAC_GLYPH = {
  Cmd: '⌘',
  Option: '⌥',
  Shift: '⇧',
  Ctrl: '⌃',
  Enter: '↩',
  Escape: 'Esc',
  Backspace: '⌫',
  Delete: '⌦',
  Tab: '⇥',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
};
const PC_WORD = {
  Escape: 'Esc',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
};

function keyText(k, mac) {
  if (!k) return '';
  const parts = k.label
    .split('+')
    .map((p) => (mac ? MAC_GLYPH[p] : PC_WORD[p]) ?? p);
  const s = parts.join(mac ? '' : '+');
  return k.range ? `${s}–${k.range}` : s;
}
/** The desktop-app key for a command (falls back to the browser key where the desktop app has none). */
const keyFor = (id, os) => {
  const r = KB.get(id);
  return r ? r.keys[os].desktop || r.keys[os].browser || null : null;
};
const label = (id, mac) => keyText(keyFor(id, mac ? 'mac' : 'pc'), mac);

/* ═══ Hero: one search, one approval, every surface ═══ */

const HERO_SURF = [
  ['ui', 'App', SURFACE_COUNTS.ui],
  ['agent', 'Agents', SURFACE_COUNTS.agent],
  ['mcp', 'MCP', SURFACE_COUNTS.mcp],
  ['cli', 'CLI', SURFACE_COUNTS.cli],
  ['voice', 'Voice', SURFACE_COUNTS.voice],
];
const HERO_ROWS = HERO_SEARCH.matches;
const HERO_START = Math.max(
  0,
  HERO_ROWS.findIndex((e) => e[E.tier] !== 'allowed' && e[E.tier] !== 'some'),
);

// Phosphor (regular) glyphs the app draws in these places: `lightning` on catalog Action rows in Search,
// `shield-check` on the Action approval card, `magnifying-glass` in the search band, `dots-three` row menu.
const PH = (d, size = 16) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="${d}"/></svg>`;
const PH_LIGHTNING =
  'M215.79,118.17a8,8,0,0,0-5-5.66L153.18,90.9l14.66-73.33a8,8,0,0,0-13.69-7l-112,120a8,8,0,0,0,3,13l57.63,21.61L88.16,238.43a8,8,0,0,0,13.69,7l112-120A8,8,0,0,0,215.79,118.17ZM109.37,214l10.47-52.38a8,8,0,0,0-5-9.06L62,132.71l84.62-90.66L136.16,94.43a8,8,0,0,0,5,9.06l52.8,19.8Z';
const PH_SHIELD_CHECK =
  'M208,40H48A16,16,0,0,0,32,56v58.78c0,89.61,75.82,119.34,91,124.39a15.53,15.53,0,0,0,10,0c15.2-5.05,91-34.78,91-124.39V56A16,16,0,0,0,208,40Zm0,74.79c0,78.42-66.35,104.62-80,109.18-13.53-4.51-80-30.69-80-109.18V56H208ZM82.34,141.66a8,8,0,0,1,11.32-11.32L112,148.69l50.34-50.35a8,8,0,0,1,11.32,11.32l-56,56a8,8,0,0,1-11.32,0Z';
const PH_SEARCH =
  'M229.66,218.34l-50.07-50.06a88.11,88.11,0,1,0-11.31,11.31l50.06,50.07a8,8,0,0,0,11.32-11.32ZM40,112a72,72,0,1,1,72,72A72.08,72.08,0,0,1,40,112Z';
const PH_DOTS =
  'M140,128a12,12,0,1,1-12-12A12,12,0,0,1,140,128Zm56-12a12,12,0,1,0,12,12A12,12,0,0,0,196,116ZM60,116a12,12,0,1,0,12,12A12,12,0,0,0,60,116Z';

/** Tints the query inside a title the way Search highlights matched characters. */
const markQuery = (text, q) => {
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  return i < 0
    ? esc(text)
    : `${esc(text.slice(0, i))}<mark>${esc(text.slice(i, i + q.length))}</mark>${esc(text.slice(i + q.length))}`;
};

const HERO_ASK = {
  agent: 'Codex',
  say: 'The preview deploy for the billing branch has been stuck for 20 minutes. I’ll cancel it and start a fresh one.',
};

function heroCard(e) {
  const inputs = e[E.inputs].slice(0, 3);
  const asks = e[E.tier] !== 'allowed' && e[E.tier] !== 'some';
  const details = inputs.length
    ? `<dl class="ac-apc__fields"><p class="ac-apc__ft">Details</p>${inputs
        .map(([t]) => `<div><dt>${esc(t)}</dt><dd>${esc(HERO_VALUES[t.toLowerCase()] ?? 'billing-v2')}</dd></div>`)
        .join('')}</dl>`
    : '';
  return `<div class="ac-apc${asks ? '' : ' is-runs'}">
      <div class="ac-apc__head"><span class="ac-apc__ic">${PH(PH_SHIELD_CHECK)}</span><span class="ac-apc__tt"><b>${esc(e[E.title])}</b><span>${esc(e[E.id])}</span></span></div>
      ${details}
      ${
        asks
          ? `<div class="ac-apc__bar" data-hero-btns><button type="button" class="is-primary" data-hero-ans="approve">Approve</button><button type="button" data-hero-ans="deny">Deny</button></div>`
          : `<p class="ac-apc__done is-allowed">Allowed for agents, so it runs without a prompt.</p>`
      }
    </div>`;
}
// Example values for the inputs of the selected Action (the input names themselves come from the registry).
const HERO_VALUES = {
  home: 'Acme Cloud',
  environment: 'Preview · billing-v2',
  'deployment receipt': 'Build 4182 · stuck 20 min',
  'receipt revision': '3',
  target: 'Vercel · web-app',
  service: 'web-app',
  project: 'acme/web-app',
};

function heroStageHTML() {
  const rows = HERO_ROWS.map(
    (e, i) =>
      `<li><button type="button" class="ac-sp__row" data-hero-i="${i}" aria-pressed="${i === HERO_START}"><span class="ac-sp__ic">${PH(PH_LIGHTNING, 18)}</span><span class="ac-sp__tx"><b>${markQuery(e[E.title], HERO_SEARCH.query)}</b><span>${esc(e[E.desc])}</span></span><span class="ac-sp__more" aria-hidden="true">${PH(PH_DOTS, 16)}</span></button></li>`,
  ).join('');
  const surf = HERO_SURF.map(
    ([k, l, n]) =>
      `<li data-hero-s="${k}"><b>${l}</b><span class="tnum">${fmt(n)}</span></li>`,
  ).join('');
  return `<div class="ac-hero" data-ac-hero>
  <div class="ac-hero__scene">
    <div class="ac-sp" role="group" aria-label="Search, filtered to Actions">
      <p class="ac-sp__q">${PH(PH_SEARCH, 17)}<span>${esc(HERO_SEARCH.query)}</span><i class="ac-hero__caret" aria-hidden="true"></i></p>
      <p class="ac-sp__sec">Actions</p>
      <ul class="ac-sp__rows">${rows}</ul>
      <p class="ac-sp__foot" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd>Move</span><span><kbd>↵</kbd>Open</span><span><kbd>esc</kbd>Close</span><span class="ac-sp__open"><kbd data-hero-k>⌘K</kbd>opens Search</span></p>
    </div>
    <div class="ac-hero__sess">
      <p class="ac-hero__msg"><span class="ac-hero__who">${esc(HERO_ASK.agent)}</span>${esc(HERO_ASK.say)}</p>
      <div data-hero-card aria-live="polite">${heroCard(HERO_ROWS[HERO_START])}</div>
    </div>
  </div>
  <div class="ac-hero__from">
    <p>${ICON_SHIELD}<span>The same approval rule answers every way in</span></p>
    <ul>${surf}</ul>
  </div>
</div>`;
}

function mountHero(stage) {
  const root = stage.querySelector('[data-ac-hero]');
  if (!root) return;
  const card = root.querySelector('[data-hero-card]');
  const rows = [...root.querySelectorAll('[data-hero-i]')];
  const surf = [...root.querySelectorAll('[data-hero-s]')];
  root.querySelector('[data-hero-k]').textContent = label(
    'commandPalette.open',
    isMacPlatform(),
  );
  const S = { i: HERO_START, s: 1, paused: false };
  const paint = (animate) => {
    rows.forEach((b, j) => b.setAttribute('aria-pressed', String(j === S.i)));
    card.innerHTML = heroCard(HERO_ROWS[S.i]);
    if (animate && !reduceMotion())
      card.firstElementChild?.animate?.(
        [
          { opacity: 0, transform: 'translateY(6px)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 260, easing: 'cubic-bezier(.2,.7,.2,1)' },
      );
  };
  const paintSurf = () =>
    surf.forEach((li, j) => li.toggleAttribute('data-on', j === S.s));
  let inView = false;
  let tick = 0;
  const stopTick = () => {
    if (tick) {
      clearInterval(tick);
      tick = 0;
    }
  };
  let io = null;
  const cleanup = () => {
    stopTick();
    io?.disconnect();
    document.removeEventListener('visibilitychange', syncTick);
  };
  const syncTick = () => {
    if (!root.isConnected) {
      cleanup();
      return;
    }
    if (!inView || S.paused || document.hidden || reduceMotion()) {
      stopTick();
      return;
    }
    if (tick) return;
    tick = setInterval(() => {
      if (!root.isConnected) {
        cleanup();
        return;
      }
      if (!inView || S.paused || document.hidden) {
        stopTick();
        return;
      }
      S.s = (S.s + 1) % surf.length;
      paintSurf();
    }, 1800);
  };
  root.addEventListener('click', (e) => {
    const row = e.target.closest('[data-hero-i]');
    if (row) {
      S.i = Number(row.dataset.heroI);
      S.paused = true;
      stopTick();
      return paint(true);
    }
    const ans = e.target.closest('[data-hero-ans]');
    if (!ans) return;
    S.paused = true;
    stopTick();
    const ok = ans.dataset.heroAns === 'approve';
    root.querySelector('[data-hero-btns]').outerHTML =
      `<p class="ac-apc__done is-${ok ? 'allowed' : 'off'}">${ok ? 'Approved. Codex runs it now.' : 'Denied. Nothing changed, and Codex is told why.'}</p>`;
  });
  root.addEventListener('pointerenter', () => {
    S.paused = true;
    stopTick();
  });
  paintSurf();
  if (reduceMotion()) return;
  // A slow walk through the surfaces: the same card answers each of them.
  io = new IntersectionObserver(([en]) => {
    inView = en.isIntersecting;
    syncTick();
  });
  io.observe(root);
  document.addEventListener('visibilitychange', syncTick);
}

/* ═══ 1 · The catalog ═══ */

const PAGE = 24;

// Line icons (24px grid, one stroke weight) for the browsing areas and the surfaces an Action works from.
const LI = (d) =>
  `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const AREA_ICON = {
  sessions: LI('<path d="M4.5 5.5h15v10h-9l-4.5 3.5v-3.5h-1.5z"/><path d="M8.5 10.5h.01M12 10.5h.01M15.5 10.5h.01"/>'),
  workflows: LI('<rect x="3.5" y="4" width="6" height="5" rx="1.4"/><rect x="14.5" y="9.5" width="6" height="5" rx="1.4"/><rect x="3.5" y="15" width="6" height="5" rx="1.4"/><path d="M9.5 6.5h2a2 2 0 0 1 2 2V12h1M9.5 17.5h2a2 2 0 0 0 2-2V12"/>'),
  code: LI('<circle cx="6.5" cy="5.5" r="2"/><circle cx="6.5" cy="18.5" r="2"/><circle cx="17.5" cy="7.5" r="2"/><path d="M6.5 7.5v9M17.5 9.5c0 4.5-6.5 3.5-10.4 7.3"/>'),
  machines: LI('<rect x="4" y="4" width="16" height="7" rx="1.6"/><rect x="4" y="13" width="16" height="7" rx="1.6"/><path d="M8 7.5h.01M8 16.5h.01M12 7.5h4M12 16.5h4"/>'),
  computer: LI('<rect x="3.5" y="4.5" width="17" height="11.5" rx="1.8"/><path d="M9 20h6M12 16v4"/><path d="M10.5 8l4 2-1.7.6-.6 1.7z"/>'),
  teams: LI('<circle cx="9" cy="8.5" r="3"/><path d="M3.5 19.5a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9.5" r="2.4"/><path d="M15.8 14.3a4.5 4.5 0 0 1 4.7 4.7"/>'),
  agents: LI('<rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 4.5V8M9.5 13h.01M14.5 13h.01M2.5 13v2M21.5 13v2"/>'),
  app: LI('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
};
const SURF_ICON = {
  ui: LI('<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M3.5 9h17M7 7h.01"/>'),
  agent: LI('<path d="M12 3.5l1.9 4.8 4.9 1.6-4.9 1.7L12 16.5l-1.9-4.9-4.9-1.7 4.9-1.6z"/><path d="M18.5 15.5l.8 2 2 .7-2 .8-.8 2-.8-2-2-.8 2-.7z"/>'),
  mcp: LI('<path d="M9 3.5v4.5M15 3.5v4.5M6.5 8h11v3a5.5 5.5 0 0 1-11 0zM12 16.5v4"/>'),
  cli: LI('<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M7.5 10l3 2.2-3 2.2M12.5 15h4"/>'),
  voice: LI('<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5"/>'),
};

function surfBadges(surf) {
  return `<span class="ac-sb" aria-label="Works from: ${SURFACES.filter(
    (_, j) => surf[j] === '1',
  )
    .map(([, l]) => l)
    .join(', ')}">${BADGE_SURFACES.map(
    (j) =>
      `<i${surf[j] === '1' ? ' data-on' : ''} title="${SURFACES[j][1]}" aria-hidden="true">${SURF_ICON[SURFACES[j][0]]}</i>`,
  ).join('')}</span>`;
}

function rowHTML(e) {
  const id = e[E.id];
  const dom = `ac-d-${id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  return `<li class="ac-row" data-id="${esc(id)}"><button type="button" class="ac-row__head" aria-expanded="false" aria-controls="${dom}"><span class="ac-row__ic">${AREA_ICON[e[E.area]] ?? AREA_ICON.app}</span><span class="ac-row__main"><span class="ac-row__t">${esc(e[E.title])}</span><code class="ac-row__id">${esc(id)}</code><span class="ac-row__d">${esc(e[E.desc])}</span></span>${surfBadges(e[E.surf])}${tierPill(e[E.tier])}<i class="ac-chev" aria-hidden="true"></i></button><div class="ac-row__detail" id="${dom}" hidden></div></li>`;
}

/** Rows with an area heading wherever the area changes; `prev` carries the last area across pages. */
function groupedRowsHTML(entries, prev = null) {
  let last = prev;
  const html = entries
    .map((e) => {
      const a = e[E.area];
      const head =
        a !== last
          ? `<li class="ac-grp" aria-hidden="true"><span class="ac-grp__ic">${AREA_ICON[a] ?? AREA_ICON.app}</span>${esc(AREA[a]?.label ?? a)}<b class="tnum">${fmt(AREA[a]?.n ?? 0)}</b></li>`
          : '';
      last = a;
      return head + rowHTML(e);
    })
    .join('');
  return { html, last };
}

function detailHTML(e) {
  const inputs = e[E.inputs];
  const fields = inputs.length
    ? `<dl class="ac-fields">${inputs.map(([t, r]) => `<div><dt>${esc(t)}</dt><dd>${r ? '<span class="ac-req">Required</span>' : '<span class="ac-opt">Optional</span>'}</dd></div>`).join('')}</dl>`
    : '<p class="ac-none">No inputs. It works on what you have open.</p>';
  const surfaces = SURFACES.map(
    ([k, l], j) => `<li${e[E.surf][j] === '1' ? ' data-on' : ''}>${SURF_ICON[k] ?? ''}${l}</li>`,
  ).join('');
  return `<div class="ac-row__grid">
      <div><h4>Typed inputs</h4>${fields}</div>
      <div><h4>When an agent calls it</h4><p class="ac-why">${tierPill(e[E.tier])}${esc(TIER[e[E.tier]].why)}</p><p class="ac-own">Your own click in the app is your approval.</p></div>
      <div><h4>Works from</h4><ul class="ac-surf">${surfaces}</ul></div>
    </div>`;
}

const searchText = (e) =>
  `${e[E.title]} ${e[E.id]} ${e[E.desc]} ${e[E.inputs].map((f) => f[0]).join(' ')}`.toLowerCase();

function catalogHTML() {
  const chips = AREAS.map(
    (a, j) =>
      `<button type="button" role="radio" class="ac-chip" data-area="${a.id}" aria-checked="${j === 0}" tabindex="${j === 0 ? 0 : -1}">${esc(a.label)}<b class="tnum">${fmt(a.n)}</b></button>`,
  ).join('');
  const pct = (n) => ((100 * n) / TOTAL).toFixed(2);
  const stat = (n, l) =>
    `<div class="ac-stat"><b class="tnum">${fmt(n)}</b><span>${l}</span></div>`;
  return `<div class="ac-cat" data-ac-cat>
  <div class="ac-stats" data-quiet>
    ${stat(TOTAL, 'Actions in Happier')}${stat(SURFACE_COUNTS.agent, 'your agents can use')}${stat(SURFACE_COUNTS.mcp, 'reachable over MCP')}${stat(SURFACE_COUNTS.cli, 'runnable from the CLI')}
  </div>
  <figure class="ac-split" aria-label="When an agent calls one of the ${fmt(TOTAL)} Actions: ${fmt(TIER_COUNTS.allowed)} run without asking, ${fmt(TIER_COUNTS.ask)} ask you first, ${TIER_COUNTS.some} ask only for some inputs.">
    <div class="ac-split__bar" aria-hidden="true"><i class="is-allowed" style="--w:${pct(TIER_COUNTS.allowed)}%"></i><i class="is-some" style="--w:${pct(TIER_COUNTS.some)}%"></i><i class="is-ask" style="--w:${pct(TIER_COUNTS.ask)}%"></i></div>
    <figcaption><span><i class="is-allowed"></i><b class="tnum">${fmt(TIER_COUNTS.allowed)}</b> run for agents without asking</span><span><i class="is-ask"></i><b class="tnum">${fmt(TIER_COUNTS.ask)}</b> ask you first</span><span><i class="is-some"></i><b class="tnum">${TIER_COUNTS.some}</b> ask for some inputs</span></figcaption>
  </figure>
  <div class="ac-cat__panel">
    <div class="ac-cat__bar">
      <label class="ac-search">${ICON_SEARCH}<input type="search" data-ac-q placeholder="Search ${fmt(TOTAL)} Actions: try deploy, commit or share" aria-label="Search Actions" autocomplete="off" spellcheck="false"><kbd aria-hidden="true">/</kbd></label>
      <div class="ac-chips" role="radiogroup" aria-label="Area">${chips}</div>
      <div class="ac-fams" data-ac-fams role="group" aria-label="Family" hidden></div>
    </div>
    <div class="ac-list__head" aria-hidden="true"><span>Action</span><span>Works from</span><span>When an agent asks</span></div>
    <ul class="ac-list" data-ac-list>${groupedRowsHTML([...FEATURED.slice(0, 12)].sort((a, b) => AREA_ORDER[a[E.area]] - AREA_ORDER[b[E.area]])).html}</ul>
    <p class="ac-empty" data-ac-empty hidden>No Action matches that. Try a shorter word, or another area.</p>
    <div class="ac-cat__foot">
      <p class="ac-cat__status" aria-live="polite" data-ac-status>Showing 12 highlights from all ${fmt(TOTAL)}.</p>
      <button type="button" class="ac-more" data-ac-more>Browse all ${fmt(TOTAL)}</button>
    </div>
  </div>
</div>`;
}

function mountCatalog(sec) {
  const root = sec.querySelector('[data-ac-cat]');
  if (!root) return;
  const input = root.querySelector('[data-ac-q]');
  const list = root.querySelector('[data-ac-list]');
  const chips = [...root.querySelectorAll('.ac-chip')];
  const fams = root.querySelector('[data-ac-fams]');
  const status = root.querySelector('[data-ac-status]');
  const more = root.querySelector('[data-ac-more]');
  const empty = root.querySelector('[data-ac-empty]');
  const S = { area: 'all', fam: null, q: '', shown: 0, browsing: false };
  let texts = null;
  let matches = [];

  const paintFams = () => {
    const list = FAMILIES_BY_AREA[S.area];
    fams.hidden = !list;
    if (!list) return;
    fams.innerHTML = list
      .map(
        ([f, n]) =>
          `<button type="button" class="ac-fam" data-fam="${esc(f)}" aria-pressed="${S.fam === f}">${esc(f)}<b class="tnum">${n}</b></button>`,
      )
      .join('');
  };

  const render = (reset) => {
    if (reset) {
      list.innerHTML = '';
      S.shown = 0;
    }
    const next = matches.slice(S.shown, S.shown + PAGE);
    if (reset) S.lastArea = null;
    const g = groupedRowsHTML(next, S.lastArea);
    S.lastArea = g.last;
    list.insertAdjacentHTML('beforeend', g.html);
    S.shown += next.length;
    empty.hidden = matches.length > 0;
    more.hidden = S.shown >= matches.length;
    more.textContent = `Show ${Math.min(PAGE, matches.length - S.shown)} more`;
    const where = S.fam
      ? ` in ${S.fam}.*`
      : S.area === 'all'
        ? ''
        : ` in ${AREA[S.area].label}`;
    status.textContent = S.q.trim()
      ? `${fmt(matches.length)} ${matches.length === 1 ? 'Action matches' : 'Actions match'} “${S.q.trim()}”${where}.`
      : `${fmt(matches.length)} Actions${where}. Showing ${fmt(S.shown)}.`;
  };

  const apply = () => {
    if (!ALL) return;
    texts ||= ALL.map(searchText);
    const terms = S.q.toLowerCase().split(/\s+/).filter(Boolean);
    matches = ALL.filter(
      (e, i) =>
        (S.area === 'all' || e[E.area] === S.area) &&
        (!S.fam || e[E.id].split('.')[0] === S.fam) &&
        terms.every((t) => texts[i].includes(t)),
    );
    // Browsing: grouped by area. Searching: title hits first, then grouped by area within each rank.
    const score = (e) =>
      terms.length && !terms.every((t) => e[E.title].toLowerCase().includes(t)) ? 1 : 0;
    matches.sort(
      (a, b) =>
        score(a) - score(b) || AREA_ORDER[a[E.area]] - AREA_ORDER[b[E.area]],
    );
    render(true);
  };

  const browse = () => {
    if (S.browsing) return apply();
    S.browsing = true;
    root.toggleAttribute('data-browsing', true);
    status.textContent = `Loading all ${fmt(TOTAL)} Actions…`;
    loadAll().then(apply, () => {
      status.textContent =
        'The full catalog didn’t load. Reload the page to try again.';
    });
  };

  const pick = (b) => {
    S.area = b.dataset.area;
    S.fam = null;
    chips.forEach((c) => {
      const on = c === b;
      c.setAttribute('aria-checked', String(on));
      c.tabIndex = on ? 0 : -1;
    });
    paintFams();
    browse();
  };
  root.querySelector('.ac-chips').addEventListener('click', (e) => {
    const b = e.target.closest('.ac-chip');
    if (b) pick(b);
  });
  root.querySelector('.ac-chips').addEventListener('keydown', (e) => {
    const i = chips.indexOf(document.activeElement);
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[
      e.key
    ];
    if (i < 0 || !step) return;
    e.preventDefault();
    const n = chips[(i + step + chips.length) % chips.length];
    n.focus();
    pick(n);
  });
  fams.addEventListener('click', (e) => {
    const b = e.target.closest('[data-fam]');
    if (!b) return;
    S.fam = S.fam === b.dataset.fam ? null : b.dataset.fam;
    paintFams();
    fams.querySelector(`[data-fam="${CSS.escape(b.dataset.fam)}"]`)?.focus();
    browse();
  });
  input.addEventListener('focus', () => loadAll(), { once: true });
  input.addEventListener('input', () => {
    S.q = input.value;
    browse();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && input.value) {
      e.stopPropagation();
      input.value = '';
      S.q = '';
      browse();
    }
  });
  more.addEventListener('click', () => {
    if (!S.browsing) return browse();
    const first = S.shown;
    render(false);
    list.querySelectorAll('.ac-row')[first]
      ?.querySelector('button')
      ?.focus({ preventScroll: true });
  });
  list.addEventListener('click', (e) => {
    const head = e.target.closest('.ac-row__head');
    if (!head) return;
    const open = head.getAttribute('aria-expanded') !== 'true';
    const detail = head.nextElementSibling;
    const id = head.parentElement.dataset.id;
    const entry = feat(id) || ALL?.find((x) => x[E.id] === id);
    if (open && !detail.firstChild && entry)
      detail.innerHTML = detailHTML(entry);
    head.setAttribute('aria-expanded', String(open));
    detail.hidden = !open;
  });

  // "/" jumps to the search box while the catalog is on screen, the way the app's lists do.
  let inView = false;
  new IntersectionObserver(([en]) => {
    inView = en.isIntersecting;
    // Fetch the registry chunk while the reader is looking at the catalog, before the first keystroke.
    if (inView && 'requestIdleCallback' in window)
      requestIdleCallback(() => loadAll());
  }).observe(root);
  const onKey = (e) => {
    if (!root.isConnected)
      return document.removeEventListener('keydown', onKey);
    if (e.key !== '/' || !inView || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (
      t &&
      (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
    )
      return;
    e.preventDefault();
    input.focus();
  };
  document.addEventListener('keydown', onKey);
}

/* ═══ 2 · Every way in: one Action, seven doors, one gate ═══ */

const code = (s) => `<pre class="ac-code"><code>${esc(s)}</code></pre>`;
const NOTIFY_ARGS =
  '{"title":"Tests finished","message":"The test run on the API branch passed."}';
const COMMIT_ARGS =
  '{"cwd":"/repo","message":"fix: retry the payment webhook"}';
const PR_ARGS =
  '{"cwd":"/repo","base":"main","head":"feature/example","title":"Example change"}';

// [door, who starts it, how, the Settings → Actions surface whose rule applies (null: your own click)]
const EV_WAYS = [
  ['button', 'You', 'Press its button in the app', null],
  ['search', 'You', 'Run it from Search', null],
  ['chat', 'An agent', 'Asked in plain words in a session', 'agent'],
  ['voice', 'Your voice', 'Said out loud to the voice agent', 'voice'],
  ['workflow', 'A Workflow', 'A step in a Run', 'workflow'],
  ['cli', 'The CLI', 'Scripted from your terminal', 'cli'],
  ['mcp', 'An outside agent', 'Claude Code or Codex over MCP', 'mcp'],
  ['plugin', 'A plugin', 'Called from the plugin’s code', 'plugin'],
];
const EV_ICON = {
  button: LI('<rect x="3.5" y="7" width="17" height="10" rx="5"/><path d="M9.5 12h5"/>'),
  search: LI('<circle cx="11" cy="11" r="6"/><path d="m15.5 15.5 4 4"/>'),
  chat: SURF_ICON.agent,
  voice: SURF_ICON.voice,
  workflow: AREA_ICON.workflows,
  cli: SURF_ICON.cli,
  mcp: SURF_ICON.mcp,
  plugin: LI('<path d="M9 4.5h6v3a1.5 1.5 0 0 0 3 0V7h1.5v12h-15V7H6v.5a1.5 1.5 0 0 0 3 0z"/>'),
};
// Pressing it yourself in the app is your approval; every other door goes through the Action's approval rule.
const SELF_APPROVED = new Set(['button', 'search']);

const sheet = (title, fields, cta) =>
  `<div class="ac-ev__sheet"><p class="ac-ev__sheet-t">${esc(title)}</p>${fields
    .map(
      ([k, v, dim]) =>
        `<div class="ac-ev__f"><span>${esc(k)}</span><b${dim ? ' class="is-dim"' : ''}>${esc(v)}</b></div>`,
    )
    .join(
      '',
    )}<div class="ac-ev__acts"><span class="ac-ev__btn">Cancel</span><span class="ac-ev__btn is-solid">${esc(cta)}</span></div></div>`;
/** The tool card the agent's call leaves in the session, as the rule decides it: done, waiting for you, or refused. */
const chatCard = (c, tone, name) =>
  tone === 'ask'
    ? askCard(c.title, c.line)
    : `<div class="ac-ev__tool${tone === 'off' ? ' is-off' : ''}"><span class="ac-ev__tool-k">${esc(name)}</span><b>${esc(c.title)}</b><p>${esc(c.line)}</p><span class="ac-ev__tool-s${tone === 'off' ? '' : ' is-ok'}">${tone === 'off' ? 'Turned off in your settings' : esc(c.done)}</span></div>`;
const askCard = (title, line) =>
  `<div class="ac-ev__tool is-ask"><span class="ac-ev__tool-k">Waiting for your approval</span><b>${esc(title)}</b><p>${esc(line)}</p><span class="ac-ev__acts"><span class="ac-ev__btn">Deny</span><span class="ac-ev__btn is-solid">Approve</span></span></div>`;
const pluginCall = (id, args) =>
  `await context.services.actions.execute(\n  '${id}',\n  ${args},\n  { signal: context.signal },\n);`;
const invoke = (id, args) => ({
  cli: `$ happier actions invoke ${id} \\\n    --input-json '${args}'`,
  mcp: `// tool: action_execute\n{\n  "actionId": "${id}",\n  "input": ${args}\n}`,
});

const EV = {
  notify: {
    id: 'notifications.notify_me',
    button: sheet(
      feat('notifications.notify_me')[E.title],
      [
        ['Message', 'The test run on the API branch passed.'],
        ['Title', 'Tests finished'],
        ['Send to', 'Your delivery default', 1],
      ],
      'Notify me',
    ),
    search: { q: 'notify', ids: ['notifications.notify_me'] },
    chat: {
      you: 'Ping my phone when the tests pass.',
      title: 'Tests finished',
      line: 'The test run on the API branch passed.',
      done: 'Sent',
    },
    voice: {
      said: '“Tell me when the API tests pass.”',
      code: `notifyMe(${NOTIFY_ARGS})`,
    },
    workflow: `{
  "kind": "action",
  "id": "notify",
  "actionId": "notifications.notify_me",
  "input": {
    "title": { "kind": "literal", "value": "Tests finished" },
    "message": { "kind": "literal", "value": "The test run on the API branch passed." }
  }
}`,
    cli: '$ happier notify "The test run on the API branch passed." -t "Tests finished"',
    mcp: `// tool: notifications_notify_me\n${NOTIFY_ARGS}`,
    plugin: pluginCall('notifications.notify_me', NOTIFY_ARGS),
  },
  commit: {
    id: 'scm.commit.create',
    button: sheet(
      feat('scm.commit.create')[E.title],
      [
        ['Repository', '/repo'],
        ['Message', 'fix: retry the payment webhook'],
        ['Commit mode', 'Create commit'],
      ],
      'Commit',
    ),
    search: { q: 'commit', ids: ['scm.commit.create'] },
    chat: {
      you: 'Commit the webhook fix.',
      title: feat('scm.commit.create')[E.title],
      line: '/repo · “fix: retry the payment webhook”',
      done: 'Committed',
    },
    voice: {
      said: '“Commit that as fix: retry the payment webhook.”',
      code: `scm.commit.create ${COMMIT_ARGS}`,
    },
    workflow: `{
  "kind": "action",
  "id": "commit",
  "actionId": "scm.commit.create",
  "input": {
    "message": { "kind": "literal", "value": "fix: retry the payment webhook" }
  }
}`,
    ...invoke('scm.commit.create', COMMIT_ARGS),
    plugin: pluginCall('scm.commit.create', COMMIT_ARGS),
  },
  pr: {
    id: 'scm.pullRequest.openOrReuse',
    button: sheet(
      feat('scm.pullRequest.openOrReuse')[E.title],
      [
        ['Base branch', 'main'],
        ['Head branch', 'feature/example'],
        ['Title', 'Example change'],
      ],
      'Open pull request',
    ),
    search: { q: 'pull request', ids: ['scm.pullRequest.openOrReuse'] },
    chat: {
      you: 'Open a PR for this branch into main.',
      title: feat('scm.pullRequest.openOrReuse')[E.title],
      line: 'feature/example → main · “Example change”',
      done: 'Opened',
    },
    voice: {
      said: '“Open a PR from feature/example into main.”',
      code: `scm.pullRequest.openOrReuse ${PR_ARGS}`,
    },
    workflow: `{
  "kind": "action",
  "id": "open-pr",
  "actionId": "scm.pullRequest.openOrReuse",
  "input": {
    "base": { "kind": "literal", "value": "main" },
    "title": { "kind": "literal", "value": "Example change" }
  }
}`,
    ...invoke('scm.pullRequest.openOrReuse', PR_ARGS),
    plugin: pluginCall('scm.pullRequest.openOrReuse', PR_ARGS),
  },
};
const EV_LABEL = {
  notify: 'Notify me',
  commit: 'Commit',
  pr: 'Open a pull request',
};

const EV_SAY = {
  button:
    'A button in the app opens the Action’s own form. Pressing it yourself is your approval.',
  search:
    'Search lists Actions next to sessions, files and settings. Enter runs it with what you have open; ⌥Enter opens the form.',
  chat: 'Ask an agent in plain words. It calls the same Action, and your approval rule decides whether it waits for you.',
  voice: 'Say it. The voice agent calls the same Action with the same input.',
  workflow:
    'A Workflow step names the Action and its input. It runs on your schedule, a trigger, or before and after other Actions.',
  cli: 'Every CLI-enabled Action runs from your terminal, with its inputs as JSON or friendly flags.',
  mcp: 'Outside agents like Claude Code or Codex reach the same Action through Happier’s MCP server.',
  plugin: 'A plugin calls the same Action through the plugin SDK, under the rule you set for trusted plugins.',
};

function evPane(a, way, over = {}) {
  const A = EV[a];
  if (way === 'button') return `<div class="ac-ev__mock">${A.button}</div>`;
  if (way === 'search') {
    const hits = A.search.ids.map(feat);
    return `<div class="ac-ev__mock"><div class="ac-ev__pal"><div class="ac-ev__pal-q">${ICON_SEARCH}<span>${esc(A.search.q)}</span><i aria-hidden="true"></i></div><p class="ac-ev__pal-g">Actions</p>${hits
      .map(
        (e, i) =>
          `<div class="ac-ev__pal-r${i ? '' : ' is-on'}"><b>${esc(e[E.title])}</b><code>${esc(e[E.id])}</code>${i ? '' : '<span><kbd>↩</kbd> Run <kbd>⌥↩</kbd> Form</span>'}</div>`,
      )
      .join('')}</div></div>`;
  }
  if (way === 'chat')
    return `<div class="ac-ev__mock ac-ev__mock--chat"><p class="ac-ev__you">${esc(A.chat.you)}</p>${chatCard(A.chat, gateVerdict(a, way, over).tone, EV_LABEL[a])}</div>`;
  if (way === 'voice')
    return `<div class="ac-ev__mock ac-ev__mock--chat"><p class="ac-ev__you ac-ev__you--voice"><span class="ac-ev__wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>${esc(A.voice.said)}</p>${code(A.voice.code)}</div>`;
  return code(A[way]);
}

/** What happens when this Action is started from this door: the rule set for that surface decides. */
function gateVerdict(a, way, over = {}) {
  const e = feat(EV[a].id);
  const surface = EV_WAYS.find((w) => w[0] === way)[3];
  const set = surface && over[`${a}:${surface}`];
  if (set === 'off') return { tone: 'off', head: 'Doesn’t run', short: 'Off', line: 'You turned it off here. The caller is told no, and nothing runs.' };
  if (set === 'allowed') return { tone: 'allowed', head: surface === 'workflow' ? 'Runs when the step is reached' : 'Runs now', short: 'Runs', line: 'You allowed it here. It runs and the result comes back.' };
  if (set === 'ask') return { tone: 'ask', head: surface === 'workflow' ? 'Asks you when the Run reaches it' : 'Waits for your approval', short: 'Asks', line: 'You chose Ask first here. You see an approval card and decide: Approve or Deny.' };
  if (!surface)
    return { tone: 'allowed', head: 'Runs now', short: 'Runs', line: 'You pressed it, so your own click is the approval.' };
  if (surface === 'workflow')
    return e[E.tier] === 'allowed'
      ? { tone: 'allowed', head: 'Runs when the step is reached', short: 'Runs', line: 'Allowed by default, so the step runs and passes its result on.' }
      : { tone: 'ask', head: 'Asks you when the Run reaches it', short: 'Asks', line: 'Ask first by default. Approve it when the Run gets there, or approve the Run’s steps when you start it.' };
  const mode = FEATURED_DEFAULTS[e[E.id]]?.[surface] ?? (e[E.tier] === 'allowed' ? 'allowed' : 'ask');
  return mode === 'allowed'
    ? { tone: 'allowed', head: 'Runs now', short: 'Runs', line: 'Allowed by default here. It runs and the result comes back.' }
    : { tone: 'ask', head: 'Waits for your approval', short: 'Asks', line: 'Ask first by default here. You see an approval card and decide: Approve or Deny.' };
}

const surfaceTitle = (surface) =>
  SETTINGS.targets.find((t) => t.id === surface)?.title ??
  { workflow: 'Workflow steps', plugin: 'Trusted plugins' }[surface] ??
  surface;

/** What the person controls for this caller: the rule for that way in (Off · Ask first · Allowed), and what it leads to. */
function modeOf(a, surface, over) {
  const e = feat(EV[a].id);
  return over[`${a}:${surface}`] ?? FEATURED_DEFAULTS[e[E.id]]?.[surface] ?? (e[E.tier] === 'allowed' ? 'allowed' : 'ask');
}
function sameHTML(a, way, over = {}) {
  const e = feat(EV[a].id);
  const surface = EV_WAYS.find((w) => w[0] === way)[3];
  const v = gateVerdict(a, way, over);
  const ctl = surface
    ? `<div class="ac-ev__ctl"><span class="ac-ev__ctt"><b>${esc(surfaceTitle(surface))}</b><small>Settings → Actions → ${esc(e[E.title])}</small></span>
        <div class="ac-mode" role="radiogroup" aria-label="${esc(e[E.title])} for ${esc(surfaceTitle(surface))}">${MODES.filter((m) => surface !== 'workflow' || m !== 'off').map((m) => `<button type="button" role="radio" data-ev-mode="${m}" data-tone="${m}" aria-checked="${modeOf(a, surface, over) === m}">${esc(MODE_LABEL[m])}</button>`).join('')}</div></div>`
    : `<div class="ac-ev__ctl"><span class="ac-ev__ctt"><b>Your own click</b><small>Pressing it yourself is the approval</small></span></div>`;
  return `<li class="ac-ev__step ac-ev__rulestep"><p class="ac-ev__k">Your rule for this way in</p>${ctl}
      <p class="ac-ev__res" data-tone="${v.tone}"><b>${esc(v.head)}</b><small>${esc(v.line)}</small></p></li>`;
}

function everywhereHTML() {
  const acts = Object.keys(EV)
    .map(
      (k, i) =>
        `<button type="button" role="radio" data-ev-a="${k}" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${esc(EV_LABEL[k])}</button>`,
    )
    .join('');
  // The server HTML carries the mount's first state (Notify, started by a button), chips included, so nothing grows.
  const evChip = (k) => {
    const v = gateVerdict('notify', k, {});
    return `<span class="ac-ev__v" data-ev-v="${k}" data-tone="${v.tone}">${esc(v.short)}</span>`;
  };
  const who = EV_WAYS.map(
    ([k, w, how], i) =>
      `<li><button type="button" role="tab" id="ac-ev-t-${k}" aria-controls="ac-ev-p" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-ev-w="${k}"><span class="ac-ev__wic">${EV_ICON[k]}</span><span class="ac-ev__wt"><b>${esc(w)}</b><small>${esc(how)}</small></span>${evChip(k)}</button></li>`,
  ).join('');
  return `<div class="ac-ev" data-ac-ev>
  <div class="ac-ev__top">
    <p class="ac-ev__lab">Pick an Action</p>
    <div class="ac-seg" role="radiogroup" aria-label="Action">${acts}</div>
  </div>
  <div class="ac-ev__grid">
    <div class="ac-ev__wcol">
      <p class="ac-ev__lab">Who starts it</p>
      <ol class="ac-ev__who" role="tablist" aria-orientation="vertical" aria-label="Who starts it">${who}</ol>
    </div>
    <div class="ac-ev__wcol">
    <p class="ac-ev__lab">What happens</p>
    <ol class="ac-ev__flow">
      <li class="ac-ev__step is-start"><p class="ac-ev__k">How it starts<span data-ev-how>${esc(EV_WAYS.find((x) => x[0] === 'button')[1])}</span></p><div class="ac-ev__pane" id="ac-ev-p" role="tabpanel" aria-labelledby="ac-ev-t-button" data-ev-pane>${evPane('notify', 'button')}</div><p class="ac-ev__say" data-ev-say>${esc(EV_SAY.button)}</p></li>
      <li class="ac-ev__same" data-ev-same><ol>${sameHTML('notify', 'button')}</ol></li>
    </ol>
    </div>
  </div>
  <ul class="ac-ev__links">
    <li><a href="/features/workflows">Chain Actions into Workflows${ARROW}</a></li>
    <li><a href="/features/cli-sdk">Script them from the CLI and SDK${ARROW}</a></li>
    <li><a href="/features/plugins">Call them from a plugin${ARROW}</a></li>
  </ul>
</div>`;
}

function mountEverywhere(sec) {
  const root = sec.querySelector('[data-ac-ev]');
  if (!root) return;
  const S = { a: 'notify', w: 'button', over: {} };
  const pane = root.querySelector('[data-ev-pane]');
  const say = root.querySelector('[data-ev-say]');
  const same = root.querySelector('[data-ev-same] > ol');
  const how = root.querySelector('[data-ev-how]');
  const acts = [...root.querySelectorAll('[data-ev-a]')];
  const tabs = [...root.querySelectorAll('[data-ev-w]')];

  const paint = (changed) => {
    acts.forEach((b) => {
      const on = b.dataset.evA === S.a;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    tabs.forEach((b) => {
      const on = b.dataset.evW === S.w;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      const v = gateVerdict(S.a, b.dataset.evW, S.over);
      const chip = b.querySelector('[data-ev-v]');
      chip.dataset.tone = v.tone;
      chip.textContent = v.short;
    });
    pane.setAttribute('aria-labelledby', `ac-ev-t-${S.w}`);
    pane.innerHTML = evPane(S.a, S.w, S.over);
    same.innerHTML = sameHTML(S.a, S.w, S.over);
    how.textContent = EV_WAYS.find((w) => w[0] === S.w)[1];
    say.textContent = EV_SAY[S.w];
    if (changed && !reduceMotion())
      pane.animate?.(
        [
          { opacity: 0, transform: 'translateY(4px)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 220, easing: 'cubic-bezier(.2,.7,.2,1)' },
      );
  };
  const roving = (list, e, act) => {
    const i = list.indexOf(document.activeElement);
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[
      e.key
    ];
    if (i < 0 || !step) return;
    e.preventDefault();
    const n = list[(i + step + list.length) % list.length];
    n.focus();
    act(n);
  };
  const onAct = (b) => {
    S.a = b.dataset.evA;
    paint(true);
  };
  const onTab = (b) => {
    S.w = b.dataset.evW;
    paint(true);
  };
  root.querySelector('.ac-seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ev-a]');
    if (b) onAct(b);
  });
  same.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ev-mode]');
    if (!b) return;
    S.over[`${S.a}:${EV_WAYS.find((w) => w[0] === S.w)[3]}`] = b.dataset.evMode;
    paint(false);
    same.querySelector(`[data-ev-mode="${b.dataset.evMode}"]`)?.focus({ preventScroll: true });
  });
  root
    .querySelector('.ac-seg')
    .addEventListener('keydown', (e) => roving(acts, e, onAct));
  root.querySelector('[role="tablist"]').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ev-w]');
    if (b) onTab(b);
  });
  root
    .querySelector('[role="tablist"]')
    .addEventListener('keydown', (e) => roving(tabs, e, onTab));
  paint(false);
}

/* ═══ 3 · Approvals: Settings → Actions, saved as shareable profiles ═══ */

const MODES = SETTINGS.modes.map(([k]) => k); // the app's order: Off · Ask first · Allowed
const MODE_LABEL = Object.fromEntries(SETTINGS.modes);
const STRICT = { allowed: 0, ask: 1, off: 2 };
const AP_SURF = SETTINGS.targets.filter((t) =>
  ['agent', 'mcp', 'cli'].includes(t.id),
);
const AP_IDS = [
  'session.message.send',
  'notifications.notify_me',
  'scm.commit.create',
  'scm.pullRequest.openOrReuse',
  'machines.services.control',
  'deployments.backups.restore',
  'session.public_link.create',
  'account.apiTokens.create',
];
const apFamily = (id) =>
  id.startsWith('session.') ? 'session' : id.startsWith('scm.') ? 'scm' : id.startsWith('machines.services') ? 'localServices' : 'general';
const AP_ROWS = AP_IDS.map(feat).map((e) => ({
  id: e[E.id],
  t: e[E.title],
  d: e[E.desc],
  tier: e[E.tier],
  fam: apFamily(e[E.id]),
  defaults: FEATURED_DEFAULTS[e[E.id]],
}));
const AP_FAMS = ['session', 'scm', 'localServices', 'general'].filter((f) => AP_ROWS.some((r) => r.fam === f));
const PH_LIST_CHECKS =
  'M224,128a8,8,0,0,1-8,8H128a8,8,0,0,1,0-16h88A8,8,0,0,1,224,128ZM128,72h88a8,8,0,0,0,0-16H128a8,8,0,0,0,0,16Zm88,112H128a8,8,0,0,0,0,16h88a8,8,0,0,0,0-16ZM82.34,42.34,56,68.69,45.66,58.34A8,8,0,0,0,34.34,69.66l16,16a8,8,0,0,0,11.32,0l32-32A8,8,0,0,0,82.34,42.34Zm0,64L56,132.69,45.66,122.34a8,8,0,0,0-11.32,11.32l16,16a8,8,0,0,0,11.32,0l32-32a8,8,0,0,0-11.32-11.32Zm0,64L56,196.69,45.66,186.34a8,8,0,0,0-11.32,11.32l16,16a8,8,0,0,0,11.32,0l32-32a8,8,0,0,0-11.32-11.32Z';
const PH_CARET = 'M181.66,133.66l-80,80a8,8,0,0,1-11.32-11.32L164.69,128,90.34,53.66a8,8,0,0,1,11.32-11.32l80,80A8,8,0,0,1,181.66,133.66Z';
const PH_PLUS = 'M224,128a8,8,0,0,1-8,8H136v80a8,8,0,0,1-16,0V136H40a8,8,0,0,1,0-16h80V40a8,8,0,0,1,16,0v80h80A8,8,0,0,1,224,128Z';
const PROFILES = [
  {
    id: 'account',
    name: SETTINGS.profiles.accountSettings,
    note: 'What every Session uses unless a profile changes it.',
    share: 'Just you',
    rows: {},
  },
  {
    id: 'fast',
    name: 'Trusted repos',
    note: 'Solo work you trust: agents commit and open pull requests without asking.',
    share: 'Just you',
    rows: {
      'scm.commit.create': { agent: 'allowed', cli: 'allowed' },
      'scm.pullRequest.openOrReuse': { agent: 'allowed' },
      'machines.services.control': { cli: 'allowed' },
    },
  },
  {
    id: 'prod',
    name: 'Careful prod',
    note: 'Production machines: outside clients can’t restart or restore, and a pre-flight Workflow runs first.',
    share: 'Platform team · Can use',
    machines: 'prod-eu-1',
    auto: 'Before Actions under Careful prod, run the “Prod pre-flight” Workflow.',
    rows: {
      'machines.services.control': { mcp: 'off' },
      'deployments.backups.restore': { agent: 'off', mcp: 'off' },
      'session.public_link.create': { agent: 'off', mcp: 'off' },
    },
  },
  {
    id: 'guest',
    name: 'Careful agent',
    note: 'Contractors: reading stays open, messaging asks, and the risky parts are off.',
    share: 'Contractors group · Can use',
    rows: {
      'session.message.send': { agent: 'ask', mcp: 'ask' },
      'machines.services.control': { agent: 'off', mcp: 'off', cli: 'off' },
      'deployments.backups.restore': { agent: 'off', mcp: 'off', cli: 'off' },
      'session.public_link.create': { agent: 'off', mcp: 'off', cli: 'off' },
      'account.apiTokens.create': { agent: 'off', mcp: 'off', cli: 'off' },
    },
  },
];

function approvalsHTML() {
  const P = SETTINGS.profiles;
  const profiles = PROFILES.map(
    (p, i) =>
      `<button type="button" role="radio" class="ac-prof${p.id === 'account' ? ' is-account' : ''}" data-prof="${p.id}" aria-checked="${i === 1}" tabindex="${i === 1 ? 0 : -1}"><span class="ac-prof__ic">${p.id === 'account' ? PH(PH_SHIELD_CHECK, 18) : PH(PH_LIST_CHECKS, 18)}</span><span class="ac-prof__tx"><b>${esc(p.name)}</b><small data-prof-n="${p.id}">${esc(apProfNote(p))}</small></span><span class="ac-prof__chev">${PH(PH_CARET, 14)}</span></button>`,
  ).join('');
  const fams = AP_FAMS.map(
    (f) =>
      `<p class="ac-ap__fam">${esc(SETTINGS.families[f] ?? f)}</p><ul class="ac-ap__group">${AP_ROWS.filter((r) => r.fam === f)
        .map(
          (r) =>
            `<li><button type="button" class="ac-ap__act" data-act="${r.id}" aria-pressed="${r.id === AP_ROWS[2].id}"><span class="ac-ap__at"><b>${esc(r.t)}</b><small data-status="${r.id}" data-v="${apFirstStatus(r.id)}">${esc(SETTINGS.status[apFirstStatus(r.id)])}</small></span><span class="ac-prof__chev">${PH(PH_CARET, 14)}</span></button></li>`,
        )
        .join('')}</ul>`,
  ).join('');
  const segs = AP_SURF.map(
    (s) => `<div class="ac-ap__target" data-target="${s.id}">
        <div class="ac-ap__tt"><b>${esc(s.title)}</b><span>${esc(s.subtitle)}</span></div>
        <div class="ac-ap__ctl">
          <div class="ac-mode" role="radiogroup" aria-label="${esc(s.title)}">${MODES.map(
            (m) =>
              `<button type="button" role="radio" data-mode="${m}" data-tone="${m}" aria-checked="false">${esc(MODE_LABEL[m])}</button>`,
          ).join('')}</div>
          <button type="button" class="ac-ap__default" data-default hidden>${esc(SETTINGS.useDefault)}</button>
        </div>
      </div>`,
  ).join('');
  return `<div class="ac-ap" data-ac-ap data-view="list">
  <div class="ac-ap__win">
    <div class="ac-ap__page">
      <header class="ac-ap__ph"><p class="ac-ap__pt">Actions</p><p class="ac-ap__pd">${esc(SETTINGS.page.description)}</p></header>
      <div class="ac-ap__sh"><div><p class="ac-ap__st" id="ac-ap-pl">${esc(P.title)}</p><p class="ac-ap__sd">${esc(P.description)}</p></div><span class="ac-ap__new" aria-hidden="true">${PH(PH_PLUS, 13)}${esc(P.add)}</span></div>
      <div class="ac-ap__plist" role="radiogroup" aria-labelledby="ac-ap-pl">${profiles}</div>
      <p class="ac-ap__search" aria-hidden="true">${PH(PH_SEARCH, 15)}<span>${esc(SETTINGS.page.search)}</span></p>
      <div class="ac-ap__acts" role="group" aria-label="Actions">${fams}</div>
    </div>
    <div class="ac-ap__detail">
      <p class="ac-ap__crumb"><button type="button" class="ac-ap__back" data-ap-back>${PH(PH_CARET, 14)}<span>Actions</span></button><span class="ac-ap__trail">Actions <span aria-hidden="true">›</span> <b data-ap-name></b></span></p>
      <header class="ac-ap__dh"><div><p class="ac-ap__dt" data-ap-title></p><p class="ac-ap__dd" data-ap-desc></p></div><span class="ac-ap__en" aria-hidden="true">Enabled<i></i></span></header>
      <p class="ac-ap__pdesc" data-ap-pdesc></p>
      <div class="ac-ap__sec"><p class="ac-ap__st">${esc(SETTINGS.whoMayUseIt)}</p><p class="ac-ap__sd">${esc(SETTINGS.page.approvalHelp)}</p></div>
      <div class="ac-ap__targets">${segs}</div>
      <p class="ac-ap__note" data-ap-note aria-live="polite"></p>
      <p class="ac-ap__auto" data-ap-auto hidden></p>
      <div class="ac-ap__try">
        <div class="ac-ap__src">
          <span id="ac-ap-src">The session got this profile because</span>
          <div class="ac-seg ac-seg--sm" role="radiogroup" aria-labelledby="ac-ap-src">
            <button type="button" role="radio" data-src="me" aria-checked="true" tabindex="0">You picked it</button>
            <button type="button" role="radio" data-src="team" aria-checked="false" tabindex="-1">A Team project suggested it</button>
          </div>
        </div>
        <div class="ac-ap__sim" data-ap-sim aria-live="polite"></div>
      </div>
    </div>
  </div>
  <footer class="ac-ap__foot"><p class="ac-ap__share"><span>${esc(P.share)}d with</span><b data-ap-share></b></p><p class="ac-ap__fine">Example profiles: Happier ships none. You make your own, blank or from a copy.</p><button type="button" class="ac-ap__reset" data-ap-reset>Reset examples</button></footer>
</div>`;
}

// Account defaults are the approval owner's own answer for each surface (FEATURED_DEFAULTS).
const apStartBase = () =>
  Object.fromEntries(
    AP_ROWS.map((r) => [
      r.id,
      Object.fromEntries(
        AP_SURF.map((s) => [s.id, r.defaults?.[s.id] || 'allowed']),
      ),
    ]),
  );
// One rule, as in the app: a profile row overlays the Account row; a profile that reached the session through a
// Team, Group or project default can only make a row stricter until the person picks it themselves.
const apResolve = (base, pp, src, id, s) => {
  const own = base[id][s];
  const set = pp.id === 'account' ? undefined : pp.rows[id]?.[s];
  if (set === undefined) return { v: own, set: false, held: false };
  if (src === 'team' && STRICT[set] < STRICT[own])
    return { v: own, set: true, held: true, wanted: set };
  return { v: set, set: true, held: false };
};
const apProfNote = (pp) => {
  const acts = Object.keys(pp.rows).length;
  return pp.id === 'account'
    ? pp.note
    : acts
      ? `${acts === 1 ? SETTINGS.profiles.changedOne : SETTINGS.profiles.changedMany.replace('{n}', acts)}${pp.machines ? ` · Default on ${pp.machines}` : ''}`
      : SETTINGS.profiles.followsAccount;
};
// The server HTML draws each profile's note and each Action's status in the mount's first state (the Fast profile,
// picked by you), so the window has its final height before the script arrives.
const apFirstStatus = (id) => apResolve(apStartBase(), PROFILES.find((p) => p.id === 'fast'), 'me', id, 'agent').v;

function mountApprovals(sec) {
  const root = sec.querySelector('[data-ac-ap]');
  if (!root) return;
  const clone = () =>
    PROFILES.map((p) => ({ ...p, rows: JSON.parse(JSON.stringify(p.rows)) }));
  let profs = clone();
  const startBase = apStartBase;
  let base = startBase();
  const S = { prof: 'fast', src: 'me', act: AP_ROWS[2].id, answer: null };
  const row = (id) => AP_ROWS.find((r) => r.id === id);
  const profBtns = [...root.querySelectorAll('[data-prof]')];
  const srcBtns = [...root.querySelectorAll('[data-src]')];
  const actBtns = [...root.querySelectorAll('[data-act]')];
  const targets = [...root.querySelectorAll('[data-target]')];
  const q = (s) => root.querySelector(s);
  const P = () => profs.find((p) => p.id === S.prof);

  const resolve = (id, s) => apResolve(base, P(), S.src, id, s);

  const paintSim = () => {
    const r = resolve(S.act, 'agent');
    const cur = row(S.act);
    let body;
    if (r.v === 'allowed')
      body = `<p class="ac-sim__out is-allowed"><b>It runs right away.</b> The agent gets the result and keeps going.</p>`;
    else if (r.v === 'off')
      body = `<p class="ac-sim__out is-off"><b>${esc(SETTINGS.status.off)}.</b> It isn’t among the agent’s tools under this profile.</p>`;
    else if (S.answer)
      body = `<p class="ac-sim__out is-${S.answer === 'deny' ? 'off' : 'allowed'}"><b>${S.answer === 'deny' ? 'Denied.' : 'Approved.'}</b> ${S.answer === 'deny' ? 'Nothing changed, and the agent is told you said no.' : 'It runs now. Next time, the agent asks again.'}</p>`;
    else
      body = `<div class="ac-apc"><div class="ac-apc__head"><span class="ac-apc__ic">${PH(PH_SHIELD_CHECK)}</span><span class="ac-apc__tt"><b>${esc(cur.t)}</b><span>${esc(cur.id)}</span></span></div><div class="ac-apc__bar"><button type="button" class="is-primary" data-ans="approve">Approve</button><button type="button" data-ans="deny">Deny</button></div></div>`;
    q('[data-ap-sim]').innerHTML =
      `<p class="ac-sim__q"><span>Try it</span>Your session agent wants to <b>${esc(cur.t.charAt(0).toLowerCase() + cur.t.slice(1))}</b>.</p>${body}`;
  };

  const paint = () => {
    const p = P();
    profBtns.forEach((b) => {
      const on = b.dataset.prof === S.prof;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      b.querySelector('small').textContent = apProfNote(profs.find((x) => x.id === b.dataset.prof));
    });
    srcBtns.forEach((b) => {
      const on = b.dataset.src === S.src;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    root.toggleAttribute('data-account', S.prof === 'account');
    q('[data-ap-name]').textContent = p.name;
    q('[data-ap-share]').textContent = p.share;
    // Each Action row's status line is the app's own agent status copy.
    let held = 0;
    for (const r of AP_ROWS) {
      AP_SURF.forEach((s) => {
        if (resolve(r.id, s.id).held) held++;
      });
      const a = resolve(r.id, 'agent').v;
      const st = root.querySelector(`[data-status="${CSS.escape(r.id)}"]`);
      st.textContent = SETTINGS.status[a];
      st.dataset.v = a;
    }
    q('[data-ap-pdesc]').textContent =
      S.prof === 'account'
        ? 'Your Account settings. Every Session uses these unless a profile changes them.'
        : SETTINGS.profiles.pageDescription;
    actBtns.forEach((b) =>
      b.setAttribute('aria-pressed', String(b.dataset.act === S.act)),
    );
    const cur = row(S.act);
    q('[data-ap-title]').textContent = cur.t;
    q('[data-ap-desc]').textContent = cur.d;
    for (const el of targets) {
      const s = el.dataset.target;
      const x = resolve(S.act, s);
      el.toggleAttribute('data-held', x.held);
      el.querySelectorAll('[data-mode]').forEach((b) => {
        const on = b.dataset.mode === x.v;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
      });
      const def = el.querySelector('[data-default]');
      def.hidden = !(x.set && !x.held && S.prof !== 'account');
      el.querySelector('.ac-ap__tt span').textContent = x.held
        ? `${p.name} says ${MODE_LABEL[x.wanted]}. It stays ${MODE_LABEL[x.v]} until you pick this profile yourself.`
        : x.set
          ? `Set by ${p.name}. Your Account setting is ${MODE_LABEL[base[S.act][s]]}.`
          : AP_SURF.find((t) => t.id === s).subtitle;
    }
    const changed = Object.values(p.rows).reduce(
      (n, r) => n + Object.keys(r).length,
      0,
    );
    q('[data-ap-note]').textContent =
      S.prof === 'account'
        ? 'Your own defaults. Every profile starts from them and only stores what it changes.'
        : S.src === 'team'
          ? held
            ? `A suggested profile can only make things stricter. ${held} looser ${held === 1 ? 'choice stays' : 'choices stay'} at your own setting until you pick ${p.name} yourself.`
            : `Suggested by a Team project. Everything in ${p.name} is at least as strict as your own settings, so it all applies.`
          : `${p.name} changes ${changed} ${changed === 1 ? 'choice' : 'choices'}. Everything else uses your Account settings.`;
    const auto = q('[data-ap-auto]');
    auto.hidden = !p.auto;
    auto.innerHTML = p.auto ? `<span>Automation</span>${esc(p.auto)}` : '';
    paintSim();
  };

  const roving = (list, e, act) => {
    const i = list.indexOf(document.activeElement);
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[
      e.key
    ];
    if (i < 0 || !step) return;
    e.preventDefault();
    const n = list[(i + step + list.length) % list.length];
    n.focus();
    act(n);
  };
  const onProf = (b) => {
    S.prof = b.dataset.prof;
    S.answer = null;
    paint();
  };
  const onSrc = (b) => {
    S.src = b.dataset.src;
    S.answer = null;
    paint();
  };
  const setMode = (s, next) => {
    if (S.prof === 'account') base[S.act][s] = next;
    else {
      const rows = P().rows;
      if (next === base[S.act][s]) {
        // Matching the Account setting again stores nothing, as a profile keeps only what it changes.
        if (rows[S.act]) delete rows[S.act][s];
        if (rows[S.act] && !Object.keys(rows[S.act]).length) delete rows[S.act];
      } else (rows[S.act] ||= {})[s] = next;
      // A person editing the profile has picked it, so its rows apply in full.
      S.src = 'me';
    }
    S.answer = null;
    paint();
  };
  const plist = q('.ac-ap__plist');
  plist.addEventListener('click', (e) => {
    const b = e.target.closest('[data-prof]');
    if (b) onProf(b);
  });
  plist.addEventListener('keydown', (e) => roving(profBtns, e, onProf));
  const seg = q('.ac-ap__src .ac-seg');
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('[data-src]');
    if (b) onSrc(b);
  });
  seg.addEventListener('keydown', (e) => roving(srcBtns, e, onSrc));
  q('.ac-ap__acts').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    S.act = b.dataset.act;
    S.answer = null;
    paint();
    // Phones push the Action's page over the list, as the app does; wider screens keep both panes.
    root.dataset.view = 'detail';
    if (matchMedia('(max-width: 720px)').matches) { q('[data-ap-back]').focus({ preventScroll: true }); root.scrollIntoView({ block: 'start', behavior: 'instant' }); }
  });
  q('[data-ap-back]').addEventListener('click', () => {
    root.dataset.view = 'list';
    if (matchMedia('(max-width: 720px)').matches) q(`[data-act="${S.act}"]`)?.focus({ preventScroll: false });
  });
  for (const el of targets) {
    const s = el.dataset.target;
    const btns = [...el.querySelectorAll('[data-mode]')];
    el.querySelector('.ac-mode').addEventListener('click', (e) => {
      const b = e.target.closest('[data-mode]');
      if (b) setMode(s, b.dataset.mode);
    });
    el.querySelector('.ac-mode').addEventListener('keydown', (e) =>
      roving(btns, e, (b) => setMode(s, b.dataset.mode)),
    );
    el.querySelector('[data-default]').addEventListener('click', () =>
      setMode(s, base[S.act][s]),
    );
  }
  q('[data-ap-sim]').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ans]');
    if (!b) return;
    S.answer = b.dataset.ans;
    paintSim();
  });
  q('.ac-ap__acts').addEventListener('keydown', (e) => roving(actBtns, e, (b) => b.click()));
  q('[data-ap-reset]').addEventListener('click', () => {
    profs = clone();
    base = startBase();
    S.src = 'me';
    S.answer = null;
    paint();
  });
  paint();
}

/* ═══ 4 · Keyboard first: hold ⌘, tabs, panes, sessions, Search ═══ */

const kbRow = (r) =>
  `<li data-cs-t="${esc(r.title.toLowerCase())}"><span>${esc(r.title)}</span><kbd class="ac-key" data-bind="${esc(r.id)}">${esc(label(r.id, true))}</kbd>${
    r.keys.mac.browser
      ? `<small data-bind-b="${esc(r.id)}">${esc(`In a browser tab: ${keyText(r.keys.mac.browser, true)}`)}</small>`
      : ''
  }</li>`;

/** Below it: every default shortcut the app binds, grouped exactly as Settings → Keyboard shortcuts groups them. */
function cheatSheetHTML() {
  const groups = KEYBOARD.groups
    .map(
      (g) =>
        `<div class="ac-cs__g" data-cs-g><p class="ac-cs__gt">${esc(g.label)}<b class="tnum">${g.rows.length}</b></p><ul>${g.rows.map((r) => kbRow(r)).join('')}</ul></div>`,
    )
    .join('');
  return `<section class="ac-cs" aria-labelledby="ac-cs-h">
    <div class="ac-cs__top">
      <p class="ac-cs__h" id="ac-cs-h"><b class="tnum">${fmt(KEYBOARD.bound)}</b> shortcuts in the desktop app, grouped the way Settings → Keyboard shortcuts groups them.</p>
      <label class="ac-cs__q">${ICON_SEARCH}<input type="search" data-cs-q placeholder="Filter: try tab, split, review or terminal" aria-label="Filter shortcuts" autocomplete="off" spellcheck="false"></label>
    </div>
    <div class="ac-cs__cols" data-cs-cols data-collapsed>${groups}</div>
    <p class="ac-cs__none" data-cs-none hidden>No shortcut matches that.</p>
    <div class="ac-cs__more"><button type="button" class="ac-more" data-cs-more aria-expanded="false">Show all ${KEYBOARD.groups.length} groups</button></div>
    <p class="ac-kb__fine">Read from the app’s own keyboard command list, so this page changes when the app does. Rebind any of them in Settings → Keyboard shortcuts; any Action or saved Workflow can get a shortcut too. In a browser tab, keys the browser keeps for itself (like ⌘W) move to the alternate shown.</p>
  </section>`;
}

function shortcutsHTML() {
  const frames = ['dark', 'light'].map((theme) => `<div class="ac-kb__frame" data-capture-theme="${theme}">
    <img src="/r11/real/shortcuts-demo-${theme}.webp" width="2244" height="1400" alt="Happier on macOS with the Sessions list, workspace tabs, transcript and composer." loading="lazy" decoding="async">
    <img class="ac-kb__hints" src="/r11/real/shortcuts-demo-hints-${theme}.webp" width="2244" height="1400" alt="" loading="lazy" decoding="async">
  </div>`).join('');
  return `<div class="ac-kb" data-ac-kb>
  <div class="ac-kb__demo" data-ac-demo>
    <div class="ac-kb__ctl">
      <p class="ac-kb__instruction">Hold <kbd data-mod>⌘</kbd></p>
      <button type="button" class="ac-hold" data-ac-hold aria-pressed="false">Hold to show shortcuts</button>
    </div>
    <div class="ed-sheet ac-kb__win" data-ac-win>${frames}</div>
  </div>
  <div class="ac-kb__platform">
    <div class="ac-seg ac-seg--sm" role="radiogroup" aria-label="Shortcut catalogue platform">
      <button type="button" role="radio" data-os="mac" aria-checked="true" tabindex="0">macOS</button>
      <button type="button" role="radio" data-os="pc" aria-checked="false" tabindex="-1">Windows & Linux</button>
    </div>
  </div>
  ${cheatSheetHTML()}
</div>`;
}

function mountShortcuts(sec) {
  const root = sec.querySelector('[data-ac-kb]');
  if (!root) return;
  const q = (s) => root.querySelector(s);
  const mac = /Mac/.test(navigator.platform || navigator.userAgent) && navigator.maxTouchPoints < 2;
  const modifier = mac ? 'Meta' : 'Control';
  const hold = q('[data-ac-hold]');
  q('[data-mod]').textContent = mac ? '⌘' : 'Ctrl';

  let pointerId = null;
  let spaceHeld = false;
  let modifierShown = false;
  let modifierTimer;
  const pressedKeys = new Set();
  const paintHints = () => {
    const buttonHeld = pointerId !== null || spaceHeld;
    root.toggleAttribute('data-keys', buttonHeld || modifierShown);
    hold.setAttribute('aria-pressed', String(buttonHeld));
  };
  const hideModifier = () => {
    clearTimeout(modifierTimer);
    modifierShown = false;
    paintHints();
  };
  const reset = () => {
    pressedKeys.clear();
    pointerId = null;
    spaceHeld = false;
    hideModifier();
  };
  const onKeyDown = (event) => {
    pressedKeys.add(event.code || event.key);
    if (event.key !== modifier || pressedKeys.size !== 1 || event.shiftKey ||
        event.altKey || (mac ? event.ctrlKey : event.metaKey)) {
      hideModifier();
    } else if (!event.repeat) {
      // Match the app's hold delay so browser shortcut chords never flash hints.
      modifierTimer = window.setTimeout(() => {
        modifierShown = true;
        paintHints();
      }, 500);
    }
  };
  const onKeyUp = (event) => {
    pressedKeys.delete(event.code || event.key);
    if (event.key !== modifier) return;
    if (mac) pressedKeys.clear();
    hideModifier();
  };

  let inView = false;
  const observer = new IntersectionObserver(([entry]) => {
    if (inView !== entry.isIntersecting) {
      inView = entry.isIntersecting;
      if (inView) {
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('keyup', onKeyUp, true);
        window.addEventListener('blur', reset);
        document.addEventListener('visibilitychange', reset);
      } else {
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('keyup', onKeyUp, true);
        window.removeEventListener('blur', reset);
        document.removeEventListener('visibilitychange', reset);
        reset();
      }
    }
    if (!root.isConnected) observer.disconnect();
  });
  observer.observe(q('[data-ac-demo]'));

  hold.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || pointerId !== null) return;
    pointerId = event.pointerId;
    hold.setPointerCapture(pointerId);
    paintHints();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    hold.addEventListener(type, (event) => {
      if (event.pointerId !== pointerId) return;
      pointerId = null;
      paintHints();
    });
  }
  hold.addEventListener('contextmenu', (event) => event.preventDefault());
  hold.addEventListener('keydown', (event) => {
    if (event.key !== ' ' || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    spaceHeld = true;
    paintHints();
  });
  hold.addEventListener('keyup', (event) => {
    if (event.key !== ' ' || !spaceHeld) return;
    spaceHeld = false;
    paintHints();
  });
  hold.addEventListener('blur', () => {
    spaceHeld = false;
    paintHints();
  });

  const osSeg = q('[role="radiogroup"]');
  const osBtns = [...osSeg.querySelectorAll('[data-os]')];
  const catalog = q('.ac-cs');
  const setCatalogPlatform = (showMac) => {
    catalog.querySelectorAll('[data-bind]').forEach((key) => {
      key.textContent = label(key.dataset.bind, showMac);
    });
    catalog.querySelectorAll('[data-bind-b]').forEach((key) => {
      const binding = KB.get(key.dataset.bindB).keys[showMac ? 'mac' : 'pc'].browser;
      key.textContent = binding ? `In a browser tab: ${keyText(binding, showMac)}` : '';
      key.hidden = !binding;
    });
    osBtns.forEach((button) => {
      const selected = (button.dataset.os === 'mac') === showMac;
      button.setAttribute('aria-checked', String(selected));
      button.tabIndex = selected ? 0 : -1;
    });
  };
  osSeg.addEventListener('click', (event) => {
    const button = event.target.closest('[data-os]');
    if (button) setCatalogPlatform(button.dataset.os === 'mac');
  });
  osSeg.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const focused = osBtns.indexOf(document.activeElement);
    if (focused < 0) return;
    event.preventDefault();
    const next = osBtns[1 - focused];
    next.focus();
    setCatalogPlatform(next.dataset.os === 'mac');
  });
  setCatalogPlatform(isMacPlatform() || !/Win|Linux|X11|CrOS/.test(navigator.platform || navigator.userAgent));

  /* The full cheat sheet: collapsed to a few groups until opened or filtered */
  const csCols = q('[data-cs-cols]');
  const csMore = q('[data-cs-more]');
  const csNone = q('[data-cs-none]');
  const csGroups = [...root.querySelectorAll('[data-cs-g]')];
  const setOpen = (open) => {
    csCols.toggleAttribute('data-collapsed', !open);
    csMore.setAttribute('aria-expanded', String(open));
    csMore.textContent = open ? 'Show fewer' : `Show all ${KEYBOARD.groups.length} groups`;
  };
  csMore.addEventListener('click', () => setOpen(csCols.hasAttribute('data-collapsed')));
  q('[data-cs-q]').addEventListener('input', (e) => {
    const terms = e.target.value.toLowerCase().split(/\s+/).filter(Boolean);
    let any = false;
    for (const g of csGroups) {
      let n = 0;
      for (const li of g.querySelectorAll('li')) {
        const hit = terms.every((t) => li.dataset.csT.includes(t));
        li.hidden = !hit;
        if (hit) n++;
      }
      g.hidden = n === 0;
      if (n) any = true;
    }
    csNone.hidden = any;
    csMore.parentElement.hidden = terms.length > 0;
    if (terms.length) csCols.removeAttribute('data-collapsed');
    else setOpen(csMore.getAttribute('aria-expanded') === 'true');
  });
}

/* ═══ Page ═══ */

/* ═══ Answer from anywhere: where a request reaches you, then the real approval card and Session › Allowed
   (captures action-approval-next-time and session-allowed-approvals, shown as the spotlights after this section). ═══ */

const AA_WHERE = [
  ['Inbox', 'on your phone, laptop and the web', EV_ICON.button],
  ['A notification', 'with the Action and its details', SURF_ICON.ui],
  ['The session', 'right under the agent’s message', SURF_ICON.agent],
  ['A Voice call', 'answer out loud when you allow it', SURF_ICON.voice],
];

function answerHTML() {
  const where = AA_WHERE.map(([t, s, ic]) => `<li><span class="ac-aa__wi" aria-hidden="true">${ic}</span><span><b>${esc(t)}</b><small>${esc(s)}</small></span></li>`).join('');
  return `<div class="ac-aa">
  <ul class="ac-aa__where" aria-label="Where a request reaches you">${where}</ul>
</div>`;
}

/* ═══ Your own Actions: the shared five-beat demo (engines/custom-actions.js), then where else Actions come from ═══ */

const YA_MORE = [
  {
    t: 'A prompt with its own /shortcut',
    d: 'Choose Save as prompt under any message you sent, give it a token like /review, and it is one keystroke away in every composer.',
    href: '/features/search',
    l: 'Search and prompts',
    ic: SURF_ICON.agent,
  },
  {
    t: 'An answer you can run again',
    d: 'Make this repeatable turns a good answer into a saved Workflow. It shows up by name in Search and can have its own shortcut.',
    href: '/features/workflows',
    l: 'Workflows',
    ic: AREA_ICON.workflows,
  },
  {
    t: 'Actions from your plugins',
    d: 'A plugin’s Actions appear in Settings › Actions, Search and your agents’ tools, with the same Allowed, Ask first and Off rules.',
    href: '/features/plugins',
    l: 'Plugins',
    ic: EV_ICON.plugin,
  },
];

function yoursHTML() {
  const more = YA_MORE.map(
    (m) => `<a class="ac-ya__more" href="${m.href}"><span class="ac-aa__wi" aria-hidden="true">${m.ic}</span><span><b>${esc(m.t)}</b><small>${esc(m.d)}</small><em>${esc(m.l)} <span aria-hidden="true">→</span></em></span></a>`,
  ).join('');
  return `<div class="ac-ya" data-ac-ya>
  ${customActionsHTML()}
</div>
<div class="ac-ya__mores">${more}</div>`;
}

export default {
  styles: ['custom-actions'],
  hero: {
    layout: 'center',
    title: 'One catalog of Actions, wherever you work. Nothing risky without you.',
    lede: `Happier has ${fmt(TOTAL)} Actions, from starting a session to restoring a backup. Each one is defined once and offered where it makes sense: a button, Search, chat, Voice, a Workflow, the CLI or another agent over MCP. Wherever it runs, it follows the approval rules you set.`,
    stage: heroStageHTML(),
    mount: mountHero,
    cap: `A real search of the registry: ${fmt(HERO_SEARCH.total)} Actions match “${HERO_SEARCH.query}”. Pick one to see what an agent has to ask you first.`,
  },

  sections: [
    {
      type: 'custom',
      id: 'catalog',
      eyebrow: 'THE CATALOG',
      title: 'Everything Happier can do is an Action.',
      lede: `Each Action has a name, typed inputs and a default approval. Search all ${fmt(TOTAL)}, filter by area and family, and open any row to see what it takes and who it asks.`,
      html: catalogHTML(),
      mount: mountCatalog,
    },
    {
      type: 'custom',
      id: 'everywhere',
      eyebrow: 'EVERY WAY IN',
      title: 'Start it from anywhere. You decide what runs.',
      lede: 'You, an agent in your session, your voice, a Workflow, the CLI, Claude Code or Codex over MCP, or a plugin: each one runs the same Action with the same typed inputs, and the rule you set for it decides what runs straight away and what waits for you.',
      html: everywhereHTML(),
      mount: mountEverywhere,
    },
    {
      type: 'custom',
      id: 'approvals',
      eyebrow: 'APPROVALS',
      title: 'You decide what runs, what asks and what’s off.',
      lede: 'Set each Action to Allowed, Ask first or Off, separately for your session agents, MCP clients and the CLI. Save a set of choices as an approval profile, share it with your Team, and pick it per session or per machine.',
      html: approvalsHTML(),
      mount: mountApprovals,
    },
    {
      type: 'custom',
      id: 'answer',
      eyebrow: 'WHEN AN AGENT ASKS',
      title: 'Approve from your phone, and let a session remember your yes.',
      lede: 'A request from any agent reaches you in Inbox, as a notification and in the session itself. Approve or deny with the details in front of you, or choose what happens next time in this session: ask again, allow it on this one machine, or always. Session › Allowed lists everything you said yes to, and takes it back in one tap.',
      html: answerHTML(),
    },
    {
      type: 'spotlights',
      id: 'answer-shots',
      label: 'Answer a request, then change your mind',
      items: [
        {
          id: 'answer-card',
          eyebrow: 'IN THE SESSION',
          title: 'Answer right under the agent’s message',
          text: 'The card says what the agent wants to do and where. Approve or deny it, and pick what happens next time in this session: ask again, or always allow it.',
          fact: 'People you share the session with can answer its requests too. A change to approval rules themselves never offers Always.',
          pic: {
            real: 'action-approval-next-time',
            crop: [852, 748, 1256, 412],
            alt: 'Deploy staging: Claude asks to deploy the Payments API to staging. Next time in this Session, Ask again or Always, then Approve or Deny.',
          },
        },
        {
          id: 'answer-allowed',
          eyebrow: 'SESSION › ALLOWED',
          title: 'See every yes in one place, and take it back',
          text: 'Allowed lists what can run in this session without asking you. Switch any Action back to Ask first, or to Default to follow your settings again.',
          fact: 'A Team or Group that asks first, or the owner of the machine or service, still wins over a yes saved here.',
          pic: {
            real: 'session-allowed-approvals',
            crop: [790, 316, 1400, 420],
            alt: 'Session Allowed: What can run in this Session without asking you. Actions: Open a page in the Browser, Anywhere, set to Allowed, with Default and Ask first beside it, and Add an Action.',
          },
        },
      ],
    },
    {
      type: 'custom',
      id: 'your-actions',
      eyebrow: 'MAKE YOUR OWN',
      title: 'Add your own Actions to issues, pull requests and failed deploys.',
      lede: 'Name it, choose where it is offered, pick the launch profile with its agent, model and machine, and a prompt from your library. Your Action then sits next to Ask, Fix and Review on every matching entry. Press it to start a session with the work attached, or run it on a whole selection at once.',
      html: yoursHTML(),
      mount: mountCustomActions,
    },
    {
      type: 'custom',
      id: 'shortcuts',
      eyebrow: 'KEYBOARD FIRST',
      title: 'Drive all of it without reaching for the mouse.',
      lede: `Hold ⌘ (Ctrl on Windows and Linux) for half a second and every visible control shows its key. Switch tabs with ⌘1–9, jump to whatever needs you with ⌘⇧J, hide the sidebar with ⌘B, and find any Action with ⌘K. ${fmt(KEYBOARD.bound)} shortcuts in all.`,
      html: shortcutsHTML(),
      mount: mountShortcuts,
    },
    {
      type: 'faq',
      eyebrow: 'QUESTIONS',
      title: 'Questions about Actions and approvals',
      items: [
        [
          'What is an Action, exactly?',
          'One named thing Happier can do, like “Create session” or “Restore deployment backup”, with typed inputs and a default approval. It’s declared once, so the button, Search, your agents, Voice, Workflows, the CLI and MCP all run the same code under the same rules.',
        ],
        [
          'Will an agent ever do something risky without asking?',
          `Not by default. ${fmt(TIER_COUNTS.ask)} of the ${fmt(TOTAL)} Actions ask you first when an agent calls them, including anything that deletes, shares, deploys or changes access. You can loosen any of them, and Happier warns you when a change would let agents loosen their own limits.`,
        ],
        [
          'How is this different from an agent’s permission mode?',
          'Permission modes govern the agent’s own tools, like editing files or running commands. Action approvals govern Happier’s Actions. They’re set separately, in the session’s permission picker and in Settings → Actions.',
        ],
        [
          'Can my Team set approvals for me?',
          'A Team, a Group or a project can suggest an approval profile for new sessions. Until you pick it yourself, a suggested profile can only make things stricter than your own settings, never looser.',
        ],
        [
          'Can I answer requests when I’m away from my desk?',
          'Yes. Requests land in Inbox on your phone and in a notification with the Action and its details, so you can approve or deny from anywhere. In a Voice call you can answer out loud when you allow it. When you approve, you can let the agent run the same Action in that session again without asking, on one machine or anywhere; Session › Allowed lists those choices.',
        ],
        [
          'Can something answer routine requests for me?',
          'For an agent’s own tool permissions, you can turn on the Approval reviewer in Settings › Subagents. It can allow one routine request at a time and leaves anything touching credentials, the network, pushes, destructive commands or files outside the workspace to you. It never answers Action requests: those always come to you.',
        ],
        [
          'Do plugins get Actions too?',
          'Yes. A plugin’s Actions show up in Settings → Actions, Search and your agents’ tools next to the built-in ones, and follow the same Allowed, Ask first and Off rules.',
        ],
        [
          'Can I give an Action its own shortcut?',
          'Yes. Assign one in Settings → Keyboard shortcuts, in the Action’s Shortcut field under Settings → Actions, or with Assign shortcut… on its Search row. Saved Workflows can have shortcuts too.',
        ],
      ],
    },
  ],

  close: {
    title: 'Every Action at your fingertips. None behind your back.',
    text: 'Happier is open source and end-to-end encrypted, on macOS, Windows, Linux, iOS, Android and the web.',
  },
};
