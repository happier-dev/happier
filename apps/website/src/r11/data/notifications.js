// Notifications (/features/notifications): every way an agent reaches you, and how you decide how much. It leads with the answer you were waiting for. Live scenes
// (../scenes/notifications): a giraffe that has to be measured, the app itself from the question to exactly that message, "Look! Look!" in a tree, somebody who
// phones while standing beside you, knights as postmen in slippers, and the app's settings next to one day of your phone.
// Truth: docs organize/attention-surfaces, organize/following-sessions, extras/notifications-setup, sessions/inbox-and-approvals; attentionDeliveryPolicy.ts (start
// values, quiet hours per channel, sounds), NotificationsSettingsView.tsx and its texts, notifyMeV1.ts; .project/plans/2026-12-27-agents-at-work/09 U9 (Tell me when
// it's answered, To read, Needs attention, Finished but no answer was marked) and 16 U2 (Messages marked for you). Answering on the lock screen, widgets and the
// phone at night are told on Mobile, the notch on Desktop, the list of questions on Decisions, checks and numbers on Tell me when.
import { facts } from '../scenes/markup.js';
import * as ask from '../scenes/notifications/ask.js';
import * as beside from '../scenes/notifications/beside.js';
import * as choose from '../scenes/notifications/choose.js';
import * as giraffe from '../scenes/notifications/giraffe.js';
import * as knights from '../scenes/notifications/knights.js';
import * as look from '../scenes/notifications/look.js';

const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} →</a>`).join('')}</p>`;
/** A scene, what else is true about it, and where to read on. */
const scene = (s, list, ...links) => ({ type: 'custom', html: `${s.html}${facts(list)}${links.length ? more(...links) : ''}`, mount: s.mount, bleed: true });
/** A table that becomes one card a row on a phone. The first cell of a row is its heading. */
const table = (name, heads, rows) => `<div class="tb"><table><caption>${name}</caption><thead><tr>${heads.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(([h, ...cells]) => `<tr><th scope="row">${h}</th>${cells.map((c, i) => `<td data-h="${heads[i + 1]}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

const WAYS = table('Where it can reach you', ['', 'What you get there', 'During quiet hours'], [
  ['Your Inbox', 'Everything that needs you or that you should read, in one list on every device.', 'Fills as always, without a sound.'],
  ['Your phone', 'A notification. Allow, deny or answer on it, or press it and be in the right session.', 'Stays still.'],
  ['Your computer or browser', 'A notification that opens the session it’s about.', 'Stays still.'],
  ['The notch', 'Who is working and who needs you, on the edge of your screen. You can answer in it.', 'Goes on showing.'],
  ['Lock Screen and Dynamic Island', 'On an iPhone: who is working, for how long, and the question once there is one.', 'Goes on, without a sound.'],
  ['Widgets', 'On an iPhone’s Home Screen: a session, a workflow, your reviews, your usage.', 'Go on, without a sound.'],
  ['The number on the app', 'How many things wait. You choose what counts.', 'Goes on counting.'],
  ['Slack, Discord, Telegram or email', 'A message where you look anyway, from an agent, a check or a workflow you’ve sent there.', 'Your notifications don’t go there either.'],
  ['Your own webhook', 'For a program of yours, signed. Off during quiet hours, if you prefer.', 'Goes out.'],
  ['Your voice', 'Let Voice keep a session in mind, and ask what’s new while you walk.', 'When you talk to it.'],
]);

const LEVELS = table('What each level lets through', ['', 'Interrupts you', 'Waits in your Inbox'], [
  ['Everything', 'It needs you, it’s finished, it failed or got stuck, somebody wrote in it, or its goal changed.', 'Every single message.'],
  ['Important', 'It needs you, it failed, or it got stuck.', 'It’s finished, there’s an update, somebody wrote in it.'],
  ['Quiet', 'Nothing.', 'The same as with Important.'],
  ['Custom', 'What you pick, one by one: a decision, an approval, finished, stuck and so on.', 'What you pick for it.'],
  ['Notify me once', 'When this turn ends, or when it next needs you. Then it’s over.', 'On top of the level you have.'],
]);

const NEVER = table('What doesn’t ring by itself', ['', 'Where it is instead'], [
  ['Something in the session you’re looking at', 'Right in front of you.'],
  ['A helper is done', 'Its lead hears it. You hear from the lead when the whole thing is ready.'],
  ['Agents write to each other', 'In their sessions. You can read all of it.'],
  ['A question, and the agent goes on with what it assumes', 'In your Inbox. There’s no hurry.'],
  ['A question your lead can answer', 'With the lead. If it isn’t sure, it comes to you.'],
  ['A message an agent marked for you, and you hadn’t asked', 'In your Inbox, under To read.'],
  ['“I’ve started”, “Half of it is done”', 'In the session’s status, for whoever looks.'],
]);

export default {
  docs: 'https://docs.happier.dev/organize/attention-surfaces',

  look: 'scenes',
  styles: ['scenes', 'notify'],

  hero: {
    layout: 'center',
    title: 'You ask, and you go.<br>The answer finds&nbsp;you.',
    lede: 'Your agents work for hours and say a lot. You get pinged when the answer to your question is there, when somebody needs you, and when something goes wrong. How much more you hear is up to&nbsp;you.',
    scene: giraffe.html,
    mount: giraffe.mount,
  },

  sections: [
    {
      id: 'answered',
      title: 'Ask in the middle of it.<br>Get pinged with the&nbsp;answer.',
      lede: 'A session has been busy all morning. You ask it for something that takes a proper look, choose “Tell me when it’s answered”, and go on somewhere else. One press on the notification takes you to exactly the message that answers&nbsp;you.',
      ...scene(ask, [
        ['The agent says which one it is', 'Only the agent knows which of its messages answers yours. “I’ll look at it” isn’t one, so it doesn’t ring.'],
        ['You don’t scroll', 'The answer has your question above it. What the agent has said since then is below.'],
        ['Didn’t think of it?', 'You can still choose it under a message you’ve sent, as long as there’s no answer. “No longer needed” takes it back.'],
        ['Nothing gets lost', 'If all the work has ended and no message was the answer, you’re told that, too, and see the last thing it said.'],
      ], ['/features/decisions#to-read', 'What waits for you to read'], ['/features/agent-communication#answered', 'How the agent knows which one']),
    },
    {
      id: 'levels',
      title: 'Every branch, or only<br>when it’s&nbsp;stuck?',
      lede: 'Some agents want to show you everything. Choose for each session how much of it you’d like to hear: all of it, only what’s important, or nothing until you&nbsp;look.',
      ...scene(look, [
        ['Important is where it starts', 'You hear when a session needs you, fails or gets stuck. Your own sessions also tell you when they’re finished.'],
        ['For one session', 'The choice is on the session itself. Another session can be loud while this one is quiet.'],
        ['Just this once', '“Notify me once” tells you when this turn ends, or when it next needs you. After that it’s as before.'],
        ['Shared ones ask first', 'A session somebody shares with your Team doesn’t ring for you unless you follow it. One that’s given to you does.'],
      ], ['#levels-table', 'What each level lets through']),
    },
    {
      id: 'beside',
      title: 'You’re standing next to me.<br>Why are you&nbsp;phoning?',
      lede: 'Happier knows which session is on your screen. That one is quiet. The others show up where you’re working, and your phone rings when you’ve really&nbsp;gone.',
      ...scene(beside, [
        ['In that session', 'Never a sound and never a banner about what you’re looking at.'],
        ['In another one', 'A banner with a sound, a silent banner, or only the number on the icon. You choose, for each device.'],
        ['At any computer', 'Your phone can stay quiet as long as a Happier window is in front on one of your computers.'],
        ['Straight to the point', 'Press a notification, and you’re in that session, at that question, whichever Home it’s on.'],
      ], ['/features/mobile#mobile-live', 'Answer on the lock screen'], ['/features/desktop', 'The notch on your computer']),
    },
    {
      id: 'quiet',
      title: 'At night they come<br>in&nbsp;slippers.',
      lede: 'Your agents may work all night. During your quiet hours nothing rings, everything is put in your Inbox, and in the morning it doesn’t all go off at&nbsp;once.',
      ...scene(knights, [
        ['Your own hours', 'Nightly, or as many windows as you like, each with its days. They can go past midnight.'],
        ['Your own time zone', 'Choose where you live, and it stays right when you travel.'],
        ['Each device, too', 'The tablet in the kitchen can follow other hours than the phone beside your bed.'],
        ['No heap in the morning', 'What came in at night isn’t sent afterwards. It’s in your Inbox, in order.'],
      ], ['/features/mobile#mobile-quiet', 'Your phone at night'], ['/features/little-things#sounds', 'Hear all twelve sounds']),
    },
    {
      id: 'settings',
      title: 'Change one thing.<br>See your day&nbsp;change.',
      lede: 'This is the page in the app, and next to it six things that happen on an ordinary day. Try it: what still rings, what waits, and what it says on a locked&nbsp;phone.',
      ...scene(choose, [
        ['For all your devices', 'Your choices go with your account. Where a device should be different, say so on that device.'],
        ['Locked means locked', 'Unless you choose otherwise, a locked phone says that something waits, not what it is.'],
        ['A sound for each kind', 'Ready, a permission, a question, a failure, a session you follow. Twelve sounds to pick from, or your own.'],
        ['Marked, not guessed', 'An agent marks a message only for a reason: it answers you, it hands you something, or it changes something for you.'],
      ]),
    },
    { type: 'custom', id: 'ways', title: 'Ten places<br>it can reach&nbsp;you.', lede: 'Use one or all of them. They show the same things, and what you’ve dealt with in one place is done in the&nbsp;others.', html: WAYS },
    { type: 'custom', id: 'levels-table', title: 'What each level<br>lets&nbsp;through.', lede: 'For a session you follow. You can also set it for whoever leads your other&nbsp;agents.', html: LEVELS },
    { type: 'custom', id: 'never', title: 'And what doesn’t<br>ring by&nbsp;itself.', lede: 'With hundreds of agents at work, this list matters&nbsp;most.', html: NEVER },
    {
      type: 'extras',
      id: 'more',
      title: 'More ways<br>to stay in the&nbsp;picture.',
      items: [
        { icon: 'inbox', href: '/features/decisions', title: 'Answer them in one go', text: 'All open questions in one list. Say one sentence, and each agent gets the part that’s meant for it.' },
        { icon: 'clock', href: '/features/decisions', title: 'Later', text: 'Put something aside for an hour, until tomorrow morning or a time you pick. Then it comes back.' },
        { icon: 'bell', href: '/features/tell-me-when', title: 'Tell me when', text: 'Have a number, a page or a service watched, and hear about it when it changes.' },
        { icon: 'spark', href: '/features/tell-me-when#breakfast', title: 'A morning brief', text: 'What your leads did, how questions ended and what’s still open, once a day at the time you choose.' },
        { icon: 'channels', href: '/features/channels', title: 'In Slack or by email', text: 'Read what an agent says where your people already are, and answer there.' },
        { icon: 'workflow', href: '/features/workflows', title: 'As a step of its own', text: 'Any workflow can end with “Notify me”, always or only if something was found.' },
        { icon: 'server', href: '/features/monitoring', title: 'When something is down', text: 'A failed check, a full disk or a computer that has gone offline tells you by itself.' },
        { icon: 'sliders', title: 'Mute one of them', text: 'Silence a single agent in a Discussion, and keep hearing the others.' },
        { icon: 'voice', href: '/features/voice', title: 'Ask while you walk', text: 'Voice can keep the sessions you choose in mind and tell you what’s new.' },
      ],
    },
    {
      type: 'ledger',
      id: 'inside',
      title: 'For people who<br>build with&nbsp;it.',
      rows: [
        {
          title: 'Notify me, from anywhere',
          claim: 'One Action for scripts, agents and workflows.',
          body: 'It goes to the channels you’ve set up, or to the ones you name. The result says how many were reached, and which weren’t. <a href="/features/actions">More on Actions</a>.',
          specs: [['Opens', 'a session, a run or a chart'], ['Can carry', 'a title, text, HTML and files'], ['Tells you', '<code>notReached</code>, with the reason']],
          code: { title: 'terminal', html: 'happier notify \\\n  "All 412 tests passed." \\\n  --title "<span class="c-sun">The night run is done</span>"' },
          cap: 'At the end of any script of yours.',
        },
        {
          title: 'A webhook of your own',
          claim: 'Signed, and with a test you can press.',
          body: 'Each one has its own choice of events and its own say in how much text goes along. “Send test” sends a fixed message and shows what your receiver answered.',
          specs: [['On the internet', 'HTTPS only'], ['On your own network', 'If you name the address'], ['Redirects', 'Not followed']],
          code: { title: 'what the test tells you', html: '<span class="c-sun">Delivered</span>: the receiver accepted the test.\nRefused: receiver refused the request\nUnreachable: …' },
          cap: 'The test changes nothing and contains nothing of yours.',
        },
        {
          title: 'What a push service can read',
          claim: 'As little as you like.',
          body: 'Unless you turn previews on, a push says what happened, without the session’s title. With previews, it can carry them encrypted, and your device opens them. <a href="/security">How we protect your data</a>.',
          specs: [['At the start', 'No title, no text'], ['With previews', 'Encrypted where your devices can'], ['To be strict', 'Only send encrypted notification content']],
          code: { title: 'on a locked phone', html: '<span class="c-dim">Previews off</span>   This session needs your input.\n<span class="c-dim">Previews on</span>    <span class="c-sun">Anne or Anna?</span>' },
          cap: 'Where it can’t be encrypted, the strict setting sends the short text.',
        },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about<br>being&nbsp;told',
      items: [
        ['What if the agent forgets to say which message is the answer?', 'Happier knows that your question is still open and reminds the agent of it. If all the work has ended and nothing was marked, you’re told “Finished, but no answer was marked”, and one press shows you the last message.'],
        ['I asked two things. What happens?', 'Each one finds its own answer, also when the second is answered first. If one message answers both, you’re told once.'],
        ['Will my agents mark everything as important?', 'They’re told not to, and each mark needs one of three reasons: it answers you, it hands you something you’re waiting to use, or it changes something for you. Only an answer you asked for rings. If one wasn’t worth it, say so, and that agent hears it. Or choose “Only when I ask”.'],
        ['I’ve read it, but I’m not done with it.', 'Choose “Needs attention”, and it waits in your Inbox again, on all your devices. That works for every message, also one no agent has marked.'],
        ['Can I answer without opening the app?', 'Yes. On your phone you can allow, deny, pick a choice or type a short answer on the notification. The notch on your computer and the Lock Screen of an iPhone can do it, too. <a href="/features/mobile#mobile-live">See how</a>.'],
        ['Do helpers and subagents ring my phone?', 'Not by themselves. They report to the one that started them. If that one has stopped or its computer is off, what matters comes to you.'],
        ['What does somebody see who picks up my phone?', 'That Happier has something for you. Titles, commands and answers are shown on a locked phone only if you’ve turned previews on. <a href="/features/mobile#mobile-glance">Set it for each surface</a>.'],
        ['Does it work when the app is closed?', 'Yes. The computer your agent runs on sends the notification. For sessions you share with others, your Home can do it, too, if you allow it.'],
        ['Can I turn everything off?', 'Yes, with one switch, or on one device only. Your Inbox still keeps what needs you.'],
        ['Nothing arrives on my phone. Why?', 'Open Settings, Notifications, Troubleshoot. It shows whether your phone allows it and whether this device is registered, and it can send you a real test.'],
      ],
    },
  ],

  close: {
    title: 'Go and do something else.<br>You’ll hear from&nbsp;us.',
    text: 'Join the 0.3 Alpha and ask for something that takes a while.',
  },
};
