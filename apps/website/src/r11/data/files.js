// Files & Editor: the files of every computer, close at hand. A live scene opens each chapter (../scenes/files); the diagram, the real
// screenshots and the facts follow it. Copy grounded in apps/docs/content/docs: code/files-and-editor, code/git, code/diffs.
import R10_FILES from '../engines/diagram/files.data.js';
import { facts } from '../scenes/markup.js';
import * as barber from '../scenes/files/barber.js';
import * as castles from '../scenes/files/castles.js';
import * as laser from '../scenes/files/laser.js';
import * as library from '../scenes/files/library.js';
import * as outfit from '../scenes/files/outfit.js';
import * as socks from '../scenes/files/socks.js';
import * as strongman from '../scenes/files/strongman.js';
import * as viewer from '../scenes/files/viewer.js';

// Verified 2x lab assets already in r11/assets/lab/
const FILES_TREE = { lab: 'files/files-tree', size: [2880, 1880] };
const EDITOR = { lab: 'files/editor', size: [2880, 1880] };
const CONFLICT = { lab: 'files/conflict', size: [2880, 1880] };
const GIT = 'git-panel';
const REMOTE_TREE = { lab: 'remote-workspaces/browse-tree-ok', size: [2880, 1880] };

// Round 11's own 2x WebP exports in r11/media/files/
const EDITOR_FIRST = { r11: 'files/editor-first', size: [2880, 1880] };
const HIDE_SESSION = { r11: 'files/hide-session', size: [2880, 1880] };
const LSP_DIAGNOSTICS = { r11: 'files/lsp-diagnostics', size: [2880, 1880] };
const WALKTHROUGH = { r11: 'files/walkthrough-ok', size: [2880, 1880] };
const REPLACE_FILES = { r11: 'files/replace-files', size: [2880, 1880] };
const SAVE_ARTIFACT = { r11: 'files/save-artifact', size: [2880, 2026] };


/* ── 3. Living Diagram: From the Agent's Edit to Your Commit (5 steps, verbatim from copy/files.md) ───────────────────── */
const DIAGRAM_STEPS = {
  open: {
    label: 'Open from transcript or tree',
    title: 'Open from transcript or tree',
    say: 'Tap any path:line:col link in chat or browse the live workspace tree showing real-time agent write spinners.',
    shot: {
      ...FILES_TREE,
      crop: '2100,90,690,900',
      mcrop: [2100, 90, 690, 552],
      alt: 'Live workspace tree showing changed files, Git badges, and SettingsModal.tsx beside the coding Session.',
    },
    cap: 'Tap any path:line:col link in chat or browse the live workspace tree.',
  },
  edit: {
    label: 'Edit in place (desktop or phone)',
    title: 'Edit in place (desktop or phone)',
    say: 'Switch straight into Monaco on desktop and web or CodeMirror with the thumb accessory bar on iOS and Android.',
    shot: {
      ...EDITOR,
      crop: '1580,90,1200,1000',
      mcrop: [1600, 90, 860, 688],
      alt: 'SettingsModal.tsx open in the Monaco editor beside the session with modified line stats.',
    },
    cap: 'A real code editor on desktop, and one made for thumbs on your phone.',
  },
  both: {
    label: 'Both edit safely',
    title: 'Both edit safely',
    say: "If an agent edits the same file while you type, your draft stays intact and one amber bar offers Compare, Use mine, or Use the agent's, with Undo.",
    shot: {
      ...CONFLICT,
      crop: '1580,90,1200,700',
      mcrop: [1950, 150, 800, 640],
      alt: "Amber conflict bar offering Compare, Use mine, or Use Claude's while keeping your unsaved draft intact.",
    },
    cap: "Your draft stays intact: compare, keep yours, or take the agent's, with Undo.",
  },
  review: {
    label: 'Review hunks inline',
    title: 'Review hunks inline',
    say: 'Filter by This turn or Uncommitted, mark hunks Keep, Discard mistakes with Undo, or select lines to Ask.',
    shot: {
      cap: 'session-files-change',
      crop: [604, 112, 1290, 900],
      alt: 'The session’s Files tab: Keep the settings modal mounted across resizes, 9 files and 14 changes since 09:40, 2 of 5 reviewed, with the settings.tsx diff open and Start review.',
      narrow: { phone: 'review.detail-phone', mcrop: [0, 1000, 1179, 943], alt: 'Review on a phone: SessionMobileHeader.tsx, +5 −1, with a line note drafted for the agent.' },
    },
    cap: 'Review by This turn or Uncommitted, Keep, Discard with Undo, or Ask on exact lines.',
  },
  ship: {
    label: 'Stage, commit & open PR',
    title: 'Stage, commit & open PR',
    say: 'Stage files or hunks, generate a commit message or Commit Proposal, and open a PR.',
    shot: {
      cap: GIT,
      crop: [464, 336, 920, 642],
      mcrop: [464, 300, 920, 736],
      alt: 'Git panel showing webhook changes from this session, three selected files, and Push 2.',
    },
    cap: 'Stage files or hunks, generate a commit message or Commit Proposal, and open a PR.',
  },
};

const FILES_MODEL = {
  ...R10_FILES.model,
  steps: R10_FILES.model.steps.map((st) => {
    const o = DIAGRAM_STEPS[st.id] || {};
    return {
      ...st,
      ...o,
      shot: o.shot || st.shot,
    };
  }),
};

export default {
  look: 'scenes',
  styles: ['scenes'],
  docs: 'https://docs.happier.dev/code/files-and-editor',

  hero: {
    layout: 'center',
    title: 'Every file you have.<br>Close at hand.',
    lede: 'Open the real workspace on any of your machines, at your desk or on your phone. Look, edit, search, compare and commit, right beside the agent that is working on it.',
    scene: library.html,
    mount: library.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'follow',
      title: 'Where it writes,<br>you are already there.',
      lede: 'Turn on Track, and one tab goes along with your agent: to the file it is editing, to the lines it just changed, and on to the next.',
      html: `${laser.html}${facts([
        ['It steps aside for you', 'Scroll, select or type, and it pauses at once. Resume takes you to where the agent is by then.'],
        ['Your draft stays put', 'It uses a preview tab of its own and never replaces a file you haven’t saved.'],
        ['For each device', 'Follow on the big screen, and keep your phone calm. It is off until you turn it on.'],
      ])}`,
      mount: laser.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'conflict-safe',
      title: 'You both edited it.<br>Nothing is lost.',
      lede: 'Fix it yourself while the agent is still typing. If you both change the same file, nothing is overwritten: you compare and choose.',
      html: `${barber.html}${facts([
        ['An Undo that never expires', 'Compare, Use mine or Use the agent’s: every choice can be taken back.'],
        ['Keep typing offline', 'Your draft stays on your device if the machine drops off, and nothing saves behind your back.'],
        ['Made for thumbs, too', 'On your phone a keyboard row has indents, symbols and Save, and drafts survive a reload.'],
        ['Big files too', 'Choose Edit to load the full text when View shows only a preview.'],
      ])}`,
      mount: barber.mount,
      bleed: true,
    },

    {
      type: 'diagram',
      id: 'multiplayer-loop',
      title: 'From its edit<br>to your commit.',
      lede: 'Five steps: open any file straight from the transcript, edit concurrently without losing work, review hunks, and ship.',
      model: FILES_MODEL,
    },

    {
      type: 'custom',
      id: 'machine-lsp',
      title: 'Your computer does<br>the heavy lifting.',
      lede: 'Real code intelligence runs on the machine that has your project, and stops when you close the last file. Your phone never downloads your dependencies.',
      html: `${strongman.html}${facts([
        ['Navigate like an IDE', 'Hover, go to definition, find references, rename, quick fixes and format.'],
        ['Five languages from the start', 'TypeScript, Markdown, JSON, CSS and HTML work out of the box, and plugins add more.'],
        ['Completions, if you want them', 'Off until you turn it on. Connect your own provider or a local Ollama model for completions as you type.'],
        ['Next edit', 'The first Tab jumps to the next edit and previews it, the second applies it as one undo step. Secret and environment files are left out, and Happier never switches your model without telling you.'],
      ])}`,
      mount: strongman.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'editor-and-shell',
      label: 'Editor-first layout',
      items: [
        {
          id: 'editor-layout',
          wide: true,
          title: 'Chat first, or code&nbsp;first.',
          text: 'Press ⌥⌘E to switch the whole window between session first and editor first, without reloading anything. Hide the session to give code the full screen; a small chip still tells you when an agent needs you.',
          points: [
            '<b>Tabs and windows.</b> Pin files and diffs side by side, or open one in its own window on a second screen.',
            '<b>Resize anything.</b> Drag the sidebars; double-click to reset.',
            '<b>Back where you were.</b> Reopen a project and your tabs, drafts and worktree are as you left them.',
          ],
          pic: {
            ...HIDE_SESSION,
            crop: [760, 70, 2110, 1264],
            mcrop: [760, 70, 1000, 800],
            alt: 'Editor-first layout: SettingsModal.tsx with its changes in full width, and a Needs you chip for the hidden session at the top.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'ai-review-tabs',
      title: 'Keep what suits&nbsp;you.',
      lede: 'Go through an agent’s edits change by change. Keep one, discard one, ask about any line, and fix what is left yourself.',
      html: `${outfit.html}${facts([
        ['This turn, or since the last commit', 'Look at what changed this turn, this session or since you last committed.'],
        ['Kept stays kept', 'A change you keep stays kept even when lines move. Discard has Undo.'],
        ['Back before a turn', 'Put a file back to how it was before a turn, or <a href="#follow">follow the agent’s edits live</a>.'],
        ['Ask about a line', 'Select lines and ask about them, right there in the diff.'],
      ])}`,
      mount: outfit.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'read-and-replace',
      label: 'Walkthroughs, and replace in files',
      items: [
        {
          title: 'Big diffs, read as a&nbsp;story.',
          text: 'Ask for a walkthrough of a turn, a session, a branch or a pull request: the changes come in the order that makes sense, with lettered notes pinned to the exact lines. Refine it, discuss a step, or undo. The same walkthrough powers pull request reviews.',
          pic: {
            ...WALKTHROUGH,
            crop: [1222, 842, 1580, 668],
            mcrop: [1222, 842, 1240, 668],
            alt: 'A walkthrough of the changes inside Files, with lettered notes A, B and C pinned to the lines they explain.',
          },
        },
        {
          flip: true,
          title: 'Change it everywhere, except there.',
          text: 'Search the whole project (⌘⇧F), replace across files (⌘⇧H) with a tick per match, a diff preview and Undo, and turn on blame to see the commit and the exact session turn behind every line.',
          pic: {
            ...REPLACE_FILES,
            crop: [440, 166, 1122, 836],
            mcrop: [440, 166, 1100, 1010],
            alt: 'Replace in files (⌘⇧H) with per-match checkboxes, unified diff preview, and a safe Undo.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'git-ship',
      title: 'One messy pile.<br>Three clean commits.',
      lede: 'See changes, status and history right away, split messy work into a few clean commits, and open the pull request without a terminal.',
      html: `<article id="media-and-git">${socks.html}</article>${facts([
        ['Whole files or single lines', 'Stage what you want, and let AI write the commit message. One switch turns all writing off. <a href="/features/git">All of Git, on every device</a>.'],
        ['Safe on a phone', 'Merge, rebase, or undo the last commit and keep its changes staged. A force push asks first, and stops if somebody else has pushed meanwhile. Nothing resets hard or drops a commit.'],
        ['Parallel worktrees', 'Run one per task, each with its own dev server ports, switch branches without losing what you were doing, and clear a stuck Git lock in one tap. <a href="/features/projects#ports">How each copy gets its own port</a>'],
        ['GitHub, GitLab, Bitbucket, Azure DevOps', 'Open pull requests on all four. Sapling repositories have status, diffs, history, commit, back out and discard.'],
      ])}`,
      mount: socks.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'media-stage',
      title: 'Any file.<br>One&nbsp;click.',
      lede: 'Code, Markdown, SVG, HTML previews, PDFs, video, audio and images all open right beside the chat.',
      html: `${viewer.html}${facts([
        ['Mark up images', 'Tap an image to see it full screen, swipe through the others, zoom in, draw on it and attach it to your next message.'],
        ['PDFs you can read', 'Zoom into a spec or an invoice and search it beside your agent. Enter a protected PDF’s password in the viewer.'],
        ['Word, Excel and PowerPoint', 'They open here, and they change here: point at a cell, a sentence or a slide and say what you want. <a href="/features/office-files">Office files</a>'],
        ['Safe previews', 'HTML previews run in a sandbox with no network, and an optional rich Markdown editor for prose falls back to plain text when a page has tables, math or diagrams.'],
      ])}`,
      mount: viewer.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'uploads-transfers',
      title: 'From here to there.<br>In one throw.',
      lede: 'Drop files in, take folders out, or send a file to another online device. Transfers go device to device, encrypted.',
      html: `${castles.html}${facts([
        ['Drag them in', 'Files, and whole folders on the web. When a name exists, choose Skip, Replace or Keep both.'],
        ['Snap it into the project', 'Take a photo with your phone, and it is straight in the project.'],
        ['Take a folder out', 'Download any folder as a .zip.'],
        ['When there is no direct way', 'A relay carries it, still end-to-end encrypted. Up to 2 GB by default.'],
      ])}`,
      mount: castles.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'remote-docs-tabs',
      label: 'Remote folders and documents',
      items: [
        {
          title: 'A folder on a server, open like your own.',
          text: 'Open a supported Linux SSH folder or Coder workspace as a Project. Happier uses a temporary helper on supported SSH hosts. No persistent Happier daemon is required. Browse, search, use Git, open a terminal, or work on a local copy and bring the changes back.',
          pic: {
            ...REMOTE_TREE,
            crop: [802, 162, 1276, 1150],
            alt: 'The file tree of a remote folder on an SSH server, browsed from Happier.',
          },
        },
        {
          flip: true,
          title: 'Turn a file into a document.',
          text: 'Save any file as a document in your account: it keeps versions, people comment on passages, agents suggest edits you accept, and you can restore an earlier version or share a public link.',
          pic: {
            ...SAVE_ARTIFACT,
            crop: [1462, 137, 1360, 1000],
            alt: 'A Payments team runbook document at revision 14 with one suggestion, three comments, a highlighted passage and a suggested edit.',
          },
        },
      ],
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything in Files & Editor.',
      lede: 'Edit on any device, never clash with your agent, and commit without a terminal.',
      items: [
        { icon: 'folder', href: '#multiplayer-loop', title: 'Your real project tree', text: 'See which files the agent is writing right now, what changed, and by how many lines.' },
        { icon: 'file', href: '#conflict-safe', title: 'A real editor on every device', text: 'A full code editor on desktop, a thumb-friendly one on your phone, and drafts that survive a reload.' },
        { icon: 'lock', href: '#conflict-safe', title: 'Agent-safe conflict resolution', text: "Every save checks for changes first; an amber bar offers Compare, Use mine, or Use the agent's, with Undo." },
        { icon: 'devices', href: '#editor-layout', title: 'Editor-first layout', text: 'Switch between a chat-first and an editor-first layout in one keystroke, and still see when an agent needs you.' },
        { icon: 'search', href: '#machine-lsp', title: 'Code intelligence', text: 'Hover, go to definition, rename and problems for TypeScript, Markdown, JSON, CSS and HTML, running on your machine.' },
        { icon: 'agent', href: '#machine-lsp', title: 'AI suggestions when you want them', text: 'Tab completions and next-edit jumps from your own provider or a local model; secret files are never sent.' },
        { icon: 'review', href: '#ai-review-tabs', title: 'Review changes inline', text: 'Keep or discard each change from this turn or this session, or ask the agent about a line.' },
        { icon: 'plan', href: '#read-and-replace', title: 'Walkthroughs and commit suggestions', text: 'Read a big diff in the order it makes sense, and split it into clean commits.' },
        { icon: 'markdown', href: '#read-and-replace', title: 'Search, replace and blame', text: 'Search every file, replace match by match with Undo, and see which commit or agent turn changed a line.' },
        { icon: 'image', href: '#media-stage', title: 'Open any file', text: 'Code, Markdown with diagrams, SVG, HTML previews, PDFs, video, audio, and images you can mark up.' },
        { icon: 'branch', href: '#git-ship', title: 'Git without a terminal', text: 'Stage lines, manage worktrees, and open pull requests on GitHub, GitLab, Bitbucket or Azure DevOps.' },
        { icon: 'cloud', href: '#remote-docs-tabs', title: 'Remote folders', text: 'Open supported Linux SSH folders and Coder workspaces as Projects using a temporary helper, with no persistent daemon.' },
        { icon: 'apps', href: '#uploads-transfers', title: 'Uploads and downloads', text: 'Drag files in, download whole folders as a zip, or send a file to another online device privately.' },
        { icon: 'bookmark', href: '#remote-docs-tabs', title: 'Docs your team can comment on', text: 'Save a file as a shared doc with versions, comments, suggested edits and a public link.' },
      ],
    },

    {
      type: 'ecosystem',
      id: 'ecosystem',
      aria: 'Your forges, languages, agents, and remote workspaces',
      groups: [
        {
          label: 'Forges and source control',
          items: [
            { mark: 'github', label: 'GitHub' },
            { mark: 'gitlab', label: 'GitLab' },
            { mark: 'bitbucket', label: 'Bitbucket' },
            { mark: 'azure', label: 'Azure DevOps' },
            { mark: 'git', label: 'Git' },
            { mark: 'sapling', label: 'Sapling' },
          ],
        },
        {
          label: 'Languages built in',
          items: [
            { mark: 'typescript', label: 'TypeScript' },
            { mark: 'markdown', label: 'Markdown' },
            { mark: 'json', label: 'JSON' },
            { mark: 'css', label: 'CSS' },
            { mark: 'html', label: 'HTML' },
            { icon: 'cube', label: 'Language server plugins' },
          ],
        },
        {
          label: 'Agents and suggestions',
          items: [
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'antigravity', label: 'Antigravity' },
            { mark: 'opencode', label: 'OpenCode' },
            { mark: 'ollama', label: 'Ollama', note: 'local suggestions' },
          ],
        },
        {
          label: 'Wherever the folder is',
          items: [
            { mark: 'linux', label: 'Linux' },
            { mark: 'ssh', label: 'SSH folders' },
            { mark: 'coder', label: 'Coder' },
            { mark: 'docker', label: 'Docker' },
          ],
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      title: 'Small details,<br>on all your devices.',
      items: [
        { icon: 'pointer', href: '#follow', title: 'Track the agent’s edits', text: 'One tab goes along, from file to file, and pauses when you look elsewhere.' },
        { icon: 'search', href: '/features/search', title: 'Quick Open (⌘P) with live preview', text: 'Jump to Recent or Changed files, search paths, or open path:line with a side preview.' },
        { icon: 'markdown', href: '/features/search', title: '@ Symbols &amp; Markdown outline', text: 'Jump to functions, classes, and Markdown headings inside the active file.' },
        { icon: 'clock', title: 'Latest commit per file', text: 'See the latest commit touching every visible file and folder in Project Code.' },
        { icon: 'sessions', href: '/features/agents', title: 'Clickable transcript file links', text: 'Tap an inline file path in an agent reply or Thinking to open it beside the chat. A line suffix jumps straight to that line.' },
        { icon: 'folder', title: 'Open in default app &amp; Finder', text: 'Hand any file to macOS Quick Look, your default desktop app, or Show in Finder/Explorer.' },
        { icon: 'apps', title: 'Custom plugin file viewers', text: 'Plugins register custom viewers for domain-specific file formats. Files previews Word, Excel, PowerPoint, EPUB and ZIP, and the optional Asciinema plugin plays terminal recordings (.cast).' },
        { icon: 'cloud', href: '/features/remote-workspaces', title: 'Linked Synced Workspaces', text: 'Mirror a repo across machines as a Replica or Editable copy.' },
        { icon: 'machines', href: '/features/machines', title: 'Devcontainer child files', text: 'Browse, edit, and run Git inside attached Docker devcontainer workspaces.' },
        { icon: 'server', href: '/features/servers', title: 'Per-worktree service ports', text: 'Run dev servers for parallel worktrees side by side without port clashes.' },
        { icon: 'file', title: 'Guided project settings', text: 'Edit your project configuration in a structured Form view or Raw JSON.' },
        { icon: 'phone', title: 'Native mobile save &amp; share', text: 'Use Android Save as / Open with / Share and iOS Quick Look on downloaded files.' },
        { icon: 'search', href: '/features/search', title: 'One ⌘F everywhere', text: 'The same Find in files, diffs, reviews, PDFs and terminals.' },
        { icon: 'review', href: '/features/reviews', title: 'Walk through a pull request', text: 'Read a pull request in the order it makes sense, then review it with agents and teammates.' },
        { icon: 'folder', href: '/features/remote-workspaces', title: 'Open a project before any agent', text: 'Open Files, Git and Terminal for a local or remote project, start its dev server, and start a session only when you need one.' },
        { icon: 'terminal', href: '/features/terminal', title: 'A terminal beside the editor', text: 'Run the tests for the file you just fixed without leaving the session.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'Safe, fast<br>and private.',
      lede: 'How your edits stay that way, under the hood.',
      rows: [
        {
          title: 'Saves that never overwrite someone else’s change',
          claim: 'Saves are checked against the on-disk file before replacing it',
          body: 'Before a save replaces a file, Happier checks that nobody changed it in the meantime. If an agent did, you compare and choose. Line endings and encoding stay as they were.',
          specs: [
            ['Save', 'All or nothing, checked against the file on disk first'],
            ['File size', 'No editing size limit; big files save in pieces'],
            ['Drafts', 'Kept on your device while offline, never saved behind your back'],
            ['Editors', 'Monaco on desktop and web, CodeMirror on phones'],
          ],
          pic: {
            ...CONFLICT,
            crop: [1580, 100, 1300, 900],
            alt: 'Hash-guarded conflict resolution preserving local drafts and offering Compare, Use mine, or Use agent changes.',
          },
          cap: 'If an agent changed the file, you compare and choose.',
        },
        {
          title: 'Code intelligence that runs on your machine',
          claim: 'Starts when you open a file, stops when you close it',
          body: 'Language servers run on the workspace Machine only when needed and shut down when the last document closes.',
          specs: [
            ['Included', 'TypeScript, Markdown, JSON, CSS and HTML'],
            ['More languages', 'Plugins add language servers and file viewers'],
            ['AI suggestions', 'Off until you turn them on; your own provider or a local model; secret files are never sent'],
            ['Not included', 'Step-through debugging'],
          ],
          pic: {
            ...LSP_DIAGNOSTICS,
            crop: [0, 60, 1900, 1240],
            alt: 'Code intelligence problems running on demand on the workspace Machine.',
          },
          cap: 'Problems and hover help, straight from your machine.',
        },
        {
          title: 'Private file transfers and remote folders',
          claim: 'Files go straight between your devices when they can',
          body: 'Uploads and downloads go straight between your devices when possible, and stay end-to-end encrypted when they cannot. SSH and Coder folders use a small helper that only runs while you use it.',
          specs: [
            ['Transfers', 'Direct first, encrypted relay otherwise; up to 2 GB by default'],
            ['Remote folders', 'Temporary helper on supported SSH hosts; no persistent daemon'],
            ['Pull requests', 'GitHub, GitLab, Bitbucket and Azure DevOps'],
            ['HTML and PDF', 'HTML previews run offline in a sandbox; PDFs open in place'],
          ],
          pic: {
            ...REMOTE_TREE,
            crop: [740, 120, 1400, 1260],
            alt: 'Remote workspace tree attached through the on-demand helper.',
          },
          cap: 'Pick a folder on a server using a temporary helper, with no persistent daemon.',
        },
        {
          title: 'Sensible approvals for every file action',
          claim: 'Your edits run directly; agents ask first',
          body: 'Files, code and source control are all Actions. Edits you make yourself, and can undo, just happen. Anything an agent does that cannot be undone asks you first, and you can change that.',
          specs: [
            ['Your edits', 'Save, rename, discard with Undo and replace run right away'],
            ['Agent changes', 'Changes that cannot be undone ask first'],
            ['Git changes', 'Off until you turn on source control actions'],
            ['Coverage', 'Files, diffs, Monaco/CodeMirror editors, on-demand code intelligence, and media viewers'],
          ],
          pic: {
            ...EDITOR_FIRST,
            alt: 'Editor-first workspace backed by 70+ typed filesystem, code, editor, SCM, and Artifact Actions.',
          },
          cap: 'The same file actions for you, your agents and the command line.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Files & Editor',
      items: [
        [
          'Can I really edit code comfortably on my phone?',
          'Yes. Mobile uses CodeMirror with a dedicated editing accessory bar (indent, common punctuation, cursor movement, Undo/Redo, Find, and pinned Save), reload-safe drafts, and the same conflict Compare flow as desktop.',
        ],
        [
          'What happens if an agent edits the same file while I am typing?',
          "Every save checks for changes first. Your draft stays safe and an amber bar lets you Compare, Use mine, or Use the agent's, every option backed by an Undo that never expires.",
        ],
        [
          'Where do language servers run, and which languages are supported?',
          'Language servers run on demand on your workspace Machine (never on your phone) and stop when you close the last file. TypeScript, Markdown, JSON, CSS, and HTML are built in, and plugins can add any other language server.',
        ],
        [
          'Are AI code suggestions and Next-edit enabled by default?',
          'No, both are off by default. Turn them on with your own provider or local Ollama; secret and environment files are excluded by default, and Happier never silently substitutes a different model.',
        ],
        [
          'Why are Git writes off by default, and why is there no rebase or reset?',
          'Git writes (staging, committing, branching, pushing, PRs) are on from the start, and Settings → Features → Source control operations turns them all off. You can merge, rebase and undo the last commit, too. A force push asks first and only goes through if nobody else has pushed. A hard reset, cherry-picking and dropping commits are left out on purpose, so a wrong tap on a phone can’t wipe your history.',
        ],
        [
          'Can I browse and edit files on a server without installing Happier permanently?',
          'Yes. Remote Workspaces attaches to Coder workspaces or SSH folders using a small on-demand helper that runs nothing while idle, or lets you work in a local copy and Bring changes back.',
        ],
        [
          "Do my files pass through Happier's servers?",
          'When your devices can reach each other directly, transfers run peer-to-peer and never touch a relay. When a relay is needed, transfers remain end-to-end encrypted.',
        ],
        [
          'What is the difference between Workspace Files and Artifacts?',
          "Workspace Files are live files on your machine's disk. Artifacts are versioned, shareable copies in your Account with passage comments, agent-suggested edits, and optional public links. See <a href=\"/features/artifacts\">Artifacts</a>.",
        ],
      ],
    },
  ],

  close: {
    title: 'Fix the last line yourself, from anywhere',
    text: 'Join the 0.3 alpha for conflict-safe editing on desktop and phone, Editor first layout, and code intelligence on your machine.',
    gaTitle: 'Fix the last line yourself, from anywhere',
    gaText: 'Join the 0.3 alpha for conflict-safe editing on desktop and phone, Editor first layout, and code intelligence on your machine.',
  },
};
