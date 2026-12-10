import { NATIVE_HISTORY_AGENT_COUNT } from '../generated/bundled-plugins';
import { KEYBOARD } from '../generated/actions-catalog.js';
// Round 11 · Search & Find v1. Copy: locked Neon Copy Sheet r11/copy/search.md, applied verbatim.
// Accuracy: r11/briefs/search-complete-inventory.md. Composition: centred hero (desktop + mobile) →
// 14-mark 48px dotted ecosystem wall → 14-row feature index (#capabilities) → 5-step Travelling Query walkthrough
// (#travelling-query) → Spotlights 1: Quick Open, Guarded Replace, Symbols & LSP (#code-search) →
// Spotlights 2: One Find & Next pending (#in-surface-find) → 4-step living diagram for native Agent histories
// & All-machines fan-out (#native-history) → interactive 3-mode privacy architecture breakdown (#privacy-sim) →
// 5-tab showcase (#more-tabs) → Empty-Seat E2EE band (#e2ee) → 10 Everything Else tiles (#everything-else) →
// 4-row Under the Hood ledger (#under-the-hood) → 8 FAQs (#faq) → 0.3 Alpha close.
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme } from '../engines/runtime.ts';
import { row as auiRow, group as auiGroup, toggle as auiToggle, btn as auiBtn, icon as auiIcon } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotIcon = (name, size) => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintIcons = (root) => root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
  const size = +c.dataset.size;
  paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: size < 32 ? 1.6 : 2.0, depth: 0.9, accent: 0.5 });
});

/* ── Bespoke Interactive Block: Where Does My Query Run? (#privacy-sim) ─────────────────────────────────────────────── */
const PRIVACY_MODES = [
  {
    id: 'ram',
    icon: 'lock',
    label: 'Search on demand',
    badge: 'Nothing saved to disk',
    tone: 'ok',
    flow: [
      { icon: 'phone', k: 'Your device', title: 'Decrypted in memory', sub: 'Find in a chat (⌘F) matches on your device', hot: true },
      { icon: 'lock', k: 'In transit', title: 'Encrypted data only', sub: 'The server never sees what you searched', hot: false },
      { icon: 'machines', k: 'Your machines', title: 'Read-only scan', sub: 'Online machines answer when you ask', hot: false },
    ],
    rows: [
      ['Where text lives', 'In memory on your device and machines'],
      ['Saved index', 'None'],
      ['What travels', 'Encrypted data only; the server never sees your search'],
      ['Offline machines', 'Shown as offline, cannot answer'],
    ],
  },
  {
    id: 'sqlite',
    icon: 'database',
    label: 'Memory search on your machine',
    badge: 'Index stays on the machine',
    tone: 'warn',
    flow: [
      { icon: 'phone', k: 'Your device', title: 'Sends an encrypted request', sub: 'Asks the online machines in your Home', hot: false },
      { icon: 'lock', k: 'In transit', title: 'Encrypted requests only', sub: 'Never copied to Happier’s server', hot: false },
      { icon: 'database', k: 'Your machine', title: 'A search index on the machine', sub: 'Unencrypted, never leaves that machine', hot: true },
    ],
    rows: [
      ['Where text lives', 'An unencrypted index on the machine that built it (never on Happier’s server)'],
      ['Saved index', 'On that machine; Clear index deletes it and it rebuilds if indexing stays on'],
      ['What travels', 'Encrypted requests to your machine'],
      ['Outside Happier', 'Conversations from other agent apps are indexed only for the agents you pick'],
    ],
  },
  {
    id: 'home',
    icon: 'homes',
    label: 'Your own server, without end-to-end encryption',
    badge: 'Self-hosted plain Homes only',
    tone: 'ok',
    flow: [
      { icon: 'phone', k: 'Your device', title: 'Signed-in search', sub: 'A search request to your server', hot: false },
      { icon: 'server', k: 'Your server', title: 'Optional search index', sub: 'Only on a Home that stores plain text', hot: true },
      { icon: 'machines', k: 'Coverage', title: 'Always available', sub: 'Finds Home sessions while laptops sleep', hot: false },
    ],
    rows: [
      ['Where text lives', 'Your own server, when you run a Home without end-to-end encryption'],
      ['Saved index', 'On your server, if its operator turns search on'],
      ['What travels', 'A signed-in search request to your server'],
      ['Coverage', 'Home sessions, even while your laptops sleep'],
    ],
  },
];

/** The card for one storage model; the server HTML draws the first, so the plate has its height before the script runs. */
const psimCardHTML = (m) => `
      <div class="psim__head">
        <div class="psim__title">${dotIcon(m.icon, 28)}<h3>${esc(m.label)}</h3></div>
        <span class="psim__badge" data-tone="${m.tone}"><i></i>${esc(m.badge)}</span>
      </div>
      <div class="psim__flow">
        ${m.flow.map((n) => `<div class="psim__node"${n.hot ? ' data-hot' : ''}><span class="psim__node-top">${dotIcon(n.icon, 16)}<span>${esc(n.k)}</span></span><b>${esc(n.title)}</b><small>${esc(n.sub)}</small></div>`).join('')}
      </div>
      <dl class="psim__grid">
        ${m.rows.map(([k, v]) => `<div class="psim__row"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}
      </dl>`;

const privacySimHTML = () => `<div class="psim" data-psim>
  <div class="psim__rail" role="radiogroup" aria-label="Search storage models">
    ${PRIVACY_MODES.map((m, i) => `<button type="button" class="psim__btn" role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-pm="${m.id}">${dotIcon(m.icon, 18)}<span>${esc(m.label)}</span></button>`).join('')}
  </div>
  <div class="ed-plate psim__plate" data-palette="glacier" data-disc="0.5,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="psim__card" data-psim-card aria-live="polite">${psimCardHTML(PRIVACY_MODES[0])}</div>
  </div>
</div>`;

function mountPrivacySim(sec) {
  const root = sec.querySelector('[data-psim]');
  const btns = [...root.querySelectorAll('[data-pm]')];
  const card = root.querySelector('[data-psim-card]');

  const render = (id) => {
    const m = PRIVACY_MODES.find((x) => x.id === id) || PRIVACY_MODES[0];
    btns.forEach((b) => {
      const on = b.dataset.pm === m.id;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    card.innerHTML = psimCardHTML(m);
    paintIcons(root);
  };

  btns.forEach((b, i) => {
    b.addEventListener('click', () => render(b.dataset.pm));
    b.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      const next = btns[(i + d + btns.length) % btns.length];
      render(next.dataset.pm);
      next.focus();
    });
  });

  render(PRIVACY_MODES[0].id);
  new MutationObserver(() => paintIcons(root)).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

/* ── Semantic memory recreations (#memory): Search answering a question in plain words, and a machine's memory settings.
   Strings follow docs organize/local-memory-search + organize/search (Messages group, coverage, embeddings presets). ── */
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
      shot: { r11: 'search/history-results', size: [1440, 940], mcrop: [235, 65, 460, 368], alt: 'History search results across machines in Happier.' },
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
      shot: { r11: 'search/browse-conversations', size: [1440, 940], mcrop: [445, 25, 480, 384], alt: 'Browse Conversations across online machines in your Home.' },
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
      shot: { r11: 'search/history-local', size: [2880, 1880], mcrop: [460, 650, 840, 672], alt: 'Local index and coding agent history results.' },
      cap: `A local index or a read-only scan across the history of ${NATIVE_HISTORY_AGENT_COUNT} supported coding agents.`,
    },
    {
      id: 'merged',
      label: 'Merged',
      icon: 'review',
      title: 'Merged newest-first, with clear coverage',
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
      shot: { r11: 'search/diff-find', size: [2880, 1880], mcrop: [1590, 340, 900, 720], alt: 'In-Surface Diff Find after opening a result.' },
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
  docs: 'https://docs.happier.dev/features/search',

  hero: {
    layout: 'center',
    title: 'Find any file, line, or conversation, and land right on it',
    lede: `One Universal Search (⌘K) across commands, sessions, code, commits, PRs, memory, and ${NATIVE_HISTORY_AGENT_COUNT} native Agent histories. One In-Surface Find (⌘F) across decrypted chat, diffs, files, PDFs, and terminals. One Next (⌘⇧J) to jump straight to the oldest agent waiting on you.`,
    desk: { r11: 'search/quick-open-typed', size: [2880, 1880], alt: 'Search open in Happier with matching files on the left and a live preview of the exact line on the right.' },
    narrow: { r11: 'search/search-phone', size: [390, 844], alt: 'Phone-native keyboard-seated Search showing Text in files matches on mobile.' },
    cap: 'Type part of a name and a line number; Search previews the exact line before you open it.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    /* 1. Ecosystem Wall */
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

    /* 2. Full Feature Index */
    {
      type: 'gets',
      id: 'capabilities',
      eyebrow: 'Search, Find, Next',
      title: 'Search, Find, and Next: three keys that take you anywhere',
      lede: 'Click any capability to jump straight to how it works.',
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

    /* 3. 5-Step Walkthrough: The Travelling Query */
    {
      type: 'walk',
      id: 'travelling-query',
      eyebrow: 'Never lose your place',
      title: 'Type your query once and land on the exact line',
      lede: 'Follow one search from the first keystroke to stepping through matches and jumping to the next waiting agent.',
      beats: [
        {
          time: 'Step 1',
          station: 'Open Search',
          title: 'Press ⌘K to open Search',
          text: 'It opens instantly on what you used recently, before you type a letter.',
          pic: { r11: 'search/quick-open', size: [2880, 1880], crop: [400, 120, 2100, 1320], alt: 'Search open on recent and changed files with a preview of the selected file.' },
        },
        {
          time: 'Step 2',
          station: 'Type once',
          title: 'Type once, search everywhere',
          text: 'Sessions and files filter instantly, while messages, text in files, commits, pull requests and issues stream in as they are found.',
          pic: { r11: 'search/search-inline', size: [2880, 1880], alt: 'Universal Search streaming local and remote hits across sessions, Text in files, commits, and issues.' },
        },
        {
          time: 'Step 3',
          station: 'Text in files',
          title: 'Narrow to text in files',
          text: 'Matches grouped by file, with the lines around each one, and switches for case and patterns.',
          pic: { r11: 'search/search-textfiles', size: [2880, 1880], crop: [400, 120, 2100, 1340], alt: 'Text in files scope showing ripgrep hits grouped by file with 2-line context previews.' },
        },
        {
          time: 'Step 4',
          station: 'Land with Find',
          title: 'Press Enter and land on the line',
          text: 'The file opens at the exact line with Find already holding your search, so the next match is one key away.',
          pic: { r11: 'search/search-landed', size: [2880, 1880], alt: 'Exact file and line opened with In-Surface Find already pre-seeded in memory.' },
        },
        {
          time: 'Step 5',
          station: 'Step & Next',
          title: 'Step through matches, then jump to what is waiting',
          text: 'Press ⌘G for each match, then ⌘⇧J to go straight to the next session waiting on you.',
          pic: { r11: 'search/next-landed', size: [2880, 1880], alt: 'Next pending jump landing focused on the primary approval button of the oldest waiting agent.' },
        },
      ],
    },

    /* 4. Spotlights 1: Code Search, Guarded Replace & Symbols */
    {
      type: 'spotlights',
      id: 'code-search',
      label: 'Code search, guarded replace, and symbols',
      items: [
        {
          id: 'quick-open',
          flip: false,
          eyebrow: 'Quick Open (⌘P)',
          title: 'Jump to any file or stack-trace line with a live preview',
          text: 'Press ⌘P to open Universal Search pre-scoped to workspace files. An empty query surfaces Recent and Changed (+/- diff stats) files immediately; type a filename, directory path, or pasted path:line:col to preview syntax-highlighted code side by side before opening.',
          points: [
            '<b>Scoped to your workspace and Home.</b> Recent files stay scoped to your current workspace and Home without mixing projects.',
            '<b>Windows-safe path:line jumping.</b> Paste compiler or stack-trace paths directly into ⌘P and land on the exact line and column.',
            '<b>Same engine, zero duplicate palettes.</b> Quick Open is simply a scoped lens over Universal Search, one mental model everywhere.',
          ],
          pic: { r11: 'search/quick-open', size: [2880, 1880], crop: [400, 120, 2100, 1320], alt: 'Quick Open showing Recent and Changed files with +/- diff stats and a side preview column.' },
        },
        {
          id: 'replace-files',
          flip: true,
          eyebrow: 'Text in files (⌘⇧F) & Replace (⌘⇧H)',
          title: 'Search every file, and replace across them with one Undo',
          text: 'Run fast workspace text search with literal, case-sensitive, or regex matching on your workspace Machine. Arm Replace in files (⌘⇧H / Alt+Shift+H on web) to pick individual files or matches, inspect a unified diff preview, and apply single-line replacements safely, checking every file for changes before writing.',
          points: [
            '<b>Refuses dirty drafts &amp; concurrent edits.</b> Skips binary or unsaved dirty files and checks every file before writing so you never clobber an agent’s work.',
            '<b>One-step Undo all.</b> Roll back a multi-file replacement cleanly in one step if anything looks off.',
            '<b>Cancel anytime.</b> Stop large workspace searches or replacements mid-flight without freezing the UI.',
          ],
          pic: { r11: 'search/search-textfiles', size: [2880, 1880], crop: [400, 120, 2100, 1340], alt: 'Text in files ripgrep search grouped by file with context previews.' },
        },
        {
          id: 'symbols-lsp',
          flip: false,
          eyebrow: 'Symbols (⌘⇧O) & Code Navigation',
          title: 'Jump to any symbol, definition, or caller on demand',
          text: 'Press ⌘⇧O to search project-wide symbols through your machine\'s on-demand language server, or fall back transparently to the active file\'s outline and Markdown headings (explicitly labelled with its filename, never faking project-wide coverage).',
          points: [
            '<b>Go to definition (F12) &amp; References (Shift+F12).</b> Inspect callers and references across the repo, with a plain text-match fallback when no language server is running.',
            '<b>Call Hierarchy.</b> Trace incoming and outgoing callers directly from the code intelligence menu.',
            '<b>Zero idle RAM tax.</b> Language servers start on first explicit navigation and shut down when documents close.',
          ],
          pic: { r11: 'search/quick-open-typed', size: [2880, 1880], crop: [400, 120, 2100, 1240], alt: 'Quick Open typed query showing symbol and line jump with syntax-highlighted preview.' },
        },
      ],
    },

    /* 5. Spotlights 2: In-Surface Find & Next Pending */
    {
      type: 'spotlights',
      id: 'in-surface-find',
      label: 'In-surface Find and Next pending jump',
      items: [
        {
          id: 'surface-find',
          flip: false,
          eyebrow: 'One Find (⌘F / ⌘G)',
          title: 'Find inside chats, diffs, PDFs, and terminals',
          text: 'Press ⌘F anywhere in Happier for one consistent Find bar, never two overlapping bars. Chat Find decrypts and matches strictly on-device (loaded turns first, then on-demand older paging with Stop and Retry) and reveals collapsed tool output automatically.',
          points: [
            '<b>Review Find with Fold again.</b> Search across an entire multi-file review changeset, expand matching folded context automatically, and click Fold again when done.',
            '<b>Editor &amp; terminal behavior.</b> The desktop editor uses its native Find widget (pre-seeded by Search); Terminal Find works in the web terminal and fallback mobile view (not native Ghostty or Termux yet).',
            '<b>PDF &amp; mobile ready.</b> Search inside PDF documents, and on phones the Find bar swaps cleanly with the terminal key rail.',
          ],
          pic: { r11: 'search/chat-find', size: [2880, 1880], crop: [1000, 120, 1880, 1000], alt: 'In-Surface Chat Find searching decrypted conversation turns and revealing collapsed tool output.' },
        },
        {
          id: 'next-pending',
          flip: true,
          eyebrow: 'Next (⌘⇧J / ⌥⇧J)',
          title: 'Jump straight to the oldest agent waiting on your decision',
          text: 'Running ten parallel agents? Click the N need you header pill, tap the post-answer Next pill above the composer, or press ⌘⇧J (⌥⇧J on web) to walk across every waiting question, permission request, and shared-editor approval in creation-time order, landing focused on the primary button.',
          points: [
            '<b>Keyboard-first triage.</b> Approve, answer, press Next, repeat, zero tab-hunting across sidebars.',
            '<b>Phone amber capsule.</b> One-thumb Next capsule on mobile moves you through every waiting request while away from your desk.',
            '<b>Includes shared approvals.</b> Surfaces waiting approvals on unopened shared sessions too so teammates aren’t left hanging.',
          ],
          pic: { r11: 'search/next-pill', size: [2880, 1880], crop: [800, 1040, 1700, 800], alt: 'Post-answer Next pill above the composer ready to jump to the next waiting agent.' },
        },
      ],
    },

    /* 6. Living Diagram: Native Agent Histories & All-Machines Fan-Out */
    {
      type: 'diagram',
      id: 'native-history',
      eyebrow: 'Conversations outside Happier',
      title: 'Search your agents’ past conversations on every machine',
      lede: 'Find months of terminal-native Claude Code, Codex, Antigravity, Cursor, or OpenCode sessions without vendor exports.',
      model: NATIVE_HISTORY_MODEL,
    },

    /* Semantic memory: ask in your own words, choose how deep each machine remembers. */
    {
      type: 'spotlights',
      id: 'memory',
      label: 'Memory search across past conversations',
      items: [
        {
          id: 'memory-ask',
          eyebrow: 'Memory search',
          title: 'Ask what you decided weeks ago, in your own words',
          text: 'Type a question the way you would ask a teammate. Search looks through the conversations on every machine you choose, plus the memory your agents keep, and opens the session at the exact message.',
          points: [
            '<b>Finds what you meant.</b> Turn on meaning-based ranking and a search for “retry cap” also finds “five attempts with backoff”.',
            '<b>Your agents use it too.</b> Agents recall past decisions with the same memory search instead of guessing.',
            '<b>Honest coverage.</b> An offline machine is named, never counted as “no results”.',
          ],
          pic: { html: MEMORY_PALETTE, ar: 1.12, w: 560, alt: 'Search answering “where did we decide the retry cap for deploys?” across all machines: a Memory decision, three matching messages including one from outside Happier, two machines answered and one offline.' },
        },
        {
          id: 'memory-settings',
          flip: true,
          eyebrow: 'Each machine remembers',
          title: 'Choose how deep each machine remembers',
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

    /* 7. Bespoke Interactive Block: Where Does My Query Run? */
    {
      type: 'custom',
      id: 'privacy-sim',
      eyebrow: 'Where your data lives',
      title: 'See where your text is decrypted and what leaves your devices',
      lede: 'Search can work three ways. Pick one to see exactly what it stores, where, and what travels over the network.',
      html: privacySimHTML(),
      mount: mountPrivacySim,
    },

    /* 8. Tabbed Feature Showcase */
    {
      type: 'tabs',
      id: 'more-tabs',
      eyebrow: 'More across Search & Find',
      title: 'Memory pages, saved prompts, issues and search on your phone',
      lede: 'Search reaches everything you keep in Happier, with the same ranking and the same clear scope everywhere.',
      railLabel: 'Search & Find surfaces',
      items: [
        {
          id: 'memory',
          icon: 'database',
          label: 'Memory pages',
          title: 'Search the memory your agents keep',
          text: 'Memory pages hold the decisions and notes your agents follow. Search covers all of it, including archived and expired facts, and understands code names, fixes typos, handles Chinese, Japanese and Korean, and filters by date.',
          pic: { r11: 'bots/memory-K2', size: [2880, 1880], crop: [560, 0, 2320, 1500], alt: 'A Memory page for payments: decisions and notes, with the retry cap decision open showing its reason, who approved it and its history.' },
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
          pic: { r11: 'search/triage-search', size: [1440, 900], alt: 'PRs, Issues, and plugin search providers inside Universal Search.' },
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
          label: 'Search settings',
          title: 'Decide what each machine searches',
          text: 'Per machine: search on demand, which outside conversations to index (pick the agents, the last 30 days, 90 days, a year or everything, with or without tool output), live status for each source, and Clear index with approval.',
          pic: { r11: 'search/search-settings', size: [1440, 940], alt: 'Settings Search screen with per-machine toggles, native Agent picker, and live per-source status.' },
        },
      ],
    },

    /* 9. Empty-Seat Encryption Band */
    {
      type: 'seat',
      id: 'e2ee',
      eyebrow: 'Search comes to your machines',
      title: 'Your transcripts stay encrypted: search runs where your keys live',
      lede: 'Happier never builds a central cloud search index over your end-to-end encrypted sessions.',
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

    /* 10. Everything Else */
    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'More built into Search & Find',
      title: 'Fast navigation across every corner of Happier',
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

    /* 11. Under the Hood */
    {
      type: 'ledger',
      id: 'under-the-hood',
      eyebrow: 'Under the hood',
      title: 'How search finds results and reads your agents’ history',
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
          pic: { r11: 'search/search-inline', size: [2880, 1880], alt: 'Universal Search streaming local and remote domains independently.' },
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
          pic: { r11: 'search/history-results', size: [1440, 940], alt: 'Native Agent history search results across machines.' },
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

    /* 12. FAQ */
    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'Questions',
      title: 'Frequently asked questions',
      items: [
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
          'Terminal Find (⌘F) works in the web terminal and fallback mobile terminal. Native Ghostty and Termux mobile terminal views do not support Find yet, and the desktop editor uses its own built-in Find widget.',
        ],
        [
          'Which Search & Find features can I use today?',
          'Session filtering, jumping between turns and pins, and Memory are in the current stable release. Universal Search (⌘K), Find (⌘F), Quick Open (⌘P), Replace (⌘⇧H), Symbols (⌘⇧O), coding agent history search, Prompt Picker (⌃R), and Next (⌘⇧J) are in the preview release.',
        ],
      ],
    },
  ],

  /* 13. Close */
  close: {
    title: 'One keystroke from any line, chat, or waiting agent',
    text: `Join the 0.3 alpha for Universal Search, In-Surface Find, ${NATIVE_HISTORY_AGENT_COUNT} native Agent histories, and #0-3-alpha on Discord.`,
    gaTitle: 'One keystroke from any line, chat, or waiting agent',
    gaText: `Install Happier for Universal Search, ${NATIVE_HISTORY_AGENT_COUNT} native Agent histories, and In-Surface Find.`,
  },
};
