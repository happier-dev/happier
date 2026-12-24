// Round 11 · Monitoring & Telemetry. Copy: locked Neon Copy Sheet r11/copy/monitoring.md, verbatim.
// Accuracy & asset inventory: r11/briefs/monitoring-complete-inventory.md.
// Strict boundaries: zero hosted cloud APM storage, zero source-map upload service, zero NetBird,
// zero generic inbound webhook monitor builder, zero Gemini CLI (Antigravity everywhere), zero Without/With strip.

import { mark as aMark } from '../engines/aui.js';

export const ECOSYSTEM_FOOTNOTE = 'Plus Cloudflare Workers, Caddy TLS, Microsoft Teams Workflows, Mattermost, Gotify, Pushover, HMAC-signed HTTPS webhooks, and Claude Code, Codex, Antigravity, OpenCode, and Pi.';

export const CAPABILITY_TAB_MAP = {
  'Native backend & browser exceptions': 'exceptions',
  'Sentry & PostHog built in': 'sentry-posthog',
  '9 alert channels & Quiet Hours': 'alerts',
  'Machine Vitals & 7-day local history': 'vitals',
  'Opt-in Memory Guard': 'memory-guard',
  'Widgets & inline sparkline columns': 'widgets',
};

const OTLP_CODE = {
  title: 'Send telemetry to your collector',
  copy: '',
  html: `<span class="c-dim"># Point any OpenTelemetry app at your own collector Machine</span>
Endpoint   your collector URL
Auth       bearer token checked before reading the body

<span class="c-dim"># Standard OTLP/HTTP endpoints</span>
Traces · Logs · Metrics  <span class="c-dim">(protobuf or JSON, gzip)</span>

<span class="c-dim"># Masked automatically before local storage</span>
Query strings · SQL parameters · Sensitive request headers`,
};

const CHECK_CONTRACT_CODE = {
  title: 'Define a health check',
  copy: '',
  html: `<span class="c-dim"># 5 built-in check kinds</span>
<span class="c-sun">HTTP</span> · <span class="c-sun">Certificate</span> · <span class="c-sun">TCP</span> · <span class="c-sun">DNS</span> · <span class="c-sun">Heartbeat</span>

<span class="c-dim"># From Telemetry</span>
<span class="c-sun">Key flow</span>  one route's p95, error rate or model spend

<span class="c-dim"># External monitors</span>
Uptime Kuma · Gatus  <span class="c-dim">via private webhook URLs</span>

<span class="c-dim"># Dead-man's switch (heartbeat URL, POST or GET)</span>
<span class="c-sun">$</span> curl -fsS -X POST "&lt;your-heartbeat-url&gt;"

<span class="c-dim"># Alert on status changes only, after consecutive failures</span>`,
};

const CLI_ACTIONS_CODE = {
  title: 'Monitoring from the command line',
  copy: 'happier doctor repair --json',
  html: `<span class="c-dim"># Telemetry &amp; post-deploy regressions</span>
Turn telemetry on per environment · compare releases

<span class="c-dim"># Machine Vitals &amp; opt-in Memory Guard</span>
Read live vitals &amp; 7-day history · manage Memory Guard

<span class="c-dim"># Test delivery across all 9 alert channels &amp; webhooks</span>
Send a test alert to any channel

<span class="c-dim"># Self-diagnostics</span>
<span class="c-sun">$</span> happier doctor repair --json`,
};

const GRAFANA_PACK_CODE = {
  title: 'Start the monitoring stack',
  copy: '',
  html: `<span class="c-dim"># Included for self-hosted Happier Home operators</span>
Enable Prometheus metrics on your Home server
Start the bundled Docker Compose observability stack

<span class="c-dim"># 4 prebuilt Grafana dashboards + 10 Alertmanager rules</span>
- API Overview
- WS/RPC Cluster
- Presence/Redis
- Runtime/DB Saturation`,
};

/* #vantage-trace: one failed HTTP check on checkout-api, opened from Inbox into its slowest request, with the SQL span
   that holds the time and the agent's reviewed choices. Drawn on the shared .aui window (engines/aui.js); a static
   composition, so nothing moves. Spans and durations are a seeded example. */
const VT_SPANS = [
  ['POST /checkout', 0, 100, '2,410 ms', ''],
  ['auth.verify', 1, 4, '96 ms', ''],
  ['SELECT … FROM orders', 6, 74, '1,790 ms', 'sql'],
  ['payments.charge', 81, 15, '362 ms', ''],
];
const VANTAGE_HTML = `<div class="aui mvt" role="img" aria-label="Inbox: the HTTP check on checkout-api failed three times from Happier Cloud after v1.4.2. Its slowest request, POST /checkout, took 2,410 ms, 1,790 ms of it in one SQL query on orders. Claude Code suggests a fix; Restart and Roll back v1.4.2 wait for your approval.">
  <div class="mvt__check"><i class="mvt__dot" aria-hidden="true"></i><span class="mvt__ct"><b>checkout-api is failing</b><small>HTTP check from Happier Cloud<span class="mvt__more"> · 3 failures after v1.4.2</span></small></span><span class="mvt__btn mvt__btn--solid">Investigate</span></div>
  <div class="mvt__trace">
    <p class="mvt__k"><span>Slowest request</span><b>POST /checkout</b><em class="tnum">2.41 s</em></p>
    <ol class="mvt__spans">${VT_SPANS.map(([n, at, w, ms, kind]) => `<li${kind ? ' class="is-sql"' : ''}><span class="mvt__sn">${kind ? '<i>SQL</i>' : ''}${n}</span><span class="mvt__bar"><i style="left:${at}%;width:${w}%"></i></span><span class="mvt__ms tnum">${ms}</span></li>`).join('')}</ol>
  </div>
  <div class="mvt__agent">
    <p class="mvt__say"><span class="mvt__mark">${aMark('claude', 15)}</span><span><b>Claude Code</b> found no index on <code>orders.customer_id</code> since v1.4.2. The fix PR adds it.</span></p>
    <p class="mvt__acts"><span class="mvt__btn">Restart</span><span class="mvt__btn">Roll back v1.4.2</span><span class="mvt__pill"><i></i>Needs your approval</span></p>
  </div>
</div>`;

export default {
  docs: 'https://docs.happier.dev',

  hero: {
    layout: 'center',
    title: 'Know when it breaks, and let an agent investigate with proof',
    lede: 'Uptime checks, OpenTelemetry traces, native backend and browser exceptions, App LLM spend, and Machine Vitals, all stored on your own servers, routed to one Inbox with zero alert storms, and ready for Claude Code, Codex, or Antigravity to diagnose.',
    desk: {
      lab: 'monitoring/monB-b1',
      size: [2880, 2276],
      crop: [0, 0, 2880, 1880],
      alt: 'Monitoring board showing failing and slow checks at the top under Needs you, with 30-check history bars, 24 h sparklines, and 30-day uptime.',
    },
    narrow: {
      lab: 'monitoring/monB-b3',
      size: [780, 2666],
      crop: [0, 0, 780, 1688],
      alt: 'Monitoring on a phone showing failing checks under Needs you with history bars and uptime.',
    },
    cap: 'Monitoring puts failing and slow checks at the top under Needs you, with 30-check history bars, 24 h sparklines, and 30-day uptime.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'ecosystem',
      label: 'Works with your apps, existing monitors, and every alert channel your team uses',
      items: [
        { mark: 'opentelemetry', label: 'OpenTelemetry' },
        { icon: 'check', label: 'Uptime Kuma' },
        { icon: 'target', label: 'Gatus' },
        { mark: 'sentry', label: 'Sentry' },
        { mark: 'posthog', label: 'PostHog' },
        { mark: 'slack', label: 'Slack' },
        { mark: 'discord', label: 'Discord' },
        { mark: 'telegram', label: 'Telegram' },
        { mark: 'email', label: 'Email' },
        { icon: 'bell', label: 'ntfy' },
        { icon: 'gauge', label: 'Prometheus' },
        { icon: 'apps', label: 'Grafana' },
        { mark: 'docker', label: 'Docker' },
        { mark: 'vercel', label: 'Vercel' },
      ],
    },

    {
      type: 'gets',
      id: 'capabilities',
      eyebrow: 'Everything in Monitoring & Telemetry',
      title: 'Checks, alerts, errors and machine health, on hardware you own',
      lede: 'Click any capability to jump straight to how it works.',
      items: [
        { icon: 'pulse', title: 'Monitoring status board', text: 'Your failing checks lead under Needs you. See the latest saved check results your teammates publish for shared Environments.', href: '#uptime-checks' },
        { icon: 'check', title: 'Five kinds of health check', text: 'HTTP, certificate, TCP, DNS and heartbeat checks, plus Key flow checks on real traffic from Telemetry.', href: '#uptime-checks' },
        { icon: 'target', title: 'Uptime Kuma & Gatus adapters', text: 'Keep your existing external monitors and route their failures straight into Happier Inbox.', href: '#uptime-checks' },
        { icon: 'search', title: 'Check detail forensics & Check now', text: '60-check bars, 5-fact strip, response curve, 30-day calendar, and manual Check now.', href: '#incident-loop' },
        { icon: 'server', title: 'Telemetry on your own collector', text: 'Traces, logs, queries and metrics from your apps, kept on one of your Machines. See the Telemetry page.', href: '/features/telemetry' },
        { icon: 'cloud', title: 'Own servers, Vercel and Cloudflare', text: 'Apps send OpenTelemetry over a private network or the collector’s HTTPS domain, with a token.', href: '#otlp-collector' },
        { icon: 'rocket', title: 'Post-deploy regression checks', text: 'Automatically compare live vs previous release latency and error rates 30 minutes after deploy.', href: '#regressions-llm' },
        { icon: 'gauge', title: 'App LLM cost accounting', text: 'Track what your app’s own AI calls cost per route and release, shown beside agent usage and never mixed into it.', href: '/features/telemetry' },
        { icon: 'agent', title: 'One Inbox item per outage → Investigate', text: 'Production alerts go to Needs you; tap Investigate to hand relevant logs and traces to an agent.', href: '#incident-loop' },
        { icon: 'issue', title: 'Native backend & browser exceptions', text: 'Route OTel exceptions and same-origin JS browser errors straight to PRs & Issues, zero leaked tokens.', href: '#ops-tabs' },
        { icon: 'review', title: 'Sentry & PostHog built in', text: 'Inspect stack traces, occurrences, and affected sessions beside native exceptions.', href: '#ops-tabs' },
        { icon: 'bell', title: '9 off-app alert channels & Quiet Hours', text: 'Slack, Discord, Email, Telegram, ntfy, Teams, Mattermost, Gotify, Pushover, webhooks, and push.', href: '#ops-tabs' },
        { icon: 'machines', title: 'Machine Vitals & 7-day local history', text: 'OS memory pressure, per-core CPU, disk/inodes, cgroup throttling, and offline alerts. Live session CPU and memory are available in 0.3 development builds.', href: '#ops-tabs' },
        { icon: 'lock', title: 'Opt-in Memory Guard', text: 'Stops idle browsers, unused dev servers, and idle sessions on sustained OS memory pressure, fully reversible.', href: '#ops-tabs' },
        { icon: 'apps', title: 'Widgets & inline sparkline columns', text: 'Pin App vitals, Slowest routes, and 10 Machine widgets, or toggle 24 h sparklines on tables.', href: '#ops-tabs' },
        { icon: 'homes', title: 'Self-hosted Home Prometheus & Grafana', text: 'Prometheus metrics, 4 prebuilt Grafana dashboards, 10 Alertmanager rules, and happier doctor.', href: '#under-the-hood' },
      ],
    },

    {
      type: 'loop',
      id: 'incident-loop',
      eyebrow: 'Alert to verified fix',
      title: 'From a failing check on your phone to a green deploy',
      lede: 'Every step keeps destructive actions and Production deploys behind your explicit approval.',
      gateLabel: 'You approve fix & redeploy',
      stops: [
        {
          id: 'check-fails',
          label: 'Check fails',
          icon: 'pulse',
          title: 'Check fails',
          text: 'The checkout error rate crosses its limit. Check detail shows the last 60 checks alongside p95 request time and error rate.',
          pic: {
            lab: 'monitoring/monA-a3',
            size: [2880, 1952],
            alt: 'Failing checkout check with history bars and charts for p95 request time and error rate.',
          },
        },
        {
          id: 'inbox-item',
          label: 'One Inbox item',
          icon: 'bell',
          title: 'One Inbox item',
          text: 'Production outages route to Needs you (with consecutive-failure protection and quiet expected downtime during your own deploys) while Slack, ntfy, or push fires from the controller.',
          pic: {
            lab: 'monitoring/inbox-item',
            size: [2880, 1880],
            alt: 'One Inbox item under Needs you for the production outage, with Investigate ready.',
          },
        },
        {
          id: 'tap-investigate',
          label: 'Tap Investigate',
          icon: 'agent',
          marks: [
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'antigravity', label: 'Antigravity' },
          ],
          title: 'Tap Investigate',
          text: 'Happier opens a Session draft on the relevant Machine or Project checkout with the selected evidence attached. Review the brief and choose an agent to start.',
          pic: {
            lab: 'monitoring/inv-start',
            size: [2880, 1880],
            crop: [900, 480, 1840, 1340],
            alt: 'The GET /orders trace shows three queries alongside a new Codex Session draft with the Suspected N+1 queries finding attached.',
          },
        },
        {
          id: 'approve-deploy',
          label: 'Review the fix & approve deploy',
          icon: 'review',
          gateDefault: true,
          title: 'Review the fix & approve deploy',
          text: 'Inspect the diff and approve the PR or Production redeploy right from desktop or phone.',
          pic: {
            lab: 'monitoring/inboxp-inv',
            size: [780, 1688],
            alt: 'Phone view showing the proposed fix and explicit approval gate before Production redeploy.',
          },
        },
        {
          id: 'redeploy-regress',
          label: 'Redeploy & arm regression check',
          icon: 'rocket',
          title: 'Redeploy & arm regression check',
          text: 'The fix rolls out, the health check turns green, and your post-deploy regression check watches the next 30-minute window.',
          pic: {
            lab: 'monitoring/inv-rolled',
            size: [2880, 1880],
            alt: 'Fix rolled out with health check returning green and post-deploy regression check armed.',
          },
        },
        {
          id: 'resolved-in-place',
          label: 'Resolved in place',
          icon: 'check',
          title: 'Resolved in place',
          text: 'Recovery updates the exact same Inbox item in place, zero duplicate noise to clean up.',
          pic: {
            lab: 'monitoring/inbox-resolved',
            size: [2880, 1880],
            alt: 'The same Inbox item updated in place as resolved once the service recovers.',
          },
        },
      ],
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Core monitoring capabilities',
      items: [
        {
          id: 'uptime-checks',
          flip: false,
          eyebrow: 'Uptime & health checks',
          title: 'Every website, certificate, port and scheduled job on one board',
          text: 'Switch between List view (30-check history bars, 24 h response sparkline, 30-day uptime) and Cards view (area charts). Check HTTP endpoints, certificates, TCP ports, DNS records and heartbeat URLs for cron jobs, add Key flow checks on real traffic, or bring in Uptime Kuma and Gatus.',
          points: [
            '<strong>Clear vantage &amp; states.</strong> Checks run from another Machine when available; if checked from the host itself, Happier labels it "checked from the server itself, not from outside" and flags stale offline observers.',
            '<strong>Zero deploy false alarms.</strong> Expected downtime during your own deploys, rollbacks, and reboots stays quiet in Updates, and tearing down an Environment disables its linked checks automatically.',
            '<strong>Works on unmanaged services too.</strong> Attach any check kind to existing systemd units or Docker containers without migrating them to Happier Deployments.',
          ],
          pic: {
            lab: 'monitoring/monB-b2',
            size: [2880, 2568],
            crop: [590, 130, 1800, 1720],
            alt: 'Monitoring Cards view showing area charts, TLS certificate status, heartbeats, and real-traffic Key Flow SLOs.',
          },
        },
        {
          id: 'otlp-collector',
          flip: true,
          eyebrow: 'Telemetry from your apps',
          title: 'When a check fails, the traces and logs are already on your machine',
          text: 'Your apps can send OpenTelemetry to a collector on one of your Machines, from your own servers, Vercel or Cloudflare Workers. Monitoring tells you something broke; Telemetry shows the slow endpoint, the failing request and the logs around it, and an agent can add the wiring for you. <a href="/features/telemetry">See Telemetry</a>.',
          points: [
            '<strong>A token checked first.</strong> Each app sends with its own token, checked before the body is read; secrets are masked before storage.',
            '<strong>“Add telemetry to this app”.</strong> An agent adds the SDK and wiring, then proves a test error arrives from the server and the browser.',
            '<strong>Shared with your team.</strong> Teammates read the same collector as the Environment’s permissions allow, without owning the machine.',
          ],
          pic: {
            r11: 'monitoring/otlp-setup',
            size: [2880, 1880],
            crop: [1080, 260, 1500, 760],
            alt: 'New session in billing-api from Production, Telemetry: the editable Add telemetry brief and Collector settings.',
          },
        },
        {
          id: 'regressions-llm',
          flip: false,
          eyebrow: 'Post-deploy regressions & App LLM cost',
          title: 'Catch slowdowns right after a deploy, and track what your AI features cost',
          text: 'Arm the post-deploy regression Workflow on any instrumented Environment: after a successful deploy, it waits through your observation window, compares equal windows before and after the release, and opens a diagnosis Session when a metric crosses the threshold you set. Pair it with <a href="/features/insights#deploy-impact">Insights deploy comparisons</a> and <a href="/features/growth#deploy-crawls">post-deploy SEO crawls</a>.',
          points: [
            '<strong>App LLM cost accounting.</strong> Opt in per Environment to record the model and tokens of your app’s AI calls, priced from Happier’s model catalog or your own prices.',
            '<strong>Kept separate from agent spend.</strong> Inspect Your apps beside Agents in Usage, never summed together.',
            '<strong>Key Flow spend &amp; p95 alerts.</strong> Alert on a route’s p50/p95 latency, error rate, memory use, or AI spend over a time window.',
          ],
          pic: {
            r11: 'monitoring/regression-recipe',
            size: [2880, 1880],
            crop: [1000, 40, 1700, 1500],
            alt: 'Prefilled post-deploy regression Workflow comparing live release latency and error rates against the previous release.',
          },
        },
        {
          id: 'vantage-trace',
          flip: true,
          eyebrow: 'Outside checks & traces',
          title: 'Watch from outside and trace slowdowns to the query',
          text: 'Your Home can run checks by itself, so outages surface with every computer of yours off. Then jump straight into the slow request’s trace.',
          points: [
            'Pick <strong>Check from</strong> on any HTTP, certificate, TCP, DNS or heartbeat check: one of your Machines, or your Home, self-hosted or on Happier Cloud.',
            'Move a website, port, certificate or DNS check between a Machine and your Home from its own page. The Machine keeps its other checks.',
            'When a check fails or a route slows down after a release, tap <strong>Investigate</strong> from Inbox to hand the check history, release receipt, and slow request trace (down to its SQL spans) to Claude Code, Codex, or Antigravity.',
            'Review the agent’s findings and choose whether to restart the service, roll back, or merge a fix PR. Every destructive action waits for your approval.',
          ],
          link: { href: '/features/telemetry', label: 'See Telemetry traces →' },
          pic: { html: VANTAGE_HTML, ar: 1.05, w: 560 },
        },
      ],
    },

    {
      type: 'tabs',
      id: 'ops-tabs',
      eyebrow: 'The full picture',
      title: 'Errors, alerts, machine health, and home screen widgets',
      lede: 'Every surface works together while keeping raw host telemetry and credentials on your own machines.',
      railLabel: 'Complete operational stack',
      items: [
        {
          id: 'exceptions',
          label: 'Native backend & browser exceptions',
          icon: 'issue',
          title: 'Native backend & browser exceptions',
          text: 'Server exceptions become issues in PRs & Issues (Triage) with their stack, occurrences and release version. Resolve, Reopen or Ignore from Triage; a recurrence in a later release reopens the same issue marked Regressed. Browser errors go through a small route in your own app so visitors never see your token; full stacks stay on your collector, agents read minified stacks against your source, and investigations started from browser errors ask before acting.',
          pic: { code: { title: 'TypeError in POST /checkout', html: `<span class="c-sun">TypeError</span>: Cannot read properties of undefined (reading 'total')
  at applyCoupon (src/checkout/coupons.ts:88:21)
  at handler (src/routes/checkout.ts:41:9)

<span class="c-dim">billing-api · Production · v1.42</span>
<span class="c-dim">3 occurrences in the last hour · last seen 11:02</span>

<span class="c-sun">→</span> Open in PRs &amp; Issues · Send to agent` } },
        },
        {
          id: 'sentry-posthog',
          label: 'Sentry & PostHog built in',
          icon: 'review',
          title: 'Sentry & PostHog built in',
          text: 'Keep Sentry (Cloud US/DE or self-hosted) and PostHog right beside native exceptions, with Stack trace, Occurrences, and Affected sessions tabs, Resolve/Archive/Suppress, and Composer references.',
          pic: {
            r11: 'monitoring/sentry-integration',
            size: [1440, 1300],
            alt: 'Sentry integration in Happier showing stack trace, occurrences, and resolution actions.',
          },
        },
        {
          id: 'alerts',
          label: '9 alert channels & Quiet Hours',
          icon: 'bell',
          title: '9 alert channels & Quiet Hours',
          text: 'Off-app alerts to Slack, Discord, Email, Telegram, ntfy, Microsoft Teams Workflows, Mattermost, Gotify, and Pushover, plus HMAC-signed HTTPS webhooks, push notifications, Desktop Overlay, iOS Live Activities, status-only lock-screen privacy, and multi-window Quiet Hours.',
          pic: {
            lab: 'monitoring/inboxp-list',
            size: [780, 1688],
            alt: 'Phone Inbox list showing calm, deduplicated production alerts under Needs you.',
          },
        },
        {
          id: 'vitals',
          label: 'Machine Vitals & 7-day local history',
          icon: 'machines',
          title: 'Machine Vitals & 7-day local history',
          text: 'A lightweight sampler tracks OS memory pressure (calm, elevated, critical), per-core CPU, disk and inode usage, container throttling, and open-file limits, keeping 7 days of local history on the Machine. In 0.3 development builds, open Resources on a session to see the CPU and memory its agent and tools use right now. Turn on CPU and Memory in Sessions to compare those readings across machines.',
          pic: {
            r11: 'monitoring/machine-vitals',
            size: [2880, 1880],
            crop: [560, 40, 2240, 1360],
            alt: 'Monitoring cards showing live telemetry and machine vitals signals.',
          },
        },
        {
          id: 'memory-guard',
          label: 'Opt-in Memory Guard',
          icon: 'lock',
          title: 'Opt-in Memory Guard',
          text: 'Off until enabled per Machine. Acts only when OS memory pressure (never "% RAM") stays Elevated or Critical for 1–10 minutes, stopping idle browsers, unused dev servers, and idle resumable sessions in order, with a 30-day reversible Activity log. Never touches active sessions or non-Happier processes.',
          pic: {
            lab: 'monitoring/monA-a1',
            size: [2880, 1880],
            crop: [900, 30, 1940, 1440],
            alt: 'Services and checks overview showing service health and Machine resource signals.',
          },
        },
        {
          id: 'widgets',
          label: 'Composable widgets & sparkline columns',
          icon: 'apps',
          title: 'Composable widgets & sparkline columns',
          text: 'Add App vitals, Metric, Slowest routes, and 10 Machine widgets to Home, Projects, or Work Boards, and toggle inline 24 h Requests sparklines and Open issues via ⋯ Columns on Services and Monitoring.',
          pic: {
            r11: 'monitoring/widgets-home',
            size: [2880, 1920],
            // Pinned widgets, not the whole Home (Boards shows that): App vitals, p95 request time and the GET /checkout key flow card.
            crop: [740, 1140, 2100, 620],
            alt: 'Pinned widgets: App vitals for Billing with requests, p95 and errors sparklines, p95 request time, and a GET /checkout key flow card.',
          },
        },
      ],
    },

    {
      type: 'seat',
      id: 'privacy-boundary',
      eyebrow: 'Stays on your machines',
      title: 'Raw traces, logs, and stack traces stay on your own collector',
      lede: 'We built Monitoring so you never have to trade end-to-end encryption for production visibility.',
      people: [
        { kind: 'person', id: 'you@happier', label: 'You', sub: 'Owns the collector' },
        { kind: 'person', id: 'maya@northstar', label: 'Teammate', sub: 'Shared read access' },
        { kind: 'bot', id: 'scout', label: 'Your agent', sub: 'Runs on your Machine' },
        { kind: 'empty', id: 'cloud', label: 'Happier Cloud', sub: 'zero raw telemetry' },
      ],
      vows: [
        {
          title: 'Stays strictly on your Machines',
          text: 'Raw OTLP traces, spans, logs, metrics, full exception stack traces, 7-day Machine vitals history, and channel/webhook secrets never touch our relay.',
        },
        {
          title: 'Masked at ingest',
          text: 'Sensitive query strings, SQL parameters, and request headers are stripped before storage on your collector.',
        },
        {
          title: 'Compact encrypted sync only',
          text: 'Only compact Inbox outage notices, native exception summaries, saved check bars, machine status changes, and the hashed access token sync through your Home.',
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'More across Monitoring',
      title: 'Connected to every other part of your stack',
      items: [
        { icon: 'capture', title: 'Telemetry for your apps', text: 'Endpoints, traces, logs, queries and model calls from your apps, kept on your machine.', href: '/features/telemetry' },
        { icon: 'database', title: 'Catch N+1 queries locally', text: 'Capture Postgres queries and traces from your dev worktree before they reach production.', href: '/features/telemetry' },
        { icon: 'rocket', title: 'Project Readiness widget', text: 'See deploy and health readiness right on your Project overview.', href: '/features/deployments' },
        { icon: 'clock', title: 'Backup failure & missed alerts', text: 'Catch failed or skipped nightly database backups in the same Inbox.', href: '/features/databases' },
        { icon: 'workflow', title: 'Workflows on health & exceptions', text: 'Trigger custom diagnosis or notification Workflows from any outage.', href: '/features/workflows' },
        { icon: 'terminal', title: 'Processes & left-behind cleanup', text: 'Spot "Started by Happier" processes and clean up stragglers safely.', href: '/features/servers' },
        { icon: 'team', title: 'Team collector & issue sharing', text: 'Share collectors and native exception queues across your Team.', href: '/features/teams' },
        { icon: 'key', title: 'Heartbeat URL rotation', text: 'Rotate or revoke a leaked ping address of a Machine\'s check in one confirmed step. For a check your Home runs, delete it and add it again.' },
        { icon: 'channels', title: 'Extend it with plugins', text: 'Plugins can add new kinds of health checks, notification channels, and extra columns in lists.', href: '/features/channels' },
        { icon: 'pulse', title: 'Machine Vitals &amp; Memory Guard', text: 'Watch CPU, memory, and disk on every machine, with an opt-in guard that steps in before a box runs out of memory.', href: '/features/machines' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      eyebrow: 'Under the hood',
      title: 'What runs on your machine, and how to script it',
      rows: [
        {
          title: 'A standard telemetry collector on your machine',
          claim: 'Works with any OpenTelemetry app',
          body: 'Point any OpenTelemetry app at the collector on your own machine. It checks a token before reading anything, and old data is cleaned up on the schedule you set.',
          specs: [
            ['Accepts', 'Traces, logs and metrics, in the standard formats'],
            ['Access', 'A token, checked before any data is read'],
            ['Limits', 'Oversized requests and a full disk get a clear error'],
            ['Retention', 'Stored locally; you choose how many days to keep'],
          ],
          code: OTLP_CODE,
          cap: 'Sensitive values are masked as they arrive.',
        },
        {
          title: 'Health checks that alert once, not every minute',
          claim: 'Five kinds of check, plus Key flow, Uptime Kuma and Gatus',
          body: 'Check websites, certificates, ports, DNS and scheduled jobs, watch one route’s real traffic with a Key flow check, or bring in Uptime Kuma and Gatus. You hear when something breaks, after the number of failures you choose. Checks a Machine runs also tell you when it recovers; for checks your Home runs, the check’s page shows it.',
          specs: [
            ['Checks', 'Website, certificate, port, DNS, heartbeat'],
            ['Key flow', 'One route’s p95, error rate or model spend, from Telemetry'],
            ['Bring your own', 'Uptime Kuma and Gatus send to a private link'],
            ['Heartbeat', 'Ping address (POST or GET) from a Machine or your Home'],
            ['Runs on', 'A Machine, or your Home with no computer on'],
            ['Alerts', 'On change only, after the failures you choose'],
          ],
          code: CHECK_CONTRACT_CODE,
          cap: 'Every kind of check, set up the same way.',
        },
        {
          title: 'Script it, or let an agent do it',
          claim: 'Every monitoring control is an Action',
          body: 'Enable telemetry, run regression comparisons, query Machine vitals, control Memory Guard, test alerts, and run doctor repairs from terminal or agents.',
          specs: [
            ['Telemetry', 'Turn it on for an environment, compare before and after a deploy'],
            ['Machines', 'Read health and history, control Memory Guard'],
            ['Alerts', 'Send a test to any of the nine channels'],
            ['Repairs', '<code>happier doctor repair</code>'],
          ],
          code: CLI_ACTIONS_CODE,
          cap: 'The same controls in the app, the command line and your agents.',
        },
        {
          title: 'Monitoring for your own Happier server',
          claim: 'Prometheus, four Grafana dashboards, ten alert rules',
          body: 'Included when you host Happier yourself: Prometheus metrics, four Grafana dashboards and ten ready-made alert rules.',
          specs: [
            ['Setup', 'One Docker Compose file starts the whole stack'],
            ['Metrics', 'Turn on one setting to publish them'],
            ['Dashboards', 'API, live connections, presence, and server and database load'],
            ['Alerts', 'Ten rules, ready to use'],
          ],
          code: GRAFANA_PACK_CODE,
          cap: 'Built-in monitoring for self-hosted Happier Home servers.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'Questions',
      title: 'Frequently asked questions',
      items: [
        [
          'Does Happier store my production traces, logs, or stack traces on Happier Cloud?',
          'No. Raw OTLP traces, logs, metrics, exception occurrences, and 7-day Machine vitals live strictly on your own collector Machine. Only compact Inbox notices, exception summaries, and saved check bars sync through your Home under your Account encryption mode.',
        ],
        [
          'Can I keep using Sentry, PostHog, Uptime Kuma, or Gatus?',
          'Yes. All four have first-party plugins or webhook adapters so their alerts and errors land right beside native Happier checks and exceptions.',
        ],
        [
          'How does browser error capture work without leaking my collector token?',
          'The agent-installed snippet posts to your app\'s own same-origin route, which forwards to your collector with the server-side bearer token, visitors never see your token. Because visitor input is untrusted, browser-sourced investigations default to Ask, and agents symbolicate minified stacks against your checked-out repo.',
        ],
        [
          'Do my checks keep running when all my computers are off?',
          'Yes, the ones your Home runs. It checks websites, ports, certificates and DNS records it can reach from the internet, and waits for pings from scheduled jobs. When a check fails, it starts the Workflow you chose, which can run on a saved cloud computer. When nothing starts, it sends one notification to your phone. On an encrypted Account, your Home can read the address you ask it to check.',
        ],
        [
          'What happens if my collector Machine goes offline?',
          'Checks report "Not checked since…" with the observer\'s last timestamp instead of falsely showing green, existing issue summaries remain readable, and standard OTel SDKs drop cleanly without blocking your app.',
        ],
        [
          'Will an agent automatically deploy a fix when an alert fires?',
          'No. Inbox-only alerting is the default, and every write or Production deploy stays behind your explicit per-Action approval rules.',
        ],
        [
          'Which alert channels are supported?',
          'Slack, Discord, Email, Telegram, ntfy, Microsoft Teams Workflows, Mattermost, Gotify, Pushover, HMAC-signed HTTPS webhooks, mobile push notifications, Desktop Overlay, and iOS Live Activities, all with configurable multi-window Quiet Hours.',
        ],
        [
          'Does Happier replace Prometheus and Grafana for self-hosting Happier Server?',
          'No, Happier already ships a Prometheus setup with 4 Grafana dashboards and 10 Alertmanager rules specifically for monitoring your self-hosted Happier Home.',
        ],
      ],
    },
  ],

  close: {
    title: 'Catch every outage early, on hardware you control',
    text: 'Join the 0.3 alpha for early access to Monitoring, machine-local OTLP telemetry, Investigate, and #0-3-alpha on Discord.',
    gaTitle: 'Catch every outage early, on hardware you control',
    gaText: 'Install Happier on your machines for Monitoring, machine-local OTLP telemetry, and Investigate.',
  },
};
