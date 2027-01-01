// Decisions inbox (/features/decisions): come back to several working agents, see what each open question holds up, answer several at once, ask
// somebody who knows, let your lead answer the small ones, and find later what was decided and by whom. A live scene opens each chapter
// (../scenes/decisions): a cow on the road, house painters who didn't wait, a cup of tea, a bowling alley, a dinner kept warm, a picture nobody knows
// how to hang, a big sister, handprints in wet cement, musical statues, and one bath above three wet ceilings. Bots tells how a Bot learns an
// answer, Discussions how several people decide; this page links to them.
// What the page may say: the App's own words (apps/ui/sources/text/translations: inboxWorkTranslations.shared.ts and features/{askSomebody,
// answerTogether,investigation}.en.ts), docs sessions/inbox-and-approvals, and, for decisions that are kept, packages/protocol
// memory.decision.save, memory.update and memory.forget: what, why, who approved it, an optional end date, one scope, and Undo.
import { facts } from '../scenes/markup.js';
import * as bag from '../scenes/notifications/bag.js';
import * as cement from '../scenes/decisions/cement.js';
import * as cow from '../scenes/decisions/cow.js';
import * as dinner from '../scenes/decisions/dinner.js';
import * as drip from '../scenes/decisions/drip.js';
import * as lanes from '../scenes/decisions/lanes.js';
import * as painters from '../scenes/decisions/painters.js';
import * as sister from '../scenes/decisions/sister.js';
import * as statues from '../scenes/decisions/statues.js';
import * as tea from '../scenes/decisions/tea.js';
import * as wall from '../scenes/decisions/wall.js';

/** A scene and what else is true about it. */
const scene = (s, list) => ({ html: `${s.html}${facts(list)}`, mount: s.mount, bleed: true });

export default {
  docs: 'https://docs.happier.dev',

  look: 'scenes',
  styles: ['scenes', 'notify'],

  hero: {
    layout: 'center',
    title: 'See what’s blocking<br>your agents.',
    lede: 'Come back to twenty working agents and see who stopped, what each question holds up and what the agent suggests. Answer one, or all of them in one&nbsp;go.',
    scene: cow.html,
    mount: cow.mount,
  },

  sections: [
    {
      type: 'walk',
      id: 'how-it-works',
      title: 'From “what happened?”<br>to everyone working&nbsp;again.',
      lede: 'Monday morning, twenty agents. One crew rebuilt a checkout over the weekend, and this is the first quarter of an hour of your week in the Decisions&nbsp;inbox.',
      beats: [
        {
          station: 'See what waits',
          icon: 'inbox',
          title: 'Start with the answer that frees the most work',
          text: 'Questions, approvals and stuck work share one list, sorted by what they hold up, or by the oldest if you prefer. When one computer drops off, that is one row with its sessions behind it, not one alarm for each.',
          pic: { narrow: { r11: 'decisions/computer-away-phone', size: [780, 886], mcrop: [0, 0, 780, 886], alt: 'Workshop is offline: three sessions were working, two are not affected.' }, r11: 'decisions/computer-away', size: [1450, 1150], crop: [0, 0, 1450, 1130], alt: 'Workshop is offline: three sessions were working when contact ended, two are not affected, and what Happier cannot know.' },
        },
        {
          station: 'Check what went ahead',
          icon: 'check',
          title: 'An agent that didn’t stop still tells you',
          text: 'Some questions don’t have to block. The agent takes its suggested answer, keeps working and says what it assumed. Keep it and nothing reruns, or change it and the affected checks run again.',
          pic: { narrow: { r11: 'decisions/carried-on-phone', size: [780, 886], mcrop: [0, 0, 780, 886], alt: 'One question waits for your answer. Below it, Invoice totals carries on with server totals and says why.' }, r11: 'decisions/carried-on', size: [1360, 860], crop: [0, 10, 1360, 850], alt: 'Two questions in the Inbox: Invoice totals carries on with server totals and says why, Shipping emails waits for an answer.' },
        },
        {
          station: 'Get advice',
          icon: 'chat',
          title: 'Not sure? Ask somebody',
          text: 'Give the question to somebody who can judge it: an agent, a session, a Bot, a person you work with, or the agent that asked. You see what they get to read before they start. Your half-written answer stays where it was, and nothing is sent.',
          pic: { narrow: { r11: 'decisions/ask-somebody-phone', size: [780, 886], mcrop: [0, 0, 780, 886], alt: 'Asking Sam: Sam sees the question with its choices, your line and one passage from the chat, which you can take out. Sam tells you what to say, and nothing goes out before you send it.' }, r11: 'decisions/ask-somebody', size: [1114, 895], crop: [0, 0, 1114, 895], alt: 'Asking Sam: Sam sees the question with its choices, your line and one passage from the chat, which you can take out. Sam tells you what to say, and nothing goes out before you send it.' },
        },
        {
          station: 'Answer',
          icon: 'pointer',
          title: 'One sentence, and you can still change every answer',
          text: 'Type or say it in one go, and each answer is filled in for you. You check them in one list, change what doesn’t fit, and leave out what you’re not sure about. What you leave out stays open.',
          pic: { narrow: { r11: 'decisions/check-answers-phone', size: [780, 886], mcrop: [0, 0, 780, 886], alt: 'Say it in one go above the list, and three answers filled in from one sentence.' }, r11: 'decisions/check-answers', size: [1236, 1520], crop: [14, 184, 1208, 910], alt: 'Say it in one go above the list, and three answers filled in from one sentence, each still open to change.' },
        },
        {
          station: 'See what moved',
          icon: 'pulse',
          title: 'Delivered is not the same as working again',
          text: 'For each session you see whether your answer arrived, and later what came of it. If its computer is away, or the answer didn’t go out, the row says so.',
          pic: { narrow: { r11: 'decisions/answers-out-phone', size: [780, 886], mcrop: [0, 0, 780, 886], alt: 'One answer arrived, one waits for the computer, and one didn’t go out and can be sent again.' }, r11: 'decisions/answers-out', size: [1236, 1520], crop: [14, 300, 1208, 848], alt: 'After sending: one answer arrived, one waits for the computer, and one didn’t go out and can be sent again.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'went-ahead',
      title: 'It didn’t wait.<br>It still asks.',
      lede: 'Some questions don’t have to block. The agent takes the answer it suggests, keeps working, and tells you what it&nbsp;assumed.',
      ...scene(painters, [
        ['Keep it', 'Nothing runs again. The answer is yours from then on.'],
        ['Or change it', 'The agent hears it at once and does again what rested on the old answer. Everything else stays as it is.'],
        ['Kept apart in the list', 'Who stopped to ask, and who went ahead on a suggestion: start with the ones that hold up work.'],
      ]),
    },

    {
      type: 'custom',
      id: 'by-doing',
      title: 'Easier to show<br>than to&nbsp;say.',
      lede: 'Some questions need a hand, not a sentence. An agent can show a picture for each choice, or make a small page you pull, sort and point at. You see your answer in words, and you send&nbsp;it.',
      html: tea.html,
      mount: tea.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'answer',
      title: 'Clear the list<br>in one sitting.',
      lede: 'Answer several agents’ questions together, one at a time or all in one list, and send once. Try it: pick an answer for each, or say it in one&nbsp;go.',
      ...scene(lanes, [
        ['To the one who asked', 'Each answer goes only to the session that asked. You see when it arrived.'],
        ['Skip and come back', 'What you leave out stays open in your Inbox. Your draft stays where it was.'],
        ['Say it in one go', 'Choices you name are filled in. An agent, a session, a Bot or a person can fill in the rest, and you check before you send.'],
        ['Yes and no stay apart', 'Permissions and approvals are never part of a bundle. You decide those one at a time.'],
      ]),
    },

    {
      type: 'custom',
      id: 'away',
      title: 'Computer away?<br>Your answer&nbsp;waits.',
      lede: 'Answer anyway. The others have theirs at once, and this one is kept until the computer is back. Then it arrives by itself, and the agent works&nbsp;again.',
      ...scene(dinner, [
        ['Send again, just that one', 'If one answer doesn’t go out, its row says so. The ones that arrived aren’t sent twice.'],
        ['Not sure it arrived?', 'If the connection broke in the middle, Happier says so, and you look before you send again.'],
        ['Changed questions don’t eat your draft', 'If an agent takes back its question while you type, your words are kept, and you can copy them.'],
      ]),
    },

    {
      type: 'custom',
      id: 'ask',
      title: 'Don’t know?<br>Ask somebody.',
      lede: 'Give a question to somebody who can judge it, with a line of your own. They tell you what to say, or they may answer for&nbsp;you.',
      ...scene(wall, [
        ['Anybody you work with', 'A person, an agent, one of your sessions or Bots, or the agent that asked: it knows the whole chat.'],
        ['You see what they get', 'The question, its choices and your line. The chat stays with you, unless you let a person open it, to read and not to write.'],
        ['Use it, or don’t', 'Their answer is filled in for you to check. If you already had one, yours stays as it is.'],
        ['Take it back', 'Whoever has it, you can still answer yourself. The first answer counts.'],
      ]),
    },

    {
      type: 'custom',
      id: 'delegate',
      title: 'Little questions stay little.<br>The big one comes to&nbsp;you.',
      lede: 'Let your lead answer questions about wording or pictures, in the projects you choose. When it isn’t sure, the question stays with&nbsp;you.',
      ...scene(sister, [
        ['You see every answer', 'What was answered for you, with the reason, the rule it rested on and how the lead decided.'],
        ['Some stay yours', 'Money, messages to customers and permissions always come to you, whatever the rule says.'],
        ['Turn it off any time', 'The rule is one sentence you can read. Change it, or turn it off, and the next question comes to you.'],
        ['Many crews, one top', '<a href="/features/agent-swarms#questions">How questions climb through a swarm</a>, from lead to lead.'],
      ]),
    },

    {
      type: 'spotlights',
      id: 'correct',
      label: 'Correct an answer that was given for you',
      items: [
        {
          flip: true,
          title: 'You’d have said something else? Correct it later.',
          text: 'Change the answer, yours or one that was given for you, while the work still uses it. The session that worked with the first one gets the correction, and the first answer stays readable. Then narrow what may be answered for you next time.',
          pic: { narrow: { r11: 'decisions/correction-phone', size: [780, 1030], mcrop: [0, 0, 780, 1030], alt: '“Colour” or “color” in the catalogue? The first answer, Colour, is crossed out and Color is chosen. The correction goes to Catalogue texts, which worked with the first answer.' }, r11: 'decisions/correction', size: [1180, 1020], crop: [0, 0, 1180, 1020], alt: '“Colour” or “color” in the catalogue? The first answer, Colour, is crossed out and Color is chosen. The correction goes to Catalogue texts, which worked with the first answer.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'history',
      title: 'Say it once.<br>It’s there for everyone.',
      lede: 'Turn an answer worth keeping into an instruction your agents remember, with its reason and who gave it. They find it before they ask you&nbsp;again.',
      ...scene(cement, [
        ['With its reason', 'A saved decision says what was decided, why, who approved it and, if you like, when it ends.'],
        ['Where it belongs', 'Keep it with a project, and every session there sees it.'],
        ['Never set in stone', 'Change it or take it back when you know better. Take back something forgotten with Undo.'],
        ['Out of a conversation', 'Save a message from <a href="/features/discussions">a Discussion</a> as a decision, or let <a href="/features/bots">a Bot</a> remember your answer.'],
      ]),
    },

    {
      type: 'spotlights',
      id: 'look-back',
      label: 'What was decided',
      items: [
        {
          title: 'What did we decide, and who decided it?',
          text: 'Open History in your Inbox on any device: your answers and approvals, newest first, and those somebody gave for you. Each one shows the question, the answer and what came of it, down to the files that changed.',
          points: [
            '<span><b>Answered by you, by the lead, or corrected</b>. Each answer says which.</span>',
            '<span><b>One press to the original</b>. Open the session where it was asked, with the work around it.</span>',
            '<span><b>Worth keeping?</b> Remember it from there, and your agents find it before they ask again.</span>',
          ],
          pic: { narrow: { r11: 'decisions/your-answers-phone', size: [780, 950], mcrop: [0, 0, 780, 950], alt: 'Four answers from today: three given by you, and Colour, given for you by your lead.' }, r11: 'decisions/your-answers', size: [1400, 900], crop: [0, 0, 1400, 900], alt: 'Four answers from today: three given by you, and Colour, given for you by your lead.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'to-read',
      title: 'Some things you only<br>have to&nbsp;read.',
      lede: 'Not everything in your Inbox is a question. When an agent has written something you should know, it marks that one message, and it waits for you under To read until you’ve read&nbsp;it.',
      ...scene(bag, [
        ['Always with a reason', '“Answers you”, “Finished” or “Changes something for you”. What fits none of the three can’t be marked.'],
        ['Read means seen', 'It’s read when you’ve had that message in front of you. Opening the session isn’t enough.'],
        ['Not done with it?', '“Needs attention” puts it back, on all your devices. It works for any message, also one no agent has marked.'],
        ['Not worth it?', 'Say so. It goes away, and the agent hears it. Or choose “Only when I ask”, for one session or for all. <a href="/features/notifications">Everything about being told</a>'],
      ]),
    },

    {
      type: 'custom',
      id: 'one-sign-in',
      title: 'Sign in once.<br>Everybody goes&nbsp;on.',
      lede: 'When an account signs itself out, every session on it stops in the middle of a step. That is one row in your Inbox. Sign in there, and each session goes on where it&nbsp;was.',
      ...scene(statues, [
        ['One row, not one each', 'The row names the account and the sessions that wait for it. You see which have gone on.'],
        ['The others don’t notice', 'A session on another account keeps working.'],
        ['The same for a computer', 'When one goes offline, a single row shows who was working on it, and who picked up again when it came back.'],
      ]),
    },

    // Look into it together: a block of its own.
    {
      type: 'custom',
      id: 'look-together',
      title: 'Three complaints.<br>One&nbsp;bath.',
      lede: 'Select the messages that sound alike and press Look into it together. An agent looks for what they have in common, and writes a reply for&nbsp;each.',
      ...scene(drip, [
        ['Out of different places', 'Questions, messages and posts in a Discussion can go into one look, and notices that may explain them.'],
        ['It only reads', 'You can still answer any of them yourself while it looks. If they have nothing in common, it says so.'],
        ['A reply for each', 'Change one, take one out, or write it yourself. Nothing goes out before you send it.'],
        ['Already answered?', 'Then its card shows that answer, and nothing is sent there a second time.'],
      ]),
    },

    {
      type: 'extras',
      id: 'more',
      title: 'The same questions,<br>on every&nbsp;screen.',
      items: [
        { icon: 'phone', href: '/features/mobile', title: 'From your phone', text: 'Open a question from the notification, answer it and move to the next.' },
        { icon: 'voice', href: '/features/voice', title: 'By voice', text: 'Say “Go through my questions”. It reads them one by one, you answer, skip or say later, and each answer goes out when you confirm it.' },
        { icon: 'apps', href: '/features/desktop', title: 'From the notch or tray', text: 'Answer without leaving the app you are in.' },
        { icon: 'chat', href: '/features/channels', title: 'In a private brief', text: 'Choose the sessions you follow and get one summary that links back to each question.' },
        { icon: 'clock', href: '/features/sessions', title: 'Later', text: 'Put a question aside for an hour, until tomorrow morning or a time you pick. Set quiet hours, and choose what may interrupt you.' },
        { icon: 'team', href: '/features/discussions', title: 'Decide together', text: 'Take several related questions into a Discussion, record who decided, and reply to each one separately.' },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about the Decisions inbox',
      items: [
        ['Which questions show up here?', 'Everything that waits for you in the sessions you can open: questions from agents, permission and Action approvals, reviews, and work that is stuck because a computer or an account is unavailable. It is the same Inbox on desktop, web and phone.'],
        ['Does an agent always stop when it asks?', 'No. An agent can stop, or carry on with the answer it suggests and tell you what depends on it. The list keeps the two apart, so you can start with the ones that hold up work.'],
        ['Do I always have to type my answer?', 'No. An agent can show a picture for each choice, or make a small page for its question: a slider, things to put in order, a place to point at. What you do appears as your answer in words, you can still change them, and they go out when you press Send. The page itself can’t send anything.'],
        ['Can I answer several questions with one sentence?', 'Yes. Choose Answer questions and type or say it in one go. The choices you name are filled in. For the rest you pick who turns your words into answers: an agent, a session, a Bot or a person. A question you didn’t mention stays open, and you check them all before you send.'],
        ['What does a second opinion get to read?', 'The question with its choices, and the line you write. The window lists it before you ask. A person doesn’t see your chat unless you let them open it, and then they can read it but not write in it. One of your sessions knows its own chat, and a Bot what it can already open. What comes back is a draft that you use, change or throw away.'],
        ['Can somebody else send the answer for me?', 'Yes, if you say so. Choose They may answer it when you ask one of your sessions, a Bot or a person who may edit the session. You see each answer, and you can still answer yourself or take the question back. Questions about money and messages to customers stay with you. For small questions in general, let your lead answer: you choose the kinds and the projects.'],
        ['Can agents approve things for me here?', 'Answering a question and approving a tool are separate. Your lead may answer questions about wording or pictures if you let it; money, messages to customers and permissions always come to you. Approvals follow <a href="/features/actions">your approval settings</a>.'],
        ['What if my answer changes the plan?', 'Then tell the lead in the same moment. A short note is ready, you can change it, and it goes out only if you send it.'],
        ['What happens to an answer when the computer is off?', 'It is kept and says Waiting for the computer. When the computer is back, the answer arrives by itself and the agent goes on. You don’t have to send it again.'],
        ['What happens if I answer on my phone and my laptop?', 'The first answer counts. The other device shows that the question was already answered, and by whom.'],
      ],
    },
  ],

  close: {
    title: 'Fifteen minutes, and everyone is working again',
    text: 'Join the 0.3 Alpha and answer your agents from one list.',
  },
};
