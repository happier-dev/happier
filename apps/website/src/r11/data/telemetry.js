// Round 13 · Telemetry (lane R13-DATA-TELEMETRY). Split from Monitoring and Databases because the product splits it:
// the bundled `happier.telemetry` plugin with its own Machine role, receiver and storage (packages/plugins/telemetry),
// surfaced as the Environment page's Telemetry tab (apps/ui/.../DeploymentTelemetryPanel.tsx: Endpoints, Traces, Logs,
// Queries, LLM calls, Metrics) and the worktree Dev servers capture (LocalServiceCaptureView.tsx). Monitoring stays the
// up/down board over saved checks; Databases keeps Workbench Insights. Facts and labels come from source; see
// .project/tmp/website-r12/lanes/r13-data-telemetry.md for the evidence list.
// Not claimed on purpose: a telemetry tunnel (apps reach the collector over a private Docker network or a public HTTPS
// Domain; reads from your devices go through Happier's encrypted connection to the Machine), hosted storage, and
// metrics from local capture.

const CAPTURE_N1 = { r11: 'databases/capture-local-n1', size: [2880, 1880] };
const OTLP_SETUP = { r11: 'monitoring/otlp-setup', size: [2880, 1880] };
const REGRESSION = { r11: 'monitoring/regression-recipe', size: [2880, 1880] };
const WIDGETS = { r11: 'monitoring/widgets-home', size: [2880, 1920] };
const INV_START = { lab: 'monitoring/inv-start', size: [2880, 1880] };
const TELEMETRY_PANEL = { r11: 'deployments/telemetry-panel', size: [2880, 2000] };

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
  ['claude-haiku-5-5', 'POST /api/summarize', '412 tokens', '1.9 s', '$0.0011'],
  ['claude-haiku-5-5', 'POST /api/summarize', '388 tokens', '1.7 s', '$0.0010'],
  [
    'gpt-6.1-mini',
    'POST /api/classify',
    '96 tokens',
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

const panelHTML = `<div class="tlp ed-sheet" data-tlp>
  <div class="tlp__top">
    <div class="tlp__id"><b>billing-api</b><span>Production</span><em class="ed-chip ed-chip--live"><i></i>Receiving · 11:03</em></div>
    <p class="tlp__kept">Kept on <b>vps-ams</b>. Requests, stacks and logs stay there; issue titles and counts are saved to your account, encrypted.</p>
  </div>
  <div class="tlp__bar">
    <div class="ed-seg tlp__tabs" role="tablist" aria-label="What the collector kept">${TABS.map(([id, label], i) => `<button type="button" role="tab" id="tlp-t-${id}" aria-controls="tlp-p-${id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-tab="${id}">${label}</button>`).join('')}</div>
    <div class="ed-seg tlp__win" aria-label="Time window"><span>1 h</span><span data-on>24 h</span><span>7 d</span></div>
  </div>
  <div class="tlp__body">${TABS.map(([id], i) => `<div class="tlp__panel" role="tabpanel" id="tlp-p-${id}" aria-labelledby="tlp-t-${id}"${i === 0 ? '' : ' hidden'}>${panelBody[id]}</div>`).join('')}</div>
</div>`;

function mountPanel(sec) {
  const el = sec.querySelector('[data-tlp]');
  if (!el) return;
  const tabs = [...el.querySelectorAll('[data-tab]')];
  const select = (btn, focus) => {
    tabs.forEach((b) => {
      const on = b === btn;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      const p = el.querySelector(`#${b.getAttribute('aria-controls')}`);
      if (p) p.hidden = !on;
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

/* ── Living diagram: how events reach your machine (#paths) ──────────────────────────────────────────────────────────── */
const paths = {
  title:
    'Your apps send to a machine you own, from your laptop or from production',
  note: 'Five steps from a dev server on your laptop to an agent reading production traces.',
  disc: '0.32,0.92,1.28',
  narrow: { w: 360, h: 520 },
  actors: {
    dev: {
      fig: 'icon:terminal',
      size: 46,
      sizeN: 30,
      at: [90, 120],
      atN: [56, 80],
      label: 'Dev server',
      labelN: 'Dev app',
      sub: 'your laptop · worktree',
      subN: 'laptop',
    },
    capture: {
      fig: 'icon:capture',
      size: 46,
      sizeN: 30,
      at: [330, 120],
      atN: [180, 80],
      label: 'Request capture',
      labelN: 'Capture',
      sub: 'stays on this machine',
      subN: 'local',
    },
    prod: {
      fig: 'icon:apps',
      size: 46,
      sizeN: 30,
      at: [90, 330],
      atN: [56, 178],
      label: 'Production app',
      labelN: 'Your app',
      sub: 'your own server',
      subN: 'own server',
    },
    edge: {
      fig: 'icon:cloud',
      size: 42,
      sizeN: 28,
      at: [90, 500],
      atN: [56, 290],
      label: 'Vercel · Cloudflare',
      labelN: 'Hosted',
      sub: 'HTTPS domain + token',
      subN: 'HTTPS + token',
    },
    collector: {
      fig: 'icon:server',
      size: 52,
      sizeN: 34,
      at: [400, 410],
      atN: [200, 230],
      label: 'Collector',
      labelN: 'Collector',
      sub: 'Telemetry role · vps-ams',
      subN: 'your Machine',
    },
    you: {
      fig: 'person:you@happier',
      size: 52,
      sizeN: 34,
      at: [720, 200],
      atN: [300, 335],
      label: 'You',
      labelN: 'You',
      sub: 'desktop · web · phone',
      subN: 'any device',
    },
    agent: {
      fig: 'mark:claude',
      size: 46,
      sizeN: 30,
      at: [720, 440],
      atN: [190, 388],
      label: 'Your agent',
      labelN: 'Agent',
      sub: 'Claude Code · Codex · any agent',
      subN: 'reads, fixes',
    },
  },
  links: {
    ldc: { a: 'dev', b: 'capture', bend: 0 },
    lpc: { a: 'prod', b: 'collector', bend: 0.08 },
    lec: { a: 'edge', b: 'collector', bend: -0.08 },
    lcy: { a: 'collector', b: 'you', bend: -0.1 },
    lky: { a: 'capture', b: 'you', bend: 0.1 },
    lca: { a: 'collector', b: 'agent', bend: 0.06 },
  },
  steps: [
    {
      id: 'dev',
      label: 'On your laptop',
      icon: 'terminal',
      title: 'Turn on capture for a worktree',
      say: 'Each request’s route, time, database queries and logs are kept on your machine while you build. Turning capture on restarts the dev servers once.',
      focus: ['dev', 'capture'],
      flows: [
        { link: 'ldc', dir: 1, kind: 'job', at: 0.3, label: 'requests' },
        { link: 'ldc', dir: 1, kind: 'probe', at: 1.4, label: 'queries' },
      ],
      states: [
        { at: 1.8, actor: 'capture', set: { chip: 'Capture on', tone: 'ok' } },
      ],
      shot: {
        ...CAPTURE_N1,
        crop: [1320, 280, 1560, 860],
        mcrop: [1385, 610, 800, 500],
        alt: 'Insights from request capture on a dev server: statements tagged by route, one marked as a likely N+1.',
      },
      cap: 'Captured requests appear on the worktree’s Dev servers page.',
    },
    {
      id: 'same-server',
      label: 'Same server',
      icon: 'server',
      title: 'Production on the same server',
      say: 'Turn on the Telemetry role on a Linux Docker Machine that stays on. Apps on that server reach the collector over a private Docker network and relay that never leaves the box, and Happier writes the OTLP variables and per-Environment token at the next deploy.',
      focus: ['prod', 'collector'],
      flows: [
        {
          link: 'lpc',
          dir: 1,
          kind: 'job',
          at: 0.3,
          label: 'traces · logs · metrics',
        },
        { link: 'lpc', dir: -1, kind: 'ok', at: 1.6, label: 'token checked' },
      ],
      states: [
        { at: 1.2, actor: 'collector', set: { chip: 'Receiving', tone: 'ok' } },
      ],
      shot: {
        ...TELEMETRY_PANEL,
        crop: [1060, 830, 1400, 360],
        mcrop: [1380, 820, 800, 500],
        alt: 'Billing Preview’s Telemetry tab: Endpoints receiving since 3:51 PM, GET /checkout with 40 requests and 28 failed.',
      },
      cap: 'A private network on the same server.',
    },
    {
      id: 'hosted',
      label: 'Other hosts',
      icon: 'cloud',
      title: 'Another server, Vercel or Cloudflare Workers',
      say: 'Give the collector a private or public HTTPS domain; each app sends with its own token, checked before a single byte is read. Cross-Machine private routes and hosted routes from Vercel or Cloudflare Workers are still being validated in the 0.3 alpha, so a saved setup doesn’t prove the route works: the tab says Waiting for first data until a sample arrives, then Receiving.',
      focus: ['edge', 'collector'],
      flows: [
        { link: 'lec', dir: 1, kind: 'job', at: 0.3, label: 'HTTPS' },
        {
          link: 'lec',
          dir: -1,
          kind: 'ok',
          at: 1.5,
          label: 'token checked first',
        },
      ],
      states: [
        { at: 0, actor: 'collector', set: { chip: 'Waiting for first data', tone: 'info' } },
        { at: 1.6, actor: 'edge', set: { chip: 'Token', tone: 'ok' } },
        { at: 2.1, actor: 'collector', set: { chip: 'Receiving', tone: 'ok' } },
      ],
      shot: {
        ...TELEMETRY_PANEL,
        crop: [1060, 440, 1400, 520],
        mcrop: [1640, 560, 800, 500],
        alt: 'App LLM calls not receiving yet, while the Endpoints view is receiving.',
      },
      cap: 'One public domain for apps that run elsewhere, once the first sample arrives.',
    },
    {
      id: 'read',
      label: 'Read anywhere',
      icon: 'devices',
      title: 'Open it from any device',
      say: 'Endpoints, traces, logs, queries, model calls and metrics open on your desktop, the web or your phone. Each read is relayed to the collector, encrypted; requests, stacks and logs never sit on Happier’s servers.',
      focus: ['collector', 'capture', 'you'],
      flows: [
        { link: 'lcy', dir: 1, kind: 'talk', at: 0.3, label: 'encrypted read' },
        { link: 'lky', dir: 1, kind: 'talk', at: 1.2, label: 'dev capture' },
      ],
      states: [
        { at: 1.5, actor: 'you', set: { chip: 'Encrypted', tone: 'ok' } },
      ],
      shot: {
        ...TELEMETRY_PANEL,
        crop: [960, 70, 1500, 1060],
        mcrop: [1090, 110, 800, 500],
        alt: 'Billing Preview with its Telemetry tab open: one open exception issue, and Endpoints, Traces, Logs, Queries, LLM calls and Metrics.',
      },
      cap: 'The data stays on your collector; you read it where you are.',
    },
    {
      id: 'agent',
      label: 'Agents fix it',
      icon: 'agent',
      title: 'Send it to an agent',
      say: 'Send a slow request, an exception or a regression to an agent with the evidence attached. It reads the same views to confirm the fix, under your approval rules.',
      focus: ['collector', 'agent', 'you'],
      flows: [
        { link: 'lca', dir: 1, kind: 'job', at: 0.3, label: 'evidence' },
        {
          link: 'lcy',
          dir: 1,
          kind: 'alert',
          at: 1.5,
          label: 'review the fix',
        },
      ],
      states: [
        {
          at: 1.2,
          actor: 'agent',
          set: { chip: 'Investigating', tone: 'need' },
        },
        { at: 2.4, actor: 'you', set: { chip: 'Approve', tone: 'need' } },
      ],
      shot: {
        ...INV_START,
        crop: [900, 480, 1840, 1340],
        mcrop: [930, 1100, 800, 500],
        alt: 'The GET /orders trace shows three queries behind a new Codex Session draft with the Suspected N+1 queries finding attached.',
      },
      cap: 'Send to agent opens a Session draft with the trace finding attached.',
    },
  ],
};

const OTLP_CODE = {
  title: 'Point any OpenTelemetry app at your collector',
  html: `<span class="c-dim"># Happier sets these for you at the next deploy</span>
Endpoint   your collector, private or HTTPS
Auth       a token per Environment, checked before the body is read
Signals    traces · logs · metrics <span class="c-dim">(metrics opt in)</span>
Formats    protobuf or JSON, plain or gzip

<span class="c-dim"># Recognized secret patterns masked before storage</span>
Log text, attributes and exception messages
Captured SQL is kept with its values masked`,
};

const PLATFORMS_CODE = {
  title: 'Where your apps can send from',
  html: `<span class="c-sun">Same server</span>      private Docker network to the collector (Linux)
<span class="c-sun">Another server</span>   collector private or HTTPS domain <span class="c-dim">(validating in alpha)</span>
<span class="c-sun">Vercel</span>           collector public HTTPS domain <span class="c-dim">(validating in alpha)</span>
<span class="c-sun">Cloudflare</span>       HTTPS domain + Workers destinations <span class="c-dim">(validating)</span>
<span class="c-sun">Your laptop</span>      request capture for a worktree`,
};

const CAPTURE_CODE = {
  title: 'Request capture on a worktree',
  html: `<span class="c-dim"># What this checkout ran</span>
Endpoints · Traces · Logs     from your dev servers
Queries                       through a local PostgreSQL proxy

<span class="c-dim"># Findings</span>
Suspected N+1 · duplicate work · repeated query

<span class="c-dim"># Kept on this machine; turning it on restarts the dev servers once</span>`,
};

const RETENTION_CODE = {
  title: 'What is kept, and where',
  html: `<span class="c-sun">On your collector</span>   requests, traces, logs, stacks, queries
<span class="c-sun">In your account</span>     issue titles and counts, encrypted
<span class="c-sun">Never kept</span>          prompts and replies of your app’s model calls
<span class="c-sun">How long</span>            the Machine’s “keep N days” setting
<span class="c-sun">Moving it</span>           deletes the old data after you confirm`,
};

export default {

  hero: {
    layout: 'center',
    title: 'See what your app does, in development and in production',
    lede: 'Your apps send OpenTelemetry to a machine you own. Open their slow endpoints, traces, logs, database queries, model calls and errors from any device, find what got slower after a deploy, and let an agent add the wiring and fix what it finds.',
    desk: {
      ...CAPTURE_N1,
      alt: 'Happier showing the requests a dev server ran: statements by route, a likely N+1 on GET /invoices/:id, the code that called it, and Ask an agent.',
    },
    narrow: {
      ...CAPTURE_N1,
      crop: [2100, 100, 780, 1320],
      alt: 'A likely N+1 finding: 24 queries per request, the code that called it, and Ask an agent.',
    },
    cap: 'Captured requests with the queries they ran and the source locations your app reports.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'ecosystem',
      label: 'Any app that speaks OpenTelemetry, wherever it runs',
      items: [
        { mark: 'opentelemetry', label: 'OpenTelemetry' },
        { mark: 'docker', label: 'Docker' },
        { mark: 'linux', label: 'Linux servers' },
        { mark: 'hetzner', label: 'Hetzner' },
        { mark: 'vercel', label: 'Vercel' },
        { mark: 'cloudflare', label: 'Cloudflare Workers' },
        { mark: 'caddy', label: 'Caddy HTTPS' },
        { mark: 'postgres', label: 'PostgreSQL' },
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'antigravity', label: 'Antigravity' },
        { icon: 'issue', label: 'PRs & Issues' },
      ],
    },

    {
      type: 'gets',
      id: 'capabilities',
      eyebrow: 'Everything in Telemetry',
      title:
        'From the first request on your laptop to a slowdown in production',
      lede: 'Pick a capability to jump to how it works.',
      items: [
        {
          icon: 'pulse',
          href: '#views',
          title: 'Endpoints, traces and logs',
          text: 'Every route with its traffic, p95 and errors, each request as a waterfall, and the logs around it.',
        },
        {
          icon: 'database',
          href: '#views',
          title: 'The queries each request runs',
          text: 'Statements by route, with repeated queries folded into one row so N+1 loops stand out.',
        },
        {
          icon: 'gauge',
          href: '#views',
          title: 'Runtime metrics',
          text: 'Request duration, requests per second, error rate, heap and garbage collection per service.',
        },
        {
          icon: 'cube',
          href: '#views',
          title: 'Your app’s model calls',
          text: 'Model, tokens and time for each AI call your app makes, priced and kept apart from agent usage.',
        },
        {
          icon: 'agent',
          href: '#agents-wire',
          title: 'Agents add the telemetry',
          text: '“Add telemetry to this app” hands an agent a brief: SDK, wiring, browser errors, and a test that proves it.',
        },
        {
          icon: 'capture',
          href: '#local-capture',
          title: 'Capture while you build',
          text: 'Turn on capture for a worktree and see every dev request, query and log on your machine.',
        },
        {
          icon: 'rocket',
          href: '#regressions',
          title: 'Scheduled regression comparison',
          text: 'Arm an editable Workflow that triggers after each deploy, schedules a check after your observation window, compares p95, error rate or model spend, and starts a diagnosis Session.',
        },
        {
          icon: 'issue',
          href: '#diagnose',
          title: 'Exceptions, Triage &amp; Regressed',
          text: 'Server and browser exceptions land in PRs &amp; Issues; Resolve, Reopen or Ignore in Triage, and a recurrence in a later release reopens marked Regressed.',
        },
        {
          icon: 'target',
          href: '#everything-else',
          title: 'Canary (Key flow) checks',
          text: 'Watch one route’s error rate, latency or model spend from Telemetry, with failure streak, honest traffic gaps and manual Check now in Monitoring.',
        },
        {
          icon: 'server',
          href: '#paths',
          title: 'Collector routing &amp; lifecycle',
          text: 'Turn on the Telemetry role on a Linux Docker Machine (or deploy a collector next to your relay), rotate tokens, move collectors with confirmation, and set trace sampling.',
        },
        {
          icon: 'cloud',
          href: '#paths',
          title: 'Own servers, Vercel &amp; Cloudflare',
          text: 'Private Docker network on the same Linux server today; cross-Machine and hosted HTTPS routes for Vercel and Cloudflare are still being validated in the 0.3 alpha.',
        },
        {
          icon: 'lock',
          href: '#privacy',
          title: 'Raw telemetry on your collector',
          text: 'The collector checks ingest tokens before reading the body and masks known secret patterns. Your Account keeps issue summaries.',
        },
        {
          icon: 'apps',
          href: '#diagnose',
          title: 'Widgets &amp; Actions',
          text: 'Pin App vitals, Metric, Slowest routes or a saved Key flow check on Home and boards. Agents and the CLI can call supported Telemetry Actions for reads, comparisons and issue updates.',
        },
        {
          icon: 'chart',
          href: '/features/insights',
          title: 'Product analytics in Insights',
          text: 'Cookieless pageviews, sources, one funnel per Environment and a before-and-after comparison of each deploy, kept by the same collector.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'views',
      eyebrow: 'Six views of your app',
      title: 'Open the Telemetry tab and see what your app is doing right now',
      lede: 'Every Environment gets a Telemetry tab. Switch between the six views below; they are the same ones you open on desktop, web and phone.',
      html: panelHTML,
      mount: mountPanel,
    },

    {
      type: 'diagram',
      id: 'paths',
      eyebrow: 'How events reach you',
      title:
        'Your apps send to a machine you own, from your laptop or from production',
      lede: 'Dev servers keep their capture on your laptop. Production apps send to a collector on one of your Machines, and you read both from any device.',
      model: paths,
    },

    {
      type: 'spotlights',
      id: 'telemetry-spotlights',
      label: 'Set up, capture and compare',
      items: [
        {
          id: 'agents-wire',
          eyebrow: 'Agents add the wiring',
          title: 'Ask an agent to add telemetry, and it proves it works',
          text: 'Choose “Add telemetry to this app” and Happier opens a new session with an editable brief. The agent adds the OpenTelemetry SDK and automatic instrumentation for your stack, catches browser errors through a route in your own app, and is done when a test error from the server and one from the browser both show up.',
          points: [
            '<strong>No token in your code.</strong> The brief names the variable, never its value; the app reads the token from the server’s environment at deploy.',
            '<strong>Any agent.</strong> The brief goes into a normal session, so Claude Code, Codex, Antigravity or any other agent can take it.',
            '<strong>Checked with the same views.</strong> The agent confirms traces and endpoints are arriving before it calls the job done.',
          ],
          marks: [
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'antigravity', label: 'Antigravity' },
          ],
          pic: {
            ...OTLP_SETUP,
            crop: [1080, 260, 1500, 760],
            alt: 'New session in billing-api from Production, Telemetry: the Add telemetry brief and Collector settings, with the agent, branch and machine below.',
          },
          cap: 'The brief is plain text you can edit before you send it.',
          disc: '0.42,0.2,1.05',
        },
        {
          id: 'local-capture',
          flip: true,
          eyebrow: 'While you build',
          title: 'Catch N+1 queries on your laptop, before they ship',
          text: 'Turn on capture for a worktree and Happier records each request your dev servers handle: the route, the time, the database queries it ran and the logs. Repeated queries are flagged as suspected N+1, duplicate work or a repeated query, with the code that called them.',
          points: [
            '<strong>Stays on your machine.</strong> Nothing leaves your laptop; capture is part of the worktree’s Dev servers page.',
            '<strong>Investigate → repair → Stats.</strong> Click Investigate to open a coding Session automatically with the finding and trace attached; after the approved repair, the agent checks captured queries and Database Workbench Stats to verify.',
            '<strong>Automate it.</strong> A “Database finding observed” trigger can start a workflow every time a new loop appears.',
          ],
          pic: {
            ...CAPTURE_N1,
            crop: [2100, 100, 780, 1320],
            alt: 'Likely N+1 on GET /invoices/:id: 24 queries per request, 74 ms of 214 ms, called from app/invoices/[id]/page.tsx, with Ask an agent and Open trace.',
          },
          cap: 'Twenty-four queries where one would do, and where they come from.',
          disc: '0.58,0.2,1.05',
        },
        {
          id: 'regressions',
          eyebrow: 'After every deploy',
          title: 'Scheduled regression comparison after every deploy',
          text: 'Turn on “Compare each deploy with the one before” to open an editable Workflow wired to successful deployments. After each deploy, it schedules a visible one-shot check after your observation window (such as 30 minutes), compares retained p95 request time, error rate or model spend against the previous release, and starts your configured diagnosis Session if it regressed.',
          points: [
            '<strong>Compare when you need to.</strong> In Environment Telemetry or Insights, open a route or service heap chart to compare releases, see the recorded windows, and retry an inconclusive result.',
            '<strong>You decide what “slower” means.</strong> Choose the service, measure, observation window and threshold that matter for your app.',
            '<strong>Honest when traffic is thin.</strong> If either window has no requests, the result says “Not enough traffic” and nothing runs after it.',
            '<strong>Add model cost.</strong> Compare what your app’s AI calls cost too, route by route.',
          ],
          pic: {
            ...REGRESSION,
            crop: [1080, 110, 1500, 1520],
            alt: 'Deploy slowdowns workflow in sentence view: when a deploy succeeds, schedule a check in 30 minutes, compare versions on p95 and error rate, then investigate.',
          },
          cap: 'A workflow in plain sentences, ready to edit.',
          disc: '0.42,0.2,1.05',
        },
      ],
    },

    {
      type: 'tabs',
      id: 'diagnose',
      eyebrow: 'Diagnose and fix',
      title: 'Errors, slow routes and costs, in the places you already work',
      lede: 'Telemetry feeds your issues, your Home, your Usage page and your agents, so a problem reaches you where you look.',
      railLabel: 'Where telemetry shows up',
      items: [
        {
          id: 'exceptions',
          label: 'Exceptions, Triage & Regressed',
          icon: 'issue',
          title: 'Exceptions land in Triage, and recurrences reopen as Regressed',
          text: 'Server exceptions arrive grouped in PRs & Issues (Triage) with their stack, occurrences, requests affected and release version. Browser errors post through a route in your own app so visitors never see your token. Resolve, Reopen or Ignore directly from Triage; if a resolved exception comes back in a later release, the same issue reopens marked Regressed. Native exceptions can also trigger Workflows, such as creating a linked GitHub issue after your approval.',
          pic: {
            code: {
              title: 'TypeError in POST /checkout',
              html: `<span class="c-sun">TypeError</span>: Cannot read properties of undefined (reading 'total')
  at applyCoupon (src/checkout/coupons.ts:88:21)
  at handler (src/routes/checkout.ts:41:9)

<span class="c-dim">billing-api · Production · v1.42</span>
<span class="c-dim">3 occurrences in the last hour · last seen 11:02</span>

<span class="c-sun">→</span> Open in PRs &amp; Issues · Send to agent`,
            },
          },
          cap: 'An exception, its stack and where it happened.',
        },
        {
          id: 'investigate',
          label: 'Investigate with an agent',
          icon: 'agent',
          title: 'Hand the evidence to an agent in one step',
          text: 'Use Investigate or Send to agent to open a Session draft on the relevant checkout with the selected evidence attached. Review the brief and choose an agent to start the Session.',
          pic: {
            ...INV_START,
            crop: [900, 480, 1840, 1340],
            alt: 'A new Codex Session draft with the Suspected N+1 queries finding attached, beside the GET /orders trace and its three query calls.',
          },
          cap: 'The brief carries the finding and the evidence to check it.',
        },
        {
          id: 'widgets',
          label: 'Widgets on your Home',
          icon: 'apps',
          title: 'Pin app vitals and your slowest routes',
          text: 'Add App vitals, a Metric or Slowest routes to your Home, a Project or a board. Choose Key flow to pin the latest measurement and recent results of a saved Environment check. Widgets are never added for you; you choose what earns a place.',
          pic: {
            ...WIDGETS,
            // The route trace and its errors, not the whole Home (Boards shows that).
            crop: [1830, 1140, 1000, 330],
            alt: 'A pinned p95 request time widget for Billing showing 4.75 sec over the last 24 hours.',
          },
          cap: 'Your app’s health beside your sessions.',
        },
        {
          id: 'usage',
          label: 'App AI costs in Usage',
          icon: 'gauge',
          title:
            'What your app’s AI features cost, beside what your agents cost',
          text: 'When your app reports model calls, Usage shows “Your apps” next to your agents, priced from the shared model catalog or your own prices. The two totals are never added together, and prompts and replies are never kept.',
          pic: {
            code: {
              title: 'Usage · Your apps · this week',
              html: `<span class="c-sun">billing-api</span>       <span class="c-dim">Production</span>
  POST /api/summarize   12,480 calls   $14.20
  POST /api/classify     3,102 calls    $1.85

<span class="c-dim">Priced with your Usage prices.</span>
<span class="c-dim">Agents are counted separately and never added in.</span>`,
            },
          },
          cap: 'Product AI spend, route by route.',
        },
      ],
    },

    {
      type: 'seat',
      id: 'privacy',
      eyebrow: 'Stays on your machines',
      title: 'Your requests, logs and stacks stay on a machine you own',
      lede: 'The collector retains the raw data. Reads follow your Account encryption mode, and PRs & Issues keeps a summary so you can still see an issue when its collector is unavailable.',
      people: [
        {
          kind: 'person',
          id: 'you@happier',
          label: 'You',
          sub: 'Owns the collector',
        },
        {
          kind: 'person',
          id: 'maya@northstar',
          label: 'Teammate',
          sub: 'Reads as the Environment allows',
        },
        {
          kind: 'bot',
          id: 'scout',
          label: 'Your agent',
          sub: 'Reads to verify a fix',
        },
        {
          kind: 'empty',
          id: 'cloud',
          label: 'Happier servers',
          sub: 'no requests · no logs',
        },
      ],
      vows: [
        {
          title: 'Masked before it is stored',
          text: 'The collector masks known secret patterns in supported attributes and exception messages. It masks SQL values in captured queries. Keep secrets out of application logs.',
        },
        {
          title: 'Issue summaries in your Account',
          text: 'Your Account keeps issue summaries under its encryption mode. The collector keeps the retained requests, stacks and logs.',
        },
        {
          title: 'You choose how long',
          text: 'The Machine’s “keep N days” setting applies. Moving or turning off a collector deletes what it kept after you confirm.',
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'Connected to the rest of Happier',
      title: 'Telemetry works with the features around it',
      items: [
        {
          icon: 'pulse',
          href: '/features/monitoring',
          title: 'Canary (Key flow) checks',
          text: 'Create a check straight from an endpoint or trace on its error rate, p95/p50 latency or model spend; track failure streaks, honest traffic gaps and Check now in Monitoring.',
        },
        {
          icon: 'database',
          href: '/features/databases',
          title: 'Database Workbench Insights',
          text: 'Captured queries sit beside your database’s own slow-query statistics and index advice.',
        },
        {
          icon: 'rocket',
          href: '/features/deployments',
          title: 'Set at the next deploy',
          text: 'Happier writes the collector variables into the Environment when you deploy.',
        },
        {
          icon: 'workflow',
          href: '/features/workflows',
          title: 'Workflows on findings',
          text: 'Start a workflow when a deploy regresses or a new query loop appears.',
        },
        {
          icon: 'issue',
          href: '/features/issues',
          title: 'Sentry and PostHog too',
          text: 'Their issues sit beside native exceptions in PRs & Issues.',
        },
        {
          icon: 'gauge',
          href: '/features/usage-limits',
          title: 'Usage',
          text: 'Your app’s model calls appear as “Your apps”, apart from agent usage.',
        },
        {
          icon: 'team',
          href: '/features/teams',
          title: 'Shared with your team',
          text: 'Teammates read the same collector as the Environment’s permissions allow.',
        },
        {
          icon: 'key',
          title: 'Rotate the collector credential',
          text: 'Replace a credential in one step; the next deploy sends with the new one.',
        },
        {
          icon: 'clock',
          title: 'Trace sampling',
          text: 'Keep a percentage of traces per Environment when traffic is high.',
        },
        {
          icon: 'cube',
          href: '/features/actions',
          title: 'Telemetry Actions for agents and CLI',
          text: 'Read captured telemetry, compare releases and resolve, reopen or ignore an exception through typed Actions. Worktree SQL requires access to the selected database.',
        },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      eyebrow: 'Under the hood',
      title: 'Standard OpenTelemetry, received and kept on your machine',
      rows: [
        {
          title: 'A standard receiver',
          claim: 'Any OpenTelemetry SDK, no Happier library',
          body: 'The collector accepts the standard OpenTelemetry formats over HTTP. A token is checked before the request body is read, and oversized requests get a clear error.',
          specs: [
            ['Signals', 'Traces, logs, and metrics when you turn them on'],
            ['Formats', 'Protobuf or JSON, plain or gzip'],
            ['Access', 'A token per Environment, checked first'],
            ['Setup', 'Happier sets the variables at the next deploy'],
          ],
          code: OTLP_CODE,
          cap: 'What your app needs to send.',
        },
        {
          title: 'Where apps send from',
          claim: 'Same-server private network live; cross-Machine and hosted routes validating in alpha',
          body: 'Apps on the collector’s own Linux Docker host use a private Docker network and relay today, with Save, Rotate, Move (confirmed), Trace sampling and Off. Cross-Machine private routes and public HTTPS domains for Vercel and Cloudflare Workers are implemented and still being validated on real accounts.',
          specs: [
            ['Same server', 'Private Docker network and relay on Linux (live)'],
            ['Elsewhere', 'Private or public HTTPS domain on the collector (validating in alpha)'],
            ['Cloudflare', 'HTTPS domain + two destination names in Worker config (validating)'],
            ['Laptop', 'Request capture for a worktree'],
          ],
          code: PLATFORMS_CODE,
          cap: 'One collector for every place your app runs.',
        },
        {
          title: 'Request capture on your laptop',
          claim: 'Dev requests, queries and logs on your machine',
          body: 'Capture points your dev servers at a local receiver and routes their PostgreSQL connections through a local proxy. Captured requests show the queries Capture can match to them.',
          specs: [
            ['Views', 'Endpoints, traces, logs and queries'],
            ['Database', 'PostgreSQL queries through a local proxy'],
            ['Findings', 'Suspected N+1, duplicate work, repeated query'],
            ['Cost', 'Turning it on restarts the dev servers once'],
          ],
          code: CAPTURE_CODE,
          cap: 'Capture for the checkout you are working in.',
        },
        {
          title: 'Storage and retention',
          claim: 'On your collector, for as long as you choose',
          body: 'Raw captures stay on the collector Machine. Your Account keeps issue summaries under its encryption mode.',
          specs: [
            ['Collector', 'Requests, traces, logs, stacks, queries'],
            ['Account', 'Issue summaries'],
            ['Never', 'Prompts and replies of your app’s model calls'],
            ['Retention', 'The Machine’s “keep N days” setting'],
          ],
          code: RETENTION_CODE,
          cap: 'Where each piece lives.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'Questions',
      title: 'Common questions about Telemetry',
      items: [
        [
          'Do I need a Happier library in my app?',
          'No. Your app uses the standard OpenTelemetry SDK for its language. If it does not have one yet, “Add telemetry to this app” asks an agent to add it and prove it works.',
        ],
        [
          'Where is my telemetry stored?',
          'The collector stores raw telemetry. Your Account keeps issue summaries. Reads follow your Account encryption mode, including when Home relays a request to the collector.',
        ],
        [
          'Can apps on Vercel or Cloudflare send telemetry?',
          'Yes, through the collector’s public HTTPS domain with a token per Environment. Cloudflare Workers also need two destination names in their observability config. This support is still being validated on real accounts in the 0.3 alpha.',
        ],
        [
          'How is this different from Monitoring?',
          'Monitoring tells you whether things are up, from health checks and alerts. Telemetry shows what your app is doing inside: requests, queries, logs, model calls and metrics. A Key flow check connects the two by alerting on one route’s numbers.',
        ],
        [
          'Does local capture work with every database?',
          'Captured queries come through a local PostgreSQL proxy today. Endpoints, traces and logs work for any dev server that sends OpenTelemetry.',
        ],
        [
          'Will agents see my secrets?',
          'The collector redacts recognizable secret patterns in application logs on a best-effort basis. The setup brief names the token variable. Keep credentials and sensitive data out of application logs.',
        ],
        [
          'Are my app’s AI costs mixed with my agents’ usage?',
          'No. Your app’s model calls show as “Your apps” in Usage, priced with your Usage prices, and are never added to what your agents use.',
        ],
        [
          'When is Telemetry available?',
          'Telemetry is part of the Happier 0.3 alpha. Join the waitlist for early access and #0-3-alpha on Discord.',
        ],
      ],
    },
  ],

  close: {
    guide: 'https://docs.happier.dev/extras/telemetry',
    title: 'See inside your app, on hardware you control',
    text: 'Join the 0.3 alpha for early access to Telemetry, request capture and agent-wired OpenTelemetry, and #0-3-alpha on Discord.',
    gaTitle: 'See inside your app, on hardware you control',
    gaText:
      'Install Happier on your machines for Telemetry, request capture and agent-wired OpenTelemetry.',
  },
};
