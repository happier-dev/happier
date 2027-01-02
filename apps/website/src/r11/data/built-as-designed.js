// Built as designed (/features/built-as-designed): you say "build this", the agent builds it, holds the running thing up against the design, repairs what
// somebody would notice and looks again. A live scene opens each chapter (../scenes/built-as-designed): a horse on the town square, the app itself, a
// photographer on a savanna, the three bears' beds, a holiday that begins, a shelf of picture frames, a pop-up tent and a child's room.
// What the page may say: .project/plans/2026-12-27-agents-at-work/17-built-as-designed.md with design/17.md. Not claimed, because it isn't so: a score or
// a percentage, a list of differences made by a machine, real phones captured live, or that every later change is checked against the design.
import { btn, group, row, seg, sheet } from '../engines/aui.js';
import * as bears from '../scenes/built-as-designed/bears.js';
import * as compare from '../scenes/built-as-designed/compare.js';
import * as dusk from '../scenes/built-as-designed/dusk.js';
import * as frames from '../scenes/built-as-designed/frames.js';
import * as room from '../scenes/built-as-designed/room.js';
import * as safari from '../scenes/built-as-designed/safari.js';
import * as tent from '../scenes/built-as-designed/tent.js';
import * as unveil from '../scenes/built-as-designed/unveil.js';
import { facts } from '../scenes/markup.js';

/** A scene and what else is true about it. */
const scene = (s, list) => ({ html: `${s.html}${facts(list)}`, mount: s.mount, bleed: true });
const a = (href, text) => `<a href="${href}">${text}</a>`;
/** A sheet of the app beside a technical detail. */
const panel = (title, sub, rows, acts = '') => ({ html: sheet(title, sub, `${group({ rows })}${acts ? `<div class="aui-acts">${acts}</div>` : ''}`), ar: 1.3, w: 560 });

export default {
  docs: 'https://docs.happier.dev/apps/design',

  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: '“It’s built!”<br>And it looks like&nbsp;it.',
    lede: 'You drew it, an agent built it. Before it calls you, it holds the real thing up against your design and repairs what you would have&nbsp;noticed.',
    scene: unveil.html,
    mount: unveil.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'compare',
      title: 'Slide one over the other.<br>Decide what’s&nbsp;left.',
      lede: 'The cut-off photo and the grey button are repaired before you look. What only you can know, it asks: one remark, three&nbsp;answers.',
      ...scene(compare, [
        ['Repair', 'The agent gets both pictures and the remark, says where it will work, and comes back with the next version.'],
        ['It’s fine so', 'Remembered for the versions after this one, so nobody brings it up again.'],
        ['Change the design', `The real page had the better idea? Then the drawing changes in ${a('/features/design', 'Design')}, and both say the same again.`],
        ['Or draw on it', 'Circle a place and write what bothers you. The remark stays with the picture you drew on.'],
      ]),
    },

    {
      type: 'custom',
      id: 'where-it-runs',
      title: 'It goes where your app&nbsp;lives.',
      lede: 'A website, a phone app, a program on your desk. The agent opens it where it runs, takes one picture and lays it beside the&nbsp;design.',
      ...scene(safari, [
        ['Your tab stays yours', `In the ${a('/features/browser', 'Browser')} the agent opens a tab of its own, sets the size, and closes it when it’s done.`],
        ['iPhone, iPad and Android', `Apps are looked at in the ${a('/features/app-testing#simulators', 'Simulator or the emulator')}, on the computer that has it.`],
        ['Desktop apps', 'If two windows look alike, it asks which one, and takes the same one again next time.'],
        ['A phone in your hand', 'Take a screenshot and add it. It becomes the next version, compared like all the others.'],
      ]),
    },

    {
      type: 'custom',
      id: 'every-size',
      title: 'The same page.<br>In every&nbsp;bed.',
      lede: 'Big screen, tablet, phone: the agent looks at every size your design has, and at the long page down to its last&nbsp;line.',
      ...scene(bears, [
        ['Each size, each state', 'The empty basket, the full one, the error: every picture in the design gets its own picture of the real thing.'],
        ['The whole page', 'It scrolls to the end first, so what loads late is in the picture, too, and a header that stays in place is in it once.'],
        ['Both move along', 'Press a remark, and both pictures go to that place. Small things are hard to see on a whole page.'],
        ['On your phone', 'You see one picture at a time, already at the place that matters. One press changes to the other.'],
      ]),
    },

    {
      type: 'custom',
      id: 'not-seen',
      title: '“Should be fine”<br>is not an&nbsp;answer.',
      lede: 'If something stood in front of the app, or it couldn’t get in, the agent says “Not seen”. It doesn’t&nbsp;guess.',
      ...scene(dusk, [
        ['A question in the way', '“Allow notifications?” covers half the screen. The agent leaves the answer to you and names what was behind it.'],
        ['It says what would help', 'Which screen it couldn’t open, and what you can do: start the app, connect the computer, or add a picture yourself.'],
        ['Nothing gets lost', 'A look that didn’t work is no version. The last good pair stays, and Try again is right there. If only one size failed, the others are saved, and the card in the chat names the missing one and says why.'],
        ['Secrets stay out', 'If a page shows a protected field with something in it, no picture is kept.'],
      ]),
    },

    {
      type: 'custom',
      id: 'what-does-not-count',
      title: 'Other people in the picture?<br>That’s no&nbsp;mistake.',
      lede: 'Designs are full of sample names, sample prices and sample photos. Yours look different, and nobody bothers you with&nbsp;that.',
      ...scene(frames, [
        ['Mark what is only a sample', 'Say it once in the design, and real content in that place is never a remark.'],
        ['The clock may be wrong', 'The time, the battery and the way your computer smooths its letters don’t count either.'],
        ['No percentage', 'You won’t read “94% alike”. You read what somebody would see, in the words they would use.'],
      ]),
    },

    {
      type: 'custom',
      id: 'three-rounds',
      title: 'Three rounds.<br>Then it’s&nbsp;honest.',
      lede: 'It repairs and looks again, up to three times. If something is still not right, it stops, names it and tells you&nbsp;why.',
      ...scene(tent, [
        ['Three is a suggestion', 'Choose another number, and it’s used from then on. Or let it go for one more round when you’ve seen the result.'],
        ['It asks while it works', 'A question only you can answer doesn’t hold up the rest. The other repairs go on.'],
        ['Somebody else’s eyes', `For an important screen, let ${a('/features/reviews', 'another agent')} look. Whoever built it overlooks its own mistakes.`],
        ['Exact, where it matters', 'For one named part it can read place, size and text, and put it exactly where it belongs.'],
      ]),
    },

    {
      type: 'custom',
      id: 'versions',
      title: 'That’s how it was built.<br>That’s how you drew&nbsp;it.',
      lede: 'Built 1, Built 2, Built 3: each is kept beside the design it was made from. Change your mind as often as you&nbsp;like.',
      ...scene(room, [
        ['The computer can be off', 'The pictures belong to the design. Open any version on any device, long after the computer that made it has gone to sleep.'],
        ['You see who may see them', 'Whoever can open the design. If that would be more people than before, you’re told who, and asked first.'],
        ['A public link shows none', 'Guests see the preview you published, never the pictures of what was built.'],
        ['Clear up when you like', 'You see how large the pictures are, and the design’s owner can delete a single version.'],
      ]),
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'From “build this”<br>to “that’s&nbsp;it”.',
      lede: 'On your phone, in the browser and in the desktop app.',
      items: [
        { icon: 'rocket', title: 'Build this', text: 'Send a design, or your own mix of several, to a session you have or to one that starts for it.' },
        { icon: 'capture', href: '#where-it-runs', title: 'A picture of the running thing', text: 'Taken where it runs, for every size and state you drew.' },
        { icon: 'repeat', href: '#three-rounds', title: 'Looks, repairs, looks again', text: 'By itself, before it calls you.' },
        { icon: 'image', href: '#compare', title: 'Side by side, or slide over', text: 'The slider works with a finger, a mouse and the keyboard.' },
        { icon: 'target', href: '#compare', title: 'Numbered remarks', text: 'Each says what is different, in words somebody would use, and has three answers.' },
        { icon: 'palette', href: '#compare', title: 'Draw on the real thing', text: 'Circle a place and tell the agent, or leave a comment for the others.' },
        { icon: 'phone', href: '#where-it-runs', title: 'Add your own screenshot', text: 'From your phone, a tester or a customer. It is compared by eye like the rest.' },
        { icon: 'clock', href: '#versions', title: 'Every version kept', text: 'With its picture, its design, who made it and how to get to that screen.' },
        { icon: 'chat', title: 'In the conversation', text: 'The agent’s message shows a small pair of pictures. Press it, and the whole comparison opens.' },
        { icon: 'team', href: '#versions', title: 'For everybody on the design', text: 'Whoever may read the design can look. Whoever may edit it can decide.' },
      ],
    },

    {
      type: 'extras',
      id: 'more',
      title: 'You’ll meet it&nbsp;again.',
      items: [
        { icon: 'palette', href: '/features/design#variants', title: 'Where the design comes from', text: 'Let several agents draw the page, mix the best of each, and say “build this”.' },
        { icon: 'flask', href: '/features/ab-testing#built', title: 'Before visitors see it', text: 'Each version of an A/B test is held up against its design before anybody gets it.' },
        { icon: 'review', href: '/features/reviews', title: 'In a review', text: 'A reviewer opens the same pair, and can add a look of their own.' },
        { icon: 'browser', href: '/features/browser#mark-up', title: 'Point at the running page', text: 'No design at all? Press the thing on the page that bothers you and say what should change.' },
        { icon: 'check', href: '/features/app-testing', title: 'Does it work, too?', text: 'Looking right is one thing. App testing presses the buttons and keeps what it did as a test.' },
        { icon: 'branch', href: '/features/design#in-the-repo', title: 'Design in your repository', text: 'Its versions are kept as well, each beside the revision it was built from.' },
        { icon: 'target', href: '/features/goals#experiments', title: 'Before and after a try', text: 'When agents try several ideas, you compare two pictures in the same viewer.' },
        { icon: 'pointer', href: '/features/computer-use', title: 'Apps on your desk', text: 'The same hands and eyes that use a program also take its picture.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'What is kept,<br>and what&nbsp;isn’t.',
      lede: 'For everybody who has to answer for how it looks.',
      rows: [
        {
          title: 'What belongs to a version',
          claim: 'Written once, never changed',
          body: 'A version is a set of pictures with everything you need to understand it later. The next repair makes the next number. Nothing is added to one that exists.',
          specs: [
            ['The pictures', 'One for each frame, size and state it could look at'],
            ['The design', 'Frozen as the agent got it, your unsaved mix included'],
            ['The code', 'The commit, or the folder if there wasn’t one yet'],
            ['The way there', 'How to get to that screen, so the next picture is taken the same way'],
          ],
          pic: panel('The Sunday loaf', 'Built 2 · Claude', [row({ g: 'image', title: 'Desktop', sub: '1440 wide, whole page' }), row({ g: 'phone', title: 'Mobile', sub: '390 wide, whole page' }), row({ g: 'stack', title: 'Design, version 4', sub: 'As the agent got it' }), row({ g: 'tag', title: 'Commit 8f2c1ae', sub: 'rye-web' })]),
          cap: 'Later you still know what it was, and what it answered.',
        },
        {
          title: 'What the agent has to go on',
          claim: 'Pictures first, facts for one part',
          body: 'It looks at both pictures the way you would. If one part has to be exact, it can also read facts about it, as far as the place where it runs has them. They help with a repair. You never get them as a list.',
          specs: [
            ['Website', 'Text, place and size, and some of the styles'],
            ['iPhone and iPad', 'Text and place, where the app describes its parts'],
            ['Desktop app', 'Text and place, where the window describes its parts'],
            ['Android, or your own picture', 'What can be seen'],
          ],
          pic: panel('What is different here?', 'Basket button, Built 1', [row({ g: 'image', title: 'What you’d see', sub: 'The button is grey, and its words are thin' }), row({ g: 'tag', title: 'What it looked up', sub: '14 px, weight 400, #c9c4bd' }), row({ g: 'copy', title: 'What it did', sub: 'Used the brand colour from your design system', meta: 'Built 2' })]),
          cap: 'You read the first line. The agent needed the second.',
        },
        {
          title: 'Who can open the pictures',
          claim: 'The same people as the design',
          body: 'There is no second list to keep. If you share the design with a colleague, they see what was built from it. If you take it back, they don’t.',
          specs: [
            ['Read the design', 'Look, compare, open earlier versions'],
            ['Edit the design', 'Also save a version and say “It’s fine so”'],
            ['Own the design', 'Also delete a version'],
            ['A copy, a template, a public link', 'Start without any of them'],
          ],
          pic: panel('Keep these pictures with the design?', 'More people can open it than this session', [row({ g: 'user', title: 'Maya, Jonas and you', sub: 'Are in this session' }), row({ g: 'user', title: 'The Design team', sub: 'Could then see them, too', meta: '6 people' })], `${btn('No, only here')}${btn('Keep them', 'primary')}`),
          cap: 'Asked once, and only when more people would see them.',
        },
        {
          title: 'On an encrypted Account',
          claim: 'Your Home stores what it can’t read',
          body: 'Pictures of an app that isn’t out yet are worth protecting. With end-to-end encryption they are sealed on your device or your computer, together with the remarks, the names and the way to the screen.',
          specs: [
            ['Your Home knows', 'That there is a version, its number, its size and its time'],
            ['Sealed', 'The pictures, who made it, the commit, the remarks'],
            ['Opened with', 'The key that already opens the design'],
            ['Change the Account’s mode', 'The versions come along'],
          ],
          pic: panel('Built 3', 'What stands on the server', [row({ g: 'hash', title: 'Number and time', sub: '3, Tuesday 14:45' }), row({ g: 'upload', title: 'Size', meta: '1.8 MB' }), row({ g: 'lock', title: 'Pictures and remarks', sub: 'Sealed', right: seg(['Yours only'], 0) })]),
          cap: `The whole story is on ${a('/security', 'Security')}.`,
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about building from a&nbsp;design',
      items: [
        ['Does the design have to come from Happier?', `No. Start from a design in ${a('/features/design', 'Happier Design')}, a page that already exists, a picture, or a file you import, such as a Figma export. From a picture alone the agent goes by what it sees.`],
        ['How does the agent find out what is different?', 'It looks at both pictures side by side, at every size, and writes down what somebody would notice. If one part has to be exact, it reads its text, place and size where that is possible. There is no machine that counts pixels and hands you two hundred lines.'],
        ['Will it look exactly like my design?', 'It will look like what you drew to somebody who looks at it. A small thing can be missed, by an agent or by you. That’s why you get the pair of pictures, and for important screens a second agent can look, too.'],
        ['How often does it repair before it comes back?', 'Until it sees nothing left to repair, or three times. You can change that number. If something is still open after that, it says what, and why.'],
        ['Can it look at my real iPhone?', 'It looks at the Simulator and at the Android emulator. For the phone in your hand, take a screenshot and add it. It’s compared with the design like the others, and kept as a version of its own.'],
        ['What about animations?', 'A picture stands still. If a movement matters, the agent says what the picture could show and what is left for you to check. To see it move, let it use the app and record it in <a href="/features/app-testing">App testing</a>.'],
        ['Does it check every later change against the design?', `No. It looks when it builds from a design, and when you ask it to. To notice when something breaks later, save a test in ${a('/features/app-testing', 'App testing')} and run it on every pull request.`],
        ['The real page is better than my design. What now?', 'Press Change the design. The agent proposes the change in the design, you say yes, and the two say the same again. The older version stays beside the older design.'],
        ['My agent can’t see pictures.', 'Then it says so, and doesn’t pretend. Hand the look to an agent that can, or slide the two pictures over each other yourself.'],
        ['Does my computer have to be on?', `To take a picture, yes, the one where the app runs. To open the pictures later, no. ${a('/features/always-on', 'Always-On')} keeps a computer awake for you.`],
        ['Does it touch the tab I have open?', 'No. For a website the agent opens a tab of its own, sets the width it needs and closes it afterwards. Yours keeps its size and its place.'],
        ['Who sees the pictures?', 'Everybody who can open the design, and nobody else. A public preview shows the design alone. If saving would show the pictures to more people than are in the session, you’re asked first.'],
      ],
    },
  ],

  close: {
    title: 'Draw it. Say “build this”. Get what you&nbsp;drew.',
    text: 'Join the 0.3 Alpha and hold it up against your design.',
  },
};
