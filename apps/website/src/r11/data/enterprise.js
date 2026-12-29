// Happier for companies: a page of its own at /enterprise. Three people read it. The head of engineering wants to know whether the teams will
// work better together, the security person who can do what, and the buyer where it runs. Live scenes (../scenes/enterprise) open each chapter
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
import * as camel from '../scenes/enterprise/camel.js';
import * as commute from '../scenes/enterprise/commute.js';
import * as notes from '../scenes/enterprise/notes.js';
import * as party from '../scenes/enterprise/party.js';
import * as plant from '../scenes/enterprise/plant.js';
import * as pocket from '../scenes/enterprise/pocket.js';
import * as tray from '../scenes/enterprise/tray.js';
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

/** Who decides what, from the whole Home down to one Action: [layer, its owner, where it is explained, what it sets]. */
const LAYERS = [
  ['Home', 'Home owner and admins', '/features/self-hosting', ['Sign-in providers', 'Who may join', 'Who may create Teams', 'Encryption policy', 'Retention', 'Features on or off']],
  ['Team', 'Team owners and admins', '/features/teams', ['Roles and Groups', 'Directory sync', 'Default sharing', 'Sharing outside the Team', 'Shared credentials and limits']],
  ['Machine', 'Its owner', '/features/machines', ['Who may use it, and at which role', 'Sandbox presets', 'Capacity and lifetime']],
  ['Device', 'Your MDM, with a policy file', '/features/managed-sign-in#devices', ['Locked to your Home', 'Allowed agents', 'Highest permission mode', 'Default settings for new sessions']],
  ['Action', 'The approval policy', '/features/actions', ['Off', 'Ask first', 'Allowed', 'Per agent, automation, voice and CLI', 'Per machine']],
];
const layers = `<dl class="en-own" aria-label="Who decides what">${LAYERS.map(([name, who, href, sets]) => `<div><dt>${link(href, name)}<small>${who}</small></dt><dd><ul>${sets.map((s) => `<li>${s}</li>`).join('')}</ul></dd></div>`).join('')}</dl>
  <p class="en-foot">Each layer is set by its owner, and every change to Home settings is recorded in Activity. A feature turned off for the Home is hidden in every app instead of failing mid-run.</p>${more(['/features/teams#settings-levels', 'Whose setting counts'], ['/security', 'How the encryption works'])}`;

/** Who can read a shared Session, wherever the Home runs. */
const READERS = `<ol class="en-read"><li data-can="yes"><b>You and authorized teammates</b><em>Can read it</em><span>Your devices hold the keys and decrypt.</span></li><li><b>The Happier Home</b><em>Holds encrypted Session content</em><span>Syncs ciphertext, and runs membership and policy.</span></li><li><b>The machine that runs it</b><em>Sees what it runs</em><span>Reads what is sent to it, to run the agent.</span></li></ol>
  <p class="en-foot">That is end-to-end encrypted Session sync. Hosted services you turn on, including Happier Voice and Always-On, can process the data they receive.</p>${more(['/security', 'Security architecture'])}`;
const WHERE = `<div class="en-where"><div><h3>Happier Cloud</h3><p>Built in Switzerland, and hosted in the EU. Nothing to install or keep running: start a team, invite people and connect your machines.</p>${link('/plans', 'See the plans')}</div><div><h3>Your own servers</h3><p>Free, with the same features. Run the Home inside your network on one Docker container with SQLite, or on Kubernetes with Postgres, S3 and Redis.</p>${link(SELF_HOST, 'Self-host guide')}</div></div>
  <p class="en-foot">Choose the house you want to stay in: an Account and its data belong to one Home. <a href="#faq">What that means if you change later</a></p>`;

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
    title: 'Let the agents in.<br>Know who brought them.',
    lede: `Happier for companies: engineers, designers, marketers and operators work beside their agents in one workspace, with your sign-in and your rules. Hosted by us or by you. <a href="${CONTACT}">Talk to us</a>`,
    scene: party.html,
    mount: party.mount,
  },

  sections: [
    {
      type: 'extras',
      id: 'why',
      title: 'Why teams pick Happier',
      items: [
        { icon: 'apps', title: 'Design, launch and deploys beside the code', text: 'Designers, marketers and operators work in the same project as the engineers and their agents, so context is not lost between tools.', href: '#workspace' },
        { icon: 'sessions', title: 'Nobody fixes the same bug twice', text: 'See who is responsible for each shared fix, and steer a teammate’s agent without taking over their laptop.', href: '#together' },
        { icon: 'agent', title: 'Any agent, any model, any machine', text: 'Claude Code, Codex, Cursor and the rest run on shared sandboxes, your servers or laptops, under the same rules.', href: '#compute' },
        { icon: 'lock', title: 'Encrypted on your devices', text: 'Encrypted Accounts protect supported Session content end to end. Your Home can read content stored in plaintext mode.', href: '#hosting' },
        { icon: 'check', title: 'Your sign-in, your rules', text: 'SSO and directory sync, approvals per action and machine, and managed computers configured with policy.json.', href: '#governance' },
        { icon: 'key', title: 'Model keys never handed out', text: 'Members run models through a shared account while the key stays on one machine, with limits per person.', href: '#credentials' },
      ],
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
      title: 'One project,<br>four trades.',
      lede: 'Northstar Checkout, a small shop project, as the people on it see it.',
      railLabel: 'Northstar Checkout, by role',
      items: [
        {
          id: 'code',
          icon: 'terminal',
          label: 'Code',
          title: 'See who is fixing what before you start',
          text: 'Share live coding sessions, see who is responsible for each fix and review incoming pull requests, so two people never fix the same bug. Steer a teammate’s agent without taking over their laptop.',
          pic: { html: ROLE_CODE, ar: 1.3, w: 540, alt: 'Team sessions for Northstar Checkout: three fixes, each with the person responsible, and a pull request review that needs you.' },
          cap: 'Every shared fix shows who is responsible, and the review that needs you is in the same list.',
        },
        {
          id: 'design',
          icon: 'palette',
          label: 'Design',
          title: 'Explore with agents, show the client, hand frames to code',
          text: 'Explore layouts with agents on a shared canvas, publish frozen client previews at a stable link, collect comments without sign-up and hand chosen frames straight to a coding session.',
          pic: { html: ROLE_DESIGN, ar: 1.3, w: 540, alt: 'Checkout redesign: a frozen client preview with four comments, and two frames ready to send to a coding session.' },
          cap: 'The client comments on a frozen preview; the chosen frames go to a coding session.',
        },
        {
          id: 'growth',
          icon: 'chart',
          label: 'Marketing & data',
          title: 'Launch it, then read what search and analytics say',
          text: 'Draft social posts from reusable frames, run post-deploy SEO crawls, connect Google Search Console and read product analytics in the same workspace.',
          pic: { html: ROLE_GROWTH, ar: 1.3, w: 540, alt: 'A social draft made from a design frame, scheduled and waiting for approval, beside an SEO crawl and Search Console clicks.' },
          cap: 'A post made from a design frame waits for approval before it goes out.',
        },
        {
          id: 'deploy',
          icon: 'rocket',
          label: 'Deployments & servers',
          title: 'Ship, compare, and hand a failure to an agent',
          text: 'Deploy to your own servers or connected cloud targets, watch uptime checks, compare metrics before and after a release and hand failures directly to an agent.',
          pic: { html: ROLE_DEPLOY, ar: 1.3, w: 540, alt: 'Release 2.4: checkout p95 rose from 1.2 to 1.9 seconds after the deploy, and a diagnosis session started.' },
          cap: 'Happier compares before and after the deploy and starts a diagnosis.',
        },
      ],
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
      id: 'compute',
      title: 'Any agent, on any machine.<br>Each on its own tray.',
      lede: 'Every member gets an isolated sandbox on a team server or in the cloud, and nobody is handed a cloud token. Developer laptops stay in the mix.',
      html: `${tray.html}${facts([
        ['Presets the Team approved', 'Members start sandboxes from them. Each preset sets how many run at once and how long they live.'],
        ['Yours, and only yours', 'A sandbox is enrolled to the member who started it, and is created when they press Send. The preset decides when it is removed.'],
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
      id: 'credentials',
      title: 'Share models,<br>not keys.',
      lede: 'Teammates run models on a shared account through Happier’s broker, while the key stays on the machine that holds it.',
      html: `${camel.html}${facts([
        ['Any account you have', 'Share a connected account (Anthropic, OpenAI, Google, OpenRouter or your own gateway) with a Team, a Group or chosen people.'],
        ['Limits that count', 'Per credential, member, Group or person, on requests, tokens or cost. A request policy narrows models, request formats and reasoning effort.'],
        ['Off the list', 'Remove someone and their next brokered request stops. Track shared-credential use by person, model or session.'],
        ['If a value is really needed', 'Give it as a saved secret, encrypted end to end. Brokered is the default; giving the value directly is a separate choice, and the share sheet says so. <a href="/features/teams#keys">How key sharing works</a>'],
      ])}`,
      mount: camel.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'governance',
      title: 'Set the rule once.<br>It works nights, too.',
      lede: 'A rule in a wiki needs somebody who reads it. A rule in Happier’s policy file is already on every computer you manage, and holds when nobody is looking.',
      html: `${notes.html}${facts([
        ['One file, sent your way', 'Install <code>policy.json</code> with the device management you already use. The desktop app, the CLI and the daemon read it when they start.'],
        ['What it can hold', 'Your Home, the agents you allow, the highest permission mode, settings for new sessions, and features that stay off.'],
        ['Suggest or lock', 'A suggested setting is where people start. A locked one says who set it, and how to reach them.'],
        ['As far as your computers go', 'It covers the computers you manage. On somebody’s own computer, your Home and your Teams still decide what they can open. <a href="/features/managed-sign-in#devices">See managed devices</a>'],
      ])}`,
      mount: notes.mount,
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
      id: 'leaving',
      title: 'Somebody leaves.<br>The work stays.',
      lede: 'Disable the account, and everything that hangs on it stops together. Nobody goes through a list of twenty places.',
      html: `${pocket.html}${facts([
        ['At once', 'Disabling an account signs it out on every device, disconnects its computers and revokes its access tokens.'],
        ['With your directory', 'Directory sync takes people off a Team when they leave your directory. Sign-in alone does not, so pair the two.'],
        ['What stays', 'What they wrote and shared with the Team stays, with their name. A secret somebody has already read can’t be recalled: change that one.'],
        ['Not sure yet?', 'Suspend them in the Team instead. Their Groups are kept, and access comes back when you say so.'],
      ])}`,
      mount: pocket.mount,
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

    { type: 'custom', id: 'storage', title: 'Encryption and storage', lede: 'Who can read a shared session, wherever your Home runs.', html: READERS },

    {
      type: 'custom',
      id: 'who-decides',
      title: 'Every layer has an owner.',
      lede: 'For organisations growing from ten developers to hundreds, without one vendor cloud. The Home owner decides who gets in and what is kept, Team admins what is shared, your MDM what each desktop runs, and approvals guard each action.',
      html: layers,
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
        { icon: 'terminal', title: 'Scoped API tokens', text: 'Account tokens carry only the access they were granted, expire when you choose and can be revoked. Team credentials issue their own broker keys.', href: '/features/cli-sdk' },
        { icon: 'lock', title: 'See who used each secret', text: 'Saved secrets and Team credentials show who used a value and who revealed it, as separate events.', href: '/features/secrets' },
      ],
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
      type: 'gets',
      id: 'more',
      title: 'From first issue to production.',
      lede: 'The same Teams, approvals and encryption cover the rest of the product, so engineers do not juggle separate tools for reviews, automation, servers and data.',
      items: [
        { icon: 'team', title: 'A new engineer’s first day', text: 'Prepare tools, repositories, crews and defaults once, and everyone who joins starts the same morning.', href: '/use-cases/onboard-an-engineering-team' },
        { icon: 'factory', title: 'Software factory', text: 'Issues, alerts and tickets become reviewed pull requests, and people decide what merges.', href: '/features/software-factory' },
        { icon: 'workflow', title: 'Workflows & Bots', text: 'Repeatable multi-agent jobs on demand, on a schedule or on an event, with approval steps.', href: '/features/workflows' },
        { icon: 'chat', title: 'Discussions & Channels', text: 'People, Bots and agents in one room, linked to Slack, Discord, Telegram, GitHub and email.', href: '/features/channels' },
        { icon: 'review', title: 'Reviews', text: 'Agents, Bots, teammates and engines such as CodeRabbit review a turn, branch or pull request; a double-check step verifies findings, and round two shows what was fixed.', href: '/features/reviews' },
        { icon: 'rocket', title: 'Deployments and servers', text: 'From repository to production with previews, on servers Happier hardens and updates for you, or platforms you choose.', href: '/features/deployments' },
        { icon: 'database', title: 'Databases', text: 'Browse, tune and back up databases, with editing and agent access set per Environment.', href: '/features/databases' },
        { icon: 'pulse', title: 'Monitoring', text: 'Health checks and traces; a failing check becomes a session with the evidence attached.', href: '/features/monitoring' },
        { icon: 'gauge', title: 'Usage & cost', text: 'Spend and quotas per account, and account pools that switch when one reaches its limit.', href: '/features/usage-limits' },
        { icon: 'apps', title: 'Plugins, MCP & Code Mode', text: 'MCP servers, skills and plugins, including ones from your private Git repositories, follow each person to every machine.', href: '/features/plugins' },
        { icon: 'terminal', title: 'CLI, API & SDK', text: 'Drive sessions, reviews and workflows from scripts and CI with scoped API tokens.', href: '/features/cli-sdk' },
        { icon: 'agent', title: 'Every coding agent', text: `Claude Code, Codex, Antigravity, OpenCode and ${NAMED_AGENTS.length - 4} more, under the same rules and approvals.`, href: '/agents' },
      ],
    },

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
          'Happier uses X-Wing (X25519 with ML-KEM-768) key wrapping for verified, eligible recipients and ML-DSA-65 proofs for enrolled Accounts. Messages added to an existing Session after an ordinary upgrade use that Session’s existing key. Copies of a key sealed with X25519 alone keep that protection.\nHappier Voice, Always-On inbound payloads and the external model API are processed in transit, and any machine you choose to run a session on sees what is sent to it.',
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
