import { projectWorkflowHomeDisabledActionFailureV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import {
  type ActionId,
  type ActionExecutorContext,
  type ActionsSettingsV1,
  type ApprovalRequestOriginV1,
  type ResolvedActionOption,
  type ReviewCommentPrincipalHeaderV1,
} from '@happier-dev/protocol';
import {
  getActionToolIdForToolName,
  isActionDirectToolAvailableOnToolSurface,
  resolveActionToolCatalogAvailability,
  resolveDiscoveredPluginActionAvailability,
} from './actionToolCatalog';
import { ActionDefinitionV1Schema, type ActionDefinitionV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { projectActionAgentToolOutput } from '@happier-dev/protocol/actions/actionSpecs';
import { EXECUTION_RUN_WAIT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isAgentStartActionInvocationV1, requiresActionAgentWorkPolicyV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { normalizeExecutionRunToolResult } from './executionRunToolResult';
import type { AgentActionExecuteResult } from './types';
import { isProviderActionIdV1 } from '@happier-dev/protocol/providers/providerActionIdsV1';
import { readProviderOutputRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import type { ReviewCommentAgentActorResolver } from '@/agent/runtime/bridges/executionRun/backendTargets';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { readWorkspacePathSpellingV1, resolveWorkspaceSubpathV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { bindContextualActionToolInput, normalizeActionExecuteInput } from './actionToolContext';
import { materializeActionRequestAttributionV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

type ActionExecutorResult = AgentActionExecuteResult;
type RuntimeRunContext = Pick<ActionExecutorContext, 'runtimeRunId' | 'runtimeRunOccurrenceId'>;

type ActionExecutorLike = Readonly<{
  execute: (
    actionId: ActionId,
    input: unknown,
    ctx: Readonly<{
      defaultSessionId?: string;
      defaultSessionMachineId?: string | null;
      surface: import('./actionToolCatalog').HappierBuiltInToolSurface;
      authority?: 'account_automation';
      approvalOrigin?: ApprovalRequestOriginV1 | null;
      callerPermissionMode?: string | null;
      causalPermissionAuthority?: unknown;
      nativeRealtimeInput?: true;
      actionRequestAttributionV1?: ActionRequestAttributionV1;
      sessionInputSource?: unknown;
      sessionAgentSpawnPolicyV1?: unknown;
      runtimeRunId?: string;
      runtimeRunOccurrenceId?: string;
      actionsSettings?: ActionsSettingsV1 | null;
      actionRequestId?: string | null;
      signal?: AbortSignal;
      onWaitSnapshot?: (snapshot: unknown) => void | Promise<void>;
      operationOwnerUpdate?: ActionExecutorContext['operationOwnerUpdate'];
      expectedContributorOccurrenceId?: string;
      sessionListAccess?: 'current_session' | 'led_subtree';
      reviewCommentPrincipal?: ReviewCommentPrincipalHeaderV1;
      prepareContributedToolInput?: ActionExecutorContext['prepareContributedToolInput'];
    }>,
    definition?: ActionDefinitionV1,
  ) => Promise<ActionExecutorResult>;
}>;

type ActionToolBridgeResult =
  | Extract<AgentActionExecuteResult, { ok: true }>
  | ActionExecuteFailure;

type DynamicActionOptionsResult = Readonly<{
  actionId: ActionId | null;
  fieldPath: string | null;
  optionsSourceId: string | null;
  options: readonly ResolvedActionOption[];
}>;

type DynamicActionOptionsBridgeResult =
  | Readonly<{ ok: true; result: DynamicActionOptionsResult }>
  | ActionExecuteFailure;

export type ResolveActionOptionsInput = Readonly<{
  actionId: ActionId | null;
  fieldPath: string | null;
  optionsSourceId: string | null;
  sessionId: string | null;
  limit: number | null;
  query: string | null;
}> & Readonly<Record<string, unknown>>;

export type ActionToolExecutionOptions = Readonly<{
  signal?: AbortSignal;
  onWaitSnapshot?: (snapshot: unknown) => void | Promise<void>;
  operationOwnerUpdate?: ActionExecutorContext['operationOwnerUpdate'];
  approvalOrigin?: ApprovalRequestOriginV1 | null;
  /** Host-stamped invocation identity; independent from descriptive transcript provenance. */
  actionRequestId?: string | null;
}>;

function normalizeActionExecutorFailure(result: Extract<ActionExecutorResult, { ok: false }>): ActionExecuteFailure {
  const { operationCredentialUses: _operationCredentialUses, ...failure } = result;
  return failure;
}

function normalizeActionExecutorSuccess(
  result: Extract<ActionExecutorResult, { ok: true }>,
  output: unknown,
): ActionToolBridgeResult {
  return {
    ok: true,
    result: output,
    ...(result.allowedInSession ? { allowedInSession: result.allowedInSession } : {}),
    ...(result.automationNotices ? { automationNotices: result.automationNotices } : {}),
    ...(result.startedSessionResult ? { startedSessionResult: result.startedSessionResult } : {}),
  };
}

function normalizeActionToolResult(
  actionId: string,
  result: ActionExecutorResult,
  input: unknown,
  agentReply: boolean,
): ActionToolBridgeResult {
  if (!result.ok) return normalizeActionExecutorFailure(result);
  if (isInputRecord(result.result) && result.result.kind === 'approval_request_created') {
    return normalizeActionExecutorSuccess(result, result.result);
  }
  if (isProviderActionIdV1(actionId)) {
    const refusal = readProviderOutputRefusalV1(result.result);
    if (refusal) return { ...refusal, ...(result.automationNotices ? { automationNotices: result.automationNotices } : {}) };
  }
  if (!actionId.startsWith('execution.run.')) {
    const output = agentReply ? projectActionAgentToolOutput(actionId, result.result) : result.result;
    return normalizeActionExecutorSuccess(result, output);
  }

  const normalized = normalizeExecutionRunToolResult(
    result.result,
    actionId === EXECUTION_RUN_WAIT_ACTION_ID_V1
      ? { runId: readTrimmedStringField(isInputRecord(input) ? input : {}, 'runId') }
      : undefined,
  );
  if (normalized.ok) return normalizeActionExecutorSuccess(result, normalized.result);
  return result.automationNotices ? { ...normalized, automationNotices: result.automationNotices } : normalized;
}

async function buildActionExecutorContext(params: Readonly<{
  actionId: string;
  input: unknown;
  defaultSessionId?: string;
  defaultSessionMachineId?: string | null;
  defaultSessionProjectIds?: readonly string[];
  surface: import('./actionToolCatalog').HappierBuiltInToolSurface;
  options?: ActionToolExecutionOptions;
  resolveCallerPermissionMode?: (() => Promise<string | null> | string | null) | null;
  resolveActiveTurnPermissionWitness?: (() => Promise<unknown> | unknown) | null;
  sessionInputVia?: 'action' | 'mcp';
  sessionAgentSpawnPolicyV1?: unknown;
  getSessionAgentSpawnPolicyV1?: ((signal?: AbortSignal) => unknown) | null;
  resolveRuntimeRunContext?: () => RuntimeRunContext | undefined;
  actionsSettings?: ActionsSettingsV1 | null;
  expectedContributorOccurrenceId?: string;
  sessionListAccess?: 'current_session' | 'led_subtree';
  resolveReviewCommentActor?: ReviewCommentAgentActorResolver | null;
}>): Promise<Readonly<{
  defaultSessionId?: string;
  defaultSessionMachineId?: string | null;
  defaultSessionProjectIds?: readonly string[];
  surface: import('./actionToolCatalog').HappierBuiltInToolSurface;
  approvalOrigin?: ApprovalRequestOriginV1 | null;
  authority?: 'account_automation';
  callerPermissionMode?: string | null;
  causalPermissionAuthority?: unknown;
  nativeRealtimeInput?: true;
  signal?: AbortSignal;
  actionRequestAttributionV1?: ActionRequestAttributionV1;
  sessionInputSource?: unknown;
  sessionAgentSpawnPolicyV1?: unknown;
  actionsSettings?: ActionsSettingsV1 | null;
  runtimeRunId?: string;
  runtimeRunOccurrenceId?: string;
  actionRequestId?: string | null;
  expectedContributorOccurrenceId?: string;
  sessionListAccess?: 'current_session' | 'led_subtree';
  reviewCommentPrincipal?: ReviewCommentPrincipalHeaderV1;
  onWaitSnapshot?: (snapshot: unknown) => void | Promise<void>;
  operationOwnerUpdate?: ActionExecutorContext['operationOwnerUpdate'];
}>> {
  const shouldReadCallerPermissionMode = (params.surface === 'agent' || params.surface === 'voice')
    && typeof params.resolveCallerPermissionMode === 'function';
  const hasActiveTurnPermissionWitnessResolver =
    params.surface !== 'cli'
    && typeof params.resolveActiveTurnPermissionWitness === 'function';
  let callerPermissionMode: string | null = null;
  let causalPermissionAuthority: unknown = null;
  let activeTurnAttribution: unknown;
  let activeDiscussionAddressing: unknown;
  let activeTurnId: string | null = null;
  let activeInputId: string | null = null;
  let requestLocalId: string | undefined;
  let nativeRealtimeInput = false;
  let admissionSignal: AbortSignal | undefined;
  const [resolvedCallerPermissionMode, witnessOutcome, reviewActor] = await Promise.all([
    shouldReadCallerPermissionMode ? params.resolveCallerPermissionMode!() : null,
    hasActiveTurnPermissionWitnessResolver
      ? Promise.resolve()
          .then(() => params.resolveActiveTurnPermissionWitness!())
          .then((value) => ({ ok: true as const, value }))
          .catch(() => ({ ok: false as const }))
      : null,
    params.surface !== 'cli' ? params.resolveReviewCommentActor?.(params.defaultSessionId) ?? null : null,
  ]);
  callerPermissionMode = resolvedCallerPermissionMode;
  if (witnessOutcome) {
    if (witnessOutcome.ok) {
      const witness = isInputRecord(witnessOutcome.value) ? witnessOutcome.value : null;
      requestLocalId = typeof witness?.requestLocalId === 'string' ? witness.requestLocalId : undefined;
      nativeRealtimeInput = isInputRecord(witness?.nativeRealtimeAdmission);
      admissionSignal = witness?.signal instanceof AbortSignal ? witness.signal : undefined;
      if (nativeRealtimeInput) callerPermissionMode = typeof witness?.callerPermissionMode === 'string'
        ? witness.callerPermissionMode : null;
      causalPermissionAuthority = witness?.causalPermissionAuthority ?? null;
      activeTurnAttribution = witness?.actionRequestAttributionV1;
      activeDiscussionAddressing = witness?.discussionAddressing;
      activeTurnId = typeof witness?.turnId === 'string' && witness.turnId.trim().length > 0
        ? witness.turnId.trim()
        : null;
      const sourceInputId = witness?.sourceInputId === null ? undefined : witness?.sourceInputId ?? witness?.inputId;
      activeInputId = typeof sourceInputId === 'string' && sourceInputId.trim().length > 0
        ? sourceInputId.trim()
        : null;
    } else {
      // An active-turn reader failure is non-authorizing; do not fall back to
      // the mutable Session permission mode for an agent-originated call.
      causalPermissionAuthority = null;
    }
  }
  const signal = params.options?.signal && admissionSignal
    ? AbortSignal.any([params.options.signal, admissionSignal]) : params.options?.signal ?? admissionSignal;
  const sessionAgentSpawnPolicyV1 =
    params.getSessionAgentSpawnPolicyV1 && (requiresActionAgentWorkPolicyV1(params.actionId)
      || isAgentStartActionInvocationV1(params.actionId, isInputRecord(params.input) ? params.input : {}))
      ? await params.getSessionAgentSpawnPolicyV1(signal)
      : params.sessionAgentSpawnPolicyV1;
  const origin = params.options?.approvalOrigin;
  const runtimeRunContext = (params.surface === 'agent' || params.surface === 'voice')
    ? params.resolveRuntimeRunContext?.()
    : undefined;
  const explicitActionRequestId = params.options?.actionRequestId;
  const actionRequestId = typeof explicitActionRequestId === 'string'
    && explicitActionRequestId.trim().length > 0
    ? explicitActionRequestId.trim()
    : origin
      ? [origin.toolCallId, origin.mcpRequestId, origin.messageId, origin.parentMessageId]
          .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
          ?.trim() ?? null
      : null;
  return {
    defaultSessionId: params.defaultSessionId,
    ...runtimeRunContext,
    ...(params.defaultSessionMachineId ? { defaultSessionMachineId: params.defaultSessionMachineId } : {}),
    ...(params.defaultSessionProjectIds ? { defaultSessionProjectIds: params.defaultSessionProjectIds } : {}),
    surface: params.surface,
    ...(reviewActor && reviewActor.sessionId === params.defaultSessionId ? { reviewCommentPrincipal: { actor: reviewActor } } : {}),
    ...(params.surface === 'agent' ? { authority: 'account_automation' as const } : {}),
    ...(params.sessionListAccess ? { sessionListAccess: params.sessionListAccess } : {}),
    ...(params.options?.approvalOrigin ? { approvalOrigin: params.options.approvalOrigin } : {}),
    ...(signal ? { signal } : {}),
    ...(nativeRealtimeInput ? { nativeRealtimeInput: true as const } : {}),
    ...(params.options?.onWaitSnapshot ? { onWaitSnapshot: params.options.onWaitSnapshot } : {}),
    ...(params.options?.operationOwnerUpdate ? { operationOwnerUpdate: params.options.operationOwnerUpdate } : {}),
    ...(actionRequestId ? { actionRequestId } : {}),
    ...(callerPermissionMode ? { callerPermissionMode } : {}),
    ...(hasActiveTurnPermissionWitnessResolver
      ? { causalPermissionAuthority: causalPermissionAuthority ?? null }
      : {}),
    ...(activeTurnAttribution !== undefined
      ? { actionRequestAttributionV1: materializeActionRequestAttributionV1(activeTurnAttribution) }
      : {}),
    ...(hasActiveTurnPermissionWitnessResolver && activeTurnId && params.defaultSessionId
      ? {
          sessionInputSource: {
            sourceSessionId: params.defaultSessionId,
            sourceTurnId: activeTurnId,
            ...(activeInputId ? { sourceInputId: activeInputId } : {}),
            ...(requestLocalId ? { requestLocalId } : {}),
            ...(activeDiscussionAddressing !== undefined ? { discussionAddressing: activeDiscussionAddressing } : {}),
            via: params.sessionInputVia ?? 'action',
          },
        }
      : {}),
    ...(sessionAgentSpawnPolicyV1 !== undefined
      ? { sessionAgentSpawnPolicyV1 }
      : {}),
    ...(params.expectedContributorOccurrenceId
      ? { expectedContributorOccurrenceId: params.expectedContributorOccurrenceId }
      : {}),
    actionsSettings: params.actionsSettings ?? null,
  };
}

type PluginToolOccurrenceIndex = Readonly<{
  byActionId: ReadonlyMap<string, string | null>;
  byActionAndToolName: ReadonlyMap<string, string | null>;
}>;

const occurrenceIndexByPluginCatalog = new WeakMap<readonly ProjectedPluginToolCatalogEntry[], PluginToolOccurrenceIndex>();

function getPluginToolOccurrenceIndex(
  pluginToolCatalog: readonly ProjectedPluginToolCatalogEntry[],
): PluginToolOccurrenceIndex {
  const cached = occurrenceIndexByPluginCatalog.get(pluginToolCatalog);
  if (cached) return cached;
  const byActionId = new Map<string, string | null>();
  const byActionAndToolName = new Map<string, string | null>();
  for (let i = 0; i < pluginToolCatalog.length; i += 1) {
    const tool = pluginToolCatalog[i]!;
    const occurrenceId = tool.expectedContributorOccurrenceId?.trim();
    if (!occurrenceId) continue;
    const prevByAction = byActionId.get(tool.actionId);
    if (prevByAction === undefined) byActionId.set(tool.actionId, occurrenceId);
    else if (prevByAction !== occurrenceId) byActionId.set(tool.actionId, null);

    const compositeKey = `${tool.actionId}\0${tool.name}`;
    const prevByTool = byActionAndToolName.get(compositeKey);
    if (prevByTool === undefined) byActionAndToolName.set(compositeKey, occurrenceId);
    else if (prevByTool !== occurrenceId) byActionAndToolName.set(compositeKey, null);
  }
  const index: PluginToolOccurrenceIndex = { byActionId, byActionAndToolName };
  occurrenceIndexByPluginCatalog.set(pluginToolCatalog, index);
  return index;
}

function resolveExpectedContributorOccurrenceId(params: Readonly<{
  actionId: string;
  toolName?: string;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
}>): string | undefined {
  const catalog = params.pluginToolCatalog;
  if (!catalog || catalog.length === 0) return undefined;
  const index = getPluginToolOccurrenceIndex(catalog);
  const resolved = params.toolName === undefined
    ? index.byActionId.get(params.actionId)
    : index.byActionAndToolName.get(`${params.actionId}\0${params.toolName}`);
  return typeof resolved === 'string' ? resolved : undefined;
}

function isInputRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStringField(record: Record<string, unknown>, field: string): string | null {
  const value = record[field];
  return typeof value === 'string' ? value : null;
}

function readTrimmedStringField(record: Record<string, unknown>, field: string): string {
  return readStringField(record, field)?.trim() ?? '';
}

function readActionOptionsPayload(payload: unknown): DynamicActionOptionsResult | null {
  if (!isInputRecord(payload)) return null;
  const actionId = readStringField(payload, 'actionId');
  const fieldPath = readStringField(payload, 'fieldPath');
  const optionsSourceId = readStringField(payload, 'optionsSourceId');
  const optionsCandidate = payload.options;

  return {
    actionId: actionId as ActionId | null,
    fieldPath,
    optionsSourceId,
    options: Array.isArray(optionsCandidate) ? optionsCandidate as readonly ResolvedActionOption[] : [],
  };
}

function validateContextualActionInput(actionId: string, actionInput: unknown): ActionToolBridgeResult | null {
  if (actionId !== 'projects.compute.exec' || !isInputRecord(actionInput)) return null;
  const cwd = actionInput.cwd;
  const workspace = isInputRecord(actionInput.workspace) ? actionInput.workspace : null;
  const rootPath = readWorkspacePathSpellingV1(workspace?.rootPath);
  if (typeof cwd !== 'string' || !rootPath) return null;
  const resolved = resolveWorkspaceSubpathV1(rootPath, cwd);
  if (!resolved.ok) {
    return {
      ok: false,
      errorCode: resolved.reason === 'outside_root' ? 'outside_root' : 'invalid_action_input',
      error: 'Working directory must stay within the workspace root.',
    };
  }
  return null;
}

export function createActionToolExecutorBridge(params: Readonly<{
  /** The executor consumes the private input binder at its contributed Action placement owner. */
  prepareContributedToolInputAtExecution?: boolean;
  executor: ActionExecutorLike;
  isActionEnabled?: (id: ActionId) => boolean;
  surface?: import('./actionToolCatalog').HappierBuiltInToolSurface;
  actionsSettings?: ActionsSettingsV1 | null;
  getActionsSettings?: (() => ActionsSettingsV1 | null) | null;
  resolveCallerPermissionMode?: (() => Promise<string | null> | string | null) | null;
  resolveActiveTurnPermissionWitness?: (() => Promise<unknown> | unknown) | null;
  /** Reads the caller's admitted Session identity (live host client or ingress binding), never tool arguments. */
  resolveReviewCommentActor?: ReviewCommentAgentActorResolver | null;
  sessionInputVia?: 'action' | 'mcp';
  sessionAgentSpawnPolicyV1?: unknown;
  getSessionAgentSpawnPolicyV1?: ((signal?: AbortSignal) => unknown) | null;
  resolveRuntimeRunContext?: () => RuntimeRunContext | undefined;
  registry?: ResolvedContributionRegistry;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
  requiredDirectActionIds?: readonly ActionId[];
  getRequiredDirectActionIds?: ((sessionWorkspace?: WorkspaceAddressV1 | null) => readonly ActionId[] | undefined) | null;
  /** Map from the same admitted inventory used by tool registration. */
  actionToolNameToId?: ReadonlyMap<string, string>;
  getActionToolNameToId?: (() => ReadonlyMap<string, string> | undefined) | null;
  defaultSessionMachineId?: string | null;
  defaultSessionRootPath?: string | null;
  defaultSessionServerId?: string | null;
  defaultSessionWorkspace?: WorkspaceAddressV1 | null;
  getDefaultSessionWorkspace?: (() => WorkspaceAddressV1 | null) | null;
  /** The Session's Project as its host already holds it. */
  getDefaultSessionProjectKey?: () => string | null | undefined;
  /** Exact host-owned Session corpus available to non-Agent tool surfaces. */
  resolveSessionListAccess?: (defaultSessionId: string) => 'current_session' | 'led_subtree' | undefined;
}>): Readonly<{
  executeActionByToolName: (
    toolName: string,
    toolArgs: unknown,
    defaultSessionId: string | undefined,
    options?: ActionToolExecutionOptions,
  ) => Promise<ActionToolBridgeResult>;
  resolveActionOptions: (args: ResolveActionOptionsInput, defaultSessionId: string | undefined) => Promise<DynamicActionOptionsBridgeResult | null>;
  isActionEnabled: (id: ActionId) => boolean;
}> {
  const isActionEnabled = params.isActionEnabled ?? (() => true);
  const surface = params.surface ?? 'agent';
  const finishAction = (actionId: string, result: ActionExecutorResult, input: unknown) =>
    normalizeActionToolResult(actionId, result, input, surface === 'agent' || surface === 'mcp');
  const readActionsSettings = () => params.getActionsSettings?.() ?? params.actionsSettings ?? null;
  const readDefaultSessionWorkspace = () => params.getDefaultSessionWorkspace
    ? params.getDefaultSessionWorkspace()
    : params.defaultSessionWorkspace;
  const readDefaultSessionProjectIds = () => [params.getDefaultSessionProjectKey?.(), readDefaultSessionWorkspace()?.workspaceId]
    .filter((id): id is string => Boolean(id));
  const readRequiredDirectActionIds = (sessionWorkspace?: WorkspaceAddressV1 | null) => params.getRequiredDirectActionIds
    ? params.getRequiredDirectActionIds(sessionWorkspace)
    : params.requiredDirectActionIds;
  const resolveAvailability = (actionId: string, toolName?: string, currentActionsSettings?: ActionsSettingsV1 | null) => resolveActionToolCatalogAvailability({
    actionId,
    toolName,
    surface,
    isActionEnabled,
    actionsSettings: currentActionsSettings === undefined ? readActionsSettings() : currentActionsSettings,
    registry: params.registry,
    pluginToolCatalog: params.pluginToolCatalog,
  });

  return {
    executeActionByToolName: async (toolName, toolArgs, defaultSessionId, options) => {
      // Voice's tool host lives in its carrier Session. The answering App
      // owns the working coding target and resolves omission there.
      const defaultSessionWorkspace = readDefaultSessionWorkspace();
      const currentActionsSettings = readActionsSettings();
      const toolContext = { ...(surface === 'voice' ? {} : { defaultSessionId }),
        defaultSessionServerId: params.defaultSessionServerId,
        defaultSessionMachineId: params.defaultSessionMachineId, defaultSessionRootPath: params.defaultSessionRootPath,
        defaultSessionWorkspace };
      if (toolName === 'action_execute') {
        const argsRecord = isInputRecord(toolArgs) ? toolArgs : null;
        const actionId = argsRecord ? readTrimmedStringField(argsRecord, 'actionId') : '';
        if (!actionId) {
          return { ok: false, errorCode: 'invalid_action_input', error: 'Missing actionId' };
        }
        // External MCP parity with the SDK target: Home admission decides reach.
        const targetMachineId = argsRecord ? readTrimmedStringField(argsRecord, 'machineId') : '';
        if (targetMachineId && surface !== 'mcp') {
          return { ok: false, errorCode: 'invalid_action_input', error: 'machineId is accepted only by external MCP' };
        }
        const builtExecutorContext = await buildActionExecutorContext({
          actionId,
          input: argsRecord?.input,
          defaultSessionId,
          defaultSessionMachineId: params.defaultSessionMachineId,
          defaultSessionProjectIds: readDefaultSessionProjectIds(),
          surface,
          options,
          resolveCallerPermissionMode: params.resolveCallerPermissionMode,
          resolveActiveTurnPermissionWitness: params.resolveActiveTurnPermissionWitness,
          resolveReviewCommentActor: params.resolveReviewCommentActor,
          sessionInputVia: params.sessionInputVia,
          sessionAgentSpawnPolicyV1: params.sessionAgentSpawnPolicyV1,
          getSessionAgentSpawnPolicyV1: params.getSessionAgentSpawnPolicyV1 ?? null,
          resolveRuntimeRunContext: params.resolveRuntimeRunContext,
          actionsSettings: currentActionsSettings,
          sessionListAccess: defaultSessionId ? params.resolveSessionListAccess?.(defaultSessionId) : undefined,
          expectedContributorOccurrenceId: resolveExpectedContributorOccurrenceId({ actionId, pluginToolCatalog: params.pluginToolCatalog }),
        });
        const executorContext = targetMachineId
          ? { ...builtExecutorContext, externalActionTarget: { kind: 'machine' as const, machineId: targetMachineId } }
          : builtExecutorContext;
        const authoredInput = argsRecord && Object.prototype.hasOwnProperty.call(argsRecord, 'input')
          ? normalizeActionExecuteInput(argsRecord.input) : {};
        if (parseQualifiedPluginActionId(actionId)) {
          const prepareContributedToolInput: NonNullable<ActionExecutorContext['prepareContributedToolInput']> = definition => {
            if (definition.id !== actionId) {
              return { ok: false, errorCode: 'action_disabled', error: 'Action is unavailable' };
            }
            const availability = resolveDiscoveredPluginActionAvailability({
              actionId, surfaces: definition.surfaces, surface, actionsSettings: executorContext.actionsSettings,
              actionDefinition: definition,
            });
            if (!availability.available) {
              return projectWorkflowHomeDisabledActionFailureV1(availability.featureDecision)
            ?? { ok: false, errorCode: 'action_disabled', error: 'Action is disabled', details: availability };
            }
            return { ok: true, input: bindContextualActionToolInput({
              actionId, input: authoredInput, contextualDefaults: definition.contextualDefaults,
              context: toolContext, registry: params.registry, pluginToolCatalog: params.pluginToolCatalog,
            }) };
          };
          if (params.prepareContributedToolInputAtExecution) {
            return finishAction(actionId, await params.executor.execute(actionId as ActionId, authoredInput, {
              ...executorContext, prepareContributedToolInput,
            }), authoredInput);
          }
          const discovery = await params.executor.execute('action.spec.get', { id: actionId }, executorContext);
          if (!discovery.ok) return normalizeActionExecutorFailure(discovery);
          const parsed = ActionDefinitionV1Schema.safeParse(isInputRecord(discovery.result) ? discovery.result.actionSpec : null);
          if (!parsed.success) return { ok: false, errorCode: 'action_disabled', error: 'Action is unavailable' };
          const prepared = prepareContributedToolInput(parsed.data);
          if (!prepared.ok) return prepared;
          return finishAction(actionId, await params.executor.execute(
            actionId as ActionId, prepared.input, executorContext, parsed.data,
          ), prepared.input);
        }
        const availability = resolveAvailability(actionId, undefined, executorContext.actionsSettings);
        if (!availability.available) {
          return projectWorkflowHomeDisabledActionFailureV1(availability.featureDecision)
            ?? { ok: false, errorCode: 'action_disabled', error: 'Action is disabled', details: availability };
        }
        const actionInput = bindContextualActionToolInput({
          actionId,
          input: authoredInput,
          context: toolContext,
          registry: params.registry,
          pluginToolCatalog: params.pluginToolCatalog,
        });
        const contextualFailure = validateContextualActionInput(actionId, actionInput);
        if (contextualFailure) return contextualFailure;
        return finishAction(actionId, await params.executor.execute(actionId as ActionId, actionInput, executorContext), actionInput);
      }

      const providedToolNameToId = params.getActionToolNameToId?.() ?? params.actionToolNameToId;
      // O(1) single-tool lookup: resolve only the requested tool instead of materializing
      // and checking every ActionSpec in the catalog.
      const actionId = providedToolNameToId ? providedToolNameToId.get(toolName)
        : getActionToolIdForToolName(toolName, {
          registry: params.registry,
          pluginToolCatalog: params.pluginToolCatalog,
        });
      if (!actionId) {
        return { ok: false, errorCode: 'unknown_tool', error: `Unknown action-backed tool: ${toolName}` };
      }
      const availability = resolveAvailability(actionId, toolName, currentActionsSettings);
      if (!availability.available) {
        return { ok: false, errorCode: 'action_disabled', error: 'Action is disabled', details: availability };
      }
      if (!providedToolNameToId && !isActionDirectToolAvailableOnToolSurface({
        actionId,
        toolName,
        surface,
        isActionEnabled,
        actionsSettings: currentActionsSettings,
        requiredDirectActionIds: readRequiredDirectActionIds(defaultSessionWorkspace),
        registry: params.registry,
        pluginToolCatalog: params.pluginToolCatalog,
      }, undefined, availability)) {
        return { ok: false, errorCode: 'unknown_tool', error: `Unknown action-backed tool: ${toolName}` };
      }

      const actionInput = bindContextualActionToolInput({
        actionId,
        input: toolArgs,
        context: toolContext,
        registry: params.registry,
        pluginToolCatalog: params.pluginToolCatalog,
      });
      const contextualFailure = validateContextualActionInput(actionId, actionInput);
      if (contextualFailure) return contextualFailure;
      return finishAction(actionId, await params.executor.execute(
        actionId as ActionId,
        actionInput,
        await buildActionExecutorContext({
          actionId,
          input: actionInput,
          defaultSessionId,
          defaultSessionMachineId: params.defaultSessionMachineId,
          defaultSessionProjectIds: readDefaultSessionProjectIds(),
          surface,
          options,
          resolveCallerPermissionMode: params.resolveCallerPermissionMode,
          resolveActiveTurnPermissionWitness: params.resolveActiveTurnPermissionWitness,
          resolveReviewCommentActor: params.resolveReviewCommentActor,
          sessionInputVia: params.sessionInputVia,
          sessionAgentSpawnPolicyV1: params.sessionAgentSpawnPolicyV1,
          getSessionAgentSpawnPolicyV1: params.getSessionAgentSpawnPolicyV1 ?? null,
          resolveRuntimeRunContext: params.resolveRuntimeRunContext,
          actionsSettings: currentActionsSettings,
          sessionListAccess: defaultSessionId ? params.resolveSessionListAccess?.(defaultSessionId) : undefined,
          expectedContributorOccurrenceId:
            resolveExpectedContributorOccurrenceId({
              actionId,
              toolName,
              pluginToolCatalog: params.pluginToolCatalog,
            }),
        }),
      ), actionInput);
    },
    resolveActionOptions: async (args, defaultSessionId) => {
      const {
        actionId,
        fieldPath,
        optionsSourceId,
        sessionId,
        limit,
        query,
        ...context
      } = args;
      const input: Record<string, unknown> = { ...context };
      if (actionId) input.actionId = actionId;
      if (fieldPath) input.fieldPath = fieldPath;
      if (optionsSourceId) input.optionsSourceId = optionsSourceId;
      if (sessionId) input.sessionId = sessionId;
      if (typeof limit === 'number') input.limit = limit;
      if (typeof query === 'string') input.query = query;

      const result = await params.executor.execute(
        'action.options.resolve',
        input,
        await buildActionExecutorContext({ actionId: 'action.options.resolve', input, defaultSessionId, surface,
          actionsSettings: readActionsSettings(), resolveCallerPermissionMode: params.resolveCallerPermissionMode,
          resolveActiveTurnPermissionWitness: params.resolveActiveTurnPermissionWitness,
          resolveReviewCommentActor: params.resolveReviewCommentActor,
          sessionInputVia: params.sessionInputVia,
          sessionListAccess: defaultSessionId ? params.resolveSessionListAccess?.(defaultSessionId) : undefined }),
      );
      if (!result.ok) {
        return normalizeActionExecutorFailure(result);
      }

      const payload = readActionOptionsPayload(result.result);
      if (!payload) {
        return {
          ok: false,
          errorCode: 'action_options_resolve_failed',
          error: 'Options source resolution failed',
        };
      }

      return {
        ok: true,
        result: payload,
      } satisfies DynamicActionOptionsBridgeResult;
    },
    isActionEnabled,
  };
}
