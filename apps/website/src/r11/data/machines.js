// Machines and sandboxes: every computer an agent can work on. A live scene opens each chapter (../scenes/machines); the real
// screenshots, demos and facts follow it. Creating, securing and updating servers belongs to ./servers.js.
import { theme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { computeTopologyHTML, mountComputeTopology } from '../engines/compute-topology.js';
import { pickerFigure } from '../engines/machine-picker.js';
import { ico, livePickerHTML, mountLivePicker } from '../engines/live-picker.js';
import { PROVIDERS, PROVIDER_COUNT, providerNames, listNames } from '../engines/machine-providers.js';
import { row as auiRow, group as auiGroup, choices as auiChoices, event as auiEvent, digest as auiDigest } from '../engines/aui.js';
import { facts } from '../scenes/markup.js';
import * as parking from '../scenes/parking.js';
import * as fence from '../scenes/machines/fence.js';
import * as bubble from '../scenes/machines/bubble.js';
import * as chutes from '../scenes/machines/chutes.js';
import * as floor from '../scenes/machines/floor.js';
import * as noodles from '../scenes/machines/noodles.js';
import * as passes from '../scenes/machines/passes.js';
import * as pool from '../scenes/machines/pool.js';
import * as rooms from '../scenes/machines/rooms.js';
import * as sand from '../scenes/machines/sand.js';
import * as start from '../scenes/machines/start.js';
import * as tape from '../scenes/machines/tape.js';
import * as visit from '../scenes/machines/visit.js';
import { said } from '../shared/said.js';

// Verified 2x lab assets already in r11/assets/lab/
const ISOLATION_PAGE = { lab: 'machines/isolation-page', size: [2880, 1892] };
// The Project files popover with the composer it belongs to: the text field, chip row, send button and the outcome line
// above the open menu (source px, 2x frame). Phones keep the composer's left edge and text so the menu stays readable.
const FILESPLACE_OPEN = { lab: 'machines/filesplace-open', size: [2880, 1520], crop: [748, 524, 1480, 990], mcrop: [748, 524, 1020, 990] };
const FILEBACK_REVIEW = { lab: 'machines/fileback-review', size: [2880, 1920] };
// Focused crops (source px, 2x frames). `mcrop` is the tighter crop phones use, so the text stays readable at 390px.
const ISOLATION_FOCUS = { ...ISOLATION_PAGE, crop: [727, 274, 1707, 900], mcrop: [740, 560, 840, 500] };
const FILEBACK_SHEET = { ...FILEBACK_REVIEW, crop: [628, 334, 1720, 1474], mcrop: [640, 176, 820, 930] };
const BROWSE_DIALOG = { lab: 'remote-workspaces/browse-tree-ok', size: [2880, 1880], crop: [800, 160, 1280, 1155], mcrop: [800, 160, 820, 900] };
// Real 0.3 capture (1x, laid out in 2880 space): the Machines page with its table and the Machine health card.
const MACHINES_HEALTH = { real: 'machines-settings.hero', crop: [612, 318, 1656, 1244], mcrop: [640, 990, 830, 560] };

// Round 11's own WebP exports in /r11/media/machines/ are 1x (1440 px wide app windows), so `density: 1` lets them render
// at their real pixel size instead of half of it. Each crop is the part its tab talks about.
// The preset header, its Setup (what goes into the image) and the Prepare ahead group: image ready, cost, time saved.
const PRESET_READY = { r11: 'machines/preset-ready', size: [1440, 1080], density: 1, crop: [468, 52, 840, 500] };
const WORKFLOW_CARD = { r11: 'machines/workflow-card', size: [1440, 720], density: 1, crop: [330, 60, 830, 420] };
// The top of the Isolation page's own column: who may change where work runs, and where each kind of session runs.
const TEAMS_MEMBER = { r11: 'machines/teams-member-ok', size: [1440, 1037], density: 1, crop: [362, 160, 846, 476] };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;

/* ── Brand wall (#providers): every bundled machine provider as a dotted mark with its name, from the shared list. ── */
const PROVIDERS_LABEL = `${PROVIDER_COUNT} local runtimes, cloud sandboxes and server provisioners`;
const providersHTML = () => `<div class="ed-eco ed-eco--wall" data-quiet>
  <ul class="ed-eco__wall ms-brands">${PROVIDERS.map((p) => `<li class="ed-eco__fig">${dotMark(p.mark, 48)}<span>${esc(p.name)}</span></li>`).join('')}</ul>
</div>`;

/* ── #places: the five places a session can run, drawn as rooms by ../scenes/machines/rooms.js. ── */
const PLACES = [
  {
    id: 'direct', icon: 'laptop', title: 'Your machines', short: 'Laptop, desktop or your own server',
    text: 'Run straight on a computer you own, with your SDKs, simulators and Git setup. No container in between.',
    facts: ['Uses your own tools and Git config', 'macOS, Linux and Windows', 'Reach it from your phone through Happier'],
    host: { icon: 'laptop', name: 'MacBook Pro', sub: 'macOS · your laptop' },
    sessions: [['Claude', 'Fix the login redirect', 'Running'], ['Codex', 'Update the API docs', 'Waiting for you']],
    where: 'Runs directly on MacBook Pro', href: '#topology', pick: 'laptop', more: 'See your laptop on the map',
  },
  {
    id: 'local', icon: 'sandbox', title: 'Local sandboxes', short: 'Docker or Lima on your own computer',
    text: 'Isolate risky or unattended work in a Docker or Lima sandbox on a computer you own. Your files are copied in, never mounted.',
    facts: ['Files copied in, no host folders mounted', 'Every change reviewed before it comes back', 'Made fresh, or one kept warm for several sessions'],
    host: { icon: 'laptop', name: 'MacBook Pro', sub: 'macOS · your laptop' }, box: 'Docker sandbox · kept, with both of them in it',
    sessions: [['Claude', 'Refactor the billing module', 'Running'], ['Codex', 'Write its tests', 'Running']],
    where: 'Runs in a Docker sandbox on MacBook Pro', href: '#topology', pick: 'laptop', more: 'See a local sandbox on the map',
  },
  {
    id: 'compute', icon: 'server', title: 'Cloud machines', short: 'Cloud computers for you or your team',
    text: 'Connect cloud computers for you or your team, or hardware of your own that runs Docker. They stay on when you close the lid, and teammates use shared machines without seeing your cloud keys.',
    facts: ['Hetzner, DigitalOcean or your own VPC', 'Machine Pools route by Least busy or Fill one first', 'Members create from approved presets'],
    host: { mark: 'hetzner', name: 'team-build', sub: 'Hetzner CX42 · always on' },
    sessions: [['Ana', 'Run the end-to-end suite', 'Running'], ['Ben', 'Upgrade to React 19', 'Running'], ['Workflow', 'Nightly dependency check', 'At 02:00']],
    where: 'Runs on team-build · Hetzner', href: '#topology', pick: 'team', more: 'See a shared server on the map',
  },
  {
    id: 'cloud', icon: 'cloud', title: 'Cloud sandboxes', short: 'Start on Send, clean up when done',
    text: 'A fresh cloud sandbox starts when you press Send, and more agents can join it. Choose whether to keep, stop or delete it when you archive or delete its sessions. Nothing runs while you draft.',
    facts: ['Costs nothing while you write your prompt', 'Ready a few moments after you press Send', 'Vercel, E2B, Daytona, Upstash Box and more'],
    host: { mark: 'vercel', name: 'Vercel Sandbox', sub: 'Created when you pressed Send' }, box: 'Cloud sandbox · deleted once no session uses it',
    sessions: [['Claude', 'Try the Postgres 17 migration', 'Running'], ['Codex', 'Compare the query plans', 'Running'], ['OpenCode', 'Write the way back', 'Running']],
    where: 'All three run in the same Vercel Sandbox', href: '#topology', pick: 'cloud', more: 'See a cloud sandbox on the map',
  },
  {
    id: 'temp', icon: 'key', title: 'Temporary computers', short: 'Someone else’s computer, for one session',
    text: 'Help on someone else’s computer for one session. They run a Happier Runner file and press Allow, and access ends when the session stops.',
    facts: ['They press Allow before anything runs', 'Nothing stays installed', 'Access ends with the session'],
    host: { icon: 'laptop', name: 'Sam’s PC', sub: 'Happier Runner · allowed for this session' },
    sessions: [['You', 'Fix the printer driver', 'Running']],
    where: 'Runs on Sam’s PC until the session stops', href: '/use-cases/it-support', more: 'See IT support',
  },
];

/* ── #temporary: help on someone else's computer for one session (docs sessions/temporary-computer.mdx; drawn
   from ../shared/happierRunner.js, the same one Computer use shows). Steps follow the docs: prepare in New Session, they
   run Happier Runner, review the exact request, Allow, the session appears; Stop Session ends it and revokes access. ── */
const TC_STEPS = [
  ['Prepare a package in New Session', 'Choose Temporary computer as the destination, then its platform (Windows, macOS or Linux), the starting folder and when the package expires. Choose a Team or individual readers if you want to share the session.'],
  ['They run Happier Runner', 'One verified file. Nothing to install on their computer and nobody signs in.'],
  ['They review the exact request', 'Agent, model, prompt, files and permissions in plain words. The review names the Team or the person who shared the model account. Secret values stay sealed.'],
  ['They press Allow, and the session is yours', 'It appears in your Happier with the same transcript, steering and approvals as any other session.'],
  ['Stop Session ends it', 'Either side can stop it, and access ends with the session.'],
];
/* ── Dev Container start (#dev-container) and re-pair (a tab), drawn on the shared .aui sheet. ── */
const devContainerHTML = `<div class="aui aui--sheet" role="img" aria-label="New session for storefront on build-01: the repository's Dev Container is found and chosen, Docker on build-01 runs it, and the session starts once the container is ready.">
  <div class="aui-body">
    <div class="aui-sheet__h"><b>Where it runs</b><small>storefront · build-01</small></div>
    ${auiChoices([
      { label: 'Dev Container', sub: '.devcontainer · Node 22, Postgres 16', on: true },
      { label: 'Directly on build-01' },
    ])}
    ${auiGroup({ rows: [auiRow({ g: 'box', title: 'Docker 27 on build-01', sub: 'Compatible runtime', meta: 'Ready' })] })}
    ${auiEvent({ text: 'Container ready · session started', detail: 'Ports 3000 and 5432 forwarded · 48 s' })}
  </div>
</div>`;

const rePairHTML = `<div class="aui aui--sheet" role="img" aria-label="Mac Studio re-paired to the same account with its machine identity kept: its sessions, vitals history and Guard settings are still there.">
  <div class="aui-body">
    <div class="aui-sheet__h"><b>Mac Studio</b><small>macOS · re-paired 2 min ago</small></div>
    ${auiDigest('On the machine', ['happier auth login --force --keep-machine-id'])}
    ${auiGroup({ rows: [
      auiRow({ g: 'terminal', title: 'Sessions', meta: '4 kept' }),
      auiRow({ g: 'activity', title: 'Vitals history', meta: '7 days kept' }),
      auiRow({ g: 'shield', title: 'Guard', meta: 'On' }),
    ] })}
  </div>
</div>`;

export default {
  docs: 'https://docs.happier.dev/machines/sandboxes',

  look: 'scenes',
  styles: ['scenes', 'said'],

  hero: {
    layout: 'center',
    title: 'Run on any computer.<br>Reach it from anywhere.',
    lede: 'Your laptop, a server at home or one you rent, a sandbox with a whole team of agents in it, a cloud computer. Choose where each session runs, and follow it from your phone.',
    scene: floor.html,
    mount: floor.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'places',
      title: 'Five places a session can run.',
      lede: 'Open one to see what it is good for. You can use all five in the same workspace.',
      bleed: true,
      html: rooms.html(PLACES, ico),
      mount: rooms.mount,
    },

    {
      type: 'custom',
      id: 'picker',
      title: 'Choose it in one menu.',
      lede: 'Your machines, local sandboxes, cloud machines and cloud sandboxes, in the same picker of every new session.',
      html: `${livePickerHTML()}${facts([
        ['The price comes first', 'Presets show their price before anything is created.'],
        ['Pick the same one again', 'A cloud machine or a kept sandbox stays in the menu, so the next session can join the ones already in it.'],
        ['Only what it allows', 'When a managed Machine reports launch policy, the composer shows the agents and permission modes that Machine allows.'],
      ])}`,
      mount: mountLivePicker,
    },

    {
      type: 'custom',
      id: 'topology',
      title: 'All of them, at the same time.',
      lede: 'Quick fixes on your laptop, long test runs on your own server, experiments in a cloud sandbox, and each teammate in their own sandbox on the team server.',
      html: `${computeTopologyHTML({ id: 'machines-ctp', initial: 'server' })}<p class="ed-more"><a href="/features/servers">Create, secure and update servers →</a><a href="/features/remote-workspaces">Open a folder on a remote computer →</a><a href="/use-cases/old-computers">Give the old laptop a job →</a></p>${said('lantictac', { cls: 'said--by' })}`,
      mount: mountComputeTopology,
    },

    {
      type: 'custom',
      id: 'handoff',
      title: 'Move it while it works.',
      lede: 'Halfway through, and you have to leave? Hand the live session to a cloud machine or your own server, and the agent carries on from the same message.',
      bleed: true,
      html: `${tape.html}${facts([
        ['Nothing restarts', 'The conversation moves with every message. Links, approvals and history still point at it.'],
        ['Close the lid', 'Once it runs on the always-on server, your laptop can sleep. Hand it back later the same way.'],
        ['Your files, your choice', 'Take your uncommitted changes along, or leave your files when the branch is already checked out there.'],
        ['The shortest way', 'Files go straight from one computer to the other when they can reach each other, and through the encrypted relay when they can’t.'],
      ])}`,
      mount: tape.mount,
    },

    {
      type: 'custom',
      id: 'isolation',
      title: 'Let it break things.<br>Not your things.',
      lede: 'In a sandbox an agent works on a copy of your files. What goes wrong in there stays in there, and nothing comes back until you have read it.',
      bleed: true,
      html: sand.html,
      mount: sand.mount,
    },

    {
      type: 'custom',
      id: 'isolation-policy',
      title: 'Your laptop for you.<br>Sandboxes for the rest.',
      lede: 'Code directly on your laptop, while every Bot or overnight Workflow runs in a fresh Docker sandbox or a kept Lima VM. You decide once.',
      html: `${chutes.html}${facts([
        ['The machine enforces it', 'Each machine has one Isolation page with these three choices. The machine keeps to them wherever work starts.'],
        ['New each time, or kept', 'A new sandbox is removed once unused, after you archive or delete its sessions. A kept one carries installs and caches over.'],
        ['Installed in one press', 'Docker, Lima or Lume missing? The page says so and installs it.'],
        ['Directly, just this once', 'People who manage the machine can pick Run directly this time when they start a session themselves.'],
      ])}`,
      mount: chutes.mount,
    },

    {
      type: 'spotlights',
      id: 'isolation-details',
      label: 'Project files and Dev Containers',
      items: [
        {
          id: 'project-files',
          flip: false,
          title: 'Copy files in, review every line before it comes back',
          text: 'Happier never mounts your folder into a sandbox, so an agent can’t plant a Git hook or config file that later runs on your real computer. Copy once brings your files in, uncommitted edits included. Bring changes back shows every changed file line by line, and only what you apply reaches your folder. Private repos clone and push without your tokens ever entering the sandbox.',
          points: [
            'Only file contents come back: commits, Git hooks, settings and ignored files stay in the sandbox',
            'Edited the same file on your side meanwhile? You see both and keep the one you want',
            'Git tokens never appear inside the sandbox, its logs or the transcript',
          ],
          pic: {
            ...FILEBACK_SHEET,
            alt: 'Bring changes back: 6 files changed since 10:43 in the Node 22 sandbox, a line-by-line diff of checkout.spec.ts, and Apply 6 files.',
          },
          cap: 'Bring changes back: review each file before it reaches your folder.',
        },
        {
          id: 'dev-container',
          flip: true,
          title: 'Start from your repository’s Dev&nbsp;Container',
          text: 'When a repository has a <code>.devcontainer</code>, New Session offers it as the place to run. Happier checks the machine has a compatible runtime, builds the container and starts the session once it is ready.',
          points: [
            '<b>Your configuration, as written.</b> Image, features and forwarded ports come from the repository.',
            '<b>Any machine with Docker.</b> Your laptop, a server or a pool member; the picker says which can run it.',
          ],
          link: { href: '/features/cli-sdk', label: 'Dev Containers from the CLI →' },
          pic: { html: devContainerHTML, ar: 1.12, w: 460 },
          cap: 'The repository’s Dev Container, picked as the place to run.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'one-job',
      title: 'One sandbox.<br>A whole team inside.',
      lede: 'Start several agents in the same cloud machine or sandbox. They share its files and the app that runs there, and your laptop stays out of it.',
      bleed: true,
      html: `${bubble.html}${facts([
        ['Choose it again', 'Once vercel-1 exists, it is a machine in your picker. Pick it for the next session, and that agent joins the ones already there.'],
        ['Same folder, or one each', 'Choose Same folder to work on the same files. On cloud machines each session gets its own worktree by default, so nobody writes over anybody.'],
        ['When the work is done', 'Keep it, Stop it or Delete it. Delete takes it away once unused, after you archive or delete its sessions, or when the workflow run it was made for ends.'],
        ['You set how many', 'In a Machine Pool, Sessions per machine says how many one machine takes before the pool uses the next.'],
      ])}`,
      mount: bubble.mount,
    },

    {
      type: 'custom',
      id: 'lazy-start',
      title: 'From Send to the first word.',
      lede: 'A cloud sandbox costs nothing until you press Send. Then Happier creates it, installs itself, copies your project and runs the preset’s setup.',
      html: `${start.html}${facts([
        ['Skip half of it', 'A prepared image has Happier and the setup inside, so two steps never run.'],
        ['Start one from your phone', `${listNames(providerNames((p) => p.browser))} start with no laptop on.`],
        ['No provider account needed', 'A Home can provide cloud computers itself. The picker shows the hours you have left.'],
        ['Stopped is not lost', 'A stopped computer from your Home keeps its files for 30 days, and you get a reminder.'],
      ])}`,
      mount: start.mount,
    },

    {
      type: 'custom',
      id: 'pools',
      items: [{ id: 'machine-pools' }], // the facts under the scene: saved links and Home point at them
      title: 'A pool finds the one<br>with room.',
      lede: 'Put your machines in a Machine Pool and stop choosing. When yours are full, it starts another from a preset, within your limits.',
      bleed: true,
      html: `${pool.html}<article id="machine-pools">${facts([['Least busy or Fill one first', 'It looks first at the machines you enrolled. Spread sessions out, or fill one machine before using the next. A pool takes <a href="/features/parallel-agents#which-computer">single commands</a>, too.'], ['Your limits', 'At most sets how many machines the pool may start. Sessions per machine sets how many work side by side on each. Name a CPU or free memory limit, and new sessions from the app go to another machine first. <a href="/features/agent-swarms#room">Or as many agents as fit</a>'], ['See where work lands and why', 'A job that can wake a stopped cloud machine can start while your laptop sleeps. A scheduled Workflow can wait for an eligible computer in your Pool to reconnect. A Team Pool can place a Workflow, Run or Review on a machine you have permission to use.'], ['Ready when you are', 'Set Keep ready on a preset your Home runs, and that many machines stay on, so you don’t wait for one to start.']])}</article>`,
      mount: pool.mount,
    },

    {
      type: 'custom',
      id: 'share',
      title: 'Lend the computer.<br>Keep the keys.',
      lede: 'Share a computer with a teammate or your whole Team. It appears in their machine picker, and your cloud keys stay with you.',
      html: `${passes.html}${facts([
        ['Never on a pass', 'Nobody you share with can read other people’s work on it, or see your cloud keys.'],
        ['Separate users', 'Turn it on, and each person on build-01 gets their own Linux user, home and checkout.'],
        ['Their sessions stay theirs', 'Sessions somebody starts on your machine stay in their history, even after their access ends.'],
        ['Stop sharing any time', 'They can’t start new work; anything already running finishes, and open terminals close.'],
      ])}`,
      bleed: true,
      mount: passes.mount,
    },

    {
      type: 'custom',
      id: 'temporary',
      title: 'Help on somebody else’s computer.',
      lede: 'A colleague’s laptop, a customer’s workstation or a freshly imaged box: for one session, with nothing to install.',
      html: `${visit.html(TC_STEPS)}${facts([
        ['A person says yes every time', 'Each package needs someone at that computer to approve it, so automations can’t use one.'],
        ['Claimed once', 'A package connects one computer, one time. Declining or letting it expire creates nothing.'],
        ['Honest about access', 'The review says plainly that the agent runs as their user, in a folder that is not a sandbox.'],
      ])}<p class="ed-more"><a href="/use-cases/it-support">See IT support →</a></p>`,
      mount: visit.mount,
    },

    {
      type: 'spotlights',
      id: 'vitals',
      label: 'Machine health',
      items: [
        {
          id: 'vitals-guard',
          wide: true,
          title: 'Every machine at a glance.',
          text: 'One table with the work, CPU, memory and disk of each machine. Open one for live vitals and a week of history, and catch runaway processes and memory pressure before your box locks up.',
          points: [
            '<b>Clean up.</b> End leftover processes that no session needs any more.',
            '<b>Which session is it?</b> Every session shows its own processor and memory, down to the single program. <a href="/features/sessions#resources">Find the one that makes it hot</a>',
            '<b>Free storage.</b> What you clear stays in a trash for 7 days first.',
            '<b>Pin it.</b> Vitals, Storage and Guard also fit on your Home dashboard.',
          ],
          pic: {
            ...MACHINES_HEALTH,
            alt: 'The Machines page: Mac Studio and MacBook Pro with work, CPU, memory and disk, and the Machine health card with vitals and Guard.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'guard',
      title: 'Short of memory?<br>Idle work goes first.',
      lede: 'Turn on Guard, and it stops idle work when memory runs short. It never touches working sessions, or anything that isn’t Happier’s.',
      bleed: true,
      html: `${parking.html}${facts([
        ['Always in the same order', 'Idle browsers first, then dev servers nobody uses, then idle sessions, which you can resume any time.'],
        ['Never touched', 'Claude working on the checkout, Codex waiting for your approval, a plain terminal, your video editor.'],
        ['Off until you say so', 'Each machine has its own switch, and every stop stays in Activity with its reason.'],
      ])}`,
      mount: parking.mount,
    },

    {
      type: 'custom',
      id: 'security',
      title: 'See how exposed it is.<br>Fix it there.',
      lede: 'Each machine gets one security grade, built from what Happier actually read on it. Every check you close moves it.',
      html: `${fence.html}${facts([
        ['See the evidence', 'SSH sign-in, public routes, firewall, agent isolation and updates: every check says what Happier read on the machine.'],
        ['Not read is not passed', 'When a check could not be read, the grade says Incomplete and shows the range it could fall in, so a stale reading never looks safe.'],
        ['You confirm every fix', 'Review… opens the change that fixes a row, such as turning off SSH passwords, and nothing happens until you confirm.'],
        ['Watch the grade move', 'When the machine reports the new state, the row passes and the grade updates in place.'],
      ])}<p class="ed-more"><a href="/features/servers">Look after a whole server →</a><a href="/features/deployments">Serve apps from this machine →</a></p>`,
      bleed: true,
      mount: fence.mount,
    },

    {
      type: 'spotlights',
      id: 'remote-workspaces',
      title: 'Work in a folder far away.',
      lede: 'Open supported Linux SSH and Coder folders without a persistent daemon.',
      items: [
        {
          id: 'remote-attach',
          flip: true,
          title: 'Turn a Coder workspace or Linux SSH folder into a full Project',
          text: 'Open a supported Linux SSH folder or Coder workspace as a Project. Happier uses a temporary helper on supported SSH hosts. No persistent Happier daemon is required. Browse files, search, see Git changes and open a Terminal right away; close the Project and the helper exits.',
          points: [
            'Run the agent right in the folder, or on your own machine in a copy you review before it goes back',
            'A sleeping Coder workspace keeps its files on screen, with a Start button to wake it',
            'Forget removes it from Happier without deleting a file; Windows servers can be set up as a machine instead',
          ],
          fact: '<a class="ed-quiet" href="/features/remote-workspaces">Explore Remote workspaces →</a>',
          pic: {
            ...BROWSE_DIALOG,
            alt: 'A folder on a server: the folder tree of api-dev with /home/coder/api selected and a Use button.',
          },
          cap: 'Pick a folder on a server. Nothing is installed as a service.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'presets',
      title: 'Set up one computer well.<br>The others say “Same”.',
      lede: 'Save what a good computer needs as a preset: its agents, runtimes, tools and apps. Then choose the new ones, and all of them are set up in one go.',
      bleed: true,
      html: `${noodles.html}${facts([
        ['One list to look over', 'Before anything is installed, you see for each computer what it gets. You say yes once, for all of them.'],
        ['What is there stays', 'A computer that has Node.js already doesn’t get it again. Only what is missing is added.'],
        ['Write it as you go', 'Found something good in the Store? Add to preset puts it on the list for the next computer. <a href="/store">Open the Store</a>'],
        ['Servers, too', 'Hardening, a firewall and a web server can be in a preset as well. <a href="/features/servers#ops">See presets for servers</a>'],
      ])}`,
      mount: noodles.mount,
    },

    {
      type: 'tabs',
      id: 'fleet-tabs',
      title: 'Keep every machine ready.',
      railLabel: 'Files, presets, workflows and team access',
      items: [
        {
          id: 'project-files-modes',
          label: 'Project files & modes',
          icon: 'folder',
          title: 'Choose how your files reach the sandbox: copy once, Git clone or sync',
          text: 'Pick a saved Project, repository and branch when you start a session on a cloud Machine. Git clone uses your connected GitHub account; Copy once carries a local folder with its uncommitted edits.',
          pic: {
            ...FILESPLACE_OPEN,
            alt: 'Preset Project files mode picker with Copy once, Git clone, and opt-in sync options.',
          },
        },
        {
          id: 'prepared-presets',
          label: 'Prepared presets',
          icon: 'rocket',
          title: 'Keep a warm image ready, so new machines skip install and setup',
          text: 'Save any working machine as an encrypted preset and, where the provider supports it, keep an image ready with Happier and the preset’s setup inside. New sandboxes start from it once it is ready, so the agent starts sooner. The provider may charge to keep it, and the preset says so first. The preset shows the storage cost and startup savings, and after a Happier update you choose Update at start or Rebuild automatically.',
          pic: {
            ...PRESET_READY,
            alt: 'The Boat · Node 22 preset: its setup, then Prepare ahead with Keep an image ready on, Image ready built 10:45 from revision 7 with Rebuild, a cost of about $0.11 a month, and new machines starting in about 20 s instead of 2 min.',
          },
        },
        {
          id: 'workflows-sandboxes',
          label: 'Workflows on sandboxes',
          icon: 'workflow',
          title: 'Pin recurring automations to isolated sandboxes',
          text: 'Point any scheduled workflow at a local sandbox or a cloud preset, so overnight refactors, dependency checks and triage run in a clean environment, and every machine they create links back to the run. Or let each run make its own cloud computer: see what that costs before you start, and choose whether it is deleted, stopped or kept on when the run ends.',
          pic: {
            ...WORKFLOW_CARD,
            alt: 'Scheduled Workflow card pinned to an isolated sandbox preset with Created attribution.',
          },
        },
        {
          id: 'team-pools',
          label: 'Team access & pools',
          icon: 'team',
          title: 'Share machines and accounts without handing out keys',
          text: 'On a shared machine, teammates see where their work will run, and only the owner and people who can manage it change that. Accounts the sandboxes use, like a private Docker Hub login, stay the owner’s: they pull images on that machine and can’t be seen or used anywhere else. Group shared machines and presets into <a class="ed-inline-link" href="#pools">Machine Pools</a>.',
          pic: {
            ...TEAMS_MEMBER,
            alt: 'A teammate’s view of devbox Isolation: only Mara (owner) and people who can manage devbox can change where work runs; sessions you start get a fresh Node 22 sandbox, sessions started by messages share a kept Python 3.12 sandbox, and workflows run directly on devbox.',
          },
          cap: 'What a teammate sees on Mara’s devbox: where each kind of session runs, and who can change it.',
        },
        {
          id: 're-pair',
          label: 'Re-pair',
          icon: 'key',
          title: 'Re-pair a machine and keep its identity',
          text: 'Signed out or reinstalled? Run one command on the machine and approve the pairing. It comes back as itself, with its sessions, vitals history and Guard settings.',
          pic: { html: rePairHTML, ar: 1.3, w: 460 },
        },
      ],
    },

    {
      type: 'custom',
      id: 'providers',
      title: `${PROVIDER_COUNT} providers. One picker.`,
      lede: `${PROVIDERS_LABEL}, or one from your own plugin.`,
      html: providersHTML(),
      mount(sec) {
        paintMarks(sec, theme());
      },
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'And everything around it.',
      items: [
        {
          icon: 'plug',
          title: 'Connect this computer',
          text: 'Install Happier and sign in. It appears in the picker on every device.',
        },
        {
          icon: 'terminal',
          title: 'Connect a server over SSH',
          text: 'Pick a saved host and Happier sets it up, or connect it from its own terminal.',
        },
        {
          icon: 'cloud',
          title: 'Create a new cloud machine',
          text: 'Start from a preset on Hetzner, DigitalOcean and more, price first.',
        },
        {
          icon: 'machines',
          href: '/features/remote-workspaces#worker-pool',
          title: 'Sync and a compute pool',
          text: 'Keep a repo in sync across your machines and send heavy tests, typechecks, builds and searches to whichever worker is free.',
        },
        {
          icon: 'cloud',
          href: '/features/teams#forgotten',
          title: 'Forgotten cloud computers',
          text: 'Once an hour Happier looks at E2B and Boat for computers it started that belong to nobody any more, and you delete exactly the one you mean.',
        },
        {
          icon: 'devices',
          title: 'Native macOS VMs with Lume',
          text: 'Run Apple Silicon macOS and Linux VMs, with Lume installed for you and fresh SSH host keys for every clone.',
        },
        {
          icon: 'pointer',
          title: 'Local GUI sandboxes with Cua',
          text: 'Run Cua desktop sandboxes on your own computer, or on your own cloud account, and suspend and wake them when you need them.',
        },
        {
          icon: 'server',
          href: '/features/servers',
          title: 'Choose what each machine does',
          text: 'Turn sessions, deploys and remote workspaces on or off per machine, and let Happier repair a machine whose connection settings drifted.',
        },
        {
          icon: 'gauge',
          title: 'Machine health widgets',
          text: 'Pin Vitals, Using the most, Left behind, Storage, Worktrees, Guard and Activity to your Home dashboard.',
        },
        {
          icon: 'agent',
          title: 'Machine controls your agents can use',
          text: 'Ask an agent to check runtimes, acquire a sandbox, resize a cloud box, or clean left-behind processes behind your approval.',
        },
        {
          icon: 'terminal',
          href: '/features/terminal',
          title: 'Machine Terminal &amp; local previews',
          text: 'Open a shell or preview a dev server running on any of your machines, right from your phone.',
        },
        {
          icon: 'cloud',
          href: '/features/servers',
          title: 'Set up and secure production servers',
          text: 'Create Hetzner or DigitalOcean servers, lock down SSH and the web server, deploy apps and databases, and keep every server updated.',
        },
        {
          icon: 'pulse',
          title: 'Activity and update holds',
          text: 'See what people, agents, and workflows ran on every machine, filtered by machine, who, and when. Review security updates before they install, and hold a package so updates skip it.',
        },
      ],
    },

    {
      type: 'ledger',
      id: 'under-hood',
      title: 'For the people who<br>read the docs first.',
      rows: [
        {
          title: 'Every provider in one menu',
          claim: `${PROVIDER_COUNT} machine providers, all picked from the same menu`,
          body: 'Lima VMs, Docker and Dev container sandboxes, Lume macOS VMs, Docker Sandboxes and cloud sandboxes are all picked from the same menu, and with your own provider account you see the price, the stopped-billing rule and how long data is kept before you confirm. A Home can also provide cloud computers itself: its owners connect the providers and put them in order, and you start one without a provider account.',
          specs: [
            ['Local & cloud', 'Lima VMs, Docker &amp; Dev containers, Lume, Copy once, and cloud sandboxes'],
            ['From a phone or browser', listNames(providerNames((p) => p.browser))],
            ['Before you confirm', 'Price, stopped billing and data retention, on your own provider account, which the provider bills'],
            ['Connection drops', 'Retry reuses the same sandbox, so you never pay for a second one'],
            ['Code', 'Choose a repository and branch, and each session gets a separate worktree'],
            ['Provided by a Home', `${listNames(providerNames((p) => p.home))}, in the order its owners choose`],
            ['Cua', 'Local Cua and Cua on your own cloud account'],
          ],
          pic: pickerFigure({ label: 'Machine providers in the picker' }),
          cap: 'The machine picker: your machines, pools, shared servers and new-machine presets.',
        },
        {
          title: 'Isolation the machine enforces',
          claim: 'The machine that runs the work enforces where it runs',
          body: 'The Isolation choice is checked on the machine itself, so it holds wherever the work was started: from your desktop, your phone, the terminal or voice. Several sessions can work in one kept sandbox. Your folders are never mounted into a sandbox, and prepared images never contain your account keys or tokens.',
          specs: [
            ['Your folders', 'Never mounted into a sandbox'],
            ['Git access', 'Tokens stay outside the sandbox and out of its logs'],
            ['Agent’s own sandbox', 'Off unless you turn it on'],
            ['Prepared images', 'Built without keys or tokens'],
          ],
          pic: { ...FILEBACK_SHEET, alt: 'Bring changes back listing six changed files with a line-by-line diff and Apply 6 files.' },
          cap: 'Changes come back through review, never through a shared folder.',
        },
        {
          title: 'Machine health, Guard and pools',
          claim: 'Health data stays on the machine it describes',
          body: 'Vitals keep a week of history on the machine itself. When memory runs short, review processes and enable Memory Guard from Vitals.',
          specs: [
            ['Stop and kill', 'Checks it is still the same process first'],
            ['System limits', 'Open More from to see reported limits, including file watches on Linux'],
            ['Storage', '7-day trash per disk, with Undo'],
            ['Linux sessions', 'A memory ceiling per session'],
            ['Keep awake', 'Keep your machine awake while working'],
            ['Phone push', 'Choose phone push for machine vitals, Memory Guard and service health in Settings → Notifications'],
            ['Simulator picker', 'Local and pooled devices from installed providers'],
            ['Machine pools', 'Enrolled machines & presets · Least busy or Fill one first · ready, full, draining & incompatible states'],
            ['A full pool', 'Uses the least busy running machine that can take the work. A sandbox on your own computer takes one session'],
            ['Updates waiting', 'One table: apps, plugins, agents, tools and presets with something newer, computer by computer. Opening it wakes none of them'],
            ['Old agent sessions', 'See what other agents left on the disk, by name. Move it to the Trash, and take it back for seven days'],
            ['Access profiles', 'Run-only, Session workspace or full Machine access for people, Teams or Groups'],
          ],
          pic: { ...MACHINES_HEALTH, alt: 'The Machines table and the Machine health card with CPU, memory, disk and Guard.' },
          cap: 'Every machine at a glance, with health for the one you pick.',
        },
        {
          title: 'Command line, agents and plugins',
          claim: 'Every Machines screen is also a command and an agent action',
          body: 'Isolation, presets, pools, vitals, processes, storage and Guard each have a matching <code>happier machines</code> command with JSON output, the same actions agents can call behind your approval, and a public plugin interface for adding a provider.',
          specs: [
            ['Command line', '<code>happier machines isolation · presets · pools · vitals</code>'],
            ['Agents', 'The same machine actions, behind your approval'],
            ['Add a server', '<code>happier machine enroll --ssh</code>'],
            ['New providers', 'A public provider plugin interface'],
          ],
          pic: { ...ISOLATION_FOCUS, alt: 'The Isolation page: where sessions you start, sessions started by messages and workflows run.' },
          cap: 'The Isolation page, also available as a command and an agent action.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about machines and sandboxes',
      items: [
        [
          'Which sandboxes and machine providers are supported?',
          'Lima Linux VMs, Docker and Dev container sandboxes, Lume macOS VMs, Docker Sandboxes, Copy once, prepared Hetzner images, and cloud sandbox providers.',
        ],
        [
          'How do I see what ran on my machines, and keep a package from updating?',
          'Machines → Activity lists the deploys, rollbacks, and machine actions that people, agents, and workflows ran, filtered by machine, who, what, and when; anything that needs you stays in Inbox. Under a machine’s Security tab, updates show exactly what would install before anything changes, and Hold package keeps a package out of future updates until you release the hold. Happier restarts a machine by itself only if you allow restarts in its maintenance window.',
        ],
        [
          'Laptop, own server, cloud sandbox or team server: when do I use which?',
          'All four at the same time, if you like. Everyday sessions run straight on your laptop, with your own tools, simulators and Git setup, and risky or unattended work goes into a Docker or Lima sandbox on the same laptop, with a copy of your files. A Hetzner or DigitalOcean server, or your own hardware, runs Docker and is always on, so long test runs and builds keep going when you close the lid; give each session its own sandbox on it, or let several share one that you keep warm. A cloud sandbox, such as Vercel Sandbox, E2B, Daytona, Upstash Box or Modal, costs nothing while you draft and starts from your phone or browser. On a team server every member’s sessions run in their own sandbox, so members never see each other’s files. They start sandboxes from presets the team approved, the team sets how many each person can create and how long they live, and nobody needs the cloud account’s keys.',
        ],
        [
          'Can several agents work in the same sandbox?',
          'Yes. Start several sessions on the same cloud machine or kept sandbox: they share its tools, its disk and the apps running there. On cloud machines each session gets its own worktree by default, and you can choose Same folder instead. In a Machine Pool, Sessions per machine sets how many one machine takes. A new sandbox is removed with its disk once unused, after you archive or delete its sessions.',
        ],
        [
          "Why doesn't Happier bind-mount my host folder into a sandbox?",
          'A mounted folder would let a sandboxed agent plant a Git hook or config file that later runs on your real computer. Happier copies your files in instead (Copy once) or clones the repo without your tokens, and Bring changes back shows every change before it reaches your folder.',
        ],
        [
          'Do stopped cloud machines still cost money?',
          "A cloud computer your Home provides uses no hours while it is stopped. Its files stay for 30 days after the stop. In the last two days, your Home records a notice in Inbox even if you have the app closed. On your own provider account it depends on the provider: Hetzner and DigitalOcean continue billing compute while stopped, Fly resets the root filesystem while keeping volumes, Modal lifetimes are finite, and Boat schedules stopped-disk deletion dates. Happier displays each provider's exact native price, stopped-billing rule, and retention TTL before you confirm.",
        ],
        [
          'Can I use a cloud computer without an account at a provider?',
          'Yes, if your Home provides them. The machine picker then has an entry for your own hours and one for each Team whose plan includes hours for you, with what is left. How many hours are included is a preview and may change. You need no provider account and see no key. Hours count only while the computer runs. When they run out it stops, and it can start again when they renew. If you leave the Team or the plan no longer includes hours, its files stay for 30 days after the stop. The operator of the Home can technically read what is on them. An encrypted Account uses them for Workflows that run with all your devices off. If your Home offers encrypted Session starts on Boat or E2B, start from a device signed in with your current recovery key and keep it open until the Session starts.',
        ],
        [
          'Can my own Home provide cloud computers to its people?',
          `Yes. The Home’s owners connect ${listNames(providerNames((p) => p.home))} once and set the order. A new computer starts on the first provider that is active, within its limits and has the size; if that start fails, Happier tries the next one. Owners say who may start one: everyone, or only the people and Teams they choose. They also set how many hours each person gets, and the most the Home spends in a day and in a month. On a Home with plans, the plans decide who may start one and for how many hours. Nobody else sees the key.`,
        ],
        [
          'Can a Team bring its own provider account?',
          'Yes. The Team’s owners and admins connect it on the Team’s page, and members start cloud computers there without seeing the key. The provider bills the Team. They set the hours for every member, other hours for single members, and the most the Team spends in a day and in a month. The machine picker says who pays before you start, and so does the computer’s page.',
        ],
        [
          'Where do I see which cloud machines are running, and stop them?',
          'In Machines, under Cloud. Each row says who pays and, while the machine runs, when it stops by itself. The page of a cloud computer your Home provides also shows the hours left. Stop and wake controls live in the row’s menu, from your phone too. People you only let use a machine see neither the payer nor Stop.',
        ],
        [
          'Can I share a Machine with someone on an encrypted Account?',
          'Yes. Lend compute to another person with an encrypted Account after a clear one-time disclosure so they can open their own Sessions later, with run-only, Session workspace, or full Machine access. An active Session stays on its chosen target until handed off, and you can revoke access whenever you want.',
        ],
        [
          'Can a cloud machine stay on, so I don’t wait for it to start?',
          'Yes. In a Machine Pool, set Keep ready on a preset your Home runs. That many machines stay on day and night, so you see about how many hours a day that uses before you save. You can stop one at any time, and setting the number back to 0 lets them sleep again.',
        ],
        [
          'Can I spin up a cloud sandbox from my phone or browser without a laptop online?',
          `Yes for ${listNames(providerNames((p) => p.browser))}. Picking one reserves nothing while you write. A saved preset that your Home runs can also make a Hetzner or DigitalOcean server, unless your Account is end-to-end encrypted. Other providers that are set up over SSH, like Fly, need the desktop or mobile app, or one of your machines online, to finish the setup.`,
        ],
        [
          'What does Remote Workspaces install on my Coder box or SSH server?',
          'No background daemon or permanent service. Happier copies a small static helper into your home directory that runs only while a Project panel, Terminal, or Session is open and exits with zero idle processes; Forget removes the Happier link without deleting your workspace.',
        ],
        [
          "Will Memory Guard ever kill an agent I'm actively working with?",
          'No. Guard is off by default and acts only when the operating system reports memory pressure that lasts. It stops idle browsers first, then unused dev servers, then idle sessions you can resume, and never touches working sessions, waiting approvals or plain terminals.',
        ],
        [
          'Can my team create cloud sandboxes without sharing cloud API keys?',
          'Yes. Share a team preset and turn on Members may create (off by default). Teammates create approved sandboxes within the limits and retention the team sets, and never receive the cloud keys.',
        ],
        [
          'How does Session Handoff handle my files when moving between machines?',
          "Moving the session and moving files are separate choices in the same handoff sheet. The other computer can be a colleague’s, too, and you can take the session back later; what can’t come along is said before you press. The session keeps its ID and every message (Claude, OpenCode, and supported Codex sessions), and for files you choose Keep updated, Copy once, Mirror exactly, Keep both in sync, or Don't move files. Keep updated keeps both sides matching afterwards. Check in from your phone meanwhile, and hand it back later the same way.",
        ],
      ],
    },
  ],

  close: {
    title: 'Run every session where it fits best.',
    text: 'Code directly on your laptop, keep risky runs in sandboxes on your own machines, send heavy suites to a team server, and start a cloud sandbox when you press Send, all from one encrypted workspace.',
    gaTitle: 'Run every session where it fits best.',
    gaText: 'Code directly on your laptop, keep risky runs in sandboxes on your own machines, send heavy suites to a team server, and start a cloud sandbox when you press Send, all from one encrypted workspace.',
  },
};
