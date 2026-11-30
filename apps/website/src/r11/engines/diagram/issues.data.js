// PRs and Issues, as a living diagram (R10-ROLLOUT-1). Research: lanes/features-c-ship-operate.md cross-cutting notes on
// Triage / PRs & Issues, and apps/docs/content/docs/code/prs-and-issues.mdx. Truth notes: sources are plugins (GitHub, GitLab,
// Bitbucket, Azure DevOps, Sentry, PostHog); a Sentry or PostHog issue change reuses one Inbox item per source and issue;
// automatic investigation needs an investigate Action you configured, otherwise Investigate is your press; any entry can start
// a session with the entry attached, and the link between the entry and its sessions is durable.
// Screens: triage.hero (real) and the prs-and-issues lab's v2 "Merged" direction (the one the user chose), rendered at 2x into
// assets/lab/issues/ and logged in assets/lab/MANIFEST.md.
const LAB = 'assets/lab/issues/';
const wide = (name, crop, spot, label) => ({ src: LAB + name, w: 1440, h: 900, crop, spot, label, lab: true });
const tall = (name, crop, spot, label) => ({ src: LAB + name, w: 390, h: 844, crop, spot, label, lab: true });

export default {
  kind: 'journey',
  title: 'Every issue and alert, one press from an&nbsp;agent.',
  lede: 'Pull requests, issues and production errors from every source you connect, in one list. An agent can pick up what needs work, with the entry attached, and the entry keeps the link from the first report to the merged fix.',
  docs: 'https://docs.happier.dev/code/prs-and-issues',

  /* Act 1 · understand it */
  model: {
    title: 'How an error becomes a fix',
    note: 'One error, five steps, about twenty-five seconds. Pick a step, or choose who starts the work.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 470 },
    modes: [{ id: 'auto', label: 'An agent starts' }, { id: 'ask', label: 'I start it' }],
    modeLabel: 'When an error escalates',
    actors: {
      gh: { fig: 'mark:github', size: 46, sizeN: 28, at: [100, 110], atN: [48, 62], label: 'GitHub', sub: 'PRs and issues', subN: 'PRs, issues' },
      sentry: { fig: 'mark:sentry', size: 46, sizeN: 28, at: [100, 300], atN: [48, 205], label: 'Sentry', sub: 'checkout-web' },
      posthog: { fig: 'mark:posthog', size: 46, sizeN: 28, at: [100, 490], atN: [48, 350], label: 'PostHog', sub: 'error groups' },
      list: { fig: 'icon:issue', size: 72, sizeN: 42, at: [330, 300], atN: [176, 205], label: 'PRs & Issues', sub: 'one list' },
      you: { fig: 'person:you@happier', size: 62, sizeN: 38, at: [575, 95], atN: [176, 58], label: 'You', sub: 'Inbox', from: 1 },
      inv: { fig: 'icon:workflow', size: 50, sizeN: 30, at: [575, 490], atN: [176, 385], label: 'Investigate', sub: 'your Triage Action', subN: 'your Action', from: 2 },
      agent: { fig: 'mark:antigravity', size: 64, sizeN: 38, at: [800, 300], atN: [306, 262], label: 'Antigravity', sub: 'a session on build-vps', subN: 'on build-vps', from: 2 },
      pr: { fig: 'icon:branch', size: 52, sizeN: 32, at: [895, 95], atN: [306, 90], label: 'Fix #2491', sub: 'pull request', from: 4 },
    },
    links: {
      lg: { a: 'gh', b: 'list', bend: -0.04 }, ls: { a: 'sentry', b: 'list' }, lp: { a: 'posthog', b: 'list', bend: 0.04 },
      lyou: { a: 'list', b: 'you', bend: -0.08, bendN: 0.06 },
      linv: { a: 'list', b: 'inv', bend: 0.08, bendN: -0.06 },
      lia: { a: 'inv', b: 'agent', bend: 0.08, bendN: 0.1 },
      lla: { a: 'list', b: 'agent' },
      lpr: { a: 'agent', b: 'pr', bend: -0.08, bendN: 0.06 },
      lyp: { a: 'you', b: 'pr', bend: 0.04, bendN: -0.08 },
    },
    steps: [
      { id: 'list', label: 'One list', icon: 'issue', title: 'Everything that needs you, in one list',
        say: 'Pull requests, issues and error groups from GitHub, Sentry and PostHog land in one list. Each row says why it is there: review requested, assigned to you, escalating.',
        focus: ['gh', 'sentry', 'posthog', 'list'],
        flows: [
          { link: 'lg', dir: 1, kind: 'job', at: 0.2, label: 'review requested' },
          { link: 'ls', dir: 1, kind: 'evidence', at: 0.7 }, { link: 'lp', dir: 1, kind: 'evidence', at: 1.1 },
        ],
        states: [{ at: 2.3, actor: 'list', set: { chip: 'Needs you · 5', chipN: '5 need you' } }],
        shot: { cap: 'triage.hero', crop: '319,222,1409,660', alt: 'PRs and Issues: four entries that need you, a review request, two assigned issues and an error issue with 84 occurrences.', narrow: { crop: '319,515,1162,350' } },
        cap: 'Each row says why it needs you.' },
      { id: 'escalate', label: 'Escalates', icon: 'pulse', title: 'An error starts escalating',
        say: 'At 2:10 a TypeError in CartSummary jumps to 94 events an hour. The same Inbox item updates, so you hear about it once, with the spread attached.',
        focus: ['sentry', 'list', 'you'],
        flows: [
          { link: 'ls', dir: 1, kind: 'alert', at: 0.2, dur: 1.3, label: '94 events an hour' },
          { link: 'lyou', dir: 1, kind: 'talk', at: 2.0, label: 'one Inbox item' },
        ],
        states: [{ at: 1.6, actor: 'sentry', set: { chip: 'Escalating', tone: 'fail' } }, { at: 3.2, actor: 'you', set: { chip: 'Notified' } }],
        shot: { lab: 'issues/list', size: [2880, 1800], crop: '504,123,1553,823', alt: 'PRs and Issues, Needs you: a review request, a pull request where Codex needs you, and the TypeError in CartSummary escalating.' },
        cap: 'It rises into Needs you, with the reason on the row.' },
      { id: 'handover', label: 'Hand over', icon: 'agent', title: 'An agent picks it up, error attached',
        say: 'You set an investigate Action for escalating errors, so it starts an Antigravity session on build-vps at once, with the error, its stack trace and its spread attached.',
        focus: ['list', 'inv', 'agent'],
        flows: [
          { link: 'linv', dir: 1, kind: 'job', at: 0.2, label: 'escalating error' },
          { link: 'lia', dir: 1, kind: 'job', at: 1.4, label: 'starts a session' },
          { link: 'lla', dir: 1, kind: 'evidence', at: 2.5, dur: 1.3, label: 'error attached', side: -1 },
        ],
        states: [{ at: 1.2, actor: 'inv', set: { chip: 'Started' } }, { at: 3.6, actor: 'agent', set: { chip: 'Investigating' } }],
        shot: { slot: 'An investigate Action on an error source', state: 'Escalating Sentry errors start an Antigravity session on build-vps', icon: 'workflow' },
        cap: 'Automatic investigation runs where you set it up, and nowhere else.',
        ask: {
          title: 'You press Investigate',
          say: 'No Action runs on its own here, so the error waits in your list. Press Investigate, pick the agent and the machine, and the session starts with the error attached.',
          flows: [
            { link: 'lyou', dir: -1, kind: 'job', at: 0.3, label: 'Investigate', side: -1 },
            { link: 'lla', dir: 1, kind: 'evidence', at: 1.7, dur: 1.3, label: 'error attached', side: -1 },
          ],
          states: [{ at: 1.0, actor: 'you', set: { chip: 'Started it' } }, { at: 2.9, actor: 'agent', set: { chip: 'Investigating' } }],
          shot: { lab: 'issues/detail-error', size: [2880, 1800], crop: '1440,154,1380,640', alt: 'The error header with Investigate with Claude, a chooser for the agent, and Ask, above what happened.' },
          cap: 'Investigate, with the agent and machine you pick.',
        } },
      { id: 'cause', label: 'Cause', icon: 'search', title: 'It finds the cause',
        say: 'Antigravity reads the trace and the code: carts restored from the v1 cache have no currency, so the total reads it from undefined. The error now links to the session.',
        focus: ['agent', 'list'],
        flows: [
          { link: 'lla', dir: -1, kind: 'talk', at: 0.6, dur: 1.3, label: 'root cause', side: -1 },
        ],
        states: [{ at: 0.3, actor: 'agent', set: { chip: 'Found it' } }, { at: 2.3, actor: 'list', set: { chip: 'Linked to a session', chipN: 'Linked' } }],
        shot: { lab: 'issues/activity-error', size: [2880, 1800], crop: '1440,620,1380,800', alt: 'The error’s activity shows the investigation on build-vps, the root cause, and issue #2491.' },
        cap: 'The error’s own history: who took it, and what they found.' },
      { id: 'fix', label: 'Fix', icon: 'branch', title: 'It opens the fix and waits for you',
        say: 'It opens #2491 with a default currency and a test for restored carts. Every check passes, and the pull request waits for your review, linked to the error.',
        focus: ['agent', 'pr', 'you', 'list'],
        flows: [
          { link: 'lpr', dir: 1, kind: 'fix', at: 0.3, dur: 1.3, label: 'opens #2491' },
          { link: 'lyp', dir: -1, kind: 'talk', at: 2.3, label: 'ready for review' },
        ],
        states: [
          { at: 1.7, actor: 'pr', set: { chip: 'Checks passed', tone: 'ok' } },
          { at: 1.7, actor: 'agent', set: { chip: 'Done', tone: 'ok' } },
          { at: 3.5, actor: 'you', set: { chip: 'Review #2491', chipN: 'Review' } },
        ],
        shot: { lab: 'issues/detail-error', size: [2880, 1800], crop: '1440,965,1380,825', alt: 'The error’s overview: its spread, Fix #2491 opened by Antigravity with all six checks passed, and Antigravity’s root cause with Fix and Add to review.' },
        cap: 'The error shows its fix, its checks and the root cause.' },
    ],
  },
  recap: 'In one breath: PRs & Issues gathers pull requests, issues and errors from every source into one list. <span>Any entry can start a session with it attached, on its own or when you press Investigate, and the entry keeps the link to the session and the fix.</span>',

  /* Act 2 · watch it happen once */
  story: {
    kicker: 'One error, start to finish',
    title: 'A TypeError in CartSummary, fixed within the hour',
    note: 'The project and the people are made up. Every screen is the app’s own design. In this story you press Investigate yourself.',
    beats: [
      { time: '2:10 PM', station: 'Escalates', title: 'An error starts escalating.',
        line: 'A TypeError in CartSummary jumps to 94 events an hour. It rises into Needs you with 318 users affected and the reason on the row.',
        desk: wide('list', [252, 230, 620, 300], [257, 345, 600, 34], 'Escalating'),
        phone: tall('listp', [0, 240, 390, 450], [8, 448, 374, 72], 'Escalating') },
      { time: '2:22 PM', station: 'Investigate', title: 'You hand it to Antigravity.',
        line: 'Investigate starts a session on build-vps with the error, its stack trace and its spread attached. The error records who took it.',
        desk: wide('activity-error', [705, 290, 730, 380], [725, 418, 690, 30], 'Handed to Antigravity'),
        phone: tall('activityp-error', [0, 250, 390, 430], [8, 352, 374, 34], 'Handed to Antigravity') },
      { time: '2:39 PM', station: 'Cause', title: 'It finds the cause.',
        line: 'Carts restored from the v1 cache have no currency, so the total reads it from undefined.',
        desk: wide('activity-error', [705, 330, 730, 300], [725, 456, 690, 32], 'Root cause'),
        phone: tall('activityp-error', [0, 300, 390, 360], [8, 398, 374, 46], 'Root cause') },
      { time: '2:58 PM', station: 'Fix', title: 'It opens the fix.',
        line: 'Antigravity opens #2491 with a default currency and a test for restored carts. Every check passes.',
        desk: wide('activity-error', [705, 360, 730, 300], [725, 495, 690, 62], '#2491, checks passed'),
        phone: tall('activityp-error', [0, 340, 390, 360], [8, 452, 374, 72], '#2491, checks passed') },
      { time: '3:10 PM', station: 'Review', title: 'It waits for your review.',
        line: 'The error keeps the session and the pull request linked. Merge, release, and Sentry shows whether the error stops.',
        desk: wide('activity-error', [705, 420, 730, 300], [762, 596, 648, 62], 'Ready for review'),
        phone: tall('activityp-error', [0, 420, 390, 360], [38, 558, 350, 68], 'Ready for review') },
    ],
  },

  /* Act 3 · make it yours */
  choose: {
    title: 'Pick an entry, who takes it, and who starts the work.',
    lead: 'what',
    questions: [
      { key: 'what', q: 'What came in?', fact: 'Entry', options: [
        { id: 'error', label: 'An error', value: 'A Sentry error', icon: 'pulse', name: 'TypeError in CartSummary', state: 'Escalating', tone: 'bad', line: 'Sentry · checkout-web · 318 users' },
        { id: 'pr', label: 'A pull request', value: 'A GitHub pull request', icon: 'branch', name: 'Retry idempotent payment intents', state: 'Review requested', tone: 'warn', line: 'GitHub · payments-api #2481' },
        { id: 'issue', label: 'An issue', value: 'A GitHub issue', icon: 'issue', name: 'Checkout button stays disabled', state: 'Assigned to you', tone: 'warn', line: 'GitHub · checkout-web #903' },
      ] },
      { key: 'who', q: 'Who takes it?', fact: 'Agent', options: [
        { id: 'antigravity', label: 'Antigravity on build-vps', value: 'Antigravity, build-vps', icon: 'agent', say: 'It runs on build-vps, next to the code and the tools.' },
        { id: 'claude', label: 'Claude Code on my MacBook', value: 'Claude Code, MacBook Pro', icon: 'machines', say: 'It runs on your MacBook Pro, with your checkout.' },
        { id: 'codex', label: 'Codex in a worktree', value: 'Codex, own worktree', icon: 'branch', say: 'It works in a worktree of its own, beside your branch.' },
      ] },
      { key: 'start', q: 'Who starts the work?', fact: 'Starts', options: [
        { id: 'auto', label: 'An agent, on its own', value: 'On its own', icon: 'agent', mode: 'auto', say: 'An Action you set up starts the session with the entry attached, and you hear when it is ready.' },
        { id: 'ask', label: 'I press Investigate', value: 'When you press', icon: 'pointer', mode: 'ask', say: 'It waits in your list until you hand it over.' },
      ] },
    ],
    card: { kind: 'case', label: 'Your hand-off', cta: 'See it in the diagram' },
  },

  /* The practical parts */
  caps: {
    title: 'Everything in PRs and Issues',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'One list', items: [
        { t: 'Every source', d: 'Pull requests, issues and error groups from each source you configure.', icon: 'issue', lights: ['gh', 'sentry', 'posthog', 'list'] },
        { t: 'Why it is here', d: 'Review requested, assigned to you or escalating, said on every row.', icon: 'bell', lights: ['list'] },
        { t: 'Saved views', d: 'A query, filters and order you keep, and update when you choose.', icon: 'bookmark', lights: ['list'] },
        { t: 'Pins that follow you', d: 'Pin it on your laptop and it is pinned on your phone.', icon: 'devices', lights: ['list', 'you'] },
        { t: 'Security findings', d: 'Dependabot and code-scanning alerts on your GitHub connection.', icon: 'lock', lights: ['gh', 'list'] },
      ] },
      { title: 'Hand it to an agent', items: [
        { t: 'A session from any entry', d: 'Start one from the entry, with it attached and the brief ready to edit.', icon: 'chat', lights: ['list', 'agent'] },
        { t: 'Attach it to a message', d: 'Hand an agent the entry itself, not a link it has to fetch.', icon: 'file', lights: ['you', 'agent'] },
        { t: 'Investigate on its own', d: 'An Action you set up can start an investigation when an error escalates.', icon: 'workflow', lights: ['inv', 'agent'] },
        { t: 'Walk through a pull request', d: 'Read its changes in a session that already knows the source.', icon: 'review', lights: ['gh', 'agent'] },
        { t: 'Orchestrate this', d: 'A Coordinator session plans a bigger issue and hands out the parts.', icon: 'subagents', lights: ['list', 'agent'] },
      ] },
      { title: 'Keep the thread', items: [
        { t: 'Linked for good', d: 'Sessions and pull requests stay linked to the entry that started them.', icon: 'branch', lights: ['list', 'agent', 'pr'] },
        { t: 'One Inbox item per error', d: 'A Sentry or PostHog change updates the same item instead of piling up.', icon: 'bell', lights: ['sentry', 'posthog', 'you'] },
        { t: 'Your machine’s GitHub login', d: 'Use the gh login already on the machine that runs the source.', icon: 'key', lights: ['gh'] },
      ] },
    ],
  },
  works: {
    title: 'Brings in work from',
    lede: 'Each source is a plugin you configure once, and a plugin you write can add another.',
    center: 'list',
    items: [{ mark: 'github', label: 'GitHub' }, { icon: 'branch', label: 'GitLab' }, { icon: 'branch', label: 'Bitbucket' }, { icon: 'cloud', label: 'Azure DevOps' }, { mark: 'sentry', label: 'Sentry' }, { mark: 'posthog', label: 'PostHog' }],
  },
  related: ['reviews', 'monitoring', 'software-factory'],
  cta: {
    title: 'Clear your list with an agent beside&nbsp;you.',
    text: 'Install Happier, connect GitHub with the login your machine already has, and hand the first entry that needs you to an agent.',
    gather: ['gh', 'sentry', 'list', 'you', 'agent', 'pr'],
  },
};
