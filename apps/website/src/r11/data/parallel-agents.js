// Parallel agents (/features/parallel-agents): choose how your agents share the code, and let other computers do the heavy work. A live scene opens each
// chapter (../scenes/parallel-agents): a laptop that takes off, ten in a bed, a lift that beeps, four pens on one ruler, a snowman with two hats, a dog
// and four doors, and twice the app itself (a session, the Workers page).
// Truth: .project/plans/2026-12-27-agents-at-work/07-start-with-the-right-setup.md (U1 to U3, U7), .project/plans/teams-lane-12/30 and 31 (workers),
// projectWorkersTranslations.shared.ts (the app's words), docs organize/projects-and-worktrees and sessions/session-handoff (sync and conflicts).
// What the page may say: a script goes away by its name, other commands only where that is allowed, and nothing an agent types is rerouted; output comes
// back, files stay where they were made; a run that is lost isn't started again by itself; all busy means a line, a cloud computer starts when no other
// one can take it. Pools and sandboxes belong to Machines, folders on a server to Remote workspaces, worktrees and ports to Projects.
import { facts } from '../scenes/markup.js';
import * as bed from '../scenes/parallel-agents/bed.js';
import * as dogs from '../scenes/parallel-agents/dogs.js';
import * as jet from '../scenes/parallel-agents/jet.js';
import * as lift from '../scenes/parallel-agents/lift.js';
import * as pens from '../scenes/parallel-agents/pens.js';
import * as run from '../scenes/parallel-agents/run.js';
import * as settings from '../scenes/parallel-agents/settings.js';
import * as snowman from '../scenes/parallel-agents/snowman.js';

const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} →</a>`).join('')}</p>`;
/** A scene, what else is true about it, and where to read on. */
const scene = (s, list, ...links) => ({ type: 'custom', html: `${s.html}${facts(list)}${links.length ? more(...links) : ''}`, mount: s.mount, bleed: true });
/** A table that becomes one card a row on a phone. The first cell of a row is its heading. */
const table = (name, heads, rows) => `<div class="tb"><table><caption>${name}</caption><thead><tr>${heads.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(([h, ...cells]) => `<tr><th scope="row">${h}</th>${cells.map((c, i) => `<td data-h="${heads[i + 1]}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

const GOES = table('What runs on another computer, and what stays on yours', ['The work', 'Where', 'Why'], [
  ['Tests', 'Goes', 'They take every processor they get, and all you need from them is the answer.'],
  ['Typechecks and linters', 'Goes', 'The same: a lot of work, a short answer.'],
  ['Builds', 'Goes', 'To know whether it builds. The files a build makes stay on that computer.'],
  ['Searches through a large repository', 'Goes', 'Where any command may leave, a search is one of them.'],
  ['Changing files', 'Stays', 'All agents write in the folder you chose, so there is one truth.'],
  ['Commits and pushes', 'Stays', 'Your branches and your Git sign-in never leave.'],
  ['A script for this computer only', 'Stays', 'The project file says which scripts may leave. The others don’t, whatever is set.'],
  ['Dev servers', 'You choose', 'Next to your folder, or on another computer from a copy of it.'],
]);

const WAYS = table('One folder, Git worktrees, sandboxes or a computer each', ['', 'One folder', 'A worktree each', 'A sandbox each', 'A computer each'], [
  ['They see each other’s changes', 'At once', 'When a branch is merged', 'When you bring them back', 'When a branch is merged'],
  ['Two can change the same file', 'Yes, so let them talk', 'Yes, you see it when you merge', 'Yes, you see it when you bring it back', 'Yes, you see it when you merge'],
  ['At the end', 'Nothing to put together', 'Merge the branches', 'Read the lines, apply them', 'Merge the branches'],
  ['Dev server and ports', 'One for all', 'Each its own', 'Each its own', 'Each its own'],
  ['A command that goes wrong', 'Can reach your files', 'Can reach your files', 'Stays in the box', 'Stays on that computer'],
  ['Work for your laptop', 'All of them', 'All of them', 'Less, or none in the cloud', 'None'],
  ['Needs Git', 'No', 'Yes', 'No', 'Yes, to put it together'],
  ['Good for', 'One job for a team: one writes, one tests, one reviews', 'Many tasks that have nothing to do with each other', 'Wild ideas, and work while you sleep', 'Very many agents at once'],
]);

export default {
  docs: 'https://docs.happier.dev/organize/projects-and-worktrees',

  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Ten agents at work.<br>Not a sound from your laptop.',
    lede: 'Let them share one folder, or give each a worktree or a sandbox of its own. The tests and builds run on your other&nbsp;computers.',
    scene: jet.html,
    mount: jet.mount,
  },

  sections: [
    {
      id: 'choose',
      title: 'How close together<br>should they work?',
      lede: 'All in one folder, each in a Git worktree, or each in a sandbox of its own. You choose, for every&nbsp;job.',
      ...scene(bed, [
        ['One folder', 'Everybody sees every change at once, and there is nothing to merge. Good when they talk to each other. Not so good when two want the same file.'],
        ['A worktree each', 'A folder and a branch of its own, with its own ports. Nobody types over anybody. At the end the branches have to come together.'],
        ['A sandbox or a computer each', 'What breaks in there stays in there. It takes a moment to start, and you read what comes back before it reaches your files.'],
        ['Or the lead decides', 'A lead chooses for each of its workers, unless you have said what you want. You see in which folder each one works.'],
      ], ['#which-way', 'Which way suits you?'], ['/features/projects#worktrees', 'How worktrees work'], ['/features/machines#isolation', 'What a sandbox keeps in']),
    },
    {
      id: 'heavy',
      title: 'The agents stay.<br>The heavy work goes.',
      lede: 'In one folder all goes well until everybody runs the tests. So they go on editing here, and the heavy commands go to computers that can carry&nbsp;them.',
      ...scene(lift, [
        ['Editing is light', 'Ten agents that read and write files hardly bother a laptop. Ten test runs take every processor it has.'],
        ['The folder stays where it is', 'All ten keep working in it, and nobody has to merge anything. What travels is a copy of the files.'],
        ['What comes back', 'Every line it prints, while it runs, and whether it passed. The files a build makes stay where it ran.'],
        ['Not too many at once', 'Say how many runs a computer takes at the same time. The others wait there, in order.'],
      ], ['#goes-and-stays', 'What goes, what stays'], ['/features/remote-workspaces#pool-at-work', 'Watch a pool at work']),
    },
    {
      id: 'same-code',
      title: 'What you just typed<br>is there already.',
      lede: 'Before a command starts, its computer gets your folder as it is this minute. No commit, no push, no “it works on my&nbsp;machine”.',
      ...scene(pens, [
        ['Not committed yet?', 'Doesn’t matter. The copy is made of the files you have, changed ones and new ones included.'],
        ['The second time is quicker', 'The copy is kept between runs, so what was installed or built there before is still there.'],
        ['What isn’t copied', '<code>.git</code>, your secrets and Happier’s own files. A script that needs a key gets it from your <a href="/features/secrets">saved secrets</a> when it runs.'],
        ['Encrypted on the way', 'From your computer straight to the other one, or through a relay where the network doesn’t allow that.'],
      ]),
    },
    {
      id: 'both-changed',
      title: 'Both changed the same file.<br>You pick.',
      lede: 'Do you work on two computers? Keep one folder the same on both. If a file changed here and there, neither is overwritten, and you see&nbsp;both.',
      ...scene(snowman, [
        ['Follows yours', 'A replica takes over every change and keeps what is only over there.'],
        ['An exact replica', 'It also removes what you removed. Because that deletes files, it asks you first.'],
        ['Both ways', 'With an editable copy you can work on either side. A file that changed on both waits for you.'],
        ['For running commands', 'You need none of this. That copy goes one way and never changes your folder.'],
      ], ['/features/remote-workspaces#sync-modes', 'More on keeping a folder in sync'], ['/features/remote-workspaces#choose-sync', 'How to add a computer']),
    },
    {
      id: 'which-computer',
      title: 'Whoever has room<br>takes the job.',
      lede: 'Put your computers into a pool once. For every command Happier finds one that can begin, past the busy ones and past those that are switched&nbsp;off.',
      ...scene(dogs, [
        ['Your favourites first', 'Sort them into groups if you like. The second group is asked only when nobody in the first can take the job. If they are just busy, it waits in the shortest line.'],
        ['Too small isn’t asked', 'A script can say how much memory it needs. A computer that doesn’t have it is left out, and it says why.'],
        ['Nobody can take it?', 'Then it asks you, runs here instead, or doesn’t run. You choose which.'],
        ['One goes off in the middle?', 'The run isn’t started a second time behind your back. The agent sees that the end is missing.'],
      ], ['/features/machines#pools', 'Machine Pools'], ['/features/agent-swarms#room', 'The same for agents: as many as fit']),
    },
    {
      id: 'what-the-agent-sees',
      title: 'It runs the tests.<br>It reads the answer.',
      lede: 'Your agent doesn’t need to know your computers. It calls a script by its name and gets the output in the same place as&nbsp;ever.',
      ...scene(run, [
        ['It is told once', 'At the start: which scripts may go, how to run them, and that edits and Git stay here. A few lines, and only where you use other computers.'],
        ['By name, or any command', 'Scripts from your project go by their name. Other commands may leave only if you allow it, and then ask as your approvals say.'],
        ['Red is an answer', 'Two failed tests are a result. It reads them and repairs, and doesn’t try its luck on the next computer.'],
        ['Nothing is rerouted', 'A command it simply types runs where the agent is. You can always tell which was which.'],
      ], ['/features/actions#approvals', 'What asks you first']),
    },
    {
      id: 'set-it-once',
      title: 'Set it once.<br>See why it ran there.',
      lede: 'For this folder, for one script, or for this run only. Change something and watch which one&nbsp;counts.',
      ...scene(settings, [
        ['Two choices, not one', 'Where an agent edits and where its tests run are set apart from each other. Any mix works.'],
        ['Where they edit', 'For you, a project, a Team, a crew, or just this job. The nearer one counts. What a Team requires is marked, with who set it.'],
        ['Where scripts run', 'Yours, for this folder. A teammate keeps her own list, because her computers aren’t yours.'],
        ['Only this time', 'Say it in the message, or choose it beside Run. The next one follows your settings again.'],
      ], ['/features/teams#settings-levels', 'Settings on every level']),
    },
    { type: 'custom', id: 'goes-and-stays', title: 'What goes,<br>what stays.', lede: 'A good rule: what makes the fan howl may go. What makes the code yours&nbsp;stays.', html: GOES },
    { type: 'custom', id: 'which-way', title: 'Which way<br>suits you?', lede: 'All four are good. Mix them: three agents in one folder, and the one with the wild idea in a&nbsp;sandbox.', html: WAYS },
    {
      type: 'extras',
      id: 'more',
      title: 'Small things<br>that help.',
      items: [
        { icon: 'gauge', title: 'Run at most', text: 'Two runs at once on the old Mac, no limit on the big one. Set it on each computer.' },
        { icon: 'moon', title: 'Not tonight', text: 'Tell a computer to accept no new work. What it has begun is finished.' },
        { icon: 'layers', title: 'See the copies', text: 'Each computer lists the folders it keeps for you and when they were last brought up to date. Remove one, with or without its files.' },
        { icon: 'terminal', title: 'Read along', text: 'Every run has its own terminal. Open it from the project, on your phone too, and stop it there.' },
        { icon: 'agent', title: 'What agents are told', text: 'The app shows you the exact lines your agents get about all this.' },
        { icon: 'server', href: '/features/projects#ports', title: 'A dev server elsewhere', text: 'Choose where a dev server starts next, or move one. It stops here before it starts there.' },
        { icon: 'team', href: '/features/machines#share', title: 'Borrow a computer', text: 'Run on a teammate’s computer if she lets you. She sees that something of yours runs, not the command or its output.' },
        { icon: 'cloud', href: '/features/machines#lazy-start', title: 'Wake one up', text: 'A cloud computer that sleeps starts for a run. The run begins when it is ready.' },
        { icon: 'devices', href: '/features/remote-workspaces', title: 'Or the other way round', text: 'Keep the folder on the big computer and work in it from your laptop or phone.' },
      ],
    },
    {
      type: 'ledger',
      id: 'inside',
      title: 'For people who<br>type it.',
      rows: [
        {
          title: 'Say which scripts may leave',
          claim: 'One word in the project file.',
          body: 'A script marked portable may run on any computer you choose. Everything else stays where the folder is, also when somebody asks for something else. It can also say how much memory it needs, and computers that are too small are left out.',
          specs: [['In the app', 'Any worker'], ['In the file', '<code>"execution": "portable"</code>'], ['Not marked', 'Runs next to your folder, always']],
          code: { title: '.happier/project.json', html: '{\n  "version": 1,\n  "scripts": {\n    "test": {\n      "source": {\n        "kind": "native", "tool": "package_script",\n        "file": "package.json", "target": "test"\n      },\n      "execution": <span class="c-sun">"portable"</span>\n    }\n  }\n}' },
          cap: 'The test script may go. That is all it takes.',
        },
        {
          title: 'Run it from a terminal',
          claim: 'You and your agents use the same two commands.',
          body: 'The first runs a script by its name. The second runs any command, where you allowed that. Leave out the target, and your settings decide.',
          specs: [['<code>--on</code>', 'One computer'], ['<code>--pool</code>', 'One of a pool'], ['<code>--cwd</code>', 'A folder inside the project']],
          code: { title: 'terminal', html: '<span class="c-dim"># your settings decide where</span>\nhappier project script run test\n\n<span class="c-dim"># this pool, only this time</span>\nhappier project script run test --pool <i>pool</i>\n\n<span class="c-dim"># any command, on one computer</span>\nhappier project compute exec --on <i>machine</i> -- pnpm lint' },
          cap: 'The exit code is the script’s own.',
        },
        {
          title: 'What decides where',
          claim: 'The nearest one that says something.',
          body: 'Happier looks from the top and stops at the first line that has an answer. A script that isn’t marked never gets this far.',
          specs: [['First', 'What you chose for this run'], ['Then', 'What you set for this script'], ['Then', 'Your default for this folder'], ['Otherwise', 'Where the agent works']],
          code: { title: 'test, in ~/shop', html: '<span class="c-dim">this run</span>       nothing chosen\n<span class="c-dim">this script</span>    nothing set\n<span class="c-dim">this folder</span>    Build pool, automatically   <span class="c-sun">← this one</span>\n\n<span class="c-dim">Build pool</span>     studio     2 running\n               <span class="c-sun">build-1    free</span>\n               old-mac    offline' },
          cap: 'Two questions: which setting, then which computer.',
        },
        {
          title: 'The same as Actions',
          claim: 'For agents, Workflows, scripts and MCP.',
          body: 'Everything on this page is an Action, with the approvals you set. Changing where work runs asks first unless you decided otherwise.',
          specs: [['Run', '<code>projects.script.run</code>, <code>projects.compute.exec</code>'], ['Look', '<code>projects.worker.status</code>'], ['Read the output', '<code>projects.execution.output.read</code>'], ['Set', '<code>projects.worker.preferences.set</code>, <code>machines.worker.policy.set</code>']],
          code: { title: 'Actions', html: 'projects.script.run\nprojects.compute.exec\nprojects.execution.output.read\nprojects.worker.status\nprojects.worker.preferences.get\nprojects.worker.preferences.set\nprojects.worker.preferences.reset\nprojects.worker.copy.retire\nmachines.worker.policy.get\nmachines.worker.policy.set' },
          cap: '<a href="/features/cli-sdk">More on the CLI, the API and the SDK</a>.',
        },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about<br>parallel agents',
      items: [
        ['Can several coding agents work in the same folder?', 'Yes. They see each other’s changes at once, and there is nothing to merge afterwards. It goes well when they work on one job together and have different parts of it: one writes, one tests, one reviews. If two want to change the same lines, let them talk to each other, or give one of them a worktree.'],
        ['Git worktrees or one folder: which is better?', 'Worktrees are better for tasks that have nothing to do with each other, because each gets its own branch and pull request. One folder is better for a single job that several agents share. A worktree is a second folder, not a wall: a command that goes wrong can still reach your other files. For that you want a <a href="/features/machines#isolation">sandbox</a>.'],
        ['How do I run many agents without my laptop getting hot?', 'Send the heavy commands away. Mark your test, typecheck and build scripts as “Any worker” and choose a computer or a pool for them. The agents keep editing in the folder on your laptop, and other computers do the part that makes the fan spin. Or start some of the agents on another computer altogether.'],
        ['Do I have to commit before the tests run on another computer?', 'No. The other computer gets the files as they are in your folder when the command starts, with everything you haven’t committed.'],
        ['Do the results come back?', 'The output does, line by line, and whether the command passed. Files it writes, such as a build or a coverage report, stay on the computer where it ran. If you need those here, run that script here or copy them over from <a href="/features/files">Files</a>.'],
        ['What if the other computer is off, or busy?', 'If it’s off, another one in the pool gets the job. If all are busy, the command waits in the shortest line and starts by itself. If none can take it at all, Happier asks you, runs it here or leaves it, as you set it.'],
        ['What happens if it goes off in the middle of a run?', 'The run ends without a result, and that is what the agent sees. Happier doesn’t start it a second time by itself, because half of it may have happened.'],
        ['Does the agent have to learn anything?', 'It’s told at the start which scripts it can run and how. After that it runs <code>test</code> by its name. Commands it types in the ordinary way run where the agent is, as always.'],
        ['What do the other computers get to see?', 'The files of that project, because without them there is nothing to test. Not <code>.git</code>, not your secrets, and nothing of your other projects. A script that needs a key gets that key while it runs. On the way everything is encrypted. If you borrow a teammate’s computer, she can read the files on it, but isn’t shown your commands or their output.'],
        ['Do I need a server for this?', 'No. The old computer under your desk is a good start. A cloud computer can join later, for the days when that isn’t enough. Each needs Happier on it, and the tools your scripts use.'],
        ['Can my team use the same computers?', 'Yes, if you let them. Each of you decides where your own scripts go, and each computer can say how much it takes at once. <a href="/features/machines#share">How sharing a computer works</a>.'],
        ['Does it work without Git?', 'One folder and sandboxes do, and so does sending commands away. Worktrees are a part of Git, so they need a repository.'],
      ],
    },
  ],

  close: {
    title: 'Hear that?<br>No? That’s the point.',
    text: 'Join the 0.3 Alpha and send your first test run to another computer.',
  },
};
