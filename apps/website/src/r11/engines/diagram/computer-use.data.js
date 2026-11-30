// Computer use, as a living diagram (R10-ROLLOUT-2). Research: lanes/features-d-hands-on.md § 1 Computer use and remote control,
// with § 6 Screen capture as a capability group. Truth notes: the agent observes the window or display you picked (screenshots,
// and accessibility elements where the driver supplies them) and, with input access, clicks and types in it, including apps
// outside the browser; you watch the live picture from a phone, desktop or browser, take control and hand it back. Asking before
// each click and keystroke is the lab's per-session choice (app-surfaces computer CS/TP), shown as the second path. Lab screens
// (app-surfaces computer TP, LV, CS, K and LVp; screen-capture cw-S) are in assets/lab/computer-use, logged in assets/lab/MANIFEST.md.
const LAB = 'assets/lab/computer-use/';
const wide = (name, crop, spot, label) => ({ src: LAB + name, w: 1440, h: 940, crop, spot, label, lab: true });
const tall = (name, crop, spot, label) => ({ src: LAB + name, w: 390, h: 844, crop, spot, label, lab: true });

export default {
  kind: 'journey',
  title: 'Your agent drives a real desktop. You take over from your&nbsp;phone.',
  lede: 'Lend your agent one app window or a whole display. It looks and clicks on its own, in any app, while you watch the live picture from anywhere and take control for the one step that needs a person.',
  docs: 'https://docs.happier.dev',

  /* Act 1 · understand it */
  model: {
    title: 'How your agent uses a computer',
    note: 'Five steps, about thirty seconds. Pick a step, or choose when it should ask before it clicks.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 460 },
    modes: [{ id: 'auto', label: 'On its own' }, { id: 'ask', label: 'Before each click' }],
    modeLabel: 'When it clicks and types',
    actors: {
      agent: { fig: 'mark:claude', size: 66, sizeN: 40, at: [180, 300], atN: [58, 228], label: 'Claude Code', sub: 'your session', subN: 'session' },
      win: { fig: 'icon:apps', size: 72, sizeN: 44, at: [510, 220], atN: [180, 130], label: 'Safari', sub: 'Sign in to Lumen', subN: 'one window' },
      mac: { fig: 'icon:machines', size: 56, sizeN: 34, at: [510, 490], atN: [180, 352], label: 'MacBook Pro', sub: 'its real desktop', subN: 'desktop' },
      you: { fig: 'person:you@happier', size: 66, sizeN: 40, at: [835, 92], atN: [302, 52], label: 'You' },
      phone: { fig: 'icon:phone', size: 50, sizeN: 32, at: [835, 360], atN: [302, 262], label: 'Your phone', labelN: 'Phone', from: 2 },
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
      { id: 'window', label: 'Window', icon: 'pointer', title: 'It asks for one window',
        say: 'To check the sign-in, Claude needs Safari on your MacBook Pro. You pick that window, or a whole display, and let it see it or also click and type in it.',
        focus: ['agent', 'win', 'you', 'mac'],
        flows: [
          { link: 'lyw', dir: -1, kind: 'talk', at: 0.2, dur: 1.3, label: 'which window?', side: -1, shift: 0.28 },
          { link: 'lyw', dir: 1, kind: 'ok', at: 1.9, label: 'see and use', side: 1, shift: -0.3 },
          { link: 'lwm', dir: -1, kind: 'probe', at: 2.4 },
        ],
        states: [{ at: 3.0, actor: 'win', set: { chip: 'Shared with Claude', chipN: 'Shared' } }],
        shot: { lab: 'computer-use/choose-window', size: [2880, 1880], crop: '740,350,1400,1180', alt: 'Let Claude use a window: Safari, Simulator, Figma or Terminal, or a whole display, with See it or See and use it.' },
        cap: 'Pick a window or a display, and how much it may do there.' },
      { id: 'look', label: 'Look', icon: 'search', title: 'It looks at the screen',
        say: 'Claude takes a screenshot of the window, and reads its buttons and fields where the app exposes them, so it knows what is really on screen.',
        focus: ['agent', 'win'],
        flows: [
          { link: 'law', dir: -1, kind: 'evidence', at: 0.3, dur: 1.3, label: 'a screenshot', shift: -0.3 },
          { link: 'law', dir: -1, kind: 'evidence', at: 1.4, dur: 1.2 },
        ],
        states: [{ at: 0.2, actor: 'agent', set: { chipN: '', chip: 'Looking' } }],
        shot: { lab: 'computer-use/watching', size: [2880, 1880], crop: '1070,80,1700,860', alt: 'The session lists each step: shared Sign in to Lumen, took a screenshot of Safari, clicked Email, typed into Email and Password, clicking Sign in.', narrow: { crop: '1070,80,1150,860' } },
        cap: 'Every look and every click is a step in the session.' },
      { id: 'act', label: 'Act', icon: 'pointer', title: 'It clicks and types on its own',
        say: 'It clicks Email, types the test account and presses Sign in, working the real app the way a person would. Native apps work too, not only web pages.',
        focus: ['agent', 'win', 'mac'],
        flows: [
          { link: 'law', dir: 1, kind: 'fix', at: 0.2, dur: 1.2, label: 'click, type', shift: -0.3 },
          { link: 'lwm', dir: 1, kind: 'job', at: 1.4 },
          { link: 'law', dir: -1, kind: 'evidence', at: 2.5 },
          { link: 'law', dir: 1, kind: 'fix', at: 3.4 },
        ],
        states: [
          { at: 0.2, actor: 'agent', set: { chipN: '', chip: 'Working' } },
          { at: 1.3, actor: 'win', set: { chip: 'Claude is using it', chipN: 'In use' } },
        ],
        shot: { cap: 'computer.hero', crop: 'win', alt: 'A desktop window, the Fieldwork checkout, under remote control: Claude can use Fieldwork, with Take control.' },
        cap: 'Any app on the machine: here a checkout in a desktop window.',
        ask: {
          title: 'It asks before each click, if you prefer',
          say: 'You set this session to ask first, so every click and keystroke waits for you. The ask reaches your phone with the button it means; Allow and it presses it.',
          flows: [
            { link: 'lap', dir: 1, kind: 'alert', at: 0.3, dur: 1.3, label: 'click Sign in?' },
            { link: 'lap', dir: -1, kind: 'ok', at: 2.2, label: 'Allow', shift: 0.3 },
            { link: 'law', dir: 1, kind: 'fix', at: 3.2, label: 'click', shift: -0.3 },
          ],
          states: [
            { at: 0.2, actor: 'agent', set: { chip: 'Waiting for you', chipN: 'Waiting', tone: 'need' } },
            { at: 1.5, actor: 'phone', set: { chip: 'Click Sign in?', chipN: 'Allow?', tone: 'need' } },
            { at: 2.6, actor: 'phone', set: { chipN: '', chip: 'Allowed', tone: '' } },
            { at: 2.6, actor: 'agent', set: { chipN: '', chip: 'Working', tone: '' } },
            { at: 3.5, actor: 'win', set: { chip: 'Claude is using it', chipN: 'In use' } },
          ],
          shot: { lab: 'computer-use/first-ask', size: [2880, 1880], crop: '1080,470,1290,650', alt: 'Click Sign in in Safari? The button it means, with Allow and Deny. Claude asks before each click and keystroke, Change.' },
          cap: 'The ask shows the exact button. “Asks before each click” is your setting.',
        } },
      { id: 'watch', label: 'Watch', icon: 'phone', title: 'You watch from your phone',
        say: 'The live picture follows you to your phone, your desktop or a browser. You see what Claude sees, as it happens, wherever you are.',
        focus: ['win', 'phone', 'you', 'agent'],
        flows: [
          { link: 'lwp', dir: 1, kind: 'talk', at: 0.2, dur: 1.4, label: 'live picture' },
          { link: 'lwp', dir: 1, kind: 'talk', at: 1.5, dur: 1.4 },
          { link: 'lyp', dir: -1, kind: 'probe', at: 2.4 },
        ],
        states: [
          { at: 0, actor: 'agent', set: { chipN: '', chip: 'Working', tone: '' } },
          { at: 1.2, actor: 'phone', set: { chipN: '', chip: 'Watching', tone: '' } },
        ],
        shot: { phone: 'computer.hero-phone', alt: 'Computer on a phone: the Fieldwork checkout on a MacBook Pro, touch and trackpad controls, Claude can use Fieldwork, Take control.' },
        cap: 'The same window on a phone, with touch, trackpad and a keyboard.' },
      { id: 'control', label: 'Control', icon: 'pointer', title: 'Take control, then hand it back',
        say: 'Something only you should click? Press Take control. Claude lets go of the mouse and keyboard, you finish the step by touch, then hand it back and it carries on.',
        focus: ['you', 'phone', 'win', 'agent'],
        flows: [
          { link: 'lyp', dir: 1, kind: 'job', at: 0.2, label: 'Take control', side: -1 },
          { link: 'lwp', dir: -1, kind: 'fix', at: 1.4, dur: 1.2, label: 'your taps', side: -1, shift: -0.1 },
          { link: 'law', dir: -1, kind: 'ok', at: 3.0, label: 'handed back', shift: -0.3 },
        ],
        states: [
          { at: 0.6, actor: 'agent', set: { chipN: '', chip: 'Paused', tone: '' } },
          { at: 0.8, actor: 'phone', set: { chip: 'You have control', chipN: 'Your turn' } },
          { at: 3.0, actor: 'phone', set: { chipN: '', chip: 'Watching' } },
          { at: 3.6, actor: 'agent', set: { chipN: '', chip: 'Working' } },
        ],
        shot: { lab: 'computer-use/take-control', size: [2880, 1880], crop: '1580,1000,1200,850', alt: 'Stopping Claude: releasing the mouse and keyboard on the MacBook Pro, over the Lumen sign-in.' },
        cap: 'Take control: Claude lets go of the mouse and keyboard first.' },
    ],
  },
  recap: 'In one breath: you lend your agent one window or a whole display. <span>It looks and clicks on its own, asks before each click if you prefer, and you watch from your phone and take control whenever you want.</span>',

  /* Act 2 · watch it happen once (the app-surfaces Computer lab: one sign-in check, start to finish) */
  story: {
    kicker: 'One sign-in check, start to finish',
    title: 'Lumen’s sign-in, checked in Safari',
    note: 'The app and the people are made up. Every screen is the app’s own design.',
    beats: [
      { time: '10:02', station: 'Window', title: 'Claude asks for one window.',
        line: 'The check needs Safari on your MacBook Pro. You pick that window and let Claude see and use it, nothing else on the screen.',
        desk: wide('choose-window', [370, 175, 700, 590], [398, 288, 158, 132], 'One window'),
        phone: null },
      { time: '10:03', station: 'Signs in', title: 'It signs in on its own.',
        line: 'A screenshot, a click on Email, the test account typed in, then Sign in. Each step lands in the session as it happens.',
        desk: wide('watching', [535, 40, 850, 430], [548, 243, 240, 160], 'What it did'),
        phone: tall('watching-390', [0, 40, 390, 790], [10, 682, 370, 48], 'Claude is using Safari') },
      { time: '10:04', station: 'Watch', title: 'You follow along from your phone.',
        line: 'The live picture is on your phone while you are away from the desk, with Take control one tap away.',
        desk: tall('watching-390', [0, 300, 390, 520], [242, 686, 136, 42], 'Take control'),
        phone: null },
      { time: '10:05', station: 'Your turn', title: 'You take over for one step.',
        line: 'You press Take control. Claude lets go of the mouse and keyboard, you finish the step yourself, then hand it back.',
        desk: wide('take-control', [792, 470, 596, 460], [890, 852, 392, 56], 'Claude lets go'),
        phone: null },
    ],
  },

  /* Act 3 · make it yours */
  choose: {
    title: 'What it may use, where you watch, and when it asks.',
    lead: 'what',
    questions: [
      { key: 'what', q: 'What should it use?', fact: 'Uses', options: [
        { id: 'window', label: 'One app window', value: 'One window', icon: 'apps', name: 'Safari', state: 'See and use', tone: '', line: '· Sign in to Lumen, on your MacBook Pro' },
        { id: 'display', label: 'A whole display', value: 'A display', icon: 'devices', name: 'Built-in display', state: 'See and use', tone: '', line: '· every app on your MacBook Pro' },
        { id: 'vm', label: 'A Linux VM', value: 'A virtual desktop', icon: 'server', name: 'build-vm', state: 'Virtual desktop', tone: '', line: '· made on demand for a headless Linux machine' },
      ] },
      { key: 'where', q: 'Where will you watch?', fact: 'You watch on', options: [
        { id: 'phone', label: 'My phone', value: 'Your phone', icon: 'phone' },
        { id: 'desk', label: 'The desktop app', value: 'The desktop app', icon: 'devices' },
        { id: 'web', label: 'A browser', value: 'The web app', icon: 'browser' },
      ] },
      { key: 'acts', q: 'When it clicks and types?', fact: 'Clicks', options: [
        { id: 'auto', label: 'On its own', value: 'On its own', icon: 'agent', mode: 'auto', say: 'It works in what you shared on its own. Take control whenever you want.' },
        { id: 'ask', label: 'Ask before each click', value: 'After your Allow', icon: 'bell', mode: 'ask', say: 'Every click and keystroke waits for your Allow, with the button it means.' },
      ] },
    ],
    card: { kind: 'case', label: 'What you lend it', cta: 'See it in the diagram' },
  },

  /* The practical parts */
  caps: {
    title: 'Everything in Computer use',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'Watching and driving', items: [
        { t: 'Any desktop app', d: 'A window or the whole display, inside the browser or out.', icon: 'apps', lights: ['win', 'mac'] },
        { t: 'See it, or see and use it', d: 'Choose for each session whether it only looks or also clicks and types.', icon: 'lock', lights: ['you', 'win'] },
        { t: 'Sees what you see', d: 'Screenshots, plus buttons and fields where the app exposes them.', icon: 'search', lights: ['agent', 'win'] },
        { t: 'Take control, hand back', d: 'Step in for one click, then give it back to the agent.', icon: 'pointer', lights: ['you', 'phone', 'agent'] },
        { t: 'Made for a phone', d: 'Direct touch or trackpad, modifiers, arrows and a soft keyboard.', icon: 'phone', lights: ['phone'] },
      ] },
      { title: 'Where it runs', items: [
        { t: 'Straight from a machine', d: 'Open Computer on any connected machine, no session needed.', icon: 'machines', lights: ['mac', 'you'] },
        { t: 'Headless Linux', d: 'A managed virtual desktop, made on demand.', icon: 'server', lights: ['mac'] },
        { t: 'Bot desktops', d: 'A guest gets a desktop of their own on a provisioned Linux machine.', icon: 'bot', lights: ['mac', 'win'] },
        { t: 'Shared sessions', d: 'Teammates who manage the machine open the same Computer view.', icon: 'team', lights: ['win', 'phone'] },
        { t: 'Recordings', d: 'Record a session’s Computer view and play it back later.', icon: 'clock', lights: ['win'] },
      ] },
      { title: 'Screen capture', proof: { pic: { lab: 'computer-use/capture-window', size: [2880, 1880], crop: '1300,700,1540,1080', alt: 'The Capture window over a checkout: the cut-off total marked 1 and 2, a note, the session Fix checkout total clipping, Add to draft and Send.' } }, items: [
        { t: 'Capture anything', d: 'A window or a region, from a shortcut, the tray or the attach menu.', icon: 'capture', lights: ['mac'] },
        { t: 'Mark it up', d: 'Arrows, crop and blur, burned into the image before it leaves.', icon: 'palette', lights: ['you'] },
        { t: 'Send it where it belongs', d: 'Pick the session and add a note, or add it to the draft.', icon: 'chat', lights: ['you', 'agent'] },
        { t: 'Record a clip', d: 'A silent recording you trim, with pinned key frames and timestamped notes.', icon: 'image', lights: ['mac', 'agent'] },
        { t: 'Recent captures', d: 'Every capture stays in a local library to reopen.', icon: 'folder', lights: ['you'] },
      ] },
    ],
  },
  works: {
    title: 'Open it from anywhere',
    lede: 'The same live picture on every device you use, from any machine you connect.',
    center: 'win',
    items: [{ icon: 'phone', label: 'iPhone and Android' }, { icon: 'devices', label: 'Desktop app' }, { icon: 'browser', label: 'Web app' }, { icon: 'machines', label: 'Your computers' }, { icon: 'server', label: 'VMs and headless Linux' }],
  },
  cta: {
    title: 'Lend your agent a hand, from&nbsp;anywhere.',
    text: 'Install Happier on the machine, share one window with your next session, and keep the live picture on your phone.',
    gather: ['agent', 'win', 'mac', 'phone', 'you'],
  },
};
