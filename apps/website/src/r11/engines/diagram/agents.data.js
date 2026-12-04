// Agents and subagents, as a living diagram (R10-ROLLOUT-1). Research: r9/page-data.js chapter "together" and
// r8/lanes/phone-captures.md. Truth notes: a subagent runs on its parent session's machine (delegation is placed on the Session's
// host; another host is refused), each on its own Agent, model and account; its result reports back to the session that started it
// (Settings: "Side conversations report back"; delegated tasks always report back). For another machine you start a session there
// and message it; the message arrives marked with who sent it. Starting subagents is a tool call the session makes, so the person's
// permission settings decide whether it asks first. One cast across the page: Auth implementation (a Claude Code session on a
// MacBook Pro) for Northstar's sign-in, a Codex and an Antigravity subagent, and Auth review, a Codex session on the Mac Studio.
// Every picture is a real capture (r4, accepted); there is no lab screen or slot on this page.
export default {
  kind: 'system',
  title: 'Claude Code asks. Codex and Antigravity&nbsp;answer.',
  lede: 'Use every coding agent you already pay for from one app. A session can hand work to subagents on other agents, ask a session on another machine for a review, or switch agents mid-conversation, and every answer comes back to your thread.',
  docs: 'https://docs.happier.dev',

  /* Act 1 · understand it */
  model: {
    title: 'How agents work together',
    note: 'One change, six steps, about thirty seconds. Pick a step, or choose when the lead should ask you.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 540 },
    modes: [{ id: 'auto', label: 'On its own' }, { id: 'ask', label: 'Ask me first' }],
    modeLabel: 'Before it brings in another agent',
    actors: {
      you: { fig: 'person:you@happier', size: 70, sizeN: 40, at: [150, 130], atN: [44, 56], label: 'You', sub: 'on your phone', subN: 'phone' },
      lead: { fig: 'mark:claude', size: 86, sizeN: 50, at: [410, 262], atN: [175, 178], label: 'Auth implementation', labelN: 'Auth implementation', sub: 'Claude Code · the lead', subN: 'Claude Code · lead' },
      mac: { fig: 'icon:machines', size: 50, sizeN: 30, at: [690, 300], atN: [300, 252], label: 'MacBook Pro', sub: 'the lead’s machine', subN: 'lead’s machine' },
      codex: { fig: 'mark:codex', size: 62, sizeN: 36, at: [810, 105], atN: [300, 62], label: 'Redirect review', sub: 'Codex subagent', from: 1 },
      antigravity: { fig: 'mark:antigravity', size: 62, sizeN: 36, at: [810, 490], atN: [300, 405], label: 'Accessibility review', labelN: 'Accessibility', sub: 'Antigravity subagent', from: 1 },
      review: { fig: 'mark:codex', size: 62, sizeN: 36, at: [115, 450], atN: [60, 340], label: 'Auth review', sub: 'a Codex session', subN: 'a session', from: 4 },
      studio: { fig: 'icon:machines', size: 50, sizeN: 30, at: [370, 540], atN: [160, 478], label: 'Mac Studio', sub: 'another machine', subN: 'its machine', from: 4 },
    },
    links: {
      lyou: { a: 'you', b: 'lead', bend: 0.04, bendN: 0 },
      lc: { a: 'lead', b: 'codex', bend: -0.05, bendN: 0 },
      lg: { a: 'lead', b: 'antigravity', bend: 0.05, bendN: 0 },
      lml: { a: 'mac', b: 'lead', bend: 0, bendN: 0 },
      lmc: { a: 'mac', b: 'codex', bend: 0, bendN: 0 },
      lmg: { a: 'mac', b: 'antigravity', bend: 0, bendN: 0 },
      lyc: { a: 'you', b: 'codex', bend: -0.05, bendN: 0.1 },
      lr: { a: 'lead', b: 'review', bend: 0, bendN: 0 },
      lrs: { a: 'review', b: 'studio', bend: 0, bendN: 0 },
    },
    steps: [
      { id: 'ask', label: 'Ask', icon: 'chat', title: 'You ask your session',
        say: 'Before Northstar ships, you ask Auth implementation, a Claude Code session on your MacBook Pro, to have Codex review the redirect and Antigravity check accessibility.',
        focus: ['you', 'lead', 'mac'],
        flows: [{ link: 'lyou', dir: 1, kind: 'job', at: 0.2, dur: 1.3, label: 'two reviews, please', side: -1, shift: 0.2 }, { link: 'lml', dir: 1, kind: 'probe', at: 1.9, label: 'runs here', shift: -0.4 }],
        states: [{ at: 1.6, actor: 'lead', set: { chip: 'Working' } }],
        shot: { phone: 'subagents.cross-agent-phone', mcrop: [0, 940, 1179, 700], alt: 'Auth implementation on a phone: two reviews are delegated, one for redirect regressions and one for accessibility. Either reviewer can take a note while they work.' },
        cap: 'Your ask, and the lead handing it out.' },
      { id: 'delegate', label: 'Subagents', icon: 'subagents', title: 'It brings in two other agents',
        say: 'The lead starts a Codex subagent and an Antigravity subagent. They run beside it on the same MacBook Pro, each with its own model and account.',
        focus: ['lead', 'codex', 'antigravity', 'mac'],
        flows: [
          { link: 'lc', dir: 1, kind: 'job', at: 0.2, dur: 1.3, label: 'redirect review' },
          { link: 'lg', dir: 1, kind: 'job', at: 0.6, dur: 1.3, label: 'accessibility' },
          { link: 'lmc', dir: -1, kind: 'probe', at: 2.2, label: 'same machine' }, { link: 'lmg', dir: -1, kind: 'probe', at: 2.4 },
        ],
        states: [{ at: 1.6, actor: 'codex', set: { chip: 'Running' } }, { at: 2.0, actor: 'antigravity', set: { chip: 'Running' } }],
        shot: { cap: 'subagents.cross-agent', crop: '1121,144,1755,630', alt: 'Codex · redirect review, running: tracing Northstar’s sign-in return path, one file read, refresh and reconnect already checked.', narrow: { phone: 'subagent-popover-phone', mcrop: [0, 470, 1179, 700], alt: 'The Codex delegate agent on a phone, running its redirect review.' } },
        cap: 'The Codex subagent at work, in its own thread under the lead.',
        ask: {
          title: 'It asks before it brings anyone in',
          say: 'Your session asks before it uses tools like this one, so the request to start two subagents waits on your phone. One press and both start.',
          flows: [
            { link: 'lyou', dir: -1, kind: 'alert', at: 0.2, dur: 1.2, label: 'start two subagents?', side: -1, shift: 0.1 },
            { link: 'lyou', dir: 1, kind: 'ok', at: 1.9, label: 'yes', shift: 0.3 },
            { link: 'lc', dir: 1, kind: 'job', at: 2.8, dur: 1.3, label: 'redirect review' },
            { link: 'lg', dir: 1, kind: 'job', at: 3.1, dur: 1.3, label: 'accessibility' },
          ],
          states: [
            { at: 1.2, actor: 'you', set: { chip: 'Allow?', tone: 'need' } },
            { at: 2.3, actor: 'you', set: { chip: 'Allowed', tone: '' } },
            { at: 4.1, actor: 'codex', set: { chip: 'Running' } }, { at: 4.4, actor: 'antigravity', set: { chip: 'Running' } },
          ],
          cap: 'Once you allow it, the Codex subagent starts in its own thread.',
        } },
      { id: 'steer', label: 'Steer', icon: 'pointer', title: 'Watch any of them, steer any of them',
        say: 'Each subagent works in the open under the lead. Pick one from the message picker and send it a note, and the others carry on.',
        focus: ['you', 'codex', 'antigravity', 'lead'],
        flows: [
          { link: 'lc', dir: -1, kind: 'talk', at: 0.2 }, { link: 'lg', dir: -1, kind: 'talk', at: 0.5 },
          { link: 'lyc', dir: 1, kind: 'talk', at: 1.5, dur: 1.4, label: 'check reconnect too' },
        ],
        states: [{ at: 0, actor: 'you', set: { chip: '', tone: '' } }, { at: 3.0, actor: 'codex', set: { chip: 'Note received', chipN: 'Note in' } }],
        shot: { phone: 'subagent-popover-phone', mcrop: [0, 1475, 1179, 700], alt: 'The Codex delegate agent on a phone, running, with the picker open: this session, the accessibility review, the Codex redirect review, a broadcast, or Jules.' },
        cap: 'Choose who gets your next message: the lead, a subagent or everyone.' },
      { id: 'back', label: 'Results', icon: 'check', title: 'Every answer lands in your thread',
        say: 'When a subagent finishes, its result goes back to the session that asked. Auth implementation reads both reviews and brings them together.',
        focus: ['lead', 'codex', 'antigravity'],
        flows: [
          { link: 'lc', dir: -1, kind: 'evidence', at: 0.2, dur: 1.3, label: 'findings' },
          { link: 'lg', dir: -1, kind: 'evidence', at: 0.7, dur: 1.3, label: 'findings' },
        ],
        states: [
          { at: 1.6, actor: 'codex', set: { chip: 'Done', tone: 'ok' } }, { at: 2.1, actor: 'antigravity', set: { chip: 'Done', tone: 'ok' } },
          { at: 2.6, actor: 'lead', set: { chip: 'Two results in', chipN: '2 results in' } },
        ],
        shot: { cap: 'delegated-work.hero', crop: '1163,490,1314,855', alt: 'Auth implementation bringing its helpers’ results together: the redirect checks and the independent review are clear, the changes ready for your next note.', narrow: { phone: 'control-room.phone', mcrop: [0, 1300, 1179, 700], alt: 'Auth implementation on a phone, with Auth review’s answer, review complete, in its own thread.' } },
        cap: 'Results from the helpers, gathered in the lead’s own thread.' },
      { id: 'machine', label: 'Machines', icon: 'machines', title: 'Another machine? Message a session there',
        say: 'Subagents run beside their lead. For the Mac Studio, start a session there: Auth review gets the request in its own thread and sends its answer back, marked with who sent it.',
        focus: ['lead', 'review', 'studio'],
        flows: [
          { link: 'lr', dir: 1, kind: 'talk', at: 0.2, dur: 1.4, label: 'check the return path', shift: 0.12 },
          { link: 'lrs', dir: 1, kind: 'probe', at: 1.8, label: 'runs here', side: -1 },
          { link: 'lr', dir: -1, kind: 'talk', at: 3.2, dur: 1.4, label: 'no blocking findings', side: -1, shift: 0.12 },
        ],
        states: [{ at: 1.5, actor: 'review', set: { chip: 'Reviewing' } }, { at: 4.5, actor: 'review', set: { chip: 'Sent back', tone: 'ok' } }],
        shot: { cap: 'session-handoff.hero', crop: '1163,792,1305,540', alt: 'Auth review receiving a request from Auth implementation, tracing the return path and sending the review back: no blocking findings.', narrow: { phone: 'session-handoff.hero-phone', mcrop: [0, 690, 1179, 700], alt: 'Auth review on a phone: the request from Auth implementation and the review it sent back.' } },
        cap: 'Auth review on the Mac Studio, with the request marked “From Auth implementation”.' },
      { id: 'you', label: 'You', icon: 'phone', title: 'One thread to follow',
        say: 'Both reviews and the Mac Studio check are in Auth implementation. You read them on your phone and send the next note, or switch the session to another agent and keep going.',
        focus: ['you', 'lead'],
        flows: [{ link: 'lyou', dir: -1, kind: 'talk', at: 0.3, dur: 1.4, label: 'ready for your note', side: -1, shift: 0.15 }],
        states: [{ at: 1.8, actor: 'you', set: { chip: 'Notified' } }, { at: 1.8, actor: 'lead', set: { chip: 'Ready', tone: 'ok' } }],
        shot: { phone: 'control-room.phone', mcrop: [0, 380, 1179, 700], alt: 'Auth implementation on a phone: Maya and Jules checking their parts, and Auth review’s answer, review complete, in the same thread.' },
        cap: 'The lead on your phone, with the answer from Auth review in the same thread.' },
    ],
  },
  recap: 'In one breath: one session leads, and subagents on other agents work beside it on the same machine. <span>Every answer comes back to the thread you started, and work for another machine goes to a session there, which answers in its own thread.</span>',

  /* Act 3 · make it yours: who helps, where it runs, and whether the lead asks first */
  choose: {
    title: 'Pick a helper, where it works, and when the lead should ask you.',
    lead: 'who',
    questions: [
      { key: 'who', q: 'Who should help?', fact: 'Helper', options: [
        { id: 'codex', label: 'Codex', value: 'Codex', icon: 'review', name: 'Codex', state: 'A second opinion.', line: 'It reads the change and reports what it finds.' },
        { id: 'antigravity', label: 'Antigravity', value: 'Antigravity', icon: 'search', name: 'Antigravity', state: 'An accessibility pass.', line: 'It checks focus, labels and the loading states.' },
        { id: 'claude', label: 'Claude Code', value: 'Claude Code', icon: 'subagents', name: 'Claude Code', state: 'A piece of the build.', line: 'It takes one part of the plan and reports back.' },
        { id: 'opencode', label: 'OpenCode', value: 'OpenCode', icon: 'terminal', name: 'OpenCode', state: 'A test run.', line: 'It runs the suite and explains what failed.' },
      ] },
      { key: 'where', q: 'Where should it work?', fact: 'Works', options: [
        { id: 'beside', label: 'Next to the lead', value: 'As a subagent', icon: 'machines', say: 'It runs as a subagent on the lead’s machine, on its own account, and its answer comes back to the lead’s thread.' },
        { id: 'other', label: 'On another machine', value: 'As a session there', icon: 'devices', say: 'Start a session on that machine and let the lead message it. The reply comes back marked with who sent it.' },
      ] },
      { key: 'start', q: 'Before the lead brings it in?', fact: 'Starts', options: [
        { id: 'auto', label: 'Go ahead', value: 'Right away', icon: 'bot', mode: 'auto', say: 'The lead brings it in on its own, and you can watch and steer.' },
        { id: 'ask', label: 'Ask me first', value: 'After your yes', icon: 'bell', mode: 'ask', say: 'The lead asks on your phone first and waits for your answer.' },
      ] },
    ],
    card: { kind: 'case', label: 'Your helper', cta: 'See it in the diagram' },
  },

  /* The practical parts */
  caps: {
    title: 'Everything agents can do together',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'Working together', proof: { pic: { cap: 'subagents.hero', crop: '844,401,1193,216', alt: 'Settings, Delegation: Side conversations report back. Reviews, plans and delegated tasks always report back.' } }, items: [
        { t: 'Subagents on any agent', d: 'Codex, Antigravity, Claude Code and more as helpers, each with its own model and account.', icon: 'subagents', lights: ['lead', 'codex', 'antigravity'] },
        { t: 'Results in your thread', d: 'Every subagent answer lands back in the session that asked.', icon: 'check', lights: ['lead', 'codex', 'antigravity'] },
        { t: 'Steer a helper', d: 'Send any running subagent a note without stopping the others.', icon: 'pointer', lights: ['you', 'codex'] },
        { t: 'Sessions that talk', d: 'One session asks another for a review and gets the reply back, marked with who sent it.', icon: 'chat', lights: ['lead', 'review'] },
        { t: 'Across your machines', d: 'Start a session on another machine and message it from the one you are in.', icon: 'machines', lights: ['review', 'studio', 'lead'] },
      ] },
      { title: 'Your session, your way', items: [
        { t: 'Switch agents mid-conversation', d: 'The new agent reads what came before; switching back resumes its own thread.', icon: 'agent', lights: ['lead'] },
        { t: 'Queue, steer, fork', d: 'Line up messages, correct a running turn, or roll back and take another path.', icon: 'branch', lights: ['you', 'lead'] },
        { t: 'Your existing sessions', d: 'Open Claude Code, Codex and OpenCode sessions already running on your machine.', icon: 'terminal', lights: ['lead', 'mac'] },
        { t: 'Your subscriptions', d: 'Every agent uses the plan and sign-in it already has.', icon: 'key', lights: ['lead', 'codex', 'antigravity'] },
        { t: 'Worktrees when you want them', d: 'Give a session its own checkout, or stay in the folder you are in.', icon: 'folder', lights: ['mac'] },
        { t: 'You decide what asks first', d: 'Your permission settings say which tools run on their own and which wait for you.', icon: 'lock', lights: ['you', 'lead'] },
      ] },
    ],
  },
  works: {
    title: 'Bring the agents you use',
    lede: 'Auth implementation is Claude Code here. Your sessions and their helpers can run on any of these, each on its own account.',
    center: 'lead',
    items: [{ mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'antigravity', label: 'Antigravity' }, { mark: 'opencode', label: 'OpenCode' }, { mark: 'cursor', label: 'Cursor' }, { mark: 'copilot', label: 'Copilot' }, { mark: 'qwen', label: 'Qwen Code' }],
  },
  cta: {
    title: 'Put your agents on the same&nbsp;team.',
    text: 'Install Happier on the machine where your agents already run, open a session and ask it to bring in a second agent for the review.',
    gather: ['you', 'lead', 'codex', 'antigravity', 'mac', 'review'],
  },
};
