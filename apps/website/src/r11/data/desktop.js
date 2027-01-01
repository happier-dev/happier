// Desktop: the app on your own screen. The page is a desk: the notch opens over your work, a conversation is pulled off into its own
// window, the windows of a house close while the light stays on, an instant photo says what a paragraph can't, a strip of film shows the
// bug, a Bot lives on the wallpaper, and the evening shines through the window. Live scenes: ../scenes/desktop.
import * as ask from '../scenes/desktop/ask.js';
import * as desk from '../scenes/desktop/desk.js';
import * as film from '../scenes/desktop/film.js';
import * as glass from '../scenes/desktop/glass.js';
import * as house from '../scenes/desktop/house.js';
import * as keys from '../scenes/desktop/keys.js';
import * as pet from '../scenes/desktop/pet.js';
import * as photo from '../scenes/desktop/photo.js';
import * as screen from '../scenes/desktop/screen.js';
import * as settings from '../scenes/desktop/settings.js';
import * as tear from '../scenes/desktop/tear.js';
import { KEYBOARD } from '../generated/actions-catalog.js';
import { facts, logo } from '../scenes/markup.js';

/* The desktop app's own captures (2880 x 1880), one for each theme. */
const CAPTURE = { lab: 'computer-use/capture-window', size: [2880, 1880] };
const ANNOTATOR = { r11: 'computer-use/annotator-tools', size: [2880, 1880] };
const RECORDING = { r11: 'computer-use/recording-editor', size: [2880, 1880] };

/** What each system gets, from docs getting-started/get-the-apps and organize/attention-surfaces. */
const SYSTEMS = [
  ['apple', 'macOS', 'Apple Silicon and Intel, as a DMG', ['The notch wraps the camera', 'The desktop blurs behind it', 'Files open in Quick Look', 'Happier lives in the menu bar']],
  ['windows', 'Windows', 'x64, as an installer', ['The notch floats, or docks to an edge', 'Happier lives in the system tray', 'Happier’s own title bar or the Windows one', 'Glass around the app on Windows 11']],
  ['linux', 'Linux', 'x64, as an AppImage, DEB or RPM', ['The notch floats, or docks to an edge', 'Happier lives in the system tray', 'Global shortcuts on Wayland where your desktop offers them', 'The same themes, in solid colour']],
];
const systemsHTML = `<ul class="os">${SYSTEMS.map(([mark, name, file, points]) => `<li><i>${logo(mark)}</i><h3>${name}</h3><p>${file}</p><ul>${points.map((p) => `<li>${p}</li>`).join('')}</ul></li>`).join('')}</ul>
<p class="ed-more"><a href="/download">Download Happier <span aria-hidden="true">→</span></a></p>`;

export default {
  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Look up. Answer.<br>Keep working.',
    lede: 'The Happier desktop app puts your agents at the top of your screen. See who needs you, approve a command or reply, without leaving the app you’re in.',
    scene: screen.html,
    mount: screen.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      title: 'Every agent you run, on macOS, Windows and Linux.',
      items: [
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'opencode', label: 'OpenCode' },
        { mark: 'antigravity', label: 'Antigravity' },
        { mark: 'cursor', label: 'Cursor' },
        { mark: 'linux', label: 'macOS, Windows & Linux' },
      ],
    },
    {
      type: 'custom',
      id: 'docks',
      title: 'It finds its place<br>on every screen.',
      lede: 'Dock Happier at the top, left or right edge of your screen, or let it float. An answer on one computer is an answer on all of them.',
      html: desk.html,
      mount: desk.mount,
      bleed: true,
    },
    { type: 'custom', id: 'notch-settings', label: 'Notch settings', html: settings.html, mount: settings.mount },

    {
      type: 'custom',
      id: 'windows',
      title: 'Pull any conversation<br>into its own window.',
      lede: 'Keep it beside your editor. Send it back to the main window when you are done.',
      html: `${tear.html}${facts([
        ['A window for each conversation you are keeping an eye on.', 'Open any session or Bot in its own window. A Bot’s window carries the Bot rail in its title bar: click another face and the same window switches Bot.'],
        ['Your draft comes along.', 'Moving a tab out takes its draft with it, and closing the window gives the tab back. Each Bot has its own.'],
        ['Straight from the notch.', 'Answer a Bot right there, or right-click it: Open in window, or Open in the overlay.'],
        ['Several full Happier windows', 'Each on any Home or project.'],
      ])}`,
      mount: tear.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'menu-bar',
      title: 'Close every window.<br>Happier keeps working.',
      lede: 'It stays in the menu bar on a Mac and in the system tray on Windows and Linux, and so do your agents.',
      html: `${house.html}${facts([
        ['Everything at hand', 'Capture or record your screen, open Happier, or restart the background service, from one small menu.'],
        ['Starts with your computer.', 'Turn on Start at login once.'],
        ['Updates when you say so', 'The app tells you when a signed update is ready. Install it from the menu bar.'],
        ['It never quits by surprise.', 'Stopping a background service asks first, and says which sessions would end.'],
      ])}`,
      mount: house.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'capture',
      title: 'Show your agent the screen, not a paragraph about it.',
      lede: 'One key takes the picture, from any app. Blur what’s private, and send it straight into a session.',
      html: photo.html,
      mount: photo.mount,
      bleed: true,
    },
    {
      type: 'spotlights',
      id: 'capture-more',
      label: 'Capture and mark up',
      items: [
        {
          id: 'capture-window',
          title: 'Capture any window. Blur what’s private.',
          text: 'Press the shortcut from any app, mark up what matters, and send it straight into a session. Blur is drawn into the image on your computer, so the secret never leaves it.',
          points: ['<strong>⇧⌘2</strong> on macOS, <strong>Ctrl+Shift+2</strong> on Windows and Linux', 'Arrows, boxes, text, numbered steps, highlights, crop and blur', 'Send now, or add it to a draft for later'],
          link: { href: '/features/computer-use#screen-capture', label: 'More on screen capture →' },
          pic: { ...CAPTURE, crop: [1318, 718, 1506, 1040], mcrop: [1538, 1053, 1072, 430], alt: 'The Capture window over a checkout page: the cut-off total boxed and marked 1 and 2, a note, the session Fix checkout total clipping, Add to draft and Send. Mark it up, pick a session, send.' },
        },
      ],
    },
    {
      type: 'custom',
      id: 'record',
      title: 'Record the bug.<br>Pin the frames that explain it.',
      lede: 'Your agent reads the moments you pinned, with their timestamps, and the note you gave each one.',
      html: film.html,
      mount: film.mount,
      bleed: true,
    },
    {
      type: 'spotlights',
      id: 'record-more',
      label: 'Trim, pin and draw',
      items: [
        {
          id: 'recording-editor',
          wide: true,
          title: 'Trim it. Mark it. Send&nbsp;it.',
          text: 'Recording runs from a quiet timer in your menu bar, with nothing floating over what you film. Trim the clip, pin the moments that matter and add a note to each.',
          points: ['<strong>Pause, resume and stop</strong> from the menu bar.', '<strong>Draw on any paused frame</strong> with the same tools.', '<strong>Blur a frame</strong> and the raw video stays off.'],
          pic: { ...RECORDING, crop: [0, 0, 2880, 1880], mcrop: [1080, 1172, 640, 212], alt: 'The recording editor: a 0:42 clip trimmed to 0:34, frames pinned at 0:11 and 0:18 with notes, an arrow drawn on the paused frame, and Send.' },
        },
        {
          id: 'annotator',
          flip: true,
          title: 'Point at it, instead of explaining where it is.',
          text: 'The annotator is the same for a capture and for a paused frame. Rather talk? <a href="/features/voice-control">Hold a key and let Voice look at it with you</a>.',
          points: ['Arrows, boxes, steps, highlights, crop and blur, in the colour and stroke you pick', 'The email and the card number are blurred before the picture goes anywhere'],
          pic: { ...ANNOTATOR, crop: [640, 176, 1600, 1336], mcrop: [1570, 795, 640, 392], alt: 'The annotator on a checkout capture: arrow, box, numbered steps and a highlight, the colour and stroke picker open, and the email and card number blurred.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'pet',
      title: 'Somebody lives<br>on your desktop.',
      lede: 'Keep one of your Bots on screen as a small pet that shows what it’s up to. Pick it up and put it where you like.',
      html: `${pet.html}${facts([
        ['It sits outside the app window.', 'On top of whatever you have open, as large as you choose. Tuck it away when you want the space.'],
        ['It only says what it may.', 'Its bubble follows the privacy, mute and quiet-hours choices of your Home.'],
        ['Bots, pets or your own', 'Pick one from the Store, or describe one and Codex draws it in a new session. <a href="/features/little-things#pets">Meet the pets</a>'],
        ['On all your devices', 'New pets join your account, and each device decides for itself. <a href="/features/bots">More on Bots</a>'],
      ])}`,
      mount: pet.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'keys',
      title: 'Hold one key.<br>See all the others.',
      lede: 'Hold ⌘, or Ctrl on Windows and Linux, and every shortcut shows itself. Try it here, on your own keyboard.',
      html: `${keys.html}${facts([
        [`${KEYBOARD.bound} shortcuts`, 'In the desktop app from the start, and you can rebind any of them. <a href="/features/actions#shortcuts">See them all</a>'],
        ['A key for anything', 'Give an Action or one of your saved Workflows a key of its own.'],
        ['From any app', 'Capture answers wherever you are. Recording a clip and a quick shot of the window in front can have a key too.'],
        ['Hold to talk', 'Hold your Voice key in the background, speak, and let go to send.'],
      ])}`,
      mount: keys.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'themes',
      title: 'Match your editor.<br>Let your wallpaper through.',
      lede: 'Pick a built-in theme or import the one from your editor, and every surface follows: text, controls, diffs and code. Turn on glass, and your desktop shows through, frosted just enough to read.',
      html: `${glass.html}${glass.more}`,
      mount: glass.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'ask-for-a-look',
      title: 'Or say what it should look like.<br>Watch it change.',
      lede: 'Ask an agent for the look you have in mind. The whole app takes it on in front of you, and you keep it or undo it.',
      html: `${ask.html}${ask.more}`,
      mount: ask.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'systems',
      title: 'macOS, Windows and Linux.',
      lede: 'The same Happier on each, at home in the way each one works.',
      html: systemsHTML,
    },
    {
      type: 'extras',
      id: 'native',
      title: 'Make Happier fit the way you work.',
      items: [
        {
          icon: 'sessions',
          title: 'New sessions where you want them',
          text: 'New session docks at the bottom of the window, so the page you were on stays in view. Prefer a modal or a screen of its own? Choose it in Settings.',
          href: '/features/sessions',
        },
        {
          icon: 'folder',
          title: 'Everything one step away',
          text: 'Choose how Home looks at first open, customize Home widgets and the session sidebar, reach sign-in and recovery, connect a Terminal or phone, and start a Session from your preferred composer. Hide the sidebar with ⌘B (Ctrl+B) when you need room.',
        },
        {
          icon: 'bell',
          title: 'Notifications you can act on',
          text: 'Allow a command or answer a question right from the system notification.',
          href: '/features/actions',
        },
        {
          icon: 'sound',
          title: 'Hear which one needs you',
          text: 'An urgent tone when a session asks for permission, a soft one when it finishes. Pick from a dozen Happier tones, or add your own.',
        },
        {
          icon: 'keyboard',
          title: 'Keyboard first',
          text: 'Hold ⌘, or Ctrl on Windows and Linux, to see every shortcut on screen. Rebind any of them, or give an Action a key of its own.',
          href: '/features/actions#shortcuts',
        },
        {
          icon: 'file',
          title: 'Quick Look',
          text: 'Preview a file from a session with macOS Quick Look, without opening another app.',
        },
        {
          icon: 'search',
          title: 'Search everything',
          text: 'Press ⌘K, or Ctrl+K, to find commands, sessions, projects, settings, messages, files and commits in one list.',
          href: '/features/search',
        },
        {
          icon: 'bot',
          title: 'A Bot on your desktop',
          text: 'Keep one of your Bots on screen as a small pet that shows what it’s up to.',
          href: '#pet',
        },
        {
          icon: 'lock',
          title: 'Direct, encrypted connection',
          text: 'The app reaches your machines over a direct encrypted tunnel, and uses a relay only when it has to.',
        },
        {
          icon: 'team',
          title: 'Set up by your IT team',
          text: 'Admins can install a machine policy file so every computer starts with your team’s defaults.',
          href: '/features/teams',
        },
        {
          icon: 'server',
          title: 'Set up your machines from the app',
          text: 'The setup wizard installs Happier on this computer, adds a server over SSH, and runs your own relay, step by step, with no terminal.',
          href: '/features/machines',
        },
        {
          icon: 'devices',
          title: 'Several windows, several Homes',
          text: 'Open more full Happier windows, each on any Home or project. Quit closes them all at once.',
          href: '#windows',
        },
        {
          icon: 'rocket',
          title: 'Starts with your computer',
          text: 'Turn on Start at login and install updates from the menu bar when they’re ready.',
        },
      ],
    },
    {
      type: 'faq',
      title: 'Questions about the desktop app',
      items: [
        [
          'My computer has no notch. Does this still work?',
          'Yes. Dock the notch to the top, left or right edge of any screen, or let it float. On Windows, Linux and external displays it’s a floating island you can drag anywhere.',
        ],
        [
          'What can I do from the notch without opening Happier?',
          'Allow a command once or always, deny it, answer a Bot’s question, and reply to a Bot in place. Right-click any Bot to open its conversation in a window instead. Workflow Runs, Reviews and Triage items you follow sit in the same list: a running Workflow shows its step, and a step or Review waiting on you opens with one button.',
        ],
        [
          'Will it cover my full-screen apps?',
          'Only if you want it to. Turn on “Keep on top of full-screen apps” in the desktop settings, or leave it off and the notch stays out of the way.',
        ],
        [
          'Does blur really keep secrets off the server?',
          'Yes. Blur is drawn into the image on your computer before it’s attached, so the original pixels are never uploaded.',
        ],
        [
          'What happens when I close every window?',
          'Happier keeps running in the menu bar. From there you can capture or record your screen, manage background services, and open the app again.',
        ],
        [
          'Which computers does it run on?',
          'Macs with Apple Silicon or Intel, Windows on x64, and Linux on x64 as an AppImage, a DEB or an RPM. Every download comes with checksums and a post-quantum signature.',
        ],
        [
          'How does it update?',
          'The app looks for updates by itself and shows a banner when one is ready. It downloads a signed bundle and restarts when you say so, or you install it from the menu bar.',
        ],
        [
          'Do the shortcuts work while I’m in another app?',
          'Yes. Capture answers to ⇧⌘2 on macOS and Ctrl+Shift+2 on Windows and Linux from any app, and you can give recording and Voice a key of their own. On Linux with Wayland your desktop has to offer global shortcuts; Voice then starts and ends with a press instead of a hold.',
        ],
        [
          'Can the notch hide what my agents are working on?',
          'Yes. Set it to status only, titles only, or with a preview. With status only you see that something needs you, and read the rest in its own window.',
        ],
      ],
    },
  ],

  close: {
    title: 'Keep every agent at the top of your screen.',
    text: 'The Happier desktop app for macOS, Windows and Linux. Open source and end-to-end encrypted.',
  },
};
