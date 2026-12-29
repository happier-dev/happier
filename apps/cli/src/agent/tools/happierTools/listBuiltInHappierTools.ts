import { listBuiltInToolCandidates } from './catalog';
import {
  filterBuiltInToolsForSurface,
  isSessionToolsBootstrapAction,
  listPluginActionBackedTools,
  createActionToolCatalog,
} from './actionToolCatalog';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { isActionEnabledByActionsSettings, normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { getActionRequiredServerFeatureId } from '@happier-dev/protocol/actions/actionRequiredServerFeature';
import { SESSION_RUN_PROMPT_READ_ACTION_IDS_V1, SessionRunPromptReadActionIdV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import type { ActionId, ActionsSettingsV1, FeatureId, SessionRunPromptReadActionIdV1 } from '@happier-dev/protocol';
import type { HappierBuiltInToolDefinition } from './types';
import { describeActionForVoiceTool, getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

export type BuiltInHappierToolsSurface = import('./actionToolCatalog').HappierBuiltInToolSurface;

export type HappierToolInventory = Readonly<{
  tools: readonly HappierBuiltInToolDefinition[];
  actionToolNameToId: ReadonlyMap<string, string>;
}>;

/** Both consumers use the same admitted projection, rather than filtering it again. */
export function createHappierToolInventory(params: Parameters<typeof listBuiltInHappierTools>[0]): HappierToolInventory {
  const tools = listBuiltInHappierTools(params);
  return {
    tools,
    actionToolNameToId: new Map(tools.flatMap(tool => tool.actionId ? [[tool.name, tool.actionId] as const] : [])),
  };
}

function dedupeToolsByName<T extends Readonly<{ name: string }>>(tools: readonly T[]): readonly T[] {
  const deduped = new Map<string, T>();
  for (const tool of tools) {
    if (deduped.has(tool.name)) {
      continue;
    }
    deduped.set(tool.name, tool);
  }
  return [...deduped.values()];
}

/**
 * Projects the Session read capabilities from the exact admitted tool snapshot
 * handed to the Agent. This is descriptive prompt context only: every actual
 * call still passes through the incumbent Action policy and authority owners.
 */
export function listAdmittedSessionRunReadActionIds(
  tools: readonly HappierBuiltInToolDefinition[],
): readonly SessionRunPromptReadActionIdV1[] {
  const admitted = new Set<SessionRunPromptReadActionIdV1>();
  for (const tool of tools) {
    const parsed = SessionRunPromptReadActionIdV1Schema.safeParse(tool.actionId);
    if (parsed.success) admitted.add(parsed.data);
  }
  return Object.freeze(SESSION_RUN_PROMPT_READ_ACTION_IDS_V1.filter((actionId) => admitted.has(actionId)));
}

type HappierToolAdmissionParams = Readonly<{
  surface?: BuiltInHappierToolsSurface;
  happierToolsEnabled?: boolean;
  registry?: ResolvedContributionRegistry;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
  isActionEnabled?: (id: ActionId) => boolean;
  /** Exact Home feature decision for Session-scoped native tool advertisement. */
  isServerFeatureEnabled?: (id: FeatureId) => boolean;
  actionsSettings?: ActionsSettingsV1 | null;
  /** Undefined preserves Account-host exposure; Session hosts provide their choice. */
  sessionMemoryEnabled?: boolean;
  /** Only a Session host that serves tools_search, tools_describe and tools_call lists them. */
  sessionToolsBootstrap?: boolean;
  requiredDirectActionIds?: readonly ActionId[];
}>;

export function listBuiltInHappierTools(params?: HappierToolAdmissionParams) {
  const admitted = admitHappierTools(params);
  if (params?.surface !== 'voice') return admitted;
  return admitted.map(tool => {
    if (!tool.actionId || tool.toolId) return tool;
    const spec = getActionSpec(tool.actionId as ActionId);
    const inputSchema = spec.surfaceBindings?.voice?.inputSchema;
    return inputSchema ? { ...tool, inputSchema, description: describeActionForVoiceTool(spec) } : tool;
  });
}

/** Same decision as membership in the full list, for a caller that needs one name. */
export function isBuiltInHappierToolAdmitted(toolName: string, params?: HappierToolAdmissionParams): boolean {
  return admitHappierTools(params, toolName).length > 0;
}

function admitHappierTools(params: HappierToolAdmissionParams | undefined, onlyToolName?: string) {
  if (params?.happierToolsEnabled === false) return [];
  const surface = params?.surface ?? 'agent';
  const hasSettings = Object.prototype.hasOwnProperty.call(params ?? {}, 'actionsSettings');
  const actionsSettings = hasSettings ? params?.actionsSettings ?? null
    : params?.isActionEnabled ? null : createActionSettingsProvider().getActionsSettings();
  const policy = actionsSettings ?? normalizeActionsSettingsV1(undefined);
  const readPolicy = params?.isActionEnabled ?? ((id: ActionId) => isActionEnabledByActionsSettings(id, policy, { surface }));
  const isEnabledByPolicy = (id: ActionId) => (!isSessionToolsBootstrapAction(id) || params?.sessionToolsBootstrap === true)
    && readPolicy(id);
  const isServerFeatureEnabled = params?.isServerFeatureEnabled;
  const isActionEnabled = isServerFeatureEnabled === undefined ? isEnabledByPolicy : (id: ActionId): boolean => {
    if (!isEnabledByPolicy(id)) return false;
    const requiredFeatureId = getActionRequiredServerFeatureId(id);
    if (requiredFeatureId === null) return true;
    try {
      return isServerFeatureEnabled(requiredFeatureId) === true;
    } catch {
      return false;
    }
  };
  const catalog = createActionToolCatalog(params);
  const candidates = [
    ...listBuiltInToolCandidates(surface, actionsSettings, params?.requiredDirectActionIds),
    ...listPluginActionBackedTools({
      registry: params?.registry,
      pluginToolCatalog: params?.pluginToolCatalog,
    }, catalog),
  ];
  // Admission is decided per tool, so a named query needs only that name's candidates.
  return dedupeToolsByName(filterBuiltInToolsForSurface(onlyToolName === undefined
    ? candidates
    : candidates.filter(tool => tool.name === onlyToolName), {
    surface,
    isActionEnabled,
    actionsSettings,
    sessionMemoryEnabled: params?.sessionMemoryEnabled,
    requiredDirectActionIds: params?.requiredDirectActionIds,
    registry: params?.registry,
    pluginToolCatalog: params?.pluginToolCatalog,
  }, catalog));
}
