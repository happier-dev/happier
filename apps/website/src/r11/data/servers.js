// Servers: all your servers in one place, created, secured, updated and watched, with agents doing the work and you holding the keys.
// A live scene opens each chapter (../scenes/servers); the real screenshots, the demos and the facts follow it. How apps, previews
// and databases work is the story of Deployments; #ship is the one step they share.
//
// Crops are in source px (2880-wide lab frames):
//   setup-review     content column x 752–2408; Changes rows x 1077–2373, y 1186–2048; preset card x 752–2408, y 336–1164
//   monB-b1          the whole window; the Machines list starts at y 1620
//   connect-app      databases/connect-app x 882–2000, y 516–1368, with the example shop's names in place of the capture's test names
//   home-server      settings column x 1315–2474; "API and network" ends y 1130
//   machines-settings.hero (r4 real, 2880×1800 addressed) Guard pane x 1444–2240, y 1080–1566

import { facts } from '../scenes/markup.js';
import * as address from '../scenes/servers/address.js';
import * as armour from '../scenes/servers/armour.js';
import * as band from '../scenes/servers/band.js';
import * as chain from '../scenes/servers/chain.js';
import * as doorman from '../scenes/servers/doorman.js';
import * as doors from '../scenes/servers/doors.js';
import * as fleetScene from '../scenes/servers/fleet.js';
import * as goat from '../scenes/servers/goat.js';
import * as key from '../scenes/servers/key.js';
import * as logs from '../scenes/servers/logs.js';
import * as night from '../scenes/servers/night.js';
import * as pack from '../scenes/servers/pack.js';
import * as receipt from '../scenes/servers/receipt.js';
import * as restarts from '../scenes/servers/restarts.js';
import * as space from '../scenes/servers/space.js';
import * as stairs from '../scenes/servers/stairs.js';
import * as tunnel from '../scenes/servers/tunnel.js';
import * as wave from '../scenes/servers/wave.js';

const SETUP = { lab: 'servers/setup-review-ok', size: [2880, 3162] };
const APPROVALS = { lab: 'servers/approvals-setting', size: [2880, 2006] };
const CONNECT = { r11: 'servers/connect-app', size: [1118, 852] };
const HOMESRV = { r11: 'servers/home-server', size: [2880, 1880] };
// Monitoring: summary, what needs you, checks, and every Machine's CPU, memory and disk (content column, 2x frame).
const FLEET_MON = { lab: 'monitoring/monB-b1', size: [2880, 2276] };

const FEATURE = (slug) => `/features/${slug}`;
const more = (...links) => `<p class="ed-more">${links.map(([href, text]) => `<a href="${href}">${text} <span aria-hidden="true">→</span></a>`).join('')}</p>`;

export default {
  docs:'https://docs.happier.dev/self-hosting/home-administration',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Agents run your servers.<br>You hold the keys.',
    lede: 'Happier sets one up for you at Hetzner or DigitalOcean: created, secured and ready. Or bring any Linux computer you have. Keep all of them updated and see what’s wrong, in one place.',
    scene: fleetScene.html,
    mount: fleetScene.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'servers-wall',
      title: 'Happier gets you a server.<br>Or bring the ones you have.',
      lede: 'Say what you need, and a new one is created, secured and ready. The old computer under the stairs is welcome too.',
      html: `${pack.html}${facts([
        ['Happier sets it up', 'At Hetzner or DigitalOcean, in your own account, then secured and filled with what your apps need. <a href="#create">Watch one being made</a>'],
        ['You bring it', 'Any Linux VPS you rent, or a computer at home. Connect it once over SSH, and what already runs on it stays as it is. <a href="#provision">See how it connects</a>'],
        ['It works with what you use', 'Docker, Caddy, Tailscale, Cloudflare Tunnel, Vercel and Postgres.'],
      ])}`,
      mount: pack.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'create',
      title: 'A server from one sentence.<br>Read the bill&nbsp;first.',
      lede: 'Ask in plain English, the way you would ask a colleague. Size, place and price come first, and nothing exists until you say yes.',
      html: `<article id="create-more"><article id="provision">${receipt.html}</article></article>${facts([
        ['Every line is real', 'Review the exact Hetzner or DigitalOcean size, region, preset and quoted monthly price before you approve Create.'],
        ['Or enroll one you have', 'Any existing Linux VPS joins over SSH, once. Happier finds the services that already run on it.'],
        ['No standing root keys', 'Agent sessions run as the unprivileged happier-agent user.'],
      ])}`,
      mount: receipt.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'secure',
      title: 'Shut the doors nobody needs.',
      lede: 'A fresh server is open on all sides. Happier checks yours, gives it a grade from A to F, and shows you every change before it closes a door.',
      html: `${doors.html}${more(['/features/deployments#railpack-grade', 'Fix a grade yourself'])}`,
      mount: doors.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Harden and install',
      items: [
        {
          id: 'harden',
          flip: true,
          title: 'Read every line before it runs.',
          text: 'Review the firewall and every package first. Happier inspects your server first, detects running services and occupied ports, and shows the exact SSH hardening, nftables firewall, fail2ban, Docker, and Caddy diff before running a single command.',
          points: [
            'Inspect occupied ports and running services first so existing nginx or apps are never overwritten',
            'Review every package, SSH hardening rule, fail2ban config, and nftables firewall line before Apply',
            'Filter Docker-published ports cleanly under one root-owned firewall table',
          ],
          marks: [{ mark: 'docker', label: 'Docker' }, { mark: 'caddy', label: 'Caddy' }, { mark: 'tailscale', label: 'Tailscale' }],
          pic: { ...SETUP, crop: [1049, 1158, 1352, 918], mcrop: [1049, 1158, 1352, 918], alt: 'Machine Setup changes for vps-1: packages, files, happier joining the docker group while agents stay out, only ports 22, 80 and 443 open from outside, services, and the three-line setup script.' },
          cap: 'Every package, port, and service conflict surfaced before Machine Setup runs.',
          disc: '0.58,0.2,1.05',
        },
      ],
    },

    {
      type: 'custom',
      id: 'recipe',
      title: 'Turn a fresh server into a hardened&nbsp;one.',
      lede: 'Pick the checked recipes you want. Happier inspects the server, shows every change, then applies them.',
      html: `${armour.html}${facts([
        ['SSH and firewall', 'Keys only, root login off, fail2ban. One nftables table, with only 22, 80 and 443 open.'],
        ['Packages and security updates', 'Automatic security updates, an audit log and a bounded journal.'],
        ['Ready for apps', 'Docker Engine, and Caddy with automatic HTTPS. Live vitals and health checks, one Inbox item per outage.'],
        ['Keep it for the next one', 'The full diff stays in the server’s activity, and you can save this as a Machine Preset for the next box.'],
      ])}`,
      mount: armour.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'permission',
      title: 'One key. One job.<br>Then it’s gone.',
      lede: 'Set a server to ask each time. When a job needs administrator rights, the agent asks Happier, and Happier asks you. Your yes is good for that one job.',
      html: `${key.html}${facts(key.words)}`,
      mount: key.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'approval-sim',
      title: 'Free in staging.<br>Asks before production.',
      lede: 'For each server and each action, choose what agents may do on their own, what needs your approval on your phone, and what stays blocked.',
      html: `${doorman.html}${facts([
        ['None', 'Happier won’t run administrator commands here. Admin work stops and hands you the exact command. On a server Happier only watches, it never holds administrator power; on one it created, turning access on later takes your provider’s console.'],
        ['Ask each time', 'Each administrator operation asks for the password on your phone. It is used for that one operation and never stored.'],
        ['Preauthorized', 'Administrator operations run without a password prompt wherever the Action’s rule allows them.'],
        ['One rule per Action', 'Ask first or Allowed, and any server can override it. Agents never keep administrator access between jobs.'],
      ])}`,
      mount: doorman.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'watch-more',
      label: 'See every server at once',
      items: [
        {
          id: 'watching',
          wide: true,
          title: 'See every server at once.',
          text: 'Every server, app and health check is in one place: what is down, what is slow, and which machine is short on memory. Agents can fix the problem, behind your approval.',
          points: [
            '<strong>What needs you comes first</strong>: the site that answers 502, the slow one, the machine that runs out of memory.',
            '<strong>Every health check</strong>, with its last 30 results, its answer time and its uptime over 30 days.',
            '<strong>Every machine</strong>, with live CPU, memory and free disk, at home or rented.',
          ],
          pic: { ...FLEET_MON, crop: [0, 0, 2880, 1590], mcrop: [590, 140, 1220, 900], alt: 'Monitoring: 1 down, 1 slow, 5 passing, 1 Machine short on memory and 1 offline. Needs you lists n8n.acme.dev answering 502, a slow staging site and vps-ams at 86% memory; below, every check with its last 30 results and uptime.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'services-logs',
      title: 'From a 502 straight to the logs.',
      lede: 'The check fails, and the log that says why is one press away. Tokens and secrets are redacted before an agent reads a single line.',
      html: `${logs.html}${facts([
        ['One outage, one message', 'One Inbox item for the whole outage, not a flood. Then read the logs yourself or let an agent diagnose it.'],
        ['Everything that runs', 'Live CPU, RAM and disk, systemd units, Docker containers, alerts and active processes. <a href="/features/monitoring">Uptime checks and alerts in Monitoring</a>'],
        ['Secrets stay out', 'Tokens and database URLs are stripped before the agent gets a line. <a href="/features/telemetry">OpenTelemetry in Telemetry</a>'],
        ['Any program on a port', 'The old print server somebody started by hand can be watched like a service: it is there, it is gone, or nobody can tell. A colleague who may use the app sees its services live, with their history.'],
      ])}`,
      mount: logs.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'updates',
      title: 'Update them all.<br>Your shop stays open.',
      lede: 'One server after another. Only Happier’s own service restarts, so your apps keep serving. For updates of the system itself, you see first what will restart.',
      html: wave.html,
      mount: wave.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'updates-more',
      title: 'Know what restarts, before it does.',
      lede: 'Every update says what it takes along. Choose one and see, then install it when it suits you.',
      html: `${restarts.html}<article id="fleet-ops">${facts([
        ['Happier updates', 'They roll out while Caddy, containers and databases keep serving.'],
        ['System updates', 'Every OS package says what it restarts before you install it.'],
        ['Close public SSH', 'Port 22 can stay shut. Reach every server outbound through Happier, Tailscale or Cloudflare Tunnel.'],
        ['Room to breathe', 'Reclaim disk space safely, and protect RAM with Guard.'],
      ])}</article>`,
      mount: restarts.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'look-after',
      title: 'Look after your servers.<br>Even while you sleep.',
      lede: 'Set a maintenance window, such as Sunday from 3 to 5, and say what may run in it.',
      html: `${night.html}${facts([
        ['Upkeep under your rules', 'Choose per job whether security updates, Happier updates and restarts run by themselves, ask first or stay off, and when: daily, weekly or on one night you pick. Nothing runs while an agent is working.'],
        ['Who makes the round', 'Your own machines, or Happier Cloud while your laptop is closed, so you don’t keep a second machine online for it. Any Linux server you enrolled over SSH or created at Hetzner or DigitalOcean stays in your own provider account. <a href="/plans">Compare Cloud plans</a>'],
        ['Power and recovery', 'See whether Happier has provider power access before you rely on it. You get one notification when a server stays offline or an update fails. <a href="/features/always-on#where">See how Always-On works</a>'],
        ['An agent when it’s ill', 'When a service stops or a health check fails, open Investigate with the redacted logs and deployment history attached, or let an armed Workflow start the diagnosis Session for you.'],
      ])}`,
      mount: night.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'restart',
      title: 'Your server hangs.<br>Stay on the sofa.',
      lede: 'It is Saturday, and it stands 300 km away. Your Home can start Happier there again, or reboot the whole server. You press it on your phone.',
      html: `${goat.html}${facts([
        ['A key that can do two things', 'Start Happier again, and reboot. It can’t open a terminal or read a file.'],
        ['You see what happened', 'Whether it worked, and until when your Home waits for the server to come back. If it doesn’t come back in time, the page says so.'],
        ['Set up once', 'For a Linux server your Home looks after and can reach over SSH. Do it while the server is online: an administrator says yes there one time.'],
        ['Turned off at once', 'Turn it off, and your Home deletes its key the same moment. A reboot always asks first, because everything on the server stops until it’s back. <a href="/features/always-on#monitors">See what watches your servers</a>'],
      ])}`,
      mount: goat.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'private',
      title: 'Closed to the world.<br>Open to each other.',
      lede: 'Your servers talk over private paths, through Happier, Tailscale or Cloudflare Tunnel. No port has to be open, and nobody can find what doesn’t answer.',
      html: `${tunnel.html}${facts([
        ['SSH, once', 'It is used during enrollment only. After that Happier connects outbound, so port 22 stays closed.'],
        ['Zero inbound ports', 'Route traffic privately over Happier, Tailscale or Cloudflare Tunnel.'],
        ['Databases stay inside', 'Your apps reach internal databases over private addresses, and nobody else does.'],
      ])}`,
      mount: tunnel.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'private-more',
      label: 'Databases on private paths',
      items: [
        {
          id: 'databases',
          flip: true,
          title: 'Databases only your apps can reach.',
          text: 'Deploy, optimize and back up databases where nobody else can knock. Deploy PostgreSQL 17 (+ PgBouncer), MySQL 8.4, MariaDB 11.8, MongoDB 8.0 or Redis 7 on your own servers, wire them to your hosted apps over private internal networking, inspect PostgreSQL 14–18, MySQL 8.0/8.4 and SQLite in the Database Workbench (including native iOS and Android Console), and schedule verified restic backups.',
          points: [
            'Deploy PostgreSQL, MySQL, MariaDB, MongoDB or Redis and connect them over private internal networking',
            'Inspect paginated Tables, Statements, Activity locks, and HypoPG index advice in Database Workbench',
            'Enforce Team editors, Guest Link read with receipt history, and Agent Read with typed write refusals',
          ],
          fact: `<a href="${FEATURE('databases')}">Explore the full Database Workbench →</a>`,
          palette: 'lagoon',
          pic: { ...CONNECT, crop: [0, 0, 1118, 852], mcrop: [0, 0, 1118, 852], alt: 'Connect to an app: the app’s Environment gets this database’s address as a variable on its next deploy. Rye & Co. shop and Rye & Co. staging are listed, both on Compose; staging is chosen, with the variable REPORTS_DATABASE_URL.' },
          cap: 'The app gets the private address on its next deploy.',
          disc: '0.42,0.2,1.05',
        },
      ],
    },

    {
      type: 'custom',
      id: 'fleet',
      title: 'Give every server its own&nbsp;job.',
      lede: 'One runs the shop, one keeps the data, one is for your agents, and one is your own Home. Together they are one fleet.',
      html: `${band.html}${facts([
        ['On their own, or ask first', 'Agents may create, deploy and update by themselves, or your phone asks first. Paid servers always show the size, the place and the price.'],
        ['When one hits a wrong note', 'shop-prod answers 502, and you get one Inbox item. Investigate hands Claude the redacted logs, it opens a fix PR, and a rollback of Production waits for your yes.'],
        ['Updates for all of them', 'A new Happier rolls out to every online server while the shop keeps serving. Where Guard is on, it frees idle memory and says why.'],
        ['No raw keys shared', 'Connected Service brokers on your Home sign your team’s agent sessions in.'],
      ])}`,
      mount: band.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'home-more',
      label: 'Your own Happier Home',
      items: [
        {
          id: 'self-hosted-home',
          flip: false,
          title: 'Run your own private Happier Home on any server.',
          text: 'Host your own Happier Home and relay on a VPS you control, keeping all team sessions, relays, and service brokers inside your own infrastructure.',
          points: [
            'Deploy a self-hosted Personal Home on any Linux VPS with happier home create',
            'Keep team relays, encrypted Redis connections, and Connected Service brokers inside your own infra',
            'Back up, verify, restore, or relocate your Home directly from your laptop CLI',
          ],
          pic: { ...HOMESRV, crop: [1284, 160, 1222, 1002], mcrop: [1284, 160, 1222, 1002], alt: 'Personal Home server settings: two changes apply after a restart, a sign-in rate limit fixed by the deployment, trusted proxy headers on, and listen port 3005.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'space',
      title: 'Make room.<br>Keep what counts.',
      lede: 'See what fills each disk and what can go. You review it once. Your data always stays.',
      html: `${space.html}${facts([
        ['See what fills it', 'Docker images, build cache and protected volumes, each with its size.'],
        ['One reviewed cleanup', 'Unused images and the processes that ended sessions left behind go in one set.'],
        ['Guard for memory', 'Turn it on, and it pauses idle browsers, dev servers or sessions under sustained memory pressure.'],
      ])}`,
      mount: space.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'ops',
      title: 'Set it up once.<br>Use it on the next one.',
      lede: 'A preset is a list of checked recipes. Take one of our 4, or save the server you like best as your own.',
      html: `${chain.html}${facts([
        ['Secure web host', 'Automatic security updates, SSH hardening, fail2ban, Audit logging, Bounded journal, Docker Engine, Caddy and Firewall. Production web server starts from the same list.'],
        ['Private box and Browser bot', 'Tailscale, SSH hardening, Bounded journal and Firewall for the first. Chrome and Fonts for the second.'],
        ['Or put your own together', 'Add Coolify, Dokploy, Coder, ffmpeg, Backup receiver, Multi-arch builds, Virtual display, Journal reader or Any package.'],
        ['Share it with your team', 'Teammates launch approved servers without seeing your cloud tokens. Recipes already in place are skipped, and port conflicts show up before anything runs.'],
      ])}`,
      mount: chain.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'server-story',
      title: 'From empty to production-ready.',
      lede: 'The whole way in five steps, without leaving Happier. Every step shows exactly what will change before it does.',
      html: stairs.html,
      mount: stairs.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'ship',
      title: 'Then tell it what to build.',
      lede: 'Describe your app, review the plan and ship it with one tap.',
      html: `${address.html}${facts([
        ['Any target', 'Your own VPS (Docker + Caddy), Vercel, Cloudflare or Railway, from one workflow.'],
        ['A preview per pull request', 'Its own URL and an isolated database, cleaned up on close.'],
        ['Domains and secrets', 'Custom domains, and encrypted environment secrets that agents never read.'],
        ['Production asks', 'Nothing goes live before you allow the deploy. <a href="/features/deployments">How apps, previews and rollbacks work in Deployments</a>'],
      ])}`,
      mount: address.mount,
      bleed: true,
    },

    {
      type: 'gets',
      id: 'gets',
      title: 'Everything in Servers.',
      lede: 'Get a new server or bring yours, then secure and operate them all. Pick one to jump to how it works.',
      items: [
        { icon: 'cloud', href: '#create', title: 'A new server, set up for you', text: 'Happier creates it at Hetzner or DigitalOcean, secures it and installs what you need. Size, region and the price your cloud quotes come before Create.' },
        { icon: 'terminal', href: '#provision', title: 'The servers you already have', text: 'Enroll any Linux box over SSH once, rented or your own. What already runs there stays as it is.' },
        { icon: 'server', href: '#fleet', title: 'Multi-server fleet hosting', text: 'Apps, databases, agent sessions and your own Home, each on its own server, over one end-to-end encrypted path.' },
        { icon: 'review', href: '#recipe', title: 'Checked hardening recipes', text: 'Packages, firewall rules, open ports and every script line, before a command runs.' },
        { icon: 'check', href: '#secure', title: 'A security grade for every server', text: 'A plain grade from A to F built from what Happier checks on the server, with each fix one review away.' },
        { icon: 'cube', href: '#ops', title: 'Reusable Machine Presets', text: 'Bundle recipes into a preset, or save any server as one, and reuse it on the next box.' },
        { icon: 'chat', href: '#ship', title: 'Deploy apps by describing them', text: 'Describe the app, pick one of three checked setups, and an agent builds it. Production waits for your approval.' },
        { icon: 'apps', href: '/features/deployments#app-catalog', title: 'Self-hosted app catalog', text: 'Uptime Kuma, Plausible, n8n, Postgres and hundreds of community templates, reviewed before they start on your server.' },
        { icon: 'database', href: '#databases', title: 'Deploy &amp; manage databases', text: 'Database Workbench, query insights, index advice and backups you can restore.' },
        { icon: 'branch', href: '#databases', title: 'Internal networking between servers', text: 'Apps reach their databases over a private address, never the public internet.' },
        { icon: 'pulse', href: '#services-logs', title: 'Live health &amp; secret-redacted logs', text: 'One Inbox item per outage, and logs with tokens redacted before an agent reads them.' },
        { icon: 'gauge', href: '#services-logs', title: 'Processes view &amp; cleanup', text: 'See what Happier started, and clean up what ended sessions left behind as one reviewed set.' },
        { icon: 'key', href: '#approval-sim', title: 'Per-machine agent approval rules', text: 'Ask first or Allowed per Action, overridden per server, with administrator access you choose.' },
        { icon: 'lock', href: '#private', title: 'Private access with no public SSH', text: 'Reach each server through Happier, Tailscale or Cloudflare Tunnel, with no inbound ports.' },
        { icon: 'pointer', href: '#restart', title: 'Restart a server from your phone', text: 'Let your Home start Happier again or reboot the server with a key that can do these two things and nothing else.' },
        { icon: 'heart', href: '#space', title: 'Disk cleanup &amp; Guard RAM protection', text: 'Reviewed cleanups with a way back, and Guard for idle work under memory pressure.' },
        { icon: 'rocket', href: '#fleet-ops', title: 'Zero-downtime fleet updates', text: 'Roll out Happier updates while Caddy, containers and tunnels keep serving.' },
        { icon: 'homes', href: '#self-hosted-home', title: 'Self-hosted Personal Home', text: 'Run your own Happier Home on a server you control, and back it up from your laptop.' },
        { icon: 'team', href: '#ops', title: 'Team delegation without sharing cloud keys', text: 'Members create servers from an approved Team preset without seeing your cloud tokens.' },
        { icon: 'terminal', href: '#under-hood', title: 'CLI &amp; Organization Policy', text: 'Enroll, deploy and run any Action from a terminal; set defaults for every managed machine.' },
      ],
    },

    {
      type: 'extras',
      id: 'more',
      title: 'Everything else connected to your servers.',
      items: [
        { icon: 'database', href: FEATURE('databases'), title: 'Databases', text: 'PostgreSQL, MySQL, MariaDB, MongoDB and Redis on your server, plus Neon, Supabase, Railway and SQLite in Workbench.' },
        { icon: 'rocket', href: FEATURE('deployments'), title: 'Deployments', text: 'Environments with history, Promote and Roll back, PR previews and custom domains.' },
        { icon: 'bell', href: FEATURE('monitoring'), title: 'Monitoring &amp; alerts', text: 'Health checks, Canary Key flow checks, one Inbox item per outage, and alerts to Slack, Discord, email or Telegram.' },
        { icon: 'capture', href: FEATURE('telemetry'), title: 'Telemetry', text: 'Machine-local OpenTelemetry collector, exceptions in Triage with Regressed tracking, and scheduled deploy regression comparisons.' },
        { icon: 'machines', href: FEATURE('machines'), title: 'Machines &amp; sandboxes', text: 'Run work on your servers, or in Fly, Daytona, E2B, Modal, Lima and more.' },
        { icon: 'folder', href: FEATURE('remote-workspaces'), title: 'Remote workspaces', text: 'Open a supported Linux SSH folder or Coder workspace as a Project using a temporary helper, with no persistent daemon.' },
        { icon: 'key', href: FEATURE('secrets'), title: 'Secrets', text: 'Bind encrypted environment secrets to a deploy; agents never read their values.' },
        { icon: 'team', href: FEATURE('teams'), title: 'Teams', text: 'Share machines, Pools and approved presets with the people you work with.' },
        { icon: 'agent', href: '/features/agents', title: 'Agents', text: 'Run Claude Code, Codex and more on any server, as an unprivileged user.' },
        { icon: 'bot', href: '/features/bots', title: 'Bots', text: 'Let a Bot watch your services and answer from Slack, Discord or Telegram.' },
        { icon: 'workflow', href: '/features/workflows', title: 'Workflows', text: 'Chain checks, deploys and agent steps into repeatable runs with your approvals.' },
        { icon: 'terminal', href: FEATURE('terminal'), title: 'Terminal', text: 'Open a shell on any server from any device, end-to-end encrypted.' },
        { icon: 'browser', href: FEATURE('browser'), title: 'Browser previews', text: 'Open a server’s dev servers from your phone; share one with somebody by a secret link when you want to.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-hood',
      title: 'Explicit access. A real CLI.<br>One policy file.',
      rows: [
        {
          title: 'Admin access model',
          claim: 'Administrator power is explicit per machine, and the password is never stored.',
          body: 'Happier runs as an unprivileged daemon; administrator access is a per-machine choice, agents are isolated, and plugins never elevate.',
          specs: [
            ['Admin access', 'None, Ask each time (password typed per operation, never stored), or Preauthorized'],
            ['Daemon', 'Unprivileged <code>happier</code> user, starts at boot'],
            ['Agent isolation', 'Agents run as <code>happier-agent</code> without sudo or the docker group. On by default for servers Happier creates; preview it before you switch it on elsewhere.'],
          ],
          pic: { ...APPROVALS, crop: [926, 1578, 1722, 360], alt: 'Always true: plugins never run code as administrator, and custom commands are always shown with every line in each review.' },
          cap: 'Invariants no setting or plugin can switch off.',
        },
        {
          title: 'Recipes & presets',
          claim: '20 reviewed recipes and 4 bundled presets, all applied through one review.',
          body: 'Each recipe inspects first and skips what is already there. A preset bundles recipes and setup scripts, and its content is end-to-end encrypted.',
          specs: [
            ['Security', 'Automatic security updates, SSH hardening, fail2ban, audit logging, bounded journal, firewall'],
            ['Platform', 'Docker Engine, Caddy, Tailscale, multi-arch builds (QEMU), backup receiver, journal reader'],
            ['Panels & tools', 'Coolify, Dokploy, Coder; Chrome, fonts, ffmpeg, a virtual display'],
            ['Any package', 'By exact id through apt · dnf · Homebrew · winget'],
            ['Presets', 'Secure web host, Production web server, Private box, Browser bot, or Save this Machine as a preset'],
            ['Firewall', 'One root-owned <code>table inet happier</code> that also filters Docker-published ports'],
          ],
          pic: { ...SETUP, crop: [1030, 448, 1390, 732], alt: 'Machine Setup review card listing the selected recipes, what is already in place, conflicts, and the changes before Apply on vps-1.' },
          cap: 'One review for every recipe in a preset.',
        },
        {
          title: 'Enroll, Home & deploy CLI',
          claim: 'Enroll servers, run your Home and deploy from any terminal.',
          body: 'The CLI enrolls servers, creates and backs up a self-hosted Home, configures relay access, and runs every app Action, the same ones agents and the app use.',
          specs: [
            ['Enroll server', '<code>happier machine enroll --ssh user@host --role server</code>'],
            ['Your Home', '<code>happier home create | backup | verify-backup | restore | relocate | erase</code>'],
            ['Relay access', '<code>happier relay access configure --provider &lt;id&gt; --ssh user@host</code>'],
            ['Any Action', '<code>happier actions invoke deployments.deploy</code>, <code>machines.services.logs.read</code>, …'],
            ['Fleet inventory', '<code>happier machines list --json</code>'],
          ],
          code: {
            title: 'Terminal',
            copy: 'happier machine enroll --ssh deploy@shop-prod.example.com --role server --admin-access ask',
            html: `<span class="c-dim"># Enroll an existing Linux VPS as a dedicated server (SSH only for setup)</span>
<span class="c-sun">$</span> happier machine enroll --ssh deploy@shop-prod.example.com \\
    --role server --admin-access ask

<span class="c-dim"># Stand up a self-hosted Home, then back it up</span>
<span class="c-sun">$</span> happier home create --ssh root@home.example.com
<span class="c-sun">$</span> happier home backup --ssh root@home.example.com --output home.bak

<span class="c-dim"># List connected machines from any terminal</span>
<span class="c-sun">$</span> happier machines list --json`,
          },
          cap: 'Real CLI commands backed by the same Action contract as the app.',
        },
        {
          title: 'Organization Policy',
          claim: 'One strict policy.json file sets defaults on managed desktops, CLIs and daemons.',
          body: 'Install policy.json on managed computers using your device management tools or your deployment process. Desktop, CLI and daemon read it at startup; the browser and mobile apps do not. Locked controls say “Managed by” your organization and link to your support page.',
          specs: [
            ['File locations', '<code>/etc/happier/policy.json</code> · <code>/Library/Application Support/Happier/policy.json</code> · <code>Happier\\policy.json</code> in the Program Files known folder'],
            ['Lockable', '<code>accountService</code>, <code>home</code>, <code>personalHome</code> (auto, offer or off) and <code>sessionDefaults</code>'],
            ['Deny-only', '<code>features.deny</code> turns features off; it cannot turn one on'],
            ['Enforced', '<code>relays</code>: automatic or disabled, plus your own relay URLs'],
            ['Company plugins', '<code>plugins</code> (schemaVersion 4): your catalog in the Store, required plugins kept on, blocked plugins kept out'],
            ['Your Team', '<code>home.team</code> (schemaVersion 4): leads people to the Team’s sign-in; your Home decides who joins'],
          ],
          code: {
            title: '/etc/happier/policy.json',
            copy: '{"schemaVersion":2,"organization":"Northstar Labs","supportUrl":"https://it.northstar.internal/happier","accountService":{"url":"https://accounts.northstar.internal","locked":true},"home":{"url":"https://home.northstar.internal","locked":true},"personalHome":{"value":"offer","locked":true},"features":{"deny":["voice"]},"relays":{"policy":"automatic","urls":["https://relay.northstar.internal"]},"sessionDefaults":{"locked":true,"values":{"permissionModeByAgentTargetKey":{"agent:happier.agent.claude/claude":"read-only"}}}}',
            html: `{
  <span class="c-sun">"schemaVersion"</span>: 2,
  <span class="c-sun">"organization"</span>: "Northstar Labs",
  <span class="c-sun">"supportUrl"</span>: "https://it.northstar.internal/happier",
  <span class="c-sun">"accountService"</span>: {
    "url": "https://accounts.northstar.internal",
    "locked": true
  },
  <span class="c-sun">"home"</span>: {
    "url": "https://home.northstar.internal",
    "locked": true
  },
  <span class="c-sun">"personalHome"</span>: { "value": "offer", "locked": true },
  <span class="c-sun">"features"</span>: { "deny": ["voice"] },
  <span class="c-sun">"relays"</span>: {
    "policy": "automatic",
    "urls": ["https://relay.northstar.internal"]
  },
  <span class="c-sun">"sessionDefaults"</span>: {
    "locked": true,
    "values": {
      "permissionModeByAgentTargetKey": {
        "agent:happier.agent.claude/claude": "read-only"
      }
    }
  }
}`,
          },
          cap: 'Strict schemaVersion 2 policy, read at startup by the desktop app, CLI and daemon.',
        },
        {
          title: 'Guard & live vitals',
          claim: 'Live vitals per machine, and memory protection that is off until you turn it on.',
          body: 'Vitals tie CPU, memory and disk to what uses them, with history kept on the machine. Guard acts only when the OS reports sustained memory pressure, and stops one idle item at a time.',
          specs: [
            ['Guard trigger', 'Off by default. Acts when the OS memory pressure level (Elevated or Critical, default Critical) holds for 1, 2, 5 or 10 minutes (default 2)'],
            ['Order', 'Idle browsers → dev servers nobody uses → idle resumable sessions, largest first'],
            ['Never touched', 'Working or waiting sessions, plain terminals, and anything that isn’t Happier’s'],
            ['Way back', 'Resume a session, Start again a service or browser, Reopen or Undo where available'],
          ],
          pic: { real: 'machines-settings.hero', crop: [592, 872, 1699, 678], alt: 'Machine health: live CPU, memory and disk vitals beside Guard, which lists what it would stop first, never touches working sessions or plain terminals, and shows its last cleanup.' },
          cap: 'Live vitals beside what Guard would stop, and what it never touches.',
        },
      ],
    },

    {
      type: 'faq',
      title: 'Questions about Servers',
      items: [
        ['Does Happier host my servers?', 'No. Happier sets servers up and looks after them, but they are yours: they live in your own cloud account or on any Linux server you can reach over SSH, and your cloud bills you directly. Creating servers works with Hetzner and DigitalOcean. Your apps keep running even if you uninstall Happier. For agent work that comes and goes, a Home can also provide <a href="/features/machines">cloud computers</a>, without an account at a provider.'],
        ['Can I manage an existing Linux VPS I set up before Happier?', 'Yes. Run <code>happier machine enroll --ssh user@host --role server</code>. Happier detects running services and occupied ports, so nothing already there is overwritten.'],
        ['Does Happier keep root SSH access or store my sudo password?', 'No. Happier uses SSH to install its unprivileged daemon, then connects outbound. Operators can run scoped remote maintenance from the Home or fall back to authorized SSH when needed. Administrator access is None, Ask each time, or Preauthorized. With Ask each time you type the password for one operation, and it is never stored. Agents run as happier-agent, without sudo.'],
        ['Can an AI agent spin up paid servers or restart production services on its own?', 'Paid servers always show the price and wait for you. Machine setup and OS updates ask first by default. Start, Stop and Restart run directly unless you set that Action to Ask first, everywhere or on one server.'],
        ['What may an agent do on a server without asking me?', 'Reading is always allowed: it sees recent logs with tokens and database URLs redacted. Start, Stop and Restart run directly by default, and Happier records who asked and why; on a server set to Ask first your phone shows the failing health check and a Restart button instead. Applying a Machine setup or installing OS updates needs administrator access: with None, nothing is installed and you get the reviewed diff or the exact command; with Ask each time, you type the password once for that Apply; with Preauthorized it runs, and the full diff stays in the server’s activity. A reboot is never automatic, and expected downtime stays quiet in your Inbox. Creating a paid server uses your cloud account, not administrator power, and always asks.'],
        ['How do several servers work together?', 'Your devices and your agents reach all of them over one end-to-end encrypted private path, with no inbound ports. For example, shop-prod runs web and worker in Docker behind Caddy with HTTPS, and db-primary runs Postgres 17 on a protected volume that only shop-prod reaches, backed up with restic. Codex or Claude sessions run on dev-box as the unprivileged happier-agent user, with no sudo or docker group, and stream back encrypted to your phone. home-vps runs your self-hosted Happier Home, and its Connected Service brokers lend your team’s sessions the accounts they need. When you choose Ask me first, a deploy to Production shows the image, ports and volumes of each app before you press Deploy, and a fleet update shows which servers take the new version and what restarts.'],
        ['Who looks after a server while my laptop is closed?', 'You choose in the server’s overview. With Your machines, checks run from another of your computers while it is online, and the server does its upkeep itself inside its window. With Happier Cloud, the server is watched from outside around the clock, and Happier Cloud tells you if it doesn’t come back after a restart. This works for servers Happier created and for the ones you enrolled over SSH, wherever you rent them.'],
        ['Can I run agent sessions, databases, and my own Home on separate servers?', 'Yes. Each server carries its own workload, such as apps, a Postgres database, agent sessions, or a self-hosted Home, and all of them are reached over one end-to-end encrypted path.'],
        ['Can I deploy to Vercel, Cloudflare or Railway too?', 'Yes. A Project’s Environments can target your own server (Docker Compose behind Caddy), Vercel, Cloudflare (Workers with Static Assets, or Pages for existing projects) or Railway, including Railway databases. Deploy, Promote, Roll back and Cancel work the same way for each.'],
        ['How do backups and restores work?', 'App and database backups use restic, to S3-compatible storage such as Cloudflare R2 or Backblaze, to SFTP, or to another of your machines running the backup receiver. You can run, verify, prune and restore them. Your own Home has <code>happier home backup</code>, <code>verify-backup</code> and <code>restore</code>, over SSH too.'],
        ['Can my team create servers without our cloud keys?', 'Yes, if you turn it on. A Team preset can allow delegated creation, which is off by default: members create servers from that approved preset without seeing the cloud keys. Home operators can also choose and order managed compute providers, review fleet health and spend, and pause or drain a provider while people still bring E2B or other supported accounts. You can also share one machine with people, and group machines into Pools that New Session picks from.'],
        ['Can I see and stop what’s using my server?', 'Yes. Processes shows what Happier started on each machine, grouped by session, terminal, service, run or browser, and how Happier knows. Stop, kill or kill a whole tree after you see what it affects, and clean up processes that ended sessions left behind as one reviewed set. Listing every process on the machine is opt-in, with command lines redacted.'],
        ['Will updating Happier or enabling Guard interrupt my production apps?', 'Updating Happier restarts only its own background service on Linux and macOS, so Caddy, containers and tunnels keep serving. On Windows, an update stops the service and ends running sessions. OS package updates can restart services, so they are reviewed first. Guard is off until you turn it on for a machine, acts only under sustained OS memory pressure, and stops idle Happier work, never your apps.'],
        ['How does Organization Policy work for teams and managed machines?', 'Install <code>policy.json</code> on managed computers using your device management tools or your deployment process: <code>/etc/happier/policy.json</code> on Linux, <code>/Library/Application Support/Happier/</code> on macOS, or the Program Files known folder on Windows. Desktop, CLI and daemon read it at startup; the browser and mobile apps do not. It can set and lock the Account service, Home, Personal Home and Session defaults, deny features, and set relays. Locked controls say “Managed by” your organization.'],
      ],
    },
  ],

  close: {
    title: 'Agents do the work.<br>The servers stay yours.',
    text: 'Let Happier set up the next one, or bring the ones you have. Hardened and under your control. Join the 0.3 alpha waitlist for early access to Servers, deploys, Machine Presets and Guard, and Discord access in <span style="white-space:nowrap">#0-3-alpha</span>.',
    gaTitle: 'Your first server: set up for you, or brought along.',
    gaText: 'Ask Happier for a new one, or enroll a box you own. Review the diff and approve from your phone.',
  },
};
