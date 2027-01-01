// Voice: somebody you talk with, who knows every page of the app, your computer's screen and all your sessions. Live scenes (../scenes/voice)
// open the chapters; real screenshots and details follow. /features/voice-control is the deep page about the screen: how it shows, acts and stops.
// Truth for the screen: .project/plans/2026-12-16-voice-visual-assistance-and-control and apps/docs/content/docs/voice.
// What the page may say: Happier Voice is shown as the full feature it is, and nobody behind it is ever named; no speed
// numbers; Codex Live reads requests aloud and its approvals stay tap-only; a message goes to the one session its name identifies.
import { facts } from '../scenes/markup.js';
import * as bags from '../scenes/voice/bags.js';
import * as buttons from '../scenes/voice/buttons.js';
import * as cans from '../scenes/voice/cans.js';
import { facesHTML, mount as mountFaces } from '../scenes/voice/faces.js';
import * as find from '../scenes/voice/find.js';
import * as mouse from '../scenes/voice/mouse.js';
import * as plane from '../scenes/voice/plane.js';
import * as radio from '../scenes/voice/radio.js';
import * as stove from '../scenes/voice/stove.js';
import * as street from '../scenes/voice/street.js';
import * as thisOne from '../scenes/voice/this.js';
import * as valley from '../scenes/voice/valley.js';

// The app's screens. Every crop ends in a gap of the app, with some of its own background around what it shows.
const ISLAND = { lab: 'voice/island', size: [2880, 1880] };
const TRANSCRIPT = { lab: 'voice/transcript', size: [2880, 1880] };
const NEEDS_YOU = { lab: 'voice/needs-you', size: [2882, 1880] };
const SETUP_TRYIT = { r11: 'voice/setup-tryit-ok', size: [1440, 940], density: 1 };
const SETTINGS_DICTATION = { r11: 'voice/settings-dictation', size: [2880, 2360] };
const CONTINUE_PHONE = { r11: 'voice/continue-phone-ok', size: [1440, 940], density: 1 };
const SETTINGS_PRIVACY = { r11: 'voice/settings-privacy', size: [2880, 4360] };

const link = (href, label) => `<a href="${href}">${label} <span aria-hidden="true">→</span></a>`;
/** The points of a chapter, `<strong>Title.</strong> text`, as the quiet facts under its scene. */
const told = (points) => facts(points.map((p) => p.match(/^<strong>(.+?)\.?<\/strong> (.+)$/).slice(1)));

/* ── The engines (#pipeline): equal ways to run Voice; all of them steer the same sessions and run the same Actions. ── */
const ENGINES = [
  {
    id: 'happier', tab: 'Happier Voice', idea: 'Happier runs it for you, with no setup and no keys.',
    facts: [
      ['Run by Happier', 'Happier runs the voice engine for you. There is nothing to install, no provider account to create, and no key to paste.'],
      ['Included in paid plans', 'Included with every paid plan, with remaining minutes tracked in Plans and prepaid packs when you want extra time. Metered features stop at your limit; you are never billed past your plan.'],
      ['What happens to your audio', 'Happier Voice processes audio in transit rather than end-to-end encryption, and Happier does not log your transcripts or tool results.'],
    ],
  },
  {
    id: 'pipeline', tab: 'Your own pipeline', idea: 'On your own hardware, with local models and your own coding agents, or with your own keys.',
    facts: [
      ['Hear', 'On-device transcription on your own speech hardware, or a speech service with your key.'],
      ['Think', 'A local model, your connected OpenAI or Anthropic account, or your coding session.'],
      ['Speak', 'On-device neural voices, or a speech service with your key.'],
      ['It can all stay at home', 'When Hear, Think, and Speak all run on your own hardware, audio and reasoning stay local; a remote coding session or cloud model still uses its own connection.'],
    ],
  },
  {
    id: 'realtime', tab: 'Realtime providers', idea: 'OpenAI Realtime, ElevenLabs, xAI or Codex Live, with your key.',
    facts: [
      ['Realtime providers you bring', 'One realtime provider runs the whole speech-to-speech loop, Hear → Think → Speak, on your own account.'],
      ['Straight to the provider', 'Audio flows straight between your device and the provider you choose.'],
      ['Your account or key', 'Your key stays an encrypted Saved Secret.'],
    ],
  },
];

const BRIEF = [
            '<strong>Priority-ordered by design.</strong> Waiting approvals and broken runs always come before routine finished status.',
            '<strong>Include in Voice.</strong> Turn it on for a session you follow, and Voice keeps that session in context while you talk.',
            '<strong>Get an alert after you hang up.</strong> With phone notifications on, ask Voice to notify you once when a Session or Run finishes or needs you, then end the call.',
            '<strong>Non-blocking awareness.</strong> Keep talking to Voice even while a coding Session is parked waiting on a permission prompt.',
];

/* ── Under the Hood code proof panels ─────────────────────────────────────────────────────────────────────────────────── */
const ACTIONS_CODE = {
  title: 'Start voice from the command line',
  copy: 'happier session voice-agent start',
  html: `<span class="c-dim"># Start the Voice agent on this machine</span>
<span class="c-sun">$</span> happier session voice-agent start

<span class="c-dim"># Local speech runs on your machine</span>
<span class="c-dim"># Every Voice control is an Action:</span>
start · end · mute toggle · Brief me · say this now · open history`,
};

const MATRIX_CODE = {
  title: 'Voice engines & verified neural packs',
  html: `<span class="c-sun">Three ways to run the voice engine</span>
  Happier Voice       · run by Happier, no setup, no keys
  Your own pipeline   · Hear, Think, Speak: each on-device or your key
  Realtime providers  · OpenAI Realtime · ElevenLabs · xAI · Codex Live

<span class="c-sun">Verified Local Neural Packs</span>
  Streaming STT · Sherpa Zipformer English (73 MB)
  Batch STT     · Parakeet v3 (25 languages)
  Neural TTS    · Kokoro TTS`,
};

const POLICY_CODE = {
  title: 'Team policy for voice',
  copy: '{\n  "features": {\n    "deny": ["voice"]\n  }\n}',
  html: `<span class="c-dim"># Disable Voice fleet-wide on managed desktops &amp; CLIs</span>
{
  <span class="c-sun">"features"</span>: {
    <span class="c-sun">"deny"</span>: [<span class="c-sun">"voice"</span>]
  }
}

<span class="c-dim"># Privacy defaults</span>
File paths     : <span class="c-sun">off until you turn them on</span>
Tool details   : <span class="c-sun">off until you turn them on</span>
Happier Voice audio : <span class="c-sun">hosted bridge</span>
External audio      : <span class="c-sun">provider connection</span>`,
};

const SDK_CODE = {
  title: 'Voice for plugins',
  html: `<span class="c-dim"># Add a custom speech provider</span>
register a speech-to-text, text-to-speech, or realtime engine

<span class="c-dim"># Reuse Happier's native Voice controls in plugin screens</span>
live voice status · animated voice mark · dictation button

<span class="c-dim"># Speak notifications aloud without opening the mic</span>
Say this now · stop playback`,
};

export default {
  look: 'scenes',
  styles: ['scenes', 'voice-app'],

  hero: {
    layout: 'center',
    title: 'Talk to your agents.<br>Talk to your screen.',
    lede: 'Voice is a colleague who knows all your sessions, and sees what you show it. Ask how it’s going, or what this button does. It talks back, points, and does it for you.',
    scene: cans.html,
    mount: cans.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'knows-the-page',
      title: 'Say “this”.<br>It knows which one.',
      lede: 'Every page of the app tells Voice and Side Chat what you are looking at. Ask about it, or ask for a change. You never explain where you are.',
      html: `${thisOne.html}<p class="ed-more">${link('/features/sessions#side-chat', 'More on Side Chat')}</p>`,
      mount: thisOne.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'finds-it',
      title: 'Don’t look for it.<br>It takes you there.',
      lede: 'Ask where something is, and the app goes there by itself and rings it. Or have Voice do it for you: it can do almost everything you can do in Happier.',
      html: find.html,
      mount: find.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'draws-on-your-screen',
      title: 'Too many buttons?<br>It circles yours.',
      lede: 'Share any program on your computer and ask. Voice draws right on it: a ring, an arrow, a number for each step. You can draw too.',
      html: buttons.html,
      mount: buttons.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'does-it',
      title: 'You talk.<br>It moves the mouse.',
      lede: 'Voice clicks, types and drags in your browser and your programs. Say “wait” and it stops in mid-air. Take the mouse and it lets go. Sending, buying and deleting wait for your yes.',
      html: `${mouse.html}${facts([
        ['You pick what it sees', 'One browser tab, one window or the whole screen. Choose See, or See and use. Nothing is shared by itself.'],
        ['It needs a model with eyes', 'To look at your screen, Voice uses a model that reads images. You choose which one.'],
        ['From your phone too', 'Talk on your phone, and it works on your computer at home. <a href="/features/voice-control">Everything about voice control</a>.'],
        ['Agents can do it as well', 'Your sessions can use a computer too, to test and finish work. <a href="/features/computer-use">See computer use</a>.'],
      ])}`,
      mount: mouse.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'pipeline',
      title: 'Choose who thinks,<br>hears and speaks.',
      lede: 'Your subscriptions, your own keys, or all of it on your own computer. Or Happier Voice, included with every paid plan. The same choice decides who sees your screen. Switch any time.',
      html: facesHTML({ engines: ENGINES, start: ENGINES.findIndex((e) => e.id === 'pipeline'), label: 'Mix cloud realtime voice, local neural speech packs, or your own speech server',
        after: `<p class="vfa__all">Three ways to run the voice engine: your own setup, a realtime provider, or Happier Voice. All three work with your coding sessions and Happier Actions; approval and history controls follow each engine’s capabilities.</p><p class="ed-more">${link('/plans', 'See Happier Cloud plans')}<span>Export or self-host anytime.</span></p>` }),
      mount: mountFaces,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'voice-agent',
      title: 'Stop watching the pots.<br>The right one whistles.',
      lede: 'Talk through a design or debugging decision while your other sessions keep running. When one you follow has a question or needs permission, Voice says which one and brings it to you.',
      html: `${stove.html}${facts([
        ['Talk things through', 'Ask how a branch is going, think out loud about the next step, and tell Voice which named session should receive the instruction. It checks the session instead of guessing and confirms when the message lands.'],
        ['It watches followed sessions during a call', 'Turn on Include in Voice for any session you follow. While you are in a supported Voice conversation, waiting requests and questions from that session surface aloud with the session name.'],
        ['Answer or tap without losing your place', 'Respond by voice in supported modes, or tap the approval card that appears beside the call. Ending the call leaves running sessions untouched; mobile notifications handle alerts when no call is open.'],
      ])}<p class="ed-more">${link('#brief-me', 'See how Brief me orders alerts')}</p>`,
      mount: stove.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'across-sessions',
      title: 'Say who. Say what.<br>The right window opens.',
      lede: 'Ask Voice to check, message, approve or answer for any session. It works with every session you follow, not only the one on screen.',
      html: `${street.html}${facts([
        ['The same Actions as the app', 'Voice runs the same Actions as the app, with the same approval rules, and names the session it acted on. Ask it to discard your changes in one file and check that file on the approval card.'],
        ['One conversation, every session', 'Start from Home to talk across your sessions, or start from one session and stay with it while you look at other screens.'],
        ['You keep the last word', 'Voice decides a request only as you said it. You can also tap the card, or turn spoken approvals off mid-call.'],
      ])}`,
      mount: street.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'brief-me',
      title: 'The morning news,<br>about your work.',
      lede: 'Tap Brief me on Home, or ask “What needs me?” during a call. You hear waiting requests first, then failed runs, then ready sessions, by the names you see in the app.',
      html: `${radio.html}${told(BRIEF)}`,
      mount: radio.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'go-through',
      title: 'Five questions.<br>One walk home.',
      lede: 'Say “Go through my questions”. Voice reads what your agents ask, one after the other. You answer, it says your answer back, and it goes out when you say&nbsp;yes.',
      html: `${bags.html}${facts([
        ['In the order of your Inbox', 'The question at the top comes first. At the end you hear what was sent and what is still open.'],
        ['“Skip” or “later”', 'Skip leaves a question open. Say later with a time, and Happier reminds you then.'],
        ['The rest on your screen', 'Say “Check them all together”, and the questions that are left open side by side, to send in one&nbsp;go.'],
        ['Approvals are not part of it', 'Whether an agent may do something is <a href="#voice-tools">asked on its own</a>. Here you only answer <a href="/features/decisions">questions</a>.'],
      ])}`,
      mount: bags.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'interrupt',
      title: 'Too much?<br>Just talk over it.',
      lede: 'Interrupt Voice in the middle of a sentence. It stops, listens, and goes on from there.',
      html: plane.html,
      mount: plane.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Voice while you work',
      items: [
        {
          id: 'steering',
          wide: true,
          title: 'Keep talking while you work.',
          text: 'Show live Voice in the Top bar, a floating Island or the Orb, and open its section in the session’s Overview, without dropping the call. The Voice mark moves only when your microphone hears you and stays still in silence. It notices when you stop talking and filters out background noise. Mute, Interrupt and End are separate buttons, and ⌥⌘V starts or ends Voice.',
          points: [
            '<strong>Decoupled language controls.</strong> Set I speak, Reply in, and output Voice independently, and choose Off, Right away, or After I speak greetings.',
            '<strong>Clean turn boundaries.</strong> Tap Send while muted to submit deliberately, or End to discard unsubmitted speech. Turn on Hold to talk to speak one turn while you hold the Voice mark (with Happier Voice, your own stack or OpenAI Realtime).',
            '<strong>Interrupt mid-sentence.</strong> Start talking mid-reply to interrupt playback immediately and redirect the agent.',
          ],
          pic: { ...ISLAND, crop: [690, 92, 2092, 1108], mcrop: [2136, 196, 632, 640], alt: 'A Happier session on the desktop with a live Voice conversation in the Overview: the Daybreak dot mark, Speaking, what you asked, the spoken answer, the Relay retry work it is watching, and Mute, Interrupt and End.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'two-ways',
      title: 'An echo.<br>Or an answer.',
      lede: 'Dictation writes down what you say, and you press Send. A Voice conversation answers out loud and can act on your sessions.',
      html: valley.html,
      mount: valley.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'dictation-or-voice',
      label: 'What Dictation and a Voice conversation each do',
      html: facts([
        ['Dictation', 'The composer microphone writes editable text into your draft and never presses Send for you. <a href="/use-cases/without-typing">A whole day without the keyboard</a>. It works with Voice conversations off, has its own speech engine and language, and lets you retry if a recording fails.'],
        ['Read aloud', 'Dictation and Read aloud are separate tools from the voice agent. Read aloud plays replies without opening the mic.'],
        ['Voice conversation', 'Tap the Voice mark beside Send and just talk. Voice answers out loud and acts on real sessions. Mute and End are separate, and the turns are kept in the session or History.'],
      ]),
    },

    {
      type: 'spotlights',
      id: 'keep-and-set-up',
      label: 'Saved conversations and guided setup',
      items: [
        {
          id: 'transcripts',
          title: 'Said on Monday.<br>Still there on Friday.',
          text: 'Every spoken turn is saved as a normal transcript. Choose Continue my last conversation to pick up where you left off, or Start a new conversation each time, and open earlier ones from Voice History as ordinary Sessions. A conversation you continue remembers its recent part, as long as it goes on with the same service, connection and key. Words from Local Voice never go to a cloud service. If an input ever stalls, recovery keeps it from blocking your next call.',
          points: [
            '<strong>Real Actions, not guesswork.</strong> Voice sends, asks, answers and approves through the same Actions as the app and CLI, so the transcript shows exactly what it did.',
            '<strong>Search, export &amp; clear History.</strong> Search past Voice conversations, export transcripts as JSON, or clear owned Voice History cleanly.',
            '<strong>Stalled-turn recovery.</strong> A stalled turn surfaces clearly in History without blocking future calls.',
          ],
          pic: { ...TRANSCRIPT, crop: [1064, 196, 1320, 1040], alt: 'Voice transcript preserved as an ordinary Session with spoken turns and delegated Actions.' },
        },
        {
          id: 'setup-recovery',
          flip: true,
          title: 'Set it up, then test a real call.',
          text: 'Set up voice walks you through Hear, Think, and Speak step by step, with inline Kokoro and ElevenLabs voice previews, a built-in voice test, and an in-place Try it call. If a microphone permission drops, a machine locks, or a network blips, Voice tells you the exact fix.',
          points: [
            '<strong>Resumable neural model packs.</strong> Downloads show progress, verify file integrity, check free disk space, exclude iOS backups, and automatically unload idle models to save memory.',
            '<strong>Clear recovery.</strong> When microphone access is blocked, Voice opens the device settings where supported or shows where to allow access. A missing microphone offers Retry. After a short disconnect, Voice asks you to repeat what it missed.',
            '<strong>ElevenLabs auto-provisioning.</strong> Create or update a Happier-compatible ElevenLabs agent right from Settings, reconciling tools and config versions automatically.',
          ],
          pic: { ...SETUP_TRYIT, crop: [724, 238, 424, 546], alt: 'Guided Voice setup and in-place Try it call verifying provider connection, microphone permission, and live spoken reply.' },
        },
      ],
    },

    {
      type: 'tabs',
      id: 'voice-tools',
      title: 'It behaves the way you like.',
      lede: 'Dictation, read aloud, phone handoff and privacy controls: every setting you need to make Voice fast, private and predictable, on desktop and phone.',
      railLabel: 'Daily Voice controls and privacy',
      items: [
        {
          id: 'dictation',
          label: 'Dictation & Read aloud',
          icon: 'voice',
          title: 'Dictation & Read aloud',
          text: 'The composer mic works even with Voice conversations off. Dictation can follow the conversation’s speech engine or use its own, including Happier Voice. Your words land in the draft and never send on their own. You can opt into cleanup or retry a recoverable recording. Read aloud plays replies sentence by sentence without microphone permission.',
          pic: { ...SETTINGS_DICTATION, crop: [1005, 190, 1527, 1412], alt: 'Voice Dictation settings showing Hear to Write composer draft flow, speech engine choices, and independent dictation language.' },
          cap: 'Dictation has its own settings and works even with voice conversations off.',
        },
        {
          id: 'approvals',
          label: 'Spoken approvals',
          icon: 'check',
          title: 'Spoken approvals & Needs you',
          text: 'Hear waiting approvals and questions aloud, answer by voice or tap the card, and turn spoken approvals off mid-call. In Local Voice, say “Allow once” or name an offered permission scope. Voice reads the beginning of a long command and points you to the full command on the card. Codex Live approvals stay tap-only.',
          pic: { ...NEEDS_YOU, crop: [2110, 155, 690, 660], alt: 'Needs you approval card read aloud by Voice with spoken Yes/No or direct tap fallback.' },
          cap: 'Waiting approvals and questions read aloud with tap fallback and mid-call opt-out.',
        },
        {
          id: 'memory',
          label: 'Memory & Teleport',
          icon: 'machines',
          title: 'Local Voice agent memory & Teleport',
          text: 'Let Happier keep the Voice agent on one machine, or pin it to the machine you choose. Teleport it into a session’s project when you want it to work there. It remembers your last calls unless you turn that off, and you can open or clear them in Voice History.',
          pic: { ...SETTINGS_PRIVACY, crop: [1005, 2464, 1525, 694], alt: 'Voice agent memory in settings: Remember past conversations, how to restore them, how many messages, and Forget everything now.' },
          cap: 'The Voice agent runs on your machine and can move into a project when you ask.',
        },
        {
          id: 'handoff',
          label: 'Phone handoff',
          icon: 'devices',
          title: 'Desktop-to-phone continuation',
          text: 'Pick up a live Voice conversation on your phone and the desktop mic steps aside. A device that is offline at that moment catches up when it reconnects.',
          pic: { ...CONTINUE_PHONE, crop: [534, 102, 656, 424], alt: 'One conversation, its spoken turns going from the MacBook Pro to the iPhone.' },
          cap: 'The laptop says “Continued on iPhone”, and its microphone is off.',
        },
        {
          id: 'ui-context',
          label: 'UI context',
          icon: 'capture',
          title: 'Current UI context',
          text: 'Set Current UI context to Off, On demand, or Automatic. Voice reads the page you have open in Happier as text, such as a Workflow, a Design or an Artifact, <a href="/features/voice-control#in-happier">and can change it for you</a>. It never includes other apps; those you share one at a time.',
          pic: { ...SETTINGS_PRIVACY, crop: [1005, 712, 1525, 948], alt: 'Voice Privacy & data settings: what the voice service can read when a conversation starts, with What’s on your screen set to When asked.' },
          cap: 'Choose whether voice can see the Happier window: off, on demand, or automatic.',
        },
        {
          id: 'privacy',
          label: 'Privacy',
          icon: 'lock',
          title: 'Privacy & hard exclusions',
          text: 'File paths and tool details are not sent to a voice provider unless you turn them on. Choose what else Voice may share, such as session summaries or recent messages, see where your voice goes for each provider, keep diagnostic audio off or delete it in one click, and keep your own keys as encrypted Saved Secrets.',
          pic: { ...SETTINGS_PRIVACY, crop: [1005, 145, 1525, 562], alt: 'Voice Privacy & data settings showing Where your voice goes now, and context controls.' },
          cap: 'Where your voice goes for each provider, and what Voice may share.',
        },
      ],
    },

    {
      type: 'extras',
      id: 'talk-show-do',
      title: 'Talk to it. Show&nbsp;it.<br>Let&nbsp;it&nbsp;do&nbsp;it.',
      lede: 'Three ways it helps, one conversation. Voice knows your sessions and the page you have open, answers out loud, shows you where to click, and does it for you when you say so.',
      items: [
        { href: '#voice-agent', title: 'Talk to it', text: '“What needs me?” Hear what’s waiting, think out loud, and answer or steer any session without opening it.' },
        { href: '/features/voice-control#show-me', title: 'Show it something', text: '“Why is this red?” Share a tab, a window or your screen. It explains, and rings the button you need.' },
        { href: '/features/voice-control', title: 'Let it do it', text: '“Write to Nora about the payout.” It clicks and types in your app while you watch, and asks before it sends.' },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'Small things you’ll<br>stop noticing.',
      lede: 'More built into Voice: details for daily hands-free work.',
      items: [
        { icon: 'bell', title: 'Audible waiting cue &amp; a11y', text: 'Optional subtle waiting cue plus screen-reader phase announcements and reduced-motion poses.' },
        { icon: 'inbox', title: '“Go through my questions”', text: 'Voice reads them in the order of your Inbox. You answer, say skip or later, and each answer goes out when you confirm it. Approvals are not part of it.', href: '#go-through' },
        { icon: 'voice', title: 'Send while muted', text: 'Stay muted in noisy spaces and tap Send explicitly; End discards unsubmitted speech.' },
        { icon: 'check', title: 'Verified model downloads', text: 'Resumable speech-pack downloads verify file integrity and exclude iOS cloud backups.' },
        { icon: 'machines', title: 'Dynamic machine model catalogs', text: 'Model pickers probe your selected Machine live and respect Team credential guardrails.', href: '/features/teams' },
        { icon: 'gauge', title: 'Prewarm on connect', text: 'Keep local daemon speech models warm while you work and automatically unload them when idle.' },
        { icon: 'bot', title: 'A voice per session or Bot', text: 'Pick a voice for one session or Bot without changing your account choice.', href: '/features/bots' },
        { icon: 'phone', title: 'Android ongoing mic notification', text: 'Android shows a persistent microphone foreground notification that returns to Happier on tap.' },
        { icon: 'terminal', title: 'Command Palette controls', text: 'Start, End, Mute, Brief me, Dictate, Say this now, and open History straight from the palette.' },
        { icon: 'pulse', title: 'Diagnostic audio controls', text: 'Opt-in diagnostic capture with explicit consent, export, and one-click deletion.' },
        { icon: 'search', title: 'Fast, focused tool discovery', text: 'Realtime sessions load only the relevant Actions so replies stay fast.' },
        { icon: 'chat', title: 'Voice in Discussions &amp; Reviews', text: 'Ask Voice to read waiting Discussion drafts or kick off a multi-model code review.', href: '/features/discussions' },
        { icon: 'lock', title: 'Org Policy &amp; server gates', text: 'Disable Voice fleet-wide through organization policy, while your own keys work on every plan.', href: '/features/teams' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'For the people who<br>read the docs first.',
      lede: 'How voice runs, what it can do, and what stays private.',
      rows: [
        {
          title: 'Every voice control is an Action',
          claim: 'The same controls everywhere',
          body: 'Every voice control is an Action, so the app, the command palette, your agents and plugins all use the same ones.',
          specs: [
            ['Command palette', 'Start, mute, end, Brief me and more, from the keyboard'],
            ['CLI', '<code>happier session voice-agent start</code>'],
            ['Local speech', 'Runs on your Machine; turn it on in Voice settings'],
            ['Speed', 'Speech models stay warm on your machine and unload when idle'],
          ],
          code: ACTIONS_CODE,
          cap: 'Start a voice agent from the command line.',
        },
        {
          title: 'Which voice engines you can use',
          claim: 'Run by Happier, built by you, or brought by you',
          body: 'Three ways to run the voice engine, and the speech models that run entirely on your machine.',
          specs: [
            ['Happier Voice', 'Run by Happier, with no setup and no keys'],
            ['Your own pipeline', 'Each stage on-device, with your own key, or on your own speech server'],
            ['Realtime providers', 'OpenAI Realtime, ElevenLabs, xAI and Codex Live with your key'],
            ['Live transcription, local', 'English, a 73 MB download, plus 25 languages for dictation'],
          ],
          code: MATRIX_CODE,
          cap: 'Pick an engine, or keep everything on your machine.',
        },
        {
          title: 'Privacy and team controls',
          claim: 'Private by default, and admins can turn it off',
          body: 'File paths and tool details are not sent to a voice provider unless you turn them on. Happier Voice routes audio through its hosted bridge. Realtime providers you bring use their own connections.',
          specs: [
            ['Not shared by default', 'File paths and tool details'],
            ['Happier Voice audio', 'Through the hosted bridge to speech providers'],
            ['External realtime audio', 'Through the provider connection'],
            ['Teams', 'Admins can turn voice off on managed computers'],
            ['Your own key', 'Bring your own provider key on any plan'],
          ],
          code: POLICY_CODE,
          cap: 'What a team admin can turn off.',
        },
        {
          title: 'Build on voice with plugins',
          claim: 'Add a speech provider, or voice controls to a plugin',
          body: 'Plugins can add their own speech providers, or show Happier’s voice status and dictation button in their own screens.',
          specs: [
            ['Plugin SDK', 'Register custom speech providers'],
            ['Plugin UI', 'Voice status, the voice mark and a dictation button'],
            ['The voice mark', 'The same animated mark as the app, on every platform'],
            ['Say this now', 'Start and stop spoken notifications, no mic needed'],
          ],
          code: SDK_CODE,
          cap: 'Voice building blocks for plugins.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Common questions about Voice',
      items: [
        [
          'Can I start Voice from Siri or the iPhone Action button?',
          'In the upcoming 0.3 alpha, enable Start Voice from shortcuts in Voice settings and copy the link into an Apple shortcut that opens URLs. Ask Siri to run your shortcut or assign it to the Action button. Happier opens before the call starts.',
        ],
        [
          'What is the difference between Dictation and Voice conversations?',
          'Dictation is the microphone inside the composer. It turns what you say into editable text in your draft and never sends it, and it works even when Voice conversations are off. A Voice conversation answers out loud, can brief you, and can message, ask, approve or answer for your sessions.',
        ],
        [
          'Do all three voice engines work with my coding sessions and Happier Actions?',
          'Yes. Happier Voice, your own Hear, Think, and Speak pipeline, and supported realtime providers (OpenAI Realtime, ElevenLabs, xAI, and Codex Live) all work with your sessions and Actions. Spoken approval and history support depend on the engine—for example, Codex Live reads requests aloud and keeps approvals tap-only.',
        ],
        [
          'Do I need an API key to talk to Happier?',
          'No. Happier Voice is included with every paid plan with no keys to paste, and a self-run pipeline on your own hardware works on any plan. Bring a provider key only when you choose a cloud stage in your own pipeline or a realtime provider you bring.',
        ],
        [
          'Is Voice end-to-end encrypted?',
          'A fully local on-device pipeline keeps all audio on your hardware. Happier Voice and external providers require a server-side speech processor to hear you and speak back. Happier’s voice orchestrator does not log your transcripts or tool results, and file paths and tool details are filtered by your Voice privacy settings.',
        ],
        [
          'What happens if I switch voice engines?',
          'Nothing about your sessions or Actions changes. You can switch between Happier Voice, your own pipeline, and realtime providers you bring at any time in Voice settings.',
        ],
        [
          'Can I answer all my agents’ questions by voice, one after the other?',
          'Yes. Say "Go through my questions", and Voice reads them in the order of your Inbox. Answer, hear your answer once more, and say yes to send it. "Skip" leaves a question open, "later" with a time reminds you, and "Check them all together" opens the rest on your screen. Approvals and permissions are not part of this round.',
        ],
        [
          'Can I approve tool permissions by voice?',
          'Yes, in supported Voice modes you can say "Yes, allow it" or "No, deny it", tap the approval card instead, or turn spoken approvals off mid-call. Codex Live is excluded from spoken approval delegation (it reads requests aloud and directs you to tap or switch to Local Voice).',
        ],
        [
          'Does Happier support Whisper or my own self-hosted speech server?',
          'Yes. Point Local voice\'s OpenAI-compatible speech-to-text and text-to-speech endpoints at Whisper.cpp, Faster-Whisper, Piper, Speaches, or any compatible server. Google Gemini transcription and Google Cloud voices work with your own key. Google and OpenAI-compatible speech can connect directly from the app when no execution machine is reachable. Built-in neural packs are Kokoro TTS, streaming Sherpa Zipformer STT, and 25-language batch Parakeet v3.',
        ],
        [
          'Can I show a coding agent what I’m talking about?',
          'Yes. In a Local Voice call to a session, share a Computer window or a Browser tab. If the session accepts pictures, the picture goes with your words in one message. Choose to draft first if you want to review the words and picture together before sending.',
        ],
        [
          'Can I summon Voice without opening a coding Session?',
          'Yes. Start Global Voice by shortcut, hold-to-talk, hands-free or text from anywhere in Happier. Ask for a brief, handle a named request, or reveal the right Session and return to it later. Where desktop global shortcuts are supported, assign a Voice shortcut to hold to talk in the background with a supported service or to start and end Voice on Wayland.',
        ],
        [
          'Can Voice see what is on my screen?',
          'Yes, when you share it. Pick a browser tab, a window or the whole display, and Voice can explain it, show you where to click, or do it for you while you watch. Nothing is shared by itself. <a href="/features/voice-control">More on voice control</a>.',
        ],
        [
          'How does Voice decide which machine runs my Voice agent?',
          'Happier picks a reachable machine and keeps the Voice agent there instead of moving it around. You can also pin a machine, keep it in its own Voice home folder, or Teleport it into a session\'s project.',
        ],
        [
          'Can Voice work on just one session?',
          'Yes. Start Voice from a session and the conversation stays bound to that session even while you look at other screens, until you ask it to switch. Depending on the mode, turns are recorded in that session’s transcript or in Voice History. Start from Home to talk across your sessions, or pick a distinct voice for one session.',
        ],
        [
          'Can I continue a previous Voice conversation or open it like a normal Session?',
          'Yes. "Continue my last conversation" (default) picks up where you left off, "Start a new conversation each time" begins again. Voice remembers the recent part only with the service, connection and key that heard it. If you change one of them, a note in the conversation says that earlier words could not be used. Words from Local Voice stay out of cloud calls. Earlier conversations open from Voice History as ordinary Sessions. What you say to Happier Voice and the live voice services stays readable, in the session you called from or in one shared Voice transcript.',
        ],
        [
          'How does desktop-to-phone handoff work?',
          'With Happier Voice on a Home that allows one call at a time, your phone shows In use elsewhere while your laptop is on a call on the same Account and Home. Choose Move here to end the call there and start it on your phone. In Local Voice, you can also open a synced conversation on another device and continue it there.',
        ],
        [
          'Does Voice show controls outside the app on my phone?',
          'On Android, Happier shows an ongoing microphone notification that opens Happier when tapped. On iOS, Voice has no Lock Screen controls or Live Activity.',
        ],
        [
          'What does Voice send to cloud speech providers?',
          'File paths and tool details stay out of Voice context unless you turn them on. You choose whether Voice may share session summaries, recent messages, tool names or permission requests. Happier Voice sends audio through the hosted bridge to its speech provider. Realtime providers you bring use their own connections. Voice settings show where each provider processes your audio. For no cloud audio at all, use fully local speech.',
        ],
        [
          'Can teams or admins turn Voice off, or use their own keys on any plan?',
          'Yes. Admins can disable Voice on managed desktops and CLIs through organization policy, and self-hosters have a server feature switch. Your own voice keys and local voice work on every plan.',
        ],
      ],
    },
  ],

  close: {
    guide: 'https://docs.happier.dev/voice',
    title: 'Say the next change out loud',
    text: 'Install Happier to talk through your work across sessions, on your own hardware or with Happier Voice.',
    gaTitle: 'Say the next change out loud',
    gaText: 'Install Happier to steer your coding agents hands-free from desktop or phone.',
  },
};
