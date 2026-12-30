// Terminal: your own shells on every computer, on any screen. A live scene opens each chapter (../scenes/terminal); the diagram, the real
// screenshots and the facts follow it. Copy grounded in apps/docs/content/docs: extras/embedded-terminal, sessions/attach-to-session,
// sessions/claude-unified-terminal.
import * as board from '../scenes/terminal/board.js';
import * as laundry from '../scenes/terminal/laundry.js';
import * as belly from '../scenes/terminal/belly.js';
import * as snake from '../scenes/terminal/snake.js';
import * as meerkats from '../scenes/terminal/meerkats.js';
import * as beach from '../scenes/terminal/beach.js';
import * as dock from '../scenes/terminal/dock.js';
import * as tomb from '../scenes/terminal/tomb.js';
import * as crepes from '../scenes/terminal/crepes.js';
import * as tortoise from '../scenes/terminal/tortoise.js';
import { facts } from '../scenes/markup.js';

const TABS_SHOT = { lab: 'terminal/tabs', size: [2880, 1880] };
const AGENT_SHOT = { lab: 'terminal/agent-terminal', size: [2882, 1880] };
const PHONE_SHOT = { lab: 'terminal/phone-390', size: [782, 1688] };

const SPLITS_SHOT = { r11: 'terminal/terminal-splits-ok', size: [2882, 1880] };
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
  look: 'scenes',
  styles: ['scenes'],
  docs: 'https://docs.happier.dev/extras/embedded-terminal',

  hero: {
    layout: 'center',
    title: 'All your terminals.<br>On any screen.',
    lede: 'Real shells on every computer you use, in one place: in your session at your desk, and in your pocket with a key row you can type on.',
    scene: board.html,
    mount: board.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'tabs-splits',
      title: 'Walk out.<br>It keeps running.',
      lede: 'A shell lives on its computer, not in the app. Hide it, reload the page or go home: it runs on, and you come back to the exact line you left.',
      html: `<article id="spotlights">${laundry.html}</article>${facts([
        ['Tabs and splits', 'Run tests beside a dev server in a horizontal split (⌘\\), right under the Session chat.'],
        ['Or one list', 'See what every open shell is doing, or move any terminal into the wide side pane next to your conversation.'],
        ['Easy on your battery', 'Tabs you are not looking at stop streaming, so idle shells cost nothing on your phone.'],
        ['Fits narrow windows', 'When the window gets narrow, the tabs turn into a list instead of squeezing into slivers.'],
      ])}`,
      mount: laundry.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'agent-tui',
      title: 'Look inside your agent.',
      lede: 'When Claude Code runs in tmux, zellij, Herdr or Windows Console, you see the same live terminal it works in, not a copy. An amber dot tells you when it asks a question there.',
      html: `${belly.html}${facts([
        ['Your typing is safe', 'A message sent from the app never overwrites what you are typing in the agent’s terminal.'],
        ['Slash commands work', 'Run <code>/model</code> or <code>/effort</code> and switch permission modes right in the agent’s terminal.'],
        ['Closing the view never stops the agent', 'Close the terminal and the agent keeps working; open it again any time.'],
        ['Nothing to install', 'Happier ships zellij on macOS, Linux and Windows, and works with your tmux or Herdr too.'],
      ])}`,
      mount: belly.mount,
      bleed: true,
    },

    {
      type: 'diagram',
      id: 'three-ways',
      title: 'Three terminals,<br>each with its own job.',
      lede: "Your own shell, the agent’s own terminal, and the same live session picked up in your terminal at your desk.",
      model: THREE_WAYS_MODEL,
    },

    {
      type: 'custom',
      id: 'phone-terminal',
      title: 'Yes, you can type&nbsp;on&nbsp;this.',
      lede: 'A phone keyboard has no Esc, no Tab, no Ctrl and no arrows. The terminal on your phone has all of them.',
      html: `${snake.html}${facts([
        ['A real key row', 'Esc, Tab, Ctrl and Option stay held for the next key, with ⌃C, ⌃D and the symbols shells need above the keyboard.'],
        ['Arrows that move out of the way', 'Hold and drag the arrow pad to any edge, or tuck it into a small dot when you need the space.'],
        ['Swipe between splits', 'A split from your desktop becomes two pages on the phone, one swipe apart.'],
        ['Native on iPhone and Android', 'The terminal draws natively on both phones, and falls back to the web terminal on its own if anything goes wrong.'],
      ])}`,
      mount: snake.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'ask-a-line',
      title: 'One red line.<br>What does it say?',
      lede: 'A build fails while you stand in the queue. Hold your finger on what you don’t understand, press Ask, and it’s a question to your&nbsp;agent.',
      html: `${tomb.html}${facts([
        ['A word, or ten lines', 'Holding picks the word under your finger. Drag to take as much around it as you want.'],
        ['It lands in your session', 'The agent gets the exact text together with your question, in the session the terminal belongs to.'],
        ['On a computer, too', 'Select something in the terminal, and the same Ask stands right beside it.'],
        ['Or only copy it', 'The same bar copies what you selected. A tap still opens links, and a swipe still scrolls.'],
      ])}`,
      mount: tomb.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'highlights',
      label: 'Splits, and the addresses a terminal prints',
      items: [
        {
          wide: true,
          title: 'Two at a time.',
          text: 'Split a tab with ⌘\\ and watch the tests while the dev server runs beside them.',
          pic: {
            ...SPLITS_SHOT,
            crop: [680, 1204, 2200, 540],
            mcrop: [680, 1204, 1000, 540],
            alt: 'Horizontal split terminals in the bottom pane under the Session chat, running git status beside a dev server.',
          },
        },
        {
          title: 'Open what it prints.',
          text: 'When a dev server prints http://localhost:5173, a button for it appears on the terminal bar and in Local services, ready to open in the browser, even on your phone. Your project’s scripts start in their own named tab.',
          pic: {
            ...STATES_SHOT,
            crop: [1463, 2085, 1369, 474],
            mcrop: [1763, 2085, 1069, 474],
            alt: 'Terminal strip showing a live localhost:5173 address with Open, above the dev server that printed it.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'workspace-tabs',
      title: 'Which one was it?<br>Ask for it by name.',
      lede: 'Press ⌘J, type a few letters and press Enter. You are in that running dev server in a second.',
      html: `${meerkats.html}${facts([
        ['It looks everywhere you can', 'This session’s tabs, other terminals you can access on the same machine, and the project scripts you can start.'],
        ['On a shared machine', 'With Restricted access, you can open Shells in your own running session.'],
        ['Many shells open?', 'Switch the terminal bar to a list: each row shows what it runs, whether it is still going, and opens with one click.'],
        ['⌥J on the web', 'The same list opens in your browser, and from the menu on your phone.'],
      ])}`,
      mount: meerkats.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'offline',
      label: 'Offline',
      items: [
        {
          title: 'No Wi-Fi? You keep your place.',
          text: 'Go offline and the last output stays on screen with a short note and Check again. Anything you typed that may not have arrived waits for you to copy or discard it, so a command never runs twice.',
          pic: {
            ...STATES_SHOT,
            crop: [1463, 243, 1369, 452],
            mcrop: [1463, 243, 1010, 452],
            alt: 'A terminal whose machine went offline at 10:51: the last output stays readable under a note that commands there keep running, with Check again.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'local-control',
      title: 'Back at your desk?<br>Dock right in.',
      lede: 'Started on your phone? Run <code>happier attach</code> on that computer and you are in the agent’s own terminal: same conversation, nothing restarted.',
      html: `${dock.html}${facts([
        ['Works with', 'Claude Code, Codex on macOS and Linux, and OpenCode.'],
        ['Detach whenever you like', 'The session keeps running for your phone.'],
        ['Know its name already?', 'Run <code>happier attach</code> with the session’s name, and skip the list.'],
      ])}`,
      mount: dock.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'home-away',
      title: 'Your Home is down.<br>You still work.',
      lede: 'Your server restarts, or the train goes into a tunnel. Type <code>happier claude</code> as always: the agent opens, and the session shows up on your other devices when your Home is&nbsp;back.',
      html: `${crepes.html}${facts([
        ['Nothing to do again', 'When your Home answers, the session is made there and filled with what you wrote meanwhile.'],
        ['Yours, from your own terminal', 'It works for what you start yourself, on your own computer, with the agent’s own sign-in there.'],
        ['What has to wait', 'A sign-in you connected to Happier, a Project with a saved setup, and starts from your phone or for somebody else.'],
        ['Met once before', 'The computer has to have reached your Home once. If it can’t start without it, it says why.'],
      ])}`,
      mount: crepes.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'any-machine',
      label: 'Shells without a session',
      items: [
        {
          flip: true,
          title: 'Any computer. No session needed.',
          text: 'Open a shell on any online machine from the new menu or the machine’s page, without starting an agent. Handy for a quick check on a server, or to finish an agent’s command-line sign-in from your phone.',
          pic: {
            ...MACHINE_SHELL_SHOT,
            crop: [1206, 902, 1656, 880],
            mcrop: [1206, 1390, 900, 392],
            alt: 'A shell on build-01, opened from the computer’s own page without starting an Agent Session: yarn test relay has passed.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'find-output',
      title: 'It’s in there somewhere.',
      lede: 'Press ⌘F and search everything a terminal has kept of what it printed, with a match count, next and previous.',
      html: `${beach.html}${facts([
        ['On a phone', 'The search bar takes the key row’s place, and the keys come back when you are done.'],
        ['Where it works', 'In the web terminal. The native terminals on iPhone and Android leave it out.'],
      ])}`,
      mount: beach.mount,
      bleed: true,
    },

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
      type: 'custom',
      id: 'e2ee-seat',
      title: 'Nobody gets into<br>your shell.',
      lede: 'Interactive terminals are yours alone. Agents and automations can’t discover, read, type into or close them.',
      html: `${tortoise.html}${facts([
        ['End-to-end encrypted', 'Everything you type and everything the shell prints is end-to-end encrypted between your devices and your machine. The Home relay in between never sees your shell.'],
        ['Safe paste and clipboard', 'Programs in the terminal can’t write to your clipboard, pasted text can’t run on its own, and only web links open when you click them.'],
        ['Never closed to save memory', 'When a machine runs low on memory and Happier frees some up, your own shells are never touched, so a live debugging session survives.'],
      ])}`,
      mount: tortoise.mount,
      bleed: true,
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything in Terminal.',
      lede: 'Tabs and splits, the agent’s own terminal, a real phone keyboard, and a shell agents can’t touch.',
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
          href: '#find-output',
        },
        {
          icon: 'browser',
          title: 'Open printed links and run project scripts',
          text: 'A localhost address in the output becomes a button, and your project scripts start in a new tab.',
          href: '#highlights',
        },
        {
          icon: 'devices',
          title: 'Native terminals on iPhone and Android',
          text: 'Native iOS and Android terminal engines, with automatic fallback to the web terminal if one crashes.',
          href: '#phone-terminal',
        },
        {
          icon: 'branch',
          title: 'Pick up any session at your desk',
          text: "Run one command and continue in Claude Code, Codex or OpenCode's own terminal, right where it is.",
          href: '#local-control',
        },
        {
          icon: 'cloud',
          title: 'Keeps your place when Wi-Fi drops',
          text: 'Output stays readable offline, and anything you typed that may not have arrived waits for you to copy or discard it.',
          href: '#offline',
        },
        {
          icon: 'pulse',
          title: 'Works while your Home is away',
          text: 'Start an agent from your own terminal as always. The session is made at your Home when it answers.',
          href: '#home-away',
        },
        {
          icon: 'chat',
          title: 'Ask about any line',
          text: 'Hold or select an error in the terminal, and send it to your agent as a question.',
          href: '#ask-a-line',
        },
        {
          icon: 'server',
          title: 'A shell on any machine, no session needed',
          text: 'Open a shell on any online machine from the new menu, without starting an agent.',
          href: '#any-machine',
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
      type: 'extras',
      id: 'everything-else',
      title: 'Safe to leave running.',
      lede: 'Small things around the terminal.',
      items: [
        { icon: 'terminal', href: '/use-cases/terminal-first', title: 'Never leave it, if you like', text: 'Type happier claude where you typed claude. The rest of Happier waits until you want it.' },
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
      title: 'Encrypted, resumable,<br>off-limits to agents.',
      lede: 'What happens under the hood.',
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
      title: 'Questions about the terminal',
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
          'Can I start an agent when my Happier server is down?',
          'Yes, from your own terminal on your own computer. Type <code>happier claude</code>, <code>happier codex</code> or <code>happier opencode</code>. The agent opens, Happier says that your Home is away, and the session is made there and filled when it answers. It works with the agent’s own sign-in on that computer, once the computer has reached your Home before. A sign-in you connected to Happier, a Project with a saved setup, and starts from another device or for another person wait for the Home, and you are told why.',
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
