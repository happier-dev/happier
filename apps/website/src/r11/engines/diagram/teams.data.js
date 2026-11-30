// Teams and sharing, as a living diagram (R10-ROLLOUT-2). Research: lanes/features-a-people-agents.md § Teams and sharing; sharing
// truth from r8/lanes/enterprise-audit.md § A. Truth notes: Owner, Admin, Member and Guest roles; a Session is shared with a
// person, the Team or a Group as Can view, Can steer or Admin; Can steer sends input while the agent's permission requests stay
// with the owner unless delegated; a Machine is shared as Can use (sessions and project work) or Can manage; a Team model
// credential is used through the broker with the source key kept by its custodian and usage recorded per credential; a Group
// share reaches people who join later. No promise that guests see only explicitly shared resources (audit A, Guest access).
// Organization policy and identity stay on enterprise.html. System page: the board is the heart, no story, a chooser for who
// can steer. Pictures are real captures (Northstar Studio demo data); the Group share has no capture yet, so it keeps a slot.
export default {
  kind: 'system',
  title: 'Work in the same session. Share the machine it runs&nbsp;on.',
  lede: 'Invite teammates to your Home and give each one the access the work needs: watch a session or steer it, use a machine or manage it, use a model key without ever holding it.',
  docs: 'https://docs.happier.dev/accounts/teams',

  /* Act 1 · understand it */
  model: {
    title: 'Who can do what, and with which work',
    note: 'One Team, five steps. Pick a step, or choose what Jules can do in the session.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 480 },
    modes: [{ id: 'auto', label: 'Can steer' }, { id: 'ask', label: 'Can view' }],
    modeLabel: 'In the session, Jules',
    actors: {
      maya: { fig: 'person:you@happier', size: 70, sizeN: 42, at: [130, 300], atN: [52, 250], label: 'Maya', sub: 'Owner' },
      session: { fig: 'mark:claude', size: 58, sizeN: 36, at: [470, 110], atN: [180, 92], label: 'Checkout polish', labelN: 'Checkout', sub: 'a live session', subN: 'session', from: 1 },
      machine: { fig: 'icon:machines', size: 58, sizeN: 36, at: [470, 268], atN: [180, 222], label: 'Studio Mac', sub: 'a shared machine', subN: 'machine', from: 2 },
      key: { fig: 'icon:key', size: 54, sizeN: 34, at: [470, 505], atN: [180, 398], label: 'Anthropic key', labelN: 'Model key', sub: 'Team credential', subN: 'Team key', from: 3 },
      jules: { fig: 'person:jules@northstar', size: 66, sizeN: 40, at: [840, 300], atN: [308, 250], label: 'Jules', sub: 'Member' },
      group: { fig: 'icon:team', size: 56, sizeN: 34, at: [840, 96], atN: [308, 92], label: 'Mobile', sub: 'Group · 4 people', subN: 'Group', from: 4 },
    },
    links: {
      lmj: { a: 'maya', b: 'jules', bend: 0.34, bendN: 0.5 },
      lms: { a: 'maya', b: 'session', bend: -0.04 },
      lmm: { a: 'maya', b: 'machine' },
      lmk: { a: 'maya', b: 'key', bend: 0.04 },
      ljs: { a: 'jules', b: 'session', bend: 0.04 },
      ljm: { a: 'jules', b: 'machine' },
      ljk: { a: 'jules', b: 'key', bend: -0.04 },
      lgs: { a: 'group', b: 'session' },
      lgj: { a: 'group', b: 'jules', bend: -0.06 },
    },
    steps: [
      { id: 'invite', label: 'Invite', icon: 'team', title: 'Invite people, give each a role',
        say: 'Maya owns Northstar Studio. She invites Jules by email as a Member; Alex is an Admin and Sam a Guest. Each role comes with a clear set of powers.',
        focus: ['maya', 'jules'],
        flows: [
          { link: 'lmj', dir: 1, kind: 'talk', at: 0.2, dur: 1.6, label: 'an invite' },
          { link: 'lmj', dir: -1, kind: 'ok', at: 2.3, dur: 1.4, label: 'joined' },
        ],
        states: [{ at: 2.0, actor: 'jules', set: { chipN: '', chip: 'Joined' } }],
        shot: { cap: 'team.hero', crop: '840,310,1200,900', alt: 'Northstar Studio’s members: Maya Park the owner, Alex Rivera an admin, Jules Chen a member and Sam Taylor a guest.' },
        cap: 'Owner, Admin, Member and Guest, each with its own powers.' },
      { id: 'session', label: 'Session', icon: 'chat', title: 'Jules steers Maya’s session',
        say: 'Maya gives Jules Can steer on the live session. He reads what happened and sends the next instruction; the agent’s permission requests still go to Maya unless she delegates them.',
        focus: ['maya', 'session', 'jules'],
        flows: [
          { link: 'lms', dir: 1, kind: 'copy', at: 0.2, dur: 1.2, label: 'Can steer', shift: -0.25 },
          { link: 'ljs', dir: 1, kind: 'talk', at: 1.4, dur: 1.4, label: 'next instruction' },
          { link: 'lms', dir: -1, kind: 'talk', at: 3.0, dur: 1.3, label: 'approvals', side: -1, shift: 0.25 },
        ],
        states: [
          { at: 1.2, actor: 'jules', set: { chipN: '', chip: 'Can steer' } },
          { at: 2.6, actor: 'session', set: { chipN: '', chip: 'Working' } },
          { at: 4.0, actor: 'maya', set: { chip: 'Approvals stay here', chipN: 'Approvals' } },
        ],
        shot: { phone: 'session-share.hero-phone', alt: 'Who has access to a session, on a phone: Maya Park the owner, Jules Chen who can steer, Alex Rivera an admin, and Northstar Studio, the Team, who can view.' },
        cap: 'Who has access: one person steers, the Team watches.',
        ask: {
          title: 'Jules reads along',
          say: 'With Can view, Jules follows the session as it works and reads everything in it, without sending instructions. Change it to Can steer at any time.',
          flows: [
            { link: 'lms', dir: 1, kind: 'copy', at: 0.2, dur: 1.2, label: 'Can view' },
            { link: 'ljs', dir: -1, kind: 'talk', at: 1.4, dur: 1.4, label: 'reads along' },
          ],
          states: [
            { at: 1.2, actor: 'jules', set: { chipN: '', chip: 'Can view' } },
            { at: 1.4, actor: 'session', set: { chipN: '', chip: 'Working' } },
          ],
        } },
      { id: 'machine', label: 'Machine', icon: 'machines', title: 'Lend a machine, keep the say over it',
        say: 'Maya shares the Studio Mac: Jules can use it to start sessions and project work, Alex can manage it. The share spells out what people can do there, including seeing its screen.',
        focus: ['maya', 'machine', 'jules'],
        flows: [
          { link: 'lmm', dir: 1, kind: 'copy', at: 0.2, dur: 1.2, label: 'Can use' },
          { link: 'ljm', dir: 1, kind: 'job', at: 1.6, dur: 1.3, label: 'a new session' },
        ],
        states: [
          { at: 0, actor: 'maya', set: { chipN: '', chip: '' } },
          { at: 1.2, actor: 'jules', set: { chip: 'Can use the Mac', chipN: 'Can use' } },
          { at: 2.8, actor: 'machine', set: { chip: 'In use by Jules', chipN: 'In use' } },
        ],
        shot: { phone: 'machine-share.hero-phone', alt: 'Machine access on a phone: what sharing allows, then Maya the owner, Jules can use, Alex can manage and Northstar Studio can use.' },
        cap: 'Can use or Can manage, said before you share.' },
      { id: 'key', label: 'Key', icon: 'key', title: 'Everyone uses the key, Maya holds it',
        say: 'The Team’s Anthropic key is shared through the Happier broker. Jules picks the model and works; the source key never leaves its custodian, and every request is recorded.',
        focus: ['key', 'jules', 'maya'],
        flows: [
          { link: 'ljk', dir: 1, kind: 'job', at: 0.2, dur: 1.3, label: 'model requests' },
          { link: 'ljk', dir: -1, kind: 'ok', at: 1.8, dur: 1.2 },
          { link: 'lmk', dir: -1, kind: 'evidence', at: 2.8, dur: 1.3, label: 'usage' },
        ],
        states: [
          { at: 1.2, actor: 'key', set: { chip: 'Source key stays put', chipN: 'Stays put', tone: 'ok' } },
          { at: 3.6, actor: 'maya', set: { chip: '842 requests', chipN: '842 req.' } },
        ],
        shot: { cap: 'team.credential-usage', crop: '840,310,1200,1170', alt: 'A shared credential’s usage: 842 requests, 2,980,000 tokens and $14.90 reported, recorded by Happier, with usage over seven days.' },
        cap: 'Requests, tokens and reported cost for the shared key.' },
      { id: 'group', label: 'Group', icon: 'workflow', title: 'Share with a Group, once',
        say: 'Share with the Mobile group in one step. Everyone in it gets the access you chose, and so does whoever joins the group later.',
        focus: ['group', 'session', 'jules', 'maya'],
        flows: [
          { link: 'lgs', dir: -1, kind: 'copy', at: 0.2, dur: 1.3, label: 'Mobile: Can view' },
          { link: 'lgj', dir: 1, kind: 'talk', at: 1.8, dur: 1.2, label: 'and whoever joins' },
        ],
        states: [
          { at: 0, actor: 'maya', set: { chipN: '', chip: '' } },
          { at: 1.4, actor: 'group', set: { chipN: '', chip: 'Shared' } },
        ],
        shot: { slot: 'Share with a Group', state: 'The Mobile group picked for a session or Workflow, with its access level', icon: 'team' },
        cap: 'Groups work for sessions, machines, Workflows and more.' },
    ],
  },
  recap: 'In one breath: a Team gives each person a role. <span>Share a session to watch or steer, a machine to use or manage, a model key to use without holding it, and share with a Group once for everyone in it.</span>',

  /* Act 3 · make it yours */
  choose: {
    title: 'Who you share with, what they can do, and what comes with it.',
    lead: 'who',
    questions: [
      { key: 'who', q: 'Who are you sharing with?', fact: 'With', options: [
        { id: 'jules', label: 'A teammate', value: 'Jules Chen', icon: 'team', name: 'Jules Chen', state: 'Member', tone: '', line: '· Northstar Studio' },
        { id: 'team', label: 'The whole Team', value: 'Northstar Studio', icon: 'homes', name: 'Northstar Studio', state: 'Team', tone: '', line: '· every current member, and people who join later' },
        { id: 'group', label: 'A Group', value: 'Mobile', icon: 'team', name: 'Mobile', state: 'Group', tone: '', line: '· 4 people, and whoever joins it' },
      ] },
      { key: 'can', q: 'In the session, they can…', fact: 'Can', options: [
        { id: 'auto', label: 'Steer', value: 'Can steer', icon: 'chat', mode: 'auto', say: 'They read along and send the next instruction. Approvals stay with you unless you delegate them.' },
        { id: 'ask', label: 'View', value: 'Can view', icon: 'search', mode: 'ask', say: 'They follow the session and read everything in it, without sending instructions.' },
        { id: 'admin', label: 'Admin', value: 'Admin', icon: 'lock', say: 'They can also change who else has access.' },
      ] },
      { key: 'with', q: 'What comes with it?', fact: 'Also', options: [
        { id: 'none', label: 'The session only', value: 'Nothing else', icon: 'sessions' },
        { id: 'mac', label: 'Its machine', value: 'Can use the Studio Mac', icon: 'machines' },
        { id: 'key', label: 'The model key', value: 'The Anthropic key, brokered', icon: 'key' },
      ] },
    ],
    card: { kind: 'case', label: 'Your share', cta: 'See it in the diagram' },
  },

  /* The practical parts */
  caps: {
    title: 'Everything in a Team',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'People', items: [
        { t: 'Roles', d: 'Owner, Admin, Member and Guest, each with a clear set of powers.', icon: 'team', lights: ['maya', 'jules'] },
        { t: 'Invite by link or email', d: 'New people land in the right Home and the right Team.', icon: 'chat', lights: ['maya', 'jules'] },
        { t: 'Groups', d: 'Share with a set of teammates in one step, including people who join later.', icon: 'team', lights: ['group', 'jules'] },
        { t: 'A first day that works', d: 'A new teammate goes from the invite to a machine, the repositories and a first task.', icon: 'rocket', lights: ['jules', 'machine'] },
      ] },
      { title: 'Sessions', items: [
        { t: 'Share a session', d: 'Can view, Can steer or Admin, for a person, the Team or a Group.', icon: 'chat', lights: ['maya', 'session', 'jules'] },
        { t: 'Approvals stay yours', d: 'Can steer adds a voice to the session. Permission decisions move only if you delegate them.', icon: 'lock', lights: ['maya', 'session'] },
        { t: 'Team defaults', d: 'How new Team sessions are shared, and whether new members can read earlier ones.', icon: 'plan', lights: ['session', 'group'] },
        { t: 'Shared with this Team', d: 'One place to find every session, machine and resource the Team can use.', icon: 'folder', lights: ['session', 'machine', 'key'] },
      ] },
      { title: 'Machines and keys', items: [
        { t: 'Can use or Can manage', d: 'Use starts sessions and project work there. Manage adds running the machine itself.', icon: 'machines', lights: ['machine', 'jules'] },
        { t: 'Machine Pools and presets', d: 'Ready-made machines and standard setups the Team launches into.', icon: 'server', lights: ['machine'] },
        { t: 'Brokered model keys', d: 'Members use the key; the source key stays with its custodian.', icon: 'key', lights: ['key', 'jules'] },
        { t: 'Usage you can read', d: 'Requests, tokens and reported cost per credential. Members see their own.', icon: 'gauge', lights: ['key', 'maya'] },
      ] },
      { title: 'Your setup', items: [
        { t: 'Share your setup', d: 'Workflows, Roles, Launch Profiles, Saved Secrets and Project Sources, each with its own access.', icon: 'workflow', lights: ['group'] },
        { t: 'Project launch defaults', d: 'Team defaults for a project, with where they came from shown in New Session.', icon: 'branch', lights: ['session'] },
        { t: 'Company-wide rules', d: 'Single sign-on, directory sync and organization policy live on <a href="enterprise.html">Enterprise</a>.', icon: 'homes', lights: ['maya'] },
      ] },
    ],
  },
  works: {
    title: 'One Team, every kind of work',
    lede: 'The same people and Groups, shared across everything they use.',
    center: 'group',
    items: [{ icon: 'sessions', label: 'Sessions' }, { icon: 'machines', label: 'Machines and Pools' }, { icon: 'key', label: 'Shared credentials' }, { icon: 'workflow', label: 'Workflows' }, { icon: 'plan', label: 'Roles and Launch Profiles' }, { icon: 'lock', label: 'Saved Secrets' }, { icon: 'folder', label: 'Project Sources' }],
  },
  cta: {
    title: 'Bring one teammate into your next&nbsp;session.',
    text: 'Install Happier, create a Team on your Home and share a session with Can steer. They can pick it up from their phone, desktop or browser.',
    gather: ['maya', 'session', 'machine', 'key', 'jules', 'group'],
  },
};
