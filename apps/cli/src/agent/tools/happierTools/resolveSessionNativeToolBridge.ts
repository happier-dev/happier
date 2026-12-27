import { MEMORY_RECALL_GUIDANCE_REQUIRED_ACTION_IDS } from '@happier-dev/protocol/prompts/isMemoryRecallGuidanceSupported';
import { isActionEnabledByActionsSettings } from '@happier-dev/protocol/actions/actionSettings';
import { resolveEffectiveCodingPromptBehaviorV1 } from '@happier-dev/protocol/prompts/effectiveCodingPromptBehaviorV1';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { SESSION_TASKS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionId, ActionsSettingsV1, FeatureId, CodingPromptBehaviorV1 } from '@happier-dev/protocol';
import { agentHasNativeTaskWorkStateSource } from '@/agent/prompting/coding/providerPromptBehaviorRegistry';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { AgentRuntimeJsonValueV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import type { AgentSessionNativeToolDescriptor } from '@happier-dev/plugin-sdk/agents/runtime';
import { z } from 'zod/mini';

import { bindContextualActionToolInput, projectSessionBoundActionToolInputSchema } from './actionToolContext';
import { isBuiltInHappierToolAdmitted, listBuiltInHappierTools } from './listBuiltInHappierTools';
import { createSessionActionSettingsView, type RuntimeActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resolveActionsSettingsWithEnvironmentOverride } from '@/settings/actionsSettings';
import { projectMcpToolInputJsonSchema } from '@/mcp/server/projectMcpToolInputJsonSchema';
import { mergeRequiredDirectActionIds, resolveProjectComputeDirectActionIds } from '@/mcp/server/projectComputeToolExposure';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';

// Native tool JSON Schema presentation depends only on the schema identity and
// which contextual default field names are bound, never on Session-specific values.
const projectedNativeToolInputSchemas = new WeakMap<
  object,
  Map<string, ReturnType<typeof AgentRuntimeJsonValueV1Schema.parse>>
>();

function projectJsonSchema(schema: unknown) {
  const jsonSchema = schema instanceof z.core.$ZodType
    ? zodSchemaToJsonSchemaObject(schema, { reused: 'ref' })
    : schema;
  const objectSchema = jsonSchema && typeof jsonSchema === 'object' && !Array.isArray(jsonSchema)
    ? projectMcpToolInputJsonSchema(jsonSchema as Readonly<Record<string, unknown>>)
    : jsonSchema;
  return AgentRuntimeJsonValueV1Schema.parse(objectSchema);
}

function readProjectedNativeToolInputSchema(params: Readonly<{
  actionId: string | undefined;
  inputSchema: unknown;
  contextualDefaults: Parameters<typeof bindContextualActionToolInput>[0]['contextualDefaults'];
  context: Parameters<typeof bindContextualActionToolInput>[0]['context'];
}>) {
  const fields = params.actionId
    ? Object.keys(bindContextualActionToolInput({
        actionId: params.actionId,
        input: {},
        context: params.context,
        contextualDefaults: params.contextualDefaults,
      }) as Record<string, unknown>)
    : [];
  const cacheKey = fields.length === 0 ? '' : fields.length === 1 ? fields[0]! : fields.sort().join('\0');
  const cacheTarget = params.inputSchema && typeof params.inputSchema === 'object' ? params.inputSchema : null;
  if (cacheTarget) {
    const cached = projectedNativeToolInputSchemas.get(cacheTarget)?.get(cacheKey);
    if (cached !== undefined) return cached;
  }
  const projectedSchema = params.actionId && fields.length > 0
    ? projectSessionBoundActionToolInputSchema({
        actionId: params.actionId,
        inputSchema: params.inputSchema,
        contextualDefaults: params.contextualDefaults,
        context: params.context,
        optionalFieldNames: fields,
      })
    : params.inputSchema;
  const projected = projectJsonSchema(projectedSchema);
  if (cacheTarget) {
    let entries = projectedNativeToolInputSchemas.get(cacheTarget);
    if (!entries) {
      entries = new Map();
      projectedNativeToolInputSchemas.set(cacheTarget, entries);
    }
    entries.set(cacheKey, projected);
  }
  return projected;
}

function isSessionAgentToolAvailableWithSettings(params: Readonly<{
  toolName: string;
  accountSettings: Readonly<Record<string, unknown>>;
  profileId?: string | null;
  codingPromptBehavior?: CodingPromptBehaviorV1 | null;
  actionsSettings: ActionsSettingsV1;
  surface?: 'agent' | 'voice';
  happierToolsEnabled?: boolean;
  requiredDirectActionIds?: readonly ActionId[];
}>): boolean {
  if (params.toolName === 'change_title' && (params.codingPromptBehavior === null || (params.codingPromptBehavior ?? resolveEffectiveCodingPromptBehaviorV1({
    settings: params.accountSettings,
    profileId: params.profileId ?? null,
  })).sessionTitleUpdates === 'disabled')) {
    return false;
  }
  const actionsSettings = params.actionsSettings;
  const isActionEnabled = (actionId: ActionId) => isActionEnabledByActionsSettings(
    actionId,
    actionsSettings,
    { surface: params.surface ?? 'agent', placement: null },
  );
  return isBuiltInHappierToolAdmitted(params.toolName, {
    surface: params.surface ?? 'agent',
    actionsSettings,
    isActionEnabled,
    happierToolsEnabled: params.happierToolsEnabled,
    requiredDirectActionIds: params.requiredDirectActionIds,
  });
}

export function isSessionAgentToolAvailable(params: Readonly<{
  toolName: string;
  accountSettings: Readonly<Record<string, unknown>>;
  profileId?: string | null;
  codingPromptBehavior?: CodingPromptBehaviorV1 | null;
  happierToolsEnabled?: boolean;
  /** Tools the Session's own tool server adds to the default ones. */
  requiredDirectActionIds?: readonly ActionId[];
}>): boolean {
  return isSessionAgentToolAvailableWithSettings({
    ...params,
    actionsSettings: resolveActionsSettingsWithEnvironmentOverride(params.accountSettings),
  });
}

export function isSessionAgentChangeTitleToolAvailable(params: Omit<Parameters<typeof isSessionAgentToolAvailable>[0], 'toolName'>): boolean {
  return isSessionAgentToolAvailable({ ...params, toolName: 'change_title' });
}

export function resolveSessionNativeToolDescriptors(params: Readonly<{
  surface?: 'agent' | 'voice';
  agentId?: string | null;
  accountSettings: Readonly<Record<string, unknown>>;
  profileId?: string | null;
  codingPromptBehavior?: CodingPromptBehaviorV1 | null;
  sessionId: string;
  createdAsBot?: boolean;
  actionsSettingsProvider?: RuntimeActionSettingsProvider;
  readSessionMetadata?: Parameters<typeof createSessionActionSettingsView>[1];
  happierToolsEnabled?: boolean;
  sessionMachineId?: string | null;
  sessionRootPath?: string | null;
  sessionWorkspace?: WorkspaceAddressV1 | null;
  memoryRecallGuidanceEnabled: boolean;
  /** Resolved from current host Session metadata, never Agent arguments. */
  sessionMemoryEnabled?: boolean;
  /** Current decision for the Session runtime's exact Home. Missing is fail-closed. */
  isServerFeatureEnabled?: (featureId: FeatureId) => boolean;
  /** Exact external Action tools admitted by the daemon catalog owner. */
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
}>): readonly AgentSessionNativeToolDescriptor[] {
  const provider = params.actionsSettingsProvider ?? { getActionsSettings: () => resolveActionsSettingsWithEnvironmentOverride(params.accountSettings) };
  const behavior = params.codingPromptBehavior === undefined ? resolveEffectiveCodingPromptBehaviorV1({
    settings: params.accountSettings,
    profileId: params.profileId ?? null,
  }) : params.codingPromptBehavior;
  const actionsSettings = createSessionActionSettingsView(provider,
    params.readSessionMetadata ?? (() => ({ createdAsBot: params.createdAsBot })), params.surface, () => behavior).getActionsSettings();
  const resolvedSurface = params.surface ?? 'agent';
  const suppressSessionTasks = resolvedSurface === 'agent' && agentHasNativeTaskWorkStateSource(params.agentId);
  const isActionEnabled = (actionId: ActionId) => (
    !(suppressSessionTasks && actionId === SESSION_TASKS_SET_ACTION_ID_V1)
    && isActionEnabledByActionsSettings(
      actionId,
      actionsSettings,
      { surface: resolvedSurface, placement: null },
    )
  );
  const titleUpdatesEnabled = isSessionAgentToolAvailableWithSettings({
    toolName: 'change_title',
    accountSettings: params.accountSettings,
    profileId: params.profileId,
    codingPromptBehavior: behavior,
    actionsSettings,
    surface: params.surface,
  });
  const surface = params.surface ?? 'agent';
  const requiredDirectActionIds = mergeRequiredDirectActionIds(
    params.memoryRecallGuidanceEnabled ? MEMORY_RECALL_GUIDANCE_REQUIRED_ACTION_IDS : [],
    resolveProjectComputeDirectActionIds({
      surface,
      sessionRootPath: params.sessionRootPath ?? null,
      sessionWorkspace: params.sessionWorkspace ?? null,
    }),
  ) ?? [];
  const tools = listBuiltInHappierTools({
    surface,
    happierToolsEnabled: params.happierToolsEnabled,
    actionsSettings,
    isActionEnabled,
    sessionMemoryEnabled: params.surface === 'voice' ? undefined : params.sessionMemoryEnabled === true,
    isServerFeatureEnabled: params.isServerFeatureEnabled ?? (() => false),
    requiredDirectActionIds,
    pluginToolCatalog: params.pluginToolCatalog,
  });

  const toolContext = {
    defaultSessionId: params.sessionId,
    defaultSessionMachineId: params.sessionMachineId ?? null,
    defaultSessionRootPath: params.sessionRootPath ?? null,
    defaultSessionWorkspace: params.sessionWorkspace ?? null,
  };

  return Object.freeze(tools.flatMap((tool) => {
    if (tool.name === 'change_title' && !titleUpdatesEnabled) return [];
    return [Object.freeze({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: readProjectedNativeToolInputSchema({
        actionId: tool.actionId,
        inputSchema: tool.inputSchema,
        contextualDefaults: tool.contextualDefaults ?? null,
        context: toolContext,
      }),
    })];
  }));
}
