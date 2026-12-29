// Browser preview, as a living diagram (R10-ROLLOUT-2). Research: lanes/features-d-hands-on.md § 2 Browser preview, with § 4
// Browser extensions and Local services as capability groups. Truth notes: a service the agent started shows in Local services
// and opens in the in-app Browser, also from a second device with preview access; the agent inspects and drives a supported
// page, with console and network diagnostics; you watch the managed Browser's live stream, take control and hand the same view
// back; Attach page sends a screenshot, the page or a selected element, and mark-up attaches a marked page. Lab screens
// (app-surfaces services O, browser A, H, N and Ap) are in assets/lab/browser, logged in assets/lab/MANIFEST.md.
const LAB = 'assets/lab/browser/';
const wide = (name, crop, spot, label) => ({ src: LAB + name, w: 1440, h: 940, crop, spot, label, lab: true });
const tall = (name, crop, spot, label) => ({ src: LAB + name, w: 390, h: 844, crop, spot, label, lab: true });

export default {
  kind: 'journey',
  title: 'It builds the page, then tests it. You point at what is&nbsp;wrong.',
  lede: 'Your agent starts the app, opens it in a Browser beside the session and tries it like a person would. You watch from anywhere, take a turn when you want, and send the exact screen back with your note.',
  docs: 'https://docs.happier.dev',

  /* Act 1 · understand it */
  model: {
    title: 'How a page gets checked',
    note: 'Five steps, about thirty seconds. Pick a step, or choose who drives the Browser.',
    disc: '0.3,0.97,1.3',
    narrow: { w: 360, h: 470 },
    modes: [{ id: 'auto', label: 'Claude drives' }, { id: 'ask', label: 'You take a turn' }],
    modeLabel: 'In the Browser',
    actors: {
      agent: { fig: 'mark:claude', size: 66, sizeN: 40, at: [170, 310], atN: [52, 275], label: 'Claude Code', sub: 'your session', subN: 'session' },
      server: { fig: 'icon:server', size: 54, sizeN: 34, at: [450, 96], atN: [180, 52], label: 'web', sub: 'localhost:5173', subN: ':5173' },
      browser: { fig: 'icon:browser', size: 76, sizeN: 46, at: [520, 340], atN: [180, 198], label: 'Browser', sub: 'Lumen · Sign in', subN: 'Sign in page', from: 1 },
      you: { fig: 'person:you@happier', size: 66, sizeN: 40, at: [850, 100], atN: [302, 52], label: 'You' },
      phone: { fig: 'icon:phone', size: 50, sizeN: 32, at: [850, 440], atN: [300, 290], label: 'Your phone', labelN: 'Phone', from: 2 },
    },
    links: {
      las: { a: 'agent', b: 'server', bend: -0.08, bendN: -0.12 },
      lsb: { a: 'server', b: 'browser', bend: 0.04 },
      lab: { a: 'agent', b: 'browser', bend: 0.06, bendN: -0.08 },
      lbp: { a: 'browser', b: 'phone', bend: 0.06, bendN: 0.3 },
      lyp: { a: 'you', b: 'phone', bend: -0.06, bendN: -0.08 },
    },
    steps: [
      { id: 'serve', label: 'Serve', icon: 'server', title: 'It starts the app',
        say: 'Claude starts the dev server on your MacBook Pro. It shows up in Local services with its address, so nobody hunts for a port.',
        focus: ['agent', 'server'],
        flows: [
          { link: 'las', dir: 1, kind: 'job', at: 0.2, dur: 1.3, label: 'yarn dev' },
          { link: 'las', dir: -1, kind: 'ok', at: 1.9 },
        ],
        states: [
          { at: 0.2, actor: 'agent', set: { chipN: '', chip: 'Working' } },
          { at: 1.7, actor: 'server', set: { chipN: '', chip: 'Running', tone: 'ok' } },
        ],
        shot: { lab: 'browser/local-services', size: [2882, 1880], crop: '2100,90,690,770', alt: 'Local services: web running at localhost:5173, Vite, started by Claude, with Copy address and Share a link; storybook detected.' },
        cap: 'Local services: what is running, and who started it.' },
      { id: 'test', label: 'Test', icon: 'pointer', title: 'It opens the page and tries it',
        say: 'It opens the sign-in page in a Browser beside the session and uses it like a person: types, clicks Sign in, and reads the console and network when something is off.',
        focus: ['agent', 'server', 'browser'],
        flows: [
          { link: 'lsb', dir: 1, kind: 'talk', at: 0.2, label: 'the page' },
          { link: 'lab', dir: 1, kind: 'fix', at: 1.0, dur: 1.3, label: 'click Sign in', side: -1, shift: -0.38 },
          { link: 'lab', dir: -1, kind: 'evidence', at: 2.6, dur: 1.2, label: 'console', shift: 0.3 },
        ],
        states: [
          { at: 1.0, actor: 'browser', set: { chip: 'Claude is browsing', chipN: 'Browsing' } },
          { at: 3.6, actor: 'agent', set: { chipN: '', chip: 'Found it' } },
        ],
        shot: { lab: 'browser/agent-browsing', size: [2880, 1880], crop: '900,700,1200,1170', alt: 'Lumen’s sign-in page in the Browser, Claude is browsing, clicking Sign in, with Take control.' },
        cap: 'Claude at work in the page, with Take control one press away.' },
      { id: 'watch', label: 'Watch', icon: 'phone', title: 'You watch it from anywhere',
        say: 'The same Browser follows you to your phone or another computer. You see the page Claude is using as it uses it.',
        focus: ['browser', 'phone', 'you'],
        flows: [
          { link: 'lbp', dir: 1, kind: 'talk', at: 0.2, dur: 1.4, label: 'live view' },
          { link: 'lbp', dir: 1, kind: 'talk', at: 1.5, dur: 1.4 },
          { link: 'lyp', dir: -1, kind: 'probe', at: 2.6 },
        ],
        states: [{ at: 1.2, actor: 'phone', set: { chipN: '', chip: 'Watching' } }],
        shot: { cap: 'browser.hero', crop: 'win', alt: 'The Fieldwork checkout open in the in-app Browser at northstar.example.test, with Attach page in the toolbar.' },
        cap: 'The page it built, open beside the session.',
        ask: {
          title: 'You take a turn',
          say: 'A step it should not do alone, like a real sign-in? Take control, finish it yourself, and hand the same page back. Claude waits until you do.',
          flows: [
            { link: 'lyp', dir: 1, kind: 'job', at: 0.2, label: 'Take control', side: -1 },
            { link: 'lbp', dir: -1, kind: 'fix', at: 1.2, dur: 1.3, label: 'your taps', side: -1 },
            { link: 'lab', dir: -1, kind: 'ok', at: 3.0, label: 'handed back' },
          ],
          states: [
            { at: 0.6, actor: 'agent', set: { chipN: '', chip: 'Paused' } },
            { at: 0.8, actor: 'browser', set: { chip: 'You have control', chipN: 'Yours' } },
            { at: 3.0, actor: 'browser', set: { chip: 'Claude is browsing', chipN: 'Browsing' } },
            { at: 3.4, actor: 'agent', set: { chipN: '', chip: 'Working' } },
          ],
          shot: { lab: 'browser/you-have-control', size: [2880, 1880], crop: '900,700,1200,1170', alt: 'You have control: Claude is paused until you hand back, over the filled-in Lumen sign-in.' },
          cap: 'You have control. Hand back and Claude picks up the same page.',
        } },
      { id: 'attach', label: 'Attach', icon: 'image', title: 'You point at what is wrong',
        say: 'Mark the button that does nothing and the field that loses focus, add a line, and attach. Claude gets the page itself, with your marks.',
        focus: ['you', 'phone', 'browser', 'agent'],
        flows: [
          { link: 'lbp', dir: -1, kind: 'talk', at: 0.2, label: 'two marks', side: -1 },
          { link: 'lab', dir: -1, kind: 'evidence', at: 1.6, dur: 1.4, label: 'page + note' },
        ],
        states: [
          { at: 0, actor: 'agent', set: { chipN: '', chip: 'Working' } },
          { at: 0, actor: 'browser', set: { chipN: '', chip: '' } },
          { at: 1.2, actor: 'phone', set: { chipN: '', chip: 'Attached' } },
        ],
        shot: { lab: 'browser/mark-up', size: [2882, 1880], crop: '930,720,1140,1100', alt: 'Marking up the sign-in page: Sign in marked 1 and Email marked 2, the note “The button does nothing on first click; the email field loses focus”, Attach.' },
        cap: 'Two marks and a note, attached to the next message.' },
      { id: 'fix', label: 'Fix', icon: 'check', title: 'It fixes it and checks again',
        say: 'Claude changes the code, reloads the page and tries the same steps. It tells you when the screen you marked works.',
        focus: ['agent', 'server', 'browser', 'phone'],
        flows: [
          { link: 'las', dir: 1, kind: 'fix', at: 0.2, label: 'the fix' },
          { link: 'lab', dir: 1, kind: 'probe', at: 1.4, label: 'tries again', side: -1 },
          { link: 'lab', dir: -1, kind: 'ok', at: 2.5 },
          { link: 'lbp', dir: 1, kind: 'talk', at: 3.2, label: 'fixed' },
        ],
        states: [
          { at: 0, actor: 'phone', set: { chipN: '', chip: '' } },
          { at: 2.8, actor: 'browser', set: { chipN: '', chip: 'Works', tone: 'ok' } },
          { at: 3.0, actor: 'agent', set: { chipN: '', chip: 'Done' } },
          { at: 4.2, actor: 'phone', set: { chipN: '', chip: 'Notified' } },
        ],
        shot: { cap: 'browser.session', crop: '1160,880,1310,740', alt: 'The checkout polish session: the agent checks the spacing and the payment action in the live preview, and the checkout page is attached to the next message.' },
        cap: 'It checks in the live preview; the page you attached rides along.' },
    ],
  },
  recap: 'In one breath: your agent starts the app, opens it beside the session and tries it itself. <span>You watch from anywhere, take a turn when you want, and send the exact screen back with your marks.</span>',

  /* Act 2 · watch it happen once (the app-surfaces Browser and Services labs: one sign-in page) */
  story: {
    kicker: 'One page, start to finish',
    title: 'Lumen’s sign-in page, tested before you look',
    note: 'The app and the people are made up. Every screen is the app’s own design.',
    beats: [
      { time: '14:20', station: 'Serve', title: 'It starts the dev server.',
        line: 'Claude runs the app on your MacBook Pro. It appears in Local services as web, at localhost:5173, started by Claude.',
        desk: wide('local-services', [1030, 10, 410, 560], [1052, 180, 336, 48], 'Started by Claude'),
        phone: null },
      { time: '14:21', station: 'Test', title: 'It tries the page itself.',
        line: 'It opens the sign-in page beside the session, fills it in and presses Sign in, the way a person would.',
        desk: wide('agent-browsing', [448, 330, 600, 600], [580, 866, 336, 58], 'Claude is browsing'),
        phone: tall('agent-browsing-390', [0, 40, 390, 790], [10, 628, 370, 46], 'Claude is browsing') },
      { time: '14:24', station: 'Your turn', title: 'You take a turn.',
        line: 'You want to try the real account yourself, so you take control, sign in, and hand the same page back.',
        desk: wide('you-have-control', [448, 330, 600, 600], [548, 864, 392, 58], 'Hand back'),
        phone: null },
      { time: '14:26', station: 'Attach', title: 'You point at what is wrong.',
        line: 'Two marks and one line: the button does nothing on the first click, and the email field loses focus. Attach, and Claude has the exact screen.',
        desk: wide('mark-up', [470, 360, 570, 560], [486, 726, 524, 190], 'Your note, attached'),
        phone: null },
    ],
  },

  /* Act 3 · make it yours */
  choose: {
    title: 'What it opens, where you look, and who drives.',
    lead: 'app',
    questions: [
      { key: 'app', q: 'What is it working on?', fact: 'Opens', options: [
        { id: 'web', label: 'A web app', value: 'Your app', icon: 'browser', name: 'web', state: 'Running', tone: '', line: '· localhost:5173 · Vite, started by Claude' },
        { id: 'stories', label: 'A component library', value: 'Your components', icon: 'apps', name: 'storybook', state: 'Running', tone: '', line: '· localhost:6006 · detected on the machine' },
        { id: 'docs', label: 'A docs site', value: 'Your docs', icon: 'file', name: 'docs', state: 'Ready to start', tone: '', line: '· yarn docs:dev, in a new terminal tab' },
      ] },
      { key: 'where', q: 'Where will you look?', fact: 'You look on', options: [
        { id: 'desk', label: 'Beside the session', value: 'Beside the session', icon: 'devices' },
        { id: 'phone', label: 'My phone', value: 'Your phone', icon: 'phone' },
        { id: 'team', label: 'A teammate’s screen', value: 'A teammate with Steer', icon: 'team' },
      ] },
      { key: 'drive', q: 'Who drives the Browser?', fact: 'Drives', options: [
        { id: 'auto', label: 'Claude, on its own', value: 'Claude', icon: 'agent', mode: 'auto', say: 'It tests the page itself and tells you what it found.' },
        { id: 'ask', label: 'I take a turn', value: 'You, then Claude', icon: 'pointer', mode: 'ask', say: 'Take control for a step, then hand the same page back.' },
      ] },
    ],
    card: { kind: 'case', label: 'Your preview', cta: 'See it in the diagram' },
  },

  /* The practical parts */
  caps: {
    title: 'Everything in Browser preview',
    lede: 'Point at one to see where it lives in the diagram.',
    groups: [
      { title: 'In the Browser', items: [
        { t: 'Watch it work', d: 'A live stream of the session’s managed Browser.', icon: 'browser', lights: ['browser', 'phone'] },
        { t: 'Take control', d: 'Drive the same view, then hand it back to the agent.', icon: 'pointer', lights: ['you', 'phone', 'browser'] },
        { t: 'Attach page', d: 'A screenshot, the page or a selected element, with your note.', icon: 'image', lights: ['browser', 'agent'] },
        { t: 'Mark it up', d: 'Draw on a supported page and attach the result.', icon: 'palette', lights: ['phone', 'browser'] },
        { t: 'Diagnostics', d: 'Console and network activity for the page you are on.', icon: 'search', lights: ['browser', 'agent'] },
        { t: 'Device presets', d: 'Check the layout at phone and tablet sizes.', icon: 'devices', lights: ['browser'] },
        { t: 'Bring your sign-ins', d: 'Import selected sign-ins into a Browser profile, with cookie and passkey choices.', icon: 'key', lights: ['browser'] },
        { t: 'Share the Browser', d: 'View watches, Steer drives. Saved profiles stay with their owner.', icon: 'team', lights: ['browser', 'phone'] },
        { t: 'Private fields', d: 'Fill a verified sign-in field through an approval, kept out of the chat.', icon: 'lock', lights: ['you', 'browser'] },
      ] },
      { title: 'Local services', items: [
        { t: 'From the session', d: 'Open a running address without hunting for the port.', icon: 'server', lights: ['server', 'browser'] },
        { t: 'From another device', d: 'Your phone or laptop opens the same preview when you have preview access.', icon: 'phone', lights: ['server', 'phone'] },
        { t: 'Started by Happier', d: 'Services Happier started or declared open at the port they actually bound.', icon: 'check', lights: ['agent', 'server'] },
        { t: 'From the terminal', d: 'The address a dev server prints opens straight into the Browser.', icon: 'terminal', lights: ['server', 'browser'] },
      ] },
      { title: 'Browser extensions', items: [
        { t: 'Find them in the Store', d: 'Browse featured picks, collections, and categories. Search the Chrome Web Store or paste a link or ID.', icon: 'apps', lights: ['browser'] },
        { t: 'Your own extension', d: 'Load an unpacked folder from the machine and check its options in place.', icon: 'folder', lights: ['browser'] },
        { t: 'Know what it can reach', d: 'Review permissions and website access before an install, and when an update asks for more.', icon: 'lock', lights: ['you', 'browser'] },
        { t: 'Lives with the profile', d: 'Choose the machine and saved profile that own it, and open its popup inside the Browser.', icon: 'browser', lights: ['browser'] },
      ] },
    ],
  },
  works: {
    title: 'Opens what you run',
    lede: 'The services your project starts, the tools you test with, on every device you use.',
    center: 'browser',
    items: [{ icon: 'server', label: 'Local services' }, { icon: 'terminal', label: 'Terminal addresses' }, { icon: 'apps', label: 'Chrome Web Store' }, { icon: 'folder', label: 'Unpacked extensions' }, { icon: 'key', label: 'Saved Browser profiles' }, { icon: 'phone', label: 'Your phone' }],
  },
  cta: {
    title: 'See the next change before it&nbsp;ships.',
    text: 'Install Happier, ask your agent to start the app, and open it from Local services. Then attach what you see to your next message.',
    gather: ['agent', 'server', 'browser', 'phone', 'you'],
  },
};
