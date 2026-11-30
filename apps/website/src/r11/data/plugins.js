import { NAMED_AGENTS, REVIEW_ENGINES } from '../agentRoster';
import { BUNDLED_PLUGIN_COUNT, BUNDLED_VOICE_PROVIDER_COUNT } from '../generated/bundled-plugins';
import { SURFACE_COUNTS, TOTAL } from '../generated/actions-catalog.js';
// Round 11 · Plugins, MCP & Skills. Copy: the locked Neon Copy Sheet r11/copy/plugins.md, verbatim.
// Zero Gemini CLI (Antigravity everywhere), $skill for skills, /template for slash templates, trusted-code
// security model (never "sandboxed"), no Team scope / marketplace live claims, zero leeroy PII.
// Code Mode copy (#code-mode) is grounded in .project/plans/2026-11-26-code-mode, `happier tools run`
// (apps/cli/src/cli/commands/toolsRun.ts) and the Session tools bridge: claim only what those ship.
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme } from '../engines/runtime.ts';
import { head as auiHead, you as auiYou, say as auiSay, tools as auiTools, composer as auiComposer } from '../engines/aui.js';
import { PROVIDER_COUNT } from '../engines/machine-providers.js';
import { PROVIDERS as MODEL_PROVIDERS } from '../engines/model-providers.js';
import { toolsHubHTML, mountToolsHub } from '../engines/tools-hub.js';
import { codeModeHTML as codeModeCompareHTML, mountCodeMode as mountCodeModeCompare } from '../engines/code-mode.js';

// One bundled plugin per model provider (MiniMax's two regions share one plugin).
const MODEL_PROVIDER_PLUGINS = MODEL_PROVIDERS.length;

// Round 11's own sanitized 2x WebP exports in r11/media/plugins/
// Phones get the Discover pane alone (mcrop), readable at 390px.
const S_HOME = { r11: 'plugins/s-home', size: [2880, 2880], crop: [0, 0, 2880, 1980], mcrop: [830, 130, 1940, 1520] };
const I_ALL = { r11: 'plugins/i-all', size: [2880, 3960], crop: [0, 0, 2880, 2180] };
// Focused crops of the same captures, each checked against the raw file: the pane or sheet the text talks about.
const I_ALL_FOCUS = { ...I_ALL, crop: [800, 120, 2040, 1300] };
const K_UPDATES = { r11: 'plugins/k-updates', size: [2880, 2000], crop: [1340, 100, 1490, 1470] };
const M_MCP = { r11: 'plugins/m-mcp', size: [2880, 1880], crop: [395, 215, 2090, 1450] };
const N_SIGNIN = { r11: 'plugins/n-signin', size: [2880, 2000], crop: [1300, 80, 1560, 1660] };
const CATALOG_GITHUB = { r11: 'plugins/catalog-github', size: [2880, 1880], crop: [610, 120, 1660, 1540] };
const DETAIL_GUIDED = { r11: 'plugins/detail-guided', size: [2880, 1880], crop: [1890, 90, 990, 1050] };
const WGPRES_D = { r11: 'plugins/wgpres-D', size: [2880, 4636], crop: [1040, 140, 1460, 1440] };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotIcon = (name, size) => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const dotMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;

/* Tab recreations where no capture shows the feature. The prompt picker follows AgentInputPromptPicker and its English
   strings (Favourites, Library, Sent before); the editor demo uses the documented external MCP tools
   (extending/happier-as-mcp-server.mdx). */
const PROMPT_PICKER = `<div class="aui pl-demo" aria-hidden="true">
  <div class="aui-feed"><div class="aui-feed__in">${auiSay('Deploy finished. Staging is on the new checkout build.')}</div></div>
  <div class="pl-picker">
    <p class="pl-picker__search"><span>Search prompts and what you sent</span><kbd>esc</kbd></p>
    <p class="pl-picker__h">Favourites</p>
    <p class="pl-picker__it" data-on><b>Review this diff like a staff engineer</b><small>Library · Reviews</small><kbd>⌘1</kbd></p>
    <p class="pl-picker__it"><b>Write release notes for {version}</b><small>Library · Shipping</small></p>
    <p class="pl-picker__h">Sent before</p>
    <p class="pl-picker__it"><b>Run the smoke tests on staging and summarise failures</b><small>Checkout fix · 2 h</small></p>
    <p class="pl-picker__it"><b>Open a PR with what you have and ask Codex to review</b><small>Pairing retry · 1 d</small></p>
  </div>
  ${auiComposer({ placeholder: 'Message this session…', chips: [{ g: 'm:claude', label: 'Claude Code' }, { g: 'book', label: 'Ctrl+R' }] })}
</div>`;

const EDITOR_MCP = `<div class="aui pl-demo" aria-hidden="true">
  ${auiHead({ mark: 'm:cursor', title: 'Cursor', sub: 'Happier MCP server connected', more: false })}
  <div class="aui-feed"><div class="aui-feed__in">
    ${auiYou('Ask my api session if the auth tests pass now, then deploy staging')}
    ${auiTools([
      { g: 'search', name: 'session_list', detail: 'api' },
      { g: 'chat', name: 'session_message_send', detail: 'Do the auth tests pass now?' },
      { g: 'clock', name: 'session_wait_idle', detail: 'api · 41 s' },
      { g: 'search', name: 'action_spec_search', detail: '“deploy staging”' },
    ], { status: '' })}
    ${auiSay('The api session says 14 passed, 0 failed. The staging deploy is set to Ask first, so it is waiting for you in your Happier Inbox.')}
  </div></div>
</div>`;

const paintIcons = (root) => root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
  const size = +c.dataset.size;
  paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: size < 32 ? 1.6 : 2.0, depth: 0.9, accent: 0.5 });
});

/* ── 3. Set up a tool once (#configure-once): engines/tools-hub.js, the same component as /features/agents #tools-skills. */

/* ── 3b. Code Mode & Smart MCP (#code-mode) ──────────────────────────────────────────────────────────────────────────── */
// The classic loop against Code Mode is engines/code-mode.js, the same component as /features/agents #code-mode. Below it,
// this page's own part: MCP servers whose tools load on demand.
const CM_MCP_TOOLS = 42;

const codeModeHTML = () => `${codeModeCompareHTML()}
<div class="cm" data-cm>
  <div class="cm-mcp">
    <div class="cm-mcp__demo">
      <div class="cm-srv">
        <div class="cm-srv__id">${dotMark('linear', 22)}<span><b>Linear</b><small>Remote HTTP · signed in · ${CM_MCP_TOOLS} tools</small></span></div>
        <div class="cm-srv__mode" role="radiogroup" aria-label="How this server’s tools reach agents">
          <button type="button" role="radio" class="cm-srv__opt" aria-checked="false" tabindex="-1" data-load="every_turn">Every turn</button>
          <button type="button" role="radio" class="cm-srv__opt" aria-checked="true" tabindex="0" data-load="on_demand">On demand</button>
        </div>
      </div>
      <div class="cm-ctx" data-load="on_demand">
        <div class="cm-ctx__dots" aria-hidden="true">${Array.from({ length: CM_MCP_TOOLS }, (_, i) => `<i style="--i:${i}"></i>`).join('')}</div>
        <p class="cm-ctx__say" aria-live="polite">
          <span class="cm-ctx__every">All ${CM_MCP_TOOLS} tool definitions ride along in every turn, used or not.</span>
          <span class="cm-ctx__lazy">0 tool definitions up front. The agent finds what it needs when it needs it:</span>
        </p>
        <ol class="cm-ctx__steps">
          <li><code>tools_search</code></li>
          <li><code>tools_describe</code></li>
          <li><code>tools_call</code></li>
        </ol>
      </div>
    </div>
    <div class="cm-mcp__copy">
      <h3>MCP servers that stay out of the way until they’re needed</h3>
      <ul class="cm-mcp__list">
        <li><b>Big catalogs, small prompts.</b> Switch a server to On demand and its tools stop filling every turn. Search, describe and call only show up in sessions that use them.</li>
        <li><b>Your rules still hold.</b> On-demand calls run through Happier, so each tool’s Off, Ask or Allow applies whichever agent you use.</li>
        <li><b>Suggested where it helps.</b> New servers start as Every turn, and Settings suggests On demand where it saves context.</li>
      </ul>
    </div>
  </div>

  <p class="cm-where">Code Mode is on for current Homes, and a Home’s operator can turn it off. A Claude session keeps the mode it started with, including after a resume.</p>

  <nav class="cm-links" aria-label="Related">
    <a href="/features/extensibility">Build your own plugins, custom agents &amp; UI surfaces →</a>
    <a href="/features/cli-sdk">Drive Happier from the CLI, API &amp; SDK →</a>
  </nav>
</div>`;

function mountCodeMode(sec) {
  mountCodeModeCompare(sec);
  const root = sec.querySelector('[data-cm]');
  if (!root) return;

  // Every turn vs On demand: one radiogroup drives the context picture.
  const opts = [...root.querySelectorAll('[data-load]')].filter((el) => el.matches('button'));
  const ctx = root.querySelector('.cm-ctx');
  const setLoad = (idx, focus = false) => {
    const cur = (idx + opts.length) % opts.length;
    opts.forEach((o, i) => {
      o.setAttribute('aria-checked', String(i === cur));
      o.tabIndex = i === cur ? 0 : -1;
    });
    ctx.dataset.load = opts[cur].dataset.load;
    if (focus) opts[cur].focus({ preventScroll: true });
  };
  opts.forEach((o, i) => {
    o.addEventListener('click', () => setLoad(i));
    o.addEventListener('keydown', (e) => {
      const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      setLoad(to, true);
    });
  });
}

/* ── 6. Honest Trust Boundary Block (#trust-boundary) ────────────────────────────────────────────────────────────────── */
const TRUST_PILLARS = [
  {
    icon: 'review',
    tag: 'Before execution',
    title: 'What you review before code runs',
    items: [
      'Manifest read before install with zero code executed',
      'One <strong>Install &amp; Trust</strong> step naming the publisher and what the plugin can reach',
      'Update prompt whenever a new version asks for wider access',
      'Instant rollback to any previous version',
      'Uninstall keeps your data unless you choose to delete it',
    ],
  },
  {
    icon: 'lock',
    tag: 'At runtime',
    title: 'What the host enforces at runtime',
    items: [
      'Account and Team authorization boundaries',
      'Origin-scoped credentials that drop automatically on cross-origin redirects',
      'Agents and scripts can never approve Actions that require a person',
      'Secret redaction across logs and transcripts',
      'A broken plugin stays isolated so the rest of Happier keeps working',
    ],
  },
];

const trustBoundaryHTML = () => `<div class="tb__grid" data-quiet>
  ${TRUST_PILLARS.map((p, i) => `<article class="tb__card ed-glass${i === 1 ? ' tb__card--runtime' : ''}">
    <div class="tb__head">
      ${dotIcon(p.icon, 28)}
      <span class="tb__tag">${esc(p.tag)}</span>
    </div>
    <h3>${esc(p.title)}</h3>
    <ul class="tb__list">
      ${p.items.map((item) => `<li>${item}</li>`).join('')}
    </ul>
  </article>`).join('')}
</div>`;

export default {
  docs: 'https://docs.happier.dev/plugins',

  hero: {
    layout: 'center',
    title: 'Configure MCP, skills, and plugins once. Reach every agent.',
    lede: `Add MCP servers, <code>$</code> skills, <code>/</code> prompts and plugins from one Store, and every machine and coding agent you use gets them. Or build your own on the same SDK behind Happier's ${BUNDLED_PLUGIN_COUNT} built-in plugins.`,
    desk: {
      ...S_HOME,
      alt: 'Unified Happier Store Discover view listing Apps, Software, MCP servers, Skills, Agents, Providers, and Plugins in one calm directory.',
    },
    cap: 'Store: apps, software, MCP servers, skills, agents, providers and plugins in one place.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    /* 1. Ecosystem Strip */
    {
      type: 'ecosystem',
      id: 'plugin-ecosystem',
      label: `${BUNDLED_PLUGIN_COUNT} built-in plugins on one public SDK, plus community npm, GitHub, and vendor catalogs`,
      groups: [
        {
          label: 'Agents and models',
          items: [
            { mark: 'claude', label: `${NAMED_AGENTS.length} coding agents`, note: 'plus Custom ACP' },
            { mark: 'coderabbit', label: `${REVIEW_ENGINES.length} review engines` },
            { mark: 'openrouter', label: `${MODEL_PROVIDER_PLUGINS} model providers` },
            { icon: 'voice', label: `${BUNDLED_VOICE_PROVIDER_COUNT} voice integrations` },
          ],
        },
        {
          label: 'Code and teamwork',
          items: [
            { mark: 'github', label: '4 forges' },
            { mark: 'git', label: 'Git and Sapling' },
            { mark: 'typescript', label: '3 language servers' },
            { mark: 'slack', label: '4 chat channels' },
            { mark: 'linear', label: 'Linear' },
            { mark: 'jira', label: 'Jira' },
            { mark: 'sentry', label: 'Sentry' },
            { mark: 'posthog', label: 'PostHog' },
          ],
        },
        {
          label: 'Machines and operations',
          items: [
            { mark: 'docker', label: `${PROVIDER_COUNT} machine providers` },
            { mark: 'vercel', label: '6 deploy targets' },
            { mark: 'postgres', label: 'Database Workbench' },
            { mark: 'onepassword', label: '1Password' },
            { mark: 'opentelemetry', label: 'Telemetry' },
            { icon: 'bell', label: 'Outbound Notify' },
          ],
        },
      ],
    },

    /* 2. At-a-Glance Jump Index */
    {
      type: 'gets',
      id: 'gets',
      eyebrow: 'One platform',
      title: 'Everything you add lives in one Store, and works in every agent',
      items: [
        {
          icon: 'apps',
          href: '#store-installed',
          title: 'One Store for every kind of tool',
          text: 'Apps, software, MCP servers, skills, agents, providers and plugins in one place, described by what they do and what they can reach.',
        },
        {
          icon: 'server',
          href: '#configure-once',
          title: 'MCP servers without config files',
          text: 'Add a local or remote server once, sign in once, and choose Off, Ask or Allow for each tool. Servers already on your machines can be adopted in a click.',
        },
        {
          icon: 'markdown',
          href: '#skills-updates',
          title: 'Skills that travel, with clear updates',
          text: 'Import skills with their scripts, see exactly what an update changes, and each session gets its own private copy.',
        },
        {
          icon: 'bookmark',
          href: '#platform-tabs',
          title: 'Saved prompts and memory',
          text: 'Pull a saved prompt with <kbd>Ctrl+R</kbd> or <kbd>/</kbd>, fill in its blanks, stack project context, and keep memory you can read and edit.',
        },
        {
          icon: 'workflow',
          href: '#platform-tabs',
          title: 'Every Happier Action, in other tools',
          text: 'Drive Happier from Cursor, Claude Desktop or CI over MCP. Anything that needs a person still lands in your Inbox.',
        },
        {
          icon: 'cube',
          href: '#build-sdk',
          title: 'Build on the real SDK',
          text: 'The SDK every built-in agent, provider and screen uses, with native UI components, widgets and a live dev loop.',
        },
      ],
    },

    /* 3. Set up a tool once (#configure-once), the shared tools hub */
    {
      type: 'custom',
      id: 'configure-once',
      eyebrow: 'Sync everywhere',
      title: 'Set up a tool once, choose which agents get it',
      lede: 'Add an MCP server or skill once, or adopt one already on your machines, and choose which agents, machines and projects get it. Keys come from your saved secrets, and every session shows what it gets, and why. No more editing six config files.',
      html: toolsHubHTML(),
      mount: mountToolsHub,
    },

    /* 3b. Code Mode & Smart MCP (#code-mode) */
    {
      type: 'custom',
      id: 'code-mode',
      eyebrow: 'Code Mode',
      title: 'One script instead of six round trips',
      lede: 'With Code Mode, your agent writes one short script that calls your MCP servers and Happier Actions, filters the results on your machine, and hands back only the answer. Fewer model turns, less waiting, and a context window that stays clean.',
      html: codeModeHTML(),
      mount: mountCodeMode,
    },

    /* 4. Alternating Spotlights (#store-installed) */
    {
      type: 'spotlights',
      id: 'store-installed',
      eyebrow: 'Store, MCP and skills',
      title: 'Find tools, trust them tool by tool, update cleanly',
      items: [
        {
          id: 'store-overview',
          flip: false,
          eyebrow: 'One Store',
          title: 'Browse every kind of tool, and manage what you installed in one view',
          text: 'Store lists apps, software, MCP servers, skills, agents, model providers and plugins in one layout, with plain facts such as what each one can reach and who publishes it. Installed shows what you have and what has an update.',
          points: [
            'Browse community packages, GitHub, skill and MCP registries, and Claude, Codex and Cursor catalogs',
            'Private registries sign in with a saved secret that never reaches the browser',
            'Import existing Claude, Codex and Cursor plugins from Git, with anything that cannot carry over listed',
          ],
          pic: {
            ...I_ALL_FOCUS,
            alt: 'Installed view showing Everything Happier manages across machines and projects: Needs you, Apps, Software, Watched services, Checks, MCP servers, Agents, Skills, Providers, and Plugins.',
          },
          cap: 'Installed: everything Happier manages across your machines and projects, and what needs you.',
        },
        {
          id: 'mcp-skills-depth',
          flip: true,
          eyebrow: 'MCP sign-in and tool rules',
          title: 'Sign in to a remote MCP server once, then set Off, Ask or Allow per tool',
          text: 'Sign in to a remote MCP server once, on your phone if you like, and every machine is signed in. Set a default for the server and override it tool by tool.',
          points: [
            'Change how a server starts on one machine without copying its settings',
            'Test a server on the target machine before a session needs it',
            'If an agent cannot enforce a per-tool rule itself, Happier tells you',
          ],
          pic: {
            ...N_SIGNIN,
            alt: 'Sentry MCP server: continue in your browser or scan a QR code with your phone, then Where it’s on (Everywhere) and 14 tools with default Ask.',
          },
          cap: 'Sign in once, from the browser or your phone, and every machine follows.',
        },
        {
          id: 'skills-updates',
          flip: false,
          eyebrow: 'Skills and updates',
          title: 'See exactly what an update changes, and keep agent-written skills contained',
          text: 'What you preview is exactly what gets saved. Updates are manual by default and show your version and theirs file by file, and a skill an agent writes stays in its own session until you keep it.',
          points: [
            'Built-in Happier skills turn on with the features they cover',
            'Changes apply live in Claude and Codex, and from the next turn elsewhere',
            'Export any skill as a standard skill bundle',
          ],
          pic: {
            ...K_UPDATES,
            alt: 'Skill updates: one safe update ready, and a modified skill where you choose Mine or Theirs file by file before applying.',
          },
          cap: 'Updates: take the safe ones, and choose yours or theirs file by file where you edited.',
        },
      ],
    },

    /* 5. Tabbed Feature Showcase (#platform-tabs) */
    {
      type: 'tabs',
      id: 'platform-tabs',
      eyebrow: 'Prompts, Actions and widgets',
      title: 'The same Actions from your prompt bar, your editor and your CI',
      railLabel: 'Prompts, Actions, Widgets and Trust',
      items: [
        {
          id: 'prompts-memory',
          label: 'Prompts, / shortcuts & Memory',
          icon: 'bookmark',
          title: 'Saved prompts, / shortcuts, project context and memory',
          text: 'Press <kbd>Ctrl+R</kbd> or <kbd>/</kbd> to pick from favourites, your library or what you sent recently. Save any message as a prompt with its own shortcut, layer account, profile and project context, and keep memory facts you can read and remove.',
          pic: { html: PROMPT_PICKER, ar: 1.05, w: 540, alt: 'The prompt picker over the composer: a search field, two favourite prompts and two messages sent before.' },
          cap: 'Ctrl+R or / opens your prompts and what you sent before, right above the composer.',
        },
        {
          id: 'actions-mcp-serve',
          label: `${SURFACE_COUNTS.mcp.toLocaleString('en-US')} Actions over MCP`,
          icon: 'workflow',
          title: 'Drive Happier from Cursor, Claude Desktop or CI',
          text: "One command exposes Happier’s MCP Action catalog to any MCP client. The client looks up what it needs instead of loading everything, and anything that needs a person waits in your Inbox. <a class=\"ed-inline-link\" href=\"/features/cli-sdk\">CLI, MCP and SDK →</a>",
          pic: { html: EDITOR_MCP, ar: 1.1, w: 540, alt: 'Cursor connected to the Happier MCP server: it messages the api session, waits for the reply, and finds the staging deploy, which waits for approval.' },
          cap: 'Your editor reaches your sessions and Actions; anything set to Ask first still waits for you.',
        },
        {
          id: 'github-vendor',
          label: 'Import from GitHub & vendor catalogs',
          icon: 'branch',
          title: 'Bring Claude, Codex and Cursor plugins straight from Git',
          text: 'Paste a GitHub link or browse a vendor catalog. Happier brings over skills, commands and MCP servers, and lists anything it cannot carry over before you install.',
          pic: {
            ...CATALOG_GITHUB,
            alt: 'Add from GitHub preview inspecting skills, MCP servers, commit hash, and listing skipped items before install.',
          },
          cap: 'A GitHub plugin previewed before install: its skills, MCP server and what was skipped.',
        },
        {
          id: 'install-trust',
          label: 'Install, trust & rollback',
          icon: 'lock',
          title: 'See what a plugin can reach before it runs, and roll back any update',
          text: 'Happier reads what a plugin declares without running any of it. Install and trust names the publisher and what it can reach in one step; an update that asks for more asks you again, and any version can be rolled back.',
          pic: {
            ...DETAIL_GUIDED,
            alt: 'Plugin detail and guided setup showing publisher, version pinning, per-machine install status, and clear setup steps.',
          },
          cap: 'Plugin setup: who publishes it, its version, and what is left to set up.',
        },
        {
          id: 'widgets-embedded',
          label: 'Widgets & embedded sessions',
          icon: 'apps',
          title: 'Put live plugin widgets on Home and your boards',
          text: 'Plugins can add resizable widgets that follow the session they sit beside and update live. You can also embed a full Happier session in your own app. <a class=\"ed-inline-link\" href=\"/features/boards\">Boards and widgets →</a>',
          pic: {
            ...WGPRES_D,
            alt: 'Happier Home dashboard displaying live plugin widgets including Session summaries, Checks, Open PRs, Local services, and Capacity.',
          },
          cap: 'Live plugin widgets on Home and your boards.',
        },
      ],
    },

    /* 6. Honest Trust Boundary Block (#trust-boundary) */
    {
      type: 'custom',
      id: 'trust-boundary',
      eyebrow: 'Trust',
      title: 'Plugins are trusted code. Here is exactly what that means.',
      lede: 'Plugins run as trusted code, like any app you install. What Happier promises is what you review before code runs, and what it still enforces once it does.',
      html: trustBoundaryHTML(),
      mount(sec) {
        paintIcons(sec);
      },
    },

    /* 7. Alternating Spotlight — Build on the SDK (#build-sdk) */
    {
      type: 'spotlights',
      id: 'build-sdk',
      label: 'Plugin SDK Developer Preview',
      items: [
        {
          id: 'sdk-spotlight',
          flip: false,
          eyebrow: 'Plugin SDK (preview)',
          title: 'Build agents, providers, channels and native screens on the same SDK as Happier',
          text: 'Every built-in agent, model provider, chat channel, database tool and cloud provider is a plugin on the same SDK you get. <a class=\"ed-inline-link\" href=\"/features/extensibility\">See what you can build →</a>',
          points: [
            'Three ways to build screens: forms Happier draws, native components, or your own web page in a frame',
            'Plugins can extend other plugins without forking Happier',
            'Tools a plugin needs, like the GitHub CLI, are installed for you on each machine',
          ],
          code: {
            title: 'src/index.ts',
            html: `<span class="c-sun">export const</span> { manifest, activate } = definePlugin({
  id: <span class="c-dim">'com.acme.release'</span>,
  version: <span class="c-dim">'1.0.0'</span>,
  agents: { release: releaseAgent },
  actions: { <span class="c-dim">'cut-release'</span>: cutRelease },
  skills: { notes: { directory: <span class="c-dim">'skills/release-notes'</span> } },
  ui: { views: [releasesPage, openPrsWidget] },
});`,
          },
          cap: 'One plugin that adds an agent, an Action, a skill, a page and a widget.',
        },
      ],
    },

    /* 8. More Capabilities Grid (#everything-else) */
    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'More ways to extend',
      title: 'More you can add from the Store',
      items: [
        {
          icon: 'browser',
          href: '/features/browser',
          title: 'Browser extensions from Store',
          text: 'Add Chrome extensions to the browser Happier runs for your agents, and review any new permissions first.',
        },
        {
          icon: 'rocket',
          href: '/features/deployments',
          title: 'App templates from Store',
          text: 'Run self-hosted apps on your servers, review exactly what they set up, and watch their health.',
        },
        {
          icon: 'file',
          href: '/features/files',
          title: 'Language servers',
          text: 'TypeScript, Markdown and web language servers power errors and go-to-definition in the editor.',
        },
        {
          icon: 'palette',
          href: '/features/bots',
          title: 'Themes and Bot templates',
          text: 'Shareable themes and Bot templates that are pure data, with no code to run.',
        },
        {
          icon: 'terminal',
          href: '/features/cli-sdk',
          title: 'An SDK for your own code',
          text: 'Call any Happier Action and follow live encrypted sessions from Node or the browser, with a scoped key.',
        },
        {
          icon: 'sessions',
          href: 'https://docs.happier.dev/extending/embed',
          title: 'Embed a session in your app',
          text: 'Put a real encrypted Happier session, with its composer and approvals, inside your own app.',
        },
        {
          icon: 'machines',
          href: '/features/machines',
          title: 'Tools installed for you on each machine',
          text: 'Codex ACP, the GitHub CLI and other tools a plugin needs install when a session needs them, with update rules per machine.',
        },
        { icon: 'cube', href: '/features/agents#code-mode', title: 'Code Mode in your agents', text: 'Agents can run one script across your MCP servers and Actions, then get back only what matters.' },
        { icon: 'key', href: '/features/secrets#connected', title: 'Every account in one encrypted place', text: 'Keep every subscription and key together, and move to the next account when one runs out.' },
        { icon: 'keyboard', href: '/features/actions#shortcuts', title: 'Shortcuts and approval profiles', text: 'Give any Action its own key, and set approval profiles for what runs without asking.' },
      ],
    },

    /* 9. Technical Proof Ledger (#under-hood) */
    {
      type: 'ledger',
      id: 'under-hood',
      eyebrow: 'Under the hood',
      title: 'The SDK, authoring CLI, MCP and Skills commands, and what is still in preview',
      rows: [
        {
          title: 'How much is built on it',
          claim: `Every agent, provider, channel and integration in Happier is one of ${BUNDLED_PLUGIN_COUNT} built-in plugins.`,
          body: `They all use the same public SDK you get, along with ${TOTAL.toLocaleString('en-US')} Actions across plugins, scripts and agents. One more plugin, a terminal recorder, installs from npm when you want it.`,
          specs: [
            ['SDK', '<code>@happier-dev/plugin-sdk</code> &amp; <code>@happier-dev/plugin-ui</code> (developer preview)'],
            ['Before install', 'Happier reads what a plugin declares without running it'],
            ['Store', 'No star ratings or install counts'],
          ],
          pic: {
            ...S_HOME,
            alt: `Unified Store Discover view powered by the same SDK contract as all ${BUNDLED_PLUGIN_COUNT} bundled plugins.`,
          },
          cap: `${BUNDLED_PLUGIN_COUNT} built-in plugins, all on the same SDK you get.`,
        },
        {
          title: 'Build, test and roll back from the CLI',
          claim: 'A local dev loop with live reload, and rollback to any version',
          body: 'Your plugin reloads on your machine as you save. Test the packaged plugin before you share it, roll back any installed version, and check an installed plugin when something looks wrong.',
          specs: [
            ['Author', '<code>happier plugins create|dev|reload|pack</code>'],
            ['Test', '<code>happier plugins test --packed --with-plugin</code>'],
            ['Operate', '<code>happier plugins install|update|rollback|doctor --installed</code>'],
          ],
          pic: {
            ...DETAIL_GUIDED,
            alt: 'Plugin detail showing version pinning, immutable updates, and per-machine install status.',
          },
          cap: 'Live reload while you build, test the packed plugin, roll back any version.',
        },
        {
          title: 'Script MCP servers, skills and registries',
          claim: 'Everything on these screens also runs from the CLI',
          body: 'Add, test and sign in to MCP servers, install skills with a dry run first, and add private registries with a saved secret, for your whole account or one session.',
          specs: [
            ['MCP', '<code>happier mcp serve</code> · <code>happier mcp servers list|add|test|sign-in|tools</code>'],
            ['Skills', '<code>happier skills list|install --dry-run|found|machine-install</code>'],
            ['Registries', '<code>happier registries add --token-secret</code>'],
          ],
          pic: {
            ...M_MCP,
            alt: 'Add an MCP server: Notion from the catalog, what it can reach, where it is on, and its source and version.',
          },
          cap: 'MCP servers, skills and registries, all scriptable from the CLI.',
        },
        {
          title: 'What is still in preview',
          claim: 'Curated Store listings are not live yet. Every other install source works.',
          body: 'Community npm packages, GitHub links, vendor catalogs, and private registries work independently; curated Store listings are not live yet. Per-member Linux isolation for local MCP servers on shared machines is still in progress.',
          specs: [
            ['Syntax', 'Skills: <code>$skill</code> · Templates: <code>/template</code> · Files: <code>@</code>'],
            ['Trust model', 'Plugins run as trusted code, not in a sandbox'],
            ['Tool rules', 'On-demand servers: Happier applies Off, Ask and Allow for every agent. Every-turn servers: the agent has to support it'],
          ],
          pic: {
            ...CATALOG_GITHUB,
            alt: 'GitHub import preview demonstrating independent source installation with clear hook disclosures.',
          },
          cap: 'Community packages, GitHub, vendor catalogs and private registries.',
        },
      ],
    },

    /* 10. FAQ (#faq) */
    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'Questions',
      title: 'Straight answers on trust, syntax, MCP, and building plugins',
      items: [
        [
          'Are Happier plugins sandboxed?',
          'No. Happier is explicit that plugin code runs as trusted package code, not inside a security sandbox. You review the manifest (the publisher and what the plugin can reach) before Install &amp; Trust; updates that widen access ask you again, and the host enforces Account and Team boundaries, origin-scoped credentials, redirect guards, and human-only approvals.',
        ],
        [
          'What is the difference between <code>$</code> Skills, <code>/</code> Slash templates, and Context stacks?',
          '<code>$skill</code> invokes a portable skill bundle (instructions plus optional scripts and references) delivered privately to the session; <code>/template</code> expands a saved Markdown prompt from your Prompt Library; and Context stacks layer ordered system prompt additions across Account, Profile, Project, and Session.',
        ],
        [
          'Do my existing Claude Code, Codex, or Cursor MCP servers and skills work?',
          'Yes. Found on your machines scans native agent configs read-only so you can adopt them into your Happier library without modifying your local files, and you can also import Claude, Codex, Cursor, and Agent Plugins 1.0 repos directly from Git or vendor catalogs.',
        ],
        [
          'Can I set Off, Ask, or Allow for individual MCP tools?',
          'Yes. For servers set to On demand, calls run through Happier, so Off, Ask, and Allow hold for every agent. For servers loaded every turn, the agent receives the tools directly: agents with native tool controls or live approval handlers enforce your settings, and the rest clearly show that per-tool settings do not apply to them. Always allow works right from session approval cards.',
        ],
        [
          'What is Code Mode, and which agents can use it?',
          'Instead of calling tools one model turn at a time, the agent writes a short script that calls your MCP servers and Happier Actions, combines the results, and returns only the answer. Claude and Codex have native Code Mode you can switch on in Settings → Agents; other agents with a shell can run scripts with <code>happier tools run</code>. Your keys stay with Happier, and every call inside a script keeps its own approval setting.',
        ],
        [
          'Can I drive Happier from Cursor, Claude Desktop, or CI?',
          `Yes. Run <code>happier mcp serve</code> to expose Happier's ${SURFACE_COUNTS.mcp.toLocaleString('en-US')} host Actions to any external MCP host using on-demand discovery (search, describe, resolve options, and run), governed by your per-Action Approval settings and Inbox approvals.`,
        ],
        [
          'Are curated marketplace listings live yet?',
          'Not yet. Curated marketplace listings are not live yet. Community npm packages (with integrity checks), GitHub links, skills registries, MCP and ACP registries, Claude, Codex and Cursor vendor catalogs, and private registries all work independently.',
        ],
        [
          'Can I build and test my own plugin today?',
          'Yes. You can author, test, and package custom plugins locally with the Happier CLI, then share them with your team or publish them to the Store once the public plugin SDK packages are released.',
        ],
        [
          "Can I disable built-in plugins I don't use?",
          'Yes. Built-in plugins can be enabled or disabled at the Account, Machine, or Project scope so you only see the agents, providers, channels, and integrations you actually use.',
        ],
      ],
    },
  ],

  close: {
    title: 'Set up your tools once. Use them everywhere.',
    text: `Bring MCP servers, <code>$</code> skills, <code>/</code> prompts and plugins to every machine and agent, or build your own on the same SDK behind ${BUNDLED_PLUGIN_COUNT} built-in plugins.`,
    gaTitle: 'Set up your tools once. Use them everywhere.',
    gaText: `Sync MCP servers, <code>$</code> skills, <code>/</code> slash templates, and plugins across every machine and agent, or build your own on the same SDK behind ${BUNDLED_PLUGIN_COUNT} built-in plugins.`,
  },
};
