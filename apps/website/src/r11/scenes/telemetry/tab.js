// The Telemetry tab of an Environment, as the app draws it (DeploymentTelemetryPanel.tsx and its translations): the recording line, the
// time window, the six views, "Send to agent" on a request, and the note that your app's model calls are never added to your agents'.
const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');

/* ── Living demo: the Environment page's Telemetry tab (#views) ─────────────────────────────────────────────────────────
   Structure and labels from DeploymentTelemetryPanel.tsx and deploymentTelemetryTranslations.shared.ts: the recording
   line ("Recording · Kept on …"), the time window (1 h · 24 h · 7 d), the six tabs, "Send to agent" on a request,
   the LLM note ("never added together"), and the metric titles (Request duration p95 · p50, Requests per second,
   Error rate, Heap used). Rows are seeded examples. */
const spark = (pts, tone = '') => {
  const w = 96,
    h = 26,
    max = Math.max(...pts),
    min = Math.min(...pts);
  const range = Math.max(max - min, max * 0.6);
  const d = pts
    .map(
      (v, i) =>
        `${i ? 'L' : 'M'}${((i / (pts.length - 1)) * w).toFixed(1)},${(h - 3 - ((v - min + (range - (max - min)) / 2) / range) * (h - 6)).toFixed(1)}`,
    )
    .join('');
  return `<svg class="tlp-spark${tone ? ` tlp-spark--${tone}` : ''}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><path d="${d}"/></svg>`;
};

const ENDPOINTS = [
  [
    'GET',
    '/invoices/:id',
    '52/min',
    '214 ms',
    '0.4%',
    [8, 9, 8, 11, 10, 14, 19, 22, 21, 24],
    'warn',
    'Suspected N+1',
  ],
  [
    'POST',
    '/checkout',
    '18/min',
    '388 ms',
    '1.9%',
    [6, 7, 6, 8, 9, 8, 12, 11, 13, 15],
    'fail',
    '3 exceptions',
  ],
  [
    'GET',
    '/invoices',
    '41/min',
    '96 ms',
    '0%',
    [5, 5, 6, 5, 6, 6, 5, 6, 6, 5],
    '',
    '',
  ],
  [
    'POST',
    '/login',
    '9/min',
    '61 ms',
    '0%',
    [3, 4, 3, 3, 4, 3, 4, 3, 3, 4],
    '',
    '',
  ],
  [
    'POST',
    '/api/summarize',
    '4/min',
    '1.9 s',
    '0%',
    [9, 10, 12, 11, 12, 13, 12, 11, 12, 12],
    '',
    '412 tokens per call',
  ],
];

const TRACE = [
  ['GET /invoices/48210', 0, 100, 'root', ''],
  ['auth.session', 2, 6, 'span', ''],
  ['SELECT invoices WHERE id = ?', 9, 7, 'db', ''],
  ['SELECT invoice_lines WHERE invoice_id = ?', 17, 58, 'db rep', '× 24'],
  ['render invoice', 77, 15, 'span', ''],
  ['POST /api/telemetry (browser)', 93, 5, 'span', ''],
];

const LOGS = [
  ['11:02:14', 'info', 'GET /invoices/48210 200 214ms'],
  ['11:02:15', 'warn', 'slow request route=/invoices/:id queries=25'],
  [
    '11:02:31',
    'error',
    "TypeError: Cannot read properties of undefined (reading 'total') at applyCoupon (checkout.ts:88)",
  ],
  ['11:02:31', 'info', 'POST /checkout 500 388ms'],
  ['11:02:44', 'info', 'GET /invoices 200 96ms'],
  ['11:03:02', 'info', 'POST /api/summarize 200 1.9s model=claude-haiku-5-5'],
];

const QUERIES = [
  [
    'SELECT * FROM invoice_lines WHERE invoice_id = ?',
    '1,248',
    '3 ms',
    'Suspected N+1',
    'warn',
  ],
  [
    'SELECT i.*, c.name FROM invoices i JOIN customers c …',
    '52',
    '9 ms',
    '',
    '',
  ],
  ['UPDATE subscriptions SET seats = ? WHERE id = ?', '11', '4 ms', '', ''],
  [
    'SELECT plan, count(*) FROM subscriptions GROUP BY plan',
    '3',
    '182 ms',
    'Slow',
    'warn',
  ],
];

const LLM = [
  ['claude-haiku-5-5', 'POST /api/summarize', '320 input · 92 output', '1.9 s', '$0.0011'],
  ['claude-haiku-5-5', 'POST /api/summarize', '300 input · 88 output', '1.7 s', '$0.0010'],
  [
    'gpt-6.1-mini',
    'POST /api/classify',
    '96 input',
    '0.4 s',
    'Cost not reported',
  ],
];

const METRICS = [
  [
    'Request duration',
    'p95 · p50 41 ms',
    '214 ms',
    [9, 10, 9, 12, 11, 15, 19, 21, 20, 22, 21, 23],
    'warn',
  ],
  [
    'Requests',
    'per second',
    '2.1',
    [12, 14, 13, 15, 18, 17, 16, 19, 18, 20, 19, 21],
    '',
  ],
  [
    'Error rate',
    'All versions',
    '0.6%',
    [1, 1, 1, 2, 1, 1, 3, 4, 3, 2, 2, 3],
    'fail',
  ],
  [
    'Heap used',
    'checkout-api',
    '182 MB',
    [40, 42, 41, 44, 43, 46, 45, 47, 46, 48, 47, 49],
    '',
  ],
];

const TABS = [
  ['endpoints', 'Endpoints'],
  ['traces', 'Traces'],
  ['logs', 'Logs'],
  ['queries', 'Queries'],
  ['llm', 'LLM calls'],
  ['metrics', 'Metrics'],
];

const panelBody = {
  endpoints: `<div class="tlp-table" role="table" aria-label="Endpoints">
      <div class="tlp-tr tlp-tr--head" role="row"><span role="columnheader">Endpoint</span><span role="columnheader">Requests</span><span role="columnheader">p95</span><span role="columnheader">Errors</span><span role="columnheader" class="tlp-hide-n">Last hour</span></div>
      ${ENDPOINTS.map(([m, r, n, p95, err, pts, tone, chip]) => `<div class="tlp-tr" role="row"><span role="cell" class="tlp-route"><b>${m}</b> ${esc(r)}${chip ? ` <em class="ed-chip ${tone === 'fail' ? 'ed-chip--fail' : tone === 'warn' ? 'ed-chip--needs' : ''}">${esc(chip)}</em>` : ''}</span><span role="cell">${n}</span><span role="cell"${tone === 'warn' ? ' class="tlp-warn"' : ''}>${p95}</span><span role="cell"${tone === 'fail' ? ' class="tlp-fail"' : ''}>${err}</span><span role="cell" class="tlp-hide-n">${spark(pts, tone)}</span></div>`).join('')}
    </div>`,
  traces: `<div class="tlp-trace">
      <div class="tlp-trace__head"><span><b>GET /invoices/48210</b><small>214 ms · 25 queries · billing-api v1.42</small></span><button type="button" class="tlp-btn" tabindex="-1">Send to agent</button></div>
      <p class="tlp-trace__k">Waterfall</p>
      <ol class="tlp-wf">${TRACE.map(([name, at, w, kind, rep]) => `<li class="tlp-wf__row${kind.includes('db') ? ' is-db' : ''}${kind.includes('rep') ? ' is-rep' : ''}"><span class="tlp-wf__n">${esc(name)}${rep ? ` <em>${rep}</em>` : ''}</span><span class="tlp-wf__track"><i style="left:${at}%;width:${w}%"></i></span></li>`).join('')}</ol>
      <p class="tlp-trace__note">Twenty-four identical queries are folded into one row, so the repeated work stands out.</p>
    </div>`,
  logs: `<ol class="tlp-logs" aria-label="Logs">${LOGS.map(([t, lvl, msg]) => `<li data-lvl="${lvl}"><time>${t}</time><span class="tlp-lvl">${lvl}</span><code>${esc(msg)}</code></li>`).join('')}</ol>`,
  queries: `<div class="tlp-table tlp-table--q" role="table" aria-label="Queries">
      <div class="tlp-tr tlp-tr--head" role="row"><span role="columnheader">Statement</span><span role="columnheader">Runs</span><span role="columnheader">Mean</span></div>
      ${QUERIES.map(([q, runs, mean, chip, tone]) => `<div class="tlp-tr" role="row"><span role="cell" class="tlp-q"><code>${esc(q)}</code>${chip ? `<em class="ed-chip ed-chip--${tone === 'warn' ? 'needs' : 'live'}">${esc(chip)}</em>` : ''}</span><span role="cell">${runs}</span><span role="cell">${mean}</span></div>`).join('')}
    </div>`,
  llm: `<div class="tlp-llm">
      <div class="tlp-llm__sum"><span><b>214</b><small>Model calls</small></span><span><b>81.2k</b><small>tokens</small></span><span><b>$0.24</b><small>Reported by the provider for 201 of 214 calls</small></span></div>
      <div class="tlp-table tlp-table--l" role="table" aria-label="LLM calls">
        <div class="tlp-tr tlp-tr--head" role="row"><span role="columnheader">Model</span><span role="columnheader" class="tlp-hide-n">Route</span><span role="columnheader">Tokens</span><span role="columnheader">Cost</span></div>
        ${LLM.map(([m, r, tok, , cost]) => `<div class="tlp-tr" role="row"><span role="cell" class="tlp-q"><code>${m}</code></span><span role="cell" class="tlp-hide-n">${r}</span><span role="cell">${tok}</span><span role="cell"${cost.startsWith('$') ? '' : ' class="tlp-dim"'}>${cost}</span></div>`).join('')}
      </div>
      <p class="tlp-trace__note">Your app’s own model calls, priced with your Usage prices. What your agents use is in Usage, and the two are never added together. Prompts and replies are never kept.</p>
    </div>`,
  metrics: `<div class="tlp-metrics">${METRICS.map(([t, sub, v, pts, tone]) => `<div class="tlp-metric ed-glass"><span class="tlp-metric__t">${t}<small>${sub}</small></span><b${tone ? ` class="tlp-${tone}"` : ''}>${v}</b>${spark(pts, tone)}</div>`).join('')}</div>`,
};

export const html = `<div class="tlp ed-sheet" data-tlp>
  <div class="tlp__top">
    <div class="tlp__id"><b>billing-api</b><span>Production</span><em class="ed-chip ed-chip--live"><i></i>Receiving · 11:03</em></div>
    <p class="tlp__kept">Kept on <b>vps-ams</b>. Requests, stacks and logs stay there; issue titles and counts are saved to your account, encrypted.</p>
  </div>
  <div class="tlp__bar">
    <div class="ed-seg tlp__tabs" role="tablist" aria-label="What the collector kept">${TABS.map(([id, label], i) => `<button type="button" role="tab" id="tlp-t-${id}" aria-controls="tlp-p-${id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-tab="${id}">${label}</button>`).join('')}</div>
    <div class="ed-seg tlp__win" aria-label="Time window"><span>1 h</span><span data-on>24 h</span><span>7 d</span></div>
  </div>
  <div class="tlp__body">${TABS.map(([id], i) => `<div class="tlp__panel" role="tabpanel" id="tlp-p-${id}" aria-labelledby="tlp-t-${id}"${i === 0 ? '' : ' inert'}>${panelBody[id]}</div>`).join('')}</div>
</div>`;

export function mount(sec) {
  const el = sec.querySelector('[data-tlp]');
  if (!el) return;
  const tabs = [...el.querySelectorAll('[data-tab]')];
  const select = (btn, focus) => {
    tabs.forEach((b) => {
      const on = b === btn;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      const p = el.querySelector(`#${b.getAttribute('aria-controls')}`);
      if (p) p.inert = !on;
    });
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
