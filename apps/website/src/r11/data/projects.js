// Projects (/features/projects): what a project is, everything that belongs to one, and how it starts. The scenes are everyday places (a garage, a town
// hall, a furniture shop, a bed full of coats, a dinner table, three houses with one cat, a holiday house, a line dance, a pantomime horse, a cinema,
// a desk full of mugs), except the Overview and the setup review, which are the app itself.
// Truth: apps/docs organize/projects-and-worktrees, the projects.* Actions and the app's own words; the screenshots are the app's.
import { facts } from '../scenes/markup.js';
import * as cat from '../scenes/projects/cat.js';
import * as chair from '../scenes/projects/chair.js';
import * as coats from '../scenes/projects/coats.js';
import * as dance from '../scenes/projects/dance.js';
import * as garage from '../scenes/projects/garage.js';
import * as horse from '../scenes/projects/horse.js';
import * as house from '../scenes/projects/house.js';
import * as mugs from '../scenes/projects/mugs.js';
import * as overview from '../scenes/projects/overview.js';
import * as review from '../scenes/projects/review.js';
import * as seats from '../scenes/projects/seats.js';
import * as shoes from '../scenes/projects/shoes.js';
import * as shop from '../scenes/projects/shop.js';
import * as who from '../scenes/projects/who.js';
import * as windows from '../scenes/projects/windows.js';
import * as words from '../scenes/projects/words.js';

const scene = (s, list) => ({ html: s.html + facts(list), mount: s.mount });
const FIRST_DAY = (id, size) => ({ r11: `team-first-day/${id}`, size });

export default {
  docs: 'https://docs.happier.dev/organize/projects-and-worktrees',
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'A project is more<br>than its code.',
    lede: 'It’s also everything you and your agents said about it, what is running, what is live and what you decided. In Happier, all of it is in one place, on your computer and on your phone.',
    scene: garage.html,
    mount: garage.mount,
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
      id: 'just-look',
      bleed: true,
      title: 'Just looking, thanks.',
      lede: 'Open a folder on any of your computers and read its code. Nothing starts: no session, no agent, no setup. The same on your phone.',
      ...scene(shop, [
        ['Every folder tells its story', 'Beside each file and folder stands its last commit, and the README is below. Press History for the rest.'],
        ['Find it by name or by word', 'Go to a file, or search the text of all of them. <a href="/features/search">See Search</a>.'],
        ['Not only for reading', 'Edit, stage single lines, commit and push, or open a terminal in the same folder. <a href="/features/files">See Files</a>.'],
        ['A note for later', 'Comment on lines while you read. Start a session from there, and it gets all of your comments.'],
      ]),
    },
    {
      type: 'custom',
      id: 'monday',
      title: 'Monday, nine o’clock.<br>What did I miss?',
      lede: 'Open the project, and it tells you: what needs you, what didn’t work, and what came back. Not session by session, but all of them together.',
      ...scene(overview, [
        ['The version they gave back', 'A result opens as the agent returned it, also when its computer is off and the work has gone on.'],
        ['Everything that ever came back', '<b>All results</b> lists every page, picture and file from any session of the project. <a href="/features/artifacts#sources">See Artifacts</a>.'],
        ['Arrange it your way', 'Add, move or hide widgets, or make a second dashboard for the launch. <a href="/features/boards">See Boards</a>.'],
        ['Why did we do that?', 'History shows what you were asked here, and what was decided. <a href="/features/decisions">See Decisions</a>.'],
      ]),
    },
    {
      type: 'custom',
      id: 'sessions',
      bleed: true,
      title: 'Which chat was it<br>about the cart?',
      lede: 'Every conversation belongs to the project it’s about. It doesn’t matter which agent you had it with, on which computer, or in which copy of the code.',
      ...scene(coats, [
        ['Start where you left off', 'Press + beside a project. The next <a href="/features/sessions">session</a> starts in its folder, with the agent, model and settings you used there last.'],
        ['Folders and colours', 'Sort a project’s sessions into folders. Give the project a colour, and all of its sessions wear it.'],
        ['One that belongs nowhere', 'A question about dinner needs no project. Start without a folder, and it stays by itself.'],
        ['An agent worked somewhere else?', 'The folder waits under <b>From your sessions</b>. Make it a project, or leave it.'],
      ]),
    },
    {
      type: 'custom',
      id: 'memory',
      bleed: true,
      title: 'Everybody knows.<br>Except the new one.',
      lede: 'Why are prices in cents? Why must nobody touch that file? Write the decision down once, and every agent that starts in this project knows it.',
      ...scene(chair, [
        ['A reason with every fact', 'You see why, since when, who approved it and the session it came from. Correct it, or let it be forgotten. <a href="/use-cases/the-club">So that next year somebody else can do it</a>'],
        ['Agents remember, too', 'With memory on, they add what they learned. You choose whether they ask first.'],
        ['Papers they read first', 'Attach documents and skills in your order: how you test, how you write, what the shop sells. <a href="/use-cases/project-context">See what a project remembers</a>.'],
        ['Ask it yourself', 'Search the memory and the past sessions of this one project.'],
      ]),
    },
    {
      type: 'custom',
      id: 'wherever',
      bleed: true,
      title: 'Three folders.<br>It’s one project.',
      lede: 'The same repository lies on your laptop, on a devbox and on a server, each time in another folder? Happier sees that it’s one project and puts them together.',
      ...scene(cat, [
        ['Everything is off?', 'Conversations, what your agents gave back, memory, documents and deployments are there. Files say when their computer was last seen.'],
        ['You have the last word', 'Group two folders that belong together, or separate one that should stand alone.'],
        ['Without Happier on it', 'A folder on a server or in a Coder workspace joins as well. <a href="/features/remote-workspaces">See Remote workspaces</a>.'],
        ['Without Git', 'An ordinary folder is a project, too: the menu for a birthday, a pile of invoices, a novel.'],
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
      id: 'who',
      title: 'They get the recipe.<br>Not your kitchen.',
      lede: 'A project is yours alone until you share something. A team gets what it needs to open it, and everybody cooks in a kitchen of their own.',
      html: who.html,
      mount: who.mount,
    },
    {
      type: 'custom',
      id: 'words',
      title: 'Project, repository,<br>worktree, session?',
      lede: 'Six words that people mix up. Here is the sofa again, one part of it for each.',
      html: words.html,
      mount: words.mount,
    },
    {
      type: 'custom',
      id: 'start',
      bleed: true,
      title: 'Open a project.<br>It knows how to start.',
      lede: 'Three weeks later, on another computer: the code, the changes, the scripts and the dev servers are in one place, and one press gets them going.',
      html: house.html,
      mount: house.mount,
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
        ['A key is missing? The rest goes on', 'Work starts anyway. Only the part that needs the key waits, and it names it.'],
      ]),
    },
    {
      type: 'custom',
      id: 'worktrees',
      bleed: true,
      title: 'Every agent gets<br>a copy of its own.',
      lede: 'That copy is a Git worktree: the same code in a second folder, with a branch of its own. Two agents can work at once, and nobody types over anybody.',
      ...scene(horse, [
        ['You choose when you start', 'A new copy, one you already have, or none. Or every new session gets its own, or only while another one is working there. <a href="/features/parallel-agents#which-way">Which way suits you?</a>'],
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
      type: 'custom',
      id: 'own-rules',
      title: 'Every project can have<br>its own rules.',
      lede: 'At one house you take your shoes off, at the next you jump into the mud. Say once how agents work in a project, and each of them keeps to it from its first session there.',
      ...scene(shoes, [
        ['Nearer than your own default', 'What you usually like is for everything. What a project says counts there, also before a Team’s suggestion.'],
        ['For you, or for everybody', 'Keep a rule for yourself, or save it with the shared project, and everybody who opens it has it. Yours comes first.'],
        ['You can still differ', 'A preset, one step of a workflow or a choice you make at the start is nearer still. What your Team or company requires stays as it is. <a href="/features/teams#settings-levels">Whose choice counts</a>'],
        ['Nothing set, nothing lost', 'Leave a setting empty, and it follows the next one: yours, then the Team’s, then the company’s. Every setting says where it comes from.'],
      ]),
      bleed: true,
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
      id: 'ways',
      title: 'Seven ways to open one.',
      lede: 'Opening one only gets the files ready. Work starts when you say so.',
      items: [
        { icon: 'folder', title: 'A folder you have', text: 'Pick it on any of your computers, also from your phone. It stays where it is.' },
        { icon: 'store', title: 'A repository', text: 'Give its address or choose it from your GitHub account. All of it, or just one folder.' },
        { icon: 'branch', href: '#worktrees', title: 'A new copy', text: 'A worktree on a branch of its own, made from a folder you have.' },
        { icon: 'devices', href: '/features/remote-workspaces', title: 'From another computer', text: 'Copied once, or kept in sync with the folder over there.' },
        { icon: 'cloud', href: '/features/remote-workspaces', title: 'A folder on a server', text: 'Over SSH or in a Coder workspace, without installing Happier there.' },
        { icon: 'sessions', href: '#sessions', title: 'From a session', text: 'An agent has worked in a folder? One press, and it’s a project.' },
        { icon: 'rocket', href: '/features/deployments', title: 'From one sentence', text: 'Describe an app. Happier suggests a starter and a place to run, and makes repository and project.' },
      ],
    },
    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything in a project.',
      lede: 'One place for each piece of work, with or without an agent, on every device.',
      items: [
        { icon: 'folder', href: '#one-place', title: 'A page for each question', text: 'Overview, code, changes, scripts, dev servers, deployments, context, memory, experiments and how sessions start. For GitHub, Actions and releases, too.' },
        { icon: 'search', href: '#just-look', title: 'Read without an agent', text: 'Open any folder, see its history and search its text, also from your phone.' },
        { icon: 'sessions', href: '#sessions', title: 'All of its sessions', text: 'From every computer and every copy, in one group, with folders and a colour of their own.' },
        { icon: 'book', href: '#memory', title: 'What it remembers', text: 'Decisions with their reasons, facts, and documents each session reads first.' },
        { icon: 'shield', href: '#who', title: 'Shared piece by piece', text: 'Give a team the start of a project, or somebody one single session.' },
        { icon: 'branch', href: '#worktrees', title: 'Worktrees', text: 'Create one with a session, switch between them, and remove them from the same menu.' },
        { icon: 'server', href: '#ports', title: 'Dev servers', text: 'Start them in the copy you are looking at, open them, share them and read their logs.' },
        { icon: 'terminal', title: 'Run any script', text: 'From the Scripts page, from search, or again with one shortcut. The output stays where you can find it.' },
        { icon: 'devices', href: '#on-every-computer', title: 'Several computers', text: 'The same repository on a laptop, a devbox and a server is one project.' },
        { icon: 'file', href: '#project-file', title: 'A project file', text: 'Tools, setup, scripts, dev servers and cleanup steps, in the repository or just for you.' },
        { icon: 'check', href: '#review', title: 'A review before it runs', text: 'Approve the setup for this time, or until something in it changes.' },
        { icon: 'store', href: '#ways', title: 'Seven ways to open one', text: 'A folder you have, a clone, a worktree, a copy, a server, a session, or one sentence.' },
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
        { icon: 'subagents', href: '/features/agent-swarms', title: 'Agent swarms', text: 'A lead with many workers, in one folder or each in a worktree of its own.' },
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
        ['What is a project in Happier?', 'One place for everything that belongs to one piece of work: its code on all of your computers, the sessions with your agents, what is running, what is deployed, its documents, and what was decided. You open it to look, or to go on. For most people it’s one repository, but it can be any folder.'],
        ['Is a project the same as a repository?', 'No. The repository is the code and its history. The project has the repository and everything around it, such as conversations, dev servers, deployments and memory. You can also have a project without a repository.'],
        ['What is there when my computer is off?', 'The project, its sessions, what your agents gave back, memory, attached documents, settings and deployments. Files, changes, scripts and terminals are on that computer, so they wait for it. What you had open already stays on the screen.'],
        ['Who can see my project?', 'You. To open it with a team, share its source: name, address, setup, and the documents and dashboards you attach. That doesn’t give anybody access to the code, to your sessions or to your computer. Each of those is shared by itself. See <a href="/features/teams">Teams</a>.'],
        ['How does Happier know that two folders are one project?', 'By the address of the repository they come from, not by the name of the folder. Worktrees belong to their repository. If you see it differently, group two folders yourself, or separate one.'],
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
    title: 'Come back in three weeks.<br>It’s all there.',
    text: 'The code, the conversations, what runs, what is live and what you decided, in one place. And it still starts.',
  },
};
