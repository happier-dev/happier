// Browser: one browser that you and your agents share, beside the conversation. Live scenes (../scenes/browser) open the chapters; what
// else is true stands under them as short facts, and the app's own panels are in the tabs.
//
// What the page may say: the managed browser is a verified Chrome with no open debug port; private previews reach your own devices; the
// extension works in the Session's tab group or a tab you attach; password fill pauses every view; recordings are silent; Safari sign-ins
// can't be imported; shared Sessions get the Session's own browser, never a saved profile. Styles: /features/browser.
import R10_BROWSER from '../engines/diagram/browser.data.js';
import * as accordion from '../scenes/browser/accordion.js';
import * as desk from '../scenes/browser/desk.js';
import * as fog from '../scenes/browser/fog.js';
import * as frog from '../scenes/browser/frog.js';
import * as movie from '../scenes/browser/movie.js';
import * as pin from '../scenes/browser/pin.js';
import * as robot from '../scenes/browser/robot.js';
import * as telescope from '../scenes/browser/telescope.js';
import * as xray from '../scenes/browser/xray.js';
import { facts } from '../scenes/markup.js';
import { head as auiHead, say as auiSay, ok as auiOk, row as auiRow, group as auiGroup, toggle as auiToggle, btn as auiBtn, masked as auiMasked, icon as auiIcon, pop as auiPop } from '../engines/aui.js';

const AGENT_BROWSING = { lab: 'browser/agent-browsing', size: [2880, 1880] };
const MARK_UP = { lab: 'browser/mark-up', size: [2882, 1880] };

// Round 11's own 2x WebP exports in r11/media/browser/ (sidebar with personal draft cropped out cleanly).
const BROWSER_QUIET = { r11: 'browser/browser-quiet', size: [1880, 1804] };
const BROWSER_STATES = { r11: 'browser/browser-states', size: [2882, 2360] };
const SERVICES_SHARE = { r11: 'browser/services-share', size: [2882, 1174] };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/* ── App recreations for the power tools (strings from the real components' en translations). ───────────────────────── */
// DevTools drawer (components/browser/diagnostics/BrowserDiagnosticsDrawer): section tabs, the Network list, Attach to chat.
const NET_ROWS = [
  ['POST', '/api/checkout', '500', '212 ms', '1.4 kB', true],
  ['GET', '/api/cart', '200', '38 ms', '3.1 kB'],
  ['GET', '/assets/index-4f2a.js', '200', '12 ms', '88 kB'],
  ['GET', '/fonts/inter-var.woff2', '200', '9 ms', '310 kB'],
];
const DEVTOOLS_SHEET = `<div class="aui br-dev">
  <div class="br-dev__bar">${auiIcon('globe', 14)}<span class="br-url">localhost:5173/checkout</span><span class="br-dev__t">DevTools</span></div>
  <div class="br-dev__tabs">${['Console', 'Network', 'Elements', 'Storage', 'Performance', 'Info'].map((t) => `<span${t === 'Network' ? ' data-on' : ''}>${t}${t === 'Console' ? '<i>2</i>' : ''}</span>`).join('')}</div>
  <ul class="br-net">${NET_ROWS.map(([m, p, s, t, z, bad]) => `<li${bad ? ' data-bad' : ''}><b>${m}</b><span class="br-net__p">${esc(p)}</span><span class="br-net__s">${s}</span><span>${t}</span><span>${z}</span></li>`).join('')}</ul>
  <div class="br-dev__detail">
    <p class="br-dev__dt">POST /api/checkout <span>500 Internal Server Error</span></p>
    <p class="br-dev__err">TypeError: Cannot read properties of undefined (reading 'total') <small>cart-summary.tsx:42</small></p>
  </div>
  <div class="br-dev__foot"><span class="br-dev__eval">${auiIcon('terminal', 14)}<code>document.querySelectorAll('[data-test=line-item]').length</code><b>3</b></span>${auiBtn('Attach to chat', 'primary')}</div>
</div>`;

// Import sign-ins sheet (components/browser/profile/BrowserLoginImportSheet).
const IMPORT_SHEET = `<div class="aui br-sheet"><div class="aui-body">
  <div class="br-sheet__h"><b>Import sign-ins</b><small>Bring cookies or passkeys into this browser so pages open already signed in.</small></div>
  <div class="br-seg"><span data-on>Cookies</span><span>Passkeys</span></div>
  ${auiGroup({ title: 'From', desc: 'A browser profile on one of your Machines. Only the sites you list are read.', rows: [auiRow({ g: 'globe', title: 'Chrome · Work profile', sub: 'MacBook Pro', chev: true })] })}
  ${auiGroup({ title: 'Sites', desc: 'Only cookies for these sites are copied.', rows: [auiRow({ title: 'github.com', right: auiIcon('check', 15) }), auiRow({ title: 'staging.lumen.dev', right: auiIcon('check', 15) }), auiRow({ g: 'plus', title: 'Add site' })] })}
  ${auiGroup({ rows: [auiRow({ title: 'Into', meta: 'Testing on build-box' })] })}
  <div class="aui-acts">${auiBtn('Cancel', 'text')}${auiBtn('Import', 'primary')}</div>
</div></div>`;

// Credential approval (components/approvals/ConfidentialSecretApproval), asked by the agent from the managed browser.
const FILL_SHEET = `<div class="aui br-cred">
  ${auiHead({ mark: 'm:claude', title: 'Test the checkout sign-in', sub: 'lumen · managed browser', pill: { tone: 'needs', text: 'Needs you' } })}
  <div class="br-cred__feed">${auiSay('The staging login needs a password. I asked you to fill it, so I never see it.')}</div>
  <div class="br-cred__sheet">
    <p class="br-cred__t">Credential</p>
    <p class="br-cred__d">Type it for this exact field, or use a Saved Secret. The model never has to read or store this credential.</p>
    <ul class="aui-group__sheet">
      ${auiRow({ title: 'Target', sub: 'staging.lumen.dev · Password field' })}
      ${auiRow({ title: 'Value', right: auiMasked(12) })}
      ${auiRow({ g: 'key', title: 'Use a Saved Secret', sub: 'Lumen staging login', chev: true })}
      ${auiRow({ title: 'Save for next time', right: auiToggle(false) })}
    </ul>
    <div class="aui-acts">${auiBtn('Cancel', 'text')}${auiBtn('Approve, enter and press Sign in', 'primary')}</div>
  </div>
  <div class="br-cred__feed br-cred__feed--after">${auiSay(`${auiOk('Credential entered')} Signed in, continuing the checkout test.`)}</div>
</div>`;

// A profile's Extensions section (BrowserProfileExtensionsSection) and the viewport menu (BrowserViewportPicker).
const EXT_SHEET = `<div class="aui br-sheet"><div class="aui-body">
  ${auiGroup({
    title: 'Extensions',
    desc: 'Turn extensions on or off for this profile. Changes apply when it restarts.',
    rows: [
      auiRow({ g: 'layers', title: 'React Developer Tools', sub: 'Chrome Web Store', right: auiToggle(true) }),
      auiRow({ g: 'layers', title: 'axe DevTools', sub: 'Chrome Web Store', right: auiToggle(true) }),
      auiRow({ g: 'folder', title: 'Lumen helper', sub: 'Unpacked · ~/code/lumen-ext', meta: 'Restart to apply', right: auiToggle(true) }),
    ],
  })}
  <div class="br-sheet__acts">${auiBtn('Browse the Store')}${auiBtn('Add from a Chrome Web Store link')}</div>
  ${auiGroup({ title: 'Review extension permissions', rows: [auiRow({ g: 'globe', title: 'Read and change your data on these sites', sub: 'localhost · staging.lumen.dev' }), auiRow({ g: 'layers', title: 'Store extension data' })] })}
</div></div>`;
const VIEWPORT_POP = auiPop([
  { label: 'Fit viewer', on: true },
  { label: 'Pixel 7', meta: '412 × 839' },
  { label: 'Galaxy S5', meta: '360 × 640' },
  { label: 'Galaxy Tab S4', meta: '712 × 1138' },
  { label: 'MacBook Air 13"', meta: '1280 × 800' },
  { label: 'Full HD display', meta: '1920 × 1080' },
], 'class="br-vp"');
const EXT_PANEL = `<div class="br-pair">${EXT_SHEET}<div class="aui br-pair__pop"><p class="br-pair__l">${auiIcon('phone', 14)}Test a device size</p>${VIEWPORT_POP}</div></div>`;

// Share a dev server: audience, route, lifetime, then the active link and its Stop action.
const SHARE_SHEET = `<div class="aui br-sheet"><div class="aui-body">
  <div class="br-sheet__h"><b>Share web</b><small>localhost:5173 · Vite on MacBook Pro</small></div>
  <div class="aui-group"><p class="aui-group__t">Who can open it</p>
    <div class="br-seg"><span>People you choose</span><span data-on>Anyone with the link</span></div></div>
  ${auiGroup({
    desc: 'The tunnel ends when you stop sharing.',
    rows: [
      auiRow({ g: 'globe', title: 'Your Happier Home', sub: 'No public address, so Happier opens a quick tunnel for it', right: auiIcon('check', 15) }),
      auiRow({ title: 'Lifetime', meta: 'While it runs', chev: true }),
    ],
  })}
  ${auiGroup({ title: 'Live now', rows: [auiRow({ g: 'globe', title: 'quiet-river.trycloudflare.com', sub: 'Ready · expires in 58 min', right: auiBtn('Stop', 'danger') })] })}
</div></div>`;

/* ── 3. Living Diagram: Claude Drives / You Take a Turn (5 steps, verbatim from copy/browser.md) ──────────────────────── */
const DIAGRAM_STEPS = {
  serve: {
    label: 'Start the dev server',
    title: 'Start the dev server',
    say: 'Your agent starts Vite on localhost:5173. Local Services discovers it automatically and opens a private, zero-port-forwarding preview.',
    shot: { lab: 'browser/local-services', size: [2882, 1880], crop: '2100,90,690,770', mcrop: [2100, 290, 690, 431], alt: 'Local Services showing web running on localhost:5173 via Vite, started by Claude, alongside detected storybook.' },
    cap: 'Local Services discovers Vite on localhost:5173 automatically.',
  },
  test: {
    label: 'Agent tests it',
    title: 'Your agent tests the page',
    say: 'The agent drives its own verified Chrome browser, reading buttons and forms by name along with redacted console and network summaries.',
    shot: { lab: 'browser/agent-browsing', size: [2880, 1880], crop: '900,700,1200,1170', mcrop: [950, 1178, 1056, 660], alt: 'Managed Chromium running Lumen Sign in while Claude is browsing and clicking Sign in, with Take control ready.' },
    cap: 'Its own verified Chrome, driven privately with no open debug ports.',
  },
  watch: {
    label: 'Watch or Take control',
    title: 'Watch or Take control',
    say: 'Watch the agent’s cursor live on desktop or phone. Take control pauses it cleanly and notes if its last click may have landed.',
    shot: { lab: 'browser/you-have-control', size: [2880, 1880], crop: '900,700,1200,1170', mcrop: [950, 1178, 1056, 660], alt: 'You have control banner with Claude paused until you tap Hand back over the Lumen sign-in page.' },
    cap: 'Tap Take control to pause the agent cleanly, then Hand back.',
    ask: {
      title: 'Watch or Take control',
      say: 'Watch the agent’s cursor live on desktop or phone. Take control pauses it cleanly and notes if its last click may have landed.',
      shot: { lab: 'browser/you-have-control', size: [2880, 1880], crop: '900,700,1200,1170', mcrop: [950, 1178, 1056, 660], alt: 'You have control banner with Claude paused until you tap Hand back over the Lumen sign-in page.' },
      cap: 'You have control. Hand back the exact same page when finished.',
    },
  },
  attach: {
    label: 'Mark up & Attach page',
    title: 'Mark up & Attach page',
    say: 'Freeze the screen, pick the exact element, add numbered steps or blur, and attach one card and PNG straight to your prompt.',
    shot: { lab: 'browser/mark-up', size: [2882, 1880], crop: '930,720,1140,1100', mcrop: [894, 1040, 1181, 738], alt: 'Marking up the sign-in page with numbered element pins 1 and 2, a note, and Attach.' },
    cap: 'Freeze the screen, mark numbered steps, and attach straight to your prompt.',
  },
  fix: {
    label: 'Fix & re-check',
    title: 'Fix & re-check',
    say: 'Hand back the exact same page. Claude Code, Codex, OpenCode, or Antigravity applies the fix and re-verifies in the live browser.',
    shot: { cap: 'browser.session', crop: '1160,880,1310,740', mcrop: [1140, 1215, 936, 585], alt: 'Session transcript with the attached checkout page card ready for the agent to apply the fix and re-verify.' },
    cap: 'The agent applies the fix and re-verifies in the live browser.',
  },
};

const BROWSER_MODEL = {
  ...R10_BROWSER.model,
  steps: R10_BROWSER.model.steps.map((st) => {
    const o = DIAGRAM_STEPS[st.id] || {};
    return {
      ...st,
      ...o,
      shot: o.shot || st.shot,
      ...(st.ask && o.ask ? { ask: { ...st.ask, ...o.ask } } : {}),
    };
  }),
};

export default {
  docs: 'https://docs.happier.dev',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Point at it.<br>Say what should change.',
    lede: 'Your agent opens the running app in a browser beside the conversation. Press anything on the page, say what you want, and watch it happen.',
    scene: desk.html,
    mount: desk.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'ecosystem',
      title: 'Works with what you already run.',
      lede: 'Your browsers and their sign-ins, your dev servers, and the coding agents you use every day.',
      aria: 'Works with your dev servers, browser profiles, extensions, and coding agents',
      groups: [
        {
          label: 'Browsers and profiles',
          items: [
            { mark: 'chrome', label: 'Chromium' },
            { icon: 'apps', label: 'Chrome Web Store' },
            { mark: 'firefox', label: 'Firefox' },
            { mark: 'brave', label: 'Brave', note: 'cookie import' },
            { icon: 'browser', label: 'Edge', note: 'cookie import' },
            { icon: 'key', label: 'Software passkeys' },
          ],
        },
        {
          label: 'Dev servers',
          items: [
            { mark: 'vite', label: 'Vite' },
            { mark: 'nextjs', label: 'Next.js' },
            { mark: 'storybook', label: 'Storybook' },
            { icon: 'server', label: 'Any local server' },
          ],
        },
        {
          label: 'Agents and networks',
          items: [
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'antigravity', label: 'Antigravity' },
            { mark: 'opencode', label: 'OpenCode' },
            { mark: 'tailscale', label: 'Tailscale' },
            { mark: 'cloudflare', label: 'Cloudflare' },
            { mark: 'docker', label: 'Docker' },
          ],
        },
      ],
    },

    {
      type: 'custom',
      id: 'local-services',
      title: 'Laptop at home.<br>Localhost in hand.',
      lede: 'Open localhost on your phone without forwarding a port. Happier finds the dev servers running on your machines, and one tap opens the page wherever you are.',
      html: telescope.html + facts([
        ['Private by default', 'Only your own devices can open it; nothing is exposed to the internet.'],
        ['Made for your thumb', 'The address on top, and Back, Reload, Mark up and Attach within reach at the bottom.'],
        ['Any machine', 'Open a server running on another computer without remembering ports or setting up SSH.'],
        ['Found by itself', 'Vite, Next.js, Storybook and the services your Project declares appear on their own. If one stops, start it again with one tap.'],
      ]),
      mount: telescope.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'sizes',
      title: 'Play it at every size.',
      lede: 'Your agent tries the page on a small phone, a tablet, a laptop and a big screen. What breaks at one of them gets fixed there.',
      html: accordion.html + facts([
        ['Real device sizes', 'Pixel 7, Galaxy S5, Galaxy Tab S4, MacBook Air 13", Full HD, or Fit viewer for the room you have.'],
        ['It sees what a person sees', 'Your agent finds buttons and forms by name and role, the way a screen reader does, and takes screenshots.'],
        ['A check worth keeping', '<a href="/features/app-testing">Turn a browser check into a test</a>, and run it again on every pull request.'],
        ['Only one word to change?', 'You don’t need a release for that. <a href="/features/feature-flags#change">Change it on the live site</a>'],
      ]),
      mount: accordion.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'take-control',
      title: '“Are you a robot?”<br>That one is yours.',
      lede: 'Your agent drives, and you watch it live. When the page wants a person, for a CAPTCHA or a 2FA code, tap Take control, do that one step, and hand back the same page.',
      html: robot.html + facts([
        ['Always clear who is in control', 'You see when the agent is stopping, and whether its last click landed.'],
        ['Watch from the chat', 'Float the live browser over your conversation, or dock it at the top on your phone.'],
        ['Do anything a person can', 'Upload and download files, answer dialogs, and type with your phone keyboard.'],
        ['A browser of its own', 'Your agent drives its own verified Chrome, separate from yours, that no other app can connect to.'],
      ]),
      mount: robot.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'mark-up',
      title: 'Draw on the page<br>like on a cold window.',
      lede: 'Tap Mark up and the page freezes. Circle what is wrong, number the steps, blur what is private. Your agent gets it all in one picture.',
      html: fog.html + facts([
        ['The agent knows what you picked', 'Point at a button and it gets the exact element and component, plus a crop.'],
        ['Say it your way', 'Pick the exact element, number the steps, add notes, draw arrows and boxes, or crop the picture.'],
        ['Blur that stays blurred', 'Hide emails or tokens before the image leaves your device.'],
        ['Works with your agents', 'Claude Code, Codex, OpenCode and Antigravity get the picture and your notes. <a href="/use-cases/design-to-code">See Browser Preview in Design-to-Code →</a>'],
      ]),
      mount: fog.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'The browser beside the conversation, and your own Chrome',
      items: [
        {
          id: 'beside',
          wide: true,
          title: 'One browser for you<br>and your agents.',
          text: 'Your agent starts the dev server, opens it beside the Session, and tests it like a person. You look at the same page, on your desk or on your phone, and send back what you see.',
          points: [
            '<b>Attach page.</b> The page you have open goes into your next message, as one card with a picture.',
            '<b>Your own Chrome, too.</b> Open the capture menu of the browser extension from the toolbar or its browser shortcut. Send a tab, selected element, or console error to a chosen Session or Side Chat, on demand.',
            '<b>Your Team decides.</b> Team policy can allow signed-in control, limit it to capture, or block the extension for that Team’s Sessions.',
          ],
          pic: {
            real: 'browser.hero',
            crop: [317, 220, 2243, 1316],
            alt: 'Fieldwork checkout open in Happier Browser Preview, with the address and Attach page in the toolbar.',
            narrow: { ...MARK_UP, crop: [940, 700, 1120, 1120], alt: 'Browser Markup toolbar with numbered element pins 1 and 2 on Sign in and Email, a note, and Attach.' },
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'your-chrome',
      title: 'Seen it in your Chrome?<br>Got it.',
      lede: 'Point at something in the browser you use all day, signed in as you are. One element, the whole tab or an error lands in your session.',
      html: frog.html + facts([
        ['It only moves when you do', 'Until you press, nothing on the page is touched. Password and one-time-code fields are blanked before anything leaves.'],
        ['Straight to the right chat', 'Send it to the session you are in, to another one, or to a new Side Chat.'],
        ['Errors with their reason', 'The request that failed comes along, with secrets removed.'],
        ['Chrome and Firefox', 'Press the button in the toolbar, or use its shortcut. In Chrome, a session can also work in tabs you hand to it.'],
      ]),
      mount: frog.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'devtools',
      title: 'It looks fine.<br>It has a broken bone.',
      lede: 'DevTools are built in: console, network, elements and more, for you and your agent. Find the failing request, and hand it over with one press.',
      html: xray.html + facts([
        ['Everything is there', 'Console, network with headers and timing, elements, storage, resources, performance and page info.'],
        ['Follow automation', 'See recent Browser actions and their outcomes in the Diagnostics automation timeline.'],
        ['Try it on the page', 'Run JavaScript in the live console, or pick an element on the page.'],
        ['Hand it to your agent', 'Attach a console and network summary to your next message, with secrets removed.'],
      ]),
      mount: xray.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'password',
      title: 'You type.<br>Everybody looks away.',
      lede: 'When a page wants a password, your agent asks you for it. Its view, the screenshots and the recording pause while you fill it in, and no log ever holds it.',
      html: pin.html + facts([
        ['It goes into one field', 'Type it once or pick a Saved Secret, and Happier fills exactly that field.'],
        ['It is written down nowhere', 'The value never reaches the chat, the page readback or the logs.'],
        ['Or start signed in', 'Bring the sign-ins for the sites you name from Chrome, Edge, Brave or Firefox. <a href="#power-tabs">See your logins</a>'],
        ['Yours stay yours', 'In a shared session, teammates watch or steer the browser, and your saved logins stay with you.'],
      ]),
      mount: pin.mount,
      bleed: true,
    },

    {
      type: 'diagram',
      id: 'how-it-works',
      title: 'One round, from start to fixed.',
      lede: 'From starting Vite to taking over, marking up, and verifying the fix: watch the agent test what it built, step in whenever you want, and send exact annotated context back to the Session.',
      model: BROWSER_MODEL,
    },

    {
      type: 'custom',
      id: 'recording',
      title: 'It broke?<br>Watch the movie.',
      lede: 'Your agent records what it does in the browser. You see where the pointer went, what it pressed, and the moment it went wrong.',
      html: movie.html + facts([
        ['No sound, no limit', 'A silent MP4 or WebM with the cursor, clicks and keystrokes shown, for as long as you need.'],
        ['Passwords are left out', 'Password and one-time-code fields are hidden automatically.'],
        ['Ready to attach', 'The clip lands in the session. In the desktop app’s own browser, you capture a screenshot instead.'],
      ]),
      mount: movie.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'power-tabs',
      title: 'Everything a browser needs,<br>one press away.',
      lede: 'DevTools, your logins, extensions and recordings, as they look in the app. They are built into the same browser your agent drives, so you both look at the same page.',
      railLabel: 'Power tools inside the Browser',
      items: [
        {
          id: 'diagnostics',
          label: 'DevTools',
          icon: 'search',
          title: 'Find the failing request, then hand it to your agent',
          text: 'Open DevTools on any page: console, network with headers and timing, elements, storage, resources, performance and page info. Run JavaScript in the live console, pick an element on the page, or attach a console and network summary to your next message, with secrets removed.',
          pic: { html: DEVTOOLS_SHEET, ar: 1.18, w: 560, alt: 'DevTools on localhost:5173/checkout: the Network tab with POST /api/checkout failing with 500, the TypeError behind it, a live console result and Attach to chat.' },
        },
        {
          id: 'profiles',
          label: 'Your logins',
          icon: 'key',
          title: 'Start every test already signed in',
          text: 'Keep a fresh browser for each session, or a named profile on a machine that remembers its sign-ins. Import cookies for the sites you list from Chrome, Chromium, Edge, Brave or Firefox, even from a browser on another of your machines, and add saved passkeys. Only the sites you name are read.',
          pic: { html: IMPORT_SHEET, ar: 0.82, w: 470, alt: 'Import sign-ins sheet: cookies from a Chrome work profile on a MacBook Pro, for github.com and staging.lumen.dev, into the Testing profile on build-box.' },
        },
        {
          id: 'confidential-fill',
          label: 'Password fill',
          icon: 'lock',
          title: 'Fill passwords without showing the agent',
          text: 'When a login form needs a password, the agent asks you for it. Type it once or pick a Saved Secret, and Happier fills that exact field. The agent’s view, screenshots and recordings pause while it types, and the value never reaches the chat, the page readback or the logs.',
          pic: { html: FILL_SHEET, ar: 0.8, w: 440, alt: 'The agent asks for the staging password; the Credential sheet targets the password field on staging.lumen.dev with a Saved Secret, then Credential entered.' },
        },
        {
          id: 'extensions',
          label: 'Extensions and device sizes',
          icon: 'apps',
          title: 'Bring your extensions, and test at real device sizes',
          text: 'Install extensions from the Store, paste a Chrome Web Store link, or load an unpacked folder from your machine into a saved profile. With the Happier extension paired, open a signed-in tab in Browser for a live view and device-size controls. Each Session gets its own Chrome tab group, and on your phone the Tab groups page shows every group’s live page, its colour and the agent’s current step. You can also start in a Session tab group or attach an existing tab to send a tab, selected element, or console error on demand under your capture policy. You review permissions before an install or update.',
          pic: { html: EXT_PANEL, ar: 1.15, w: 640, alt: 'A browser profile with React Developer Tools, axe DevTools and an unpacked extension, its permission review, and the device size menu with Pixel 7, Galaxy S5, Galaxy Tab S4, MacBook Air 13 inch and Full HD.' },
        },
        {
          id: 'recording',
          label: 'Recording',
          icon: 'capture',
          title: 'Record a flow to show what broke',
          text: 'Record the agent’s browser to a silent video with the cursor, clicks and keystrokes shown, for as long as you need. Password and one-time-code fields are hidden automatically, and the clip lands in the session ready to attach. In the desktop app’s own browser, you capture a screenshot instead.',
          pic: { real: 'browser-recording', crop: [462, 336, 1210, 900], alt: 'The Browser toolbar while recording: the red recording timer at 0:44 with its stop button, beside Attach page, over the page being recorded.' },
        },
        {
          id: 'shared',
          label: 'Share and browse together',
          icon: 'team',
          title: 'Share a dev server with exactly the right people',
          text: 'Share a running dev server with people you choose or anyone with the link through your Happier Home. A Home without a public address uses a quick tunnel for that share. If offered, Your tailnet shares directly from the Machine to devices on its tailnet. You see who can open a link before sharing. Stop ends the share, and you can share again. Teammates in a shared session can also watch or steer its browser while your saved logins stay yours.',
          pic: { html: SHARE_SHEET, ar: 0.92, w: 470, alt: 'Share web on localhost:5173: Anyone with the link selected, shared through your Happier Home with a quick tunnel while it runs, and the live link ready with a Stop action.' },
        },
      ],
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything in the browser.',
      lede: 'Localhost on your phone, agent browsing, markup, DevTools, and saved logins. Pick one to jump to how it works.',
      items: [
        { icon: 'server', href: '#local-services', title: 'Auto-discovered Local Services', text: 'Vite, Next.js, Storybook, and declared Project Services appear automatically, with Start recovery.' },
        { icon: 'phone', href: '#local-services', title: 'Private localhost previews on any device', text: 'Open your local dev server on your phone or another laptop through a private tunnel.' },
        { icon: 'browser', href: '#how-it-works', title: 'A browser your agent drives', text: 'Its own verified Chrome, separate from yours, that no other app can connect to.' },
        { icon: 'pointer', href: '#take-control', title: 'Watch live, take control, and hand back', text: 'Watch the agent\'s cursor live, tap Take control to pause it for 2FA or a click, then Hand back.' },
        { icon: 'devices', href: '#take-control', title: 'Floating viewer on desktop and phone', text: 'Float the live browser over chat on desktop or dock it above the thumb bar on your phone.' },
        { icon: 'palette', href: '#mark-up', title: 'Attach page and markup', text: 'Pick the exact element, number the steps, draw, crop and blur, or use the browser extension to send a tab, selected element, or console error to a chosen Session or Side Chat on demand.' },
        { icon: 'pointer', href: '#your-chrome', title: 'Send it from your own Chrome', text: 'One element, a whole tab or a console error, from the browser you are signed in to.' },
        { icon: 'browser', href: '#spotlights', title: 'Start a Session from a tab', text: 'Choose New group from this tab in the browser extension. Pick a Session in Happier, or send a first message from a new draft with the tab attached.' },
        { icon: 'search', href: '#devtools', title: 'DevTools built in', text: 'Console, network, elements, storage and performance, and send a summary straight to chat.' },
        { icon: 'pointer', href: '#take-control', title: 'Check a link before opening it', text: 'Hover over a link in managed Browser or the desktop App to see its destination in the status bar.' },
        { icon: 'devices', href: '#sizes', title: 'Phone and laptop sizes', text: 'Switch between Pixel 7, Galaxy S5, Galaxy Tab S4, MacBook Air 13", Full HD, or Fit viewer.' },
        { icon: 'key', href: '#power-tabs', title: 'Saved logins', text: 'Bring your sign-ins over from Chrome, Firefox, Edge or Brave so the agent starts signed in.' },
        { icon: 'lock', href: '#password', title: 'Confidential password fill', text: 'Fill a password from your saved secrets; the agent never sees it and it is never logged.' },
        { icon: 'apps', href: '#power-tabs', title: 'Chrome extensions', text: 'Install extensions per persistent profile, review permission changes, and open popups in-app.' },
        { icon: 'capture', href: '#recording', title: 'Record browser flows with cursor and keys', text: 'Record a silent clip with the cursor and keys shown; passwords are left out.' },
        { icon: 'team', href: '#power-tabs', title: 'Browse together', text: 'Teammates in a shared session can watch or steer, end-to-end encrypted, while your saved logins stay yours.' },
        { icon: 'cloud', href: '#power-tabs', title: 'Opt-in local preview links', text: 'Share a running dev server with teammates or an expiring QR link when enabled on your Home.' },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'Small things you’ll notice<br>once they’re gone.',
      lede: 'More built into Browser Preview: details for daily frontend and full-stack work.',
      items: [
        { icon: 'chat', title: 'Compact browser tool cards in chat', text: 'See "Clicked Sign in" with a ringed thumbnail and a Watch button right in the transcript.' },
        { icon: 'image', href: '/features/built-as-designed', title: 'Holds the page up against its design', text: 'An agent that builds from a design takes a picture here, compares the two and repairs what you would notice.' },
        { icon: 'browser', title: 'Popups open as Browser tabs', text: 'OAuth popups and new windows open cleanly as tabs and survive pane hides.' },
        { icon: 'pulse', title: 'Picks up after a restart', text: 'Reopen the browser where you were after Happier restarts, and idle browsers are closed to save memory.' },
        { icon: 'search', title: 'Open in your own browser', text: 'Send any page to your usual browser, or open the desktop DevTools, in one click.' },
        { icon: 'lock', title: 'Passwords hidden automatically', text: 'Passwords, one-time codes and sensitive parts of links are hidden from the agent and logs.' },
        { icon: 'apps', title: 'Extend it with plugins', text: 'Plugins can add their own browser targets and toolbar buttons.' },
        { icon: 'pointer', href: '/features/computer-use', title: 'Computer Use for native desktop apps', text: 'Need to drive apps outside the browser? Step straight into Computer Use.' },
        { icon: 'terminal', href: '/features/terminal', title: 'Open links from the terminal', text: 'Click printed localhost URLs from your terminal to inspect running dev servers.' },
        { icon: 'rocket', href: '/features/deployments', title: 'Deployments &amp; PR Previews', text: 'Move from local dev previews to hosted PR previews and Production.' },
        { icon: 'team', href: '/features/teams', title: 'Teams &amp; Saved Secrets', text: 'Share session access with your team, and keep the secrets used for password fill end-to-end encrypted.' },
        { icon: 'check', href: '/features/app-testing', title: 'Turn a browser check into a test', text: 'Save what the agent clicked and checked, and run it again on every pull request.' },
        { icon: 'workflow', href: '/features/workflows#in-session', title: 'One-off multi-stage Workflows', text: 'Ask a session to run a short Workflow of subagents, such as build, test and report, then watch it finish.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'For the people who<br>read the docs first.',
      lede: 'What runs the browser, and how your previews stay private.',
      rows: [
        {
          title: 'The managed browser and your paired Chrome',
          claim: 'A verified Chrome, downloaded when you first need it',
          body: 'Happier downloads its managed Chrome the first time you need it and controls it over a private channel. When you pair the Happier extension, a Session can also work in its tab group in your signed-in Chrome.',
          specs: [
            ['Platforms', 'macOS, Windows and Linux, including Linux on ARM'],
            ['Connection', 'Private channel to the browser process; no open debug port'],
            ['Linux sandbox', 'One command sets up the browser sandbox on locked-down Linux'],
            ['How agents see pages', 'By name and role, the way a screen reader does, plus screenshots'],
          ],
          pic: {
            ...AGENT_BROWSING,
            crop: [860, 300, 1260, 1560],
            alt: 'Managed Chrome-for-Testing driven by the agent with a live cursor and Take control.',
          },
          cap: 'The agent works in its own browser while you watch.',
        },
        {
          title: 'Four browsers, and what each can do',
          claim: 'Each one says plainly what it can and cannot do',
          body: 'Every control works with the engine it belongs to, and tells you plainly when it can’t.',
          specs: [
            ['Agent browser', 'Live view, take over, profiles, extensions, password fill, and recording. Machine owners can set a concurrency limit.'],
            ['Desktop app browser', 'For you to browse, with native DevTools and screenshots'],
            ['Phone browser', 'For you to browse on iPhone and Android'],
            ['Web app preview', 'Quick previews of your local app inside the web app'],
          ],
          pic: {
            ...BROWSER_STATES,
            crop: [0, 0, 2882, 1180],
            alt: 'Stream states across Connecting, Stalled, Ended, and Unavailable without faking frames.',
          },
          cap: 'Clear states when a browser is connecting, stalled or closed.',
        },
        {
          title: 'Private previews, sharing when you choose',
          claim: 'Your devices only, until you share one',
          body: 'Private previews reach only your own devices through short-lived signed grants. To let somebody else in, share one running service with chosen people or by a secret link. Each share has its own address, an end you can choose and an audit log, and your server admin can turn sharing off.',
          specs: [
            ['Private preview', 'Reaches your own devices only, with no open ports'],
            ['Sharing', 'Chosen people or a secret link, for as long as you say'],
            ['Password fill', 'Screenshots, recording and the agent’s view pause while it fills'],
            ['Shared sessions', 'Teammates can watch or steer; your saved logins stay yours'],
          ],
          pic: {
            ...SERVICES_SHARE,
            alt: 'Local service sharing with Secret link, Signed-in access, and explicit lifetime controls.',
          },
          cap: 'Private until you press Share.',
        },
        {
          title: 'Scriptable from the command line and plugins',
          claim: 'Everything in the browser is an Action',
          body: 'Every browser and local service control is an Action, so you, your agents, the command line and plugins all use the same controls with the same approval rules.',
          specs: [
            ['Command line', '<code>happier services open</code> opens a running dev server'],
            ['Recording', 'Silent MP4 or WebM with the cursor and keys shown, no time limit'],
            ['Extensions', 'From the Chrome Web Store or a local folder; new permissions are shown before updates'],
            ['Plugins', 'Add your own browser targets and toolbar actions'],
          ],
          pic: {
            ...BROWSER_QUIET,
            alt: 'The in-app browser with Local Services beside it.',
          },
          cap: 'The same controls for you, your agents, the command line and plugins.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about<br>the browser',
      items: [
        [
          'Which browser does Happier use?',
          'For managed previews, Happier downloads a verified copy of Chrome for testing and controls it over a private channel with no open debugging ports. You can also pair the Happier extension to open a Project browser tab group or attach an existing tab in your signed-in Chrome, then send an exact element or error to a Session or Side Chat.',
        ],
        [
          'How can my phone open localhost:5173 on my laptop without ngrok or open ports?',
          'Local Services routes loopback traffic through Happier\'s private, signed relay tunnel to your devices with zero port forwarding. To let somebody else in, share the running service with chosen people or by a secret link that ends on its own.',
        ],
        [
          'Can the agent see my passwords when it fills a login form or records the browser?',
          'No. Confidential password fill pauses all agent observation, screenshots, and recordings while Happier types directly into the browser, and never writes the value to chat, page readbacks, or logs. Recordings also suppress password and one-time-code fields automatically.',
        ],
        [
          'Can I use Chrome extensions like React DevTools or my own unpacked extension?',
          'Yes. Inside persistent Browser profiles, you can install from featured picks, paste any Chrome Web Store link or ID, or load an unpacked extension folder from your Machine, with permission review on install and permission-expanding updates.',
        ],
        [
          'Can I import my existing logins into the managed Browser?',
          'Yes. Import selected site cookies from Firefox, Chrome, Chromium, Edge, or Brave (even from another Machine) plus software passkeys from Saved Secrets. Safari is unsupported, and Windows Chrome and Edge app-bound cookies are skipped.',
        ],
        [
          'If I share a Session with a teammate, can they use my saved Browser profiles?',
          'No. Shared Session Browser exposes only the Session\'s ephemeral managed Browser (View watches live, Steer drives). Persistent profiles with your imported cookies and passkeys stay strictly owner-only.',
        ],
        [
          'What is the difference between Browser Preview and Computer Use?',
          'Browser Preview is purpose-built for web apps, local dev servers, DOM element picking, DevTools diagnostics, extensions, and confidential web fill. Computer Use streams and controls full native desktop windows and operating system apps outside the browser.',
        ],
      ],
    },
  ],

  close: {
    title: 'Point at the next thing',
    text: 'See the next change before it ships. Join the 0.3 alpha to open localhost previews on your phone, mark up exact elements, and watch agents test in managed Chromium.',
    gaTitle: 'Point at the next thing',
    gaText: 'See the next change before it ships. Join the 0.3 alpha to open localhost previews on your phone, mark up exact elements, and watch agents test in managed Chromium.',
  },
};
