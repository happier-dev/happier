// Artifacts: what agents make and you keep. Live scenes (../scenes/artifacts) open the chapters; the app's own screens and the details
// follow. Everything in them belongs to one small story, the opening party of Rye & Co.
// Product truth: apps/docs/content/docs/organize/artifacts.mdx and the app's own words (artifactsBrowserTranslations): search looks at
// titles; restoring saves a new version; only a person who can edit accepts a suggestion; HTML opens in an opaque sandbox; the operator
// sets how many versions are kept; an end-to-end encrypted Account keeps its Artifacts end-to-end encrypted.
import { say, tools, you } from '../engines/aui.js';
import { facts } from '../scenes/markup.js';
import * as belt from '../scenes/artifacts/belt.js';
import * as copier from '../scenes/artifacts/copier.js';
import * as crate from '../scenes/artifacts/crate.js';
import * as flyer from '../scenes/artifacts/flyer.js';
import * as link from '../scenes/artifacts/link.js';
import * as page from '../scenes/artifacts/page.js';
import * as pizza from '../scenes/artifacts/pizza.js';
import * as wall from '../scenes/artifacts/wall.js';

// The app's screens. Every crop ends in a gap of the app, with some of its own background around what it shows.
const LIBRARY = { real: 'artifact-document', size: [2880, 1800] };
const RUNBOOK = { r11: 'files/save-artifact', size: [2880, 2026] };
const a = (href, label) => `<a href="${href}">${label}</a>`;

/* An agent at work on somebody's comment, in the app's own session. */
const AGENT_AT_WORK = `<div class="aui ag"><div class="aui-feed__in">${you('Sam left a comment on the invitation about dogs. Can you sort it out?')}${tools([
  { g: 'search', name: 'Searched artifacts', detail: '“party”, 1 match' },
  { g: 'eye', name: 'Read', detail: 'Opening party, version 6' },
  { g: 'chat', name: 'Replied to', detail: 'Sam’s comment' },
  { g: 'pencil', name: 'Suggested an edit', detail: 'Waiting for someone who can edit' },
])}${say('I replied to Sam and suggested a clearer line about dogs. It lands when you or Maya accept it.')}</div></div>`;

export default {
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'The chat moves on.<br>The good things stay.',
    lede: 'Artifacts are what your agents make and you keep: documents, small apps, tables, diagrams, pictures. Use them, change them, share them safely, with every save as a version.',
    scene: belt.html,
    mount: belt.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'small-app',
      title: 'Not a picture of an app.<br>The app.',
      lede: 'An app an agent built opens in Happier and works there. This one is real: say how many people are coming.',
      html: `${pizza.html}${facts([
        ['Apps run walled off', 'A shared HTML app runs in a sandbox with no sign-in and, unless it asks, no network.'],
        ['Whole folders, too', 'Save one HTML page, or a folder with its pictures, styles and scripts as one Artifact.'],
        ['Give it to people who will use it', 'A reusable widget or app has its own level, <b>Can use</b>. It reads live data with the rights of whoever opens it, never with yours.'],
      ])}`,
      mount: pizza.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'living-doc',
      title: 'Say what’s missing.<br>Watch it get better.',
      lede: 'Comment on any passage of a document. An agent suggests the words, and you say yes.',
      html: `${page.html}${facts([
        ['You accept, always', 'A suggested edit changes nothing until someone who can edit accepts it. Decline, and the document stays as it was. Undo takes an accepted edit back.'],
        ['Comments follow their passage', 'If the text changes, the thread keeps the words it was about, says <b>Changed</b>, and offers to attach to the new ones.'],
        ['Nothing is written over', 'If that passage changed after the suggestion, nothing is applied. <b>Ask to redo</b> gets you one for the text as it is.'],
        ['Two people saving at once', 'Both get a clear notice instead of an overwrite.'],
      ])}`,
      mount: page.mount,
    },

    {
      type: 'spotlights',
      id: 'agents-and-links',
      label: 'Agents and Artifacts',
      items: [
        {
          id: 'agents',
          title: 'Agents read, file and suggest; you decide',
          text: 'Agents use the same Artifact Actions as the app: search, read, save, file into folders, reply to comments and suggest edits. In a text draft, Side Chat revises a passage in place with one-click Undo. A suggestion waits for someone who can edit; an agent never accepts its own change.',
          points: ['About thirty Artifact Actions, also in the CLI and over MCP', 'Mention an agent in a comment to get an answer or a suggested edit', 'Clearing old versions asks you first'],
          pic: { html: AGENT_AT_WORK, ar: 1.35, w: 560 },
        },
        {
          id: 'suggestion',
          flip: true,
          title: 'The suggestion stands in the text',
          text: 'What would go and what would come, right where you read it. Comments mark the passage they are about, and the top of the page says how many wait.',
          points: ['A living runbook with a suggested edit waiting and comments on its passages', 'Everyone who can open a shared document can read its comments'],
          pic: { ...RUNBOOK, crop: [1462, 142, 1356, 700], alt: 'A Payments retries runbook open as an Artifact: revision 14, one suggestion and three comments, with a highlighted passage and a suggested change shown as a strike-through and its replacement.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'versions',
      title: 'The old one is<br>still underneath.',
      lede: 'Every save is a version. Look at an earlier one, compare it, or put it back on top.',
      html: `${wall.html}${facts([
        ['Restoring never erases', 'It saves the old content as a new version. The one you didn’t like stays in History, below it.'],
        ['You see where it came from', 'Saved by you, saved by an agent session, or an accepted suggestion: History says it beside every version. <a href="/features/office-files#versions">Word, Excel and PowerPoint files have versions, too</a>'],
        ['Open or share exactly one', 'An older version opens on a page of its own. Compare it with the latest, download it, or share just that one: people get a copy of it, and your later edits stay with you.'],
        ['How many are kept', 'The server operator sets the limit. History keeps the newest versions and spaces out the older ones.'],
      ])}`,
      mount: wall.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'public-link',
      title: 'Take one.<br>No account needed.',
      lede: 'A public link opens in any browser, for anyone you give it to. They read it and leave a comment, without signing up.',
      html: `${flyer.html}${facts([
        ['Works for', 'Designs, Workflow maps, Markdown documents, HTML apps and files. Designs and maps are frozen copies; update them at the same address.'],
        ['Guests comment and react', `When link comments are enabled. Design comments pin a point, Markdown comments attach to text, and Workflow, HTML and file feedback belongs to the link. ${a('/features/design#reviews', 'See Design client previews')}`],
        ['You answer where you are', 'Reply in Happier, or ask an agent to draft a revision. Your replies appear on the same link, and every change stays yours to make.'],
        ['It ends when you say', 'After 7 days, 30 days or never, after a number of opens, or right away: one press turns the link off.'],
      ])}`,
      mount: flyer.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'link-settings',
      label: 'The two sides of a public link',
      html: `<div class="ed-spot ed-spot--flip"><div class="ed-spot__text" data-quiet><h3>You set the limits. They see the page.</h3><p>Every option of the link sits in the Share sheet, and adds up to one sentence. Change something, then look at it as your client does.</p><ul class="ed-spot__pts"><li>Send exactly the version you were looking at, to people, a link, Slack or a mailbox, and see who can open it before it goes</li><li>Add a question, such as “Is the second table right?”, and the answer comes back to you</li><li>See how often a link was opened, and when</li><li>Ask for consent before the page opens</li><li>Served from your Home or Happier Cloud</li></ul></div><figure class="ed-spot__fig">${link.html}</figure></div>`,
      mount: link.mount,
    },

    {
      type: 'custom',
      id: 'sources',
      title: 'Put it on the glass.<br>Keep the copy.',
      lede: 'Save from a chat, a file or anything an agent built. The original stays where it is, just as it was.',
      html: `${copier.html}${facts([
        ['Ask the agent to keep it', 'The plan, report or app lands in your Artifacts, named and versioned, and every later save adds a version. It is marked <b>Saved by agent session</b>, so you always get back to the chat it came from.'],
        ['What an agent gives back is kept', 'Files and pages an agent lists in its report are kept by themselves. They open in the version it gave back, even when the agent is gone and its computer is off. <b>All results</b> lists every one that came back to a session or a project, together with the finished Reviews.'],
        ['Save any file from your machines', `<b>Save as Artifact…</b> in ${a('/features/files', 'Files')} takes Markdown, code, PDFs and images. People read the copy on any device, without access to the machine. The saved copy shows the original path and the date it was copied. Select the path to return to the file when you can open its Session or Project.`],
        ['Keep what an agent drew', `Save any chart, table or HTML app, make it your own ${a('/features/boards', 'widget')} for Home, a Project or a board, copy it into another session or share it by link. The session keeps its own.`],
      ])}`,
      mount: copier.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'library',
      title: 'Type a name,<br>and it jumps out.',
      lede: 'Everything you and your agents saved is in one library, and every kind has its place.',
      html: `${crate.html}${facts([
        ['Search looks at titles', 'Narrow it down by kind, and by who saved it.'],
        ['Grid, List or Folders', 'Previews, one line each, or your own folder tree. On a wide screen the Artifact opens beside the list.'],
        ['Your folders are yours alone', 'Filing something never changes it for the people it is shared with.'],
        ['Biggest first', 'Each Artifact shows the space it takes, so you see what to clear out.'],
      ])}`,
      mount: crate.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'in-the-app',
      label: 'The library in the app',
      items: [
        {
          id: 'beside',
          wide: true,
          title: 'Read it without leaving the list.',
          text: 'What you and your agents saved, ready to read, reuse and share: previews on the left, the open one on the right, with Edit, History and Share above it.',
          pic: { ...LIBRARY, crop: [296, 200, 2288, 1440], mcrop: [1552, 290, 900, 1040], alt: 'The Artifacts library in Happier: a filter for documents and files, a grid of previews, and an opened document with Edit, History and Share.' },
        },
      ],
    },

    {
      type: 'ecosystem',
      id: 'kinds',
      label: 'One library for everything worth keeping',
      items: [
        { icon: 'file', label: 'Documents' },
        { icon: 'palette', label: 'Designs' },
        { icon: 'terminal', label: 'Code' },
        { icon: 'image', label: 'PDFs and images' },
        { icon: 'apps', label: 'Agent-built apps' },
        { icon: 'gauge', label: 'Boards' },
        { icon: 'pulse', label: 'Widgets' },
        { icon: 'chat', label: 'Prompts' },
        { icon: 'workflow', label: 'Workflows' },
        { icon: 'team', label: 'Roles' },
        { icon: 'bookmark', label: 'Memory' },
        { icon: 'rocket', label: 'Presets' },
        { icon: 'folder', label: 'Your folders' },
      ],
    },

    {
      type: 'gets',
      id: 'sharing',
      title: 'Share widely.<br>Keep control.',
      items: [
        { icon: 'team', title: 'People and Teams, each at their own level', text: 'Can read, Can edit or Admin for a document; Can use for a reusable widget or app. Change it or take it away at any time.', href: '/features/teams' },
        { icon: 'browser', title: 'Public links with limits', text: 'Read-only links that can expire, stop after a number of opens, or ask for consent first. See how often each was opened and turn it off in a click.', href: '#public-link' },
        { icon: 'key', title: 'People decide, agents suggest', text: 'An agent can suggest edits and reply to comments. Only someone who can edit accepts a change.', href: '#living-doc' },
        { icon: 'clock', title: 'Version history', text: 'Every save is a version. Restoring adds a new version on top, and two people saving at once get a clear notice instead of an overwrite.', href: '#versions' },
        { icon: 'bookmark', title: 'Attach to Project Context', text: 'Attach an eligible document to Project Context. Its existing access rules still apply.', href: '/features/sessions' },
        { icon: 'check', title: 'End-to-end encrypted', text: 'On an end-to-end encrypted Account, Artifacts are encrypted on your device before they are saved.', href: '/features/teams' },
        { icon: 'chat', title: 'Talk it over in place', text: 'A document takes comments on its passages. For everything around it there are Discussions, with people and agents.', href: '/features/discussions' },
        { icon: 'palette', title: 'Draw it together', text: 'Screens and pictures have their own place, with client previews and pinned comments.', href: '/features/design' },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Artifacts',
      items: [
        [
          'What is the difference between a workspace file and an Artifact?',
          'A workspace file lives on your machine’s disk. An Artifact is a saved copy in your Happier Account, with versions, comments and sharing. Saving a file as an Artifact never changes the file.',
        ],
        [
          'Can an agent change my document on its own?',
          'No. An agent can suggest an edit and reply to comments. The change only lands when someone who can edit accepts it.',
        ],
        [
          'What if I change a result an agent gave me?',
          'Your change becomes a new version. All results still opens the one the agent gave back, says which version is the latest, and lets you compare the two.',
        ],
        [
          'What happens to a comment when the text changes?',
          'The comment stays on the version it was made on. If the passage changed since, the thread says so and offers to attach it to the new text. Everyone who can open a shared Document can read its comments, while private Discussions keep their own audience.',
        ],
        [
          'Can I share an app an agent built?',
          'Yes. Share it with people or Teams, or turn on a public link. It opens in a sandbox with no sign-in, and with no network unless the app asks for it.',
        ],
        [
          'Where do I find them?',
          'Under Artifacts, with search, kinds, folders and Grid, List or Folders views. New ones also show up in your Inbox.',
        ],
        [
          'What does search look at?',
          'Titles. Filter by kind (documents and files, boards, widgets, prompts, workflows, roles, presets or memory) and by source, Saved by you or Shared with you, to narrow it down.',
        ],
        [
          'Do my folders change what other people see?',
          'No. Folders are yours alone. Filing something never changes it for the people it is shared with, and deleting a folder moves its items up a level instead of deleting them.',
        ],
        [
          'Can I take an Artifact out of Happier?',
          'Yes. Download it to your device, or have an agent write it into a session’s workspace. Prompts come out as Markdown files.',
        ],
        [
          'How much can I store?',
          'Settings › Storage shows what your Account keeps, versions included, and your biggest items. The server operator sets the limit and how many versions are kept.',
        ],
      ],
    },
  ],
  close: {
    guide: 'https://docs.happier.dev/organize/artifacts',
    title: 'Keep the good work your agents do.',
    text: 'Join the Happier 0.3 Alpha for versioned Artifacts, passage comments, suggested edits and safe sharing.',
    gaTitle: 'Install Happier and save your first Artifact.',
    gaText:
      'One MIT open-source workspace for all your agents, machines and the work they produce.',
  },
};
