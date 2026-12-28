// Voice control (/features/voice-control): the deep page about your screen. It shows you, draws with you, does it, watches for you, from wherever
// you are and on the model you choose. Live scenes (../scenes/voice-control) open the chapters; /features/voice has the wide story and the engines.
// Truth: .project/plans/2026-12-16-voice-visual-assistance-and-control (flows F1–F7, Design C, F, G), 2026-10-02-voice-experience §2 and
// apps/docs/content/docs/voice. The pictures are frames of the lab voice-skydive-v2-1216. One example from start to finish: /use-cases/voice-guides-you.
// No speed number (only lab measurements exist), and nobody behind Happier Voice is named.
import { facts } from '../scenes/markup.js';
import * as arm from '../scenes/voice-control/arm.js';
import * as boomerang from '../scenes/voice-control/boomerang.js';
import * as fishing from '../scenes/voice-control/fishing.js';
import * as karaoke from '../scenes/voice-control/karaoke.js';
import * as lesson from '../scenes/voice-control/lesson.js';
import * as mail from '../scenes/voice-control/mail.js';
import * as plan from '../scenes/voice-control/plan.js';
import * as word from '../scenes/voice-control/word.js';
import { CATALOG } from './cloudPlans.ts';

/** Happier Voice is on the page only while the production Home runs it. */
const HOSTED = CATALOG.hostedVoiceAvailable;
const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} <span aria-hidden="true">→</span></a>`).join('')}</p>`;

const FULL = [2880, 1800];
/** The same moment on a phone, for the walk: a desktop frame cropped to 390 px loses either the page or the bar. */
const onPhone = (id, crop) => ({ r11: `voice-control/${id}-phone`, size: [780, 1688], crop, mcrop: crop });
const pic = (id, crop, mcrop, alt, size = FULL) => ({ r11: id.includes('/') ? id : `voice-control/${id}`, size, crop, mcrop, alt });

const STEPS_ALT = 'Happier writes an email in Mail. Its pointer is in the message, with To and Subject done, Body in progress and Review before sending next.';
const PAUSED_ALT = 'Paused after filling the subject. Email not sent. Discard, Change recipient or Continue.';
const TAKEN_ALT = 'You have control of the Settings window on the Linux Desktop. Happier watches and waits, with Hand back at the top.';
const SEND_ALT = 'Ready to send to Nora Weiss, Payout of 15 December: Cancel, Edit or Send.';

export default {
  docs: 'https://docs.happier.dev/voice',

  look: 'scenes',
  styles: ['scenes', 'voice-app'],

  hero: {
    layout: 'center',
    title: 'Say it.<br>Watch it happen.',
    lede: 'Happier works in your apps while you talk. It clicks, types and shows you where to look, on the model you choose, and asks before anything is sent.',
    scene: mail.html,
    mount: mail.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'show-me',
      title: 'Show me how.<br>Follow the ball.',
      lede: 'Ask how to do something and Happier draws on the app in front of you: a ring around the button, an arrow, a number for each step. Press along yourself, or choose Do it for me.',
      html: `<article id="marks">${karaoke.html}</article>${facts([
        ['In whatever you have open', 'A photo editor, an admin page, the settings on another computer.'],
        ['It waits for you', 'The mark stays on the button and goes on when you’ve done the step.'],
        ['Or it does the step', 'Choose Do it for me at any point. Happier’s pointer carries its name, so you see who is clicking.'],
      ])}`,
      mount: karaoke.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'in-the-app',
      label: 'The same in the app',
      items: [
        {
          id: 'why-is-this-red',
          title: 'It points at the answer, right where you’re stuck.',
          text: 'Your question is red, Happier’s answer is blue. Say Got it, or choose Do it for me.',
          points: [],
          link: { href: '/use-cases/voice-guides-you', label: 'Follow one from “why is this red?” to fixed →' },
          pic: pic('voice/see-answer', [1050, 320, 1790, 1120], [1680, 620, 1160, 820], 'A payouts page. You circled a failed payout and asked “Why is this part red?”. Happier ringed Verify account, numbered it, and explains the account isn’t verified yet, with Got it and Do it for me.'),
        },
      ],
    },

    {
      type: 'custom',
      id: 'draw',
      title: 'You draw.<br>It draws back.',
      lede: 'Circle the part you mean and ask. Happier answers on the same picture: a plan, a chart, a photo, whatever you have open.',
      html: `${plan.html}${facts([
        ['You can draw too', 'Circle the part you mean and ask “why is this red?” Point with the mouse, a finger or a pen.'],
        ['Blur what’s private', 'Cover a name or a number before Happier sees the picture. It stays covered for your next questions too.'],
        ['It needs a model that reads images', 'You choose which one. When you share, Happier says who receives the picture.'],
      ])}`,
      mount: plan.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'in-happier',
      title: 'Inside Happier,<br>one word is enough.',
      lede: 'Say the change, and it’s made on whatever you have open: a layer in Design, a workflow step, an Artifact, a scheduled post. Undo is right there.',
      html: `<article id="changes-it">${word.html}</article><article id="takes-you-there">${facts([
        ['It already knows what you’re looking at', 'Ask about the failed run in front of you and it knows which one you mean. Ask “where do I change this?” and it opens the right page and rings the setting. There’s nothing to share first.'],
        ['The same rules as always', 'Say “make this review stricter about security”, and the prompt of that step is rewritten, by the same approval rules as always.'],
        ['It stays on your task', 'Start from a session and it keeps talking about that one while you look around. <a href="/features/sessions#side-chat">Side Chat</a> sees the page too: keep it open beside your work and type instead of talking.'],
        ['You decide if it may look', 'Set it to off, only when you ask, or automatic.'],
      ])}</article>${more(['/features/voice#finds-it', 'See it find its way through the app'])}`,
      mount: word.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'in-charge',
      title: 'It drives.<br>You have the brake.',
      lede: 'Nothing is shared until you share it. While Happier works, one word or one move of the mouse is enough.',
      html: lesson.html,
      mount: lesson.mount,
      bleed: true,
    },

    {
      type: 'walk',
      id: 'step-by-step',
      title: 'It sees what you show it,<br>and stops when you say&nbsp;so.',
      lede: 'You’re in charge from the first share to the last yes. This is what it looks like.',
      beats: [
        {
          station: 'Choose',
          icon: 'browser',
          title: 'One tab, one window or the whole screen',
          text: 'Choose a tab, a window or a screen. With See, Happier can look. If you ask it to click or type, it offers See and use, which gives it control of only that source.',
          pic: pic('voice/see-picker', [820, 110, 1400, 1060], [1050, 240, 900, 880], 'Show Happier: a browser tab, a window or the whole display, with See or See and use, then Share this tab.'),
        },
        {
          station: 'Follow',
          icon: 'pointer',
          title: 'See every step as it happens',
          text: 'Happier’s pointer carries its name, and the steps tick off below. Go at a pace you can follow, or let it run.',
          pic: { ...pic('steps', [620, 90, 2240, 1690], undefined, STEPS_ALT), narrow: { ...onPhone('steps', [16, 410, 748, 910]), alt: STEPS_ALT } },
        },
        {
          station: 'Change it',
          icon: 'voice',
          title: '“Wait, not Nora. Send it to Anton.”',
          text: 'Start talking and it stops where it is. It tells you what’s done and what isn’t, and carries on with the change.',
          pic: { ...pic('paused', [620, 90, 2240, 1690], undefined, PAUSED_ALT), narrow: { ...onPhone('paused', [20, 960, 740, 684]), alt: PAUSED_ALT } },
        },
        {
          station: 'Take over',
          icon: 'machines',
          title: 'Move the mouse, and it’s yours',
          text: 'Happier lets go as soon as you step in. Do the part you’d rather do yourself, then choose Hand back.',
          pic: { ...pic('taken', [620, 90, 2240, 1690], undefined, TAKEN_ALT), narrow: { ...onPhone('taken', [16, 180, 748, 850]), alt: TAKEN_ALT } },
        },
        {
          station: 'Say yes',
          icon: 'lock',
          title: 'Sending, buying and deleting wait for you',
          text: 'Happier shows who it goes to and what it says. Say “send it”, edit it, or leave it as a draft.',
          pic: { ...pic('voice/use-send', [620, 90, 2240, 1690], undefined, SEND_ALT), narrow: { ...onPhone('send', [20, 1200, 740, 440]), alt: SEND_ALT } },
        },
      ],
    },

    {
      type: 'custom',
      id: 'away',
      title: 'You’re out.<br>Your hand is at home.',
      lede: 'Talk to your phone, and Happier does it on your Mac, Windows or Linux computer. Watch the window live, and draw on it with your finger.',
      html: `<article id="phone">${arm.html}</article>${facts([
        ['You’re out. Your computer’s at home', 'Start something you forgot, look something up, send yourself a file.'],
        ['The last yes comes with you', 'Whatever has to be confirmed asks on your phone. Give the last yes from wherever you are.'],
        ['No ports to open', 'The live picture is encrypted between your computer and your phone.'],
      ])}${more(['/features/computer-use#phone-control', 'Take the controls from your phone'])}`,
      mount: arm.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'from-any-app',
      label: 'From any app',
      items: [
        {
          id: 'anywhere',
          title: 'Hold a key, say it, let&nbsp;go.',
          text: 'A small bar opens over what you’re doing, so you never have to leave it. On your phone, hold the Voice button. You can also go hands-free, or type.',
          points: ['<strong>Quiet when you want it.</strong> Happier can show the result instead of reading it out.'],
          pic: pic('listen', [140, 110, 2520, 1190], [660, 200, 1300, 900], 'Safari with the Voice bar over it, hearing “Why did last night’s payout fail” while it views the window.'),
          wide: true,
        },
      ],
    },

    {
      type: 'custom',
      id: 'tell-me-when',
      title: '“Tell me when<br>this changes.”',
      lede: 'Draw a box around a release, a queue or a price, or name a session. Then look away. Happier tells you out loud when it moves.',
      html: `<article id="watch">${fishing.html}</article>${facts([
        ['A box, a page or a session', 'Draw a box on your screen. Or share a Browser tab and ask Happier to read out a new value when text on the page changes.'],
        ['Only when you ask', 'Nothing starts watching by itself, and it ends with the call.'],
        ['Once, or until you stop it', 'Happier reports once and stops watching by default. Say “keep telling me” to hear about every change.'],
      ])}`,
      mount: fishing.mount,
      bleed: true,
    },

    {
      type: 'benefits',
      id: 'and-then',
      title: 'And when it takes<br>more than a few clicks.',
      items: [
        { icon: 'sessions', href: '/features/sessions', title: 'Hand it to a coding agent', text: 'Say “have Codex fix this”, and it goes to the session you name, with the picture if you want it there.' },
        { icon: 'capture', href: '/features/computer-use#recording', title: 'Record what goes wrong', text: 'Record the window you’re sharing and send the clip along with your question.' },
        { icon: 'bell', href: '/features/voice#brief-me', title: 'Ask what needs you', text: 'Hear which sessions are waiting, answer them out loud, and get back to what you were doing.' },
      ],
    },

    {
      type: 'custom',
      id: 'your-model',
      title: 'How far it goes<br>is your choice.',
      lede: 'You choose who hears you, who thinks and who speaks, and you can switch any time. To see your screen, it needs a model that reads images.',
      html: boomerang.html({ hosted: HOSTED }),
      mount: boomerang.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'who-runs-it',
      title: HOSTED ? 'Ready to use, on your subscription,<br>or fully&nbsp;local.' : 'On your subscription, your own keys,<br>or fully&nbsp;local.',
      lede: 'Your model, your account. Set it up once in Voice settings.',
      railLabel: 'Who runs voice control',
      items: [
        ...(HOSTED ? [{
          id: 'happier-voice',
          label: 'Happier Voice',
          icon: 'voice',
          title: 'Press the key and talk',
          text: 'Happier runs all of it for you, with no key to paste and no other account to make. It’s included in every <a href="/plans">paid plan</a>.',
          points: ['It stops when your minutes are used up, so there’s no surprise bill.'],
          pic: pic('set-hosted', [1080, 540, 1420, 760], [1080, 640, 1000, 640], 'Voice settings with Happier Voice chosen: run by Happier, nothing to set up, with a voice and a language.', [2880, 2200]),
        }] : []),
        {
          id: 'your-account',
          label: 'What you already pay for',
          icon: 'key',
          title: 'Bring your own agent or key',
          text: 'Let Claude Code, Codex or another agent do the thinking on the subscription you have. Or connect OpenAI Realtime, ElevenLabs or xAI with your own key.',
          points: [HOSTED ? 'It uses no Happier Voice minutes, and works on every plan.' : 'It works on every plan.', 'Your keys stay encrypted, in <a href="/features/secrets">Saved Secrets</a>.'],
          marks: [{ mark: 'claude', label: 'Claude Code' }, { mark: 'codex', label: 'Codex' }, { mark: 'openai', label: 'OpenAI' }, { mark: 'grok', label: 'xAI' }],
          pic: pic('set-account', ...(HOSTED ? [[1080, 540, 1420, 920], [1080, 960, 1420, 640]] : [[1080, 796, 1420, 600], [1080, 930, 1420, 466]]), 'Voice settings with your own provider account: OpenAI Realtime, the Work account, its model and its voice.', [2880, 2200]),
        },
        {
          id: 'local',
          label: 'Your own computer',
          icon: 'machines',
          title: 'Keep all of it at home',
          text: 'Speech runs on your computer, and so does the model, through Ollama or LM Studio. What you say, what’s on your screen and the answers never leave your machines.',
          points: ['Pick a local model that reads images, and one your computer can run.', '<a href="/features/providers">See the local models Happier finds for you</a>.'],
          pic: pic('set-local', ...(HOSTED ? [[1080, 540, 1420, 1470], [1080, 760, 1420, 760]] : [[1080, 796, 1420, 1214], [1080, 796, 1420, 760]]), 'Local Voice in settings: Parakeet hears, Qwen3-VL thinks through Ollama on the MacBook Pro, Kokoro speaks. 100% on-device.', [2880, 2200]),
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about voice control',
      items: [
        ['Which computers does it work on?', 'Mac, Windows and Linux, with the Happier desktop app. From an iPhone, iPad or Android device you can use it on any of those computers. On Linux with Wayland, what Happier may see and click depends on your desktop.'],
        ['Do I need a paid plan?', `No. With your own agents, your own keys or local models, voice control works on every plan.${HOSTED ? ' Paid plans include <a href="/plans">Happier Voice</a>, so there’s nothing to set up.' : ''}`],
        ['Can it run without the internet?', 'Yes. Put the speech models and a model that reads images on your own computer, and <a href="/features/self-hosting">host your Home</a> on your own network. Whatever you ask it to do online still needs a connection, of course.'],
        ['What does it see, and what is kept?', `It sees the tab, window or screen you share, while you share it. Pictures and drawings are kept if you attach them. In a Local Voice call to a session that accepts pictures, the picture is a session attachment. What you said and what it did stay in your Voice history, which you can clear.\n${HOSTED ? 'With Happier Voice, your words and the shared picture are processed outside end-to-end encryption to answer you. With your own key they' : 'With your own key, your words and the shared picture'} go to that provider. For session attachments, the selected coding agent handles the picture. Standalone Local Voice can send the shared view with each question to the picture-capable model named when you share. When you have to enter a password, the microphone and the picture pause.`],
        ['Can it get something wrong?', 'Yes. It looks again after each step and tells you when it isn’t sure something worked, but keep an eye on it for things that matter. You can also leave it on See only, so it can show you but never click.'],
        ['How is this different from ChatGPT’s Skydive?', 'As of 25 December 2026, Skydive works in the ChatGPT desktop app on Mac and Windows, with your ChatGPT plan. Happier works with the agent, model and account you choose, local ones included, and from your phone too.'],
        ['Can it hand work to a coding agent?', 'Yes. Name the session, or let it start one, and the work carries on there after you hang up. <a href="/features/voice">Voice can also check on, message and answer for your sessions</a>.'],
        ['Is it open source?', 'Voice conversations are part of the MIT-licensed app. The part that sees and works on your screen has public source under the Functional Source License, and each version becomes MIT after two years.'],
      ],
    },
  ],

  close: {
    guide: 'https://docs.happier.dev/voice',
    title: 'What would you rather<br>say than&nbsp;click?',
    text: 'Join the 0.3 Alpha, share one window and ask.',
  },
};
