// Round 11 · Build & Extend Happier: plugin SDK, contribution families and UI surfaces.
// Story: the hero map (click a region of the app, see what a plugin adds there) → every contribution family,
// grouped → the spectrum from a 10-line Skill to a full plugin → three things you can see today → questions.
// Complements /features/plugins (installing from Store, MCP & Skills setup) and /features/cli-sdk (CLI, HTTP API,
// external MCP) instead of repeating them.
// Grounding: apps/docs/content/docs/plugins/manifest/contributions.mdx, plugins/ui/index.mdx, ui/settings-ui.mdx,
// guides/composer.mdx, guides/webhooks.mdx, agent-runtimes/acp.mdx, api/actions-tools-commands.mdx,
// api/host-actions.mdx (desktop.notch.set, ui.command_palette.*), extending/channels.mdx, extending/skills.mdx;
// packages/protocol/src/plugins/contributions/catalog.ts and ui/surfaceRegistry.ts (family keys, containers);
// packages/plugin-sdk/examples/{public-authoring,widget-areas,descriptor-only} (snippet shapes).
// Images are `real:` captures only (both -dark/-light verified on disk), so no design-preview tags render.
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme } from '../engines/runtime.ts';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const dotIcon = (name, size) =>
  `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintIcons = (root) =>
  root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
    const size = +c.dataset.size;
    paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], {
      size,
      theme: theme(),
      pitch: size < 32 ? 1.6 : 2.0,
      depth: 0.9,
      accent: 0.5,
    });
  });

const DOCS = 'https://docs.happier.dev';

// Verified pairs in public/r11/real/ (2880×1800 captures; crops and 'win', the window, are in that space).
const SESSION_VIEW = { real: 'session-view.hero', crop: 'win' };
const BOTS = { real: 'bot-template', crop: [1030, 300, 1515, 1310], mcrop: [1885, 640, 645, 550] };
// The MCP servers home from the plugins page: its list shows a server that came "From plugins" beside hand-added ones.
const MCP = { r11: 'plugins/n-home', size: [2880, 2220], crop: [712, 80, 2168, 1680] };
const THEMES = { real: 'theme-profiles.hero', crop: [840, 300, 1240, 1000] };

/* ── 1. Interactive UI Surface Extension Map (#surface-map) ───────────────────────────────────────────────────────── */
// Each region is a real host placement; `keys` are the manifest names a plugin declares for it.
const REGIONS = [
  {
    id: 'sidebar',
    name: 'Sidebar & custom pages',
    short: 'Pages',
    summary:
      'Give your plugin a full page in the sidebar, for the whole app, one Project, one Machine or one deploy Environment.',
    adds: [
      'A full page with its own location, filters and Back / Forward history',
      'Pages scoped to a Project, a Machine or a deployment Environment',
      'Open another of your views in place, or in its own desktop window',
      'A Store tab for your own item kind, with browse, search and installed views',
    ],
    keys: ['ui.views', "container: 'appPage'", 'storeKinds'],
    code: {
      title: 'definePlugin · a page in the sidebar',
      text: `ui: {
  views: [{
    id: 'releases',
    title: 'Releases',
    container: 'appPage',
    target: { kind: 'app' }, // or project, machine
    renderer: 'releases-native',
  }],
},`,
    },
    doc: '/plugins/ui',
  },
  {
    id: 'palette',
    name: 'Command palette & Actions',
    short: 'Actions',
    summary:
      'Write one typed Action. People find it in the command palette, agents call it as a tool, scripts run it from the CLI.',
    adds: [
      'An entry in the command palette, with your title and input form',
      'The same Action as an agent tool, a CLI command, over MCP and the SDK',
      'A confirmation step and Ask first / Allow settings, handled by Happier',
      'Row actions and buttons on your own pages, wired to the same Action',
    ],
    keys: ['actions', "placementBindings: ['commandPalette']", 'cli.path'],
    code: {
      title: 'definePlugin · one Action, every surface',
      text: `actions: {
  'cut-release': {
    title: 'Cut a release',
    cli: { path: ['release', 'cut'] },
    execution: { target: 'daemon' },
    placementBindings: ['commandPalette'],
    dangerLevel: 'safe',
    inputSchema, resultSchema,
    run: async (input) => cutRelease(input),
  },
},`,
    },
    doc: '/plugins/api/actions-tools-commands',
  },
  {
    id: 'session',
    name: 'Session pane & details',
    short: 'Session',
    summary:
      'Sit right next to the conversation: a tab beside the Session, a button in its header, a live section in its details.',
    adds: [
      'A tab in the Session sidebar, with an optional count badge',
      'Buttons in the Session header that open your view or run an Action',
      'A live section in Session details, fed by your Resource',
      'Desktop panes beside or below the transcript, and a section in the Work tab',
    ],
    keys: [
      "container: 'rightSidebarTab'",
      'sessionHeaderActions',
      'sessionInfoSections',
    ],
    code: {
      title: 'definePlugin · a tab and a header button',
      text: `ui: {
  views: [{
    id: 'deploy-status',
    title: 'Deploy',
    container: 'rightSidebarTab',
    target: { kind: 'session' },
    renderer: 'deploy-native',
  }],
},
sessionHeaderActions: {
  'open-deploy': {
    title: 'Open deploy status',
    command: { kind: 'openSurface', destination: 'deploy-status' },
  },
},`,
    },
    doc: '/plugins/ui',
  },
  {
    id: 'composer',
    name: 'Composer chips & attachments',
    short: 'Composer',
    summary:
      'Let people pull your data straight into a prompt, as an inline chip, a structured attachment or a toolbar control.',
    adds: [
      'Inline reference chips people search and insert as they type',
      'Structured attachments that ride along in the draft’s tray',
      'Toolbar controls, pinned or tucked into the + menu',
      'A region above or below the composer, or a badge in its status strip',
    ],
    keys: [
      'composer.references',
      'composer.attachments',
      'composer.controls',
      'composer.regions',
    ],
    code: {
      title: 'definePlugin · ticket chips in the composer',
      text: `composer: {
  references: {
    tickets: defineComposerReference({
      title: 'Tickets', icon: 'search', ...ticketSearch,
    }),
  },
  attachments: {
    ticket: defineComposerAttachment({
      title: 'Ticket', icon: 'file', cardinality: 'many',
      value: defineProtocolObject(
        { key: defineProtocolString() }, { policy: 'closed' },
      ),
    }),
  },
},`,
    },
    doc: '/plugins/guides/composer',
  },
  {
    id: 'widgets',
    name: 'Board & Home widgets',
    short: 'Widgets',
    summary:
      'Ship a live widget people can drop on Home, a Work Board or a Session Board, and resize to fit.',
    adds: [
      'Widgets on Home, personal Work Boards, Session Boards and the Companion',
      'Typed inputs, so two copies of one widget can show different things',
      'Small, medium and wide sizes that people step through',
      'Live updates pushed from your Resource, with no polling clock',
    ],
    keys: ["container: 'widget'", 'sizeDeclaration', 'resources'],
    code: {
      title: 'definePlugin · a resizable widget',
      text: `ui: {
  views: [{
    id: 'open-prs',
    title: 'Open PRs',
    container: 'widget',
    target: { kind: 'app' },
    renderer: 'open-prs-native',
    sizeDeclaration: {
      sizes: ['small', 'medium', 'wide'],
      defaultSize: 'medium',
    },
  }],
},`,
    },
    doc: '/plugins/ui#embedded-session-widgets',
  },
  {
    id: 'notch',
    name: 'Desktop notch & Companion',
    short: 'Notch',
    summary:
      'Reach people on the desktop without a window in the way: widgets in the Companion, compact cards built for the notch.',
    adds: [
      'Your widgets placed directly in the personal Companion',
      'Compact approval cards sized for the notch and popover rows',
      'Any of your views opened in its own desktop window',
      'Actions that open, pin or move the notch for the person',
    ],
    keys: [
      'ApprovalPrompt chrome="compact"',
      "presentation: 'window'",
      'desktop.notch.set',
    ],
    code: {
      title: 'plugin-ui · built for the notch',
      text: `// Open your page in its own desktop window
await hostApi.openSurface('releases', undefined, {
  presentation: 'window',
});

// A compact approval card that fits the notch
<ApprovalPrompt chrome="compact" tone="attention"
  title="Publish v2.4.0"
  footer={<DecisionButtons />} />`,
    },
    doc: '/plugins/ui/react-native',
  },
  {
    id: 'settings',
    name: 'Settings & admin panels',
    short: 'Settings',
    summary:
      'Typed settings with a form Happier draws for you: toggles, selects, secrets, status and buttons, no UI bundle required.',
    adds: [
      'A settings page Happier renders from your descriptors, accessible by default',
      'Account-wide settings with typed fields and defaults your handlers read',
      'Secret fields, status readouts and action buttons in the same form',
      'Machine pages and Services panels for admin and operator views',
    ],
    keys: ['settings', 'ui.settingsPages', "renderer kind: 'declarative'"],
    code: {
      title: 'plugin.json · a host-rendered settings page',
      text: `"settings": [{ "id": "preferences", "title": "Deploy defaults",
  "target": { "kind": "plugin" }, "scope": "account",
  "fields": [{ "id": "region", "title": "Region",
    "schema": { "type": "string" }, "default": "eu-west" }] }],
"ui": { "settingsPages": [{ "id": "settings", "title": "Deploy",
  "group": { "kind": "plugin", "localId": "deploy" },
  "renderer": "settings-form" }] }`,
    },
    doc: '/plugins/ui/settings-ui',
  },
];

// Decorative wireframe rows; widths in % so the shell scales with its container.
const rows = (ws) =>
  ws.map((w) => `<i class="xm__ln" style="--w:${w}%"></i>`).join('');

const hot = (id, cls, inner, tag) => {
  const r = REGIONS.find((x) => x.id === id);
  return `<button type="button" class="xm__hot ${cls}" data-xr="${id}" tabindex="-1" aria-label="${esc(r.name)}" aria-controls="xm-p-${id}">
    <span class="xm__wire" aria-hidden="true">${inner}</span>
    <span class="xm__tag" aria-hidden="true">${esc(tag || r.short)}</span>
  </button>`;
};

const shellHTML =
  () => `<div class="xm__shell" role="group" aria-label="Happier app, with the regions a plugin can extend">
  <div class="xm__chrome" aria-hidden="true"><i></i><i></i><i></i></div>
  ${hot('notch', 'xm__hot--notch', '<i class="xm__dot"></i><i class="xm__ln" style="--w:46%"></i><i class="xm__pill"></i>')}
  <div class="xm__body">
    <div class="xm__rail" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
    ${hot('settings', 'xm__hot--settings', '<i class="xm__gear"></i>')}
    ${hot('sidebar', 'xm__hot--sidebar', `<i class="xm__h"></i>${rows([82, 64, 74, 58])}<i class="xm__sep"></i>${rows([70, 52, 66])}<i class="xm__page"><b></b>${rows([60])}</i>`)}
    <div class="xm__main">
      ${hot('session', 'xm__hot--session', `<i class="xm__h"></i><span class="xm__msg">${rows([86, 72, 40])}</span><span class="xm__msg xm__msg--me">${rows([90, 54])}</span><span class="xm__msg">${rows([78, 64])}</span>`)}
      ${hot('composer', 'xm__hot--composer', '<i class="xm__ln" style="--w:44%"></i><span class="xm__chips"><i></i><i></i><i></i></span>')}
    </div>
    <div class="xm__aside">
      ${hot('session', 'xm__hot--details', `<span class="xm__tabs"><i></i><i></i><i></i></span>${rows([80, 62, 70, 48])}`, 'Details')}
      ${hot('widgets', 'xm__hot--widgets', '<span class="xm__wg"><i></i><i></i><i class="xm__wg--wide"></i></span>')}
    </div>
  </div>
  ${hot('palette', 'xm__hot--palette', `<i class="xm__search"></i>${rows([76, 58, 66])}`)}
</div>`;

const panelHTML = (
  r,
  i,
) => `<div class="xm__panel" role="tabpanel" id="xm-p-${r.id}" aria-labelledby="xm-t-${r.id}"${i === 0 ? ' data-on' : ' hidden'} data-xp="${r.id}">
  <p class="xm__eyebrow">What a plugin adds here</p>
  <h3>${esc(r.name)}</h3>
  <p class="xm__sum">${esc(r.summary)}</p>
  <ul class="xm__adds">${r.adds.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>
  <ul class="xm__keys" aria-label="Manifest keys">${r.keys.map((k) => `<li><code>${esc(k)}</code></li>`).join('')}</ul>
  <div class="ed-code xm__code"><div class="ed-code__bar"><span>${esc(r.code.title)}</span></div><pre><code>${esc(r.code.text)}</code></pre></div>
  <a class="xm__doc" href="${DOCS}${r.doc}" rel="noopener">Read the guide<span aria-hidden="true"> →</span></a>
</div>`;

const surfaceMapHTML = () => `<div class="xm" data-xm>
  <div class="xm__left">
    <div class="xm__stage">${shellHTML()}</div>
    <div class="xm__rail-tabs" role="tablist" aria-label="Regions of the Happier app">
      ${REGIONS.map(
        (r, i) =>
          `<button type="button" class="xm__chip" role="tab" id="xm-t-${r.id}" aria-controls="xm-p-${r.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-xt="${r.id}">${esc(r.name)}</button>`,
      ).join('')}
    </div>
    <p class="xm__hint">Hover or tap any region of the app.</p>
  </div>
  <div class="xm__right">${REGIONS.map(panelHTML).join('')}</div>
</div>`;

function mountSurfaceMap(sec) {
  const root = sec.querySelector('[data-xm]');
  if (!root) return;
  const ids = REGIONS.map((r) => r.id);
  const tabs = [...root.querySelectorAll('[data-xt]')];
  const panels = [...root.querySelectorAll('[data-xp]')];
  const hots = [...root.querySelectorAll('[data-xr]')];
  const shell = root.querySelector('.xm__shell');
  let pinned = ids[0];
  const show = (id) => {
    root.dataset.active = id;
    hots.forEach((h) => h.toggleAttribute('data-on', h.dataset.xr === id));
    tabs.forEach((t) => {
      const on = t.dataset.xt === id;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
    });
    panels.forEach((p) => {
      const on = p.dataset.xp === id;
      p.toggleAttribute('data-on', on);
      p.hidden = !on;
    });
  };
  const pin = (id, focus = false) => {
    pinned = id;
    show(id);
    if (focus)
      tabs.find((t) => t.dataset.xt === id)?.focus({ preventScroll: true });
  };
  const canHover = window.matchMedia(
    '(hover: hover) and (pointer: fine)',
  ).matches;
  hots.forEach((h) => {
    h.addEventListener('click', () => pin(h.dataset.xr));
    if (canHover) h.addEventListener('pointerenter', () => show(h.dataset.xr));
  });
  if (canHover) shell.addEventListener('pointerleave', () => show(pinned));
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => pin(t.dataset.xt));
    t.addEventListener('keydown', (e) => {
      const to = {
        ArrowRight: i + 1,
        ArrowDown: i + 1,
        ArrowLeft: i - 1,
        ArrowUp: i - 1,
        Home: 0,
        End: tabs.length - 1,
      }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      pin(ids[(to + ids.length) % ids.length], true);
    });
  });
  show(pinned);
}

/* ── 2. Contribution Families Explorer (#families) ────────────────────────────────────────────────────────────────── */
// Every key below is a real `definePlugin` / manifest contribution family (protocol catalog + contributions.mdx).
const GROUPS = [
  {
    id: 'agents',
    icon: 'agent',
    name: 'Agents & models',
    line: 'Bring a new coding agent or model source to every Session.',
    items: [
      [
        'Custom coding agents (ACP)',
        'agents',
        'Point Happier at any Agent Client Protocol binary. Declare the transport; Happier runs the Session.',
      ],
      [
        'Custom agent runtimes',
        'agents.<id>.factory',
        'Compose your own runtime when an agent needs its own rules before it opens.',
      ],
      [
        'Model providers',
        'providers',
        'Add a model source, with its catalog, connection details and sign-in, for every compatible agent.',
      ],
      [
        'Connected accounts',
        'connectedAccountDescriptors',
        'A service people sign in to once, with its own authentication modes.',
      ],
      [
        'Voice providers',
        'voiceProviders',
        'Conversation, speech-to-text and text-to-speech engines with typed settings.',
      ],
      [
        'Voice model packs',
        'voiceModelPacks',
        'Ready-made STT and TTS models and voices for the built-in engines.',
      ],
    ],
  },
  {
    id: 'tools',
    icon: 'bot',
    name: 'Skills, tools & Bots',
    line: 'Teach agents new tricks and package what works for others.',
    items: [
      [
        'Skills ($)',
        'skills',
        'Packaged, read-only skills that land in the Skills library and run with $name.',
      ],
      [
        'Bot templates',
        'botTemplates',
        'Reusable Bots as JSON releases: instructions, rules, skills and what they need.',
      ],
      [
        'MCP servers',
        'mcp.servers',
        'Hosted or managed MCP servers, delivered to the agents that should get them.',
      ],
      [
        'MCP discovery',
        'mcp.discoverySources',
        'Find MCP servers at runtime instead of listing them by hand.',
      ],
      [
        'Actions',
        'actions',
        'Typed operations for people, agents, the CLI, MCP and the SDK.',
      ],
      [
        'Search providers',
        'searchProviders',
        'Your results inside Happier’s universal Search.',
      ],
      [
        'Language servers',
        'languageServers',
        'Editor diagnostics and navigation for another language.',
      ],
    ],
  },
  {
    id: 'ui',
    icon: 'apps',
    name: 'Pages, widgets & UI',
    line: 'Draw inside the app, from one settings form to a full native page.',
    items: [
      [
        'Pages & panels',
        'ui.views',
        'Full pages, sidebar tabs and desktop panes for the app, Projects, Machines and Sessions.',
      ],
      [
        'Board & Home widgets',
        "container: 'widget'",
        'Resizable live widgets for Home, Work Boards, Session Boards and the Companion.',
      ],
      [
        'Settings pages',
        'ui.settingsPages',
        'Host-rendered forms from typed descriptors, with no UI bundle to ship.',
      ],
      [
        'Composer',
        'composer',
        'Reference chips, attachments, toolbar controls and regions around the prompt.',
      ],
      [
        'Session header buttons',
        'sessionHeaderActions',
        'One-tap buttons in the Session header.',
      ],
      [
        'Session details sections',
        'sessionInfoSections',
        'A live section in Session details, fed by your Resource.',
      ],
      [
        'Content viewers',
        'openableContentViewers',
        'Open a file type or link in your own viewer.',
      ],
      [
        'List columns',
        'ui.listExtensions',
        'Extra columns and row details on built-in lists, like Services.',
      ],
      [
        'Drag & drop',
        'dragSources · dropTargets',
        'Let people drag your items onto Sessions, Boards and more.',
      ],
      [
        'Themes & sounds',
        'themes · sounds',
        'Portable theme packs and sounds, with no code to run.',
      ],
    ],
  },
  {
    id: 'automation',
    icon: 'workflow',
    name: 'Workflows & triggers',
    line: 'Start work from the outside world and ship ready-made Workflows.',
    items: [
      [
        'Workflow definitions',
        'workflows',
        'Ready-made Workflows people find under From plugins.',
      ],
      [
        'Webhooks',
        'webhooks',
        'Verified deliveries from GitHub and others, routed to one of your Actions.',
      ],
      [
        'Automation events',
        'events',
        'Your own event types that Automations can trigger on.',
      ],
      [
        'Automation subjects',
        'subjectKinds',
        'Let people pick your resources, like a board or a queue, inside an Automation.',
      ],
      [
        'Background services',
        'backgroundServices',
        'Long-running daemon work that starts and stops with its Machine role.',
      ],
      ['Hooks', 'hooks', 'Run code at the host’s extension points.'],
    ],
  },
  {
    id: 'machines',
    icon: 'machines',
    name: 'Machines & sandboxes',
    line: 'Provision, reach and set up the computers agents run on.',
    items: [
      [
        'Machine & sandbox provisioners',
        'machineProvisioners',
        'Create or attach cloud machines and sandboxes through the managed flow.',
      ],
      [
        'Access providers',
        'accessProviders',
        'How Happier reaches a Machine on your network.',
      ],
      [
        'Machine roles',
        'machineRoles',
        'A role owners switch on per Machine, with the services that belong to it.',
      ],
      [
        'Machine recipes',
        'machineRecipes',
        'Typed setup steps that prepare a Machine.',
      ],
      [
        'Setup presets',
        'machineSetupPresets',
        'Reusable Machine setup people apply in one step.',
      ],
      [
        'Managed dependencies',
        'managedDependencies',
        'Tools and runtimes Happier installs, validates and updates for you.',
      ],
      [
        'Project adapters',
        'projectNativeAdapters',
        'Detect a project’s commands, environments and running services.',
      ],
    ],
  },
  {
    id: 'ship',
    icon: 'rocket',
    name: 'Deploy, data & ops',
    line: 'Plug in where code ships, where data lives and how it’s watched.',
    items: [
      [
        'Deployment & server targets',
        'deploymentTargets',
        'New places to deploy apps and managed data, with their own setup.',
      ],
      [
        'Database engines',
        'databaseEngines',
        'Another engine for the Database Workbench.',
      ],
      [
        'Monitoring checks',
        'healthCheckKinds',
        'Health checks that return one canonical result Happier can show and alert on.',
      ],
      [
        'Secret providers',
        'secretSources',
        'Read, list and store Saved Secrets in an external vault.',
      ],
      [
        'Storage & backups',
        'backupDestinations',
        'Somewhere new for restic backups to land.',
      ],
      [
        'Git forges',
        'scmHostingProviders',
        'Pull requests, reviews and checks from another hosting service.',
      ],
      [
        'Source control',
        'scmBackends',
        'Local repository and working-tree support for another system.',
      ],
    ],
  },
  {
    id: 'channels',
    icon: 'channels',
    name: 'Channels & delivery',
    line: 'Carry conversations and alerts to wherever your team already talks.',
    items: [
      [
        'Channel providers',
        'happier.channels/providers',
        'Connect another chat service to Sessions, Discussions and Workflows.',
      ],
      [
        'Email transports',
        'cross-plugin contribution',
        'Another way to send and receive email for the Email channel.',
      ],
      [
        'Notification channels',
        'notificationChannels',
        'Deliver Happier notifications somewhere new.',
      ],
      [
        'Cross-plugin contribution points',
        'pluginContributionPoints',
        'Open your own plugin up so others can extend it.',
      ],
    ],
  },
  {
    id: 'store',
    icon: 'cube',
    name: 'Store & catalogs',
    line: 'Feed the Store and keep plugin data in sync across devices.',
    items: [
      [
        'Store item kinds',
        'storeKinds',
        'A new kind of thing in the Store, with your own browse and install flow.',
      ],
      [
        'Registry sources',
        'registrySources',
        'Catalogs that sit beside the built-in sources.',
      ],
      [
        'Account collections',
        'accountCollections',
        'Plugin data that follows the Account across every device.',
      ],
      [
        'Settings',
        'settings',
        'Typed settings your handlers read at the moment they run.',
      ],
    ],
  },
];

const FAMILY_TOTAL = GROUPS.reduce((n, g) => n + g.items.length, 0);

const familiesHTML = () => `<div class="xf" data-xf>
  <div class="xf__rail" role="tablist" aria-label="Contribution family groups">
    ${GROUPS.map(
      (
        g,
        i,
      ) => `<button type="button" class="xf__tab" role="tab" id="xf-t-${g.id}" aria-controls="xf-p-${g.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-xfi="${i}">
      ${dotIcon(g.icon, 20)}<span class="xf__tab-txt"><b>${esc(g.name)}</b><i class="tnum">${g.items.length}</i></span>
    </button>`,
    ).join('')}
  </div>
  <div class="xf__stage">
    ${GROUPS.map(
      (
        g,
        i,
      ) => `<div class="xf__panel" role="tabpanel" id="xf-p-${g.id}" aria-labelledby="xf-t-${g.id}"${i === 0 ? ' data-on' : ' hidden'} data-xfp="${i}">
      <p class="xf__line">${esc(g.line)}</p>
      <ul class="xf__grid">${g.items
        .map(
          ([name, key, text]) =>
            `<li class="xf__card ed-glass"><h3>${esc(name)}</h3><code>${esc(key)}</code><p>${esc(text)}</p></li>`,
        )
        .join('')}</ul>
    </div>`,
    ).join('')}
  </div>
</div>`;

function mountFamilies(sec) {
  paintIcons(sec);
  const tabs = [...sec.querySelectorAll('[data-xfi]')];
  const panels = [...sec.querySelectorAll('[data-xfp]')];
  const select = (idx, focus = false) => {
    const cur = (idx + tabs.length) % tabs.length;
    tabs.forEach((t, k) => {
      t.setAttribute('aria-selected', String(k === cur));
      t.tabIndex = k === cur ? 0 : -1;
    });
    panels.forEach((p, k) => {
      p.toggleAttribute('data-on', k === cur);
      p.hidden = k !== cur;
    });
    if (focus) tabs[cur].focus({ preventScroll: true });
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(i));
    t.addEventListener('keydown', (e) => {
      const to = {
        ArrowRight: i + 1,
        ArrowDown: i + 1,
        ArrowLeft: i - 1,
        ArrowUp: i - 1,
        Home: 0,
        End: tabs.length - 1,
      }[e.key];
      if (to !== undefined) {
        e.preventDefault();
        select(to, true);
      }
    });
  });
}

/* ── 3. The spectrum: from a 10-line Skill to a full plugin (#spectrum) ───────────────────────────────────────────── */
const RUNGS = [
  {
    step: '1',
    name: 'A Skill',
    effort: 'Minutes · a Markdown file',
    text: 'Write instructions once and call them with <code>$release-notes</code> in any agent. Add scripts when you need them.',
    code: {
      title: 'skills/release-notes/SKILL.md',
      text: `---
name: release-notes
description: Draft release notes from merged PRs.
---
List the pull requests merged since the last tag.
Group them by area, one line each, in plain words.
Never publish; leave the draft for review.`,
    },
  },
  {
    step: '2',
    name: 'A Bot template',
    effort: 'An afternoon · one JSON release',
    text: 'Package a whole Bot, with its identity, instructions, rules, skills and the software, sign-ins and MCP servers it needs, so others get their own copy.',
    code: {
      title: 'templates/release-captain.json',
      text: `{
  "v": 1,
  "version": "1.2.0",
  "releasedAtMs": 1764288000000,
  "changelog": "Adds the prerelease check.",
  "content": { … }
}`,
    },
  },
  {
    step: '3',
    name: 'A declared agent',
    effort: 'A day · data, no runtime code',
    text: 'Bring any ACP coding agent. Name its binary and options; Happier opens the Session, approvals and transcript.',
    code: {
      title: 'definePlugin · an ACP agent',
      text: `agents: {
  acme: { declaration: {
    title: 'Acme Agent',
    primary: 'sessions',
    runtime: {
      kind: 'acp',
      transport: { kind: 'stdio',
        executable: { kind: 'systemTool', id: 'acme' },
        args: ['acp'] },
      definition: { mcp: { policy: 'pass_through' } },
    },
  } },
},`,
    },
  },
  {
    step: '4',
    name: 'A full plugin',
    effort: 'Your product · TypeScript',
    text: 'Custom agent, typed Actions, native pages and widgets, background services: the same SDK every built-in plugin uses.',
    code: {
      title: 'src/index.ts',
      text: `export const { manifest, activate } = definePlugin({
  id: 'com.acme.release',
  version: '1.0.0',
  entrypoints: { daemon: './dist/index.js' },
  agents: { release: releaseAgent },
  actions: { 'cut-release': cutRelease },
  skills: { notes: { directory: 'skills/release-notes' } },
  ui: { views: [releasesPage, openPrsWidget], renderers },
});`,
    },
  },
];

const spectrumHTML = () => `<div class="xs" data-quiet>
  <ol class="xs__rungs">${RUNGS.map(
    (r) => `<li class="xs__rung">
      <div class="xs__head"><span class="xs__n tnum" aria-hidden="true">${r.step}</span><div><h3>${esc(r.name)}</h3><p class="xs__effort">${esc(r.effort)}</p></div></div>
      <p class="xs__text">${r.text}</p>
      <div class="ed-code xs__code"><div class="ed-code__bar"><span>${esc(r.code.title)}</span></div><pre><code>${esc(r.code.text)}</code></pre></div>
    </li>`,
  ).join('')}</ol>
  <div class="xs__foot">
    <p><code>happier plugins create</code> scaffolds a plugin; <code>happier plugins dev</code> hot-reloads it on your daemon while you work.</p>
    <p class="xs__links"><a href="/features/plugins">Install from the Store →</a><a href="/features/cli-sdk">Script Happier from outside →</a><a href="${DOCS}/plugins/quickstart" rel="noopener">Plugin quickstart →</a></p>
  </div>
</div>`;

export default {
  docs: `${DOCS}/plugins`,

  hero: {
    layout: 'center',
    title: 'Make Happier yours. Every surface, every step.',
    lede: 'Add a coding agent, a page in the sidebar, a widget on Home, a chip in the composer or a new place to deploy, on the same public SDK behind every built-in plugin. Start with a 10-line Skill and grow into a full plugin.',
    desk: {
      ...SESSION_VIEW,
      alt: 'Happier desktop app with the sidebar, a Session transcript, the composer and the details rail, every region a plugin can extend.',
    },
    cap: 'Sidebar, Session, composer and details: every region here takes plugin contributions.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    /* 1. Interactive UI Surface Extension Map */
    {
      type: 'custom',
      id: 'surface-map',
      eyebrow: 'Where plugins go',
      title: 'Point at any part of the app. See what you can add there.',
      lede: 'Seven regions of Happier take plugin contributions. Pick one to see what it holds in plain words, and the few lines that put it there.',
      html: surfaceMapHTML(),
      mount: mountSurfaceMap,
    },

    /* 2. Contribution Families Explorer */
    {
      type: 'custom',
      id: 'families',
      eyebrow: 'What a plugin can add',
      title: 'One manifest. Agents, tools, UI, machines, deploys and more.',
      lede: `${FAMILY_TOTAL} contribution families on this page, in eight groups. A plugin declares only the ones it needs; Happier reads the manifest before any code runs.`,
      html: familiesHTML(),
      mount: mountFamilies,
    },

    /* 3. The spectrum */
    {
      type: 'custom',
      id: 'spectrum',
      eyebrow: 'Start small',
      title: 'From a 10-line Skill to a full plugin',
      lede: 'Each step reaches further into Happier. None of them asks you to throw the last one away.',
      html: spectrumHTML(),
    },

    /* 4. Spotlights (label only) */
    {
      type: 'spotlights',
      id: 'in-the-app',
      label: 'What extensions look like in the app',
      items: [
        {
          id: 'spot-bots',
          flip: false,
          eyebrow: 'Bot templates',
          title: 'Share a Bot, not your private setup',
          text: 'Turn a Bot that works into a template. You choose which memory rules and skills travel; the person who copies it brings their own software, accounts and machines.',
          points: [
            'Publish as a JSON release with a version and a changelog',
            'Ship several templates from one plugin with <code>botTemplates</code>',
            'Previewing a template runs no plugin code',
          ],
          pic: {
            ...BOTS,
            alt: 'The Bot template draft for Release captain: its instructions, the memory rules you choose one by one, what a copy gets and what is left out, with Publish and Share.',
          },
          cap: 'A Bot template draft: what travels, what stays private, and Publish.',
        },
        {
          id: 'spot-mcp',
          flip: true,
          eyebrow: 'MCP and skills',
          title: 'Give every agent the same tools',
          text: 'A plugin can bring MCP servers and skills along with it. They show up beside the ones people added by hand, on every machine the plugin reaches.',
          points: [
            'Hosted or managed MCP servers with <code>mcp.servers</code>',
            'Read-only skills in the Skills library with <code>skills</code>',
            'Agents get them through the same reach rules as everything else',
          ],
          pic: {
            ...MCP,
            alt: 'MCP servers: servers in use, one added by the PostHog plugin under From plugins, and the built-in Happier server, beside a map of what reaches every machine.',
          },
          cap: 'A server a plugin brought sits under From plugins, beside the ones added by hand.',
        },
        {
          id: 'spot-themes',
          flip: false,
          eyebrow: 'Themes',
          title: 'Restyle the whole app with data alone',
          text: 'A theme pack is a plugin with no code at all. Its themes appear in the library labelled with your plugin; anyone can duplicate one and make it their own.',
          points: [
            'Light and dark themes as separate entries in one pack',
            'Nothing to switch on: declare them and they appear',
            'Removing the plugin falls back to the base theme cleanly',
          ],
          pic: {
            ...THEMES,
            alt: 'Theme library with light and dark mode choices such as Crisp, Paper, Catppuccin and Tokyo Night.',
          },
          cap: 'The theme library, where plugin theme packs sit beside the built-ins.',
        },
        {
          id: 'spot-databases',
          flip: true,
          eyebrow: 'Databases',
          title: 'Bring your own database host to the Workbench',
          text: 'A plugin can add a hosted database to Happier’s Database Workbench. It lists the databases under an Environment you linked, opens only the one you pick with read or write access, and says which operations work there, so the Workbench can show why one is not available. Insight sources can add their own findings too. <a class="ed-inline-link" href="/features/databases">The Database Workbench →</a>',
          points: [
            'Connection details and provider keys never appear in what the plugin returns',
            'Browse, run SQL and stage edits where the engine and connection allow them',
            'Sits next to the built-in PostgreSQL 14–18, MySQL 8.0/8.4 and SQLite connections',
          ],
          code: {
            title: 'deploymentTargets · a managed database',
            html: `<span class="c-dim">// Describe a database the host found under a linked Environment</span>
DatabaseDescriptorV1Schema.parse({
  target,
  label: target.database,
  engine: <span class="c-sun">'postgresql'</span>,
  origin: { label: <span class="c-sun">'Acme database'</span> },
  placement,
  capabilities: [{ operation: <span class="c-sun">'statement.run'</span>, available: true }],
});`,
          },
          cap: 'A plugin describes the database and what can run on it; the Workbench does the rest.',
        },
      ],
    },

    /* 5. FAQ */
    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'Questions',
      title: 'Questions about building on Happier',
      items: [
        [
          'Do I need a plugin to extend Happier?',
          'No. A <code>$</code> Skill is a Markdown file, and a Bot template is one JSON release. Reach for a plugin when you want a new agent, typed Actions, your own pages and widgets, or a new provider.',
        ],
        [
          'Is this the same SDK the built-in plugins use?',
          'Yes. Built-in agents, model providers, channels, Database Workbench, Telemetry and cloud provisioners are all written with <code>definePlugin(...)</code> on <code>@happier-dev/plugin-sdk</code>. Installed plugins get the same host capabilities.',
        ],
        [
          'Which UI technology do I write?',
          'Pick the lightest that fits: forms Happier draws from your descriptors, native React components from <code>@happier-dev/plugin-ui</code>, or a packaged web page in its own frame.',
        ],
        [
          'Are plugins sandboxed?',
          'No. Plugins are trusted code. Happier reads the manifest before anything runs, shows who published it and what it can access, and asks again when an update widens that access. See <a href="/features/plugins">Plugins, MCP &amp; Skills</a> for how installing works.',
        ],
        [
          'Can I drive Happier from my own app instead?',
          'Yes. That is the outside view of the same Actions. The CLI, the HTTP API and <code>@happier-dev/sdk</code> are covered on <a href="/features/cli-sdk">CLI, API &amp; SDK</a>.',
        ],
        [
          'Can I put a Happier session inside my own app?',
          'Yes. Embed a real conversation, with its composer and approvals, in a trusted host app. Your backend issues a short-lived token for it, and you choose which sites may frame it. See <a href="https://docs.happier.dev/extending/embed">Embed sessions in your app</a>.',
        ],
        [
          'Can I build one today?',
          'Yes. Scaffold, run and package plugins locally with <code>happier plugins create</code>, <code>dev</code> and <code>pack</code>, then share them with your team. The SDK is a developer preview: each installed SDK lists which parts are available, so check that before you rely on a newer one. Publishing to the Store follows once the public SDK packages are released.',
        ],
      ],
    },
  ],

  close: {
    title: 'Build the Happier you want.',
    text: 'Start with a Skill this afternoon. Ship a full plugin when you’re ready, on the same SDK as everything built in.',
    gaTitle: 'Build the Happier you want.',
    gaText:
      'Start with a Skill this afternoon. Ship a full plugin when you’re ready, on the same SDK as everything built in.',
  },
};
