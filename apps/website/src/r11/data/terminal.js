// Round 11 · Terminal. Copy: locked Neon Copy Sheet r11/copy/terminal.md, verbatim.
// Accuracy & asset inventory: r11/briefs/terminal-complete-inventory.md.
// Strict boundaries: zero Without/With strip, zero Gemini CLI (Antigravity everywhere), zero GPL Termux app claims,
// zero Find-on-Ghostty/Termux claims, zero leeroy, zero .ch-new purple badges, zero fake placeholder boxes.

export const ECOSYSTEM_FOOTNOTE = 'Ships with bundled zellij on macOS, Linux, and Windows, native terminal support with no extra setup, and native Ghostty and Termux mobile renderers.';

export const CAPABILITY_TAB_MAP = {
  'Jump across every terminal (⌘J / ⌥J)': 'jump',
  'Find in terminal output (⌘F)': 'find',
  'Local address pills & package scripts': 'local',
  'Native GhosttyKit & Termux renderers': 'native',
  'happier attach & happier resume': 'attach',
  'E2EE byte-stream replay & offline hold': 'offline',
  'Standalone Machine & Login shells': 'attach',
};

const TABS_SHOT = { lab: 'terminal/tabs', size: [2880, 1880] };
const AGENT_SHOT = { lab: 'terminal/agent-terminal', size: [2882, 1880] };
const PHONE_SHOT = { lab: 'terminal/phone-390', size: [782, 1688] };

const SPLITS_SHOT = { r11: 'terminal/terminal-splits', size: [2882, 1880] };
const LIST_SHOT = { r11: 'terminal/terminal-list', size: [2882, 1880] };
const JUMP_SHOT = { r11: 'terminal/terminal-jump', size: [2880, 1880] };
const FIND_SHOT = { r11: 'terminal/terminal-find', size: [2880, 1880] };
const LOCAL_SHOT = { r11: 'terminal/terminal-local', size: [2882, 1880] };
const STATES_SHOT = { r11: 'terminal/terminal-states', size: [2882, 2650] };
const MACHINE_SHELL_SHOT = { r11: 'terminal/machine-shell', size: [2882, 1880] };
const ATTACH_DESK_SHOT = { r11: 'terminal/attach-desk', size: [1840, 1200] };

/* ── Living Diagram model (#three-ways) ──────────────────────────────────────────────────────────────────────────────── */
const THREE_WAYS_MODEL = {
  title: 'Three distinct terminal surfaces',
  note: 'Four steps. Your shell, the agent’s own TUI, your phone, and picking up live at your desk.',
  disc: '0.3,0.97,1.3',
  narrow: { w: 360, h: 450 },
  actors: {
    mac: { fig: 'icon:machines', size: 60, sizeN: 36, at: [160, 300], atN: [52, 232], label: 'MacBook Pro', labelN: 'MacBook', sub: 'daemon · local shell', subN: 'daemon' },
    shell: { fig: 'icon:terminal', size: 66, sizeN: 40, at: [480, 130], atN: [180, 96], label: 'zsh', sub: 'your shell · ~/happier', subN: '~/happier' },
    agent: { fig: 'mark:claude', size: 66, sizeN: 40, at: [480, 455], atN: [180, 350], label: 'Claude Code', sub: 'unified TUI · zellij', subN: 'zellij TUI' },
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
    {
      id: 'shell',
      label: 'Your shell in the session',
      icon: 'terminal',
      title: 'Your shell in the session',
      say: "Open tabs and horizontal splits in the session's folder, backed by the daemon. Agents can never discover, read, or type into your shell.",
      focus: ['you', 'shell', 'mac'],
      flows: [
        { link: 'lys', dir: 1, kind: 'job', at: 0.2, dur: 1.3, label: 'yarn test --watch', shift: -0.22 },
        { link: 'lms', dir: -1, kind: 'job', at: 1.3 },
        { link: 'lys', dir: -1, kind: 'ok', at: 2.6, label: '24 passed', side: -1, shift: 0.26 },
      ],
      states: [{ at: 1.2, actor: 'shell', set: { chipN: '', chip: 'Running' } }],
      shot: { ...TABS_SHOT, crop: '690,1220,1100,560', mcrop: [690, 1220, 800, 640], alt: 'Tabbed terminal strip under the session chat showing Claude, zsh, and vite tabs with live test output.' },
      cap: 'Your tabs under the chat: Claude, zsh, and a dev server still running.',
    },
    {
      id: 'agent',
      label: "The agent's own terminal",
      icon: 'agent',
      title: "The agent's own terminal",
      say: "Peek into Claude Code's unified TUI (in tmux, zellij, or Herdr) whenever an amber dot shows it is asking a question, protected by Draft Guard.",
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
      shot: { ...AGENT_SHOT, crop: '690,1220,1150,560', mcrop: [690, 1160, 900, 720], alt: "Claude Code's own live TUI running in tmux, asking to proceed with an end-to-end test command." },
      cap: "Claude's own terminal asking a question, with your typing protected.",
    },
    {
      id: 'phone',
      label: 'From your phone',
      icon: 'phone',
      title: 'From your phone',
      say: 'Drive any shell or agent TUI from your pocket with the full-width key rail, sticky Ctrl/⌥, swipeable split pager, and floating tuckable D-pad.',
      focus: ['you', 'phone', 'shell'],
      flows: [
        { link: 'lps', dir: 1, kind: 'job', at: 0.2, label: 'git status' },
        { link: 'lps', dir: -1, kind: 'talk', at: 1.5, dur: 1.3 },
        { link: 'lyp', dir: 1, kind: 'probe', at: 2.6 },
      ],
      states: [{ at: 0.2, actor: 'phone', set: { chip: 'zsh · vite · Claude', chipN: '3 tabs' } }],
      shot: { ...PHONE_SHOT, crop: '0,0,782,1090', mcrop: [0, 95, 782, 626], alt: 'Mobile terminal view showing tabs, git status output, floating cross D-pad, and key rail with Esc, Tab, and sticky Ctrl.' },
      cap: 'Tabs, full-width key rail, and floating D-pad on a phone.',
    },
    {
      id: 'attach',
      label: 'Pick up at your desk (happier attach)',
      icon: 'branch',
      title: 'Pick up at your desk (happier attach)',
      say: "Walk back to your computer, run happier attach (or pick from the interactive active list), and continue in the agent's native TUI with zero restart.",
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
      shot: { ...ATTACH_DESK_SHOT, mcrop: [0, 90, 820, 656], alt: 'Desktop terminal running happier attach fix-login and reattaching live to Claude Code in zellij with Draft Guard active and zero restart.' },
      cap: 'One command at your desk; the same live TUI continues without restart.',
    },
  ],
};

/* ── Technical ledger code panels ────────────────────────────────────────────────────────────────────────────────────── */
const STREAM_CODE = {
  title: 'Read a terminal from the command line',
  copy: 'happier session terminal read --session-id "$SID"',
  html: `<span class="c-dim"># Output streams end to end encrypted, in small frames</span>
<span class="c-sun">$</span> happier session terminal read --session-id "$SID"

<span class="c-dim"># Lost Wi-Fi? Pick up from the last line you saw</span>
<span class="c-sun">$</span> happier session terminal read --session-id "$SID" --offset 48120

<span class="c-dim"># Typing that could not be sent waits for you:</span>
<span class="c-dim"># Copy it, or Discard it. Nothing is replayed blindly.</span>`,
};

const HOSTS_CODE = {
  title: 'Pick up a session at your desk',
  copy: 'happier attach',
  html: `<span class="c-dim"># Choose a live session from a list</span>
<span class="c-sun">$</span> happier attach
<span class="c-sun">$</span> happier resume &lt;session name or tag&gt;

<span class="c-dim"># Works with</span>
Claude Code   <span class="c-dim">tmux, zellij (bundled), Herdr, Windows</span>
Codex         <span class="c-dim">macOS and Linux</span>
OpenCode      <span class="c-dim">shared control</span>`,
};

const POLICY_CODE = {
  title: 'What agents can do with your terminal',
  copy: 'happier action list --prefix session.terminals',
  html: `<span class="c-dim"># Your interactive shell is yours alone</span>
Agents can see it        <span class="c-sun">no</span>
Agents can type into it  <span class="c-sun">no</span>
Programs can write to your clipboard  <span class="c-sun">no</span>

<span class="c-dim"># Paste safety</span>
Large pastes             sent whole
Links                    web links only`,
};

const MOBILE_ENV_CODE = {
  title: 'Shortcuts on desktop',
  copy: '',
  html: `<span class="c-sun">⌃\`</span>      show or hide the terminal
<span class="c-sun">⌃⇧\`</span>     new shell
<span class="c-sun">⌘\\</span>      split
<span class="c-sun">⌘J</span>      jump to any terminal
<span class="c-sun">⌘F</span>      find in output

<span class="c-dim"># On phones: native terminal engines on iOS and Android,</span>
<span class="c-dim"># with the web terminal as an automatic fallback</span>`,
};

export default {
  docs: 'https://docs.happier.dev/extras/embedded-terminal',

  hero: {
    layout: 'center',
    title: 'Real shells on your machines, in your session and in your pocket',
    lede: "Open tabs and splits right under the chat, look into the agent’s own terminal when it asks you something, type comfortably on your phone with a real key row and arrow pad, and pick up the same live session in your own terminal when you get back to your desk.",
    desk: {
      ...TABS_SHOT,
      // The composer and the shell panel under it: the terminal is the subject, the chat above it is context.
      crop: [668, 930, 2112, 940],
      alt: 'Tabbed, split embedded terminals running under a Happier agent session chat, with Claude, zsh, and vite tabs.',
    },
    narrow: {
      ...PHONE_SHOT,
      alt: 'Happier phone terminal showing session tabs, git status output, full-width key rail, and floating D-pad.',
    },
    cap: "Tabbed, split shells that keep running when you hide the panel, refresh, or lose Wi-Fi.",
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'ecosystem',
      label: 'Works with your agents, your terminal tools and every desktop and phone',
      items: [
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'opencode', label: 'OpenCode' },
        { icon: 'terminal', label: 'tmux' },
        { icon: 'apps', label: 'zellij' },
        { icon: 'subagents', label: 'Herdr' },
        { icon: 'rocket', label: 'Ghostty' },
        { icon: 'phone', label: 'Termux' },
        { icon: 'machines', label: 'macOS' },
        { mark: 'linux', label: 'Linux' },
        { icon: 'devices', label: 'Windows' },
      ],
    },

    {
      type: 'gets',
      id: 'capabilities',
      eyebrow: 'Everything in Terminal',
      title: 'Tabs and splits, the agent’s own terminal, a real phone keyboard, and a shell agents can’t touch',
      lede: 'Click any capability to jump straight to how it works.',
      items: [
        {
          icon: 'apps',
          title: 'Tabs and splits under the chat',
          text: 'Run tests beside a dev server in horizontal splits (⌘\\) right under the Session chat.',
          href: '#tabs-splits',
        },
        {
          icon: 'plan',
          title: 'A list view when many shells are open',
          text: 'See every shell at a glance, or open a wide terminal in the side pane beside the chat.',
          href: '#tabs-splits',
        },
        {
          icon: 'agent',
          title: "The agent's own terminal",
          text: "Look into Claude's live terminal as it works, and type without anything you write being overwritten.",
          href: '#agent-tui',
        },
        {
          icon: 'phone',
          title: 'A real keyboard row on your phone',
          text: 'Esc, Tab, Ctrl, arrows and shell symbols one tap away, with Ctrl that stays held for the next key.',
          href: '#phone-terminal',
        },
        {
          icon: 'pointer',
          title: 'A D-pad you can move out of the way',
          text: 'Arrow keys under your thumb that drag to any edge and shrink to a dot when you need the space.',
          href: '#phone-terminal',
        },
        {
          icon: 'search',
          title: 'Jump across every terminal (⌘J / ⌥J)',
          text: 'Switch to any tab, read-only shell from another Session on the machine, or package script.',
          href: '#workspace-tabs',
        },
        {
          icon: 'file',
          title: 'Find in terminal output (⌘F)',
          text: 'Search everything a shell has printed, with a match count, on desktop and web.',
          href: '#workspace-tabs',
        },
        {
          icon: 'browser',
          title: 'Open printed links and run project scripts',
          text: 'A localhost address in the output becomes a button, and your project scripts start in a new tab.',
          href: '#workspace-tabs',
        },
        {
          icon: 'devices',
          title: 'Native terminals on iPhone and Android',
          text: 'Native iOS and Android terminal engines, with automatic fallback to the web terminal if one crashes.',
          href: '#workspace-tabs',
        },
        {
          icon: 'branch',
          title: 'Pick up any session at your desk',
          text: "Run one command and continue in Claude Code, Codex or OpenCode's own terminal, right where it is.",
          href: '#workspace-tabs',
        },
        {
          icon: 'cloud',
          title: 'Keeps your place when Wi-Fi drops',
          text: 'Output stays readable offline, and anything you typed that may not have arrived waits for you to copy or discard it.',
          href: '#workspace-tabs',
        },
        {
          icon: 'server',
          title: 'A shell on any machine, no session needed',
          text: 'Open a shell on any online machine from the new menu, without starting an agent.',
          href: '#workspace-tabs',
        },
        {
          icon: 'lock',
          title: 'Only you hold the terminal',
          text: 'Agents and automations cannot discover, read, type into, or close your interactive shell.',
          href: '#e2ee-seat',
        },
        {
          icon: 'key',
          title: 'Safe paste, clipboard and links',
          text: 'Programs cannot write to your clipboard, pasted text cannot run on its own, and only web links open.',
          href: '#under-the-hood',
        },
      ],
    },

    {
      type: 'diagram',
      id: 'three-ways',
      eyebrow: 'Three terminals',
      title: 'Three kinds of terminal, each with a clear job',
      lede: "Your own shell, the agent’s own terminal, and the same live session picked up in your terminal at your desk.",
      model: THREE_WAYS_MODEL,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Terminal highlights',
      items: [
        {
          id: 'tabs-splits',
          eyebrow: 'Tabs and splits',
          title: 'Tabs and splits right under the chat',
          text: 'Run tests beside a dev server in a split (⌘\\), switch to a list to see what every open shell is doing, or move any terminal into the wide side pane next to your conversation.',
          points: [
            '<b>Hiding never stops your process.</b> Hide the panel, switch tabs or reload the page: the shell keeps running on your machine and you come back to the exact line you left.',
            "<b>Easy on your battery.</b> Tabs you are not looking at stop streaming, so idle shells cost nothing on your phone.",
            '<b>Fits narrow windows.</b> When the window gets narrow, the tabs turn into a list instead of squeezing into slivers.',
          ],
          pic: {
            ...SPLITS_SHOT,
            crop: [680, 900, 2200, 980],
            alt: 'Horizontal split terminals in the bottom pane under the Session chat, running tests beside a dev server.',
          },
        },
        {
          id: 'agent-tui',
          flip: true,
          eyebrow: 'The agent’s terminal',
          title: "Look into the agent's own terminal without losing what you type",
          text: 'When Claude Code runs in tmux, zellij, Herdr or Windows Console, you see the same live terminal the agent works in, not a copy. An amber dot tells you when Claude asks a question there, and a message sent from the app never overwrites what you are typing.',
          points: [
            '<b>Slash commands work.</b> Run <code>/model</code> or <code>/effort</code> and switch permission modes right in the agent’s terminal.',
            '<b>Closing the view never stops the agent.</b> Close the terminal and the agent keeps working; open it again any time.',
            '<b>Nothing to install.</b> Happier ships zellij on macOS, Linux and Windows, and works with your tmux or Herdr too.',
          ],
          pic: {
            ...AGENT_SHOT,
            crop: [680, 950, 1500, 910],
            alt: "Claude Code's own live terminal inside the session pane, asking to run the end-to-end tests.",
          },
        },
        {
          id: 'phone-terminal',
          eyebrow: 'On your phone',
          title: 'A terminal you can actually type in on your phone',
          text: 'A key row above the keyboard gives you Esc, Tab, Ctrl and Option that stay held for the next key, ⌃C, ⌃D and the symbols shells need. Arrow keys float under your thumb, and splits become pages you swipe between.',
          points: [
            '<b>Arrows that move out of the way.</b> Hold and drag the arrow pad to any edge, or tuck it into a small dot when you need the space.',
            '<b>Swipe between splits.</b> A split from your desktop becomes two pages on the phone, one swipe apart.',
            '<b>Native on iPhone and Android.</b> The terminal draws natively on both phones, and falls back to the web terminal on its own if anything goes wrong.',
          ],
          pic: {
            ...PHONE_SHOT,
            alt: 'Phone terminal with Claude, zsh and vite tabs, git status output, the arrow pad and the key row with Esc, Tab and a held Ctrl.',
          },
        },
      ],
    },

    {
      type: 'tabs',
      id: 'workspace-tabs',
      eyebrow: 'Everything around the shell',
      title: 'Jump to any terminal, search its output, open what it prints, and keep your place offline',
      lede: 'The everyday terminal moves, on desktop, on the web and on your phone.',
      railLabel: 'Terminal workflows',
      items: [
        {
          id: 'jump',
          icon: 'search',
          label: 'Jump to a terminal',
          title: 'Find that running dev server in a second',
          text: 'Press ⌘J to find this session’s tabs, other terminals you can access on the same machine, and available project scripts. With Restricted access to a shared machine, you can open Shells in your own running session. Type a few letters and press Enter.',
          pic: {
            ...JUMP_SHOT,
            crop: [780, 160, 1400, 1200],
            alt: 'Command palette scoped to Terminals showing this session tabs, other sessions on the machine, and package scripts.',
          },
        },
        {
          id: 'find',
          icon: 'file',
          label: 'Find in output',
          title: 'Search everything a shell printed',
          text: 'Press ⌘F to search a terminal’s output, with a match count and next and previous. On a phone the search bar takes the key row’s place. Search works in the web terminal; the native phone terminals do not have it yet.',
          pic: {
            ...FIND_SHOT,
            crop: [680, 1000, 2200, 860],
            alt: 'Find bar searching terminal scrollback with live match counts and previous/next controls.',
          },
        },
        {
          id: 'local',
          icon: 'browser',
          label: 'Open what it prints',
          title: 'Open the address your dev server prints in one tap',
          text: 'When a dev server prints http://localhost:5173, a button for it appears on the terminal bar and in Local services, ready to open in the browser, even on your phone. Your project’s scripts start in their own named tab.',
          pic: {
            ...LOCAL_SHOT,
            crop: [680, 1100, 1900, 760],
            alt: 'Terminal strip showing a live localhost:5173 address pill alongside Local services and package scripts.',
          },
        },
        {
          id: 'native',
          icon: 'devices',
          label: 'All your shells',
          title: 'See what every open shell is doing',
          text: 'Switch the terminal bar to a list when you have many shells open: each row shows what it runs, whether it is still going, and opens with one click.',
          pic: {
            ...LIST_SHOT,
            crop: [1560, 1130, 1300, 740],
            alt: 'Per-session terminal List view showing running shells with live status and quick switching.',
          },
        },
        {
          id: 'offline',
          icon: 'cloud',
          label: 'Offline',
          title: 'Lose Wi-Fi without losing your place',
          text: 'Go offline and the last output stays on screen with a short note and Check again. Anything you typed that may not have arrived waits for you to copy or discard it, so a command never runs twice.',
          pic: {
            ...STATES_SHOT,
            alt: 'Terminal offline, exited, and disconnect hold states showing Check again, Restart, and Copy / Discard controls.',
          },
        },
        {
          id: 'attach',
          icon: 'server',
          label: 'Any machine',
          title: 'Open a shell on any machine, no session needed',
          text: 'Open a shell on any online machine from the new menu or the machine’s page, without starting an agent. Handy for a quick check on a server, or to finish an agent’s command-line sign-in from your phone.',
          pic: {
            ...MACHINE_SHELL_SHOT,
            crop: [1240, 40, 1640, 1820],
            alt: 'Standalone machine terminal opened without starting an Agent Session.',
          },
        },
        {
          id: 'attach-desk',
          icon: 'branch',
          label: 'Attach',
          title: 'Started on your phone? Continue in your own terminal',
          text: 'Back at your machine, run happier attach with the session’s name and you are in the agent’s own terminal, same conversation, nothing restarted. Works with Claude Code, Codex on macOS and Linux, and OpenCode. Detach and the session keeps running for your phone.',
          pic: {
            ...ATTACH_DESK_SHOT,
            mcrop: [0, 100, 1300, 1000],
            alt: 'A desktop terminal running happier attach fix-login, reattached live to the Claude Code session with the next prompt being typed.',
          },
        },
      ],
    },

    {
      type: 'seat',
      id: 'e2ee-seat',
      eyebrow: 'Private and yours',
      title: 'Your terminal stays end-to-end encrypted, and yours alone',
      lede: 'Everything you type and everything the shell prints is end-to-end encrypted between your devices and your machine. Agents can never touch your own shell.',
      people: [
        { kind: 'person', id: 'you@happier', label: 'You', sub: 'only you' },
        { kind: 'bot', id: 'scout', label: 'Your agent', sub: 'locked out of your shell' },
        { kind: 'empty', id: 'relay', label: 'Home relay', sub: 'Encrypted, never sees your shell' },
      ],
      vows: [
        {
          title: 'Agents are locked out of your shell',
          text: 'Interactive machine terminals are yours alone: AI agents and automations cannot discover, read, type into, or close your shell.',
        },
        {
          title: 'Safe paste and clipboard',
          text: 'Programs in the terminal can’t write to your clipboard, pasted text can’t run on its own, and only web links open when you click them.',
        },
        {
          title: 'Never closed to save memory',
          text: 'When a machine runs low on memory and Happier frees some up, your own shells are never touched, so a live debugging session survives.',
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'More built into Terminal',
      title: 'Small things that make the terminal safe to leave running',
      items: [
        {
          icon: 'lock',
          title: 'No SSH ports to open',
          text: 'Reach a shell on a machine behind a firewall or home router; Happier connects out, so nothing needs opening.',
          href: '/features/servers',
        },
        {
          icon: 'agent',
          title: 'Sign in to agent CLIs from your phone',
          text: 'Sign in to Claude, Codex, Antigravity and other CLIs with a tap on the sign-in link.',
          href: '/features/agents',
        },
        {
          icon: 'server',
          title: 'Every shell in one Processes list',
          text: 'Every terminal Happier started shows up under Processes, with a safe Stop.',
          href: '/features/servers',
        },
        {
          icon: 'gauge',
          title: 'Idle shell cleanup',
          text: 'A countdown warning before forgotten shells on a server are closed to free memory.',
          href: '/features/monitoring',
        },
        {
          icon: 'key',
          title: 'Secrets hidden in output',
          text: 'Service shells hide their secrets before any output leaves the machine.',
          href: '/features/deployments',
        },
        {
          icon: 'check',
          title: 'Close means closed',
          text: 'Closing a terminal stops everything it started, on macOS, Linux and Windows.',
        },
        {
          icon: 'capture',
          title: 'Connect a terminal from your phone or browser',
          text: 'Run happier auth login. The terminal shows where to get the app, a code to scan with Happier on your phone and a link for the browser. Check which Home the computer joins, then connect it.',
        },
        {
          icon: 'browser',
          title: 'Browser Preview handoff',
          text: 'From the Session header, the computer’s owner can see and stop terminal programs, including workers without a listening port. Guests in a shared Session can open supported dev servers in Browser Preview.',
          href: '/features/browser',
        },
        { icon: 'folder', href: '/features/remote-workspaces', title: 'Open a project before any agent', text: 'Open Files, Git and Terminal for a local or remote project, start its dev server, and start a session only when you need one.' },
        { icon: 'machines', href: '/features/machines#handoff', title: 'Move a session to another machine', text: 'Hand a running session to a different computer and keep going where you left off.' },
        { icon: 'keyboard', href: '/features/actions#shortcuts', title: 'Shortcuts and approval profiles', text: 'Give any Action its own key, and set approval profiles for what runs without asking.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      eyebrow: 'Under the hood',
      title: 'How terminals stay encrypted, resumable, and off-limits to agents',
      rows: [
        {
          title: 'Encrypted output you can pick back up',
          claim: 'End-to-end encrypted · resumes where you left off',
          body: 'Terminal output travels end to end encrypted between your machine and your devices. Drop off Wi-Fi and you pick up from the last line you saw, with nothing missing.',
          specs: [
            ['Encryption', 'End to end, between your machine and your devices'],
            ['Reconnect', 'Resumes from the exact point you left'],
            ['Unsent typing', 'Kept safe; you choose to copy or discard it'],
            ['Idle shells', 'Quiet while nothing changes'],
          ],
          code: STREAM_CODE,
          cap: 'Read or resume any terminal from the command line.',
        },
        {
          title: 'Works with the tools you already use',
          claim: 'tmux · zellij · Herdr · Windows',
          body: 'Shells run natively on your machine. Agent terminals can live in tmux, the bundled zellij, Herdr or a Windows terminal, and you can attach to them from your desk at any time.',
          specs: [
            ['Hosts', 'tmux, zellij (bundled), Herdr, Windows Terminal and Console'],
            ['Attach from your desk', 'Claude Code, Codex (macOS and Linux), OpenCode'],
            ['Install', 'Nothing extra to install for the shell itself'],
          ],
          code: HOSTS_CODE,
          cap: 'One command to continue any live session at your desk.',
        },
        {
          title: 'Agents stay out of your shell',
          claim: 'Agents locked out · clipboard protected',
          body: 'Your interactive terminal belongs to you. Agents and automations cannot find it, read it, type into it or close it, and programs inside it cannot quietly write to your clipboard.',
          specs: [
            ['Access', 'Only the person at the keyboard'],
            ['Clipboard', 'Terminal programs cannot write to it'],
            ['Paste', 'Pasted text cannot run on its own, however long it is'],
            ['Per-Machine access', 'Restricted terminal grants and org disablement (<a href="/features/secrets">Secrets &amp; access</a>)'],
          ],
          code: POLICY_CODE,
          cap: 'Clear rules for what an agent may touch.',
        },
        {
          title: 'Fast on every screen',
          claim: 'Native on iOS and Android',
          body: 'Phones get native terminal engines with a key rail and D-pad, and fall back to the web terminal automatically. Desktop gets the shortcuts you expect.',
          specs: [
            ['iPhone and iPad', 'Native terminal engine, web fallback'],
            ['Android', 'Native terminal engine, web fallback'],
            ['Desktop', 'Show, split, jump and find from the keyboard'],
            ['Accessibility', 'Switches to the web terminal for VoiceOver'],
          ],
          code: MOBILE_ENV_CODE,
          cap: 'The shortcuts you will use every day.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'Questions',
      title: 'Terminal FAQ',
      items: [
        [
          'Can an AI agent read or type into my interactive terminal?',
          'No. Interactive machine terminals are held by you alone, meaning AI agents and automations cannot discover, read, type into, or close your shell. Starting a project script is a separate, one-off command that you approve in plain words.',
        ],
        [
          'What happens to my terminals if I hide the panel, refresh the app, or lose Wi-Fi?',
          'Every terminal runs on your machine, not in the app, so hiding the panel or reloading never stops your process and you come back to the exact line you left. If you go offline, the last output stays readable with Check again, and uncertain keystrokes pause with Copy or Discard so nothing fires twice.',
        ],
        [
          'Which coding agents support happier attach?',
          'Claude Code can attach through a terminal host. OpenCode uses its own attach command. Codex CLI 0.131.0 or later on macOS and Linux attaches through the App Server socket, so the app stays usable while you work in the terminal. Older Codex versions and Windows still support remote App Server sessions. ACP sessions have no local attachment.',
        ],
        [
          "Do I need tmux installed to use Happier's terminal features?",
          'No. Happier bundles zellij on macOS, Linux, and Windows, supports Herdr and Windows Terminal or Console, and runs embedded session shells natively with no extra dependencies.',
        ],
        [
          'How does the terminal work on iPhone and Android?',
          'Both phones draw the terminal natively and switch to the web terminal on their own if needed. On Android the shell always runs on one of your machines, never on the phone itself. iPhone uses the web terminal when VoiceOver is on, and search in output (⌘F) works in the web terminal.',
        ],
        [
          "Is the agent's terminal in Happier the real one?",
          'Yes. Happier drives the same live Claude Code terminal you can look into or attach to, not a hidden second copy. Before it sends anything from the app, it checks the screen, so a message never lands in the middle of something you are typing. If you stop an agent you borrowed from a terminal, its shell stays open and you can retry if a stop did not complete.',
        ],
        [
          'Can I open a terminal on a server without starting an Agent Session?',
          'Yes. Open a shell from the new menu or any machine’s page. Happier connects out from the machine, so there are no SSH ports to open.',
        ],
        [
          'Are my terminal bytes end-to-end encrypted?',
          'Yes. What the shell prints and what you type travel end-to-end encrypted between your devices and your machine. The server in between never sees your shell.',
        ],
      ],
    },
  ],

  close: {
    title: 'Leave the terminal running and take it with you',
    text: 'Join the 0.3 alpha for tabs and splits, jump and search, a terminal you can type in on your phone, and attach at your desk.',
    gaTitle: 'Leave the terminal running and take it with you',
    gaText: 'Install Happier on your machine, open Terminal from any session on your phone, and run happier attach when you are back at your desk.',
  },
};
