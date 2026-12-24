/**
 * Generates the /features/actions data from the app's own owners, so the page never carries a hand-copied
 * snapshot of the Action registry or the keyboard shortcuts:
 *
 *   - Actions:   `listActionSpecs()` (packages/protocol/src/actions/actionSpecs.ts). Titles, descriptions,
 *                surfaces and input fields come from each spec; default approvals come from the approval-policy
 *                owner (`isApprovalRequiredByActionsSettings` with no saved Settings, per surface, and
 *                `hasInputDependentAgentApprovalDefaultV1`), never from a re-derived predicate.
 *   - Shortcuts: `defaultKeyboardCommands` (apps/ui/sources/keyboard/commands.ts), labelled by the app's own
 *                `formatKeybindingLabel`, titled by the English translations the app shows in Settings.
 *   - Settings:  the Settings → Actions mode labels and per-surface target titles (English translations).
 *
 *   - Bundled plugins: the CLI's published manifest locator registry, also used by the bundled-plugin docs.
 *
 * Output (committed, rewritten only when their bytes change):
 *   src/r11/generated/actions-catalog.js          counts, areas, featured entries, settings copy, shortcuts
 *   src/r11/generated/actions-catalog-entries.js  every Action, loaded by the page on demand (code-split)
 *   src/r11/generated/bundled-plugins.ts          bundled plugin count
 *
 * Run: pnpm run generate:actions        (writes)
 *      pnpm run check:actions           (exits 1 when the committed files are stale)
 *
 * It loads TypeScript sources through the repository source runtime, so it runs with
 * `--conditions=happier-source --import ../../packages/cli-common/registerSourceRuntime.mjs` (see package.json).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { withIndexedBundledDeclaration } from '../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { writeChangedFileSync } from './writeChangedFile.mjs';

const websiteRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const OUT_SUMMARY = `${websiteRoot}src/r11/generated/actions-catalog.js`;
const OUT_ENTRIES = `${websiteRoot}src/r11/generated/actions-catalog-entries.js`;
const OUT_BUNDLED_PLUGINS = `${websiteRoot}src/r11/generated/bundled-plugins.ts`;
const BUNDLED_PLUGIN_REGISTRY =
  'apps/cli/src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts';

/* ═══ Editorial grouping (website-owned presentation, never a copy of registry facts) ═══ */

// Areas group Action id families for browsing. A family missing here lands in `app` and is reported, so a new
// family is visible on the next run instead of silently mis-filed.
const AREAS = [
  [
    'sessions',
    'Sessions & subagents',
    [
      'session',
      'sessions',
      'subagents',
      'memory',
      'inbox',
      'wait',
      'transcript',
      'follow',
      'discussion',
      'tasks',
      'execution',
      'composer',
      'prompts',
      'prompt_doc',
      'prompt_bundle',
      'prompt_registry',
      'peerMediation',
      'paths',
    ],
  ],
  [
    'workflows',
    'Workflows & automations',
    [
      'workflow',
      'automation',
      'growth',
      'action',
      'actions',
      'notifications',
      'webhooks',
      'skills',
      'boards',
      'reports',
      'template',
      'collection',
      'dataViews',
    ],
  ],
  [
    'code',
    'Code, files & reviews',
    [
      'scm',
      'review',
      'reviews',
      'code',
      'workspace',
      'files',
      'file',
      'artifact',
      'doc',
      'projects',
      'repository',
      'github',
      'search',
      'links',
    ],
  ],
  [
    'machines',
    'Machines & deployments',
    [
      'machines',
      'deployments',
      'localServices',
      'remote_hosts',
      'daemon',
      'updates',
      'devices',
      'home',
      'homes',
      'servers',
      'policy',
      'storage',
      'relay',
      'diagnostics',
    ],
  ],
  [
    'computer',
    'Computer use & browser',
    [
      'computer',
      'browser',
      'screenCapture',
      'desktop',
      'capture',
      'media',
      'clipboard',
    ],
  ],
  [
    'teams',
    'Teams, access & approvals',
    [
      'teams',
      'roles',
      'secrets',
      'approval',
      'account',
      'usage',
      'identity',
      'billing',
      'plans',
      'friends',
      'supporter',
      'operator',
    ],
  ],
  [
    'agents',
    'Agents, providers & plugins',
    [
      'plugins',
      'plugin',
      'mcp',
      'tools',
      'providers',
      'connectedServices',
      'launch_profiles',
      'crews',
      'agents',
      'models',
      'registries',
      'store',
      'community',
    ],
  ],
  [
    'app',
    'App, voice & settings',
    [
      'ui',
      'settings',
      'appearance',
      'widgets',
      'app',
      'bugreport',
      'pet',
      'voice_agent',
      'shell',
    ],
  ],
];

// The first screenful of the catalog (server-rendered) and the Actions other sections spotlight. Ids only:
// every fact about them is read from the registry, and a removed id fails generation.
const FEATURED_IDS = [
  'session.spawn_new',
  'scm.commit.create',
  'scm.pullRequest.openOrReuse',
  'deployments.backups.restore',
  'workflow.run.start',
  'subagents.delegate.start',
  'machines.services.control',
  'session.public_link.create',
  'notifications.notify_me',
  'review.start',
  'computer.input',
  'browser.navigate',
  'teams.members.add',
  'secrets.shared.create',
  'plugins.install',
  'mcp.servers.create',
  'settings.set',
  'account.apiTokens.create',
  'machines.terminal.open',
  'session.message.send',
];

// The hero palette searches the real registry for this query.
const HERO_QUERY = 'deploy';

const SURFACES = ['ui', 'agent', 'mcp', 'cli', 'voice', 'api', 'plugin'];
const SETTINGS_TARGETS = ['agent', 'mcp', 'cli', 'voice', 'api'];
const MAX_INPUTS = 8;

/* ═══ Load the owners ═══ */

async function loadOwners() {
  if (
    !process.execArgv.some((a) => a.includes('happier-source')) &&
    !process.env.NODE_OPTIONS?.includes('happier-source')
  ) {
    throw new Error(
      'generate-actions-catalog must run under the source runtime: use `pnpm run generate:actions`.',
    );
  }
  const ui = (rel) => pathToFileURL(`${repoRoot}apps/ui/sources/${rel}`).href;
  const [actions, policy, commands, bindings, groups, translations] = await Promise.all(
    [
      import('@happier-dev/protocol/actions'),
      import('@happier-dev/protocol/actions/actionApprovalPolicy'),
      import(ui('keyboard/commands.ts')),
      import(ui('keyboard/bindings.ts')),
      import(ui('keyboard/commandGroups.ts')),
      import(ui('text/translations/en.ts')),
    ],
  );
  return { actions, policy, commands, bindings, groups, en: translations.en };
}

/* ═══ Actions ═══ */

const oneLine = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();

// Spec descriptions often continue with agent-facing usage notes ("Discover … with …list, then …"). The page
// shows the opening sentence, capped at a word boundary, which is the part written for people.
const SUMMARY_CHARS = 180;
function summaryOf(description) {
  const text = oneLine(description);
  const first = /^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text;
  if (first.length <= SUMMARY_CHARS) return first;
  return `${first.slice(0, first.lastIndexOf(' ', SUMMARY_CHARS - 1))}…`;
}

// The agent-surface answer comes from the approval owner (`isApprovalRequiredByActionsSettings` with no saved
// Settings), which also covers the person-class and danger floors; the flavour only picks the explanation.
let noSettings;
function tierOf(spec, { actions, policy }) {
  noSettings ??= actions.ActionsSettingsV1Schema.parse({ v: 1 });
  if (actions.isApprovalRequiredByActionsSettings(spec.id, noSettings, { surface: 'agent' })) {
    const flavour = spec.approvalPolicy?.agentDefault;
    if (flavour === 'egress' || flavour === 'authority') return flavour;
    return spec.requiredAuthority === 'present_user' ? 'person' : 'ask';
  }
  if (policy.hasInputDependentAgentApprovalDefaultV1(spec.id, { surface: 'agent' })) return 'some';
  return 'allowed';
}

const isAskTier = (tier) => tier !== 'allowed' && tier !== 'some';

function inputsOf(spec) {
  const fields = spec.inputHints?.fields;
  if (Array.isArray(fields) && fields.length) {
    return fields
      .filter((f) => f && !f.hidden && typeof f.title === 'string')
      .slice(0, MAX_INPUTS)
      .map((f) => [oneLine(f.title), f.required === true ? 1 : 0]);
  }
  const shape = spec.inputSchema?.def?.shape;
  if (!shape || typeof shape !== 'object') return [];
  return Object.entries(shape)
    .slice(0, MAX_INPUTS)
    .map(([k, v]) => [
      k,
      v?.def?.type === 'optional' || v?.def?.type === 'default' ? 0 : 1,
    ]);
}

function buildActions(owners) {
  const specs = owners.actions.listActionSpecs();
  const familyArea = new Map(
    AREAS.flatMap(([id, , families]) => families.map((f) => [f, id])),
  );
  const unmapped = new Map();
  const entries = specs
    .map((spec) => {
      const family = spec.id.split('.')[0];
      let area = familyArea.get(family);
      if (!area) {
        area = 'app';
        unmapped.set(family, (unmapped.get(family) ?? 0) + 1);
      }
      return {
        id: spec.id,
        title: oneLine(spec.title),
        description: summaryOf(spec.description),
        tier: tierOf(spec, owners),
        surfaces: SURFACES.map((s) =>
          spec.surfaces?.[s] === true ? '1' : '0',
        ).join(''),
        area,
        family,
        inputs: inputsOf(spec),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  const surfaceCounts = Object.fromEntries(
    SURFACES.map((s, i) => [
      s,
      entries.filter((e) => e.surfaces[i] === '1').length,
    ]),
  );
  const tierCounts = { allowed: 0, ask: 0, some: 0 };
  for (const e of entries) tierCounts[isAskTier(e.tier) ? 'ask' : e.tier] += 1;
  const familyCounts = new Map();
  for (const e of entries)
    familyCounts.set(e.family, (familyCounts.get(e.family) ?? 0) + 1);
  const families = [...familyCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([family, n]) => [
      family,
      n,
      entries.find((e) => e.family === family).area,
    ]);
  const areas = AREAS.map(([id, label]) => ({
    id,
    label,
    n: entries.filter((e) => e.area === id).length,
  }));

  const byId = new Map(entries.map((e) => [e.id, e]));
  const missing = FEATURED_IDS.filter((id) => !byId.has(id));
  if (missing.length)
    throw new Error(
      `Featured Action ids no longer exist in the registry: ${missing.join(', ')}`,
    );
  const featured = FEATURED_IDS.map((id) => byId.get(id));
  // Per-surface default with no Settings saved, answered by the approval owner for each surface the Action is on.
  noSettings ??= owners.actions.ActionsSettingsV1Schema.parse({ v: 1 });
  const featuredDefaults = Object.fromEntries(
    featured.map((e) => [
      e.id,
      Object.fromEntries(
        [...SETTINGS_TARGETS, 'plugin'].map((surface) => [
          surface,
          e.surfaces[SURFACES.indexOf(surface)] !== '1'
            ? null
            : owners.actions.isApprovalRequiredByActionsSettings(e.id, noSettings, { surface, ...(surface === 'cli' ? { authority: 'present_user' } : {}) })
              ? 'ask'
              : 'allowed',
        ]),
      ),
    ]),
  );

  const heroMatches = entries
    .filter(
      (e) =>
        e.surfaces[0] === '1' &&
        `${e.title} ${e.id}`.toLowerCase().includes(HERO_QUERY),
    )
    .sort(
      (a, b) =>
        a.id.split('.').length - b.id.split('.').length ||
        a.id.localeCompare(b.id),
    )
    .slice(0, 5);
  // Counted with the same fields the page's catalog search reads, so the hero and the catalog agree.
  const heroTotal = entries.filter((e) =>
    `${e.title} ${e.id} ${e.description} ${e.inputs.map((f) => f[0]).join(' ')}`
      .toLowerCase()
      .includes(HERO_QUERY),
  ).length;

  return {
    entries,
    surfaceCounts,
    tierCounts,
    families,
    areas,
    featured,
    featuredDefaults,
    hero: { query: HERO_QUERY, total: heroTotal, matches: heroMatches },
    unmapped,
  };
}

/* ═══ Keyboard ═══ */

// The desktop app runs the web surface in the desktop host; in a browser tab the app uses the browser host's
// bindings instead. Availability mirrors apps/ui/sources/keyboard/runtime.ts `getKeybindingAvailabilityFailure`
// (platform, blocked surface and web host), which can't be imported here because it loads React Native.
function bindingFor(command, platform, webHost, parseKeybindingRule) {
  const rules =
    command.defaultBindings ??
    (command.defaultBinding ? [command.defaultBinding] : []);
  return rules.find((rule) => {
    const p = parseKeybindingRule(rule);
    if (
      p.platforms &&
      !p.platforms.includes(platform) &&
      !p.platforms.includes('web')
    )
      return false;
    if (p.blockedSurfaces?.includes('web')) return false;
    if (p.webHost && p.webHost !== webHost) return false;
    return true;
  });
}

function keyOf(rule, platform, { parseKeybindingRule, formatKeybindingLabel }) {
  if (!rule) return null;
  const p = parseKeybindingRule(rule);
  const k = { label: formatKeybindingLabel(p, platform) };
  for (const f of ['mod', 'ctrl', 'meta', 'alt', 'shift']) if (p[f]) k[f] = 1;
  if (p.key !== undefined) k.key = String(p.key);
  if (p.code !== undefined) k.code = String(p.code);
  return k;
}

const sameKey = (a, b) => (a?.label ?? null) === (b?.label ?? null);

// Grouped exactly as Settings → Keyboard shortcuts groups them (apps/ui/sources/keyboard/commandGroups.ts), so a
// command the app binds tomorrow appears here on the next run under the app's own heading.
function buildKeyboard({ commands, bindings, groups: appGroups, en }) {
  const t = (key) => key.split('.').reduce((o, p) => o?.[p], en);
  const all = commands.defaultKeyboardCommands;
  const row = (c) => {
    const title = c.settingsTitle ?? t(c.settingsTitleKey);
    if (typeof title !== 'string')
      throw new Error(
        `Keyboard command ${c.id} has no English title (${c.settingsTitleKey})`,
      );
    const keys = {};
    for (const [os, platform] of [
      ['mac', 'macos'],
      ['pc', 'windows'],
    ]) {
      const desktop = keyOf(
        bindingFor(c, platform, 'desktop', bindings.parseKeybindingRule),
        platform,
        bindings,
      );
      const browser = keyOf(
        bindingFor(c, platform, 'browser', bindings.parseKeybindingRule),
        platform,
        bindings,
      );
      keys[os] = {
        desktop,
        browser: sameKey(desktop, browser) ? undefined : browser,
      };
    }
    return { id: c.id, title, keys };
  };
  const bound = all.filter((c) => {
    const r = row(c);
    return r.keys.mac.desktop || r.keys.pc.desktop;
  });
  const used = new Set();
  const groups = appGroups.KEYBOARD_SHORTCUT_COMMAND_GROUP_ORDER.map((id) => {
    const label = t(appGroups.KEYBOARD_COMMAND_GROUP_TITLE_KEYS[id]);
    if (typeof label !== 'string')
      throw new Error(`Keyboard group ${id} has no English title`);
    const rows = [];
    const series = new Map();
    for (const c of bound) {
      if (used.has(c.id) || appGroups.resolveKeyboardShortcutCommandGroupId(c.id) !== id) continue;
      used.add(c.id);
      const r = row(c);
      const m = /^(.*\D)(\d)$/.exec(c.id);
      if (m) {
        // `…select1` … `…select9`: one row whose key shows the range.
        const s = series.get(m[1]);
        if (s) {
          s.last = r;
          continue;
        }
        const entry = { ...r, series: true, first: r };
        series.set(m[1], entry);
        rows.push(entry);
        continue;
      }
      rows.push(r);
    }
    for (const s of series.values()) {
      const n = s.last ?? s.first;
      s.id = s.first.id;
      s.title = s.first.title.replace(/\s*1$/, '').replace(/ 1\b/, '') + ' 1–9';
      for (const os of ['mac', 'pc']) {
        for (const host of ['desktop', 'browser']) {
          const a = s.first.keys[os][host];
          const b = n.keys[os][host];
          if (a && b) a.range = b.label.replace(/^.*\+/, '');
        }
      }
      s.keys = s.first.keys;
      delete s.first;
      delete s.last;
      delete s.series;
    }
    return { id, label, rows };
  }).filter((g) => g.rows.length > 0);
  return { total: all.length, bound: bound.length, groups };
}

/* ═══ Settings → Actions copy ═══ */

function buildSettings({ en }) {
  const sa = en.settingsActions;
  const pr = en.workflows.triggers.guided.profile;
  const profilePage = en.approvalProfilePage;
  const st = sa.status ?? {};
  const need = (v, what) => {
    if (typeof v !== 'string') throw new Error(`Settings → Actions copy missing: ${what}`);
    return v;
  };
  const call = (f, args, what) => need(typeof f === 'function' ? f(args) : f, what);
  return {
    page: {
      description: need(en.settings.actionsSubtitle, 'settings.actionsSubtitle'),
      search: need(sa.searchPlaceholder, 'settingsActions.searchPlaceholder'),
      approvalHelp: need(sa.approvalHelpBody, 'settingsActions.approvalHelpBody'),
    },
    profiles: {
      title: need(pr.sectionTitle, 'profile.sectionTitle'),
      description: need(profilePage.sectionDescription, 'approvalProfilePage.sectionDescription'),
      add: need(pr.add, 'profile.add'),
      followsAccount: need(pr.followsAccount, 'profile.followsAccount'),
      changedOne: call(pr.actionsChanged, { count: 1 }, 'profile.actionsChanged'),
      changedMany: call(pr.actionsChanged, { count: 2 }, 'profile.actionsChanged').replace('2', '{n}'),
      pageDescription: need(profilePage.inheritDescription, 'approvalProfilePage.inheritDescription'),
      accountSettings: need(pr.applies.yourSettings, 'profile.applies.yourSettings'),
      share: need(pr.share, 'profile.share'),
    },
    status: {
      allowed: call(st.agentAllowed, { partial: false }, 'settingsActions.status.agentAllowed'),
      ask: call(st.agentAskFirst, { partial: false }, 'settingsActions.status.agentAskFirst'),
      off: call(st.agentOff, { partial: false }, 'settingsActions.status.agentOff'),
      destructive: need(st.destructive, 'settingsActions.status.destructive'),
      external: need(st.external, 'settingsActions.status.external'),
    },
    families: Object.fromEntries(
      Object.entries(sa.families ?? {})
        .filter(([, v]) => typeof v?.title === 'string')
        .map(([k, v]) => [k, v.title]),
    ),
    modes: [
      ['off', sa.modes.off],
      ['ask', sa.modes.askFirst],
      ['allowed', sa.modes.allowed],
    ],
    useDefault: sa.modes.useDefault,
    whoMayUseIt: sa.sections.whoMayUseIt,
    targets: SETTINGS_TARGETS.map((id) => {
      const target = sa.targets[id];
      if (!target?.title)
        throw new Error(`Settings → Actions target ${id} has no English title`);
      return { id, title: target.title, subtitle: target.subtitle };
    }),
  };
}

/* ═══ Emit ═══ */

const json = (v) => JSON.stringify(v);
const HEADER = `// GENERATED by apps/website/scripts/generate-actions-catalog.mjs: do not edit. Run \`pnpm run generate:actions\`.
// Sources: packages/protocol listActionSpecs() and its approval-policy owner, apps/ui/sources/keyboard/commands.ts,
// and the app's English Settings copy.
`;

const tuple = (e) => [
  e.id,
  e.title,
  e.description,
  e.tier,
  e.surfaces,
  e.area,
  e.inputs,
];

function emit(actions, keyboard, settings) {
  const countActions = (prefix) => actions.entries.filter(({ id }) => id.startsWith(prefix)).length;
  const summary = `${HEADER}
/** Every Action in the registry. */
export const TOTAL = ${actions.entries.length};
/** Actions available on each surface (ui, agent, mcp, cli, voice, api, plugin). */
export const SURFACE_COUNTS = ${json(actions.surfaceCounts)};
/** Counts for feature copy that names specific Action id prefixes. */
export const FEATURE_ACTION_COUNTS = ${json({
    discussions: countActions('discussion.'),
    secrets: countActions('secrets.') - countActions('secrets.shared.'),
    sharedSecrets: countActions('secrets.shared.'),
    teamCredentials: countActions('teams.credentials.'),
    apiTokens: countActions('account.apiTokens.'),
  })};
/** Default when an agent calls the Action: runs, asks first, or asks only for some inputs. */
export const TIER_COUNTS = ${json(actions.tierCounts)};
/** Browsing areas, each a group of id families. */
export const AREAS = ${json(actions.areas)};
/** [family, count, area], largest first. */
export const FAMILIES = ${json(actions.families)};
/** Entry tuple order: [id, title, description, tier, surfaces (ui agent mcp cli voice api plugin), area, [[input, required]]]. */
export const FEATURED = ${json(actions.featured.map(tuple))};
/** For each featured Action, what each Settings surface (and trusted plugins) does with no Settings saved (null: not on that surface). */
export const FEATURED_DEFAULTS = ${json(actions.featuredDefaults)};
/** A real registry search, for the hero palette. */
export const HERO_SEARCH = ${json({ query: actions.hero.query, total: actions.hero.total, matches: actions.hero.matches.map(tuple) })};
/** Settings → Actions: the mode segments (in the app's order) and the per-surface rows. */
export const SETTINGS = ${json(settings)};
/** Desktop-app default shortcuts, grouped. Each key: { label, mod?, ctrl?, meta?, alt?, shift?, key?, code?, range? }; \`browser\` is set only where a browser tab uses a different key. */
export const KEYBOARD = ${json(keyboard)};
`;
  const list = `${HEADER}
/** Every Action, sorted by id. Tuple order matches FEATURED in actions-catalog.js. */
export const ENTRIES = ${json(actions.entries.map(tuple))};
`;
  return { summary, list };
}

export async function generateActionsCatalog({ check = false } = {}) {
  const owners = await loadOwners();
  const actions = buildActions(owners);
  const keyboard = buildKeyboard(owners);
  const settings = buildSettings(owners);
  const { summary, list } = emit(actions, keyboard, settings);
  const { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } =
    await import(pathToFileURL(`${repoRoot}${BUNDLED_PLUGIN_REGISTRY}`).href);
  const bundledPlugins = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.length;
  const bundledManifests = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.map(({ manifestRelativePath }) =>
    withIndexedBundledDeclaration(resolve(repoRoot, 'apps/cli', manifestRelativePath), ({ manifest }) => manifest),
  );
  const nativeHistoryAgents = bundledManifests.flatMap(({ contributes }) => contributes?.agents ?? [])
    .filter((agent) => agent.primary === 'sessions' &&
      agent.surfaces?.externalSession?.sources.some((source) => source.contentSearch === true)).length;
  const voiceProviders = bundledManifests.flatMap(({ contributes }) => contributes?.voiceProviders ?? []).length;
  const outputs = [
    [OUT_SUMMARY, summary],
    [OUT_ENTRIES, list],
    [OUT_BUNDLED_PLUGINS, `// GENERATED by apps/website/scripts/generate-actions-catalog.mjs. Run \`pnpm run generate:actions\`.
// Source: ${BUNDLED_PLUGIN_REGISTRY}.
export const BUNDLED_PLUGIN_COUNT = ${bundledPlugins};
export const NATIVE_HISTORY_AGENT_COUNT = ${nativeHistoryAgents};
export const BUNDLED_VOICE_PROVIDER_COUNT = ${voiceProviders};
`],
  ];
  const report = {
    total: actions.entries.length,
    bundledPlugins,
    surfaces: actions.surfaceCounts,
    tiers: actions.tierCounts,
    families: actions.families.length,
    areas: Object.fromEntries(actions.areas.map((a) => [a.id, a.n])),
    shortcuts: {
      commands: keyboard.total,
      bound: keyboard.bound,
      listed: keyboard.groups.reduce((n, g) => n + g.rows.length, 0),
    },
    unmappedFamilies: Object.fromEntries(actions.unmapped),
  };
  if (check) {
    const stale = outputs.filter(([path, body]) => {
      try {
        return readFileSync(path, 'utf8') !== body;
      } catch {
        return true;
      }
    });
    return {
      ...report,
      stale: stale.map(([p]) => p.slice(websiteRoot.length)),
    };
  }
  const written = outputs.map(([path, body]) => writeChangedFileSync(path, body)).filter(Boolean).length;
  return {
    ...report,
    written,
    bytes: { summary: summary.length, entries: list.length },
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const check = process.argv.includes('--check');
  try {
    const result = await generateActionsCatalog({ check });
    console.log(JSON.stringify(result, null, 2));
    if (Object.keys(result.unmappedFamilies).length) {
      console.warn(
        `Action families without a browsing area (filed under App): ${Object.keys(result.unmappedFamilies).join(', ')}`,
      );
    }
    if (check && result.stale.length) {
      console.error(
        `Stale generated website data: ${result.stale.join(', ')}. Run \`pnpm run generate:actions\`.`,
      );
      process.exit(1);
    }
    // The source runtime keeps handles open (watchers, caches); this is a one-shot generator.
    process.exit(0);
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}
