// Projects and worktrees (/features/projects): one place for each repository, and a copy of the code for each agent. The scenes are everyday places
// (a holiday house, a town hall, a pantomime horse, a cinema, a line dance, a desk full of mugs), except the setup review, which is the app itself.
// Truth: apps/docs organize/projects-and-worktrees, the projects.* Actions and the app's own words; the screenshots are the app's.
import { facts } from '../scenes/markup.js';
import * as dance from '../scenes/projects/dance.js';
import * as horse from '../scenes/projects/horse.js';
import * as house from '../scenes/projects/house.js';
import * as mugs from '../scenes/projects/mugs.js';
import * as review from '../scenes/projects/review.js';
import * as seats from '../scenes/projects/seats.js';
import * as windows from '../scenes/projects/windows.js';

const scene = (s, list) => ({ html: s.html + facts(list), mount: s.mount });
const FIRST_DAY = (id, size) => ({ r11: `team-first-day/${id}`, size });

export default {
  docs: 'https://docs.happier.dev/organize/projects-and-worktrees',
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Open a project.<br>It knows how to start.',
    lede: 'Three weeks later, on another computer: the code, the changes, the scripts and the dev servers are in one place, and one press gets them going.',
    scene: house.html,
    mount: house.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'one-place',
      bleed: true,
      title: 'Everything about a project<br>at one window.',
      lede: 'What changed? Does it run? What is live? Open the project and look, instead of asking the terminal, the editor and three browser tabs.',
      ...scene(windows, [
        ['Without an agent', 'Read the code, stage lines, commit and open a terminal. Start a <a href="/features/sessions">session</a> when you need one. <a href="/use-cases/inherited-project">Take over a project nobody can explain</a>.'],
        ['As you left it', 'Your tabs, panels, drafts and the copy you were working in are there when you come back.'],
        ['Since you were here', 'The overview starts with what needs you, what didn’t work and what came back, from every session of the project. Answer a question right there. Below it stand changes, scripts, sessions and the README as widgets: arrange them, or make a second dashboard and share it.'],
        ['On your phone, too', 'Each page gets the whole screen, for the same project and the same copy of the code.'],
      ]),
    },
    {
      type: 'custom',
      id: 'worktrees',
      bleed: true,
      title: 'Every agent gets<br>a copy of its own.',
      lede: 'That copy is a Git worktree: the same code in a second folder, with a branch of its own. Two agents can work at once, and nobody types over anybody.',
      ...scene(horse, [
        ['You choose when you start', 'A new copy, one you already have, or none. Or every new session gets its own, or only while another one is working there.'],
        ['Your local files come along', 'Git leaves files like <code>.env.local</code> behind. Name them once in <code>.worktreeinclude</code>, and each new copy gets them.'],
        ['Notes stay with their copy', 'Comments on a diff belong to the copy you wrote them in. Start a session there, and they go along.'],
        ['Somebody’s pull request', 'Open it in a copy of its own and try it. What you were doing stays as it is.'],
      ]),
    },
    {
      type: 'custom',
      id: 'ports',
      bleed: true,
      title: 'Three dev servers.<br>No fight over port 3000.',
      lede: 'A port is the number at which your browser finds an app, and only one app can have it. So each worktree gets numbers of its own.',
      ...scene(seats, [
        ['The numbers stay', 'Stop a server today and start it tomorrow: the copy keeps its ports until you remove it or choose new ones.'],
        ['One line in the project file', 'Say how many ports a copy needs. Your commands receive them as <code>PORT</code> and as numbered values.'],
        ['What it can’t change', 'If 3000 is written into your code, it stays 3000. Let your app read <code>PORT</code>, and it moves.'],
        ['Logs beside the server', 'Start, stop and restart from the project, follow the output, and <a href="/features/browser">open the app</a> next to it.'],
      ]),
    },
    {
      type: 'spotlights',
      id: 'on-every-computer',
      label: 'One project on several computers',
      items: [
        {
          wide: true,
          title: 'One project, wherever it lies.',
          text: 'The laptop, the devbox and the server have the same repository? Then it is one project, with its computers and worktrees under it. Pick one, and the files, changes, terminal and dev servers follow.',
          points: [
            'Start a session from here, and it begins in the copy you are looking at.',
            'A computer that is asleep says so, and when it was last seen. Its files are back when it is.',
            'Carry on elsewhere: open the same branch on another computer from the same menu.',
          ],
          pic: {
            ...FIRST_DAY('two-checkouts', [2880, 1800]),
            crop: [0, 0, 2880, 1472],
            narrow: { ...FIRST_DAY('phone-ports', [972, 1008]), crop: [0, 0, 972, 1008], alt: 'The dev servers of one worktree on a phone: web, api and postgres, each on its own port.' },
            alt: 'The project acme/web in Happier. On the left its devbox with three worktrees: main, fix-cart-badge and checkout-v2. On the right the dev servers of fix-cart-badge, web, api and postgres on their own ports, and the web servers of the other two worktrees running beside them.',
          },
        },
      ],
    },
    {
      type: 'custom',
      id: 'project-file',
      bleed: true,
      title: 'It works on<br>everybody’s computer.',
      lede: 'A small file in the repository names the tools, the setup steps, the scripts and the dev servers. Whoever opens the project gets the same start.',
      ...scene(dance, [
        ['It finds what you have', 'Scripts in <code>package.json</code>, Make, just, Taskfile, mise, Turborepo or Docker Compose. The file points to them, and they stay where they are.'],
        ['Let an agent write it', 'It reads the repository and proposes the file. You read the request first, and nothing starts until you send it.'],
        ['Changes just for you', 'Another port, one more step: keep it for yourself, without touching the repository.'],
        ['Share it with a team', 'Hand the setup to a <a href="/features/teams">team</a>. When it changes, everybody sees before and after, and accepts it or keeps what they have.'],
      ]),
    },
    {
      type: 'custom',
      id: 'review',
      title: 'You read it once.<br>Then it runs.',
      lede: 'A repository can’t start anything on your computer by itself. You see each command first, and say how long your yes counts.',
      ...scene(review, [
        ['Changed means ask again', 'Another command, another tool, or an edit in a script that the setup runs: your yes is used up.'],
        ['Agents can’t say yes', 'They can run your scripts and read the output. Approving the setup is up to you.'],
        ['Secrets by name', 'The file says that a project needs <code>STRIPE_KEY</code>. The value stays in your <a href="/features/secrets">saved secrets</a>.'],
      ]),
    },
    {
      type: 'custom',
      id: 'cleanup',
      bleed: true,
      title: 'Merged copies go.<br>Unfinished work stays.',
      lede: 'After a month, nobody dares to delete the old folders. Happier checks each one, and says why it can go or why it stays.',
      ...scene(mugs, [
        ['Merged in any way', 'It recognises branches that were squashed or rebased on the way in, with Git 2.39 or later.'],
        ['The branch stays', 'Removing a worktree removes the folder. Its branch and commits are still in the repository.'],
        ['It asks a second time', 'With changes that aren’t committed, nothing is deleted at first. It tells you how many would be lost.'],
        ['See what takes the space', 'Every computer lists its worktrees by project and size. You look through the list before anything goes, and the Trash takes what it can bring back. <a href="/features/machines">More on machines</a>.'],
      ]),
    },
    {
      type: 'spotlights',
      id: 'defaults',
      label: 'How new sessions start',
      items: [
        {
          title: 'New sessions know where they are.',
          text: 'A project can say how its sessions begin: which preset, which crews, and what an agent reads and remembers before you type the first word.',
          points: [
            'Set it for yourself, or for everybody who opens the project from the team.',
            'Attach documents that each session reads first, in your order.',
            'Facts from earlier sessions wait in the project’s memory, and you can read and correct them.',
          ],
          link: { href: '/use-cases/project-context', label: 'See what a project remembers' },
          pic: {
            ...FIRST_DAY('project-defaults', [2880, 2258]),
            crop: [904, 318, 1726, 1390],
            narrow: { ...FIRST_DAY('phone-defaults', [972, 1476]), crop: [0, 0, 972, 1000], alt: 'Session defaults on a phone: start as Web review, use subagents from Web.' },
            alt: 'Session defaults of acme/web for the Acme team: start as Web review, use subagents from Web, and three crews listed first.',
          },
        },
      ],
    },
    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything in a project.',
      lede: 'One place for each repository, with or without an agent.',
      items: [
        { icon: 'folder', href: '#one-place', title: 'A page for each question', text: 'Overview, code, changes, scripts, dev servers, deployments, context and memory.' },
        { icon: 'branch', href: '#worktrees', title: 'Worktrees', text: 'Create one with a session, switch between them, and remove them from the same menu.' },
        { icon: 'server', href: '#ports', title: 'Dev servers', text: 'Start them in the copy you are looking at, open them, share them and read their logs.' },
        { icon: 'terminal', title: 'Run any script', text: 'From the Scripts page, from search, or again with one shortcut. The output stays where you can find it.' },
        { icon: 'devices', href: '#on-every-computer', title: 'Several computers', text: 'The same repository on a laptop, a devbox and a server is one project.' },
        { icon: 'file', href: '#project-file', title: 'A project file', text: 'Tools, setup, scripts, dev servers and cleanup steps, in the repository or just for you.' },
        { icon: 'check', href: '#review', title: 'A review before it runs', text: 'Approve the setup for this time, or until something in it changes.' },
        { icon: 'store', title: 'Four ways to open one', text: 'Use a folder you have, make a worktree, clone the repository, or copy it from another computer.' },
        { icon: 'review', title: 'Notes that become work', text: 'Comment on lines while you read, then start a session that has them all.' },
        { icon: 'rocket', href: '/features/deployments', title: 'What is live', text: 'Deployments of the project, their state and their history, beside the code they came from.' },
        { icon: 'database', href: '/features/databases', title: 'Its databases', text: 'Open the database a dev server uses, for exactly the copy you picked.' },
        { icon: 'repeat', href: '#cleanup', title: 'A tidy disk', text: 'Merged copies are offered for removal, unfinished ones are kept.' },
      ],
    },
    {
      type: 'extras',
      id: 'next-to-it',
      title: 'Goes well with.',
      items: [
        { icon: 'file', href: '/features/files', title: 'Files and editor', text: 'Edit, search and commit in the project, on a computer or a phone.' },
        { icon: 'sessions', href: '/features/sessions', title: 'Sessions', text: 'Hand a task to an agent, in the copy you have open.' },
        { icon: 'subagents', href: '/features/agent-swarms', title: 'Agent swarms', text: 'A lead with many workers, each in a worktree of its own.' },
        { icon: 'cloud', href: '/features/remote-workspaces', title: 'Remote folders', text: 'A folder on a server as a project, without installing Happier there.' },
        { icon: 'machines', href: '/features/machines', title: 'Machines and sandboxes', text: 'Run a project on another computer, in a container or in the cloud.' },
        { icon: 'agent', href: '/features/agents', title: 'Agents', text: 'Claude Code, Codex and the others, all in the same project.' },
      ],
    },
    {
      type: 'ledger',
      id: 'details',
      title: 'For the people who read the file.',
      rows: [
        {
          title: 'The project file',
          claim: 'Plain JSON in .happier/project.json. It refers to your scripts instead of copying them.',
          body: 'Edit it in a form or as text. Happier reads the repository’s files to find what it can run, and doesn’t run anything to find out. If a file changed since you opened it, your edits are kept and you compare the two.',
          specs: [['Tools', 'mise, devbox, devenv, Flox, Nix flakes'], ['Scripts', 'package.json, Make, just, Taskfile, Turborepo, mise, devbox'], ['Dev servers', 'Commands, Docker Compose, Procfile'], ['Cleanup steps', 'Run before a worktree’s files are removed']],
          code: { title: '.happier/project.json', html: '{\n  "version": 1,\n  "toolchain": { "kind": "toolchain", "tool": "mise" },\n  "workspace": {\n    "setup": [\n      { "kind": "command", "command": "pnpm install" }\n    ]\n  },\n  "scripts": {\n    "test": { "source": {\n      "kind": "native", "tool": "package_script",\n      "file": "package.json", "target": "test"\n    } }\n  }\n}' },
          cap: 'Your test script stays in package.json. The project file points to it.',
        },
        {
          title: 'Ports for each worktree',
          claim: 'Off until you turn it on. Then you say how many ports each copy gets.',
          body: 'The main server takes the first number as PORT, the others choose theirs. The numbers belong to the worktree on that computer, and are free again when it is removed. If another app has taken one in the meantime, Start says so, and you can choose new ports once the copy’s servers are stopped.',
          specs: [['First port', '<code>PORT</code> and <code>HAPPIER_WORKTREE_PORT</code>'], ['The others', '<code>HAPPIER_WORKTREE_PORT_1</code> and so on'], ['Your own value', 'Wins over the one Happier hands out']],
          code: { title: '.happier/project.json', html: '{\n  "version": 1,\n  "worktreePorts": { "enabled": true, "slots": 2 },\n  "services": {\n    "web": {\n      "source": { "kind": "command", "command": "pnpm dev" },\n      "runtime": { "primary": true }\n    },\n    "api": {\n      "source": { "kind": "command", "command": "pnpm api" },\n      "runtime": { "portSlot": 1 }\n    }\n  }\n}' },
          cap: 'Two dev servers, two ports for every worktree.',
        },
        {
          title: 'Local files in new worktrees',
          claim: 'One path or pattern a line, in .worktreeinclude.',
          body: 'Happier copies the files that Git ignores and that you named here. A file that is already there stays as it is, and links or paths that lead out of the repository are refused. You see which files were copied, skipped and refused.',
          specs: [['Where', 'At the root of the repository'], ['Comments', 'Lines that start with #']],
          code: { title: '.worktreeinclude', html: '# local settings each copy needs\n.env.local\napps/*/.env.local\nnested/**/local.cfg' },
          cap: 'What a fresh copy needs, and Git doesn’t bring.',
        },
        {
          title: 'What your yes covers',
          claim: 'The commands, the tools and the files they run, as they are when you read them.',
          body: 'If the setup calls scripts/setup.sh, the content of that file is part of what you approved. Files a script reads by itself aren’t followed: list them, and a change in them asks again, too. A session that comes back by itself after a crash starts without a setup you haven’t agreed to.',
          specs: [['This time', 'Runs now, asks again next time'], ['Until it changes', 'Counts for you in this project, on each of your computers'], ['Your team', 'Each person approves for themselves']],
          code: { title: '.happier/project.json', html: '{\n  "version": 1,\n  "workspace": {\n    "setup": [\n      { "kind": "command",\n        "command": "bash scripts/setup.sh" }\n    ],\n    "setupInputs": ["scripts/lib.sh", ".tool-versions"]\n  }\n}' },
          cap: 'setup.sh is covered anyway. The two files it reads are listed.',
        },
        {
          title: 'The same from an agent or the CLI',
          claim: 'What you do in a project, an agent can do for you, and it asks first where it should.',
          body: 'Projects, scripts, ports and worktrees are Actions. Agents use them with the approvals you set, and the CLI has them, too. An agent can ask you to approve a setup. It can’t do that for you.',
          specs: [['Look', '<code>projects.list</code>, <code>projects.inspect</code>'], ['Run', '<code>projects.script.run</code>'], ['Copies', '<code>scm.worktree.create</code>, <code>scm.worktree.remove</code>'], ['Ports', '<code>projects.worktree.ports.reassign</code>']],
          code: { title: 'Actions', html: 'projects.list\nprojects.open\nprojects.inspect\nprojects.manifest.update\nprojects.script.run\nprojects.worktree.ports.reassign\nscm.worktree.create\nscm.worktree.remove' },
          cap: 'The Actions behind this page.',
        },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about projects and worktrees',
      items: [
        ['What is a Git worktree?', 'A second folder of the same repository, with another branch checked out. Both folders share the history, so a commit made in one is known in the other. Git has had them for years. Happier creates them with a session, shows them in one list, gives them ports and helps you get rid of them.'],
        ['Do I have to write a project file?', 'No. Add a folder, and you have its files, changes, terminal and sessions. Happier also finds scripts by itself. The file helps when you want one start for everything: tools, setup, dev servers and their ports.'],
        ['Does opening a project start an agent?', 'No. You look, edit, commit and run scripts by yourself. An agent starts when you start a session.'],
        ['Where is everything my agents gave back?', 'Under <b>All results</b>, in the project’s menu and beside <b>Came back</b> in its overview: every page, picture and file that came back to one of its sessions. Each opens in the version the agent gave back, even when its computer is off. See <a href="/features/artifacts#sources">Artifacts</a>.'],
        ['I just cloned something from the internet. Can it run commands on my computer?', 'Not through its project file. Happier reads the file and shows you the commands. The setup and the scripts run after you approved them, as your own user on that computer, so read them as you would read any script.'],
        ['Can two agents work in the same folder after all?', 'Yes, if you want that, for example when one writes and the other reviews. You choose for each session. There is also a setting that gives a new session its own worktree while another one is working in the folder.'],
        ['How does the work get back into main?', 'As always with Git: commit in the worktree, push its branch, open a pull request and merge it. You can do all of it in <a href="/features/files">Files and Git</a>, or let the agent do it. Then the copy is offered for removal.'],
        ['What if I delete a worktree with work in it?', 'At first, nothing. Happier says how many changes would be lost and asks again. Files that Git ignores aren’t counted, so look after those yourself. Commits and the branch stay in any case.'],
        ['Does every worktree need its own installation?', 'It has its own files, so most projects install their packages once in each. That is what the setup steps are for: they run in the new copy after you approved them, and you don’t have to think of it.'],
        ['Do my teammates get my keys with the setup?', 'No. The setup has the names of the values a project needs, never the values. Commands are shared as they are written, so don’t write a key into one.'],
        ['Does it work with a folder on a server?', 'Yes. Browse, search, use Git, open a terminal and start sessions there. Scripts and dev servers from the project file need Happier on that computer. Without it, use the terminal. See <a href="/features/remote-workspaces">Remote workspaces</a>.'],
        ['Do I need Git at all?', 'For worktrees, changes and pull requests, yes. An ordinary folder can be a project, too, with its files, a terminal, scripts and sessions.'],
        ['What happens when I remove a project from Happier?', 'It leaves the list. The files and the sessions stay on the computer, and you can add the project again at any time.'],
      ],
    },
  ],

  close: {
    title: 'Come back in three weeks.<br>It still starts.',
    text: 'One place for each repository, a copy for each agent, and a start you write down once.',
  },
};
