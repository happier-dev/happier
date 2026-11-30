// Usage, as a living diagram (R10-ROLLOUT-3). Research: lanes/features-b-machines-infra.md § 5.
// Vocabulary: Usage (insights), Plans (allowances and resets), Costs (recorded and estimated), Team credential usage; usage
// limits always with their scope. Truth notes: usage is recorded per Session with Agent, model, Machine and Project breakdowns;
// recorded and estimated cost stay apart and unpriced usage is shown; work is traced to Sessions, branches and PRs where evidence
// links them; outside-Happier sources need consent; shared-credential views depend on role. Not claimed: a Team dashboard over
// members' private credentials (idea only). Lab frames: usage lab round 2 (d2 Overview ★, Work ★, Sources ★), see MANIFEST.md.
// The narrow board shows chipN when set; a later chip without its own chipN would keep the old one, so clear it.

const D = {
  kind: 'catalogue',
  title: 'Know what is left before the long turn&nbsp;starts.',
  lede: 'See which accounts still have room, which work drove the tokens, and which costs you can stand behind. Check it from your phone before you hit send.',
  docs: 'https://docs.happier.dev',

  /* Act 1 · understand it (small: four steps) */
  model: {
    title: 'Where the numbers come from',
    note: 'Four steps. Pick one.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 480 },
    actors: {
      claude: { fig: 'mark:claude', size: 52, sizeN: 32, at: [110, 120], atN: [50, 60], label: 'Claude Code', labelN: 'Claude', sub: 'sessions' },
      codex: { fig: 'mark:codex', size: 52, sizeN: 32, at: [110, 310], atN: [50, 200], label: 'Codex', sub: 'sessions' },
      outside: { fig: 'icon:terminal', size: 46, sizeN: 28, at: [110, 495], atN: [50, 345], label: 'Outside Happier', labelN: 'Outside', sub: 'your terminal, VS Code', subN: 'terminal' },
      hub: { fig: 'icon:gauge', size: 78, sizeN: 46, at: [420, 310], atN: [185, 200], label: 'Usage', sub: 'recorded and estimated', subN: 'recorded' },
      plans: { fig: 'icon:key', size: 54, sizeN: 32, at: [760, 110], atN: [310, 60], label: 'Plans', sub: '7 accounts' },
      work: { fig: 'icon:branch', size: 54, sizeN: 32, at: [840, 310], atN: [310, 220], label: 'PR #2471', sub: 'Refactor glass' },
      team: { fig: 'icon:team', size: 54, sizeN: 32, at: [760, 505], atN: [250, 380], label: 'Acme team', sub: 'a shared key', from: 3 },
    },
    links: {
      lc: { a: 'claude', b: 'hub', bend: 0.05 }, lx: { a: 'codex', b: 'hub' }, lo: { a: 'outside', b: 'hub', bend: -0.05 },
      lp: { a: 'plans', b: 'hub', bend: -0.05 }, lw: { a: 'hub', b: 'work' }, lt: { a: 'team', b: 'hub', bend: 0.05 },
    },
    steps: [
      { id: 'recorded', label: 'Recorded', icon: 'pulse', title: 'Every turn is counted',
        say: 'Claude Code, Codex and the other Agents report tokens and cost for each session, by model, Machine and Project. Usage from outside Happier joins only when you agree.',
        focus: ['claude', 'codex', 'outside', 'hub'],
        flows: [
          { link: 'lc', dir: 1, kind: 'job', at: 0.2 }, { link: 'lx', dir: 1, kind: 'job', at: 0.6 },
          { link: 'lo', dir: 1, kind: 'copy', at: 1.4, label: 'with your consent', shift: -0.25 },
        ],
        states: [{ at: 2.6, actor: 'outside', set: { chip: 'Added' } }, { at: 2.9, actor: 'hub', set: { chip: '30 days' } }],
        shot: { lab: 'usage/d2views-OV', size: [2880, 3602], crop: '420,500,1000,600', alt: 'Daily usage for the last 30 days, tokens by Agent, with Friday Oct 2 open and per-agent token totals.' },
        cap: 'Tokens by Agent, day by day.' },
      { id: 'left', label: 'Left', icon: 'gauge', title: 'What is left, and when it resets',
        say: 'Plans gathers every account’s allowance, reset windows and pace in one place: 47% left across seven accounts, with the tightest one named.',
        focus: ['plans', 'hub'],
        flows: [{ link: 'lp', dir: 1, kind: 'evidence', at: 0.2, label: 'allowance' }],
        states: [{ at: 1.4, actor: 'plans', set: { chip: '47% left' } }],
        shot: { lab: 'usage/d2views-OV', size: [2880, 3602], crop: '1520,500,1060,600', alt: 'Capacity left this week: 47% across 7 accounts, the tightest Claude Max at 36%, and which account is used first.' },
        cap: 'Capacity across every plan, and which one goes first.' },
      { id: 'work', label: 'Work', icon: 'branch', title: 'What it bought',
        say: 'Work traces usage to sessions, branches and PRs. #2471 took 14 sessions and $38 to merge; anything without a price or a link stays in view.',
        focus: ['hub', 'work'],
        flows: [{ link: 'lw', dir: 1, kind: 'evidence', at: 0.2, label: '14 sessions' }],
        states: [{ at: 0, actor: 'plans', set: { chip: '' } }, { at: 1.5, actor: 'work', set: { chip: '$38 · merged', chipN: '$38' } }],
        shot: { lab: 'usage/d2work-A', size: [2880, 4514], crop: '420,2270,1060,740', alt: 'Cost per PR this month: #2471 Refactor glass material pipeline, 14 sessions, merged in 6 days, $38; #2493 $32; #2502 $12.' },
        cap: 'What each pull request cost, session by session.' },
      { id: 'shared', label: 'Shared', icon: 'team', title: 'Shared keys, with the receipts',
        say: 'For a Team credential, the people who manage it see requests, tokens and cost by member; each member sees their own use. Export the view as CSV.',
        focus: ['team', 'hub'],
        flows: [{ link: 'lt', dir: 1, kind: 'evidence', at: 0.2, label: 'by member' }],
        states: [{ at: 0, actor: 'work', set: { chip: '' } }, { at: 1.5, actor: 'team', set: { chip: '842 requests', chipN: '842 req' } }],
        shot: { cap: 'team.credential-usage', crop: '840,430,1200,1060', alt: 'A shared credential for Northstar Studio: 842 requests, 2,980,000 tokens, $14.90 reported, and usage over the week.' },
        cap: 'One shared credential: requests, tokens and reported cost.' },
    ],
  },
  recap: 'In one breath: every session reports what it used, and Usage keeps three answers apart. <span>What you have left, what the work bought, and what you can stand behind, with shared keys shown to the people who manage them.</span>',

  /* Act 3 · make it yours (a real choice: which question) */
  choose: {
    title: 'Ask the question you have today.',
    lead: 'view',
    questions: [
      { key: 'view', q: 'What do you want to know?', fact: 'View', options: [
        { id: 'plans', label: 'What is left', value: 'Plans', icon: 'gauge', name: 'Plans', state: '47% left', line: 'across 7 accounts; the tightest resets Thursday 09:00' },
        { id: 'work', label: 'What it bought', value: 'Work', icon: 'branch', name: 'Work', state: '$65 per merged PR', line: '63 PRs in 90 days, with unlinked work kept in view' },
        { id: 'costs', label: 'What it cost', value: 'Costs', icon: 'check', name: 'Costs', state: 'Recorded and estimated', line: 'side by side, with unpriced usage shown as such' },
        { id: 'sources', label: 'What ran elsewhere', value: 'Sources', icon: 'terminal', name: 'Sources', state: '3 found', line: 'outside Happier, added only when you agree' },
        { id: 'team', label: 'Who used our key', value: 'Team credential usage', icon: 'team', name: 'Team credential usage', state: '842 requests', line: 'by member, for the people who manage the key' },
      ] },
      { key: 'by', q: 'Break it down by', fact: 'By', options: [
        { id: 'agent', label: 'Agent', value: 'Agent', icon: 'agent' },
        { id: 'model', label: 'Model', value: 'Model', icon: 'cube' },
        { id: 'machine', label: 'Machine', value: 'Machine', icon: 'machines' },
        { id: 'project', label: 'Project', value: 'Project', icon: 'folder' },
      ] },
      { key: 'where', q: 'Where should it show?', fact: 'Shown in', options: [
        { id: 'page', label: 'The Usage page', value: 'Usage', icon: 'gauge' },
        { id: 'composer', label: 'A gauge in the composer', value: 'A pinned gauge', icon: 'chat' },
        { id: 'session', label: 'Each session', value: 'Session → Usage', icon: 'sessions' },
      ] },
    ],
    card: { kind: 'case', label: 'Your view', cta: 'See it in the diagram' },
  },

  /* The practical parts carry the page */
  caps: {
    title: 'Everything in Usage',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'What ran', items: [
        { t: 'Daily trends', d: 'Built-in or custom views, by Agent, model, Machine or Project.', icon: 'pulse', lights: ['claude', 'codex', 'hub'] },
        { t: 'Per session', d: 'Open any session’s usage from the session itself.', icon: 'sessions', lights: ['hub'] },
        { t: 'Recorded and estimated', d: 'Both side by side, and unpriced usage shown as such.', icon: 'check', lights: ['hub'] },
        { t: 'Traced to the work', d: 'Sessions, Projects, branches and PRs, with unlinked work visible.', icon: 'branch', lights: ['hub', 'work'] },
      ] },
      { title: 'What is left', items: [
        { t: 'Plans and resets', d: 'Allowance, reset windows, pace and history for each account.', icon: 'gauge', lights: ['plans', 'hub'] },
        { t: 'Pool order', d: 'Which account goes first, and which comes next.', icon: 'key', lights: ['plans'] },
        { t: 'Gauges you pin', d: 'Keep the allowance you care about in the composer.', icon: 'chat', lights: ['plans'] },
      ] },
      { title: 'Elsewhere and advice', proof: { pic: { lab: 'usage/d2src-A', size: [2880, 2160], crop: '420,500,2160,500', alt: 'Found on your machines: Claude Code in your terminal, Codex in VS Code, and a scheduled claude -p, each with Add or Not now.' } }, items: [
        { t: 'Outside sources', d: 'Usage from other tools on a Machine, collected with your consent; stop or delete it any time.', icon: 'terminal', lights: ['outside', 'hub'] },
        { t: 'Coach', d: 'Suggestions backed by your own usage, with Apply and Undo.', icon: 'bot', lights: ['hub'] },
        { t: 'Your own layout', d: 'Arrange preset or personal widgets for how you work.', icon: 'apps', lights: ['hub'] },
      ] },
      { title: 'Teams', items: [
        { t: 'Shared credentials', d: 'Requests, tokens, cost and coverage for every shared key.', icon: 'key', lights: ['team', 'hub'] },
        { t: 'The right view for each role', d: 'Managers see the whole Team; members see what they used.', icon: 'team', lights: ['team'] },
        { t: 'Roll it up and export', d: 'Across a Team or a Home for the people who run it, as CSV.', icon: 'file', lights: ['team', 'hub'] },
        { t: 'Team usage limits', d: 'Per credential, Group or member, on recorded usage.', icon: 'lock', lights: ['team'] },
      ] },
    ],
  },
  works: {
    title: 'Counts usage from',
    lede: 'Every Agent you run through Happier, and the tools outside it you choose to add.',
    center: 'hub',
    items: [{ mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'antigravity', label: 'Antigravity' }, { mark: 'opencode', label: 'OpenCode' }, { icon: 'key', label: 'Your subscriptions' }, { icon: 'terminal', label: 'Outside Happier' }],
  },
  cta: {
    title: 'See where the tokens&nbsp;went.',
    text: 'Install Happier and open Usage. Your accounts, your sessions and what they cost are already there.',
    gather: ['claude', 'codex', 'hub', 'plans', 'work'],
  },
};
export default D;
