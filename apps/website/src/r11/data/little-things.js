// Little things (/features/little-things): the small pleasures of the App, each one there to touch. Live scenes (../scenes/little-things).
//
// What the page may say, and where it comes from: nineteen pictures, their looks and their evenings (packages/brand/atmosphere.mjs, docs
// apps/themes "Home backdrop"); five pets at 75 to 150 % (docs extras/pets); 87 working words, shown once status words are on
// (workStatusRowMarkModel.ts); twelve sounds; 35 Bot bodies (sessionBotV1); eight icons, six of them for supporters (appIcons.json);
// "Hide account emails and IDs" covers the emails and ids of connected accounts, not session titles; private tags keep sessions out of
// lists while Happier records or while sharing privacy is on. The pet, the waiting sound and status words are off until switched on.
import { facts } from '../scenes/markup.js';
import * as arm from '../scenes/little-things/arm.js';
import * as charades from '../scenes/little-things/charades.js';
import * as dock from '../scenes/little-things/dock.js';
import * as meeting from '../scenes/little-things/meeting.js';
import * as sky from '../scenes/little-things/sky.js';
import * as stop from '../scenes/little-things/stop.js';
import * as trampoline from '../scenes/little-things/trampoline.js';
import * as wrap from '../scenes/little-things/wrap.js';

/** Where each of them lives in the App. */
const PLACES = [
  ['A sky behind Home', '<b>Look</b>, at the top right of Home, or Settings → Appearance → Glass and backdrop'],
  ['A pet', 'Settings → Pets, then “Enable pets”'],
  ['Working words', 'Settings → Appearance, “Status words” and “Animated working text”'],
  ['The loading indicator', 'Settings → Appearance → Loading Indicator'],
  ['Notification sounds', 'Settings → Notifications'],
  ['Mute the phone at your desk', 'Settings → Notifications, “Mute phone while a computer is focused”'],
  ['The app icon', 'Settings → Appearance → App icon, or <code>happier app icon set --icon-id night</code>'],
  ['Hide account emails and IDs', 'The eye beside your accounts, or Settings → Appearance'],
  ['Private session tags', 'Settings → Session'],
  ['Text size, density and motion', 'Settings → Appearance'],
  ['Type anywhere to write', 'Settings → Session'],
  ['The waiting sound', 'Settings → Voice → Conversations'],
  ['Settings history', 'Settings → Account'],
];
const placesHTML = `<dl class="lt-where">${PLACES.map(([what, where]) => `<div><dt>${what}</dt><dd>${where}</dd></div>`).join('')}</dl>`;

export default {
  docs: 'https://docs.happier.dev/apps/themes',

  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'You came for the agents.<br>You’ll stay for this.',
    lede: 'A sky of your own, a pet that jumps, an agent that is percolating: the little things in Happier. Nobody asks for them, and everybody has a favourite.',
    scene: wrap.html,
    mount: wrap.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'backdrops',
      title: 'Work somewhere nicer.',
      lede: 'Put a sky behind Happier. Wipe over this one to see the next.',
      html: sky.html + facts([
        ['Nineteen, or your own', 'Photos and paintings, from balloons at dawn to Courbet’s calm sea, each with its maker’s name. A picture you add yourself stays on your device.'],
        ['It gets dark there, too', 'In a dark theme the same picture turns to dusk or night, with its own horizon glowing.'],
        ['Drawn the way you like', 'Fine grain, halftone, mosaic, engraving, paint or haze. Each picture remembers your look, and a project can have a picture of its own. What stands in front of it is <a href="/features/your-home">your Home page</a>.'],
        ['It notices things', 'A ripple when a session finishes. The picture dissolves as your message leaves. Prefer a plain page, or our planet? Both are there.'],
      ]),
      mount: sky.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'pets',
      title: 'Company, while you wait.',
      lede: 'A pet lives in the corner of Happier and follows how your sessions are doing. It has no other job.',
      html: trampoline.html + facts([
        ['Five come with Happier', 'Blink, Fury, Milo, Oli and Titi, from 75 to 150 percent of their size. Off until you invite one.'],
        ['It knows the mood', 'It runs while a session runs, looks up when something waits for you, and droops when something failed.'],
        ['Bring yours', 'Pets you made in Codex are found when you ask for them. More wait in the <a href="/store">Store</a>, also from OpenPets. A theme you made can <a href="/community#what">go to everybody</a>.'],
        ['Or let it out', 'On a computer it can sit on your desktop, outside the window. <a href="/features/desktop#pet">See it there</a>'],
      ]),
      mount: trampoline.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'sounds',
      title: 'You know it’s yours<br>before you look.',
      lede: 'Give each kind of alert a sound of its own. Press somebody to hear theirs.',
      html: stop.html + facts([
        ['Twelve sounds', 'From Soft to Swell, one for each thing that can happen: a question, a finished session, a failure.'],
        ['Add your own', 'A WAV, MP3 or M4A of up to 30 seconds, levelled to match the others. It plays on the device you added it on, while Happier is open.'],
        ['Not twice', 'While you work in Happier on a computer, your phone can stay silent. Get up, switch to something else, and it takes over again.'],
        ['35 Bot bodies', 'The people at the stop are Bots, from crab to loaf. Yours gets a body and a colour, too. <a href="/features/bots">Meet the Bots</a>'],
      ]),
      mount: stop.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'words',
      title: 'What is it doing in there?',
      lede: 'A busy session can say that it’s “working”. Or it can say what it feels like.',
      html: charades.html + facts([
        ['87 words for busy', 'Noodling, moseying, reticulating, flibbertigibbeting. Every session keeps its own while it works.'],
        ['Rather plain?', 'Then it says “working”, or shows nothing but a small spinner. That is how your list starts.'],
        ['The spinner has a life of its own', 'Eleven ways to draw our H in dots, from Handwritten to Radar, and the classic ring.'],
      ]),
      mount: charades.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'icons',
      title: 'New haircut?',
      lede: 'Change Happier’s icon on your phone and in your dock. The others will notice.',
      html: dock.html + facts([
        ['Two for everybody', 'Happier and Night. They cost nothing but a decision.'],
        ['Six for supporters', 'Paper, Gold, Aurora, Sunrise, Blueprint and Pixel are a thank-you to the people who <a href="/supporters">support Happier</a>.'],
        ['A pass for your wallet', 'Supporters also get a pass with their number, as a star chart, in holo foil or embossed. Save it as a picture, or add it to Apple or Google Wallet.'],
        ['One for each device', 'Gold on your phone, Night on your laptop: every device keeps its own.'],
      ]),
      mount: dock.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'screen',
      title: 'Share your screen,<br>not your clients.',
      lede: 'Cover the addresses of your accounts, and take private sessions off the wall, before anybody leans forward.',
      html: meeting.html + facts([
        ['Addresses, covered', 'Emails and account IDs turn into a hint that you still recognise. Names you gave your accounts stay.'],
        ['Tag what is private', 'Sessions with your private tags stay out of the lists while you share, and by themselves while Happier records your screen.'],
        ['Only on this device', 'Your phone and your other computers show everything, as always.'],
      ]),
      mount: meeting.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'text-size',
      title: 'Let your arm rest.',
      lede: 'Nine text sizes, in the whole app. Try them.',
      html: arm.html + facts([
        ['Calm, if you want calm', 'Choose Full, Subtle or Minimal effects. When your system asks for less motion, Happier always listens. Bots can stand still, too.'],
        ['No mouse needed', 'Every shortcut can be changed, and in your Inbox single letters are enough: J and K to move, E to settle, H to snooze, U for unread.'],
        ['More room, or less', 'One, two or three lines for each session, and a narrow, medium or full page for reading.'],
        ['Solid, not see-through', 'Glass turns solid when your system asks for less transparency.'],
      ]),
      mount: arm.mount,
      bleed: true,
    },

    {
      type: 'extras',
      id: 'more-little-things',
      title: 'And a few more<br>you’ll find by accident.',
      items: [
        { icon: 'keyboard', title: 'Type anywhere', text: 'Start typing, wherever you are on the page, and the words land in the message field.' },
        { icon: 'repeat', title: 'Make this repeatable', text: 'An answer that worked can become a workflow. Happier writes the request; you send it when you like.', href: '/features/workflows' },
        { icon: 'heart', title: 'React to an agent', text: 'Send it a thumbs-up, or an eyebrow. The agent gets your emoji with the message it belongs to.', href: '/features/sessions' },
        { icon: 'image', title: 'GIFs, stickers and emoji', text: 'Pick a sticker from a pack, a GIF from KLIPY where your Home offers them, or type :ship and see what comes up.', href: '/features/discussions' },
        { icon: 'clock', title: 'Remind me', text: 'Send a session away until tomorrow morning, or any time you choose. It comes back by itself.', href: '/features/sessions' },
        { icon: 'palette', title: 'A colour for a session', text: 'Give a session or a whole project a colour, and find it in the list without reading.' },
        { icon: 'layers', title: 'Spaces', text: 'Keep a list for work and one for the weekend. One shortcut takes you from one to the other.' },
        { icon: 'rocket', title: 'Send and start another', text: 'One shortcut sends your message and puts an empty session in front of you, ready for the next idea.' },
        { icon: 'voice', title: 'A sound for thinking', text: 'While Voice works without a word, it can play something soft now and then, so silence never sounds broken.', href: '/features/voice' },
        { icon: 'phone', title: 'A small tap', text: 'Your phone answers actions with a touch you can feel. Switch it off, and it doesn’t.', href: '/features/mobile' },
        { icon: 'sliders', title: 'Make it yours', text: 'A few quick choices when you start, each one shown live: how it looks, how much agents tell you, what may ring.' },
        { icon: 'bookmark', title: 'Back to yesterday', text: 'Changed too much? Restore your settings from a saved version. Your work and your keys stay as they are.' },
      ],
    },
    {
      type: 'custom',
      id: 'where',
      title: 'Where to find them.',
      lede: 'Everything here is a setting, and Search finds each of them by name.',
      html: placesHTML,
    },
    {
      type: 'faq',
      title: 'Questions about<br>little things',
      items: [
        ['Can I use my own picture as a backdrop?', 'Yes. Open Look from Home and choose “Your picture…”. It stays on the device you added it on; your other devices show the default backdrop instead. You can draw it in any of the looks and choose how strongly it shows.'],
        ['Where does the backdrop show?', 'Behind Home, new sessions and projects. If you like, also behind your sessions, where the text sits on glass above it. A project can have a backdrop of its own.'],
        ['Where do the pictures come from?', 'The photos are from Unsplash, the paintings from The Metropolitan Museum of Art, which gives them away for any use. Happier always shows who made a picture and links to its source.'],
        ['Does a pet do anything?', 'It shows how your sessions are doing: running, waiting for you, failed or ready for review. It never approves anything and never sends a message by itself.'],
        ['Can I bring the pet I made in Codex?', 'Yes. In Settings → Pets, let Happier look for Codex pets on your computer. Use one as it is, or add it to your account to have it on all your devices. Happier only looks when you ask it to.'],
        ['Which app icons are for supporters?', 'Happier and Night are for everybody. Paper, Gold, Aurora, Sunrise, Blueprint and Pixel come with being a supporter. On a computer the dock and taskbar icon changes while Happier is open; iPhone and iPad ask you to confirm each change.'],
        ['Can I use my own notification sound?', 'Yes, a WAV, MP3 or M4A file. Happier keeps the first 30 seconds and levels them to match the others. It plays while Happier is open on that device; alerts to your phone use one of the twelve built-in sounds.'],
        ['Does the phone really stay silent while I’m at my desk?', 'Yes, if you switch it on. As long as a Happier window on any of your computers is in front, your phone gets no alerts for things you can see there. As soon as none is in front, new alerts reach your phone again.'],
        ['What exactly is hidden when I share my screen?', 'Two things, with a switch each. The emails and IDs of your connected accounts become a short hint, everywhere Happier shows them. And sessions with the tags you marked as private leave the lists while you share, or while Happier records. Titles and messages of your other sessions stay readable, so open the right one first.'],
        ['Can I turn all of this off?', 'All of it. No backdrop, no pet, no words, no sounds, no motion. Happier is still Happier, only quieter. Your system’s Reduce Motion setting is always respected.'],
      ],
    },
  ],

  close: {
    title: 'The work gets done.<br>The day gets nicer.',
    text: 'Join the 0.3 Alpha, and tell us which one is your favourite.',
  },
};
