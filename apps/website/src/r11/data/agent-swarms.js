// Agent swarms (/features/agent-swarms): one lead, crews under it, crews under those. Eighteen live scenes (../scenes/agent-swarms) tell it,
// each one familiar thing: a flock, ants, the app's own /swarm, penguins, stacking dolls, a football team, hot tubs, two islands, a building
// site, umbrellas, a fair, a roller disco, woodpeckers, the job as a line with branches, a washing line, the app's own Flow, a lemonade bar with your tab, a rope team.
// Truth: .project/plans/2026-12-27-agents-at-work (01, 02 U3 and U6, 07 U7, CONTRACT 1, 3, 11; asking first, room, eight at once, silence,
// the timeline, handing over; Flow: SessionWorkFlow.tsx; the limit of a job: WorkSpendingLimit.tsx; a new lead: HandOverPage.tsx), .project/plans/2026-12-20-goal-directed-work (COORDINATION.md, PLAN.md) and 2026-12-11-presets-and-crews; apps/docs
// sessions/orchestrator, sessions/work, agents/crews, extending/subagents; the default depth is the account setting workDepthLimit. The pictures
// are frames of the approved labs agents-at-work-1227 (stories 7 and 12: work-*), goal-directed-work-1220 (team) and presets-crews-final. The goal, the first
// try and competing attempts belong to Software factory, answering a set of questions to Decisions: this page links to them.
import { facts } from '../scenes/markup.js';
import * as ants from '../scenes/agent-swarms/ants.js';
import * as dolls from '../scenes/agent-swarms/dolls.js';
import * as fair from '../scenes/agent-swarms/fair.js';
import * as flock from '../scenes/agent-swarms/flock.js';
import * as flow from '../scenes/agent-swarms/flow.js';
import * as horn from '../scenes/agent-swarms/horn.js';
import * as islands from '../scenes/agent-swarms/islands.js';
import * as peckers from '../scenes/agent-swarms/peckers.js';
import * as penguins from '../scenes/agent-swarms/penguins.js';
import * as pitch from '../scenes/agent-swarms/pitch.js';
import * as rain from '../scenes/agent-swarms/rain.js';
import * as rope from '../scenes/agent-swarms/rope.js';
import * as site from '../scenes/agent-swarms/site.js';
import * as skates from '../scenes/agent-swarms/skates.js';
import * as start from '../scenes/agent-swarms/start.js';
import * as tab from '../scenes/agent-swarms/tab.js';
import * as timeline from '../scenes/agent-swarms/timeline.js';
import * as tubs from '../scenes/agent-swarms/tubs.js';
import * as washing from '../scenes/agent-swarms/washing.js';

const FULL = [2880, 1800];
const pic = (id, crop, alt, mcrop, size = FULL) => ({ r11: `agent-swarms/${id}`, size, crop, mcrop, alt });
const more = (href, label) => `<p class="ed-more"><a href="${href}">${label} <span aria-hidden="true">→</span></a></p>`;
/** A scene, what else is true about it, and the id older links use. */
const scene = (id, s, list, link = '') => ({ html: `<article id="${id}">${s.html}</article>${facts(list)}${link}`, mount: s.mount, bleed: true });

export default {
  docs: 'https://docs.happier.dev/sessions/orchestrator',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Lead hundreds of agents.<br>Talk to one.',
    lede: 'An agent swarm is one lead with crews working under it, from as many makers as you like. Work goes down, answers and results come back up, and you can step in anywhere.',
    scene: flock.html,
    mount: flock.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'ask',
      title: 'Ask one agent.<br>It brings its own help.',
      lede: 'Ask for a sale page, an email and twelve pictures, in the chat you already have open. Your agent gets help where it makes sense, and you get one answer.',
      ...scene('one-answer', ants, [
        ['It starts right away', 'For a big job it says in two or three lines who does what, and begins. No crew to set up first, and no list to write.'],
        ['You hear what didn’t work', '“10 of 12 pictures. Two didn’t work.” You get the ten, and only the two are tried again.'],
        ['Not more than it takes', 'The work comes first, the number follows. One agent takes twenty small things, and a change of its own gets an agent of its own.'],
        ['You keep talking to one', 'The same agent, the same chat. If a helper has a question, you answer it where it was asked. <a href="/use-cases/one-person-company">One person, hundreds of helpers, one day</a>.'],
      ]),
    },

    {
      type: 'custom',
      id: 'start',
      title: 'Type /swarm.<br>Get a plan, not a stampede.',
      lede: 'Rather see the plan first? Say what you want in a session, or open a Task and choose Start. The lead comes back with a goal, a check, who goes first, where it runs and which accounts pay.',
      ...scene('swarm-command', start, [
        ['Change anything first', 'The people, the checks, or <a href="/features/goals">when it counts as done</a>. Or <a href="/features/tasks#start">save the tasks</a> for tomorrow.'],
        ['A small job stays small', 'One session can do it alone and bring in a crew when the work splits.'],
        ['Already in the middle of it?', '<a href="/use-cases/orchestration">Make a running session the lead</a> and put your other sessions under it.'],
        ['Or start from an issue', 'Choose Orchestrate this on it. Add reviewers, and each drafts a plan from the issue at the same time.'],
      ], more('/use-cases/plan-to-accepted-work', 'Follow one job from plan to accepted work')),
    },

    {
      type: 'custom',
      id: 'prove-and-widen',
      title: 'One goes first.<br>Then everybody.',
      lede: 'Try the plan on one real example before the whole swarm repeats it.',
      ...scene('try-one', penguins, [
        ['You say what it has to show', 'One worker goes first. If it holds, the lead starts the rest of what you agreed. If it doesn’t, it stops and tells you. <a href="/features/software-factory#goal">How a goal works</a>, and <a href="/use-cases/change-it-everywhere">one change in 240 places</a>.'],
        ['Let attempts compete', 'Give three ideas a worker each, measure them the same way and keep the best one that passes. <a href="/features/software-factory#attempts">See attempts</a>.'],
        ['A different agent checks', 'The reviewer never wrote the code. It reads the exact change and leaves its findings beside the result. <a href="/features/reviews">More on reviews</a>.'],
      ]),
    },

    {
      type: 'custom',
      id: 'crew-shape',
      title: 'Crews inside crews.',
      lede: 'Say who leads, who works for whom and what each one is for. Then start the whole tree with one press, for this release and the next.',
      ...scene('stacking', dolls, [
        ['Save what worked', 'When a team you put together on the spot does well, save all of it, or just one branch, as a crew. Jobs, instructions and setup come along.'],
        ['Add while it runs', 'Start a member that hasn’t been needed yet, or put a new session or subagent under anyone. Nobody else has to stop.'],
        ['Pass it on', 'Share a crew with people or your Team, publish it to <a href="/features/store">the Store</a>, or make it the crew behind a Bot. Everybody runs it with their own agents and accounts.'],
        ['Next time it’s one name', 'Pick the crew in the composer when you start a session, or <a href="/features/discussions#bring-a-crew">bring it into a Discussion</a>. Four come with Happier, among them Bug squad and Research. Sessions that already run keep the setup they started with.'],
      ]),
    },
    {
      type: 'spotlights',
      id: 'crew-tree',
      label: 'A saved crew in Settings',
      items: [
        {
          id: 'nest',
          flip: false,
          title: 'Give a lead its own leads.',
          text: 'The release lead runs a web lead and an API lead. The web lead has its own builder, writer and reviewer. The API lead brings a crew you saved earlier.',
          points: [
            '<strong>Every row has a job</strong> and its own agent and model.',
            '<strong>Change the saved API crew once</strong>, and every crew that uses it follows.',
            '<strong>Sessions or subagents</strong>: a session you can open and steer yourself, a subagent takes one task, reports back and finishes.',
            '<strong>Not sure where to begin?</strong> Describe the crew to Happier, or copy one from the Store.',
          ],
          pic: pic('crew-tree', [1318, 104, 1538, 1164], 'The Release train crew: Release lead, then Web lead with UI builder, Writer and Reviewer, then API lead leading the saved API crew, and a Writer.', [1318, 330, 1060, 938], [2880, 2240]),
        },
      ],
    },

    {
      type: 'custom',
      id: 'choose-your-workers',
      title: 'Every job gets its best player.',
      lede: 'Mix Claude Code, Codex, Antigravity, OpenCode and others in one swarm: the right agent, model and computer for each job.',
      ...scene('mix', pitch, [
        ['Any mix, in one tree', 'A Claude Code lead can hand the build to Codex and the browser checks to a third agent on another computer. <a href="/features/agents">See the agents you can put to work</a>.'],
        ['Same folder or separate', 'Let related work share a folder, or give each change <a href="/features/projects#worktrees">its own Git worktree</a>.'],
        ['Your own accounts', 'Workers use the subscriptions and keys you connected, and you see which one pays.'],
        ['Nothing hidden', 'Open any worker to see who it reports to, where it runs, its branch and its checks.'],
      ]),
    },

    {
      type: 'custom',
      id: 'room',
      title: 'As many agents<br>as your computers carry.',
      lede: 'Start with “as many as fit” over several computers. A full one takes no more, and the next agent goes to another or waits for room.',
      ...scene('as-many-as-fit', tubs, [
        ['Full is measured, not guessed', 'A computer is full when its processor is above 90% or less than 10% of its memory is free, for two minutes. You can change both numbers.'],
        ['Nobody has to get out', 'Work that is already there goes on. And a session you start yourself is never turned away. Too warm? <a href="/features/parallel-agents#heavy">Send only the tests elsewhere</a>.'],
        ['Change it while it runs', 'Another number at once, or other computers. It counts for whoever starts next, and a lower number stops nobody.'],
        ['All of them full?', 'A pool can start a cloud computer when you let it. <a href="/features/machines#pools">See Machine Pools</a>.'],
      ]),
    },

    {
      type: 'custom',
      id: 'spending',
      title: 'Set a limit for the job.<br>Then say “It’s on me!”',
      lede: 'Hundreds of agents can order a lot while you’re away. Say what one job may use, in tokens or in money, and what happens when it gets there.',
      ...scene('its-on-me', tab, [
        ['A note, a question or a pause', 'You choose for each job: you hear about it, you’re asked, or nothing new begins until you allow it.'],
        ['What’s poured is poured', 'Work that is under way is finished, so a job can end a little above the limit.'],
        ['Another round', 'Allow it, and the lead hears that new work can start. When more has been used, it’s held again.'],
        ['Who had what', '<b>What it used</b> lists every agent with its share, and says what your plans cover. A limit belongs to a job that is saved as tasks. <a href="/features/usage-limits#job-limit">How it’s counted</a>.'],
      ]),
    },

    {
      type: 'custom',
      id: 'bring-a-teammate',
      title: 'A teammate brings her crew.',
      lede: 'Leave a task open for your team. Sarah takes it with her own session or crew, on her computer and her account.',
      ...scene('two-islands', islands, [
        ['It stays hers', 'Only she answers its questions and approvals, and only she can stop it. You can ask her to.'],
        ['Her own computer and plan', 'Her crew works in her own copy of the project, and her account pays for it.'],
        ['Or just the result', 'If she keeps it private, you get the report and pull request she chose to post, nothing else.'],
      ]),
    },
    {
      type: 'spotlights',
      id: 'joining',
      label: 'Before a teammate joins',
      items: [
        {
          id: 'teammate',
          flip: true,
          title: 'She knows who can see it.',
          text: 'Before she joins, Sarah sees exactly who can follow and message her session, what they can do and what stays with her. Nothing is shared until she says so, and she can leave at any time.',
          points: [
            '<strong>They can</strong> read its conversation and changes, send it messages and ask her to stop it.',
            '<strong>Stays with her</strong>: stopping it, its questions and approvals, and her other sessions, keys and files.',
          ],
          link: { href: '/features/teams', label: 'More on working as a team →' },
          pic: pic('team-preview', [880, 112, 1120, 1254], 'Who will see your session? Alex and the lead can follow and message it. Stopping it, answering its questions, and her keys and files stay with Sarah, and her own plan pays.'),
        },
      ],
    },

    {
      type: 'custom',
      id: 'up-and-down',
      title: 'A brief goes down.<br>Finished work comes up.',
      lede: 'Nobody in the swarm has to guess, and you don’t get a ping from every worker.',
      ...scene('building-site', site, [
        ['Workers know the house rules', 'They start with the lead’s roles and notes, so nobody explains the project twice.'],
        ['Results you can open', 'A report shows how the checks went and links to its pull request, screenshot or preview.'],
        ['One report, not ten', 'Workers report to their lead. You hear about it when the job is done or needs you.'],
        ['Your words come first', 'Updates from workers wait for the right moment. A message from you never waits behind them.'],
      ]),
    },

    {
      type: 'custom',
      id: 'whole',
      title: 'Every part is fine.<br>Does the whole thing work?',
      lede: 'Six agents finish a part each, and each part is checked. Then one real order goes through all six, from the first press to the parcel.',
      ...scene('one-breath', horn, [
        ['What six green ticks don’t see', 'The shop charges in euros, and the warehouse reads cents. Both are right by themselves. One order that goes all the way finds it.'],
        ['Which two, and by how much', 'You see where it broke, which two parts don’t fit, and what each of them expected.'],
        ['One press', 'One of the two is repaired, and the whole goes through once more from the start.'],
        ['Nothing is lost', 'The parts keep what they had shown. The last check is an ordinary one, and you can open it like the others. <a href="/features/reviews">How results are checked</a>'],
      ]),
    },

    {
      type: 'custom',
      id: 'questions',
      title: 'It rains questions.<br>You stay dry.',
      lede: 'Small questions stop at the lead, which answers from its brief. What it can’t settle goes to the lead above it, and only then to you.',
      ...scene('who-answers', rain, [
        ['Lasting decisions are yours', 'They come to you whatever a lead may answer.'],
        ['Approvals keep your rules', 'At every level. “Done” in a report never approves anything.'],
        ['Nobody waits for a lead that’s gone', 'If its computer drops off, the question comes to you.'],
        ['Answer several at once', 'They wait together in one list, on your phone too, and whoever asked carries on. <a href="/features/decisions">See the Decisions inbox</a>.'],
      ]),
    },

    {
      type: 'custom',
      id: 'follow-and-stop',
      title: 'Stop one crew.<br>The rest keep going.',
      lede: 'Stop one agent and everything that runs under it, and nothing beside it slows down. Its conversations and branches stay, ready to continue.',
      ...scene('fairground', fair, [
        ['Hold what’s next', 'Hold a task and nothing new starts on it until you say so. What is running may finish.'],
        ['No surprises', 'Beside Stop you read what ends and what goes on. One press, no second question, and then you see which agents have really stopped.'],
        ['Or everybody', 'Stop all agents stops the lead and everyone under it that you may stop. Continue their sessions later.'],
      ]),
    },
    {
      type: 'spotlights',
      id: 'see-everyone',
      label: 'All of the work, and everybody on it',
      items: [
        {
          id: 'everyone',
          wide: true,
          title: 'See everyone at a glance.',
          text: 'A new look for a whole shop grew into 99 agents. <b>Work</b> counts what they carry, not how many they are: 16 of 70 pieces are done. The same tab stands beside every conversation, as a list, a board, a map or <a href="#holds-up">a flow</a>.',
          points: [
            '<strong>Who is working, who finished and who needs you</strong>, in one list.',
            '<strong>What needs you stands first</strong>: one question that holds up nine screens is one card, and you answer it right there.',
            '<strong>A crew inside the crew</strong> folds away under its own lead.',
          ],
          pic: pic('work-board', [18, 84, 2766, 1706], 'Work as a board: 16 of 70 pieces are done, 24 agents are working. One card needs you: the new button has no small size, and nine screens wait for the answer.', [18, 690, 672, 560], [2880, 1808]),
        },
      ],
    },
    {
      type: 'custom',
      id: 'holds-up',
      title: 'What is everybody<br>waiting for?',
      lede: 'In a big job, most things wait for a few. Happier names the one piece that holds up the most, and says how many start when it’s&nbsp;done.',
      ...scene('flow', flow, [
        ['Press any piece', 'What it waits for and everything that waits for it stays lit. The rest steps back.'],
        ['Nobody has it yet?', 'Press Do next, and the next agent that is free finds it first.'],
        ['Not everything waits', 'Parts that need nobody go on side by side, and you see that, too.'],
        ['Or by computer', 'The board shows how many agents each computer carries. <a href="/features/parallel-agents#two-hundred">Two hundred at once, on one board</a>.'],
      ]),
    },
    {
      type: 'walk',
      id: 'step-in',
      title: 'Follow it. Step in.',
      lede: 'Here is how you keep hold of all of them.',
      beats: [
        {
          station: 'Map',
          icon: 'workflow',
          title: 'The same crew as a map',
          text: 'Each agent sits under the one it reports to. What waits for you stands out, and finished work folds away. Press a group to see who is in it.',
          pic: pic('work-map', [20, 190, 2040, 1600], 'The work as a map: Claude on top, three leads for screens, tests and review below, and under each lead its agents with the pieces they carry.', [40, 196, 1360, 1180], [2160, 1808]),
        },
        {
          station: 'Messages',
          icon: 'chat',
          title: 'Who talked to whom',
          text: 'Turn on recent messages to see reports going up and questions passing between workers. Open one to read it where it was said.',
          pic: pic('work-messages', [1322, 170, 1440, 950], 'Messages on the map: a line between Review and Screens is open, and beside it stands what they wrote. “Can the new table keep its height?” “Yes. I changed it in the table itself, so every screen gets it.”', [1990, 90, 780, 760], [2880, 1808]),
        },
        {
          station: 'Steer',
          icon: 'pointer',
          title: 'Open any worker and talk to it',
          text: 'Read along in its own conversation, send a correction, or take the task over yourself.',
          pic: pic('work-steer', [1884, 612, 880, 990], 'Email opened beside the lead’s chat: the letter so far, and a message to this one agent, “Put the code at the very top, above the picture.”', undefined, [2880, 1616]),
        },
        {
          station: 'Hold or stop',
          icon: 'lock',
          title: 'Stop one, keep the rest',
          text: 'Hold a task, or stop one agent and what runs under it. Beside Stop you read what ends with it and what goes on.',
          pic: pic('work-stop', [1890, 536, 880, 1070], 'One agent’s menu in Work: Pause new work, it completes the piece it’s on, and Stop only Email, now, in the middle of it. The others are not in it.', undefined, [2880, 1808]),
        },
      ],
    },

    {
      type: 'custom',
      id: 'all-at-once',
      title: 'Eight agents.<br>You say it once.',
      lede: 'Select a column, or everyone who failed the same way. Write to them, give them another model or account, or stop them. If two can’t change, you know before you press.',
      ...scene('eight-at-once', skates, [
        ['Try again only what failed', 'Each agent has its own outcome. Trying again takes the one that didn’t work and leaves the rest alone.'],
        ['One cause, one repair', 'If fifteen agents wait for the same missing key, you see one card. Repair it once, and all fifteen go on.'],
        ['The next ones, too', 'Let a choice count for the agents that haven’t started. They begin with it.'],
        ['Nobody selected?', 'Then you’re writing to your lead, as always.'],
      ]),
    },

    {
      type: 'custom',
      id: 'gone-quiet',
      title: 'One goes quiet.<br>Its lead goes to look.',
      lede: 'At three in the morning, too. If a helper hasn’t moved for a while, its lead hears about it and looks into it. Nothing gets stopped.',
      ...scene('silent-helper', peckers, [
        ['Quiet isn’t the same as stuck', 'Whoever waits for your answer, is paused or has finished isn’t silent. A command that is still running is named, with how long it has been going.'],
        ['Once, not every minute', 'One message for each silence. As soon as the helper moves, it starts from zero.'],
        ['You say how long', 'Or never. Choose it for yourself, a Team or a project. It works with every app closed.'],
        ['And if the lead can’t go on?', 'Hand over the whole job, from your phone if you like: to another agent in this chat, another session or a person. Helpers go along, open questions stay, and nothing starts twice. <a href="/features/tasks#hand-over">See how handing over works</a>.'],
      ]),
    },

    {
      type: 'custom',
      id: 'new-lead',
      title: 'Change the lead.<br>Keep the team.',
      lede: 'The chat has grown too long, another agent is better at the rest, or a colleague takes over. The helpers come along, and nobody starts&nbsp;again.',
      ...scene('rope-team', rope, [
        ['To whoever knows best', 'Another agent in the same chat, a chat that knows the work already, or a person.'],
        ['A person is asked first', 'Until they accept, the present lead goes on and nothing changes.'],
        ['The old chat stays', 'It stays where it is, and you can open it any time. The next lead gets a summary of it.'],
        ['Nobody is left out quietly', 'If a helper can’t be moved, it keeps working where it is, and you read its name. <a href="/features/tasks#hand-over">The same for a single task</a>.'],
      ]),
    },

    {
      type: 'custom',
      id: 'what-happened',
      title: 'You were at lunch.<br>100 agents weren’t.',
      lede: 'Every helper leaves the line where it was started and comes back where its result arrived, like branches in Git. Watch it while they work, or read afterwards what happened.',
      ...scene('timeline', timeline, [
        ['Every mark, every change', 'A line begins with its agent’s mark. If the agent or the model changes on the way, the new mark stands at that moment.'],
        ['Who talked to whom', 'Messages are thin threads between two lines. Press one to open the chat right there.'],
        ['Big crews fold up', 'A large crew is one line with a number until you open it, and a finished line makes room for the next.'],
        ['It draws itself', 'No agent has to write it. Where a limit or a lost computer stopped the work, and when it went on, is on it as well.'],
      ]),
    },

    {
      type: 'custom',
      id: 'peers',
      title: 'No lead needed.<br>Just ask.',
      lede: 'Two sessions, one project? Let them ask each other. The answer comes back into your own conversation, even if you’ve moved on by then.',
      ...scene('ask-a-peer', washing, [
        ['Not everything needs a crew', 'Ask the session that just changed the refunds code about an odd case.'],
        ['Agents can do it too', 'One asks, keeps working and picks up the reply when it lands.'],
        ['Asking changes nothing else', 'The other session keeps its own work and its own boss.'],
      ], more('/features/sessions', 'More on sessions')),
    },

    {
      type: 'extras',
      id: 'more',
      title: 'And everything around it.',
      items: [
        { icon: 'team', title: 'Roles', text: 'Orchestrator, Builder, Reviewer or one of your own: instructions, an agent and a model you can use again.' },
        { icon: 'lock', title: 'A lead that keeps its hands off', text: 'With Hands-off, the lead reads and coordinates, and leaves changing files to its workers.' },
        { icon: 'folder', title: 'Notes for everybody', text: 'Write down what the whole swarm should know. Workers get the lead’s notes when they start.' },
        { icon: 'subagents', title: 'Put a session under a lead', text: 'Drag a running session into the tree, or take it out again. Its files, access and history stay as they are.' },
        { icon: 'bell', title: 'Important or Quiet', text: 'Choose for each worker whether its report wakes the lead or waits for the lead’s next turn.' },
        { icon: 'review', title: 'Several pieces, one press', text: 'Choose six pieces and accept them, put them first, leave them out or give them to a new agent.' },
        { icon: 'clock', href: '#what-happened', title: 'The whole job on one page', text: 'When every piece is done, one page shows what happened, with the result to look at and the button to put it online.' },
        { icon: 'target', href: '/features/software-factory', title: 'A goal, counted', text: 'See how much of the goal is met, what is blocked and who is on it.' },
        { icon: 'workflow', href: '/features/workflows', title: 'Workflows in the swarm', text: 'Give a repeated job to a workflow. It reports to the lead like any other worker.' },
        { icon: 'bot', href: '/features/bots', title: 'A Bot with a crew', text: 'Keep a lead on with a name and a face, and its crew behind it.' },
        { icon: 'review', href: '/features/reviews', title: 'A second opinion', text: 'Ask a read-only agent from another maker before the lead decides.' },
        { icon: 'voice', href: '/features/voice', title: 'By voice', text: 'Change a session’s role or its notes, and start a swarm from an issue, by saying so.' },
        { icon: 'phone', href: '/features/mobile', title: 'From your phone', text: 'The same tree, the same questions and the same Stop, wherever you are.' },
        { icon: 'terminal', href: '/features/cli-sdk', title: 'From a script', text: 'Start workers, move them in the tree and read the reports with the same Actions the app uses.' },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about agent swarms',
      items: [
        ['What’s the difference between a swarm, a crew and a subagent?', 'A swarm is agents working together on one job, right now. A crew is the team behind it, saved so you can start it again: who leads, who works for whom, and how each one is set up. A subagent takes one task from a session, reports back and finishes.'],
        ['Do I have to plan a swarm first?', 'No. Ask for the whole job in any session. Your agent does small things itself, brings in help for the rest and gives you one answer. If you’d rather see the plan first, say so or type /swarm.'],
        ['How many agents can run at once?', 'As many as your computers and accounts can carry, or the number you set for the whole job. A full computer takes no more: the next agent goes to another one or waits. You can change the number and the computers while the job runs.'],
        ['How deep can the tree go?', 'By default, there is no limit on how far agents can hand work down. Set or clear a limit in Settings, under Subagents. With a limit set, an agent that would go deeper is refused, and you see it in the tree.'],
        ['Can workers use different agents, models and accounts?', 'Yes. Each one can have its own agent, model, account and computer, so a Claude Code lead can hand the build to Codex on another machine. <a href="/features/agents">See which agents work with Happier</a>.'],
        ['Who answers when a worker has a question?', 'Its lead, for the routine questions you let it answer. Anything it can’t settle goes up to the next lead and then to you. Lasting decisions always come to you, and tool approvals follow <a href="/features/actions">your approval settings</a>.'],
        ['Can I stop one branch and keep the rest running?', 'Yes. Beside Stop you read what ends and what goes on. One press, no second question, and then you see which agents have really stopped. You can also hold new work and let the current work finish. A teammate’s session is theirs to stop, so there you ask.'],
        ['Can a session I already have become the lead?', 'Yes. Make it the coordinator and put other sessions under it. Nothing restarts, and every worker keeps its computer and its conversation. <a href="/use-cases/orchestration">See the steps</a>.'],
        ['Can I give a running job to somebody else?', 'Yes. Choose another agent in the same chat, another session or a person. Helpers go along unless you leave one out, a question stays where it was asked, and what comes back goes to the new lead. A person is asked first, and until they accept, the present lead goes on.'],
        ['What if a helper hangs?', 'Its lead is told once and looks into it. The helper isn’t stopped. You choose after how long, or never.'],
        ['What happens when a member of a crew can’t start?', 'The crew says who and why, for example because a role was turned off or a preset is no longer shared with you. The others start as planned. Only a problem with the lead stops the whole crew.'],
        ['What if a computer goes offline in the middle?', 'The worker shows as stalled, and its reports wait until the connection is back. If the lead is the one that’s gone, its workers’ questions come to you.'],
        ['How is this different from my agent’s own subagents?', 'Your agent’s own subagents live inside its conversation, use its account and keep working as they always did; Happier shows them in the same tree. A Happier crew can also mix agents, accounts, computers and people, and you can open and steer each session yourself.'],
        ['How do I keep an eye on what a swarm uses?', 'The lead’s view shows what its workers have used. Set an amount at which Happier tells you, asks before the next start, or holds new work. Work that is already running can go past it. <a href="/features/usage-limits">More on usage and limits</a>.'],
        ['What happens when a job reaches its limit?', 'What you chose: you get a note and the work goes on, you get a question, or new work is paused. Agents that are working finish their piece. When you allow more, the lead is told, and the job is held again once more has been used. If the use can’t be counted exactly enough, Happier says so instead of pausing the work on a guess.'],
        ['How do I find out what slows a big job down?', 'Open Flow. It names the piece that holds up the most, how many can start when it is done, and how long nobody has heard from whoever is on it. Press a piece to see what it waits for and what waits for it.'],
      ],
    },
  ],

  close: {
    title: 'Give the next big job a lead',
    text: 'Join the 0.3 Alpha and run your first swarm on your own computers and accounts.',
  },
};
