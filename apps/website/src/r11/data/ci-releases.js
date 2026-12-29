// CI and releases (/features/ci-releases): the GitHub Actions runs of a project, a red job on its way to an agent, a job tried at home, the deployment that waits for a
// yes, and the release. A live scene opens each chapter (../scenes/ci-releases). The truth: packages/plugins/scm-github/src/{actions,releases}, src/ui/{actions,releases},
// packages/forge-ci, and docs code/prs-and-issues ("The account for Actions and Releases", "Deployment Watch delivery"). Re-running keeps the commit; a fix is a new
// commit and so a new run. A local run is `act` on your Machine and never clears CI.
import { facts } from '../scenes/markup.js';
import * as garage from '../scenes/ci-releases/garage.js';
import * as hose from '../scenes/ci-releases/hose.js';
import * as paint from '../scenes/ci-releases/paint.js';
import * as postcard from '../scenes/ci-releases/postcard.js';
import * as ribbon from '../scenes/ci-releases/ribbon.js';
import * as speech from '../scenes/ci-releases/speech.js';
import * as stove from '../scenes/ci-releases/stove.js';

const scene = (id, title, lede, { html, mount }, list = []) => ({ type: 'custom', id, title, lede, html: html + (list.length ? facts(list) : ''), mount, bleed: true });

export default {
  docs: 'https://docs.happier.dev/code/prs-and-issues',

  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'One job failed.<br>One job runs again.',
    lede: 'Follow your GitHub Actions runs beside your agents, hand a red job over with its log, then write and publish the release. At your desk or from your phone.',
    scene: stove.html,
    mount: stove.mount,
  },

  sections: [
    scene('runs', 'Nobody has to<br>watch it dry.', 'Every GitHub Actions run of a project stands beside your sessions, with its jobs and a clock that ticks. One look, and you know.', paint, [
      ['Beside the work', 'Each session has a CI tab for exactly the commit you pushed. Earlier pushes stand below it, so an old green never passes for a new one.'],
      ['At the front of the project', 'A widget on the project’s page says how the default branch is doing, and which release is the latest.'],
      ['Not our workflows', 'A GitHub Actions workflow is a file in your repository that GitHub runs. A Happier workflow is a list of steps your agents work through. <a href="/features/workflows">Happier workflows</a>'],
    ]),

    {
      type: 'spotlights',
      id: 'runs-page',
      label: 'The Actions page of a project',
      items: [
        {
          id: 'one-list',
          wide: true,
          title: 'One list. It says what it wants.',
          text: 'What is running, what waits for you and what failed, with a word for each in its row. Open a run for its jobs, artifacts and attempts.',
          points: [
            '<strong>Filter</strong> by name, or show only what is active or what failed.',
            '<strong>Compare attempts</strong>: the first try stays there when a run goes again.',
            '<strong>Take artifacts with you</strong>: download traces, reports or a build to the device in your hand.',
          ],
          pic: { lab: 'ci-releases/runs', size: [2030, 1730], mcrop: [70, 794, 1090, 720], alt: 'The Actions page of the project rye-orders: A deployment is waiting for you, with Review; two runs in progress; today a run that failed in Unit tests, one cancelled, and one that timed out in the phone tests; earlier this week Release 1.3.0.' },
        },
      ],
    },

    scene('log', 'Straight to the kink.', 'A failed job opens at the step that went wrong, with the line marked. You don’t have to follow the whole hose.', hose, [
      ['Find it', 'Search the log, show only the steps that failed, and jump to the end. Long groups stay folded until you open them.'],
      ['Point at it', 'Copy a link to one line, copy the log, or download it.'],
      ['Notes in the margin', 'Annotations stand above the log, each with its file and line.'],
      ['While it runs', 'GitHub hands out a job’s log when the job is done. Until then you see its steps and how long each one takes.'],
    ]),

    scene('fix', 'It already heard<br>the noise.', 'Hand a red job to an agent, and everything that went wrong goes along. There is nothing left to describe.', garage, [
      ['You choose who repairs it', 'Which agent gets it, in which session, and whether it waits for your Send: that is your own saved Action. <a href="/features/issues">Actions on PRs and issues</a>'],
      ['It says what is missing', 'If a log has expired or can’t be read, the agent is told so. It isn’t left to guess.'],
      ['A log is not an order', 'Text from logs and annotations goes along as evidence, never as instructions.'],
    ]),

    {
      type: 'spotlights',
      id: 'rerun',
      label: 'Run it again, or fix it',
      items: [
        {
          id: 'session-ci',
          title: 'Bad luck or a bad line?',
          text: 'The network hiccuped: re-run what failed, at the same commit. The code was wrong: the agent’s fix goes up as a new commit, and GitHub starts a new run for it.',
          points: [
            '<strong>Re-run failed jobs</strong>, and the jobs that depend on them. Or one job, or all of them.',
            '<strong>Several at once</strong>: select the runs and re-run or cancel them together.',
            '<strong>Cancel a run</strong>. If it hangs, you can force it, and Happier tells you first that cleanup steps are skipped.',
          ],
          pic: { lab: 'ci-releases/rail', size: [786, 1224], alt: 'The CI tab of a session: pull request #224 with 1 failing check; for the latest push CI #4821 failed in Unit tests, expected 4.50 and received 4,50 in prices.test.ts line 42, with Fix in a session and Open log; two other workflows passed; three earlier pushes below.' },
        },
        {
          id: 'start',
          title: 'Start one by hand. With a real form.',
          text: 'A workflow you can start by hand has its own questions: which version, where to, just a rehearsal? Happier reads them from the workflow file on the branch you pick and puts them into a form you can fill in on a phone.',
          points: [
            '<strong>Choices are choices</strong>, numbers are numbers, and yes or no is a switch.',
            '<strong>What is required is checked</strong> before anything starts.',
            '<strong>Turn a workflow off</strong>, or on again, in the same place.',
          ],
          pic: { lab: 'ci-releases/form', size: [1038, 1420], alt: 'Run workflow, Release: from the branch main, the required version, a channel with Preview chosen out of Stable, Preview and Dev, the environment staging, a build number and a dry run switch, then Run workflow. It runs as you on GitHub.' },
        },
      ],
    },

    scene('local', 'Get it wrong<br>at home first.', 'Run a GitHub Actions job on your own computer before you push. Nobody sees the first try.', speech, [
      ['Bears instead of guests', 'Linux containers you choose stand in for GitHub’s computers. Jobs for Windows and macOS need the real thing.'],
      ['With a tool you may know', 'Happier fills in the form and runs <code>act</code>, which you install on that computer. Pick the workflow, the job and the event, and press Run.'],
      ['Secrets by name', 'Choose which saved secrets the job may have. The GitHub token stays empty unless you give it one.'],
      ['A hint, not a pass', 'It changes nothing on GitHub. Your pull request still waits for the real run.'],
    ]),

    scene('approve', 'Everything’s ready.<br>You cut the ribbon.', 'When a deployment waits for a review, you see what wants to go where. Approve or reject it with a comment, also from your phone.', ribbon, [
      ['GitHub’s rules count', 'GitHub decides who may approve. The run goes on as soon as one of them says yes; until then you see who can, and how long it still waits.'],
      ['It comes to you', 'Turn on deployment monitoring for a repository, and a waiting review lands in your Inbox.'],
      ['Work from strangers', 'A run from somebody’s fork can wait for a yes, too. You see who sent it and which commit, before their code runs.'],
      ['Shipping without GitHub Actions?', 'Happier deploys to your servers and platforms itself. <a href="/features/deployments">Deployments</a>'],
    ]),

    scene('release', '“What did we<br>actually do?”', 'GitHub collects what went in since the last release, an agent helps you make it readable, and you read it before anybody else does.', postcard, [
      ['Your words win', 'Generated notes are a proposal. Use them, replace yours with them, or leave them. Write in Markdown and look at the preview.'],
      ['Draft it in a session', 'Ask an agent to turn a list of pull requests into something people want to read.'],
      ['Two people, one draft', 'If somebody changed the draft on GitHub meanwhile, Happier tells you and saves nothing over it.'],
      ['One last look', 'Publish shows the tag, the notes, the files and who can see them. Then it asks.'],
    ]),

    {
      type: 'spotlights',
      id: 'phone',
      label: 'Releases on your phone',
      items: [
        {
          id: 'friday',
          title: 'Friday, half past five, on the train.',
          text: 'The Releases page of a project fits in your pocket: the next release on top, the newest one as a story, the earlier ones below. Generate, read, save, publish.',
          points: [
            '<strong>Mark a pre-release</strong>, or set the one everybody should get as latest.',
            '<strong>Download the files</strong> of any release to the phone you hold, and see how often each was downloaded.',
            '<strong>Copy the link</strong> and tell the others.',
          ],
          pic: { phone: 'ci-releases/releases', alt: 'Releases on a phone: next after v1.3.0, release from main, with Draft release and Draft in a session; the newest release v1.3.0, Winter menu, with its highlights; earlier v1.2.1, v1.2.0 marked Latest, and v1.1.0.' },
        },
      ],
    },

    {
      type: 'gets',
      id: 'gets',
      title: 'Everything in CI and&nbsp;releases.',
      lede: 'From the push to the published release. Pick one to jump to how it works.',
      items: [
        { icon: 'pulse', href: '#runs', title: 'Runs with a live clock', text: 'Every workflow run of the repository, grouped by what is going on.' },
        { icon: 'sessions', href: '#runs', title: 'CI beside each session', text: 'The runs for exactly the commit that session pushed.' },
        { icon: 'review', href: '#log', title: 'Logs that open at the fault', text: 'Steps, search, timestamps, and a link to a single line.' },
        { icon: 'file', href: '#runs-page', title: 'Annotations and artifacts', text: 'Remarks with file and line, and the files a run left behind.' },
        { icon: 'agent', href: '#fix', title: 'Fix in a session', text: 'The failed job, its log and its commit, drafted for your agent.' },
        { icon: 'repeat', href: '#rerun', title: 'Re-run what failed', text: 'The failed jobs, one job, or everything, at the same commit.' },
        { icon: 'sliders', href: '#start', title: 'Start a workflow', text: 'With its inputs as a form, from any branch or tag that has it.' },
        { icon: 'machines', href: '#local', title: 'Run a job locally', text: 'In a Linux container on your computer, before you push.' },
        { icon: 'check', href: '#approve', title: 'Approve deployments', text: 'Approve or reject a waiting environment, with a comment.' },
        { icon: 'branch', href: '#release', title: 'Notes from what changed', text: 'GitHub’s proposal since the last tag, and an agent to polish it.' },
        { icon: 'rocket', href: '#release', title: 'Draft, then publish', text: 'Save it on GitHub, read it once more, let it go.' },
        { icon: 'phone', href: '#phone', title: 'All of it on a phone', text: 'Read the log, approve the deployment, publish the release.' },
      ],
    },

    {
      type: 'ledger',
      id: 'details',
      title: 'What talks to GitHub,<br>and what it may do.',
      lede: 'The same operations for you, your agents, the command line and MCP. An agent asks before it changes anything on GitHub.',
      rows: [
        {
          title: 'Which GitHub account it uses',
          claim: 'The account you choose, or the GitHub CLI sign-in on the project’s machine.',
          body: 'Pick an account under Repository access, or from the page’s own menu. The choice also counts for agents, the command line and MCP. If that account is signed out, the operation is refused; it never quietly uses another one.',
          specs: [
            ['Connected account', 'Chosen once for repositories, used by Actions and Releases'],
            ['No choice made', 'The machine’s <code>gh</code> sign-in'],
            ['Works with', 'Repositories on github.com'],
          ],
          code: { title: 'Which account', html: `<span class="c-dim"># Sign in once on the project's machine</span>
<span class="c-sun">$</span> gh auth login

<span class="c-dim"># Or choose a connected account</span>
Actions <span class="c-sun">▸</span> … <span class="c-sun">▸</span> Choose account
Releases <span class="c-sun">▸</span> … <span class="c-sun">▸</span> Choose account` },
          cap: 'The account is read when an operation runs, not when you approve it.',
        },
        {
          title: 'The same for agents and scripts',
          claim: 'Every button here is an Action an agent, the CLI or an MCP client can call.',
          body: 'An agent can list the runs, read the failed step and ask to re-run it. Reading is safe; what changes something on GitHub needs approval by default, and you decide that in one place.',
          specs: [
            ['Read', 'Workflows, runs, jobs, logs, annotations, artifacts, releases, assets'],
            ['An agent asks first', 'Start, re-run (with debug logging if you want it), cancel, approve, reject, save a draft'],
            ['You confirm, too', 'Publish a release, force-cancel a run'],
          ],
          code: { title: 'happier · GitHub Actions', html: `<span class="c-dim"># Runs of a repository, newest first</span>
<span class="c-sun">happier</span> actions invoke \\
  happier.scm.forge.github/github/actions/runs-list \\
  --input-json '&lt;json&gt;'

<span class="c-dim"># What failed, ready for an agent</span>
  …/github/actions/failure-context-read

<span class="c-dim"># Only the failed jobs, once more</span>
  …/github/actions/run-rerun-failed` },
          cap: 'The operations you press in the app, callable from anywhere.',
        },
        {
          title: 'A run on your own computer',
          claim: 'Your checkout, your containers, the tool act, and an exact list of what it may see.',
          body: 'The job runs in this project’s terminal on the computer that holds the checkout. The first time, you allow commands for the project. From a phone you fill in the form, and that computer does the work.',
          specs: [
            ['You choose', 'Workflow, job, event, image for each runner label, architecture'],
            ['If you need them', 'Event file, matrix, variables, a folder for artifacts, secrets'],
            ['Not at home', 'Windows and macOS runners, GitHub’s own credentials, caches and environments'],
          ],
          code: { title: 'Run on MacBook Pro', html: `job            unit-tests <span class="c-dim">(ubuntu-latest)</span>
event          pull_request
architecture   linux/arm64
secrets        <span class="c-sun">none selected</span>
GITHUB_TOKEN   <span class="c-sun">empty</span>

<span class="c-dim"># A local pass doesn't clear CI.
# It changes nothing on GitHub.</span>` },
          cap: 'The container is removed after an ordinary run.',
        },
        {
          title: 'When GitHub doesn’t answer',
          claim: 'A write is sent once. If the answer gets lost, Happier says so and doesn’t send it again.',
          body: 'You see that the result is unknown and can check on GitHub. Your notes stay where they are. When GitHub limits requests, the page says until when it waits.',
          specs: [
            ['Lost answer', '“Result unknown”, with Check status'],
            ['Changed draft', 'Your version and GitHub’s, and you decide'],
            ['Old run', 'An approval counts for the attempt you looked at'],
          ],
          code: { title: 'Publish v1.4.0', html: `<span class="c-sun">Creates</span>   tag v1.4.0 on main
<span class="c-sun">Visible</span>   to everyone who can read
          this repository
<span class="c-sun">Starts</span>    workflows that wait for
          a release

<span class="c-dim"># No answer from GitHub?
# Result unknown. Nothing is sent twice.</span>` },
          cap: 'What Publish tells you before it asks.',
        },
      ],
    },

    {
      type: 'faq',
      title: 'Questions about CI and releases',
      items: [
        ['What is the difference between GitHub Actions and Happier workflows?', 'GitHub Actions runs a file from your repository on GitHub’s computers: it builds, tests and deploys, the same way every time. A <a href="/features/workflows">Happier workflow</a> is a list of steps your agents work through on your computer: they read, decide, write code and ask you. This page is about following GitHub Actions from Happier. The two get along: a GitHub Actions job can start a Happier workflow and wait for its result.'],
        ['Do I have to change my GitHub Actions files?', 'No. Happier reads the workflows your repository already has, and GitHub keeps running them. Close Happier, and nothing about your CI changes.'],
        ['Can an agent fix a failed GitHub Actions run?', 'Yes. Press Fix in a session on a failed run or job. The agent gets the failed job, the failed steps of its log, the annotations and the commit. It works in your project like in any session, and its fix goes up as a new commit, for which GitHub starts a new run. If you want the session that opened a pull request to look after its checks, turn on <a href="/features/issues#pr-watch">PR watch</a>.'],
        ['Does re-running a failed job use the agent’s fix?', 'No. GitHub re-runs at the commit the run started with. That is right when a download failed or a test was flaky. After a change to the code, you push, and a new run starts.'],
        ['Which jobs run again with “Re-run failed jobs”?', 'The jobs that failed, and the jobs that depend on them. Everything that passed stays as it is.'],
        ['Can I run GitHub Actions locally?', 'Yes, with <code>act</code>, an open source tool you install on your computer together with containers. Happier finds it, reads your workflow and gives you a form for the job, the event and the image. Linux jobs work. Windows and macOS jobs, GitHub’s own credentials and its caches don’t exist at home, so a local pass is a hint and never counts as a passed check.'],
        ['Can I approve a GitHub deployment from my phone?', 'Yes. Open the waiting run, read what goes where, write a comment, and approve or reject it. GitHub decides who may do that. With deployment monitoring turned on for the repository, the review comes to your Inbox by itself.'],
        ['Who writes the release notes?', 'You decide. GitHub can propose notes from the pull requests since the last release, an agent can help in a session, or you write them yourself. Nothing is saved until you save it, and nothing is public until you publish.'],
        ['Can I take a published release back?', 'Not from Happier. Publishing can notify people and start other workflows, and if your repository makes releases immutable, the tag and files are locked as well. That is why you see everything once more before you confirm.'],
        ['Can I upload files to a release?', 'Happier shows and downloads the files of a release. They get there the way they do today, usually from the workflow that builds them, or you add them on GitHub.'],
        ['Does it work with private repositories?', 'Yes, with a GitHub account that may read them. To start, re-run or approve something, that account needs the right to do so on GitHub.'],
        ['Does it work with GitLab CI, or with GitHub Enterprise Server?', 'The Actions and Releases pages are for repositories on github.com. Pull requests and issues work with more places, GitLab and Bitbucket among them: see <a href="/features/issues">PRs and issues</a>.'],
        ['Can an agent publish a release by itself?', 'Publishing always asks a person first by default, with the tag, the notes and the files in front of you. You can decide per Action what your agents may do. <a href="/features/actions">Approvals</a>'],
      ],
    },
  ],

  close: {
    title: 'Go on. Push&nbsp;it.',
    text: 'Join the 0.3 alpha by email or with Discord for early access and <span style="white-space:nowrap">#0-3-alpha</span> on Discord.',
    gaTitle: 'Go on. Push&nbsp;it.',
    gaText: 'An open-source app. Sign in with GitHub on your computer, open a project, and its runs and releases are there.',
  },
};
