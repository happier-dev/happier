// Deployments: ship to platforms and to your own servers, and run it all from one place. A live scene opens each chapter
// (../scenes/deployments); the real screenshots, details and facts follow it. "Describe your app" is one chapter, for people without code.
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme } from '../engines/runtime.ts';
import { journeyHTML, journeyShot, mountJourney, SHIP_STOPS } from '../engines/ship-journey.js';
import { facts } from '../scenes/markup.js';
import * as bus from '../scenes/deployments/bus.js';
import * as boot from '../scenes/deployments/boot.js';
import * as cables from '../scenes/deployments/cables.js';
import * as cloud from '../scenes/deployments/cloud.js';
import * as data from '../scenes/deployments/data.js';
import * as describe from '../scenes/deployments/describe.js';
import * as field from '../scenes/deployments/field.js';
import * as job from '../scenes/deployments/job.js';
import * as kit from '../scenes/deployments/kit.js';
import * as launch from '../scenes/deployments/launch.js';
import * as previews from '../scenes/deployments/previews.js';
import * as road from '../scenes/deployments/road.js';
import * as watch from '../scenes/deployments/watch.js';
import { BACKUPS, CODE_HOSTS, DATABASES, DEPLOY_TARGETS, wallOf } from '../engines/works-with.js';

const PLATFORM_ENV = { r11: 'deployments/platform-env', size: [2880, 1880] };
const DOMAINS_TLS = { r11: 'deployments/domains-tls', size: [2880, 1880] };

const D5D_PR = { lab: 'deployments/d5d-pr', size: [2880, 1880] };
const ADDAPP_CATALOG = { lab: 'deployments/addapp-catalog', size: [2880, 1880] };
const D2D_HISTORY = { lab: 'deployments/d2d-history', size: [2880, 1880] };

/** The shared journey's real screens, cropped to one shape (1.59) for this page: the part each step is about, at a size you can read. */
const JOURNEY_PICS = {
  describe: { lab: 'deployments/newapp-describe', size: [2880, 1880], crop: [1156, 438, 1264, 796], alt: 'Describe your app: an order page for a bakery, Rye & Co., with pickup tomorrow, online payment and an email confirmation; the code lives in a private GitHub repository and Claude builds it on a MacBook Pro.' },
  setup: { real: 'deploy-suggested-setups', size: [1600, 1000], density: 1, crop: [358, 292, 936, 589], mcrop: [376, 300, 530, 590], alt: 'Three setups for a bakery website with a seasonal menu and a preorder form: Simple preorder site, recommended and selected, starts from a static website on Vercel with no database; Managed ordering app, Next.js on Railway with Postgres; Self-hosted ordering app, Node.js on your own server with SQLite.' },
  build: { lab: 'deployments/newapp-building', size: [2880, 1880], crop: [716, 584, 1296, 816], mcrop: [720, 1104, 656, 296], alt: 'Claude builds the bakery’s order page from the starter: it reads happier.json, edits and creates the pages, writes the confirmation email and runs pnpm dev, ready on localhost:3000.' },
  preview: { ...D5D_PR, crop: [1144, 284, 1488, 936], mcrop: [1148, 738, 812, 274], alt: 'Pull request #142: all 5 checks passed, and its preview at pr-142.preview.happier.dev on vps-1 is passing its health check; every push redeploys it, and it is removed when #142 closes.' },
  production: { lab: 'deployments/agent-deploy-noid', size: [2880, 1880], crop: [972, 916, 1531, 964], mcrop: [1005, 960, 1460, 600], alt: 'Publish main to Production: code main at 4c1e9a2, to rye-orders Production, secrets STRIPE_SECRET_KEY and RESEND_API_KEY by name only, address rye-orders.vercel.app, no downtime; Deny or Allow once.' },
  live: { lab: 'deployments/agent-live-noid', size: [2880, 1880], crop: [950, 578, 1587, 998], mcrop: [1010, 770, 1470, 640], alt: 'Publish main to Production, allowed by you; then It is live, the bakery order page at rye-orders.vercel.app with Copy and Open, and an offer to set up orders.ryeandco.com.' },
};
const JOURNEY = SHIP_STOPS.map((stop) => ({ ...stop, vis: () => journeyShot(JOURNEY_PICS[stop.id]) }));

const paintIcons = (root) => root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
  const size = +c.dataset.size;
  paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: size < 40 ? 1.8 : 2.4, depth: 0.9, accent: 0.5 });
});

/* ── 7. Under the Hood (4 ledger rows with real CLI/config/UI proofs) ────────────────────────────────────────────────── */
const CLI_PROOF = {
  title: 'Terminal · CLI & GitHub Actions',
  copy: 'happier actions get deployments.deploy --github-actions --environment env_prod',
  html: `<span class="c-dim"># Typed deployments.* Actions from CLI, MCP, or agents</span>
<span class="c-sun">$</span> happier deployments deploy --environment env_staging
<span class="c-sun">$</span> happier deployments promote --from env_staging --to env_prod
<span class="c-sun">$</span> happier deployments rollback --environment env_prod --to #36

<span class="c-dim"># Generate a GitHub Actions step with a single-Environment token</span>
<span class="c-sun">$</span> happier actions get deployments.deploy \\
    --github-actions --environment env_prod`,
};

const SECRETS_PROOF = {
  title: 'Saved Secrets · zero-leak boundary',
  html: `<span class="c-dim"># Agents & Auto-mode suggestions receive names + boolean only</span>
{
  <span class="c-sun">"variables"</span>: [
    { <span class="c-sun">"name"</span>: "DATABASE_URL",       <span class="c-sun">"secret"</span>: true,  <span class="c-sun">"phase"</span>: "runtime" },
    { <span class="c-sun">"name"</span>: "STRIPE_SECRET_KEY",  <span class="c-sun">"secret"</span>: true,  <span class="c-sun">"phase"</span>: "runtime" },
    { <span class="c-sun">"name"</span>: "PUBLIC_API_ORIGIN",  <span class="c-sun">"secret"</span>: false, <span class="c-sun">"phase"</span>: "both" }
  ]
}
<span class="c-dim"># Raw values stay E2EE and seal to the Machine, or Happier's key service, that sends them.</span>
<span class="c-dim"># Fork PR previews: off by default · per-SHA approval · 0 prod secrets.</span>`,
};

const PERMS_PROOF = {
  title: 'Environment · Deployers & Approvals',
  html: `<span class="c-sun">Environment</span>  Production (api.happier.dev)
<span class="c-sun">Deployers</span>    managers | members | chosen

<span class="c-dim"># Per-surface Action approval rules</span>
UI     <span class="c-sun">Ask first</span>   Confirm before Production deploy
Agent  <span class="c-sun">Ask first</span>   Agent builds &amp; verifies preview only
MCP    <span class="c-sun">Ask first</span>   Explicit tap required
CLI    <span class="c-sun">Scoped</span>      Single-Environment API token

<span class="c-dim"># Pricing facts: declared target manifests ("as of date · source")</span>`,
};

export default {
  docs: 'https://docs.happier.dev/extras/deploy-an-app',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes', 'shared-access'],

  hero: {
    layout: 'center',
    title: 'Deploy anywhere.<br>Run it all from here.',
    lede: 'Ship to Vercel, Cloudflare, Railway or your own servers. Connect your database, add your domain and watch it run, with your agents at every step.',
    scene: road.html,
    mount: road.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'ecosystem',
      title: 'Deploy it where you want.',
      lede: 'On the platforms you already use or a server of your own, with your databases, your backups and your code hosts.',
      groups: [
        {
          label: 'Deploy to',
          items: wallOf(DEPLOY_TARGETS),
        },
        {
          label: 'Databases',
          items: wallOf(DATABASES),
        },
        {
          label: 'Backups',
          items: wallOf(BACKUPS),
        },
        {
          label: 'Code and agents',
          items: [
            ...wallOf(CODE_HOSTS),
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'antigravity', label: 'Antigravity' },
            { mark: 'opencode', label: 'OpenCode' },
          ],
        },
      ],
    },

    {
      type: 'spotlights',
      id: 'multi-target-more',
      label: 'One screen for all of it',
      items: [
        {
          id: 'multi-target',
          wide: true,
          title: 'One screen for all of it.',
          text: 'Your Docker servers, Vercel, Cloudflare Workers and Pages, and Railway sit side by side. Every place your app runs has the same six tabs: overview, history, variables, domains, permissions and settings. There is no Happier format to learn, so nothing locks you in. Previews, promotion, backups and rollback follow what each place supports.',
          points: [
            '<strong>Every release leaves a receipt</strong>: the commit, the image, who pressed deploy and the full logs, in one history.',
            '<strong>It ships while your laptop sleeps</strong>: Vercel, Cloudflare and Railway deploy from your Home. Compose apps deploy on the server you chose.',
            '<strong>One app on several servers</strong>: pick the servers, and follow health and rollback for each one.',
            '<strong>Adjust live copies</strong>: set a fixed count or let each server adjust an eligible Compose service within your range based on CPU usage. See how many copies are running and when that changed.',
            '<strong>Every project in one overview</strong>: see all your running apps, on every machine and platform.',
            '<strong>Your plan, next to the price</strong>: connected Vercel and Cloudflare accounts show your own plan, with dated plan facts.',
          ],
          pic: {
            ...PLATFORM_ENV,
            crop: [716, 254, 2056, 1050],
            mcrop: [716, 254, 616, 674],
            alt: 'Six-tab Environment screen showing Vercel Production, own-server Docker Compose Production API and Staging, Cloudflare Docs, and PR Previews in one workspace.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'cloud',
      title: 'Turn any server into your own cloud.',
      lede: 'Rent a small one or use the computer under your desk. Your apps, databases and tools move in, each with its own address and HTTPS.',
      html: `${cloud.html}<p class="ed-more"><a href="/features/servers">More on Servers <span aria-hidden="true">→</span></a></p>`,
      mount: cloud.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'what-runs',
      title: 'Somebody else built it.<br>You see how.',
      lede: 'What runs in your app opens as a map: every address leads to the service it reaches, every disk to the one that keeps its data there. Press anything to open&nbsp;it.',
      html: cables.html + facts([
        ['Only what is really set up', 'The map draws the links your app declares. It doesn’t guess any.'],
        ['Every thing opens', 'Press an address, a service, a disk or a database, and you are on its own page.'],
        ['A map or a list', 'Change over with one press. On your phone, the list comes first.'],
        ['Several at once', 'In the list, choose some services and restart them together. Each one says how it went.'],
      ]),
      mount: cables.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'app-catalog-more',
      label: 'Run it yourself, without the evening of setup',
      items: [
        {
          id: 'app-catalog',
          flip: true,
          title: 'Run it yourself, without the evening of setup.',
          text: 'Pick PostgreSQL, MySQL, MariaDB, MongoDB, Redis, pgweb, Adminer, Coder or the telemetry collector from the catalog. Take a template from the Coolify and Dokploy communities, paste any Compose file, or run any Docker image.',
          points: [
            '<strong>Nothing hidden</strong>: read every password, disk and address before a single container starts.',
            '<strong>Kept fresh</strong>: see when a newer version is out, and get a clear “create your admin now” for apps that need one.',
            '<strong>Already running something?</strong> Take over a Compose app on your server without rebuilding it.',
          ],
          pic: {
            ...ADDAPP_CATALOG,
            crop: [828, 410, 1300, 1042],
            mcrop: [828, 410, 660, 520],
            alt: 'The app catalog: Happier picks such as Uptime Kuma, Plausible Analytics, n8n and Postgres 17, and community templates such as Listmonk, Vaultwarden, Gitea and Metabase, each with a line on what it does.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'folder',
      title: 'No repository.<br>Just the folder.',
      lede: 'An agent made a page for the summer party? Pick the folder and put it on Vercel or Cloudflare Pages. You see what goes up and what stays behind&nbsp;first.',
      html: boot.html + facts([
        ['No Git, no setup', 'Choose a folder on a computer of yours. Vercel or Cloudflare Pages takes the files as they are.'],
        ['You look before it goes', 'How many files, how large, and everything that is left out, before you press Deploy.'],
        ['Private things stay home', 'Environment files, Git’s own data, installed packages, ignored files and links to other places are skipped.'],
        ['It goes live at once', 'Changed something? Deploy again and check the new copy. For branches and previews, connect a repository.'],
      ]),
      mount: boot.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'railpack-grade',
      title: 'No Dockerfile? No problem.',
      lede: 'Drop in a bare repo and open a live link before you touch DNS. Happier reads your code, builds it with Railpack and gives it a temporary HTTPS address.',
      html: kit.html + facts([
        ['It finds out by itself', 'The framework (Next.js), the start command (<code>next start</code>) and the port (3000) were found in the repo. Wrong guess? Override any hint before you deploy.'],
        ['See how safe the server is', 'It gets a grade from A to F. Here hetzner-fsn1 has grade C, with 2 things to fix: 6 updates waiting, none for security, and a restart to finish updating.'],
        ['Fix it in place', 'Every fix is one review away. Install now, and nothing else changes. Restart, and Happier checks nothing is running there first. It shows in Activity.'],
        ['What it looks at', 'Root can’t sign in over SSH, SSH doesn’t accept passwords, no private service is open to anyone, a firewall is in place and agents run isolated. A check Happier couldn’t read says “Not checked”, it never counts as a pass.'],
      ]),
      mount: kit.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'data',
      title: 'Your database comes along.<br>So does every night.',
      lede: 'Run one on your server or connect Neon, Supabase or Railway. Back it up on your schedule, encrypted, and go back to any night you kept.',
      html: `${data.html}<p class="ed-more"><a href="/features/databases">More on Databases <span aria-hidden="true">→</span></a></p>`,
      mount: data.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'previews',
      title: 'Every pull request, already running.',
      lede: 'Open a change on your phone before you merge it. Each one has its own address, and it’s gone when you’re done.',
      html: previews.html,
      mount: previews.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'previews-rollback-more',
      label: 'Try it before it’s real',
      items: [
        {
          id: 'previews-rollback',
          flip: false,
          title: 'Try it before it’s real.',
          text: 'Give each pull request its own database branch on your own server or in a linked Vercel project. Your own server can also give each preview its own address, health check, and empty database. Happier cleans up what it created when the pull request closes. Cloudflare Pages previews still show up in the pull request.',
          points: [
            '<strong>Promote what you tested</strong>: move a release from staging to production without building it again.',
            '<strong>Go back in one step</strong>: open the history and return to any release you kept. <a href="/features/feature-flags#back">Or take back only the new part</a>',
            '<strong>Safe with strangers</strong>: changes from a fork stay off until you approve each commit, and never get production secrets.',
          ],
          pic: {
            ...D5D_PR,
            crop: [1144, 284, 1488, 936],
            mcrop: [1148, 738, 812, 274],
            alt: 'Pull request #142 with a live preview URL (pr-142.preview.happier.dev), passing health check, and automatic cleanup on close, alongside a fork PR awaiting approval.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'who-may-deploy',
      title: 'You say who may press.<br>One computer&nbsp;drives.',
      lede: 'Say who may put a version online, for each environment. They press Deploy, and the computer that has the keys does&nbsp;it.',
      html: `${bus.html}${facts([
        ['Three choices', 'Project managers, everyone in the project, or chosen people and groups. Each environment has its own.'],
        ['What it includes', 'Deploy, roll back and answer an agent that asks. Changing what runs there stays with the managers.'],
        ['The keys stay on board', 'The app’s secrets are sealed for the computer that deploys. People see their names, on every device.'],
        ['On Vercel or Cloudflare', 'Share that account with your Team first. A personal one only deploys for the person who linked it. <a href="/features/shared-access#deployments">Deploying without the key</a>'],
      ])}`,
      mount: bus.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'agents',
      title: 'An agent at every step.<br>You at the one that counts.',
      lede: 'They write the setup, try the preview, read the logs and keep watch. Production waits for you.',
      html: launch.html + facts([
        ['22:04, Claude writes the setup', 'No Dockerfile? It writes one, adds a health check and opens a pull request.'],
        ['22:19, Codex tries the preview', 'It builds the app, opens the page and orders a loaf.'],
        ['22:26, Antigravity reads the logs', 'Two warnings, both known. Nothing in the way.'],
        ['22:41, Claude stays and watches', 'It compares the new version with the last one and tells you if anything changed.'],
      ]),
      mount: launch.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'watch',
      title: 'When it breaks,<br>the fix is already there.',
      lede: 'Happier checks your app around the clock. An agent finds out what changed, and you choose: go back, or ship the fix.',
      html: `${watch.html}<p class="ed-more"><a href="/features/monitoring">More on Monitoring <span aria-hidden="true">→</span></a><a href="/features/telemetry">More on Telemetry <span aria-hidden="true">→</span></a></p>`,
      mount: watch.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'copies',
      title: 'When it gets busy,<br>there’s more of it.',
      lede: 'Run several copies of your app side by side. Happier adds some when there is a rush and takes them away afterwards, between two numbers you&nbsp;set.',
      html: `${field.html}${facts([
        ['A range, or always the same', 'On your own servers, each one decides within your two numbers by how hard its processor works. Or set one fixed number.'],
        ['You see what happened', 'How many copies are running, and when that changed. <a href="/use-cases/launch-day">Follow one launch, from nine to eight</a>'],
        ['For apps, not for databases', 'A website or an API can run many times over. Whatever keeps the data stays one.'],
        ['Be back soon', 'One switch puts a maintenance page on your app’s own addresses, and takes it off again.'],
      ])}<p class="ed-more"><a href="/features/feature-flags">Show something to a few visitors first <span aria-hidden="true">→</span></a></p>`,
      mount: field.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'ops-tabs',
      title: 'And the parts nobody likes setting up.',
      lede: 'Your own address with HTTPS, secrets agents never read, backups you can restore, and an agent that writes the deploy setup for you.',
      html: job.html,
      mount: job.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'ops-proof',
      label: 'It says exactly what to change',
      items: [
        {
          id: 'domains',
          flip: true,
          title: 'It says exactly what to change.',
          text: 'Happier checks your DNS records and tells you which one is wrong, where it points and what to put there instead. When a platform like Vercel asks for DNS records, Happier can add them for you in Cloudflare or Amazon Route 53.',
          points: [
            '<strong>Three checks for every address</strong>: how traffic gets to your app, what DNS says, and whether the certificate is there.',
            '<strong>Built in</strong>: redirects, path routing, password protection and wildcards.',
            '<strong>Careful with what’s there</strong>: if another record already uses the name, Happier leaves it alone and tells you what to change.',
          ],
          pic: {
            ...DOMAINS_TLS,
            crop: [1404, 816, 1304, 860],
            mcrop: [1464, 1158, 1244, 518],
            alt: 'Domains of the Production API: api.happier.dev through Caddy with a valid certificate, status.happier.dev through a Cloudflare Tunnel, and shop.happier.dev, whose DNS points to an old address, with the exact A and AAAA records to set.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'journey',
      title: 'No code yet?<br>Start with a sentence.',
      lede: 'Say what you want to build. Happier suggests setups it has checked, an agent builds the app in front of you, and nothing goes live until you say so.',
      html: journeyHTML('journey', JOURNEY, 'From idea to live app'),
      mount: (sec) => mountJourney(sec, JOURNEY, {
        gate: 'Paused at Production: it waits for your approval.',
        end: 'Live. Previews ship on every push; Production waited for you.',
      }),
    },

    {
      type: 'custom',
      id: 'describe-app-more',
      label: 'It asks before it guesses',
      html: `<article class="ed-spot" id="describe-app"><div class="ed-spot__text"><h3>It asks before it guesses.</h3><p>Tell Happier what you want in plain words. It looks at your starters, the app catalog, the platforms you connected and the computers that are online, asks what it needs to know, and gives you up to three setups it has checked, with real plan facts and their dates.</p>
        <ul class="ed-spot__pts"><li><strong>From words to code</strong>: choose a setup, and an agent creates the repository, builds the app, tests it and shows you a preview.</li><li><strong>Already have the code?</strong> A repository, a Docker image, a Compose file or a catalog app goes straight to deploy.</li><li><strong>Works in any session</strong>: ask the agent you’re talking to. It knows how to deploy, and how to find out why a release failed.</li></ul></div>${describe.html}</article>`,
      mount: describe.mount,
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything in Deployments.',
      lede: 'Pick one to jump to how it works.',
      items: [
        { icon: 'cloud', href: '#multi-target', title: 'Your servers, Vercel, Cloudflare and Railway', text: 'Docker Compose, single images and hosted platforms, all managed the same way.' },
        { icon: 'apps', href: '#multi-target', title: 'Six tabs for every environment', text: 'Overview, history, variables, domains, permissions and settings, with a receipt for every deploy.' },
        { icon: 'server', href: '#multi-target', title: 'One app on several servers', text: 'Pick the servers. Health and rollback are tracked for each of them.' },
        { icon: 'folder', href: '#folder', title: 'A folder, without Git', text: 'Put a folder on Vercel or Cloudflare Pages. Check how many files go, how large they are and what stays behind.' },
        { icon: 'branch', href: '#what-runs', title: 'A map of what runs', text: 'Which address leads to which service, and which disk belongs to it. Press anything to open it.' },
        { icon: 'pulse', href: '#copies', title: 'More copies in a rush', text: 'Several copies of one app, a fixed number or a range you set, by how busy each server is.' },
        { icon: 'check', href: '#copies', title: 'Maintenance page', text: 'Tell visitors you’ll be back soon, on all addresses of an app on your own servers, with one switch.' },
        { icon: 'branch', href: '#previews-rollback', title: 'Pull request previews', text: 'Previews on your own server clean up after themselves. Vercel and Cloudflare Pages previews open from their pull request.' },
        { icon: 'check', href: '#previews-rollback', title: 'Promote and roll back', text: 'Move a tested staging build to production, or return to any release you kept.' },
        { icon: 'cube', href: '#app-catalog', title: 'Self-hosted app catalog', text: 'PostgreSQL, Redis, MongoDB, Coder, and community templates from Coolify and Dokploy, on any VPS.' },
        { icon: 'browser', href: '#ops-tabs', title: 'Custom domains with automatic HTTPS', text: 'Addresses, redirects, path routing, password protection and wildcards, with certificates from Caddy.' },
        { icon: 'lock', href: '#ops-tabs', title: 'Cloudflare Tunnel, no open ports', text: 'Put a private server online over HTTPS without opening ports 80 or 443.' },
        { icon: 'key', href: '#ops-tabs', title: 'Secrets agents never see', text: 'Use encrypted secrets for builds, running apps and migrations. Agents see the name, never the value.' },
        { icon: 'database', href: '#data', title: 'Databases, self-hosted or managed', text: 'Run PostgreSQL or Redis on your server, or link Neon, Supabase (pooled and direct URLs) or Railway (PostgreSQL and MySQL).' },
        { icon: 'server', href: '#data', title: 'Verified backups for your own PostgreSQL', text: 'Encrypted and checked, to R2, B2, Wasabi, Hetzner Object Storage, SFTP or another machine.' },
        { icon: 'lock', href: '#ops-tabs', title: 'Happier Backup Vault', text: 'Back up to your own space on Backblaze B2 with a short-lived access key. The backup password stays on your machine, and after the first backup the app reminds you to save the recovery phrase. If a subscription lapses, your backups stay readable for 30 days.' },
        { icon: 'pulse', href: '#ops-tabs', title: 'Production telemetry', text: 'Traces, logs, metrics, errors and the cost of your app’s AI calls on Linux with Docker. Errors arrive in PRs & Issues.' },
        { icon: 'file', href: '#ops-tabs', title: 'An agent prepares the repository', text: 'Claude Code, Codex or Antigravity opens a pull request with your Dockerfile, compose.yaml and health check.' },
        { icon: 'terminal', href: '#under-the-hood', title: 'GitHub Actions and Git triggers', text: 'Generate a GitHub Actions step with a token for one environment, or deploy on every push, even while your computer is off.' },
        { icon: 'team', href: '#under-the-hood', title: 'Who may deploy', text: 'Managers, members or the people you choose, for each environment, with approvals for each action.' },
        { icon: 'rocket', href: '#journey', title: 'Describe your app', text: 'Say what you want in plain words and get up to three checked setups, with dated plan facts.' },
        { icon: 'agent', href: '#describe-app', title: 'Deploy from any session', text: 'Ask any coding agent to build, to deploy, or to find out why a release failed.' },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'Small things that save an evening.',
      items: [
        { icon: 'database', href: '/features/databases', title: 'Move a database out', text: 'Take a database out of a Compose app and give it its own environment, without rebuilding.' },
        { icon: 'apps', title: 'Duplicate an environment', text: 'Copy one with fresh secrets, or restore a verified PostgreSQL backup into the copy, within the same project.' },
        { icon: 'cube', title: 'Starters and import', text: 'Begin with a static website, an Expo app or a Coder workspace, or bring a setup you have. You see why a place is recommended, what is missing, and can pick up where you stopped.' },
        { icon: 'branch', title: 'The code host that fits', text: 'You only see GitHub, GitLab, Bitbucket and Azure DevOps options that work with the place you picked.' },
        { icon: 'agent', title: 'When no agent is ready', text: 'See why, also after a usage limit. Switch to another agent on the spot and try again.' },
        { icon: 'workflow', href: '/features/workflows', title: 'Workflows after a deploy', text: 'Run smoke tests, send a message or clear a cache after any deploy.' },
        { icon: 'bell', href: '/features/channels', title: 'Alerts where you are', text: 'Failures and recoveries arrive in Slack, Discord, Telegram, email or ntfy.' },
        { icon: 'team', href: '/features/teams', title: 'Deployers per environment', text: 'Keep production for managers, members or the teammates you choose.' },
        { icon: 'terminal', href: '/features/workflows', title: 'A ready-made GitHub Actions step', text: 'Paste it into your workflow. Its token opens one environment and nothing else.' },
        { icon: 'sliders', title: 'Variables without a computer', text: 'Change them on Vercel, Railway or Cloudflare from your phone, while every computer of yours is off.' },
        { icon: 'key', title: 'Private images', text: 'If a registry refuses the image, sign in right there, and the deploy starts again.' },
        { icon: 'check', title: 'Cancel and clean up', text: 'Stop a deploy that is running, or remove an environment together with its domains.' },
        { icon: 'server', href: '/features/servers', title: 'Create and protect servers', text: 'Need a server first? Create, secure and manage Linux servers in Servers.' },
        { icon: 'pulse', href: '/features/monitoring', title: 'Uptime for everything', text: 'Uptime bars, certificates and heartbeats for every host, in Monitoring.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'For the people who read the docs first.',
      rows: [
        {
          title: 'CLI, Agent & GitHub Actions parity',
          claim: 'Every deploy button is also a CLI and agent command',
          body: 'Every UI deploy button is a typed deploy Action callable from CLI, MCP, and coding agents under your exact approval policy.',
          specs: [
            ['CLI', '<code>happier deployments deploy | promote | rollback | restart | cancel | teardown</code>'],
            ['CI generator', '<code>happier actions get deployments.deploy --github-actions --environment &lt;id&gt;</code>'],
            ['Scoped token', 'API token restricted to one Environment'],
            ['Skill', 'The built-in <code>happier:deploy</code> skill works in any agent Session'],
          ],
          code: CLI_PROOF,
          cap: 'Typed CLI Actions and single-Environment GitHub Actions generation.',
        },
        {
          title: 'E2EE Saved Secrets & zero-leak suggestions',
          claim: 'Secret values stay end-to-end encrypted and are sealed for each deploy',
          body: 'Secret values stay end-to-end encrypted. They are sealed for the Machine that deploys or, when you deploy without a computer on Happier Cloud, for Happier’s key service. Auto-mode suggestion runs receive variable names and a secret flag only, never values.',
          specs: [
            ['Phases', 'Bind per build, runtime, or migration phase'],
            ['Reveal', 'People-only in app, recorded in device activity'],
            ['Suggestion input', 'Variable names and whether each is secret, never values'],
            ['Fork previews', 'Off by default; approve each commit; no production secrets'],
          ],
          code: SECRETS_PROOF,
          cap: 'Saved Secrets are sealed for the Machine or key service that sends them; agents only ever see variable names and references.',
        },
        {
          title: 'Immutable receipts & no double deploys',
          claim: 'Every deploy writes an immutable receipt with commit, digests, actor, and logs',
          body: 'Every deploy writes an immutable receipt with commit, digests, actor, and logs. If Happier can’t tell whether a deploy finished, it says so and waits for you instead of deploying twice.',
          specs: [
            ['Targets', 'Own Linux servers (Compose/image/folder), Vercel, Cloudflare, Railway'],
            ['Ingress', 'Caddy automatic TLS (80/443) or zero-port Cloudflare Tunnel'],
            ['Backups', 'Encrypted restic (PostgreSQL verified on S3-compatible &amp; SFTP)'],
            ['Telemetry', 'Opt-in OpenTelemetry collector (Linux Docker)'],
          ],
          pic: {
            ...D2D_HISTORY,
            crop: [1372, 612, 1368, 600],
            mcrop: [1372, 612, 770, 600],
            alt: 'Immutable deployment History receipts recording commit SHA, actor, duration, and health-check rollback.',
          },
          cap: 'Every release writes an immutable receipt with logs and one-step Rollback.',
        },
        {
          title: 'Team permissions & clear scope',
          claim: 'Deployer rules and approvals keep Production safe',
          body: 'Per-Environment deployer rules and per-surface Action approvals keep Production safe across solo and Team projects.',
          specs: [
            ['Deployers', 'Managers, members, or chosen teammates per Environment'],
            ['Surfaces', 'Independent "Ask first" / "Allowed" across UI, Agent, MCP, CLI'],
            ['Pricing facts', 'Published prices with their date and source, never guessed'],
          ],
          code: PERMS_PROOF,
          cap: 'Per-Environment deployer roles and independent per-surface Action approvals.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Deployments',
      items: [
        [
          'Can I use my own code, or do I have to describe an app?',
          'Bring your own code. Connect a repository, choose a branch and where it runs, and deploy. Docker images, Compose files and folders on a machine work too. Describing an app in words is one more way to start, for when there is no code.',
        ],
        [
          'Can I put a folder online without Git?',
          'Yes. When you deploy an app, choose Folder, then Vercel or Cloudflare Pages, and pick a folder on one of your connected computers. You see the number of files, their size and what is left out first. Ignored files, Git data, installed packages, environment files and links to other places are skipped. A folder goes straight to Production, and Deploy again sends a new copy. Branches, pull request previews and deploys on every push need a repository.',
        ],
        [
          'Do I have to leave Vercel, Cloudflare or Railway?',
          'No. Link the projects you already have and keep your accounts, plans and addresses. Happier shows them next to your own servers, with one history, one place for variables and domains, and your agents within reach.',
        ],
        [
          'Can I turn my own server into a cloud?',
          'Yes. Any Linux server with Docker can run your apps, databases and tools, whether you rent it or it stands at home. Happier sets up HTTPS, private networking, backups and updates, and grades how safe the server is. You can also create a server in your own Hetzner or DigitalOcean account.',
        ],
        [
          'What do agents do in a deployment?',
          'As much as you allow. An agent can write the Dockerfile, open the pull request, try the preview, read the logs and investigate a failure. Production asks you first by default, and you decide who may deploy each environment.',
        ],
        [
          'Which deployment targets are supported in Happier 0.3?',
          'You can deploy to your own Linux servers (Docker Compose, single Docker image + port, Machine folder, or adopted running Compose), Vercel, Cloudflare Workers &amp; Pages, and Railway, all through one Environment workflow.',
        ],
        [
          'Can an agent deploy straight to Production without asking?',
          'No. In Describe your app auto mode, coding agents build the app, create a preview Environment, and check preview health, and Production stays your step. Elsewhere, Production asks by default, and you can approve one specific trigger or CI access in advance. You also control per-Environment deployers and Ask first / Allowed rules per Action.',
        ],
        [
          'Can coding agents read our production API keys or database passwords?',
          'No. Saved Secrets are end-to-end encrypted and sealed for the Machine that deploys. When you deploy without a computer on Happier Cloud, they are sealed for Happier’s key service instead. Agents work only with secret names and references; only people can reveal or copy values inside the app, and every reveal is recorded in device activity.',
        ],
        [
          'How do PR Previews work for external fork pull requests?',
          'Manage per-PR environments under Environment Settings › Previews, including naming a database and role for managed preview data. External fork PR previews are off by default; when enabled, each new commit needs your approval and never receives production secrets.',
        ],
        [
          'Which databases support automated backups and restore?',
          'Encrypted restic logical backup, verification, and two-phase restore (with an automatic safety backup) support self-hosted PostgreSQL with S3-compatible storage (Cloudflare R2, Backblaze B2, Wasabi, Hetzner Object Storage, MinIO), SFTP, another Machine, or local disk. Self-hosted MySQL and MariaDB support logical backup and verified restore into a new private database, and volume backups cover other services on your Machine. Linked managed PostgreSQL also supports on-demand backups and in-place import; check for objects created after the backup before resuming writes, and check your provider for backup options on other managed databases.',
        ],
        [
          'Can I expose an app on a home server or private VPS without opening firewall ports?',
          'Yes. Attach a remotely managed Cloudflare Tunnel to serve your app over HTTPS with zero inbound ports open, or use Happier\'s automatic Caddy TLS when ports 80 and 443 are available.',
        ],
        [
          'Does Production Telemetry auto-instrument my application?',
          'No. Production Telemetry runs an opt-in OpenTelemetry collector on Linux Docker hosts and receives standard OTLP traces, logs, metrics, and exceptions exported by your app (you can use the editable "Add telemetry to this app" Session brief to wire it up fast).',
        ],
        [
          'Does Duplicating an Environment copy my database rows?',
          'No. Duplicate clones the Environment configuration so you can spin up a clean Staging or test copy and bind fresh secrets and data.',
        ],
        [
          'Can I switch a Cloudflare Pages project between direct upload and Git integration later?',
          'No. Cloudflare Pages keeps the source mode a project was created with. Happier shows the choice before you create it, and creates the project from a repository or an upload.',
        ],
      ],
    },
  ],

  close: {
    title: 'Your app. Your servers. Your agents.<br>One place.',
    text: 'Join the 0.3 alpha to ship to your own servers, Vercel, Cloudflare and Railway from one screen, and meet us in #0-3-alpha on Discord.',
    gaTitle: 'Your app. Your servers. Your agents.<br>One place.',
    gaText: 'Install Happier to ship to your own Linux servers, Vercel, Cloudflare and Railway, preview pull requests and watch what you run.',
  },
};
