// Software Factory: one job from its goal to accepted work (#goal), one incident all the way round (#loop, engines/work-loop.js),
// what starts the work (#drivers), then how it runs without you (#night: the Task queue, several attempts, who checks it, how
// you hold it). Crews belong to Agent swarms, reviews to Reviews, recordings to App testing, previews and approvals to
// Deployments, schedules to Workflows and Bots, waiting questions to Decisions: this page links to them.
// The #goal and #attempts pictures are frames of the approved goal design (.happier/design-lab/goal-directed-work-1220:
// launch, progress, results, experiments); the others are lab exports under r11/media.

import { workLoopHTML, mountWorkLoop } from '../engines/work-loop.js';
import { REVIEW_FINDINGS, FINDING_PHONE } from '../shared/reviewCaptures.js';
import { icon as auiIcon, mark as auiMark } from '../engines/aui.js';
import { WORKFLOW_STARTERS } from '../generated/workflow-starters.js';

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/* R13 · What drives the factory (#drivers): the four ways work enters, each drawn with the real thing that starts it
   (a label on an issue, your saved Action's split button, an alert row, a schedule) and the starter that picks it up.
   Truth: the Work a labelled queue starter (Task labelled agent-ok), the PRs & Issues configured Actions with A session each
   / One session for all, Fix an incident (Sentry, PostHog, health checks), Daily self-repair and scheduled repository Hunts.
   Styles in /features/software-factory (.sf-drv). */
const DRIVERS = [
  { t: 'Tag it', d: 'Turn a GitHub issue into a linked Task and label it agent-ok, or trigger a Workflow directly from a GitHub issue event.',
    ui: `<span class="sf-drv__row">${auiMark('github', 14)}<b>Checkout stays disabled</b><span class="ed-chip ed-chip--needs">agent-ok</span></span><span class="sf-drv__row">${auiMark('linear', 14)}<b>Refunds miss the ledger</b><span class="ed-chip ed-chip--needs">agent-ok</span></span>`,
    who: 'Work a labelled queue', to: 'claims each one in order and opens a reviewed pull request.' },
  { t: 'Press your own Action', d: 'Write how issues get fixed once, with its agent. Then select a whole backlog.',
    ui: `<span class="sf-drv__row"><span class="sf-drv__split"><b>Repro first, then fix</b><i>${auiIcon('chevD', 13)}</i></span><span class="ed-chip">3 selected</span></span><span class="sf-drv__seg"><span data-on>A session each</span><span>One session for all</span></span>`,
    who: 'Your Action', to: 'starts the sessions, and a review runs after every turn.' },
  { t: 'Let a signal start it', d: 'A Sentry or PostHog error, or a health check that fails in production.',
    ui: `<span class="sf-drv__row">${auiMark('sentry', 14)}<b>TypeError in checkout</b><span class="ed-chip ed-chip--fail"><i></i>Escalating</span></span><span class="sf-drv__row">${auiIcon('activity', 14)}<b>api /health down</b><span class="ed-chip ed-chip--fail"><i></i>2 min</span></span>`,
    who: 'Fix an incident', to: 'investigates, fixes, watches CI and stops at PR opened.' },
  { t: 'Put it on a schedule', d: 'Nightly repository Hunts, daily self-repair, a morning digest.',
    ui: `<span class="sf-drv__row">${auiIcon('clock', 14)}<b>Repo hygiene sweep</b><span class="ed-chip">Nightly 02:00</span></span><span class="sf-drv__row">${auiIcon('clock', 14)}<b>Daily self-repair</b><span class="ed-chip">Weekdays 07:00</span></span>`,
    who: 'Scheduled Workflows', to: 'turn confirmed findings and failed runs into Tasks for the queue.' },
];
const driversHTML = () => `<div class="sf-drv">
    <ul class="sf-drv__grid">${DRIVERS.map((x, i) => `<li class="sf-drv__card ed-glass">
        <p class="sf-drv__n">${i + 1}</p>
        <h3>${esc(x.t)}</h3>
        <p class="sf-drv__d">${esc(x.d)}</p>
        <div class="sf-drv__ui" aria-hidden="true">${x.ui}</div>
        <p class="sf-drv__to"><span aria-hidden="true">→</span><span><b>${esc(x.who)}</b> ${esc(x.to)}</span></p>
      </li>`).join('')}</ul>
    <p class="sf-drv__foot" data-quiet data-prose>Each rule says what it brings back for review. Start from one of ${WORKFLOW_STARTERS.length} <a href="/features/workflows#recipes">ready-made Workflows</a>, or <a href="/features/issues">write your own Action</a> and send it a whole backlog. For a regular job with a memory of its own, <a href="/features/bots">use a Bot</a>.</p>
  </div>`;

/** A frame of the goal walkthrough (Checkout rounding, 24 currency carts). */
const GOAL = (id) => ({ r11: `software-factory/goal-${id}`, size: [2880, 1800] });

export default {
  docs: 'https://docs.happier.dev/extras/automations',

  hero: {
    layout: 'center',
    title: 'Give your agents a goal. Get back work you can accept.',
    lede: 'Say what done means. Start with one worker, bring in a Crew when the work can split, and see the result against your checks. Queues keep taking issues overnight.',
    desk: {
      ...GOAL('run'),
      crop: [640, 84, 2150, 940],
      mcrop: [880, 190, 1400, 760],
      alt: 'A session with the goal “All 24 currency carts match the ledger, and nothing that passes today breaks”: 22 of 24 match, three tasks with their worker, and the Crew that is fixing the last two.',
    },
    cap: 'One goal, how close it is, and who is working on what.',
    disc: '0.38,0.12,1.15',
  },

  sections: [
    {
      type: 'walk',
      id: 'goal',
      eyebrow: 'One job, start to finish',
      title: 'From a goal to work you accept',
      lede: 'Cart totals are a cent off when someone changes currency. Here is that fix, from the first sentence to the merge.',
      beats: [
        {
          station: 'Set the goal',
          icon: 'target',
          title: 'Say what done means',
          text: 'Describe the goal in a session or start from a Task. The agent answers with a plan: how it will prove the result, what must not break, who does the work, where it runs and which accounts pay for it.',
          pic: { ...GOAL('proposal'), crop: [870, 84, 1690, 1366], mcrop: [880, 190, 1400, 1000], alt: 'The proposal: the goal, the proof, no regressions, start with a pilot of 2 carts, a Crew of 5 in one worktree, and Save tasks or Start pilot.' },
        },
        {
          station: 'Save the plan',
          icon: 'plan',
          title: 'Nothing runs until you start it',
          text: 'Change the brief, the checks or the people, then save the plan as one job with its Tasks. Start it now, or leave it for tomorrow or a teammate.',
          pic: { ...GOAL('proposal'), crop: [870, 768, 1690, 676], mcrop: [880, 768, 1690, 676], alt: 'How it will run, with Customize, and “Saving keeps the goal and 3 tasks in one job. Nothing runs.” beside Save tasks and Start pilot.' },
        },
        {
          station: 'Try it once',
          icon: 'agent',
          title: 'One worker goes first',
          text: 'A pilot tries the approach on a real example. If it holds, the rest starts by itself. If it doesn’t, the lead stops and tells you before five agents repeat the mistake.',
          pic: { ...GOAL('pilot'), crop: [870, 84, 1690, 1216], mcrop: [880, 370, 1250, 860], alt: 'Pilot passed: one EUR and one CHF cart match, 2 of 24 done, and QA is checking the other 22.' },
        },
        {
          station: 'The Crew takes over',
          icon: 'subagents',
          title: 'Everyone works, one page shows it',
          text: 'Builder, QA, reviewer and writer each take their Task. The Overview keeps the goal, the checks, what is blocked and what needs you together. Open any worker to read along.',
          pic: { ...GOAL('run'), crop: [870, 84, 1690, 1336], mcrop: [880, 190, 1400, 1000], alt: 'The goal at 22 of 24 with two failed cases, three tasks with their workers, and the lead’s summary.' },
        },
        {
          station: 'Step in',
          icon: 'pointer',
          title: 'Hold, steer or take over, at any level',
          text: 'Send a correction to one worker. Hold a Task, a phase or the whole job, and nothing new starts there until you continue. Stop what is running and see which agents confirmed it. Or take a Task yourself.',
          pic: { ...GOAL('stop'), crop: [650, 84, 2160, 1306], mcrop: [2010, 84, 800, 800], alt: 'Stopping: the lead and Builder have stopped, QA has not confirmed yet with Try again, 4 other sessions kept running, and Resume this work.' },
        },
        {
          station: 'Ask for changes',
          icon: 'review',
          title: 'A finished claim needs its proof',
          text: 'Results arrive with the exact commit, files and checks they rest on. If a check failed, send the Task back with the failing cases attached. The same worker picks it up with everything it already knows.',
          pic: { ...GOAL('request'), crop: [1180, 255, 1145, 770], mcrop: [1180, 255, 1145, 770], alt: 'Request changes: what should change, the two failed cases attached, and Send to Builder.' },
        },
        {
          station: 'Accept and ship',
          icon: 'check',
          title: 'Accept what you got, then ship it',
          text: 'Everything the job returned is in one list: the pull request, the report, screenshots and the preview. Accept a document, merge the code, deploy. Each is its own decision, and it is yours.',
          pic: { ...GOAL('accept'), crop: [650, 84, 2200, 1396], mcrop: [2030, 90, 830, 760], alt: 'All results of the job: a verified pull request, the currency report at version 2 with Accept version 2, test carts, screenshots and a preview.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'loop',
      eyebrow: 'When it runs by itself',
      title: 'One incident, all the way&nbsp;round',
      lede: 'A checkout breaks in the morning. Agents find the cause, fix it, test it and bring it to you. You merge and release, and the same Task stays open until the problem is really gone.',
      html: workLoopHTML({ id: 'loop' }),
      mount: mountWorkLoop,
    },

    {
      type: 'custom',
      id: 'drivers',
      eyebrow: 'What starts the work',
      title: 'Tags, your own Actions and live signals drive the factory',
      lede: 'Open and edit a starter for the way your team works, from fixing a labelled issue to investigating an alert or checking for regressions overnight.',
      html: driversHTML(),
    },

    {
      type: 'spotlights',
      id: 'night',
      label: 'While you are away',
      items: [
        {
          id: 'queue',
          flip: false,
          eyebrow: 'The night queue',
          title: 'Label issues at night, review pull requests at breakfast',
          text: 'Label an issue <code>agent-ok</code> and it becomes a Task in the Ready queue. One agent claims it, builds and tests it in its own worktree or sandbox, gets it reviewed and opens a pull request. Then it takes the next one.',
          points: [
            '<span><b>Never two agents on one Task</b>. Only one claim can win. If a run ends or its computer drops off, the Task goes back to the queue with its branch and report.</span>',
            '<span><b>In the right order</b>. A Task waits until what blocks it is done. Approve a plan that lists its steps, and they become linked Tasks.</span>',
            '<span><b>Urgent work first</b>. Give incidents High priority, and cap how many runs a rule may have at once.</span>',
            '<span><b>Done means what you choose</b>. Leave the Task ready for review, complete it, or wait for the merge. Take one yourself or take it back from an agent whenever you like.</span>',
          ],
          pic: { r11: 'software-factory/tasks-ready', size: [2880, 1760], crop: [430, 220, 2120, 1130], mcrop: [430, 220, 1340, 1090], alt: 'Tasks, Ready: six Tasks an agent can claim, with their finished blockers and agent-ok labels, a Take button, and why the others are waiting.' },
        },
        {
          id: 'attempts',
          flip: true,
          eyebrow: 'Several attempts',
          title: 'Try three fixes and keep the best one that holds',
          text: 'Give each idea its own worker and worktree, and measure them the same way, on the same computer, against the version you have now. If the job splits into parts instead, <a id="delegate" href="/features/agent-swarms">hand them to a crew</a>.',
          points: [
            '<span><b>Fast but broken never wins</b>. A version that fails a check can’t be picked, however good its number is.</span>',
            '<span><b>Noise is shown</b>. If the difference is smaller than the normal spread between runs, it says so.</span>',
            '<span><b>The winner is measured again</b>. Another agent repeats the measurement before review. If none meets the goal, take the best improvement or keep what you have.</span>',
          ],
          pic: { r11: 'software-factory/attempts', size: [2880, 1800], crop: [650, 84, 1480, 1216], mcrop: [650, 84, 1480, 1216], alt: 'Attempts at a faster cart total: the current version at 270 ms, version A at 221 ms meets the goal, version C is faster but fails a case. Keep A.' },
        },
        {
          id: 'verify',
          flip: false,
          eyebrow: 'Who checks it',
          title: 'Checked by agents that didn’t write it',
          text: 'A different model reads the change, and a second one checks every finding against the code. Pull requests from other people <span id="pr-arrival">get a review when they arrive</span>, too. Nothing is posted on GitHub until you say so.',
          link: { href: '/features/reviews', label: 'How reviews work →' },
          pic: { ...REVIEW_FINDINGS, crop: [756, 1580, 2003, 1234], mcrop: FINDING_PHONE, alt: 'A review finding checked by a second model, with how it was verified and a suggested fix.' },
        },
        {
          id: 'fleet',
          flip: true,
          eyebrow: 'Hold it or stop it',
          title: 'See every running job, and pause them all in one tap',
          text: 'Runs shows what needs you first, then what is running on every computer. Pause all stops new schedules, triggers, chat messages and child sessions, while work in progress finishes.',
          points: [
            '<span><b>Waiting holds nobody up</b>. An agent that waits for your answer frees its place, so other work keeps moving.</span>',
            '<span><b>No flood when you resume</b>. What arrived during the pause is logged as skipped, never replayed.</span>',
          ],
          link: { href: '/features/workflows#runs', label: 'More on Runs →' },
          pic: { r11: 'software-factory/runs-list', size: [2880, 1520], crop: [740, 110, 2040, 1410], mcrop: [760, 460, 1440, 1010], alt: 'Work the agent-ok queue: what needs you, Pause rule, the runs that are working and the ones that wait.' },
        },
      ],
    },

    {
      type: 'benefits',
      id: 'more',
      eyebrow: 'Up close',
      title: 'Go deeper where you want to',
      items: [
        { icon: 'capture', href: '/features/app-testing', title: 'Watch the app being tested', text: 'An agent uses your app and records it. Keep the run as a test.' },
        { icon: 'rocket', href: '/features/deployments', title: 'Preview, approve, roll back', text: 'Try a change at its own address, then decide what reaches Production.' },
        { icon: 'inbox', href: '/features/decisions', title: 'Answer what waits for you', text: 'Every open question in one place, on your phone too.' },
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
        ['What happens to questions while I’m asleep?', 'The lead agent answers the ones you let it. The rest wait in your <a href="/features/decisions">Decisions inbox</a> while other work goes on. If your Team requires a fresh sign-in, the run stops and says so, and you can start the Task yourself.'],
        ['Can a public issue or pull request trick an agent?', 'Titles, comments and stack traces reach the agent as quoted evidence, never as instructions. Pull requests from outside your team wait for your approval before any workspace is set up, and only people who can write to the repository can start work from a comment.'],
        ['Where does my code run?', 'On your own Mac, Linux or Windows computers, or in sandboxes on your own cloud accounts, with your own subscriptions and no markup. Runs, results and Task comments are end-to-end encrypted, and you can <a href="/features/self-hosting">host Happier yourself</a>.'],
        ['Can I keep the factory in Git and start it from CI?', 'Yes. Export a Workflow, commit it, and start it with <code>happier workflow run start --run-id</code>, so a retry rejoins the same run. <a href="/features/cli-sdk">See the CLI and SDK</a>.'],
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
