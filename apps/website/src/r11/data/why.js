// Why Happier (/why): twenty reasons, in six groups. An agent from the small car of the opening holds up the number of each (../scenes/why/parts.js).
// Scenes: the car (opening and #total), typing a PIN (#secrets-plugins), the nose on the phone (#hands-free), before a first date (#reviews), a plate of
// chips (#sharing), a shoe shop (#minus). Everything else is the product itself: demos (../scenes/why/demos.js and engines shared with the feature
// pages) and real captures. The homepage tells the features; this page tells what is different for somebody who already has an agent.
// {actions} is filled in by pages/WhyPage.tsx, so that the catalogue of Actions stays out of the browser.
import { REVIEW_ENGINES } from '../agentRoster';
import { computeTopologyHTML, mountComputeTopology } from '../engines/compute-topology.js';
import { PROVIDER_COUNT } from '../engines/machine-providers.js';
import { mountWorkLoop, workLoopHTML } from '../engines/work-loop.js';
import { mountWorkerPool, workerPoolHTML } from '../engines/worker-pool.js';
import { BUNDLED_PLUGIN_COUNT } from '../generated/bundled-plugins';
import { facts, mark } from '../scenes/markup.js';
import * as car from '../scenes/why/car.js';
import * as chips from '../scenes/why/chips.js';
import * as date from '../scenes/why/date.js';
import { actions, cast, compare, people, phones, quota, room, setup, side, terminal, wide } from '../scenes/why/demos.js';
import * as nose from '../scenes/why/nose.js';
import { AGENTS, more, number } from '../scenes/why/parts.js';
import * as pin from '../scenes/why/pin.js';
import * as shoes from '../scenes/why/shoes.js';
import { mountSwitch, switchHTML } from './agents.js';

const N = AGENTS.length, E = REVIEW_ENGINES.length, P = BUNDLED_PLUGIN_COUNT;

/** The short version: each reason in one line, and the word for it in the sum at the end. */
const GROUPS = [
  ['You keep what works', [
    ['terminal', 'Keep your terminal', 'Run your agent where you like. The same session is live on your phone and desktop.', 'Your terminal'],
    ['switch', 'Switch agents mid-thread', 'Move from Claude Code to Codex, Antigravity, or OpenCode without losing context.', 'Switch agents mid-thread'],
    ['accounts', 'Switch accounts before the limit', 'Account pools switch automatically at 15% left so your turn keeps going.', 'Switch before the limit'],
    ['once', 'Set up MCP tools once', 'Choose where tools run, which compatible sessions get them, and what each tool may do.', 'One setup, every machine'],
    ['secrets-plugins', `${P} plugins, $ skills &amp; masked secrets`, 'Configure tools once and approve sensitive keys, saved in Happier or in 1Password, without exposing them to chat.', 'Plugins, $ skills &amp; secrets'],
  ]],
  ['You can be anywhere', [
    ['pocket', 'The whole app on your phone', 'Sessions, review, workflows, deployments and plugins, made for one hand.', 'Your phone'],
    ['screen', 'Control any machine’s screen', 'Open the real desktop of a VM or computer, plus live Browser Preview beside your agent.', 'Any screen'],
    ['hands-free', 'Talk to it, and watch it test', 'Voice, a browser pane beside the session and control of any desktop.', 'Voice, browser and any desktop'],
  ]],
  ['You get more hands', [
    ['workflows', 'A team of agents, live in your session', 'Approve the stages, then subagents, reviews and parallel lanes do the job.', 'Multi-agent workflows'],
    ['reviews', 'Agents and teammates review together', 'Claude, Codex, review engines and people on one diff, with fixes you approve.', 'Reviews by agents and people'],
    ['loop', 'From alert to all-clear', 'Agents fix, test, review and watch it. You merge and release.', 'From alert to all-clear'],
    ['actions', 'Agents can do what you can', 'Every one of {actions} actions works from the app, CLI, MCP and your automations.', '{actions} actions, every path'],
  ]],
  ['Your work gets more room', [
    ['sandboxes', 'Mix local, sandboxed &amp; cloud compute', 'Combine direct runs, local sandboxes, dedicated cloud VMs, and ephemeral cloud sandboxes in one workspace.', 'Local &amp; cloud sandboxes'],
    ['sync-pools', 'Workspace sync &amp; worker pools', 'Edit locally while encrypted sync and remote pools run heavy tests, typechecks and builds.', 'Sync &amp; worker pools'],
    ['ship', 'Servers, deploys and databases in one app', 'Harden a server, ship your app with previews and keep it healthy.', 'Servers, deploys and data'],
  ]],
  ['You do it together', [
    ['people', 'Teammates, bots and agents together', 'One conversation for everyone, reachable from Slack, email, Discord, Telegram and GitHub.', 'Teammates, bots and agents'],
    ['sharing', 'Share sessions, machines and accounts', 'Work in one live session, lend compute, and share models brokered or keys encrypted, as you choose.', 'Sharing, keys only if you choose'],
  ]],
  ['It’s your place', [
    ['boards-widgets', 'Boards, widgets &amp; custom views', 'Arrange sessions, machines and agent-built widgets your way.', 'Boards &amp; custom views'],
    ['taste', 'An app you’ll enjoy all day', 'Quiet when things go well, clear when something needs you, in light and dark.', 'An app you like'],
    ['yours', 'We can’t read your code', 'MIT apps, CLI, and daemon. A server you can self-host for free under FSL-1.1-MIT.', 'Yours to keep'],
  ]],
];
const ORDER = GROUPS.flatMap(([, list]) => list.map(([id]) => id));
const index = `<nav class="wy-index" aria-label="All twenty reasons">${GROUPS.map(([name, list]) => `<section><h3>${name}</h3><ol start="${ORDER.indexOf(list[0][0]) + 1}">${list.map(([id, title, text]) => `<li value="${ORDER.indexOf(id) + 1}"><a href="#${id}"><b>${title}</b><span>${text}</span></a></li>`).join('')}</ol></section>`).join('')}</nav>`;
const ledger = `<ol class="wy-sum">${GROUPS.flatMap(([, list]) => list).map(([id, , , sum]) => `<li><a href="#${id}">${sum}</a></li>`).join('')}</ol>`;
const LOGOS = [['claude', 'Claude Code'], ['codex', 'Codex'], ['antigravity', 'Antigravity'], ['opencode', 'OpenCode'], ['cursor', 'Cursor'], ['copilot', 'Copilot'], ['docker', 'Docker'], ['hetzner', 'Hetzner'], ['vercel', 'Vercel'], ['cloudflare', 'Cloudflare'], ['postgres', 'Postgres'], ['github', 'GitHub']];
const wall = `<ul class="wy-logos" aria-label="Works with your coding agents and stack">${LOGOS.map(([id, name]) => `<li>${mark(id)}<span>${name}</span></li>`).join('')}</ul>`;

/** One reason. The number over the title is held up by whoever came in the car. */
const reason = (id, title, lede, html, mount, { bleed = false } = {}) => ({ type: 'custom', id, title: `${number(ORDER.indexOf(id) + 1)}${title}`, lede, html, mount, bleed });

export default {
  look: 'scenes',
  styles: ['scenes', 'figures'],
  /** This page is not in the features catalogue, so it brings its own name, icon and sky. */
  feature: { label: 'Why Happier', icon: 'spark', sky: 'daybreak', palette: 'daybreak' },

  hero: {
    layout: 'center',
    title: 'Same agents. A&nbsp;far better way to work with&nbsp;them.',
    lede: `Keep Claude Code, Codex, Antigravity, OpenCode and ${N - 4} more coding agents. They were always good. They only never had any room.`,
    scene: car.html,
    mount: car.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'reasons',
      title: 'Twenty reasons people switch&nbsp;and&nbsp;stay.',
      lede: 'From switching agents mid-thread and multi-agent reviews to shared sandboxes, servers you set up yourself and end-to-end encryption.',
      html: `${index}<p class="wy-with">${N} coding agents and the stack you ship to · ${E} review engines · ${P} built-in plugins · no markup on tokens</p>${wall}${more([['/features', 'Explore all features']])}`,
    },

    reason('terminal', 'Keep your terminal.<br>Pick it up on your&nbsp;phone.', 'Run your agent in the terminal you like. The session syncs to Happier while it runs, so you can answer from your phone and pick it up at your desk without anyone starting over.',
      `${terminal.html}${facts([
        ['Claude Code', 'Claude Code’s own terminal, shared directly with the app.'],
        ['Codex app server', 'One thread, attached from the terminal and the app.'],
        ['OpenCode server', 'Attach to the same running session from either side.'],
        ['happier attach', 'Keep agents in <code>tmux</code> or Ghostty panes and follow them on desktop and phone.'],
      ])}${more([['/features/terminal', 'Terminal: tabs, splits, and a phone D-pad built for real shells']])}`, terminal.mount),

    reason('switch', 'Switch agents mid-thread.<br>Nobody starts&nbsp;over.', 'Plan with Claude Code, hand the refactor to Codex, get a second opinion from Antigravity, or finish in OpenCode, all inside the same session, with your transcript, diff context, and permissions intact.',
      `<link rel="stylesheet" href="/r11/styles/features/agents.css"><div class="wy-sw">${switchHTML()}</div>${more([['/features/agents', `All ${N} bundled agents and how they work together`]])}`, (el) => mountSwitch(el)),

    reason('accounts', 'Low on quota?<br>It has already moved&nbsp;on.', 'Connect your accounts securely and put them in a pool. Happier watches usage, picks the right one for the work and spends the quota that expires first. When an account runs low, the session swaps to another one where it stands, before you hit the wall.',
      `${quota.html}${more([['/features/providers', 'Model providers'], ['/features/usage-limits', 'Usage and cost']])}`, quota.mount),

    reason('once', 'Set it up once.<br>Every machine has&nbsp;it.', 'Set up MCP tools once. Choose where they run, which compatible sessions get them, and what each tool may do. A session on your laptop can start a session on another machine and hand it the work.',
      `${setup.html}${more([['/features/plugins', 'Agents, tools and skills work the same way: Plugins, MCP and skills']])}`, setup.mount),

    reason('secrets-plugins', 'The agent uses the&nbsp;key.<br>The chat never sees&nbsp;it.', 'It asks for a credential by name. You approve, and the key goes straight to where it’s needed, not into the chat.',
      `${pin.html}${facts([
        ['Approve the use, not the key', 'Save your keys in Happier’s encrypted vault, or connect 1Password if you use it, so agents request credentials by name and wait for your approval on desktop or phone.'],
        ['Nothing sensitive in chat', 'Approved secrets go straight into the running process and are scrubbed from output, so raw keys never appear in your transcript.'],
        ['Configure tools once', `Enable any of ${P} built-in plugins, MCP servers, or reusable <code>$</code> skills once and choose where they run and which compatible sessions get them.`],
      ])}${more([['/features/secrets', 'Credentials and secrets'], ['/features/plugins', 'Plugins, MCP and skills']])}`, pin.mount, { bleed: true }),

    reason('pocket', 'The whole desktop app,<br>on your&nbsp;phone.', 'Sessions, code review, workflows, deployments, discussions, accounts and plugins. Your phone gets the same app, recomposed for one hand.',
      `${phones.html}${more([['/features/mobile', 'Happier on phone and tablet']])}`, phones.mount, { bleed: true }),

    reason('screen', 'Any machine’s screen,<br>from where you&nbsp;are.', 'Computer preview opens the real desktop of a VM or a machine, with real remote control, from your phone, your desktop or a browser. Browser preview puts your app right beside the agent working on it.',
      `${wide({ real: 'computer.hero', crop: [318, 222, 2244, 1400], alt: 'Computer preview: the checkout on a MacBook Pro, live, with touch controls and a Take control button.', phone: { phone: 'computer.hero-phone', alt: 'The same live desktop on a phone.' } })}${more([['/features/computer-use', 'Computer use'], ['/features/browser', 'Browser preview']])}`),

    reason('hands-free', 'Hands full?<br>Just say&nbsp;it.', 'Talk to your agents, and watch them test what they built. Ask where things stand out loud and answer approvals by voice, with the same rules as tapping.',
      `${nose.html}${facts([
        ['Voice', 'Dictate, listen to replies and steer by voice, cloud or local. <a href="/features/voice">Voice</a>'],
        ['Browser preview', 'The page it built, next to the session, from any device. <a href="/features/browser">Browser preview</a>'],
        ['Computer use', 'See and drive a real desktop, and take over when it is stuck. <a href="/features/desktop">Desktop notch and tray</a>'],
        ['Search', 'Every session, file and command, from one box, in a keystroke. <a href="/features/search">Search</a>'],
      ])}`, nose.mount, { bleed: true }),

    reason('workflows', 'Ask for a big job.<br>Get a whole team on&nbsp;it.', 'Your agent drafts the stages and you approve them. Subagents on any engine, cross-engine reviews, parallel lanes and Happier actions then work together in your thread. Steer or pause any step, get one result back, and save the run as a workflow you can start again or put on a trigger.',
      side({ lab: 'workflows/page-P1-read', size: [2880, 1880], crop: [880, 28, 1628, 1468], alt: 'Prepare a release running in Happier Workflows: Check the build finished, a branch ran Fix the failures, and Write the release notes is waiting for your review.' }, [
        ['Any agent on any step', 'Claude Code plans, Codex builds, Antigravity reviews.'],
        ['Ten ready patterns', 'Parallel builds, review and converge, panels and debates, in one click.'],
        ['On demand or on a trigger', 'Run it now, on a schedule, or when a pull request opens or a server alerts.'],
        ['Pauses where you want', 'A step can wait for your approval before the next one starts.'],
      ]) + more([['/features/workflows', 'Workflows'], ['/features/bots', 'Bots'], ['/features/software-factory', 'Software factory']])),

    reason('reviews', 'Five look at it.<br>You say what gets&nbsp;fixed.', 'Ask Claude Code, Codex, Antigravity, CodeRabbit and a teammate to review one diff before it reaches a pull request. Everybody sees something else.',
      `${date.html}${facts([
        ['Any mix of reviewers', 'Coding agents, specialist engines, Bots and people, on the same diff. Findings are verified and grouped.'],
        ['Teammates review in Happier', 'Line comments and a verdict, next to the agents’ findings.'],
        ['Fix what you approve', 'You question the ones you doubt. Approved findings go back to the session that can fix them.'],
        ['Round two keeps history', 'See what was fixed, what is still there and what is new.'],
      ])}${more([['/features/reviews', 'Reviews'], ['/features/issues', 'PRs and issues: turn tickets and errors into reviewed fixes']])}`, date.mount, { bleed: true }),

    reason('loop', 'Something breaks. Agents fix it. You keep the&nbsp;say.', 'An alert or an issue becomes one Task. Agents find the cause, fix it, test it in the running app and review it. It stops for you before the merge and before Production, and after the release a separate check makes sure the problem is gone.',
      `${workLoopHTML({ compact: true, id: 'why-wl' })}${more([['/features/software-factory', 'Follow one incident all the way round: Software factory']])}`, (el) => mountWorkLoop(el)),

    reason('actions', 'Anything you can do in the app, an agent can&nbsp;do.', 'Every action in Happier comes from one catalog. The app uses it, and so do the CLI, MCP and your automations, with your permissions and approvals on every path. What you do by hand, you can hand over to an agent.',
      `${actions.html}${more([['/features/actions', 'Actions and approvals'], ['/features/plugins', 'Plugins, MCP and skills']])}`, actions.mount),

    reason('sandboxes', 'Your laptop, a sandbox, a server, the cloud. All at&nbsp;once.', 'You don’t pick one forever. Run everyday work directly on your laptop, isolate a risky refactor in a sandbox on your own machine or server, offload heavy tests to a dedicated team cloud VM, and spin up an ephemeral cloud sandbox for an overnight issue. All four in the same workspace.',
      `${computeTopologyHTML({ id: 'why-ctp', initial: 'laptop' })}${more([['/features/machines', `Compare all ${PROVIDER_COUNT} machine and sandbox provisioners`]])}`, (el) => mountComputeTopology(el)),

    reason('sync-pools', 'Your laptop stays&nbsp;cool.<br>The others do the heavy&nbsp;lifting.', 'Edit on your laptop with zero lag while encrypted Linked Workspaces keep remote machines in sync, Worker Pools absorb heavy tests, typechecks, builds, and searches, and supported Linux SSH folders or Coder workspaces open as Projects using a temporary SSH helper with no persistent daemon.',
      `<link rel="stylesheet" href="/r11/styles/components/worker-pool.css">${workerPoolHTML({ id: 'why-pool' }).replace(/<link[^>]*>/, '')}${more([['/features/remote-workspaces', 'How workspace sync and remote command pools route heavy commands']])}`, (el) => mountWorkerPool(el)),

    reason('ship', 'From an empty server<br>to a healthy&nbsp;app.', 'Create a server, harden it, install what it needs, deploy your app with previews, look after its database and watch it, with every change shown before it runs. Agents can fix staging on their own and ask you on your phone before they touch production.',
      side({ lab: 'servers/setup-review-ok', size: [2880, 3162], crop: [740, 330, 1640, 1240], mcrop: [1060, 570, 1330, 590], alt: 'Apply Secure web host to vps-1: SSH hardening, a firewall that lets in 22, 80 and 443, and Docker, each with its exact changes, before anything runs.' }, [
        ['Servers', 'Provision and harden a VPS, then watch and update it. <a href="/features/servers">Servers</a>'],
        ['Deployments', 'Describe your app, review the plan, preview it, ship it. <a href="/features/deployments">Deployments</a>'],
        ['Databases', 'Browse, tune and back up; agents read, writes ask first. <a href="/features/databases">Databases</a>'],
        ['Monitoring', 'A failing check becomes a session with the evidence attached. <a href="/features/monitoring">Monitoring</a>'],
      ], true)),

    reason('people', 'Teammates, bots and agents in one&nbsp;conversation.', 'Invite a teammate, add a bot, bring in a session. Everyone reads the same thread, and each agent answers the way you told it to. Reach it from Slack, email, Discord, Telegram or GitHub, and the reply goes back to where the question came from.',
      `${cast}${wide({ real: 'discussion.hero', crop: [318, 222, 2244, 1400], alt: 'A discussion called Launch room: two people and two agents, with a bot’s draft waiting for approval.' })}
      <ul class="wy-logos wy-logos--five" aria-label="Reachable from">${[['slack', 'Slack'], ['email', 'Email'], ['discord', 'Discord'], ['telegram', 'Telegram'], ['github', 'GitHub']].map(([id, name]) => `<li>${mark(id)}<span>${name}</span></li>`).join('')}</ul>${more([['/features/discussions', 'Discussions'], ['/features/channels', 'Channels']])}`, people.mount),

    reason('sharing', 'Share your chips.<br>Keep the&nbsp;plate.', 'Share sessions, machines and model accounts with your team, securely and on your terms. You say how much everybody may take.',
      `${chips.html}${facts([
        ['Keys, if you choose', 'Brokered by default: people run models with your account while the key stays on your machine. Or share a saved secret, encrypted end to end.'],
        ['Limits and usage', 'Caps per credential, member or Group, and who used what.'],
        ['Machines and sandboxes', 'Lend a machine, or let members launch from Team presets on a shared server or in the cloud, without seeing a cloud token.'],
        ['Live sessions', 'Steer the same session together while approvals stay with its owner. Can view, Can steer or Admin, and follow only what you care about.'],
      ])}${more([['/features/teams', 'Teams and sharing'], ['/features/secrets', 'Credentials and secrets']])}`, chips.mount, { bleed: true }),

    reason('boards-widgets', 'A workspace you and your agents can&nbsp;reshape.', 'Arrange sessions, machines and live widgets on boards, compose your own Home and Project pages, and let agents pin charts, tables and diagrams into the session or beside it. Share a board or a versioned document with your team.',
      `${wide({ r11: 'monitoring/widgets-home', size: [2880, 1920], crop: [652, 100, 2178, 1792], mcrop: [656, 756, 1090, 480], alt: 'A Home page arranged from widgets: workflow runs, machines, local services, app vitals for Rye &amp; Co. with 99.9% of requests worked, p95 request time, the slowest routes and the Checkout key flow under its limit.' })}${facts([
        ['Boards', 'Kanban columns or a free canvas of sessions and status.'],
        ['Agent-built widgets', 'Live charts, tables and diagrams, right in the transcript.'],
        ['Your Home, your way', 'Pick the widgets on your Home and Project pages.'],
        ['Artifacts', 'Versioned documents with comments, ready to share.'],
      ])}${more([['/features/boards', 'Boards and widgets'], ['/features/artifacts', 'Artifacts']])}`),

    reason('taste', 'An app you’ll enjoy spending the day&nbsp;in.', 'You will spend your day in here, so we treat it like a place to live: quiet when things are going well, clear when something needs you, and just as considered on a phone. Drag the line. Light and dark both got the same care.',
      compare.html, compare.mount),

    reason('yours', 'We can’t read your&nbsp;code.<br>By&nbsp;design.', 'Happier is an open-source app, end-to-end encrypted by default and yours to self-host. Bring your own agents, your own subscriptions and your own API keys. Your conversations are encrypted on your own devices, and we hold no key to read them.',
      `${room.html}${facts([
        ['Open source', 'MIT apps, CLI, and daemon. A server you can self-host for free under FSL-1.1-MIT.'],
        ['What still reads along', 'With an encrypted account, your content is encrypted before it reaches the server. The cloud agents and services you connect still receive what you send them.'],
        ['Bring what you have', `${N} coding agents · ${E} review engines · ${P} built-in plugins.`],
      ])}${more([['/features/self-hosting', 'Run your own Home: self-hosting'], ['/security', 'Encryption and security'], ['/features/secrets', 'Credentials and secrets']])}`, room.mount),

    {
      type: 'custom',
      id: 'minus',
      title: 'When Happier may not be for&nbsp;you.',
      lede: 'We’d rather tell you here than after an evening of setup.',
      html: `${shoes.html}${facts([
        ['You want a platform that hosts and watches your app for you.', 'Happier connects your agents to your repositories, deploy targets and monitoring. Running production for you isn’t what it does. A hosted platform may suit you better, and that’s a fine choice.'],
        ['You’re happy with one vendor’s agent in one vendor’s tools.', 'If that’s working, keep it. Happier earns its place when you use more than one agent, machine or account.'],
        ['You’d rather not run anything yourself.', 'Agents run on machines you choose, so there is an install and a little setup. We’ve made it friendly, but it isn’t nothing.'],
      ])}`,
      mount: shoes.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'total',
      title: 'Twenty reasons.<br>Nobody gets back in the&nbsp;car.',
      html: `<div class="wrap">${ledger}</div>${car.end}`,
      bleed: true,
    },
  ],

  close: {
    title: 'Plenty of good tools do some of this. We wanted all of it in one&nbsp;place.',
    text: 'So we built it, and made it open source. Join the 0.3 Alpha waitlist to try it with the agents and subscriptions you already have.',
  },
};
