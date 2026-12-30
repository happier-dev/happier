// Boards, widgets and custom pages (/features/boards): a board you put together yourself from live parts. A live scene opens each
// chapter (../scenes/boards); real screenshots, details and facts follow it.
// Grounded in apps/docs organize/work-boards.mdx and sessions/session-board.mdx, packages/protocol/src/widgets (the places a widget can
// go) and packages/plugin-ui/src/hostedHtml/hostedHtmlKit.ts (the happier-* controls). Artifacts have their own page.
import * as dash from '../scenes/boards/dash.js';
import * as frogs from '../scenes/boards/frogs.js';
import * as mirror from '../scenes/boards/mirror.js';
import * as pair from '../scenes/boards/pair.js';
import * as paperboy from '../scenes/boards/paperboy.js';
import * as pegs from '../scenes/boards/pegs.js';
import * as popup from '../scenes/boards/popup.js';
import * as sunflowers from '../scenes/boards/sunflowers.js';
import { facts } from '../scenes/markup.js';
import { bellLink } from '../scenes/tell-me-when/count.js';

/** The app's own board of widgets, on a desktop and on a phone. */
const BOARD = { r11: 'data-views/board', size: [2880, 1800], density: 2.4, crop: [648, 104, 2196, 1176] };
const BOARD_PHONE = { r11: 'data-views/board-phone', size: [780, 3440], crop: [40, 596, 700, 1010], alt: 'The same board on a phone: its widgets in one column, monthly revenue, sign-ups and a checkout number that needs a look.' };

const REVIEW_CODE = {
  title: 'review.html · written by the agent',
  html: `<span class="c-dim">&lt;!-- no imports, no theme CSS --&gt;</span>
&lt;<span class="c-sun">happier-stats</span>&gt;
  &lt;<span class="c-sun">happier-stat</span>&gt;Tests &lt;b&gt;142 / 142&lt;/b&gt;
    &lt;small&gt;passing&lt;/small&gt;&lt;/<span class="c-sun">happier-stat</span>&gt;
  &lt;<span class="c-sun">happier-stat</span>&gt;Files &lt;b&gt;6&lt;/b&gt;&lt;/<span class="c-sun">happier-stat</span>&gt;
&lt;/<span class="c-sun">happier-stats</span>&gt;

&lt;<span class="c-sun">happier-tabs</span>&gt;…&lt;/<span class="c-sun">happier-tabs</span>&gt;
&lt;<span class="c-sun">happier-toggle</span>&gt;Hide reviewed&lt;/<span class="c-sun">happier-toggle</span>&gt;
&lt;<span class="c-sun">happier-table</span>&gt;&lt;table&gt;…&lt;/table&gt;&lt;/<span class="c-sun">happier-table</span>&gt;
&lt;<span class="c-sun">happier-slider</span> min="50" max="200"&gt;&lt;/<span class="c-sun">happier-slider</span>&gt;

&lt;<span class="c-sun">happier-button</span> variant="primary"&gt;
  &lt;button&gt;Approve &amp;amp; merge&lt;/button&gt;
&lt;/<span class="c-sun">happier-button</span>&gt;`,
};

export default {
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Build a dashboard<br>for all your agents.',
    lede: 'Boards are made of live parts: sessions, numbers, checks, notes, and buttons that do something. Put them where you want them, or ask an agent to.',
    scene: dash.html,
    mount: dash.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      id: 'surfaces',
      title: 'Make a widget once.<br>Put it in eight places.',
      style: 'wall',
      items: [
        { icon: 'homes', label: 'Home' },
        { icon: 'folder', label: 'Project dashboards' },
        { icon: 'workflow', label: 'Work Boards' },
        { icon: 'sessions', label: 'Session Widgets' },
        { icon: 'chat', label: 'Overview' },
        { icon: 'team', label: 'Shared boards' },
        { icon: 'bookmark', label: '@handle profile' },
        { icon: 'cube', label: 'Plugin pages' },
      ],
    },

    {
      type: 'custom',
      id: 'widgets',
      title: 'Take a widget.<br>Hang it where you like.',
      lede: 'A Canvas board is a wall with a snapping grid. Drag a widget anywhere, or move it with the arrow keys.',
      html: pegs.html + `<div class="pg__f">${facts([
        ['Dozens are built in', 'They cover your sessions, Projects, usage and machines, next to widgets from plugins and the ones you and your agents made.'],
        ['See it before you add it', 'Search the widgets, pick one, and it previews live with your own data. The same widget works on Home, a Project, a board or your session’s Overview.'],
        ['Make one, or ask for one', 'Write it in Markdown or HTML, or ask an agent: it drafts the request in the composer, and nothing is sent until you do. Or take one somebody shared in <a href="/features/store">the Store</a>.'],
        ['Your own numbers', 'Sign-ups, revenue, anything in your database: start with <a href="/features/data-views">shared data</a>. Rather not watch it? ' + bellLink('The bell on it tells you when it moves', '#anywhere') + '.'],
      ])}</div>`,
      mount: pegs.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'filters',
      title: 'Move the sun.<br>Every widget turns.',
      lede: 'Set a Board filter once, a period or an Environment, and it changes every widget that follows it.',
      html: sunflowers.html + `<div class="sn__f">${facts([
        ['One can look its own way', 'A widget with its own value keeps it, whatever the board says.'],
        ['Kept with the board', 'Filters are saved with it. Open it tomorrow, and they are as you left them.'],
        ['Groups have filters too', 'On Home and Project dashboards, half-width and full-width groups can share their own.'],
      ])}</div>`,
      mount: sunflowers.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'highlights',
      label: 'Boards in the app',
      items: [
        {
          id: 'custom-pages',
          wide: true,
          title: 'Your Home and every Project, arranged your way.',
          text: 'Press Customize and add built-in, plugin or saved widgets. Give a Project several named dashboards and switch between them, or put the same widgets on your @handle profile.',
          points: [
            '<strong>Groups.</strong> Half-width and full-width groups with shared filters.',
            '<strong>Nothing to break.</strong> One press puts a page back to how it started. <a href="/features/your-home">More about your Home page</a>.',
            '<strong>Use it again.</strong> Save a group as a fragment and reuse it on another page.',
          ],
          pic: { ...BOARD, narrow: { ...BOARD_PHONE, crop: [40, 1606, 700, 1118], alt: 'Revenue by month and the largest teams, two widgets of the same board on a phone.' }, alt: 'A board called Business in the app: monthly revenue, sign-ups, a checkout number marked because it fell below its limit, revenue by month and the largest teams, with Ask agent and Add widget above.' },
        },
        {
          id: 'on-your-phone',
          flip: true,
          title: 'The same board, in your pocket.',
          text: 'Open it in the desktop app, in a browser on the big screen in the office, and on your phone. Phones show it in one column, and your layout stays as it is for wider screens.',
          pic: BOARD_PHONE,
        },
      ],
    },

    {
      type: 'custom',
      id: 'board-studio',
      title: 'Work finds its place.<br>What needs you croaks.',
      lede: 'A Work Board sorts sessions, runs, tasks, workflows and machines by status, by itself. Press the frog that calls you.',
      html: frogs.html + `<div class="fg__x">${facts([
        ['It fills itself', 'Choose what appears: Needs you, Running, your machines, or any Sessions filter you save. Add single items by hand. A whole plan has <a href="/features/tasks#picture">a picture of its own</a>.'],
        ['Read and answer on the board', 'A card opens over the board. When it needs you, it opens its Inbox item, so you answer without leaving.'],
        ['By status, or by hand', 'Switch the same board to Canvas and arrange it yourself. Your positions are kept when you switch back.'],
        ['Talk about it', 'Start a Side Chat about the open board: the agent can read what you can.'],
      ])}</div>`,
      mount: frogs.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'agent-app',
      title: 'Ask a question.<br>The answer stands up.',
      lede: 'Agents can reply with a working review, a chart or a small app instead of a wall of text. You click through it, and your choice goes straight back.',
      html: popup.html + facts([
        ['Made of Happier’s own controls', 'Tabs, sliders, tables, toggles and buttons from Happier. It follows your light or dark theme.'],
        ['Runs in its own box', 'Sandboxed on web, desktop, iOS and Android.'],
        ['Pin it, save it', 'Pin to board, save as an Artifact or as your widget.'],
        ['In the conversation too', 'Diagrams, charts and live widgets also render right in the <a href="/features/sessions#rich-transcript">session transcript</a>.'],
      ]),
      mount: popup.mount,
    },

    {
      type: 'spotlights',
      id: 'yours-to-keep',
      label: 'Keep what works and make it yours',
      items: [
        {
          id: 'keep-agent-widgets',
          title: 'Keep the widget an agent built.',
          text: 'An agent writes plain HTML with Happier’s own controls, and they follow your theme with no styling of its own. Save the result to your Widget Library and it can sit on Home, a Project, or a Work Board.',
          points: [
            'Eight controls: tabs, slider, select, toggle, button, stats, legend and table',
            'You choose which sites a widget may reach: none, a few, or any',
            'Edit the saved definition once and every place that shows it updates',
          ],
          code: REVIEW_CODE,
          cap: 'The markup behind an agent’s review.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'beside-session',
      title: 'Widgets for everyone.<br>A corner just for you.',
      lede: 'Pin what a session needs to its Widgets, and everyone in it sees them. Keep the plan and the numbers you watch beside your own chat.',
      html: pair.html + facts([
        ['Session Widgets', 'Pin notes, charts, tables and live views to the session. A snapshot shows who posted it and when.'],
        ['Overview', 'See first what needs you, what didn’t work and what came back. Keep the session summary, the agent’s plan or any board widget beside your chat, on the side you choose, left or right.'],
        ['Never in the way', 'It never covers the transcript, and on a phone it has its own place in the bar, right after the chat.'],
      ]),
      mount: pair.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'share',
      title: 'Share the board.<br>Everyone sees their own.',
      lede: 'A live widget is like a mirror: it shows whoever looks their own data. A snapshot is a photo: the same for all.',
      html: `${mirror.html}<nav class="ed-more" aria-label="Share it"><a href="/community#with-whom">Share it with one person, your team or everybody →</a></nav>`,
      mount: mirror.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'digest',
      title: 'Monday, eight o’clock.<br>Your board is at the door.',
      lede: 'Send a board as a digest on a schedule, by email, to Slack, Discord or Telegram.',
      html: paperboy.html + `<div class="ps__f">${facts([
        ['Names stay out', 'Widgets that would send names are left out until you choose them.'],
        ['Know the price first', 'Estimate the cost of the selected data Views before saving the schedule.'],
        ['As a PDF', 'Attach the report to the digest, or download a board or a single widget as a PDF yourself. Hebrew, Arabic, Thai and Hindi come out right, too.'],
        ['An ordinary Workflow', 'The digest is one you can open and edit. Your own machine reads the board for it.'],
      ])}</div>`,
      mount: paperboy.mount,
      bleed: true,
    },

    {
      type: 'benefits',
      id: 'artifacts',
      title: 'Save the good ones as Artifacts.',
      items: [
        { icon: 'bookmark', title: 'Keep any visual or widget', text: 'Save a chart, a review app or a widget an agent built. It keeps its versions, and you can put it on any board.', href: '/features/artifacts' },
        { icon: 'file', title: 'Specs and reports, kept alive', text: 'Comment on a passage, accept the edits an agent suggests and go back to any version.', href: '/features/artifacts#living-doc' },
        { icon: 'team', title: 'Share them safely', text: 'Give people and Teams their own level of access, or turn on a read-only public link that can expire.', href: '/features/artifacts#sharing' },
      ],
    },

    {
      type: 'gets',
      id: 'details',
      title: 'Share a board without sharing your accounts',
      items: [
        {
          icon: 'bookmark',
          href: '/features/artifacts',
          title: 'Artifacts',
          text: 'Save widgets, specs and agent-built apps with versions, passage comments, suggested edits and safe sharing.',
        },
        {
          icon: 'capture',
          title: 'Live status & frozen views',
          text: 'Pin a Task or a live status, open what it is based on, or share the board as it stood at that moment, with the time and the evidence.',
        },
        {
          icon: 'key',
          title: 'Each viewer sees their own data',
          text: 'A live shared widget connects through each teammate’s own accounts, never yours. Widget settings can’t hold secrets.',
        },
        {
          icon: 'lock',
          title: 'End-to-end encrypted',
          text: 'On an end-to-end encrypted Account, your own widget definitions, session Widgets and Artifacts are encrypted on your device before they are saved.',
        },
        {
          icon: 'check',
          title: 'Edits don’t collide',
          text: 'Two people or an agent changing the same board at once get a clear conflict instead of silently overwriting each other.',
        },
        {
          icon: 'team',
          title: 'A card is not a key',
          text: 'Putting a session or workflow on a shared board, or sharing the board, never gives anyone access to the work behind the card.',
        },
        {
          icon: 'agent',
          title: 'Agents arrange boards too',
          text: 'Ask an agent to add widgets to your Home or a board. They arrive with an Undo, and an agent’s widget request only drafts in the composer until you send it.',
        },
        {
          icon: 'sessions',
          title: 'A board above your sessions',
          text: 'Turn on Show in the Sessions list and a board sits above the list with its needs-you count, so the work that waits for you is one glance away.',
        },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about boards and widgets',
      items: [
        [
          'Where do Work Board cards come from?',
          'From your live sessions: the ones that need you, the ones running now, your machines, and any Sessions filter you save. Cards move between columns on their own as sessions change.',
        ],
        [
          'Can I lay a board out by hand instead of by status?',
          'Yes. Switch the board to Canvas to place cards and widgets anywhere on a snapping grid, with arrow-key moves. Switch back to By status and your Canvas positions are kept.',
        ],
        [
          'What can an agent build inside a session?',
          'Charts, tables, diagrams and small HTML apps made with Happier’s own controls. They appear in the transcript, and Pin puts the same one among the session’s Widgets; they follow your light or dark theme and send your choices back to the agent.',
        ],
        [
          'What is a session’s Overview?',
          'The page beside a session’s chat that says first what needs you, what didn’t work and what came back. Below it stand your own cards: the session summary, the agent’s plan or any board widget, on the side you choose. It never covers the transcript, only you see it, and removing a card never touches the shared Board.',
        ],
        [
          'What is an Artifact?',
          'Something worth keeping, saved to your Artifacts: a document, a report, an agent-built HTML app or a widget. It keeps every version, takes passage comments and suggested edits, and can be shared by role or with a read-only public link. See the <a href="/features/artifacts">Artifacts page</a> for the full tour.',
        ],
        [
          'How do boards work on a phone?',
          'A board shows its By status view, stacked by column, and a card opens its own page. Canvas layouts are kept for wider screens. Your Home shows its widgets in one column, and a session’s Overview is right after the chat in its bar.',
        ],
        [
          'Which widgets come built in?',
          'Widgets for sessions (summary, plan, changes, what is running), Projects (readiness, sessions, local changes, scripts), usage (over time, limits, cost, coach and more) and machines (vitals, storage, worktrees, what was left behind), plus widgets from plugins and the ones you save.',
        ],
        [
          'How is a snapshot different from sharing a live widget?',
          'A snapshot is fixed at the moment you post it and never reads anything again. A live widget keeps updating, using each viewer’s own connected accounts.',
        ],
      ],
    },
  ],
  close: {
    guide: 'https://docs.happier.dev/organize/work-boards',
    title: 'Shape your workspace around the way you ship.',
    text: 'Join the Happier 0.3 Alpha for live boards, widgets on Home and Projects, an Overview beside your Session chat, and answers your agents draw for you.',
    gaTitle: 'Install Happier and build your first board.',
    gaText:
      'One MIT open-source workspace for all your agents, machines, and custom dashboards.',
  },
};
