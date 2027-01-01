// PRs & Issues: pull requests, tickets and errors from many places in one inbox, sorted by who acts next, handed to an agent with one press, and
// followed until they are merged. Live scenes (../scenes/issues) open the chapters, one familiar thing each; what else is true stands under them.
//
// Truth sources: built-in Actions from packages/plugins/triage/src/settings/actions.ts (Ask drafts; Fix takes the issue's Task and starts; Investigate and Explain this PR send;
// Review prepares the pull request's head; Orchestrate this is offered on issues); bulk strings from ui/list/BulkActionBar.tsx; the evidence that
// may be attached from definition.ts (insert confirmation); watch modes from triage prWatch strings and docs code/pull-requests (Account default
// Notify, three fixing rounds, no force-push or merge); a local run is `act` on your Machine and never clears CI; Sentry confirmations from
// packages/plugins/sentry/src/accountActions.ts; CLI ids from the bundled Action help.
// #organise and #shipped: .project/plans/2026-12-27-agents-at-work/05 (U1, U2) with design/many-agents.md and design/issue-to-shipped.md.
// Captures: r11/media/issues, 2x exports (2880x1800 desk, 780x1688 phone) of LAB:prs-and-issues c7-merged, c8-alert and t1-tasks.
import { CODE_HOSTS, ERROR_SOURCES, TRACKERS, wallOf } from '../engines/works-with.js';
import { facts } from '../scenes/markup.js';
import { bellLink } from '../scenes/tell-me-when/count.js';
import * as bike from '../scenes/issues/bike.js';
import * as coffee from '../scenes/issues/coffee.js';
import * as dandelion from '../scenes/issues/dandelion.js';
import * as flock from '../scenes/issues/flock.js';
import * as giraffe from '../scenes/issues/giraffe.js';
import * as hopscotch from '../scenes/issues/hopscotch.js';
import * as jigsaw from '../scenes/issues/jigsaw.js';
import * as remote from '../scenes/issues/remote.js';
import * as sieve from '../scenes/issues/sieve.js';
import * as siesta from '../scenes/issues/siesta.js';
import * as tubes from '../scenes/issues/tubes.js';

const DESK = [2880, 1800];
const PHONE = [780, 1688];
const LIST = { r11: 'issues/list', size: DESK };
const DETAIL = { r11: 'issues/detail-error', size: DESK };

const more = (href, title, text, icon) => ({ icon, href, title, text });
const EXTRAS = [
  more('/features/agents#everything-else', 'Search and Cmd-K', 'Find any entry from the page or Universal Search.', 'search'),
  more('#more', 'Home widgets', '“New for you” and “My tasks” on Home.', 'apps'),
  more('/features/servers', 'Investigate deploys and runs', '“Fix this deploy” and “Investigate this Run” from the Inbox.', 'rocket'),
  more('/features/reviews', 'Review requests in Inbox', 'Who asked, cleared when the PR closes.', 'bell'),
  more('/features/reviews', 'Reviews and published summaries', 'Preview, then publish to GitHub or GitLab.', 'review'),
  more('/features/workflows', 'Workflows that start on repo events', 'Issue labelled, PR opened, Sentry issue.', 'workflow'),
  more('/features/software-factory', 'Ready lists and agent queues', 'Take, Ready for review, complete on merge.', 'factory'),
  more('/features/channels', 'Talk through GitHub comments', 'Steer an agent from the issue thread.', 'channels'),
  more('/features/agents#orchestrate', 'Orchestrator sessions', 'Plan with a panel, then Approve and start.', 'subagents'),
  more('/features/agents#session-tools', 'PRs from your sessions', 'Create, check out and link PRs.', 'branch'),
  more('/features/files', 'GitHub PR files and Viewed marks', 'Review long PRs in Happier.', 'file'),
  more('#sources-wall', 'Write your own source', 'A plugin adds any tracker.', 'cube'),
  more('/features/teams', 'Shared Happier tasks', 'Share a task to view or edit, end-to-end encrypted.', 'team'),
  more('/features/ci-releases', 'Runs, logs and releases', 'Read a failed job, run it again and publish the release.', 'pulse'),
  more('/features/tasks', 'Plans with many tasks', 'See what can start, what waits and who has it.', 'plan'),
  more('#pr-watch', 'CI, releases and PR watch', 'See why Merge is blocked and let the session that opened a PR see it through CI.', 'clock'),
];

export default {
  docs: 'https://docs.happier.dev/code/prs-and-issues',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'PRs, issues, errors.<br>Rounded up for you.',
    lede: 'Pull requests, Linear and Jira tickets, and production errors come together in one inbox that tells you why each one needs you. Hand any of them to an agent with one press.',
    scene: flock.html,
    mount: flock.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'sources-wall',
      label: '4 Git forges · 2 issue trackers · 3 error sources · your own plugins',
      items: [
        ...wallOf([...CODE_HOSTS, ...TRACKERS, ...ERROR_SOURCES], { notes: true }),
        { icon: 'pulse', label: 'Happier exceptions', note: 'built in' },
        { icon: 'check', label: 'Happier tasks', note: 'built in' },
        { icon: 'cube', label: 'Your own source', note: 'plugin SDK' },
      ],
    },

    {
      type: 'spotlights',
      id: 'reasons',
      label: 'Why each entry is there',
      items: [
        {
          id: 'why-it-is-here',
          wide: true,
          title: 'It tells you why.',
          text: 'One unified inbox across GitHub, GitLab, Linear, Jira, Sentry, PostHog, and built-in exceptions. Every entry gives its reason, and whoever acts next decides where it stands.',
          points: [
            '<b>Needs you.</b> Review requested, Assigned to you, Mentioned, Escalating, Ready to merge.',
            '<b>With an agent.</b> Somebody is on it already: who, on which machine, and whether they are done.',
            '<b>In review.</b> Someone else reads it, so it can wait.',
          ],
          pic: { ...LIST, crop: [508, 0, 2372, 1088], narrow: { ...DETAIL, crop: [507, 122, 877, 946], alt: 'The list on a narrow screen: pull requests, a Sentry error and a GitLab merge request, each with its reason: Review requested, Codex needs you, Escalating, Ready to merge, Mentioned, Assigned to you.' }, alt: 'Happier PRs & Issues list: GitHub pull requests with review requested and checks passed, a live Claude Code review of #2481, Codex waiting on #2476, an escalating Sentry TypeError affecting 318 users that Antigravity has ready for review, a GitLab merge request, and an issue an agent is already working on.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'handoff',
      title: 'One press,<br>and an agent has it all.',
      lede: 'Pick a pull request, an issue, an error or a security finding, then an Action. The session opens beside it with the full evidence attached.',
      html: tubes.html + facts([
        ['Every Action says what it does', '<b>Fix</b>, <b>Investigate</b> and <b>Explain this PR</b> start right away. <b>Ask</b> writes a draft and waits for your Send. <b>Orchestrate this</b> opens New Session with the issue attached. The menu lists what this entry can do, your own Actions included.'],
        ['Explain it, or review it', 'Explain this PR reads the diff, the description and the comments without a checkout, so your files stay as they are. Review checks out the exact head in its own worktree, read-only. <a href="/features/reviews#decide-fix">What happens with the findings</a>'],
        ['Nobody fixes it twice', 'Fix takes the issue’s task before anything is sent. If somebody has it already, you see who, and nothing goes out. <a href="/features/tasks#issues">From an issue to done</a>'],
        ['The agent you choose', 'Claude Code, Codex, Antigravity or another one, from your preset. A big issue can go to several at once. <a href="/features/workflows">How multi-agent runs work</a>'],
      ]),
      mount: tubes.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'explain-evidence',
      title: 'All about the crash.<br>Nothing about the person.',
      lede: 'Choose the evidence your agent gets. Names, emails and IP addresses never reach it.',
      html: sieve.html + facts([
        ['The occurrence you pick', 'The agent gets that one, not whichever event came last.'],
        ['What goes along', 'Title, stack frames, the source lines around them, breadcrumbs and allowed tags. You see the list before you add it, and nothing is sent until you press Send.'],
        ['What never does', 'User fields, frame local variables and raw request data are excluded.'],
        ['Only you may look', '<b>Show event user details</b> asks first, then shows them on your screen. The agent still never receives them.'],
      ]),
      mount: sieve.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'custom-actions',
      title: 'Exactly how you like it.<br>At one press.',
      lede: 'Save how issues get fixed as an Action of your own, with your prompt and your agent. Then run it on a whole backlog.',
      html: coffee.html + facts([
        ['It sits next to Ask and Fix', 'On every entry you offer it on: pull requests, issues, error groups, deploys or Workflow Runs. Pressing it opens a session with the entry attached.'],
        ['Yours to set', 'A prompt from your Prompt Library, a preset with its agent, what it needs to run, and whether it waits in the composer or sends straight away. <a href="/features/actions#your-actions">Make one, step by step</a>'],
        ['One after the other', 'Select several and run it as a session each, in a folder of their own, or as one session for all. With <a href="/features/reviews#cards">Review after each turn</a> on, every turn is reviewed before fixes come back to you.'],
        ['Or without a press', 'Label GitHub issues <code>agent-ok</code>, and your <a href="/features/software-factory">software factory</a> Workflow takes each one to a pull request. Or let work <a href="/features/software-factory#assigned">start when an issue is given to you</a>.'],
      ]),
      mount: coffee.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'bulk',
      title: 'Take a deep breath.<br>Then clear the backlog.',
      lede: 'Select Sentry alerts, GitHub issues and Linear tickets together, and start on all of them in one move.',
      html: dandelion.html + facts([
        ['You see each one start', '“Starting 2 of 12…”. Press Stop, and what had not started is left alone. <a href="/use-cases/open-source-maintainer">A maintainer’s day</a>'],
        ['Honest when it’s unclear', 'If Happier could not confirm that one started, it says so and offers Try again. It never counts it as done.'],
        ['Only what’s free', 'An issue somebody already has stays where it is, and so does an entry your Action isn’t offered on. The reason stands beside it.'],
        ['Which one goes first?', 'Turn them into Tasks and put them in order, so each one knows what it waits for. <a href="/features/tasks#order">Put Tasks in order</a>'],
      ]),
      mount: dandelion.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'organise',
      title: 'Twelve issues.<br>Three real problems.',
      lede: 'Select them and let one agent organise the work. What is about the same thing goes together, and a question just gets its answer.',
      html: siesta.html + facts([
        ['No list to write', 'What you selected are the pieces, from the first moment. Nobody types a plan, and no extra Task is made for it.'],
        ['You see the split first', 'How many agents, how many at once, on which computers, and whether each fix gets a pull request of its own. Change any of it, also while they work.'],
        ['Fewer agents than issues', 'Say 214 open issues turn out to be 61 problems: 23 need an answer, 38 a fix. Then 38 agents are plenty, twelve at a time. <a href="/features/agent-swarms#room">As many as your computers carry</a>'],
        ['Findings, too', 'What a <a href="/features/reviews">review</a> found can be organised the same way.'],
      ]),
      mount: siesta.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'error-to-fix',
      title: 'Where does it hurt?',
      lede: 'From production alert to confirmed resolution. An agent goes down the stack trace until it finds the spot, and the fix stays with the error.',
      html: giraffe.html + facts([
        ['It comes in once', 'A watched alert becomes one Inbox item when it escalates, however often it fires after that. ' + bellLink('No answer for two days? Hear that, too', '#lists') + '.'],
        ['The whole story in one place', 'The cause, the session, the fix PR and its checks stay on the error that started them.'],
        ['Back to where it came from', 'Once the fix ships, Resolve asks you first, then changes the issue in Sentry.'],
        ['“Not a bug” is an answer, too', 'If the agent finds nothing to fix, you get the reason and a comment that is ready to send.'],
      ]),
      mount: giraffe.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'pr-watch',
      title: 'It doesn’t let go<br>after the pull request.',
      lede: 'The session that opened a pull request can see it through CI. You choose how far it goes when something fails.',
      html: bike.html + facts([
        ['It asks once', 'When a session opens a pull request, Happier asks whether to watch it. The default is Notify. Failed checks and review comments then arrive in that session.'],
        ['Three rounds, then you', 'After three fix rounds it stops and asks you.'],
        ['Never on its own', 'It never force-pushes and never merges. Every push and reply shows in the session, and replies on the pull request are labelled as coming from the agent.'],
        ['When it’s merged', 'Watching stops, the link stays. If you like, the session is archived too, but only when it’s idle and nothing is waiting on you. All of it runs on the Machine that holds the checkout.'],
      ]),
      mount: bike.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'merge-readiness',
      title: 'Why won’t it merge?',
      lede: 'Every requirement stands beside Merge with its reason. When a required check fails, run that exact GitHub Actions job on your own machine first.',
      html: jigsaw.html + facts([
        ['Each reason by name', 'Required checks, reviews and conflicts are listed one by one. An optional check that failed stays in sight, but doesn’t block Merge.'],
        ['The same job, at home', 'Reproduce locally runs it with <code>act</code> in a Linux container on your Machine, from your current checkout. An agent gets the output and fixes it.'],
        ['A hint, not proof', 'It isn’t GitHub’s runner, so a local pass never clears CI. Merge waits for GitHub.'],
      ]),
      mount: jigsaw.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'shipped',
      title: 'Is it live?<br>One line knows.',
      lede: 'Reviewed, merged, deployed, issue closed. Each step appears once it has really happened, and merging is your yes.',
      html: hopscotch.html + facts([
        ['What was tried stands beside it', 'Before and now, and the cases somebody really ran: 212 of 214 work, and the two that don’t come first.'],
        ['No empty steps', 'If no deployment is known, none is shown. A library simply has a shorter line.'],
        ['Merged on GitHub?', 'It counts here, too. If that left the issue open, you close it with one press. If your tracker closed it, you aren’t asked again.'],
        ['The way there', 'Follow the checks, read a red log and publish the release. <a href="/features/ci-releases">CI and releases</a>'],
      ]),
      mount: hopscotch.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'tasks',
      title: 'Four task lists.<br>One remote.',
      lede: 'Create, move and comment on Linear, Jira and GitHub tickets without switching tabs, right beside your pull requests.',
      html: remote.html + facts([
        ['All of them together', 'Linear, Jira Cloud, GitHub issues and built-in Happier tasks, in one list.'],
        ['From an error to a ticket', 'Create a linked ticket straight from a production error or a review finding.'],
        ['It asks before it writes', 'Edit fields, change the status or post a comment: you confirm each one first.'],
      ]),
      mount: remote.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Confirmed writes and security findings',
      items: [
        {
          id: 'source-writes',
          title: 'Nothing changes behind your back.',
          text: 'Resolve, assign or close at the source. Every write to Sentry, PostHog, Linear, Jira or GitHub shows you first what it will do.',
          points: [
            'Resolve or archive Sentry issues, suppress PostHog errors, and label or comment on GitHub',
            'See the exact scope and the permission it needs before you confirm',
            'If a call’s outcome is uncertain, Happier says so and never assumes it worked',
          ],
          pic: { r11: 'issues/archive-error', size: DESK, crop: [1396, 120, 1484, 1075], mcrop: [1712, 776, 842, 368], alt: 'Archive this Sentry issue forever? Sets this issue to Archived forever in Sentry. This does not discard incoming events. Requires event:write. Cancel and Archive.' },
        },
        {
          id: 'security-findings',
          title: 'Dismissed is not fixed.',
          text: 'Turn on GitHub security alerts, and Dependabot and code-scanning findings stand in the same inbox, with GitHub’s own open, fixed and dismissed states.',
          points: [
            'Jump to the Dependabot PR that exists already, or let an agent fix and test the upgrade',
            'Dismiss an alert on GitHub with a reason and a comment',
            'A dismissed alert never counts as a fix',
          ],
          pic: { r11: 'issues/alert-dismiss', size: DESK, crop: [1400, 150, 1480, 1200], mcrop: [1464, 702, 640, 328], alt: 'Dependabot alert #87, path-to-regexp outputs backtracking regular expressions, High severity, with Fix, Ask and Dismiss on GitHub open: five reasons, an optional comment shown on GitHub, and Dismiss alert.' },
        },
      ],
    },

    {
      type: 'tabs',
      id: 'more',
      title: 'On your phone.<br>In your sessions.',
      lede: 'Triage on the go, link work both ways, and keep large backlogs in views of your own.',
      items: [
        { id: 'phone', label: 'Triage on phone', icon: 'phone', title: 'Inspect alerts and dispatch agents from your phone.', text: 'Review incoming production errors, read full stack traces, and kick off an investigation session from anywhere.',
          points: [
            'Read escalating Sentry, PostHog, and native exception stack traces from iOS or Android',
            'Start an investigation on your desktop or VPS directly from the mobile detail view',
            'Follow linked fix PRs, check statuses, and root-cause summaries on the go',
          ],
          pic: { r11: 'issues/detailp-error', size: PHONE, alt: 'The Sentry TypeError on a phone: Escalating, the failing frame, 1.2k events and 318 users affected, Fix #2491 with all 6 checks passed, and Investigate with Claude.' } },
        { id: 'linked', label: 'Linked both ways', icon: 'sessions', title: 'Drag entries into sessions and see live status everywhere.', text: 'Drop any issue or alert onto a session; see linked tickets in the session sidebar and live agent progress right back on the ticket.',
          points: [
            'Drag any PR, ticket, or error straight into an active coding session',
            'See linked issues in the session sidebar and live agent progress right on the entry',
            'Approve tool prompts like Allow once or Always for this session from the entry’s Session tab',
          ],
          pic: { r11: 'issues/session-pr', size: DESK, crop: [1400, 150, 1480, 1500], alt: 'Pull request #2476 with its Session tab: Fix failing checks on #2476, Codex’s findings and edits, and its request to run the WebKit e2e tests, with Allow once, Always for this session and Deny.' } },
        { id: 'views', label: 'Views, Board & Actions', icon: 'bookmark', title: 'Save custom views, switch to Board, and tailor Actions.', text: 'Filter across all connected forges and trackers, switch between List and Board, and customize each Action’s prompt, profile, and draft-vs-send behavior.',
          points: [
            'Save custom filters and pins that sync end-to-end encrypted across every device',
            'Switch between List and Board views grouped by Needs you, With an agent, and In review',
            'Customize each Action’s prompt, preset, and draft-in-composer vs send behavior',
          ],
          pic: { r11: 'issues/board', size: DESK, crop: [504, 120, 1183, 1126], alt: 'PRs & Issues as a Board, the columns Needs you and With an agent: GitHub and Sentry cards with their reason, the agent on each and the machine it runs on. In review and Everything else follow to the right, with GitLab, PostHog and Azure DevOps cards.' } },
        { id: 'new-task', label: 'New task', icon: 'check', title: 'Put a task where it belongs.', text: 'New task opens with the place you used last: a Linear team, a Jira project, a GitHub repository, or your personal tasks in Happier.',
          points: [
            'View and manage Linear, Jira Cloud, GitHub issues, and built-in Happier tasks in one place',
            'Choose assignees from the GitHub repository while you create an issue',
            'Edit fields, transition statuses, and post comments with explicit confirmation first',
          ],
          pic: { r11: 'issues/tasks-create', size: DESK, crop: [1627, 80, 1160, 1480], alt: 'Tasks with New task open: where does it belong, with Checkout in Linear last used, Personal tasks in Happier, GitHub repositories, Linear teams and Jira projects, beside tasks from Linear, Jira, GitHub and Happier.' }, },
      ],
    },

    {
      type: 'gets',
      id: 'gets',
      title: 'Everything in PRs &amp;&nbsp;Issues.',
      lede: 'All you need to triage issues, PRs and production errors. Pick one to jump to how it works.',
      items: [
        // See
        { icon: 'issue', href: '#sources-wall', title: 'Every forge, tracker and error tool', text: 'GitHub, GitLab, Bitbucket, Azure DevOps, Linear, Jira, Sentry, PostHog and your own exceptions.' },
        { icon: 'bell', href: '#more', title: 'Sorted by who acts next', text: 'Needs you, With an agent, and In review, with each row saying why.' },
        { icon: 'bookmark', href: '#more', title: 'Views, pins and Board', text: 'Saved filters and pins on every device, as a list or a board.' },
        { icon: 'pulse', href: '#under-hood', title: 'Errors without a SaaS bill', text: 'Your apps’ exceptions, redacted at intake and grouped as issues.' },
        // Hand off
        { icon: 'agent', href: '#handoff', title: 'One press to the right agent', text: 'Ask, Fix, Investigate, Review or Explain, with the evidence attached.' },
        { icon: 'subagents', href: '#bulk', title: 'Many entries at once', text: 'One session for all, a session each, or one draft with all of them.' },
        { icon: 'layers', href: '#organise', title: 'Many issues, one organised job', text: 'Issues about the same thing go to one agent, and questions get an answer.' },
        { icon: 'plan', href: '#handoff', title: 'Orchestrate a big issue', text: 'An Orchestrator plans it and splits it across agents.' },
        { icon: 'target', href: '#explain-evidence', title: 'Choose the evidence', text: 'Add the occurrence you pick; personal data never reaches the agent.' },
        { icon: 'workflow', href: '#custom-actions', title: 'Your own Actions', text: 'Saved prompts on your agent and profile, run on many entries at once.' },
        // Decide
        { icon: 'chat', href: '#handoff', title: 'Say more first', text: 'Ask waits for your Send, and you can add instructions to a Fix before it starts.' },
        { icon: 'review', href: '#handoff', title: 'Explain or review a PR', text: 'Understand it without a checkout, or review the exact head.' },
        { icon: 'lock', href: '#security-findings', title: 'Security findings', text: 'Dependabot and code scanning, dismissed or fixed honestly.' },
        // Act
        { icon: 'check', href: '#tasks', title: 'Tickets without the tracker', text: 'Create, edit, move and comment on Linear, Jira and GitHub issues.' },
        { icon: 'pointer', href: '#source-writes', title: 'Resolve at the source', text: 'Resolve, archive, suppress or assign, each write confirmed.' },
        { icon: 'branch', href: '#error-to-fix', title: 'Fix PR linked to the alert', text: 'The fix and its checks stay on the error that started it.' },
        { icon: 'rocket', href: '#shipped', title: 'From issue to shipped', text: 'Reviewed, merged, deployed, closed: one line that never guesses.' },
        // Automate and trust
        { icon: 'terminal', href: '#under-hood', title: 'Every operation is an Action', text: 'Agents, MCP and the CLI use the same operations you do.' },
        { icon: 'key', href: '#under-hood', title: 'Read live, sync encrypted', text: 'Provider data stays at its source; your setup syncs end-to-end encrypted.' },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'And everything around it.',
      items: EXTRAS,
    },

    {
      type: 'ledger',
      id: 'under-hood',
      title: 'Read live. Set up once.<br>Everything is an Action.',
      lede: 'Live source sync, an encrypted setup, and the same operations for the app, your agents and the command line.',
      rows: [
        {
          title: 'Sources and sync model',
          claim: 'Entries are read live from each source; nothing is mirrored into a Happier database.',
          body: 'Your reachable daemon reads PRs, issues and errors from their source on refresh, and each list says which sources are complete.',
          specs: [
            ['Forges', 'GitHub (github.com), GitLab Cloud &amp; self-managed, Bitbucket Cloud (PRs), Azure DevOps Services &amp; Server (PRs)'],
            ['Trackers', 'Linear and Jira Cloud: read, create, edit, transition, comment; GitHub issues; Happier tasks'],
            ['Stored in your Account (E2EE)', 'Native exceptions, Happier tasks, watch checkpoints'],
          ],
          pic: { ...DETAIL, crop: [507, 122, 877, 946], alt: 'The compact PRs & Issues list: 12 loaded, newest first, with GitHub pull requests, a Sentry error and a GitLab merge request, each with its reason to act.' },
          cap: 'GitHub, Sentry, and GitLab rows read live on refresh, each with its own reason to act.',
        },
        {
          title: 'Error intake',
          claim: 'Your apps’ exceptions and watched alerts arrive once, redacted at intake.',
          body: 'Native exceptions are redacted once at OTLP intake and grouped by message shape; watched Sentry and PostHog alerts reuse one Inbox item.',
          specs: [
            ['Intake', 'OTLP exceptions from your apps, secrets redacted once before storage or grouping'],
            ['Watches', 'Sentry &amp; PostHog every 300 s by default, one Inbox item per source + issue'],
            ['Regressions', 'Native exceptions return as <code>Regressed</code> in a new release'],
            ['Ownership', 'Assign native exceptions and link them to an existing tracker ticket'],
          ],
          code: {
            title: 'Error intake',
            html: `<span class="c-dim"># Your app → Happier, no external error tracker</span>
app ──OTLP──▶ Happier collector
  <span class="c-sun">redact</span>   secrets, once, before storage
  <span class="c-sun">group</span>    by message shape, not values

<span class="c-dim"># Watched Sentry / PostHog alert (default 300 s)</span>
  one Inbox item per source + issue
  waits for you unless an Action you configured starts it`,
          },
          cap: 'Redaction happens at intake, so no reader ever sees the raw secret.',
        },
        {
          title: 'Actions, CLI & webhooks',
          claim: 'Every triage operation is an Action for the app, agents, MCP and CLI.',
          body: 'Agents, MCP clients and scripts call the same Actions as the app; verified webhooks raise attention, and only your configured Actions auto-start work.',
          specs: [
            ['CLI', '<code>happier actions invoke happier.triage/actions/entries/list-v1</code> · <code>happier tasks internal create</code>'],
            ['Ready queue', '<code>happier tasks internal list --ready --json</code> · claim with <code>transition &lt;task-id&gt; --claim-json</code>'],
            ['Webhooks', 'Signed GitHub, GitLab, Bitbucket, and Azure DevOps webhooks'],
            ['Auto-start', 'Only through an Action you configured'],
          ],
          code: {
            title: 'happier · triage Actions',
            html: `<span class="c-sun">happier</span> actions invoke happier.triage/actions/entries/list-v1

<span class="c-sun">happier</span> tasks internal create \\
  --title "Default cart currency for v1 carts"

<span class="c-dim"># Same Actions as the app, agents and MCP</span>`,
          },
          cap: 'The operations you press in the app, callable from agents, MCP and the CLI.',
        },
        {
          title: 'Trust boundaries',
          claim: 'Settings sync end-to-end encrypted; provider tokens and content stay where they belong.',
          body: 'Sources, Views, pins, Session links and Actions sync encrypted; provider content stays at its source and CLI logins stay on the machine.',
          specs: [
            ['Synced (E2EE)', 'Configured sources, saved Views, pins, Session links, Action catalog'],
            ['Never stored', 'Provider PRs, issues and error bodies, read live'],
            ['Untrusted text', 'Titles, logs, advisories and comments quoted as evidence, never instructions'],
            ['Writes', 'Every outward write confirms first; agents need approval by default'],
          ],
          code: {
            title: 'Where each thing lives',
            html: `<span class="c-sun">Synced, end-to-end encrypted</span>
  configured sources · saved Views · pins
  Session links · Action catalog

<span class="c-sun">Stays at the source, read live</span>
  PRs · issues · error bodies

<span class="c-sun">Stays on the executing machine</span>
  gh CLI login`,
          },
          cap: 'The server relays encrypted settings and never holds provider content.',
        },
      ],
    },

    {
      type: 'faq',
      title: 'Questions about PRs &amp; Issues',
      items: [
        ['Which forges, trackers and error monitors work with Happier PRs &amp; Issues?', 'Happier 0.3 ships sources for <strong>GitHub</strong> (github.com: PRs, issues, and opt-in Dependabot and code-scanning alerts), <strong>GitLab</strong> (Cloud and self-managed), <strong>Bitbucket Cloud</strong> (pull requests only), <strong>Azure DevOps</strong> (Services and Server, pull requests only), <strong>Linear</strong>, <strong>Jira Cloud</strong>, <strong>Sentry</strong> (Cloud and self-hosted), <strong>PostHog</strong>, native <strong>Happier exceptions</strong> and built-in Happier tasks. Plugins can add more sources.'],
        ['How does an entry become an agent session?', 'Press an Action on any entry. <strong>Ask</strong> drafts a prompt in your composer until you press Send. <strong>Fix</strong> takes the issue’s task and starts, and <strong>Investigate</strong> and <strong>Explain this PR</strong> send right away. <strong>Review</strong> prepares the pull request’s exact head. <strong>Orchestrate this</strong> opens an editable draft with the issue attached, where you can choose a way of working before you send. You can run the session on an agent you use, such as Claude Code, Codex or Antigravity.'],
        ['Can errors be investigated automatically?', 'Yes, when you opt in. Watched Sentry and PostHog alerts check every 5 minutes by default and reuse one Inbox item per source and issue. They wait in your Inbox unless you configure an Action that starts a session on your chosen Machine and agent.'],
        ['Does Happier copy my GitHub, Linear, Jira or Sentry data?', 'No. Entries are read live from their source through your own machine running the Happier daemon. Only configured sources, pins, saved Views, Session links and Actions sync, end-to-end encrypted. Native exceptions and Happier tasks are stored in your Account, end-to-end encrypted.'],
        ['Can I act on many entries at once?', 'Yes. Select several entries and pick an Action, then choose <strong>One session for all</strong>, <strong>A session each</strong>, or <strong>Attach to New Session</strong> to put them all in one draft. With <strong>A session each</strong>, the new sessions stand together in one folder, as a list or a board. Nobody leads them. Later you can let one agent do that, and they keep their chats and their work. Progress shows as each one starts, you can stop it, and any start Happier could not confirm offers Try again.'],
        ['Can one agent sort many issues and hand them out?', 'Yes. Select them and let an agent organise it. It reads them, puts those about the same thing together, answers what only needs an answer and gives each fix to one agent, usually with a pull request of its own. You see the split and the number of agents first, and you can change both while they work.'],
        ['Can I create and update Linear, Jira or GitHub issues from Happier?', 'Yes. Tasks lists Linear, Jira, GitHub issues and Happier tasks beside your pull requests. Create a task where it belongs, edit, transition and comment from its detail, or make one from an error, linked to its origin. Every write confirms first.'],
        ['Can I delete a GitHub comment from Happier?', 'Yes. You can delete your own issue and pull request comments, including line-review replies. Happier asks you to confirm before deleting.'],
        ['Does Happier handle GitHub security alerts?', 'Yes, when you turn them on. Dependabot and code-scanning alerts show GitHub’s own open, fixed and dismissed state with their history. Dismiss with a reason or reopen, open the existing Dependabot PR, or hand the alert to your agent to fix. Dismissing hides a finding; it doesn’t fix it.'],
        ['Do I need Sentry or PostHog?', 'No. Happier collects OTLP exceptions from your apps, redacts secrets at intake, and groups them as native Happier exceptions with stack traces, occurrences and release versions. A resolved exception returns as <strong>Regressed</strong> when it recurs in a new release.'],
        ['Can I triage from my phone?', 'Yes. The iOS and Android apps show the full PRs &amp; Issues inbox, saved Views, pins and stack traces. Read an alert, start an investigation on your desktop or VPS, and read the root cause when it comes back.'],
        ['Can my agent or scripts use PRs &amp; Issues?', 'Yes. Every triage operation is an Action, so agents, MCP clients and the <code>happier</code> CLI list entries, create tasks and start the same Actions you press in the app, with the same confirmations.'],
      ],
    },
  ],

  close: {
    title: 'Turn every alert and ticket into shipped&nbsp;code.',
    text: 'Join the 0.3 alpha by email or with Discord for early access and <span style="white-space:nowrap">#0-3-alpha</span> on Discord.',
    gaTitle: 'Turn every alert and ticket into shipped&nbsp;code.',
    gaText: 'An open-source app. Connect GitHub with your existing gh login and hand your first issue to an agent in seconds.',
  },
};

