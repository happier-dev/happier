// Remote workspaces (/features/remote-workspaces): a folder on a computer far away feels like one on your own desk. Seven live scenes
// (../scenes/remote-workspaces) tell it, each one familiar thing: a desk drawer, music boxes, the Project itself, a tattoo parlour, a
// tug-of-war, twins, a bear in winter. Truth: apps/docs organize/projects-and-worktrees and apps/remote-hosts; the screenshots are real
// captures. Moving a session, sandboxes and pools belong to Machines, setting a server up belongs to Servers: this page links to them.
import { workerPoolHTML, mountWorkerPool } from '../engines/worker-pool.js';
import { pickerFigure } from '../engines/machine-picker.js';
import { PROVIDERS } from '../engines/machine-providers.js';
import { btn as auiBtn, choices as auiChoices, notice as auiNotice } from '../engines/aui.js';
import { facts } from '../scenes/markup.js';
import * as bear from '../scenes/remote-workspaces/bear.js';
import * as boxes from '../scenes/remote-workspaces/boxes.js';
import * as drawer from '../scenes/remote-workspaces/drawer.js';
import * as project from '../scenes/remote-workspaces/project.js';
import * as tattoo from '../scenes/remote-workspaces/tattoo.js';
import * as tug from '../scenes/remote-workspaces/tug.js';
import * as twins from '../scenes/remote-workspaces/twins.js';

/** A part of a real capture (source px of a 2x frame); `mcrop` is what a phone shows of it. */
const lab = (id, crop, mcrop = crop) => ({ lab: `remote-workspaces/${id}`, size: [2880, 1880], crop, mcrop });
const media = (id, crop, mcrop = crop) => ({ r11: `remote-workspaces/${id}`, size: [2880, 1880], crop, mcrop });
const PROJECT_LIST = lab('project-ok-ok', [953, 232, 1690, 838], [953, 232, 1150, 838]);
const BROWSE_DIALOG = lab('browse-tree-ok', [801, 160, 1280, 1155], [801, 160, 820, 900]);
const WHERE_COPY = lab('where-copy', [770, 725, 1440, 890], [1060, 845, 850, 760]);
const WHERE_IN_PLACE = lab('where-open', [770, 725, 1440, 890], [1060, 845, 850, 760]);
const BACK_REVIEW = lab('back-review-2', [592, 110, 1690, 900], [598, 330, 1020, 660]);
const BACK_APPLY = lab('back-review-2', [592, 1006, 1690, 774], [1180, 1240, 1100, 550]);
const BACK_CONFLICT = media('back-conflict-2', [592, 110, 1690, 936], [600, 97, 1200, 940]);
const PROJECT_OFFLINE = media('project-offline-2', [920, 230, 1715, 1040], [940, 240, 900, 620]);
/** Below the address line, down to the host's actions. */
const HOSTS_HOST = media('hosts-host-ok', [950, 345, 1670, 556], [955, 350, 1000, 300]);

const ADD_MENU = { lab: 'remote-workspaces/add-menu-ok', size: [2880, 1880] };

const scene = (s, list, more = '') => ({ html: `${s.html}${facts(list)}${more}`, mount: s.mount, bleed: true });

/* What the remote needs: how a folder is reached, and the three cases (docs apps/remote-hosts "Use SSH folders in a Project"). */
const REACH = [['Your phone, laptop or browser', 'Where you read, review and steer'], ['studio-mac, your controller', 'An online Happier machine. Runs the agent’s runner and keeps your Git keys'], ['api-dev, the remote folder', 'Your files, plus a small helper only while you use them']];
const CASES = [
  ['Linux servers and Coder workspaces', 'Temporary helper only', 'The first time, Happier copies a 1.4 MB helper into <code>~/.happier</code> on the server. It runs only while a panel, Terminal or session uses the folder. No persistent Happier daemon or sign-in lives there.'],
  ['Windows and other servers', 'Set up as machine', 'There is no helper for them, so the folder chooser offers Set up as machine instead. The server then joins as a full Happier machine with sessions, Files and Terminal.'],
  ['When your controller goes offline', 'Reached through studio-mac, which is offline', 'The Project keeps what was already loaded on screen and names the machine to bring back. Bring it online and the folder works again; nothing on the server is touched.'],
];
const needsHTML = `<div class="rw-nd"><ol aria-label="How a remote folder is reached">${REACH.map(([t, d]) => `<li><b>${t}</b><span>${d}</span></li>`).join('')}</ol>
  <ul>${CASES.map(([t, tag, d]) => `<li><h3>${t}</h3><small>${tag}</small><p>${d}</p></li>`).join('')}</ul></div>`;

/* The app's sheet for adding a machine to a folder: which kind of copy, what waits for you, Pause and Stop. */
const SYNC_MODES_HTML = `<div class="aui aui--sheet" role="img" aria-label="Sync api-server from dev-box-2 to this Mac: Editable copy is chosen over Replica and Exact replica, the sync is 62% done, two files changed on both sides wait for review, and the sync can be paused or stopped.">
  <div class="aui-body">
    <div class="aui-sheet__h"><b>api-server on this Mac</b><small>From dev-box-2 · syncing, 62%</small></div>
    ${auiChoices([
      { label: 'Replica', sub: 'Follows dev-box-2' },
      { label: 'Exact replica', sub: 'Replaces this folder to match' },
      { label: 'Editable copy', sub: 'Edits on both sides sync', on: true },
    ])}
    ${auiNotice({ tone: 'needs', title: '2 files changed on both sides', acts: auiBtn('Review') })}
    <div class="aui-acts">${auiBtn('Pause')}${auiBtn('Stop', 'danger')}</div>
  </div>
</div>`;

export default {
  docs: 'https://docs.happier.dev/organize/projects-and-worktrees#open-a-folder-in-a-remote-workspace',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'The folder is far away.<br>It opens on your desk.',
    lede: 'Open a folder on a Linux server over SSH, or in your Coder workspace, from desktop or phone, with nothing to install there first.',
    scene: drawer.html,
    mount: drawer.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'ecosystem',
      aria: 'Works with your remote workspaces, servers, sandboxes and agents',
      groups: [
        {
          label: 'Folders on servers you already have',
          items: [
            { mark: 'linux', label: 'Linux over SSH', note: 'glibc and musl' },
            { mark: 'windows', label: 'Windows over SSH', note: 'Set up as Machine' },
            { mark: 'coder', label: 'Coder' },
          ],
        },
        {
          label: 'Fresh sandboxes',
          // Ready local sandboxes plus every provider that starts one in the cloud (from the shared machine provider list).
          items: PROVIDERS.filter((p) => p.ready || p.where === 'cloud' || (p.where === 'server' && p.id !== 'ssh' && p.id !== 'coder')).map((p) => ({ mark: p.mark, label: p.name })),
        },
        {
          label: 'Agents',
          items: [
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'opencode', label: 'OpenCode' },
            { mark: 'antigravity', label: 'Antigravity' },
          ],
        },
      ],
    },

    {
      type: 'custom',
      id: 'how-it-works',
      title: 'Open it, and it plays.<br>Close it, and it’s quiet.',
      lede: 'A small helper runs on the server while you use the folder, and only then. No persistent daemon, no background service.',
      ...scene(boxes, [
        ['It brings itself along', 'The first time, Happier copies a 1.4 MB helper into <code>~/.happier</code>. The file stays there; nothing keeps running.'],
        ['Open means in use', 'It runs while a Project panel, a Terminal or a session uses the folder. They all share one connection.'],
        ['No Happier sign-in over there', 'Your account, your SSH keys and your Git tokens stay on your side.'],
        ['Windows, or something rarer?', 'Then the folder chooser offers <a href="#needs">Set up as machine</a> instead.'],
      ]),
    },
    {
      type: 'spotlights',
      id: 'add-a-folder',
      label: 'Add a folder on a server',
      items: [
        {
          id: 'attach',
          title: 'Pick the folder. That’s the setup.',
          text: 'In Projects, choose Add project, then A folder on a server. Pick a Coder workspace from your account or a saved Linux SSH host, and browse to the folder. The first time over SSH you see the host’s fingerprint, and you decide whether to trust it.',
          points: [
            '<b>Your Coder workspace as it is.</b> Nothing new is created.',
            '<b>Cancel halfway, start again.</b> It picks up where you were instead of making a duplicate.',
            '<b>Same repo here already?</b> Both checkouts join one Project.',
          ],
          pic: { ...BROWSE_DIALOG, alt: 'A folder on a server: the folders of /home/coder on api-dev, with api selected and Use.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'project-first',
      title: 'Look around first.<br>No agent needed.',
      lede: 'Open the Project and work in it before any agent starts: read the code, check what changed, search it and run commands, all on the server.',
      ...scene(project, [
        ['A Project like any other', 'A folder on your laptop, a Coder workspace or a Linux SSH server. It opens without starting an agent. <a href="/features/projects">What a Project keeps in one place</a>.'],
        ['Commit and push safely', 'Git push uses credentials kept on your own machine, so tokens never reach the server.'],
        ['A session when you need one', 'New session starts from the Project, with the agent in the folder itself or in a reviewed copy.'],
        ['More on each', '<a href="/features/files">Files &amp; transfers</a>, <a href="/features/terminal">Terminal</a> and <a href="/features/browser#local-services">Project Services</a>.'],
      ]),
    },
    {
      type: 'spotlights',
      id: 'real-folder',
      label: 'A remote folder in the app',
      items: [
        {
          id: 'panels',
          wide: true,
          title: 'You’d never know it’s remote.',
          text: 'Files that update live, Git status, diffs and history, search with ripgrep across the folder, and a real Terminal. It looks like the folder next to it, because it works like it.',
          points: [
            '<b>It always says where you are.</b> The header shows the server, the machine it is reached through, and the branch.',
            '<b>It stays inside the folder.</b> Links, pipes and sockets that point outside are refused.',
            '<b>Open only while you look.</b> Files, Git, search and Terminal share one connection.',
          ],
          pic: { ...PROJECT_LIST, alt: 'The api Project’s code on main: the latest commit by Ana Ruiz and the folder list with each file’s last commit.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'copy-back',
      title: 'First on the copy.<br>Then for real.',
      lede: 'Let the agent work on a copy of the folder on your own machine. You look at every change, and only what you approve reaches the server.',
      ...scene(tattoo, [
        ['The server isn’t touched', 'Claude Code, Codex, OpenCode or Antigravity edits the copy inside your machine’s sandbox. The server’s files stay as they are meanwhile.'],
        ['Somebody changed it over there?', 'Then you see both versions, and that file stays out unless you pick the copy’s.'],
        ['Only the files come back', 'Commits, Git hooks and settings stay in the copy, and archiving removes it.'],
      ]),
    },
    {
      type: 'walk',
      id: 'bring-it-back',
      title: 'Bring changes back.',
      lede: 'The same thing in the app.',
      beats: [
        { station: 'Copy', icon: 'folder', title: 'Copy the folder to your machine', text: 'The remote folder, uncommitted edits included, is copied once. Ignored files stay behind, and you watch the progress (<code>140 of 320 MB</code>).', pic: { ...WHERE_COPY, alt: 'The composer’s Where menu with Copy once chosen: on your own machine, in a copy.' } },
        { station: 'Review', icon: 'review', title: 'Review every changed line', text: 'Bring changes back lists each changed file with its diff (<code>6 files changed since 10:43</code>).', pic: { ...BACK_REVIEW, alt: 'Bring changes back: 6 files changed since 10:43, with the diff of refresh_test.go line by line.' } },
        { station: 'Choose', icon: 'branch', title: 'Changed on both sides? You pick', text: 'If someone changed a file on the server meanwhile, you see both and choose one.', pic: { ...BACK_CONFLICT, alt: 'refresh.go changed in both places: the two versions side by side, and it keeps yours unless you bring the copy’s.' } },
        { station: 'Apply', icon: 'check', title: 'Apply what you reviewed', text: 'Apply sends the changed files back to the server (<code>Apply 6 files</code>). A file someone also changed there stays out unless you pick the copy’s version.', pic: { ...BACK_APPLY, alt: 'The other changed files, one new and one deleted, above Cancel and Apply 6 files.' } },
      ],
    },
    {
      type: 'spotlights',
      id: 'where-it-runs',
      label: 'Where the agent runs',
      items: [
        {
          id: 'where-chip',
          flip: true,
          title: 'Or right on the server.',
          text: 'One Where chip in the composer decides. In the workspace itself, nothing is copied: the agent uses the server’s compilers, GPUs, databases and installed dependencies directly, and edits, diffs and terminal output stream to your desktop or phone over the same encrypted connection.',
          points: [
            '<b>In a copy, you choose how.</b> Copy once is the default, with Git clone, one-way sync and two-way sync when you need them. The copy sits inside the sandbox your Isolation settings choose.',
            '<b>Your panels stay open.</b> Ending a session never closes Files or Terminal. Close everything, and the helper exits.',
            '<b>Errors match the real folder.</b> Code intelligence and go-to-definition start on the server.',
            '<b>Another branch, another machine.</b> Open any remote branch elsewhere in two clicks from the branch picker.',
          ],
          pic: { ...WHERE_IN_PLACE, alt: 'The composer’s Where menu with In api-dev chosen: the agent works in the workspace’s own files, and the chip reads api-dev.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'worker-pool',
      title: 'Too heavy for one laptop?<br>Call the others.',
      lede: 'You and your agent edit locally. Tests, typechecks, builds and searches go to your other machines, and you read the output while they run.',
      ...scene(tug, [
        ['Everybody has the same code', 'Before a job starts, its computer gets your folder as it is, so it runs on what you just typed.'],
        ['The best one gets the job', 'Each job lands on the best online worker, in the order you set. One that is off is left out, and a busy one lets the job wait in line. All asleep? A cloud computer can start for it.'],
        ['Your laptop stays cool', 'And quiet. The heavy lifting happens somewhere with more fans. <a href="/features/parallel-agents">Many agents, one quiet laptop</a>.'],
      ]),
    },
    {
      type: 'custom',
      id: 'pool-at-work',
      title: 'Watch the pool at work.',
      lede: 'Edit on your laptop. Run the heavy work on a pool: tests, builds and searches, or a folder that syncs both ways.',
      html: workerPoolHTML(),
      mount: mountWorkerPool,
    },

    {
      type: 'custom',
      id: 'sync-modes',
      title: 'Dressed alike.<br>As strictly as you like.',
      lede: 'Keep the same folder on your laptop, your desktop and a VPS. You choose how closely each one follows.',
      ...scene(twins, [
        ['Replica', 'Follows the source, and keeps files that exist only at the destination.'],
        ['Exact replica', 'Replaces the destination to match. It can remove files there, so it asks for your approval.'],
        ['Editable copy', 'Edits on both sides sync. When a file changed on both, you see the two versions <a href="/features/parallel-agents#both-changed">and choose</a>.'],
        ['What moves is up to you', 'Your .gitignore and patterns decide what travels over Happier’s encrypted connection.'],
      ]),
    },
    {
      type: 'spotlights',
      id: 'choose-sync',
      label: 'Add a machine to a folder',
      items: [
        {
          id: 'follow',
          title: 'Choose how a folder follows&nbsp;you',
          text: 'Add a machine with the same repository, then pick how it syncs. That is one sheet, and it stays honest about what is going on.',
          points: [
            '<b>Conflicts wait for you.</b> When a file changed on both sides, you see both versions and choose.',
            '<b>Pause or Stop any time.</b> A paused sync resumes where it left off; Stop leaves both folders as they are.',
          ],
          pic: { html: SYNC_MODES_HTML, ar: 1, w: 460 },
        },
      ],
    },

    {
      type: 'custom',
      id: 'stopped',
      title: 'It went to sleep.<br>Your files didn’t.',
      lede: 'When a Coder workspace stops, its files stay on your screen. Wake it from your phone when you need it.',
      ...scene(bear, [
        ['Nobody pokes it', 'Happier never checks on a sleeping workspace in the background, so it can stay asleep.'],
        ['Start wakes it', 'Files and Git fill in again as soon as it is up.'],
        ['Forget isn’t delete', 'Forget removes the workspace from Happier without touching a single file on the server.'],
      ]),
    },
    {
      type: 'tabs',
      id: 'workspace-tabs',
      title: 'And when things change.',
      lede: 'A second computer, a dropped connection, another server: all handled.',
      railLabel: 'Sync, recovery and saved hosts',
      items: [
        {
          id: 'linked-workspaces',
          label: 'Linked workspaces',
          icon: 'devices',
          title: 'Keep one repo synced across your laptop, desktop, and VPS',
          text: "Add a matching machine from a folder's Available on list and <a class=\"ed-inline-link\" href=\"#sync-modes\">choose how it syncs</a>. Your .gitignore and patterns decide what moves over Happier's encrypted connection, and when a file changed on both sides you see both versions and choose.",
          pic: {
            ...BACK_CONFLICT,
            alt: 'Conflict review diff comparing local and remote versions side by side with one-press resolution.',
          },
          cap: 'A file changed on both sides: you see both versions and decide which one wins.',
        },
        {
          id: 'offline',
          label: 'Offline and back',
          icon: 'sessions',
          title: 'Lose the connection, keep the folder on screen, pick up when it returns',
          text: 'When the machine that reaches the server goes offline, the Project says so plainly and keeps the last files, Git state and history on screen. When it reconnects, files, Git and live updates come back on their own. Need the session itself somewhere else? <a class="rw-inline-link" href="/features/machines#handoff">Hand it to another machine →</a>',
          pic: {
            ...PROJECT_OFFLINE,
            alt: 'The api Project while the machine that reaches api-dev is offline: an offline notice above the last-known folder list.',
          },
          cap: 'Offline: the last-known folder stays on screen until the connection is back.',
        },
        {
          id: 'remote-hosts',
          label: 'Saved SSH hosts',
          icon: 'server',
          title: 'Save a server once, then choose what Happier does with it',
          text: 'Save a host once in Settings, under Remote hosts, and choose what to do with it: use its folders with a temporary helper, set it up as a full machine, connect to it, or run a relay there. Test the connection, install or update Happier and its background service from the same page. Supported Linux servers need no persistent daemon; Windows servers are offered Set up as machine instead.',
          pic: {
            ...HOSTS_HOST,
            alt: 'A saved SSH host, gpu-box: Use this host with Set up as machine, Use folders here without installing Happier, Connect, and relay actions, then Happier on this host with install and service actions.',
          },
          cap: 'One page per server: use its folders, set it up as a machine, or manage Happier on it.',
        },
        {
          id: 'sandboxes-cloud',
          label: 'Fresh sandboxes',
          icon: 'machines',
          title: 'Need a fresh isolated box instead of an existing folder?',
          text: 'Start a Docker or Lima sandbox on your own computer, or a cloud one on Vercel, E2B, Daytona and more, from the same picker. Your folders are never mounted into it, and prepared images never hold your keys. <a class="rw-inline-link" href="/features/machines">Explore Machines and sandboxes →</a>',
          pic: pickerFigure({
            label: 'Sandbox and machine providers in the picker',
            alt: 'The machine picker with its new-machine presets, and the sandbox and cloud providers it can start around it.',
          }),
          cap: 'Machines, servers and sandboxes in one picker.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'needs',
      title: 'What the server needs.',
      lede: 'Happier and the agent’s runner stay on one of your own online machines. The server only holds your files and, while you use them, a tiny helper.',
      html: needsHTML,
    },
    {
      type: 'gets',
      id: 'gets',
      title: 'Work on remote code<br>like a local folder.',
      items: [
        {
          icon: 'cloud',
          href: '#attach',
          title: 'No persistent daemon required',
          text: 'Open a supported Linux SSH folder or Coder workspace as a Project. Happier uses a temporary helper on supported SSH hosts; nothing keeps running after.',
        },
        {
          icon: 'folder',
          href: '#panels',
          title: 'Files, Git, search and Terminal',
          text: 'Browse trees, run ripgrep, commit and push without copying tokens to the server, and pop a shell before any agent starts.',
        },
        {
          icon: 'agent',
          href: '#where-chip',
          title: 'On the server, or in a reviewed copy',
          text: 'Run agents right in the remote folder, or on your own machine in a copy, and review every changed line before it goes back.',
        },
        {
          icon: 'devices',
          href: '#worker-pool',
          title: 'Sync your repo, offload heavy work',
          text: 'Keep a repo in sync across laptop, workstation and VPS, and send tests, builds and searches to a pool of workers.',
        },
        {
          icon: 'sessions',
          href: '/features/machines#handoff',
          title: 'Hand a live session to another machine',
          text: 'Move a running Claude or OpenCode session to another machine or preset, keeping the same session and every message.',
        },
        {
          icon: 'lock',
          href: '#under-hood',
          title: 'Remote stays remote, keys stay encrypted',
          text: 'Remote folders never fall back to your local disk, SSH keys stay encrypted, and Forget never deletes remote files.',
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'What ties near and far together.',
      items: [
        {
          icon: 'branch',
          title: 'Git worktrees &amp; service ports',
          text: 'Switch between the main checkout and Git worktrees in one Project, with separate review comments and service ports. Happier copies selected Git-ignored config into new worktrees and recognizes squash- and rebase-merged branches. When New Session creates a worktree, a noninterrupting note shows copied, skipped, and refused paths.',
        },
        {
          icon: 'team',
          href: '/features/teams',
          title: 'Share where a repo lives',
          text: 'Tell teammates where a repo lives without sharing your credentials, and approve its shared setup once, until someone changes it.',
        },
        {
          icon: 'workflow',
          href: '/features/workflows',
          title: 'Workflows on remote Projects',
          text: 'A saved Workflow keeps running on the remote checkout you chose and never quietly switches to your own disk.',
        },
        {
          icon: 'terminal',
          title: 'Workers, placement and command queue',
          text: 'Give each worker its own worktree or let them share one, on any Machine you allow. Send builds and tests to a faster computer; the result comes back to your folder.',
        },
        {
          icon: 'folder',
          title: 'Same-repo automatic grouping',
          text: 'Attaching a remote folder for a repo you already have locally groups both checkouts under one Project.',
        },
        {
          icon: 'terminal',
          href: '/features/terminal',
          title: 'A Terminal in the remote folder',
          text: 'Open a shell at the root of the remote folder from desktop or phone, before or while an agent works there.',
        },
        {
          icon: 'database',
          href: '/features/databases',
          title: 'Worktree databases &amp; traces',
          text: 'Inspect per-worktree database queries and OpenTelemetry traces alongside your code.',
        },
      ],
    },

    {
      type: 'ledger',
      id: 'under-hood',
      title: 'Safety, sync and the CLI.',
      rows: [
        {
          title: 'Remote folders stay remote',
          claim: "A remote Project can never be mistaken for a folder on your own computer, so nothing silently reads or writes the wrong disk.",
          body: "Every remote Project remembers exactly which server it lives on. Files, Git, Search, file transfer, and language servers all go through the same path to that server, there is no fallback to a same-named folder on your controller.",
          specs: [
            ['Location', 'Each Project is pinned to its server'],
            ['On the server', 'A small, sandboxed helper reads and writes files'],
            ['Guards', 'Refuses pipes, sockets, and links that point outside the folder'],
            ['Targets', 'Verified on Linux x64/arm64 (glibc &amp; Alpine musl)'],
          ],
          pic: {
            ...PROJECT_LIST,
            alt: 'Remote Project api on api-dev whose files and Git history come from the server it is pinned to.',
          },
          cap: 'Remote Projects stay pinned to their server, verified on Linux x64/arm64 (glibc & Alpine musl).',
        },
        {
          title: 'Encrypted Projects & SSH credentials',
          claim: 'Your list of Projects and your saved remote hosts are end-to-end encrypted on encrypted Accounts.',
          body: 'Your list of Projects and your saved remote hosts are end-to-end encrypted on encrypted Accounts, so the server never sees them. SSH keys and passwords stay in your saved secrets, are used only for the moment they are needed, and never appear in command lines, logs, or transcripts.',
          specs: [
            ['Projects', 'End-to-end encrypted'],
            ['Saved hosts', 'End-to-end encrypted'],
            ['Git auth', 'Host-only Git credential forwarding'],
            ['SSH trust', 'First-time SSH host-key fingerprint pinning'],
          ],
          pic: {
            ...HOSTS_HOST,
            alt: 'Encrypted list of saved remote hosts with stored SSH keys and pinned host-key fingerprints.',
          },
          cap: 'Encrypted Projects and hosts; SSH and Git credentials stay on your own machine.',
        },
        {
          title: 'Mutagen fork licence & encrypted transport',
          claim: "Linked Workspaces reconcile through a separately installed, pinned, checksum-verified Happier fork of Mutagen under mixed MIT + SSPL (while Happier itself remains MIT).",
          body: "Linked Workspaces reconcile through a separately installed, pinned, checksum-verified Happier fork of Mutagen under mixed MIT + SSPL (while Happier itself remains MIT), traveling over Happier's authenticated encrypted machine connection.",
          specs: [
            ['Licence', 'Mixed MIT + SSPL Mutagen fork'],
            ['Integrity', 'Pinned &amp; checksum-verified'],
            ['Scale', 'Zero arbitrary link cap'],
            ['Transport', 'Pauses on failure (never falls back to unprivate transport)'],
          ],
          pic: {
            ...BACK_CONFLICT,
            alt: 'Linked Workspace conflict inspection backed by the checksum-verified Mutagen fork over Happier encrypted transport.',
          },
          cap: 'Separately installed, checksum-verified Mutagen fork (mixed MIT + SSPL) over encrypted transport.',
        },
        {
          title: 'CLI, Actions & current limits',
          claim: 'Every workspace, sync, conflict, and remote-host flow is available from the app, the CLI, and to agents.',
          body: 'Every workspace, sync, conflict, and remote-host flow is available from the app, the CLI, and to agents through MCP. Where a remote Project does not support Project Scripts or background helpers, the app says so plainly.',
          specs: [
            ['Projects CLI', '<code>happier projects open|workspace</code>'],
            ['Sync CLI', '<code>happier workspace sync …</code>'],
            ['Enroll CLI', '<code>happier machine enroll --ssh</code>'],
            ['Platforms', 'Linux and macOS SSH hosts'],
          ],
          pic: {
            ...ADD_MENU,
            alt: 'Add project menu with Coder and SSH remote workspace options.',
          },
          cap: 'The same flows from the app, the CLI and agents, with current limits stated plainly.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Remote Workspaces',
      items: [
        [
          'Does Happier install a daemon or background service on my remote server?',
          'No. Happier copies a small static helper into your home directory that runs only while a Project panel, Terminal, or Session is open and exits immediately when you close it, leaving zero idle remote processes.',
        ],
        [
          'Which remote workspaces work without a persistent daemon?',
          'Supported Linux SSH servers (x64 and arm64, including Alpine) and existing Coder workspaces use a temporary helper with no persistent Happier daemon. Windows servers are offered Set up as machine instead, and cloud sandboxes like Daytona or E2B run as machines Happier creates for you.',
        ],
        [
          'What happens if I click Forget on an attached workspace?',
          'Forget removes the attachment inside Happier without touching your workspace or files on the server. Because Forget never writes to the remote host, the small helper binary stays on disk with nothing running.',
        ],
        [
          'How is Copy once different from Linked Workspaces?',
          'Copy once copies the files when a session starts, costs nothing on the server while idle, and lets you review every change with Bring changes back. Linked workspaces keep folders in sync continuously across your machines, and show you both versions when a file changed on both sides.',
        ],
        [
          'Do my SSH keys or Git tokens get copied onto the remote server?',
          'No. SSH passwords and private keys stay in your end-to-end encrypted Saved secrets on your own machine, used only at the moment they are needed and never shown in commands, logs or transcripts. Git clone and push credentials stay on your machine too.',
        ],
        [
          'What happens if my Coder workspace sleeps or my controller goes offline?',
          'Happier never checks on a sleeping workspace in the background. A stopped Coder workspace keeps your last files on screen with a Start button, and if your machine goes offline the last files and Git state stay visible and come back to life on their own when it reconnects.',
        ],
        [
          'What licence does the Linked Workspaces sync engine use?',
          "Happier’s apps, CLI and daemon are MIT-licensed. Workspace sync reconciliation uses a separately installed, pinned, checksum-verified Happier fork of Mutagen under a mixed MIT + SSPL licence, never bundled into Happier's source archives.",
        ],
        [
          'Can I move a live agent session from my laptop to a remote box?',
          "Yes. Session Handoff moves a running Claude, OpenCode, or supported Codex session while keeping the exact Session ID and transcript, and lets you pick Keep updated, Copy once, Mirror exactly, Keep both in sync, or Don't move files in the same sheet.",
        ],
      ],
    },
  ],

  close: {
    title: 'Bring any server folder<br>to your desktop and phone.',
    text: 'Open your Coder and Linux SSH workspaces with zero daemon install, review every agent diff before it lands, and keep your machines in sync.',
    gaTitle: 'Bring any server folder to your desktop and phone.',
    gaText: 'Attach existing Coder and Linux SSH workspaces with zero daemon install, review every agent diff before it lands, and keep your machines in sync.',
  },
};
