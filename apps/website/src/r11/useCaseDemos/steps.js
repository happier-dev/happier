// Step figures for the use-case how-tos (UseCaseShot kind 'demo'), drawn on the shared .aui kit (engines/aui.js) where no
// real capture shows the exact state a step needs. Each one copies the anatomy of the app surface it stands for: a session
// header and its "…" menu, a flow sheet (title, sections, one primary), Item rows with switches, fields and meters, notices
// that wait for a person. Names follow the story they belong to: Ship Channels v2 (orchestration, the same lead and
// workers the agents/work-W2 captures show), Northwind (project context, design to code, marketing) and Harbor & Co
// (multi-client delivery). No real people, keys, hosts or ids.
import {
  btn,
  choices,
  field,
  group,
  head,
  icon,
  mark,
  meter,
  notice,
  pop,
  row,
  say,
  seg,
  toggle,
  you,
} from '../engines/aui.js';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');

/** A sheet figure: its title and one line under it, then the body. The label is the figure's whole accessible text. */
const sheet = (label, title, sub, body) =>
  `<div class="aui aui--sheet" role="img" aria-label="${esc(label)}"><div class="aui-body" aria-hidden="true"><div class="aui-sheet__h"><b>${title}</b><small>${sub}</small></div>${body}</div></div>`;
/** A plain figure body (a session, a menu) without a sheet title. */
const plain = (label, body) =>
  `<div class="aui aui--sheet" role="img" aria-label="${esc(label)}"><div class="aui-body" aria-hidden="true">${body}</div></div>`;
const acts = (...b) => `<div class="aui-acts">${b.join('')}</div>`;
const note = (t) => `<p class="aui-note">${t}</p>`;
const chip = (t) => `<span class="aui-chip">${t}</span>`;
const check = `<span class="aui-row__meta">${icon('check', 15)}</span>`;

/* ── Orchestration: Ship Channels v2 ──────────────────────────────────────────────────────────────────────────────── */

const ORCH_MAKE = plain(
  'The Ship Channels v2 session header with its menu open: Rename, Put under, Make coordinator (highlighted), Share and Archive.',
  `${head({ mark: 'm:claude', title: 'Ship Channels v2', sub: 'channels-web · MacBook Pro', pill: { tone: 'work', text: 'Working' } })}
  ${pop([
    { g: 'pencil', label: 'Rename' },
    { g: 'branch', label: 'Put under…' },
    {
      g: 'workflow',
      label: 'Make coordinator',
      on: true,
      meta: 'Project or Home',
    },
    { g: 'link', label: 'Share…' },
    { g: 'box', label: 'Archive' },
  ])}
  ${note('The session keeps its machine, folder and transcript. Only its role changes.')}`,
);

const ORCH_SCOPE = sheet(
  'Make coordinator for Ship Channels v2: Project scope selected, two suggested Follow rules on, and Answer worker questions on, with Make coordinator as the one primary action.',
  'Make coordinator',
  'Ship Channels v2 · Claude Code',
  `${group({ rows: [row({ title: 'Scope', sub: 'Follows work in channels-web', right: seg(['Project', 'Home'], 0) })] })}
  ${group({
    title: 'Follow',
    rows: [
      row({ title: 'New sessions in channels-web', right: toggle(true) }),
      row({ title: 'Workflow runs in channels-web', right: toggle(true) }),
    ],
  })}
  ${group({ rows: [row({ title: 'Answer worker questions', sub: 'Routine ones. Decisions and approvals stay yours.', right: toggle(true) })] })}
  ${acts(btn('Cancel'), btn('Make coordinator', 'primary'))}`,
);

const ORCH_PUT_UNDER = sheet(
  'Put Discord rate limits under a lead: Ship Channels v2 is chosen among the eligible leads in the same Home, with its role set to Implementer and a note about pull request size, and Apply to reports.',
  'Put Discord rate limits under',
  'Same Home · it keeps its machine and transcript',
  `${choices([
    {
      label: 'Ship Channels v2',
      sub: 'Coordinator · channels-web · 3 workers',
      on: true,
    },
    { label: 'Billing cleanup', sub: 'Coordinator · billing-api · 1 worker' },
  ])}
  ${group({
    title: 'Role and notes',
    rows: [
      row({ title: 'Role', right: field('Implementer') }),
      row({
        title: 'Notes',
        right: field('Keep each PR under 400 lines', { input: true }),
      }),
    ],
  })}
  ${acts(btn('Apply to reports'), btn('Put under', 'primary'))}`,
);

const ORCH_ROUTE = plain(
  'The Telegram media uploads worker asked about the upload limit and received the answer from Ship Channels v2. A second question, about existing Slack bindings, is marked Sent to you because the lead cannot decide it.',
  `${head({ mark: 'm:codex', title: 'Telegram media uploads', sub: 'Worker of Ship Channels v2', pill: { tone: 'work', text: 'Working' } })}
  ${say('Question for the lead: should uploads over 50 MB fail, or be split?')}
  ${you('Fail with the size in the error. The plan caps uploads at 50 MB.', 'From Ship Channels v2')}
  ${say('Done. Oversized files now fail with “File is 62 MB; the limit is 50 MB.”')}
  ${notice({ tone: 'needs', title: 'Sent to you', text: 'Slack thread replies asks whether existing bindings keep channel replies. The lead can’t decide a behaviour change for current users.', acts: btn('Answer') })}`,
);

/* ── Project Context: Northwind ───────────────────────────────────────────────────────────────────────────────────── */

const CTX_BRAND = sheet(
  'Project context for northwind-web: the Northwind brand brief, its logo and photography assets, and a voice and tone guide are attached as Project documents, each on.',
  'Project context',
  'northwind-web · every associated session starts here',
  `${group({
    title: 'Brand kit',
    desc: 'Project documents. Attaching one never shares it.',
    rows: [
      row({
        g: 'book',
        title: 'Northwind brand brief',
        sub: 'Document · 1.8k tokens',
        right: toggle(true),
      }),
      row({
        g: 'image',
        title: 'Logo and photography',
        sub: '14 assets · referenced, not inlined',
        right: toggle(true),
      }),
      row({
        g: 'book',
        title: 'Voice and tone',
        sub: 'Document · 900 tokens',
        right: toggle(true),
      }),
    ],
  })}
  ${acts(btn('Add to context', 'primary'))}`,
);

const CTX_SYSTEM = sheet(
  'Save design system: colors, typography, spacing and blocks extracted from the brand kit, saved to northwind-web as revision 3 of the Northwind design system and attached to Project context.',
  'Save design system',
  'From the brand kit and the Winter launch design',
  `${group({
    rows: [
      row({
        g: 'sparkle',
        title: 'Colors',
        sub: 'Espresso, crema, oat and 6 more',
        meta: '9',
      }),
      row({
        g: 'hash',
        title: 'Typography',
        sub: 'Display, heading, body, caption',
        meta: '4',
      }),
      row({ g: 'sliders', title: 'Spacing', sub: '4 to 96 px', meta: '8' }),
      row({
        g: 'box',
        title: 'Blocks',
        sub: 'Hero, plan card, footer and 15 more',
        meta: '18',
      }),
    ],
  })}
  ${notice({ tone: 'quiet', title: 'Northwind design system · revision 3', text: 'Saved to this Project as a versioned design-system Artifact and attached to Project context.' })}
  ${acts(btn('Export CSS variables'), btn('Open in Studio', 'primary'))}`,
);

const CTX_SEO = sheet(
  'SEO kit for northwind-web: the linked site northwind.coffee, the Winter blends keyword list with 24 keywords, and the saved takeaways from the December 4 deploy, matched into two coding sessions.',
  'SEO kit',
  'Linked site · northwind.coffee',
  `${group({
    rows: [
      row({
        g: 'globe',
        title: 'northwind.coffee',
        sub: 'Linked to northwind-web',
        meta: 'Crawled 2 h ago',
      }),
      row({
        g: 'tag',
        title: 'Winter blends',
        sub: 'Keyword list · 24 keywords · 6 target URLs',
        right: toggle(true),
      }),
      row({
        g: 'book',
        title: 'December 4 deploy takeaways',
        sub: 'Markdown Artifact · edited by you',
        right: toggle(true),
      }),
    ],
  })}
  ${group({ rows: [row({ g: 'chat', title: 'Matched in 2 sessions', sub: 'Pricing page copy · Gift card landing', chev: true })] })}`,
);

const CTX_ORDER = sheet(
  'Project context order for northwind-web: the brand brief, the Northwind design system, the Winter blends keywords and the Checkout architecture decision in Project Memory, read top to bottom, using 6.4k of an 8k budget.',
  'Project context',
  'northwind-web · read top to bottom',
  `${group({
    rows: [
      row({
        g: 'book',
        title: '1 · Northwind brand brief',
        sub: 'Document · 1.8k tokens',
        right: toggle(true),
      }),
      row({
        g: 'diagram',
        title: '2 · Northwind design system',
        sub: 'Design system · 2.4k tokens',
        right: toggle(true),
      }),
      row({
        g: 'pin',
        title: '3 · Checkout uses server actions',
        sub: 'Memory · decision from Nov 28 · 600 tokens',
        right: toggle(true),
      }),
      row({
        g: 'tag',
        title: '4 · Winter blends keywords',
        sub: 'SEO kit · 1.6k tokens',
        right: toggle(true),
      }),
    ],
  })}
  ${group({ rows: [row({ title: 'Context budget', sub: 'Fills from the top', right: meter(0.8, '6.4k of 8k') })] })}`,
);

const CTX_ACCESS = plain(
  'Sam, a teammate, sees that the Northwind brand brief is in Project context but cannot open it. Below, the owner shares the brief with Sam as Can read, separately from the Project.',
  `${notice({ tone: 'quiet', title: 'You can’t open Northwind brand brief', text: 'It’s attached to this Project’s context. Ask its owner for access; the Project doesn’t grant it.', acts: btn('Ask for access') })}
  ${group({
    title: 'Share Northwind brand brief',
    desc: 'Only this document. The Project, its other context and its sessions stay as they are.',
    rows: [
      row({
        g: 'user',
        title: 'Sam Rivera',
        sub: 'Northwind Team · Member',
        right: field('Can read'),
      }),
      row({ g: 'user', title: 'You', sub: 'Owner', meta: 'Owner' }),
    ],
  })}
  ${acts(btn('Share', 'primary'))}`,
);

const CTX_SESSIONS = plain(
  'Two sessions in northwind-web. Pricing page copy starts with all four context entries. Gift card email leaves the brand brief out for this session only; the Project default is unchanged.',
  `${group({
    title: 'Pricing page copy',
    rows: [
      row({ g: 'book', title: 'Northwind brand brief', right: toggle(true) }),
      row({
        g: 'diagram',
        title: 'Northwind design system',
        right: toggle(true),
      }),
      row({
        g: 'pin',
        title: 'Checkout uses server actions',
        right: toggle(true),
      }),
      row({ g: 'tag', title: 'Winter blends keywords', right: toggle(true) }),
    ],
  })}
  ${group({
    title: 'Gift card email',
    rows: [
      row({
        g: 'book',
        title: 'Northwind brand brief',
        sub: 'Left out of this session only',
        right: toggle(false),
        attrs: 'data-off',
      }),
      row({
        g: 'diagram',
        title: 'Northwind design system',
        right: toggle(true),
      }),
      row({
        g: 'pin',
        title: 'Checkout uses server actions',
        right: toggle(true),
      }),
    ],
  })}`,
);

/* ── Design to code ────────────────────────────────────────────────────────────────────────────────────────────────── */

const D2C_FIGMA = sheet(
  'Imported the winter-launch Figma JSON export into northwind-web: 6 frames, 184 layers, 12 text styles and 9 images. Corner smoothing on 4 layers was approximated and 2 linked image fills were left out, each listed by name.',
  'Imported winter-launch.json',
  'Into northwind-web · Winter launch',
  `${group({
    rows: [
      row({
        g: 'box',
        title: 'Frames',
        sub: 'Launch, Plans, Checkout · desktop and phone',
        meta: '6',
      }),
      row({
        g: 'layers',
        title: 'Layers',
        sub: 'Editable HTML and CSS',
        meta: '184',
      }),
      row({ g: 'hash', title: 'Text styles', meta: '12' }),
      row({ g: 'image', title: 'Images', meta: '9' }),
    ],
  })}
  ${group({
    title: 'Check before you build on it',
    rows: [
      row({
        g: 'sliders',
        title: 'Approximated',
        sub: 'Corner smoothing on 4 layers, drawn as plain CSS',
      }),
      row({
        g: 'image',
        title: 'Left out',
        sub: '2 image fills that link outside the file',
      }),
    ],
  })}`,
);

/* ── Client review: a Workflow map shared read-only ───────────────────────────────────────────────────────────────── */

const CR_MAP = sheet(
  'The public read-only page of the Weekly content review Workflow: four steps from Collect drafts to Publish, with link comments on and two comments from the client on the approval step.',
  'Weekly content review',
  'Workflow · read-only link · revision 4',
  `${group({
    rows: [
      row({
        g: 'webhook',
        title: '1 · Collect drafts',
        sub: 'Every Monday 09:00 · from the content folder',
      }),
      row({
        g: 'sparkle',
        title: '2 · Agent review',
        sub: 'Checks tone and links against the brand rules',
      }),
      row({
        g: 'user',
        title: '3 · Client approval',
        sub: 'Waits for a person',
        meta: '2 comments',
      }),
      row({
        g: 'send',
        title: '4 · Publish',
        sub: 'To the blog and the newsletter',
      }),
    ],
  })}
  ${group({ rows: [row({ g: 'chat', title: 'Comments', sub: 'Anyone with the link can comment and react', right: toggle(true) })] })}
  ${note('Visitors see the steps and branches, never Run history or secrets.')}`,
);

/* ── Solo builders ─────────────────────────────────────────────────────────────────────────────────────────────────── */

const SOLO_PROFILE = sheet(
  'New Session with the saved preset Feature branch: MacBook Pro, the shipfast repository, a new worktree, Claude Code with Opus, and the Implementer role.',
  'New session',
  'Preset · Feature branch',
  `${group({
    rows: [
      row({
        g: 'laptop',
        title: 'Machine',
        right: field('MacBook Pro', { sub: 'Online' }),
      }),
      row({
        g: 'folder',
        title: 'Folder',
        right: field('~/src/shipfast', {
          sub: 'New worktree · stripe-webhooks',
        }),
      }),
      row({
        g: 'm:claude',
        title: 'Agent',
        right: field('Claude Code', { sub: 'Opus · Ask before edits' }),
      }),
      row({ g: 'user', title: 'Role', right: field('Implementer') }),
    ],
  })}
  ${acts(btn('Save as profile'), btn('Start session', 'primary'))}`,
);

/* ── Engineering teams: a contractor ──────────────────────────────────────────────────────────────────────────────── */

const TEAM_SHARE = sheet(
  'Share the Payments v2 rollout session with Jordan Lee, a contractor, as Can steer. Approving tool requests is a separate grant and stays off.',
  'Share Payments v2 rollout',
  'Session · billing-api',
  `${group({
    title: 'Who has access',
    rows: [
      row({
        g: 'user',
        title: 'Jordan Lee',
        sub: 'Platform Team · Contractor',
        right: field('Can steer'),
      }),
      row({
        g: 'user',
        title: 'Grace Lin',
        sub: 'Platform Team · Member',
        right: field('Can view'),
      }),
    ],
  })}
  ${group({
    title: 'Approvals',
    desc: 'Granted separately from access to the conversation.',
    rows: [
      row({ title: 'Jordan can approve tool requests', right: toggle(false) }),
    ],
  })}
  ${acts(btn('Done', 'primary'))}`,
);

const TEAM_REQUESTS = plain(
  'Two requests from Jordan Lee’s session reach the Team owner: a permission to write to infra/terraform, and an Action request to deploy preview pr-212. Each has its own Approve and Deny.',
  `${notice({ tone: 'needs', title: 'Permission · Jordan Lee’s session', text: 'Write to <code>infra/terraform/billing.tf</code> in billing-api.', acts: `${btn('Approve once')}${btn('Deny', 'text')}` })}
  ${notice({ tone: 'needs', title: 'Action request · Deploy preview', text: 'Deploy pr-212 to the Staging Environment with its saved secrets.', acts: `${btn('Approve')}${btn('Deny', 'text')}` })}
  ${note('Each request names who asked, from which session, and what runs if you approve it.')}`,
);

const TEAM_ACTIVITY = sheet(
  'Home Activity after the contract ended: Jordan Lee’s steer access and ChatGPT Pro grant were removed by the Team owner, and a later request from Jordan was refused.',
  'Home activity',
  'Platform Team · today',
  `${group({
    rows: [
      row({
        g: 'user',
        title: 'Removed Jordan Lee’s access',
        sub: 'Payments v2 rollout · by you',
        meta: '16:02',
      }),
      row({
        g: 'key',
        title: 'Revoked ChatGPT Pro use for Jordan Lee',
        sub: 'Credential grant · by you',
        meta: '16:03',
      }),
      row({
        g: 'lock',
        title: 'Request refused',
        sub: 'Jordan Lee · Open Payments v2 rollout · no access',
        meta: '16:41',
      }),
    ],
  })}
  ${note('Changes apply at the next request or admission. Work already running finishes or you stop it.')}`,
);

/* ── On the go ─────────────────────────────────────────────────────────────────────────────────────────────────────── */

const GO_NEW = sheet(
  'New Session on a phone: the devbox machine is online, the checkout-web repository is chosen, and the prompt asks to fix the cart badge count after sign-in.',
  'New session',
  'From your phone',
  `${group({
    rows: [
      row({
        g: 'server',
        title: 'Machine',
        right: field('devbox', { sub: 'Online' }),
      }),
      row({
        g: 'folder',
        title: 'Repository',
        right: field('checkout-web', { sub: 'main' }),
      }),
    ],
  })}
  <div class="aui-comp" aria-hidden="true"><span class="aui-comp__in"><span class="aui-comp__val">Fix the cart badge count after sign-in</span></span><span class="aui-comp__row"><span class="aui-comp__chip">${mark('codex', 14)}<span>Codex</span></span><span class="aui-comp__send aui-comp__send--send">${icon('arrowUp', 15)}</span></span></div>`,
);

const GO_NOTIFY = plain(
  'A notification on a locked phone: checkout-web asks to run the database migration, with Approve and Open. Above it, the push test from settings arrived 2 seconds after sending.',
  `${notice({ tone: 'quiet', title: 'Test notification delivered', text: 'Sent from Settings · arrived in 2 s on this phone.' })}
  ${notice({ tone: 'needs', title: 'checkout-web needs you', text: 'Run <code>pnpm db:migrate</code> on devbox?', acts: `${btn('Approve')}${btn('Open', 'text')}` })}
  ${note('Requests that need more than a yes open the session instead.')}`,
);

const GO_INBOX = sheet(
  'The Inbox on a phone: a review request snoozed until 17:00, a finished session, and a question that still needs you.',
  'Inbox',
  '3 items',
  `${group({
    rows: [
      row({
        g: 'clock',
        title: 'Review pr-318 · cart badge',
        sub: 'Snoozed until 17:00',
        meta: 'Later',
      }),
      row({
        g: 'circleCheck',
        title: 'checkout-web finished',
        sub: '12 tests passed · 3 files changed',
        meta: '4 min',
      }),
      row({
        g: 'bell',
        title: 'Docs worker asks',
        sub: 'Keep the old route as a redirect?',
        meta: 'Now',
      }),
    ],
  })}`,
);

/* ── Remote dev ────────────────────────────────────────────────────────────────────────────────────────────────────── */

const REMOTE_PLACE = sheet(
  'Where the session runs: the gpu-pool Machine pool with three enrolled machines, set to Least busy. vps-fra-2 has the most room and is chosen; the repository’s Dev Container was also detected.',
  'Where',
  'gpu-pool · 3 enrolled machines · Least busy',
  `${group({
    rows: [
      row({
        g: 'server',
        title: 'vps-fra-2',
        sub: 'Chosen · most room',
        right: meter(0.31, '31%'),
      }),
      row({
        g: 'server',
        title: 'gpu-box-1',
        sub: '2 sessions',
        right: meter(0.72, '72%'),
      }),
      row({
        g: 'server',
        title: 'gpu-box-2',
        sub: 'Asleep · wakes when needed',
        meta: '—',
      }),
    ],
  })}
  ${group({ rows: [row({ g: 'box', title: 'Dev Container', sub: '.devcontainer/devcontainer.json · CUDA 12 image', right: toggle(true) })] })}`,
);

/* ── Self-hosted ───────────────────────────────────────────────────────────────────────────────────────────────────── */

const SH_MODE = sheet(
  'Account encryption on a self-hosted Home is set to end-to-end encrypted. A phone paired by QR code moments ago appears under devices.',
  'Encryption and devices',
  'Your Account on Home · acme-home',
  `${group({ rows: [row({ g: 'lock', title: 'Account encryption', sub: 'End-to-end encrypted', meta: 'On' })] })}
  ${group({
    title: 'Devices',
    rows: [
      row({ g: 'laptop', title: 'MacBook Pro', sub: 'This device' }),
      row({
        g: 'phone',
        title: 'Pixel 9',
        sub: 'Paired by QR code · just now',
        meta: 'New',
      }),
    ],
  })}
  ${acts(btn('Pair a device', 'primary'))}`,
);

const SH_REPAIR = sheet(
  'Re-pair build-box: the machine keeps its identity, sessions and grants. Home Activity lists the re-pair by the operator next to a role change, with actor and outcome.',
  'Re-pair build-box',
  'Same machine, same sessions and grants',
  `${notice({ tone: 'quiet', title: 'Identity kept', text: 'build-box reconnected with its existing identity. 3 sessions and 2 Team grants carried over.' })}
  ${group({
    title: 'Home activity',
    rows: [
      row({
        g: 'server',
        title: 'Re-paired build-box',
        sub: 'By Ana Silva · operator · succeeded',
        meta: '09:14',
      }),
      row({
        g: 'user',
        title: 'Changed Grace Lin to Admin',
        sub: 'By Ana Silva · Platform Team',
        meta: '08:52',
      }),
    ],
  })}`,
);

/* ── Multi-client delivery: Harbor & Co ───────────────────────────────────────────────────────────────────────────── */

const MC_PROJECT = sheet(
  'New Project from the Client site template for Harbor & Co, with the saved preset Client build and the Harbor & Co Team as the only members.',
  'New project',
  'From template · Client site',
  `${group({
    rows: [
      row({
        g: 'folder',
        title: 'Name',
        right: field('Harbor & Co site', { input: true }),
      }),
      row({
        g: 'user',
        title: 'Team',
        right: field('Harbor & Co', { sub: '3 members' }),
      }),
      row({
        g: 'sliders',
        title: 'Preset',
        right: field('Client build', { sub: 'Codex · new worktree' }),
      }),
    ],
  })}
  ${note('The template brings scripts, services and an empty Project context. Nothing from your other clients.')}
  ${acts(btn('Create project', 'primary'))}`,
);

const MC_CONTEXT = sheet(
  'Project context for the Harbor & Co site: the client’s brand brief and design system are attached, and each one is readable only by the Harbor & Co Team.',
  'Project context',
  'Harbor &amp; Co site',
  `${group({
    rows: [
      row({
        g: 'book',
        title: 'Harbor &amp; Co brand brief',
        sub: 'Who can read · Harbor &amp; Co Team',
        right: toggle(true),
      }),
      row({
        g: 'diagram',
        title: 'Harbor design system',
        sub: 'Who can read · Harbor &amp; Co Team',
        right: toggle(true),
      }),
      row({
        g: 'pin',
        title: 'Booking flow decisions',
        sub: 'Memory · this Project only',
        right: toggle(true),
      }),
    ],
  })}
  ${group({ rows: [row({ title: 'Context budget', right: meter(0.45, '3.6k of 8k') })] })}`,
);

/* ── Connect your assistant: Claude working through a Home (the same Home as the cli-sdk/connect captures) ─────────── */

const ASSISTANT_SKILL = plain(
  'A Claude chat using Happier: asked what the sessions are working on, it answers that two are working and one, Import speed-up, needs a decision.',
  `${head({ mark: 'm:claude', title: 'Claude', sub: 'Happier connected · Limited access' })}
  ${you('What are my Happier sessions working on?')}
  ${say('Two are working and one needs you.')}
  ${group({
    rows: [
      row({ title: 'Checkout redesign', sub: 'devbox', meta: 'Working' }),
      row({ title: 'Release notes', sub: 'MacBook Pro', meta: 'Working' }),
      row({ title: 'Import speed-up', sub: 'Asks: keep the old CSV format?', meta: 'Needs you' }),
    ],
  })}`,
);

const ASSISTANT_APPROVE = plain(
  'A request in Happier: Claude wants to send “Keep the old CSV format” to Import speed-up, with Deny and Allow once.',
  `${head({ mark: 'm:claude', title: 'Claude wants to send a message', sub: 'Connected assistant · Import speed-up', more: false })}
  ${you('Keep the old CSV format and add the new one beside it.')}
  ${notice({ tone: 'needs', title: 'Waiting for you', text: 'Nothing reaches the session until you allow it.', acts: `${btn('Deny')}${btn('Allow once', 'primary')}` })}`,
);

const steps = {
  'assistant/skill': ASSISTANT_SKILL,
  'assistant/approve': ASSISTANT_APPROVE,
  'orch/make': ORCH_MAKE,
  'orch/scope': ORCH_SCOPE,
  'orch/put-under': ORCH_PUT_UNDER,
  'orch/route': ORCH_ROUTE,
  'ctx/brand': CTX_BRAND,
  'ctx/system': CTX_SYSTEM,
  'ctx/seo': CTX_SEO,
  'ctx/order': CTX_ORDER,
  'ctx/access': CTX_ACCESS,
  'ctx/sessions': CTX_SESSIONS,
  'd2c/figma': D2C_FIGMA,
  'cr/map': CR_MAP,
  'solo/profile': SOLO_PROFILE,
  'team/share': TEAM_SHARE,
  'team/requests': TEAM_REQUESTS,
  'team/activity': TEAM_ACTIVITY,
  'go/new': GO_NEW,
  'go/notify': GO_NOTIFY,
  'go/inbox': GO_INBOX,
  'remote/place': REMOTE_PLACE,
  'sh/mode': SH_MODE,
  'sh/repair': SH_REPAIR,
  'mc/project': MC_PROJECT,
  'mc/context': MC_CONTEXT,
};

export default steps;
