// Decisions inbox (/features/decisions): come back to several working agents, see what each open question holds up, answer several at once, and
// find later what was decided, why and by whom. A live scene opens each chapter (../scenes/decisions): a cow on the road, house painters who
// didn't wait, a cup of tea, a bowling alley, a big sister, and handprints in wet cement. Bots tells how a Bot learns an answer, Discussions how several people
// decide; this page links to them.
// What the page may say: the approved walkthrough (.happier/design-lab/goal-directed-work-1220/decisions, one Checkout redesign crew on a Monday
// morning; the names, questions and pictures are its) and, for decisions that are kept, packages/protocol memory.decision.save, memory.update and
// memory.forget as Bots, Discussions and Search describe them: what, why, who approved it, an optional end date, one scope, and Undo.
import { facts } from '../scenes/markup.js';
import * as cement from '../scenes/decisions/cement.js';
import * as cow from '../scenes/decisions/cow.js';
import * as lanes from '../scenes/decisions/lanes.js';
import * as painters from '../scenes/decisions/painters.js';
import * as sister from '../scenes/decisions/sister.js';
import * as tea from '../scenes/decisions/tea.js';

const FULL = [2880, 1800];
/** The Inbox beside the open question, without the app's sidebar. */
const beside = (id, h, alt, mcrop) => ({ r11: `decisions/${id}`, size: FULL, crop: [644, 84, 2226, h - 34], mcrop, alt });
/** The open question alone, at the size the app has it. */
const DETAIL_W = 1354;
const detail = (id, h, alt, mcrop) => ({ r11: `decisions/${id}`, size: FULL, crop: [1516, 84, DETAIL_W, h], mcrop, alt });

/** A scene and what else is true about it. */
const scene = (s, list) => ({ html: `${s.html}${facts(list)}`, mount: s.mount, bleed: true });

export default {
  docs: 'https://docs.happier.dev',

  look: 'scenes',
  styles: ['scenes'],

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
          text: 'Questions, approvals and stuck work share one list, sorted by what they hold up. When one computer drops off, that is one row with six agents behind it, not six alarms.',
          pic: beside('devbox', 1310, 'Needs you: devbox is offline and holds six agents, two sessions wait for an answer and one went ahead. The open row lists which agents were working and which were not affected.', [1516, 84, 1354, 1060]),
        },
        {
          station: 'Check what went ahead',
          icon: 'check',
          title: 'An agent that didn’t stop still tells you',
          text: 'Some questions don’t have to block. The agent takes its suggested answer, keeps working and says what rests on it. Keep it and nothing reruns, or change it and the affected checks run again.',
          pic: detail('went-ahead', 1022, 'QA 3 went ahead with the cart’s currency at 08:20 and kept working; six checks rest on it. Keep it, or choose another answer.', [1516, 100, 1354, 960]),
        },
        {
          station: 'Get advice',
          icon: 'chat',
          title: 'Not sure? Ask for a second opinion',
          text: 'Help me decide gives your question and the evidence you choose to a reviewer you pick. It comes back with a few directions and what each one costs. Your half-written answer stays where it was, and nothing is sent.',
          pic: detail('advice', 795, 'Help me decide beside the question: your draft is kept, and two directions show the answer each would give to all three questions.', [1950, 90, 900, 720]),
        },
        {
          station: 'Answer',
          icon: 'pointer',
          title: 'One direction, three answers you can still change',
          text: 'Pick a direction, or type or say your own, and each answer is filled in for you. Every one is marked with where it came from and stays editable. Your earlier draft is one press away.',
          pic: { r11: 'decisions/direction', size: FULL, crop: [1516, 490, DETAIL_W, 1230], mcrop: [1530, 490, 1100, 860], alt: 'Three answers filled in from “Let the shopper choose”, each marked with its origin, 3 of 3 answered, and Submit answer.' },
        },
        {
          station: 'See what moved',
          icon: 'pulse',
          title: 'Delivered is not the same as working again',
          text: 'For each session you see when your answer arrived and when it picked the work up. If one is still finishing a step, or never started again, the row says so.',
          pic: detail('updates-end', 920, 'What your answers did: six sessions with your answer, when it was delivered and when each one was working again.', [1516, 84, 1354, 900]),
        },
      ],
    },

    {
      type: 'custom',
      id: 'went-ahead',
      title: 'It didn’t wait.<br>It still asks.',
      lede: 'Some questions don’t have to block. The agent takes the answer it suggests, keeps working, and tells you what rests on&nbsp;it.',
      ...scene(painters, [
        ['Keep it', 'Nothing runs again. The answer is yours from then on.'],
        ['Or change it', 'Only the affected checks run again. Everything that didn’t rest on it stays as it is.'],
        ['Kept apart in the list', 'Who stopped to ask, and who went ahead on a suggestion: start with the ones that hold up work.'],
      ]),
    },

    {
      type: 'custom',
      id: 'by-doing',
      title: 'Easier to show<br>than to&nbsp;say.',
      lede: 'Some questions need a hand, not a sentence. An agent can give you something to pull, sort, point at or compare. You see your answer in words, and you send&nbsp;it.',
      html: tea.html,
      mount: tea.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'answer',
      title: 'Clear the list<br>in one sitting.',
      lede: 'Go through the questions in order, skip and come back, then send everything that is ready at once. Try it: pick an answer for&nbsp;each.',
      ...scene(lanes, [
        ['To the one who asked', 'Each answer goes only to the session that asked.'],
        ['Skip and come back', 'What isn’t ready waits in your Inbox. Your draft stays where it was.'],
        ['One sentence for all', 'Type or say a direction, and Happier proposes an answer for each question. You edit any of them before you send.'],
        ['Delivered, then working', 'You see when each answer arrived, and when its session picked the work up.'],
      ]),
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Retry just the one that failed',
      items: [
        {
          id: 'retry',
          flip: false,
          title: 'If one answer doesn’t arrive, retry just that one',
          text: 'Each answer goes only to the session that asked, and each one reports back. When a computer doesn’t respond, your answer is kept and the rest have already gone.',
          points: [
            '<span><b>Sent or not sent, per session</b>. Try again resends the one that failed.</span>',
            '<span><b>Changed questions don’t eat your draft</b>. If the agent rewrites its question while you type, your words are held and one press brings them back.</span>',
          ],
          pic: { r11: 'decisions/set-retry', size: FULL, crop: [1516, 84, 1354, 690], alt: '1 sent, 1 not sent: Builder 2 has its three answers. Designer’s computer didn’t answer, so its answer is kept with Try again and Edit answer.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'delegate',
      title: 'Little questions stay little.<br>The big one comes to&nbsp;you.',
      lede: 'Hand over the routine questions and keep the rest: choose who may answer which kind of question, the lead session or a&nbsp;Workflow.',
      ...scene(sister, [
        ['You see every answer', 'What was answered for you, the rule it rested on, and the work built on it since.'],
        ['It can say no', 'A question outside the rules, or one it can’t settle, comes to you.'],
        ['Approvals stay separate', 'Answering questions never grants permission to run a tool.'],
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
          text: 'Send the right answer and see which commits it affects. Then narrow what may be answered for you next time.',
          pic: { r11: 'decisions/auto-correct', size: FULL, crop: [1516, 84, DETAIL_W, 1000], alt: 'Round refunds half-even? The lead’s answer beside your correction, Half-up for refunds, and a note that two commits rest on the old answer. Send correction.' },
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
      label: 'Decision history',
      items: [
        {
          title: 'What did we decide, and who decided it?',
          text: 'Open the Decision history on any device to find the answers your sessions kept: the question, the answer, who gave it and what happened next.',
          points: [
            '<span><b>Answered by you, by the lead, or corrected</b>. Each row says which.</span>',
            '<span><b>One press to the original</b>. Open the question where it was asked, with the work around it.</span>',
          ],
          pic: { r11: 'decisions/history', size: FULL, crop: [1516, 84, DETAIL_W, 660], mcrop: [1530, 84, 1330, 650], alt: 'Decision history: three questions answered by you and one corrected by you, each with its session and time.' },
        },
      ],
    },

    {
      type: 'extras',
      id: 'more',
      title: 'The same questions,<br>on every&nbsp;screen.',
      items: [
        { icon: 'phone', href: '/features/mobile', title: 'From your phone', text: 'Open a question from the notification, answer it and move to the next.' },
        { icon: 'voice', href: '/features/voice', title: 'By voice', text: 'Ask what needs you, say your direction, and hear who gets which answer before it is sent.' },
        { icon: 'apps', href: '/features/desktop', title: 'From the notch or tray', text: 'Answer without leaving the app you are in.' },
        { icon: 'chat', href: '/features/channels', title: 'In a private brief', text: 'Choose the sessions you follow and get one summary that links back to each question.' },
        { icon: 'clock', href: '/features/sessions', title: 'Snooze and interruptions', text: 'Bring a question back later, and choose what may interrupt you.' },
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
        ['Do I always have to type my answer?', 'No. An agent can ask with something you use: a slider, pictures to put in order, a place to point at, or two versions side by side. What you do appears as your answer in words, and it goes out when you press Send.'],
        ['Can I answer several questions with one sentence?', 'Yes. Select them and type or say a direction. Happier proposes an answer for each question, marks where it came from, and leaves out what doesn’t fit. You edit any of them before you send.'],
        ['What does a second opinion get to read?', 'Only what you include. You see the context and who will answer before it starts, and the advice comes back as a draft that you use, change or throw away.'],
        ['Can agents approve things for me here?', 'Answering a question and approving a tool are separate. You can let a lead or a Workflow answer some kinds of question; approvals follow <a href="/features/actions">your approval settings</a>.'],
        ['What happens if I answer on my phone and my laptop?', 'The first answer counts. The other device shows that the question was already answered, and by whom.'],
      ],
    },
  ],

  close: {
    title: 'Fifteen minutes, and everyone is working again',
    text: 'Join the 0.3 Alpha and answer your agents from one list.',
  },
};
