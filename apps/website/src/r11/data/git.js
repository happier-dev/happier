// Git (/features/git): a whole Git client on every device, for people and their agents, and what it does so that nobody has to be afraid of it. Live scenes
// (../scenes/git): a tower of wooden blocks, the app's own Git panel, peas, a house of cards, a bridge that doesn't meet, a parcel with the scissors in it,
// a carved bench and a swing door with a window.
// Truth: the scm.* Actions (packages/protocol/src/actions/scmGitActionSpecs.ts), the panel's words (sessionGitPaneTranslations.shared.ts,
// sessionGitPullRequestTranslations.shared.ts, commitProposalTranslations.shared.ts, files.blame), docs code/git and code/pull-requests.
// What the page may say: writing (stage, commit, push …) is on and can be switched off (featurePreferenceMutations.ts, 'scm.writeOperations': on by default,
// not experimental). There is no hard reset, no starting a cherry-pick and no dropping of commits. "Undo last commit" keeps the changes staged. A force push
// always carries a lease. Sapling has no branches, remotes or pull requests. Splitting a pile into commits is told on Files, tidying worktrees on Projects.
import { facts } from '../scenes/markup.js';
import * as bench from '../scenes/git/bench.js';
import * as bridge from '../scenes/git/bridge.js';
import * as cards from '../scenes/git/cards.js';
import * as door from '../scenes/git/door.js';
import * as parcel from '../scenes/git/parcel.js';
import * as peas from '../scenes/git/peas.js';
import * as timeline from '../scenes/git/timeline.js';
import * as tower from '../scenes/git/tower.js';

const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} →</a>`).join('')}</p>`;
/** A scene, what else is true about it, and where to read on. */
const scene = (s, list, ...links) => ({ type: 'custom', html: `${s.html}${facts(list)}${links.length ? more(...links) : ''}`, mount: s.mount, bleed: true });
/** A table that becomes one card a row on a phone. The first cell of a row is its heading. */
const table = (name, heads, rows) => `<div class="tb"><table><caption>${name}</caption><thead><tr>${heads.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(([h, ...cells]) => `<tr><th scope="row">${h}</th>${cells.map((c, i) => `<td data-h="${heads[i + 1]}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

const ASKS = table('What Happier does at once, what asks first, and what it leaves out', ['What you want', 'What happens', 'So that'], [
  ['Fetch, look at a diff, read the history', 'At once', 'Looking never changes anything.'],
  ['Commit', 'At once. Your hooks and your signing run as usual', 'It is the same commit you would make in a terminal.'],
  ['Pull with open changes', 'You choose: keep them aside, or only if nothing overlaps', 'Nothing you haven’t committed is written over.'],
  ['Push when origin has moved', 'It stops and offers to put your commits on top, or to merge', 'Your commits stay on your computer until you decide.'],
  ['Undo the last commit', 'Its changes stay staged', 'You only take back the commit, never the work.'],
  ['Force push', 'It asks, and it only goes through if origin is as you last saw it', 'You can’t wipe out what somebody pushed meanwhile.'],
  ['Discard changes, drop a stash', 'It asks, and says what would be lost', 'These two can’t be taken back.'],
  ['A hard reset, a cherry-pick, dropping commits', 'Not in the app', 'A wrong tap on a phone shouldn’t cost you a day. Your terminal can still do it.'],
]);

const HOSTS = table('What works with which host', ['', 'GitHub', 'GitLab', 'Bitbucket', 'Azure DevOps'], [
  ['Open a pull or merge request', 'Yes', 'Yes', 'Yes', 'Yes'],
  ['See it beside your branch', 'Yes', 'Yes', 'Yes', 'Yes'],
  ['Create the repository', 'Yes', 'Yes', 'Yes', 'Yes'],
  ['Sign in with', 'Your connected account', 'Your connected account', 'Your email and an API token', 'Your organisation and a token'],
  ['Your own server', 'Enterprise: opens its page to finish', 'Yes, self-managed', 'No', 'Yes, Azure DevOps Server'],
]);

export default {
  docs: 'https://docs.happier.dev/code/git',

  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Git, without<br>the cold&nbsp;sweat.',
    lede: 'Commit, pull, merge and open the pull request from your phone, your browser or your desk. If a step could cost you work, Happier stops and&nbsp;asks.',
    scene: tower.html,
    mount: tower.mount,
  },

  sections: [
    {
      id: 'timeline',
      title: 'From “changed” to “pushed”.<br>On one&nbsp;line.',
      lede: 'What is only in your folder, what is committed on this computer, and how far origin has come. You see it, and the next step is one&nbsp;press.',
      ...scene(timeline, [
        ['Whose changes are these?', 'Files that changed in this session come first. Everything else in the repository stands below, so you don’t commit it by accident.'],
        ['One button knows what’s next', 'Pull, push, publish the branch, create the pull request. The others are in the menu beside it.'],
        ['A message, if you want one', 'Let an agent write the commit message from what you picked. You can change it before anything is committed.'],
        ['The same on your phone', 'The Git panel is there on a phone, a tablet, in the browser and on the desktop, for a session or a whole project.'],
      ], ['/features/files#git-ship', 'Turn one messy pile into three commits'], ['/features/mobile', 'Happier on your phone']),
    },
    {
      id: 'choose',
      title: 'Take what’s good.<br>Leave the&nbsp;peas.',
      lede: 'Pick whole files, or single lines out of them. What you leave out isn’t gone. It stays in your folder, as it&nbsp;was.',
      ...scene(peas, [
        ['Down to one line', 'Choose a part of a change or a single line in a text file. For pictures and other files it’s the whole file.'],
        ['Hooks have their say', 'Your hooks and signing run as always. If a hook adds something, you see it and decide whether it comes along.'],
        ['Throw it away? It asks', 'Discarding a change is the one step here that can’t be taken back, so it tells you what would be lost.'],
      ], ['/features/reviews', 'Have it reviewed before you commit']),
    },
    {
      id: 'pull',
      title: 'You pull. Your half-done<br>work steps&nbsp;aside.',
      lede: 'You are in the middle of something, and somebody has pushed. Happier keeps your open changes aside, pulls, and puts them&nbsp;back.',
      ...scene(cards, [
        ['Or only if there is room', '“Pull if nothing overlaps” leaves your changes where they are. If a file is on both sides, it doesn’t start.'],
        ['Both of you moved on?', 'Put your commits on top of origin’s, or merge the two. You choose, every time.'],
        ['Another branch, please', 'When you switch branches, your changes stay with the old one or come along. It asks, unless you’ve settled it.'],
        ['Kept aside is kept', 'Everything Happier puts aside stands in a list. Look into it, bring it back, or throw it out. If it doesn’t fit any more, it stays in the list.'],
      ]),
    },
    {
      id: 'conflicts',
      title: 'Both changed the same line?<br>Ask for a&nbsp;hand.',
      lede: 'A merge or a rebase stops where two changes don’t meet. Send your agent, look at what it did, and only then does it go&nbsp;on.',
      ...scene(bridge, [
        ['It keeps both', 'The agent is told to keep what each side wanted, not to pick one. Then it stops and waits for you.'],
        ['Or do it yourself', 'Every file that needs you is in a list. Take yours, take theirs, or write the lines you want.'],
        ['Put everything back', 'Abort, and the branch is as it was before you started. In a rebase you can also skip a single commit.'],
        ['Merged cleanly', 'The files that fitted by themselves are listed, too, so you know what changed without you.'],
      ], ['/features/issues', 'Get a whole pull request ready to merge']),
    },
    {
      id: 'undo',
      title: 'Committed too soon?<br>Take it back, keep the&nbsp;work.',
      lede: 'A typo in the message, a file too many, one too few. Undo the last commit, and all its changes are staged again as if you had just picked&nbsp;them.',
      ...scene(parcel, [
        ['Already pushed?', 'Then revert it. That makes a second commit that takes the first one back, and nobody else’s history changes.'],
        ['Unsure whether it worked?', 'If your computer goes quiet in the middle, Happier doesn’t guess. It says it isn’t sure, and checks again when you ask.'],
        ['A lock that got stuck', 'When Git was cut off and left its lock behind, Happier removes exactly that one file and tries again.'],
      ]),
    },
    {
      id: 'who',
      title: 'Who wrote this line?<br>It says so, right&nbsp;beside&nbsp;it.',
      lede: 'A person and a commit, or an agent and the very answer it came from. Also when it isn’t committed&nbsp;yet.',
      ...scene(bench, [
        ['From the line to the reason', 'Open the commit, or open the answer and read what the agent had been asked to do.'],
        ['Only what is certain', 'A line names an agent when it still stands there as the agent wrote it. If you’ve changed it by hand, it says “Uncommitted”.'],
        ['Rest on it, or tap it', 'Point at a line for a look, click to keep it open. On a phone, tap.'],
      ], ['/features/files', 'Files and editor'], ['/features/sessions', 'Find an old answer again']),
    },
    {
      id: 'force-push',
      title: 'Even a force push<br>looks&nbsp;first.',
      lede: 'After a rebase you sometimes have to replace what is on origin. Happier only does it if origin is still as you last saw&nbsp;it.',
      ...scene(door, [
        ['It is called a lease', 'Git’s own “force with lease”. There is no other kind of force push in the app.'],
        ['Fetch first', 'If you haven’t looked at the branch on origin yet, it asks you to do that before it offers the push.'],
        ['Agents, too', 'An agent that wants to push, rebase or undo needs your yes, unless you’ve decided otherwise for it.'],
      ], ['/features/actions#approvals', 'What asks you first']),
    },
    { type: 'custom', id: 'asks-first', title: 'What asks,<br>and what isn’t&nbsp;there.', lede: 'You can look as much as you like. The closer a step comes to losing something, the more it wants to know from&nbsp;you.', html: ASKS },
    { type: 'custom', id: 'hosts', title: 'Four hosts.<br>One way of&nbsp;working.', lede: 'The pull request is written in Happier: title, text, draft or not, and what it merges into. If a host wants you on its own page for the last step, your text is kept&nbsp;here.', html: HOSTS },
    {
      type: 'extras',
      id: 'more',
      title: 'Also in the<br>Git&nbsp;panel.',
      items: [
        { icon: 'branch', title: 'Start from nothing', text: 'A folder that isn’t a repository becomes one with a press. No file is touched, and nothing is committed.' },
        { icon: 'cloud', title: 'And put it online', text: 'Choose the owner, the name, who may see it, and HTTPS or SSH. Happier creates the repository and pushes the branch, if you like.' },
        { icon: 'review', title: 'Somebody’s pull request', text: 'Type its number or paste its address, and check it out here or in a folder of its own with a session.' },
        { icon: 'layers', href: '/features/projects#worktrees', title: 'Worktrees', text: 'A branch and a folder for each task. The merged ones are offered for removal, the unfinished ones stay.' },
        { icon: 'file', title: 'Pictures, too', text: 'Compare the old and the new version of an image next to each other.' },
        { icon: 'agent', title: 'Credit where it’s due', text: 'Let the messages an agent writes name it as a co-author, or leave that off.' },
        { icon: 'terminal', title: 'Not signed in there?', text: 'If the host turns a computer away, Happier shows you the command to sign in on it. Your commits are still there.' },
        { icon: 'search', title: 'Read an old commit', text: 'Open one from the history and see its changes file by file, in the same view as your open changes.' },
        { icon: 'sessions', title: 'A paused session', text: 'You can go on committing when the agent has long stopped. Git belongs to the folder, not to the conversation.' },
      ],
    },
    {
      type: 'ledger',
      id: 'inside',
      title: 'For people who<br>type&nbsp;it.',
      rows: [
        {
          title: 'Everything is an Action',
          claim: 'For agents, Workflows, scripts and MCP.',
          body: 'What the buttons do, your agents can do by name, with the approvals you set. Reading is free. Everything that changes the repository waits for your yes when an agent asks for it, unless you’ve decided otherwise. <a href="/features/cli-sdk">More on the CLI, the API and the SDK</a>.',
          specs: [['Look', '<code>scm.status.snapshot</code>, <code>scm.diff.file</code>, <code>scm.blame.get</code>'], ['Commit', '<code>scm.change.include</code>, <code>scm.commit.create</code>, <code>scm.commit.undoLast</code>'], ['Together', '<code>scm.branch.merge</code>, <code>scm.branch.rebase</code>, <code>scm.branch.operation.continue</code>'], ['Out', '<code>scm.remote.push</code>, <code>scm.pullRequest.openOrReuse</code>']],
          code: { title: 'terminal', html: '<span class="c-dim"># what has changed in this folder</span>\nhappier actions invoke scm.status.snapshot \\\n  --input-json \'{"cwd":"~/shop"}\'\n\n<span class="c-dim"># take the last commit back, keep its changes staged</span>\nhappier actions invoke scm.commit.undoLast \\\n  --input-json \'{"cwd":"~/shop"}\'' },
          cap: 'The same two steps, from a script.',
        },
        {
          title: 'What the agent is told about a conflict',
          claim: 'Word for word.',
          body: 'There is no magic in “Ask the agent to resolve”. It gets the files and this sentence, in the session you are in. You can write your own instead.',
          specs: [['It may', 'Edit and stage the files in conflict'], ['It may not', 'Continue, abort, commit or push'], ['Then', 'It stops, and you look']],
          code: { title: 'to the agent', html: 'Resolve the merge conflicts in src/shop/prices.ts.\nKeep the intent of both sides, edit and stage the\nresolved files, then stop for my review. Don’t\ncontinue, abort, commit or push, and don’t pick\none side wholesale.' },
          cap: 'Continue is your button.',
        },
        {
          title: 'A lease, exactly',
          claim: 'It names the commit it expects to find.',
          body: 'Happier sends the commit it last saw on origin along with the push. If origin has another one, Git refuses, and nothing changes on either side.',
          specs: [['Without a fetch', 'Not offered'], ['Origin has moved', 'Refused'], ['Detached, or in the middle of a merge', 'Not offered']],
          code: { title: 'what Git runs', html: 'git push origin winter-sale \\\n  --force-with-lease=winter-sale:<span class="c-sun">4f1c2a9</span>\n\n<span class="c-dim"># 4f1c2a9: origin, as you last saw it</span>' },
          cap: 'The oldest safety belt in Git, always fastened.',
        },
        {
          title: 'Sapling, if that’s what you use',
          claim: 'Read, commit, back out.',
          body: 'Happier finds a Sapling checkout by itself. You see its status, diffs and history, commit the files you choose, back a commit out and discard changes. Branches, stashes, remotes and pull requests are Git’s.',
          specs: [['Yes', 'Status, diffs, history, commit, back out, discard'], ['No', 'Single lines, branches, stashes, push and pull, pull requests'], ['Both come as plugins', '<a href="/features/plugins">Another system can be added the same way</a>']],
          code: { title: 'sl status', html: '<span class="c-dim">M</span> src/cart/CartBadge.tsx\n<span class="c-dim">M</span> src/shop/prices.ts\n<span class="c-dim">A</span> src/styles/winter.css' },
          cap: 'The three files Happier would show you.',
        },
        {
          title: 'Only looking',
          claim: 'One switch turns all writing off.',
          body: 'Committing, pushing and the rest are on from the start. If you’d rather have Happier only read, for you or on a computer that isn’t yours to change, switch it off. Status, diffs, history and blame stay.',
          specs: [['Where', 'Settings → Features → Source control operations'], ['Off', 'Read and review'], ['On', 'Stage, commit, push, pull and everything on this page']],
          code: { title: 'with writing off', html: 'Committing from Happier is turned off\n\nYou can read and review every change. Turn on\nsource control operations to commit, push and\npull from here.\n\n<span class="c-sun">Turn on</span>' },
          cap: 'That is what the panel says then.',
        },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about<br>Git in&nbsp;Happier',
      items: [
        ['Can I use Git from my phone?', 'Yes, the whole of it: look at diffs, stage files or lines, commit, pull, push, merge, sort out a conflict and open the pull request. The work itself happens on your computer or server, where the repository is. Your phone is the remote control.'],
        ['Does my code go to your servers for that?', 'Your repository stays on your computer. Git runs there, with the sign-in it has there, and what you see on your phone comes from it. See <a href="/security">what our server can and can’t read</a>.'],
        ['What if my agent has made a mess of it?', 'Nothing it changed is in a commit until you or an approval you gave put it there. Pick the good lines, leave or discard the rest. If it has already committed, undo the last commit and keep the work, or revert it.'],
        ['Can an agent push without asking me?', 'Only if you allow it. An agent that uses Happier for it waits for your yes before it commits, pulls, rebases, pushes or discards. If it types <code>git push</code> in its own shell, the permissions of the session count. You can allow both, for one session or in an approval profile. <a href="/features/actions#approvals">How approvals work</a>.'],
        ['Can I rebase?', 'Yes. Put your branch on top of origin or on another branch, resolve conflicts on the way, skip a commit, continue or abort. Editing or reordering old commits one by one stays in your terminal.'],
        ['Why is there no hard reset?', 'Because it throws work away without a trace, and it would be one wrong tap away on a phone. You can discard single changes, undo the last commit, revert and abort. For everything beyond that there is <a href="/features/terminal">a terminal</a> in the app, too.'],
        ['Does it run my hooks and sign my commits?', 'Yes. A commit from Happier is made by your own Git, with your name, your hooks and your signing key. If a hook changes files, you see what it did before it becomes part of the commit.'],
        ['Which hosts can I open pull requests on?', 'GitHub, GitLab, Bitbucket and Azure DevOps. For another host the branch is pushed, and you open the request on its website.'],
        ['Is there anything I have to switch on?', 'No. Committing and pushing are on. You can turn them off in Settings, under Features, and then Happier only reads.'],
        ['Do I still need my Git app?', 'That’s up to you. Happier uses the repository as it is and keeps nothing of its own in it, so you can go on using any other tool beside it.'],
      ],
    },
  ],

  close: {
    title: 'Shoulders down.<br>It’s only&nbsp;Git.',
    text: 'Join the 0.3 Alpha and make your next commit from the sofa.',
  },
};
