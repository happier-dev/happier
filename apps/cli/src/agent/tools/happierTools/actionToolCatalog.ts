import { isActionDirectToolExposedOn } from '@happier-dev/protocol/actions/actionToolExposure';
import { isActionEnabledByActionsSettings } from '@happier-dev/protocol/actions/actionSettings';
import { isApprovalRequiredByActionsSettings } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { getDefaultActionToolExposureMode, isActionToolExposureSurface, resolveActionSurfaceAvailability, resolveActionToolExposureModeForSurface } from '@happier-dev/protocol/actions/actionSurfaceAvailability';
import { findActionSpec, getActionSpec, listActionSpecMcpToolBindings } from '@happier-dev/protocol/actions/actionSpecs';
import { memoizeActionSpecValue } from '@happier-dev/protocol/actions/lazyActionSpecValue';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ActionId, ActionSurfaceAvailability, ActionSurfaces, ActionsSettingsV1 } from '@happier-dev/protocol';
import { SESSION_TOOLS_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import type {
  ResolvedActionContribution,
  ResolvedContributionProvenance,
  ResolvedContributionRegistry,
} from '@/plugins/projection/registry/types';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import {
  projectExecutablePluginToolCatalog,
  type ProjectedPluginToolCatalogEntry,
} from '@/plugins/runtime/toolCatalog';
import type { HappierBuiltInToolDefinition } from './types';

type ActionEnabledPredicate = (id: ActionId) => boolean;
const sessionToolsBootstrapActionIds: ReadonlySet<string> = new Set(SESSION_TOOLS_ACTION_IDS_V1);
export function isSessionToolsBootstrapAction(id: string): boolean {
  return sessionToolsBootstrapActionIds.has(id);
}

export type HappierBuiltInToolSurface = 'mcp' | 'cli' | 'agent' | 'voice';

type ActionToolEntry = Readonly<{
  id: string;
  toolId?: string;
  toolName: string;
  surfaces: Readonly<Record<HappierBuiltInToolSurface, boolean>>;
  title: string;
  description: string;
  inputSchema: unknown;
  contextualDefaults?: import('@happier-dev/protocol').ActionContextualDefaults;
  outputSchema?: unknown;
  safety?: 'safe' | 'danger';
  actionDefinition?: ProjectedPluginToolCatalogEntry['actionDefinition'];
  inputHints?: unknown;
  examples?: unknown;
  promptSnippet?: string;
  promptGuidelines?: readonly string[];
  availability?: unknown;
  toolExposure?: ProjectedPluginToolCatalogEntry['toolExposure'];
  provenance: ResolvedContributionProvenance;
}>;

/** One projection's lookup indexes; plugin policy is read anew for each projection. */
type ActionToolCatalog = Readonly<{
  entries: readonly ActionToolEntry[];
  byId: ReadonlyMap<string, ActionToolEntry>;
  byToolName: ReadonlyMap<string, ActionToolEntry>;
}>;

type ActionToolCatalogAvailability = ActionSurfaceAvailability & Readonly<{
  provenance: ResolvedContributionProvenance | 'unknown';
}>;

// The name-to-id lookup needs only declared bindings. Full tool projections
// resolve schemas for the same bindings when a caller actually needs them.
const readBuiltInActionToolIds = memoizeActionSpecValue(() => {
  const byToolName = new Map<string, ActionId>();
  for (const [toolName, id] of listActionSpecMcpToolBindings()) {
    if (!byToolName.has(toolName)) byToolName.set(toolName, id);
  }
  return byToolName;
});

const readBuiltInActionIdSet = memoizeActionSpecValue(() => new Set<string>(readBuiltInActionToolIds().values()));

const readBuiltInActionTools = memoizeActionSpecValue(() => {
  const entries = Object.freeze(Array.from(readBuiltInActionToolIds(), ([toolName, id]) => {
    const spec = getActionSpec(id);
    return {
      id,
      toolName,
      surfaces: spec.surfaces,
      title: spec.title,
      description: spec.description ?? spec.title,
      inputSchema: spec.surfaceBindings?.mcp?.inputSchema ?? spec.inputSchema,
      ...(spec.examples ? { examples: spec.examples } : {}),
      // Built-in tools bind contextual defaults from their own spec on demand.
      provenance: 'first_party' as const,
    };
  }));
  return {
    entries,
    catalog: indexActionToolEntries(entries),
  };
});

const MANUAL_TOOL_EQUIVALENT_ACTION_IDS = new Map<string, ActionId>([
  ['change_title', 'session.title.set'],
]);
const DIRECT_MANUAL_TOOL_NAMES = new Set(['change_title']);

function resolveCurrentRuntimeRegistry() {
  const activeRegistry = pluginReloadController.getState().activeRegistry;
  return activeRegistry && pluginReloadController.isRuntimeRegistryCurrent(activeRegistry)
    ? activeRegistry
    : null;
}

function resolveActionToolRegistry(params?: Readonly<{
  registry?: ResolvedContributionRegistry;
}>): ResolvedContributionRegistry {
  const activeRegistry = resolveCurrentRuntimeRegistry()?.contributes;
  return params?.registry ?? activeRegistry ?? readCurrentContributionRegistry();
}

/**
 * A plugin-contributed Action is visible when the CURRENT runtime registry's
 * catalog policy says so. Provenance is not part of that decision: a bundled
 * first-party plugin contributes under `first_party` and reaches the agent
 * surface through the same declaration + policy path as an installed one, and
 * `projectExecutablePluginToolCatalog` — the tool-binding owner — applies no
 * provenance filter either. `pluginId` is what separates a plugin contribution
 * from a host built-in Action spec.
 */
function isAuthorizedPluginToolContribution(
  action: ResolvedActionContribution,
  registry: ResolvedContributionRegistry,
): boolean {
  if (!action.pluginId) return false;
  const activeRegistry = resolveCurrentRuntimeRegistry();
  if (!activeRegistry || activeRegistry.contributes !== registry) return false;
  return activeRegistry.targetActionInvocations?.evaluateCatalogPolicy(
    action.pluginId,
    action.definition.id,
  ).outcome === 'visible';
}

function toToolSurfaces(
  surfaces: readonly HappierBuiltInToolSurface[],
): Readonly<Record<HappierBuiltInToolSurface, boolean>> {
  return Object.freeze({
    mcp: surfaces.includes('mcp'),
    cli: surfaces.includes('cli'),
    agent: surfaces.includes('agent'),
    voice: surfaces.includes('voice'),
  });
}

function toPluginToolEntry(tool: ProjectedPluginToolCatalogEntry): ActionToolEntry {
  return {
    id: tool.actionId,
    toolId: tool.toolId,
    toolName: tool.name,
    surfaces: toToolSurfaces(tool.surfaces),
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
    ...(tool.contextualDefaults ? { contextualDefaults: tool.contextualDefaults } : {}),
    ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
    safety: tool.safety,
    ...(tool.actionDefinition === undefined ? {} : { actionDefinition: tool.actionDefinition }),
    ...(tool.inputHints === undefined ? {} : { inputHints: tool.inputHints }),
    ...(tool.examples === undefined ? {} : { examples: tool.examples }),
    ...(tool.promptSnippet === undefined ? {} : { promptSnippet: tool.promptSnippet }),
    ...(tool.promptGuidelines === undefined ? {} : { promptGuidelines: tool.promptGuidelines }),
    ...(tool.availability === undefined ? {} : { availability: tool.availability }),
    ...(tool.toolExposure === undefined ? {} : { toolExposure: tool.toolExposure }),
    provenance: 'external',
  };
}

function indexActionToolEntries(entries: readonly ActionToolEntry[]): ActionToolCatalog {
  const byToolName = new Map<string, ActionToolEntry>();
  const byId = new Map<string, ActionToolEntry>();
  for (const entry of entries) {
    if (byToolName.has(entry.toolName)) continue;
    byToolName.set(entry.toolName, entry);
    if (!byId.has(entry.id)) byId.set(entry.id, entry);
  }
  return { entries: Object.freeze([...byToolName.values()]), byId, byToolName };
}

function readPluginToolCatalog(params?: Readonly<{
  registry?: ResolvedContributionRegistry;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
}>): readonly ProjectedPluginToolCatalogEntry[] {
  if (params?.pluginToolCatalog !== undefined) return params.pluginToolCatalog;
  const activeRegistry = resolveCurrentRuntimeRegistry();
  return activeRegistry && (!params?.registry || activeRegistry.contributes === params.registry)
    ? projectExecutablePluginToolCatalog(activeRegistry)
    : [];
}

type QualifiedPluginActionSettingsId = ReturnType<typeof formatQualifiedPluginActionId>;

type PluginToolAvailabilityMeta = Readonly<{
  surfaces: Readonly<ActionSurfaces>;
  availableSurfaces: readonly (keyof ActionSurfaces)[];
  settingsActionId: QualifiedPluginActionSettingsId | null;
}>;

type PluginToolCatalogLookup = Readonly<{
  byToolName: ReadonlyMap<string, ProjectedPluginToolCatalogEntry>;
  byActionId: ReadonlyMap<string, ProjectedPluginToolCatalogEntry>;
  metaByActionId: ReadonlyMap<string, PluginToolAvailabilityMeta>;
}>;

const EMPTY_PLUGIN_TOOL_CATALOG_LOOKUP: PluginToolCatalogLookup = Object.freeze({
  byToolName: new Map(),
  byActionId: new Map(),
  metaByActionId: new Map(),
});

const cachedPluginToolLookupByCatalog = new WeakMap<readonly ProjectedPluginToolCatalogEntry[], PluginToolCatalogLookup>();

function buildPluginToolAvailabilityMeta(tool: ProjectedPluginToolCatalogEntry): PluginToolAvailabilityMeta {
  const surfaces: Readonly<ActionSurfaces> = Object.freeze({
    mcp: tool.surfaces.includes('mcp'),
    cli: tool.surfaces.includes('cli'),
    agent: tool.surfaces.includes('agent'),
    voice: false,
    ui: false,
    rpc: false,
    api: false,
    plugin: false,
  });
  const identity = parseQualifiedPluginActionId(tool.actionId);
  return Object.freeze({
    surfaces,
    availableSurfaces: Object.freeze(getActionAvailableSurfaces(surfaces)),
    settingsActionId: identity ? formatQualifiedPluginActionId(identity) : null,
  });
}

/** Lightweight O(1) index over an admitted plugin tool snapshot without materializing built-in ActionSpecs. */
export function readPluginToolCatalogLookup(
  pluginToolCatalog: readonly ProjectedPluginToolCatalogEntry[] | undefined,
): PluginToolCatalogLookup {
  if (!pluginToolCatalog || pluginToolCatalog.length === 0) return EMPTY_PLUGIN_TOOL_CATALOG_LOOKUP;
  const cached = cachedPluginToolLookupByCatalog.get(pluginToolCatalog);
  if (cached) return cached;
  const byToolName = new Map<string, ProjectedPluginToolCatalogEntry>();
  const byActionId = new Map<string, ProjectedPluginToolCatalogEntry>();
  const metaByActionId = new Map<string, PluginToolAvailabilityMeta>();
  for (let i = 0; i < pluginToolCatalog.length; i += 1) {
    const tool = pluginToolCatalog[i]!;
    if (!byToolName.has(tool.name)) byToolName.set(tool.name, tool);
    if (!byActionId.has(tool.actionId)) {
      byActionId.set(tool.actionId, tool);
      metaByActionId.set(tool.actionId, buildPluginToolAvailabilityMeta(tool));
    }
  }
  const built: PluginToolCatalogLookup = Object.freeze({ byToolName, byActionId, metaByActionId });
  cachedPluginToolLookupByCatalog.set(pluginToolCatalog, built);
  return built;
}

const cachedCatalogByPluginToolCatalog = new WeakMap<readonly ProjectedPluginToolCatalogEntry[], ActionToolCatalog>();

export function createActionToolCatalog(params?: Readonly<{
  registry?: ResolvedContributionRegistry;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
}>): ActionToolCatalog {
  const explicitCatalog = params?.pluginToolCatalog;
  if (explicitCatalog !== undefined) {
    if (explicitCatalog.length === 0) return readBuiltInActionTools().catalog;
    const cached = cachedCatalogByPluginToolCatalog.get(explicitCatalog);
    if (cached) return cached;
    const built = indexActionToolEntries([
      ...readBuiltInActionTools().entries,
      ...explicitCatalog.map(toPluginToolEntry),
    ]);
    cachedCatalogByPluginToolCatalog.set(explicitCatalog, built);
    return built;
  }
  const pluginToolCatalog = readPluginToolCatalog(params);
  if (pluginToolCatalog.length === 0) return readBuiltInActionTools().catalog;
  const cached = cachedCatalogByPluginToolCatalog.get(pluginToolCatalog);
  if (cached) return cached;
  const built = indexActionToolEntries([
    ...readBuiltInActionTools().entries,
    ...pluginToolCatalog.map(toPluginToolEntry),
  ]);
  cachedCatalogByPluginToolCatalog.set(pluginToolCatalog, built);
  return built;
}

function getActionToolEntryById(actionId: string, params?: Readonly<{
  registry?: ResolvedContributionRegistry;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
}>, catalog?: ActionToolCatalog): ActionToolEntry | null {
  return (catalog ?? createActionToolCatalog(params)).byId.get(actionId) ?? null;
}

function getPluginActionContributionById(
  actionId: string,
  params?: Readonly<{ registry?: ResolvedContributionRegistry }>,
): ResolvedActionContribution | null {
  const identity = parseQualifiedPluginActionId(actionId);
  return identity
    ? resolveActionToolRegistry(params).actionsById?.get(buildQualifiedPluginContributionKey(identity)) ?? null
    : null;
}

function getActionAvailableSurfaces(
  surfaces: Readonly<Record<HappierBuiltInToolSurface, boolean>> | Readonly<ActionSurfaces>,
): readonly (keyof ActionSurfaces)[] {
  const available: (keyof ActionSurfaces)[] = [];
  for (const key in surfaces) {
    if (Object.prototype.hasOwnProperty.call(surfaces, key) && (surfaces as Readonly<Record<string, unknown>>)[key] === true) {
      available.push(key as keyof ActionSurfaces);
    }
  }
  return available;
}

function resolvePluginActionSettings(
  actionId: string,
  surface: HappierBuiltInToolSurface,
  settings: ActionsSettingsV1 | null | undefined,
  toolExposure?: ProjectedPluginToolCatalogEntry['toolExposure'],
  precomputedSettingsActionId?: QualifiedPluginActionSettingsId | null,
  actionDefinition?: ProjectedPluginToolCatalogEntry['actionDefinition'],
): Readonly<{
  enabled: boolean;
  settingsState: ActionToolCatalogAvailability['settingsState'];
  defaultToolExposureMode: 'direct' | 'discoverable_only';
  effectiveToolExposureMode: 'direct' | 'discoverable_only';
}> {
  let settingsActionId: QualifiedPluginActionSettingsId | null;
  if (precomputedSettingsActionId !== undefined) {
    settingsActionId = precomputedSettingsActionId;
  } else {
    const identity = parseQualifiedPluginActionId(actionId);
    settingsActionId = identity ? formatQualifiedPluginActionId(identity) : null;
  }
  const enabled = settingsActionId !== null && (
    !settings
    || isActionEnabledByActionsSettings(settingsActionId, settings, { surface, actionDefinition })
  );
  return {
    enabled,
    settingsState: !settings
      ? 'unknown'
      : !enabled
        ? 'disabled'
        : settingsActionId && isApprovalRequiredByActionsSettings(settingsActionId, settings, { surface })
          ? 'approval_required'
          : 'enabled',
    defaultToolExposureMode: getDefaultActionToolExposureMode({ id: actionId, toolExposure }, surface),
    effectiveToolExposureMode: resolveActionToolExposureModeForSurface({ id: actionId, toolExposure }, surface, settings),
  };
}

/** Applies surface/preferences to an Action admitted by the current catalog owner. */
export function resolveDiscoveredPluginActionAvailability(params: Readonly<{
  actionId: string;
  surfaces: Readonly<ActionSurfaces>;
  surface: HappierBuiltInToolSurface;
  actionsSettings?: ActionsSettingsV1 | null;
  provenance?: ResolvedContributionProvenance;
  toolExposure?: ProjectedPluginToolCatalogEntry['toolExposure'];
  actionDefinition?: ProjectedPluginToolCatalogEntry['actionDefinition'];
  precomputedAvailableSurfaces?: readonly (keyof ActionSurfaces)[];
  precomputedSettingsActionId?: QualifiedPluginActionSettingsId | null;
}>): ActionToolCatalogAvailability {
  const { actionId, surface } = params;
  const availableSurfaces = params.precomputedAvailableSurfaces ?? getActionAvailableSurfaces(params.surfaces);
  const provenance = params.provenance ?? 'external';
  if (params.surfaces[surface] !== true) return {
    available: false, reason: 'unsupported_surface', actionId, surface, availableSurfaces, provenance,
  };
  const settings = resolvePluginActionSettings(
    actionId,
    surface,
    params.actionsSettings,
    params.toolExposure,
    params.precomputedSettingsActionId,
    params.actionDefinition,
  );
  return {
    available: settings.enabled,
    reason: settings.enabled ? 'available' : 'disabled_by_settings',
    actionId, surface, availableSurfaces, provenance,
    settingsState: settings.settingsState,
    defaultToolExposureMode: settings.defaultToolExposureMode,
    effectiveToolExposureMode: settings.effectiveToolExposureMode,
  };
}

export function resolveActionToolCatalogAvailability(params: Readonly<{
  actionId: ActionId | string;
  /** Select the Action's optional named-tool presentation. */
  toolName?: string;
  surface?: HappierBuiltInToolSurface;
  isActionEnabled?: ActionEnabledPredicate;
  actionsSettings?: ActionsSettingsV1 | null;
  sessionMemoryEnabled?: boolean;
  requireToolBinding?: boolean | null;
  registry?: ResolvedContributionRegistry;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
}>, catalog?: ActionToolCatalog): ActionToolCatalogAvailability {
  const surface = params.surface ?? 'agent';
  const actionId = String(params.actionId);
  const builtInSpec = findActionSpec(actionId);
  if (builtInSpec) {
    return {
      ...resolveActionSurfaceAvailability({
        actionId: builtInSpec.id as ActionId,
        surface,
        settings: params.actionsSettings ?? null,
        sessionMemoryEnabled: params.sessionMemoryEnabled,
        isActionEnabled: params.isActionEnabled ?? null,
        requireToolBinding: params.requireToolBinding ?? null,
      }),
      provenance: 'first_party',
    };
  }

  if (catalog) {
    const projectedTool = params.toolName ? catalog.byToolName.get(params.toolName) : catalog.byId.get(actionId);
    if (projectedTool?.id === actionId) {
      return resolveDiscoveredPluginActionAvailability({
        actionId, surface, actionsSettings: params.actionsSettings,
        surfaces: { ...projectedTool.surfaces, ui: false, voice: false, rpc: false, api: false, plugin: false },
        toolExposure: projectedTool.toolExposure,
        actionDefinition: projectedTool.actionDefinition,
      });
    }
  } else {
    const pluginTools = readPluginToolCatalog(params);
    if (pluginTools.length > 0) {
      const lookup = readPluginToolCatalogLookup(pluginTools);
      const match = params.toolName ? lookup.byToolName.get(params.toolName) : lookup.byActionId.get(actionId);
      if (match && match.actionId === actionId) {
        const meta = lookup.metaByActionId.get(actionId)!;
        return resolveDiscoveredPluginActionAvailability({
          actionId,
          surface,
          actionsSettings: params.actionsSettings,
          surfaces: meta.surfaces,
          toolExposure: match.toolExposure,
          actionDefinition: match.actionDefinition,
          precomputedAvailableSurfaces: meta.availableSurfaces,
          precomputedSettingsActionId: meta.settingsActionId,
        });
      }
    }
  }

  // An explicitly supplied catalog is a bounded admission snapshot (for
  // example, the active Agent-composition turn). It is authoritative for
  // direct Tools, so an omitted plugin tool must not fall through to a mutable
  // global registry and bypass the admitted selection. Generic action_execute
  // separately uses the current Action discovery owner, not this Tool lookup.
  if (params.pluginToolCatalog !== undefined) {
    return {
      available: false,
      reason: 'unknown_action',
      actionId,
      surface,
      availableSurfaces: [],
      provenance: 'unknown',
    };
  }

  const pluginAction = getPluginActionContributionById(actionId, { registry: params.registry });
  if (!pluginAction) {
    return {
      available: false,
      reason: 'unknown_action',
      actionId,
      surface,
      availableSurfaces: [],
      provenance: 'unknown',
    };
  }

  const availableSurfaces = getActionAvailableSurfaces(pluginAction.definition.surfaces);
  if (!isAuthorizedPluginToolContribution(
    pluginAction,
    resolveActionToolRegistry({ registry: params.registry }),
  )) {
    return {
      available: false,
      reason: 'unknown_action',
      actionId,
      surface,
      availableSurfaces,
      provenance: pluginAction.provenance,
    };
  }
  const availability = resolveDiscoveredPluginActionAvailability({
    actionId, surface, actionsSettings: params.actionsSettings,
    surfaces: pluginAction.definition.surfaces, provenance: pluginAction.provenance,
    toolExposure: pluginAction.definition.toolExposure,
    actionDefinition: { ...pluginAction.definition, id: actionId },
  });
  if (!availability.available) return availability;
  if (params.requireToolBinding) {
    const hasBinding = catalog
      ? catalog.byId.has(actionId)
      : readPluginToolCatalogLookup(readPluginToolCatalog(params)).byActionId.has(actionId);
    if (!hasBinding) {
      return {
        ...availability,
        available: false,
        reason: 'missing_tool_binding',
        actionId,
        surface,
        availableSurfaces,
        provenance: pluginAction.provenance,
      };
    }
  }

  return availability;
}

export function isActionKnownToToolCatalog(
  actionId: ActionId | string,
  params?: Readonly<{
    registry?: ResolvedContributionRegistry;
    pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
  }>,
): boolean {
  const id = String(actionId);
  if (readBuiltInActionIdSet().has(id)) return true;
  const pluginTools = readPluginToolCatalog(params);
  if (pluginTools.length === 0) return false;
  return readPluginToolCatalogLookup(pluginTools).byActionId.has(id);
}

export function getActionToolIdForToolName(
  toolName: string,
  params?: Readonly<{
    registry?: ResolvedContributionRegistry;
    pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
  }>,
  catalog?: ActionToolCatalog,
): string | null {
  if (catalog) return catalog.byToolName.get(toolName)?.id ?? null;
  const builtInId = readBuiltInActionToolIds().get(toolName);
  if (builtInId) return builtInId;
  const pluginToolCatalog = readPluginToolCatalog(params);
  if (pluginToolCatalog.length === 0) return null;
  const cached = cachedCatalogByPluginToolCatalog.get(pluginToolCatalog);
  if (cached) return cached.byToolName.get(toolName)?.id ?? null;
  return readPluginToolCatalogLookup(pluginToolCatalog).byToolName.get(toolName)?.actionId ?? null;
}

export function getEquivalentActionIdForBuiltInTool(
  toolName: string,
  params?: Readonly<{
    registry?: ResolvedContributionRegistry;
    pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
  }>,
  catalog?: ActionToolCatalog,
): string | null {
  return MANUAL_TOOL_EQUIVALENT_ACTION_IDS.get(toolName) ?? getActionToolIdForToolName(toolName, params, catalog);
}

export function listPluginActionBackedTools(params?: Readonly<{
  registry?: ResolvedContributionRegistry;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
}>, catalog?: ActionToolCatalog): readonly HappierBuiltInToolDefinition[] {
  if (catalog) {
    return Object.freeze(
      catalog.entries
        .filter((entry) => entry.provenance === 'external')
        .map((entry) => ({
          name: entry.toolName,
          title: entry.title,
          description: entry.description,
          ...(entry.toolId === undefined ? {} : { toolId: entry.toolId }),
          actionId: entry.id,
          inputSchema: entry.inputSchema,
          ...(entry.contextualDefaults ? { contextualDefaults: entry.contextualDefaults } : {}),
          ...(entry.outputSchema === undefined ? {} : { outputSchema: entry.outputSchema }),
          ...(entry.safety === undefined ? {} : { safety: entry.safety }),
          ...(entry.inputHints === undefined ? {} : { inputHints: entry.inputHints }),
          ...(entry.examples === undefined ? {} : { examples: entry.examples }),
          ...(entry.promptSnippet === undefined ? {} : { promptSnippet: entry.promptSnippet }),
          ...(entry.promptGuidelines === undefined ? {} : { promptGuidelines: entry.promptGuidelines }),
          ...(entry.availability === undefined ? {} : { availability: entry.availability }),
        })),
    );
  }
  const pluginTools = readPluginToolCatalog(params);
  if (pluginTools.length === 0) return Object.freeze([]);
  const builtInToolNames = readBuiltInActionToolIds();
  const seenNames = new Set<string>();
  const definitions: HappierBuiltInToolDefinition[] = [];
  for (let i = 0; i < pluginTools.length; i += 1) {
    const tool = pluginTools[i]!;
    if (builtInToolNames.has(tool.name) || seenNames.has(tool.name)) continue;
    seenNames.add(tool.name);
    definitions.push({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      ...(tool.toolId === undefined ? {} : { toolId: tool.toolId }),
      actionId: tool.actionId,
      inputSchema: tool.inputSchema,
      ...(tool.contextualDefaults ? { contextualDefaults: tool.contextualDefaults } : {}),
      ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
      ...(tool.safety === undefined ? {} : { safety: tool.safety }),
      ...(tool.inputHints === undefined ? {} : { inputHints: tool.inputHints }),
      ...(tool.examples === undefined ? {} : { examples: tool.examples }),
      ...(tool.promptSnippet === undefined ? {} : { promptSnippet: tool.promptSnippet }),
      ...(tool.promptGuidelines === undefined ? {} : { promptGuidelines: tool.promptGuidelines }),
      ...(tool.availability === undefined ? {} : { availability: tool.availability }),
    });
  }
  return Object.freeze(definitions);
}

export function isActionAvailableOnToolSurface(params: Readonly<{
  actionId: ActionId | string;
  surface?: HappierBuiltInToolSurface;
  isActionEnabled?: ActionEnabledPredicate;
  actionsSettings?: ActionsSettingsV1 | null;
  sessionMemoryEnabled?: boolean;
  registry?: ResolvedContributionRegistry;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
}>, catalog?: ActionToolCatalog): boolean {
  return resolveActionToolCatalogAvailability(params, catalog).available;
}

export function isActionDirectToolAvailableOnToolSurface(params: Readonly<{
  actionId: ActionId | string;
  toolName?: string;
  surface?: HappierBuiltInToolSurface;
  isActionEnabled?: ActionEnabledPredicate;
  actionsSettings?: ActionsSettingsV1 | null;
  sessionMemoryEnabled?: boolean;
  requiredDirectActionIds?: readonly ActionId[];
  registry?: ResolvedContributionRegistry;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
}>, catalog?: ActionToolCatalog, precomputedAvailability?: ActionToolCatalogAvailability): boolean {
  const surface = params.surface ?? 'agent';
  if (precomputedAvailability && !precomputedAvailability.available) return false;
  const builtInSpec = findActionSpec(String(params.actionId));
  if (builtInSpec) {
    const ordinarilyExposed = precomputedAvailability
      ? ((precomputedAvailability.effectiveToolExposureMode
          ?? resolveActionToolExposureModeForSurface(builtInSpec, surface, params.actionsSettings)) === 'direct'
        && Boolean(builtInSpec.bindings?.mcpToolName))
      : isActionDirectToolExposedOn(builtInSpec, surface, {
          settings: params.actionsSettings ?? null,
          sessionMemoryEnabled: params.sessionMemoryEnabled,
          isActionEnabled: params.isActionEnabled ?? null,
        });
    if (ordinarilyExposed) return true;
    if (
      surface !== 'agent'
      || !params.requiredDirectActionIds?.includes(params.actionId as ActionId)
      || params.actionsSettings?.actions?.[params.actionId as ActionId]?.toolExposureModes?.agent === 'discoverable_only'
    ) return false;
    return precomputedAvailability ? precomputedAvailability.available : resolveActionToolCatalogAvailability({
      actionId: params.actionId,
      surface,
      isActionEnabled: params.isActionEnabled,
      actionsSettings: params.actionsSettings ?? null,
      sessionMemoryEnabled: params.sessionMemoryEnabled,
      registry: params.registry,
      pluginToolCatalog: params.pluginToolCatalog,
    }, catalog).available;
  }

  if (precomputedAvailability) {
    if (precomputedAvailability.effectiveToolExposureMode !== 'direct') return false;
    const actionId = String(params.actionId);
    if (catalog) {
      return params.toolName ? catalog.byToolName.get(params.toolName)?.id === actionId : catalog.byId.has(actionId);
    }
    const lookup = readPluginToolCatalogLookup(readPluginToolCatalog(params));
    return params.toolName
      ? lookup.byToolName.get(params.toolName)?.actionId === actionId
      : lookup.byActionId.has(actionId);
  }

  const availability = resolveActionToolCatalogAvailability({
    actionId: params.actionId,
    toolName: params.toolName,
    surface,
    isActionEnabled: params.isActionEnabled,
    actionsSettings: params.actionsSettings ?? null,
    sessionMemoryEnabled: params.sessionMemoryEnabled,
    requireToolBinding: true,
    registry: params.registry,
    pluginToolCatalog: params.pluginToolCatalog,
  }, catalog);
  return availability.available && availability.effectiveToolExposureMode === 'direct';
}

export function createActionToolNameToIdMap(params?: Readonly<{
  surface?: HappierBuiltInToolSurface;
  isActionEnabled?: ActionEnabledPredicate;
  actionsSettings?: ActionsSettingsV1 | null;
  sessionMemoryEnabled?: boolean;
  requiredDirectActionIds?: readonly ActionId[];
  registry?: ResolvedContributionRegistry;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
}>): ReadonlyMap<string, string> {
  const surface = params?.surface ?? 'agent';
  const catalog = createActionToolCatalog(params);

  return new Map(
    catalog.entries
      .filter((entry) => (
        entry.surfaces[surface] === true
        && isActionDirectToolAvailableOnToolSurface({
          actionId: entry.id,
          toolName: entry.toolName,
          surface,
          isActionEnabled: params?.isActionEnabled,
          actionsSettings: params?.actionsSettings ?? null,
          sessionMemoryEnabled: params?.sessionMemoryEnabled,
          requiredDirectActionIds: params?.requiredDirectActionIds,
          registry: params?.registry,
          pluginToolCatalog: params?.pluginToolCatalog,
        }, catalog)
      ))
      .map((entry) => [entry.toolName, entry.id] as const),
  );
}

export function isDirectManualToolAvailable(params: Readonly<{
  toolName: string;
  actionId: ActionId | string;
  surface?: HappierBuiltInToolSurface;
  isActionEnabled?: ActionEnabledPredicate;
  actionsSettings?: ActionsSettingsV1 | null;
  sessionMemoryEnabled?: boolean;
  requiredDirectActionIds?: readonly ActionId[];
  registry?: ResolvedContributionRegistry;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
}>, catalog?: ActionToolCatalog, precomputedAvailability?: ActionToolCatalogAvailability): boolean {
  const surface = params.surface ?? 'agent';
  if (DIRECT_MANUAL_TOOL_NAMES.has(params.toolName)) {
    const explicitMode = isActionToolExposureSurface(surface)
      ? params.actionsSettings?.actions?.[params.actionId as ActionId]?.toolExposureModes?.[surface]
      : undefined;
    if (explicitMode === 'discoverable_only') return false;
    return precomputedAvailability ? precomputedAvailability.available : isActionAvailableOnToolSurface({
      actionId: params.actionId,
      surface,
      isActionEnabled: params.isActionEnabled,
      actionsSettings: params.actionsSettings ?? null,
      sessionMemoryEnabled: params.sessionMemoryEnabled,
      registry: params.registry,
      pluginToolCatalog: params.pluginToolCatalog,
    }, catalog);
  }

  return isActionDirectToolAvailableOnToolSurface({
    actionId: params.actionId,
    toolName: params.toolName,
    surface,
    isActionEnabled: params.isActionEnabled,
    actionsSettings: params.actionsSettings ?? null,
    sessionMemoryEnabled: params.sessionMemoryEnabled,
    requiredDirectActionIds: params.requiredDirectActionIds,
    registry: params.registry,
    pluginToolCatalog: params.pluginToolCatalog,
  }, catalog, precomputedAvailability);
}

export function filterBuiltInToolsForSurface(
  tools: readonly HappierBuiltInToolDefinition[],
  params?: Readonly<{
    surface?: HappierBuiltInToolSurface;
    isActionEnabled?: ActionEnabledPredicate;
    actionsSettings?: ActionsSettingsV1 | null;
    sessionMemoryEnabled?: boolean;
    requiredDirectActionIds?: readonly ActionId[];
    registry?: ResolvedContributionRegistry;
    pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
  }>,
  admittedCatalog?: ActionToolCatalog,
): readonly HappierBuiltInToolDefinition[] {
  const catalog = admittedCatalog;
  return tools.filter((tool) => {
    const actionId = getEquivalentActionIdForBuiltInTool(tool.name, {
      registry: params?.registry,
      pluginToolCatalog: params?.pluginToolCatalog,
    }, catalog);
    if (!actionId) return true;
    return isDirectManualToolAvailable({
      toolName: tool.name,
      actionId,
      surface: params?.surface,
      isActionEnabled: params?.isActionEnabled,
      actionsSettings: params?.actionsSettings ?? null,
      sessionMemoryEnabled: params?.sessionMemoryEnabled,
      requiredDirectActionIds: params?.requiredDirectActionIds,
      registry: params?.registry,
      pluginToolCatalog: params?.pluginToolCatalog,
    }, catalog);
  });
}
