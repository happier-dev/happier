// Plans and tasks: a big job on one page. Each chapter is one familiar thing: a tower of glasses (the opening), pictures for a wall (#start), the plan
// itself as a hundred squares (#picture), a removal van (#order), a sleeping cat that is passed on (#hand-over), a dog groomer's (#ask-a-person), a picnic and the rain (#change), a dinner where
// everybody brings something (#issues) and the school play (#again). Agent swarms tells how a lead and its crews work, Software factory how issues are
// taken from a queue, Boards what else stands on a board, Issues the list they come from: this page links to them.
// Truth: .project/plans/2026-12-27-agents-at-work/04-plans-and-saved-tasks.md, 05-outside-tasks.md, CONTRACT.md 1 to 3, 5, 7 and 11, design/big-plan.md.
// What the page may say: only a person starts a plan that waits; a saved task starts by itself only through a lead or an automation somebody switched on;
// giving to a person asks and starts nothing; there is no percentage and no forecast. Scenes: ../scenes/tasks. Styles: /features/tasks.
import { facts } from '../scenes/markup.js';
import { ASKED, JOB_PAGE, PHONE, PLAN_CARD, REVIEW, SHARED, UNSURE } from '../scenes/tasks/app.js';
import * as cat from '../scenes/tasks/cat.js';
import * as groomer from '../scenes/tasks/groomer.js';
import * as nail from '../scenes/tasks/nail.js';
import * as picnic from '../scenes/tasks/picnic.js';
import * as picture from '../scenes/tasks/picture.js';
import * as play from '../scenes/tasks/play.js';
import * as potluck from '../scenes/tasks/potluck.js';
import * as tower from '../scenes/tasks/tower.js';
import * as van from '../scenes/tasks/van.js';

/** A scene, what else is true about it, and one quiet line under the facts. */
const scene = (s, list, after = '') => ({ type: 'custom', html: `${s.html}${facts(list)}${after && `<p class="tk-after">${after}</p>`}`, mount: s.mount, bleed: true });

const CLI_COPY = `happier tasks internal list --ready --json
happier tasks internal create --title "Write the order email"`;
const CLI = `<span class="c-dim"># What can start, for a script or an agent</span>
<span class="c-sun">$</span> happier tasks internal list --ready --json

<span class="c-dim"># One more</span>
<span class="c-sun">$</span> happier tasks internal create \\
  --title "Write the order email"`;

export default {
  docs: 'https://docs.happier.dev',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'One page<br>for a hundred tasks.',
    lede: 'See what’s done, what can start and what has to wait. People and agents work from the same plan, and the one thing everybody is waiting for stands out.',
    scene: tower.html,
    mount: tower.mount,
  },

  sections: [
    {
      id: 'start',
      title: 'Just start.<br>Or show me first.',
      lede: 'Say what you want, and an agent begins. When it matters, ask to see the plan first. It reads, asks and shows you, then waits for your word.',
      ...scene(nail, [
        ['You choose each time', 'Starting right away is the normal way. Say “show me the plan first” for this one job, or make it the rule for yourself, a project or a Team.'],
        ['The card says what waits', 'While the plan waits, an agent in its Plan mode only reads and asks. If it can still use its own tools, the card tells you so.'],
        ['Change a line first', 'Write what should be different, or edit it yourself. You start the version you are looking at, on whichever device.'],
        ['Small stays small', 'A quick fix gets no plan, no tasks and nothing to fill in.'],
      ]),
    },
    {
      type: 'spotlights',
      id: 'plan-card',
      label: 'The plan in a conversation',
      items: [
        {
          id: 'plan-first',
          title: 'Read it, change a line, start.',
          text: 'The plan arrives in the conversation: who does which part, what comes after what, and how you’ll know that it worked.',
          points: [
            '<span><b>See what every part goes through.</b> Build, test, review: read the steps on the card and arrange them before you start. Some run only once, before the first part or after the last.</span>',
            '<span><b>Keep it for tomorrow.</b> Save the tasks without starting anything, and start them from your phone the next morning.</span>',
            '<span><b>Only the plan, please.</b> Ask for a plan and nothing else, and that’s where it ends.</span>',
            '<span><b>Tasks when they help.</b> Always, only when you ask, or when the agent finds them useful: that is a separate choice, and it never changes who may do what.</span>',
          ],
          link: { href: '/features/agent-swarms', label: 'How a lead brings in helpers →' },
          pic: { html: PLAN_CARD, ar: 0.92, w: 540, alt: 'The plan for a spring sale in a conversation, with five steps, Save tasks and Start work.' },
        },
      ],
    },

    {
      id: 'picture',
      title: 'How far are we?<br>Just look.',
      lede: 'Every square is a task. Full is done, half full is under way, and amber waits for you. Point at one to see its name and everything that hangs on it.',
      ...scene(picture, [
        ['The same tasks, your way', 'As a picture, a board, a list or a flow. Open one phase, and the others stay beside it.'],
        ['Nothing made up', 'It counts what is done, and what was canceled apart from it. There is no guessed percentage, and no end date but the one you set.'],
        ['You shape it, too', 'You and the agent add, rename, move and delete phases and tasks at any time.'],
        ['No bigger than the job', 'Phases are for work that takes weeks. Five tasks are simply five tasks.'],
      ]),
    },
    {
      type: 'custom',
      id: 'job-page',
      title: 'Your question comes first.',
      lede: 'A big job is a task with tasks inside, and it has a page of its own. Under the picture stands what only you can answer, with how many tasks wait for it. Beside it is everything that can start.',
      html: `${JOB_PAGE}${facts([
        ['Start a whole phase', 'All its free tasks begin together, or just the ones you picked. Happier asks first only if it doesn’t know the computer, folder or agent. If one couldn’t start, you see why.'],
        ['Who is at work', 'While agents are on it, the page says how many and takes you to them. <a href="/features/agent-swarms#see-everyone">See everyone at a glance</a>.'],
        ['Open any task', 'The result stands on top, with a picture if there is one. Below it are the request, the notes and what happened so far.'],
      ])}`,
    },

    {
      id: 'order',
      title: 'What comes first?<br>Nobody has to ask.',
      lede: 'Every task knows what it is waiting for. At the top of the list stands the one that the others need the most. Press anything in the van to see what goes before it.',
      ...scene(van, [
        ['Draw it or say it', 'Pull a line between two tasks in the flow, set it on the task, or tell the agent. A plan that would go round in circles isn’t accepted.'],
        ['People and agents wait for each other', 'Your yes before a phase is a task like any other. So is “all tests pass”. <a href="/use-cases/meeting-to-done">From a meeting on Monday to Friday</a>'],
        ['A phase ends when its tasks do', 'Then whatever waits for the phase can start. A result that nobody has accepted yet doesn’t count as finished.'],
        ['And who starts it?', 'The agent that leads the job, or an automation you switched on. Otherwise a free task waits under “Can start” until somebody takes it.'],
      ]),
    },

    {
      id: 'hand-over',
      title: 'You always know<br>who has it.',
      lede: 'Give a task to an agent, to a colleague or to a conversation you already have open. Take it back until their agent starts on it. Press somebody to pass it on.',
      ...scene(cat, [
        ['Everything goes along', 'The request, the earlier result, what the review found and the links. You can change the request before you hand it over.'],
        ['Never two at once', 'If somebody was faster, your message isn’t sent, and your draft is still there.'],
        ['It goes on from there', 'The next task starts from the branch the last one brought back. If that branch isn’t on this computer, you see it and choose another start.'],
        ['Late isn’t lost', 'Whoever finishes after you’ve handed it over keeps that result in their own session. You can open it there.'],
      ]),
    },
    {
      type: 'spotlights',
      id: 'on-your-phone',
      label: 'A task on your phone',
      items: [
        {
          id: 'who-does-it',
          flip: true,
          title: 'Give it away on the way home.',
          text: 'The plan opens on your phone, also when the computer that made it is off. Each task says what it is waiting for, and what can start after it.',
          points: [
            '<span><b>A new agent</b>, with the task and what came before it.</span>',
            '<span><b>A conversation you know.</b> Send the task to an agent that is in the subject already.</span>',
            '<span><b>A person.</b> They get a message when it is their turn, and you see that they’ve been asked.</span>',
          ],
          link: { href: '/features/mobile', label: 'More on the phone →' },
          pic: { html: PHONE, ar: 0.5, w: 330, alt: 'A task on a phone, and a sheet that asks who should do it.' },
        },
      ],
    },

    {
      id: 'ask-a-person',
      title: 'Ask a person.<br>See as much as they show.',
      lede: 'Somebody you ask can take the task or say “not now”. They do it their own way, alone or with everybody watching, and the result comes back to the same task.',
      ...scene(groomer, [
        ['One press to ask', 'If they can’t open the task yet, the list says so, and the same press shares it with them. They find your question in their Inbox and on the task.'],
        ['On their own', 'You see that they’re on it, and then the result. How they got there stays with them.'],
        ['Or everybody can follow', 'The people on the task read along in the session while it runs. The page names who really can, and whoever does the work can stop sharing.'],
        ['Back on the same task', 'The result waits as “Ready for review”, and one press on “Mark as done” closes it. Your Inbox says when somebody took your task, or can’t.'],
      ]),
    },
    {
      type: 'spotlights',
      id: 'their-answer',
      label: 'When somebody asks you',
      items: [
        {
          id: 'take-it',
          title: 'Your answer, your agent, your computer.',
          text: 'Somebody asks you to take a task. You decide whether, how, and who may look over your shoulder, all before anything starts.',
          points: [
            '<span><b>Who does it.</b> Your own agent on your own computer, or you, by hand.</span>',
            '<span><b>Who can follow.</b> Nobody, or everybody on the task. You see their names before you start.</span>',
            '<span><b>Not now is fine.</b> Add a line if you like, and the task goes back to whoever asked.</span>',
          ],
          link: { href: '/features/teams', label: 'Working as a team →' },
          pic: { html: ASKED, ar: 0.5, w: 330, alt: 'A task on Priya’s phone: Maya asks her to take it, with On your own, Everybody can follow, Not now and Take it.' },
        },
      ],
    },

    {
      id: 'change',
      title: 'Plans change.<br>Finished stays finished.',
      lede: 'Something comes up in the middle of the job. The new plan shows itself on the same picture first: what is new, what falls away, and what simply goes on.',
      ...scene(picnic, [
        ['You decide when', 'Use the version you looked at, or leave everything as it is.'],
        ['What has begun goes on', 'Only tasks that nobody has started can fall away. If one starts while you’re still looking, nothing changes, and you look again.'],
        ['Your own changes stay', 'So do the finished tasks and everything that happened so far.'],
        ['All of it, or none', 'The new plan is saved in one go. If that fails, the old one is still there.'],
      ]),
    },

    {
      id: 'issues',
      title: 'GitHub, Linear and you.<br>One plan.',
      lede: 'An issue you already have becomes part of a bigger job and keeps its number. It still lives in its tracker. The plan adds what it waits for, and what waits for it.',
      ...scene(potluck, [
        ['From an issue to done', 'Press Fix on the issue, on your phone too. Its task is taken first, so nobody else begins on it. When the result is merged or accepted, you close the issue on the same page, unless the merge has done it for you.'],
        ['One issue, several jobs', 'It names every job it belongs to, and each job keeps its own work on it.'],
        ['Wait for somebody else’s', 'A task can wait for an issue in another tracker and is free once that is closed. If the tracker can’t be read, nothing starts, and you see why.'],
        ['No account needed', 'A colleague who can’t open the tracker sees the title and the results you shared. The issue itself stays closed to them.'],
      ], 'It works with <a href="/features/issues">GitHub, GitLab, Linear and Jira</a>, and with sources from plugins. If closing an issue fails, your finished work stays, and you try only that part again.'),
    },

    {
      id: 'again',
      title: 'It worked.<br>Do it again.',
      lede: 'Keep a finished phase and use it for the next shop, the next client or the next year. Its tasks are new and haven’t begun.',
      ...scene(play, [
        ['What goes along', 'The tasks, what waits for what, how each one is tested, and which agent did which part. What waited for work outside the phase is marked, so you can look at it.'],
        ['What stays behind', 'Prices, customers, keys, notes and the names of people.'],
        ['Yours to begin with', 'You keep it for yourself, read it through, and then decide who else may use it.'],
        ['It stays as you kept it', 'Whatever happens to the old job later, the kept one doesn’t change.'],
      ]),
    },

    {
      type: 'extras',
      id: 'more',
      title: 'And everything around it.',
      items: [
        { icon: 'plan', title: 'Save it halfway', text: 'Save work as tasks while it is running. What an agent is doing stays with that agent, and what came back is saved as come back.' },
        { icon: 'clock', title: 'Hold new work', text: 'Pause a task, a phase or the whole job. Nothing new starts, and whoever is at work finishes.' },
        { icon: 'check', title: 'Make a step a task', text: 'Turn one step of an agent’s list into a task with one press, with the link back to its session.' },
        { icon: 'repeat', href: '/features/workflows', title: 'Let it run through', text: 'A ready-made workflow takes the free tasks of a job or a phase, one after the other.' },
        { icon: 'issue', href: '/features/issues#bulk', title: 'Twelve issues, fewer agents', text: 'Select issues and let an agent organise them. The ones about the same thing go together.' },
        { icon: 'branch', title: 'Follow it in your tracker', text: 'Ask for one issue for the job and one for each part, and each task stays tied to its issue.' },
        { icon: 'bell', href: '/features/software-factory#drivers', title: 'Start when it’s yours', text: 'Let work begin by itself when a GitHub issue is assigned to you, with as many at once as you like.' },
        { icon: 'target', href: '/features/goals', title: 'When the way isn’t known', text: 'Set a goal instead, and let an agent keep trying until it’s true.' },
        { icon: 'folder', title: 'Delete a phase, keep the tasks', text: 'They move up into the job, and what waited for the phase waits for them. Nothing starts too early.' },
        { icon: 'search', title: 'Find one in a hundred', text: 'Search, or look only at yours, at what can start, or at what agents are doing.' },
        { icon: 'team', href: '/features/teams', title: 'Share one task', text: 'Give a colleague one task without showing the rest of the job.' },
        { icon: 'keyboard', title: 'With the keyboard', text: 'Go through the squares with the arrow keys. Each one says its name, its state and what it is waiting for.' },
      ],
    },

    {
      type: 'ledger',
      id: 'details',
      title: 'The fine print, in plain words',
      rows: [
        {
          title: 'When something is finished',
          claim: 'Back isn’t the same as done.',
          body: 'A result that needs your yes says “Ready for review”. What comes after it waits until you accept it or merge the change.',
          specs: [
            ['A task', 'Done when it is accepted, or when its pull request is merged. No second yes after a merge'],
            ['A phase', 'Done when every task in it is done or canceled. An empty phase isn’t done'],
            ['Opened again', 'If you open a task again, its phase is open again. What has begun goes on'],
            ['Outside issues', 'Finished when their tracker says so. If that isn’t known, whatever waits keeps waiting'],
          ],
          pic: { html: REVIEW, ar: 1.35, w: 460, alt: 'A task that is ready for review, with Ask for changes and Accept.' },
          cap: 'The next email waits for your yes to the first.',
        },
        {
          title: 'Saving a big plan',
          claim: 'The whole plan is saved, or nothing is.',
          body: 'Tasks, phases, their order and what waits for what are saved in one step. If the connection drops, you look first and don’t end up with two.',
          specs: [
            ['Size', 'Made for a few hundred tasks. A plan can have up to 30 phases'],
            ['Starts nothing', 'Saving never starts work by itself and never answers a question for you'],
            ['Saved twice?', 'Trying again finds the tasks that are there and keeps your changes'],
            ['Changed in between', 'If the plan is different now, you see the difference before you use it'],
          ],
          pic: { html: UNSURE, ar: 1.35, w: 460, alt: 'Save not confirmed, with Check save, and then all 100 tasks saved.' },
          cap: 'After a lost connection you look, and nothing is there twice.',
        },
        {
          title: 'Who sees what',
          claim: 'Sharing one task shows one task.',
          body: 'A plan, a link or a mention gives nobody access. A task is shared on its own, with the results you choose.',
          specs: [
            ['The rest of the job', 'Stays hidden from somebody who only has one of its tasks'],
            ['Paused jobs', 'If you gave somebody a single task, they can still start it. The page tells you so'],
            ['Issues', 'Their text and comments stay with the tracker. Who can’t open it there can’t read it here'],
            ['On our server', 'With end-to-end encryption, the server can’t read what your tasks say. <a href="/security">How that works</a>'],
          ],
          pic: { html: SHARED, ar: 1.35, w: 460, alt: 'A shared task whose issue in Linear the reader can’t open, with its results.' },
          cap: 'Ben sees what came back, and not the issue.',
        },
        {
          title: 'For scripts and other agents',
          claim: 'The same tasks, from the command line.',
          body: 'The app, your agents, connected assistants and scripts use the same actions, so a task looks the same to all of them.',
          specs: [
            ['Command line', '<a href="/features/cli-sdk">The CLI and SDK</a>, with JSON for scripts'],
            ['Workflows', 'Start when a task is ready, or when a result comes back'],
            ['Plugins', 'A plugin can bring its own issues along. <a href="/features/extensibility">Build one</a>'],
          ],
          code: { title: 'Terminal', copy: CLI_COPY, html: CLI },
          cap: 'What is ready, as JSON.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about plans and tasks',
      items: [
        ['Do I have to plan everything now?', 'No. Ask for what you want, and the agent begins. Plans and tasks are there for work you want to see beforehand, give to somebody or follow over days. For big work the agent tells you in two or three lines how it splits it up, and starts.'],
        ['What is the difference between a plan, a task and a goal?', 'A plan is how an agent wants to do something, before it begins. A task is a piece of work you follow, give to somebody or accept. A goal is what an agent keeps working towards, without a fixed list. You can use each one without the others. <a href="/features/goals">More on goals</a>.'],
        ['Can I ask for a plan and nothing else?', 'Yes. Then it ends with the plan, and nothing is started. You can save it as tasks later or throw it away.'],
        ['Does saving a plan start anything?', 'Not by itself. The tasks lie there until you, the agent that leads the job or somebody you gave one to starts them. There is one exception you make yourself: if you’ve switched on an automation that takes every ready task, it takes these, too. The task shows who took it, and you can take it back.'],
        ['Does “show me first” give an agent more permissions when I press start?', 'No. Starting a plan says that the work may begin. What an agent has to ask you about is a separate setting, and it stays as it was. <a href="/features/actions#approvals">What asks first</a>.'],
        ['What if I press start on an old version of the plan?', 'You get the current one to look at instead. If you press twice, or on two devices, the work still starts once.'],
        ['How many agents work on it at the same time?', 'As many as have something to do that doesn’t wait for anything, and as your computers and accounts can carry. You can set a limit. <a href="/features/agent-swarms">More on leading many agents</a>.'],
        ['When will it be finished?', 'Happier doesn’t guess. You see how many tasks are done, how many can start and what holds up the rest. If you set a date for a task or a phase, it stands there.'],
        ['Can people and agents work in the same plan?', 'Yes. A task belongs to a person or an agent, and they can wait for each other in both directions. When it’s a person’s turn, they get a message. When it’s an agent’s turn, it can start.'],
        ['Do my GitHub or Linear issues move into Happier?', 'No. They stay where they are, with their comments, labels and people. The plan points to them. Writing to your tracker, for example closing an issue, happens when you ask for it or when you’ve set it up that way.'],
        ['What if somebody closes the issue while an agent is working on it?', 'Then the issue is closed, and the work goes on. You see both on the same page, and you decide whether to stop it.'],
        ['Can I hand a task to somebody else while an agent is working on it?', 'Yes. The new one gets the request and what there is so far. The first agent’s session stays open until you stop it, and if it still finishes, its result stays there and doesn’t replace the new work.'],
        ['Can I give a task to a whole Team?', 'A task goes to one person, so it’s always clear who has it. Everybody else on the task sees who that is. To let more people see the task, share it.'],
        ['Can I follow when somebody does the task by hand?', 'You see that they’re on it, and then the result. Following means reading along in an agent’s session, and by hand there is none.'],
        ['What happens if I delete a phase?', 'Its tasks stay in the job, and what waited for the phase now waits for them. If something could start because of it, Happier names it before you confirm.'],
        ['Is this a replacement for Linear, Jira or GitHub Projects?', 'It doesn’t have to be. If your team lives in one of them, keep it, and use the plan for what agents and people do next. If you have nothing like it, tasks in Happier are enough on their own.'],
        ['How does it fit with boards and the software factory?', 'A plan is the list of one job, from its first task to its last. A <a href="/features/boards">board</a> shows live work from everywhere, and a <a href="/features/software-factory">software factory</a> takes new issues as they come in and never ends. All of them use the same tasks.'],
      ],
    },
  ],

  close: {
    title: 'Put the big one on one page',
    text: 'Join the 0.3 Alpha, and bring the list nobody has an overview of.',
    gaTitle: 'Put the big one on one page',
    gaText: 'An open-source app where people and agents work from the same plan.',
  },
};
