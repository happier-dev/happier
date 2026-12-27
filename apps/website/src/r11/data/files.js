// Round 11 · Files & Editor v1. Copy: the locked Neon Copy Sheet r11/copy/files.md, verbatim.
// Accuracy: r11/briefs/files-complete-inventory.md. Separates GA (tree, basic preview/editor, transfers, read-only Git),
// EXP off-by-default toggles (Source control operations, Rich markdown editor, Review comments), and 0.3 preview / DEV
// (Monaco 0.57.0 + CodeMirror 6, conflict Compare/Undo, Editor first/Hide session, on-demand Machine LSP, opt-in AI Ghost
// Text & Next-Edit, Replace in files, Blame, Walkthroughs, Commit Proposals, Media Stage + PDF, Remote Workspaces, Docs).
// Antigravity everywhere (zero Gemini CLI), zero DAP debugger claims, zero auto-save-on-reconnect claims, zero leeroy.
import R10_FILES from '../engines/diagram/files.data.js';

// Verified 2x lab assets already in r11/assets/lab/
const FILES_TREE = { lab: 'files/files-tree', size: [2880, 1880] };
const EDITOR = { lab: 'files/editor', size: [2880, 1880] };
const CONFLICT = { lab: 'files/conflict', size: [2880, 1880] };
const GIT = 'git-panel';
const REMOTE_TREE = { lab: 'remote-workspaces/browse-tree', size: [2880, 1880] };

// Round 11's own 2x WebP exports in r11/media/files/
const EDITOR_FIRST = { r11: 'files/editor-first', size: [2880, 1880] };
const PHONE_EDITOR = { r11: 'files/phone-editor', size: [780, 1688] };
const HIDE_SESSION = { r11: 'files/hide-session', size: [2880, 1880] };
const LSP_DIAGNOSTICS = { r11: 'files/lsp-diagnostics', size: [2880, 1880] };
const INLINE_REVIEW = { r11: 'files/inline-review', size: [2880, 1880] };
const WALKTHROUGH = { r11: 'files/walkthrough', size: [2880, 1880] };
const REPLACE_FILES = { r11: 'files/replace-files', size: [2880, 1880] };
const MEDIA_STAGE = { r11: 'files/media-stage', size: [2880, 1880] };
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
    say: 'Stage files or hunks (with Source control operations on), generate a commit message or Commit Proposal, and open a PR.',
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
  docs: 'https://docs.happier.dev/code/files-and-editor',

  hero: {
    layout: 'center',
    title: 'Read, edit, and ship code right beside your agents',
    lede: 'Open the real workspace on your machine, at your desk or on your phone. Edit in Monaco on desktop or CodeMirror on mobile, resolve concurrent agent edits without losing a line, run code intelligence on your machine and opt-in AI suggestions, review every hunk inline, and commit without leaving Happier.',
    desk: {
      ...EDITOR_FIRST,
      alt: 'Editor-first layout in Happier 0.3 with live workspace tree, conflict-safe editor tabs, and the coding Session docked beside it.',
    },
    narrow: {
      ...PHONE_EDITOR,
      alt: 'CodeMirror 6 phone editor with the dedicated editing accessory bar and pinned Save.',
    },
    cap: 'Your files, the diff and the agent session side by side.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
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
      type: 'gets',
      id: 'capabilities',
      eyebrow: 'Everything in Files & Editor',
      title: 'Edit on any device, never clash with your agent, and commit without a terminal',
      lede: 'Click any capability to jump straight to how it works.',
      items: [
        { icon: 'folder', href: '#multiplayer-loop', title: 'Your real project tree', text: 'See which files the agent is writing right now, what changed, and by how many lines.' },
        { icon: 'file', href: '#conflict-safe', title: 'A real editor on every device', text: 'A full code editor on desktop, a thumb-friendly one on your phone, and drafts that survive a reload.' },
        { icon: 'lock', href: '#conflict-safe', title: 'Agent-safe conflict resolution', text: "Every save checks for changes first; an amber bar offers Compare, Use mine, or Use the agent's, with Undo." },
        { icon: 'devices', href: '#editor-layout', title: 'Editor-first layout', text: 'Switch between a chat-first and an editor-first layout in one keystroke, and still see when an agent needs you.' },
        { icon: 'search', href: '#machine-lsp', title: 'Code intelligence', text: 'Hover, go to definition, rename and problems for TypeScript, Markdown, JSON, CSS and HTML, running on your machine.' },
        { icon: 'agent', href: '#ai-review-tabs', title: 'AI suggestions when you want them', text: 'Tab completions and next-edit jumps from your own provider or a local model; secret files are never sent.' },
        { icon: 'review', href: '#ai-review-tabs', title: 'Review changes inline', text: 'Keep or discard each change from this turn or this session, or ask the agent about a line.' },
        { icon: 'plan', href: '#ai-review-tabs', title: 'Walkthroughs and commit suggestions', text: 'Read a big diff in the order it makes sense, and split it into clean commits.' },
        { icon: 'markdown', href: '#ai-review-tabs', title: 'Search, replace and blame', text: 'Search every file, replace match by match with Undo, and see which commit or agent turn changed a line.' },
        { icon: 'image', href: '#media-stage', title: 'Open any file', text: 'Code, Markdown with diagrams, SVG, HTML previews, PDFs, video, audio, and images you can mark up.' },
        { icon: 'branch', href: '#git-ship', title: 'Git without a terminal', text: 'Stage lines, manage worktrees, and open pull requests on GitHub, GitLab, Bitbucket or Azure DevOps.' },
        { icon: 'cloud', href: '#remote-docs-tabs', title: 'Remote folders', text: 'Open supported Linux SSH folders and Coder workspaces as Projects using a temporary helper, with no persistent daemon.' },
        { icon: 'apps', href: '#remote-docs-tabs', title: 'Uploads and downloads', text: 'Drag files in, download whole folders as a zip, or send a file to another online device privately.' },
        { icon: 'bookmark', href: '#remote-docs-tabs', title: 'Docs your team can comment on', text: 'Save a file as a shared doc with versions, comments, suggested edits and a public link.' },
      ],
    },

    {
      type: 'diagram',
      id: 'multiplayer-loop',
      eyebrow: 'Edit together',
      title: "From the agent's edit to your clean commit in five steps",
      lede: 'Open any file straight from the transcript, edit concurrently without losing work, review hunks, and ship.',
      model: FILES_MODEL,
    },

    {
      type: 'spotlights',
      id: 'editor-and-shell',
      label: 'Safe editing, editor-first layout and code intelligence',
      items: [
        {
          id: 'conflict-safe',
          flip: false,
          eyebrow: 'Editor',
          title: 'Fix it yourself while the agent is still typing',
          text: "Edit the real files on your machine, on desktop or on your phone with a keyboard row for indents, symbols and Save. If the agent changes the same file, nothing is overwritten: you compare and choose.",
          points: [
            "<b>Compare and merge with Undo.</b> When a file changes beneath your draft, pick Compare, Use mine, or Use the agent's, all backed by an Undo that never expires.",
            '<b>Keep typing offline.</b> Your draft stays on your device if the machine drops off, and nothing saves behind your back.',
            '<b>Big files too.</b> Choose Edit to load the full text when View shows only a preview.',
          ],
          pic: {
            ...CONFLICT,
            crop: [1580, 100, 1300, 900],
            alt: "Claude changed this file while you edited it: the bar offers Compare, Use mine or Use Claude's, and keeps your draft.",
          },
        },
        {
          id: 'editor-layout',
          flip: true,
          eyebrow: 'Layout',
          title: 'Switch to an editor-first layout when you need the full width',
          text: 'Press ⌥⌘E to switch the whole window between session first and editor first, without reloading anything. Hide the session to give code the full screen; a small chip still tells you when an agent needs you.',
          points: [
            '<b>Tabs and windows.</b> Pin files and diffs side by side, or open one in its own window on a second screen.',
            '<b>Resize anything.</b> Drag the sidebars; double-click to reset.',
            '<b>Back where you were.</b> Reopen a project and your tabs, drafts and worktree are as you left them.',
          ],
          pic: {
            ...HIDE_SESSION,
            crop: [760, 70, 2110, 1300],
            alt: 'Editor-first layout: SettingsModal.tsx with its changes in full width, and a Needs you chip for the hidden session at the top.',
          },
        },
        {
          id: 'machine-lsp',
          flip: false,
          eyebrow: 'Language support',
          title: 'Real code intelligence that runs on your machine, not your phone',
          text: 'Code intelligence runs on the machine that has your project and stops when you close the last file, so your phone never downloads your dependencies. TypeScript, Markdown, JSON, CSS and HTML work out of the box, and plugins add more languages.',
          points: [
            '<b>Navigate like an IDE.</b> Hover, go to definition, find references, rename, quick fixes and format.',
            '<b>Ask to fix.</b> See every problem in the project and hand any of them to your agent.',
            '<b>On your phone too.</b> Tap a name to see its type, jump to it or list where it is used.',
          ],
          pic: {
            ...LSP_DIAGNOSTICS,
            crop: [0, 60, 1900, 1240],
            alt: 'The Problems panel listing two TypeScript errors, with a hover on the error offering Ask Claude to fix and Go to definition.',
          },
        },
      ],
    },

    {
      type: 'tabs',
      id: 'ai-review-tabs',
      eyebrow: 'Review what the agent changed',
      title: 'Keep or discard each change, read big diffs as a story, and get AI help when you type',
      lede: 'Go through an agent’s edits change by change, ask about any line, and fix what is left yourself.',
      railLabel: 'AI-assisted editing and review',
      items: [
        {
          id: 'ghost-text',
          label: 'AI completions & next edit',
          icon: 'agent',
          title: 'Optional AI completions and next-edit jumps',
          text: 'Off until you turn it on. Connect your own provider or a local Ollama model for completions as you type and next-edit suggestions: the first Tab jumps to the next edit and previews it, the second applies it as one undo step. Secret and environment files are left out, and Happier never switches your model without telling you.',
          pic: {
            ...EDITOR,
            crop: [1580, 60, 1300, 1100],
            // Phones drop the window's side rail so the code is the whole figure.
            mcrop: [1580, 60, 1195, 820],
            alt: 'SettingsModal.tsx open for editing in Happier, where optional AI completions and next-edit suggestions appear.',
          },
        },
        {
          id: 'inline-review',
          label: 'Inline hunk review',
          icon: 'review',
          title: 'Keep, discard, or ask about any change inline',
          text: 'Look at what changed this turn, this session or since the last commit. Keep a change (it stays kept even when lines move), discard one with Undo, put a file back to how it was before a turn, follow the agent’s edits live, or select lines and ask about them.',
          pic: {
            ...INLINE_REVIEW,
            crop: [600, 60, 1480, 1300],
            mcrop: [765, 100, 1220, 1260],
            alt: 'Inline code selection and Ask composer targeting exact lines beside the live coding Session.',
          },
        },
        {
          id: 'walkthrough',
          label: 'Diff walkthroughs',
          icon: 'plan',
          title: 'Read large diffs as a guided walkthrough',
          text: 'Ask for a walkthrough of a turn, a session, a branch or a pull request: the changes come in the order that makes sense, with lettered notes pinned to the exact lines. Refine it, discuss a step, or undo. The same walkthrough powers pull request reviews.',
          pic: {
            ...WALKTHROUGH,
            crop: [620, 60, 2260, 1500],
            // Phones show the first walkthrough step: its note and the lines it explains.
            mcrop: [1230, 760, 1560, 750],
            alt: 'A walkthrough of the changes inside Files, with lettered notes A, B and C pinned to the lines they explain.',
          },
        },
        {
          id: 'replace-blame',
          label: 'Replace in files & blame',
          icon: 'search',
          title: 'Search, replace across files, and check blame',
          text: 'Search the whole project (⌘⇧F), replace across files (⌘⇧H) with a tick per match, a diff preview and Undo, and turn on blame to see the commit and the exact session turn behind every line.',
          pic: {
            ...REPLACE_FILES,
            crop: [420, 150, 2040, 1260],
            // Phones show the query, the replacement and the ticked matches.
            mcrop: [420, 150, 1100, 1080],
            alt: 'Replace in files (⌘⇧H) with per-match checkboxes, unified diff preview, and a safe Undo.',
          },
        },
      ],
    },

    {
      type: 'spotlights',
      id: 'media-and-git',
      label: 'File viewers and Git',
      items: [
        {
          id: 'media-stage',
          flip: false,
          eyebrow: 'File viewers',
          title: 'Open any file type in one place, with images and PDFs full screen',
          text: 'Code, Markdown with a preview and Mermaid diagrams, SVG, HTML previews, PDFs with pinch zoom and search, video, audio and images all open right beside the chat. Tap an image to see it full screen, swipe through the others, zoom in and mark it up.',
          points: [
            '<b>Safe previews.</b> HTML previews run in a sandbox with no network, and an optional rich Markdown editor for prose falls back to plain text when a page has tables, math or diagrams.',
            '<b>PDFs you can read.</b> Zoom into a spec or an invoice and search it beside your agent. Enter a protected PDF’s password in the viewer.',
            '<b>Mark up images.</b> Draw on a screenshot or any image in the project and attach it to your next message.',
          ],
          pic: {
            ...MEDIA_STAGE,
            alt: 'An image from the project open full screen, with the gallery strip of other images below it.',
          },
        },
        {
          id: 'git-ship',
          flip: true,
          eyebrow: 'Git and pull requests',
          title: 'Stage, commit, and open pull requests without a terminal',
          text: 'See changes, status and history right away. Turn on Source control operations to stage whole files or single lines, write commit messages with AI, split messy work into a few clean commits, switch branches without losing what you were doing, work in parallel worktrees, and open pull requests on GitHub, GitLab, Bitbucket and Azure DevOps.',
          points: [
            '<b>Safe on a phone.</b> Nothing in the app rewrites history (no reset, rebase or cherry-pick), so a wrong tap never loses a commit.',
            '<b>Parallel worktrees.</b> Run one per task, each with its own dev server ports, and clear a stuck Git lock in one tap.',
            '<b>Sapling too.</b> Status, diffs, history, commit, back out and discard work in Sapling repositories.',
          ],
          pic: {
            real: GIT,
            crop: [464, 336, 920, 933],
            alt: 'Git on branch v0.3 with three webhook files selected for staging, other changed files below, and Push 2.',
          },
        },
      ],
    },

    {
      type: 'tabs',
      id: 'remote-docs-tabs',
      eyebrow: 'Beyond a single laptop',
      title: 'Work in remote folders, move files around, and turn a file into a shareable document',
      lede: 'Your files reach past one laptop: SSH servers, Coder workspaces, uploads from your phone and documents your team can comment on.',
      railLabel: 'Remote workspaces, transfers, and Docs',
      items: [
        {
          id: 'remote-workspaces',
          label: 'Remote folders',
          icon: 'cloud',
          title: 'Open a folder on any SSH server or Coder workspace',
          text: 'Open a supported Linux SSH folder or Coder workspace as a Project. Happier uses a temporary helper on supported SSH hosts. No persistent Happier daemon is required. Browse, search, use Git, open a terminal, or work on a local copy and bring the changes back.',
          pic: {
            ...REMOTE_TREE,
            crop: [740, 120, 1400, 1260],
            alt: 'The file tree of a remote folder on an SSH server, browsed from Happier.',
          },
        },
        {
          id: 'uploads-transfers',
          label: 'Uploads and downloads',
          icon: 'apps',
          title: 'Drop files in, take folders out',
          text: 'Drag files in (whole folders on the web) and choose Skip, Replace or Keep both when a name exists, download any folder as a .zip, snap a photo from your phone straight into the project, or send a file to another online device. Transfers go device to device, encrypted.',
          pic: {
            ...FILES_TREE,
            alt: 'Workspace file tree supporting drag-and-drop uploads, folder .zip downloads, and encrypted peer-to-peer transfers.',
          },
        },
        {
          id: 'docs-artifacts',
          label: 'Documents',
          icon: 'bookmark',
          title: 'Turn a file into a document your team can comment on',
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
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'More built into Files & Editor',
      title: 'Small details for coding across all your devices',
      items: [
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
      eyebrow: 'Under the hood',
      title: 'How your edits stay safe, fast, and private',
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
            ['Not yet', 'Step-through debugging'],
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
          'Git writes (staging, committing, branching, pushing, PRs) sit behind Settings → Features → Source control operations, and destructive history commands like reset, rebase, cherry-pick, and drop are intentionally omitted so a mistaken phone tap can never wipe history.',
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
