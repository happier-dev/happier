import { NAMED_AGENTS, REVIEW_ENGINES } from '../agentRoster';
import { BUNDLED_PLUGIN_COUNT, BUNDLED_VOICE_PROVIDER_COUNT } from '../generated/bundled-plugins';
import { SURFACE_COUNTS, TOTAL } from '../generated/actions-catalog.js';
// Plugins, MCP servers, Skills and Actions: whatever Happier doesn't have can be added, and is then everywhere. First what you can ask for in
// plain words (#ask, #wishes, #undo, #share), then what comes ready made. A live scene opens each
// chapter (../scenes/plugins); the real screenshots, details and facts follow it.
// What the page may say: Antigravity (never Gemini CLI); $skill for skills, /template for prompts; plugins are trusted code and never
// "sandboxed"; no ratings, no install counts. Code Mode is grounded in .project/plans/2026-11-26-code-mode, `happier tools run`
// (apps/cli/src/cli/commands/toolsRun.ts) and the Session tools bridge: claim only what those ship.
// Asking for a change: an Agent scaffolds, develops and reloads a plugin (plugins.scaffold, plugins.dev.*, plugins.reload); its install and
// plugins.dev.submit wait for a person by default. Looks are appearance.themes.*, workflows workflow.definition.edit, custom CSS asks before it is
// written. What a plugin can't change: who may do what, approvals and what Happier keeps for itself (the trust section).
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme } from '../engines/runtime.ts';
import { head as auiHead, you as auiYou, say as auiSay, tools as auiTools } from '../engines/aui.js';
import { PROVIDER_COUNT } from '../engines/machine-providers.js';
import { PROVIDERS as MODEL_PROVIDERS } from '../engines/model-providers.js';
import { facts } from '../scenes/markup.js';
import * as ask from '../scenes/plugins/ask.js';
import * as balloon from '../scenes/plugins/balloon.js';
import * as garden from '../scenes/plugins/garden.js';
import * as knife from '../scenes/plugins/knife.js';
import * as lights from '../scenes/plugins/lights.js';
import * as magnet from '../scenes/plugins/magnet.js';
import * as prompts from '../scenes/plugins/prompts.js';
import * as script from '../scenes/plugins/script.js';
import * as share from '../scenes/plugins/share.js';
import * as stamp from '../scenes/plugins/stamp.js';
import * as tin from '../scenes/plugins/tin.js';
import * as towers from '../scenes/plugins/towers.js';
import * as trips from '../scenes/plugins/trips.js';
import * as undo from '../scenes/plugins/undo.js';
import * as wishes from '../scenes/plugins/wishes.js';
import { said } from '../shared/said.js';

// One bundled plugin per model provider (MiniMax's two regions share one plugin).
const MODEL_PROVIDER_PLUGINS = MODEL_PROVIDERS.length;

// Round 11's own sanitized 2x WebP exports in r11/media/plugins/
// Phones get one column of Happier’s picks (mcrop), at a size to read.
const S_HOME = { r11: 'plugins/s-home', size: [2880, 2880], crop: [0, 0, 2880, 1980], mcrop: [796, 924, 968, 634] };
// Every crop ends in a gap of the app. Discover, from its title to the last of Happier’s picks.
const STORE = [786, 96, 2030, 1478];
// Focused crops of the same captures, each checked against the raw file: the pane or sheet the text talks about.
const I_ALL_FOCUS = { r11: 'plugins/i-all', size: [2880, 3960], crop: [786, 96, 2030, 1345] };
const M_MCP = { r11: 'plugins/m-mcp', size: [2880, 1880], crop: [395, 215, 2090, 1450] };
const N_SIGNIN = { r11: 'plugins/n-signin', size: [2880, 2000], crop: [1340, 80, 1500, 1466] };
const CATALOG_GITHUB = { r11: 'plugins/catalog-github', size: [2880, 1880], crop: [624, 132, 1632, 1514] };
const DETAIL_GUIDED = { r11: 'plugins/detail-guided', size: [2880, 1880], crop: [1890, 80, 990, 1084] };
const WGPRES_D = { r11: 'plugins/wgpres-D', size: [2880, 4636], crop: [1000, 120, 1540, 1172] };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotIcon = (name, size) => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;

/* Where no capture shows the feature, the app is drawn: the documented external MCP tools (extending/happier-as-mcp-server.mdx). */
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

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes', 'said'],

  hero: {
    layout: 'center',
    title: 'Something missing?<br>Add it.',
    lede: `Set up MCP servers, <code>$</code> skills, <code>/</code> prompts and plugins once, and use them everywhere. Or build your own, on the SDK behind Happier’s ${BUNDLED_PLUGIN_COUNT} built-in plugins.`,
    scene: knife.html,
    mount: knife.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'ask',
      title: 'Ask Happier<br>to change itself.',
      lede: 'Say it in a session, in your own words. An agent writes the plugin, you say yes, and your app has it.',
      html: `${ask.html}${facts([
        ['No code from you', 'The agent sets up the plugin, writes it, tests it and loads it again after every change. You say what you’d like different.'],
        ['It asks before it goes in', 'You see what the plugin adds and what it wants to reach, and say yes or no in the session or your Inbox.'],
        ['Workflows and looks, too', 'It edits the workflow you have, and tries a look on before you keep it. <a href="/features/desktop#ask-for-a-look">Ask for a new look</a>'],
        ['From the first press', 'Choose Create with Agent in your plugin settings, or Edit with Agent on one of your own.'],
      ])}`,
      mount: ask.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'everywhere',
      title: 'Make it once.<br>It’s everywhere.',
      lede: 'One plugin brings a page, a button, a tool for every agent and a step for your workflows, on phone and desktop.',
      html: `${stamp.html}${facts([
        ['An agent can write it', 'Every new plugin comes with a guide for your coding agent. Say what is missing, and it writes the plugin with you.'],
        ['Three ways to build a screen', 'Forms Happier draws, native components, or your own web page in a frame.'],
        ['Built on top of each other', 'Plugins can extend other plugins without forking Happier.'],
        ['Its tools come along', 'Tools a plugin needs, like the GitHub CLI, are installed for you on each machine.'],
      ])}`,
      mount: stamp.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'wishes',
      title: 'Three wishes?<br>Take as many as you&nbsp;like.',
      lede: 'What people wish for, and what it becomes in Happier. Press one, or think of your own.',
      html: `${wishes.html}${facts([
        ['Wherever you look', 'A page, a tab beside the chat, a section in a session, a widget, a button in its header, something around the composer, a settings page.'],
        ['What happens without you', 'Work that goes on in the background, steps at certain moments in a session, webhooks from other services.'],
        ['What Happier works with', 'Agents, models, voices, code hosts, chat channels, places to deploy to, tools for reviews.'],
        ['Even the look of all of it', 'Themes change colours, corners and typefaces. Your own CSS reaches the rest. <a href="/features/extensibility#surface-map">See every place on a map</a>'],
      ])}`,
      mount: wishes.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'undo',
      title: 'It’s face paint.<br>Not a tattoo.',
      lede: 'Switch a plugin off, go back to the version before, or take it out. Happier is still there underneath.',
      html: `${undo.html}${facts([
        ['Off is one switch', 'For your whole account or for one computer. Its data and sign-ins stay, in case you want it back.'],
        ['The version before', 'Roll back an update, and the version you had is running again.'],
        ['A mistake while it’s being written', 'If a change doesn’t build or load, the version that works keeps running.'],
        ['If a look goes wrong', 'Undo brings the old one back. You can also reload the app without your own CSS.'],
      ])}`,
      mount: undo.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'share',
      title: 'Keep it to yourself.<br>Or tell everybody.',
      lede: 'A plugin you asked for is a real one. It runs on your computer, and it can go further when you want it to.',
      html: `${share.html}${facts([
        ['One file', 'Pack it, and a colleague installs it like any other plugin.'],
        ['For the whole company', 'Offer your plugins on every work computer, and require some of them. <a href="/features/managed-sign-in#managed-devices">Company computers</a>'],
        ['Published by you', 'Happier shows the files, the tests and the listing first. Publishing is a press of its own, and an agent has to ask.'],
        ['Looks travel, too', 'Turn a theme you like into a plugin, and share that.'],
      ])}`,
      mount: share.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'store-installed',
      label: 'Store and installed',
      items: [
        {
          id: 'store-overview',
          wide: true,
          title: 'One Store for all of it.',
          text: 'Browse every kind of tool: apps, software, MCP servers, skills, agents, model providers and plugins stand in one layout, with plain facts such as what each one can reach and who publishes it. Installed shows what you have and what has an update.',
          points: [
            'Browse community packages, GitHub, skill and MCP registries, and Claude, Codex and Cursor catalogs',
            'Private registries sign in with a saved secret that never reaches the browser',
            'Import existing Claude, Codex and Cursor plugins from Git, with anything that cannot carry over listed',
          ],
          pic: {
            ...S_HOME,
            crop: STORE,
            alt: 'Unified Happier Store Discover view listing Apps, Software, MCP servers, Skills, Agents, Providers, and Plugins in one calm directory.',
          },
          cap: 'Store: apps, software, MCP servers, skills, agents, providers and plugins in one place.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'configure-once',
      title: 'Turn it on once.<br>Every machine has it.',
      lede: 'Set up one MCP server for every machine, and choose which sessions get it. Press a flower to change your mind.',
      html: `${garden.html}${facts([
        ['No keys in config files', 'Keys come from your saved secrets, never a config file.'],
        ['You see why', 'Each session shows what it gets and why, such as “No Postgres in billing”.'],
        ['One machine can differ', 'Change how a server starts on one machine without copying its settings.'],
        ['Tested first', 'Test a server on the target machine before a session needs it.'],
      ])}${said('mcp', { cls: 'said--by' })}`,
      mount: garden.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'tool-rules',
      title: 'Every tool has<br>its own light.',
      lede: 'Off, Ask or Allow, tool by tool. On Ask, the agent waits until you say yes. Press a colour to change a light.',
      html: `${lights.html}${facts([
        ['A default, and exceptions', 'Set a default for the server and override it tool by tool.'],
        ['Always allow', 'Works right from the approval card in a session.'],
        ['Honest about limits', 'If an agent cannot enforce a per-tool rule itself, Happier tells you.'],
      ])}`,
      mount: lights.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'mcp-sign-in',
      label: 'Sign in to a remote MCP server',
      items: [
        {
          id: 'mcp-skills-depth',
          flip: false,
          title: 'Sign in once. From your phone, if you like.',
          text: 'Sign in to a remote MCP server in the browser or scan the code with your phone, and every machine is signed in.',
          pic: {
            ...N_SIGNIN,
            alt: 'Sentry MCP server: continue in your browser or scan a QR code with your phone, then Where it’s on: Everywhere. The server has 14 tools.',
          },
          cap: 'Sign in once, from the browser or your phone, and every machine follows.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'code-mode',
      title: 'One script instead<br>of six round trips.',
      lede: 'With Code Mode your agent writes a list, goes once, and brings back only the answer. Fewer turns, and a context window that stays clean.',
      html: `${trips.html}${script.html}${facts([
        ['Your keys stay with Happier', 'The script never sees a token. Each call goes back through your session, where Happier signs in and redacts the result.'],
        ['Approvals still hold', 'A tool set to Ask still asks, mid-script, on desktop or phone. Every inner call shows in one Script card.'],
        ['Only the answer comes back', 'Raw tool output stays inside the script. The model reads what the script returns.'],
        ['On for current Homes', 'A Home’s operator can turn Code Mode off. A Claude session keeps the mode it started with, including after a resume.'],
      ])}${script.where}`,
      mount: trips.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'on-demand',
      title: 'Leave the tools<br>on the ground.',
      lede: 'Linear alone has 42 of them. MCP servers stay out of the way until one of their tools is needed.',
      html: `${balloon.html}${facts([
        ['Big catalogs, small prompts', 'Switch a server to On demand and its tools stop filling every turn. Search, describe and call only show up in sessions that use them.'],
        ['Your rules still hold', 'On-demand calls run through Happier, so each tool’s Off, Ask or Allow applies whichever agent you use.'],
        ['Suggested where it helps', 'New servers start as Every turn, and Settings suggests On demand where it saves context.'],
      ])}`,
      mount: balloon.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'skills-updates',
      title: 'Their update.<br>Your notes.',
      lede: 'A skill is a recipe for your agents. When there is a better version, you see exactly what an update changes, and keep the lines you like more.',
      html: `${tin.html}${facts([
        ['Written once, for any agent', 'Team code style rides along with every session. Type <code>$</code> in any agent to run the others, such as PR review checklist, Release prep or Database migrations.'],
        ['What you preview is what you get', 'Updates are manual by default, and show your version and theirs file by file.'],
        ['An agent’s own skill stays put', 'A skill an agent writes stays in its own session until you keep it.'],
        ['Without a restart', 'Changes apply live in Claude and Codex, and from the next turn elsewhere.'],
      ])}`,
      mount: tin.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'prompts',
      title: 'Never type it twice.',
      lede: 'Press <kbd>Ctrl+R</kbd> or <kbd>/</kbd> for your favourites, your library and what you sent before. Only the gaps are left to fill.',
      html: `${prompts.html}${facts([
        ['Any message can stay', 'Save any message as a prompt with its own <code>/</code> shortcut.'],
        ['Memory you can read', 'Keep memory facts you can read and remove.'],
        ['Context in layers', 'Layer account, profile and project context. <a href="/features/sessions#project-context">Project Context in Sessions</a>'],
      ])}`,
      mount: prompts.mount,
    },

    {
      type: 'custom',
      id: 'found',
      title: 'Already have some?<br>Bring them along.',
      lede: 'Happier finds the MCP servers and skills in your agents’ own configs. Adopt one, and every agent gets it. Move the magnet.',
      html: `${magnet.html}${facts([
        ['Nothing is touched', 'Found on your machines only reads. Your agents’ files stay as they were.'],
        ['On every machine', 'Adopt Playwright on your laptop, and Claude Code, Codex, Antigravity and OpenCode all get it.'],
        ['Whole plugins too', 'Claude, Codex and Cursor plugins come straight from Git, with their skills, commands and MCP servers.'],
      ])}`,
      mount: magnet.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'platform-tabs',
      title: 'In your editor, in your CI,<br>on your Home.',
      railLabel: 'Actions, Imports, Trust and Widgets',
      items: [
        {
          id: 'actions-mcp-serve',
          label: `${SURFACE_COUNTS.mcp.toLocaleString('en-US')} Actions over MCP`,
          icon: 'workflow',
          title: 'Drive Happier from Cursor, Claude Desktop or CI',
          text: "One command exposes Happier’s MCP Action catalog to any MCP client. The client looks up what it needs instead of loading everything, and anything that needs a person waits in your Inbox. <a class=\"ed-inline-link\" href=\"/features/cli-sdk\">CLI, MCP and SDK →</a> <a class=\"ed-inline-link\" href=\"/features/connect-your-assistant\">Connect any assistant to Happier →</a>",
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
          text: 'Happier reads what a plugin declares without running any of it. Install and trust names the publisher and what it can reach in one step; an update shows first what it newly asks for, and any version can be rolled back.',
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
          text: 'Plugins can add resizable widgets that follow the session they sit beside and update live. You can also <a class=\"ed-inline-link\" href=\"/features/extensibility#embed\">embed a full Happier session in your own app</a>. <a class=\"ed-inline-link\" href=\"/features/boards\">Boards and widgets →</a>',
          pic: {
            ...WGPRES_D,
            alt: 'Happier Home dashboard displaying live plugin widgets including Session summaries, Checks, Open PRs, Local services, and Capacity.',
          },
          cap: 'Live plugin widgets on Home and your boards.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'plugin-ecosystem',
      title: 'Happier is made of<br>plugins. Pull one out.',
      lede: `${BUNDLED_PLUGIN_COUNT} built-in plugins on one public SDK, plus community npm, GitHub, and vendor catalogs. Take away what you don’t use; the rest stands.`,
      html: `${towers.html(BUNDLED_PLUGIN_COUNT)}${facts([
        ['Agents and models', `${NAMED_AGENTS.length} coding agents plus Custom ACP, ${REVIEW_ENGINES.length} review engines, ${MODEL_PROVIDER_PLUGINS} model providers and ${BUNDLED_VOICE_PROVIDER_COUNT} voice integrations.`],
        ['Code and teamwork', '4 forges, Git and Sapling, 3 language servers, 4 chat channels, Linear, Jira, Sentry and PostHog.'],
        ['Machines and operations', `${PROVIDER_COUNT} machine providers, 6 deploy targets, Database Workbench, 1Password, Telemetry and Outbound Notify.`],
      ])}`,
      mount: towers.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'build-sdk',
      label: 'Plugin SDK',
      items: [
        {
          id: 'sdk-spotlight',
          flip: false,
          title: 'This is all of it.',
          text: 'One plugin with an agent, an Action, a skill, a page and a widget. Every built-in agent, model provider, chat channel, database tool and cloud provider is a plugin on the same SDK you get. <a class=\"ed-inline-link\" href=\"/features/extensibility\">See what you can build →</a>',
          points: [
            'Build agents, providers, channels and native screens on the same SDK as Happier',
            'Your plugin reloads on your machine as you save',
            'Share it with your team, or publish it through a registry',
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

    {
      type: 'custom',
      id: 'trust-boundary',
      title: 'Plugins are trusted code. Here is exactly what that means.',
      lede: 'Plugins run as trusted code, like any app you install. What Happier promises is what you review before code runs, and what it still enforces once it does.',
      html: trustBoundaryHTML(),
      mount(sec) {
        paintIcons(sec);
      },
    },

    {
      type: 'gets',
      id: 'gets',
      title: 'Everything you add,<br>with rules you control.',
      lede: 'Pick one to jump to it.',
      items: [
        {
          icon: 'spark',
          href: '#ask',
          title: 'Change Happier by asking',
          text: 'Say what you’d like in a session. An agent builds the button, the page, the look or the workflow step, and asks before it goes in.',
        },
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
          text: 'Import skills with their scripts, export any skill as a standard skill bundle, and each session gets its own private copy.',
        },
        {
          icon: 'bookmark',
          href: '#prompts',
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

    {
      type: 'extras',
      id: 'everything-else',
      title: 'More from the Store.',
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
        { icon: 'key', href: '/features/secrets#connected', title: 'Every account in one encrypted place', text: 'Keep every subscription and key together, and move to the next account when one runs out.' },
        { icon: 'bookmark', href: '#skills-updates', title: 'Built-in Happier skills', text: 'They turn on with the features they cover.' },
        { icon: 'code', href: '/features/extensibility', title: 'Build your own plugins', text: 'Custom agents, pages, widgets and other UI surfaces, step by step.' },
        { icon: 'keyboard', href: '/features/actions#shortcuts', title: 'Shortcuts and approval profiles', text: 'Give any Action its own key, and set approval profiles for what runs without asking.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-hood',
      title: 'For the people who<br>read the docs first.',
      lede: 'The SDK, authoring CLI, MCP and Skills commands.',
      rows: [
        {
          title: 'How much is built on it',
          claim: `Every agent, provider, channel and integration in Happier is one of ${BUNDLED_PLUGIN_COUNT} built-in plugins.`,
          body: `They all use the same public SDK you get, along with ${TOTAL.toLocaleString('en-US')} Actions across plugins, scripts and agents. One more plugin, a terminal recorder, installs from npm when you want it.`,
          specs: [
            ['SDK', '<code>@happier-dev/plugin-sdk</code> &amp; <code>@happier-dev/plugin-ui</code>'],
            ['Before install', 'Happier reads what a plugin declares without running it'],
            ['Store', 'No star ratings or install counts'],
          ],
          pic: {
            ...I_ALL_FOCUS,
            alt: 'Installed view showing Everything Happier manages across machines and projects: Needs you, Apps, Software, Watched services, Checks, MCP servers, Agents, Skills, Providers, and Plugins.',
          },
          cap: 'Installed: everything Happier manages across your machines and projects, and what needs you.',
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
          title: 'Install sources and trust model',
          claim: 'Install from community packages, GitHub, vendor catalogs, and private registries.',
          body: 'Community npm packages (with integrity checks), GitHub links, skills and MCP registries, vendor catalogs, and private registries work independently. Local MCP servers run on the selected machine under your configured tool rules.',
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

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about plugins',
      items: [
        [
          'Do I have to write code to change Happier?',
          'No. Tell an agent in Happier what you’d like: a button, a page, a panel beside the chat, another look, one more step in a workflow. It writes the plugin or makes the change, tests it, and asks before it installs anything. If you do write code, you use the same SDK and see every change as you save.',
        ],
        [
          'What can a plugin change, and what can’t it?',
          'It can add pages, panels, widgets, buttons, settings, Actions, agents, models, voices, workflows and work in the background. Themes and your own CSS change how everything looks. What stays with Happier: who may do what, which Actions ask you first, and the check before a plugin is installed.',
        ],
        [
          'Are Happier plugins sandboxed?',
          'Plugins run as trusted package code. You review the publisher and what the plugin can reach before Install &amp; Trust. An update shows first what it newly asks for. The update command you type is your approval; updates started for you wait for it when they ask for more. The host enforces Account and Team boundaries, origin-scoped credentials, redirect guards, and human-only approvals.',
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
          'Which install sources work in Store?',
          'Community npm packages (with integrity checks), GitHub links, skills registries, MCP and ACP registries, Claude, Codex and Cursor vendor catalogs, and private registries all work independently.',
        ],
        [
          'Can I build and test my own plugin?',
          'Yes. You can author, test, and package custom plugins locally with the Happier CLI, then share them with your team or distribute them through a registry.',
        ],
        [
          "Can I disable built-in plugins I don't use?",
          'Yes. Built-in plugins can be enabled or disabled at the Account, Machine, or Project scope so you only see the agents, providers, channels, and integrations you actually use.',
        ],
      ],
    },
  ],

  close: {
    title: 'Your tools, in every session you&nbsp;start.',
    text: `Bring MCP servers, <code>$</code> skills, <code>/</code> prompts and plugins to every machine and agent, or build your own on the same SDK behind ${BUNDLED_PLUGIN_COUNT} built-in plugins.`,
    gaTitle: 'Your tools, in every session you&nbsp;start.',
    gaText: `Sync MCP servers, <code>$</code> skills, <code>/</code> slash templates, and plugins across every machine and agent, or build your own on the same SDK behind ${BUNDLED_PLUGIN_COUNT} built-in plugins.`,
  },
};
