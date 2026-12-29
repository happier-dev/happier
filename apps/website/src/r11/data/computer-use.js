// Computer Use: agents that see and use real computers, browsers and phone simulators, with a person in charge. Live scenes
// (../scenes/computer-use) open the chapters; real screenshots and details follow. Speaking to it belongs to /features/voice-control, the
// built-in browser to /features/browser, saved tests to /features/app-testing: this page opens the door and links.
// Grounding: apps/docs/content/docs/sessions/session-settings.mdx "Watching a computer", sessions/temporary-computer.mdx, data/app-testing.js.
// No WebRTC or VNC claims, no Action identifiers in the words; screenshot alts describe what each image really shows.
import * as claw from '../scenes/computer-use/claw.js';
import * as crossword from '../scenes/computer-use/crossword.js';
import * as desk from '../scenes/computer-use/desk.js';
import * as flip from '../scenes/computer-use/flip.js';
import * as heads from '../scenes/computer-use/heads.js';
import * as kite from '../scenes/computer-use/kite.js';
import * as party from '../scenes/computer-use/party.js';
import * as wall from '../scenes/computer-use/wall.js';
import { facts } from '../scenes/markup.js';
import { RUNNER_HTML } from '../shared/happierRunner.js';

const LINK = 'style="color:var(--sun-ink);font-weight:500;"';
const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} <span aria-hidden="true">→</span></a>`).join('')}</p>`;

// Verified R11 2x WebP exports in r11/media/computer-use/ + r11/assets/lab/computer-use/
const FLOATING_PIP = { r11: 'computer-use/floating-pip', size: [2880, 1880] };
const ANNOTATOR_TOOLS = {
  r11: 'computer-use/annotator-tools',
  size: [2880, 1880],
};
const BLUR_WARNING = { r11: 'computer-use/blur-warning', size: [2880, 1880] };
const COMPUTER_HC = { r11: 'computer-use/computer-hc-ok', size: [2880, 1880] };
const COMPUTER_OG = { r11: 'computer-use/computer-og-ok', size: [2880, 1880] };
const COMPUTER_UN = { r11: 'computer-use/computer-un-ok', size: [2880, 1880] };
const CAPTURE_WINDOW = {
  lab: 'computer-use/capture-window',
  size: [2880, 1880],
};
const FIRST_ASK = { lab: 'computer-use/first-ask', size: [2880, 1880] };
const CHOOSE_WINDOW = { lab: 'computer-use/choose-window', size: [2880, 1880] };

/* ── The living diagram (#how-it-works): lend, look, act, watch, take over ── */
const computerUseModel = {
  title: 'From one shared window to a finished task',
  note: 'Pick a step, or switch how the agent asks before clicking.',
  disc: '0.3,0.97,1.3',
  narrow: { w: 360, h: 460 },
  modes: [
    { id: 'auto', label: 'Let it work' },
    { id: 'ask', label: 'Ask before each click' },
  ],
  modeLabel: 'When it clicks and types',
  actors: {
    agent: {
      fig: 'mark:claude',
      size: 66,
      sizeN: 40,
      at: [180, 300],
      atN: [58, 228],
      label: 'Claude Code',
      sub: 'your session',
      subN: 'session',
    },
    win: {
      fig: 'icon:apps',
      size: 72,
      sizeN: 44,
      at: [510, 220],
      atN: [180, 130],
      label: 'Safari',
      sub: 'shared window',
      subN: 'one window',
    },
    mac: {
      fig: 'icon:machines',
      size: 56,
      sizeN: 34,
      at: [510, 490],
      atN: [180, 352],
      label: 'MacBook Pro',
      sub: 'real desktop',
      subN: 'desktop',
    },
    you: {
      fig: 'person:you@happier',
      size: 66,
      sizeN: 40,
      at: [835, 92],
      atN: [302, 52],
      label: 'You',
    },
    phone: {
      fig: 'icon:phone',
      size: 50,
      sizeN: 32,
      at: [835, 360],
      atN: [302, 262],
      label: 'Your phone',
      labelN: 'Phone',
      from: 2,
    },
  },
  links: {
    law: { a: 'agent', b: 'win', bend: -0.04 },
    lwm: { a: 'win', b: 'mac' },
    lyw: { a: 'you', b: 'win', bend: 0.06 },
    lwp: { a: 'win', b: 'phone', bend: 0.08, bendN: 0.06 },
    lyp: { a: 'you', b: 'phone', bend: -0.08, bendN: -0.1 },
    lap: { a: 'agent', b: 'phone', bend: 0.26, bendN: 0.3 },
  },
  steps: [
    {
      id: 'window',
      label: 'Lend a window',
      icon: 'apps',
      title: 'Lend a window',
      say: 'Pick one app window or your main display, and decide whether the agent may only look or also use it.',
      focus: ['agent', 'win', 'you', 'mac'],
      flows: [
        {
          link: 'lyw',
          dir: -1,
          kind: 'talk',
          at: 0.2,
          dur: 1.3,
          label: 'which window?',
          side: -1,
          shift: 0.28,
        },
        {
          link: 'lyw',
          dir: 1,
          kind: 'ok',
          at: 1.9,
          label: 'See and use',
          side: 1,
          shift: -0.3,
        },
        { link: 'lwm', dir: -1, kind: 'probe', at: 2.4 },
      ],
      states: [
        {
          at: 3.0,
          actor: 'win',
          set: { chip: 'Shared with agent', chipN: 'Shared' },
        },
      ],
      shot: {
        ...CHOOSE_WINDOW,
        crop: '740,350,1400,1180',
        mcrop: [1250, 870, 820, 656],
        alt: 'Choosing one app window or the main display, with See only or See and use.',
      },
      cap: 'You choose what the agent can see, and whether it may act.',
    },
    {
      id: 'observe',
      label: 'It sees the screen',
      icon: 'search',
      title: 'It sees the screen',
      say: 'The agent takes a fresh look at the window and reads its buttons, fields, and menus by name. If the window has moved since, it looks again before acting.',
      focus: ['agent', 'win'],
      flows: [
        {
          link: 'law',
          dir: -1,
          kind: 'evidence',
          at: 0.3,
          dur: 1.3,
          label: 'screen + controls',
          shift: -0.3,
        },
        { link: 'law', dir: -1, kind: 'evidence', at: 1.5, dur: 1.2 },
      ],
      states: [
        { at: 0.2, actor: 'agent', set: { chipN: '', chip: 'Looking' } },
      ],
      shot: {
        lab: 'computer-use/watching',
        size: [2880, 1880],
        crop: '1070,80,1700,860',
        mcrop: [1080, 470, 495, 396],
        alt: 'The agent looking at a Safari sign-in window before it acts.',
      },
      cap: 'Every move starts from a fresh look at the real screen.',
    },
    {
      id: 'ask-or-act',
      label: 'It clicks & types',
      icon: 'pointer',
      title: 'It clicks & types',
      say: 'The agent clicks, types, scrolls, and drags inside the window, checking the screen after each step until the task is done.',
      focus: ['agent', 'win', 'phone', 'mac'],
      flows: [
        {
          link: 'law',
          dir: 1,
          kind: 'fix',
          at: 0.2,
          dur: 1.2,
          label: 'click, type, scroll',
          shift: -0.3,
        },
        { link: 'lwm', dir: 1, kind: 'job', at: 1.4 },
        { link: 'law', dir: -1, kind: 'evidence', at: 2.5 },
      ],
      states: [
        { at: 0.2, actor: 'agent', set: { chipN: '', chip: 'Working' } },
        {
          at: 1.3,
          actor: 'win',
          set: { chip: 'Agent is using it', chipN: 'In use' },
        },
      ],
      shot: {
        ...FIRST_ASK,
        crop: '1080,470,1290,650',
        mcrop: [1110, 500, 700, 560],
        alt: 'A ring around the Sign in button the agent is about to click.',
      },
      cap: 'Real clicks and keystrokes in a real app, one checked step at a time.',
      ask: {
        title: 'It asks, then clicks',
        say: 'With Ask before each click on, every move pauses on your phone with a ring around the exact button. Allow it and the click lands.',
        flows: [
          {
            link: 'lap',
            dir: 1,
            kind: 'alert',
            at: 0.3,
            dur: 1.3,
            label: 'Click "Sign in"?',
          },
          {
            link: 'lap',
            dir: -1,
            kind: 'ok',
            at: 2.2,
            label: 'Allow',
            shift: 0.3,
          },
          {
            link: 'law',
            dir: 1,
            kind: 'fix',
            at: 3.2,
            label: 'click',
            shift: -0.3,
          },
        ],
        states: [
          {
            at: 0.2,
            actor: 'agent',
            set: { chip: 'Waiting for you', chipN: 'Waiting', tone: 'need' },
          },
          {
            at: 1.5,
            actor: 'phone',
            set: { chip: 'Click Sign in?', chipN: 'Allow?', tone: 'need' },
          },
          {
            at: 2.6,
            actor: 'phone',
            set: { chipN: '', chip: 'Allowed', tone: '' },
          },
          {
            at: 2.6,
            actor: 'agent',
            set: { chipN: '', chip: 'Working', tone: '' },
          },
          {
            at: 3.5,
            actor: 'win',
            set: { chip: 'Agent is using it', chipN: 'In use' },
          },
        ],
        shot: {
          ...FIRST_ASK,
          crop: '1080,470,1290,650',
          mcrop: [1110, 500, 700, 560],
          alt: 'Approval card with a ring around the exact Sign in button, plus Allow and Deny.',
        },
        cap: 'You see the exact target before any click or keystroke lands.',
      },
    },
    {
      id: 'watch',
      label: 'Watch it live',
      icon: 'phone',
      title: 'Watch it live',
      say: 'Follow every move in a small window floating over your chat, or pinned to the top of your phone.',
      focus: ['win', 'phone', 'you', 'agent'],
      flows: [
        {
          link: 'lwp',
          dir: 1,
          kind: 'talk',
          at: 0.2,
          dur: 1.4,
          label: 'live, encrypted',
        },
        { link: 'lwp', dir: 1, kind: 'talk', at: 1.6, dur: 1.4 },
        { link: 'lyp', dir: -1, kind: 'probe', at: 2.5 },
      ],
      states: [
        {
          at: 0,
          actor: 'agent',
          set: { chipN: '', chip: 'Working', tone: '' },
        },
        {
          at: 1.2,
          actor: 'phone',
          set: { chipN: '', chip: 'Watching', tone: '' },
        },
      ],
      shot: {
        cap: 'computer.hero',
        crop: 'win',
        mcrop: [330, 990, 820, 656],
        alt: 'The agent working in a desktop app, streamed live inside Happier with Take control ready.',
      },
      cap: 'Live and end-to-end encrypted, on your desk or in your pocket.',
    },
    {
      id: 'control',
      label: 'Take over anytime',
      icon: 'lock',
      title: 'Take over anytime',
      say: 'Press Take control (or Escape) and the agent stops at once. Do the step yourself, then Hand back. It looks again before continuing.',
      focus: ['you', 'phone', 'win', 'agent'],
      flows: [
        {
          link: 'lyp',
          dir: 1,
          kind: 'job',
          at: 0.2,
          label: 'Take control',
          side: -1,
        },
        {
          link: 'lwp',
          dir: -1,
          kind: 'fix',
          at: 1.4,
          dur: 1.2,
          label: 'your clicks',
          side: -1,
          shift: -0.1,
        },
        {
          link: 'law',
          dir: -1,
          kind: 'ok',
          at: 3.0,
          label: 'Hand back → look again',
          shift: -0.3,
        },
      ],
      states: [
        {
          at: 0.6,
          actor: 'agent',
          set: { chipN: '', chip: 'Paused', tone: '' },
        },
        {
          at: 0.8,
          actor: 'phone',
          set: { chip: 'You have control', chipN: 'Your turn' },
        },
        { at: 3.0, actor: 'phone', set: { chipN: '', chip: 'Watching' } },
        { at: 3.6, actor: 'agent', set: { chipN: '', chip: 'Looking again' } },
      ],
      shot: {
        lab: 'computer-use/take-control',
        size: [2880, 1880],
        crop: '1580,1000,1200,850',
        mcrop: [1790, 1250, 770, 616],
        alt: 'You have control: the agent is paused until you hand back.',
      },
      cap: 'Never two hands on the mouse: the agent stops the moment you take over.',
    },
  ],
};

/* Where computer use works (the page's own matrix, drawn as rows with a state chip instead of a code panel). */
const MATRIX_HTML = `<div class="cu-mx ed-sheet" aria-label="Where computer use works">
  <p class="cu-mx__k">Agents using your computer</p>
  <ul class="ed-rail">
    <li><span>macOS</span><span class="ed-chip ed-chip--live cu-mx__c"><i></i>See and use</span></li>
    <li><span>Windows</span><span class="ed-chip ed-chip--live cu-mx__c"><i></i>See and use</span></li>
    <li><span>Linux (X11)</span><span class="ed-chip ed-chip--live cu-mx__c"><i></i>See and use</span></li>
    <li><span>Linux (Wayland)</span><span class="ed-chip cu-mx__c"><i></i>Depends on your desktop</span></li>
  </ul>
  <p class="cu-mx__k">Capture, markup and recording</p>
  <ul class="ed-rail">
    <li><span>macOS 13 and later, Windows, Linux</span><span class="ed-chip ed-chip--live cu-mx__c"><i></i>Capture and record</span></li>
    <li><span>iPhone, iPad and Android</span><span class="ed-chip ed-chip--live cu-mx__c"><i></i>Mark up</span></li>
  </ul>
</div>`;

/* One set of controls for agents, people and automations (the ledger row's claim, drawn as rows). */
const SAME_CONTROLS_HTML = `<div class="cu-mx ed-sheet" aria-label="The same controls for an agent, a person and an automation">
  <p class="cu-mx__k">Who is at the controls</p>
  <ul class="ed-rail cu-sc">
    <li><span class="cu-sc__who"><b>Claude Code</b><small>An agent in your session</small></span><span class="cu-sc__chips"><span class="ed-chip">Look</span><span class="ed-chip">Click</span><span class="ed-chip">Type</span><span class="ed-chip ed-chip--needs"><i></i>Asks first</span></span></li>
    <li><span class="cu-sc__who"><b>You</b><small>From your phone</small></span><span class="cu-sc__chips"><span class="ed-chip">Touch</span><span class="ed-chip">Keys</span><span class="ed-chip">Clipboard</span><span class="ed-chip ed-chip--on">Take control</span></span></li>
    <li><span class="cu-sc__who"><b>Nightly check</b><small>An automation</small></span><span class="cu-sc__chips"><span class="ed-chip">Look</span><span class="ed-chip">Record</span><span class="ed-chip ed-chip--needs"><i></i>Asks first</span></span></li>
    <li><span class="cu-sc__who"><b>A plugin</b><small>Its own screen</small></span><span class="cu-sc__chips"><span class="ed-chip">Same live viewer</span><span class="ed-chip">Capture sources</span></span></li>
  </ul>
</div>`;

export default {
  look: 'scenes',
  styles: ['scenes'],
  docs: 'https://docs.happier.dev/features/computer-use',

  hero: {
    layout: 'center',
    title: 'Your agent at the mouse.<br>You, wherever you like.',
    lede: 'Let your agent use your computer. It sees the screen, clicks, types, scrolls and drags through real macOS, Windows and Linux apps until the job is done.',
    scene: desk.html,
    mount: desk.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'ecosystem',
      aria: 'Your agents, working real desktop apps, watched from any device',
      groups: [
        {
          label: 'On any computer',
          items: [
            { mark: 'apple', label: 'macOS' },
            { mark: 'windows', label: 'Windows' },
            { mark: 'linux', label: 'Linux' },
            { icon: 'server', label: 'Headless Linux', note: 'desktop on demand' },
            { icon: 'devices', label: 'Temporary Computer' },
            { mark: 'docker', label: 'Docker' },
          ],
        },
        {
          label: 'With your agents, watched from any device',
          items: [
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'antigravity', label: 'Antigravity' },
            { mark: 'opencode', label: 'OpenCode' },
            { icon: 'phone', label: 'iPhone & Android' },
          ],
        },
      ],
    },

    {
      type: 'custom',
      id: 'agent-at-work',
      title: 'It looks first.<br>Then it clicks.',
      lede: 'Your agent takes a fresh look at the window before every move and reads its buttons, fields and menus by name. No guessing where “Save” might be.',
      html: party.html,
      mount: party.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'agent-drives',
      label: 'Your agent at the controls, with you watching',
      items: [
        {
          id: 'a-task',
          title: 'You ask.<br>It does the clicking.',
          text: 'Ask for a task in a desktop app and tell your session what you need in plain words. It looks at the app, finds the right field or button, and clicks, types, and scrolls until the job is done, every step listed in your chat as it happens.',
          points: [
            '<span><strong>Sees what you see.</strong> A fresh look at the shared window before every move.</span>',
            '<span><strong>Reads controls by name.</strong> Buttons, menus, and fields, not pixel guesses.</span>',
            '<span><strong>Two native drivers.</strong> Pick screen-first or control-first per machine.</span>',
          ],
          link: { href: '/features/voice-control', label: 'Or just say it: voice control →' },
          pic: {
            ...COMPUTER_HC,
            crop: [1010, 180, 1400, 880],
            alt: 'A session using Safari on a MacBook Pro: shared the window, took a screenshot, clicked Email, typed into Email and Password, now clicking Sign in.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'every-screen',
      title: 'It tries what it built.<br>On every screen.',
      lede: 'Your agent opens the app it just changed, clicks through it like a person would, and tells you which screen it breaks on.',
      html: `${wall.html}${facts([
        ['Several at once', 'Desktop, tablet, phone and the iPhone simulator side by side, with one agent or several.'],
        ['On whose computer', 'Your own, a teammate’s shared machine, or a sandbox.'],
        ['It keeps what went wrong', 'A recording that opens at the moment it broke, with what was expected and every step.'],
      ])}${more(['/features/app-testing', 'Keep what it did as a test'], ['/features/browser', 'The browser your agent drives'])}`,
      mount: wall.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'control-sim',
      title: 'It shows you where.<br>You say when.',
      lede: 'Turn on Ask before each click and every move pauses on your phone with a ring around the exact button. Allow it, deny it, or take over.',
      html: `${claw.html}<article id="target-ring" aria-label="Approve before it clicks">${facts([
        ['The exact target', 'A ring on the real button, not a vague description. You see it before any click or keystroke lands.'],
        ['Look-only mode', 'You choose what it can touch: share one window or your display, as See only or See and use. See only refuses every click and keystroke.'],
        ['When clicks and typing run', 'With See and use, choose Ask before each click. Once you trust the flow, let it work on that window: the agent clicks and types on its own in the shared window, until you press Take control or Escape.'],
        ['Your OS still decides', 'macOS, Windows, and Linux permissions always apply.'],
      ])}</article>`,
      mount: claw.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'take-over',
      title: 'It’s stuck on a word<br>only you know.',
      lede: 'A password, a 2FA prompt. Press Take control or Escape and the agent stops at once. Fill it in, then Hand back. There is only one pencil.',
      html: `${crossword.html}${facts([
        ['Never two hands on the mouse', 'The agent’s pending input is dropped first.'],
        ['Clear about the last click', 'If it may have landed, Happier tells you.'],
        ['Fresh eyes after Hand back', 'It looks at the screen again before carrying on. No acting on an outdated screen.'],
      ])}`,
      mount: crossword.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'floating-and-phone',
      label: 'Watch your agent work from anywhere',
      items: [
        {
          id: 'floating-pip',
          wide: true,
          title: 'Read the chat.<br>Watch it work.',
          text: 'A small live window floats over your chat while the agent works the app. Drag it, snap it to a corner, expand it, or dock it beside the transcript, without leaving the conversation.',
          points: [
            '<span><strong>Read and watch together.</strong> Replies on one side, the live screen on the other.</span>',
            '<span><strong>No restarts.</strong> Move between floating, docked, and full view without dropping the stream.</span>',
            '<span><strong>Escape takes control.</strong> On desktop, one key pauses the agent.</span>',
          ],
          pic: {
            ...FLOATING_PIP,
            crop: [672, 82, 2102, 1758],
            mcrop: [1884, 856, 890, 740],
            alt: 'Live floating window showing the agent’s desktop over the chat and composer.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'phone-control',
      title: 'Go out.<br>Your screen comes too.',
      lede: 'The live screen pins to the top of the conversation on your phone. Follow every move from your pocket, and step in when your agent needs you.',
      html: `${kite.html}${facts([
        ['Touch or trackpad', 'Tap big buttons, or move precisely for small menus.'],
        ['Keyboard and shortcuts', 'A full keyboard, arrows, and Cmd, Ctrl, Alt and Shift that stay on. The clipboard works both ways.'],
        ['Watching stays read-only', 'Viewing never wakes a stopped cloud machine.'],
      ])}`,
      mount: kite.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'headless-linux',
      title: 'A headless server<br>gets a head for everyone.',
      lede: 'Add a virtual display to any Linux server or VPS and your agents get a real desktop to work in, on demand. On shared servers, each person with Use access gets their own.',
      html: `${heads.html}${facts([
        ['No VNC setup', 'One recipe from the Servers catalog.'],
        ['On demand', 'Each desktop starts when someone needs it. Nothing listens on a public port.'],
        ['Not a sandbox', 'Without separate OS users, desktops run as the owner.'],
      ])}`,
      mount: heads.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'everywhere-tabs',
      title: 'Your computer.<br>Or somebody else’s.',
      lede: 'On your machines, on headless servers, and on computers that aren’t yours: agents can use any computer you connect or, with permission, one you don’t own. No VNC servers, no open firewall ports.',
      railLabel: 'Where Computer Use runs',
      items: [
        {
          id: 'happier-runner',
          label: 'Temporary Computer',
          icon: 'rocket',
          title: 'Temporary Computer: help on a computer that isn’t yours',
          text: `Need an agent on a colleague’s laptop or a customer’s workstation? Send a one-time Happier Runner file. They run it, review the exact request in plain words, and press Allow. The session then appears in your Happier like any other. <a href="/use-cases/it-support" ${LINK}>See IT support →</a>`,
          points: [
            '<span><strong>Nothing runs until they say yes.</strong> Agent, prompt, files, and permissions shown first.</span>',
            '<span><strong>No install, no sign-in.</strong> One verified file for Windows, macOS, or Linux.</span>',
            '<span><strong>Stop Session, always.</strong> One click ends the session and revokes access.</span>',
          ],
          pic: { html: RUNNER_HTML, ar: 0.82, w: 460 },
          cap: 'Happier Runner on their computer: nothing starts until they press Allow.',
        },
        {
          id: 'direct-desktop',
          label: 'Your machines',
          icon: 'machines',
          title: 'Any of your machines, from anywhere',
          text: 'Let a session use your Mac, Linux box, or Windows PC, or open a machine’s desktop yourself from Machines, without starting a session. Finish a GUI installer or an OS dialog from your phone.',
          pic: {
            ...CHOOSE_WINDOW,
            crop: [762, 376, 1350, 1128],
            alt: 'Choosing which window or display to share on a connected machine.',
          },
        },
        {
          id: 'os-permissions',
          label: 'Guided OS permissions',
          icon: 'check',
          title: 'Guided permissions, on the machine itself',
          text: 'Your operating system decides what Happier may see and use. If a permission is missing, Happier shows which one and opens the right settings page on that machine.',
          pic: {
            ...COMPUTER_OG,
            crop: [762, 400, 1350, 1080],
            alt: 'Let Claude use a window: MacBook Pro needs Screen Recording permission first, with Open System Settings.',
          },
        },
        {
          id: 'safe-stops',
          label: 'Safe hand-offs',
          icon: 'lock',
          title: 'A clean hand‑off, every time',
          text: 'If Happier can’t confirm the agent has let go of the mouse and keyboard, nobody can use the window until the machine confirms. You always know whose turn it is.',
          pic: {
            ...COMPUTER_UN,
            crop: [1614, 700, 1120, 1140],
            alt: 'Couldn’t confirm the stop: nobody can use Safari until the MacBook Pro confirms the agent has released the mouse and keys.',
          },
        },
        {
          id: 'visual-privacy',
          label: 'Privacy while sharing',
          icon: 'palette',
          title: 'Private stays private while you share',
          text: 'Blur a secret in a screenshot and Happier turns off the attached window text, so it can’t leak another way. Private sessions also hide from your lists while you record or share your screen.',
          pic: {
            ...BLUR_WARNING,
            crop: [1318, 718, 1510, 1046],
            alt: 'Warning that whole-window text was turned off automatically after a Blur mark was added.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'recording',
      title: 'Flip to the moment<br>it broke.',
      lede: 'Record any window or region as a silent clip, trim it, and pin the moments that matter.',
      html: `${flip.html}${facts([
        ['For your agent', 'Annotated stills of the key frames you pinned, and a timeline.'],
        ['For your teammates', 'The full clip.'],
        ['Silent by design', 'No microphone, no accidental audio.'],
        ['Blur turns off video', 'Blurred frames never slip out in the raw clip.'],
      ])}`,
      mount: flip.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'screen-capture',
      label: 'Show your agent what you see: capture, markup, and recording',
      items: [
        {
          id: 'capture-global',
          title: 'Any bug,<br>in one keystroke.',
          text: 'Press ⇧⌘2 (or Ctrl+Shift+2) anywhere to grab a window or drag a region and show it to your agent. Pick any session on any machine, then Send or add it to a draft.',
          points: [
            '<span><strong>Exact error text.</strong> Attach the window’s text so the agent quotes it word for word.</span>',
            '<span><strong>Several at once.</strong> Open multiple capture windows side by side.</span>',
            '<span><strong>macOS, Windows, and Linux.</strong> The same shortcut everywhere.</span>',
          ],
          pic: {
            ...CAPTURE_WINDOW,
            crop: [1318, 718, 1510, 1046],
            alt: 'Capture window with a marked-up screenshot, a session picker, Add to draft, and Send.',
          },
        },
        {
          id: 'annotator',
          flip: true,
          title: 'Point at the problem.<br>Blur the rest.',
          text: 'Arrows, shapes, numbered steps, highlighter, text, crop, and blur for what’s private. Blur is burned into the pixels on your device before anything is sent.',
          points: [
            '<span><strong>Everywhere in Happier.</strong> Captures, attachments, chat images, files, and Browser.</span>',
            '<span><strong>Apple Pencil ready.</strong> Smooth drawing on iPhone, iPad, and Android.</span>',
            '<span><strong>Agents mark up too.</strong> They can circle what they mean on a screenshot.</span>',
          ],
          pic: {
            ...ANNOTATOR_TOOLS,
            crop: [638, 176, 1602, 1340],
            alt: 'Markup tools with arrows, numbered steps, highlighter, crop, and privacy blur.',
          },
        },
      ],
    },

    {
      type: 'diagram',
      id: 'how-it-works',
      title: 'From one window<br>to a finished task.',
      lede: 'How it works, step by step. Every frame and every click is end-to-end encrypted. No VNC ports, and never two hands on the mouse at once.',
      model: computerUseModel,
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything in<br>Computer Use.',
      lede: 'Agents that see, click, and type in real apps, with you in charge. Pick any capability to jump to it.',
      items: [
        {
          icon: 'search',
          title: 'Sees and reads the app',
          text: 'It looks at the window you share before every move and reads controls by name, so it clicks “Save”, not a guess at pixels.',
          href: '#agent-at-work',
        },
        {
          icon: 'pointer',
          title: 'Clicks, types, scrolls, and drags',
          text: 'Real mouse and keyboard input inside native macOS, Linux, and Windows apps.',
          href: '#agent-at-work',
        },
        {
          icon: 'check',
          title: 'Finishes multi-step tasks',
          text: 'Sign-ins, settings panels, installers and forms, step by step, checking the screen as it goes.',
          href: '#how-it-works',
        },
        {
          icon: 'lock',
          title: 'Approve each click, or let it work',
          text: 'See a ring around the exact target before anything lands, or let it run in that window.',
          href: '#target-ring',
        },
        {
          icon: 'apps',
          title: 'You choose what it can touch',
          text: 'Share one window or your display, as See only or See and use.',
          href: '#control-sim',
        },
        {
          icon: 'phone',
          title: 'Take control in one tap',
          text: 'Pause the agent for a password or 2FA prompt, do it yourself, and Hand back.',
          href: '#take-over',
        },
        {
          icon: 'browser',
          title: 'Watch live, anywhere',
          text: 'A small live window floats over your chat, or pins to the top of your phone.',
          href: '#floating-pip',
        },
        {
          icon: 'rocket',
          title: 'Temporary Computer',
          text: 'Send a one-time Happier Runner file so an agent can help on a computer that isn’t yours, once its owner approves.',
          href: '#everywhere-tabs',
        },
        {
          icon: 'machines',
          title: 'Any machine, even a headless one',
          text: 'Open a connected machine’s desktop yourself from Machines, or give a monitor-less Linux server a desktop on demand.',
          href: '#headless-linux',
        },
        {
          icon: 'capture',
          title: 'Capture, mark up, and record',
          text: 'Screenshot any window with ⇧⌘2, blur what’s private, or record a silent clip with the key moments pinned.',
          href: '#capture-global',
        },
      ],
    },

    {
      type: 'seat',
      id: 'e2ee',
      title: 'Your screen stays<br>between your devices.',
      lede: 'Your screen, your clicks, and your clipboard are end-to-end encrypted. What the agent sees and does on your computer travels encrypted between your machine and your devices.',
      people: [
        {
          kind: 'person',
          id: 'you@happier',
          label: 'You',
          sub: 'Desktop & phone',
        },
        { kind: 'bot', id: 'scout', label: 'Your Machine', sub: 'dials out' },
        {
          kind: 'empty',
          id: 'relay',
          label: 'Happier Relay',
          sub: 'no pixels · no clipboard',
        },
      ],
      vows: [
        {
          title: 'No VNC ports, no cloud video',
          text: 'Your machine connects out to Happier. Nothing opens a port, and the relay can’t read the screen it carries.',
        },
        {
          title: 'Blur that really blurs',
          text: 'Blur is burned into the image on your device, and automatically turns off window text and raw video.',
        },
        {
          title: 'Approvals that don’t linger',
          text: 'Clipboard text and notes in an approval are shown to you live and never kept in logs.',
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'Small things that<br>make it feel right.',
      lede: 'More in Computer Use.',
      items: [
        {
          icon: 'pointer',
          title: 'Escape takes control',
          text: 'One key on desktop pauses the agent and gives you the mouse.',
        },
        {
          icon: 'rocket',
          title: 'IT support with agents',
          text: 'Fix a teammate’s or customer’s computer with Temporary Computer.',
          href: '/use-cases/it-support',
        },
        {
          icon: 'file',
          title: 'Not for a price in a spreadsheet',
          text: 'For one place in an Excel, Word or PowerPoint file you don’t need the mouse. Point at it and say it.',
          href: '/features/office-files',
        },
        {
          icon: 'lock',
          title: 'macOS permission helper',
          text: 'Guided Screen Recording and Accessibility setup on the Mac itself.',
        },
        {
          icon: 'check',
          title: 'One-click driver repair',
          text: 'Fix a missing or outdated desktop driver right from the viewer.',
        },
        {
          icon: 'image',
          title: 'Record agent sessions',
          text: 'Record what the agent did and replay it inline in the chat.',
        },
        {
          icon: 'browser',
          title: 'Browser Preview',
          text: 'Web app? Agents drive a real browser with DevTools and saved logins.',
          href: '/features/browser',
        },
        {
          icon: 'server',
          title: 'Servers & recipes',
          text: 'Set up a Linux server and add a virtual display in a few clicks.',
          href: '/features/servers',
        },
        {
          icon: 'team',
          title: 'Teams & shared machines',
          text: 'Share machines with your team and remove access anytime.',
          href: '/features/teams',
        },
        { icon: 'check', href: '/features/app-testing', title: 'Test your desktop app', text: 'Have an agent try a change in your app, then keep the recording with the review.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'For the people who<br>read the docs first.',
      lede: 'Under the hood: encrypted live streams, clear OS support, and shared controls.',
      rows: [
        {
          title: 'Live view & input',
          claim:
            'Encrypted live screen, with clicks checked against the latest look',
          body: 'Your machine encrypts the screen and dials out with no open ports. Every click is checked against the agent’s latest look, so it never clicks a stale target.',
          specs: [
            [
              'Connection',
              'Outbound from your machine; no VNC, RDP, or open ports',
            ],
            ['Encryption', 'End to end between your machine and your devices'],
            [
              'Take control',
              'Agent input stops before yours applies; it looks again after Hand back',
            ],
            ['Removing access', 'The live view closes'],
          ],
          pic: { phone: 'computer.hero-phone', alt: 'The live view of a MacBook Pro checkout page on a phone, with Direct touch, Trackpad, Fit picture, Modifiers, Arrows, Clipboard and Take control.' },
          cap: 'The live view and its controls: touch, trackpad, keys, clipboard, Take control.',
        },
        {
          title: 'Where it works',
          claim:
            'Mac, Windows and Linux',
          body: 'Agents can see and use a Mac, a Windows PC or a Linux computer. Screen capture, markup and recording work on all three.',
          specs: [
            [
              'Agent control',
              'macOS, Windows and Linux (X11). On Wayland it depends on your desktop',
            ],
            [
              'Capture & recording',
              'macOS 13+, Windows, Linux (GNOME Wayland & X11)',
            ],
            ['Markup', 'Desktop, iPhone, iPad, and Android'],
            ['Displays', 'Your main display or any single window'],
          ],
          pic: { html: MATRIX_HTML, ar: 1.15, w: 520 },
          cap: 'Where agents can see and use a computer, plainly.',
        },
        {
          title: 'Built for agents and automations',
          claim:
            'The same controls for agents, people, automations, and plugins',
          body: 'Everything you can do in the viewer (look, click, type, take control, record), agents and automations can do too, under the same approvals. Plugins can add capture sources and reuse the live viewer.',
          specs: [
            [
              'Agents',
              'See, read controls, click, type, scroll, drag, clipboard',
            ],
            ['People', 'Watch, Take control, Hand back, from desktop or phone'],
            ['Plugins', 'Add capture sources and reuse the live viewer'],
            [
              'Temporary Computer',
              'One-time Happier Runner file with a plain-words review',
            ],
          ],
          pic: { html: SAME_CONTROLS_HTML, ar: 1.15, w: 560 },
          cap: 'One set of controls, one approval policy.',
        },
        {
          title: 'Privacy',
          claim: 'Blur burned in on your device; approval details never logged',
          body: 'Blur is applied on your device before upload and turns off window text and video. Clipboard text in approvals is shown live and never stored.',
          specs: [
            ['Blur', 'Burned into the image on your device'],
            ['Safety switches', 'Blur turns off window text and raw video'],
            ['Approvals', 'Clipboard text and notes are never kept in logs'],
            ['Recording', 'Silent; no microphone'],
          ],
          pic: { ...ANNOTATOR_TOOLS, crop: [680, 400, 800, 800], alt: 'A capture being marked up: the email address and the card number are blurred before anything is sent.' },
          cap: 'The email and card number, blurred on your device before sending.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about<br>Computer Use',
      items: [
        [
          'What can an agent actually do on my computer?',
          'In the window or display you share, it can look at the screen, read the app’s buttons and fields, and click, type, scroll, drag, and use the clipboard, step by step, until the task is done. With See only, it can look but not touch.',
        ],
        [
          'Can I approve each click before it happens?',
          'Yes. Turn on Ask before each click and every move waits for you, with a ring around the exact target on your phone. Or let it work on that window and take over whenever you want.',
        ],
        [
          'Can the agent click something while I’m taking over?',
          'No. Take control stops the agent before your clicks apply, tells you if its last click may have landed, and makes it look at the screen again after you Hand back.',
        ],
        [
          'What about passwords and 2FA prompts?',
          'Take control, type them yourself, and Hand back while the agent waits. For web logins, Browser Preview can fill a saved login without showing it to the agent.',
        ],
        [
          'Can an agent help on a computer that isn’t mine?',
          'Yes, with Temporary Computer. You send a one-time Happier Runner file; the person at that computer reviews the exact request and presses Allow. Nothing runs before that, and Stop Session ends it at any time.',
        ],
        [
          'Do I need to open VNC or RDP ports?',
          'No. Your machine connects out to Happier, and the screen and your clicks travel end-to-end encrypted. No inbound ports, no VNC server.',
        ],
        [
          'Which operating systems are supported?',
          'Agents can see and use computers running macOS, Windows or Linux. On Linux with Wayland, it depends on your desktop. Screen capture, markup and recording work on macOS 13 and later, Windows and Linux, and you can mark up on iPhone, iPad and Android.',
        ],
        [
          'Can I use it on a headless Linux server?',
          'Yes. Add a virtual display from the Servers recipe catalog and your agents get a desktop to work in, on demand.',
        ],
      ],
    },
  ],

  close: {
    title: 'Let your agent do the clicking',
    text: 'Join the 0.3 alpha to let your sessions work real desktop apps, watch them live from your phone, and take over in one tap. Say hi in #0-3-alpha on Discord.',
    gaTitle: 'Let your agent do the clicking',
    gaText:
      'Install Happier on your machine, share one window with your next session, and watch it work from your phone.',
  },
};
