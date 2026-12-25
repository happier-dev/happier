import { SURFACE_COUNTS } from '../generated/actions-catalog.js';
// Software Factory. The page tells one job from its goal to accepted work first (#goal walk, then #work spotlights: the Crew,
// several attempts), then what keeps running by itself (#loop from issue to Production, #drivers, #start-from-issues, the
// queue spotlights), then the index, shipping, tools and answers.
// The #goal and #attempts pictures are frames of the approved goal design (.happier/design-lab/goal-directed-work-1220:
// launch, progress, results, experiments); the rest are real captures or lab exports under r11/media and r11/assets/lab.

import { customActionsHTML, mountCustomActions } from '../engines/custom-actions.js';
import { REVIEW_FINDINGS, FINDING_PHONE } from '../shared/reviewCaptures.js';
import { icon as auiIcon, mark as auiMark } from '../engines/aui.js';
import { BUILTIN_WORKFLOW_COUNT, WORKFLOW_STARTERS } from '../generated/workflow-starters.js';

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
    <p class="sf-drv__foot" data-quiet>Start from an issue, an alert or a scheduled check. Each rule defines what it brings back for review.</p>
  </div>`;

const LAB = [2880, 1880];
/** A frame of the goal walkthrough (Checkout rounding, 24 currency carts). */
const GOAL = (id) => ({ r11: `software-factory/goal-${id}`, size: [2880, 1800] });
/* PRs & Issues lab capture (prs-and-issues c8): the list sorted by who acts next and a Sentry alert's detail. */
const TRIAGE = { lab: 'issues/detail-error', size: [2880, 1800] };

const CLI_COPY = `happier workflow run start \\
  --run-id "$HAPPIER_RUN_ID" \\
  --source-json '{"kind":"repo","workflow":"repo:.happier/workflows/factory.yaml"}' \\
  --machine-id "$HAPPIER_MACHINE_ID" \\
  --project-directory "$HAPPIER_PROJECT_DIRECTORY" \\
  --json`;

const TASKS_COPY = `happier tasks internal list --ready --json
happier tasks internal transition <task-id> \\
  --claim-json '{"expectedVersion":3}' --json`;

export default {
  styles: ['custom-actions'],
  docs: 'https://docs.happier.dev/extras/automations',

  hero: {
    layout: 'center',
    title: 'Give your agents a goal. Get back work you can accept.',
    lede: 'Say what done means. Start with one worker, bring in a Crew when the work can split, and see the result against your checks. Queues keep taking issues overnight.',
    desk: {
      ...GOAL('run'),
      mcrop: [880, 190, 1400, 760],
      alt: 'A session with the goal “All 24 currency carts match the ledger, and nothing that passes today breaks”: 22 of 24 match, three tasks with their worker, and the Crew that is fixing the last two.',
    },
    cap: 'One goal, how close it is, and who is working on what.',
    disc: '0.38,0.12,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'ecosystem',
      label: 'Plugs into the forges, trackers, agents, and machines you already run',
      items: [
        { mark: 'github', label: 'GitHub' },
        { mark: 'gitlab', label: 'GitLab' },
        { mark: 'linear', label: 'Linear' },
        { mark: 'jira', label: 'Jira' },
        { mark: 'sentry', label: 'Sentry' },
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'antigravity', label: 'Antigravity' },
        { mark: 'opencode', label: 'OpenCode' },
        { mark: 'coderabbit', label: 'CodeRabbit' },
        { mark: 'docker', label: 'Docker' },
        { mark: 'lima', label: 'Lima' },
        { mark: 'vercel', label: 'Vercel' },
        { mark: 'hetzner', label: 'Hetzner' },
      ],
    },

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
      type: 'spotlights',
      id: 'work',
      label: 'The Crew and several attempts',
      items: [
        {
          id: 'attempts',
          flip: false,
          eyebrow: 'Several attempts',
          title: 'Try three fixes and keep the best one that holds',
          text: 'When there is more than one way to do it, give each idea its own worker and worktree. Measure them the same way, on the same machine, against the version you have now.',
          points: [
            '<span><b>Fast but broken never wins</b>. A version that fails a check can’t be picked, however good its number is.</span>',
            '<span><b>Noise is shown</b>. If the difference is smaller than the normal spread between runs, it says so.</span>',
            '<span><b>The winner is measured again</b>. Another agent repeats the measurement before the change goes to review.</span>',
          ],
          fact: 'Choose how many attempts to try and stop whenever you like. If none meets the goal, review the best measured improvement or keep the current version.',
          pic: { r11: 'software-factory/attempts', size: [2880, 1800], crop: [650, 84, 1480, 1216], mcrop: [650, 84, 1480, 1216], alt: 'Attempts at a faster cart total: the current version at 270 ms, version A at 221 ms meets the goal, version C is faster but fails a case. Keep A.' },
        },
        {
          id: 'delegate',
          flip: true,
          eyebrow: 'The Crew',
          title: 'Parallel workers that finish and report back',
          text: 'Give a lead session a multi-part job. Let workers share a folder or give independent changes their own Git worktrees. Routine worker questions go to the lead first, which answers what it can and passes up what belongs to you, with a fallback if the lead stops. Lasting decisions come straight to you, and the lead holds its Finished state while active workers report back.',
          points: [
            '<span><b>One summary, not five pings</b>. Each worker wakes the lead when it finishes; Happier holds your Finished notification until the full job settles.</span>',
            '<span><b>Mix models across roles</b>. Plan with Claude Code, build parallel lanes with Codex and Antigravity, and verify with a fresh reviewer.</span>',
            '<span><b>Built-in Work › Tasks view</b>. Open any lead or Bot\'s Work tab to see the exact Tasks it currently holds.</span>',
          ],
          link: { href: '/features/agent-swarms', label: 'Crews inside crews: see Agent swarms →' },
          // The lead session and its Work pane, without the sidebar; phones show the worker's report, then Work.
          pic: {
            r11: 'software-factory/worker-report',
            size: [2880, 1840],
            crop: [710, 90, 2120, 1370],
            narrow: {
              pair: [
                { r11: 'software-factory/worker-report', size: [2880, 1840], crop: [760, 420, 1300, 760], alt: 'Retry reconnect with backoff finished: 412 checks passed, pull request #2481, screenshots and a preview URL.' },
                { r11: 'software-factory/worker-report', size: [2880, 1840], crop: [2110, 220, 740, 590], alt: 'The lead’s Work pane: two workers still working and the finished Retry reconnect with backoff.' },
              ],
            },
            alt: 'Lead session Reconnect overhaul receiving a finished worker report for Retry reconnect with backoff showing 412 checks passed, PR #2481, screenshots, and preview URL, beside its Work pane.',
          },
        },
      ],
    },

    {
      type: 'loop',
      id: 'loop',
      eyebrow: 'When it runs by itself',
      title: 'From issue to Production, one pipeline you can watch',
      lede: 'Follow a fix from a linked Task to a checked pull request. The incident workflow hands you the merge, and Production follows the approval rules you set.',
      gateLabel: 'Runs before Production deploy',
      stops: [
        {
          id: 'issue',
          label: 'Issue',
          icon: 'issue',
          marks: [
            { mark: 'github', label: 'GitHub' },
            { mark: 'linear', label: 'Linear' },
            { mark: 'sentry', label: 'Sentry' },
          ],
          title: 'An issue, ticket or alert arrives',
          text: 'A labelled GitHub issue, a Linear or Jira ticket, a Sentry alert or a failed health check becomes a durable Task linked to its source. Its text arrives as quoted evidence, never as instructions.<div class="sf-loop-meta"><a class="sf-loop-link" href="/features/issues">PRs &amp; Issues →</a></div>',
          pic: { ...TRIAGE, crop: [1440, 150, 1420, 1000], alt: 'A Sentry alert in PRs & Issues: TypeError in formatTotal, escalating, 1.2k events and 318 users, with Investigate with Claude.' },
        },
        {
          id: 'plan',
          label: 'Plan',
          icon: 'plan',
          marks: [{ mark: 'claude', label: 'Claude Code' }],
          title: 'The agent plans, you approve once',
          text: 'An agent investigates and writes a plan. When the plan lists its steps, approving it creates them as linked Tasks with blockers, so only unblocked work reaches the Ready queue. A labelled queue can go straight to building.<div class="sf-loop-meta"><a class="sf-loop-link" href="#queue">The Ready queue ↓</a></div>',
          pic: { real: 'plan-approval', crop: [640, 775, 1720, 475], alt: 'A plan waiting for approval in the session: claim each delivery atomically before charging, pass the event ID as the payment idempotency key, test a worker restart between the charge and the receipt; Reject, Request changes or Approve Plan.' },
        },
        {
          id: 'build',
          label: 'Build',
          icon: 'agent',
          marks: [
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'antigravity', label: 'Antigravity' },
          ],
          title: 'Agents claim the work and build',
          text: 'Each Task is claimed by exactly one agent, which builds in its own Git worktree or sandbox on your machines. Parallel workers share the slots each machine allows.<div class="sf-loop-meta"><a class="sf-loop-link" href="#delegate">Parallel workers ↓</a></div>',
          pic: { r11: 'software-factory/runs-now', size: [2880, 1392], crop: [770, 878, 1500, 484], alt: 'Automation slots: build-1, build-2, a Daytona sandbox and build-3, each with the runs it holds.' },
        },
        {
          id: 'review',
          label: 'Review',
          icon: 'review',
          marks: [{ mark: 'codex', label: 'Codex' }, { mark: 'coderabbit', label: 'CodeRabbit' }],
          title: 'Reviewed by agents that did not write it',
          text: 'A different model and review engines check the diff, a read-only Double-check verifies each finding, and the people you ask review in the same place. Fixes you approve go back to the builder.<div class="sf-loop-meta"><a class="sf-loop-link" href="/features/reviews">Reviews →</a></div>',
          pic: {
            ...REVIEW_FINDINGS,
            crop: [756, 1580, 2003, 1234],
            mcrop: FINDING_PHONE,
            alt: 'A review finding checked by a second model, with the Double-check details of how it was verified.',
          },
        },
        {
          id: 'pr',
          label: 'Pull request',
          icon: 'branch',
          gateDefault: true,
          title: 'A pull request waits for your merge',
          text: 'The agent pushes the branch, opens the pull request and frees its slot while CI runs. Fix an incident leaves the PR for you to merge, with a walkthrough you can read in order. When GitHub offers Merge when ready, you can choose it for that PR.<div class="sf-loop-meta"><span class="sf-loop-badge">You merge</span><a class="sf-loop-link" href="/features/reviews#walkthrough-tour">Walkthrough →</a></div>',
          pic: { ...TRIAGE, crop: [507, 200, 875, 665], alt: 'PRs & Issues, Needs you: pull requests marked Review requested, Codex needs you and Ready to merge.' },
        },
        {
          id: 'preview',
          label: 'Preview',
          icon: 'browser',
          marks: [{ mark: 'vercel', label: 'Vercel' }, { mark: 'docker', label: 'Docker' }],
          title: 'Try the fix in a live PR preview',
          text: 'Set a preview template for your repository and matching PRs get their own preview and health check. The preview follows each commit and goes away when the PR closes.<div class="sf-loop-meta"><a class="sf-loop-link" href="/features/deployments">Deployments →</a></div>',
          pic: { lab: 'deployments/d5d-pr', size: LAB, crop: [1110, 300, 1570, 900], alt: 'Pull request fix(checkout): keep the cart after sign-in, with all 5 checks passed and a Preview at pr-142.preview.happier.dev, health check passing, redeployed on every push and removed when the PR closes.' },
        },
        {
          id: 'deploy',
          label: 'Production',
          icon: 'rocket',
          gateDefault: true,
          title: 'A check runs, then you ship',
          text: 'Production asks by default. You can approve a specific deployment trigger or scoped CI access in advance. A required check can still stop the deploy or ask you to decide.<div class="sf-loop-meta"><span class="sf-loop-badge">You approve Production</span><a class="sf-loop-link" href="/features/workflows#approvals">Approvals →</a></div>',
          pic: {
            lab: 'deployments/agent-deploy-noid',
            size: LAB,
            crop: [970, 910, 1540, 680],
            alt: 'Production deployment approval card showing the commit, target environment, secret names only, and Deny or Allow once controls.',
          },
        },
      ],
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
      type: 'custom',
      id: 'start-from-issues',
      eyebrow: 'Start from PRs & Issues',
      title: 'Write how issues get fixed once, then send a whole backlog.',
      lede: 'Save your prompt as an Action with its own agent and preset. It sits next to Ask and Fix on every entry it is offered on. Select several and run it as a session each or one session for all, and the list shows which ones are done and which need your decision.',
      html: customActionsHTML(),
      mount: mountCustomActions,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Factory capabilities',
      items: [
        {
          id: 'queue',
          flip: false,
          eyebrow: 'Durable Tasks',
          title: 'A Ready queue agents can never double-claim',
          text: 'Tasks › Ready lists every unclaimed Task whose blockers are already done, and explains why the rest are waiting. Claiming binds one Session or Run with a version check so two agents never overwrite the same work. When the agent finishes, it hands the Task back as Ready for review.',
          points: [
            '<span><b>Race-free claims</b>. Version-checked claims guarantee only one agent wins a Task at a time.</span>',
            '<span><b>Nothing gets stranded</b>. Questions never drop a claim. If a run ends or a machine drops offline, the claim releases cleanly while keeping the branch and report.</span>',
            '<span><b>Take it, or take it back</b>. Pick a Task up yourself, or Reclaim one from an agent and continue where it stopped.</span>',
            '<span><b>Plans become Task graphs</b>. Approve a lead agent\'s plan that lists its steps and Happier creates them as linked Tasks, each with its blockers and the branch it starts from.</span>',
          ],
          pic: {
            r11: 'software-factory/tasks-ready',
            size: [2880, 1760],
            alt: 'Tasks Ready view showing 6 claimable tasks with completed blockers, agent-ok labels, Take button, and waiting/released status.',
          },
        },
        {
          id: 'overnight',
          flip: true,
          eyebrow: 'Overnight queue',
          title: 'Label issues at night, review pull requests at breakfast',
          text: 'Turn a connected GitHub issue into a linked Happier Task and label it agent-ok, or wire a GitHub issue-opened or issue-labelled event straight into a Workflow. Work a labelled queue claims the Task with a version check, builds and tests in an isolated worktree or sandbox, runs an independent review, and opens or reuses a pull request, freeing its machine slot whenever a run parks to ask you a question.',
          points: [
            '<span><b>Priority &amp; concurrency caps</b>. Mark urgent incidents High priority to jump ahead of the backlog, and cap concurrent runs per rule.</span>',
            '<span><b>Parked runs free their slots</b>. An agent waiting for your answer gives its machine slot back immediately so other work keeps moving.</span>',
            '<span><b>Finish the item your way</b>. Choose whether finished runs leave the Task Ready for review, mark it completed, or wait until the PR merges.</span>',
          ],
          pic: {
            r11: 'software-factory/overnight-rule',
            size: [2880, 1840],
            alt: 'Work the agent-ok queue Workflow showing triggers for labelled GitHub issues and ready Tasks, running in a Daytona cloud sandbox with Codex.',
          },
        },
        {
          id: 'incident',
          flip: false,
          eyebrow: 'Incident response',
          title: 'Turn production errors into reviewed fix pull requests',
          text: 'A Sentry alert, PostHog error, or failed health check opens a linked incident Task carrying the trace, branch, and PR reference. One Workflow investigates, gets a second opinion, implements the fix, and watches CI, then finishes cleanly once the pull request is open.',
          points: [
            '<span><b>Untrusted input stays quoted</b>. External issue titles, stack traces, and comments enter as quoted evidence, never instructions.</span>',
            '<span><b>Watch CI without sleep loops</b>. Pull-request watches run once when CI fails, a reviewer comments, or a deadline hits, holding zero slots while waiting.</span>',
            '<span><b>Team SSO policies hold</b>. Restricted Teams refuse unattended runs with a clear reason and an option to start the Task yourself.</span>',
          ],
          pic: {
            r11: 'software-factory/incident-pr',
            size: [2880, 1840],
            alt: 'Fix incident run for TypeError in checkout total: Investigate, Second opinion, Fix, and Watch CI completed, PR #2493 opened in Reviews, automation slot freed.',
          },
        },
        {
          id: 'verify',
          flip: false,
          eyebrow: 'Independent verification',
          title: 'Checked by a second model before you read a line',
          text: 'Every fix PR runs through reviewers that never wrote the patch. A read-only Double-check re-checks every finding and records how it was verified. After you fix blockers, Round 2 shows exactly what is still there, with zero bot comments posted until you press publish.',
          points: [
            '<span><b>Verified, not voted</b>. Read-only Double-check inspects every finding against the code and shows how it was verified.</span>',
            '<span><b>Zero premature bot spam</b>. Findings stay private inside Happier until you choose which comments to publish to GitHub or GitLab.</span>',
            '<span><b>Scheduled repo Hunts</b>. Run deep codebase sweeps on a schedule and turn confirmed findings straight into Tasks.</span>',
          ],
          fact: 'PR reviews on open · Scheduled repo Hunts · Tasks from findings',
          pic: {
            ...REVIEW_FINDINGS,
            crop: [756, 1580, 2003, 1234],
            mcrop: FINDING_PHONE,
            alt: 'Independent review finding verified by a second model with Double-check evidence and suggested diff fix.',
          },
        },
        {
          id: 'pr-arrival',
          flip: true,
          eyebrow: 'Incoming pull requests',
          title: 'Review pull requests on arrival and publish to GitHub when you say',
          text: 'When a pull request opens on a configured GitHub repository, Happier captures its head commit and starts a review under your repository rules. Fork heads and pull requests from outside or unknown authors wait for approval of that commit before workspace setup. Findings stay private in Happier until you pick your verdict and the exact comments to post on GitHub.',
          points: [
            '<span><b>Captured head, not a moving branch</b>. Each review binds the exact commit that triggered it and checks your <code>.happier/review-rules.json</code> filters.</span>',
            '<span><b>Self-hosted or Always-On</b>. Run intake on your own online machine, or let Happier Cloud receive webhooks and <a href="/features/always-on">wake a configured cloud target while your laptop sleeps</a> (Always-On inbound payloads are processed in transit).</span>',
          ],
          link: { href: '/features/reviews#incoming-pr', label: 'See incoming PR reviews →' },
          // The Publish sheet: one verdict, the summary and the findings you pick, before anything reaches GitHub.
          pic: { lab: 'reviews/pr-publish', size: [2880, 1880], crop: [839, 118, 1202, 860], alt: 'Publish to #2481: choose Comment, Approve or Request changes, edit the summary, and pick which findings to post to GitHub.' },
        },
        {
          id: 'fleet',
          flip: false,
          eyebrow: 'Fleet visibility & kill switch',
          title: 'See every running job and pause the factory in one tap',
          text: 'Runs "Now" puts waiting questions and approvals at the top, followed by live automation slots on every machine. Need to freeze everything during an outage? Pause all stops new schedules, triggers, Channel messages, and child spawns across your Bots while in-flight work finishes cleanly.',
          points: [
            '<span><b>Needs you comes first</b>. Jump straight from the top banner to any agent question, draft, or approval in one tap.</span>',
            '<span><b>Clear per-machine capacity</b>. See active runs on each laptop, server, or sandbox, and spot immediately when a parked run releases its slot.</span>',
            '<span><b>Pause skips, never replays</b>. Triggers that arrive while a Bot is paused are logged as skipped, never dumped in a flood when you resume.</span>',
          ],
          pic: {
            r11: 'software-factory/runs-list',
            size: [2880, 1520],
            alt: 'Work the agent-ok queue Runs list showing Needs you banner, Pause rule button, active Working runs, and Waiting queue.',
          },
        },
        {
          id: 'bots',
          flip: true,
          eyebrow: 'Scheduled upkeep & gates',
          title: 'Bots that maintain the repo and check every deploy',
          text: 'Give recurring jobs to persistent Bots with their own schedules, instructions, and weekly Memory upkeep. Pair them with before-Action checks so a Workflow runs before every Production deploy, refusing the deploy or asking a person if a check fails.',
          points: [
            '<span><b>One-switch Bot Pause</b>. Skip new schedules, triggers, and Channel messages for one Bot while its active turn finishes.</span>',
            '<span><b>Before-Action deploy checks</b>. Attach a check Workflow before Production deploys; on failure, refuse automatically or ask a person.</span>',
            '<span><b>Weekly Memory upkeep</b>. A scheduled Automation keeps each Bot\'s notes tidy and current without manual pruning.</span>',
          ],
          pic: {
            r11: 'bots/auto-A1-rc',
            size: [2880, 1840],
            crop: [718, 360, 2058, 1464],
            alt: 'Release captain Bot running scheduled release checks alongside its Automations panel and Bot-wide Pause switch.',
          },
        },
      ],
    },

    {
      type: 'gets',
      id: 'capabilities',
      eyebrow: 'Everything on the factory floor',
      title: 'Goals, queues, parallel workers, independent reviews and approved deploys',
      lede: 'Click any capability to jump straight to how it works.',
      items: [
        { icon: 'target', href: '#goal', title: 'A goal with its proof', text: 'Say what done means, and see each result against the checks you agreed on.' },
        { icon: 'plan', href: '#goal', title: 'Plan first, run later', text: 'Save the plan as one job with its Tasks. Edit the brief before anyone starts.' },
        { icon: 'chart', href: '#attempts', title: 'Several attempts, one winner', text: 'Measure different fixes under the same conditions and keep the best that passes.' },
        { icon: 'issue', href: '#queue', title: 'Durable Tasks & Ready queue', text: 'Unclaimed Tasks whose blockers are done, ready for an agent to pick up.' },
        { icon: 'lock', href: '#queue', title: 'Race-free Task claims', text: 'One agent wins each Task via version check; two agents never overwrite each other.' },
        { icon: 'clock', href: '#overnight', title: 'Overnight labelled backlog', text: 'Label issues or Tasks agent-ok; a Workflow claims each one, builds, reviews, and opens a PR.' },
        { icon: 'gauge', href: '#overnight', title: 'Priority & concurrency caps', text: 'High-priority incidents jump ahead of the backlog; per-rule limits protect your machines.' },
        { icon: 'pulse', href: '#incident', title: 'Fix an incident end to end', text: 'Sentry or health alerts open a linked Task, investigate, fix, watch CI, and stop at PR opened.' },
        { icon: 'branch', href: '#incident', title: 'Watch CI without holding a slot', text: 'PR watches run once when CI fails, a comment lands, or a deadline hits, with zero sleep loops.' },
        { icon: 'subagents', href: '#delegate', title: 'Lead & parallel workers', text: 'Start parallel workers in a shared folder or separate Git worktrees and get back checks and PRs.' },
        { icon: 'review', href: '#verify', title: 'Independent multi-model review', text: 'A different model checks the diff, and a read-only Double-check verifies every finding.' },
        { icon: 'factory', href: '#fleet', title: 'Runs "Now" & Automation slots', text: 'See what needs you first, what is running on every machine, and which slots are free.' },
        { icon: 'pointer', href: '#fleet', title: 'Pause all with one tap', text: 'Stop new schedules, triggers, and Channel messages across your Bots while active work finishes.' },
        { icon: 'bot', href: '#bots', title: 'Scheduled Bots & upkeep', text: 'Nightly self-repair, repo hygiene Hunts, backup drills, and morning digests on your schedule.' },
        { icon: 'check', href: '#bots', title: 'Before & after Action checks', text: 'Run a Workflow before any Production deploy; failures refuse the deploy or ask a person.' },
        { icon: 'browser', href: '#loop', title: 'Live PR previews', text: 'Try the change at its own URL when the PR matches your repository’s preview rules.' },
        { icon: 'rocket', href: '#ship', title: 'Describe your app → preview → ship', text: 'An agent builds your app, checks its preview health, and waits for you to approve Production.' },
        { icon: 'database', href: '#ship', title: 'One-step rollback', text: 'Return any Environment to an earlier deployment straight from History.' },
        { icon: 'plan', href: '#factory-tools', title: `${WORKFLOW_STARTERS.length} Workflow starters & ${BUILTIN_WORKFLOW_COUNT} built-ins`, text: 'Start from working recipes for overnight queues, incident fixes, self-repair, and PR reviews.' },
        { icon: 'workflow', href: '#factory-tools', title: 'Automate from any live event', text: 'Click "Automate this…" on a real event in the feed, build a trigger, and test it in place.' },
        { icon: 'chat', href: '#factory-tools', title: 'Encrypted Task & Internal comments', text: 'Discuss Tasks privately with your team, or keep @agent replies internal on public GitHub issues.' },
        { icon: 'terminal', href: '#under-the-hood', title: 'CLI, SDK and scoped tokens', text: 'Drive the whole factory from GitHub Actions, your terminal, or an automation-scoped API token.' },
      ],
    },

    {
      type: 'tabs',
      id: 'ship',
      eyebrow: 'From pull request to Production',
      title: 'Try a preview, set Production approvals, and roll back from History',
      lede: 'The deploy half of the factory runs on your own servers and cloud accounts, with the same approval gates.',
      railLabel: 'Deploy and ship',
      items: [
        {
          id: 'approve-production',
          label: 'Approve Production deploys',
          icon: 'lock',
          title: 'Approve Production deploys',
          text: 'Non-Production environments can deploy automatically on push. Production asks by default, with advance approval available for a specific trigger or scoped CI access.',
          pic: {
            lab: 'deployments/agent-deploy-noid',
            size: LAB,
            crop: [970, 910, 1540, 680],
            alt: 'Publish main to Production approval card showing the commit, target environment, secret names only, and Deny or Allow once controls.',
          },
        },
        {
          id: 'describe-app',
          label: 'Describe your app',
          icon: 'rocket',
          title: 'Describe your app',
          text: 'Tell an agent what you want to deploy. It builds the app, brings up a preview Environment, checks its health, and leaves Production for your final click.',
          pic: {
            lab: 'deployments/newapp-building',
            size: LAB,
            alt: 'Agent building a described app and bringing up a healthy preview Environment before asking for Production approval.',
          },
        },
        {
          id: 'rollback',
          label: 'One-step rollback',
          icon: 'clock',
          title: 'One-step rollback',
          text: 'Something looks wrong after release? Open deployment History and return the Environment to any earlier verified version in one step.',
          pic: {
            lab: 'deployments/d2d-history',
            size: LAB,
            alt: 'Deployment History showing verified past releases with one-step rollback to an earlier version.',
          },
        },
      ],
    },

    {
      type: 'tabs',
      id: 'factory-tools',
      eyebrow: 'Built for daily factory ops',
      title: 'Starters, live event triggers, private Task threads, and sandboxes',
      lede: 'Every building block you need to wire up recurring loops and keep your team in sync.',
      railLabel: 'Factory tools',
      items: [
        {
          id: 'starters',
          label: `${WORKFLOW_STARTERS.length} starters & ${BUILTIN_WORKFLOW_COUNT} built-ins`,
          icon: 'plan',
          title: `${WORKFLOW_STARTERS.length} starters & ${BUILTIN_WORKFLOW_COUNT} built-ins`,
          text: `Start from ${BUILTIN_WORKFLOW_COUNT} built-in Workflows and ${WORKFLOW_STARTERS.length} ready-made starters, including Work a labelled queue, Fix an incident, Daily self-repair, Repo hygiene sweep, Deploy on push, and Restore drill.`,
          pic: {
            r11: 'software-factory/starters',
            size: [2880, 1760],
            alt: 'New workflow menu opened to From an example showing Work a labelled queue, Fix an incident, Daily self-repair, Repo hygiene sweep, and Review a newly opened pull request.',
          },
        },
        {
          id: 'live-event',
          label: 'Automate from a live event',
          icon: 'workflow',
          title: 'Automate from a live event',
          text: 'Open the live Events feed, click "Automate this…" on any real push, alert, backup, or Action, configure a trigger, and test it in place.',
          pic: {
            r11: 'workflows/actrig-before',
            size: [2880, 2160],
            crop: [904, 80, 1736, 1736],
            alt: 'Before an Action trigger card configured for Deploy an app on Production, with Wait for its result and Refuse or Let a person approve on failure.',
          },
        },
        {
          id: 'task-internal',
          label: 'Task & Internal comments',
          icon: 'chat',
          title: 'Task & Internal comments',
          text: 'Every Task has an end-to-end encrypted comment thread scoped to its exact grants. On public GitHub and Linear issues, flip the Internal switch so @agent replies stay in Happier, and add a step that comments on the GitHub issue when you want one summary published back to it.',
          pic: {
            r11: 'software-factory/task-internal',
            size: [2880, 1840],
            alt: 'GitHub issue #903 in PRs & Issues with the Internal switch turned on so @Claude replies stay private to Checkout team and never post to GitHub.',
          },
        },
        {
          id: 'sandboxes',
          label: 'Sandboxes & machines',
          icon: 'machines',
          title: 'Sandboxes & machines',
          text: 'Run each Workflow on your own macOS, Linux, or Windows machine, or isolate it in a Lima VM, a container, Docker Sandboxes, or a cloud sandbox on Hetzner, DigitalOcean, Daytona, E2B and the other machine providers.',
          pic: {
            lab: 'machines/isolation-page',
            size: [2880, 1892],
            crop: [716, 250, 1740, 1576],
            alt: 'Machine Security Isolation settings choosing local machines and isolated sandboxes for sessions and Workflows.',
          },
        },
        {
          id: 'phone',
          label: 'Approve from your phone',
          icon: 'devices',
          title: 'Approve from your phone',
          text: 'Review waiting questions, inspect diffs, approve Production deploys, or pause a Bot from your phone, desktop notch, or Live Activity.',
          pic: {
            phone: 'workflow-run.hero-phone',
            alt: 'Happier mobile app tracking a multi-agent Workflow run with approvals ready from your phone.',
          },
        },
        {
          id: 'self-repair',
          label: 'Daily self-repair',
          icon: 'pulse',
          title: 'Daily self-repair',
          text: 'Turn on the Daily self-repair starter so failed overnight runs automatically become Tasks for triage, keeping the factory healthy without silent failures.',
          pic: {
            r11: 'software-factory/task-detail',
            size: [2880, 1840],
            alt: 'Task detail view showing a completed handoff report from Nightly fixes with checks, PR #2490, screenshots, preview URL, and Open in Reviews.',
          },
        },
        {
          id: 'boards-worktrees',
          label: 'Boards, worktrees & artifacts',
          icon: 'plan',
          title: 'Organize parallel work with Work Boards, Git worktrees, and Artifacts.',
          text: 'Track every active session, Task, and pull request on visual Work Boards and Session Boards. Separate Git worktrees can use their own dev-server ports. Save plans, specs and handoff reports as shareable Artifacts.',
          pic: {
            r11: 'agents/work-W2-top',
            size: [2880, 1840],
            crop: [700, 64, 2100, 1776],
            alt: 'Work Board showing parallel worker sessions in isolated Git worktrees, goal progress, and waiting questions in Needs you.',
          },
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'More across the factory',
      title: 'Every control you need when the factory is running at scale',
      items: [
        { icon: 'factory', href: '#factory-tools', title: 'Work Boards', text: 'View Needs you, Running now, Machines, and Sessions on one live board.' },
        { icon: 'clock', href: '/features/workflows', title: 'Time-zone schedules', text: 'One-time, interval, or cron schedules; missed one-time runs never fire late.' },
        { icon: 'pointer', href: '/features/workflows#everything-else', title: 'Signed webhook triggers', text: 'Start Runs from signed GitHub deliveries, rotate the secret and replay a dead letter, or choose Poll for changes when no event may be missed.' },
        { icon: 'sessions', href: '/features/workflows', title: 'Turn-finished triggers', text: 'Chain follow-up steps automatically when a Session turn finishes.' },
        { icon: 'workflow', href: '/features/workflows', title: 'Info › Automations & Coming up', text: 'Inspect every scheduled and triggered job tied to a Session in one place.' },
        { icon: 'server', href: '/features/servers', title: 'Server & database events', text: 'Trigger Workflows on failed backups, machine pressure, or offline hosts.' },
        { icon: 'team', href: '/features/workflows', title: 'Roles for this run', text: 'Swap the agent or model for one run without editing the saved Workflow.' },
        { icon: 'branch', href: '/features/workflows', title: 'Multiple pausable triggers', text: 'Attach several triggers to one Workflow and pause each one independently.' },
        { icon: 'check', href: '/features/agents', title: 'Approval reviewer', text: 'Let a dedicated reviewer check routine permission prompts against your rules.' },
        { icon: 'file', href: '/features/reviews', title: 'Repo review rules', text: 'Commit .happier/review-rules.json so every PR review enforces team standards.' },
        { icon: 'search', href: '/features/reviews', title: 'Scheduled repo Hunts', text: 'Run deep codebase audits overnight and turn findings into Tasks.' },
        { icon: 'pulse', href: '/features/servers', title: 'Telemetry to automation', text: 'Turn a live production telemetry finding straight into an automated fix loop.' },
        { icon: 'database', href: '/features/servers', title: 'Backups & restore drills', text: 'Schedule nightly database backups and automated restore drills.' },
        { icon: 'lock', href: '/features/issues', title: 'Security findings queue', text: 'Pull GitHub Dependabot and code-scanning alerts into the same triage queue.' },
        { icon: 'chat', href: '/features/channels', title: 'Chat-triggered runs', text: 'Start a Workflow run from Slack, Discord, or Telegram with allowed-sender checks.' },
        { icon: 'cube', href: '/features/extensibility', title: 'Extend the factory', text: 'Add your own Actions, triggers, and review steps with plugins and the public SDK.' },
        { icon: 'terminal', href: '/features/cli-sdk', title: 'Drive it from the CLI & SDK', text: 'Create Tasks, start runs, and read results from scripts and CI.' },
        { icon: 'sessions', href: '/features/sessions', title: 'Open the work behind any Task', text: 'Each Task is claimed by one Session or Run. Open it to read, steer or take over; comments and results stay with the Task across attempts.' },
        { icon: 'terminal', href: '/features/actions', title: 'One Action catalog', text: 'The same Actions back buttons, agents, MCP, the CLI and Voice, wherever each one is offered, under one approval rule.' },
        { icon: 'workflow', href: '/features/workflows#in-session', title: 'One-off multi-stage Workflows', text: 'Ask a session to run a short Workflow of subagents, such as build, test and report, then watch it finish.' },
        { icon: 'key', href: '/features/secrets#connected', title: 'Connected Services and failover pools', text: 'Keep every subscription and key in one encrypted place, and move to the next account with quota left before one hits its limit.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      eyebrow: 'Under the hood',
      title: 'Scriptable CLI, stable JSON, end-to-end encryption, and your hardware',
      rows: [
        {
          title: 'CLI, CI, and scoped triggers',
          claim: 'Start, rejoin, and wait on factory runs from GitHub Actions, your terminal, or your backend, with idempotency keys and automation-scoped tokens.',
          body: 'Start, rejoin, and wait on factory runs from GitHub Actions, your terminal, or your backend, with idempotency keys and automation-scoped tokens.',
          specs: [
            ['CLI', '<code>happier workflow run start --run-id</code> · <code>automation run</code> · <code>watch-pr</code>'],
            ['Scoped API', '<code>POST /v1/actions/workflow.trigger.run_now</code> (<code>automationIds</code>)'],
            ['Reviews', '<code>happier session review start &lt;id&gt; --engines ...</code>'],
            ['Wait', '<code>happier wait</code> on any run, session, or action'],
          ],
          code: {
            title: 'Terminal · CI & scoped triggers',
            copy: CLI_COPY,
            html: `<span class="c-dim"># Start or rejoin a factory Workflow from CI</span>
<span class="c-sun">$</span> happier workflow run start \\
    --run-id "$HAPPIER_RUN_ID" \\
    --source-json '{"kind":"repo","workflow":"repo:.happier/workflows/factory.yaml"}' \\
    --machine-id "$HAPPIER_MACHINE_ID" \\
    --project-directory "$HAPPIER_PROJECT_DIRECTORY" --json

<span class="c-dim"># Watch a PR once when CI fails or a reviewer comments</span>
<span class="c-sun">$</span> happier automation watch-pr --on ciFailed --once --json`,
          },
          cap: 'CI and terminal runs follow the exact same auditable Run you watch in Happier.',
        },
        {
          title: 'Versioned JSON & Task Actions',
          claim: 'Export any Workflow as versioned JSON to keep in Git, and manage the Ready queue from scripts or agents with version-checked claims.',
          body: 'Export any Workflow as versioned JSON to keep in Git, and manage the Ready queue from scripts or agents with version-checked claims.',
          specs: [
            ['Format', '<code>kind: "happier.workflow", version: 1</code>'],
            ['Git sync', '<code>happier workflow definition import | export</code>'],
            ['Tasks CLI', '<code>happier tasks internal list --ready</code> · <code>transition --claim-json</code>'],
            ['Action catalog', `${SURFACE_COUNTS.ui.toLocaleString('en-US')} Actions in the app, with the same catalog on CLI, MCP, agent, and Voice`],
          ],
          code: {
            title: 'Terminal · Ready queue & JSON export',
            copy: TASKS_COPY,
            html: `<span class="c-dim"># Export a Workflow as versioned JSON for Git</span>
<span class="c-sun">$</span> happier workflow definition export wf_queue .happier/workflows/queue.json

<span class="c-dim"># List claimable Tasks and win a version-checked claim</span>
<span class="c-sun">$</span> happier tasks internal list --ready --json
<span class="c-sun">$</span> happier tasks internal transition tsk_412 \\
    --claim-json '{"expectedVersion":3}' --json`,
          },
          cap: 'Versioned JSON definitions and version-checked Task claims work identically from UI, CLI, and agents.',
        },
        {
          title: 'End-to-end encrypted & authority-capped',
          claim: 'Workflow definitions, inputs, results, Task comments, and transcripts stay end-to-end encrypted. Agent-authored Workflows can never exceed their author\'s authority.',
          body: 'Workflow definitions, inputs, results, Task comments, and transcripts stay end-to-end encrypted. Agent-authored Workflows can never exceed their author\'s authority.',
          specs: [
            ['Encryption', 'E2EE definitions, runs, Task threads, and memory'],
            ['Authority cap', 'Agent-authored Workflows cannot exceed their author’s authority'],
            ['Team SSO', 'Restricted Teams block unattended runs until you sign in and start them yourself'],
            ['Approvals', 'Shared Team, Group, and project approval profiles'],
          ],
          pic: {
            lab: 'workflows/rsheet-R1',
            size: LAB,
            crop: [1840, 0, 1040, 1180],
            alt: 'A Workflow step held for human review with explicit approve, edit, and regenerate controls.',
          },
          cap: 'End-to-end encrypted runs with person-only approvals and strict authority ceilings.',
        },
        {
          title: 'Bring your own models & self-host the Home',
          claim: 'Use your own Claude, Codex, Antigravity, OpenCode, or local model subscriptions with zero token markup, on Happier Cloud or your own self-hosted server.',
          body: 'Use your own Claude, Codex, Antigravity, OpenCode, or local model subscriptions with zero token markup, on Happier Cloud or your own self-hosted server.',
          specs: [
            ['Compute', 'macOS, Linux, Windows, Lima, Docker, Lume &amp; cloud sandboxes'],
            ['Self-host', '<code>happier home create --ssh user@host</code> · <code>backup</code> · <code>relocate</code>'],
            ['Deploy CLI', '<code>happier deployments deploy | promote | rollback</code>'],
            ['License', 'MIT open source'],
          ],
          pic: {
            lab: 'machines/isolation-page',
            size: [2880, 1892],
            crop: [716, 250, 1740, 1576],
            alt: 'Machine isolation settings routing interactive sessions and Workflows to your own machines and sandboxes.',
          },
          cap: 'Your own hardware, subscriptions, and self-hosted Home.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about the Software Factory',
      items: [
        [
          'What if I don’t know how to prove a goal?',
          'Write it in plain words. The agent proposes a check it can run, such as a test, a measurement or a review by another agent, and you change it before saving. Until something has been checked, the goal says “Not checked”, not “Done”.',
        ],
        [
          'What does a job cost, and can I stop it?',
          'The proposal names the accounts that pay and how much of their limit is left. Hold a Task or the whole job so nothing new starts, or stop what is running. What agents already finished stays where it is.',
        ],
        [
          'What stops two agents from working on the same issue?',
          'Tasks › Ready uses a version-checked claim. If two agents try to take the same Task at once, one wins and the other gets a clean conflict, so two agents never overwrite each other\'s work.',
        ],
        [
          'Which coding agents can run in the Software Factory?',
          'Claude Code, Codex, Antigravity, OpenCode, and any ACP-compatible CLI, alongside independent review engines like CodeRabbit, DeepSec, RoboRev, and Clawpatch. You can mix models across planning, building, and reviewing.',
        ],
        [
          'Do overnight runs merge PRs or deploy to Production without asking?',
          'Fix an incident and PR Auto-fix leave the merge to you. GitHub can finish a merge you already requested for that PR. Production asks by default, and you can approve a specific trigger or CI grant in advance.',
        ],
        [
          'What happens if an agent\'s machine goes offline mid-task?',
          'Questions never drop a claim, but if a run terminates or its host is lost, Happier releases the claim cleanly while keeping the existing branch and report so another agent or teammate can pick up where it left off.',
        ],
        [
          'Can I stop every automation at once during an incident?',
          'Yes. Open Runs "Now" and press Pause all. Every Bot stops accepting new schedules, triggers, Channel messages, and child spawns while active work finishes. Skipped triggers are logged as skipped and are never replayed in a flood when you resume.',
        ],
        [
          'Where do agent questions go while I am asleep?',
          'Worker questions go to their lead agent first. If a question still needs a person, the run parks, releases its machine slot so other work keeps moving, and waits at the top of Runs "Now" and your Inbox until you answer.',
        ],
        [
          'How does Happier keep public issues and PRs from injecting prompts?',
          'External issue titles, comments, and stack traces enter as quoted, untrusted evidence rather than instructions. Pull requests from people outside your team wait for your approval before any workspace is set up, and PR comment triggers admit only repository writers.',
        ],
        [
          'How is this different from stitching together cron jobs and bash scripts?',
          'Every Workflow step is typed (Agent, Action, Run a workflow, or Wait for you), with parallel lanes, repair branches, approval checkpoints, versioned JSON, and full E2EE. You can inspect, pause, resume, or replay any step without digging through raw CI logs.',
        ],
        [
          'Where do production errors come from?',
          'Connect Sentry, PostHog, GitHub issues and security alerts, Linear, Jira, or Happier\'s own exception capture (OpenTelemetry exceptions and browser errors). Every signal can open a linked Task and trigger a fix Workflow.',
        ],
        [
          'Where does my code run? Does Happier host my repos?',
          'Your code stays on your own macOS, Linux, or Windows machines, or in sandboxes on your own cloud accounts. Happier coordinates encrypted runs and approvals without ever reading your source code or secrets.',
        ],
        [
          'Can we version our factory Workflows in Git and trigger them from CI?',
          'Yes. Export any Workflow to versioned JSON, commit it to your repository, and trigger it from GitHub Actions with <code>happier workflow run start --run-id</code> so retries rejoin the same run cleanly.',
        ],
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
