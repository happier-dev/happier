// Reviews, as a living diagram (R10-ROLLOUT-1). Research: lanes/features-c-ship-operate.md § 6 Reviews, checked against
// apps/docs/content/docs/code/reviews.mdx. Truth notes: reviewers read and never edit; a step can double-check the findings of the
// step before; the start sheet's Then is "Report only" or "Fix in this session" (the diagram's two paths); each finding is
// Implement fix / Ignore / Decide later; New round re-runs the same reviewers on updated code and nothing resolves itself;
// CodeRabbit's rate limit is reported, not retried; publishing to a pull request waits for Publish.
// One change end to end: the session "Fix settings modal remount" (9 files, +118 −21). Screens: reviews-1117 lab frames
// (rounds 11 and 12, owner-reviewed), rendered at 2x into assets/lab/reviews/ and logged in assets/lab/MANIFEST.md.
const LAB = 'assets/lab/reviews/';
const f = (name, w, h, crop, spot, label) => ({ src: LAB + name, w, h, crop, spot, label, lab: true });
const p = (name, crop, spot, label) => f(name + '-390', 390, 844, crop, spot, label);

export default {
  kind: 'journey',
  title: 'Every change read twice before it&nbsp;merges.',
  lede: 'Several reviewers read the same change at once and every finding is double-checked. The fixes go back to the session that wrote the code, on their own or when you say, and a new round confirms them.',
  docs: 'https://docs.happier.dev/code/reviews',

  /* Act 1 · understand it */
  model: {
    title: 'How a Review works',
    note: 'One change, six steps, about thirty seconds. Pick a step, or choose what happens when findings arrive.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 520 },
    modes: [{ id: 'auto', label: 'Fix in this session' }, { id: 'ask', label: 'Report only' }],
    modeLabel: 'When findings arrive',
    actors: {
      gh: { fig: 'mark:github', size: 44, sizeN: 28, at: [140, 95], atN: [50, 60], label: 'Pull request', sub: 'or a PR opens', subN: 'or a PR' },
      sess: { fig: 'icon:sessions', size: 60, sizeN: 36, at: [140, 305], atN: [50, 250], label: 'Your session', labelN: 'Session', sub: 'Claude Code · 9 files', subN: '9 files' },
      review: { fig: 'icon:review', size: 84, sizeN: 48, at: [450, 235], atN: [180, 240], label: 'Review', sub: 'Fix settings modal remount', subN: 'Settings modal' },
      claude: { fig: 'mark:claude', size: 58, sizeN: 34, at: [800, 100], atN: [306, 70], label: 'Claude', sub: 'reviewer' },
      codex: { fig: 'mark:codex', size: 58, sizeN: 34, at: [850, 300], atN: [306, 250], label: 'Codex', sub: 'reviewer' },
      rabbit: { fig: 'icon:search', size: 50, sizeN: 30, at: [800, 495], atN: [306, 420], label: 'CodeRabbit', sub: 'review engine', subN: 'engine' },
      you: { fig: 'person:you@happier', size: 64, sizeN: 40, at: [450, 468], atN: [96, 445], label: 'You', sub: 'Reviews' },
    },
    links: {
      lg: { a: 'gh', b: 'review', bend: -0.06, bendN: -0.08 },
      ls: { a: 'sess', b: 'review', bend: 0.04 },
      lc: { a: 'review', b: 'claude', bend: -0.06 },
      lx: { a: 'review', b: 'codex', bend: 0.03 },
      lr: { a: 'review', b: 'rabbit', bend: 0.06 },
      ly: { a: 'you', b: 'review', bend: 0, bendN: 0.06 },
    },
    steps: [
      { id: 'start', label: 'Start', icon: 'sessions', title: 'A change is ready',
        say: 'Claude finished Fix settings modal remount: 9 files, +118 −21. Start a Review from the session, or let one start on its own after each turn or when a pull request opens.',
        focus: ['sess', 'review', 'gh'],
        flows: [
          { link: 'ls', dir: 1, kind: 'evidence', at: 0.3, dur: 1.4, label: '9 files, +118 −21' },
          { link: 'lg', dir: 1, kind: 'job', at: 2.1, label: 'or a PR opens', side: -1 },
        ],
        states: [{ at: 1.7, actor: 'review', set: { chip: 'Round 1' } }],
        shot: { lab: 'reviews/session-finished', size: [2880, 1880], crop: '1060,110,1200,660', alt: 'The session Fix settings modal remount: edited 9 files, 48 tests passed, and a line saying 9 changed files have not been reviewed, with Review them and Review after each turn.' },
        cap: 'The session says what has not been reviewed yet.' },
      { id: 'read', label: 'Reviewers', icon: 'subagents', title: 'Reviewers read it side by side',
        say: 'Claude and Codex review the same changes at once, each in a session of its own, and CodeRabbit adds its own pass. Reviewers read the code; they never edit it.',
        focus: ['review', 'claude', 'codex', 'rabbit'],
        flows: [
          { link: 'lc', dir: 1, kind: 'job', at: 0.2 }, { link: 'lx', dir: 1, kind: 'job', at: 0.4 }, { link: 'lr', dir: 1, kind: 'job', at: 0.6 },
          { link: 'lc', dir: -1, kind: 'evidence', at: 2.0, label: 'findings' }, { link: 'lx', dir: -1, kind: 'evidence', at: 2.6 },
        ],
        states: [
          { at: 1.0, actor: 'claude', set: { chip: 'Reading' } }, { at: 1.1, actor: 'codex', set: { chip: 'Reading' } }, { at: 1.2, actor: 'rabbit', set: { chip: 'Reading' } },
          { at: 3.1, actor: 'claude', set: { chip: '4 findings' } }, { at: 3.7, actor: 'codex', set: { chip: '3 findings' } },
          { at: 4.1, actor: 'rabbit', set: { chip: 'Rate limited', chipN: 'Limited' } },
        ],
        shot: { lab: 'reviews/detail-running', size: [2880, 1880], crop: '810,280,1300,660', alt: 'A Review in progress: Claude done with 4 findings, Codex running since 14:02, the verifier waiting for both, and the findings so far.' },
        cap: 'A Review mid-run: one reviewer done, one still reading.' },
      { id: 'verify', label: 'Double-check', icon: 'check', title: 'Every finding is double-checked',
        say: 'A double-check step has the agents reproduce each finding before it reaches you. Here 4 of 6 hold up, 2 of them blockers, and the Review says CodeRabbit hit its rate limit.',
        focus: ['review', 'claude', 'codex'],
        flows: [
          { link: 'lc', dir: 1, kind: 'probe', at: 0.2, label: 'reproduce it' }, { link: 'lx', dir: 1, kind: 'probe', at: 0.5 },
          { link: 'lc', dir: -1, kind: 'ok', at: 1.8 }, { link: 'lx', dir: -1, kind: 'ok', at: 2.1 },
        ],
        states: [{ at: 0.2, actor: 'claude', set: { chip: 'Checking' } }, { at: 0.4, actor: 'codex', set: { chip: 'Checking' } }, { at: 2.9, actor: 'review', set: { chip: '2 blockers' } }, { at: 2.9, actor: 'claude', set: { chip: '' } }, { at: 2.9, actor: 'codex', set: { chip: '' } }],
        shot: { lab: 'reviews/detail-findings', size: [2880, 4004], crop: '880,1690,1200,760', alt: 'A blocker, Settings modal remounts on every tab switch, found by Claude and Codex and verified: why it matters, the line with the suggested fix, and how it was reproduced with a new test.' },
        cap: 'A verified blocker: where it is, the suggested fix and how it was reproduced.' },
      { id: 'decide', label: 'Fixes', icon: 'chat', title: 'Verified fixes go back on their own',
        say: 'Then is set to Fix in this session, so the verified blockers go straight back to the session that wrote the code. You read what it sent afterwards.',
        focus: ['review', 'sess', 'you'],
        flows: [
          { link: 'ls', dir: -1, kind: 'fix', at: 0.3, dur: 1.4, label: '2 fixes' },
          { link: 'ly', dir: -1, kind: 'talk', at: 2.2, label: 'what it sent', side: -1 },
        ],
        states: [{ at: 1.7, actor: 'sess', set: { chip: 'Fixing' } }, { at: 3.3, actor: 'you', set: { chip: 'Notified' } }],
        shot: { lab: 'reviews/detail-fixed', size: [2880, 3006], crop: '800,270,1220,420', alt: 'The Review: 2 blockers found, 1 fixed; 3 pending, 1 of 2 fixed and checked by the session, 4 of 6 verified; 2 fixes sent to the session at 14:18.' },
        cap: 'Two fixes sent to the session at 14:18, each checked against its finding.',
        ask: {
          title: 'You pick the fixes',
          say: 'Then is set to Report only, so the findings wait for you, with a card in the session. Mark Implement fix on the two blockers, Ignore the nit, and send them with one press.',
          flows: [
            { link: 'ly', dir: -1, kind: 'alert', at: 0.3 },
            { link: 'ly', dir: 1, kind: 'ok', at: 2.0, label: 'Implement 2 fixes', side: 1 },
            { link: 'ls', dir: -1, kind: 'fix', at: 3.0, dur: 1.4 },
          ],
          states: [
            { at: 1.2, actor: 'you', set: { chip: '6 findings to decide', chipN: 'Decide', tone: 'need' } },
            { at: 2.6, actor: 'you', set: { chip: 'Sent', tone: '' } },
            { at: 4.3, actor: 'sess', set: { chip: 'Fixing' } },
          ],
          shot: { lab: 'reviews/session-card', size: [2880, 1880], crop: '1060,610,1390,580', alt: 'In the session, the Review card: 2 blockers found, both verified, Needs decision, Open review.' },
          cap: 'The Review’s card in the session, waiting for your decision.',
        } },
      { id: 'fix', label: 'Fix', icon: 'terminal', title: 'The session fixes them',
        say: 'The session that wrote the code fixes each finding and marks it with its commit, so you can see which change answers which finding.',
        focus: ['sess', 'review'],
        flows: [{ link: 'ls', dir: 1, kind: 'ok', at: 1.0, dur: 1.4, label: 'Fixed in a5c09e2' }],
        states: [{ at: 0, actor: 'sess', set: { chip: 'Fixing' } }, { at: 2.6, actor: 'sess', set: { chip: 'Committed' } }, { at: 2.8, actor: 'review', set: { chip: 'Fixed' } }],
        shot: { lab: 'reviews/detail-fixed', size: [2880, 3006], crop: '820,1680,1240,280', alt: 'Blockers: Settings modal remounts on every tab switch, pending; Unsaved draft is lost when the modal closes during save, fixed in a5c09e2.' },
        cap: 'Fixed findings are ticked off; the rest stay pending.' },
      { id: 'round', label: 'New round', icon: 'review', title: 'A new round checks the fix',
        say: 'Start a New round and the same reviewers read the updated code. Two findings are gone, one is new, and nothing is marked fixed until a reviewer agrees. With Review and converge, rounds repeat on their own.',
        focus: ['review', 'claude', 'codex', 'you'],
        flows: [
          { link: 'ly', dir: 1, kind: 'job', at: 0.2, label: 'New round' },
          { link: 'lc', dir: 1, kind: 'probe', at: 1.2 }, { link: 'lx', dir: 1, kind: 'probe', at: 1.4 },
          { link: 'lc', dir: -1, kind: 'ok', at: 2.4 }, { link: 'lx', dir: -1, kind: 'evidence', at: 2.6, label: '1 new' },
        ],
        states: [{ at: 1.0, actor: 'review', set: { chip: 'Round 2' } }, { at: 0, actor: 'sess', set: { chip: '' } }, { at: 3.8, actor: 'you', set: { chip: '2 gone · 1 new', chipN: '1 new' } }],
        shot: { lab: 'reviews/detail-round2', size: [2880, 3406], crop: '810,280,1190,540', alt: 'Round 2: 1 new finding, 2 not found in round 2; the reviewers and the agents that double-checked them.' },
        cap: 'Round 2: two findings not found again, one new.' },
    ],
  },
  recap: 'In one breath: a Review puts several reviewers on one change and double-checks what they find. <span>The verified fixes go back to the session on their own or wait for your pick, and a new round checks them before anything merges.</span>',

  /* Act 2 · watch it happen once */
  story: {
    kicker: 'One Review, start to finish',
    title: 'Fix settings modal remount, reviewed and fixed in 27&nbsp;minutes',
    note: 'The project and the people are made up. Every screen is the app’s own design. In this story Then is set to Report only, so you pick the fixes.',
    beats: [
      { time: '14:04', station: 'Ready', title: 'The session is done.',
        line: 'Claude has edited 9 files and the tests pass. Under its answer, the session says none of it has been reviewed yet.',
        desk: f('session-finished', 1440, 940, [525, 40, 710, 360], [532, 345, 410, 34], 'Review them'), phone: p('session-finished', [0, 80, 390, 440], [10, 438, 300, 58], 'Review them') },
      { time: '14:05', station: 'Reviewers', title: 'Two reviewers on one sheet.',
        line: 'You pick Claude and Codex, each with its own model and machine, and add a double-check step. They read; they never edit.',
        desk: f('start-sheet', 1440, 1820, [425, 490, 590, 340], [440, 640, 565, 180], 'Claude and Codex'), phone: p('start-sheet', [0, 100, 390, 520], [12, 393, 366, 152], 'Claude and Codex') },
      { time: '14:12', station: 'Findings', title: 'Six findings, four verified.',
        line: 'Both reviewers found the remount and reproduced it with a new test. CodeRabbit hit its rate limit, and the Review says so.',
        desk: f('detail-findings', 1440, 2002, [405, 800, 950, 440], [440, 846, 430, 42], 'Verified by both'), phone: p('detail-findings', [0, 90, 390, 330], [254, 200, 120, 80], 'Verified 4 of 6') },
      { time: '14:18', station: 'Fixes', title: 'You send two fixes.',
        line: 'You mark Implement fix on the two blockers and Ignore the nit. The session fixes each one and marks it with its commit.',
        desk: f('detail-fixed', 1440, 1503, [400, 55, 960, 265], [403, 262, 905, 42], 'Sent at 14:18'), phone: p('detail-fixed', [0, 160, 390, 400], [16, 296, 362, 56], 'Sent at 14:18') },
      { time: '14:31', station: 'Round 2', title: 'Round 2 checks the fix.',
        line: 'The same reviewers read the new commit. Two findings are not found again and one is new, so you know exactly what is left.',
        desk: f('detail-round2', 1440, 1703, [405, 135, 945, 240], [405, 140, 300, 30], '2 not found, 1 new'), phone: p('detail-round2', [0, 90, 390, 300], [10, 160, 300, 30], '2 not found, 1 new') },
    ],
  },

  /* Act 3 · make it yours */
  choose: {
    title: 'Three choices, and the Review you would get.',
    lead: 'what',
    questions: [
      { key: 'what', q: 'What should it review?', fact: 'Reviews', options: [
        { id: 'session', label: 'A session’s changes', value: 'This session', icon: 'sessions', name: 'Fix settings modal remount', state: '2 blockers', tone: 'warn', line: '9 files, +118 −21 on MacBook Pro' },
        { id: 'pr', label: 'A pull request', value: 'Pull request #2481', icon: 'branch', name: 'Retry reconnect with backoff', state: '1 blocker', tone: 'warn', line: 'Sam Okafor wants to merge 4 commits into main' },
        { id: 'repo', label: 'The whole repository', value: 'A Hunt', icon: 'search', name: 'Security sweep', state: '5 found so far', tone: 'warn', line: 'Slice review across the repository, one Review per run' },
      ] },
      { key: 'who', q: 'Who reviews?', fact: 'Reviewers', options: [
        { id: 'two', label: 'Claude and Codex', value: 'Claude, Codex', icon: 'agent', say: 'Two agents read it at once, each in its own session.' },
        { id: 'panel', label: 'A panel', value: 'Panel review', icon: 'team', say: 'A panel reviews it, with each member’s verdict kept.' },
        { id: 'engine', label: 'An agent and CodeRabbit', value: 'Claude, CodeRabbit', icon: 'search', say: 'An agent and a review engine each make their own pass.' },
      ] },
      { key: 'then', q: 'When findings arrive?', fact: 'Then', options: [
        { id: 'auto', label: 'Fix them in the session', value: 'Fix in this session', icon: 'terminal', mode: 'auto', say: 'Verified findings go back to the session that wrote the code, and you read what changed.' },
        { id: 'ask', label: 'Let me pick', value: 'Report only', icon: 'bell', mode: 'ask', say: 'The findings wait for you: Implement fix, Ignore or Decide later on each.' },
      ] },
    ],
    card: { kind: 'case', label: 'Your Review', cta: 'See it in the diagram' },
  },

  /* The practical parts */
  caps: {
    title: 'Everything a Review can do',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'Starting one', items: [
        { t: 'Review anything', d: 'A turn, a session, a branch, a commit, a pull request or the whole repository.', icon: 'review', lights: ['sess', 'review', 'gh'] },
        { t: 'Any reviewer', d: 'Agents, sessions you already have, and review engines such as CodeRabbit and DeepSec.', icon: 'subagents', lights: ['review', 'claude', 'codex', 'rabbit'] },
        { t: 'Steps', d: 'Add a step that double-checks the findings of the step before.', icon: 'check', lights: ['review', 'claude', 'codex'] },
        { t: 'Panel review', d: 'A panel of reviewers, with each member’s verdict and evidence kept.', icon: 'team', lights: ['review', 'claude', 'codex'] },
        { t: 'Hunts', d: 'Slice review across a whole repository, with reproductions and test gaps.', icon: 'search', lights: ['rabbit', 'review'] },
      ] },
      { title: 'Deciding', proof: { pic: { cap: 'review.detail', crop: '1026,774,1134,396', alt: 'A session reading the header hunk under review, and two line notes sent back into the loop.' } }, items: [
        { t: 'Findings you can trust', d: 'Where it is, the suggested fix, how it was verified and who found it.', icon: 'review', lights: ['review', 'claude', 'codex'] },
        { t: 'Questions from reviewers', d: 'Answer a reviewer’s question and the review carries on.', icon: 'chat', lights: ['review', 'codex', 'you'] },
        { t: 'Your decision', d: 'Implement fix, Ignore or Decide later, on each finding.', icon: 'check', lights: ['you', 'review'] },
        { t: 'Notes on the lines', d: 'Mark lines in a diff, even on your phone, and send the notes to the session.', icon: 'file', lights: ['you', 'sess'] },
        { t: 'New round', d: 'The same reviewers check the updated code against what they found.', icon: 'branch', lights: ['review', 'claude', 'codex'] },
      ] },
      { title: 'Pull requests', proof: { pic: { lab: 'reviews/pr-publish', size: [2880, 1880], crop: '840,120,1200,990', alt: 'Publish to #2481: Comment, Approve or Request changes, a summary, and 2 of 3 findings as comments. Nothing is posted until you press Publish.' } }, items: [
        { t: 'Review rules', d: 'Review new pull requests by base branch, author and draft state.', icon: 'workflow', lights: ['gh', 'review'] },
        { t: 'Publish when you say', d: 'Preview the verdict and the comments. Nothing is posted until you press Publish.', icon: 'lock', lights: ['you', 'gh'] },
        { t: 'Checks in context', d: 'Open an Actions run, its job and its log without leaving the pull request.', icon: 'pulse', lights: ['gh'] },
        { t: 'Watch a linked PR', d: 'New comments, reviews and CI results reach the session that owns it.', icon: 'bell', lights: ['gh', 'sess'] },
        { t: 'Run Actions locally', d: 'Run a reviewed GitHub Actions workflow on your own machine.', icon: 'terminal', lights: ['sess'] },
      ] },
    ],
  },
  works: {
    title: 'Reviewers you can mix',
    lede: 'Agents, engines and the forge your pull requests live on, in one Review.',
    center: 'review',
    items: [{ mark: 'github', label: 'GitHub' }, { mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'antigravity', label: 'Antigravity' }, { mark: 'opencode', label: 'OpenCode' }, { icon: 'search', label: 'CodeRabbit' }, { icon: 'lock', label: 'DeepSec' }],
  },
  related: ['issues', 'workflows', 'files'],
  cta: {
    title: 'Put a second pair of eyes on your next&nbsp;change.',
    text: 'Install Happier and start a Review on the last change your agent made. Add two reviewers, read what they verified, and send the fixes.',
    gather: ['review', 'claude', 'codex', 'sess', 'you', 'rabbit'],
  },
};
