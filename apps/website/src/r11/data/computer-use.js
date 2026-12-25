// Round 11 · Computer Use (v2): agents that see and use real desktop apps, with people in control.
// Story order: the agent drives (see → read controls → click/type/scroll/drag) → you approve, watch and take over
// → where it runs (Temporary Computer first) → capture & markup → privacy → details.
// Grounding: apps/docs/content/docs/sessions/session-settings.mdx "Watching a computer",
// apps/docs/content/docs/sessions/temporary-computer.mdx. Zero WebRTC/VNC claims. Zero personal names.
// Marketing copy carries no wire or Action identifiers; screenshot alts describe what each image really shows.
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { RUNNER_HTML } from '../shared/happierRunner.js';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const dotIcon = (name, size) =>
  `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintIcons = (root) =>
  root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
    const size = +c.dataset.size;
    const markup = DOT_ICONS[c.dataset.dotIcon];
    if (markup)
      paintDotIcon(c, markup, {
        size,
        theme: theme(),
        pitch: size < 40 ? 1.8 : 2.4,
        depth: 0.9,
        accent: 0.5,
      });
  });
const paintAll = (root) => {
  paintMarks(root, theme());
  paintIcons(root);
};
const LINK = 'style="color:var(--sun-ink);font-weight:500;"';

// Verified R11 2x WebP exports in r11/media/computer-use/ + r11/assets/lab/computer-use/
const FLOATING_PIP = { r11: 'computer-use/floating-pip', size: [2880, 1880] };
const ANNOTATOR_TOOLS = {
  r11: 'computer-use/annotator-tools',
  size: [2880, 1880],
};
const RECORDING_EDITOR = {
  r11: 'computer-use/recording-editor',
  size: [2880, 1880],
};
const BLUR_WARNING = { r11: 'computer-use/blur-warning', size: [2880, 1880] };
const COMPUTER_HC = { r11: 'computer-use/computer-hc', size: [2880, 1880] };
const COMPUTER_ST = {
  r11: 'computer-use/computer-st',
  size: [2880, 3376],
  crop: [0, 0, 2880, 1880],
};
const COMPUTER_OG = { r11: 'computer-use/computer-og', size: [2880, 1880] };
const COMPUTER_UN = { r11: 'computer-use/computer-un', size: [2880, 1880] };
const WATCHING_390 = { lab: 'computer-use/watching-390', size: [780, 1688] };
const CAPTURE_WINDOW = {
  lab: 'computer-use/capture-window',
  size: [2880, 1880],
};
const FIRST_ASK = { lab: 'computer-use/first-ask', size: [2880, 1880] };
const CHOOSE_WINDOW = { lab: 'computer-use/choose-window', size: [2880, 1880] };

/* ── 3. Living Diagram: Lend → Look → Act → Watch → Take over (#how-it-works) ─────────────────────────────────────── */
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

/* ── 5. Bespoke Interactive Block: Access & approval switcher (#control-sim) ──────────────────────────────────────── */
const SIM_ACTIONS = [
  {
    id: 'observe',
    icon: 'search',
    title: 'Look at the window and read its buttons',
    eval: () => ({
      badge: 'Allowed',
      tone: 'ok',
      why: 'Takes a fresh screenshot and reads the app’s named controls, only in the window you shared.',
    }),
  },
  {
    id: 'type',
    icon: 'file',
    title: 'Type into “Email”',
    eval: (access, approval) => {
      if (access === 'see')
        return {
          badge: 'Refused: look only',
          tone: 'block',
          why: 'In See only, every keystroke is refused before it reaches your computer.',
        };
      if (approval === 'ask')
        return {
          badge: 'Asks you first',
          tone: 'ask',
          why: 'Pauses with the exact field highlighted on your phone until you tap Allow.',
        };
      return {
        badge: 'Allowed',
        tone: 'ok',
        why: 'Types straight into the field in the shared window.',
      };
    },
  },
  {
    id: 'click',
    icon: 'pointer',
    title: 'Click “Sign in”',
    eval: (access, approval) => {
      if (access === 'see')
        return {
          badge: 'Refused: look only',
          tone: 'block',
          why: 'In See only, clicks are refused before they reach your computer.',
        };
      if (approval === 'ask')
        return {
          badge: 'Asks you first',
          tone: 'ask',
          why: 'Shows a ring around the exact button on your phone and waits for Allow.',
        };
      return {
        badge: 'Allowed',
        tone: 'ok',
        why: 'Clicks the button, and if the window moved, looks again instead of clicking blind.',
      };
    },
  },
  {
    id: 'clipboard',
    icon: 'folder',
    title: 'Paste from the clipboard',
    eval: (access, approval) => {
      if (access === 'see')
        return {
          badge: 'Refused: look only',
          tone: 'block',
          why: 'Clipboard writes need See and use.',
        };
      if (approval === 'ask')
        return {
          badge: 'Asks you first',
          tone: 'ask',
          why: 'Waits for your approval. What’s copied is shown to you live and never kept in logs.',
        };
      return {
        badge: 'Allowed',
        tone: 'ok',
        why: 'Copies text to that computer’s clipboard. The contents are never kept in logs.',
      };
    },
  },
  {
    id: 'takeover',
    icon: 'lock',
    title: 'You press Take control',
    eval: () => ({
      badge: 'Agent stops at once',
      tone: 'ok',
      why: 'Its pending input is dropped before your clicks apply. After Hand back, it looks again before its next move.',
    }),
  },
];

/* The summary and every row's verdict for one setting; the server HTML draws the first (CSIM_START), so the panel has its
   height before the script runs. */
const CSIM_START = { access: 'use', approval: 'ask' };
const csimSummary = (st) =>
  st.access === 'see'
    ? '<strong>See only:</strong> the agent can look and read, but every click, keystroke, and paste is refused.'
    : st.approval === 'ask'
      ? '<strong>Ask before each click:</strong> the agent works the app, and every click or keystroke waits for your Allow.'
      : '<strong>Let it work:</strong> the agent clicks and types on its own in the shared window, until you press Take control or Escape.';
const controlSimHTML = () => `<div class="csim" data-csim>
  <div class="csim__ctl" data-quiet>
    <div class="csim__group">
      <p class="csim__label" id="csim-access-l"><b>Access</b> · what the agent may do in the shared window</p>
      <div class="csim__seg" role="radiogroup" aria-labelledby="csim-access-l" data-csim-group="access">
        <button type="button" role="radio" data-v="see" aria-checked="false" tabindex="-1">See only</button>
        <button type="button" role="radio" data-v="use" aria-checked="true" tabindex="0">See and use</button>
      </div>
    </div>
    <div class="csim__group" data-csim-approval-wrap>
      <p class="csim__label" id="csim-approval-l"><b>Approval</b> · when clicks and typing run</p>
      <div class="csim__seg" role="radiogroup" aria-labelledby="csim-approval-l" data-csim-group="approval">
        <button type="button" role="radio" data-v="ask" aria-checked="true" tabindex="0">Ask before each click</button>
        <button type="button" role="radio" data-v="allow" aria-checked="false" tabindex="-1">Let it work</button>
      </div>
    </div>
    <p class="csim__summary" aria-live="polite" data-csim-summary>${csimSummary(CSIM_START)}</p>
  </div>
  <div class="csim__out" data-quiet>
    <div class="csim__head"><p>Five things an agent does on a sign-in screen</p></div>
    <ul class="csim__list">${SIM_ACTIONS.map((a) => {
      const res = a.eval(CSIM_START.access, CSIM_START.approval);
      return `<li class="csim__row" data-csim-row="${a.id}">
      ${dotIcon(a.icon, 28)}
      <div class="csim__txt"><b>${esc(a.title)}</b><p data-why>${esc(res.why)}</p></div>
      <span class="csim__badge" data-badge data-tone="${res.tone}"><i></i><span>${esc(res.badge)}</span></span>
    </li>`;
    }).join('')}</ul>
  </div>
</div>`;

function mountControlSim(sec) {
  const root = sec.querySelector('[data-csim]');
  const state = { ...CSIM_START };
  const prevBadges = new Map();
  const q = (s) => root.querySelector(s);
  const qa = (s) => [...root.querySelectorAll(s)];

  const render = (animate = false) => {
    qa('[data-csim-group]').forEach((g) => {
      const key = g.dataset.csimGroup;
      g.querySelectorAll('button[data-v]').forEach((b) => {
        const on = b.dataset.v === state[key];
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
      });
    });
    q('[data-csim-approval-wrap]').toggleAttribute(
      'data-muted',
      state.access === 'see',
    );

    q('[data-csim-summary]').innerHTML = csimSummary(state);

    SIM_ACTIONS.forEach((a) => {
      const row = q(`[data-csim-row="${a.id}"]`);
      const res = a.eval(state.access, state.approval);
      const badgeEl = row.querySelector('[data-badge]');
      badgeEl.dataset.tone = res.tone;
      badgeEl.querySelector('span').textContent = res.badge;
      row.querySelector('[data-why]').textContent = res.why;
      const changed =
        prevBadges.has(a.id) && prevBadges.get(a.id) !== res.badge;
      prevBadges.set(a.id, res.badge);
      if (animate && changed) {
        row.classList.remove('is-flip');
        void row.offsetWidth;
        row.classList.add('is-flip');
      }
    });
  };

  qa('[data-csim-group]').forEach((g) => {
    const key = g.dataset.csimGroup;
    g.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]');
      if (!b) return;
      state[key] = b.dataset.v;
      render(true);
    });
    g.addEventListener('keydown', (e) => {
      const dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[
        e.key
      ];
      if (!dir) return;
      e.preventDefault();
      const btns = [...g.querySelectorAll('button[data-v]')];
      const cur = btns.findIndex(
        (b) => b.getAttribute('aria-checked') === 'true',
      );
      const next = btns[(cur + dir + btns.length) % btns.length];
      state[key] = next.dataset.v;
      render(true);
      next.focus();
    });
  });

  paintAll(root);
  render(false);
}

/* ── Plain-language panels (Temporary Computer + Linux servers tabs, Under the hood) ──────────────────────────────── */
/* Happier Runner window: RUNNER_HTML from ../shared/happierRunner.js (also used on Machines). */

/* A headless Linux server with on-demand desktops (owner rulings: a managed virtual desktop on demand; a guest with Use
   access gets their own bot desktop where member provisioning is configured; the owner's display requires Manage). */
const deskTile = (who, what, state, chip) => `<li class="cu-hl__desk"><span class="cu-hl__scr" aria-hidden="true"><i></i><i></i><i></i></span><b>${who}</b><small>${what}</small><span class="ed-chip ${state === 'live' ? 'ed-chip--live' : 'ed-chip--run'}"><i></i>${chip}</span></li>`;
const HEADLESS_HTML = `<div class="cu-hl" aria-label="A Linux server with no monitor, giving each person their own desktop">
  <div class="cu-hl__srv ed-glass">
    <p class="cu-hl__t"><b>devbox</b><small>Linux server · no monitor</small></p>
    <ul class="cu-hl__desks">
      ${deskTile('Maya’s desktop', 'Claude Code testing the installer', 'live', 'Agent working')}
      ${deskTile('Jules’s desktop', 'Codex filling a settings form', 'live', 'Agent working')}
      ${deskTile('Sam’s desktop', 'Finishing a sign-in by hand', 'run', 'Sam has control')}
    </ul>
    <p class="cu-hl__foot">Each desktop starts when someone needs it. Nothing listens on a public port.</p>
  </div>
</div>`;

/* Where computer use works today (the page's own matrix, drawn as rows with a state chip instead of a code panel). */
const MATRIX_HTML = `<div class="cu-mx ed-sheet" aria-label="Where computer use works today">
  <p class="cu-mx__k">Agents using your computer</p>
  <ul class="ed-rail">
    <li><span>Linux (X11)</span><span class="ed-chip ed-chip--live cu-mx__c"><i></i>Tested end to end</span></li>
    <li><span>macOS</span><span class="ed-chip ed-chip--run cu-mx__c"><i></i>Final hardware testing</span></li>
    <li><span>Windows</span><span class="ed-chip ed-chip--run cu-mx__c"><i></i>Final hardware testing</span></li>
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
  docs: 'https://docs.happier.dev/features/computer-use',

  hero: {
    layout: 'center',
    title: 'Let your agent use your computer. You stay in control.',
    lede: 'Your sessions can see the screen, read an app’s buttons and fields, and click, type, scroll, and drag through real macOS, Linux, and Windows apps to finish the job. Watch it live from your desk or phone, approve each click if you like, and take over in one tap.',
    desk: {
      real: 'computer.hero',
      crop: 'win',
      alt: 'An agent working inside a real desktop app, streamed live in Happier with Take control ready.',
    },
    phone: {
      phone: 'computer.hero-phone',
      alt: 'Happier on a phone showing the agent at work on a remote desktop, with touch, trackpad, keyboard, and Take control.',
    },
    cap: 'The agent drives a real app; you watch live, end-to-end encrypted, with Take control one tap away.',
    disc: '0.5,0.12,1.15',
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
      type: 'gets',
      id: 'capabilities',
      eyebrow: 'What Computer Use does',
      title:
        'Agents that see, click, and type in real apps, with you in charge.',
      lede: 'Pick any capability to jump to it.',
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
          href: '#everywhere-tabs',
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
      type: 'spotlights',
      id: 'agent-drives',
      label: 'Your agent at the controls, with you watching',
      items: [
        {
          id: 'agent-at-work',
          eyebrow: 'Agent at the controls',
          title:
            'Ask for a task in a desktop app. Your agent does the clicking.',
          text: 'Tell your session what you need in plain words. It looks at the app, finds the right field or button, and clicks, types, and scrolls until the job is done, every step listed in your chat as it happens.',
          points: [
            '<span><strong>Sees what you see.</strong> A fresh look at the shared window before every move.</span>',
            '<span><strong>Reads controls by name.</strong> Buttons, menus, and fields, not pixel guesses.</span>',
            '<span><strong>Two native drivers.</strong> Pick screen-first or control-first per machine.</span>',
          ],
          link: { href: '/features/voice-control', label: 'Or just say it: voice control →' },
          pic: {
            ...COMPUTER_HC,
            crop: [960,  160,  1440,  860],
            alt: 'A session using Safari on a MacBook Pro: shared the window, took a screenshot, clicked Email, typed into Email and Password, now clicking Sign in.',
          },
        },
        {
          id: 'target-ring',
          eyebrow: 'Approve before it clicks',
          title: 'See exactly where it will click, then say yes',
          text: 'Turn on Ask before each click and every move pauses on your phone with a ring around the exact button. Allow it, deny it, or take over. Once you trust the flow, let it work on that window.',
          points: [
            '<span><strong>The exact target.</strong> A ring on the real button, not a vague description.</span>',
            '<span><strong>Look-only mode.</strong> See only refuses every click and keystroke.</span>',
            '<span><strong>Your OS still decides.</strong> macOS, Windows, and Linux permissions always apply.</span>',
          ],
          pic: {
            ...FIRST_ASK,
            crop: [960,  380,  1440,  760],
            alt: 'Approval card with a ring around the exact Sign in button the agent wants to click, with Allow and Deny.',
          },
        },
        {
          id: 'take-over',
          eyebrow: 'Take control',
          title: 'Stuck on a password or 2FA? Step in for one click',
          text: 'Press Take control or Escape and the agent stops at once. Type the password, solve the prompt, then Hand back. It looks at the screen again before carrying on.',
          points: [
            '<span><strong>Never two hands on the mouse.</strong> The agent’s pending input is dropped first.</span>',
            '<span><strong>Clear about the last click.</strong> If it may have landed, Happier tells you.</span>',
            '<span><strong>Fresh eyes after Hand back.</strong> No acting on an outdated screen.</span>',
          ],
          pic: {
            ...COMPUTER_ST,
            crop: [30,  10,  1270,  1100],
            alt: 'You have control: the agent is paused until you hand back, including the case where its last click may have landed.',
          },
        },
      ],
    },

    {
      type: 'diagram',
      id: 'how-it-works',
      eyebrow: 'How it works',
      title: 'From one shared window to a finished task',
      lede: 'Every frame and every click is end-to-end encrypted. No VNC ports, and never two hands on the mouse at once.',
      model: computerUseModel,
    },

    {
      type: 'custom',
      id: 'control-sim',
      eyebrow: 'You set the rules',
      title: 'Try it: what the agent may do on a sign-in screen',
      lede: 'Switch between See only and See and use, then choose whether each click waits for you.',
      html: controlSimHTML(),
      mount: mountControlSim,
    },

    {
      type: 'spotlights',
      id: 'floating-and-phone',
      label: 'Watch your agent work from anywhere',
      items: [
        {
          id: 'floating-pip',
          eyebrow: 'Live window over your chat',
          title: 'Watch it work without leaving the conversation',
          text: 'A small live window floats over your chat while the agent works the app. Drag it, snap it to a corner, expand it, or dock it beside the transcript.',
          points: [
            '<span><strong>Read and watch together.</strong> Replies on one side, the live screen on the other.</span>',
            '<span><strong>No restarts.</strong> Move between floating, docked, and full view without dropping the stream.</span>',
            '<span><strong>Escape takes control.</strong> On desktop, one key pauses the agent.</span>',
          ],
          pic: {
            ...FLOATING_PIP,
            crop: [1100,  700,  1780,  1000],
            alt: 'Live floating window showing the agent’s desktop over the chat and composer.',
          },
        },
        {
          id: 'phone-control',
          flip: true,
          eyebrow: 'From your phone',
          title: 'Check in from your pocket, and step in when it needs you',
          text: 'The live screen pins to the top of the conversation on your phone, so you can follow every move. When you need to help, use direct touch or a trackpad, a full keyboard, and two-way clipboard.',
          points: [
            '<span><strong>Touch or trackpad.</strong> Tap big buttons, or move precisely for small menus.</span>',
            '<span><strong>Keyboard and shortcuts.</strong> Arrows, Cmd, Ctrl, Alt, and Shift that stay on.</span>',
            '<span><strong>Watching stays read-only.</strong> Viewing never wakes a stopped cloud machine.</span>',
          ],
          pic: {
            ...WATCHING_390,
            alt: 'Phone with the live desktop pinned above the chat, plus touch, trackpad, keyboard, and Take control.',
          },
        },
      ],
    },

    {
      type: 'tabs',
      id: 'everywhere-tabs',
      eyebrow: 'Wherever the work is',
      title:
        'On your machines, on headless servers, and on computers that aren’t yours',
      lede: 'Agents can use any computer you connect or, with permission, one you don’t own. No VNC servers, no open firewall ports.',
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
            crop: [700,  300,  1500,  1260],
            alt: 'Choosing which window or display to share on a connected machine.',
          },
        },
        {
          id: 'headless-linux',
          label: 'Headless Linux servers',
          icon: 'server',
          title: 'Give a headless server a desktop',
          text: 'Add a virtual display to any Linux server or VPS and your agents get a real desktop to work in, on demand. On shared servers, each person with Use access gets their own.',
          points: [
            '<span><strong>No VNC setup.</strong> One recipe from the Servers catalog.</span>',
            '<span><strong>Not a sandbox.</strong> Without separate OS users, desktops run as the owner.</span>',
          ],
          pic: { html: HEADLESS_HTML, ar: 1.2, w: 560 },
          cap: 'One server without a monitor, a desktop for each person.',
        },
        {
          id: 'os-permissions',
          label: 'Guided OS permissions',
          icon: 'check',
          title: 'Guided permissions, on the machine itself',
          text: 'Your operating system decides what Happier may see and use. If a permission is missing, Happier shows which one and opens the right settings page on that machine.',
          pic: {
            ...COMPUTER_OG,
            crop: [700,  300,  1500,  1260],
            alt: 'Let Claude use a window: MacBook Pro needs Screen Recording permission first, with Open System Settings.',
          },
        },
        {
          id: 'safe-stops',
          label: 'Safe hand-offs',
          icon: 'lock',
          title: 'A clean hand-off, every time',
          text: 'If Happier can’t confirm the agent has let go of the mouse and keyboard, nobody can use the window until the machine confirms. You always know whose turn it is.',
          pic: {
            ...COMPUTER_UN,
            crop: [1520,  700,  1340,  1140],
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
            crop: [1300,  700,  1560,  1080],
            alt: 'Warning that whole-window text was turned off automatically after a Blur mark was added.',
          },
        },
      ],
    },

    {
      type: 'spotlights',
      id: 'screen-capture',
      label: 'Show your agent what you see: capture, markup, and recording',
      items: [
        {
          id: 'capture-global',
          eyebrow: 'Screen capture',
          title: 'Show your agent any bug in one keystroke',
          text: 'Press ⇧⌘2 (or Ctrl+Shift+2) anywhere to grab a window or drag a region. Pick any session on any machine, then Send or add it to a draft.',
          points: [
            '<span><strong>Exact error text.</strong> Attach the window’s text so the agent quotes it word for word.</span>',
            '<span><strong>Several at once.</strong> Open multiple capture windows side by side.</span>',
            '<span><strong>macOS, Windows, and Linux.</strong> The same shortcut everywhere.</span>',
          ],
          pic: {
            ...CAPTURE_WINDOW,
            crop: [1300,  680,  1560,  1100],
            alt: 'Capture window with a marked-up screenshot, a session picker, Add to draft, and Send.',
          },
        },
        {
          id: 'annotator',
          flip: true,
          eyebrow: 'Markup',
          title: 'Point at the problem, and blur what’s private',
          text: 'Arrows, shapes, numbered steps, highlighter, text, crop, and blur. Blur is burned into the pixels on your device before anything is sent.',
          points: [
            '<span><strong>Everywhere in Happier.</strong> Captures, attachments, chat images, files, and Browser.</span>',
            '<span><strong>Apple Pencil ready.</strong> Smooth drawing on iPhone, iPad, and Android.</span>',
            '<span><strong>Agents mark up too.</strong> They can circle what they mean on a screenshot.</span>',
          ],
          pic: {
            ...ANNOTATOR_TOOLS,
            crop: [600,  160,  1760,  1360],
            alt: 'Markup tools with arrows, numbered steps, highlighter, crop, and privacy blur.',
          },
        },
        {
          id: 'recording',
          eyebrow: 'Recording',
          title: 'Record a silent clip and pin the moments that matter',
          text: 'Record any window or region, trim it, and pin key frames. Your agent gets annotated stills and a timeline; teammates get the full clip.',
          points: [
            '<span><strong>Silent by design.</strong> No microphone, no accidental audio.</span>',
            '<span><strong>Blur turns off video.</strong> Blurred frames never slip out in the raw clip.</span>',
          ],
          pic: {
            ...RECORDING_EDITOR,
            crop: [580,  140,  1760,  1640],
            alt: 'Recording editor with trim handles, pinned key frames, and markup on a paused frame.',
          },
        },
      ],
    },

    {
      type: 'seat',
      id: 'e2ee',
      eyebrow: 'End-to-end encrypted',
      title:
        'Your screen, your clicks, and your clipboard stay between your devices',
      lede: 'What the agent sees and does on your computer travels encrypted between your machine and your devices.',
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
      eyebrow: 'More in Computer Use',
      title: 'Small things that make it feel right',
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
      eyebrow: 'Under the hood',
      title:
        'Encrypted live streams, clear OS support, and shared controls',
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
            'Linux tested end to end; macOS and Windows in final hardware testing',
          body: 'Agent control of your computer is tested end to end on Linux, with macOS and Windows in final hardware testing for the 0.3 release. Screen capture, markup, and recording work on all three.',
          specs: [
            [
              'Agent control',
              'Linux (X11) tested; macOS and Windows in final testing; Wayland depends on your desktop',
            ],
            [
              'Capture & recording',
              'macOS 13+, Windows, Linux (GNOME Wayland & X11)',
            ],
            ['Markup', 'Desktop, iPhone, iPad, and Android'],
            ['Displays', 'Your main display or any single window'],
          ],
          pic: { html: MATRIX_HTML, ar: 1.15, w: 520 },
          cap: 'What works today, plainly.',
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
      eyebrow: 'Questions',
      title: 'Common questions',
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
          'Agent control of your computer is tested end to end on Linux, with macOS and Windows in final hardware testing for 0.3. Screen capture, markup, and recording work on macOS 13+, Windows, and Linux, with markup on iPhone, iPad, and Android.',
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
