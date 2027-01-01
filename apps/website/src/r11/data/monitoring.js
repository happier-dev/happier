// Monitoring: the night something breaks. Who notices, who is told, what the agent finds, what you decide and what your customers see.
// A live scene opens each chapter (../scenes/monitoring); the real screenshots, details and facts follow it. Traces and logs in depth are
// the story of Telemetry, going back a version is the story of Deployments.
// Not claimed on purpose: hosted storage of raw telemetry, source-map uploads, on-call rotations, a public status page.
import * as beam from '../scenes/monitoring/beam.js';
import * as bar from '../scenes/monitoring/bar.js';
import * as buffet from '../scenes/monitoring/buffet.js';
import * as clocks from '../scenes/monitoring/clocks.js';
import * as drawers from '../scenes/monitoring/drawers.js';
import { facts } from '../scenes/markup.js';
import * as parking from '../scenes/parking.js';
import * as queue from '../scenes/monitoring/queue.js';
import * as shelf from '../scenes/monitoring/shelf.js';

const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} <span aria-hidden="true">→</span></a>`).join('')}</p>`;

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

<span class="c-dim"># 4 prebuilt Grafana dashboards + 8 Alertmanager rules</span>
- API Overview
- WS/RPC Cluster
- Presence/Redis
- Runtime/DB Saturation`,
};

export default {
  docs: 'https://docs.happier.dev',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'When something breaks,<br>you get the reason.',
    lede: 'Happier watches your websites, servers, apps, certificates and backups, and every number or list you care about. You hear about a problem once. Let an agent investigate by itself, and the reason is waiting when you open the message.',
    scene: beam.html,
    mount: beam.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'checks',
      title: 'Every check asks<br>one small question.',
      lede: 'Five kinds of health check for your websites, certificates, ports, DNS records and scheduled jobs, and one that watches real visitors. Press one to see it fail.',
      html: shelf.html,
      mount: shelf.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'numbers-and-lists',
      title: 'It works.<br>Is it what you wanted?',
      lede: 'A website can answer every time and still sell nothing. So a check can ask two things: does it work, and is this number or list the way you want&nbsp;it?',
      html: `${buffet.html}${facts([
        ['Anything with a number', 'Orders, sign-ups, stock, the time a page takes, a cloud bill. Or a list: customers who wait, reviews with one star.'],
        ['Its last value, beside your limit', '15, and you wanted to know below 20. You see both without opening anything, with the last 30 looks next to them.'],
        ['The same words for both', 'Twice in a row, told once, quiet until it’s good again, pause until Monday. What you learned for a website holds for a number.'],
        ['Made where you see it', 'Press the bell on a chart, a list or a sentence, and say when you want to know. It then stands here with the others.'],
      ])}${more(['/features/tell-me-when', 'Tell me when a number drops'], ['/features/tell-me-when#ideas', 'Ten things people want to hear about'])}`,
      mount: buffet.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Everything you run, on one board',
      items: [
        {
          id: 'uptime-checks',
          wide: true,
          title: 'What needs you comes first.',
          text: 'Every website, certificate, port and scheduled job is on one board. The failing and the slow ones stand at the top under Needs you, with their last 30 checks, a 24 h response sparkline and 30-day uptime. Look at it as a list, or as cards with area charts.',
          points: [
            '<strong>Watched from outside.</strong> A server that is down can’t tell you so. Pick <strong>Check from</strong> on any HTTP, certificate, TCP, DNS or heartbeat check: one of your Machines, or your Home, self-hosted or on Happier Cloud. Your Home runs its checks by itself, so outages surface with every computer of yours off.',
            '<strong>Honest about where it looked.</strong> Checks run from another Machine when available. If one runs on the host itself, Happier labels it “checked from the server itself, not from outside”, and it flags observers that went offline.',
            '<strong>Move a check, keep the rest.</strong> Move a website, port, certificate or DNS check between a Machine and your Home from its own page. The Machine keeps its other checks.',
            '<strong>Works on what’s already there.</strong> Attach any check kind to existing systemd units or Docker containers without migrating them to Happier Deployments.',
          ],
          pic: {
            lab: 'monitoring/monB-b2',
            size: [2880, 2568],
            crop: [584, 470, 1824, 1388],
            alt: 'Monitoring board in Cards view: a site that is down, a slow one and a server short on memory under Needs you, then five passing checks with history bars and uptime.',
            narrow: {
              lab: 'monitoring/monB-b3',
              size: [780, 2666],
              crop: [0, 176, 780, 1393],
              alt: 'Monitoring on a phone showing failing checks under Needs you with history bars and uptime.',
            },
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'alerts',
      title: 'It fails 14 times.<br>You hear it once.',
      lede: 'You choose how many failures in a row count, and who is woken for each check: your phone, Slack, email, or nobody.',
      html: `${clocks.html}${facts([
        ['9 alert channels', 'Slack, Discord, Email, Telegram, ntfy, Microsoft Teams Workflows, Mattermost, Gotify and Pushover, plus HMAC-signed HTTPS webhooks, push notifications, Desktop Overlay and iOS Live Activities.'],
        ['One outage, one Inbox item', 'The item changes when things change, and says so when it’s over. No alert storms.'],
        ['Zero deploy false alarms', 'Expected downtime during your own deploys, rollbacks and reboots stays quiet in Updates, and tearing down an Environment disables its linked checks automatically.'],
        ['Quiet Hours', 'Set as many windows as you like. Alerts that can wait do, and your lock screen can show only that something happened, never what.'],
      ])}${more(['/features/channels', 'More on Channels'], ['/features/tell-me-when', 'Not an outage, a number? Say what to watch'])}`,
      mount: clocks.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'vantage-trace',
      title: 'You read the reason.<br>Not the logs.',
      lede: 'Tap Investigate, or let it start by itself. Claude Code, Codex or Antigravity gets the check history, the release and the slow request, follows it down to its SQL, and tells you what it found.',
      html: `${drawers.html}${facts([
        ['One request, step by step', 'POST /checkout took 2,410 ms, and SELECT … FROM orders took 1,790 ms of them. auth.verify (96 ms) and payments.charge (362 ms) had nothing to do with it.'],
        ['The same request, with the fix', '632 ms, and 12 ms of that in the database. The agent writes the fix as a PR, and you decide what happens to it.'],
        ['What the agent starts with', 'The checks before and after, the release that went live, the slow trace and the log lines around it, already attached. <a href="/use-cases/night-watch">Let it do that while you sleep</a>.'],
      ])}${more(['/features/telemetry', 'See Telemetry traces'], ['/features/issues', 'More on PRs and Issues'])}`,
      mount: drawers.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'evidence',
      label: 'The evidence is already there',
      items: [
        {
          id: 'otlp-collector',
          flip: true,
          title: 'The evidence is already on your machine.',
          text: 'Your apps can send OpenTelemetry traces and logs to a collector on one of your Machines, from your own servers, Vercel or Cloudflare Workers. Monitoring tells you something broke; Telemetry shows the slow endpoint, the failing request and the logs around it, and an agent can add the wiring for you. <a href="/features/telemetry">See Telemetry</a>.',
          points: [
            '<strong>A token checked first.</strong> Each app sends with its own token, checked before the body is read; secrets are masked before storage.',
            '<strong>“Add telemetry to this app”.</strong> An agent adds the SDK and wiring, then proves a test error arrives from the server and the browser.',
            '<strong>Shared with your team.</strong> Teammates read the same collector as the Environment’s permissions allow, without owning the machine.',
          ],
          pic: {
            r11: 'monitoring/telemetry-tab',
            size: [1400, 1094],
            mcrop: [150, 316, 664, 790],
            alt: 'The Telemetry tab of the storefront Environment, on Product: 507 unique visitors in 24 hours, up 32.4%, with visits, pageviews, bounce and conversion rate, and visitors per hour against the day before.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'decide',
      title: 'Your customers are waiting.<br>You pick the way out.',
      lede: 'Go back a version, merge the fix, or restart. The agent says what it would do; every destructive action waits for your approval. Press one and watch the street.',
      html: `${queue.html}${more(['/features/deployments', 'More on Deployments'], ['/features/reviews', 'More on Reviews'])}`,
      mount: queue.mount,
      bleed: true,
    },

    {
      type: 'loop',
      id: 'incident-loop',
      title: 'The same night, in the app.',
      lede: 'From a failing check on your phone to a green deploy. Destructive actions and Production deploys stay behind your explicit approval at every step.',
      gateLabel: 'You approve fix & redeploy',
      stops: [
        {
          id: 'check-fails', label: 'Check fails', icon: 'pulse', title: 'Check fails',
          text: 'The checkout error rate crosses its limit. Check detail shows the last 60 checks alongside p95 request time and error rate.',
          pic: { lab: 'monitoring/monA-a3', size: [2880, 1952], crop: [1100, 270, 1400, 1280], mcrop: [1786, 1036, 712, 528], alt: 'Failing checkout check with history bars and charts for p95 request time and error rate.' },
        },
        {
          id: 'inbox-item', label: 'One Inbox item', icon: 'bell', title: 'One Inbox item',
          text: 'Production outages route to Needs you (with consecutive-failure protection and quiet expected downtime during your own deploys) while Slack, ntfy, or push fires from the controller.',
          pic: { lab: 'monitoring/inbox-item', size: [2880, 1880], crop: [126, 100, 1640, 1196], alt: 'One Inbox item under Needs you for the production outage, above two approvals and a decision.', narrow: { lab: 'monitoring/inboxp-list', size: [780, 1688], crop: [0, 98, 780, 940], alt: 'Phone Inbox list showing calm, deduplicated production alerts under Needs you.' } },
        },
        {
          id: 'tap-investigate', label: 'Tap Investigate', icon: 'agent', title: 'Tap Investigate',
          marks: [{ mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'antigravity', label: 'Antigravity' }],
          text: 'Happier opens a Session draft on the relevant Machine or Project checkout with the selected evidence attached. Review the brief and choose an agent to start.',
          pic: { lab: 'monitoring/inbox-item', size: [2880, 1880], crop: [1800, 108, 1056, 1046], alt: 'checkout-api is failing its health check: the live deployment, a log excerpt with the error, and Investigate, Roll back to #42 and Restart.' },
        },
        {
          id: 'approve-deploy', label: 'Review the fix & approve deploy', icon: 'review', gateDefault: true, title: 'Review the fix & approve deploy',
          text: 'Inspect the diff and approve the PR or Production redeploy right from desktop or phone.',
          pic: { lab: 'monitoring/inboxp-inv', size: [780, 1688], alt: 'Phone view showing the proposed fix and explicit approval gate before Production redeploy.' },
        },
        {
          id: 'redeploy-regress', label: 'Redeploy & arm regression check', icon: 'rocket', title: 'Redeploy & arm regression check',
          text: 'The fix rolls out, the health check turns green, and your post-deploy regression check watches the next 30-minute window.',
          pic: { lab: 'monitoring/inv-rolled', size: [2880, 1880], crop: [1000, 730, 1500, 846], alt: 'Claude found the missing setting, rolled checkout-api back to #42 with your permission, and it was healthy again at 11:31.' },
        },
        {
          id: 'resolved-in-place', label: 'Resolved in place', icon: 'check', title: 'Resolved in place',
          text: 'Recovery updates the exact same Inbox item in place, zero duplicate noise to clean up.',
          pic: { lab: 'monitoring/inbox-resolved', size: [2880, 1880], crop: [1800, 100, 1056, 680], alt: 'The same Inbox item updated in place as resolved once the service recovers.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'regressions-llm',
      title: 'Every release has to fit<br>under the bar.',
      lede: 'After a deploy, Happier compares equal windows from before and after it: latency, errors, and what your app’s AI calls cost. You say how much more is fine.',
      html: `${bar.html}${facts([
        ['Post-deploy regression checks', 'Arm the Workflow on any instrumented Environment. After a successful deploy it waits through your observation window, and opens a diagnosis Session when a metric crosses the threshold you set.'],
        ['App LLM cost accounting', 'Opt in per Environment to record the model and tokens of your app’s AI calls, priced from Happier’s model catalog or your own prices.'],
        ['Kept separate from agent spend', 'Inspect Your apps beside Agents in Usage, never summed together.'],
        ['Key Flow spend &amp; p95 alerts', 'Alert on a route’s p50/p95 latency, error rate, memory use, or AI spend over a time window.'],
      ])}${more(['/features/insights#deploy-impact', 'Insights deploy comparisons'], ['/features/growth#deploy-crawls', 'Post-deploy SEO crawls'], ['/features/feature-flags#back', 'Switch one new thing off, without a release'])}`,
      mount: bar.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'memory-guard',
      title: 'Memory is full.<br>The idle ones leave first.',
      lede: 'Memory Guard makes room before a computer runs out. It is off until you enable it per Machine, and it never touches work in progress.',
      html: `${parking.html}${facts([
        ['Real pressure, not a percentage', 'It acts only when the memory pressure the system reports (never “% RAM”) stays Elevated or Critical for 1–10 minutes. Short peaks are left alone.'],
        ['In a fixed order', 'Idle browsers, then unused dev servers, then idle resumable sessions. Every stop is in the Activity log with its reason, reversible for 30 days.'],
        ['Hands off the rest', 'Working sessions, approvals that wait for you, plain terminals and anything that isn’t Happier’s: active sessions and non-Happier processes are never touched.'],
      ])}${more(['/features/machines', 'More on Machines'])}`,
      mount: parking.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'ops-tabs',
      title: 'Errors, machine health and home screen widgets.',
      lede: 'Every surface works together while keeping raw host telemetry and credentials on your own machines.',
      railLabel: 'Errors, machine health and widgets',
      items: [
        {
          id: 'exceptions',
          label: 'Native backend & browser exceptions',
          icon: 'issue',
          title: 'Every exception becomes an issue',
          text: 'Server exceptions become issues in PRs & Issues (Triage) with their stack, occurrences and release version. Environment members and deployers can Resolve, Reopen or Ignore from Triage. Guests of the shared running app can only read its issues. A recurrence in a later release reopens the same issue marked Regressed. Browser errors go through a small route in your own app so visitors never see your token; full stacks stay on your collector, agents read minified stacks against your source, and investigations started from browser errors ask before acting.',
          pic: { code: { title: 'TypeError in POST /checkout', html: `<span class="c-sun">TypeError</span>: Cannot read properties of undefined (reading 'total')
  at applyCoupon (src/checkout/coupons.ts:88:21)
  at handler (src/routes/checkout.ts:41:9)

<span class="c-dim">billing-api · Production · v1.42</span>
<span class="c-dim">3 occurrences in the last hour · last seen 11:02</span>

<span class="c-sun">→</span> Open in PRs &amp; Issues · Send to agent` } },
        },
        {
          id: 'sentry-posthog',
          label: 'Sentry & PostHog',
          icon: 'review',
          title: 'Sentry & PostHog built in',
          text: 'Keep Sentry (Cloud US/DE or self-hosted) and PostHog right beside native exceptions, with Stack trace, Occurrences, and Affected sessions tabs, Resolve/Archive/Suppress, and Composer references.',
          pic: {
            r11: 'monitoring/sentry-integration',
            size: [1440, 1300],
            density: 1,
            crop: [900, 108, 524, 640],
            alt: 'Sentry, built into Happier: it brings Sentry issues into PRs & Issues, and its page shows what it can access.',
          },
        },
        {
          id: 'vitals',
          label: 'Machine Vitals',
          icon: 'machines',
          title: 'Machine Vitals & <span class="ed-nw">7-day</span> local history',
          text: 'A lightweight sampler tracks OS memory pressure (calm, elevated, critical), per-core CPU, disk and inode usage, container throttling, and open-file limits, keeping 7 days of local history on the Machine. Open Resources on a session to see the CPU and memory its agent and tools use right now, and turn on CPU and Memory in Sessions to compare those readings across machines.',
          pic: {
            real: 'machines-settings.hero',
            crop: [592, 872, 1699, 678],
            alt: 'Machine health: live CPU, memory and disk vitals beside Guard, which lists what it would stop first.',
          },
        },
        {
          id: 'widgets',
          label: 'Widgets',
          icon: 'apps',
          title: 'Composable widgets & sparkline columns',
          text: 'Add App vitals, Metric, Slowest routes, and 10 Machine widgets to Home, Projects, or Work Boards, and toggle inline 24 h Requests sparklines and Open issues via ⋯ Columns on Services and Monitoring.',
          pic: {
            pair: [
              { r11: 'monitoring/app-widgets', size: [2160, 482], crop: [12, 23, 1058, 446], alt: 'App vitals widget for Rye & Co.: 99.9% of requests worked, with requests, p95 and errors, each with its sparkline.' },
              { r11: 'monitoring/app-widgets', size: [2160, 482], crop: [1091, 23, 1058, 446], alt: 'Metric widget: p95 request time over the last 24 hours, at 157 ms.' },
            ],
          },
        },
      ],
    },

    {
      type: 'seat',
      id: 'privacy-boundary',
      title: 'Raw traces, logs and stack traces stay on your own collector.',
      lede: 'We built Monitoring so you never have to trade end-to-end encryption for production visibility.',
      people: [
        { kind: 'person', id: 'you@happier', label: 'You', sub: 'Owns the collector' },
        { kind: 'person', id: 'maya@rye', label: 'Maya', sub: 'A teammate with read access' },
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
      type: 'ecosystem',
      id: 'ecosystem',
      title: 'Works with what you already watch.',
      lede: 'Your apps, your existing monitors, and every alert channel your team uses.',
      groups: [
        {
          label: 'Your apps and monitors',
          items: [
            { mark: 'opentelemetry', label: 'OpenTelemetry' }, { mark: 'uptimekuma', label: 'Uptime Kuma' }, { icon: 'target', label: 'Gatus' }, { mark: 'sentry', label: 'Sentry' }, { mark: 'posthog', label: 'PostHog' },
            { icon: 'gauge', label: 'Prometheus' }, { icon: 'apps', label: 'Grafana' }, { mark: 'docker', label: 'Docker' }, { mark: 'vercel', label: 'Vercel' }, { mark: 'cloudflare', label: 'Cloudflare Workers' },
          ],
        },
        {
          label: 'Where you are told',
          items: [
            { mark: 'slack', label: 'Slack' }, { mark: 'discord', label: 'Discord' }, { mark: 'telegram', label: 'Telegram' }, { mark: 'email', label: 'Email' }, { mark: 'ntfy', label: 'ntfy' },
            { mark: 'msteams', label: 'Microsoft Teams' }, { mark: 'mattermost', label: 'Mattermost' }, { icon: 'bell', label: 'Gotify' }, { icon: 'bell', label: 'Pushover' }, { icon: 'workflow', label: 'Webhooks' },
          ],
        },
      ],
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything in Monitoring.',
      lede: 'Checks, alerts, errors and machine health, on hardware you own. Pick one to jump to how it works.',
      items: [
        { icon: 'pulse', title: 'Monitoring status board', text: 'Your failing checks lead under Needs you. See the latest saved check results your teammates publish for shared Environments.', href: '#uptime-checks' },
        { icon: 'check', title: 'Five kinds of health check', text: 'HTTP, certificate, TCP, DNS and heartbeat checks, plus Key flow checks on real traffic from Telemetry.', href: '#checks' },
        { icon: 'target', title: 'Uptime Kuma & Gatus adapters', text: 'Keep your existing external monitors. Their alerts arrive through a private link, stand beside your own checks and go straight into Happier Inbox.', href: '#uptime-checks' },
        { icon: 'search', title: 'Check detail forensics & Check now', text: 'A check’s page has its last 60 results as bars, a 5-fact strip, a response curve, a 30-day calendar, and Check now for when you don’t want to wait.', href: '#incident-loop' },
        { icon: 'server', title: 'Telemetry on your own collector', text: 'Traces, logs, queries and metrics from your apps, kept on one of your Machines. See the Telemetry page.', href: '/features/telemetry' },
        { icon: 'cloud', title: 'Own servers, Vercel and Cloudflare', text: 'Apps send OpenTelemetry over a private network or the collector’s HTTPS domain, with a token.', href: '#otlp-collector' },
        { icon: 'rocket', title: 'Post-deploy regression checks', text: 'Automatically compare live vs previous release latency and error rates 30 minutes after deploy.', href: '#regressions-llm' },
        { icon: 'gauge', title: 'App LLM cost accounting', text: 'Track what your app’s own AI calls cost per route and release, shown beside agent usage and never mixed into it.', href: '/features/telemetry' },
        { icon: 'agent', title: 'One Inbox item per outage → Investigate', text: 'Production alerts go to Needs you; tap Investigate to hand relevant logs and traces to an agent.', href: '#vantage-trace' },
        { icon: 'issue', title: 'Native backend & browser exceptions', text: 'Route OTel exceptions and same-origin JS browser errors straight to PRs & Issues, zero leaked tokens.', href: '#ops-tabs' },
        { icon: 'review', title: 'Sentry & PostHog built in', text: 'Inspect stack traces, occurrences, and affected sessions beside native exceptions.', href: '#ops-tabs' },
        { icon: 'bell', title: '9 off-app alert channels & Quiet Hours', text: 'Slack, Discord, Email, Telegram, ntfy, Teams, Mattermost, Gotify, Pushover, webhooks, and push.', href: '#alerts' },
        { icon: 'machines', title: 'Machine Vitals & 7-day local history', text: 'OS memory pressure, per-core CPU, disk/inodes, cgroup throttling, offline alerts, and live per-session CPU and memory.', href: '#ops-tabs' },
        { icon: 'lock', title: 'Opt-in Memory Guard', text: 'Stops idle browsers, unused dev servers, and idle sessions on sustained OS memory pressure, fully reversible.', href: '#memory-guard' },
        { icon: 'apps', title: 'Widgets & inline sparkline columns', text: 'Pin App vitals, Slowest routes, and 10 Machine widgets, or toggle 24 h sparklines on tables.', href: '#ops-tabs' },
        { icon: 'homes', title: 'Self-hosted Home Prometheus & Grafana', text: 'Prometheus metrics, 4 prebuilt Grafana dashboards, 8 Alertmanager rules, and happier doctor.', href: '#under-the-hood' },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'Connected to the rest of Happier.',
      items: [
        { icon: 'capture', title: 'Telemetry for your apps', text: 'Endpoints, traces, logs, queries and model calls from your apps, kept on your machine.', href: '/features/telemetry' },
        { icon: 'database', title: 'Catch N+1 queries locally', text: 'Capture Postgres queries and traces from your dev worktree before they reach production.', href: '/features/telemetry' },
        { icon: 'rocket', title: 'Project Readiness widget', text: 'See deploy and health readiness right on your Project overview.', href: '/features/deployments' },
        { icon: 'clock', title: 'Backup failure & missed alerts', text: 'Catch failed or skipped nightly database backups in the same Inbox.', href: '/features/databases' },
        { icon: 'workflow', title: 'Workflows on health & exceptions', text: 'Trigger custom diagnosis or notification Workflows from any outage.', href: '/features/workflows' },
        { icon: 'plug', title: 'Any program on a port', text: 'No systemd, no container? If it listens on a port, you can watch it like a service: there, gone, or nobody can tell.', href: '/features/servers#services-logs' },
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
      title: 'What runs on your machine.<br>And how to script it.',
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
          claim: 'Prometheus, four Grafana dashboards, eight alert rules',
          body: 'Included when you host Happier yourself: Prometheus metrics, four Grafana dashboards and ten ready-made alert rules.',
          specs: [
            ['Setup', 'One Docker Compose file starts the whole stack'],
            ['Metrics', 'Turn on one setting to publish them'],
            ['Dashboards', 'API, live connections, presence, and server and database load'],
            ['Alerts', 'Eight rules, ready to use'],
          ],
          code: GRAFANA_PACK_CODE,
          cap: 'Built-in monitoring for self-hosted Happier Home servers.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Monitoring',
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
          'No, Happier already ships a Prometheus setup with 4 Grafana dashboards and 8 Alertmanager rules specifically for monitoring your self-hosted Happier Home.',
        ],
      ],
    },
  ],

  close: {
    title: 'Sleep. Something is watching.',
    text: 'Watch your services from the machines you choose. Join the 0.3 alpha for early access to Monitoring, machine-local OTLP telemetry, Investigate, and #0-3-alpha on Discord.',
    gaTitle: 'Sleep. Something is watching.',
    gaText: 'Watch your services from the machines you choose. Install Happier on your machines for Monitoring, machine-local OTLP telemetry, and Investigate.',
  },
};
