// Software Factory: one factory, from an issue to a pull request you merge. Eight live scenes (../scenes/software-factory) tell it, each one
// familiar thing: a long machine with windows (the opening), a bell board (#drivers), a dog with two tennis balls in its mouth (#assigned), a box with room for 24 (#goal), a warehouse at night
// (#queue), three shopping carts (#attempts), a record with a scratch (#loop, on engines/work-loop.js) and the cord under the ceiling (#fleet).
// Crews belong to Agent swarms, reviews to Reviews, recordings to App testing, previews and approvals to Deployments, schedules to Workflows
// and Bots, waiting questions to Decisions: this page links to them.
// Truth: .project/plans/2026-12-27-agents-at-work/05 U2 and U3 (#assigned), .project/plans/2026-11-22-agent-work-loop, 2026-12-20-goal-directed-work and 2026-12-20-application-qa; apps/docs extras/automations
// (Work a labelled queue, Fix an incident, cloud runs, run history, fork approval); generated/workflow-starters.js. The pictures are frames of
// the approved goal design (goal-directed-work-1220) and lab exports under r11/media/software-factory.
import { facts } from '../scenes/markup.js';
import * as bells from '../scenes/software-factory/bells.js';
import * as box from '../scenes/software-factory/box.js';
import * as carts from '../scenes/software-factory/carts.js';
import * as cord from '../scenes/software-factory/cord.js';
import * as fetch from '../scenes/software-factory/fetch.js';
import * as machine from '../scenes/software-factory/machine.js';
import * as night from '../scenes/software-factory/night.js';
import * as record from '../scenes/software-factory/record.js';
import { REVIEW_FINDINGS, FINDING_PHONE } from '../shared/reviewCaptures.js';
import { WORKFLOW_STARTERS } from '../generated/workflow-starters.js';

/** A frame of the goal walkthrough (Checkout rounding, 24 currency carts). */
const GOAL = (id) => ({ r11: `software-factory/${id}`, size: [2880, 1800] });
/** The plan card of the approved lab (agents-at-work-1227, story 3) with this story's words. */
const PLAN = { r11: 'software-factory/plan', size: [1664, 1580] };

/** A Workflow as a file in the repository, started from CI. */
const CI_COPY = `happier workflow run start --run-id "$HAPPIER_RUN_ID" --source-json '{"kind":"repo","workflow":"repo:.happier/workflows/fix.yaml"}' --machine-id "$HAPPIER_MACHINE_ID" --project-directory "$HAPPIER_PROJECT_DIRECTORY" --json
happier automation watch-pr --on ciFailed --once`;
const CI_HTML = `<span class="c-dim"># Start a Workflow that lives in this repository</span>
<span class="c-sun">$</span> happier workflow run start \\
  --run-id "$HAPPIER_RUN_ID" \\
  --source-json '{"kind":"repo",
    "workflow":"repo:.happier/workflows/fix.yaml"}' \\
  --machine-id "$HAPPIER_MACHINE_ID" \\
  --project-directory \\
    "$HAPPIER_PROJECT_DIRECTORY" --json

<span class="c-dim"># Follow up when a check fails</span>
<span class="c-sun">$</span> happier automation watch-pr --on ciFailed --once`;

/** A scene and what else is true about it; `after` is one quiet line under the facts. */
const scene = (s, list, after = '') => ({ html: `${s.html}${facts(list)}${after && `<p class="fy-after">${after}</p>`}`, mount: s.mount, bleed: true });

export default {
  docs: 'https://docs.happier.dev/extras/automations',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'An issue goes in.<br>A pull request comes out.',
    lede: 'Your Software Factory plans, builds, tests and reviews all night, on your own computers. You say what done means, and you decide what gets merged.',
    scene: machine.html,
    mount: machine.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'drivers',
      title: 'Ring once.<br>Somebody gets to work.',
      lede: 'Tags, your own Actions, live signals and schedules drive the factory. Nobody has to hand out the work.',
      ...scene(bells, [
        ['A label is enough', 'Turn a GitHub issue into a linked Task and label it agent-ok, or trigger a Workflow directly from a GitHub issue event.'],
        ['Your way, on a button', 'Write how issues get fixed once, with its agent. Then select a whole backlog.'],
        ['Production can ring', 'A Sentry or PostHog error, or a health check that fails in production.'],
        ['Or the clock', 'Nightly repository Hunts, daily self-repair, a morning digest.'],
      ], `Each rule says what it brings back for review. Open and edit one of ${WORKFLOW_STARTERS.length} <a href="/features/workflows#recipes">ready-made Workflows</a> for the way your team works, or <a href="/features/issues">write your own Action</a>. For a regular job with a memory of its own, <a href="/features/bots">use a Bot</a>.`),
    },

    {
      type: 'custom',
      id: 'assigned',
      title: 'It’s in your name.<br>It’s already running.',
      lede: 'Somebody gives you an issue on GitHub or in Linear, and an agent starts on it. Two at once, or as many as you like.',
      ...scene(fetch, [
        ['One switch', 'It covers every connected tracker that says who an issue belongs to. You choose which agent takes them.'],
        ['One number', 'It counts across all trackers together. What arrives after that waits its turn.'],
        ['The day on one page', '12 came in today, 9 are done, and what needs you stands first. Or look at the whole week.'],
        ['Your tracker keeps up', 'Issues move to the status you chose when a result comes back. For a big job, the lead can create one ticket for each part.'],
      ]),
    },

    {
      type: 'custom',
      id: 'goal',
      title: 'Say what done means.<br>Watch it fill up.',
      lede: 'A goal is what has to be true in the end. Here, all 24 currency carts match the ledger, and nothing that passes today breaks.',
      ...scene(box, [
        ['You choose the proof', 'The agent proposes a check it can run: a test, a measurement or a review by another agent. Until something has been checked, the goal says “Not checked”.'],
        ['One goes first', 'If the first worker’s try holds, the rest starts by itself. If it doesn’t, the lead stops and tells you.'],
        ['A claim is not a result', 'What comes back rests on an exact commit, its files and its checks. If one failed, the same worker gets it back with the failing cases.'],
        ['Accepting is yours', 'Accept a document, merge the code, deploy: each is its own decision.'],
      ], 'One sentence in any chat is enough for a goal, from your phone, too. <a href="/features/goals">More on goals</a>'),
    },
    {
      type: 'walk',
      id: 'goal-in-the-app',
      title: 'From a goal to work you accept',
      lede: 'Cart totals are a cent off when someone changes currency. Here is that fix in the app, from the first sentence to the merge.',
      beats: [
        {
          station: 'Set the goal',
          icon: 'target',
          title: 'Write down the goal',
          text: 'Describe the goal in a session or start from a Task. Ask to see the plan first, and the agent answers with it: how it will prove the result, what must not break, who does the work, where it runs and which accounts pay for it.',
          pic: { ...PLAN, crop: [90, 176, 1484, 1064], mcrop: [118, 260, 1290, 690], alt: 'The plan: move the cart totals, check two carts first, check the other 22 only if both match, and write the note. Below it: how we’ll know it worked, 24 of 24 carts that match.' },
        },
        {
          station: 'Save the plan',
          icon: 'plan',
          title: 'Nothing runs until you start it',
          text: 'Change the brief, the checks or the people, then save the plan as one job with its Tasks. Start it now, or leave it for tomorrow or a teammate.',
          pic: { ...PLAN, crop: [90, 992, 1484, 572], mcrop: [90, 992, 1484, 572], alt: 'The lower part of the plan: how we’ll know it worked, Options with the Checkout crew, where it runs and what it asks first, then Edit, Save tasks and Start work.' },
        },
        {
          station: 'Try it once',
          icon: 'agent',
          title: 'One worker goes first',
          text: 'Ask for one real example first. If it holds, the rest starts by itself. If it doesn’t, the lead stops and tells you before five agents repeat the mistake.',
          pic: { ...GOAL('first-two'), crop: [870, 84, 1690, 1346], mcrop: [880, 370, 1250, 860], alt: 'Two carts match: one EUR and one CHF cart match, 2 of 24 done, and QA is checking the other 22.' },
        },
        {
          station: 'The Crew takes over',
          icon: 'subagents',
          title: 'Everyone works, one page shows it',
          text: 'Builder, QA, reviewer and writer each take their Task. The Overview keeps the goal, the checks, what is blocked and what needs you together. Open any worker to read along.',
          pic: { ...GOAL('at-22'), crop: [870, 84, 1690, 1368], mcrop: [880, 190, 1400, 1000], alt: 'The goal at 22 of 24 with two failed cases, three tasks with their workers, and the lead’s summary.' },
        },
        {
          station: 'Step in',
          icon: 'pointer',
          title: 'Hold, steer or take over, at any level',
          text: 'Send a correction to one worker. Hold a Task, a phase or the whole job, and nothing new starts there until you continue. Stop what is running and see which agents confirmed it. Or take a Task yourself.',
          pic: { ...GOAL('goal-stop'), crop: [650, 84, 2160, 1306], mcrop: [2010, 84, 800, 800], alt: 'Stopping: the lead and Builder have stopped, QA has not confirmed yet with Try again, 4 other sessions kept running, and Resume this work.' },
        },
        {
          station: 'Ask for changes',
          icon: 'review',
          title: 'A finished claim needs its proof',
          text: 'Results arrive with the exact commit, files and checks they rest on. If a check failed, send the Task back with the failing cases attached. The same worker picks it up with everything it already knows.',
          pic: { ...GOAL('goal-request'), crop: [1180, 255, 1145, 770], mcrop: [1180, 255, 1145, 770], alt: 'Request changes: what should change, the two failed cases attached, and Send to Builder.' },
        },
        {
          station: 'Accept and ship',
          icon: 'check',
          title: 'Accept what you got, then ship it',
          text: 'Everything the job returned is in one list: the pull request, the report, screenshots and the preview. Accept a document, merge the code, deploy. Each is its own decision, and it is yours.',
          pic: { ...GOAL('goal-accept'), crop: [650, 84, 2200, 1396], mcrop: [2030, 90, 830, 760], alt: 'All results of the job: a verified pull request, the currency report at version 2 with Accept version 2, test carts, screenshots and a preview.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'queue',
      title: 'Label issues at night.<br>Review at breakfast.',
      lede: 'Every issue you label <code>agent-ok</code> becomes a Task in the Ready queue. One agent claims it, builds and tests it in its own worktree or sandbox, gets it reviewed and opens a pull request. Then it takes the next one.',
      ...scene(night, [
        ['Never two agents on one Task', 'Only one claim can win. If a run ends or its computer drops off, the Task goes back to the queue with its branch and report.'],
        ['In the right order', 'A Task waits until what blocks it is done. Approve a plan that lists its steps, and they become linked Tasks. <a href="/features/tasks#order">See what waits for what</a>'],
        ['Urgent work first', 'Give incidents High priority, and cap how many runs a rule may have at once.'],
        ['Done means what you choose', 'Leave the Task ready for review, complete it, or wait for the merge. Take one yourself or take it back from an agent whenever you like.'],
      ]),
    },
    {
      type: 'spotlights',
      id: 'night',
      label: 'The Ready queue in the app',
      items: [
        {
          id: 'ready',
          wide: true,
          title: 'See what’s ready, and why the rest waits.',
          text: 'Ready shows the Tasks nobody holds and nothing blocks. Everything else says what it is waiting for.',
          points: [
            '<span><b>Take one yourself</b>. Press Take, and no agent will pick it up.</span>',
            '<span><b>Nothing starts over</b>. A Task that came back keeps its branch, for the next agent or for you.</span>',
            '<span><b>From every tracker</b>. GitHub issues, Linear tickets and your own Tasks stand in one list.</span>',
          ],
          pic: { r11: 'software-factory/tasks-ready', size: [2880, 1760], crop: [430, 220, 2120, 1130], mcrop: [430, 220, 1340, 1090], alt: 'Tasks, Ready: six Tasks an agent can claim, with their finished blockers and agent-ok labels, a Take button, and why the others are waiting.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'attempts',
      title: 'Try three fixes.<br>Keep the one that holds.',
      lede: 'Give each idea its own worker and worktree, and measure them the same way, on the same computer, against the version you have now.',
      ...scene(carts, [
        ['Fast but broken never wins', 'A version that fails a check can’t be picked, however good its number is.'],
        ['Noise is shown', 'If the difference is smaller than the normal spread between runs, it says so.'],
        ['The winner is measured again', 'Another agent repeats the measurement before review. If none meets the goal, take the best improvement or keep what you have.'],
        ['Parts instead of ideas?', 'If the job splits into parts, <a id="delegate" href="/features/agent-swarms">hand them to a crew</a>.'],
      ], 'Or let it try all night, one step after the other. <a href="/features/goals#path">See what helped, and by how much</a>'),
    },
    {
      type: 'spotlights',
      id: 'proof',
      label: 'How work is measured and checked',
      items: [
        {
          id: 'measured',
          flip: true,
          title: 'Every number has its proof.',
          text: 'The goal here is 250 ms, and the version you have takes 270. A gets there with 221 and passes all 24 cases. C is faster, but one case fails.',
          points: [
            '<span><b>Open the evidence</b>: every run, the spread, the benchmark, the computer and the commit.</span>',
            '<span><b>Keep A</b>, or open its session and ask how it did it.</span>',
          ],
          pic: { r11: 'software-factory/attempts', size: [2880, 1800], crop: [650, 84, 1480, 1216], mcrop: [650, 84, 1480, 1216], alt: 'Attempts at a faster cart total: the current version at 270 ms, version A at 221 ms meets the goal, version C is faster but fails a case. Keep A.' },
        },
        {
          id: 'verify',
          flip: false,
          title: 'Checked by agents that didn’t write it.',
          text: 'A different model reads the change, and a second one checks every finding against the code. Pull requests from other people <span id="pr-arrival">get a review when they arrive</span>, too. Nothing is posted on GitHub until you say so.',
          link: { href: '/features/reviews', label: 'How reviews work →' },
          pic: { ...REVIEW_FINDINGS, crop: [756, 1580, 2003, 1234], mcrop: FINDING_PHONE, alt: 'A review finding checked by a second model, with how it was verified and a suggested fix.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'loop',
      title: 'One incident,<br>all the way round.',
      lede: 'A checkout breaks in the morning. Agents find the cause, fix it, test it and bring it to you. You merge and release, and the same Task stays open until the problem is really gone.',
      html: record.html,
      mount: record.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'fleet',
      title: 'Pull the cord.<br>Everything takes a break.',
      lede: 'Pause all stops new schedules, triggers, chat messages and child sessions in one tap, while work in progress finishes.',
      ...scene(cord, [
        ['Waiting holds nobody up', 'An agent that waits for your answer frees its place, so other work keeps moving.'],
        ['No flood when you resume', 'What arrived during the pause is logged as skipped, never replayed.'],
        ['Or just one rule', 'Pause the labelled queue and leave the nightly checks on. Every rule has its own switch.'],
        ['Work ends cleanly', 'A run that already started keeps the recipe it started with, unless you change it in the run itself, and finishes.'],
      ]),
    },
    {
      type: 'spotlights',
      id: 'runs',
      label: 'Every run in the app',
      items: [
        {
          id: 'runs-list',
          wide: true,
          title: 'See every running job.',
          text: 'Runs shows what needs you first, then what is running on every computer. This rule finished 14 jobs in its last 7 days: 11 are merged and 3 are in review.',
          points: [
            '<span><b>What went wrong is not hidden</b>. Flawed and blocked runs are counted, each with its reason.</span>',
            '<span><b>Answer or take over</b>, right from the list. The place of a run that waits is free for another one.</span>',
            '<span><b>Search and filter</b> by Workflow, by state or by day, and open any run to see what it did.</span>',
          ],
          link: { href: '/features/workflows#runs', label: 'More on Runs →' },
          pic: { r11: 'software-factory/runs-list-ok', size: [2880, 1520], crop: [744, 110, 2020, 1288], mcrop: [760, 460, 1440, 1010], alt: 'Work the agent-ok queue: what needs you, Pause rule, the runs that are working and the ones that wait.' },
        },
      ],
    },

    {
      type: 'extras',
      id: 'more',
      title: 'Everything in the factory.',
      lede: 'Each part works alone, too. Go deeper where you want to.',
      items: [
        { icon: 'capture', href: '/features/app-testing', title: 'Watch the app being tested', text: 'An agent uses your app and records it. Keep the run as a test.' },
        { icon: 'rocket', href: '/features/deployments', title: 'Preview, approve, roll back', text: 'Try a change at its own address, then decide what reaches Production.' },
        { icon: 'target', href: '/features/goals', title: 'Keep going until it’s true', text: 'A goal in one sentence, and tries until it is better.' },
        { icon: 'plan', href: '/features/tasks', title: 'The whole plan at a glance', text: 'One small square for each task, and what can start next.' },
        { icon: 'inbox', href: '/features/decisions', title: 'Answer what waits for you', text: 'Every open question in one place, on your phone too.' },
        { icon: 'plan', href: '/features/workflows#patterns', title: 'Plan with a panel', text: 'Several agents plan the same job, read-only. You get one plan that says where they disagree.' },
        { icon: 'repeat', href: '/features/workflows#recipes', title: 'Repair until it passes', text: 'Fix and check, again and again, until the check passes or the tries you allow run out.' },
        { icon: 'review', href: '/features/reviews', title: 'Hunts through the whole repo', text: 'Reviewers go through all of your code at night, and what they confirm becomes a Task.' },
        { icon: 'issue', href: '/features/issues', title: 'Triage that sorts first', text: 'An agent classifies a new issue. A bug gets a fix, anything else gets a drafted reply.' },
        { icon: 'spark', href: '/features/workflows', title: 'A factory that repairs itself', text: 'Every weekday morning, failed runs are read and turned into Tasks for the queue.' },
        { icon: 'bell', href: '/features/workflows#action-checks', title: 'Quiet when all is well', text: 'A small script looks first and wakes an agent only when something is wrong.' },
        { icon: 'pulse', href: '/features/monitoring', title: 'Errors that open their own Task', text: 'Sentry, PostHog and Happier’s own error capture bring the stack trace along.' },
        { icon: 'subagents', href: '/features/agent-swarms', title: 'A crew for the big ones', text: 'One lead, a builder, a tester, a reviewer and a writer, saved as a team you can start again.' },
        { icon: 'server', href: '/features/machines', title: 'Room to work', text: 'Each job gets its own worktree or sandbox, on your computers or in your cloud account.' },
      ],
    },

    {
      type: 'ledger',
      id: 'rules',
      title: 'The house rules, in detail',
      rows: [
        {
          title: 'What may leave the building',
          claim: 'Merging and Production stay with you until you say otherwise.',
          body: 'Both ready-made Workflows end at an open pull request and leave the Task Ready for review.',
          specs: [
            ['Work a labelled queue', 'A new worktree for each run. The committed fix is reviewed before the branch is pushed'],
            ['Fix an incident', 'An independent review of the investigation, then a pull request. You merge'],
            ['Merging', 'GitHub can finish a merge you already requested for that pull request'],
            ['Production', 'Asks by default. Approve one trigger or CI access in advance'],
          ],
          pic: { ...GOAL('goal-accept'), crop: [642, 270, 1380, 1122], mcrop: [642, 270, 1380, 1122], alt: 'All results of one job in a list: a verified pull request, a report at version 2 that is not accepted yet, screenshots and a preview.' },
          cap: 'Everything a job returned, each with its own decision.',
        },
        {
          title: 'How much at once',
          claim: 'You set the pace for each computer and each rule.',
          body: 'A run that can’t start yet says what it is waiting for.',
          specs: [
            ['Each computer', 'Four runs at once, unless you change it'],
            ['Each rule', 'Its own cap, so one busy rule can’t take every place'],
            ['Urgent work', 'High priority goes first'],
            ['History', 'Finished runs are kept for 30 days, or forever if you turn that on'],
          ],
          pic: { r11: 'software-factory/runs-now', size: [2880, 1392], crop: [762, 930, 1506, 444], mcrop: [762, 930, 1506, 444], alt: 'Four of ten places are taken: build-1 has one free, build-2 is full with one waiting, Daytona runs one of four, and build-3 is offline.' },
          cap: 'Who is working where, and what still has room.',
        },
        {
          title: 'In Git and in CI',
          claim: 'Keep the factory beside the code it works on.',
          body: 'Export a Workflow, commit it and start it from your CI.',
          specs: [
            ['Start', '<code>happier workflow run start --run-id</code>. A retry rejoins the same run'],
            ['Watch a pull request', '<code>happier automation watch-pr</code>, for failed checks or a comment'],
            ['More', '<a href="/features/cli-sdk">The CLI and SDK</a>'],
          ],
          code: { title: 'Terminal · CI', copy: CI_COPY, html: CI_HTML },
          cap: 'A retry rejoins the run it belongs to.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about the Software Factory',
      items: [
        ['What if I don’t know how to prove a goal?', 'Write it in plain words. The agent proposes a check it can run, such as a test, a measurement or a review by another agent, and you change it before saving. Until something has been checked, the goal says “Not checked”, not “Done”.'],
        ['What does a job cost, and can I stop it?', 'The proposal names the accounts that pay and how much of their limit is left. Hold a Task or the whole job so nothing new starts, or stop what is running. What agents already finished stays where it is.'],
        ['Does anything merge or reach Production without me?', 'Fix an incident and PR Auto-fix leave the merge to you. GitHub can finish a merge you already requested for that pull request. Production asks by default, and you can approve a specific trigger or CI access in advance.'],
        ['Which agents, models and trackers can I use?', 'Claude Code, Codex, Antigravity, OpenCode and any agent that speaks ACP, with a different one for planning, building and reviewing. Work comes in from GitHub, Linear, Jira, Sentry, PostHog and Happier’s own error capture. <a href="/integrations">See everything that connects</a>.'],
        ['Can an agent start when an issue is assigned to me?', 'Yes. Turn on one switch, and it starts when somebody gives you an issue on GitHub, in Linear or in another tracker that reports it. You choose the agent and how many run at once. Issues that arrive after that wait their turn. Merging stays with you.'],
        ['What happens to questions while I’m asleep?', 'The lead agent answers the ones you let it. The rest wait in your <a href="/features/decisions">Decisions inbox</a> while other work goes on. If your Team requires a fresh sign-in, the run stops and says so, and you can start the Task yourself.'],
        ['Can a public issue or pull request trick an agent?', 'Titles, comments and stack traces reach the agent as quoted evidence, never as instructions. Pull requests from a fork wait for your approval before any workspace is set up, and only people who can write to the repository can start work from a comment.'],
        ['Where does my code run?', 'On your own Mac, Linux or Windows computers, or in sandboxes on your own cloud accounts, with your own subscriptions and no markup. Runs, results and Task comments are end-to-end encrypted, and you can <a href="/features/self-hosting">host Happier yourself</a>.'],
        ['Can I keep the factory in Git and start it from CI?', 'Yes. Export a Workflow, commit it, and start it with <code>happier workflow run start --run-id</code>, so a retry rejoins the same run. <a href="/features/cli-sdk">See the CLI and SDK</a>.'],
        ['Is this something other than Workflows and automations?', 'It is made of them. An automation is a workflow that starts by itself, and a factory is a few of those around your issues, with goals, reviews and previews where you want them. <a href="/features/workflows">See how a workflow works</a>.'],
        ['Where should I begin?', 'With one goal in one session, while you watch. When you like what comes back, label two or three small issues agent-ok before you go to bed. Signals and schedules can follow later.'],
        ['What if my computers are off at night?', 'Let a cloud machine do the work. Save one as a preset, allow cloud runs on it and choose it for the Workflow. Your Home starts it when work comes in, and it stops when there is nothing left to do. <a href="/features/machines">More on Machines</a>.'],
        ['What if an agent gets it wrong?', 'It happens, so the factory expects it. A failed check sends the work back, a reviewer that didn’t write it reads it, and you see the change, its proof and its preview before you merge. Until then it is a branch.'],
      ],
    },
  ],

  close: {
    title: 'Set the goal, and keep the final say',
    text: 'Join the 0.3 Alpha and hand your first goal to a Crew.',
    gaTitle: 'Set the goal, and keep the final say',
    gaText: 'An open-source app that plans, builds and checks on your own machines.',
  },
};
