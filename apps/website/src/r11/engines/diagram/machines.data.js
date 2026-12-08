// Machines and sandboxes, as a living diagram (R10-ROLLOUT-3). Research: lanes/features-b-machines-infra.md § 1.
// Truth notes: a Session runs on a connected Machine, in a sandbox on it (Docker container or Docker Sandboxes, a Lima or Lume
// VM), or on a cloud VM or cloud sandbox created from a preset; first send shows setup; Project files are copied once (default),
// cloned or synced, and copied changes come back for review. Isolation is chosen per kind of work (sessions you start, sessions
// started by messages, workflows and automations), so unattended work starts in its own sandbox on its own. The agent does not
// decide to create a sandbox by itself: that is a setting. Lab frames: machine-sandboxes-1115 (★ variants), see MANIFEST.md.
// The narrow board shows chipN when set; a later chip without its own chipN would keep the old one, so clear it.

const D = {
  kind: 'system',
  title: 'Run it on the computer you have, or a fresh one when the work wants&nbsp;it.',
  lede: 'Send work to the workstation under your desk, a fresh Docker container, a Lima VM or a Hetzner server, all from the same composer. No cloud account is needed to start; add one when a job wants its own room.',
  docs: 'https://docs.happier.dev',

  /* Act 1 · understand it */
  model: {
    title: 'Where a session runs',
    note: 'Six steps, about thirty seconds. Pick a step, or choose how your files travel.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 520 },
    modes: [{ id: 'auto', label: 'Copy once' }, { id: 'sync', label: 'Two-way sync' }],
    modeLabel: 'Your files',
    actors: {
      you: { fig: 'person:you@happier', size: 64, sizeN: 38, at: [95, 150], atN: [48, 52], label: 'You', sub: 'phone or laptop', subN: 'phone' },
      hub: { fig: 'icon:sessions', size: 72, sizeN: 42, at: [330, 300], atN: [140, 178], label: 'New Session', sub: 'one composer' },
      devbox: { fig: 'icon:machines', size: 64, sizeN: 38, at: [610, 300], atN: [170, 318], label: 'devbox', sub: 'your workstation', subN: 'workstation' },
      hz: { fig: 'icon:cloud', size: 54, sizeN: 32, at: [610, 82], atN: [296, 58], label: 'Hetzner CX32', sub: 'from a saved preset', subN: 'preset' },
      sbx: { fig: 'icon:cube', size: 54, sizeN: 32, at: [880, 178], atN: [300, 208], label: 'Node 22 sandbox', labelN: 'Node 22', sub: 'Docker, on devbox', subN: 'Docker' },
      vm: { fig: 'icon:server', size: 54, sizeN: 32, at: [880, 438], atN: [304, 362], label: 'Ubuntu VM', sub: 'Lima, on devbox', subN: 'Lima' },
      files: { fig: 'icon:folder', size: 44, sizeN: 28, at: [610, 515], atN: [170, 458], label: '~/code/happier', sub: 'uncommitted changes', subN: 'your checkout' },
      wf: { fig: 'icon:workflow', size: 50, sizeN: 30, at: [95, 455], atN: [48, 418], label: 'Fix what broke', labelN: 'Workflow', sub: 'Workflow · 09:00', subN: '09:00', from: 5 },
    },
    links: {
      lyou: { a: 'you', b: 'hub', bend: 0.05 },
      lwf: { a: 'wf', b: 'hub', bend: -0.05 },
      ldev: { a: 'hub', b: 'devbox' },
      lhz: { a: 'hub', b: 'hz', bend: -0.08, bendN: -0.06 },
      lsbx: { a: 'devbox', b: 'sbx', bend: 0.06 },
      lvm: { a: 'devbox', b: 'vm', bend: -0.06 },
      lfiles: { a: 'devbox', b: 'files' },
    },
    steps: [
      { id: 'places', label: 'Machines', icon: 'machines', title: 'Every place a session can run',
        say: 'Your computers join your Home as Machines. A fresh container or VM on them, and a cloud server from a saved preset, sit in the same list.',
        focus: ['hub', 'devbox', 'hz', 'sbx', 'vm'],
        flows: [
          { link: 'ldev', dir: 1, kind: 'probe', at: 0.2 }, { link: 'ldev', dir: -1, kind: 'ok', at: 1.0 },
          { link: 'lsbx', dir: 1, kind: 'probe', at: 1.3 }, { link: 'lvm', dir: 1, kind: 'probe', at: 1.5 },
          { link: 'lhz', dir: 1, kind: 'probe', at: 0.6 },
        ],
        states: [
          { at: 1.6, actor: 'devbox', set: { chip: 'Online', tone: 'ok' } },
          { at: 2.4, actor: 'sbx', set: { chip: 'New each time', chipN: 'Fresh' } },
          { at: 2.7, actor: 'vm', set: { chip: 'Kept' } },
          { at: 2.1, actor: 'hz', set: { chip: 'Preset' } },
        ],
        shot: { cap: 'machines-settings.hero', crop: '630,340,1000,770', alt: 'Machines: a Mac Studio with no work and a MacBook Pro with three sessions working, with CPU, memory and disk.' },
        cap: 'Your Machines, each with the work on it.' },
      { id: 'pick', label: 'Pick', icon: 'chat', title: 'Choose the place when you start',
        say: 'From your phone, start a New Session and open the Machine field. One line under the composer says where it will run: directly on devbox, or in a fresh sandbox there.',
        focus: ['you', 'hub', 'devbox'],
        flows: [
          { link: 'lyou', dir: 1, kind: 'job', at: 0.2, dur: 1.3, label: 'a task' },
          { link: 'ldev', dir: 1, kind: 'probe', at: 1.8, dur: 1.2, label: 'runs here' },
        ],
        states: [
          { at: 1.5, actor: 'hub', set: { chip: 'devbox' } },
          { at: 0, actor: 'sbx', set: { chip: '' } }, { at: 0, actor: 'vm', set: { chip: '' } }, { at: 0, actor: 'hz', set: { chip: '' } },
        ],
        shot: { lab: 'machines/picker-open', size: [2880, 2080], crop: '1190,770,860,660', alt: 'The Machine picker: ci-pool, devbox where new sessions run in a fresh Node 22 sandbox, maya-mbp and vps-1 running directly.' },
        cap: 'Machines and what each one does with a new session.' },
      { id: 'sandbox', label: 'Sandbox', icon: 'cube', title: 'A clean container for a messy checkout',
        say: 'Pick the Node 22 sandbox. Your folder is copied in once, uncommitted changes too, and the first send shows each setup step while your message waits.',
        focus: ['hub', 'devbox', 'sbx', 'files'],
        flows: [
          { link: 'ldev', dir: 1, kind: 'job', at: 0.2 },
          { link: 'lfiles', dir: -1, kind: 'copy', at: 1.0, label: 'copy once' },
          { link: 'lsbx', dir: 1, kind: 'copy', at: 1.9 },
          { link: 'lsbx', dir: 1, kind: 'job', at: 3.0 },
        ],
        states: [
          { at: 0, actor: 'hub', set: { chip: '' } },
          { at: 1.1, actor: 'sbx', set: { chip: 'Setting up' } },
          { at: 3.8, actor: 'sbx', set: { chip: 'Working' } },
        ],
        shot: { lab: 'machines/filesteps-copy', size: [2880, 1720], crop: '780,560,1420,840', alt: 'First send: getting a Node 22 sandbox ready on devbox. Creating sandbox, installing Happier, copying project files with uncommitted changes, running setup.' },
        cap: 'The first send: sandbox, Happier, your files, setup, ready.',
        sync: {
          say: 'Pick the Node 22 sandbox with Two-way sync. Your folder and the sandbox change together while the agent works.',
          flows: [
            { link: 'ldev', dir: 1, kind: 'job', at: 0.2 },
            { link: 'lfiles', dir: -1, kind: 'copy', at: 1.0, label: 'kept in step' },
            { link: 'lsbx', dir: 1, kind: 'copy', at: 1.9 },
            { link: 'lsbx', dir: 1, kind: 'job', at: 3.0 },
          ],
          shot: { lab: 'machines/filesplace-open', size: [2880, 1520], crop: '800,820,820,640', alt: 'Project files for this session: Copy once (default), Git clone, Keep in sync one way, Two-way sync (advanced).' },
          cap: 'Project files: copy once, clone, or keep in sync.',
        } },
      { id: 'back', label: 'Back', icon: 'review', title: 'Bring changes back',
        say: 'When the turn ends, the six files it changed come back as a diff. Read it and apply what you want; your checkout stays as it was until you do.',
        focus: ['devbox', 'sbx', 'files'],
        flows: [
          { link: 'lsbx', dir: -1, kind: 'fix', at: 0.2, label: 'the diff', shift: -0.28 },
          { link: 'lfiles', dir: 1, kind: 'fix', at: 2.8, label: 'applied' },
        ],
        states: [
          { at: 0.2, actor: 'sbx', set: { chip: 'Done' } },
          { at: 1.5, actor: 'files', set: { chip: 'Review 6 files', chipN: '6 files' } },
          { at: 3.9, actor: 'files', set: { chip: 'Applied', tone: 'ok' } },
        ],
        shot: { lab: 'machines/fileback-review', size: [2880, 1920], crop: '650,190,1400,1080', alt: 'Bring changes back: six files changed since 10:43, checkout.spec.ts open with its diff.' },
        cap: 'Every changed file, read before it lands.',
        sync: {
          title: 'Already in your folder',
          say: 'With Two-way sync there is nothing to bring back: each edit reached your folder as the agent made it.',
          flows: [{ link: 'lsbx', dir: -1, kind: 'copy', at: 0.2 }, { link: 'lfiles', dir: 1, kind: 'copy', at: 1.2, label: 'as it works' }],
          states: [{ at: 0.2, actor: 'sbx', set: { chip: 'Done' } }, { at: 2.0, actor: 'files', set: { chip: 'In step', tone: 'ok' } }],
          shot: { lab: 'machines/filesplace-open', size: [2880, 1520], crop: '800,820,820,640', alt: 'Project files for this session, with Two-way sync among the choices.' },
          cap: 'Two-way sync is a choice you make per session.',
        } },
      { id: 'cloud', label: 'Cloud', icon: 'cloud', title: 'A cloud server from a saved preset',
        say: 'On your laptop, pick the Hetzner CX32 preset. Happier creates the server under your Hetzner account, sets it up, and keeps it for the next task.',
        focus: ['hub', 'hz'],
        flows: [{ link: 'lhz', dir: 1, kind: 'job', at: 0.2, dur: 1.3, label: 'from a preset', shift: -0.28 }, { link: 'lhz', dir: -1, kind: 'ok', at: 2.4 }],
        states: [
          { at: 1.4, actor: 'hz', set: { chip: 'Creating' } },
          { at: 2.6, actor: 'hz', set: { chip: 'Setting up', chipN: 'Setup' } },
          { at: 3.8, actor: 'hz', set: { chip: 'Kept' } },
        ],
        shot: { lab: 'machines/picker-open', size: [2880, 2080], crop: '1190,1565,860,500', alt: 'New machine presets: Boat Node 22, Docker cloud Python, Hetzner CX32 at €7.49 a month, and a one-off machine.' },
        cap: 'Saved presets, with what each one costs.' },
      { id: 'unattended', label: 'Unattended', icon: 'workflow', title: 'Work nobody is watching',
        say: 'Set it once on devbox: sessions you start, sessions started by messages to your Bots, and Workflows can each run directly or in their own sandbox. At 09:00 the Workflow starts in a fresh VM on its own.',
        focus: ['wf', 'hub', 'devbox', 'vm'],
        flows: [
          { link: 'lwf', dir: 1, kind: 'job', at: 0.2, label: '09:00' },
          { link: 'ldev', dir: 1, kind: 'job', at: 1.4 },
          { link: 'lvm', dir: 1, kind: 'job', at: 2.4, label: 'a fresh VM', shift: 0.22 },
        ],
        states: [
          { at: 0, actor: 'files', set: { chip: '' } },
          { at: 0.9, actor: 'wf', set: { chip: 'Running' } },
          { at: 3.3, actor: 'vm', set: { chip: 'Working' } },
        ],
        shot: { lab: 'machines/isolation-page', size: [2880, 1892], crop: '740,380,1660,800', alt: 'Isolation on devbox: sessions you start run in a fresh Node 22 sandbox, sessions started by messages share a kept Python 3.12 sandbox, workflows run directly.' },
        cap: 'Machine → Security → Isolation, one choice per kind of work.' },
    ],
  },
  recap: 'In one breath: a session runs on any Machine you connect, in a fresh container or VM on it, or on a cloud server from a preset. <span>Your files travel the way you choose, changes come back for you to read, and work nobody is watching starts in its own sandbox.</span>',

  /* Act 3 · make it yours */
  choose: {
    title: 'Where it runs, how your files get there, and for which work.',
    lead: 'where',
    questions: [
      { key: 'where', q: 'Where should it run?', fact: 'Runs on', options: [
        { id: 'own', label: 'My own computer', value: 'devbox, directly', icon: 'machines', name: 'devbox', state: 'Directly', line: 'in the folder that is already there' },
        { id: 'docker', label: 'A fresh container', value: 'Node 22 sandbox', icon: 'cube', name: 'Node 22 sandbox', state: 'New each time', line: 'Docker on devbox, removed when the session is archived' },
        { id: 'vm', label: 'A local VM', value: 'Ubuntu VM', icon: 'server', name: 'Ubuntu VM', state: 'Kept', line: 'Lima on devbox; installs and caches carry over' },
        { id: 'cloud', label: 'A cloud server', value: 'Hetzner CX32', icon: 'cloud', name: 'Hetzner CX32', state: 'From a preset', line: 'created under your Hetzner account, kept for the next task' },
        { id: 'csb', label: 'A cloud sandbox', value: 'Vercel Sandbox', icon: 'cloud', name: 'Vercel Sandbox', state: 'In your Vercel project', line: 'with the lifecycle controls it supports' },
      ] },
      { key: 'files', q: 'How do your files get there?', fact: 'Files', options: [
        { id: 'copy', label: 'Copy once', value: 'Copy once', icon: 'folder', mode: 'auto', say: 'Changes come back as a diff you read first.' },
        { id: 'clone', label: 'Clone a branch', value: 'Git clone', icon: 'branch', say: 'It starts from a clean branch, without your local edits.' },
        { id: 'sync', label: 'Two-way sync', value: 'Two-way sync', icon: 'pulse', mode: 'sync', say: 'Your folder and the sandbox change together.' },
      ] },
      { key: 'who', q: 'For which work?', fact: 'Used for', options: [
        { id: 'you', label: 'Sessions I start', value: 'Sessions you start', icon: 'chat' },
        { id: 'bots', label: 'Messages to my Bots', value: 'Bots and channels', icon: 'bot' },
        { id: 'wf', label: 'Scheduled Workflows', value: 'Workflows', icon: 'workflow' },
      ] },
    ],
    card: { kind: 'case', label: 'Your setup', cta: 'See it in the diagram' },
  },

  /* The practical parts */
  caps: {
    title: 'Everything about where it runs',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'Places', items: [
        { t: 'Computers you own', d: 'A laptop, a workstation or a VPS, picked when a session starts.', icon: 'machines', lights: ['devbox', 'hub'] },
        { t: 'Local isolation', d: 'Docker container or devcontainer, Docker Sandboxes, or a Lima or Lume VM.', icon: 'cube', lights: ['devbox', 'sbx', 'vm'] },
        { t: 'Cloud servers', d: 'Create one under your cloud account, with region, image and size.', icon: 'cloud', lights: ['hz'] },
        { t: 'Cloud sandboxes', d: 'Vercel Sandbox, Daytona and E2B, with the controls each one supports.', icon: 'cloud', lights: ['hz'] },
        { t: 'Temporary computer', d: 'Run on someone’s computer with their approval. The history stays when it ends.', icon: 'devices', lights: ['you', 'hub'] },
      ] },
      { title: 'Choosing', proof: { pic: { lab: 'machines/isolation-page', size: [2880, 1892], crop: '740,380,1660,800', alt: 'Isolation on devbox, one choice per kind of work.' } }, items: [
        { t: 'Per kind of work', d: 'Sessions you start, Bots and channels, and Workflows each get their own choice.', icon: 'workflow', lights: ['wf', 'hub', 'devbox'] },
        { t: 'One picker', d: 'Machines, their sandboxes and cloud presets in the same field, on every device.', icon: 'chat', lights: ['you', 'hub'] },
        { t: 'Presets', d: 'Save a Machine, sandbox or cloud setup once and pick it from anywhere.', icon: 'plan', lights: ['hz'] },
        { t: 'Setup you can watch', d: 'The first send shows each step, with Retry or Cancel when one stalls.', icon: 'check', lights: ['sbx'] },
      ] },
      { title: 'Your files', items: [
        { t: 'Copy once', d: 'The working folder as it is, uncommitted changes included.', icon: 'folder', lights: ['files', 'sbx'] },
        { t: 'Clone a branch', d: 'Start clean when the work should not see your edits.', icon: 'branch', lights: ['sbx'] },
        { t: 'Sync when you want it', d: 'Opt in to keep both sides in step while it works.', icon: 'pulse', lights: ['files', 'sbx'] },
        { t: 'Bring changes back', d: 'Read the diff and apply only what you want.', icon: 'review', lights: ['files', 'devbox'] },
      ] },
      { title: 'Keeping it', items: [
        { t: 'Keep or start fresh', d: 'Reuse a kept sandbox with its work, or begin clean every time.', icon: 'clock', lights: ['vm'] },
        { t: 'Find it later', d: 'Open a sandbox from its session or Machine, then Keep, Stop or Delete it.', icon: 'search', lights: ['devbox', 'sbx', 'vm'] },
        { t: 'Stays current', d: 'Update Happier inside a preset at start, or rebuild it automatically.', icon: 'rocket', lights: ['hz'] },
      ] },
    ],
  },
  works: {
    title: 'Runs on',
    lede: 'Your own computers first. Add a container, a VM or a cloud whenever a job wants one.',
    center: 'hub',
    items: [{ icon: 'machines', label: 'Your computers' }, { icon: 'cube', label: 'Docker container' }, { icon: 'cube', label: 'Docker Sandboxes' }, { icon: 'server', label: 'Lima and Lume' }, { icon: 'cloud', label: 'Hetzner' }, { icon: 'cloud', label: 'DigitalOcean' }, { icon: 'cloud', label: 'Vercel Sandbox' }, { icon: 'cloud', label: 'Daytona and E2B' }],
  },
  cta: {
    title: 'Start on the computer in front of&nbsp;you.',
    text: 'Install Happier and your computer is your first Machine. Add a container, a VM or a cloud account whenever a job needs a clean room.',
    gather: ['you', 'hub', 'devbox', 'sbx', 'hz', 'wf'],
  },
};
export default D;
