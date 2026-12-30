// Remote workspaces, as a living diagram (R10-ROLLOUT-3). Research: lanes/features-b-machines-infra.md § 2.
// Truth notes: Projects → Add → A folder on a server… attaches a Coder workspace or a folder on a saved SSH host; Happier copies a
// small on-demand helper there and the daemon stays on the controller Machine (nl3 in the lab); Files, Git and a Project Terminal
// work before any Agent; New Session runs in the workspace by default, or on a controller copy (Copy once, Two-way sync) whose
// changes come back for review; a stopped workspace offers Start; Forget retires the attachment and keeps the workspace.
// Lab frames: remote-workspaces-1116 (approved round 2), logged in assets/lab/MANIFEST.md.
// The narrow board shows chipN when set; a later chip without its own chipN would keep the old one, so clear it.

const D = {
  kind: 'catalogue',
  title: 'Open the folder where it already&nbsp;lives.',
  lede: 'Attach a Coder workspace or a folder on any SSH host as a Project. Browse it, check the diff and open a Terminal there before an Agent ever starts, then start one in the same place.',
  docs: 'https://docs.happier.dev',

  /* Act 1 · understand it (small: four steps) */
  model: {
    title: 'How a server folder becomes a Project',
    note: 'Four steps. Pick a step, or choose where the Agent works.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 500 },
    modes: [{ id: 'auto', label: 'In the workspace' }, { id: 'copy', label: 'On a copy' }],
    modeLabel: 'Where the Agent works',
    actors: {
      you: { fig: 'person:you@happier', size: 64, sizeN: 38, at: [100, 300], atN: [50, 70], label: 'You', sub: 'any device' },
      proj: { fig: 'icon:folder', size: 64, sizeN: 38, at: [340, 300], atN: [170, 70], label: 'api', sub: 'Project' },
      nl3: { fig: 'icon:machines', size: 60, sizeN: 36, at: [590, 300], atN: [170, 230], label: 'nl3', sub: 'your Machine, runs Happier', subN: 'your Machine' },
      coder: { fig: 'icon:cube', size: 58, sizeN: 34, at: [880, 150], atN: [300, 380], label: 'api-dev', sub: 'Coder workspace', subN: 'Coder' },
      ssh: { fig: 'icon:server', size: 50, sizeN: 30, at: [880, 450], atN: [60, 380], label: 'gpu-box', sub: 'SSH host' },
      agent: { fig: 'mark:claude', size: 56, sizeN: 34, at: [590, 85], atN: [300, 230], label: 'Claude Code', sub: 'a New Session', subN: 'New Session', from: 2 },
    },
    links: {
      lyou: { a: 'you', b: 'proj' },
      lpn: { a: 'proj', b: 'nl3', bendN: 0 },
      lcoder: { a: 'nl3', b: 'coder', bend: -0.06 },
      lssh: { a: 'nl3', b: 'ssh', bend: 0.06 },
      lag: { a: 'agent', b: 'coder', bend: -0.06 },
      lagn: { a: 'agent', b: 'nl3' },
    },
    steps: [
      { id: 'attach', label: 'Attach', icon: 'folder', title: 'A folder on a server',
        say: 'In Projects, choose A folder on a server. Pick a Coder workspace or a saved SSH host, confirm it the first time, and choose the folder. Nothing is installed there; a small helper runs only while you use it.',
        focus: ['you', 'proj', 'nl3', 'coder', 'ssh'],
        flows: [
          { link: 'lyou', dir: 1, kind: 'job', at: 0.2 },
          { link: 'lpn', dir: 1, kind: 'job', at: 1.0 },
          { link: 'lcoder', dir: 1, kind: 'probe', at: 1.8, dur: 1.3, label: 'a 1.4 MB helper', shift: -0.25 },
          { link: 'lssh', dir: 1, kind: 'probe', at: 2.2 },
        ],
        states: [
          { at: 3.3, actor: 'coder', set: { chip: 'Attached', tone: 'ok' } },
          { at: 3.6, actor: 'ssh', set: { chip: 'Trusted' } },
        ],
        shot: { lab: 'remote-workspaces/add-menu-ok', size: [2880, 1880], crop: '700,290,720,600', alt: 'A folder on a server: Coder workspaces api-dev, ml-sandbox and docs-site via studio-mac, then Remote hosts gpu-box and staging-01.' },
        cap: 'Coder workspaces and SSH hosts, reached through nl3.' },
      { id: 'look', label: 'Look', icon: 'file', title: 'Files, Git and a Terminal, right away',
        say: 'Open the Project and the folder is there: files and search, changes as they land, Git status, diff, commit and push, and a Terminal at the workspace root. No Agent needed.',
        focus: ['you', 'proj', 'nl3', 'coder'],
        flows: [
          { link: 'lcoder', dir: -1, kind: 'evidence', at: 0.2, label: 'files · git' },
          { link: 'lpn', dir: -1, kind: 'evidence', at: 1.2 },
          { link: 'lyou', dir: -1, kind: 'talk', at: 2.1 },
        ],
        states: [{ at: 0, actor: 'ssh', set: { chip: '' } }, { at: 2.4, actor: 'proj', set: { chip: 'main · 8 entries', chipN: 'main' } }],
        shot: { lab: 'remote-workspaces/project-ok-ok', size: [2880, 1880], crop: '740,100,1300,1000', alt: 'The api Project: api-dev via studio-mac on main, with Overview, Code, Changes and Terminal, and its files with their last commits.' },
        cap: 'The Project shows where it lives: api-dev, via nl3.' },
      { id: 'agent', label: 'Agent', icon: 'agent', title: 'Start an Agent where the files are',
        say: 'New Session starts in api-dev by default, and fork and resume stay there. Each edit shows up in the Project’s files as it lands; you watch from wherever you are.',
        focus: ['you', 'agent', 'coder', 'proj'],
        flows: [
          { link: 'lag', dir: 1, kind: 'job', at: 0.3, label: 'works in api-dev', side: -1, shift: 0.12 },
          { link: 'lag', dir: 1, kind: 'fix', at: 1.6 },
          { link: 'lcoder', dir: -1, kind: 'evidence', at: 2.6 },
        ],
        states: [
          { at: 0, actor: 'proj', set: { chip: '' } },
          { at: 0.6, actor: 'agent', set: { chip: 'Working' } },
          { at: 2.4, actor: 'coder', set: { chip: '6 files changed', chipN: '6 changed' } },
        ],
        shot: { lab: 'remote-workspaces/where-copy', size: [2880, 1880], crop: '800,740,1100,860', alt: 'Where it runs: In api-dev, the default, or on nl3 in a copy: Copy once, Git clone, Keep in sync one way, Two-way sync.' },
        cap: 'Where: in the workspace by default, or on a copy.',
        copy: {
          title: 'Or work on a copy, and read it first',
          say: 'Choose Copy once in Where. The Agent works on a copy on nl3; when it is done, the six changed files come back for you to read and apply to api-dev.',
          flows: [
            { link: 'lcoder', dir: -1, kind: 'copy', at: 0.2 },
            { link: 'lagn', dir: 1, kind: 'job', at: 1.3 },
            { link: 'lcoder', dir: 1, kind: 'fix', at: 3.0 },
          ],
          states: [
            { at: 0, actor: 'proj', set: { chip: '' } },
            { at: 1.5, actor: 'agent', set: { chip: 'Working' } },
            { at: 1.0, actor: 'nl3', set: { chip: 'A copy' } },
            { at: 2.6, actor: 'proj', set: { chip: 'Review 6 files', chipN: '6 files' } },
            { at: 4.2, actor: 'coder', set: { chip: 'Applied', tone: 'ok' } },
          ],
          shot: { lab: 'remote-workspaces/back-review-2', size: [2880, 1880], crop: '600,110,1720,1000', alt: 'Bring changes back: six files changed since 10:43, from the copy on nl3 to /home/coder/api in api-dev, refresh_test.go open.' },
          cap: 'Bring changes back from the copy, file by file.',
        } },
      { id: 'asleep', label: 'Asleep', icon: 'clock', title: 'Asleep, offline, or done with',
        say: 'A stopped workspace still shows its last files, with a Start button. When the work is over, Forget retires the attachment; the workspace and its files stay where they are.',
        focus: ['proj', 'coder', 'nl3'],
        flows: [{ link: 'lcoder', dir: 1, kind: 'probe', at: 0.3 }, { link: 'lcoder', dir: -1, kind: 'ok', at: 1.6 }],
        states: [
          { at: 0, actor: 'agent', set: { chip: 'Done' } },
          { at: 0, actor: 'coder', set: { chip: 'Stopped', tone: '' } },
          { at: 2.2, actor: 'coder', set: { chip: 'Running', tone: 'ok' } },
        ],
        shot: { lab: 'remote-workspaces/project-stoppedp-ok', size: [780, 1688], crop: '0,90,780,620', alt: 'The api Project on a phone: api-dev via studio-mac is stopped, with a Start button above its files.' },
        cap: 'A stopped workspace, its files and Start.' },
    ],
  },
  recap: 'In one breath: a folder on a Coder workspace or an SSH host becomes a Project you can browse, diff and open a Terminal in. <span>An Agent starts right there, or on a copy whose changes you read first, and Forget never touches the files.</span>',

  /* The practical parts carry the page */
  caps: {
    title: 'Everything in a remote workspace',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'Attach', items: [
        { t: 'Coder workspaces', d: 'List them from your connected account and attach a folder.', icon: 'cube', lights: ['coder', 'nl3'] },
        { t: 'Any SSH host', d: 'Use a saved Remote host, trusted the first time you connect.', icon: 'terminal', lights: ['ssh', 'nl3'] },
        { t: 'Two on-demand helpers', d: 'Happier copies two versioned helpers to ~/.happier/holder/<version>/ on the workspace. They stay on disk after Forget. The Happier daemon runs on your Machine.', icon: 'lock', lights: ['nl3', 'coder', 'ssh'] },
        { t: 'Other platforms', d: 'Where a host cannot run the helper, such as Windows, set it up as a Machine.', icon: 'machines', lights: ['ssh'] },
      ] },
      { title: 'Work there', proof: { pic: { lab: 'remote-workspaces/browse-tree-ok', size: [2880, 1880], crop: '800,190,1280,1000', alt: 'Choosing a folder on api-dev via studio-mac: /home/coder/api, before choosing Use to open that folder.' } }, items: [
        { t: 'Files and search', d: 'Open, preview and search files, with changes as they land.', icon: 'file', lights: ['proj', 'coder'] },
        { t: 'Git built in', d: 'Status, diff, commit and push, before or after an Agent runs.', icon: 'branch', lights: ['proj'] },
        { t: 'Project Terminal', d: 'A shell at the workspace root whenever the Project is open.', icon: 'terminal', lights: ['proj', 'coder'] },
        { t: 'Agents in place', d: 'New sessions start in the workspace; fork and resume stay there.', icon: 'agent', lights: ['agent', 'coder'] },
      ] },
      { title: 'Copies and lifecycle', items: [
        { t: 'Copy once', d: 'Work on a copy on your Machine, then read and apply the changes back.', icon: 'folder', lights: ['nl3', 'agent'] },
        { t: 'Two-way sync', d: 'Opt in to keep the copy and the remote folder in step.', icon: 'pulse', lights: ['nl3', 'coder'] },
        { t: 'Start a stopped one', d: 'A Start action brings a sleeping workspace back.', icon: 'clock', lights: ['coder'] },
        { t: 'When it is offline', d: 'The last files you saw, and your Machine’s status, until it returns.', icon: 'cloud', lights: ['nl3'] },
        { t: 'Forget, not delete', d: 'Retire the attachment. The workspace and its files stay put.', icon: 'check', lights: ['proj', 'coder'] },
      ] },
    ],
  },
  works: {
    title: 'Opens folders on',
    lede: 'Workspaces you already have and servers you can reach, through a Machine of your own.',
    center: 'proj',
    items: [{ icon: 'cube', label: 'Coder workspaces' }, { icon: 'terminal', label: 'SSH hosts' }, { icon: 'machines', label: 'Your Machines' }, { mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'opencode', label: 'OpenCode' }],
  },
  cta: {
    title: 'Bring the server folder to your&nbsp;phone.',
    text: 'Install Happier, choose Projects → Add → A folder on a server, and its files, Git and Terminal are a tap away.',
    gather: ['you', 'proj', 'nl3', 'coder', 'agent'],
  },
};
export default D;
