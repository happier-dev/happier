// Workflows, as a living diagram (R10-ROLLOUT-1). Research: lanes/features-a-people-agents.md § Workflows and automations.
// Truth notes: a Workflow is the recipe and a Run one execution; triggers are Run now, a schedule, a plugin event or a Session
// lifecycle event (CI can start a committed Workflow too); steps are agent or Action steps with conditions, loops and parallel
// work, each passing its result on; Pause for review holds a step's result for Use this result / Edit / Discuss / Regenerate and
// continue while independent work keeps going; each Run keeps the version it started with. Linking a Workflow to a resource,
// checks before Actions and shared approval profiles are planned 0.3 items (automations-everywhere) and appear only as capabilities.
// One Run end to end: "Prepare a release" on a MacBook Pro (the workflows lab round 1105 picks: P1 Run steps, R1 review sheet,
// A1 activity), plus the approved Sentence view (round 1116c) and two real captures. Lab frames logged in assets/lab/MANIFEST.md.
const LAB = 'assets/lab/workflows/';
const f = (name, crop, spot, label) => ({ src: LAB + name, w: 1440, h: 940, crop, spot, label, lab: true });
const p = (name, crop, spot, label) => ({ src: LAB + name, w: 390, h: 844, crop, spot, label, lab: true });

export default {
  kind: 'journey',
  title: 'The job you keep repeating, done the same way every&nbsp;time.',
  lede: 'Turn a job you repeat into a Workflow of agents, tools and your decisions. It starts on a trigger, runs on your machine and pauses where you asked to review the result.',
  docs: 'https://docs.happier.dev/extras/automations',

  /* Act 1 · understand it */
  model: {
    title: 'How a Workflow runs',
    note: 'One Run, five steps, about thirty seconds. Pick a step, or choose what happens to a step’s result.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 540 },
    modes: [{ id: 'auto', label: 'Keep going' }, { id: 'ask', label: 'Pause for review' }],
    modeLabel: 'When a step has a result',
    actors: {
      clock: { fig: 'icon:clock', size: 42, sizeN: 26, at: [100, 95], atN: [60, 52], label: 'Every Friday', sub: 'a schedule', subN: 'schedule' },
      gh: { fig: 'mark:github', size: 46, sizeN: 28, at: [100, 300], atN: [180, 52], label: 'A PR merges', sub: 'an event', subN: 'event' },
      sess: { fig: 'icon:sessions', size: 42, sizeN: 26, at: [100, 500], atN: [300, 52], label: 'A session finishes', labelN: 'A session', sub: 'a lifecycle event', subN: 'finishes' },
      wf: { fig: 'icon:workflow', size: 78, sizeN: 44, at: [340, 300], atN: [180, 178], label: 'Prepare a release', sub: 'Workflow · MacBook Pro', subN: 'Workflow' },
      check: { fig: 'icon:check', size: 50, sizeN: 30, at: [580, 110], atN: [64, 300], label: 'Check the build', sub: 'Claude' },
      fix: { fig: 'icon:terminal', size: 50, sizeN: 30, at: [840, 110], atN: [296, 300], label: 'Fix the failures', sub: 'if it failed · Claude', subN: 'if it failed' },
      logs: { fig: 'icon:file', size: 50, sizeN: 30, at: [840, 320], atN: [296, 420], label: 'Update the changelog', labelN: 'Changelogs', sub: 'three at once', subN: 'three at once' },
      notes: { fig: 'icon:markdown', size: 50, sizeN: 30, at: [470, 495], atN: [64, 420], label: 'Write the release notes', labelN: 'Release notes', sub: 'Claude' },
      you: { fig: 'person:you@happier', size: 60, sizeN: 38, at: [905, 470], atN: [180, 505], label: 'You', sub: 'any device' },
    },
    links: {
      lcl: { a: 'clock', b: 'wf', bend: 0.06, bendN: 0.06 },
      lgh: { a: 'gh', b: 'wf', bend: 0 },
      lse: { a: 'sess', b: 'wf', bend: -0.06, bendN: -0.06 },
      lwc: { a: 'wf', b: 'check', bend: -0.08, bendN: 0.08 },
      lcf: { a: 'check', b: 'fix', bend: 0, bendN: -0.08 },
      lfl: { a: 'fix', b: 'logs', bend: 0 },
      lln: { a: 'logs', b: 'notes', bend: -0.06, bendN: 0 },
      lny: { a: 'notes', b: 'you', bend: 0.08, bendN: 0.1 },
    },
    steps: [
      { id: 'start', label: 'Trigger', icon: 'bell', title: 'Something starts it',
        say: 'Run it now, on a schedule, when an event arrives or when a session finishes. Here a merged pull request starts Prepare a release on your MacBook Pro.',
        focus: ['clock', 'gh', 'sess', 'wf'],
        flows: [
          { link: 'lcl', dir: 1, kind: 'probe', at: 0.2 }, { link: 'lse', dir: 1, kind: 'probe', at: 0.5 },
          { link: 'lgh', dir: 1, kind: 'job', at: 1.2, dur: 1.3, label: 'PR merged' },
        ],
        states: [{ at: 2.6, actor: 'wf', set: { chip: 'Run started', chipN: 'Started' } }],
        shot: { lab: 'workflows/sent-step1', size: [2880, 1880], crop: '1040,190,1490,930', alt: 'A Workflow in the Sentence view: when a pull request opens in northstar/happier if base is main, on MacBook Pro in ~/code/happier, find the cause, then check the fix, then tell me.' },
        cap: 'A Workflow read as one sentence: when, where, and each step.' },
      { id: 'steps', label: 'Agent steps', icon: 'agent', title: 'Agents take their steps',
        say: 'Check the build runs the release checks with Claude and returns what it found: whether they passed, each failure by name, and the version. Every step hands its result to the next.',
        focus: ['wf', 'check'],
        flows: [
          { link: 'lwc', dir: 1, kind: 'job', at: 0.2, label: 'step 1' },
          { link: 'lwc', dir: -1, kind: 'evidence', at: 2.0, dur: 1.3, label: 'passed: No' },
        ],
        states: [{ at: 0.9, actor: 'check', set: { chip: 'Working' } }, { at: 2.0, actor: 'check', set: { chip: '33s' } }],
        shot: { cap: 'workflow-run.hero', crop: '700,580,1480,1020', alt: 'A Run step by step: Prepare changes with Claude and Review changes with Codex completed, Deploy preview running.' },
        cap: 'Each step names its agent and its instructions.' },
      { id: 'branch', label: 'If and parallel', icon: 'branch', title: 'It handles what it finds',
        say: 'The build did not pass, so the If step sends the failures to Fix the failures. Claude fixes each one and runs the check again, then three changelogs update side by side.',
        focus: ['check', 'fix', 'logs'],
        flows: [
          { link: 'lcf', dir: 1, kind: 'evidence', at: 0.2, label: 'the failures' },
          { link: 'lfl', dir: 1, kind: 'job', at: 2.4, n: 6, label: 'desktop, mobile, server', side: -1 },
        ],
        states: [{ at: 1.2, actor: 'fix', set: { chip: 'Working' } }, { at: 2.3, actor: 'fix', set: { chip: '5m 12s' } }, { at: 3.6, actor: 'logs', set: { chip: '3 in parallel', chipN: '3 at once' } }],
        shot: { lab: 'workflows/act-A1', size: [2880, 1880], crop: '930,300,1530,660', alt: 'The Run’s Activity: Check the build, If Passed is No, Fix the failures in 5 m 12 s, Update the changelog for server, mobile and desktop, then Write the release notes.' },
        cap: 'The Run’s Activity: the If, the fix and three changelogs at once.' },
      { id: 'result', label: 'Result', icon: 'check', title: 'It finishes on its own',
        say: 'Write the release notes drafts the notes from the merged pull requests and the Run completes. You get the finished Run and can open any step’s conversation later.',
        focus: ['logs', 'notes', 'you'],
        flows: [
          { link: 'lln', dir: 1, kind: 'job', at: 0.2 },
          { link: 'lny', dir: 1, kind: 'talk', at: 2.0, label: 'Run finished' },
        ],
        states: [{ at: 1.4, actor: 'notes', set: { chip: 'Done' } }, { at: 3.0, actor: 'you', set: { chip: 'Notified' } }],
        shot: { phone: 'workflow-run.hero-phone', alt: 'A Run on a phone: changes prepared and reviewed, the preview deploying.' },
        cap: 'Every Run, step by step, on your phone.',
        ask: {
          title: 'It waits for your yes',
          say: 'You turned on Pause for review for this step, so the draft waits for you. Use this result, Edit it, or Regenerate and continue. Later steps get exactly what you see.',
          flows: [
            { link: 'lln', dir: 1, kind: 'job', at: 0.2 },
            { link: 'lny', dir: 1, kind: 'alert', at: 1.4, label: 'review the notes', side: -1, shift: -0.18 },
            { link: 'lny', dir: -1, kind: 'ok', at: 3.0, label: 'Use this result', side: 1, shift: 0.22 },
          ],
          states: [
            { at: 1.2, actor: 'notes', set: { chip: 'Waiting for your review', chipN: 'Waiting', tone: 'need' } },
            { at: 2.0, actor: 'you', set: { chip: 'Review it', tone: 'need' } },
            { at: 3.6, actor: 'you', set: { chip: 'Used', tone: '' } },
            { at: 3.8, actor: 'notes', set: { chip: 'Done', tone: '' } },
          ],
          shot: { lab: 'workflows/rsheet-R1', size: [2880, 1880], crop: '1870,170,990,800', alt: 'Write the release notes, waiting for your review: the headline, what changed and what breaks, with Use this result, Edit, Discuss and Regenerate and continue.' },
          cap: 'The held result. Later steps get exactly what you see.',
        } },
      { id: 'follow', label: 'Follow', icon: 'pulse', title: 'Follow every Run',
        say: 'Map, Steps and Activity show what ran, where and for how long, with Pause, Resume and Stop. Each Run keeps the version it started with, so you can improve the recipe while it works.',
        focus: ['wf', 'check', 'fix', 'logs', 'notes', 'you'],
        flows: [
          { link: 'lwc', dir: 1, kind: 'probe', at: 0.2 }, { link: 'lcf', dir: 1, kind: 'probe', at: 0.6 },
          { link: 'lfl', dir: 1, kind: 'probe', at: 1.0 }, { link: 'lln', dir: 1, kind: 'probe', at: 1.4 },
          { link: 'lny', dir: 1, kind: 'talk', at: 1.9, label: 'the whole Run' },
        ],
        states: [{ at: 3.0, actor: 'wf', set: { chip: 'Finished' } }],
        shot: { lab: 'workflows/page-P1-read', size: [2880, 1880], crop: '930,290,1530,800', alt: 'The Run’s steps: Check the build in 33 s, then If Passed is No, Fix the failures in 5 m 12 s, each with its conversation.' },
        cap: 'Every step with its time and its conversation.' },
    ],
  },
  recap: 'In one breath: a Workflow is a recipe of agent and Action steps that starts when you press Run, on a schedule or on an event. <span>Each step hands its result to the next, it handles what it finds, and it waits for you wherever you asked to review.</span>',

  /* Act 2 · watch it happen once */
  story: {
    kicker: 'One Run, start to finish',
    title: 'Prepare a release, from merge to notes in 7&nbsp;minutes',
    note: 'The project and the people are made up. Every screen is the app’s own design. In this story the release notes step pauses for your review.',
    beats: [
      { time: '7:14 PM', station: 'Check', title: 'A merged pull request starts it.',
        line: 'Prepare a release starts on your MacBook Pro. Claude runs the release checks and lists each failing one by name.',
        desk: f('page-P1-read', [455, 140, 790, 180], [500, 290, 320, 18], 'Passed, failures, version'), phone: p('page-P3-read', [0, 160, 390, 200], [44, 324, 312, 20], 'Passed, failures, version') },
      { time: '7:15 PM', station: 'Fix', title: 'It failed, so it fixes it.',
        line: 'The If step sees the build did not pass and sends the failures to Fix the failures. Claude fixes them and runs the check again.',
        desk: f('page-P1-read', [455, 325, 790, 220], [496, 332, 270, 24], 'If Passed is No'), phone: p('page-P3-read', [0, 355, 390, 270], [14, 366, 330, 26], 'If Passed is No') },
      { time: '7:20 PM', station: 'Parallel', title: 'Three changelogs at once.',
        line: 'Update the changelog runs for desktop, mobile and server side by side. One waits a moment for capacity, then runs.',
        desk: f('act-A1', [460, 150, 780, 330], [496, 222, 740, 128], 'Side by side'), phone: p('act-A4', [0, 160, 390, 380], [10, 256, 370, 142], 'Side by side') },
      { time: '7:21 PM', station: 'Review', title: 'The notes wait for your yes.',
        line: 'You asked to review the release notes, so the draft waits. Use this result and the Run finishes with exactly what you read.',
        desk: f('rsheet-R1', [930, 80, 505, 420], [944, 400, 480, 32], 'Use this result'), phone: p('rsheet-R4', [0, 130, 390, 440], [16, 466, 358, 36], 'Use this result') },
    ],
  },

  /* Act 3 · make it yours */
  choose: {
    title: 'Three choices, and the Workflow you would get.',
    lead: 'job',
    questions: [
      { key: 'job', q: 'What should it do?', fact: 'Job', options: [
        { id: 'release', label: 'Prepare a release', value: 'Prepare a release', icon: 'rocket', name: 'Prepare a release', state: '4 steps', tone: '', line: 'Check the build, fix what failed, update the changelogs, write the notes.' },
        { id: 'deps', label: 'Check dependencies', value: 'Dependency check', icon: 'cube', name: 'Nightly dependency check', state: '3 steps', tone: '', line: 'Update dependencies, run the tests, draft a summary.' },
        { id: 'prs', label: 'Review pull requests', value: 'Review pull requests', icon: 'review', name: 'Review pull requests', state: '2 steps', tone: '', line: 'Claude and Codex review each new pull request into main.' },
        { id: 'broke', label: 'Fix what broke', value: 'Fix what broke', icon: 'issue', name: 'Fix what broke', state: '3 steps', tone: '', line: 'Find the cause, check the fix, tell me.' },
      ] },
      { key: 'when', q: 'What starts it?', fact: 'Starts', options: [
        { id: 'event', label: 'An event', value: 'A merged pull request', icon: 'bell', say: 'It starts when something happens, like a merged pull request.' },
        { id: 'schedule', label: 'A schedule', value: 'Every Friday at 16:00', icon: 'clock', say: 'It starts on the schedule you set.' },
        { id: 'session', label: 'A finished session', value: 'When a session finishes', icon: 'sessions', say: 'It starts when a session finishes a turn.' },
        { id: 'button', label: 'Run now', value: 'When you press Run now', icon: 'pointer', say: 'It starts when you press Run now, from any device.' },
      ] },
      { key: 'result', q: 'When a step has a result?', fact: 'Result', options: [
        { id: 'auto', label: 'Keep going', value: 'Runs straight through', icon: 'workflow', mode: 'auto', say: 'The Run goes start to finish and you read it after.' },
        { id: 'ask', label: 'Pause for my review', value: 'Waits for your yes', icon: 'check', mode: 'ask', say: 'The step’s result waits for Use this result, Edit or Regenerate.' },
      ] },
    ],
    card: { kind: 'case', label: 'Your Workflow', cta: 'See it in the diagram' },
  },

  /* The practical parts */
  caps: {
    title: 'Everything a Workflow can do',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'The recipe', items: [
        { t: 'Steps that work together', d: 'Agent and Action steps, conditions, loops and parallel work, with results passed along.', icon: 'workflow', lights: ['wf', 'check', 'fix', 'logs', 'notes'] },
        { t: 'Read it as a sentence', d: 'Steps, Flow or Sentence: the same Workflow, shown the way you think.', icon: 'plan', lights: ['wf'] },
        { t: 'Built-ins to start from', d: 'Keep going until done, Plan with a panel, Review and converge, Open a pull request.', icon: 'apps', lights: ['wf'] },
        { t: 'Where it runs', d: 'Reuse an existing session or give the work its own workspace, on the machine you pick.', icon: 'machines', lights: ['wf', 'check'] },
      ] },
      { title: 'Starting it', items: [
        { t: 'Any trigger', d: 'Run now, on a schedule, on a plugin event or when a session finishes.', icon: 'clock', lights: ['clock', 'gh', 'sess', 'wf'] },
        { t: 'From a live event', d: 'Pick an event as it happens and turn it into a Workflow in one sentence.', icon: 'bell', lights: ['gh', 'wf'] },
        { t: 'From CI', d: 'Start a Workflow committed in the repository and follow the Run in Happier.', icon: 'terminal', lights: ['gh', 'wf'] },
        { t: 'Linked to what it watches', d: 'Attach a Workflow to a Machine, a database or an Environment.', icon: 'server', lights: ['wf'] },
        { t: 'Checks before Actions', d: 'Make a deploy or another Action wait for a check to pass.', icon: 'lock', lights: ['check'] },
      ] },
      { title: 'Running it', proof: { pic: { cap: 'workflow-run.hero', crop: '700,300,1480,640', alt: 'Ship the checkout update, a Run on a MacBook Pro: Running, with Map, Steps and Activity, and Prepare changes completed.' } }, items: [
        { t: 'Held for you', d: 'Review, edit or regenerate a result before the next step uses it, while other work keeps going.', icon: 'check', lights: ['notes', 'you'] },
        { t: 'Follow every Run', d: 'A map, the steps and the activity, with Pause, Resume and Stop.', icon: 'pulse', lights: ['wf', 'you'] },
        { t: 'Its own version', d: 'Each Run keeps the version it started with; your edits change the next one.', icon: 'branch', lights: ['wf'] },
        { t: 'Shared approvals', d: 'Decide which Actions need a yes, and share that profile with your Team.', icon: 'team', lights: ['you'] },
      ] },
    ],
  },
  works: {
    title: 'Starts from anything, runs any agent',
    lede: 'Your triggers on one side, the agents that do the steps on the other.',
    center: 'wf',
    items: [{ icon: 'pointer', label: 'Run now' }, { icon: 'clock', label: 'A schedule' }, { mark: 'github', label: 'GitHub events' }, { icon: 'sessions', label: 'A finished session' }, { icon: 'terminal', label: 'CI' }, { mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }],
  },
  related: ['software-factory', 'reviews', 'bots'],
  cta: {
    title: 'Teach it the job&nbsp;once.',
    text: 'Install Happier, start from a built-in Workflow and run it on your own machine. Add a trigger when it does the job the way you want.',
    gather: ['wf', 'check', 'fix', 'notes', 'you', 'gh'],
  },
};
