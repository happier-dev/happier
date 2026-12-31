// Mobile: the whole of Happier on a phone and a tablet, told as a day away from the desk. A live scene opens each chapter
// (../scenes/mobile); the real screenshots, details and facts follow it.
// Every claim is checked against the shipped app (apps/ui): notification categories and their iOS unlock requirement, the phone and tablet
// shells, terminal dock locations and the Home pairing lifecycle (a short-lived code, renewed, cancelled, or the other way round).
import { deviceAr, deviceHTML } from '../engines/phone.js';
import * as desk from '../scenes/mobile/desk.js';
import * as glance from '../scenes/mobile/glance.js';
import * as lake from '../scenes/mobile/lake.js';
import * as lock from '../scenes/mobile/lock.js';
import { themed } from '../scenes/mobile/os.js';
import * as pair from '../scenes/mobile/pair.js';
import * as pocket from '../scenes/mobile/pocket.js';
import * as reach from '../scenes/mobile/reach.js';
import * as tablet from '../scenes/mobile/tablet.js';
import * as thumb from '../scenes/mobile/thumb.js';
import * as train from '../scenes/mobile/train.js';
import * as walk from '../scenes/mobile/walk.js';
import * as widgets from '../scenes/mobile/widgets.js';
import { facts } from '../scenes/markup.js';
import { said } from '../shared/said.js';

const PHONE = { ar: 1179 / 2556 };
const go = (href, label) => `<a class="ed-quiet" href="${href}">${label} <span aria-hidden="true">→</span></a>`;
// The Voice page's phone screen. That image carries its own status bar, so a band in the app's header colour covers it and the frame draws the real one.
const voicePhone = deviceHTML(PHONE, `<div class="mb-voice">${themed('media/voice/island-phone', 780, 1688)}<i aria-hidden="true"></i></div>`);

export default {
  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes', 'said'],

  hero: {
    layout: 'center',
    title: 'Put your agents<br>in your pocket.',
    lede: 'Run, review and ship code from your phone or tablet. Go for a walk while your agents work, and hear from them only when they need you.',
    scene: pocket.html,
    mount: pocket.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'mobile-live',
      title: 'Answer without<br>opening the app.',
      lede: 'Approve a command from your lock screen, pick an answer or type one. The agent hears you and carries on.',
      html: lock.html,
      mount: lock.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'mobile-glance',
      title: 'Your lock screen says<br>only what you let it.',
      lede: 'The question waiting on you stays on the Lock Screen, in the Dynamic Island and in the Sessions widget. You choose how much each one shows, whoever is looking.',
      html: glance.html,
      mount: glance.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'mobile-widgets',
      title: 'Put the work you follow<br>on your Home Screen.',
      lede: 'Seven kinds of widget, in every size. Touch and hold one and choose Edit Widget: the list starts with what needs you&nbsp;now.',
      html: widgets.html,
      mount: widgets.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'mobile-everywhere',
      title: 'Everything from your desk.<br>Under one thumb.',
      lede: 'Not a remote: the phone app is the same Happier. The same sessions, Workflows, Browser, Computer, deployments and teammates, folded into one hand.',
      html: reach.html,
      mount: reach.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'mobile-thumb',
      title: 'Your thumb is enough.',
      lede: 'Go from session to session without letting go of the phone, or of anybody else. Try it: the bar really moves.',
      html: `${thumb.html}${facts([
        ['The tabs from your desk', 'What you have open on your computer is open on your phone, too. Turn on Sync open tabs across devices, or keep each to itself.'],
        ['You see it before you go', 'Each session says what it is doing, who waits for you and where you left a draft, before you let go.'],
        ['Your list, or your last ones', 'Choose what a swipe and a drag go through: the order of your list, or what you opened last.'],
        ['Every gesture has a switch', 'Hold the bar to keep the choice open and tap instead, and turn off what your thumb does by accident. <a href="/features/little-things">More little things</a>'],
      ])}`,
      mount: thumb.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'mobile-tablet',
      title: 'More room? It uses it.',
      lede: 'On an iPad or an Android tablet you get the wide layout: your sessions, the chat, the review and a terminal share one screen.',
      html: tablet.html,
      mount: tablet.mount,
    },
    {
      type: 'custom',
      id: 'mobile-away',
      title: 'Read the diff<br>from the train.',
      lede: 'Every change your agents make is there to read. Tap a line, say what’s wrong with it, and send all your notes at once.',
      html: `${train.html}${said('train', { cls: 'said--by' })}`,
      mount: train.mount,
      bleed: true,
    },
    {
      type: 'spotlights',
      id: 'mobile-review-more',
      label: 'A real review, on a real phone',
      items: [
        {
          id: 'mobile-review',
          flip: true,
          title: 'A whole review fits in one hand.',
          text: 'Open a session’s changed files on your phone, read each hunk and leave draft comments on the lines that matter, for Claude Code, Codex, Antigravity or OpenCode.',
          points: [
            '<strong>Edit it yourself</strong>: your drafts are kept on the phone and survive a reload. If an agent edits the same file, you compare both and apply yours safely.',
            '<strong>Send a file across</strong>: to another online device, or snap a photo straight into the project.',
            '<strong>A wrong tap never loses a commit</strong>: undoing one keeps its changes, and a force push asks first.',
          ],
          fact: `${go('/features/reviews', 'More on reviews')} · ${go('/features/files#conflict-safe', 'Local drafts &amp; transfers')}`,
          pic: { phone: 'review.detail-phone', alt: 'Happier review on a phone: one changed file with two draft line comments' },
        },
      ],
    },
    {
      type: 'custom',
      id: 'mobile-voice',
      title: 'Talk it through<br>while you walk.',
      lede: 'Start Voice in any session and steer the agent out loud. It does the work, tells you how it went and asks when it isn’t sure.',
      html: walk.html,
      mount: walk.mount,
      bleed: true,
    },
    {
      type: 'spotlights',
      id: 'mobile-voice-more',
      label: 'Voice on a phone',
      items: [
        {
          id: 'mobile-voice-island',
          flip: false,
          title: 'Read along, or hang up with one tap.',
          text: 'The Voice Island sits above the tab bar, whatever screen you’re on. It can also <a href="/features/voice-control#phone">work on your computer at home</a> while you watch.',
          points: [
            '<strong>Just dictate</strong>: use the microphone in the message field, and your words become a draft you can still change.',
            '<strong>Change devices in the middle</strong>: start talking on your laptop and continue on your phone. The first microphone steps aside.',
          ],
          fact: go('/features/voice', 'More on voice'),
          pic: { html: `<div role="img" aria-label="Voice on a phone: the Voice Island shows Speaking 2:14 above the tab bar while Claude edits SettingsModal.tsx">${voicePhone}</div>`, ar: deviceAr(PHONE), w: 300 },
        },
      ],
    },
    {
      type: 'custom',
      id: 'mobile-quiet',
      title: 'Sleep through the night.<br>Wake up to the full picture.',
      lede: 'Set the hours you do not want to be buzzed. Notifications go under the glass, and nothing is lost by&nbsp;morning.',
      html: lake.html,
      mount: lake.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'mobile-desk',
      title: 'At your desk?<br>Your phone keeps quiet.',
      lede: 'Your computer has just told you. As long as Happier is in front of you there, the phone doesn’t have to say it again.',
      html: `${desk.html}${facts([
        ['Any of your computers', 'It is enough that Happier is the window in front on one of them. When it isn’t on any, new alerts come to your phone again.'],
        ['One switch', 'Mute phone while a computer is focused, under Settings → Notifications. Leave it off if you like to hear it twice.'],
        ['Fewer alerts to begin with', 'Say in a sentence what is worth an alert at all. <a href="/features/tell-me-when">Tell me when</a>'],
      ])}`,
      mount: desk.mount,
    },
    {
      type: 'custom',
      id: 'mobile-add',
      title: 'Point your camera.<br>That’s the setup.',
      lede: 'On your signed-in computer, open Settings → Add your phone. Scan its code with Happier on your phone, or paste its pairing link, and your phone joins that Home. You can also <a class="ed-inline-link" href="/features/self-hosting#linked-homes">find a Home you already linked</a>.',
      html: pair.html,
      mount: pair.mount,
      bleed: true,
    },
    {
      type: 'ecosystem',
      id: 'ecosystem',
      title: 'Every agent you run,<br>in your pocket.',
      lede: 'They work on your computers and servers. You follow all of them from one app.',
      size: 'large',
      aria: 'Every agent you run, in your pocket',
      items: [
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'opencode', label: 'OpenCode' },
        { mark: 'antigravity', label: 'Antigravity' },
        { icon: 'phone', label: 'iPhone & Android' },
        { icon: 'devices', label: 'iPad & tablets' },
      ],
    },
    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything in the phone app.',
      lede: 'Pick one to jump to how it works.',
      items: [
        { icon: 'lock', href: '#mobile-live', title: 'Answers from the lock screen', text: 'Allow, Deny, numbered choices and replies on the notification itself, on iPhone and Android.' },
        { icon: 'shield', href: '#mobile-glance', title: 'Three levels of privacy', text: 'Status only, Title only or the full preview, with one default you can change per surface.' },
        { icon: 'pulse', href: '#mobile-glance', title: 'Live Activity and Dynamic Island', text: 'Who is working, for how long, and the question once there is one.' },
        { icon: 'apps', href: '#mobile-widgets', title: 'Seven kinds of widget', text: 'Sessions, Workflow, Triage, Reviews, Usage, Status and Metric, in every Home Screen and Lock Screen size.' },
        { icon: 'sessions', href: '#mobile-everywhere', title: 'Every session, live', text: 'The same live session on your computer and on your phone. Start, steer, stop and resume it from either.' },
        { icon: 'workflow', href: '#mobile-everywhere', title: 'Workflows, Browser and Computer', text: 'Follow a run, open the live preview, or take control of a desktop.' },
        { icon: 'rocket', href: '#mobile-everywhere', title: 'Deployments that ask first', text: 'See every environment, and approve production from wherever you are.' },
        { icon: 'pointer', href: '#mobile-thumb', title: 'Sessions under your thumb', text: 'Swipe, drag or flick the bar, or pull the title down for every open tab, also those from your computer.' },
        { icon: 'devices', href: '#mobile-tablet', title: 'A wide layout for tablets', text: 'Sessions, chat, details, diffs and a docked terminal, side by side.' },
        { icon: 'review', href: '#mobile-review', title: 'Reviews with line comments', text: 'Read each hunk, leave drafts on lines, and send them to the agent together.' },
        { icon: 'voice', href: '#mobile-voice', title: 'Voice and dictation', text: 'Talk to any session, or speak a message and send it as text.' },
        { icon: 'moon', href: '#mobile-quiet', title: 'Quiet hours and sounds', text: 'Several windows a week in your own time zone, and one tone for what is urgent.' },
        { icon: 'machines', href: '#mobile-desk', title: 'Quiet while you’re at your desk', text: 'No second alert on your phone while Happier is in front of you on a computer.' },
        { icon: 'link', href: '#mobile-add', title: 'One scan to add a device', text: 'A code that works once, with nothing to type. Restore with a scan or your recovery key.' },
      ],
    },
    {
      type: 'extras',
      id: 'everything-else',
      title: 'Small things<br>your thumb will notice.',
      items: [
        { icon: 'terminal', href: '/features/terminal#phone-terminal', title: 'A terminal for thumbs', text: 'Esc, Tab and Ctrl in a real key row, arrows that float under your thumb, and splits you swipe between.' },
        { icon: 'code', href: '/features/files', title: 'An editor for thumbs', text: 'Edit the real files on your machine, with a row of keys for indents, symbols and Save.' },
        { icon: 'file', href: '/features/office-files', title: 'One price in the offer', text: 'Open an Excel, Word or PowerPoint file, put a finger on the place and say what should be there.' },
        { icon: 'bell', href: '/features/little-things#sounds', title: 'You know it’s yours', text: 'A sound for each kind of alert, or one you add yourself.' },
        { icon: 'clock', href: '/use-cases/ten-minutes', title: 'Ten minutes between two things', text: 'See who waits, answer them together, put the phone away.' },
        { icon: 'inbox', title: 'Swipe it away for later', text: 'Swipe a session to settle or snooze it. New activity or a question brings it back.' },
        { icon: 'sliders', title: 'Your own bottom bar', text: 'Choose what sits on the bar and what waits in More. Hold a tab to move it.' },
        { icon: 'pointer', title: 'You can feel it move', text: 'A light tap when you pick something up, and a soft tick when it finds a new place. Turn it off if you’d rather not.' },
        { icon: 'plan', title: 'Your draft follows you', text: 'Start a message on one device. It’s waiting in the same session on the other.' },
        { icon: 'bot', href: '/features/bots', title: 'Your Bots, in a row', text: 'Their faces sit above your sessions. Tap one to talk to it.' },
        { icon: 'machines', href: '/features/machines', title: 'Keep running, or stop', text: 'When a computer is about to stop an idle session, the alert on your phone lets you decide.' },
        { icon: 'channels', href: '/features/channels', title: 'Or answer from your chat app', text: 'Link a session to Slack, Discord or Telegram, and approve it in Happier.' },
      ],
    },
    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'How Happier works on iPhone, iPad and Android.',
      lede: 'Everything on this page is in the Happier app for iOS, iPadOS and Android.',
      rows: [
        {
          title: 'Lock-screen answers',
          claim: 'Allow, Deny, choices and replies without opening the app',
          body: 'Verify delivery with a connection and push test in notification settings. Permission requests carry Allow and Deny, with Deny in red. Agent questions carry numbered choices and a Reply field. On iPhone, the system asks you to unlock before an answer is sent. On Android, Happier sends it in the background. Anything you have not answered waits under Needs you.',
          specs: [
            ['iPhone', 'Unlock required before an answer is sent'],
            ['Android', 'Answers sent in the background'],
            ['Verification', 'Connection and push test in notification settings'],
            ['Machine Guard', 'Keep running or Stop, right from the alert'],
          ],
          cap: 'My work on a phone: one session waiting under Needs you, three working.',
          pic: { phone: 'sessions-list.hero-phone', alt: 'Happier My work list on a phone with one session under Needs you and three working' },
        },
        {
          title: 'Phone and tablet layouts',
          claim: 'One screen at a time on phone, the wide layout on tablet',
          body: 'Phones show one focused screen at a time, built for one hand. Inside a session, the bottom bar holds the agent, Files, Git, Tabs and the Terminal: choose what sits on it and what waits in More, hold a tab to move it, or swipe the bar sideways to switch sessions. iPad and Android tablets get the wide layout: your sessions beside the chat, plus details, diffs and a terminal docked at the bottom or the side.',
          specs: [
            ['Phone', 'One screen at a time, tab bar within thumb reach'],
            ['Session bar', 'Agent, Files, Git, Tabs and Terminal, arranged your way'],
            ['Tablet', 'Sessions, chat and details side by side'],
            ['Terminal', 'Docked at the bottom or the side'],
          ],
          cap: 'A live session on a phone, one view in focus.',
          pic: { phone: 'control-room.phone', alt: 'A live Claude Code session on a phone with two tool calls and the composer' },
        },
        {
          title: 'Quiet hours, surface by surface',
          claim: 'Only the sound stops. Everything you can look at stays up to date',
          body: 'During quiet hours a notification is not sent to your phone; it waits in your Inbox, and the surfaces you glance at go on without a sound. By day your phone uses two tones: Urgent for permission requests and questions, Soft for everything else, such as finished turns, started sessions and tasks. You can set several windows a week in your own time zone, and a window may cross midnight.',
          specs: [
            ['Phone', 'By day the Urgent or Soft tone; at night not sent, waits in your Inbox'],
            ['Live Activity', 'Updates by day, updates silently at night'],
            ['Widgets', 'Update by day, update silently at night'],
            ['App badge', 'Counts, and keeps counting'],
            ['Desktop notch', 'Shows, and keeps showing'],
            ['Webhooks', 'Delivered at any hour'],
          ],
          code: {
            title: 'An example week, Amsterdam time',
            html: `<span class="c-sun">Weeknights</span>   Mon to Fri   23:00 to 07:30
<span class="c-sun">Weekends</span>     Sat and Sun  00:30 to 09:30

<span class="c-dim">02:14  A Codex session asks to run a migration</span>
       phone     not sent, waits in your Inbox
       badge     3
       widget    updated, no sound
<span class="c-dim">07:30  The window ends</span>
       phone     ready to ring again`,
          },
          cap: 'What one question does at two in the morning.',
        },
        {
          title: 'Add your phone',
          claim: 'One short-lived code, nothing to type',
          body: 'On your computer, open Settings → Add your phone and choose a Home. Scan its code with Happier on your phone, or paste its pairing link. The code works once, expires after a few minutes, and you can cancel it. Setting up a new phone? It can show its own code instead: scan it from a device you already use and approve it there. Once connected, customize your Home widgets and start a Session from your preferred composer.',
          specs: [
            ['Code', 'One Home, works once, expires in minutes'],
            ['Other way round', 'The new phone shows a code, a signed-in device approves it'],
            ['Get the app', 'iPhone and iPad on the App Store, Android on Google Play or as a direct APK'],
          ],
          cap: 'Your Home on a phone once it has joined.',
          pic: { phone: 'home.phone', alt: 'Happier Home on a phone: 2 sessions working and 1 waiting in the Inbox' },
        },
      ],
    },
    {
      type: 'faq',
      title: 'Phone and tablet FAQ.',
      items: [
        [
          'Where do I get Happier for iPhone, iPad and Android?',
          'Happier for iPhone and iPad is one download on the App Store. On Android, get it from Google Play, or download the APK from GitHub Releases with no Google account needed. Running happier auth login in a terminal also prints both store links.',
        ],
        [
          'Do Allow and Deny work without opening the app?',
          'Yes. Permission requests come with Allow and Deny buttons, and questions come with numbered choices or a Reply field. On iPhone, the system asks you to unlock before the answer is sent. On Android, the answer is sent in the background. Anything you have not answered stays under Needs you in the app.',
        ],
        [
          'Can I tell a permission request from a finished session without looking?',
          'Yes. Permission requests and agent questions use the Urgent tone, and everything else uses Soft. You can pick other Happier tones, use the system sound or turn sound off, and on Android each tone gets its own notification channel you can tune.',
        ],
        [
          'Can I keep project names and commands off my lock screen?',
          'Yes. Live Activities, widgets and notifications each show Status only, Title only or the full preview, with one default you can override per surface. When a surface is set to show less, tapping it opens the session instead of acting on it.',
        ],
        [
          'Which widgets can I add to my iPhone?',
          'Seven kinds: Sessions, Workflow, Triage, Reviews, Usage, Status and Metric, on iOS 17 and later. Each comes in small, medium and large and in the three Lock Screen sizes. Touch and hold one and choose Edit Widget to pick the Session, Workflow, queue, check or saved PostHog Insight it follows.',
        ],
        [
          'Will Happier wake me up at night?',
          'Not during your quiet hours. Notifications stay silent while your Live Activity, widgets and badge keep updating, and anything that needs you waits in your Inbox. You can set several windows per week in your own time zone, and they can cross midnight.',
        ],
        [
          'How do I switch between sessions on my phone?',
          'Swipe the bar at the bottom of a session sideways for the next or previous one, or drag it up and slide to one of your open tabs and recent sessions. A quick flick opens the one before. Pull the session’s title down for all tabs, or hold the bar and let go to pick with a tap. Each gesture has its own switch under Settings → Session.',
        ],
        [
          'Why does my phone buzz when I am at my computer anyway?',
          'It doesn’t have to. Turn on Mute phone while a computer is focused under Settings → Notifications, and alerts stay off your phone while a Happier window is in front on any of your computers. New ones come back as soon as none is.',
        ],
        [
          'Is the phone app a remote control or the full app?',
          'The full app. Sessions, reviews, Workflows, the Browser, Computer, deployments, discussions and team settings all work on a phone, laid out for one hand, and on iPad in the wide layout.',
        ],
        [
          'Do I have to type anything to add my phone?',
          'No. On your computer, open Settings → Add your phone, then scan its code with Happier on your phone or paste its pairing link. Your phone joins that Home, signed in as you. The code works once and expires after a few minutes.',
        ],
        [
          'How do I restore my account on a new phone?',
          'Choose Restore account. Scan the code from Settings → Add your phone on a device you already use, or let the new phone show a code and approve it from that device. You can also sign in with your recovery key.',
        ],
        [
          'Can I use a terminal or edit code on my phone?',
          'Yes. The terminal has a real key row with Esc, Tab and Ctrl, an arrow pad under your thumb, and splits you swipe between. The editor has a row of keys for indents, symbols and Save. Both work on the real files on your machine, never on the phone itself.',
        ],
        [
          'Can my phone open the localhost page my agent is building?',
          'Yes. Open it from the session: it reaches your phone through a private tunnel, without a port to open. You can attach the page to your next message, mark up the exact element and send it back.',
        ],
        [
          'Which Happier Home does my phone use?',
          'Any Home you add. Each keeps its own sign-in, so your own server and Happier Cloud can sit side by side in one app. A notification opens the session on the Home it came from.',
        ],
        [
          'How do I share diagnostics when reporting an issue?',
          'Choose which diagnostics to include and review them before you send. Nothing is uploaded without your review.',
        ],
      ],
    },
  ],

  close: {
    title: 'Keep every agent within reach.',
    text: 'Happier for iPhone and iPad on the App Store, and for Android on Google Play or as a direct APK.',
  },
};
