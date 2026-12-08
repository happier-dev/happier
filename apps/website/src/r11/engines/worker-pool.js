// Sync and compute pool: your laptop edits locally, synced copies live on worker machines, heavy commands (tests,
// typechecks, builds, searches) fan out to the pool and each result comes straight back. Moved from the Remote workspaces
// page so other pages reuse the same living diagram. Usage in a custom section:
//   html: workerPoolHTML({ id: 'machines-pool' }), mount: mountWorkerPool
// The markup links its own stylesheet (/r11/styles/components/worker-pool.css).
import { reserveHTML } from './reserve.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/* ── 5. Live Sync & Compute Pool diagram (#worker-pool) ──────────────────────────────────────────────────────────────
   Your laptop edits locally; Linked Workspaces keep synced copies on the workers; heavy commands fan out to the pool and
   each result comes straight back to the laptop. One timeline per scenario: queued → running (progress) → done. */
const POOL_ICON = {
  laptop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/></svg>',
  server: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4" width="17" height="7" rx="1.6"/><rect x="3.5" y="13" width="17" height="7" rx="1.6"/><path d="M7 7.5h.01M7 16.5h.01"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>',
  warn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/></svg>',
};

/* The results list keeps the height of the fullest scenario (engines/reserve.js): a ghost list as long as the most results
   any scenario returns, so results arriving never move the page. */
const resultGhosts = (n) => reserveHTML(['<li><i></i><span><code>&nbsp;</code><small>&nbsp;</small></span></li>'.repeat(n)], 'ul');
const WORKER_POOL_SCENARIOS = [
  {
    id: 'tests',
    label: 'Tests & typechecks',
    badge: 'Project Workers',
    bridge: 'Your edits reach every worker',
    status: 'Commands run in order on synced copies. Your laptop stays at 4% CPU while the pool does the heavy lifting.',
    workers: [
      { name: 'linux-build-1', spec: '16 vCPU', task: 'yarn test --filter auth', delay: 300, dur: 2600, result: '142 passed · 4.2 s' },
      { name: 'linux-build-2', spec: '16 vCPU', task: 'tsc --noEmit', delay: 500, dur: 3400, result: '0 errors · 6.8 s' },
      { name: 'gpu-box', spec: 'Workstation', task: 'yarn test:e2e', delay: 3000, dur: 3000, result: '38 passed · 31 s', queued: 'Next in line' },
    ],
  },
  {
    id: 'builds',
    label: 'Search & builds',
    badge: 'Machine Pools',
    bridge: 'Synced copies on every worker',
    status: 'Each job lands on the best online worker in priority order. Your laptop’s fans stay quiet.',
    workers: [
      { name: 'linux-build-1', spec: '16 vCPU · tier 1', task: 'rg "WorkspaceSource"', delay: 300, dur: 900, result: '38 hits · 0.14 s' },
      { name: 'linux-build-2', spec: '16 vCPU · tier 1', task: 'docker build --target server', delay: 450, dur: 3600, result: 'Built from cache · 11 s' },
      { name: 'gpu-box', spec: 'Workstation · tier 2', standby: 'Standing by', note: 'Takes over if a tier 1 worker goes offline' },
    ],
  },
  {
    id: 'conflict',
    label: 'Two-way sync',
    badge: 'Editable copy',
    bidi: true,
    bridge: 'Edits flow both ways',
    status: 'When the same file changes on two machines, you see both versions side by side. Stop syncing never deletes files anywhere.',
    workers: [
      { name: 'linux-build-1', spec: 'Replica', synced: 'Up to date', note: 'Keeps matching your laptop' },
      { name: 'linux-build-2', spec: 'Replica', synced: 'Up to date', note: 'Keeps matching your laptop' },
      { name: 'gpu-box', spec: 'Editable copy', task: 'src/api/sync.ts', delay: 600, dur: 1600, conflict: true, result: '1 conflict' },
    ],
  },
];

const workerHTML = (w, i) => `<article class="rw-lp__worker" data-w="${i}" data-state="${w.synced ? 'synced' : w.standby ? 'idle' : 'queued'}">
  <div class="rw-lp__whead">
    <span class="rw-lp__wico">${POOL_ICON.server}</span>
    <span class="rw-lp__wname"><b>${esc(w.name)}</b><small>${esc(w.spec)}</small></span>
    <span class="rw-lp__pill tnum" data-w-pill>${esc(w.synced || w.standby || w.queued || 'Queued')}</span>
  </div>
  ${w.task ? `<p class="rw-lp__task"><code>${esc(w.task)}</code></p><span class="rw-lp__bar" aria-hidden="true"><i data-w-bar></i></span>` : ''}
  ${w.note ? `<p class="rw-lp__note">${esc(w.note)}</p>` : ''}
  ${w.conflict ? `<div class="rw-lp__choices" data-w-choices><span>Keep MacBook Pro</span><span>Keep gpu-box</span><span class="is-accent">Keep both</span></div>` : ''}
</article>`;

export function workerPoolHTML(opts = {}) {
  const id = opts.id || 'worker-pool';
  const first = WORKER_POOL_SCENARIOS[0];
  const tabs = WORKER_POOL_SCENARIOS.map((sc, i) => `
    <li role="presentation">
      <button type="button" class="ed-tabs__tab rw-wp__tab" role="tab" id="${id}-t-${sc.id}" aria-controls="${id}-stage" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-wp-tab="${i}">
        <span>${esc(sc.label)}</span><small class="rw-wp__tab-badge">${esc(sc.badge)}</small>
      </button>
    </li>`).join('');

  return `<link rel="stylesheet" href="/r11/styles/components/worker-pool.css">
<div class="rw-wp" data-worker-pool data-id="${id}">
  <div class="rw-lp__top">
    <ol class="ed-tabs__rail rw-wp__rail" role="tablist" aria-label="Sync and compute pool scenarios">${tabs}</ol>
    <button type="button" class="rw-lp__replay" data-wp-replay>Replay</button>
  </div>
  <div class="rw-lp rw-sheet" id="${id}-stage" role="tabpanel" aria-labelledby="${id}-t-${first.id}" data-wp-stage data-bidi="false" data-flow="">
    <div class="rw-lp__col">
      <p class="rw-lp__label">Your laptop</p>
      <article class="rw-lp__laptop rw-glass">
        <div class="rw-lp__lhead"><span class="rw-lp__wico">${POOL_ICON.laptop}</span><span class="rw-lp__wname"><b>MacBook Pro</b><small>You and Claude editing locally</small></span><span class="rw-lp__cpu tnum"><i></i>CPU 4%</span></div>
        <div class="rw-lp__editor" aria-hidden="true">
          <p class="rw-lp__file">src/auth/refresh.ts</p>
          <code><span class="k">export async function</span> refresh(token) {</code>
          <code>&nbsp;&nbsp;<span class="k">const</span> next = <span class="k">await</span> rotate(token);</code>
          <code class="rw-lp__typing">&nbsp;&nbsp;<span>if (!next.ok) return retryOnce(token);</span></code>
          <code>}</code>
        </div>
        <p class="rw-lp__saved"><i>${POOL_ICON.check}</i><span data-wp-saved>Saved · synced to 3 machines</span></p>
        <div class="rw-lp__inbox">
          <p class="rw-lp__ik">Results back on your laptop</p>
          <div class="ed-reserve">${RESULT_GHOSTS}<ul data-wp-results><li class="rw-lp__empty">Waiting for the pool…</li></ul></div>
        </div>
      </article>
    </div>
    <div class="rw-lp__bridge" aria-hidden="true">
      <span class="rw-lp__lock">${POOL_ICON.lock}<span>Encrypted sync</span></span>
      <span class="rw-lp__lane rw-lp__lane--out"><i></i><i></i><i></i><em data-wp-bridge>${esc(first.bridge)}</em></span>
      <span class="rw-lp__lane rw-lp__lane--in"><i></i><i></i><i></i><em>Results come back</em></span>
    </div>
    <div class="rw-lp__col">
      <p class="rw-lp__label">Worker pool</p>
      <div class="ed-reserve">${WORKER_GHOSTS}<div class="rw-lp__workers" data-wp-workers>${first.workers.map(workerHTML).join('')}</div></div>
    </div>
  </div>
  <p class="rw-lp__status" aria-live="polite"><span class="rw-lp__sdot" aria-hidden="true"></span><span class="ed-reserve"><span data-wp-status>${esc(first.status)}</span>${STATUS_GHOSTS}</span></p>
</div>`;
}

/* The worker cards and the status line keep the height of the tallest scenario, at its start and once a conflict shows its
   choices, so switching tabs or playing a scenario never moves the page. */
const workersGhost = (sc, ended) => `<div class="rw-lp__workers">${sc.workers.map((w, i) => {
  const html = workerHTML(w, i);
  return ended && w.conflict ? html.replace('data-state="queued"', 'data-state="conflict"') : html;
}).join('')}</div>`;
const WORKER_GHOSTS = reserveHTML(WORKER_POOL_SCENARIOS.flatMap((sc) => [workersGhost(sc, false), workersGhost(sc, true)]), 'div');
const STATUS_GHOSTS = reserveHTML(WORKER_POOL_SCENARIOS.map((sc) => esc(sc.status)));
const RESULT_GHOSTS = resultGhosts(Math.max(...WORKER_POOL_SCENARIOS.map((sc) => sc.workers.filter((w) => w.task).length)));

export function mountWorkerPool(sec) {
  const root = sec.querySelector('[data-worker-pool]');
  if (!root) return;
  const tabs = [...root.querySelectorAll('[data-wp-tab]')];
  const rail = root.querySelector('[role="tablist"]');
  const stage = root.querySelector('[data-wp-stage]');
  const workersEl = root.querySelector('[data-wp-workers]');
  const results = root.querySelector('[data-wp-results]');
  const statusEl = root.querySelector('[data-wp-status]');
  const bridgeEl = root.querySelector('[data-wp-bridge]');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let cur = 0;
  let timers = [];
  let started = false;
  const clear = () => { timers.forEach(clearTimeout); timers = []; };
  const at = (fn, ms) => timers.push(setTimeout(fn, reduce ? 0 : ms));

  const pulse = (dir) => {
    stage.dataset.flow = dir;
    at(() => { if (stage.dataset.flow === dir) stage.dataset.flow = ''; }, 1300);
  };
  const addResult = (w) => {
    results.querySelector('.rw-lp__empty')?.remove();
    const li = document.createElement('li');
    li.dataset.tone = w.conflict ? 'warn' : 'ok';
    li.innerHTML = `<i>${w.conflict ? POOL_ICON.warn : POOL_ICON.check}</i><span><code>${esc(w.task)}</code><small>${esc(w.result)} · ${esc(w.name)}</small></span>`;
    results.append(li);
  };

  const play = () => {
    clear();
    const sc = WORKER_POOL_SCENARIOS[cur];
    stage.dataset.bidi = sc.bidi ? 'true' : 'false';
    stage.setAttribute('aria-labelledby', `${root.dataset.id}-t-${sc.id}`);
    workersEl.innerHTML = sc.workers.map(workerHTML).join('');
    results.innerHTML = '<li class="rw-lp__empty">Waiting for the pool…</li>';
    statusEl.textContent = sc.status;
    bridgeEl.textContent = sc.bridge;
    pulse('out');
    sc.workers.forEach((w, i) => {
      if (!w.task) return;
      const card = workersEl.querySelector(`[data-w="${i}"]`);
      const pill = card.querySelector('[data-w-pill]');
      const bar = card.querySelector('[data-w-bar]');
      at(() => {
        card.dataset.state = 'run';
        pill.textContent = w.conflict ? 'Syncing…' : 'Running';
        bar.style.transitionDuration = `${reduce ? 0 : w.dur}ms`;
        void bar.offsetWidth;
        bar.style.width = '100%';
      }, w.delay);
      at(() => {
        card.dataset.state = w.conflict ? 'conflict' : 'done';
        pill.textContent = w.result;
        addResult(w);
        pulse('in');
      }, w.delay + w.dur);
    });
  };

  const go = (i, focus = false) => {
    cur = (i + tabs.length) % tabs.length;
    tabs.forEach((t, k) => { t.setAttribute('aria-selected', String(k === cur)); t.tabIndex = k === cur ? 0 : -1; });
    if (focus) tabs[cur].focus({ preventScroll: true });
    if (rail && rail.scrollWidth > rail.clientWidth) {
      rail.scrollTo({ left: tabs[cur].parentElement.offsetLeft - 20, behavior: reduce ? 'auto' : 'smooth' });
    }
    play();
  };

  tabs.forEach((t, i) => {
    t.addEventListener('click', () => go(i));
    t.addEventListener('keydown', (e) => {
      const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (to !== undefined) { e.preventDefault(); go(to, true); }
    });
  });
  root.querySelector('[data-wp-replay]').addEventListener('click', play);

  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((es) => {
      if (!started && es.some((e) => e.isIntersecting)) { started = true; io.disconnect(); play(); }
    }, { threshold: 0.35 });
    io.observe(stage);
  } else play();
}
