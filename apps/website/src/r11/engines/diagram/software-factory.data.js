// Software factory, as a living diagram (R10-ROLLOUT-1). Research: lanes/features-a-people-agents.md § Software factory (and
// § Workflows), features-c § 1 Deployments and § 6 Reviews. Truth notes: Orchestrate this on a PRs & Issues entry opens a
// Coordinator Session with the issue attached and an editable brief; Plan with a panel is a built-in Workflow (planners in
// parallel, a synthesis); the Coordinator delegates to worker Sessions whose results return to the lead thread; Review &
// converge verifies findings and sends them back for a fix pass until a round is clean; Open a pull request checks readiness
// first; a preview Environment shows its address and health before the project's Deployments flow; deploys are Actions, so the
// person's approval settings decide whether Production asks first. Every picture is a real capture; two steps have no capture
// yet (the panel synthesis and the readiness check) and show a labelled slot.
const REAL = '../r4/assets/real/';
const wide = (stem, crop, spot, label) => ({ src: REAL + stem, w: 1440, h: 900, crop, spot, label });
const tall = (stem, crop, spot, label) => ({ src: REAL + stem, w: 393, h: 852, crop, spot, label });

export default {
  kind: 'journey',
  title: 'From an issue to production, with a say where you want&nbsp;one.',
  lede: 'Hand an issue to a Coordinator. A panel plans it, workers build it in parallel, reviewers check it, and it ships through a pull request and a live preview. You decide at the steps you chose, and read about the rest.',
  docs: 'https://docs.happier.dev',

  /* Act 1 · understand it */
  model: {
    title: 'How an issue reaches production',
    note: 'One issue, six steps, about forty seconds. Pick a step, or choose where you want a say.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 610 },
    modes: [{ id: 'auto', label: 'On its own' }, { id: 'ask', label: 'Ask me first' }],
    modeLabel: 'At the plan and before Production',
    actors: {
      issue: { fig: 'icon:issue', size: 52, sizeN: 30, at: [80, 300], atN: [180, 58], label: 'Checkout stalls', labelN: 'The issue', sub: 'PRs & Issues' },
      coord: { fig: 'mark:claude', size: 76, sizeN: 44, at: [270, 300], atN: [180, 200], label: 'Coordinator', sub: 'Claude Code' },
      you: { fig: 'person:you@happier', size: 58, sizeN: 36, at: [120, 500], atN: [42, 75], label: 'You', sub: 'your phone' },
      panel: { fig: 'icon:plan', size: 50, sizeN: 30, at: [270, 88], atN: [318, 75], label: 'Plan with a panel', labelN: 'Panel', sub: 'Claude · Codex · Antigravity', subN: '3 planners', from: 1 },
      w1: { fig: 'mark:codex', size: 52, sizeN: 32, at: [490, 165], atN: [70, 330], label: 'Worker', sub: 'restore path', from: 2 },
      w2: { fig: 'mark:antigravity', size: 52, sizeN: 32, at: [490, 410], atN: [290, 330], label: 'Worker', sub: 'loading state', from: 2 },
      review: { fig: 'icon:review', size: 56, sizeN: 34, at: [690, 300], atN: [180, 440], label: 'Review', sub: 'two reviewers', from: 3 },
      pr: { fig: 'icon:branch', size: 52, sizeN: 32, at: [880, 110], atN: [292, 548], label: 'Pull request', sub: '#2492', from: 4 },
      env: { fig: 'icon:rocket', size: 56, sizeN: 34, at: [880, 430], atN: [62, 548], label: 'storefront', sub: 'preview, then Production', subN: 'preview, Production', from: 5 },
    },
    links: {
      lic: { a: 'issue', b: 'coord' },
      lyc: { a: 'you', b: 'coord', bend: -0.06, bendN: -0.06 },
      lp: { a: 'coord', b: 'panel' },
      l1: { a: 'coord', b: 'w1', bend: -0.06, bendN: 0.06 }, l2: { a: 'coord', b: 'w2', bend: 0.06, bendN: -0.06 },
      r1: { a: 'w1', b: 'review', bend: -0.06, bendN: 0.06 }, r2: { a: 'w2', b: 'review', bend: 0.06, bendN: -0.06 },
      lcr: { a: 'coord', b: 'review' },
      lpr: { a: 'review', b: 'pr', bend: -0.06, bendN: 0.08 },
      lenv: { a: 'pr', b: 'env', bend: 0.1, bendN: 0.04 },
      lye: { a: 'you', b: 'env', bend: 0.2, bendN: 0.06 },
    },
    steps: [
      { id: 'issue', label: 'Issue', icon: 'issue', title: 'Start from the issue',
        say: 'Pick the bug in PRs & Issues and choose Orchestrate this. A Coordinator session opens with the issue attached and a brief you can edit before anything runs.',
        focus: ['issue', 'coord', 'you'],
        flows: [
          { link: 'lyc', dir: 1, kind: 'job', at: 0.2, label: 'Orchestrate this' },
          { link: 'lic', dir: 1, kind: 'evidence', at: 1.4, dur: 1.2, label: 'issue attached' },
        ],
        states: [{ at: 2.9, actor: 'coord', set: { chip: 'Brief ready' } }],
        shot: { cap: 'triage.hero', crop: '319,222,1409,660', alt: 'PRs and Issues: a review request, two assigned issues and Checkout stalls after a workspace switch, 84 occurrences.', narrow: { crop: '319,515,1162,350' } },
        cap: 'The issue, waiting in PRs & Issues.' },
      { id: 'plan', label: 'Plan', icon: 'plan', title: 'A panel plans it',
        say: 'Plan with a panel asks three planners for approaches in parallel and merges the strongest ideas into one plan. The Coordinator goes ahead with it and shares it with you.',
        focus: ['coord', 'panel', 'you'],
        flows: [
          { link: 'lp', dir: 1, kind: 'job', at: 0.2, label: 'three planners', shift: 0.05 },
          { link: 'lp', dir: -1, kind: 'evidence', at: 1.7, dur: 1.2, label: 'one plan', side: -1, shift: -0.32 },
          { link: 'lyc', dir: -1, kind: 'talk', at: 3.2, label: 'the plan, for you', shift: 0.25 },
        ],
        states: [
          { at: 0.9, actor: 'panel', set: { chip: 'Planning' } }, { at: 2.6, actor: 'panel', set: { chip: 'Synthesis' } },
          { at: 2.9, actor: 'coord', set: { chip: 'Plan ready' } }, { at: 4.3, actor: 'you', set: { chip: 'Notified' } },
        ],
        shot: { slot: 'Plan with a panel', state: 'Three planners’ approaches and the synthesis, with Accept and Edit', icon: 'plan' },
        cap: 'The synthesis, with each planner’s approach beside it.',
        ask: {
          title: 'The plan waits for your yes',
          say: 'You asked to see the plan first, so the synthesis waits. Read it on your phone, edit a step if you like, and accept it.',
          flows: [
            { link: 'lp', dir: 1, kind: 'job', at: 0.2, label: 'three planners', shift: 0.05 },
            { link: 'lp', dir: -1, kind: 'evidence', at: 1.7, dur: 1.2, label: 'one plan', side: -1, shift: -0.32 },
            { link: 'lyc', dir: -1, kind: 'alert', at: 3.1, label: 'accept the plan?', side: -1, shift: -0.2 },
            { link: 'lyc', dir: 1, kind: 'ok', at: 4.6 },
          ],
          states: [
            { at: 0.9, actor: 'panel', set: { chip: 'Planning' } }, { at: 2.6, actor: 'panel', set: { chip: 'Synthesis' } },
            { at: 3.9, actor: 'you', set: { chip: 'Accept the plan?', chipN: 'Accept?', tone: 'need' } },
            { at: 5.2, actor: 'you', set: { chip: 'Accepted', tone: '' } }, { at: 5.2, actor: 'coord', set: { chip: 'Plan accepted' } },
          ],
        } },
      { id: 'build', label: 'Build', icon: 'subagents', title: 'Workers build it in parallel',
        say: 'The Coordinator hands each part of the plan to a worker session, Codex on the restore path and Antigravity on the loading state. Their results come back to the lead thread.',
        focus: ['coord', 'w1', 'w2'],
        flows: [
          { link: 'l1', dir: 1, kind: 'job', at: 0.2, label: 'restore path', shift: -0.2 }, { link: 'l2', dir: 1, kind: 'job', at: 0.5, label: 'loading state', side: -1, shift: -0.2 },
          { link: 'l1', dir: -1, kind: 'talk', at: 2.4 }, { link: 'l2', dir: -1, kind: 'talk', at: 2.8 },
        ],
        states: [
          { at: 0.9, actor: 'w1', set: { chip: 'Working' } }, { at: 1.2, actor: 'w2', set: { chip: 'Working' } },
          { at: 2.4, actor: 'w1', set: { chip: 'Done', tone: 'ok' } }, { at: 2.8, actor: 'w2', set: { chip: 'Done', tone: 'ok' } },
          { at: 3.9, actor: 'coord', set: { chip: 'Results in' } },
        ],
        shot: { cap: 'delegated-work.hero', crop: '1162,309,1306,1030', alt: 'A lead session: Maya is checking the redirect and restore path, Jules the keyboard focus and loading state; the review comes back into the same thread.', narrow: { crop: '1162,480,1306,560' } },
        cap: 'Two workers, one lead thread to follow.' },
      { id: 'review', label: 'Review', icon: 'review', title: 'Reviewers check it, the fix comes back',
        say: 'Two reviewers read the change. Findings that hold up go back to the worker that can fix them, and a new round checks the fix until it comes back clean.',
        focus: ['coord', 'review', 'w1', 'w2'],
        flows: [
          { link: 'lcr', dir: 1, kind: 'job', at: 0.2, label: 'review it', shift: -0.1 },
          { link: 'r2', dir: -1, kind: 'fix', at: 1.8, label: '2 findings', side: -1, shift: -0.15 },
          { link: 'r2', dir: 1, kind: 'fix', at: 3.2 },
        ],
        states: [
          { at: 1.4, actor: 'review', set: { chip: '2 findings' } }, { at: 2.4, actor: 'w2', set: { chip: 'Fixing', tone: '' } },
          { at: 3.8, actor: 'w2', set: { chip: 'Done', tone: 'ok' } }, { at: 4.4, actor: 'review', set: { chip: 'New round: clean', chipN: 'Clean', tone: 'ok' } },
        ],
        shot: { cap: 'review.detail', crop: '1162,895,1306,442', alt: 'The header hunk under review, and two line notes sent back into the loop.' },
        cap: 'Notes on the exact lines go back to the session that fixes them.' },
      { id: 'pr', label: 'Pull request', icon: 'branch', title: 'A pull request, opened when ready',
        say: 'The Open a pull request recipe checks the branch, the checks and the summary first, then opens it with the base and title set. It stays linked to the issue.',
        focus: ['review', 'pr', 'issue'],
        flows: [
          { link: 'lpr', dir: 1, kind: 'probe', at: 0.2, dur: 1.2, label: 'readiness check' },
          { link: 'lpr', dir: 1, kind: 'job', at: 1.7, label: 'opens #2492', side: -1 },
        ],
        states: [{ at: 2.9, actor: 'pr', set: { chip: 'Checks pass', tone: 'ok' } }, { at: 3.2, actor: 'issue', set: { chip: 'Linked to #2492', chipN: 'Linked' } }],
        shot: { slot: 'Open a pull request', state: 'The readiness check passed, the base and title chosen, linked to the issue', icon: 'branch' },
        cap: 'Readiness first, then the pull request.' },
      { id: 'ship', label: 'Ship', icon: 'rocket', title: 'A live preview, then Production',
        say: 'A preview comes up with its address and health. Your settings let it go to Production on its own once the preview is healthy, and you read what shipped after.',
        focus: ['pr', 'env', 'you'],
        flows: [
          { link: 'lenv', dir: 1, kind: 'job', at: 0.2, label: 'the preview', shift: -0.3 },
          { link: 'lenv', dir: 1, kind: 'fix', at: 2.4, label: 'to Production', side: -1, shift: 0.3 },
          { link: 'lye', dir: -1, kind: 'talk', at: 3.9, label: 'what shipped', shift: 0.25 },
        ],
        states: [
          { at: 1.4, actor: 'env', set: { chip: 'Preview healthy', chipN: 'Preview', tone: 'ok' } },
          { at: 3.6, actor: 'env', set: { chip: 'In Production', chipN: 'Production', tone: 'ok' } },
          { at: 5.0, actor: 'you', set: { chip: 'Read later' } },
        ],
        shot: { cap: 'deployments.hero', crop: '833,500,1203,320', alt: 'storefront: Production deploying, Staging on a MacBook Pro with Keep the cart after sign-in.' },
        cap: 'Production goes out through Deployments, like any deploy.',
        ask: {
          title: 'Production waits for your go',
          say: 'You set Production to ask first. Open the preview, click through checkout, and one press from your phone sends it to Production.',
          flows: [
            { link: 'lenv', dir: 1, kind: 'job', at: 0.2, label: 'the preview', shift: -0.3 },
            { link: 'lye', dir: -1, kind: 'alert', at: 1.7, label: 'ship to Production?', shift: -0.25 },
            { link: 'lye', dir: 1, kind: 'ok', at: 3.2, label: 'go', shift: 0.35 },
          ],
          states: [
            { at: 1.4, actor: 'env', set: { chip: 'Preview healthy', chipN: 'Preview', tone: 'ok' } },
            { at: 2.5, actor: 'you', set: { chip: 'Ship it?', tone: 'need' } },
            { at: 3.9, actor: 'you', set: { chip: 'Approved', tone: '' } },
            { at: 4.6, actor: 'env', set: { chip: 'In Production', chipN: 'Production', tone: 'ok' } },
          ],
          shot: { cap: 'browser.hero', crop: 'win', alt: 'The checkout page in a managed browser, with Attach page to hand it to an agent.' },
          cap: 'You click through the change before you say go.',
        } },
    ],
  },
  recap: 'In one breath: an issue becomes a Coordinator session, a panel plans it, workers build it in parallel and reviewers check it. <span>Then a pull request, a live preview and Production, with you deciding at the plan and before Production, or reading about it after.</span>',

  /* Act 2 · watch it happen once (real screens only) */
  story: {
    kicker: 'One issue, start to finish',
    title: 'Checkout stalls, fixed by the evening',
    note: 'The project and the people are made up. Every screen is the app’s own design. In this story Production asks first.',
    beats: [
      { time: '1:05 PM', station: 'Issue', title: 'It starts from the issue.',
        line: 'Checkout stalls after a workspace switch, 84 times today. You choose Orchestrate this, and a Coordinator opens with the issue attached.',
        desk: wide('triage.hero', [155, 250, 640, 220], [160, 398, 630, 32], 'The issue'),
        phone: tall('triage.hero.screen', [0, 150, 393, 320], [0, 396, 393, 54], 'The issue') },
      { time: '1:40 PM', station: 'Build', title: 'Workers take a part each.',
        line: 'The plan splits between two worker sessions. Their results come back to the lead thread while you sit in a meeting.',
        desk: wide('delegated-work.hero', [575, 150, 665, 520], [585, 248, 640, 48], 'Two workers, one thread'),
        phone: tall('control-room.phone.screen', [0, 100, 393, 600], [10, 255, 375, 100], 'Two workers, one thread') },
      { time: '3:40 PM', station: 'Review', title: 'Notes go back into the loop.',
        line: 'You read the header hunk and leave two notes. They go back to the session that fixes them, and a new round checks the fix.',
        desk: wide('review.detail', [575, 440, 665, 240], [703, 604, 525, 58], 'Notes sent back'),
        phone: tall('review.detail.screen', [0, 300, 393, 460], [8, 505, 380, 92], 'Notes on the exact lines') },
      { time: '4:05 PM', station: 'Preview', title: 'You try it first.',
        line: 'The change is live on a preview. You click through checkout, bag and all, before anything ships.',
        desk: wide('browser.hero', [159, 111, 1121, 701], [255, 158, 210, 28], 'The preview'),
        phone: tall('browser.session.screen', [0, 260, 393, 360], [12, 522, 370, 76], 'Ready to try') },
      { time: '4:36 PM', station: 'Production', title: 'It ships.',
        line: 'You say go from your phone, and storefront goes to Production through Deployments.',
        desk: wide('deployments.hero', [405, 175, 630, 440], [425, 284, 590, 56], 'Production, deploying'),
        phone: tall('deployments.hero.screen', [0, 150, 393, 340], [12, 292, 370, 70], 'Production, deploying') },
    ],
  },

  /* Act 3 · make it yours */
  choose: {
    title: 'Where the work starts, who plans it, and where you decide.',
    lead: 'from',
    questions: [
      { key: 'from', q: 'Where does the work start?', fact: 'Starts from', options: [
        { id: 'issue', label: 'A GitHub issue', value: 'A GitHub issue', icon: 'issue', name: 'Cart empties at sign-in', state: 'Open', tone: 'warn', line: 'GitHub · storefront #318' },
        { id: 'error', label: 'A production error', value: 'A PostHog error', icon: 'pulse', name: 'Checkout stalls after a workspace switch', state: 'Assigned to you', tone: 'warn', line: 'PostHog · 84 occurrences' },
        { id: 'check', label: 'A failed health check', value: 'A failed check', icon: 'bell', name: 'checkout-api health check', state: 'Failing', tone: 'bad', line: 'storefront · Production on vps-1' },
      ] },
      { key: 'plan', q: 'Who plans it?', fact: 'Plan', options: [
        { id: 'panel', label: 'A panel of three', value: 'Claude, Codex, Antigravity', icon: 'plan', say: 'Three planners propose in parallel and one plan comes out of it.' },
        { id: 'lead', label: 'The Coordinator', value: 'The Coordinator', icon: 'agent', say: 'The Coordinator writes the plan itself.' },
      ] },
      { key: 'say', q: 'Where do you decide?', fact: 'You decide', options: [
        { id: 'auto', label: 'I read it after', value: 'Read it after', icon: 'bot', mode: 'auto', say: 'Agents carry it to Production within your settings and tell you what shipped.' },
        { id: 'ask', label: 'At the plan and before Production', value: 'Plan and Production', icon: 'bell', mode: 'ask', say: 'The plan and the deploy each wait for one press on your phone.' },
      ] },
    ],
    card: { kind: 'case', label: 'Your factory run', cta: 'See it in the diagram' },
  },

  /* The practical parts */
  /* A whole day: the home's six stops (day-strip.js), between Make it yours and Everything it does */
  day: { kicker: 'A day with it', title: 'Follow one idea from lunch to the train home.', end: 'From first idea to production fix. <span>All in one place.</span>' },

  caps: {
    title: 'Everything the factory runs on',
    lede: 'Point at one to see where it lives in the diagram. Each part is a feature of its own.',
    groups: [
      { title: 'Start and plan', items: [
        { t: 'Start from the issue', d: 'Orchestrate this opens a Coordinator session with the issue attached.', icon: 'issue', lights: ['issue', 'coord', 'you'] },
        { t: 'A brief you can edit', d: 'Change what the Coordinator is asked to do before it starts.', icon: 'markdown', lights: ['you', 'coord'] },
        { t: 'Plan with a panel', d: 'Planners propose in parallel; one synthesis comes back.', icon: 'plan', lights: ['coord', 'panel'] },
      ] },
      { title: 'Build and check', items: [
        { t: 'Delegate the work', d: 'Worker sessions build in parallel and report to the lead thread.', icon: 'subagents', lights: ['coord', 'w1', 'w2'] },
        { t: 'Compare approaches', d: 'Run two implementations in isolated worktrees and keep the stronger one.', icon: 'branch', lights: ['w1', 'w2'] },
        { t: 'Review and converge', d: 'Findings go back for a fix pass until a round comes back clean.', icon: 'review', lights: ['review', 'w1', 'w2'] },
      ] },
      { title: 'Ship and watch', items: [
        { t: 'Open a pull request', d: 'A readiness check, then the PR with the base and title you chose.', icon: 'branch', lights: ['review', 'pr'] },
        { t: 'A live preview', d: 'An Environment with its address and health before Production.', icon: 'browser', lights: ['pr', 'env'] },
        { t: 'Production on your terms', d: 'Your approval settings decide whether a deploy asks first.', icon: 'lock', lights: ['env', 'you'] },
        { t: 'Decide from anywhere', d: 'Accept a plan or say go on a deploy from your phone.', icon: 'phone', lights: ['you'] },
        { t: 'Watch after it ships', d: 'A failed health check can start the diagnosis on its own.', icon: 'pulse', lights: ['env', 'coord'] },
      ] },
    ],
  },
  works: {
    title: 'Runs with the tools you have',
    lede: 'Issues and errors from your sources, and every agent you use, in one run.',
    center: 'coord',
    items: [{ mark: 'github', label: 'GitHub' }, { mark: 'sentry', label: 'Sentry' }, { mark: 'posthog', label: 'PostHog' }, { icon: 'branch', label: 'GitLab' }, { mark: 'codex', label: 'Codex' }, { mark: 'antigravity', label: 'Antigravity' }, { mark: 'opencode', label: 'OpenCode' }],
  },
  related: ['issues', 'workflows', 'reviews'],
  cta: {
    title: 'Run your next issue through the&nbsp;factory.',
    text: 'Install Happier, connect your repository and choose Orchestrate this on an issue. Decide where you want a say; the agents do the rest.',
    gather: ['issue', 'coord', 'w1', 'w2', 'review', 'you'],
  },
};
