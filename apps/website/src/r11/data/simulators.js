// Simulators (/features/simulators): iPhone and Android simulators on your computer, used from anywhere, by people and their agents. Live scenes
// (../scenes/simulators): a drawer of old phones, the app's own Simulator tab, a phone call between park and office, a cat that is asleep, one game controller
// for four, a child at the sweets, the bell panel of a block of flats, a dog on its front paws and rain ponchos.
// Truth: the devices.simulator.* Actions (packages/protocol/src/actions/specs/simulator.ts, devices/simulator/operationsV1.ts, runtimeV1.ts), the words of the
// tab (simulatorPreview and streamPlayer translations, SimulatorViewerBar, SimulatorToolbar, SimulatorSidebandPanel), the daemon (apps/cli/src/daemon/devices/
// simulator: ios/xcode.ts, ios/native.ts, android/tooling.ts, operations/capabilities.ts, lease.ts), docs sessions/session-settings (recordings).
// What the page may say: iPhone and iPad need macOS with full Xcode, and Apple silicon for the live picture. Android needs the SDK and an existing virtual
// device, on macOS, Windows or Linux. Listing, screenshots and reading the screen run for an agent without asking; everything that touches asks by default.
// There is no Action that installs an app. Backdrops, languages and the whole test story are told on App testing.
import { facts } from '../scenes/markup.js';
import * as asks from '../scenes/simulators/asks.js';
import * as drawer from '../scenes/simulators/drawer.js';
import * as film from '../scenes/simulators/film.js';
import * as from from '../scenes/simulators/from.js';
import * as names from '../scenes/simulators/names.js';
import * as pick from '../scenes/simulators/pick.js';
import * as sayNo from '../scenes/simulators/say-no.js';
import * as sizes from '../scenes/simulators/sizes.js';
import * as steers from '../scenes/simulators/steers.js';

const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} →</a>`).join('')}</p>`;
/** A scene, what else is true about it, and where to read on. */
const scene = (s, list, ...links) => ({ type: 'custom', html: `${s.html}${facts(list)}${links.length ? more(...links) : ''}`, mount: s.mount, bleed: true });
/** A table that becomes one card a row on a phone. The first cell of a row is its heading. */
const table = (name, heads, rows) => `<div class="tb"><table><caption>${name}</caption><thead><tr>${heads.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(([h, ...cells]) => `<tr><th scope="row">${h}</th>${cells.map((c, i) => `<td data-h="${heads[i + 1]}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

const NEEDS = table('What the computer needs for each kind of device', ['', 'iPhone and iPad', 'Android'], [
  ['Which computer', 'A Mac', 'A Mac, Windows or Linux'],
  ['For the live picture', 'Apple silicon', 'Nothing more. On Linux, let your user use KVM so that it runs smoothly'],
  ['What is installed', 'Xcode, the whole of it, not only the command line tools', 'The Android SDK, as Android Studio installs it'],
  ['Which devices you get', 'The simulators you have in Xcode', 'The virtual devices you have made in Android Studio'],
  ['Where it can stand', 'Any Mac you have set up in Happier', 'A Linux server will do'],
  ['What you hold in your hand', 'The app, or Chrome, Edge or Safari', 'The app, or Chrome, Edge or Safari'],
]);

const WHICH = table('What you can do on which device', ['', 'iPhone and iPad', 'Android'], [
  ['Start it, switch it off', 'Yes', 'Yes'],
  ['Open and close your app, open a link in it', 'Yes', 'Yes'],
  ['Tap, hold, swipe, type', 'Yes', 'Yes. Plain letters, numbers and common signs'],
  ['Pinch and turn with two fingers', 'No', 'Yes'],
  ['Home, Back and Recents', 'Home', 'All three'],
  ['Light and dark, size of the text', 'Yes', 'Yes'],
  ['Turn it to landscape', 'No', 'Yes'],
  ['Allow, deny and reset permissions', 'Yes', 'Yes'],
  ['Put it somewhere else on the map', 'Yes, and clear it again', 'Yes'],
  ['Send it a push notification', 'Yes', 'No'],
  ['Read the names on the screen, press by name', 'Yes', 'No'],
  ['Screenshots and recordings', 'Yes', 'Yes'],
]);

const AGENT = table('What an agent does at once, and what it asks first', ['What it wants', 'From the start', 'If you prefer'], [
  ['See which devices there are', 'At once', 'Ask first, or off'],
  ['Take a screenshot', 'At once', 'Ask first, or off'],
  ['Read the names on the screen', 'At once', 'Ask first, or off'],
  ['Tap, swipe, type', 'It asks', 'Allowed, or off'],
  ['Start a device, open or close the app', 'It asks', 'Allowed, or off'],
  ['Change a permission, the place, light or dark', 'It asks', 'Allowed, or off'],
  ['Send a push notification to the device', 'It asks', 'Allowed, or off'],
]);

export default {
  docs: 'https://docs.happier.dev/sessions/session-settings',

  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Every phone your app<br>runs on. In one&nbsp;computer.',
    lede: 'iPhone and Android simulators run on your computer. You use them from wherever you are, and so does your&nbsp;agent.',
    scene: drawer.html,
    mount: drawer.mount,
  },

  sections: [
    {
      id: 'pick',
      title: 'Pick a phone.<br>Press&nbsp;Start.',
      lede: 'It opens right beside the conversation about your app. Take control, tap around in it, and send your agent a picture of what looks&nbsp;wrong.',
      ...scene(pick, [
        ['It’s a tab in the session', 'You see the devices of the computer the session runs on. The menu on the device switches to another one.'],
        ['Everything beside the screen', 'Light or dark, the size of the text, a place on the map, a link to open: it’s all under Tools.'],
        ['A picture says it', 'A screenshot lands in the message you’re writing. Add a sentence, and your agent knows what you mean.'],
        ['On a slow line', 'Let it send fewer or smaller pictures, and it stays usable on a train.'],
      ], ['/features/app-testing#simulators', 'Tokyo, night and large text, without leaving the room']),
    },
    {
      id: 'from-anywhere',
      title: 'The Mac is in the office.<br>You don’t have to&nbsp;be.',
      lede: 'Nobody has to read the screen out to you any more, and nobody has to press what you mean. You tap on your phone, and the device in the office&nbsp;reacts.',
      ...scene(from, [
        ['Your phone shows a phone', 'You see the simulator in the app, in a browser or on your desktop, and your taps, swipes and typing go to it.'],
        ['An iPhone on your Windows laptop', 'The simulator needs a Mac. You don’t: open the session from any computer you like.'],
        ['A server will do for Android', 'The emulator runs without a monitor, so it can live on a Linux machine you never see.'],
      ], ['/features/machines', 'Add another computer'], ['/features/mobile', 'Happier on your phone']),
    },
    {
      id: 'asks-first',
      title: 'Your agent may look.<br>Before it touches, it&nbsp;asks.',
      lede: 'It builds your app, looks at it on the simulator and sees for itself whether the button is where it should be. To press it, it needs your&nbsp;yes.',
      ...scene(asks, [
        ['It sees what it built', 'A screenshot after each change, so “done” means it has looked, not that it hopes.'],
        ['Tired of saying yes?', 'Allow taps for good, keep asking before a permission changes, switch off what it should never do. Each one by itself.'],
        ['Building stays yours', 'The agent builds and installs your app with the commands of your project, under the permissions of the session.'],
      ], ['/features/actions#approvals', 'What asks you first'], ['/features/computer-use', 'When it needs the whole computer']),
    },
    {
      id: 'one-steers',
      title: 'One has the controls.<br>Everybody&nbsp;watches.',
      lede: 'You, a colleague and two agents on the same simulator, and nobody taps in between. Whoever has the controls is named above the&nbsp;screen.',
      ...scene(steers, [
        ['Let go, and it’s free', 'Press “Release control”, and the next one can take it. As long as somebody has it, nobody else can.'],
        ['Went to lunch?', 'If you close the laptop, the controls come free by themselves after a moment.'],
        ['Watching is always possible', 'You can also take a screenshot or press Home while somebody else has the controls.'],
      ], ['/features/shared-access', 'Invite somebody into a session']),
    },
    {
      id: 'say-no',
      title: 'Say no to your app.<br>How does it take&nbsp;it?',
      lede: 'Camera, photos, location, microphone, contacts. You’ve tapped “Allow” a hundred times while building it. Some of your customers won’t, not even&nbsp;once.',
      ...scene(sayNo, [
        ['Allow, deny, reset', 'Three buttons beside the screen. After a reset, the app has to ask again, as on the first day.'],
        ['Have every no tried', 'Let your agent take the permissions away one by one and tell you where your app gets stuck.'],
        ['The first launch, again', 'Everybody sees it once, except you. Reset what it may do, and see your own app like somebody who has never opened it.'],
      ], ['/use-cases/phone-app', 'From an idea to an app on real phones']),
    },
    {
      id: 'names',
      title: 'Does every button<br>have a&nbsp;name?',
      lede: 'People who can’t see the screen have it read out to them. If the most important button is only called “Button”, they never get past&nbsp;it.',
      ...scene(names, [
        ['Read out what’s there', 'On an iPhone simulator, one press lists everything on the screen as VoiceOver would find it: what it is, its name, its value.'],
        ['Presses by name, too', 'Your agent can press “Basket” instead of a spot in a picture. If you move the button, it still finds it.'],
        ['For iPhone and iPad', 'Android emulators don’t offer this here. There, your agent goes by the picture.'],
      ], ['/features/built-as-designed', 'Compare the app with the design']),
    },
    {
      id: 'on-film',
      title: '“It never does that<br>when I’m&nbsp;looking.”',
      lede: 'Every app has one of those. Start the recording and go on using it. When it happens again, you have it on&nbsp;film.',
      ...scene(film, [
        ['As long as it takes', 'There is no time limit. Stop when it has happened, or throw the recording away.'],
        ['It stays with the work', 'The recording is saved in the session, next to the conversation about it.'],
        ['Or just one picture', 'A screenshot is one press away, also when somebody else has the controls.'],
      ], ['/features/issues', 'Turn it into an issue']),
    },
    {
      id: 'sizes',
      title: 'One size fits all?<br>Try it&nbsp;on.',
      lede: 'What sits perfectly on your own phone can hide the button on a small one and look lost on a tablet. Nobody owns them all. Your computer&nbsp;does.',
      ...scene(sizes, [
        ['As many as you’ve set up', 'Every simulator from Xcode and every virtual device from Android Studio is in the list.'],
        ['Turn it, enlarge it', 'Portrait and landscape on Android, small to large text on both: that’s where most layouts give in.'],
        ['One question, all of them', '“Show me the basket on every phone we have.” Your agent goes from one to the next and brings the pictures.'],
      ], ['/features/app-testing', 'Have a flow tested again and again'], ['/features/design', 'Draw it for each size first']),
    },
    { type: 'custom', id: 'needs', title: 'What your computer<br>needs for&nbsp;it.', lede: 'The simulators are Apple’s and Google’s own. Happier finds them on your computer, starts them and brings them to&nbsp;you.', html: NEEDS },
    { type: 'custom', id: 'which', title: 'What works<br>on&nbsp;which.', lede: 'The two are different inside, so they can’t do quite the&nbsp;same.', html: WHICH },
    { type: 'custom', id: 'agent', title: 'What your agent<br>may&nbsp;do.', lede: 'This is how it is set when you begin. You can change every line of&nbsp;it.', html: AGENT },
    {
      type: 'extras',
      id: 'more',
      title: 'Also beside<br>the&nbsp;screen.',
      items: [
        { icon: 'bell', title: 'Ping!', text: 'Send your app a push notification on the iPhone simulator, with the content you choose, and see what a tap on it opens.' },
        { icon: 'link', title: 'Straight to the page', text: 'Open a link in the app and land where your customer would, from an email or a poster.' },
        { icon: 'globe', title: 'Somewhere else', text: 'Put the device in another city and see whether your app knows which shop is the nearest.' },
        { icon: 'file', title: 'What the app says', text: 'The latest line of the device’s log stands beside its screen, for the moments when something goes quiet.' },
        { icon: 'browser', href: '/features/browser', title: 'And the website?', text: 'That opens in the browser in the same session, for you and your agent.' },
        { icon: 'agent', title: 'Two agents, two phones', text: 'Each session has its own view. One agent can work on the iPhone while another one looks after Android.' },
      ],
    },
    {
      type: 'ledger',
      id: 'inside',
      title: 'For people who<br>build&nbsp;apps.',
      rows: [
        {
          title: 'Apple’s and Google’s own tools',
          claim: 'Nothing in between that you’d have to install.',
          body: 'Happier uses the <code>simctl</code> that comes with Xcode, and <code>adb</code> and <code>emulator</code> from the Android SDK. The devices are the ones you already have. If a tool is missing, the tab tells you which.',
          specs: [['iPhone, iPad', 'macOS, Xcode, Apple silicon for the live picture'], ['Android', 'SDK found where Android Studio puts it, in <code>ANDROID_HOME</code> or on the path'], ['On a server', 'Started without a window']],
          code: { title: 'what you can check yourself', html: '<span class="c-dim"># the iPhones and iPads Happier will list</span>\nxcrun simctl list devices available\n\n<span class="c-dim"># the Android devices it will list</span>\nemulator -list-avds' },
          cap: 'What these two print is what you’ll find in the list.',
        },
        {
          title: 'Every control is an Action',
          claim: 'For agents, Workflows, MCP and the API.',
          body: 'What you do with the buttons, an agent does by name, with the approvals you’ve set. Looking and touching are separate, so you can allow the one without the other. <a href="/features/actions">More on Actions</a>.',
          specs: [['Look', '<code>devices.simulator.list</code>, <code>.screenshot.capture</code>, <code>.accessibility.snapshot</code>'], ['Touch', '<code>.input.tap</code>, <code>.input.swipe</code>, <code>.input.text</code>'], ['Set up', '<code>.permission.set</code>, <code>.appearance.set</code>, <code>.textSize.set</code>, <code>.location.set</code>'], ['Start', '<code>.device.boot</code>, <code>.app.launch</code>, <code>.url.open</code>']],
          code: { title: 'devices.simulator.permission.set', html: '{\n  "platform": "ios",\n  "deviceId": "<span class="c-dim">…</span>",\n  "operation": "permission_set",\n  "appId": "com.rye-and-co.shop",\n  "permission": "camera",\n  "value": "<span class="c-sun">revoke</span>"\n}' },
          cap: 'The no at the till, as your agent says it.',
        },
        {
          title: 'The screen, as a list',
          claim: 'What an iPhone tells VoiceOver.',
          body: 'Each element comes with its kind, its name, its value and where it is. Your agent looks a name up at the moment it presses it, so an element that has moved is still the right one.',
          specs: [['Where', 'iPhone and iPad simulators'], ['In the app', 'Tools → Accessibility → Read screen'], ['Press', 'By the identifier your app gives the element']],
          code: { title: 'what is on the screen', html: 'StaticText  “Rye &amp; Co.”\nButton      “Basket”    2 items\nButton      “Search”\nImage       “Sourdough”\n<span class="c-sun">Button      (no name)</span>' },
          cap: 'The last one is your next small fix.',
        },
        {
          title: 'The controls run out',
          claim: 'So nobody is locked out by a closed laptop.',
          body: 'Whoever has the controls keeps them for as long as their app says so. When it goes quiet, they lapse, and the next one can take them. Taps from anybody else are turned away in the meantime.',
          specs: [['One device', 'One at the controls'], ['Watching', 'Everybody in the session who may'], ['Pictures', 'Don’t need the controls']],
          code: { title: 'above the screen', html: '<span class="c-dim">you</span>          Controlling\n<span class="c-dim">Priya</span>        Held by Maya\n<span class="c-dim">after lunch</span>  Take control' },
          cap: 'The same device, seen by three people.',
        },
        {
          title: 'Switch it off where it doesn’t belong',
          claim: 'For one computer, for agents, or for everybody.',
          body: 'A computer that shouldn’t offer its simulators doesn’t have to. You decide per computer whether it lends out its local tools, and whoever runs your Home can turn simulators off for all.',
          specs: [['One computer', 'Its “Local tools” role'], ['Agents only', 'The simulator Actions, one by one'], ['The whole Home', 'One feature switch']],
          code: { title: 'on your own server', html: 'HAPPIER_FEATURE_DEVICES_SIMULATOR_PREVIEW__ENABLED=<span class="c-sun">false</span>' },
          cap: 'It is on unless you turn it off.',
        },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about<br>simulators',
      items: [
        ['Can I test an iPhone app without a Mac?', 'Somewhere there has to be a Mac, because Apple’s simulator only runs on one. It doesn’t have to be yours, and you don’t have to sit at it: add it to Happier, and use its simulators from Windows, Linux, a browser or a phone.'],
        ['Does it work with a real phone on a cable?', 'This page is about simulators. For trying your app on real phones, see <a href="/use-cases/phone-app">how an app gets from an idea to real phones</a>.'],
        ['Do I have to set the devices up again?', 'No. Happier shows the simulators you already have in Xcode and the virtual devices you already have in Android Studio. If you want another model, add it there, and it appears in the list.'],
        ['Does Happier build my app?', 'Your agent does, with the commands your project already uses. Once it is installed on the simulator, Happier opens it, closes it, shows it and records it.'],
        ['Does it work with React Native, Flutter, SwiftUI or Kotlin?', 'Yes. What matters is that your app runs on the simulator. What it is written in makes no difference.'],
        ['Will an agent tap around in my app without asking?', 'Not unless you’ve allowed it. It looks without asking, and asks before it taps, types or changes something. You can allow each of these for good, or switch it off. <a href="/features/actions#approvals">How approvals work</a>.'],
        ['Can two of us use the same simulator?', 'Yes. One has the controls, the others watch. When the first one lets go or is gone for a while, somebody else can go on.'],
        ['Why does it stutter?', 'Mostly because of the line. In the tools beside the screen you can have fewer or smaller pictures sent. On a Linux computer, make sure your user is allowed to use KVM, or the emulator has to do everything the slow way.'],
        ['Where do recordings go?', 'Into the session, where everybody who can open it finds them. A recording you don’t want can be thrown away before it is saved.'],
        ['Which browsers show the live picture?', 'A current Chrome, Edge or Safari. The desktop and phone apps show it, too.'],
      ],
    },
  ],

  close: {
    title: 'You can throw the<br>chargers out&nbsp;now.',
    text: 'Join the 0.3 Alpha and open your app on a phone you don’t own.',
  },
};
