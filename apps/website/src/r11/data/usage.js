// Round 11 · Usage & Cost Tracking. Copy: locked Neon Copy Sheet r11/copy/usage.md, verbatim.
// Zero Gemini CLI (always Antigravity), zero ufoot / live CO₂, zero d2team, zero p2more,
// zero Without / With strips, zero span:6 screenshot grids, zero leeroy PII, zero .ch-new lab badges.
import { theme } from '../engines/runtime.ts';
import { shot } from '../editorialRenderer.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { head as auiHead, icon as auiIcon, you as auiYou, say as auiSay, tools as auiTools, composer as auiComposer, event as auiEvent } from '../engines/aui.js';

// Verified 2x WebP lab assets already in r11/assets/lab/usage/
const D2_VIEWS_OV = { lab: 'usage/d2views-OV', size: [2880, 3602], crop: [0, 0, 2880, 1880] };
const D2_WORK_A   = { lab: 'usage/d2work-A',   size: [2880, 4514], crop: [0, 0, 2880, 1980] };
const D2_SRC_A    = { lab: 'usage/d2src-A',    size: [2880, 2160] };

// Newly exported 2x WebP assets in r11/media/usage/
const D2_COACH_A  = { r11: 'usage/d2coach-A',            size: [1800, 1906], crop: [0, 0, 1800, 1340] };
const P2_RESET    = { r11: 'usage/p2reset',              size: [2160, 982] };
const S2_CARD_C   = { r11: 'usage/s2card-C',             size: [1560, 1004] };
const TEAM_CRED   = { r11: 'usage/team-credential-usage', size: [1600, 1000], crop: [176, 124, 1248, 780] };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;

/* ── 3a. Automatic hot-swap (#pools, top): a Claude Code or Codex turn keeps running while Happier moves it to a fresh
   pooled account just before the active one hits its limit. Nothing for the person to press. ───────────────────── */
const SWAP = {
  claude: { mark: 'claude', agent: 'Claude Code', task: 'Refactor the billing module', limit: '5-hour limit',
    from: { name: 'Claude Pro', plan: 'Personal', pct: 31 }, to: { name: 'Max 20×', plan: 'Personal', pct: 64 } },
  codex: { mark: 'codex', agent: 'Codex', task: 'Migrate the API client to v2', limit: 'weekly limit',
    from: { name: 'ChatGPT Plus', plan: 'Personal', pct: 27 }, to: { name: 'ChatGPT Pro', plan: 'Primary', pct: 69 } },
};
const SWAP_THRESHOLD = 15; // pool policy default: softSwitchRemainingPercent = 15 (packages/protocol connectedServiceSchemas)
const SWAP_STEPS = ['Watches every limit live', `Switches early, at ${SWAP_THRESHOLD}% left`, 'Next request runs on a fresh account', 'The turn finishes'];
// Model requests in the demo turn; the hand-off lands between request SWAP_AT-1 and SWAP_AT.
const SWAP_REQS = 9;
const SWAP_AT = 5;

const swapAccHTML = (side, a) => `<div class="usg-sw__acc" data-side="${side}">
  <div class="usg-sw__atop"><b data-sw-name="${side}">${esc(a.name)}</b><small data-sw-plan="${side}">${esc(a.plan)}</small><em data-sw-badge="${side}">${side === 'from' ? 'In use' : 'Ready'}</em></div>
  <div class="usg-sw__meter" aria-hidden="true"><span class="usg-sw__fill" data-sw-fill="${side}" style="--pct:${a.pct}%"></span><span class="usg-sw__tick" style="--pct:${SWAP_THRESHOLD}%"></span></div>
  <p class="usg-sw__pct tnum"><span data-sw-pct="${side}">${a.pct}</span>% left</p>
</div>`;

function swapHTML() {
  const p = SWAP.claude;
  return `<div class="usg-sw usg-sheet" data-swap data-phase="idle">
  <div class="usg-sw__bar">
    <div class="usg-sw__seg" role="radiogroup" aria-label="Agent">${Object.entries(SWAP).map(([id, v], i) => `<button type="button" role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-sw-prov="${id}">${dotMark(v.mark, 16)}${esc(v.agent)}</button>`).join('')}</div>
    <span class="usg-sw__auto"><i aria-hidden="true"></i>Automatic fallback on</span>
    <button type="button" class="usg-sw__replay" data-sw-replay>Replay</button>
  </div>
  <div class="usg-sw__grid">
    <article class="usg-sw__sess usg-glass">
      <div class="usg-sw__shead"><span data-sw-mark>${dotMark(p.mark, 22)}</span><span><b data-sw-agent>${esc(p.agent)}</b><small data-sw-task>${esc(p.task)}</small></span></div>
      <div class="usg-sw__turn">
        <div class="usg-sw__tk"><span>This turn</span><span class="tnum" data-sw-count>0 of ${SWAP_REQS} model requests</span></div>
        <ol class="usg-sw__reqs" aria-hidden="true" style="--n:${SWAP_REQS};--at:${SWAP_AT}">${Array.from({ length: SWAP_REQS }, (_, i) => `<li data-sw-req="${i}"${i === SWAP_AT ? ' data-seam' : ''}></li>`).join('')}</ol>
        <div class="usg-sw__legend"><span data-k="a"><i></i><span data-sw-lg="from">${esc(p.from.name)}</span></span><span data-k="b"><i></i><span data-sw-lg="to">${esc(p.to.name)}</span></span><span class="usg-sw__seamk">Hand-off between two requests</span></div>
      </div>
      <ol class="usg-sw__log" aria-hidden="true">
        <li>Reading 14 files in <code>billing/</code></li>
        <li>Splitting invoices and payments into two modules</li>
        <li class="usg-sw__swapline">Next request on <b data-sw-to-name>${esc(p.to.name)}</b> · same turn, same conversation</li>
        <li class="usg-sw__last">Updating the tests</li>
      </ol>
      <p class="usg-sw__on"><i aria-hidden="true"></i><span data-sw-on>Running on ${esc(p.from.name)}</span></p>
    </article>
    <div class="usg-sw__pool">
      <p class="usg-sw__k"><span data-sw-pool>Claude Code pool</span> · <span data-sw-limit>${esc(p.limit)}</span></p>
      ${swapAccHTML('from', p.from)}
      <span class="usg-sw__arrow" aria-hidden="true">↓</span>
      ${swapAccHTML('to', p.to)}
    </div>
  </div>
  <ol class="usg-sw__steps">${SWAP_STEPS.map((s, i) => `<li data-sw-step="${i}"><span class="tnum">${i + 1}</span>${esc(s)}</li>`).join('')}</ol>
  <p class="usg-sw__read" role="status" aria-live="polite" data-sw-read></p>
</div>`;
}

function mountSwap(sec) {
  const root = sec.querySelector('[data-swap]');
  if (!root) return;
  const q = (s) => root.querySelector(s);
  const provBtns = [...root.querySelectorAll('[data-sw-prov]')];
  const steps = [...root.querySelectorAll('[data-sw-step]')];
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let prov = 'claude';
  let timers = [];
  let raf = 0;
  const at = (fn, ms) => timers.push(setTimeout(fn, reduce ? 0 : ms));
  const step = (k) => steps.forEach((s, i) => { s.dataset.state = i < k ? 'done' : i === k ? 'on' : ''; });
  const setPct = (side, v) => { q(`[data-sw-fill="${side}"]`).style.setProperty('--pct', `${v}%`); q(`[data-sw-pct="${side}"]`).textContent = String(Math.round(v)); };
  const badge = (side, t) => { q(`[data-sw-badge="${side}"]`).textContent = t; };
  const reqs = [...root.querySelectorAll('[data-sw-req]')];
  const req = (i, acc) => {
    if (reqs[i]) reqs[i].dataset.acc = acc;
    q('[data-sw-count]').textContent = `${i + 1} of ${SWAP_REQS} model requests`;
  };

  // Drain the active account's meter from its start down to the early-switch threshold.
  const drain = (from, to, ms, done) => {
    const t0 = performance.now();
    const f = (t) => {
      const k = Math.min(1, (t - t0) / ms);
      setPct('from', from + (to - from) * k);
      if (k < 1) raf = requestAnimationFrame(f); else done();
    };
    raf = requestAnimationFrame(f);
  };

  const run = () => {
    timers.forEach(clearTimeout); timers = []; cancelAnimationFrame(raf);
    const p = SWAP[prov];
    q('[data-sw-mark]').innerHTML = dotMark(p.mark, 22);
    paintMarks(q('[data-sw-mark]'), theme());
    q('[data-sw-agent]').textContent = p.agent;
    q('[data-sw-task]').textContent = p.task;
    q('[data-sw-pool]').textContent = `${p.agent} pool`;
    q('[data-sw-limit]').textContent = p.limit;
    q('[data-sw-to-name]').textContent = p.to.name;
    ['from', 'to'].forEach((s) => { q(`[data-sw-name="${s}"]`).textContent = p[s].name; q(`[data-sw-lg="${s}"]`).textContent = p[s].name; q(`[data-sw-plan="${s}"]`).textContent = p[s].plan; setPct(s, p[s].pct); });
    reqs.forEach((r) => { delete r.dataset.acc; });
    q('[data-sw-count]').textContent = `0 of ${SWAP_REQS} model requests`;
    for (let i = 0; i < SWAP_AT; i += 1) at(() => req(i, 'a'), (2400 / SWAP_AT) * i + 120);
    badge('from', 'In use'); badge('to', 'Ready');
    q('[data-sw-on]').textContent = `Running on ${p.from.name}`;
    root.dataset.phase = 'idle';
    void root.offsetWidth;
    root.dataset.phase = 'run';
    step(0);
    q('[data-sw-read]').textContent = `${p.agent} is working on ${p.from.name}. Happier watches its ${p.limit}.`;
    const finish = () => {
      setPct('from', SWAP_THRESHOLD);
      root.dataset.phase = 'swap'; step(1);
      badge('from', 'Switching early'); badge('to', 'Taking over');
      for (let i = 0; i < SWAP_AT; i += 1) req(i, 'a');
      q('[data-sw-read]').textContent = `${p.from.name} is down to ${SWAP_THRESHOLD}%. The request in flight finishes there; Happier moves the session before the limit is reached.`;
      at(() => {
        root.dataset.phase = 'swapped'; step(2);
        req(SWAP_AT, 'b');
        badge('from', 'Resting until reset'); badge('to', 'In use');
        q('[data-sw-on]').textContent = `Running on ${p.to.name}`;
        q('[data-sw-read]').textContent = `The next request goes out on ${p.to.name}, in the middle of the turn. No restart, no new sign-in, same conversation.`;
      }, 1000);
      for (let i = SWAP_AT + 1; i < SWAP_REQS; i += 1) at(() => req(i, 'b'), 1000 + ((i - SWAP_AT) * 1500) / (SWAP_REQS - SWAP_AT));
      at(() => {
        root.dataset.phase = 'done'; step(4);
        for (let i = SWAP_AT; i < SWAP_REQS; i += 1) req(i, 'b');
        q('[data-sw-on]').textContent = `Turn finished on ${p.to.name}`;
        q('[data-sw-read]').textContent = 'The turn finished without a pause, and nobody had to press anything.';
      }, 2600);
    };
    if (reduce) finish(); else drain(p.from.pct, SWAP_THRESHOLD, 2400, finish);
  };

  provBtns.forEach((b, i) => {
    b.addEventListener('click', () => {
      prov = b.dataset.swProv;
      provBtns.forEach((x) => { const on = x === b; x.setAttribute('aria-checked', String(on)); x.tabIndex = on ? 0 : -1; });
      run();
    });
    b.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      const nb = provBtns[(i + d + provBtns.length) % provBtns.length];
      nb.click(); nb.focus();
    });
  });
  q('[data-sw-replay]').addEventListener('click', run);
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); run(); } }, { threshold: 0.4 });
    io.observe(root);
  } else run();
}

/* ── 3. Interactive Multi-Account Pool & Quota Rotation Simulator (#pools) ───────────────────────────────────────────── */
const POOL_STRATEGIES = [
  {
    id: 'expiring',
    label: 'Expiring first (default)',
    desc: 'When the active account drops to your early-switch threshold (15% left by default), or hits a limit anyway, Happier moves to the account whose long window resets sooner or whose non-renewing subscription ends sooner, so paid capacity never expires unused.',
    summary: 'Next account: soonest reset or subscription end · switches at 15% remaining by default (or if a limit is hit)',
  },
  {
    id: 'least',
    label: 'Least limited',
    desc: 'When the active account reaches your early-switch threshold (15% left by default), or hits a limit anyway, Happier moves to whichever pooled account has the most headroom across all tracked limits, or only the model-family allowance you filtered the pool to track. A pool is failover, never load balancing: work is never spread across healthy accounts.',
    summary: 'Next account: most remaining headroom across tracked limits · switches at 15% remaining by default (or if a limit is hit)',
  },
  {
    id: 'order',
    label: 'In order + credits fallback',
    desc: 'Uses one account at a time in your explicit Pool order, prefers accounts with included quota first, and falls back to credit-backed accounts (<em>“Included limits used · credits available”</em>) without ever buying credits automatically.',
    summary: 'Next account follows Pool order #1 → #3 · included quota before provider credits',
  },
];

const POOL_PROVIDERS = [
  {
    id: 'claude',
    mark: 'claude',
    name: 'Claude pool',
    rotation: 'Switches mid-turn',
    accounts: [
      {
        id: 'claude-max',
        order: 1,
        name: 'Max 20×',
        plan: 'Personal',
        pct: 36,
        reset: 'resets Thu 09:00',
        states: {
          expiring: { role: 'next',   badge: 'Next' },
          least:    { role: 'next',   badge: 'Next' },
          order:    { role: 'active', badge: 'Uses first' },
        },
      },
      {
        id: 'claude-pro',
        order: 2,
        name: 'Claude Pro',
        plan: 'Ends in 2d',
        pct: 74,
        reset: 'subscription ends in 2d',
        states: {
          expiring: { role: 'active', badge: 'Uses first' },
          least:    { role: 'active', badge: 'Uses first' },
          order:    { role: 'next',   badge: 'Next' },
        },
      },
      {
        id: 'claude-team',
        order: 3,
        name: 'Claude Team',
        plan: 'Work',
        pct: 8,
        reset: 'resets Fri 09:00',
        states: {
          expiring: { role: 'low',    badge: 'Early switch (<15%)' },
          least:    { role: 'low',    badge: 'Early switch (<15%)' },
          order:    { role: 'low',    badge: 'Early switch (<15%)' },
        },
      },
    ],
  },
  {
    id: 'codex',
    mark: 'codex',
    name: 'Codex pool',
    rotation: 'Switches mid-turn',
    accounts: [
      {
        id: 'codex-plus',
        order: 1,
        name: 'ChatGPT Plus',
        plan: 'Personal · credits',
        pct: 0,
        reset: 'resets in 47m',
        creditNote: 'Included limits used · credits available',
        states: {
          expiring: { role: 'credit', badge: 'Credits available' },
          least:    { role: 'credit', badge: 'Credits available' },
          order:    { role: 'credit', badge: 'Fallback · credits' },
        },
      },
      {
        id: 'codex-pro',
        order: 2,
        name: 'ChatGPT Pro',
        plan: 'Primary',
        pct: 69,
        reset: 'resets Sat 15:20',
        states: {
          expiring: { role: 'active', badge: 'Uses first' },
          least:    { role: 'next',   badge: 'Next' },
          order:    { role: 'active', badge: 'Uses first' },
        },
      },
      {
        id: 'codex-biz',
        order: 3,
        name: 'ChatGPT Business',
        plan: 'Team',
        pct: 90,
        reset: 'resets Mon 09:00',
        states: {
          expiring: { role: 'next',   badge: 'Next' },
          least:    { role: 'active', badge: 'Uses first' },
          order:    { role: 'next',   badge: 'Next' },
        },
      },
    ],
  },
  {
    id: 'antigravity',
    mark: 'antigravity',
    name: 'Antigravity pool',
    rotation: 'Switches between turns',
    accounts: [
      {
        id: 'ag-work',
        order: 1,
        name: 'Work Pro',
        plan: 'Workspace',
        pct: 62,
        reset: 'resets Wed 00:00',
        states: {
          expiring: { role: 'active', badge: 'Uses first' },
          least:    { role: 'next',   badge: 'Next' },
          order:    { role: 'active', badge: 'Uses first' },
        },
      },
      {
        id: 'ag-personal',
        order: 2,
        name: 'Personal Pro',
        plan: 'Personal',
        pct: 86,
        reset: 'resets Sun 00:00',
        states: {
          expiring: { role: 'next',   badge: 'Next' },
          least:    { role: 'active', badge: 'Uses first' },
          order:    { role: 'next',   badge: 'Next' },
        },
      },
      {
        id: 'ag-backup',
        order: 3,
        name: 'Team Backup',
        plan: 'Backup',
        pct: 9,
        reset: 'resets Thu 00:00',
        states: {
          expiring: { role: 'low',    badge: 'Early switch (<15%)' },
          least:    { role: 'low',    badge: 'Early switch (<15%)' },
          order:    { role: 'low',    badge: 'Early switch (<15%)' },
        },
      },
    ],
  },
];

const POOL_NOTES = [
  'Claude Code subscription pools and Codex ChatGPT pools can switch mid-turn. Pi can switch its Claude subscription and ChatGPT pools between turns.',
  'Quota gauges sit in the composer and the sidebar Usage popover. A red badge only ever means an account needs you to sign in again, never that a limit is low.',
  'A pool is failover, not load balancing: Happier stays on one account until it runs low, so your usage never spreads thinly across every plan.',
];

function poolsHTML() {
  const tabs = POOL_STRATEGIES.map((st, i) => `
    <li role="presentation">
      <button type="button" class="usg-pool__tab" role="tab" id="pools-tab-${st.id}" aria-controls="pools-stage" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-pool-strat="${st.id}">${esc(st.label)}</button>
    </li>`).join('');

  const cards = POOL_PROVIDERS.map((prov) => {
    const rows = prov.accounts.map((acc) => {
      const init = acc.states.expiring;
      return `<li class="usg-acc" data-acc="${acc.id}" data-role="${init.role}">
        <div class="usg-acc__top">
          <div class="usg-acc__id">
            <span class="usg-acc__ord tnum">#${acc.order}</span>
            <b>${esc(acc.name)}</b>
            <small>${esc(acc.plan)}</small>
          </div>
          <span class="usg-acc__badge" data-acc-badge>${esc(init.badge)}</span>
        </div>
        <div class="usg-meter" role="meter" aria-label="${esc(acc.name)} remaining quota" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${acc.pct}">
          <span class="usg-meter__fill" style="--pct:${acc.pct}%"></span>
          <span class="usg-meter__mark" title="15% early-switch threshold" aria-hidden="true"></span>
        </div>
        <div class="usg-acc__meta">
          <span class="usg-acc__pct tnum">${acc.pct}% left</span>
          <span class="usg-acc__reset">${esc(acc.reset)}</span>
        </div>
        ${acc.creditNote ? `<p class="usg-acc__credit">${esc(acc.creditNote)}</p>` : ''}
      </li>`;
    }).join('');
    return `<article class="usg-pool__card ed-glass">
      <header class="usg-pool__chead">
        <div class="usg-pool__brand">${dotMark(prov.mark, 26)}<h3>${esc(prov.name)}</h3></div>
        <span class="usg-pool__rot">${esc(prov.rotation)}</span>
      </header>
      <ol class="usg-pool__accs">${rows}</ol>
    </article>`;
  }).join('');

  return `${swapHTML()}
  <div class="usg-pools ed-sheet" data-pools>
    <h3 class="usg-pools__h">Choose how Happier picks the next account</h3>
    <div class="usg-pools__bar" data-quiet>
      <ol class="usg-pools__tabs" role="tablist" aria-label="Pool rotation strategies">${tabs}</ol>
      <div class="usg-pools__legend">
        <span class="ed-chip ed-chip--live"><i></i>Automatic switching on for new pools</span>
        <span class="usg-pools__tick-key" aria-hidden="true"><i></i>Switches at 15% left</span>
      </div>
    </div>
    <div class="usg-pools__desc" id="pools-stage" role="tabpanel" aria-labelledby="pools-tab-expiring" aria-live="polite">
      <p class="usg-pools__say" data-pool-desc>${POOL_STRATEGIES[0].desc}</p>
      <p class="usg-pools__sum tnum" data-pool-sum>${esc(POOL_STRATEGIES[0].summary)}</p>
    </div>
    <div class="usg-pools__grid">${cards}</div>
    <ul class="usg-pools__notes" data-quiet>
      ${POOL_NOTES.map((n) => `<li>${esc(n)}</li>`).join('')}
    </ul>
  </div>`;
}

function mountPools(sec) {
  paintMarks(sec, theme());
  mountSwap(sec);
  const tabs = [...sec.querySelectorAll('[data-pool-strat]')];
  const panel = sec.querySelector('#pools-stage');
  const descEl = sec.querySelector('[data-pool-desc]');
  const sumEl = sec.querySelector('[data-pool-sum]');
  const accMap = new Map();
  for (const prov of POOL_PROVIDERS) {
    for (const acc of prov.accounts) accMap.set(acc.id, acc);
  }

  const select = (stratId, focus = false) => {
    const strat = POOL_STRATEGIES.find((s) => s.id === stratId) || POOL_STRATEGIES[0];
    tabs.forEach((t) => {
      const on = t.dataset.poolStrat === strat.id;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus({ preventScroll: true });
    });
    if (panel) panel.setAttribute('aria-labelledby', `pools-tab-${strat.id}`);
    if (descEl) descEl.innerHTML = strat.desc;
    if (sumEl) sumEl.textContent = strat.summary;

    sec.querySelectorAll('[data-acc]').forEach((row) => {
      const acc = accMap.get(row.dataset.acc);
      if (!acc) return;
      const st = acc.states[strat.id];
      row.dataset.role = st.role;
      const badge = row.querySelector('[data-acc-badge]');
      if (badge) badge.textContent = st.badge;
    });
  };

  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(t.dataset.poolStrat));
    t.addEventListener('keydown', (e) => {
      const next = {
        ArrowRight: (i + 1) % tabs.length,
        ArrowLeft: (i - 1 + tabs.length) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      }[e.key];
      if (next !== undefined) {
        e.preventDefault();
        select(tabs[next].dataset.poolStrat, true);
      }
    });
  });
}

/* ── Idle compaction & /compact (#compaction) ──
   Grounded in the product: apps/cli/src/agent/runtime/session/createSessionIdleCompactionScheduler.ts (one compaction per
   idle period at 0.9 × the prompt-cache window, only when the conversation is at or over the person's minimum and no work
   is live), apps/server/sources/app/session/messageAttentionImpact.ts (idle compaction rows never mark unread),
   .project/plans/2026-11-01-idle-compaction/PROGRAM.md C6 (no push, no reorder) and
   .project/plans/2026-11-03-session-compact-action/PLAN.md (`/compact [instructions]` queues behind the current turn;
   agents call the same `session.compact` Action). Transcript words are the app's own (message.contextCompaction*,
   pendingMessages.*). The token mix is illustrative. */
const CMP_SCALE = 200; // K tokens across the full meter
const CMP_FLOOR = 150; // minimum conversation size the person picked
const CMP_WINDOW = 60; // minutes of prompt cache
const CMP_FIRE = 54; // 0.9 × window

const CMP_PARTS = [
  { id: 'decisions', label: 'Decisions and plan', before: 18, after: 15, stays: true },
  { id: 'tasks', label: 'Open tasks', before: 8, after: 7, stays: true },
  { id: 'files', label: 'Code map, summarized', before: 34, after: 12, stays: true },
  { id: 'tools', label: 'Tool output', before: 86, after: 4 },
  { id: 'chatter', label: 'Back-and-forth', before: 34, after: 2 },
];
const CMP_BEFORE = CMP_PARTS.reduce((n, p) => n + p.before, 0);
const CMP_AFTER = CMP_PARTS.reduce((n, p) => n + p.after, 0);
const CMP_NOTE = 'keep the auth decisions and open TODOs';

const CMP_MODES = [
  { id: 'idle', label: 'While you’re away', run: 'Leave it idle', cond: `Only long conversations: this one is over your ${CMP_FLOOR}K minimum.` },
  { id: 'manual', label: '/compact', run: 'Send /compact', cond: 'Runs after the current turn. Your agents can ask for it the same way.' },
];

function compactionHTML() {
  const tabs = CMP_MODES.map((m, i) => `<li role="presentation"><button type="button" class="usg-pool__tab" role="tab" id="cmp-tab-${m.id}" aria-controls="cmp-stage" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-cmp-mode="${m.id}">${esc(m.label)}</button></li>`).join('');
  const segs = CMP_PARTS.map((p) => `<span class="usg-cmp__seg" data-part="${p.id}" style="--w:${(p.before / CMP_SCALE) * 100}%"></span>`).join('');
  const key = (stays) => CMP_PARTS.filter((p) => !!p.stays === stays).map((p) => `<span data-part="${p.id}"><i aria-hidden="true"></i>${esc(p.label)}</span>`).join('');
  const firePct = (CMP_FIRE / CMP_WINDOW) * 100;

  const story = `<ol class="ed-steps usg-cmp__story" data-cmp-panel="idle" aria-label="While you’re away">
      <li data-cmp-step>
        <b>You step away</b>
        <div class="usg-cmp__clock">
          <div class="usg-cmp__track" aria-hidden="true"><span class="usg-cmp__elapsed" data-cmp-elapsed></span><span class="usg-cmp__fire" style="--x:${firePct}%"></span></div>
          <p class="usg-cmp__ends tnum"><span data-cmp-idle>Idle 0 min</span><span>Cache expires at ${CMP_WINDOW} min</span></p>
        </div>
      </li>
      <li data-cmp-step>
        <b>Happier compacts once, quietly</b>
        <p>At ${CMP_FIRE} minutes, just before the prompt cache would expire.</p>
        <div class="usg-cmp__ev" data-cmp-idleev></div>
      </li>
      <li data-cmp-step>
        <b>You come back</b>
        <p>Your next message starts from the smaller conversation. No unread badge, no push.</p>
      </li>
    </ol>`;

  const session = `<figure class="aui usg-cmp__win" data-cmp-panel="manual" hidden aria-label="A session with /compact typed into its composer">
      ${auiHead({ mark: 'm:claude', title: 'Add rate limiting to auth', sub: 'api · MacBook Pro' })}
      <div class="aui-feed"><div class="aui-feed__in">
        ${auiYou('Add rate limiting to the login and token routes.')}
        ${auiSay('I’ll add a limiter in front of both routes and cover it with tests.')}
        ${auiTools([
          { g: 'pencil', name: 'Edit', detail: 'auth/rateLimit.ts', attrs: 'data-cmp-tool data-state="done"' },
          { g: 'terminal', name: 'Bash', detail: 'pnpm test auth', attrs: 'data-cmp-tool data-state="run"' },
        ])}
        <div class="usg-cmp__after" data-cmp-after hidden>
          ${auiSay('Rate limiting is in: 10 requests a minute per IP on login and token. Tests pass.')}
          ${auiYou(`<code>/compact</code> ${esc(CMP_NOTE)}`)}
          <div class="usg-cmp__ev" data-cmp-manualev></div>
        </div>
      </div></div>
      <div class="usg-cmp__queued" data-cmp-queued hidden>${auiYou(`<code>/compact</code> ${esc(CMP_NOTE)}`, 'Queued · Waiting for the current turn')}</div>
      ${auiComposer({ value: `/compact ${esc(CMP_NOTE)}`, chips: [{ g: 'm:claude', label: 'Opus 5.5' }], attrs: 'data-cmp-comp' })}
    </figure>`;

  return `<div class="usg-cmp ed-sheet" data-cmp data-mode="idle" data-phase="ready">
    <div class="usg-pools__bar" data-quiet>
      <ol class="usg-pools__tabs" role="tablist" aria-label="How compaction starts">${tabs}</ol>
      <div class="usg-cmp__ctl">
        <button type="button" class="usg-cmp__run" data-cmp-run>${esc(CMP_MODES[0].run)}</button>
        <button type="button" class="usg-cmp__reset" data-cmp-reset hidden>Start over</button>
      </div>
    </div>

    <div class="usg-cmp__stage" id="cmp-stage" role="tabpanel" aria-labelledby="cmp-tab-idle">
      <div class="usg-cmp__cause">${story}${session}</div>

      <section class="usg-cmp__conv" aria-label="Conversation size">
        <p class="usg-cmp__convtop"><span>Conversation</span><span class="usg-cmp__size tnum"><span class="usg-cmp__was" data-cmp-was hidden>${CMP_BEFORE}K →</span><b data-cmp-total>${CMP_BEFORE}K</b> tokens</span></p>
        <div class="usg-cmp__segs" role="meter" aria-label="Conversation size in tokens" aria-valuemin="0" aria-valuemax="${CMP_SCALE * 1000}" aria-valuenow="${CMP_BEFORE * 1000}" data-cmp-meter>${segs}</div>
        <dl class="usg-cmp__key">
          <div><dt>Stays</dt><dd>${key(true)}</dd></div>
          <div><dt>Folds away</dt><dd>${key(false)}</dd></div>
        </dl>
        <p class="usg-cmp__cond" data-cmp-cond>${auiIcon('check', 14)}<span>${esc(CMP_MODES[0].cond)}</span></p>
      </section>
    </div>
    <p class="usg-cmp__sr" data-cmp-status aria-live="polite"></p>
  </div>`;
}

function mountCompaction(sec) {
  const root = sec.querySelector('[data-cmp]');
  if (!root) return;
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (s) => root.querySelector(s);
  const tabs = [...root.querySelectorAll('[data-cmp-mode]')];
  const panel = $('#cmp-stage');
  const runBtn = $('[data-cmp-run]');
  const resetBtn = $('[data-cmp-reset]');
  const total = $('[data-cmp-total]');
  const was = $('[data-cmp-was]');
  const meter = $('[data-cmp-meter]');
  const cond = $('[data-cmp-cond] span');
  const status = $('[data-cmp-status]');
  const steps = [...root.querySelectorAll('[data-cmp-step]')];
  const idleEl = $('[data-cmp-idle]');
  const elapsed = $('[data-cmp-elapsed]');
  const idleEv = $('[data-cmp-idleev]');
  const manualEv = $('[data-cmp-manualev]');
  const toolRows = [...root.querySelectorAll('[data-cmp-tool]')];
  const after = $('[data-cmp-after]');
  const queued = $('[data-cmp-queued]');
  const compIn = $('[data-cmp-comp] .aui-comp__in');
  const compSend = $('[data-cmp-comp] .aui-comp__send');
  const compFull = compIn.innerHTML;
  let mode = CMP_MODES[0];
  let run = 0;

  const animate = (ms, step, id) => new Promise((resolve) => {
    if (still || ms <= 0) { if (id === run) step(1); resolve(); return; }
    const t0 = performance.now();
    const tick = (now) => {
      if (id !== run) { resolve(); return; }
      const k = Math.min(1, (now - t0) / ms);
      step(k);
      if (k < 1) requestAnimationFrame(tick); else resolve();
    };
    requestAnimationFrame(tick);
  });
  const pause = (ms) => new Promise((r) => setTimeout(r, still ? 0 : ms));
  const ease = (k) => 1 - Math.pow(1 - k, 3);

  const paintParts = (k) => {
    let sum = 0;
    for (const p of CMP_PARTS) {
      const v = p.before + (p.after - p.before) * k;
      sum += v;
      root.querySelector(`.usg-cmp__seg[data-part="${p.id}"]`).style.setProperty('--w', `${(v / CMP_SCALE) * 100}%`);
    }
    const n = Math.round(sum);
    total.textContent = `${n}K`;
    meter.setAttribute('aria-valuenow', String(n * 1000));
  };
  const setIdle = (min) => {
    idleEl.textContent = `Idle ${Math.round(min)} min`;
    elapsed.style.setProperty('--x', `${(min / CMP_WINDOW) * 100}%`);
  };
  const setSteps = (...states) => steps.forEach((s, i) => { if (states[i]) s.dataset.state = states[i]; else delete s.dataset.state; });
  const ev = (slot, g, text, detail) => { slot.innerHTML = auiEvent({ g, text, detail }); };

  const reset = () => {
    run++;
    root.dataset.phase = 'ready';
    paintParts(0);
    was.hidden = true;
    setIdle(0);
    setSteps();
    idleEv.innerHTML = '';
    manualEv.innerHTML = '';
    after.hidden = true;
    queued.hidden = true;
    toolRows[1].dataset.state = 'run';
    compIn.innerHTML = compFull;
    compSend.toggleAttribute('data-hot', true);
    cond.textContent = mode.cond;
    status.textContent = '';
    runBtn.hidden = false;
    runBtn.disabled = false;
    runBtn.textContent = mode.run;
    resetBtn.hidden = true;
  };

  const select = (id, focus = false) => {
    mode = CMP_MODES.find((m) => m.id === id) || CMP_MODES[0];
    root.dataset.mode = mode.id;
    tabs.forEach((t) => {
      const on = t.dataset.cmpMode === mode.id;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus({ preventScroll: true });
    });
    panel.setAttribute('aria-labelledby', `cmp-tab-${mode.id}`);
    root.querySelectorAll('[data-cmp-panel]').forEach((p) => { p.hidden = p.dataset.cmpPanel !== mode.id; });
    reset();
  };

  const shrink = async (id) => {
    root.dataset.phase = 'compacting';
    await animate(1200, (k) => paintParts(ease(k)), id);
    if (id !== run) return false;
    root.dataset.phase = 'done';
    was.hidden = false;
    return true;
  };
  const finish = () => {
    runBtn.hidden = true;
    resetBtn.hidden = false;
  };

  runBtn.addEventListener('click', async () => {
    const id = ++run;
    runBtn.disabled = true;
    root.dataset.phase = 'running';
    if (mode.id === 'idle') {
      setSteps('run', 'idle', 'idle');
      status.textContent = 'You stepped away. The idle clock is running.';
      await animate(2400, (k) => setIdle(CMP_FIRE * k), id);
      if (id !== run) return;
      setSteps('done', 'run', 'idle');
      ev(idleEv, 'hourglass', 'Compacting while idle…');
      status.textContent = 'Compacting while idle.';
      if (!(await shrink(id))) return;
      ev(idleEv, 'circleCheck', 'Compacted while idle', 'Before the prompt cache expired');
      await pause(500);
      if (id !== run) return;
      setSteps('done', 'done', 'done');
      status.textContent = `Compacted while idle, ${CMP_BEFORE}K to ${CMP_AFTER}K tokens. Your next message starts from the smaller conversation.`;
    } else {
      compIn.innerHTML = 'Message this session…';
      compSend.removeAttribute('data-hot');
      queued.hidden = false;
      status.textContent = 'Queued. It waits for the current turn.';
      await pause(1600);
      if (id !== run) return;
      toolRows[1].dataset.state = 'done';
      queued.hidden = true;
      after.hidden = false;
      ev(manualEv, 'hourglass', 'Compacting context...');
      status.textContent = 'The turn finished. Compacting context.';
      if (!(await shrink(id))) return;
      ev(manualEv, 'circleCheck', 'Context compacted');
      status.textContent = `Context compacted, ${CMP_BEFORE}K to ${CMP_AFTER}K tokens, keeping what you asked for.`;
    }
    finish();
    resetBtn.focus({ preventScroll: true });
  });

  resetBtn.addEventListener('click', () => { reset(); runBtn.focus({ preventScroll: true }); });

  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(t.dataset.cmpMode));
    t.addEventListener('keydown', (e) => {
      const n = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i - 1 + tabs.length) % tabs.length, Home: 0, End: tabs.length - 1 }[e.key];
      if (n !== undefined) { e.preventDefault(); select(tabs[n].dataset.cmpMode, true); }
    });
  });
  reset();
}

/* ── Usage where you work (#where-you-see-it): the composer ring's popover (real capture),
   Usage scoped to one session (UsageWidgetPage with a sessionId), and a Team's shared-credential usage. ── */
const WY_CATS = [
  ['Input', 9, 'in'],
  ['Output', 7, 'out'],
  ['Cache read', 71, 'cr'],
  ['Cache write', 9, 'cw'],
  ['Reasoning', 4, 'rs'],
];
const WY_TEAM = [
  ['Maya Park', '1.9M', '$21.40', 74],
  ['Sam Ortiz', '1.2M', '$13.10', 46],
  ['Priya Nair', '0.6M', '$6.80', 24],
];
// The real composer-ring popover (session-usage-popover capture): the Work pool's five windows and the switch rule.
function popoverShot() {
  const s = shot({
    real: 'session-usage-popover',
    crop: [1115, 635, 746, 640],
    alt: 'Usage, This session: Claude signs in through Work pool. Work, Max: 5-hour 42% left, Weekly 64%, Weekly Opus 88%, Weekly Sonnet 91%, Extra usage 76%. When Work runs out, the next turn moves to the account with the most left. All accounts, 3 more.',
  });
  return `<div class="usg-wy__shot ed-fit" style="--ar:${s.ar.toFixed(4)};--nat-w:${s.natW}">${s.html}</div>`;
}

function whereHTML() {
  const cats = WY_CATS.map(([l, p, k]) => `<i class="is-${k}" style="flex:${p}"></i>`).join('');
  const legend = WY_CATS.map(([l, p, k]) => `<span><i class="is-${k}"></i>${esc(l)} <b class="tnum">${p}%</b></span>`).join('');
  const team = WY_TEAM.map(([n, tok, cost, w]) => `<li><span class="usg-wy__who">${esc(n)}</span><span class="usg-wy__tbar" aria-hidden="true"><i style="width:${w}%"></i></span><span class="tnum">${tok}</span><span class="tnum usg-wy__c">${cost}</span></li>`).join('');
  return `<div class="usg-wy">
  <figure class="usg-wy__pane">
    <figcaption class="usg-wy__cap"><b>In the composer</b>Tap the ring for the account this session uses.</figcaption>
    ${popoverShot()}
  </figure>
  <figure class="usg-wy__pane">
    <figcaption class="usg-wy__cap"><b>For one session</b>Open Usage on any session.</figcaption>
    <div class="usg-wy__card">
      <p class="usg-wy__h">Usage <span>Refactor the billing module</span></p>
      <div class="usg-wy__kpis"><span><small>Tokens</small><b class="tnum">4.2M</b></span><span><small>API-equivalent</small><b class="tnum">$6.80</b></span><span><small>Cache hit</small><b class="tnum">88%</b></span></div>
      <p class="usg-wy__sub">Where the tokens went</p>
      <p class="usg-wy__cats" aria-hidden="true">${cats}</p>
      <p class="usg-wy__legend">${legend}</p>
      <p class="usg-wy__sub">By model</p>
      <ul class="usg-wy__models"><li><span>Opus 5.5</span><span class="tnum">3.1M</span><span class="tnum">$5.60</span></li><li><span>Sonnet 5.5</span><span class="tnum">1.1M</span><span class="tnum">$1.20</span></li></ul>
    </div>
  </figure>
  <figure class="usg-wy__pane">
    <figcaption class="usg-wy__cap"><b>For your Team</b>Shared credentials only. Private accounts stay private.</figcaption>
    <div class="usg-wy__card">
      <p class="usg-wy__h">Usage <span>Acme · Anthropic team key</span></p>
      <div class="usg-wy__limit"><span><b>Daily limit</b><small>5M tokens · resets at midnight UTC</small></span><span class="usg-wy__bar" aria-hidden="true"><i style="width:74%"></i></span><span class="tnum usg-wy__pct">74% used</span></div>
      <p class="usg-wy__sub">By person · 24h</p>
      <ul class="usg-wy__team">${team}</ul>
      <p class="usg-wy__foot"><span>Also by model, session and API key</span><span class="usg-wy__btn">Export CSV</span></p>
    </div>
  </figure>
</div>`;
}

/* ── Main Page Data Export ───────────────────────────────────────────────────────────────────────────────────────────── */
export default {
  docs: 'https://docs.happier.dev/usage',

  hero: {
    layout: 'center',
    title: 'See where your agent usage goes.',
    lede: 'See what your agents used, what the work cost, and how much capacity is left. Follow usage to a Project, session or pull request when Git links the work.',
    desk: {
      ...D2_VIEWS_OV,
      crop: [380, 110, 2220, 990],
      alt: 'Usage Overview with daily agent token bars, live subscription capacity left, Coach highlights, and efficiency summary.',
    },
    cap: 'Usage Overview: tokens by agent per day, and the capacity left across every account in your pools.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    /* 1. Ecosystem Strip */
    {
      type: 'ecosystem',
      id: 'ecosystem',
      aria: 'Tracks sessions, live quotas, and app LLM calls',
      groups: [
        {
          label: 'Live subscription quotas',
          items: [
            { mark: 'codex', label: 'ChatGPT' },
            { mark: 'claude', label: 'Claude' },
            { mark: 'antigravity', label: 'Antigravity' },
            { mark: 'grok', label: 'Grok' },
            { mark: 'kimi', label: 'Kimi Code', note: 'and Moonshot' },
            { mark: 'cursor', label: 'Cursor' },
            { mark: 'muse', label: 'Muse' },
          ],
        },
        {
          label: 'Sessions started outside Happier',
          items: [
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'pi', label: 'Pi' },
            { mark: 'opencode', label: 'OpenCode' },
          ],
        },
        {
          label: 'Your apps and pull requests',
          items: [
            { mark: 'opentelemetry', label: 'OpenTelemetry', note: 'app LLM calls' },
            { mark: 'github', label: 'GitHub', note: 'PR attribution' },
          ],
        },
      ],
    },

    /* 2. At-a-Glance Jump Index */
    {
      type: 'gets',
      id: 'gets',
      eyebrow: 'THREE QUESTIONS, KEPT STRICTLY APART',
      title: 'Honest cost, quota, and usage numbers, never mashed into one chart',
      items: [
        {
          icon: 'gauge',
          href: '#more-views',
          title: '10 presets &amp; 31 composable widgets',
          text: 'Switch between Overview, Costs, Work, Usage, Plans, Coach, How you work, Sources, Agents, and Recap, or build custom views.',
        },
        {
          icon: 'pulse',
          href: '#pools',
          title: 'Switch to a fresh account before the limit',
          text: 'See every 5-hour and weekly limit live. A running Claude Code or Codex session moves to another account in your pool with quota left before it hits one.',
        },
        {
          icon: 'cube',
          href: '#prices',
          title: 'Auto-updated prices &amp; overrides',
          text: '~2,769-model LiteLLM catalog with offline fallback, per-model overrides, <code>Price as…</code> mapping, and historical re-pricing.',
        },
        {
          icon: 'branch',
          href: '#work-autopsy',
          title: 'Evidence-linked PR &amp; session autopsy',
          text: 'Trace tokens through exact <code>turn → checkpoint → commit → PR</code> evidence without faking authorship from branch names.',
        },
        {
          icon: 'server',
          href: '#more-views',
          title: 'App LLM costs, separate from agents',
          text: 'Inspect OTLP GenAI API calls made by your own deployed apps in the same surface, kept strictly separate from Agent totals.',
        },
        {
          icon: 'team',
          href: '#more-views',
          title: '14-detector Coach &amp; Team limits',
          text: 'Fix cache-busting and model misfit with atomic Undo, and enforce daily/weekly/monthly caps on shared Team credentials.',
        },
      ],
    },

    /* 3. Interactive Bespoke Block (#pools) */
    {
      type: 'custom',
      id: 'pools',
      eyebrow: 'AUTOMATIC ACCOUNT HAND-OFF',
      title: 'Switch to a fresh account before the limit, without stopping the turn.',
      lede: 'New Claude Code and Codex pools switch accounts automatically by default, at 15% left, to the next account with quota. The request in flight finishes, then the turn continues on that account without a restart. If an account hits a limit, the pool can switch to another eligible account. When every account is out, a session set to wait can continue after a known reset.',
      html: poolsHTML(),
      mount: mountPools,
    },

    /* 3b. Usage where you work (#where-you-see-it) */
    {
      type: 'custom',
      id: 'where-you-see-it',
      eyebrow: 'WHERE YOU WORK',
      title: 'See what is left, and what it cost, without leaving your work.',
      lede: 'Tap the ring in the composer to see the limits of the account this session uses and what happens when it runs low. Open Usage on a session for its tokens, cache hits and cost, and see remaining quota when a brokered Team share makes it visible. Team managers see shared-credential usage by person, model and session, with daily, weekly or monthly limits.',
      html: whereHTML(),
      mount(sec) {
        paintMarks(sec, theme());
      },
    },

    /* 4. Alternating Spotlights (#three-truths) */
    {
      type: 'spotlights',
      id: 'three-truths',
      eyebrow: 'HONEST NUMBERS',
      title: 'Every dollar, every PR, and every outside terminal accounted for',
      items: [
        {
          id: 'prices',
          flip: false,
          eyebrow: 'MODEL PRICE CATALOG & PLAN FIT',
          title: 'Prices you can verify, override, and re-price retroactively',
          text: 'Happier pulls the LiteLLM catalog (~2,769 text-token models) with visible prices as of provenance and an offline bundled snapshot for air-gapped Homes. Vendor-reported costs, API-equivalent estimates, your entered monthly subscription price, and dated list prices are never blended, and unpriced tokens stay explicitly unpriced instead of turning into $0.',
          points: [
            'Set custom input, output, cache-read, and cache-write rates or map custom endpoints via <code>Price as…</code>',
            'Editing a rate re-prices historical API-equivalent charts at query time without altering vendor invoices',
            'Enter Your monthly price (stored encrypted) to see an honest Plan-fit multiple against API-equivalent value',
          ],
          pic: {
            ...D2_VIEWS_OV,
            crop: [1480, 1640, 1110, 600],
            alt: 'Efficiency for the last 30 days: 91% cache hit, $2.16 per million tokens, $65 per merged PR, $386 spent on work that was not kept, and tokens split into input, output, cache and reasoning.',
          },
        },
        {
          id: 'work-autopsy',
          flip: true,
          eyebrow: 'WORK ATTRIBUTION & SESSION AUTOPSY',
          title: 'See what a PR actually cost, backed by exact Git evidence',
          text: 'Instead of guessing spend from matching branch names, Happier traces tokens and cost through exact Session/turn → checkpoint → commit → PR evidence. Many-to-many allocation conserves totals, unlinked exploration stays visible, and any row opens a full Session autopsy showing where tokens went.',
          points: [
            'Exact token-category breakdown: input, output, cache read, cache write, and reasoning',
            'Pre-range baseline reconciliation prevents double-counting when switching periods',
            'Strict separation of accounting, live quotas, and current context window fullness',
          ],
          pic: {
            ...D2_WORK_A,
            crop: [420, 2250, 1080, 800],
            alt: 'Cost per PR this month: each merged or open pull request with its sessions, how long it took to merge and what it cost.',
          },
        },
        {
          id: 'outside-sources',
          flip: false,
          eyebrow: 'CONSENTED OUTSIDE-HAPPIER CAPTURE',
          title: 'Include terminal and IDE agent runs, only after you say yes',
          text: 'Still run Claude Code, Codex, Pi, OpenCode, or Qwen Code in a raw terminal or IDE? Happier discovers sources lazily using metadata only and waits for your explicit per-machine consent with a plain privacy disclosure before reading a single log file. Captured accounting survives vendor log rotation, and Stop keeps history while Delete removes only that source.',
          points: [
            'Point Happier at custom Claude Code or Codex config folders when you move them off the default path',
            'See the Session count and date range for the latest import in Sources',
            'Continue an eligible outside terminal session in Happier without opting into machine-wide capture',
            'Explicit unknown coverage for Antigravity external logs, never fabricated zeros',
          ],
          pic: {
            ...D2_SRC_A,
            crop: [400, 450, 1270, 420],
            alt: 'Found on your machines: Claude Code in a terminal and Codex in VS Code, each with its sessions and tokens, waiting for Add or Not now.',
          },
        },
      ],
    },

    /* 4b. Interactive Bespoke Block (#compaction) */
    {
      type: 'custom',
      id: 'compaction',
      eyebrow: 'COMPACT WHILE IDLE & /COMPACT',
      title: 'Come back to a long session that’s still fast and cheap',
      lede: 'Step away from a big conversation and Happier compacts it just before the prompt cache expires, so your next message doesn’t re-read everything at full price. Or type <code>/compact</code> whenever you like and say what to keep.',
      html: compactionHTML(),
      mount: mountCompaction,
    },

    /* 5. Tabbed Feature Showcase (#more-views) */
    {
      type: 'tabs',
      id: 'more-views',
      eyebrow: 'COACH, APPS, RECAPS & TEAMS',
      title: 'Turn raw usage data into lower bills and clear team receipts',
      railLabel: 'Coach, Reset planner, Recaps, App LLM costs, and Team limits',
      items: [
        {
          id: 'coach',
          label: '14-detector Coach with Undo',
          icon: 'review',
          title: 'Concrete, reversible savings without sending prompts to an LLM',
          text: 'Fourteen deterministic checks spot duplicated instructions, model misfit, idle re-caching, approval friction, MCP overhead, repeated file reads, compaction storms, and subagent fanout. Every card shows Why evidence, applies real fixes through canonical Actions, and supports atomic Undo that never clobbers later edits.',
          pic: {
            ...D2_COACH_A,
            crop: [240, 560, 1480, 640],
            alt: '14-detector Coach highlighting deterministic weekly savings with evidence charts and reversible Action buttons.',
          },
        },
        {
          id: 'reset-planner',
          label: 'Reset planner & banked credits',
          icon: 'clock',
          title: 'Queue work for the next reset instead of watching the clock',
          text: 'Export upcoming reset and renewal windows to your calendar (.ics), hold a pending Session start until the next fresh window (even if your laptop sleeps), and manage banked reset credits on eligible Claude OAuth accounts or opt-in Codex pools.',
          pic: {
            ...P2_RESET,
            alt: 'Reset planner timeline showing queued work, upcoming 5-hour and weekly resets, and per-account defaults.',
          },
        },
        {
          id: 'recaps',
          label: 'How you work & 7-style recaps',
          icon: 'palette',
          title: 'Visual rhythm charts and private shareable recap cards',
          text: 'Explore Sky of days, Steering tide, A day in agents, Run length, Orbit, Constellation, and Agent river, all backed by the same exact-value query model. The Recap view reads a month or a year as one report: a sentence of what you measured, your best day and fastest merge, the period’s figures and the period by agent. Compose private recaps across 7 styles (Daybreak, Sigil, Editorial, Glass, Holo, Skyline, Terminal) with dollars and project names off by default.',
          pic: {
            ...S2_CARD_C,
            alt: 'Private recap card composer with seven visual styles, format selector, and per-field privacy switches.',
          },
        },
        {
          id: 'your-apps',
          label: 'App LLM costs',
          icon: 'server',
          title: 'Track LLM calls made by your own deployed apps in one switch',
          text: 'Switch the Sources chooser from Agents to Your apps to inspect OpenTelemetry (OTLP) GenAI spans from your deployed services, grouped by Environment, service, HTTP route, model, and operation, priced with your catalog and overrides, and never blended into coding-agent totals. <a class="usg-inline-link" href="/features/monitoring">See App Monitoring →</a>',
          pic: {
            real: 'usage-your-apps',
            crop: [464, 344, 2040, 660],
            alt: 'Usage with Sources set to Your apps for billing-api, last 30 days at API prices: Production $166.00 (88%), Staging $21.00 (11%) and Preview #212 $2.00 (1%), API-equivalent, not your bill.',
          },
        },
        {
          id: 'team-usage',
          label: 'Team shared-credential usage & limits',
          icon: 'team',
          title: 'Chargeback and spend limits for shared Team credentials',
          text: 'Managers see rollups for admitted brokered traffic and supported external-key request metrics across 8 dimensions (person, external API key, model, session, source account, worker, broker, delivery mode) with formula-safe CSV export and daily, weekly, or monthly limits. Already-running requests can finish; separately supplied accounts and private sessions stay private. <a class="usg-inline-link" href="/features/teams">Explore Teams →</a>',
          pic: {
            ...TEAM_CRED,
            alt: 'Shared Team credential usage rollup showing requests, tokens, reported cost, and daily usage bars.',
          },
        },
      ],
    },

    /* 6. More Capabilities Grid (#everything-else) */
    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'DETAILS THAT MATTER DAILY',
      title: 'Designed for fast checks on desktop, phone, and CLI',
      items: [
        {
          icon: 'bookmark',
          title: 'Custom views &amp; per-field Pin',
          text: 'Create named views, pin one widget to “This month” while the page follows “Last 7 days”, or add any widget to Home or Project.',
        },
        {
          icon: 'sessions',
          title: 'Session Usage drill-down',
          text: 'Open Usage on any session to inspect its exact token flow, cache hit rate, and cost breakdown.',
        },
        {
          icon: 'pulse',
          title: 'Progressive batched queries',
          text: 'Deduplicates requests and keeps prior values on refresh errors with Retry, never flashing fake <code>$0</code> totals.',
        },
        {
          icon: 'target',
          title: 'Advisory personal pace targets',
          text: 'Get nudged when your weekly burn runs ahead of even pace without hard-blocking your own sessions.',
        },
        {
          icon: 'clock',
          title: '90-day quota history &amp; UTC rollups',
          text: 'Retained quota snapshots roll up into daily UTC summaries (encrypted on E2EE accounts), or stay in full forever on self-hosted Homes.',
        },
        {
          icon: 'check',
          title: 'Zero fabricated carbon numbers',
          text: 'Happier refuses to invent CO₂ or energy numbers from raw token counts when serving hardware and grid facts are missing.',
        },
        {
          icon: 'file',
          title: 'JSON, CSV &amp; text export',
          text: 'Export personal analytics or formula-safe Team credential CSV receipts straight from the UI or CLI.',
        },
        {
          icon: 'terminal',
          href: '/features/cli-sdk',
          title: 'Query usage from scripts',
          text: 'Pull spend and quota numbers into your own tooling with the Happier CLI and SDK.',
        },
        {
          icon: 'workflow',
          href: '/features/actions',
          title: 'Usage Actions for agents',
          text: 'Agents, MCP, and the CLI can read the same usage and limit data you see in the app through Actions.',
        },
        {
          icon: 'cube',
          href: '/features/plugins',
          title: 'Plugin-extensible Coach &amp; charts',
          text: 'External agents can report usage and plugins can subscribe to live usage updates.',
        },
      ],
    },

    /* 7. Technical Proof Ledger (#under-hood) */
    {
      type: 'ledger',
      id: 'under-hood',
      eyebrow: 'UNDER THE HOOD',
      title: 'Privacy boundaries, decimal precision, retention, and Actions',
      rows: [
        {
          title: 'Honest E2EE privacy boundary',
          claim: 'Numbers queryable, prompts never sent',
          body: 'Token counts, models, agents, timestamps, and costs are server-queryable so phone and multi-machine dashboards work while laptops sleep. Prompts, replies, tool arguments, and file paths are never sent.',
          specs: [
            ['Server-queryable', 'numbers, models, timestamps, costs'],
            ['Never sent', 'prompts, replies, paths'],
            ['E2EE-sealed on encrypted accounts', 'credentials, quota snapshots &amp; 90-day history, project labels, entered subscription prices'],
          ],
          pic: {
            ...D2_SRC_A,
            alt: 'Consented outside-Happier sources and privacy disclosure before any local log is read.',
          },
          cap: 'Explicit E2EE boundary: server-queryable numbers only, zero prompt or file-path upload.',
        },
        {
          title: 'Five cost facts & minor-unit math',
          claim: 'Five separate facts, no penny drift',
          body: 'Decimal minor-unit arithmetic avoids floating-point penny drift. Vendor-reported cost, API-equivalent estimate, You entered, dated list price, and You paid are stored and displayed as separate facts.',
          specs: [
            ['Unknowns', 'Unknown values stay unknown, never <code>$0</code>'],
            ['Catalog', 'LiteLLM ~2,769-model catalog + bundled offline snapshot'],
            ['Separation', '<code>Agents / Your apps</code> strictly exclusive (never summed)'],
          ],
          pic: {
            ...D2_VIEWS_OV,
            alt: 'Usage Overview separating API-equivalent estimates from subscription capacity and vendor costs.',
          },
          cap: 'Decimal minor-unit accounting, unknowns kept unknown, and strict Agents / Your apps separation.',
        },
        {
          title: 'Retention & self-hosted controls',
          claim: '90-day detail, then encrypted daily rollups',
          body: 'Quota detail is kept for 90 days by default, then rolls up into daily UTC summaries that stay end-to-end encrypted on E2EE accounts. Self-hosted Homes can keep the full history forever and turn off outbound LiteLLM catalog fetches. If a Home sets an age limit for Usage events, personal analytics flags periods that overlap deleted history.',
          specs: [
            ['Default', '90 days of detail, then daily UTC rollups'],
            ['Self-hosted', 'Keep full quota history forever'],
            ['Air-gapped Homes', 'Offline price catalog snapshot'],
          ],
          code: {
            title: 'Retention & offline pricing',
            html: `<span class="c-sun">Quota detail</span>      90 days, then daily UTC rollups
<span class="c-sun">Encryption</span>        Rollups stay end-to-end encrypted on E2EE accounts
<span class="c-sun">Self-hosted</span>       Keep full quota history forever
<span class="c-sun">Price catalog</span>     Bundled offline LiteLLM snapshot (~2,769 models)
<span class="c-sun">Outbound fetch</span>    Can be turned off for air-gapped Homes`,
          },
          cap: '90-day detail with encrypted daily rollups by default, or full history forever on self-hosted Homes.',
        },
        {
          title: 'Actions, CLI & MCP parity',
          claim: 'One Action surface for app, CLI, and MCP',
          body: 'Every personal and team usage query, price override, source consent, and CSV export is a typed Action, so the app, the CLI, and MCP clients all run the same operation.',
          specs: [
            ['Analytics', 'Query any view, period or breakdown'],
            ['Pricing', 'Read prices and refresh the catalog'],
            ['Sources', 'Find outside sources, give or withdraw consent'],
            ['Quotas &amp; Teams', 'Read live limits, export Team usage'],
          ],
          code: {
            title: 'Typed Actions (CLI / MCP)',
            copy: 'happier usage query --period 30d --format json',
            html: `<span class="c-sun">$</span> happier usage query --period 30d --format json
<span class="c-sun">$</span> happier usage prices refresh
<span class="c-sun">$</span> happier usage sources discover
<span class="c-sun">$</span> happier teams credentials usage export --format csv`,
          },
          cap: 'Every usage query, price override, source consent, and team CSV export shares one Action surface.',
        },
      ],
    },

    /* 8. FAQ (#faq) */
    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'QUESTIONS',
      title: 'Questions about usage, pricing, quotas, and teams',
      items: [
        [
          'Are my usage numbers end-to-end encrypted?',
          'On an E2EE account, your connected-account credentials, quota snapshots, 90-day quota history, readable project labels, and entered subscription prices are end-to-end encrypted. Numeric usage accounting (token counts, models, agents, timestamps, and costs) is stored server-queryable so phone and multi-machine views work while your machines sleep; prompts, replies, and file paths are never sent.',
        ],
        [
          'Does Happier scan my terminal or VS Code agent logs automatically?',
          'No. Discovery checks metadata only and shows inline found-source cards. Happier reads outside-Happier logs for Claude Code, Codex, Pi, OpenCode, or Qwen Code only after your explicit per-machine consent, and you can stop or delete that source\'s history anytime.',
        ],
        [
          'How does Happier price custom or newly listed models and internal endpoints?',
          'The server tracks the LiteLLM model price catalog (~2,769 models) with an offline bundled fallback and visible prices-as-of provenance. You can set custom input/output/cache rates or map any model via <code>Price as…</code> to re-price historical API-equivalent charts immediately without altering vendor-reported invoices.',
        ],
        [
          'Can I track LLM calls made by my own apps, not just coding agents?',
          'Yes. Switch the Sources chooser to Your apps to view OpenTelemetry (OTLP) GenAI spans from your deployed environments, services, and HTTP routes, priced with your catalog and overrides, and kept strictly separate from coding-agent totals.',
        ],
        [
          'Will my session stop when an account hits its usage limit?',
          'New pools can switch accounts at 15% quota remaining. Claude Code subscription pools and Codex ChatGPT pools can switch during the same turn, and background Runs can also recover after a usage limit. Pi can switch its Claude subscription and ChatGPT pools between turns. A switch requires another eligible account. Expiring first, the default, uses the account whose allowance resets or expires sooner, and provider credits are used only after included quota runs out.',
        ],
        [
          'Can I see how my agents, projects and outcomes connect?',
          'Yes. On desktop, open the Agent–Project–outcome flow chart in Usage to trace work and cost across agents, projects, sessions, branches and PRs, and jump straight to any item.',
        ],
        [
          'Can a Team admin see my personal Claude or Codex usage?',
          'Only if you choose to share it. You pick what a Team’s owners and admins see: nothing, which is the default, your totals, your projects, or your projects and session titles. A preview shows exactly what they would see, and you can take it back at any time. Your use of shared Team credentials is separate: managers see it across 8 dimensions, and you see your own part.',
        ],
        [
          'How do Team spending limits work?',
          'Managers can set daily, weekly, or monthly limits by request count, tokens, or cost across a credential, Group, or member. Limits enforce on admitted brokered traffic and supported external-key request counts (already-running requests can finish); separately supplied accounts and direct delivery bypass broker enforcement.',
        ],
        [
          'What about Claude and Codex reset credits?',
          'Eligible Claude subscription OAuth accounts support manual reset-credit checks and redemption (using an undocumented provider endpoint, irreversible once spent), and Codex pools offer opt-in automatic reset recovery (off by default) only when no ready pool account remains.',
        ],
      ],
    },
  ],

  /* 9. Close CTA */
  close: {
    title: 'Keep every turn running, and see where every token went.',
    text: 'Automatic account hand-off before limits hit, live subscription quotas, and honest token and cost accounting across every agent and app.',
    gaTitle: 'Keep every turn running, and see where every token went.',
    gaText: 'Automatic account hand-off before limits hit, live subscription quotas, and honest token and cost accounting across every agent and app.',
  },
};
