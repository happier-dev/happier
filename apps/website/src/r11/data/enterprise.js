// Happier for companies: a page of its own at /enterprise, in the order a company decides: who has the say (#rollout and on), how it gets to hundreds
// of computers and people (#first-morning), the daily work, told as one customer's wish that goes through thirteen stops (#journey), then what it
// costs, the bad day, and straight answers. Live scenes (../scenes/enterprise) open each chapter
// with something every office has been through; below them is the exact part, to be checked line by line.
//
// What the page may say: encryption claims are for supported Session content on encrypted Accounts; a Home can read content stored in plaintext
// mode, and the Machine that runs a Session sees what is sent to it. SSO alone removes nobody. Policy covers the computers that have the file,
// and is no protection against a modified app. No certifications. Neighbours go deeper: /features/teams, /features/managed-sign-in,
// /features/self-hosting, /features/secrets, /features/actions, /features/machines and /security. Styles: /features/enterprise.css.
import { ENTERPRISE_DEPLOY_URL, ENTERPRISE_DOCS_URL } from '../../data/enterprise';
import { NAMED_AGENTS } from '../agentRoster';
import * as A from '../engines/aui.js';
import { computeTopologyHTML, mountComputeTopology } from '../engines/compute-topology.js';
import { treeMark } from '../engines/tree-mark.js';
import * as blind from '../scenes/enterprise/blind.js';
import * as camel from '../scenes/enterprise/camel.js';
import * as caravan from '../scenes/enterprise/caravan.js';
import * as cars from '../scenes/enterprise/cars.js';
import * as commute from '../scenes/enterprise/commute.js';
import * as cutter from '../scenes/enterprise/cutter.js';
import * as doors from '../scenes/enterprise/doors.js';
import * as ebike from '../scenes/enterprise/ebike.js';
import * as foil from '../scenes/enterprise/foil.js';
import * as journey from '../scenes/enterprise/journey.js';
import * as music from '../scenes/enterprise/music.js';
import * as notes from '../scenes/enterprise/notes.js';
import * as party from '../scenes/enterprise/party.js';
import * as plant from '../scenes/enterprise/plant.js';
import * as pocket from '../scenes/enterprise/pocket.js';
import * as printer from '../scenes/enterprise/printer.js';
import * as rides from '../scenes/enterprise/rides.js';
import * as rollout from '../scenes/enterprise/rollout.js';
import * as snow from '../scenes/enterprise/snow.js';
import * as tabs from '../scenes/enterprise/tabs.js';
import * as tower from '../scenes/enterprise/tower.js';
import * as tray from '../scenes/enterprise/tray.js';
import * as usual from '../scenes/enterprise/usual.js';
import * as wall from '../scenes/enterprise/wall.js';
import * as week from '../scenes/enterprise/week.js';
import * as whisper from '../scenes/enterprise/whisper.js';
import { facts } from '../scenes/markup.js';
import { mountTogether, togetherHTML } from '../scenes/teams/session-demo.js';

const CONTACT = 'mailto:hello@happier.dev?subject=Happier%20for%20our%20company', SELF_HOST = 'https://docs.happier.dev/self-hosting/self-host-runtime';
const link = (href, label) => `<a href="${href}"${href.startsWith('https:') ? ' target="_blank" rel="noopener"' : ''}>${label} <span class="arrow" aria-hidden="true">→</span></a>`;
/** Quiet links under a scene: [where to, what it says]. */
const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => link(href, label)).join('')}</p>`;

// The same project, Northstar Checkout, as each trade sees it (#by-trade), in recreations of the app's own surfaces.
// Code: Team Sessions across the project, so people see who is fixing what before they start; #together then shows one of
// those sessions being steered.
const ROLE_CODE = A.sheet('Team sessions', 'Northstar Checkout · shared work you can open', `
  ${A.group({ title: 'Active now', rows: [
    A.row({ g: 'm:claude', title: 'Apple Pay sheet on iPhone', sub: 'Responsible: Priya Nair', meta: 'Running' }),
    A.row({ g: 'm:codex', title: 'Tax rounding in the cart', sub: 'Responsible: Ben Ortiz', meta: 'Running' }),
    A.row({ g: 'm:claude', title: 'Faster order lookup', sub: 'Responsible: Jules Chen', meta: 'Idle' }),
    A.row({ g: 'branch', title: 'Review: saved cards at checkout', sub: 'Responsible: Ana Ruiz · Codex and CodeRabbit, 2 findings', meta: 'Needs you' }),
  ] })}`);
const ROLE_DESIGN = A.sheet('Checkout redesign', 'Design · Northstar Checkout', `
  ${A.group({ title: 'Client preview', desc: 'A frozen copy at a stable link. Comments need no sign-up.', rows: [
    A.row({ g: 'globe', title: 'Preview v3', sub: 'Frozen · opened 14 times', right: A.btn('Copy link') }),
    A.row({ g: 'chat', title: '4 client comments', sub: '“Keep the total visible on phones.”', meta: 'Unread' }),
  ] })}
  ${A.group({ title: 'Hand off', rows: [A.row({ g: 'terminal', title: 'Send 2 frames to a session', sub: 'Fix checkout layout · Jules Chen', chev: true })] })}`);
const ROLE_GROWTH = A.sheet('Checkout is faster now', 'Social draft · from Checkout hero v3', `
  ${A.group({ title: 'Publishing', rows: [
    A.row({ g: 'clock', title: 'LinkedIn and X', sub: 'Thursday 10:00', meta: 'Scheduled' }),
    A.row({ g: 'shield', title: 'Waiting for approval', sub: 'Maya Park' }),
  ] })}
  ${A.group({ title: 'After the deploy', rows: [
    A.row({ g: 'search', title: 'SEO crawl', sub: '2 findings on /checkout', chev: true }),
    A.row({ g: 'chart', title: 'Search Console', sub: 'Checkout clicks this week', meta: '+12%' }),
  ] })}`);
const ROLE_DEPLOY = A.sheet('Release 2.4', 'Northstar Checkout · deployed to shop-prod', `
  ${A.group({ title: 'Before and after this deploy', rows: [
    A.row({ g: 'activity', title: 'Checkout p95', meta: '1.2 s → 1.9 s' }),
    A.row({ g: 'chart', title: 'Conversion', meta: '3.1% → 3.0%' }),
    A.row({ g: 'circleCheck', title: 'Uptime checks', meta: '3 of 3 passing' }),
  ] })}
  ${A.group({ rows: [A.row({ g: 'm:claude', title: 'Diagnosis session started', sub: 'Claude Code compares traces from before and after', chev: true })] })}`);
const ROLE_PRODUCT = A.sheet('Checkout in 14 languages', 'Plan · Northstar Checkout', `
  ${A.group({ title: 'Needs you', rows: [
    A.row({ g: 'chat', title: 'Which countries come first?', sub: 'Claude asks · 3 tasks wait for it', right: A.btn('Answer', 'primary') }),
  ] })}
  ${A.group({ title: '9 of 14 done', rows: [
    A.row({ g: 'm:claude', title: 'Prices with the right comma', sub: 'Claude Code', meta: 'Running' }),
    A.row({ g: 'user', title: 'Read the German texts', sub: 'Jonas', meta: 'Next' }),
    A.row({ g: 'circleCheck', title: 'Texts out of the code', sub: 'Codex', meta: 'Done' }),
  ] })}`);
const ROLE_SUPPORT = A.sheet('Charged twice', 'Email · 3 customers wrote the same', `
  ${A.notice({ title: 'Draft, only you can see it', text: '“You’re right, that was one time too many. The money is on its way back.”', acts: `${A.btn('Decline')}${A.btn('Post', 'primary')}` })}
  ${A.group({ title: 'What they have in common', rows: [
    A.row({ g: 'm:codex', title: 'The button can be pressed twice', sub: 'Looked at all three together' }),
    A.row({ g: 'branch', title: 'Fix: one payment per order', sub: 'Responsible: Ben Ortiz', meta: 'In review' }),
  ] })}`);
const ROLE_SECURITY = A.sheet('Ben Ortiz', 'People · Northstar Home', `
  ${A.group({ rows: [
    A.row({ g: 'shield', title: 'Signs in with Okta', sub: 'Active · account since March', meta: 'Member' }),
    A.row({ g: 'user', title: 'Release Engineering', sub: 'Team · member', chev: true }),
    A.row({ g: 'laptop', title: '2 machines, 1 API token', sub: 'Counted, never shown' }),
  ] })}
  ${A.group({ title: 'Recent changes', rows: [
    A.row({ g: 'shield', title: 'Tried to change an Action policy', sub: 'Team owner only', meta: 'Refused' }),
  ] })}
  <span class="aui-acts">${A.btn('Sign out everywhere')}${A.btn('Disable account')}</span>`);
const ROLE_PAYS = A.sheet('December', 'Board · Team Northstar', `
  ${A.group({ title: 'What it was used for', rows: [
    A.row({ g: 'terminal', title: 'Engineering', sub: '61 pull requests', right: A.meter(0.62, '62%') }),
    A.row({ g: 'pencil', title: 'Design and marketing', sub: '18 pages, 40 posts', right: A.meter(0.24, '24%') }),
    A.row({ g: 'chat', title: 'Support', sub: '212 drafts', right: A.meter(0.14, '14%') }),
  ] })}
  ${A.group({ rows: [A.row({ g: 'sliders', title: 'Limit for each person', sub: 'Stops one, and nobody else', meta: 'Per week', chev: true })] })}`);

// Home Activity (#home-activity): admitted Team, administration and confirmed Machine events, each with its actor, resource,
// action and outcome, filterable by source. Shared .aui sheet (segmented filter, ItemGroup rows, tabular meta).
const HOME_ACTIVITY = A.sheet('Activity', 'Northstar Home · today', `
  ${A.seg(['All', 'Teams', 'Home', 'Machines'], 0)}
  ${A.group({ rows: [
    A.row({ g: 'user', title: 'Maya Park invited Ben Ortiz', sub: 'Team Release Engineering · invitation', meta: 'Done' }),
    A.row({ g: 'sliders', title: 'Dana Lee turned off public links', sub: 'Home settings', meta: 'Done' }),
    A.row({ g: 'server', title: 'Jules Chen enrolled build-03', sub: 'Machine · confirmed by the machine', meta: 'Done' }),
    A.row({ g: 'shield', title: 'Ben Ortiz changed an Action policy', sub: 'Deploy to production · Team owner only', meta: 'Refused' }),
  ] })}`);

/** The compute map (#compute-map), framed for a company. Capacity and lifetime are set per preset. */
const MAP = computeTopologyHTML({
  id: 'ent',
  initial: 'team',
  label: 'Where your team’s sessions run',
  detail: {
    team: {
      title: 'A shared team server, one sandbox per session',
      text: 'An admin connects one server and publishes a preset. Members start sessions from New Session, each session runs in its own Docker sandbox enrolled to that member, and the server’s keys stay with the admin.',
      link: { href: '/features/teams#shared-compute', label: 'How Teams share compute' },
    },
    cloud: {
      title: 'Cloud sandboxes members start on demand',
      text: 'A Team preset can create a Vercel, Daytona or E2B sandbox for one session when a member presses Send. The provider token stays on the custodian’s machine; members only ever see their own sandbox.',
      link: { href: '/features/machines#lazy-start', label: 'How a cloud sandbox starts' },
    },
  },
});

/** Three ways to run, each with a small list from the app: [mark, name, what it is, its state]. */
const WAYS = [
  {
    id: 'sandboxes-on-demand', head: 'Team sandbox · 3 of 8 running', title: 'Ephemeral and team sandboxes on demand', link: ['/features/machines', 'Machines and sandboxes'],
    rows: [['docker', 'Review the checkout PR', 'Ana · Docker on acme-shared', 'Running'], ['e2b', 'Fix the flaky upload test', 'Ben · E2B sandbox', 'Running'], ['vercel', 'Try the Postgres 17 migration', 'You · Vercel sandbox', 'Starting']],
    text: 'Each session gets its own sandbox from a Team preset, on a shared server or on Daytona, E2B, Vercel, Modal or Fly, and nobody is handed the provider token.',
  },
  {
    id: 'hosts-or-laptops', head: 'Machines in one workspace', title: 'A shared build host or developer laptops', link: ['/features/servers', 'Servers'],
    rows: [['hetzner', 'hz-build', 'Build host · Ana, Ben and 4 more', 'Shared'], ['digitalocean', 'do-ci-2', 'CI runner · Platform Team', 'Shared'], ['apple', 'maya-mbp', 'Maya’s laptop', 'Personal']],
    text: 'Connect Hetzner or DigitalOcean build servers in your cloud or VPC, open folders on Coder workspaces and SSH hosts, and keep engineers’ own laptops in the same workspace.',
  },
  {
    id: 'run-it-yourself', head: 'What is yours', title: 'Your infrastructure, your key, your policy', link: ['/features/self-hosting', 'Self-hosting guide'],
    rows: [['', 'Your infrastructure', 'happier.acme.internal · Kubernetes, Postgres, S3', '', 'server'], ['', 'Your key', 'Made on your devices, never by the Home', '', 'key'], ['', 'Your policy', '<code>"permissionCeiling": "acceptEdits"</code>', '', 'shield']],
    text: 'Run the Home inside your network, keep encryption keys on your devices, and lock managed desktops to your rules with one policy file.',
  },
];
const ways = `<div class="en-ways">${WAYS.map((w) => `<article id="${w.id}"><p class="en-ways__h">${w.head}</p><ul>${w.rows.map(([mark, name, sub, state, icon]) => `<li><i aria-hidden="true">${mark ? treeMark(mark) : A.icon(icon, 18)}</i><b>${name}</b><span>${sub}</span>${state ? `<em>${state}</em>` : ''}</li>`).join('')}</ul><h3>${w.title}</h3><p>${w.text}</p><p class="en-ways__l">${link(...w.link)}</p></article>`).join('')}</div>`;

/** Who decides what, from the whole Home down to one Action, below the scene about whose choice counts. */
const LAYERS = facts([
  ['<a href="/features/self-hosting">The Home</a>', 'Its owner and admins: sign-in, who may join and create Teams, encryption, how long things are kept, and which features are on. One that is off is hidden in every app instead of failing mid-run.'],
  ['<a href="/features/teams">A Team</a>', 'Its owners and admins: roles, Groups, directory sync, what is shared and with whom outside, shared accounts and their limits.'],
  ['<a href="/features/machines">A computer</a>', 'Its owner: who may use it and in which role, the sandboxes on it, how many and for how long.'],
  ['<a href="/features/managed-sign-in#devices">A work device</a>', 'Your device management, with the policy: locked to your Home, the agents you allow, the highest permission mode.'],
  ['<a href="/features/actions">One action</a>', 'Off, Ask first or Allowed: for each agent, automation, voice, the command line, and each computer.'],
]);

/** Who can read a shared Session, wherever the Home runs: the exact part below the scene. */
const READERS = `${facts([
  ['You and your people', 'You and authorized teammates can read it. Your devices hold the keys and decrypt.'],
  ['The Happier Home', 'Holds encrypted Session content: it syncs ciphertext, and runs membership and policy. On an Account without encryption it can read what it stores.'],
  ['The computer that runs it', 'Sees what it runs, and reads what is sent to it, to run the agent.'],
  ['What you turn on', 'Hosted services, including Happier Voice and Always-On, can process the data they receive.'],
])}${more(['/security', 'Security architecture'], ['/security#post-quantum', 'Why post-quantum matters'])}`;
const WHERE = facts([
  ['Happier Cloud', `Built in Switzerland, and hosted in the EU. Nothing to install or keep running: start a team, invite people and connect your machines. ${link('/plans', 'See the plans')}`],
  ['Your own servers', `Free, with the same features. Run the Home inside your network on one Docker container with SQLite, or on Kubernetes with Postgres, S3 and Redis. ${link(SELF_HOST, 'Self-host guide')}`],
  ['Choose the house you want to stay in', 'An Account and its data belong to one Home. <a href="#faq">What that means if you change later</a>'],
]);

/** What a legal department asks for: [what, what it says, where it stands]. From docs/legal; keep the numbers in step with it. */
const LEGAL = 'https://docs.happier.dev/legal/';
const PAPERS = `<dl class="en-pap">${[
  ['Data processing agreement', 'Under GDPR Article 28 and the Swiss FADP. It applies by itself when a company uses Happier Cloud, and there is a signed copy if you need one.', 'dpa', 'Read it'],
  ['Who processes what', 'Every company that handles data for Happier Cloud, for which feature and where. You hear of a new one at least 30 days before, and can object.', 'subprocessors', 'See the list'],
  ['If something leaks', 'We tell you without undue delay, where feasible within 48 hours after we know, with what you need for your own reports.', 'dpa', 'The exact words'],
  ['If somebody finds a hole', 'Reports are answered within 5 business days and judged within 10. Fixes come with a public notice.', 'security', 'How we handle it'],
  ['When you leave', 'Export your data first. Afterwards it is deleted within 90 days, except what the law makes us keep.', 'dpa', 'What is deleted'],
  ['What we don’t have', 'No certificate, and no audit from outside. The code is public, so your people can look for themselves.', 'security', 'What protects data'],
].map(([what, says, page, label]) => `<div><dt>${what}</dt><dd>${says} ${link(LEGAL + page, label)}</dd></div>`).join('')}</dl>
  <p class="en-foot">Run your own Home, and your data stays on your servers. Then these papers cover only what you still use from us.</p>`;

// What a month looks like for whoever pays (#first-month). The numbers are the example's.
const MONTH = A.sheet('The first month', 'Board · 24 people and their agents', `
  ${A.group({ title: 'What came of it', rows: [
    A.row({ g: 'branch', title: 'Changes online', sub: 'Each read by a person and an agent', meta: '86' }),
    A.row({ g: 'chat', title: 'Customers answered with a repair', sub: 'From the first mail to “it’s fixed”', meta: '31' }),
    A.row({ g: 'clock', title: 'Longest wait for a yes', sub: 'Production · Friday evening', meta: '14 h', attrs: 'data-needs' }),
  ] })}
  ${A.group({ title: 'What it used', rows: [
    A.row({ g: 'user', title: '19 own plans', sub: 'Paid by the people or by you, as before', meta: 'In use' }),
    A.row({ g: 'key', title: 'Shared account', sub: 'Within the limits for each person', right: A.meter(0.71, '71%') }),
    A.row({ g: 'server', title: 'Rented computers', sub: 'Spending limit for the month', right: A.meter(0.38, '38%') }),
  ] })}`);

/** The page's last word for a buyer. R11EnterprisePage puts the published Team terms where the comment is. */
const START = `<div class="ent-cta-box"><!-- team terms --><p class="en-start"><button type="button" class="btn btn--solid" data-open-waitlist="enterprise-start">Join 0.3 Alpha</button><a class="btn btn--ghost" href="${CONTACT}">Talk to us</a></p>
  <p class="en-foot">Self-host anytime, and export your sessions as Markdown or JSON. Metered features stop at your limit; you are never billed past your plan.</p>${more(['/plans', 'Plans &amp; pricing'], ['/security', 'Security architecture'], [ENTERPRISE_DOCS_URL, 'Server auth docs'], [ENTERPRISE_DEPLOY_URL, 'Docker deployment docs'])}</div>`;

// 1x and 2x captures from the pages that own them. Each crop ends where the app has a gap.
const SIGN_IN = { r11: 'self-hosting/hcSignin-RA', size: [1440, 1500], density: 1, crop: [640, 150, 610, 680], mcrop: [650, 400, 430, 268] };
const ROOM = { r11: 'discussions/room-hero', size: [2880, 1880], crop: [0, 0, 2880, 1880] };
const SHARE = { r11: 'teams/cred-share', size: [2880, 1880], crop: [880, 80, 1120, 800] };

export default {
  // A page beside the features: it brings its own name, icon and sky.
  feature: { label: 'Happier for companies', icon: 'team', sky: 'calm', palette: 'indigo' },
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Your whole company.<br>And its agents. In one place.',
    lede: `One workspace from the first idea to the customer who writes back, for product, design, engineering, marketing, support and operations. Hosted by us or by you. <a href="${CONTACT}">Talk to us</a>`,
    scene: tower.html,
    mount: tower.mount,
  },

  sections: [
    {
      type: 'gets',
      id: 'start-here',
      title: 'What does your company<br>want to know first?',
      items: [
        { icon: 'lock', title: 'Who has the say?', text: 'One policy for every computer, your own sign-in, keys that stay put, and a list of who changed what.', href: '#rollout' },
        { icon: 'team', title: 'How do we get everybody in?', text: 'Hundreds of computers and people, each ready on the first morning.', href: '#first-morning' },
        { icon: 'sessions', title: 'What do we do with it all day?', text: 'From one customer’s wish to the answer she gets, with everybody who works on it.', href: '#journey' },
        { icon: 'gauge', title: 'What does it cost?', text: 'Limits that hold, for people, for keys and for rented computers. And what came of it.', href: '#spending' },
        { icon: 'repeat', title: 'What if something goes wrong?', text: 'Your Home is down, a computer is gone, or we are. The work goes on.', href: '#continuity' },
        { icon: 'file', title: 'What does legal need?', text: 'The data agreement, who processes what and where, and how we report a leak.', href: '#papers' },
      ],
    },

    // ── Who has the say: the file, the sign-in, the plugins, the rules, the keys, the people, the papers.
    {
      type: 'custom',
      id: 'rollout',
      title: 'One policy.<br>Every computer.',
      lede: 'You decide which Home counts, which agents may run and how far they go. Write it down once, and hundreds of Happier installations follow it. Change a line and watch.',
      html: `${rollout.html}${facts([
        ['Sent the way you send the rest', 'With your device management: a file on Windows and Linux, a file or a profile on macOS, and the same policy for managed iPhones, iPads and Android phones. No password or key goes in.'],
        ['Tried before it goes out', '<code>happier policy check</code> finds a mistake in a draft, and <code>happier policy show</code> says what holds on a computer and where it came from.'],
        ['A typing error opens no door', 'A file with a mistake isn’t skipped. Happier says which field is wrong, and sets up nothing until it is right.'],
        ['Straight to their Team', 'Name a Team in the file, and people see its sign-in as soon as they open the app. <a href="/features/managed-sign-in#managed-devices">Laptops, phones and servers</a>'],
      ])}`,
      mount: rollout.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'who-decides',
      title: 'Set it for everybody.<br>Change it where needed.',
      lede: 'The company plays lift music, a Team would rather have samba. With settings it’s the same: suggest one for all, and a Team, a person or a project can choose its own. The nearest one counts. What has to hold, you require.',
      html: `${music.html}${LAYERS}<p class="en-foot">From far to near: the company, the Home, a Team and its Groups, you, a project, a preset, one step. A Team can fix a value, too; if the company requires one, the company’s counts. Every setting says whose choice it is, and each change to the Home is recorded in Activity.</p>${more(['/features/teams#settings-levels', 'How it works in a Team'], ['/features/projects#own-rules', 'Rules of a project'])}`,
      mount: music.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'governance-spots',
      label: 'Sign-in and model credentials, in the app',
      items: [
        {
          id: 'sign-in',
          title: 'Sign in the way your company does.',
          text: 'People sign in with your identity provider: Okta, Entra ID, SAML through WorkOS, GitHub or a certificate on each work device. Test it on yourself first, and see who a change affects before you save it. Directory groups such as Release Engineering become Groups in Happier.',
          points: [
            'Owner and Admin roles are granted by Team owners, never minted by the directory',
            'Decide whether Teams may use the Home’s providers; providers set by your deployment show as read-only',
            'Invite by link or email, or admit people from your directory',
            'Send the same settings to work laptops and phones',
          ],
          link: { href: '/features/managed-sign-in', label: 'How company sign-in works' },
          pic: { ...SIGN_IN, alt: 'Sign-in providers for a Home: GitHub sign-in ready, WorkOS needing a client ID, Okta tested, Entra ID needing a retest, Acme SSO set by the deployment, and a GitHub App verified on two organisations' },
          cap: 'GitHub, WorkOS and company sign-in for one Home.',
        },
        {
          id: 'share-an-account',
          flip: true,
          title: 'You share it by name.',
          text: 'Pick a Team, a Group or a person, and the account is theirs to use. Teammates use the account through your machine; the key never leaves it.',
          points: ['You see everybody who can use it, in one sheet', 'Take a name off, and it counts from the next request'],
          link: { href: '/features/secrets', label: 'Every way to share a secret' },
          pic: { ...SHARE, alt: 'Share sheet for a connected model account: the owner, a friend and a Team at Can use it, with runs going through the owner’s machine' },
          cap: 'Teammates use the account through your machine; the key never leaves it.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'company-plugins',
      title: 'Which plugins may in?<br>You decide, once.',
      lede: 'A company car has a first-aid kit, may have fluffy dice, and doesn’t play La Cucaracha. Say the same about plugins, once, for every computer you manage.',
      html: `${cars.html}${facts([
        ['A list of your own', 'Your plugins stand in the Store beside the others. The packages can come from your own npm registry, inside your network.'],
        ['The same answer for everybody', 'The app, the command line and the agents all go by it. An agent can’t install what you have blocked.'],
        ['The tools of an MCP server', 'Set each one to Off, Ask or Allow. One that doesn’t say it only reads counts as one that writes. <a href="/features/plugins#tool-rules">A light for every tool</a>'],
        ['What it is, and what it isn’t', 'It decides what Happier installs and loads. A plugin that runs is trusted code, so choose yours with care. <a href="/features/plugins#trust-boundary">What a plugin can do</a>'],
      ])}`,
      mount: cars.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'own-plugins',
      title: 'Build your own plugin.<br>Give it to the whole company.',
      lede: 'Something your people do every day has no button? Ask an agent for one. It builds the plugin and tests it, you look at it, and then everybody has it.',
      html: `${cutter.html}${facts([
        ['What it can be', 'A page or a panel in the app, an action your agents can use, a connection to your ticket system, or an agent of your own. <a href="/features/plugins">What plugins can do</a>'],
        ['Looked at before it runs', 'You see what a plugin adds and what it reaches before it is installed. When an agent asks to install one, the question waits in your Inbox.'],
        ['In your own house', 'Pack it, put it in your npm registry and on your list. Neither has to be on the internet, as long as your computers reach them.'],
        ['Offered or required', 'People take an offered plugin from the Store. A required one arrives by itself, stays on, and is looked for again when a session starts. <a href="#company-plugins">Which plugins may in</a>'],
      ])}`,
      mount: cutter.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'governance',
      title: 'Set the rule once.<br>It works nights, too.',
      lede: 'A rule in a wiki needs somebody who reads it. A rule in Happier’s policy file is already on every computer you manage, and holds when nobody is looking.',
      html: `${notes.html}${facts([
        ['One policy, sent your way', 'Install <code>policy.json</code> with the device management you already use. The desktop app, the CLI and the daemon read it when they start.'],
        ['What it can hold', 'Your Home, the agents you allow, the highest permission mode, settings for new sessions, and features that stay off.'],
        ['Suggest or lock', 'A suggested setting is where people start. A locked one says who set it, and how to reach them.'],
        ['As far as your computers go', 'It covers the computers you manage. On somebody’s own computer, your Home and your Teams still decide what they can open. <a href="/features/managed-sign-in#devices">See managed devices</a>'],
      ])}`,
      mount: notes.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'everything-ready',
      title: 'Connect a tool once.<br>Everybody can use it.',
      lede: 'You decide which tools, accounts and models your people and their agents work with. For whoever works here, the doors just open. Nobody goes round asking for a key.',
      html: `${doors.html}${facts([
        ['MCP servers', 'Put the servers your people need into a company plugin, with their address and settings. It arrives with your other plugins, and you say for each tool: Off, Ask or Allow.'],
        ['Accounts and models', 'Share a model account with a Team or a Group. They run on it, and its key stays on the computer that holds it. <a href="#credentials">How that works</a>'],
        ['Signed in as themselves', 'Where a service should know who it is, each person signs in once, and their agents work with that sign-in on all their computers.'],
        ['Secrets, only if they’re needed', 'Share a value with a Team, encrypted. An agent gets it where it’s used, not in the chat, and you see who used it.'],
        ['Skills, prompts and a crew', 'Add how you work: documents each session reads first, presets, roles and crews that belong to the Team and stay when somebody leaves.'],
        ['Ready on the first morning', 'Choose what new members get, and look at it the way they will. <a href="#first-morning">Her first day</a>'],
      ])}`,
      mount: doors.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'home-activity',
      label: 'Home Activity',
      items: [
        {
          id: 'activity',
          title: 'See who changed what across the Home.',
          text: 'Activity records Team membership, Home administration and confirmed Machine events. Each entry names the person, the resource, the action and how it ended, including refusals.',
          points: [
            'Filter by Teams, Home or Machines',
            'Policy changes show beside the requests they allowed or refused',
            'The opt-in Approval reviewer is separate: it answers routine tool prompts, never Action requests',
          ],
          link: { href: '/features/actions#approvals', label: 'Set Action policies' },
          pic: { html: HOME_ACTIVITY, ar: 1.15, w: 480, alt: 'Activity for the Northstar Home: an invitation, public links turned off, a machine enrolled, and a refused Action policy change.' },
          cap: 'Four events today, each with its person, resource and outcome.',
        },
      ],
    },

    {
      type: 'extras',
      id: 'controls',
      title: 'What you can set,<br>and what you can see.',
      items: [
        { icon: 'check', title: 'Production asks first, staging moves on', text: 'Every action works from the app, agents, automations, voice, the CLI and MCP. Set each to Off, Ask first or Allowed per machine, and optionally enable the separate opt-in Approval reviewer for routine tool prompts.', href: '/features/actions' },
        { icon: 'database', title: 'Data access per database', text: 'Choose who may change data in each Environment and set agents to None, Read, or Read and write. Everyone else reads only, and agent writes ask first with the exact SQL.', href: '/features/databases' },
        { icon: 'team', title: 'Team sharing defaults', text: 'Set whether sessions start private, shared or always shared, who may share outside the Team and who sees Reviews. Archive a Team to stop its access and keep its history.', href: '/features/teams' },
        { icon: 'clock', title: 'Retention with a dry run', text: 'Set how long the Home keeps inactive sessions, usage records, automation runs and audit history, and count what each rule would delete before it runs.', href: '/features/self-hosting' },
        { icon: 'file', title: 'See every admin change', text: 'Home Activity records administration and confirmed Machine events with actor, resource, action and outcome, and never logs secret values.', href: '/features/self-hosting' },
        { icon: 'devices', title: 'Device sign-ins &amp; offboarding', text: 'See every device and terminal signed in to an account and sign them out, with its API tokens if you choose. Disable an account, and directory sync removes people from Teams.', href: '/security' },
        { icon: 'key', title: 'Recovery key', text: 'A recovery key restores an encrypted account on a new device. The Home cannot do it for you, because it cannot read your sessions.', href: '/security' },
        { icon: 'globe', title: 'What may leave the company', text: 'Let anyone share outside the Team, only admins, or nobody. Turn public links off for the whole Home, and set the personal browser to Allow, Capture only or Block.', href: '/features/teams#session-policy' },
        { icon: 'plug', title: 'Tools of MCP servers', text: 'Off, Ask or Allow for each tool. It also works where Claude Code only accepts servers from your company’s list.', href: '/features/plugins#tool-rules' },
        { icon: 'search', title: 'Your logs stay with you', text: 'Traces, logs and stack traces of your apps stay on a computer you own.', href: '/features/telemetry#privacy' },
        { icon: 'terminal', title: 'Scoped API tokens', text: 'Account tokens carry only the access they were granted, expire when you choose and can be revoked. Team credentials issue their own broker keys.', href: '/features/cli-sdk' },
        { icon: 'lock', title: 'See who used each secret', text: 'Saved secrets and Team credentials show who used a value and who revealed it, as separate events.', href: '/features/secrets' },
      ],
    },

    {
      type: 'custom',
      id: 'credentials',
      title: 'Share models,<br>not keys.',
      lede: 'Teammates run models on a shared account through Happier’s broker, while the key stays on the machine that holds it.',
      html: `${camel.html}${facts([
        ['Any account you have', 'Share a connected account (Anthropic, OpenAI, Google, OpenRouter or your own gateway) with a Team, a Group or chosen people.'],
        ['Limits that count', 'Per credential, member, Group or person, on requests, tokens or cost. A request policy narrows models, request formats and reasoning effort.'],
        ['Off the list', 'Remove someone and their next brokered request stops. Track shared-credential use by person, model or session.'],
        ['If a value is really needed', 'Give it as a saved secret, encrypted end to end. Brokered is the default; giving the value directly is a separate choice, and the share sheet says so. <a href="/features/shared-access">Shared access, for everything your teams use</a>. <a href="/features/teams#keys">How key sharing works</a>'],
      ])}`,
      mount: camel.mount,
      bleed: true,
    },

    {
      type: 'gets',
      id: 'they-will-ask',
      title: 'What your security team will ask.',
      lede: 'Send them this list. Behind each question is the exact answer, also where the answer has a limit.',
      items: [
        { icon: 'lock', title: 'Who can read our conversations?', text: 'You, the people and the computers you give a session to. What the Home can and can’t read is said per storage mode.', href: '#storage' },
        { icon: 'person', title: 'What happens when somebody leaves?', text: 'One account is disabled, and its sign-ins, computers and tokens stop with it.', href: '#leaving' },
        { icon: 'key', title: 'Where are our keys?', text: 'On the computer you choose. Whoever uses a shared account never receives its key.', href: '#credentials' },
        { icon: 'check', title: 'Who can stop an agent?', text: 'Every action can be off, ask first or be allowed, and the policy sets the highest mode on the computers you manage.', href: '#governance' },
        { icon: 'file', title: 'Can we see what was changed?', text: 'Home Activity names the person, the thing, the action and how it ended.', href: '#home-activity' },
        { icon: 'server', title: 'Can we run it ourselves?', text: 'Yes, with the same features, on one container or on Kubernetes. The code is there to be read.', href: '#hosting' },
        { icon: 'globe', title: 'Can people change what we set?', text: 'What you suggest, yes. What you require, no, and the setting says who decided it.', href: '#who-decides' },
        { icon: 'plug', title: 'What do plugins and MCP servers get to do?', text: 'You say which plugins may in and set every tool of a server to Off, Ask or Allow. A plugin that runs is trusted code.', href: '#company-plugins' },
        { icon: 'devices', title: 'Can we set it for everybody?', text: 'Yes, with one policy: your Home, the agents, the highest mode, plugins that must be there and plugins that may not.', href: '#rollout' },
        { icon: 'team', title: 'Are our people being watched?', text: 'No. Each person decides what of their own use a Team sees, and what they wrote is never part of it.', href: '#your-numbers' },
        { icon: 'repeat', title: 'What if you are gone tomorrow?', text: 'The code is public, your own server is free, and your sessions can be taken along.', href: '#continuity' },
        { icon: 'plan', title: 'Where is the data agreement?', text: 'It applies by itself. So does the notice before a new company processes your data.', href: '#papers' },
      ],
    },

    {
      type: 'custom',
      id: 'storage',
      title: 'Your people read it.<br>The server can’t.',
      lede: 'With end-to-end encryption, a session is written so that only your side can read it. To the Home that stores it and hands it on, ours or yours, it is scribble. Session keys are protected with post-quantum-ready encryption.',
      html: `${foil.html}${READERS}`,
      mount: foil.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'hosting',
      title: 'Hosted by us or by you.<br>The same either way.',
      lede: 'Happier Cloud or your own servers, with the same features. You choose the house. Your agents run on the machines you pick, whichever it is.',
      html: `${commute.html}${WHERE}`,
      mount: commute.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'your-numbers',
      title: 'You decide what<br>your company sees.',
      lede: 'What agents cost is the company’s business. What somebody wrote to them isn’t. Each person decides how much of their own use a Team sees, and it begins with nothing.',
      html: `${blind.html}${facts([
        ['For the works council', 'Nothing about a person’s own use is shared until that person chooses it. Prompts, messages, code, file names, folders and computers are never part of it.'],
        ['Changed at any time', 'Choose less, and it counts at once, also for the days before. Leave the Team, and the Home deletes the names.'],
        ['Seen before it’s saved', 'The page shows your own line the way the owners will read it.'],
        ['What the Team shares is counted', 'For accounts and keys that belong to the company, use is recorded by person, model and session, because somebody has to pay for it. <a href="#credentials">Shared accounts</a>'],
      ])}`,
      mount: blind.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'leaving',
      title: 'Somebody leaves.<br>The work stays.',
      lede: 'Disable the account, and everything that hangs on it stops together. Nobody goes through a list of twenty places.',
      html: `${pocket.html}${facts([
        ['At once', 'Disabling an account signs it out on every device, disconnects its computers and revokes its access tokens.'],
        ['With your directory', 'Directory sync takes people off a Team when they leave your directory. Sign-in alone does not, so pair the two.'],
        ['What stays', 'What they wrote and shared with the Team stays, with their name. So do the documents, roles, crews and presets the Team owns. If only they can open a result, Happier names it and asks them to pass the key on before they leave the Team. A secret somebody has already read can’t be recalled: change that one.'],
        ['Not sure yet?', 'Suspend them in the Team instead. Their Groups are kept, and access comes back when you say so.'],
      ])}`,
      mount: pocket.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'papers',
      title: 'The small print,<br>in ordinary size.',
      lede: 'For whoever has to sign it. Each line leads to the full text.',
      html: `${wall.html}${PAPERS}`,
      mount: wall.mount,
      bleed: true,
    },

    {
      type: 'extras',
      id: 'why',
      title: 'Why teams pick Happier',
      items: [
        { icon: 'devices', title: 'One policy for every computer', text: 'Your Home, your agents and your limits on hundreds of computers, sent with the device management you have.', href: '#rollout' },
        { icon: 'check', title: 'Your sign-in, your rules', text: 'SSO and directory sync, approvals per action and machine, and managed computers configured with policy.json.', href: '#governance' },
        { icon: 'key', title: 'Model keys never handed out', text: 'Members run models through a shared account while the key stays on one machine, with limits per person.', href: '#credentials' },
        { icon: 'lock', title: 'Encrypted on your devices', text: 'Encrypted Accounts protect supported Session content end to end. Your Home can read content stored in plaintext mode.', href: '#hosting' },
        { icon: 'person', title: 'A first morning without a ticket', text: 'New people sign in with the company’s account, and repositories, models and a first task are ready.', href: '#first-morning' },
        { icon: 'clock', title: 'In your company within a week', text: 'Two people begin on Monday. On Friday a first real thing goes out, and everybody had a part in it.', href: '#first-week' },
        { icon: 'plan', title: 'Suggested or required', text: 'Set it for the company, and let a Team, a project or a person choose its own where that is fine. What has to hold, holds.', href: '#who-decides' },
        { icon: 'terminal', title: 'Tools that are just there', text: 'MCP servers, accounts and models are connected once. Whoever works for you can use them, without going round for a key.', href: '#everything-ready' },
        { icon: 'plug', title: 'Your own plugins, for everybody', text: 'Ask an agent for the button your people are missing, and put it on every computer you manage.', href: '#own-plugins' },
        { icon: 'globe', title: 'With whatever you have', text: 'Own subscriptions, a shared one, API keys or a gateway, in any mix, on laptops, your servers or rented computers.', href: '#any-mix' },
        { icon: 'agent', title: 'Any agent, any model, any machine', text: 'Claude Code, Codex, Cursor and the rest run on shared sandboxes, your servers or laptops, under the same rules.', href: '#compute' },
        { icon: 'repeat', title: 'From the idea to the customer', text: 'Talk, plan, design, build, review, put online, watch, repair and answer, in one place and with nothing retold.', href: '#journey' },
        { icon: 'sessions', title: 'Nobody fixes the same bug twice', text: 'See who is responsible for each shared fix, and steer a teammate’s agent without taking over their laptop.', href: '#together' },
        { icon: 'apps', title: 'Design, launch and deploys beside the code', text: 'Designers, marketers and operators work in the same project as the engineers and their agents, so context is not lost between tools.', href: '#workspace' },
        { icon: 'gauge', title: 'Limits that hold', text: 'For a person, a key and the computers you rent. When the month is used up, nothing new starts.', href: '#spending' },
      ],
    },

    // ── Getting it to everybody: the first morning, the first week, computers and accounts.
    {
      type: 'custom',
      id: 'first-morning',
      title: 'Her first day.<br>Everything is ready.',
      lede: 'She has never been here, and everything she needs is already on the counter. You prepare it once. Whoever joins after that is working the same morning.',
      html: `${usual.html}${facts([
        ['You choose what new members get', 'Repositories, computers, keys, defaults and a first task. <b>Preview as a member</b> shows it the way they will see it.'],
        ['Three ways in', 'An invitation by link, email or QR code, your company’s sign-in page, or your directory, which brings people and their Groups by itself.'],
        ['Nobody hands over a key', 'She may use the company’s accounts, and the keys stay where they are. If something is missing, it says what and for which repository.'],
        ['What was before counts, too', 'You decide whether newcomers see earlier shared sessions or start from the day they join. <a href="/features/teams#team-setup">How a Team prepares a first day</a>'],
      ])}`,
      mount: usual.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'first-week',
      title: 'On Monday, two of you.<br>On Friday, everybody.',
      lede: 'You don’t need a project for it. Nobody has to give up the agent or the tools they like, and you decide each day how far you go.',
      html: week.html,
      mount: week.mount,
    },

    {
      type: 'custom',
      id: 'compute',
      title: 'Any agent, on any machine.<br>Each on its own tray.',
      lede: 'Every member gets an isolated sandbox on a team server or in the cloud, and nobody is handed a cloud token. Developer laptops stay in the mix.',
      html: `${tray.html}${facts([
        ['Presets the Team approved', 'Members start sandboxes from them. Each preset sets how many run at once and how long they live.'],
        ['Yours, and only yours', 'A sandbox is enrolled to the member who started it, and is created when they press Send. The preset decides when it is removed. <a href="/features/teams#forgotten">See how forgotten ones are found</a>'],
        ['Somebody leaves', 'Remove them, and their next launch is refused.'],
        ['The same everywhere', 'Claude Code, Codex, OpenCode, Cursor, Antigravity and any ACP agent keep the same session, transcript and permission model in a cloud sandbox, a VPC server or a laptop. <a href="/agents">See every agent</a>'],
      ])}`,
      mount: tray.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'compute-map',
      title: 'Pick a computer.<br>See what runs there.',
      lede: 'Compute without lock-in: a laptop, your server, a cloud sandbox or a server the whole Team shares.',
      html: `${MAP}${ways}`,
      mount: mountComputeTopology,
    },

    {
      type: 'custom',
      id: 'any-mix',
      title: 'Bring your own.<br>Or take the company’s.',
      lede: 'Whatever your company has, everybody gets agents: people’s own subscriptions, a shared one, API keys or a gateway, on laptops, on your servers or on computers you rent. Try your mix.',
      html: `${snow.html}${facts([
        ['Your own', 'People sign in with the plan they already have. It stays theirs, and nobody else uses it.'],
        ['Shared, without the key', 'A shared account runs through a computer that holds it. The others work with it and never receive the key, on the models and within the limits you set for the Team, a Group or one person.'],
        ['Keys and gateways', 'Anthropic, OpenAI, Google, OpenRouter, Vercel AI Gateway or a gateway of your own, paid by use. <a href="/features/providers">Models and providers</a>'],
        ['Each maker’s rules apply', 'Which plans may be shared is up to whoever sells them. Cursor, Devin and Kiro are used with each person’s own sign-in. <a href="/features/shared-access">How sharing without the key works</a>'],
      ])}`,
      mount: snow.mount,
      bleed: true,
    },

    // ── The daily work: one wish from the idea to the answer, and everybody who works on it.
    {
      type: 'custom',
      id: 'journey',
      title: 'One wish.<br>The whole way through.',
      lede: '“Can I choose when to pick up my bread?” A bakery shop, thirteen stops, and everybody plays the same ball. Hit it on, and see who is there and what they do in Happier.',
      html: journey.html,
      mount: journey.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'workspace',
      title: 'Nobody hears it<br>third-hand.',
      lede: 'The whole team works beside the code, in one workspace. Nothing gets lost between chat threads, design links and deploy logs.',
      html: `${whisper.html}${facts([
        ['Keep the tools you rely on', 'Connect Sentry, PostHog or your own internal tools.'],
        ['Nothing locks you in', 'Turn off any built-in plugin your team does not use (Design, Growth, SEO, Social) and uninstall any added plugin.'],
      ])}`,
      mount: whisper.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'by-trade',
      title: 'One project.<br>Everybody’s kind of day.',
      lede: 'Northstar Checkout, a small shop project, as the eight people on it see it.',
      railLabel: 'Northstar Checkout, by role',
      items: [
        {
          id: 'product',
          icon: 'check',
          label: 'Product',
          title: 'Know how far it is without asking anybody',
          text: 'Every task has somebody’s name on it, a colleague’s or an agent’s. Your question comes first, with how many tasks wait for the answer.',
          points: ['<b>9:00</b> Read what came back overnight, and what needs you', '<b>11:00</b> Change a line in the plan, and see what moves with it', '<b>16:00</b> Look at the picture of the whole job, and cancel the status meeting'],
          pic: { html: ROLE_PRODUCT, ar: 1.3, w: 540, alt: 'The plan for a checkout in 14 languages: one question needs you, nine of fourteen tasks are done, and each has a person or an agent.' },
          cap: 'One question holds up three tasks, so it stands at the top.',
        },
        {
          id: 'code',
          icon: 'terminal',
          label: 'Code',
          title: 'See who is fixing what before you start',
          text: 'Share live coding sessions, see who is responsible for each fix and review incoming pull requests, so two people never fix the same bug. Steer a teammate’s agent without taking over their laptop.',
          points: ['<b>9:00</b> See which fixes are taken, and take a free one', '<b>11:00</b> Help a colleague’s agent over a hurdle, from your own desk', '<b>17:30</b> Hand the session over in the middle, and go home'],
          pic: { html: ROLE_CODE, ar: 1.3, w: 540, alt: 'Team sessions for Northstar Checkout: three fixes, each with the person responsible, and a pull request review that needs you.' },
          cap: 'Every shared fix shows who is responsible, and the review that needs you is in the same list.',
        },
        {
          id: 'design',
          icon: 'palette',
          label: 'Design',
          title: 'Explore with agents, show the client, hand frames to code',
          text: 'Explore layouts with agents on a shared canvas, publish frozen client previews at a stable link, collect comments without sign-up and hand chosen frames straight to a coding session.',
          points: ['<b>9:30</b> Ask for three versions, and keep the best of each', '<b>13:00</b> Talk to the engineer at the drawing, right where the note is pinned', '<b>15:00</b> It’s built: slide the page over the design, and see what is left'],
          pic: { html: ROLE_DESIGN, ar: 1.3, w: 540, alt: 'Checkout redesign: a frozen client preview with four comments, and two frames ready to send to a coding session.' },
          cap: 'The client comments on a frozen preview; the chosen frames go to a coding session.',
        },
        {
          id: 'support',
          icon: 'chat',
          label: 'Support',
          title: 'Answer with the reason, not with a ticket number',
          text: 'Mail and chat arrive where the repair happens. Complaints that sound alike are looked at together, and the draft of your answer knows what was wrong.',
          points: ['<b>8:30</b> Three people wrote the same: one press, one look at all of them', '<b>10:00</b> Read the draft, make it kinder, and send it into the same thread', '<b>15:00</b> See how far the fix is, up to “online”'],
          pic: { html: ROLE_SUPPORT, ar: 1.3, w: 540, alt: 'Three customers were charged twice: a private draft of the answer, what the three have in common, and the fix in review with its person.' },
          cap: 'The answer waits for a person, and the fix stands under it.',
        },
        {
          id: 'growth',
          icon: 'chart',
          label: 'Marketing & data',
          title: 'Launch it, then read what search and analytics say',
          text: 'Draft social posts from reusable frames, run post-deploy SEO crawls, connect Google Search Console and read product analytics in the same workspace.',
          points: ['<b>9:00</b> See which release moved you up or down in search', '<b>11:00</b> One piece of news becomes a post for every network', '<b>14:00</b> Approve them, and give each its hour'],
          pic: { html: ROLE_GROWTH, ar: 1.3, w: 540, alt: 'A social draft made from a design frame, scheduled and waiting for approval, beside an SEO crawl and Search Console clicks.' },
          cap: 'A post made from a design frame waits for approval before it goes out.',
        },
        {
          id: 'deploy',
          icon: 'rocket',
          label: 'Deployments & servers',
          title: 'Ship, compare, and hand a failure to an agent',
          text: 'Deploy to your own servers or connected cloud targets, watch uptime checks, compare metrics before and after a release and hand failures directly to an agent.',
          points: ['<b>7:00</b> Read why it failed at night, beside the fix that waits for you', '<b>12:00</b> Say who may put a version into production', '<b>15:00</b> Show the big change to a few customers first'],
          pic: { html: ROLE_DEPLOY, ar: 1.3, w: 540, alt: 'Release 2.4: checkout p95 rose from 1.2 to 1.9 seconds after the deploy, and a diagnosis session started.' },
          cap: 'Happier compares before and after the deploy and starts a diagnosis.',
        },
        {
          id: 'security',
          icon: 'lock',
          label: 'Security',
          title: 'Look somebody up, and stop everything in one place',
          text: 'People come from your directory, rights are given by name, and keys stay where they are. When somebody leaves, one account is switched off, and everything that hangs on it stops.',
          points: ['<b>9:00</b> Read who changed what, refusals included', '<b>10:00</b> Somebody leaves: disable one account', '<b>14:00</b> Change one line in the policy file, for every computer you manage'],
          pic: { html: ROLE_SECURITY, ar: 1.3, w: 540, alt: 'One person on the People page: how he signs in, his Team and role, two machines and one token, a refused change, and the buttons to sign him out everywhere or disable the account.' },
          cap: 'One person, with everything that would stop together.',
        },
        {
          id: 'pays',
          icon: 'gauge',
          label: 'Who pays',
          title: 'See what it cost, and what came of it',
          text: 'Use is counted by person, model and session, and followed to the pull request it became. A limit stops one person or one Group, and nobody else.',
          points: ['<b>On the 1st</b> See which Team used what, and what it was for', '<b>On the 2nd</b> Give a Group more, or less', '<b>Any day</b> Ask in a sentence, and get the number with its source'],
          pic: { html: ROLE_PAYS, ar: 1.3, w: 540, alt: 'December for Team Northstar: engineering used 62 percent for 61 pull requests, design and marketing 24, support 14, and a weekly limit for each person.' },
          cap: 'The month, by what it was used for.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'side-by-side',
      title: 'Not by telephone.<br>Side by side.',
      lede: 'The designer sees it, the engineer has the wheel. In Happier they talk at the thing itself, while it can still be changed.',
      html: `${caravan.html}${facts([
        ['At the drawing', 'Pin a note on the spot you mean. An agent shows its change before and after, and you say yes or no. <a href="/features/design#reviews">Design reviews</a>'],
        ['At the finished page', 'Lay the built page over the design. What is still off is asked, one remark at a time. <a href="/features/built-as-designed">Built as designed</a>'],
        ['At the line', 'Code, a letter, a contract: the comment hangs at the line or the sentence it is about. <a href="/features/reviews#text">Reviews of texts</a>'],
        ['With people from outside', 'A client opens a link and leaves a note, without an account. <a href="/features/artifacts#public-link">Share a result</a>'],
      ])}`,
      mount: caravan.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'together',
      title: 'Nobody fixes<br>the same bug twice.',
      lede: 'Team Sessions shows which shared fixes are active and who is responsible for each. Look first, then start.',
      html: `${plant.html}${facts([
        ['See shared work first', 'Open Team Sessions to see which shared tasks are active and who is responsible, so two engineers do not fix the same bug twice. Each teammate picks their own follow level.'],
        ['Choose what is shared', 'Set new Team sessions to Private, Shared or Always shared. Organize people into Groups and choose whether newcomers see earlier shared sessions or start from joining.'],
        ['Sharing wakes nobody', 'Sharing never signs anyone up for notifications, and following never changes access.'],
      ])}${more(['/features/teams', 'Explore Teams &amp; Sharing'])}`,
      mount: plant.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'live-sessions',
      title: 'Together, not over<br>screenshots.',
      lede: 'See what teammates are already building, join a running session at the permission level you were given, and keep decisions beside the work.',
      html: `<div class="ed ed--teams en-join">${togetherHTML()}</div>${facts([
        ['Steer without handing over approvals', 'Grant Can view, Can steer or Admin per person, Group or Team. Steering lets a colleague guide the next turn; approving tool runs stays with you unless you delegate it.'],
        ['Discuss beside the session', 'Open a Session Discussion with teammates and agents so implementation decisions stay attached to the work, or reply from Slack, email, Discord and Telegram.'],
      ])}`,
      mount: mountTogether,
    },

    {
      type: 'spotlights',
      id: 'in-one-room',
      label: 'A Discussion between people and agents',
      items: [
        {
          id: 'one-discussion',
          wide: true,
          title: 'Teammates, agents and a Bot decide in one Discussion.',
          text: 'Ask by name, get two answers from two makers, and settle it. What was decided stays beside the work, on a computer or a phone.',
          points: ['A Bot’s draft waits until you post it', 'Reply from Slack, email, Discord or Telegram', 'Everybody sees who said what, and why'],
          link: { href: '/features/discussions', label: 'See Discussions' },
          pic: { ...ROOM, alt: 'A Happier Discussion: Ana, Ben and you decide a retry cap with Claude Code and GPT-6 Sol, while a Release Bot draft waits for you to post it.', narrow: { phone: 'discussion.hero-phone', alt: 'A Discussion on a phone: teammates and agents reply, and a Bot’s draft waits for you to post it.' } },
          cap: 'Teammates, agents and a Bot decide in one Discussion; the Bot’s draft waits until you post it.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'ask-the-bot',
      title: 'Only Jonas knows how.<br>Jonas is on holiday.',
      lede: 'What one person knows can become a Bot that everybody asks: in a discussion, in Slack, or on the phone in front of the machine.',
      html: `${printer.html}${facts([
        ['Taught by whoever knows it', 'Say how it goes, in your own words. The Bot shows what it knows, and what it still has to ask. <a href="/features/bots#knows">What a Bot knows</a>'],
        ['For the whole Team', 'Everybody asks the same Bot in the same room, or gets a copy of their own, without your keys and private memories. <a href="/features/bots#handover">Give a Bot away</a>'],
        ['It asks before it writes', 'If somebody asks a shared Bot to change something outside, that person confirms it first.'],
        ['Tools for one Team', 'Skills, recipes and Bots of your company stand in a Store of your own. <a href="/store">The Happier Store</a>'],
      ])}`,
      mount: printer.mount,
      bleed: true,
    },

    {
      type: 'gets',
      id: 'hand-to-hand',
      title: 'Whatever you do together,<br>it’s in the same place.',
      items: [
        { icon: 'chat', title: 'Talk', text: 'People, agents and Bots in one conversation. Say a name, and only that one answers.', href: '/features/discussions' },
        { icon: 'check', title: 'Give it to somebody', text: 'To a colleague or to an agent, and you always see who has it. Take it back until their agent starts on it.', href: '/features/tasks#hand-over' },
        { icon: 'sessions', title: 'Hand over in the middle', text: 'Somebody goes home, somebody else goes on in the same session, with everything that was said.', href: '/features/teams#team-sessions' },
        { icon: 'review', title: 'Read it together', text: 'Colleagues and agents from several makers look at one change, round after round, until nothing is open.', href: '/features/reviews' },
        { icon: 'team', title: 'See who works on what', text: 'Every shared session, with its person, before two people start the same thing.', href: '#together' },
        { icon: 'inbox', title: 'Decide, once', text: 'Ask the one who can judge it. The answer is kept with its reason, and the next agent finds it.', href: '/features/decisions' },
      ],
    },

    {
      type: 'custom',
      id: 'tabs',
      title: 'Ten tools open.<br>One of them plays music.',
      lede: 'Keep what works for you. Happier connects it, so the issue, the talk, the page and the alarm stand beside the work they are about.',
      html: `${tabs.html}${facts([
        ['Work goes both ways', 'Create and move Linear, Jira and GitHub issues from Happier. Every write shows you first what it will do. <a href="/features/issues">Issues</a>'],
        ['The talk stays where it is', 'Whoever lives in Slack, Discord, Telegram or email writes there, and the answer comes back into the same thread. <a href="/features/channels">Channels</a>'],
        ['Drawings come along', 'Bring your Figma work into Design, and see what came with it. <a href="/features/design#figma-import">Figma import</a>'],
        ['And your own tools', 'Whatever speaks MCP can be connected once and used by every agent. <a href="/integrations">Everything it works with</a>'],
      ])}`,
      mount: tabs.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'who-brought-them',
      title: 'Let the agents in.<br>Know who brought them.',
      lede: 'Every agent works for somebody. You see whom, and what it is unsure about goes to that person.',
      html: party.html,
      mount: party.mount,
      bleed: true,
    },

    {
      type: 'gets',
      id: 'more',
      title: 'From first issue to production.',
      lede: 'The same Teams, approvals and encryption cover the rest of the product, so engineers do not juggle separate tools for reviews, automation, servers and data.',
      items: [
        { icon: 'team', title: 'A new engineer’s first day', text: 'Prepare tools, repositories, crews and defaults once, and everyone who joins starts the same morning.', href: '/use-cases/onboard-an-engineering-team' },
        { icon: 'factory', title: 'Software factory', text: 'Issues, alerts and tickets become reviewed pull requests, and people decide what merges.', href: '/features/software-factory' },
        { icon: 'workflow', title: 'Workflows & Bots', text: 'Repeatable multi-agent jobs on demand, on a schedule or on an event, with approval steps.', href: '/features/workflows' },
        { icon: 'chat', title: 'Discussions & Channels', text: 'People, Bots and agents in one room, linked to Slack, Discord, Telegram, GitHub and email.', href: '/features/channels' },
        { icon: 'review', title: 'Reviews', text: 'Agents, Bots, teammates and engines such as CodeRabbit review a turn, branch or pull request; add a Double-check to have the findings looked at again, and round two shows what was fixed.', href: '/features/reviews' },
        { icon: 'rocket', title: 'Deployments and servers', text: 'From repository to production with previews, on servers Happier hardens and updates for you, or platforms you choose.', href: '/features/deployments' },
        { icon: 'database', title: 'Databases', text: 'Browse, tune and back up databases, with editing and agent access set per Environment.', href: '/features/databases' },
        { icon: 'pulse', title: 'Monitoring', text: 'Health checks and traces; a failing check becomes a session with the evidence attached.', href: '/features/monitoring' },
        { icon: 'search', title: 'Search', text: 'What was solved in March is found in December. The question travels to the computers, the words stay there.', href: '/features/search' },
        { icon: 'agent', title: 'Agent swarms & Crews', text: 'A lead splits a large job among many agents and reports once, and you can stop all of them together.', href: '/features/agent-swarms' },
        { icon: 'gauge', title: 'Usage & cost', text: 'Spend and quotas per account, and account pools that switch when one reaches its limit.', href: '/features/usage-limits' },
        { icon: 'apps', title: 'Plugins, MCP & Code Mode', text: 'MCP servers, skills and plugins, including ones from your private Git repositories, follow each person to every machine.', href: '/features/plugins' },
        { icon: 'terminal', title: 'CLI, API & SDK', text: 'Drive sessions, reviews and workflows from scripts and CI with scoped API tokens.', href: '/features/cli-sdk' },
        { icon: 'agent', title: 'Every coding agent', text: `Claude Code, Codex, Antigravity, OpenCode and ${NAMED_AGENTS.length - 4} more, under the same rules and approvals.`, href: '/agents' },
      ],
    },

    // ── What it costs, what came of it, and the bad day.
    {
      type: 'custom',
      id: 'spending',
      title: 'Set the budget.<br>It stops there.',
      lede: 'Your company’s own cloud account, for everybody in the Team and without showing them the key. You say what it may cost, and there it ends.',
      html: `${rides.html}${facts([
        ['For a day, a month and a person', 'One limit for all providers together, and hours a month for each member. Somebody needs more? Give that one more.'],
        ['The cheap one first', 'Put your providers in order, say which sizes may be started, and take one out of service without stopping what runs on it.'],
        ['Forgotten ones are found', 'Once an hour Happier looks for computers it made and nobody knows any more. They may still cost money, so they stand in the list. <a href="/features/teams#forgotten">Forgotten, and still running</a>'],
        ['A budget only tells you', 'Set an amount for the Team, a person or a project. It says early whether the month will last, and never stops anybody’s work.'],
      ])}`,
      mount: rides.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'first-month',
      label: 'After a month',
      items: [
        {
          id: 'after-a-month',
          title: 'After a month, you see what came of it.',
          text: 'Not how many words went through a model, but what went online, who was answered, and where people had to wait. Beside it stands what it used, by person, by Group and by what it was for.',
          points: ['Ask for such a board in one sentence, and it stays up to date', 'Followed from a conversation to the pull request it became', 'Limits stop one person or one Group, and nobody else', 'Ask in a sentence, and every number shows where it comes from'],
          link: { href: '/features/boards', label: 'Boards of your own' },
          pic: { html: MONTH, ar: 1.05, w: 540, alt: 'An example month at Northstar: 86 changes online, 31 customers answered with a repair, the longest wait for a yes, and the use of own plans, a shared account and rented computers.' },
          cap: 'An example month for 24 people.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'continuity',
      title: 'If Happier is down,<br>your work goes on.',
      lede: 'A tool that a whole company works with has to have an answer for the bad day. Ours is that your work never depends on us alone.',
      html: `${ebike.html}${facts([
        ['One server, or several', 'Start with one container. For more people run several API servers on Postgres and Redis, on Kubernetes if you like. <a href="/features/self-hosting#topology-sim">From one to many</a>'],
        ['Watched like the rest', 'The server speaks Prometheus. Four Grafana dashboards and a set of alerts are in the repository.'],
        ['Brought back to a minute', 'Postgres can be restored to a point in time, and the guide says how to practise it. The databases of your apps have their own <a href="/features/databases#backups-drills">backups and drills</a>.'],
        ['Taken along', 'Everybody can export their sessions as Markdown or JSON, whenever they like. <a href="/open#if-we-stop">What happens if we stop</a>'],
      ])}`,
      mount: ebike.mount,
      bleed: true,
    },

    // ── Straight answers, and the start.
    {
      type: 'faq',
      id: 'faq',
      title: 'Straight answers for security &amp; platform teams.',
      lede: 'If a control is configurable, we say how it behaves; if a certification is not in place, we say so plainly.',
      items: [
        [
          'Does Happier work with Zero Data Retention (ZDR), Bedrock, Vertex AI, or our private LLM gateway?',
          'Yes. Organisations with Zero Data Retention contracts, Amazon Bedrock, Google Cloud Vertex AI, Microsoft Foundry, or an internal LLM gateway often cannot enable vendor-hosted remote-control features because those require storing transcripts on the model vendor’s servers.\nWith Happier, agent processes run on your own cloud sandboxes, team servers, or developer machines and call the model endpoint you configure. Happier adds no model proxy of its own; a Team’s brokered credentials run through the machine that holds the key. When you self-host the Home, session metadata stays inside your network too. Whether a setup qualifies for ZDR depends on your provider contract and where you run the Home.',
        ],
        [
          'How does end-to-end encryption work with retention and storage policies?',
          'Fresh standalone Happier servers default to end-to-end encrypted storage. Clients encrypt supported Session content before upload and the server rejects plaintext writes. The people and machines you give a Session to can read the content you send them.\nRetention policies run on session metadata timestamps and activity state, so your server can automatically purge inactive sessions on the schedule you set without ever needing to decrypt a transcript. A dry run counts what each rule would delete first, and changes apply from the next clean-up. Organisations that manage encryption at the infrastructure layer and require server-side indexing can explicitly select that storage policy; on a plaintext session the server can read the transcript.',
        ],
        [
          'How are SSO, offboarding, and mTLS client certificates enforced?',
          'Turn off anonymous signup and require OIDC, WorkOS or GitHub organisation sign-in. GitHub organisation membership is checked again on the interval you set, and people who no longer qualify are refused. Directory sync keeps a Team’s membership in step with your directory; SSO alone does not remove people, so pair it with directory sync or removal.\nHome admins can disable an account: it is signed out of every device, and its tokens are revoked. To let in only devices you manage, have your gateway check a client certificate issued by your MDM. The same certificate can also sign its owner in.',
        ],
        [
          'Do we need a cloud account to use Happier?',
          'No. Agents run on machines you already have: your people’s computers and the machines you share with your Team. Connecting your company’s cloud for sandboxes is optional, and that provider bills you directly.\nHappier Cloud charges for always-on connections, managed servers, analytics and retention. Metered features stop at your limit. Happier never bills past your plan.',
        ],
        [
          'Can we move from Happier Cloud to our own Home later?',
          'You can start your own Home whenever you like, but it is a fresh start. An Account belongs to one Home: its sessions, settings, Teams, credentials and machine registrations stay there, and nothing is carried over when you switch. If you already know that you want your own servers, start there.\nHomes can stand side by side: keep the old one for what is in it, and add the new one in the same app. Before you change, each person can export their sessions from Settings as Markdown or JSON, one file for each. Those files are readable and unencrypted, so keep them somewhere safe.',
        ],
        [
          'Can admins read our conversations?',
          'Supported Session content is end-to-end encrypted on encrypted Accounts. A Team or Home admin role alone does not grant access to encrypted conversations. The Machine that runs a Session can read what is sent to it.\nA self-hosted server can choose plaintext storage instead, if you want server-side indexing; that choice is explicit and stated in the server’s policy.',
        ],
        [
          'Which encryption does Happier use?',
          'Happier uses X-Wing (X25519 with ML-KEM-768) key wrapping for eligible recipients, and ML-DSA-65 for the proofs of Accounts and computers. Downloads are signed with SLH-DSA. ML-KEM-768 and ML-DSA-65 are the sizes NIST recommends as the default. We don’t claim CNSA 2.0, which asks for larger sizes, or a FIPS validation. Updates of the phone app are signed with RSA. <a href="/security#post-quantum-covered">What is covered, and what isn’t</a>. Messages added to an existing Session after an ordinary upgrade use that Session’s existing key. Copies of a key sealed with X25519 alone keep that protection.\nHappier Voice, Always-On inbound payloads and the external model API are processed in transit, and any machine you choose to run a session on sees what is sent to it.',
        ],
        [
          'Is there an audit log?',
          'Yes. Home Activity lists admitted Team, administration and confirmed Machine events with actor, resource, action and outcome where available. Secret values never enter those events. Saved secret owners can also see when a hosted worker used a secret, including its service and purpose. Database Workbench records each write.\nAudit records follow the Home’s retention rules, which you can preview with a dry run before anything is deleted.',
        ],
        [
          'How far can agents go in our databases?',
          'Turn on editing for an Environment and pick the people, Groups or Teams who may change data; everyone else who can open it reads only. Agents are set to None, Read, or Read and write, and every agent write asks first with the exact SQL on the approval card.\nReads run through a read-only database role, and credentials never reach a transcript. Rows and SQL travel end to end encrypted from the machine to your device, and parameter values are never stored on the server, not even in approval history.',
        ],
        [
          'How do brokered model credentials and usage limits protect our API keys?',
          'Admins share Anthropic, OpenAI, Google or private gateway connections with a Team or Group through Happier’s broker, with limits on requests, tokens or cost. Bedrock and Vertex AI connect through presets or Claude Code’s own settings.\nBrokered use runs through the machine that holds the key, so members never receive it. Each brokered request checks current access and the use recorded so far, so removing someone stops their next request; requests already running at the same moment can take a limit slightly over. Giving someone the value itself is a separate choice, made as an end-to-end encrypted saved secret.',
        ],
        [
          'Can we deploy on Kubernetes and manage desktop apps with MDM?',
          'Yes. Start small with one Docker container backed by SQLite, or use the Kubernetes recipe with external Postgres and S3-compatible storage behind your ingress. Add Redis when you run several API replicas.\nInstall policy.json on managed computers using your device management tools or your deployment process. Desktop, CLI and daemon read it at startup to set or lock the Account service and Home, preselect defaults, list allowed agents, set the highest permission mode, and turn features off.',
        ],
        [
          'Where does the policy file go, and how do we test it?',
          'On macOS to /Library/Application Support/Happier/policy.json or into a configuration profile, on Linux to /etc/happier/policy.json, and on Windows to Happier\\policy.json in Program Files. Managed phones get the same policy through their app configuration.\n<code>happier policy check --file</code> reads a draft without touching anything, <code>happier policy templates</code> makes the profile for macOS, and <code>happier policy show</code> says what holds on a computer. Restart the app and the daemon after a change: each reads the file when it starts. For Windows there is no Group Policy template, so send the file itself.',
        ],
        [
          'Can people get around the policy?',
          'Not in the app: a locked setting can’t be changed there, by command or by an agent, and a Home that is locked also refuses other addresses and codes. The file is as safe as the computer it lies on. Somebody with administrator rights can change it, and it is no protection against a modified app. What people may open is decided by your Home and your Teams, on every computer.',
        ],
        [
          'Can we control which plugins and MCP servers are used?',
          'Plugins: name a catalogue of your own, the plugins that must be installed, and those that can’t be. Happier refuses a blocked one in the app, on the command line and for agents.\nMCP servers: set every tool to Off, Ask or Allow. If your company already gives Claude Code a list of allowed servers, Happier’s own connection can be allowed on it.',
        ],
        [
          'What does a Team’s owner see about a person?',
          'Their role, their Groups, their computers by number, and what they used of the company’s accounts. Of a person’s own accounts nothing, until that person shares totals, projects or session titles. Prompts, messages, code, file names and folders are never shared as usage. Encrypted conversations open for nobody because of a role.',
        ],
        [
          'Is there a data processing agreement?',
          'Yes, under GDPR Article 28 and the Swiss FADP. It is part of the terms and applies by itself when a company uses Happier Cloud. You are told about a new subprocessor at least 30 days ahead and can object, and about a breach of your data without undue delay, where feasible within 48 hours. If you run your own Home, your data isn’t with us at all. <a href="https://docs.happier.dev/legal/dpa" target="_blank" rel="noopener">Read the agreement</a>',
        ],
        [
          'What happens when our Home is down?',
          'People start their agents in the terminal as always, on their own computers, and the sessions are filled in when the Home is back. The computer has to have reached the Home once before. Starts from the phone or for somebody else have to wait.\nTo make it rarer, run several API servers on Postgres and Redis and let Prometheus watch them.',
        ],
        [
          'Is Happier open source, and can our security team audit the code?',
          'Yes. The client, CLI and protocol are MIT-licensed, the self-hosted server is source-available (FSL), and all of it is inspectable in our public repository. We do not claim third-party certifications we do not hold; every security and access control on this page is backed by inspectable code and documentation.',
        ],
      ],
    },

    {
      type: 'custom',
      id: 'get-started',
      title: 'Bring Happier to your company.',
      lede: 'Run the Home on your own infrastructure for free, or let Happier Cloud run it for you. Talk to us about SSO, MDM rollout and self-hosting.',
      html: START,
    },
  ],

  close: {
    title: 'Everybody’s welcome.',
    text: 'Your people and their agents, in one place. And you know who brought whom.',
  },
};
