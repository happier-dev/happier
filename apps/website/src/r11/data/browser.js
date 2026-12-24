// Round 11 · Browser Preview v1. Copy: the locked Neon Copy Sheet r11/copy/browser.md, verbatim.
// Accuracy: r11/briefs/browser-complete-inventory.md. Framed as Happier 0.3 preview / development.
// Pinned Chrome-for-Testing for managed previews, with optional companion extension pairing.
// Four honest render engines, private loopback tunnels, Antigravity everywhere, zero personal data.
import R10_BROWSER from '../engines/diagram/browser.data.js';
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme } from '../engines/runtime.ts';
import { head as auiHead, say as auiSay, ok as auiOk, row as auiRow, group as auiGroup, toggle as auiToggle, btn as auiBtn, masked as auiMasked, icon as auiIcon, pop as auiPop } from '../engines/aui.js';

const LOCAL_SERVICES = { lab: 'browser/local-services', size: [2882, 1880] };
const AGENT_BROWSING = { lab: 'browser/agent-browsing', size: [2880, 1880] };
const AGENT_BROWSING_390 = { lab: 'browser/agent-browsing-390', size: [780, 1688] };
const YOU_HAVE_CONTROL = { lab: 'browser/you-have-control', size: [2880, 1880] };
const MARK_UP = { lab: 'browser/mark-up', size: [2882, 1880] };

// Round 11's own 2x WebP exports in r11/media/browser/ (sidebar with personal draft cropped out cleanly).
const BROWSER_QUIET = { r11: 'browser/browser-quiet', size: [1880, 1804] };
const BROWSER_TOOLCARD = { r11: 'browser/browser-toolcard', size: [2100, 1804] };
const BROWSER_STATES = { r11: 'browser/browser-states', size: [2882, 2360] };
const SERVICES_SHARE = { r11: 'browser/services-share', size: [2882, 1174] };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const paintIcons = (root) => root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
  const size = +c.dataset.size;
  paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: size < 40 ? 1.8 : 2.4, depth: 0.9, accent: 0.5 });
});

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

  hero: {
    layout: 'center',
    title: 'See what your agent built, and point at what is wrong',
    lede: 'Your agent starts the dev server, opens it in a browser beside the Session, and tests it like a person. Preview it on your phone, take control for a tricky step, and mark up the exact element to send back.',
    desk: {
      real: 'browser.hero',
      crop: 'win',
      alt: 'Fieldwork checkout open in Happier Browser Preview beside a coding Session with Attach page in the toolbar.',
    },
    phone: {
      phone: 'browser.session-phone',
      alt: 'Phone coding Session showing the attached checkout page chip right above the composer.',
    },
    cap: 'Your localhost preview beside the session on desktop and phone, with Attach page one tap away.',
    disc: '0.5,0.14,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'ecosystem',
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
      type: 'gets',
      id: 'capabilities',
      eyebrow: 'Everything in Browser Preview',
      title: 'Localhost on your phone, agent browsing, markup, DevTools, and saved logins',
      lede: 'Click any capability to jump straight to how it works.',
      items: [
        { icon: 'server', href: '#local-services', title: 'Auto-discovered Local Services', text: 'Vite, Next.js, Storybook, and declared Project Services appear automatically, with Start recovery.' },
        { icon: 'phone', href: '#local-services', title: 'Private localhost previews on any device', text: 'Open your local dev server on your phone or another laptop through a private tunnel.' },
        { icon: 'browser', href: '#how-it-works', title: 'A browser your agent drives', text: 'Its own verified Chrome, separate from yours, that no other app can connect to.' },
        { icon: 'pointer', href: '#take-control', title: 'Watch live, take control, and hand back', text: 'Watch the agent\'s cursor live, tap Take control to pause it for 2FA or a click, then Hand back.' },
        { icon: 'devices', href: '#take-control', title: 'Floating viewer on desktop and phone', text: 'Float the live browser over chat on desktop or dock it above the thumb bar on your phone.' },
        { icon: 'palette', href: '#mark-up', title: 'Attach page and markup', text: 'Pick the exact element, number the steps, draw, crop and blur, or use the browser extension to send a tab, selected element, or console error to a chosen Session or Side Chat on demand.' },
        { icon: 'browser', href: '#mark-up', title: 'Start a Session from a tab', text: 'Choose New group from this tab in the browser extension. Pick a Session in Happier, or send a first message from a new draft with the tab attached.' },
        { icon: 'search', href: '#power-tabs', title: 'DevTools built in', text: 'Console, network, elements, storage and performance, and send a summary straight to chat.' },
        { icon: 'devices', href: '#power-tabs', title: 'Phone and laptop sizes', text: 'Switch between Pixel 7, Galaxy S5, Galaxy Tab S4, MacBook Air 13", Full HD, or Fit viewer.' },
        { icon: 'key', href: '#power-tabs', title: 'Saved logins', text: 'Bring your sign-ins over from Chrome, Firefox, Edge or Brave so the agent starts signed in.' },
        { icon: 'lock', href: '#power-tabs', title: 'Confidential password fill', text: 'Fill a password from your saved secrets; the agent never sees it and it is never logged.' },
        { icon: 'apps', href: '#power-tabs', title: 'Chrome extensions', text: 'Install extensions per persistent profile, review permission changes, and open popups in-app.' },
        { icon: 'capture', href: '#power-tabs', title: 'Record browser flows with cursor and keys', text: 'Record a silent clip with the cursor and keys shown; passwords are left out.' },
        { icon: 'team', href: '#power-tabs', title: 'Browse together', text: 'Teammates in a shared session can watch or steer, end-to-end encrypted, while your saved logins stay yours.' },
        { icon: 'cloud', href: '#power-tabs', title: 'Opt-in local preview links', text: 'Share a running dev server with teammates or an expiring QR link when enabled on your Home.' },
      ],
    },

    {
      type: 'diagram',
      id: 'how-it-works',
      eyebrow: 'Watch together',
      title: 'From starting Vite to taking over, marking up, and verifying the fix',
      lede: 'Watch the agent test what it built, step in whenever you want, and send exact annotated context back to the Session.',
      model: BROWSER_MODEL,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Local services, live takeover and markup',
      items: [
        {
          id: 'local-services',
          flip: false,
          eyebrow: 'Local Services',
          title: 'Open localhost on your phone without forwarding a port',
          text: 'Happier finds the dev servers running on your machines. Tap one to open it on your phone or another laptop through a private tunnel, and start it again with one tap if it stops.',
          points: [
            '<b>Private by default.</b> Only your own devices can open it; nothing is exposed to the internet.',
            '<b>Made for your thumb.</b> The address on top, and Back, Reload, Mark up and Attach within reach at the bottom.',
            '<b>Any machine.</b> Open a server running on another computer without remembering ports or setting up SSH.',
          ],
          pic: {
            ...LOCAL_SERVICES,
            crop: [1500, 40, 1340, 900],
            alt: 'Local Services panel showing web running at localhost:5173 (Vite, started by Claude), storybook detected, and docs ready to start.',
          },
        },
        {
          id: 'take-control',
          flip: true,
          eyebrow: 'Take control',
          title: 'Watch the agent browse, and take over in one tap',
          text: 'Follow every click and form entry as the agent works. Hit a 2FA prompt or a CAPTCHA? Tap Take control to pause it, finish the step yourself, and hand back the same page.',
          points: [
            '<b>Always clear who is in control.</b> You see when the agent is stopping, and whether its last click landed.',
            '<b>Watch from the chat.</b> Float the live browser over your conversation, or dock it at the top on your phone.',
            '<b>Do anything a person can.</b> Upload and download files, answer dialogs, and type with your phone keyboard.',
          ],
          pic: {
            ...YOU_HAVE_CONTROL,
            crop: [860, 620, 1240, 1220],
            alt: 'Managed Browser showing You have control with Claude paused until you tap Hand back.',
          },
        },
        {
          id: 'mark-up',
          flip: false,
          eyebrow: 'Markup',
          title: 'Point at the exact element instead of describing it',
          text: 'Tap Mark up to freeze the page, then pick the exact element, number the steps, add notes, draw arrows and boxes, crop, and blur anything private before you attach it.',
          points: [
            '<b>The agent knows what you picked.</b> Point at a button and it gets the exact element and component, plus a crop.',
            '<b>On-demand browser extension capture.</b> Open the capture menu from the toolbar or its browser shortcut. Send a tab, selected element, or console error to a chosen Session or Side Chat. Team policy can allow signed-in control, limit it to capture, or block the extension for that Team’s Sessions.',
            '<b>Blur that stays blurred.</b> Hide emails or tokens before the image leaves your device.',
            '<b>Works with your agents.</b> Claude Code, Codex, OpenCode and Antigravity get the picture and your notes. <a href="/use-cases/design-to-code">See Browser Preview in Design-to-Code →</a>',
          ],
          pic: {
            ...MARK_UP,
            crop: [940, 700, 1120, 1120],
            alt: 'Browser Markup toolbar with numbered element pins 1 and 2 on Sign in and Email, a note, and Attach.',
          },
        },
      ],
    },

    {
      type: 'tabs',
      id: 'power-tabs',
      eyebrow: 'Power tools',
      title: 'DevTools, your logins, extensions and recordings, inside the browser your agent uses',
      lede: 'The tools you reach for when you test a web app, built into the same browser your agent drives, so you both look at the same page.',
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
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'More built into Browser Preview',
      title: 'Engineered details for daily frontend and full-stack work',
      items: [
        { icon: 'chat', title: 'Compact browser tool cards in chat', text: 'See "Clicked Sign in" with a ringed thumbnail and a Watch button right in the transcript.' },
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
      eyebrow: 'Under the hood',
      title: 'What runs the browser, and how your previews stay private',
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
      title: 'Questions about Browser Preview',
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
    title: 'See the next change before it ships',
    text: 'Join the 0.3 alpha to open localhost previews on your phone, mark up exact elements, and watch agents test in managed Chromium.',
    gaTitle: 'See the next change before it ships',
    gaText: 'Join the 0.3 alpha to open localhost previews on your phone, mark up exact elements, and watch agents test in managed Chromium.',
  },
};
