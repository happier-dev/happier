// Terminal, as a living diagram (R10-ROLLOUT-2). Research: lanes/features-d-hands-on.md § 3 Terminal; commands from
// r8/lanes/phone-captures.md (CLI table: `happier attach <session>` live attach, `happier resume <session>` attach or resume,
// `happier codex` as an established short launch). Three distinct things: your own shell in the session folder (person-controlled),
// the agent's own terminal (tmux, zellij or Herdr sessions), and attaching to a running session from a shell on its machine.
// Catalogue page: a small board, no story, no chooser; the capability list carries the page. Lab screens (app-surfaces terminal
// B1 and A1 at 2x, P1 phone) are in assets/lab/terminal, logged in assets/lab/MANIFEST.md.
export default {
  kind: 'catalogue',
  title: 'The shell on your machine, in your&nbsp;pocket.',
  lede: 'Open a live shell in the session folder from your phone, look into the agent’s own terminal when it needs an answer, or pick up the running session in your own terminal when you are back at the desk.',
  docs: 'https://docs.happier.dev/extras/embedded-terminal',

  /* Act 1 · understand it */
  model: {
    title: 'Three ways into a terminal',
    note: 'Four steps, about twenty seconds. Your shell, the agent’s terminal and the session itself are different things.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 450 },
    actors: {
      mac: { fig: 'icon:machines', size: 60, sizeN: 36, at: [160, 300], atN: [52, 232], label: 'MacBook Pro', labelN: 'MacBook', sub: 'where it all runs', subN: 'runs here' },
      shell: { fig: 'icon:terminal', size: 66, sizeN: 40, at: [480, 130], atN: [180, 96], label: 'zsh', sub: 'your shell · ~/happier', subN: '~/happier' },
      agent: { fig: 'mark:claude', size: 66, sizeN: 40, at: [480, 455], atN: [180, 350], label: 'Claude Code', sub: 'its own terminal · tmux', subN: 'in tmux' },
      you: { fig: 'person:you@happier', size: 66, sizeN: 40, at: [830, 130], atN: [306, 96], label: 'You' },
      phone: { fig: 'icon:phone', size: 50, sizeN: 32, at: [830, 455], atN: [306, 350], label: 'Your phone', labelN: 'Phone', from: 1 },
    },
    links: {
      lms: { a: 'mac', b: 'shell', bend: -0.06 },
      lma: { a: 'mac', b: 'agent', bend: 0.06 },
      lys: { a: 'you', b: 'shell' },
      lpa: { a: 'phone', b: 'agent' },
      lyp: { a: 'you', b: 'phone', bend: -0.06 },
      lps: { a: 'phone', b: 'shell', bend: -0.05, bendN: -0.04 },
      lsa: { a: 'shell', b: 'agent', bend: 0.18, bendN: 0.22 },
    },
    steps: [
      { id: 'shell', label: 'Your shell', icon: 'terminal', title: 'A real shell, in the session folder',
        say: 'Open Terminal from the session and you are in ~/happier on the machine doing the work. Run the tests, start the dev server, hide the panel: it keeps running.',
        focus: ['you', 'shell', 'mac'],
        flows: [
          { link: 'lys', dir: 1, kind: 'job', at: 0.2, dur: 1.3, label: 'yarn test --watch', shift: -0.22 },
          { link: 'lms', dir: -1, kind: 'job', at: 1.3 },
          { link: 'lys', dir: -1, kind: 'ok', at: 2.6, label: '24 passed', side: -1, shift: 0.26 },
        ],
        states: [{ at: 1.2, actor: 'shell', set: { chipN: '', chip: 'Running' } }],
        shot: { lab: 'terminal/tabs', size: [2880, 1880], crop: '690,1220,1100,560', alt: 'The terminal strip under the session: Claude, zsh and vite tabs; yarn test settings --watch, 2 test files and 24 tests passed, waiting for file changes.' },
        cap: 'Your tabs under the chat: Claude, zsh, and a dev server still running.' },
      { id: 'agent', label: 'Agent’s terminal', icon: 'agent', title: 'Look into the agent’s own terminal',
        say: 'Claude runs in tmux on the same machine. When it stops on a question in its own terminal, open that tab from your phone or the desk, answer it, and step back out.',
        focus: ['phone', 'agent', 'mac'],
        flows: [
          { link: 'lma', dir: -1, kind: 'job', at: 0.2 },
          { link: 'lpa', dir: -1, kind: 'alert', at: 1.0, dur: 1.3, label: 'yarn test:e2e?', side: -1, shift: -0.2 },
          { link: 'lpa', dir: 1, kind: 'ok', at: 2.8, label: '1. Yes', shift: 0.3 },
        ],
        states: [
          { at: 0.9, actor: 'agent', set: { chip: 'Asking in its terminal', chipN: 'Asking' } },
          { at: 3.2, actor: 'agent', set: { chipN: '', chip: 'Working' } },
        ],
        shot: { lab: 'terminal/agent-terminal', size: [2882, 1880], crop: '690,1220,1150,560', alt: 'Claude’s own terminal in tmux: a Bash command, yarn test:e2e --filter settings, Do you want to proceed? 1. Yes.' },
        cap: 'Claude’s own terminal, asking before a command.' },
      { id: 'phone', label: 'Phone', icon: 'phone', title: 'The same terminals on your phone',
        say: 'On your phone the Terminal page keeps the same tabs, with a key rail for Esc, Tab and Ctrl and arrows you can move out of the way.',
        focus: ['you', 'phone', 'shell'],
        flows: [
          { link: 'lps', dir: 1, kind: 'job', at: 0.2, label: 'git status' },
          { link: 'lps', dir: -1, kind: 'talk', at: 1.5, dur: 1.3 },
          { link: 'lyp', dir: 1, kind: 'probe', at: 2.6 },
        ],
        states: [{ at: 0.2, actor: 'phone', set: { chip: 'zsh · vite · Claude', chipN: '3 tabs' } }],
        shot: { lab: 'terminal/phone-390', size: [782, 1688], crop: '0,0,782,1090', alt: 'The Terminal page on a phone: Claude, zsh and vite tabs, git status --short, a floating arrow pad and a key rail with Esc, Tab, Ctrl.' },
        cap: 'Tabs, a key rail and arrows, on a phone.' },
      { id: 'attach', label: 'Attach', icon: 'branch', title: 'Pick up the session in your own terminal',
        say: 'Back at the desk, run happier attach in any shell on that machine. The running session opens in Claude’s own interface, same conversation, nothing restarted.',
        focus: ['shell', 'agent', 'you'],
        flows: [
          { link: 'lys', dir: 1, kind: 'job', at: 0.2, label: 'happier attach' },
          { link: 'lsa', dir: 1, kind: 'job', at: 1.3, dur: 1.2 },
          { link: 'lsa', dir: -1, kind: 'talk', at: 2.6, dur: 1.3, label: 'same conversation' },
        ],
        states: [
          { at: 0, actor: 'phone', set: { chipN: '', chip: '' } },
          { at: 2.4, actor: 'agent', set: { chipN: '', chip: 'Attached' } },
        ],
        shot: { slot: 'happier attach in a terminal', state: 'Claude’s own interface continuing a session started on a phone', icon: 'terminal' },
        cap: 'One command; the conversation carries on where it was.' },
    ],
  },
  recap: 'In one breath: your own shell in the session folder, the agent’s own terminal when it needs an answer, <span>and one command to pick up the running session in your terminal, from your phone or at the desk.</span>',

  /* The practical parts */
  caps: {
    title: 'Everything in the terminal',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'Your shell', items: [
        { t: 'A real shell', d: 'A live terminal in the session folder on the connected machine.', icon: 'terminal', lights: ['shell', 'mac'] },
        { t: 'Yours alone', d: 'Your interactive shell stays under your control, separate from the agent.', icon: 'lock', lights: ['you', 'shell'] },
        { t: 'Tabs and splits', d: 'Several terminals at once, or one open in Details beside the chat.', icon: 'apps', lights: ['shell'] },
        { t: 'Keeps running', d: 'Hide the panel or switch views; the process carries on and the same terminal reopens.', icon: 'clock', lights: ['shell', 'mac'] },
        { t: 'Scripts in a tap', d: 'Launch a package script in its own terminal.', icon: 'rocket', lights: ['shell'] },
        { t: 'Open the address', d: 'A local address a dev server prints opens straight into the Browser.', icon: 'browser', lights: ['shell', 'you'] },
        { t: 'Find in output', d: 'Jump to a running terminal or search what it printed.', icon: 'search', lights: ['shell'] },
        { t: 'From any machine page', d: 'Open a terminal on a machine without starting a session.', icon: 'machines', lights: ['mac', 'you'] },
        { t: 'Made for a phone', d: 'Terminal chips, a key rail with Esc, Tab and Ctrl, and arrows.', icon: 'phone', lights: ['phone', 'shell'] },
      ] },
      { title: 'The agent’s terminal', items: [
        { t: 'Look inside', d: 'tmux, zellij or Herdr sessions, as they run.', icon: 'agent', lights: ['agent', 'phone'] },
        { t: 'Native Herdr terminal', d: 'A Herdr-hosted session attaches to its own terminal.', icon: 'terminal', lights: ['agent'] },
      ] },
      { title: 'Attach to a running session', items: [
        { t: '<code>happier attach &lt;session&gt;</code>', d: 'Join a running session live, by its id, a prefix or a tag. Supported Claude, Codex and OpenCode modes.', icon: 'branch', lights: ['shell', 'agent'] },
        { t: '<code>happier resume &lt;session&gt;</code>', d: 'Attach if it is running, resume it if it has stopped.', icon: 'clock', lights: ['shell', 'agent'] },
        { t: '<code>happier codex</code>', d: 'Start a session from your terminal that your phone can follow.', icon: 'phone', lights: ['shell', 'phone'] },
        { t: 'On every desktop', d: 'Reattach to sessions on supported macOS, Linux and Windows hosts.', icon: 'devices', lights: ['mac', 'agent'] },
      ] },
    ],
  },
  works: {
    title: 'Works with the terminals you use',
    lede: 'Multiplexers you already run, and the agents you attach to.',
    center: 'shell',
    items: [{ icon: 'terminal', label: 'tmux' }, { icon: 'terminal', label: 'zellij' }, { icon: 'terminal', label: 'Herdr' }, { mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'opencode', label: 'OpenCode' }],
  },
  cta: {
    title: 'Leave the terminal running. Take it with&nbsp;you.',
    text: 'Install Happier on the machine, open Terminal from any session on your phone, and run happier attach when you are back at the keyboard.',
    gather: ['mac', 'shell', 'agent', 'phone', 'you'],
  },
};
