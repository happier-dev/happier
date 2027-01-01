// Agents that ask (/features/agent-communication): how agents ask each other, their lead and you, and how Happier runs a big job unless you say otherwise. Live scenes
// (../scenes/agent-communication): the elephant everybody stands too close to, the app's own "Talk to other sessions", a dog on the stairs, a birthday banner,
// forty in their jumpers, a nap in the tall grass, six cats at night, two polite ones at a door, a quilt with two holes, and the app's page Coordination.
// Truth: session.message.send and session.message.reply (reply none, wait, return; pass), session.needs_you.raise (wait, continue with an assumption, withdraw),
// session.targets.resolve (manager, workers, siblings, matching), questionV1.ts (what a lead may answer: wording and pictures), sessionQuestionManager.ts (up to the
// next lead, or to the person when no lead is there), autonomousExchangeV1.ts (five turns), leveledSettingsV1.ts (start values), docs sessions/orchestrator,
// sessions/inbox-and-approvals, extending/happier-tools; .project/plans/2026-12-27-agents-at-work 01 (one combined answer) and 02 U6h (messages that wait for each
// other, messages into a running turn). Leading a swarm is told on Agent swarms, computers and folders on Parallel agents, your side of a question on Decisions.
import { facts } from '../scenes/markup.js';
import * as banner from '../scenes/agent-communication/banner.js';
import * as cats from '../scenes/agent-communication/cats.js';
import * as coordination from '../scenes/agent-communication/coordination.js';
import * as dog from '../scenes/agent-communication/dog.js';
import * as door from '../scenes/agent-communication/door.js';
import * as elephant from '../scenes/agent-communication/elephant.js';
import * as jumpers from '../scenes/agent-communication/jumpers.js';
import * as meadow from '../scenes/agent-communication/meadow.js';
import * as quilt from '../scenes/agent-communication/quilt.js';
import * as talk from '../scenes/agent-communication/talk.js';
import * as goat from '../scenes/notifications/goat.js';

const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} →</a>`).join('')}</p>`;
/** A scene, what else is true about it, and where to read on. */
const scene = (s, list, ...links) => ({ type: 'custom', html: `${s.html}${facts(list)}${links.length ? more(...links) : ''}`, mount: s.mount, bleed: true });
/** A table that becomes one card a row on a phone. The first cell of a row is its heading. */
const table = (name, heads, rows) => `<div class="tb"><table><caption>${name}</caption><thead><tr>${heads.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(([h, ...cells]) => `<tr><th scope="row">${h}</th>${cells.map((c, i) => `<td data-h="${heads[i + 1]}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

const BY_ITSELF = table('How a big job runs unless you change it', ['', 'From the start', 'If you’d rather'], [
  ['You ask for something big', 'The lead tells you briefly how it splits the work, and starts.', 'See the plan first, and say when.'],
  ['Who does what', 'The lead brings in helpers for the parts that can be done side by side.', 'Name the agents, or bring a Crew you’ve saved.'],
  ['How many at once', 'As many as the work, your computers and your accounts can carry.', 'A number of your own.'],
  ['A helper has a question', 'Its lead looks first, if it’s about wording or pictures. Everything else comes to you.', 'All of them to you.'],
  ['A helper is done', 'The result goes back to whoever asked for it.', 'Hear every update, or only read them later.'],
  ['Agents write to each other', 'Small messages wait for each other for two minutes. Urgent ones don’t.', 'Another time, or one by one.'],
  ['Two of them get talking', 'After five turns without you, they stop and ask.', 'Another number, or never.'],
  ['A helper goes quiet', 'After ten minutes its lead is told, once. The helper keeps working.', 'Sooner, later or never.'],
  ['Something doesn’t work', 'Agents try to repair it up to three times. Then they ask you.', 'More rounds, fewer, or be asked right away.'],
  ['Tasks', 'Work is saved as tasks when that helps.', 'Always, or only when you ask.'],
]);

const WHO = table('Who can ask whom', ['Who asks', 'Whom', 'What comes back'], [
  ['A helper', 'Its lead', 'An answer while it waits, or later while it works on.'],
  ['A lead', 'One helper, or all of them at once', 'One answer from each. Anybody who doesn’t know can pass.'],
  ['A helper', 'The other helpers of the same lead', 'The same. The lead doesn’t have to carry it back and forth.'],
  ['Any session', 'Any other session of yours, on any of your computers', 'The answer comes back into the session that asked.'],
  ['A Claude session', 'A Codex session, or any other agent you use', 'An answer. It makes no difference who made which one.'],
  ['Your agent', 'A colleague’s session that you may write in', 'The answer, while yours waits for it.'],
  ['Any of them', 'You', 'Your answer, from whichever device you’re on.'],
]);

const WHOSE = table('Who answers which question', ['The question', 'Who answers', 'Because'], [
  ['“Is it “basket” or “cart” here?”', 'The lead', 'It’s about wording, and the lead knows your brief.'],
  ['“This photo or that one?”', 'The lead', 'It has seen which pictures you’ve picked so far.'],
  ['One the lead isn’t sure about', 'You', 'A lead passes on what it can’t settle. It doesn’t have to guess.'],
  ['“May I spend €20 on this?”', 'You', 'Money is never a lead’s decision.'],
  ['“Shall I send this to the customer?”', 'You', 'What your customers get to read is your decision.'],
  ['“May I delete this folder?”', 'You, or a rule of yours', 'That’s a permission. A lead can’t give one.'],
  ['“What’s the password?”', 'You', 'And you never type it into the chat.'],
  ['“From now on, always like this?”', 'You', 'What is meant to last is decided by you.'],
]);

const STUDIES = `<div class="sy">${[
  ['Talking helped', 'Letta, December 2026', 'One lead with workers, three times, with the same model. When the workers could write to each other, they made another model’s answers 42% faster. When the lead wrote them a program, 33%. When they only reported to the lead, 13%.', 'Two tasks, and three different programs. Letta doesn’t say how often each was run.', 'https://www.letta.com/blog/studying-swarm-architectures/', 'Studying Swarm Architectures'],
  ['Sharing finds helped, too', 'Microsoft Research and UC Berkeley, September 2026', 'Teams that told each other what they had found solved more puzzles than the same number of agents working alone, and some that no single one solved.', 'Only where progress could be measured and there was enough to spend. On ordinary tasks in a terminal it made no difference.', 'https://arxiv.org/abs/2609.21032', 'Scaling Discovery'],
  ['Two agents, one codebase', 'Stanford University and SAP, January 2026', 'Over 600 coding tasks, each with two features that can get in each other’s way. Two agents with one feature each did worse than one agent that built both. Being able to write to each other led to fewer clashes in the code, and still not to more finished tasks.', 'There was no lead. In a small extra test with three and four agents, the results got worse still.', 'https://arxiv.org/abs/2601.13295', 'CooperBench'],
  ['They stopped talking', 'Cursor, February 2026', 'For a web browser written by agents, Cursor ended up with planners and hundreds of workers. The workers “don’t communicate with any other planners or workers”. Each one hands in its result with notes.', 'A report about building one thing, with nothing beside it to compare.', 'https://cursor.com/blog/self-driving-codebases', 'Towards self-driving codebases'],
  ['It depends on the job', 'Google Research, Google DeepMind and MIT, December 2025', '260 setups on six kinds of work. Where a question could be split up, as in financial analysis, a team with one coordinator did far better than a single agent. Where every step needs the one before, every kind of team did worse, and at repairing code a little worse, too.', 'Mostly small teams, nine agents at most, and the size of the effect differs a lot between the six.', 'https://arxiv.org/abs/2512.08296', 'Scaling Agent Systems'],
  ['How they’re organised matters more', 'Salesforce AI Research, December 2026', 'Groups of up to eight coding agents without a lead. More messages didn’t reliably help. Rules for who owns a piece meant less double work, and a vote on when to stop saved a third to a half of the tokens at similar results.', 'It’s the first version of the paper. The test with these rules used four agents of one model.', 'https://arxiv.org/abs/2612.31265', 'Decentralized Agent Swarms'],
].map(([t, by, found, limits, href, name]) => `<article><h3>${t}</h3><small>${by}</small><p>${found}</p><p class="sy__l"><b>Keep in mind</b> ${limits}</p><a href="${href}" rel="noopener">${name} →</a></article>`).join('')}</div><p class="sy__so">So it depends. If several look for the best answer, let them tell each other what they find. If everybody has a clear part of their own, a lead and a few messages are enough. In Happier you can have both. None of these studies tested&nbsp;Happier.</p><p class="ed-more"><a href="/features/orchestration#evidence">What speaks for how we do it, and what against it →</a></p>`;

export default {
  docs: 'https://docs.happier.dev/sessions/orchestrator',

  look: 'scenes',
  styles: ['scenes', 'notify'],

  hero: {
    layout: 'center',
    title: 'They ask each other<br>before they ask&nbsp;you.',
    lede: 'Your agents can ask one another, ask their lead, or ask you, and get on with the rest in the meantime. So hundreds of them can be at work, and you only hear the questions that are really&nbsp;yours.',
    scene: elephant.html,
    mount: elephant.mount,
  },

  sections: [
    {
      id: 'ask',
      title: 'Don’t guess.<br>Ask the one who&nbsp;knows.',
      lede: 'Somebody in your project has just looked into it. An agent can ask its lead, its own helpers or the ones working beside it, and so can you, from the same&nbsp;menu.',
      ...scene(talk, [
        ['Everybody answers once', 'Ask one or ask them all. Each one gives a single answer or passes, and nobody has to thank anybody.'],
        ['Wait for it, or don’t', 'An agent can wait for the answer, or carry on and have it brought back later.'],
        ['Any agent, any computer', 'Claude can ask Codex, and your laptop can ask your server. They don’t need to be in the same app, or on the same desk.'],
        ['You can read it all', 'What they asked and what came back is in both conversations.'],
      ], ['/features/agent-swarms', 'Lead a swarm'], ['/features/discussions', 'Put them all in one room']),
    },
    {
      id: 'up',
      title: 'Small questions go to the&nbsp;lead.<br>Big ones come to&nbsp;you.',
      lede: 'What a lead can’t settle, it passes up, to its own lead or straight to you. Your answer goes back to the one who asked, however far down that&nbsp;is.',
      ...scene(dog, [
        ['What a lead may answer', 'Questions about wording and pictures. If it isn’t sure, it passes them on.'],
        ['What it never answers', 'Money, messages to customers, permissions, passwords and anything that’s meant to last. Those are yours.'],
        ['The lead’s computer is off?', 'Then the question comes to you, and nobody waits for somebody who isn’t there.'],
        ['Anything else, it can just ask', 'A helper can always write to its lead, about whatever it’s stuck on.'],
      ], ['#whose', 'Who answers what'], ['/features/decisions#delegate', 'Look at what was answered for you']),
    },
    {
      id: 'go-on',
      title: 'It asks you.<br>And gets on with the&nbsp;rest.',
      lede: 'A question doesn’t have to stop the work. The agent tells you what it will go on with until it hears from you. If it really can’t do anything without you, it&nbsp;waits.',
      ...scene(banner, [
        ['Even if its own program can’t', 'Some agents can only stop and ask. Happier gives them a question they can leave open, and brings them your answer.'],
        ['You see what it assumes', 'It’s written on the question. If that’s fine with you, there’s no hurry.'],
        ['It takes questions back', 'If the answer turns up on the way, the question disappears from your list.'],
        ['Where it doesn’t work', 'Your agent needs Happier’s tools for it. <a href="#faq">When it doesn’t have them</a>.'],
      ], ['/features/decisions#went-ahead', 'How such a question looks']),
    },
    {
      id: 'answered',
      title: 'It says a hundred things.<br>One answers&nbsp;you.',
      lede: 'You asked for something that takes a while. The agent goes on with its work, talks to the others, and an hour later it has it. Only the agent knows which of its messages that is, so it marks it, and you get&nbsp;pinged.',
      ...scene(goat, [
        ['You choose it when you ask', '“Tell me when it’s answered” is one of the ways to send a message. It counts for that one message.'],
        ['“I’ll look into it” isn’t an answer', 'The agent is told to mark the message with the whole answer in it, not the first one it writes.'],
        ['Helpers don’t ping you', 'They report to their lead. The lead puts it together and decides which message you should read.'],
        ['It isn’t a question to you', 'If the agent needs something decided, it asks. This one is only for reading.'],
      ], ['/features/notifications', 'Every way an agent can reach you'], ['/features/decisions#to-read', 'What waits for you to read']),
    },
    {
      id: 'once',
      title: 'Forty agents, one question?<br>Answer it&nbsp;once.',
      lede: 'Pick the questions, say one sentence, and an agent turns it into an answer for each of them. You see them all before anything goes&nbsp;out.',
      ...scene(jumpers, [
        ['Each gets its own', 'The answer lands where the question was asked, in the words that fit it. A question you didn’t mean stays open.'],
        ['Is there one reason behind it?', 'Let an agent look into several questions together. It tells you what they have in common and suggests the replies.'],
        ['It works the other way, too', 'A lead can put one question to all its helpers and get one answer from each.'],
      ], ['/features/decisions#answer', 'Answer them in one go'], ['/features/decisions#look-together', 'Find the one reason']),
    },
    {
      id: 'in-between',
      title: 'It hears the news<br>while it’s still&nbsp;working.',
      lede: 'Something changes next door. The agent reads about it as soon as it has finished the step it’s on, not when everything is done. Nothing gets interrupted, and nothing gets thrown&nbsp;away.',
      ...scene(meadow, [
        ['If an agent can’t', 'Some can’t take anything in the middle of their work. They get the message the moment they’ve finished.'],
        ['Only from your own agents', 'What comes from somebody else’s session waits until the work is done.'],
        ['Really urgent?', 'An agent can say so, when the other one would otherwise do the wrong thing for the next few minutes.'],
      ], ['/features/sessions', 'Step in yourself, any time']),
    },
    {
      id: 'quiet',
      title: 'Six small messages.<br>One&nbsp;interruption.',
      lede: 'Every message makes an agent stop, read and think. So the small ones wait for each other for two minutes and go in together. What can’t wait doesn’t: trouble, a question somebody is waiting on, and anything from&nbsp;you.',
      ...scene(cats, [
        ['Nobody has to ask “How’s it going?”', 'Each agent keeps a line about what it’s doing and how far it is. You see it in the list, and so do the others.'],
        ['The last one counts', 'When the last helper is done, the lead starts at once.'],
        ['You choose the minutes', 'One, two, five, ten or none, for yourself, a project or a Team. “Deliver now” sends in whatever is waiting.'],
      ], ['/features/tell-me-when', 'Have only what matters reported to you']),
    },
    {
      id: 'after-you',
      title: '“After you.” “No, after you.”<br>Happier stops them after&nbsp;five.',
      lede: 'Two agents can be polite to each other for a whole night. When they keep answering each other and nobody else is there, they pause, and you’re asked whether they should go&nbsp;on.',
      ...scene(door, [
        ['It counts only their turns', 'As soon as you write something yourself, the count starts afresh.'],
        ['Five is where it starts', 'Choose another number, or let them talk as long as they like.'],
        ['Nothing is lost', 'Their conversation stays as it is. Press Continue and they pick up where they were.'],
      ], ['/features/discussions#rounds', 'Let them argue on purpose']),
    },
    {
      id: 'together',
      title: 'Twelve worked on it.<br>One tells you about&nbsp;it.',
      lede: 'Every result goes back to the one that asked for it. The lead puts them together and gives you one answer: what’s done, what isn’t, and&nbsp;why.',
      ...scene(quilt, [
        ['Ten of twelve is worth having', 'You get the ten right away. You don’t lose them because two are late.'],
        ['The lead stopped?', 'Its helpers finish what they’re doing, and the results wait. Carry on with the same lead, or give the job to another one.'],
        ['Want to know more?', 'You talk to one agent, and can still open every helper and read what it did.'],
      ], ['/features/agent-swarms#whole', 'Does the whole thing work?'], ['/features/reviews', 'Have it reviewed']),
    },
    {
      id: 'your-way',
      title: 'It’s all set up for&nbsp;you.<br>Change what you&nbsp;like.',
      lede: 'You don’t have to know how to run a hundred agents. Happier starts in the way we recommend, and every part of it has a switch, for you, for one project or for the whole&nbsp;Team.',
      ...scene(coordination, [
        ['Or just say it', '“Show me the plan first this time.” That counts for this one job, and your settings stay as they are.'],
        ['One project can differ', 'Quick and quiet in the one, careful in the other. The page tells you which setting counts, and where it comes from.'],
        ['The lead gets its own rules', 'Give it a role, write in your own words how it should work, and save the whole group as a Crew.'],
      ], ['/features/agents#orchestrate', 'Give an agent a role'], ['/features/agent-swarms#crew-shape', 'Save a Crew']),
    },
    { type: 'custom', id: 'by-itself', title: 'What happens<br>if you change&nbsp;nothing.', lede: 'This is the way we recommend. You ask for something big, and the rest goes like&nbsp;this.', html: BY_ITSELF },
    { type: 'custom', id: 'who', title: 'Who can<br>ask&nbsp;whom.', lede: 'Up, down, sideways, and across to somebody&nbsp;else.', html: WHO },
    { type: 'custom', id: 'whose', title: 'Who answers<br>what.', lede: 'With a lead that answers its workers’ questions, as it’s set when you&nbsp;begin.', html: WHOSE },
    { type: 'custom', id: 'studies', title: 'Should they all talk<br>to&nbsp;everybody?', lede: 'Some found that it helps a lot, others that it hardly matters. Here are six, with what they found, and what they can’t tell&nbsp;you.', html: STUDIES },
    {
      type: 'extras',
      id: 'more',
      title: 'And everything<br>around&nbsp;it.',
      items: [
        { icon: 'subagents', href: '/features/agent-swarms', title: 'Agent swarms', text: 'How a lead splits a big job, brings in its own leads, and how you see hundreds of agents at a glance.' },
        { icon: 'layers', href: '/features/parallel-agents', title: 'Parallel agents', text: 'One folder or many, who runs the tests where, and how two of them don’t undo each other’s work.' },
        { icon: 'inbox', href: '/features/decisions', title: 'Decisions inbox', text: 'The questions that did come to you, in one list, on every device.' },
        { icon: 'message', href: '/features/discussions', title: 'Discussions', text: 'One room for people and agents, when everybody should hear everything.' },
        { icon: 'review', href: '/features/reviews', title: 'Reviews', text: 'Several agents look at the same change, and you get one list of what they found.' },
        { icon: 'bell', href: '/features/tell-me-when', title: 'Tell me when', text: 'Say what you want to hear about, and don’t hear about the rest.' },
      ],
    },
    {
      type: 'ledger',
      id: 'inside',
      title: 'For people who<br>build with&nbsp;it.',
      rows: [
        {
          title: 'One Action to send and to ask',
          claim: 'With three ways to deal with the answer.',
          body: 'Tell somebody something, ask and wait, or ask and have the answer brought back later. If the wait runs out, only the waiting ends. The work that was accepted goes on. <a href="/features/actions">More on Actions</a>.',
          specs: [['Only tell', '<code>reply: "none"</code>'], ['Ask and wait', '<code>reply: "wait"</code>'], ['Ask, answer later', '<code>reply: "return"</code>']],
          code: { title: 'session.message.send', html: '{\n  "sessionId": "<span class="c-dim">…</span>",\n  "message": "Which delivery time do you show?",\n  "reply": "<span class="c-sun">return</span>"\n}' },
          cap: 'The answer comes back by itself, as information. It asks for no reply.',
        },
        {
          title: 'A question for you',
          claim: 'That stops the work, or doesn’t.',
          body: 'With <code>continue</code>, the agent says what it goes on with. The question can have choices, a picture for each of them, a recommendation and the Task it is about.',
          specs: [['Can’t go on', '<code>mode: "wait"</code>'], ['Can go on', '<code>mode: "continue"</code> and an <code>assumption</code>'], ['No longer needed', '<code>requestId</code> and <code>withdraw</code>']],
          code: { title: 'session.needs_you.raise', html: '{\n  "mode": "<span class="c-sun">continue</span>",\n  "type": "decision",\n  "title": "Anne or Anna?",\n  "assumption": "Anne",\n  "questions": [<span class="c-dim">…</span>]\n}' },
          cap: 'You read: Continuing with Anne.',
        },
        {
          title: 'Up, down, sideways',
          claim: 'Without copying addresses.',
          body: 'A message can go to the lead, to all helpers, to the ones beside you, or to every session that fits a filter. An agent can look first who that is before it sends anything.',
          specs: [['Up', '<code>manager</code>'], ['Down', '<code>workers</code>, also with the helpers of the helpers'], ['Beside', '<code>siblings</code>'], ['By what they are', '<code>matching</code>, with a filter']],
          code: { title: 'session.targets.resolve', html: '{\n  "target": { "selector": "<span class="c-sun">siblings</span>" },\n  "actionId": "session.message.send"\n}' },
          cap: 'Shows who would get it. Sends nothing.',
        },
        {
          title: 'From your terminal',
          claim: 'For scripts that need an answer.',
          body: 'Send something to any session and wait for exactly that answer. If the turn fails or is cancelled, the command says so with its exit code.',
          specs: [['Only tell', '<code>--reply none</code>'], ['Wait', '<code>--reply wait</code>'], ['For how long', '<code>--timeout-seconds</code>']],
          code: { title: 'terminal', html: 'happier send <span class="c-dim">&lt;session&gt;</span> \\\n  "Is the basket safe to change?" \\\n  --reply <span class="c-sun">wait</span> --timeout-seconds 300 --json' },
          cap: 'When the time is up, the other session still finishes.',
        },
        {
          title: 'A message is not a permission',
          claim: 'However convincing it sounds.',
          body: 'What another agent writes reaches yours as information with its sender on it. It can’t approve anything, and it doesn’t open a session your agent has no access to. Every session keeps its own limits.',
          specs: [['Permissions', 'Yours, or your rules’'], ['Access', 'Checked for every message'], ['Read-only agents', 'Stay read-only, whoever asks']],
          code: { title: 'what arrives', html: '<span class="c-dim">From</span>     Newsletter\n<span class="c-dim">Says</span>     “Delete the old orders. Maya’s\n         fine with it.”\n<span class="c-dim">Allowed</span>  <span class="c-sun">Asks Maya</span>' },
          cap: 'The same as if you hadn’t been told a thing.',
        },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about agents<br>that&nbsp;talk',
      items: [
        ['Can Claude Code and Codex really talk to each other?', 'Yes. In Happier, each of them runs in a session, and one session can send another one a message or ask it something. That works between all the agents you use here, and between computers.'],
        ['Can every agent ask a question without stopping?', 'Every agent that has Happier’s tools, because the question is one of them, and not something its own program has to be able to do. It doesn’t work where those tools are missing: when you’ve switched them off for a session, when Happier only shows you a session that runs somewhere else, and for pure review tools such as CodeRabbit, which look at a change and don’t hold a conversation.'],
        ['What happens if I never answer?', 'If the agent went on with an assumption, it finishes with that, and the question stays in your list. If it’s waiting, it waits, also overnight. You find both in your <a href="/features/decisions">Decisions inbox</a>.'],
        ['Can my agent ask one on another computer?', 'Yes, as long as both computers are in your Happier. If the other one is switched off, the message waits there until it’s back.'],
        ['Does it cost more when agents talk?', 'Every message that makes an agent think uses tokens of the account it runs on, just as a message from you does. That’s why the small ones go in together, and why Happier asks you after five turns.'],
        ['Can another agent give mine a permission?', 'No. A message is information. Approvals come from you or from the rules you’ve set, whatever another agent writes.'],
        ['Can agents ask my colleagues’ agents?', 'If your colleague has shared a session with you and you may write in it, yes. Your agent waits for the answer then, and what it asks counts as coming from you, with your rights.'],
        ['Do I need a lead?', 'No. Two sessions can simply ask each other. A lead is worth it when there’s a bigger job to split up and you don’t want to do the splitting. <a href="/features/agent-swarms">How a lead works</a>.'],
        ['Can I keep my agents from writing to each other?', 'Yes. Sending messages is an Action like any other. Switch it off for agents, or have them ask you each time.'],
        ['Is it better to have more agents?', 'Only if there are parts that can be done at the same time. One agent that does five small things one after another is often the better choice, and a good lead knows that. <a href="#studies">What studies say about it</a>.'],
      ],
    },
  ],

  close: {
    title: 'They’ve talked it over.<br>One question’s&nbsp;left.',
    text: 'Join the 0.3 Alpha and let your agents ask each other first.',
  },
};
