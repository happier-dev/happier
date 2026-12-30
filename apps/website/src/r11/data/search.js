// Search (/features/search): you remember half a sentence, and it finds the conversation, the file, the decision, the setting. Eight live
// scenes (../scenes/search) tell it, each one familiar thing: a truffle pig, a lost property office, a parachute jump, a sofa, snowmen,
// goldfish, three attics. Truth: apps/docs organize/search and organize/local-memory-search; the screenshots are real captures.
// Next has a screenshot only, because Sessions and Decisions tell the rest; finding a file by its folder belongs to Files.
import { NATIVE_HISTORY_AGENT_COUNT } from '../generated/bundled-plugins';
import { KEYBOARD } from '../generated/actions-catalog.js';
import { row as auiRow, group as auiGroup, toggle as auiToggle, btn as auiBtn, icon as auiIcon } from '../engines/aui.js';
import { facts } from '../scenes/markup.js';
import * as attics from '../scenes/search/attics.js';
import * as fish from '../scenes/search/fish.js';
import * as jump from '../scenes/search/jump.js';
import * as lost from '../scenes/search/lost.js';
import * as pig from '../scenes/search/pig.js';
import * as snow from '../scenes/search/snow.js';
import * as sofa from '../scenes/search/sofa.js';
import * as tide from '../scenes/search/tide.js';

/** A part of a real capture; `mcrop` is what a phone shows of it. */
const pic = (id, crop, alt, mcrop = crop) => ({ r11: `search/${id}`, size: [2880, 1880], crop, mcrop, alt });
/** A scene from edge to edge and what else is true about it. `id` is what older links use. */
const scene = (s, list, id = '') => ({ html: `${id ? `<article id="${id}">${s.html}</article>` : s.html}${facts(list)}`, mount: s.mount, bleed: true });

/** Three ways to search, side by side: the attics show them, this says exactly what each one stores and sends. */
const WAYS = [
  ['Search on demand', 'Nothing saved to disk', [['On your device', 'Find in a chat (⌘F) decrypts in memory and matches on your device'], ['On your machines', 'A read-only scan; online machines answer when you ask'], ['Saved index', 'None'], ['What travels', 'Encrypted data only; the server never sees your search'], ['Offline machines', 'Shown as offline, cannot answer']]],
  ['Memory search on your machine', 'Index stays on the machine', [['Where text lives', 'An unencrypted index on the machine that built it (never on Happier’s server)'], ['Saved index', 'On that machine; Clear index deletes it and it rebuilds if indexing stays on'], ['What travels', 'Encrypted requests to the online machines in your Home'], ['Outside Happier', 'Conversations from other agent apps are indexed only for the agents you pick']]],
  ['Your own server, without end-to-end encryption', 'Self-hosted plain Homes only', [['Where text lives', 'Your own server, when you run a Home without end-to-end encryption'], ['Saved index', 'On your server, if its operator turns search on'], ['What travels', 'A signed-in search request to your server'], ['Coverage', 'Home sessions, even while your laptops sleep']]],
];
const waysHTML = `<div class="se-cmp">${WAYS.map(([title, badge, rows]) => `<div><h3>${title}</h3><p>${badge}</p><dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl></div>`).join('')}</div>`;

/* The app's own Search answering a question in plain words, and one machine's memory settings. */
const MEMORY_PALETTE = `<div class="aui sr-pal">
  <div class="sr-pal__in">${auiIcon('search', 16)}<span class="sr-pal__q">where did we decide the retry cap for deploys?</span><span class="sr-chip">${auiIcon('monitor', 13)}All machines</span></div>
  <p class="sr-pal__g">Memory</p>
  <ul class="sr-pal__list">${auiRow({ g: 'pin', title: 'Retry cap: 5 attempts, backoff from 800 ms, jitter', sub: 'Payments memory · decision approved by you', meta: 'Oct 18', attrs: 'data-on' })}</ul>
  <p class="sr-pal__g">Messages</p>
  <ul class="sr-pal__list">
    ${auiRow({ g: 'm:claude', title: 'Retry cap during deploys', sub: '…settled on <mark>five attempts</mark> with jitter so drains finish first', meta: 'build-box' })}
    ${auiRow({ g: 'm:codex', title: 'Fresh opinions on the relay', sub: '…a <mark>backoff from 800 ms</mark> keeps restarts under a second', meta: 'MacBook Pro' })}
    ${auiRow({ g: 'm:claude', title: 'Claude Code in ~/payments', sub: 'Outside Happier · …why does the <mark>deploy retry</mark> twice?', meta: 'build-box' })}
  </ul>
  <div class="sr-pal__foot"><span><i class="sr-dot"></i>2 machines answered</span><span><i class="sr-dot sr-dot--off"></i>Studio Mac offline</span><span>Matched by meaning and by words</span></div>
</div>`;

const MEMORY_SETTINGS = `<div class="aui sr-set"><div class="aui-body">
  <div class="sr-set__h"><b>Local memory search</b><small>build-box · this index stays on this machine</small></div>
  ${auiGroup({
    title: 'Indexing',
    rows: [
      auiRow({ title: 'Memory search', right: auiToggle(true) }),
      auiRow({ title: 'Depth', sub: 'Every message, not only summaries', meta: 'Deep', chev: true }),
      auiRow({ g: 'm:claude', title: 'Conversations outside Happier', sub: 'Claude Code, Codex · last 90 days', chev: true }),
    ],
  })}
  <div class="aui-group"><p class="aui-group__t">Meaning-based ranking</p><p class="aui-group__d">Finds what you meant even when the words differ. Runs on this machine, nothing to install.</p>
    <div class="sr-seg"><span>Off</span><span data-on>Balanced</span><span>Long context</span><span>Quality</span><span>Custom</span></div></div>
  ${auiGroup({ rows: [auiRow({ title: 'Memory hints', sub: 'Short summaries, written read only', right: auiToggle(false) }), auiRow({ title: 'Clear index', sub: 'Asks for approval first; your settings stay', right: auiBtn('Clear', 'danger') })] })}
</div></div>`;

/* ── Living Diagram Model: Native Agent Histories & All-Machines Fan-Out (#native-history) ──────────────────────── */
const NATIVE_HISTORY_MODEL = {
  title: 'Search every machine at once',
  note: 'Four steps. Pick a step or press Play to watch a query fan out across online machines in your Home.',
  disc: '0.35,0.92,1.25',
  narrow: { w: 360, h: 470 },
  actors: {
    you: { fig: 'person:you@happier', size: 68, sizeN: 42, at: [130, 260], atN: [44, 215], label: 'Your device', sub: 'Phone or laptop' },
    mac: { fig: 'icon:machines', size: 54, sizeN: 34, at: [470, 120], atN: [180, 90], label: 'MacBook Pro', sub: 'Online · Claude · Codex', from: 1 },
    box: { fig: 'icon:server', size: 54, sizeN: 34, at: [470, 290], atN: [180, 225], label: 'Linux Dev Box', sub: 'Online · Antigravity · Cursor', from: 1 },
    studio: { fig: 'icon:machines', size: 50, sizeN: 32, at: [470, 455], atN: [180, 375], label: 'Mac Studio', sub: 'Offline', from: 1 },
    sqlite: { fig: 'icon:database', size: 46, sizeN: 30, at: [820, 120], atN: [305, 90], label: 'Local index', sub: 'Opt-in per machine', from: 2 },
    corpora: { fig: 'icon:sessions', size: 46, sizeN: 30, at: [820, 290], atN: [305, 225], label: `${NATIVE_HISTORY_AGENT_COUNT} agent histories`, sub: 'Read-only scan', from: 2 },
  },
  links: {
    lmac: { a: 'you', b: 'mac', bend: -0.08 },
    lbox: { a: 'you', b: 'box', bend: 0 },
    lstudio: { a: 'you', b: 'studio', bend: 0.08 },
    lsql: { a: 'mac', b: 'sqlite', bend: 0 },
    lcorp: { a: 'box', b: 'corpora', bend: 0 },
  },
  steps: [
    {
      id: 'query',
      label: 'Query',
      icon: 'search',
      title: 'Query from phone or laptop',
      say: 'Type a query in Universal Search or History and pick one machine or All machines in your Home.',
      focus: ['you'],
      flows: [],
      states: [{ at: 0.2, actor: 'you', set: { chip: 'All machines' } }],
      shot: { r11: 'search/history-local', size: [2880, 1880], crop: [441, 200, 1000, 530], mcrop: [441, 200, 1000, 530], alt: 'A search for “flaky e2e” with a session and a message.' },
      cap: 'Type a query in Universal Search or History for one machine or All machines.',
    },
    {
      id: 'fanout',
      label: 'Fan-out',
      icon: 'machines',
      title: 'Client-side fan-out to online machines',
      say: 'Happier fans your query out in parallel to every online machine in the selected Home, never copying encrypted sessions to a central server index.',
      focus: ['you', 'mac', 'box', 'studio'],
      flows: [
        { link: 'lmac', dir: 1, kind: 'probe', at: 0.2, dur: 1.1, label: 'Encrypted' },
        { link: 'lbox', dir: 1, kind: 'probe', at: 0.35, dur: 1.1, label: 'Encrypted' },
      ],
      states: [
        { at: 0.2, actor: 'mac', set: { chip: 'Online' } },
        { at: 0.2, actor: 'box', set: { chip: 'Online' } },
        { at: 0.5, actor: 'studio', set: { chip: 'Offline', tone: 'need' } },
      ],
      shot: { r11: 'search/history-local', size: [2880, 1880], crop: [441, 680, 1230, 565], mcrop: [441, 680, 1230, 565], alt: 'Conversations found on MacBook Pro, two of them held outside Happier.' },
      cap: 'Each online machine searches its own history in parallel, so no server keeps an index.',
    },
    {
      id: 'local',
      label: 'Local scan',
      icon: 'database',
      title: 'Local index or an on-demand read-only scan',
      say: `Each machine searches its local SQLite index (instant as you type) or scans the history of ${NATIVE_HISTORY_AGENT_COUNT} supported coding agents on demand (off by default until you opt in per machine).`,
      focus: ['mac', 'box', 'sqlite', 'corpora'],
      flows: [
        { link: 'lsql', dir: 1, kind: 'memory', at: 0.2, dur: 0.9, label: 'index' },
        { link: 'lsql', dir: -1, kind: 'ok', at: 1.2, dur: 0.8 },
        { link: 'lcorp', dir: 1, kind: 'job', at: 0.3, dur: 1.0, label: 'read-only' },
        { link: 'lcorp', dir: -1, kind: 'ok', at: 1.4, dur: 0.8 },
      ],
      states: [
        { at: 1.2, actor: 'sqlite', set: { chip: 'Best matches' } },
        { at: 1.4, actor: 'corpora', set: { chip: `${NATIVE_HISTORY_AGENT_COUNT} readers` } },
      ],
      shot: { r11: 'search/history-local', size: [2880, 1880], crop: [1692, 300, 752, 500], mcrop: [1692, 300, 752, 500], alt: 'A Claude Code conversation from outside Happier, read on the machine it lives on.' },
      cap: `A local index or a read-only scan across the history of ${NATIVE_HISTORY_AGENT_COUNT} supported coding agents.`,
    },
    {
      id: 'merged',
      label: 'Merged',
      icon: 'review',
      title: 'Newest first, and honest about who answered',
      say: 'Results merge newest-first while clearly surfacing Offline, Needs an update, or Partial results for any unreachable machine.',
      focus: ['you', 'mac', 'box', 'studio'],
      flows: [
        { link: 'lmac', dir: -1, kind: 'ok', at: 0.2, dur: 1.0, label: 'hits' },
        { link: 'lbox', dir: -1, kind: 'ok', at: 0.4, dur: 1.0, label: 'hits' },
      ],
      states: [
        { at: 1.3, actor: 'you', set: { chip: 'Merged · 1 offline' } },
        { at: 0.2, actor: 'studio', set: { chip: 'Offline', tone: 'need' } },
      ],
      shot: { r11: 'search/diff-find-ok', size: [2880, 1880], mcrop: [1590, 340, 900, 720], alt: 'In-Surface Diff Find after opening a result.' },
      cap: 'Merged newest-first with explicit Offline, Needs an update, and Partial results notes.',
    },
  ],
};

/* ── Ledger Code Panels ─────────────────────────────────────────────────────────────────────────────────────────────── */
const SHORTCUTS_CODE = {
  title: 'Search shortcuts',
  html: `<span class="c-dim"># Search & Open</span>
<span class="c-sun">⌘K / Alt+K</span>         Universal Search (instant recents)
<span class="c-sun">⌘P</span>                 Quick Open (Recent + Changed + path:line)
<span class="c-sun">⌘⇧O</span>                Symbols (project symbols + file outline)

<span class="c-dim"># Code & Replace</span>
<span class="c-sun">⌘⇧F</span>                Text in files via ripgrep
<span class="c-sun">⌘⇧H / Alt+Shift+H</span>  Replace in files (single-line, conflict-checked)

<span class="c-dim"># Find, Prompts & Next</span>
<span class="c-sun">⌘F / ⌘G</span>            In-Surface Find & step matches
<span class="c-sun">⌘⇧J / ⌥⇧J</span>          Next waiting agent (creation-time order)
<span class="c-sun">⌃R</span>                 Prompt Picker & Sent before
<span class="c-sun">F12 / Shift+F12</span>    Go to definition / References`,
};

const ACTIONS_COPY = `happier ui find --query "session_handoff" --json
happier memory read --query "auth refresh" --json
happier memory list --json`;

const ACTIONS_CODE = {
  title: 'Search from the command line',
  copy: ACTIONS_COPY,
  html: `<span class="c-dim"># Find on screen from the CLI or Voice</span>
<span class="c-sun">$</span> happier ui find --query "auth refresh" --json

<span class="c-dim"># Machine-local Memory Search</span>
<span class="c-sun">$</span> happier memory read --query "auth refresh" --json
<span class="c-sun">$</span> happier memory list --json

<span class="c-dim"># File search, replace previews, and Next waiting</span>
<span class="c-dim"># run through the same approval-checked Actions</span>`,
};

export default {
  docs: 'https://docs.happier.dev/organize/search',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'You remember half of it.<br>Happier finds the rest.',
    lede: `One search box (⌘K) for every conversation, file, decision and setting, across all your computers and ${NATIVE_HISTORY_AGENT_COUNT} coding agents.`,
    scene: pig.html,
    mount: pig.mount,
  },

  sections: [
    /* Ecosystem Wall */
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'ecosystem',
      label: 'Search across your coding agents, repositories, trackers, and machines',
      items: [
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'antigravity', label: 'Antigravity' },
        { mark: 'opencode', label: 'OpenCode' },
        { mark: 'cursor', label: 'Cursor' },
        { mark: 'copilot', label: 'Copilot' },
        { mark: 'devin', label: 'Devin' },
        { mark: 'droid', label: 'Droid' },
        { mark: 'github', label: 'GitHub' },
        { mark: 'gitlab', label: 'GitLab' },
        { mark: 'linear', label: 'Linear' },
        { mark: 'jira', label: 'Jira' },
        { mark: 'sentry', label: 'Sentry' },
        { mark: 'posthog', label: 'PostHog' },
      ],
    },

    {
      type: 'custom',
      id: 'memory',
      title: 'Describe it badly.<br>It still finds it.',
      lede: 'You don’t need the right word. Ask what you decided weeks ago the way you would ask a teammate, and Search looks for what you meant.',
      ...scene(lost, [
        ['By meaning, if you like', 'Turn on meaning-based ranking and a search for “retry cap” also finds “five attempts with backoff”. The model runs on your own machine.'],
        ['By words, always', 'It keeps names like <code>session_handoff</code> whole, matches the start of a word and mends a typo.'],
        ['Everything your agents said', 'Every session on every machine you choose, the memory your agents keep, and conversations you had outside Happier.'],
        ['It opens at the spot', 'A result takes you to the exact message, not to the top of a long chat.'],
      ]),
    },
    {
      type: 'spotlights',
      id: 'ask-it',
      label: 'A question in Search',
      items: [
        {
          id: 'memory-ask',
          title: 'One question, every machine.',
          text: 'Type it the way you would say it. What your agents wrote down as a decision comes first, then the messages, with the machine each one lives on.',
          points: [
            '<b>Finds what you meant.</b> The words can differ; the result shows you why it matched.',
            '<b>Your agents use it too.</b> Agents recall past decisions with the same memory search instead of guessing.',
            '<b>Honest coverage.</b> An offline machine is named, never counted as “no results”.',
          ],
          pic: { html: MEMORY_PALETTE, ar: 1.12, w: 560, alt: 'Search answering “where did we decide the retry cap for deploys?” across all machines: a Memory decision, three matching messages including one from outside Happier, two machines answered and one offline.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'travelling-query',
      title: 'Land on the line,<br>not near it.',
      lede: 'Type your query once. Press Enter and you stand on the exact line or message, with Find already open on the same words.',
      ...scene(jump, [
        ['Your words travel with you', 'Search hands them to Find, so nothing has to be typed twice. They stay in memory and never end up in a link.'],
        ['It remembers where', 'A result knows its Home, machine, session and folder, and opens exactly that one.'],
        ['Gone or offline?', 'Then Search says so, instead of opening something that looks similar.'],
      ]),
    },
    {
      type: 'walk',
      id: 'one-search',
      title: 'One search, start to finish.',
      lede: 'From the first keystroke to the next agent that is waiting for you.',
      beats: [
        { station: 'Open', icon: 'search', title: 'Press ⌘K to open Search', text: 'It opens instantly on what you used recently, before you type a letter.', pic: pic('quick-open', [445, 182, 1120, 686], 'Search open on recent and changed files.') },
        { station: 'Type once', icon: 'keyboard', title: 'Type once, search everywhere', text: 'Sessions and files filter instantly, while messages, text in files, commits, pull requests and issues stream in as they are found.', pic: pic('search-inline-ok', [806, 198, 1268, 892], 'Universal Search with a message, a file and text in files for “routeKey”.') },
        { station: 'Text in files', icon: 'file', title: 'Narrow to text in files', text: 'Matches grouped by file, with the lines around each one, and switches for case and patterns.', pic: pic('search-textfiles', [466, 190, 1214, 850], 'Text in files: 11 matches in 4 files, grouped by file.') },
        { station: 'Land', icon: 'target', title: 'Press Enter and land on the line', text: 'The file opens at the exact line with Find already holding your search, so the next match is one key away.', pic: pic('search-landed-ok', [1582, 80, 1200, 1160], 'SettingsModal.tsx open at line 23 with Find on “routeKey”, 3 of 3.') },
        { station: 'Step on', icon: 'bell', title: 'Step through matches, then jump to what is waiting', text: 'Press ⌘G for each match, then ⌘⇧J to go straight to the next session waiting on you.', pic: pic('next-landed-ok', [1060, 196, 1330, 560], 'Next opens Review #2481 with its question and the focus on Allow.') },
      ],
    },

    /* The calm part between the scenes: one search, four steps, every machine. */
    {
      type: 'diagram',
      id: 'native-history',
      title: 'Even what you never did<br>in Happier.',
      lede: 'Search your agents’ past conversations on every machine: months of Claude Code, Codex, Antigravity, Cursor or OpenCode sessions from the terminal, without vendor exports.',
      model: NATIVE_HISTORY_MODEL,
    },

    {
      type: 'custom',
      id: 'keep-history',
      title: 'Gone after 30 days?<br>Not if you want it.',
      lede: 'Claude Code quietly deletes its old conversations after a month. You decide how long they stay, and which ones are kept for&nbsp;longer.',
      ...scene(tide, [
        ['Asked before it goes', 'Keep a conversation for another round. Before that one ends you are asked again: keep it, or let it go.'],
        ['Shorter only with your yes', 'If you choose a shorter time, you first see how many conversations would go.'],
        ['The old ones of all your agents', 'See what lies on a computer, agent by agent: how many conversations, how old they are and how much space they take.'],
        ['One place to choose', 'It holds for the claude you start in a terminal, too, not only for the sessions in Happier.'],
      ]),
    },

    {
      type: 'custom',
      id: 'in-surface-find',
      title: 'It looks under<br>the cushions, too.',
      lede: 'Press ⌘F in a chat, a review, a PDF or a terminal. Find opens what is folded away to show you the match.',
      ...scene(sofa, [
        ['Chats stay on your device', 'Find decrypts and matches strictly there. Loaded turns come first, then older ones on demand, with Stop and Retry.'],
        ['Reviews fold up again', 'Search a whole change across many files. It opens the folded context, and Fold again closes it when you’re done.'],
        ['Editor and terminal', 'The desktop editor uses its own Find widget, filled in by Search. Terminal Find works in the web terminal and the fallback mobile view, not in native Ghostty or Termux.'],
        ['One bar, on phones too', 'Never two overlapping bars. On a phone, Find swaps places with the terminal’s row of keys.'],
      ], 'surface-find'),
    },

    {
      type: 'spotlights',
      id: 'code-search',
      label: 'Quick Open',
      items: [
        {
          id: 'quick-open',
          wide: true,
          title: 'Half a file name is plenty.',
          text: 'Press ⌘P for the files of your workspace. Before you type, you see what you opened and changed last, with its + and − lines. Type a name, a folder or a pasted <code>path:line:col</code>, and read the code beside it before you open it.',
          points: [
            '<b>Only this workspace and Home.</b> Recent files never mix projects.',
            '<b>Paste a stack trace, on Windows too.</b> A compiler path takes you to the exact line and column.',
            '<b>The same Search.</b> Quick Open is one lens on ⌘K, so there is no second palette to learn.',
          ],
          pic: pic('quick-open', [445, 182, 1990, 1180], 'Quick Open with recent and changed files, their + and − lines, and a preview of the selected file.', [445, 182, 1120, 686]),
        },
      ],
    },
    {
      type: 'custom',
      id: 'symbols',
      label: 'Symbols, definitions and callers',
      html: `<article class="se-sym" id="symbols-lsp"><h3>Or go by the name of the function.</h3><p>Press ⌘⇧O to jump to any symbol, definition or caller in the project, through your machine’s own language server.</p>${facts([
        ['Definition and references', 'F12 goes to the definition, Shift+F12 lists who uses it. Without a language server you get plain text matches.'],
        ['Who calls whom', 'Call Hierarchy follows calls in and out, from the code intelligence menu.'],
        ['Always says what it covers', 'Without a project index it shows the outline and Markdown headings of the open file, with its name on it.'],
        ['Nothing runs idle', 'Language servers start when you first need one and stop when you close the documents.'],
      ])}</article>`,
    },

    {
      type: 'custom',
      id: 'replace',
      title: 'Change it everywhere.<br>Take it back in one go.',
      lede: 'Search every file (⌘⇧F), replace across them (⌘⇧H), and look at each change before it happens.',
      ...scene(snow, [
        ['Never over an agent’s work', 'Every file is checked right before writing. Changed since you searched, unsaved or binary: it’s skipped.'],
        ['Pick what changes', 'Take single files or single matches, and read the whole diff first. A replacement stays within one line.'],
        ['One Undo for all of it', 'Roll back a replacement across many files in one step.'],
        ['Search your way', 'Exact words, upper and lower case or a regular expression. Cancel a long search or replacement whenever you like. In a browser, Replace is Alt+Shift+H.'],
      ], 'replace-files'),
    },

    {
      type: 'spotlights',
      id: 'whats-next',
      label: 'Next: the agent waiting for you',
      items: [
        {
          id: 'next-pending',
          flip: true,
          title: 'And who is waiting for me?',
          text: 'Running ten agents at once? Press ⌘⇧J (⌥⇧J in a browser), or the N need you pill, and go from one open question, permission or approval to the next, with the focus already on its button.',
          points: [
            '<b>Approve, answer, Next.</b> After each answer a Next pill waits above the composer. No hunting through the sidebar.',
            '<b>One thumb on a phone.</b> An amber capsule takes you through everything that waits.',
            '<b>Shared sessions count too.</b> Approvals in sessions you haven’t opened show up as well, so teammates aren’t left hanging.',
          ],
          pic: pic('next-pill-ok', [1030, 1400, 1400, 440], 'The Next pill above the composer: Craft pass lab asks which empty-state copy to keep, with Go.'),
        },
      ],
    },

    {
      type: 'custom',
      id: 'agents-remember',
      title: 'Your agents remember, too.',
      lede: 'Without a memory, every session starts from zero. With Memory search, an agent looks up what you decided instead of guessing.',
      ...scene(fish, [
        ['Any agent, any session', 'Claude can look up what you settled with Codex last month. Voice uses the same memory.'],
        ['It reads around the match', 'An agent opens the part of the conversation around a hit before it answers.'],
        ['Nothing found? It says so', 'It tells you, rather than inventing something.'],
      ]),
    },
    {
      type: 'spotlights',
      id: 'depth',
      label: 'What each machine remembers',
      items: [
        {
          id: 'memory-settings',
          title: 'You choose how much each machine remembers.',
          text: 'Every machine keeps its own index, built from the sessions it ran and, if you want, the conversations your agents had outside Happier. Nothing is copied to a shared server. Pick keyword search, deep search, or add meaning-based ranking with a model that runs right on the machine.',
          points: [
            '<b>No setup.</b> The ranking model downloads on first use; no Python or separate service to run.',
            '<b>Or bring your own.</b> Point it at your own model or an OpenAI-compatible endpoint.',
            '<b>Yours to clear.</b> Clear the index any time; it asks first and keeps your settings.',
          ],
          pic: { html: MEMORY_SETTINGS, ar: 0.86, w: 470, alt: 'Local memory search settings on build-box: memory search on, deep indexing, Claude Code and Codex conversations from the last 90 days, meaning-based ranking set to Balanced, memory hints off, and Clear index.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'privacy-sim',
      title: 'The question travels.<br>Your words stay home.',
      lede: 'Every computer looks through its own attic. Only what it found comes back to you, sealed.',
      html: `${attics.html}${waysHTML}`,
      mount: attics.mount,
      bleed: true,
    },
    /* Empty-Seat Encryption Band */
    {
      type: 'seat',
      id: 'e2ee',
      title: 'Search runs where your keys live.',
      lede: 'Your transcripts stay encrypted. Happier never builds a central cloud search index over your end-to-end encrypted sessions.',
      people: [
        { kind: 'person', id: 'you@happier', label: 'Your device', sub: 'Decrypts Chat Find' },
        { kind: 'bot', id: 'scout', label: 'Your Machines', sub: 'Local index & ripgrep' },
        { kind: 'empty', id: 'happier', label: 'Happier Cloud', sub: 'Zero cloud index' },
      ],
      vows: [
        { title: 'On-device Chat Find', text: '⌘F decrypts and searches session transcripts strictly inside your device’s memory.' },
        { title: 'Per-machine local fan-out', text: 'All-machines conversation search queries each online machine directly over an end-to-end encrypted connection, zero central server aggregation.' },
        { title: 'Clear local-index disclosure', text: 'Opt-in daemon Memory Search keeps an unencrypted search index strictly on the machine you enable it on, never on Happier Cloud.' },
      ],
    },

    /* Tabbed Feature Showcase */
    {
      type: 'tabs',
      id: 'more-tabs',
      title: 'It searches the rest, too.',
      lede: 'Memory pages, saved prompts, issues and pull requests, on your computer and on your phone. Search reaches everything you keep in Happier, with the same ranking and the same clear scope everywhere.',
      railLabel: 'Search & Find surfaces',
      items: [
        {
          id: 'memory',
          icon: 'database',
          label: 'Memory pages',
          title: 'Search the memory your agents keep',
          text: 'Memory pages hold the decisions and notes your agents follow. Search covers all of it, including archived and expired facts, and understands code names, fixes typos, handles Chinese, Japanese and Korean, and filters by date.',
          pic: { r11: 'bots/memory-K2', size: [2880, 1880], crop: [1560, 300, 1290, 656], alt: 'A Memory page for payments: decisions and notes, with the retry cap decision open showing its reason, who approved it and its history.' },
        },
        {
          id: 'prompts',
          icon: 'bookmark',
          label: 'Saved prompts',
          title: 'Find a prompt you wrote before with ⌃R',
          text: 'Press ⌃R in any composer for your favourites, your prompt library and everything you sent before across sessions, decrypted on your device. Save a message as a prompt in two seconds.',
          pic: { real: 'prompt-library-picker', crop: [546, 640, 1788, 1108], alt: 'The prompt picker above the composer, searching “test”: a favourite e2e prompt, two Library prompts and messages sent before in other sessions, with a preview of the selected prompt and Insert, Send now and Favourite shortcuts.' },
        },
        {
          id: 'triage',
          icon: 'issue',
          label: 'Issues and pull requests',
          title: 'Search issues and pull requests from ⌘K',
          text: 'Find issues and pull requests from GitHub, GitLab, Linear, Jira, Sentry, PostHog and Happier Tasks right in Search, and add any other source with a plugin.',
          pic: { r11: 'search/triage-search', size: [2880, 1800], crop: [510, 618, 1602, 888], alt: 'Pull requests and issues from GitHub, GitLab and Sentry in one list, each with why it is there.' },
        },
        {
          id: 'phone',
          icon: 'phone',
          label: 'On your phone',
          title: 'Search with one thumb on your phone',
          text: 'The search field sits right above the keyboard, Find takes the place of the terminal key row when you need it, and one tap switches between session titles and conversations.',
          pic: { r11: 'search/phone-find', size: [780, 1688], alt: 'Phone-native Chat Find bar positioned above the mobile keyboard.' },
        },
        {
          id: 'settings',
          icon: 'machines',
          label: 'Settings',
          title: 'Find any setting, search settings included',
          text: 'Type “density” and you land on the row, with a ring round it. For Search itself you decide per machine: search on demand, which outside conversations to index (pick the agents, the last 30 days, 90 days, a year or everything, with or without tool output), live status for each source, and Clear index with approval.',
          pic: { r11: 'search/search-settings', size: [2880, 1880], crop: [926, 136, 1476, 996], alt: 'Appearance settings opened from a search for “density”, with the Density row ringed.' },
        },
      ],
    },

    /* Full Feature Index */
    {
      type: 'gets',
      id: 'capabilities',
      title: 'Three keys:<br>Search, Find and Next.',
      lede: 'Everything they do. Pick one to jump to it.',
      items: [
        { icon: 'search', title: 'One search for everything (⌘K)', text: 'Sessions, messages, projects, files, text in files, commits, settings, commands and plugin results from one box, with recent items before you type.', href: '#travelling-query' },
        { icon: 'target', title: 'Your query travels with you', text: 'Opening any Search hit lands on the exact line or message with Find already pre-filled.', href: '#travelling-query' },
        { icon: 'phone', title: 'Built for one-thumb search on phones', text: 'Bottom-anchored search input on iOS and Android right above your keyboard.', href: '#more-tabs' },
        { icon: 'file', title: 'Quick Open (⌘P) with live preview', text: 'Recent and Changed (+/-) files on open, fuzzy ranking, side preview column, and path:line jumps.', href: '#quick-open' },
        { icon: 'search', title: 'Text in files (⌘⇧F)', text: 'Fast text search across the project on your machine, with case, regex and two lines of context.', href: '#replace-files' },
        { icon: 'review', title: 'Replace in files (⌘⇧H)', text: 'Tick the matches to change, preview the diff, and undo in one step; nothing overwrites a newer edit.', href: '#replace-files' },
        { icon: 'cube', title: 'Jump to a symbol (⌘⇧O)', text: 'Functions, classes and headings across the project, read by code intelligence on your machine.', href: '#symbols-lsp' },
        { icon: 'chat', title: 'Find in a chat (⌘F)', text: 'Searches the whole conversation on your device, older messages included, and opens folded tool output to show the match.', href: '#surface-find' },
        { icon: 'terminal', title: 'Review, Diff, PDF & Terminal Find', text: 'Search across folded review diffs (with Fold again), PDFs, the editor, and terminals.', href: '#surface-find' },
        { icon: 'bell', title: 'Next thing waiting on you (⌘⇧J)', text: 'Jump to the oldest question, permission or approval waiting for you, then the next.', href: '#next-pending' },
        { icon: 'machines', title: 'Conversations outside Happier', text: 'Search past Claude Code, Codex, Antigravity, Cursor and other agent sessions on every online machine.', href: '#native-history' },
        { icon: 'database', title: 'Memory search in your own words', text: 'Ask what you decided weeks ago; meaning-based ranking runs on your machine with nothing to install.', href: '#memory' },
        { icon: 'bookmark', title: 'Saved prompts (⌃R)', text: 'Favourites, your prompt library and everything you sent before, decrypted on your device.', href: '#more-tabs' },
        { icon: 'workflow', title: 'Agents can search too', text: 'Agents, voice, the command line and plugins use the same search, memory, Find and Next.', href: '#under-the-hood' },
      ],
    },

    /* Everything Else */
    {
      type: 'extras',
      id: 'everything-else',
      title: 'Quick ways around Happier.',
      items: [
        { icon: 'search', title: 'Session-list search escalation', text: 'Filter your session list and press one button to Search everything for that query.' },
        { icon: 'apps', title: 'Saved Spaces & list filters', text: 'Jump between Spaces with Ctrl/Alt+1..9 and toggle filters with Alt+F.' },
        { icon: 'bookmark', title: 'Transcript Navigate & Pins', text: 'Jump across All turns or Pinned messages with device-local pins.' },
        { icon: 'review', title: 'Quote & Annotate → Go to source', text: 'Jump straight back to the exact turn from any quoted passage.' },
        { icon: 'chat', title: 'Discussions list search', text: 'Search Discussions by title, task, doc, or participant name.', href: '/features/discussions' },
        { icon: 'clock', title: 'Archived & backfill controls', text: 'Toggle archived sessions and pick 30d, 90d, 1y, or All history windows.' },
        { icon: 'folder', title: 'Breadth-first folder & Changed filter', text: 'Filter large file trees by filename or modified-only files.', href: '/features/files' },
        { icon: 'terminal', title: 'Terminal Jump inside ⌘K', text: 'Jump to any running terminal tab across your machine from Universal Search.', href: '/features/terminal' },
        { icon: 'homes', title: 'Personal Home plaintext search', text: 'Self-hosted plaintext Homes support server-side search even while laptops sleep.', href: '/features/servers' },
        { icon: 'cube', title: 'Plugin search providers', text: 'Plugins can add their own search scopes directly to ⌘K.', href: '/features/agents' },
        { icon: 'cube', href: '/features/plugins#code-mode', title: 'Code Mode', text: 'Your agent writes one short script across your tools instead of many round trips.' },
        { icon: 'keyboard', href: '/features/actions#shortcuts', title: 'Shortcuts and approval profiles', text: 'Give any Action its own key, and set approval profiles for what runs without asking.' },
      ],
    },

    /* Under the Hood */
    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'How search finds things.',
      rows: [
        {
          title: 'One search box for everything',
          claim: 'Local results first, the rest as they arrive',
          body: 'Results from this device show instantly; results from your other machines stream in as they arrive. Each source is ranked on its own terms instead of being forced onto one score.',
          specs: [
            ['No mix-ups', 'Two things with the same name from different places stay separate'],
            ['Fast', 'Local results instantly; a new keystroke cancels stale searches'],
            ['Memory', 'The same memory search for you, your agents and voice'],
            ['Clarity', 'Offline, Needs an update, and Partial results surfaced explicitly'],
          ],
          pic: { r11: 'search/search-inline-ok', size: [2880, 1880], crop: [806, 198, 1268, 892], alt: 'Universal Search streaming local and remote domains independently.' },
          cap: 'Results stream in from every source, local first.',
        },
        {
          title: `History from ${NATIVE_HISTORY_AGENT_COUNT} coding agents`,
          claim: 'Read only, and off until you choose agents',
          body: 'Happier reads the conversation history your other coding tools keep on your machines. It never changes those files, and nothing is read until you pick which agents to include on each machine.',
          specs: [
            ['Major CLIs', 'Claude Code, Codex, Antigravity, OpenCode, Cursor CLI, Copilot, Devin, Pi, OhMyPi'],
            ['More CLIs', 'Kiro, Qwen Code, Droid, CodeBuddy, Kimi Code, Kilo, Grok, FX, Auggie'],
            ['Not included', 'Custom external agents; CodeRabbit and DeepSec are searched through their Happier sessions'],
            ['Default', 'Off, with no agents selected, until you turn it on per machine'],
          ],
          pic: { r11: 'search/history-local', size: [2880, 1880], crop: [441, 200, 2000, 1200], mcrop: [441, 680, 1230, 565], alt: 'Conversations from Claude Code and Codex found on MacBook Pro.' },
          cap: `History from ${NATIVE_HISTORY_AGENT_COUNT} supported coding agents, off by default until opted in per machine.`,
        },
        {
          title: 'Rebindable keyboard & shortcut map',
          claim: `${KEYBOARD.total.toLocaleString('en-US')} commands, all rebindable`,
          body: 'Every command can have its own shortcut. In the browser, shortcuts use keys the browser does not already take.',
          specs: [
            ['Search & Open', '⌘K / Alt+K (Search) · ⌘P (Quick Open) · ⌘⇧O (Symbols)'],
            ['Code & Replace', '⌘⇧F (Text in files) · ⌘⇧H / Alt+Shift+H (Single-line Replace)'],
            ['Find & Next', '⌘F / ⌘G (Find) · ⌘⇧J / ⌥⇧J (Next waiting) · ⌃R (Prompt Picker)'],
            ['Navigation', 'F12 (Definition) · Shift+F12 (References)'],
          ],
          code: SHORTCUTS_CODE,
          cap: 'The shortcuts for search, find and next.',
        },
        {
          title: 'Your agents can search too',
          claim: 'Same search, same approval rules',
          body: 'Coding agents and voice use the same search, memory, Find and Next actions you do, under your approval rules.',
          specs: [
            ['Files', 'Search files · preview a replace · apply a replace (always asks first)'],
            ['Memory', 'Search memory, read around a result, check status, clear the index'],
            ['In the app', 'Find on screen · jump to the next waiting agent · open Search · pick a saved prompt'],
            ['CLI', '<code>happier ui find</code> · <code>happier memory</code> · <code>happier actions invoke</code>'],
          ],
          code: ACTIONS_CODE,
          cap: 'The same actions for you, your agents, voice and the command line.',
        },
      ],
    },

    /* FAQ */
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Search',
      items: [
        [
          'Why are some of my old Claude Code conversations gone?',
          'Claude Code deletes its local conversations after 30 days unless you tell it otherwise. In Happier you can choose a longer time or Never for each computer, and keep single conversations for another round. What it has already deleted can’t be brought back.',
        ],
        [
          'Does Happier index my end-to-end encrypted sessions on a server?',
          'No. Happier has no central cloud search index over encrypted sessions. Chat Find (⌘F) runs strictly in your device\'s memory, and All-machines conversation search fans out client-side to your online machines over an end-to-end encrypted connection.',
        ],
        [
          'Is the daemon-local SQLite Memory Search index encrypted on disk?',
          'No, to be completely transparent, daemon-local Memory Search stores its search index unencrypted on the machine that builds it (never on Happier\'s servers). Native Agent indexing is off by default until you opt in per machine.',
        ],
        [
          'Can I search Claude Code, Codex, or Antigravity chats I ran outside Happier?',
          `Yes. Happier can read the history of ${NATIVE_HISTORY_AGENT_COUNT} coding agents (including Claude Code, Codex, Antigravity, OpenCode, Cursor CLI, Copilot, and Devin) that you can search on demand or opt in to index per machine.`,
        ],
        [
          'What happens when one of my machines is offline during All-machines search?',
          'Offline machines cannot answer client-side fan-out queries; Happier shows online results newest-first and displays an explicit Offline, Needs an update, or Partial results coverage note for unreachable machines.',
        ],
        [
          'Do I need Python or Ollama installed for semantic embeddings?',
          'No. Local Memory Search supports zero-dependency built-in local embedding models (with several sizes to choose from), as well as optional OpenAI-compatible remote embedding endpoints.',
        ],
        [
          'How does Replace in files protect against concurrent agent edits?',
          'Replace in files (⌘⇧H) checks every file for changes before writing, skips binary and unsaved dirty drafts, shows a unified diff preview with per-match checkboxes, and provides a safe Undo. Replacements operate within single lines.',
        ],
        [
          'Does Terminal Find work in every terminal renderer?',
          'Terminal Find (⌘F) works in the web terminal and fallback mobile terminal. Native Ghostty and Termux mobile terminal views do not support Find, and the desktop editor uses its own built-in Find widget.',
        ],
        [
          'Which Search & Find features can I use today?',
          'Session filtering, jumping between turns and pins, and Memory are in the current stable release. Universal Search (⌘K), Find (⌘F), Quick Open (⌘P), Replace (⌘⇧H), Symbols (⌘⇧O), coding agent history search, Prompt Picker (⌃R), and Next (⌘⇧J) are in the 0.3 Alpha.',
        ],
      ],
    },
  ],

  close: {
    title: 'It’s in there somewhere.<br>Go and find it.',
    text: `Join the 0.3 Alpha for Universal Search, Find and the history of ${NATIVE_HISTORY_AGENT_COUNT} coding agents, and say hello in #0-3-alpha on Discord.`,
    gaTitle: 'One keystroke from any line, chat, or waiting agent',
    gaText: `Install Happier for Universal Search, ${NATIVE_HISTORY_AGENT_COUNT} native Agent histories, and In-Surface Find.`,
  },
};
