// Telemetry: what your running app does, from the first request on your laptop to a slowdown in production, and the agent that reads it.
// Split from Monitoring and Databases because the product splits it: the bundled `happier.telemetry` plugin with its own Machine role,
// receiver and storage (packages/plugins/telemetry), the Environment page's Telemetry tab (DeploymentTelemetryPanel.tsx) and the worktree
// Dev servers capture (LocalServiceCaptureView.tsx). Whether something is up is the story of Monitoring; what visitors do, of Insights.
// A live scene opens each chapter (../scenes/telemetry); real screenshots, facts and details follow it.
// Not claimed on purpose: a telemetry tunnel (apps reach the collector over a private Docker network or a public HTTPS
// Domain; reads from your devices go through Happier's encrypted connection to the Machine), hosted storage, and
// metrics from local capture.
import { facts } from '../scenes/markup.js';
import * as ball from '../scenes/telemetry/ball.js';
import * as banana from '../scenes/telemetry/banana.js';
import * as ghost from '../scenes/telemetry/ghost.js';
import * as hippos from '../scenes/telemetry/hippos.js';
import * as marbles from '../scenes/telemetry/marbles.js';
import * as scooters from '../scenes/telemetry/scooters.js';
import * as smoke from '../scenes/telemetry/smoke.js';
import * as tab from '../scenes/telemetry/tab.js';

const CAPTURE_N1 = { r11: 'databases/capture-local-n1', size: [2880, 1880] };
const REGRESSED = { r11: 'monitoring/exception-triage-regressed', size: [2880, 1880] };
const INV_START = { lab: 'monitoring/inv-start', size: [2880, 1880] };
const TELEMETRY_PANEL = { r11: 'deployments/telemetry-panel', size: [2880, 2000] };

const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} <span aria-hidden="true">→</span></a>`).join('')}</p>`;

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
      say: 'Give the collector a private or public HTTPS domain; each app sends with its own token, checked before a single byte is read. A saved setup doesn’t prove the route works until traffic arrives: the tab says Waiting for first data until a sample arrives, then Receiving.',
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
<span class="c-sun">Another server</span>   collector private or HTTPS domain
<span class="c-sun">Vercel</span>           collector public HTTPS domain
<span class="c-sun">Cloudflare</span>       HTTPS domain + Workers destinations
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
  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'See where requests go.<br>And where they get stuck.',
    lede: 'Your apps send OpenTelemetry to a machine you own. You see slow endpoints, traces, logs, database queries, model calls and errors, in development and in production, and an agent finds the cause and proposes the fix.',
    scene: marbles.html,
    mount: marbles.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'views',
      title: 'Six ways to look<br>inside your app.',
      lede: 'Every Environment gets a Telemetry tab: endpoints, traces, logs, queries, LLM calls and metrics. The same six on desktop, web and phone.',
      html: tab.html,
      mount: tab.mount,
    },

    {
      type: 'custom',
      id: 'local-capture',
      title: 'Catch the 24 queries<br>that should be one.',
      lede: 'Turn on capture for a worktree, and Happier sees N+1 queries while you build: on your laptop, before they ship.',
      html: `${scooters.html}${facts([
        ['What it writes down', 'Each request your dev servers handle: the route, the time, the database queries it ran and the logs. Repeated queries are flagged as suspected N+1, duplicate work or a repeated query, with the code that called them.'],
        ['Stays on your machine', 'Nothing leaves your laptop. Capture is part of the worktree’s Dev servers page.'],
        ['Investigate → repair → Stats', 'Click Investigate to open a coding Session automatically with the finding and trace attached. After the approved repair, the agent checks captured queries and Database Workbench Stats to verify.'],
        ['Automate it', 'A “Database finding observed” trigger can start a workflow every time a new loop appears.'],
      ])}`,
      mount: scooters.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'telemetry-spotlights',
      label: 'One request, in the app',
      items: [
        {
          id: 'investigate',
          title: 'The slowest step stands at the top.',
          text: 'Open a request and you see where it spent its time, with its queries and the logs around it. Investigate or Send to agent hands that evidence over in one step.',
          points: [
            '<strong>Nothing to copy.</strong> A Session draft opens on the relevant checkout with the selected evidence attached.',
            '<strong>You press start.</strong> Review the brief and choose an agent to start the Session.',
          ],
          pic: {
            ...CAPTURE_N1,
            crop: [1370, 598, 1376, 772],
            mcrop: [1370, 598, 1376, 772],
            alt: 'A captured GET /checkout request on a dev server: 13 ms and 12 queries, with the slowest steps first. One query took 12 ms, 94% of the request.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'diagnose',
      title: 'A hundred errors.<br>One banana.',
      lede: 'Everybody who slips on the same bug lands in the same issue. An agent finds the cause, and if a later release brings it back, that issue opens again.',
      html: `${banana.html}${facts([
        ['Triage &amp; Regressed', 'Server exceptions arrive grouped in PRs &amp; Issues (Triage) with their stack, occurrences, requests affected and release version. If a resolved exception comes back in a later release, the same issue reopens marked Regressed.'],
        ['From the browser, too', 'Browser errors post through a route in your own app, so visitors never see your token.'],
        ['Who may close it', 'Environment members and deployers can Resolve, Reopen or Ignore directly from Triage. Guests of the shared running app can only read its issues.'],
        ['And then?', 'Native exceptions can also trigger Workflows, such as creating a linked GitHub issue after your approval.'],
      ])}`,
      mount: banana.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'exceptions',
      label: 'One issue, in the app',
      items: [
        {
          id: 'regressed',
          wide: true,
          title: 'When it started, how often, and what to do.',
          text: 'Errors stand in PRs &amp; Issues, beside your pull requests and tasks.',
          pic: {
            ...REGRESSED,
            crop: [742, 82, 2036, 1372],
            mcrop: [1590, 92, 1186, 1352],
            alt: 'PRs & Issues with one exception open, PaymentGatewayError: marked Regressed, 71 events, first seen 2 days ago, a chart of the last 7 days, and Investigate with Claude.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'usage',
      title: 'Which feature<br>eats the money?',
      lede: 'When your app asks a model, Telemetry keeps the model, the tokens and the time, and Usage shows what it cost, route by route.',
      html: `${hippos.html}${facts([
        ['“Your apps”, beside your agents', 'What your app’s AI features cost stands next to what your agents cost in Usage. The two totals are never added together.'],
        ['Your prices', 'Priced from the shared model catalog or your own prices. When a cost is not known, it says so.'],
        ['Never kept', 'The prompts and replies of your app’s model calls.'],
        ['A limit that alerts you', 'Set what your app may spend on AI, and hear about it when it’s more.'],
      ])}${more(['/features/usage-limits', 'More on Usage'])}`,
      mount: hippos.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'regressions',
      title: 'Every release races<br>the one before it.',
      lede: 'A scheduled regression comparison after every deploy: the same half hour before and after. If the new one is slower, a diagnosis Session starts by itself.',
      html: `${ghost.html}${facts([
        ['A Workflow you can edit', 'Turn on “Compare each deploy with the one before” to open an editable Workflow wired to successful deployments. It schedules a visible one-shot check after your observation window (such as 30 minutes) and compares retained p95 request time, error rate or model spend.'],
        ['You decide what “slower” means', 'Choose the service, measure, observation window and threshold that matter for your app.'],
        ['Compare when you need to', 'In Environment Telemetry or Insights, open a route or service heap chart to compare releases, see the recorded windows, and retry an inconclusive result.'],
        ['Fixed, or only quiet?', 'Check that a fixed exception really stopped. If either window has no requests, the result says “Not enough traffic” and nothing runs after it.'],
      ])}`,
      mount: ghost.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'agents-wire',
      title: 'An agent wires it up.<br>Then it proves it.',
      lede: 'Choose “Add telemetry to this app”. The agent is done when a test error from the server and one from the browser have both arrived.',
      html: `${smoke.html}${facts([
        ['It adds what your stack needs', 'The OpenTelemetry SDK, automatic instrumentation, and a route in your own app that catches browser errors.'],
        ['No token in your code', 'The brief names the variable, never its value; the app reads the token from the server’s environment at deploy.'],
        ['A brief you can change', 'Happier opens a new session with an editable brief, plain text. It’s a normal session, so Claude Code, Codex, Antigravity or any other agent can take it.'],
        ['Checked with the same views', 'The agent confirms traces and endpoints are arriving before it calls the job done.'],
      ])}`,
      mount: smoke.mount,
      bleed: true,
    },

    {
      type: 'ecosystem',
      style: 'wall',
      id: 'ecosystem',
      title: 'Any app that speaks<br>OpenTelemetry.',
      lede: 'Wherever it runs.',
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
      type: 'diagram',
      id: 'paths',
      title: 'From anywhere,<br>to a machine you own.',
      lede: 'Dev servers keep their capture on your laptop. Production apps send to a collector on one of your Machines, and you read both from any device.',
      model: paths,
    },

    {
      type: 'custom',
      id: 'privacy',
      title: 'Your logs stay home.<br>Secrets wear a mask.',
      lede: 'Requests, logs and stacks stay on a machine you own, and the collector masks the secret patterns it knows before it stores a line.',
      html: `${ball.html}${facts([
        ['Masked before it is stored', 'The collector masks known secret patterns in supported attributes and exception messages. It masks SQL values in captured queries. Keep secrets out of application logs.'],
        ['Issue summaries in your Account', 'PRs &amp; Issues keeps a summary so you can still see an issue when its collector is unavailable. Reads and summaries follow your Account encryption mode. Happier servers: no requests, no logs.'],
        ['Who reads it', 'You own the collector. A teammate reads as the Environment allows, and your agent reads to verify a fix.'],
        ['You choose how long', 'The Machine’s “keep N days” setting applies. Moving or turning off a collector deletes what it kept after you confirm.'],
      ])}`,
      mount: ball.mount,
      bleed: true,
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything in Telemetry.',
      lede: 'From the first request on your laptop to a slowdown in production. Pick one to jump to how it works.',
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
          text: 'Server and browser exceptions land in PRs &amp; Issues. Environment members and deployers can Resolve, Reopen or Ignore in Triage. Guests of the shared running app can only read its issues. A recurrence in a later release reopens the issue marked Regressed.',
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
          text: 'Private Docker network on the same Linux server, cross-Machine private routes, and public HTTPS routes for Vercel and Cloudflare.',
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
          text: 'Cookieless pageviews, sources, named funnels, and before-and-after deploy comparisons, kept by the same collector.',
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'And everything<br>around it.',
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
          text: 'Their issues sit beside native exceptions in PRs & Issues. Members can open native issues for the Environments they can view.',
        },
        {
          icon: 'gauge',
          href: '/features/usage-limits',
          title: 'Usage',
          text: 'Your app’s model calls appear as “Your apps”, apart from agent usage.',
        },
        {
          icon: 'apps',
          href: '/features/boards',
          title: 'App vitals and slowest routes on your Home',
          text: 'Add App vitals, a Metric or Slowest routes to your Home, a Project or a board, for example p95 request time over the last 24 hours. Choose Key flow to pin the latest measurement and recent results of a saved Environment check. Widgets are never added for you; you choose what earns a place.',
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
          text: 'Read captured telemetry and compare releases through typed Actions. Environment members and deployers can resolve, reopen or ignore an exception. Guests of the shared running app can only read its issues. Worktree SQL requires access to the selected database.',
        },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'Standard OpenTelemetry,<br>on your own machine.',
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
          claim: 'Same-server private network, cross-Machine private routes, and HTTPS domains',
          body: 'Apps on the collector’s own Linux Docker host use a private Docker network and relay, with Save, Rotate, Move (confirmed), Trace sampling and Off. Cross-Machine private routes and public HTTPS domains support apps on other servers, Vercel and Cloudflare Workers.',
          specs: [
            ['Same server', 'Private Docker network and relay on Linux'],
            ['Elsewhere', 'Private or public HTTPS domain on the collector'],
            ['Cloudflare', 'HTTPS domain + two destination names in Worker config'],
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
      title: 'Questions about Telemetry',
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
          'Yes, through the collector’s public HTTPS domain with a token per Environment. Cloudflare Workers also need two destination names in their observability config.',
        ],
        [
          'How is this different from Monitoring?',
          'Monitoring tells you whether things are up, from health checks and alerts. Telemetry shows what your app is doing inside: requests, queries, logs, model calls and metrics. A Key flow check connects the two by alerting on one route’s numbers.',
        ],
        [
          'Does local capture work with every database?',
          'Captured queries come through a local PostgreSQL proxy. Endpoints, traces and logs work for any dev server that sends OpenTelemetry.',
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
          'Telemetry is included in Happier 0.3. Join 0.3 Alpha for the waitlist and #0-3-alpha on Discord.',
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
