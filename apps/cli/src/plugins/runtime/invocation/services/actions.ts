import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { ARTIFACT_CREATE_ACTION_ID_V1, ARTIFACT_UPDATE_ACTION_ID_V1, isArtifactLocalBinaryTransferActionIdV1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { isSocialScheduledPostActionIdV1 } from '@happier-dev/protocol/growth/actionIdsSocialPostsV1';
import { DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { HostedAnalyticsSourceAddressV1Schema } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { observeHostedAnalyticsChanges } from '@/deployments/observeHostedAnalyticsChanges';
import {
    PluginError,
    isPluginError,
    readPluginErrorRequestIdV1,
    type JsonValue,
    type PluginInvocationCaller,
    type PluginInvocationContributionIdentity,
    type PluginInvocationOriginSurface,
    type PluginMachineMaterializationRefV1,
} from '@happier-dev/plugin-sdk';
import { isPluginActionHandlerInvocationNotStartedAdvisory } from '@happier-dev/cli-common/plugins/errors';
import { createPluginActionHandlerNotStartedError } from '@happier-dev/cli-common/plugins/registration/actionHandlerInvocation';
import { materializeActionRequestAttributionV1, readAuthenticatedActionRequesterAccountIdV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { BROWSER_VIEW_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { configuration } from '@/configuration';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { createHostReviewedChildPortV1, invokeHostReviewedChildV1, type createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createConfirmedSessionSendClaimV1, readInitiatingActionCallerV1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { isDiscussionAgentPublicationActionIdV1 } from '@happier-dev/protocol/discussions/idsV1';
import { readActionAutomationExecutionMachineV1 } from '@happier-dev/protocol/actions/executor/actionSettlement';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { InternalTaskDeleteInputSchema } from '@happier-dev/protocol/actions';
import { INTERNAL_TASK_EDIT_ACTION_ID_V1, INTERNAL_TASK_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionSpawnNewActionIdV1';
import { INTERNAL_TASK_SOURCE_V1 } from '@happier-dev/plugin-sdk/protocol';
import type {
    AdmittedTargetedOperationExecutionOptions,
    AdmittedTargetedOperationExecutionWithOriginOptions,
    AdmittedTargetedOperationExecutionHandle,
    ActionsService,
    ActionExecutionOptions,
    ContributedActionExecutionWithOriginOptions,
    ContributedActionExecutionWithOriginResult,
    PluginActionHandlerInvocation,
    PluginInvocableActionId,
} from '@happier-dev/plugin-sdk/actions';
import type {
    PluginCancellationOptions,
    PluginContributionRef } from '@happier-dev/plugin-sdk';
import type {
    PluginInvocationSurface,
} from '@happier-dev/plugin-sdk/interactions';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { isMountedScheduleChange } from '@happier-dev/protocol/actions/specs/workflows';
import { asksAfterTypedCommandV1 } from '@happier-dev/protocol/actions/typedCommandActionIds';
import { ACTION_INVOKE_ACTION_ID_V1, ActionIdSchema, isPluginRetainedInputActionIdV1, isScmReviewWorkspaceMaterializationActionIdV1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { originalPersonAwaitsLiveResult, readExplicitActionApprovalPreferenceV1, readPersonsYesV1, readWorkflowTokenApprovalSurface } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { resolveProfiledActionsSettingsV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { readPluginSurfaceRefusal } from '@happier-dev/protocol/actions/pluginActionSurface';
import { GITHUB_EVENT_SETUP_ACTIONS_V1 } from '@happier-dev/protocol/automations/event-setup-result';
import { ConnectedAccountActionFormTeamSelectionV1Schema } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { isJsonObject, sameStrictJsonValue, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps, ActionPluginCaller, ActionCaller, ActionId } from '@happier-dev/protocol/actions';
import { arePluginMachineMaterializationRefsEqual, getPluginMachineExecutionRouting, PluginMachineExecutionOriginV1Schema, PluginMachineExecutionRoutingV1Schema, type PluginMachineExecutionRoutingV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { readExecutionRunStartRunCreation, withExecutionRunStartFailureDetails } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { readPluginActionFailureAuthorPayload, readPluginActionFailureHandlerInvocation } from '@happier-dev/protocol/plugins/actions/invocation';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { DEFAULT_ACTIONS_SETTINGS_V1, type QualifiedConnectedAccountRef, type PluginMachineExecutionOriginV1 } from '@happier-dev/protocol';
import type { PluginUiSelectedActionInputCarrierV1, PluginUiTargetedContributionOperationV1 } from '@happier-dev/protocol/plugins/ui';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionSurfaceBindingContext } from '@happier-dev/protocol/actions/actionSpecs';
import type { AdmittedTargetedOperationExecutionRequest } from '../actions/executeContributedAction';
import { projectContributedChildContext, resolvePluginActionCaller, resolvePluginInvocationCallerExecutionOrigin } from './actionCaller';
import { readTurnSourceInput } from '@happier-dev/agent-session-host/runtimeTurnAdmissionWitness';
import type { AgentInvocationTurnAdmissionWitness, PluginExternalActionContext, PluginInvocationServicesSeed } from './types';
import { runTracedExternalActionInnerStage } from '@/daemon/externalActions/externalActionPhase';
import { resolveSessionRoleRpcOrigin } from '@/session/actions/sessionRoleRpcOrigin';
import { logger } from '@/ui/logger';
import { observeContributedActionRead } from './resourceActions';
import { PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contribution-identity';
import { validateActionSessionAddressV1, validateContributedActionSessionAddressV1 } from '@happier-dev/protocol/actions/executor/sessionTargets';
import { areServerProfileIdentifiersEquivalent } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import type { WorkflowActionApprovalContext } from '@/daemon/workflows/actionApproval';
import { ArtifactActionInputSchemasV1, ArtifactGetOutputV1ProtocolSchema, isDesignWorkArtifactUploadV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { observeAccountChangeRows } from '@/api/observeAccountChanges';
import { resolvePluginObservationAccount, type ReadLocalPluginObservationAccount } from './observationAccount';
import { matchesAdmittedReviewVerificationSuggestion } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';

export type PluginActionsServiceSeed = Readonly<{
    admittedRequesterAccountId?: PluginInvocationServicesSeed['admittedRequesterAccountId'];
    requesterAccount?: PluginInvocationServicesSeed['requesterAccount'];
    readApprovalProfileSelection?: PluginInvocationServicesSeed['readApprovalProfileSelection'];
    workflowActionContext?: import('./types').WorkflowAgentActionContext;
    processOwner?: PluginInvocationServicesSeed['processOwner'];
    sessionListAccess?: ActionExecutorContext['sessionListAccess'];
    plugin: Readonly<{ id: string; version: string }>;
    /** The host-stamped immediate contribution that owns this invocation. */
    contribution?: PluginInvocationContributionIdentity;
    /** Invocation completion, independent of the caller's Stop signal. */
    taskEditSettlementSignal?: AbortSignal;
    /** Exact process-local occurrence, projected only from host runtime ownership. */
    occurrenceId: string;
    /** Durable source custody, projected only from host runtime ownership. */
    sourceCustody?: import('@happier-dev/protocol').PluginSourceCustodyV1;
    correlationId?: string;
    requestId?: string;
    surface: PluginInvocationSurface;
    /** Host-stamped provenance from the invocation that created this service. */
    caller?: PluginInvocationCaller;
    /** Host-private original admission provenance, separate from immediate plugin authority. */
    initiatingActionCaller?: ActionCaller;
    startedBy?: ActionPluginCaller['startedBy'];
    /** Host-private external PAT authority; never projected into plugin input. */
    externalActionContext?: PluginExternalActionContext;
    /** Original admitted source, kept separate from this immediate plugin caller. */
    approvalContext?: ActionExecutorContext;
    /** Captured by the admitted containing Action's service owner. */
    resolveAccountSourceMachine?: PluginInvocationServicesSeed['resolveAccountSourceMachine'];
    /** The canonical admitted parent, projected once by the target invocation owner. */
    reviewedParent?: import('@happier-dev/protocol/actions/actionExecutor').HostReviewedParentV1;
    reviewedParentByPress?: PluginInvocationServicesSeed['reviewedParentByPress'];
    actionInput?: PluginInvocationServicesSeed['actionInput'];
    currentIntentParent?: PluginInvocationServicesSeed['currentIntentParent'];
    artifactId?: PluginInvocationServicesSeed['artifactId'];
    scopedArtifactId?: PluginInvocationServicesSeed['scopedArtifactId'];
    approvedBy?: PluginInvocationServicesSeed['approvedBy'];
    presentUserIntent?: PluginInvocationServicesSeed['presentUserIntent'];
    finiteOperation?: PluginInvocationServicesSeed['finiteOperation'];
    /** Host-only finite invocation cause; never a fallback for an active-turn reader. */
    actionRequestAttributionV1?: ActionExecutorContext['actionRequestAttributionV1'];
    /** Host-private lookup of this invocation's current plugin materialization. */
    resolveCurrentPluginMaterializationRef?(): import('@happier-dev/protocol').PluginMachineMaterializationRefV1 | null;
    resolveCurrentPluginExecutionOrigin?(signal?: AbortSignal): Promise<PluginMachineExecutionOriginV1 | null>;
    /** Untrusted, transient settlement forwarded from one mounted UI caller. */
    selectedActionInputCarrier?: PluginUiSelectedActionInputCarrierV1;
    /** Re-read the originating mounted UI caller immediately before provider effect. */
    isMountedCallerCurrent?: () => boolean | Promise<boolean>;
    /** Host-only current declaration reader for an opaque targeted operation. */
    readCurrentTargetedDeclarations?(signal?: AbortSignal): Promise<import('@happier-dev/cli-common/plugins/registration').TargetedContributionManifestSnapshot>;
    session?: Readonly<{ id: string }>;
    /** Host-private active-turn authority for Agent-placed Action execution. */
    readActiveTurnAdmissionWitness?(): import('./types').AgentInvocationTurnAdmissionWitness | null;
    signal: AbortSignal;
    /** Host-only authority withdrawal of the enclosing observed read. */
    retireReadObservation?(): void;
    isOccurrenceCurrent(): boolean;
    readCurrentOccurrenceId?: PluginInvocationServicesSeed['readCurrentOccurrenceId'];
    /** Host-private recursion fence; only hook invocation owners may set this. */
    bypassActionInterception?: true;
}>;

export type PluginActionsHostExecutor = Readonly<{
    readLocalObservationAccount?: ReadLocalPluginObservationAccount;
    execute(
        actionId: ActionId,
        input: unknown,
        context?: RpcActionExecutorContext & Readonly<{
            actionCaller: ActionPluginCaller;
            signal: AbortSignal;
        }>,
    ): Promise<ActionExecuteResult>;
    readApprovalScope?: ReturnType<typeof createActionExecutor>['readApprovalScope'];
    bindInvocation?(signal: AbortSignal, approvalLifetime?: ActionExecutorDeps['hostActionApprovalLifetime']): PluginActionsHostExecutor;
}>;

export type ContributedActionInvocationResult = Readonly<
    | {
        status: 'executed';
        value: JsonValue | null;
        /** Present only for the host-private execution-origin request. */
        executionOrigin?: PluginMachineExecutionOriginV1;
        executionMaterialization?: PluginMachineMaterializationRefV1;
    }
    | {
        status: 'unavailable' | 'invalid' | 'failed';
        code: string;
        message: string;
        /** Present only for a proven canonical PluginError from the target. */
        retryable?: boolean;
        /** The target's own published PluginError contract payload. */
        data?: JsonValue;
        /** Present only when the generic Action executor proves no handler began. */
        actionHandlerInvocation?: PluginActionHandlerInvocation;
    }
>;

/** Decode the public PluginError envelope at the generic Action/SDK boundary. */
export function projectContributedActionExecuteResult(result: ActionExecuteResult): ContributedActionInvocationResult {
    if (result.ok) return { status: 'executed', value: StrictJsonValueSchema.parse(result.result) };
    const projected = StrictJsonValueSchema.safeParse(result.details);
    const data = projected.success ? projected.data : null;
    const record = isJsonObject(data) ? data : null;
    const pluginFailure = record?.name === 'PluginError' && record.code === result.errorCode
        && (record.message ?? record.code) === result.error ? record : null;
    return { status: 'failed', code: result.errorCode, message: result.error,
        ...(!pluginFailure && result.errorCode === 'credential_scope_denied'
            ? { data: executorFailure('action.invoke', result).data } : {}),
        ...(pluginFailure ? { data: pluginFailure,
            ...(typeof pluginFailure.retryable === 'boolean' ? { retryable: pluginFailure.retryable } : {}),
            ...(readPluginActionFailureHandlerInvocation({ code: result.errorCode, message: result.error, data: pluginFailure })
                ? { actionHandlerInvocation: 'notStarted' as const } : {}),
        } : {}) };
}

export type InvokeContributedAction = (params: Readonly<{
    requestId?: string;
    expectedContributorOccurrenceId?: string;
    action: PluginContributionRef;
    /** `action.invoke` accepts omitted input; target validation retains that distinction. */
    input: JsonValue | undefined;
    /** Host-only constrained nested source read; not a public service option. */
    requiredDangerLevel?: 'safe';
    requiredReadOnly?: true;
    resourceSessionId?: string;
    readObservation?: Readonly<{ invalidate(): void; retire?(): void; accept(subscription: import('@happier-dev/plugin-sdk').Disposable): void }>;
    /** A plugin-to-plugin invocation is always authorized on the target plugin surface. */
    surface: 'plugin';
    /** Diagnostic origin, deliberately separate from the target authorization surface. */
    originSurface?: PluginInvocationOriginSurface;
    /** Present person's admission, captured before nesting narrows the caller authority. */
    presentUserIntent?: 'confirmed';
    /** Host-stamped immediate caller; plugin input never supplies this value. */
    caller: Extract<PluginInvocationCaller, Readonly<{ kind: 'plugin' }>>;
    initiatingActionCaller?: ActionCaller;
    /** Host-private original source context; never authored by the nested plugin. */
    approvalContext?: RpcActionExecutorContext;
    resolveAccountSourceMachine?: PluginInvocationServicesSeed['resolveAccountSourceMachine'];
    /** Account custody retained from the admitted containing Session. */
    requesterAccount?: PluginInvocationServicesSeed['requesterAccount'];
    /** Host-private request from ActionsService.executeWithExecutionOrigin only. */
    captureExecutionOrigin?: true;
    /** Equality-only precondition from ActionsService.executeWithExecutionOrigin only. */
    expectedExecutionOrigin?: PluginMachineExecutionOriginV1;
    expectedExecutionRouting?: PluginMachineExecutionRoutingV1;
    /** Opaque target-operation evidence from one original admitted-operation handle. */
    admittedTargetedOperation?: AdmittedTargetedOperationExecutionRequest;
    /** Host-private original-handle fence, run by the final handler owner. */
    beforeHandlerInvocation?(): Promise<void>;
    sessionId?: string;
    signal: AbortSignal;
}>) => Promise<ContributedActionInvocationResult>;

export { createAdmittedTargetedOperationExecutionHandle } from '@happier-dev/cli-common/plugins/registration';
import { requireAdmittedTargetedOperationExecutionBinding, resolveAdmittedTargetedOperationInput, type AdmittedTargetedOperationExecutionBinding } from '@happier-dev/cli-common/plugins/registration';

function composeActionSignal(retirementSignal: AbortSignal, ...callerSignals: readonly (AbortSignal | undefined)[]): AbortSignal {
    const signals = [retirementSignal];
    for (const signal of callerSignals) {
        if (signal && !signals.includes(signal)) signals.push(signal);
    }
    return signals.length === 1 ? retirementSignal : AbortSignal.any(signals);
}

type ContributedActionMachineOptions = Pick<ActionExecutionOptions, 'machineId' | 'machineAvailability'>;

function readContributedActionMachinePlacement(
    options: ContributedActionMachineOptions | undefined,
    isContributedAction: boolean,
): Pick<ActionExecutorContext, 'contributedActionMachineTarget'> | undefined {
    if (options?.machineId === undefined) return undefined;
    const machineId = typeof options.machineId === 'string' ? options.machineId.trim() : undefined;
    if (!isContributedAction || !machineId) {
        throw createPluginActionHandlerNotStartedError({ code: 'plugin_action_execution_placement_unavailable' });
    }
    return { contributedActionMachineTarget: { machineId, availability: options.machineAvailability } };
}

function readExpectedExecutionRouting(value: unknown): PluginMachineExecutionRoutingV1 | undefined {
    if (value === undefined) return undefined;
    const parsed = PluginMachineExecutionRoutingV1Schema.safeParse(value);
    if (!parsed.success) {
        throw createPluginActionHandlerNotStartedError({
            code: 'plugin_action_execution_origin_invalid',
            message: 'Expected target execution routing is invalid',
        });
    }
    return Object.freeze(parsed.data);
}

function readExpectedExecutionOrigin(expectedExecutionOrigin: unknown): PluginMachineExecutionOriginV1 | undefined {
    if (expectedExecutionOrigin === undefined) return undefined;
    const parsed = PluginMachineExecutionOriginV1Schema.safeParse(expectedExecutionOrigin);
    if (!parsed.success) {
        throw createPluginActionHandlerNotStartedError({
            code: 'plugin_action_execution_origin_invalid',
            message: 'Expected target execution origin is invalid',
        });
    }
    return Object.freeze({
        serverIdentityId: parsed.data.serverIdentityId,
        ...('materializationRef' in parsed.data
            ? { materializationRef: Object.freeze({ ...parsed.data.materializationRef }) }
            : { sourceRef: Object.freeze({ ...parsed.data.sourceRef, sourceCustody: Object.freeze({ ...parsed.data.sourceRef.sourceCustody }) }) }),
    });
}

function throwIfInactive(
    seed: PluginActionsServiceSeed,
    signal: AbortSignal,
    details?: JsonValue,
    beforeActionHandler = false,
): void {
    const occurrenceCurrent = seed.isOccurrenceCurrent();
    if (!occurrenceCurrent || seed.signal.aborted) {
        const error = {
            code: 'plugin_action_generation_retired',
            message: 'Plugin occurrenceId retired before the action result could be admitted',
            ...(details === undefined ? {} : { details }),
        };
        logger.warnLocalFile('Plugin Action caller occurrence refused', {
            code: error.code,
            pluginId: seed.plugin.id,
            localId: seed.contribution?.id,
            requestId: seed.requestId ?? seed.approvalContext?.actionRequestId ?? seed.correlationId,
            rootRequestId: seed.approvalContext?.externalActionExecutionAuthorization?.binding.requestId,
            field: occurrenceCurrent ? 'invocationSignal' : 'occurrenceId',
            expectedOccurrenceId: seed.occurrenceId,
            currentOccurrenceId: seed.readCurrentOccurrenceId?.(),
            invocationSignalAborted: seed.signal.aborted,
        });
        throw beforeActionHandler ? createPluginActionHandlerNotStartedError(error) : new PluginError(error);
    }
    if (signal.aborted) {
        const error = {
            code: 'plugin_action_aborted',
            message: 'Plugin action invocation was aborted',
            ...(details === undefined ? {} : { details }),
        };
        throw beforeActionHandler ? createPluginActionHandlerNotStartedError(error) : new PluginError(error);
    }
}

function hasCurrentContributedActionCaller(
    seed: PluginActionsServiceSeed,
    caller: ActionPluginCaller,
): boolean {
    const currentCaller = resolvePluginActionCaller(seed);
    const currentMaterialization = currentCaller?.materialization;
    const callerMaterialization = caller.materialization;
    return currentCaller !== null
        && currentCaller.occurrenceId === caller.occurrenceId
        && (currentMaterialization === undefined
            ? callerMaterialization === undefined
            : callerMaterialization !== undefined
                && arePluginMachineMaterializationRefsEqual(currentMaterialization, callerMaterialization));
}

function throwIfContributedActionCallerInactive(
    seed: PluginActionsServiceSeed,
    signal: AbortSignal,
    caller: ActionPluginCaller,
): void {
    throwIfInactive(seed, signal);
    if (!hasCurrentContributedActionCaller(seed, caller)) {
        throw new PluginError({
            code: 'plugin_action_caller_unavailable',
            message: 'Plugin contributed action caller materialization is no longer current',
        });
    }
}

function bindingContext(
    seed: PluginActionsServiceSeed,
    actionId: ActionId,
    signal: AbortSignal,
    caller: ActionPluginCaller,
    input?: unknown,
): ActionSurfaceBindingContext {
    return {
        actionId,
        surface: 'plugin',
        caller,
        ...(seed.session ? { defaultSessionId: seed.session.id } : {}),
        signal,
        ...(input === undefined ? {} : { input }),
    };
}

async function resolveContributedActionCaller(
    seed: PluginActionsServiceSeed,
    caller: ActionPluginCaller,
): Promise<Extract<PluginInvocationCaller, Readonly<{ kind: 'plugin' }>> | null> {
    if (
        !seed.contribution
        || !caller.occurrenceId
        || !caller.sourceCustody
    ) return null;
    const executionOrigin = await resolvePluginInvocationCallerExecutionOrigin(caller, seed.resolveCurrentPluginExecutionOrigin, seed.signal);
    if (executionOrigin === null) return null;
    const originSurface = caller.originSurface;
    return Object.freeze({
        kind: 'plugin' as const,
        pluginId: seed.plugin.id,
        contribution: seed.contribution,
        occurrenceId: caller.occurrenceId,
        sourceCustody: caller.sourceCustody,
        ...(executionOrigin === undefined ? {} : { executionOrigin }),
        ...(caller.materialization === undefined
            ? {}
            : { materialization: caller.materialization }),
        ...(originSurface ? { originSurface } : {}),
    });
}

function resolveInvocationActionCaller(
    seed: PluginActionsServiceSeed,
    agentWitness: AgentInvocationTurnAdmissionWitness | null,
) {
    return resolvePluginActionCaller({ ...seed,
        ...(seed.initiatingActionCaller === undefined && agentWitness?.agentStartCaller
            ? { initiatingActionCaller: agentWitness.agentStartCaller }
            : {}),
    });
}

/** "Ask first" saved for this host step, for the surface the person used or for plugin callers. */
async function hasSavedAsk(actionId: ActionId, input: unknown, source: ActionExecutorContext | undefined,
    context: ActionExecutorContext, readApprovalScope: PluginActionsHostExecutor['readApprovalScope']): Promise<boolean> {
    if (!source || (!source.actionsSettings && !source.approvalProfile)) return false;
    const credentialSurface = readWorkflowTokenApprovalSurface(source, 'saved_approval');
    const pluginContext = { ...source, surface: 'plugin' as const };
    const personsYes = credentialSurface ? readPersonsYesV1(pluginContext, actionId, input, undefined, 'saved_approval') : undefined;
    const { settings } = resolveProfiledActionsSettingsV1(source.actionsSettings ?? DEFAULT_ACTIONS_SETTINGS_V1, source.approvalProfileId, { actionId,
        boundProfile: source.approvalProfile ?? null, context: source, credentialSurface,
        ...(credentialSurface ? { credentialActionPolicy: source.externalActionCredential?.grant.actionPolicy } : {}),
        approvalProfileTeamOrGroupDerived: source.approvalProfileTeamOrGroupDerived });
    // Only a choice saved for one computer or Environment needs to know where this step runs.
    const scope = settings.scopedApprovalPreferences?.some(row => row.actionId === actionId)
        ? await readApprovalScope?.(actionId, input, context) : undefined;
    // The step's own call then gives that refusal, before anything ran.
    if (scope && 'ok' in scope) return true;
    return readExplicitActionApprovalPreferenceV1(actionId, settings, pluginContext, scope?.approvalScope, personsYes) === true
        || (!credentialSurface && readExplicitActionApprovalPreferenceV1(actionId, settings, source, scope?.approvalScope) === true);
}

function matchesReviewedDesignSave(reviewedInput: JsonValue | undefined, input: unknown, designUpload: boolean): boolean {
    if (!isJsonObject(reviewedInput)) return false;
    // The host has already parsed the Artifact input against its strict schema.
    const save = readRecord(input);
    const filing = reviewedInput.projectKey === undefined && reviewedInput.projectSourceId === undefined ? undefined
        : { projectKey: reviewedInput.projectKey, projectSourceId: reviewedInput.projectSourceId };
    return save.checks === undefined && save.visualSnapshot === undefined
        && sameStrictJsonValue(save.header, { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: reviewedInput.title })
        && sameStrictJsonValue(save.owner, reviewedInput.owner)
        && sameStrictJsonValue(save.filing, filing, { omitUndefinedObjectMembers: true })
        && (Array.isArray(reviewedInput.images) ? designUpload
            : typeof save.body === 'string' && save.artifactId === undefined);
}

function executorFailure(
    actionId: ActionId,
    result: Extract<ActionExecuteResult, { ok: false }>,
): PluginError {
    const normalizedDetails = actionId === 'execution.run.start'
        ? withExecutionRunStartFailureDetails(
            result.details,
            readExecutionRunStartRunCreation(result.details),
        )
        : result.details;
    // The admitted request id is the caller's correlation for this failure.
    const correlatedDetails = result.requestId === undefined ? normalizedDetails
        : normalizedDetails === undefined ? { requestId: result.requestId }
        : typeof normalizedDetails === 'object' && normalizedDetails !== null && !Array.isArray(normalizedDetails)
            && !('requestId' in normalizedDetails)
            ? { ...normalizedDetails, requestId: result.requestId } : normalizedDetails;
    const details = correlatedDetails === undefined
        ? undefined
        : StrictJsonValueSchema.safeParse(correlatedDetails);
    const retryable = details?.success && isJsonObject(details.data) && typeof details.data.retryable === 'boolean'
        ? details.data.retryable
        : undefined;
    // The plugin caller receives the same public failure as any other Action caller.
    return new PluginError({
        code: result.errorCode,
        message: result.error,
        ...(retryable === undefined ? {} : { retryable }),
        ...readPluginActionFailureAuthorPayload({
            ...(details?.success ? { details: details.data } : {}),
            ...(result.failureCause ? { failureCause: result.failureCause } : {}),
            ...(result.effectAttempted === undefined ? {} : { effectAttempted: result.effectAttempted }),
        }),
    });
}

/**
 * Rebuilds the target's canonical PluginError for its plugin caller. Plugins
 * are trusted code, so the author's `retryable` signal and published contract
 * payload cross the call instead of collapsing into a bare code. The
 * transported value is data: no class identity, prototype, or `cause` chain is
 * reconstructed, and the canonical Protocol reader owns the author vocabulary
 * so the daemon host and the SDK test host cannot disagree about it.
 */
function contributedActionFailureError(
    result: Extract<ContributedActionInvocationResult, { status: 'failed' | 'unavailable' | 'invalid' }>,
): PluginError {
    const payload = readPluginActionFailureAuthorPayload(result.data);
    const error = {
        code: result.code,
        message: result.message,
        ...(result.retryable === undefined ? {} : { retryable: result.retryable }),
        ...payload,
    };
    return result.actionHandlerInvocation === 'notStarted'
            ? createPluginActionHandlerNotStartedError(error)
        : new PluginError(error);
}

export function createPluginInvocationActionsService(params: Readonly<{
    seed: PluginActionsServiceSeed;
    actionExecutor: PluginActionsHostExecutor;
    invokeContributedAction: InvokeContributedAction;
    admittedSavedHealthCheck?: ActionExecutorContext['admittedSavedHealthCheck'];
}>): ActionsService {
    const requestId = params.seed.requestId ?? params.seed.correlationId;
    const withRequestId = <TArgs extends readonly unknown[], TResult>(invoke: (...args: TArgs) => Promise<TResult>) =>
        async (...args: TArgs): Promise<TResult> => {
            try {
                return await invoke(...args);
            } catch (error) {
                if (!requestId || !isPluginError(error) || readPluginErrorRequestIdV1(error) !== undefined) throw error;
                // Exec owns its distinct pre-launch advisory and error projection.
                if (error.execLaunch === 'notStarted' || error.data.execLaunch === 'notStarted') throw error;
                // Published author details are opaque, including closed object schemas.
                if (error.details !== undefined) throw error;
                const data = { ...error.data, details: { requestId } };
                throw isPluginActionHandlerInvocationNotStartedAdvisory(error)
                    ? createPluginActionHandlerNotStartedError(data)
                    : new PluginError(data);
            }
        };
    // A contributed Action keeps its initiating surface as provenance; it is
    // plugin code, not an Agent runtime bound to that surface's current Session.
    // Use only the host-stamped canonical identity, never absence of a turn reader:
    // finite and retired Agents must retain their Agent authority restrictions.
    const contribution = parseQualifiedPluginActionId(params.seed.contribution?.qualifiedId);
    const isActionContribution = contribution !== null
        && contribution.pluginId === params.seed.plugin.id
        && contribution.localId === params.seed.contribution?.id;
    const executionSurface = params.seed.surface === 'agent' && !isActionContribution ? 'agent' : 'plugin';
    const readAgentWitness = () => executionSurface === 'agent'
        ? params.seed.readActiveTurnAdmissionWitness?.() ?? null
        : null;
    const readAgentInputSource = (witness: ReturnType<typeof readAgentWitness>) => witness && params.seed.session
        ? { sourceSessionId: params.seed.session.id, sourceTurnId: witness.turnId, ...readTurnSourceInput(witness),
            ...(witness.discussionAddressing ? { discussionAddressing: witness.discussionAddressing } : {}),
            via: 'action' as const }
        : undefined;
    /** Names the Ask in which a person confirmed this Action on its signed steps. Only the receiving daemon judges that Ask. */
    const nameAnsweredAsk = (sendStep: NonNullable<ActionExecutorContext['executeOrdinaryChildAction']>): typeof sendStep => {
        const answeredAskId = params.seed.currentIntentParent ? params.seed.artifactId : undefined;
        if (answeredAskId === undefined) return sendStep;
        return (actionId, input, options) => sendStep(actionId, input, options?.pluginInvocation ? { ...options,
            pluginInvocation: { ...options.pluginInvocation,
                clientActionBinding: { answeredAskId, ...options.pluginInvocation.clientActionBinding } } } : options);
    };
    let actionInvocationSequence = 0;
    // This is invocation-local transit state, not a registry or durable
    // receipt. A fresh outer Action invocation receives a fresh service seed.
    const selectedActionInputClaimed = { current: false };
    let reviewedDesignSaveClaimed = false;
    const isDesignCreation = isActionContribution && contribution.pluginId === DESIGN_PLUGIN_ID
        && contribution.localId === DESIGN_ACTION_IDS.create;
    const confirmedSource = params.seed.approvalContext;
    const confirmedTargets = confirmedSource?.sessionTargetsV1?.targets;
    // A contributed child can inherit the UI origin for its own approval
    // policy. Only the pressed Action owns the confirmed Send grant.
    const claimSend = params.seed.surface === 'ui'
        && (params.seed.presentUserIntent === 'confirmed' || confirmedSource?.mountedHostedUiEffect)
        && confirmedTargets?.length === 1
        ? createConfirmedSessionSendClaimV1(confirmedTargets[0], (admitted, destination) =>
            areServerProfileIdentifiersEquivalent(admitted, destination, identifier =>
                identifier === confirmedSource?.serverId || identifier === confirmedSource?.serverIdentityId
                    ? confirmedSource?.serverIdentityId : undefined))
        : undefined;
    const actionExecutor = params.actionExecutor.bindInvocation?.(params.seed.signal)
        ?? params.actionExecutor;
    const workflowActionContext = params.seed.workflowActionContext;
    const readWorkflowRunId = () => workflowActionContext?.readRunId()
        ?? params.seed.approvalContext?.executionRunWorkflowRunId;
    const readApprovalContext = (): ActionExecutorContext | undefined => {
        const executionRunWorkflowRunId = readWorkflowRunId();
        const profileSelection = params.seed.readApprovalProfileSelection?.();
        const approvalProfileId = profileSelection ? profileSelection.approvalProfileId : params.seed.approvalContext?.approvalProfileId;
        const context = executionRunWorkflowRunId || approvalProfileId !== undefined || params.seed.finiteOperation
            ? { ...params.seed.approvalContext,
                ...params.seed.finiteOperation,
                ...(executionRunWorkflowRunId ? { executionRunWorkflowRunId } : {}),
                ...(approvalProfileId !== undefined ? { approvalProfileId } : {}),
                ...(profileSelection ? { approvalProfileTeamOrGroupDerived: profileSelection.approvalProfileTeamOrGroupDerived } : {}) }
            : params.seed.approvalContext;
        if (!context) return undefined;
        // A child Action selects its own hooks; only retained approval replay
        // carries the admitted invocation token. The host port remains inherited.
        const { actionAutomationAdmission: _parentAdmission,
            prepareAdmittedExecutionOrigin: _parentExecutionOrigin, ...childContext } = context;
        return childContext;
    };
    const failWorkflowApproval = (error: PluginError): PluginError => {
        if (error.code === 'approval_requester_unavailable' && !params.seed.session && readWorkflowRunId()) {
            workflowActionContext?.fail(error);
        }
        return error;
    };
    const invokeContributedActionWithCaller = async (
        target: AdmittedTargetedOperationExecutionBinding | PluginContributionRef,
        input: JsonValue,
        options: (PluginCancellationOptions & ContributedActionMachineOptions) | undefined,
        originalOperation: unknown,
        captureExecutionOrigin: boolean,
        expectedExecutionOrigin?: unknown,
        expectedExecutionRouting?: unknown,
        readObservation?: Parameters<InvokeContributedAction>[0]['readObservation'],
    ): Promise<Extract<ContributedActionInvocationResult, { status: 'executed' }>> => {
        const admittedTargetedOperation = 'action' in target ? target : undefined;
        const action = 'action' in target ? target.action : target;
        const agentWitness = readAgentWitness();
        const signal = composeActionSignal(params.seed.signal, options?.signal, agentWitness?.signal,
            params.seed.approvalContext?.nativeRealtimeInput ? params.seed.approvalContext.signal : undefined);
        throwIfInactive(params.seed, signal, undefined, true);
        const machinePlacement = admittedTargetedOperation ? undefined : readContributedActionMachinePlacement(options, true);
        const parsedExpectedExecutionOrigin = readExpectedExecutionOrigin(expectedExecutionOrigin);
        const parsedExpectedExecutionRouting = readExpectedExecutionRouting(expectedExecutionRouting);
        const actionCaller = resolveInvocationActionCaller(params.seed, agentWitness);
        if (!actionCaller) {
            throw createPluginActionHandlerNotStartedError({
                code: 'plugin_action_caller_unavailable',
                message: 'Plugin Action calls require current host-stamped caller provenance',
            });
        }
        const caller = await resolveContributedActionCaller(params.seed, actionCaller);
        if (!caller) {
            throw createPluginActionHandlerNotStartedError({
                code: 'plugin_action_caller_unavailable',
                message: 'Plugin contributed action calls require host-stamped caller provenance',
            });
        }
        throwIfContributedActionCallerInactive(params.seed, signal, actionCaller);
        // The reviewedParent issuer below supplies any exact reviewed-child authority.
        const inherited = readApprovalContext();
        const originalApprovalContext = inherited ? projectContributedChildContext(inherited) : undefined;
        const sessionInputSource = readAgentInputSource(agentWitness);
        const approvalContext = machinePlacement || sessionInputSource || agentWitness?.nativeRealtimeAdmission
            ? { ...originalApprovalContext, ...machinePlacement, ...(sessionInputSource ? { sessionInputSource } : {}),
                ...(agentWitness?.nativeRealtimeAdmission ? { nativeRealtimeInput: true as const, signal } : {}) }
            : originalApprovalContext;
        const invoke = (invocationInput: JsonValue | undefined,
            invocationContext: ActionExecutorContext | undefined, invokedAction: PluginContributionRef) => params.invokeContributedAction({
            action: invokedAction,
            input: invocationInput,
            surface: 'plugin',
            ...(readObservation ? { requiredReadOnly: true as const, readObservation } : {}),
            ...(caller.originSurface ? { originSurface: caller.originSurface } : {}),
            ...(params.seed.presentUserIntent ? { presentUserIntent: params.seed.presentUserIntent } : {}),
            caller,
            initiatingActionCaller: actionCaller,
            ...(requestId === undefined ? {} : { requestId }),
            ...(invocationContext ? { approvalContext: invocationContext } : {}),
            ...(params.seed.resolveAccountSourceMachine ? { resolveAccountSourceMachine: params.seed.resolveAccountSourceMachine } : {}),
            ...(captureExecutionOrigin ? { captureExecutionOrigin: true as const } : {}),
            ...(parsedExpectedExecutionOrigin === undefined
                ? {}
                : { expectedExecutionOrigin: parsedExpectedExecutionOrigin }),
            ...(parsedExpectedExecutionRouting === undefined
                ? {}
                : { expectedExecutionRouting: parsedExpectedExecutionRouting }),
            ...(admittedTargetedOperation ? { admittedTargetedOperation: Object.freeze({
                action: Object.freeze({ ...admittedTargetedOperation.action }),
                target: Object.freeze({
                    pluginId: admittedTargetedOperation.targetPluginId,
                    occurrenceId: admittedTargetedOperation.targetOccurrenceId,
                }),
                contributorOccurrenceId: admittedTargetedOperation.contributorOccurrenceId,
                targetProtocol: admittedTargetedOperation.targetProtocol,
            }), beforeHandlerInvocation: async () => {
                throwIfInactive(params.seed, signal, undefined, true);
                requireAdmittedTargetedOperationExecutionBinding(originalOperation, params.seed,
                    (await params.seed.readCurrentTargetedDeclarations?.(signal))?.declarations);
                throwIfInactive(params.seed, signal, undefined, true);
            } } : {}),
            ...(params.seed.requesterAccount ? { requesterAccount: params.seed.requesterAccount } : {}),
            ...(params.seed.session ? { sessionId: params.seed.session.id } : {}),
            signal,
        });
        const dispatch = async (): Promise<ContributedActionInvocationResult> => {
            // A bare own-UI press admits only the pressed Action. Another contributed
            // Action keeps its own policy for that present person (owner 2026-11-15, option A).
            if (!params.seed.reviewedParent || params.seed.reviewedParentByPress || readObservation) {
                return invoke(input, approvalContext, action);
            }
            const role = admittedTargetedOperation?.operation.role ?? 'actions.execute';
            const issued = await invokeHostReviewedChildV1({
                parent: params.seed.reviewedParent,
                context: { ...approvalContext, surface: 'plugin', authority: 'account_automation', actionCaller, signal },
                child: { action, role, input },
                admittedReview: { action, role, surface: 'plugin' },
                execute: (operand, childContext) => {
                    // The issuer supplies the ordinary single envelope for a
                    // contribution ref. This already-bound adapter consumes it
                    // without reparsing or replacing its prepared operand.
                    const envelope = operand as Readonly<{ action: PluginContributionRef; input?: JsonValue }>;
                    return invoke(envelope.input, childContext, envelope.action);
                },
            });
            if ('status' in issued) return issued;
            throw createPluginActionHandlerNotStartedError({ code: issued.errorCode, message: issued.error });
        };
        const result = await runTracedExternalActionInnerStage(
            'contributed.targeted_operation',
            dispatch, params.seed.correlationId ? { invocationId: params.seed.correlationId } : {});
        // The caller was admitted before dispatch; a settled effect is reported
        // as it happened and the caller's retirement applies at its next call.
        if (result.status !== 'executed') {
            throw contributedActionFailureError(result);
        }
        return result;
    };

    const executeAdmittedTargetedOperation = async <
        TInput extends JsonValue,
        TResult extends JsonValue | void,
    >(
        operation: AdmittedTargetedOperationExecutionHandle<TInput, TResult>,
        input: NoInfer<TInput>,
        options?: AdmittedTargetedOperationExecutionOptions,
    ): Promise<TResult> => {
        const signal = composeActionSignal(params.seed.signal, options?.signal);
        const binding = requireAdmittedTargetedOperationExecutionBinding(operation, params.seed,
            (await params.seed.readCurrentTargetedDeclarations?.(signal))?.declarations);
        const admittedInput = await resolveAdmittedTargetedOperationInput({
            seed: params.seed,
            assertCurrent: () => throwIfInactive(params.seed, signal, undefined, true),
            binding,
            input,
            expectedSelectedConnectedAccountRef: options?.expectedSelectedConnectedAccountRef,
            selectedActionInputClaimed,
            onSelectedInputClaimed: params.seed.externalActionContext?.prepareSelectedResourceWatch,
            signal,
        });
        const result = await invokeContributedActionWithCaller(
            binding,
            admittedInput,
            options,
            operation,
            false,
        );
        return result.value as TResult;
    };
    const observeAdmittedTargetedOperation: ActionsService['observeAdmittedTargetedOperation'] = async (operation, input, invalidate, options) => {
        const sourceSignal = composeActionSignal(params.seed.signal, options?.signal);
        const binding = requireAdmittedTargetedOperationExecutionBinding(operation, params.seed,
            (await params.seed.readCurrentTargetedDeclarations?.(sourceSignal))?.declarations);
        const admittedInput = await resolveAdmittedTargetedOperationInput({
            seed: params.seed, assertCurrent: () => throwIfInactive(params.seed, sourceSignal, undefined, true),
            binding, input, expectedSelectedConnectedAccountRef: options?.expectedSelectedConnectedAccountRef,
            selectedActionInputClaimed, signal: sourceSignal,
        });
        return await observeContributedActionRead({
            signal: sourceSignal, invalidate, isCurrent: params.seed.isOccurrenceCurrent,
            retire: params.seed.retireReadObservation,
            invoke: (observation, signal) => invokeContributedActionWithCaller(
                binding, admittedInput, { ...options, signal }, operation, false, undefined, undefined, observation,
            ),
        });
    };
    const readObservationAccount = async () => {
        const account = await resolvePluginObservationAccount(
            params.seed, () => params.actionExecutor.readLocalObservationAccount?.() ?? Promise.resolve(null),
        );
        if (!account) throw createPluginActionHandlerNotStartedError({
            code: 'plugin_action_read_observation_unavailable', message: 'Read observation requires requester Account custody',
        });
        return { token: account.credentials.token, serverUrl: account.serverUrl };
    };
    const observe: ActionsService['observe'] = async (action, input, invalidate, options) => {
        const sourceSignal = composeActionSignal(params.seed.signal, options?.signal);
        throwIfInactive(params.seed, sourceSignal, undefined, true);
        if (action === DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1 || action === 'artifact.get') {
            readContributedActionMachinePlacement(options, false);
            if (options?.expectedExecutionOrigin || options?.expectedExecutionRouting) {
                throw createPluginActionHandlerNotStartedError({ code: 'plugin_action_execution_placement_unavailable' });
            }
            if (action === DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1) {
                const source = HostedAnalyticsSourceAddressV1Schema.parse(input);
                const account = await readObservationAccount();
                return await observeContributedActionRead({
                    signal: sourceSignal, invalidate, isCurrent: params.seed.isOccurrenceCurrent,
                    retire: params.seed.retireReadObservation,
                    async invoke(observation, signal) {
                        signal.throwIfAborted();
                        observation.accept(observeHostedAnalyticsChanges({
                            account, source, signal, invalidate: observation.invalidate,
                            retire: () => observation.retire?.(),
                        }));
                        return { status: 'executed', value: null };
                    },
                });
            }
            const { artifactId } = ArtifactActionInputSchemasV1['artifact.get'].parse(input);
            const account = await readObservationAccount();
            return await observeContributedActionRead({ signal: sourceSignal, invalidate,
                isCurrent: params.seed.isOccurrenceCurrent, retire: params.seed.retireReadObservation,
                async invoke(observation, signal) {
                    const result = await executeOnce(action, { artifactId }, { signal });
                    if (ActionApprovalRequestCreatedResultSchema.safeParse(result).success) {
                        return { status: 'executed', value: StrictJsonValueSchema.parse(result) };
                    }
                    if (!ArtifactGetOutputV1ProtocolSchema.parse(result).artifact) {
                        return { status: 'unavailable', code: 'not_found', message: 'Artifact is unavailable' };
                    }
                    signal.throwIfAborted();
                    observation.accept(observeAccountChangeRows({ ...account, kinds: ['artifact'] }, {
                        onRows(rows) {
                            if (rows.some(row => row.kind === 'artifact' && row.entityId === artifactId)) observation.invalidate();
                        },
                        onReconnected: () => observation.invalidate(),
                        onError: () => observation.retire?.(),
                    }));
                    return { status: 'executed', value: null };
                },
            });
        }
        const reference = PluginContributionIdentityV1Schema.safeParse(action);
        if (!reference.success) throw createPluginActionHandlerNotStartedError({
            code: 'plugin_action_reference_invalid', message: 'Read observation requires a contributed Action reference',
        });
        return await observeContributedActionRead({ signal: sourceSignal, invalidate,
            isCurrent: params.seed.isOccurrenceCurrent, retire: params.seed.retireReadObservation,
            invoke: (observation, signal) => invokeContributedActionWithCaller(reference.data, input,
                { ...options, signal }, undefined, false, options?.expectedExecutionOrigin,
                options?.expectedExecutionRouting, observation),
        });
    };
    const executeOnce = async (
        actionOrRef: PluginInvocableActionId | PluginContributionRef,
        input: unknown,
        options?: ActionExecutionOptions,
        executionOriginRequest?: ActionExecutorContext['contributedActionExecutionOrigin'],
    ): Promise<unknown> => {
        // Both ordinary SDK ref methods share canonical Action admission.
        // Only opaque host-admitted target-operation handles use the separate
        // exact-operation contract above, never an arbitrary contribution ref.
        const contributionRef = typeof actionOrRef === 'string' ? null : actionOrRef;
        const machinePlacement = readContributedActionMachinePlacement(options, contributionRef !== null);
        const canonicalActionId = contributionRef ? 'action.invoke' : actionOrRef;
        const canonicalInput = contributionRef
            ? { action: contributionRef, ...(input === undefined ? {} : { input }) }
            : input;
        const agentWitness = readAgentWitness();
        // A canceled Copy can settle a known outcome against its existing Task version.
        // All other Task edits and Actions keep the caller's cancellation signal.
        const taskCopyEdit = canonicalActionId === INTERNAL_TASK_EDIT_ACTION_ID_V1 && params.seed.signal.aborted
            ? readRecord(readRecord(input).trackerCopy).kind : undefined;
        const settlementSignal = options?.signal === undefined && (taskCopyEdit === 'refused' || taskCopyEdit === 'bind')
            ? params.seed.taskEditSettlementSignal : undefined;
        const activeSeed = settlementSignal ? { ...params.seed, signal: settlementSignal } : params.seed;
        const signal = composeActionSignal(activeSeed.signal, options?.signal, agentWitness?.signal,
            !settlementSignal && params.seed.approvalContext?.nativeRealtimeInput ? params.seed.approvalContext.signal : undefined);
        const isExecutionRunStart = actionOrRef === 'execution.run.start';
        const beforeStartDetails = isExecutionRunStart
            ? withExecutionRunStartFailureDetails(undefined, 'noRunCreated')
            : undefined;
        throwIfInactive(activeSeed, signal, beforeStartDetails);
        const attribution = params.seed.readActiveTurnAdmissionWitness
            ? agentWitness?.actionRequestAttributionV1
            : params.seed.actionRequestAttributionV1 ?? params.seed.approvalContext?.actionRequestAttributionV1;
        const actionCaller = resolveInvocationActionCaller(params.seed, agentWitness);
        if (!actionCaller) {
            throw new PluginError({
                code: 'plugin_action_caller_unavailable',
                message: 'Plugin Action calls require current host-stamped caller provenance',
                ...(beforeStartDetails ? { details: beforeStartDetails } : {}),
            });
        }

        const parsedActionId = ActionIdSchema.safeParse(canonicalActionId);
        if (!parsedActionId.success) {
            throw new PluginError({
                code: 'plugin_action_unknown',
                message: 'Plugin action id is not part of the canonical Action registry',
                ...(beforeStartDetails ? { details: beforeStartDetails } : {}),
            });
        }
        const actionId = parsedActionId.data;
        const spec = getActionSpec(actionId);
        let sessionAddress: import('@happier-dev/plugin-sdk/sessions').ActionSessionAddressV1 | undefined;
        let workflowOrigin: true | undefined;
        if (options?.sessionAddress !== undefined) {
            const scoped = contributionRef
                ? validateContributedActionSessionAddressV1({ sessionAddress: options.sessionAddress,
                    admittedSessionTargets: params.seed.approvalContext?.sessionTargetsV1 })
                : validateActionSessionAddressV1({ actionId, sessionTarget: spec.sessionTarget,
                    input: canonicalInput, sessionAddress: options.sessionAddress,
                    admittedParentSessionTargets: params.seed.approvalContext?.sessionTargetsV1 });
            if (!scoped.ok) throw createPluginActionHandlerNotStartedError({ code: scoped.errorCode, message: scoped.error });
            const source = params.seed.approvalContext;
            const home = source?.serverId?.trim();
            // This executor owns constructor-bound credentials and transport.
            // A context override cannot acquire another Home's authority.
            if (!home || !areServerProfileIdentifiersEquivalent(home, scoped.sessionAddress.serverId,
                identifier => identifier === home || identifier === source?.serverIdentityId ? source?.serverIdentityId : undefined)) {
                throw createPluginActionHandlerNotStartedError({ code: 'plugin_action_session_address_unavailable',
                    message: 'The exact Session address is outside this invocation\'s bound Home' });
            }
            sessionAddress = scoped.sessionAddress;
            workflowOrigin = 'workflowOrigin' in scoped && scoped.workflowOrigin === true ? true : undefined;
        }
        if (spec.surfaces.plugin !== true && !contributionRef) {
            throw new PluginError({
                ...(readPluginSurfaceRefusal(actionId) ?? {
                    code: 'plugin_action_not_available',
                    message: 'Action is not available to plugin callers',
                }),
                ...(beforeStartDetails ? { details: beforeStartDetails } : {}),
            });
        }
        const pluginInputSchema = spec.surfaceBindings?.plugin?.inputSchema ?? spec.inputSchema;
        const parsedPluginInput = pluginInputSchema.safeParse(canonicalInput);
        if (!parsedPluginInput.success) {
            throw new PluginError({
                code: 'plugin_action_input_schema_invalid',
                message: 'Plugin action input does not match its caller schema',
                ...(beforeStartDetails ? { details: beforeStartDetails } : {}),
            });
        }
        const surfaceContext = bindingContext(
            params.seed,
            actionId,
            signal,
            actionCaller,
            parsedPluginInput.data,
        );
        throwIfInactive(activeSeed, signal);
        actionInvocationSequence += 1;
        const actionRequestId = params.seed.externalActionContext?.actionRequestId
            ?? (params.seed.approvalContext?.externalActionExecutionAuthorization ? params.seed.approvalContext.actionRequestId : undefined)
            ?? (params.seed.correlationId
            ? `${params.seed.correlationId}:${actionId}:${actionInvocationSequence}`
            : undefined);
        const readSessionActionRpcOrigin = () => {
            if (signal.aborted || !params.seed.isOccurrenceCurrent()) return null;
            const witness = params.seed.readActiveTurnAdmissionWitness?.();
            const caller = witness?.agentStartCaller;
            if (!witness || !params.seed.session || caller?.sessionId !== params.seed.session.id) return null;
            try {
                return resolveSessionRoleRpcOrigin({
                    actionCaller: caller,
                    actionRequestId,
                    callerPermissionMode: witness.callerPermissionMode,
                    causalPermissionAuthority: witness.causalPermissionAuthority,
                    ...(witness.actionRequestAttributionV1
                        ? { actionRequestAttributionV1: materializeActionRequestAttributionV1(witness.actionRequestAttributionV1) } : {}),
                    sessionInputSource: {
                        sourceSessionId: params.seed.session.id,
                        sourceTurnId: witness.turnId,
                        ...readTurnSourceInput(witness),
                    },
                });
            } catch {
                return null;
            }
        };
        const source: (RpcActionExecutorContext & Pick<WorkflowActionApprovalContext, 'workflowActionMachineTransport'>) | undefined
            = readApprovalContext();
        const executionMachineId = source ? readActionAutomationExecutionMachineV1(source) : undefined;
        // A Discussion publication or an Event occurrence admission belongs to
        // this invocation through approval and native settlement, even without
        // local upload sources. Returning only an approval receipt makes a
        // retained ingress or checkpointed observer create another Ask on every
        // retry instead of waiting for that one consent and its result.
        const workspaceOperation = isScmReviewWorkspaceMaterializationActionIdV1(actionId)
            ? params.seed.finiteOperation : undefined;
        // Approval settlement belongs to the invocation even when its caller
        // does not observe operation progress.
        // An installed Design save keeps its one-use upload reader on this invocation until its Approval
        // settles, where the Approve can reach it: a signed invocation always runs in the daemon that
        // receives it, an Agent's unsigned one only when this process is that daemon. A Session that
        // runs plugins in its own process gets the immediate typed refusal instead of a wait nobody can end.
        const designUpload = Boolean(options?.artifactBinaryTransfer?.consume)
            && isDesignWorkArtifactUploadV1(actionId, parsedPluginInput.data);
        const signedDesignUpload = designUpload
            && Boolean(source?.externalActionExecutionAuthorization ?? params.seed.externalActionContext?.externalActionExecutionAuthorization);
        const retainsDesignUpload = signedDesignUpload || designUpload && configuration.isDaemonProcess;
        // A Session's own private capture keeps its opened view until the parent consumes it
        // or withdraws, so Approval resumes inside this invocation.
        const browserOpen = actionId === BROWSER_VIEW_OPEN_ACTION_ID_V1 && executionSurface === 'plugin'
            ? readRecord(parsedPluginInput.data) : null;
        const retainsCapture = browserOpen?.retireOnAbort === true
            && browserOpen.browserSessionId === params.seed.session?.id;
        const signedRetainedInput = signedDesignUpload || retainsCapture
            && Boolean(source?.externalActionExecutionAuthorization ?? params.seed.externalActionContext?.externalActionExecutionAuthorization);
        const retainsInput = isScmReviewWorkspaceMaterializationActionIdV1(actionId)
            || isPluginRetainedInputActionIdV1(actionId)
            || retainsDesignUpload || retainsCapture;
        const invocationRetirement = retainsInput && !retainsCapture ? new AbortController() : null;
        const executionSignal = invocationRetirement ? AbortSignal.any([signal, invocationRetirement.signal]) : signal;
        const bindRetainedInvocation = (signedInvocation: boolean) =>
            params.actionExecutor.bindInvocation?.(executionSignal, {
                actionId, signal: executionSignal, surface: 'plugin',
                isCurrent: () => !signal.aborted && params.seed.isOccurrenceCurrent()
                    && hasCurrentContributedActionCaller(params.seed, actionCaller),
                // The composed signal retains its first cause. A caller's own
                // abort therefore stays withdrawal even if retirement follows.
                isRetired: () => params.seed.signal.aborted && !params.seed.isOccurrenceCurrent()
                    && signal.reason === params.seed.signal.reason,
                ...(signedInvocation ? { signedInvocation: true as const } : {}),
            }) ?? actionExecutor;
        const invocationExecutor = settlementSignal
            ? params.actionExecutor.bindInvocation?.(settlementSignal) ?? params.actionExecutor
            : retainsInput ? bindRetainedInvocation(signedRetainedInput) : actionExecutor;
        const executionRunWorkflowRunId = readWorkflowRunId();
        const pressedSend = claimSend?.(actionId, parsedPluginInput.data,
            (sessionAddress?.serverId ?? source?.serverId) ?? undefined);
        const sessionInputSource = readAgentInputSource(agentWitness);
        const executionContext = {
            ...machinePlacement,
            ...(workspaceOperation ? { operationOwnerUpdate: { update: update => {
                workspaceOperation.operationOwnerUpdate.update(update);
                if (update.progress?.approval) workspaceOperation.operationAcceptance.accept(update.progress.approval);
            } } satisfies NonNullable<ActionExecutorContext['operationOwnerUpdate']> } : {}),
            ...(executionOriginRequest ? { contributedActionExecutionOrigin: executionOriginRequest } : {}),
            ...(params.admittedSavedHealthCheck ? { admittedSavedHealthCheck: params.admittedSavedHealthCheck } : {}),
            // Preserve original execution/signing custody without inheriting
            // present-person authority or a bypass from the initiating call.
            ...(source?.runtimeAccountId ? { runtimeAccountId: source.runtimeAccountId } : {}),
            ...(source?.actionAutomationPort ? { actionAutomationPort: source.actionAutomationPort } : {}),
            ...(executionMachineId ? { defaultSessionMachineId: executionMachineId } : {}),
            ...(source?.expectedAccountId ? { expectedAccountId: source.expectedAccountId } : {}),
            ...(source?.serverId ? { serverId: source.serverId } : {}),
            ...(source?.serverIdentityId ? { serverIdentityId: source.serverIdentityId } : {}),
            ...(source?.authenticatedLocalRootCustody ? { authenticatedLocalRootCustody: source.authenticatedLocalRootCustody } : {}),
            ...(source?.machineAdmission ? { machineAdmission: source.machineAdmission } : {}),
            ...(source?.admittedHostWorkflowRequester ? { admittedHostWorkflowRequester: source.admittedHostWorkflowRequester } : {}),
            ...(source?.requesterWorkAttributionV1 ? { requesterWorkAttributionV1: source.requesterWorkAttributionV1 } : {}),
            ...(source?.verifyMachineAdmissionCurrent ? { verifyMachineAdmissionCurrent: source.verifyMachineAdmissionCurrent } : {}),
            ...(source?.callerInputAuthorization ? { callerInputAuthorization: source.callerInputAuthorization } : {}),
            ...(source?.sessionActionOrigin ? { sessionActionOrigin: source.sessionActionOrigin } : {}),
            ...(source?.requesterSessionBootstrap ? { requesterSessionBootstrap: source.requesterSessionBootstrap } : {}),
            ...(source?.openRequesterSessionHere ? { openRequesterSessionHere: source.openRequesterSessionHere } : {}),
            ...(source?.externalActionExecutionAuthorization
                ? { externalActionExecutionAuthorization: source.externalActionExecutionAuthorization } : {}),
            ...(source?.externalActionCredential ? { externalActionCredential: source.externalActionCredential } : {}),
            ...(source?.admittedReadOnlyContributedAction ? { admittedReadOnlyContributedAction: true as const } : {}),
            ...(source?.rpcSessionAuthorization ? { rpcSessionAuthorization: source.rpcSessionAuthorization } : {}),
            ...(source?.externalActionTarget ? { externalActionTarget: source.externalActionTarget } : {}),
            ...(contributionRef && source?.workflowActionMachineTransport
                ? { workflowActionMachineTransport: source.workflowActionMachineTransport } : {}),
            ...(contributionRef && source?.retainBoardDigestSourceUsage
                ? { retainBoardDigestSourceUsage: source.retainBoardDigestSourceUsage } : {}),
            ...(source?.prepareNestedApprovalKeyEvidence
                ? { prepareNestedApprovalKeyEvidence: source.prepareNestedApprovalKeyEvidence } : {}),
            ...(source?.signExternalActionApprovalInput
                ? { signExternalActionApprovalInput: source.signExternalActionApprovalInput } : {}),
            ...(source?.callerPermissionMode !== undefined ? { callerPermissionMode: source.callerPermissionMode } : {}),
            ...(source?.approvalProfileId !== undefined ? { approvalProfileId: source.approvalProfileId } : {}),
            ...(source?.workflowTriggerAsk ? { workflowTriggerAsk: source.workflowTriggerAsk } : {}),
            ...(source?.approvalProfileTeamOrGroupDerived !== undefined
                ? { approvalProfileTeamOrGroupDerived: source.approvalProfileTeamOrGroupDerived } : {}),
            ...(source?.causalPermissionAuthority !== undefined ? { causalPermissionAuthority: source.causalPermissionAuthority } : {}),
            ...(source?.nativeRealtimeInput || agentWitness?.nativeRealtimeAdmission ? { nativeRealtimeInput: true } : {}),
            ...(source?.workspaceWrites !== undefined ? { workspaceWrites: source.workspaceWrites } : {}),
            ...(source?.sessionInputSource ? { sessionInputSource: source.sessionInputSource } : {}),
            ...(executionRunWorkflowRunId ? { executionRunWorkflowRunId } : {}),
            ...(executionRunWorkflowRunId
                && matchesAdmittedReviewVerificationSuggestion(source?.reviewVerification, actionId, parsedPluginInput.data)
                ? { reviewVerification: source?.reviewVerification } : {}),
            ...(source?.executionRunWorkflowScope ? { executionRunWorkflowScope: source.executionRunWorkflowScope } : {}),
            ...(params.seed.externalActionContext ?? {}),
            ...(params.seed.sessionListAccess ? { sessionListAccess: params.seed.sessionListAccess } : {}),
            ...(params.seed.session ? { defaultSessionId: params.seed.session.id } : {}),
            ...(params.seed.session && !params.seed.sessionListAccess
                ? { sessionListAccess: 'current_session' as const }
                : {}),
            ...(sessionAddress ? { serverId: sessionAddress.serverId,
                ...(workflowOrigin ? { defaultSessionId: sessionAddress.sessionId } : { expectedSessionAddress: sessionAddress }) } : {}),
            ...(params.seed.processOwner?.kind === 'run' ? { runtimeRunId: params.seed.processOwner.runId } : {}),
            surface: executionSurface,
            ...(canonicalActionId !== 'action.invoke' || requestId === undefined ? {} : { operationRequestId: requestId }),
            authority: 'account_automation',
            ...(pressedSend ? { presentUserSessionSend: pressedSend } : {}),
            ...(source?.mountedHostedUiEffect && actionId !== ACTION_INVOKE_ACTION_ID_V1
                ? { mountedHostedUiEffect: true as const } : {}),
            ...(source?.presentUserArtifactUpdate && actionId === ARTIFACT_UPDATE_ACTION_ID_V1
                ? { presentUserArtifactUpdate: true as const } : {}),
            actionCaller,
            ...(options?.refuseOnApprovalRequired === true ? { refuseOnApprovalRequired: true as const } : {}),
            ...(actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && options?.sessionStartBaseProvenance
                ? { sessionStartBaseProvenance: options.sessionStartBaseProvenance } : {}),
            ...(actionId === INTERNAL_TASK_TRANSITION_ACTION_ID_V1 && options?.admittedTaskStart
                ? { admittedTaskStart: options.admittedTaskStart } : {}),
            ...(options?.artifactBinaryTransfer && (isArtifactLocalBinaryTransferActionIdV1(actionId))
                ? { artifactBinaryTransfer: options.artifactBinaryTransfer } : {}),
            ...(actionId === 'session.status.get' && options?.captureSessionAutomaticFixRounds
                ? { captureSessionAutomaticFixRounds: options.captureSessionAutomaticFixRounds } : {}),
            ...(options?.cloudSocialPost && isSocialScheduledPostActionIdV1(actionId)
                ? { cloudSocialPost: options.cloudSocialPost } : {}),
            ...(executionSurface === 'agent'
                && (actionId === 'session.needs_you.raise' || actionId === 'session.user_action.answer')
                ? { readSessionActionRpcOrigin } : {}),
            signal: executionSignal,
            ...(attribution ? { actionRequestAttributionV1: materializeActionRequestAttributionV1(attribution) } : {}),
            ...(executionSurface === 'agent'
                ? {
                    callerPermissionMode: agentWitness?.callerPermissionMode ?? null,
                    causalPermissionAuthority:
                        agentWitness?.causalPermissionAuthority ?? null,
                }
                : {}),
            ...(sessionInputSource ? { sessionInputSource } : {}),
            ...(params.seed.externalActionContext
                ? { actionRequestId: params.seed.externalActionContext.actionRequestId }
                : actionRequestId ? { actionRequestId } : {}),
            ...(params.seed.bypassActionInterception === true
                ? { bypassActionInterception: true }
                : {}),
            // The requester's own Session executor admits a contributed child it
            // cannot run here (the executor selects it by custody).
            ...(actionId === ACTION_INVOKE_ACTION_ID_V1 && source?.executeOrdinaryChildAction
                ? { executeOrdinaryChildAction: nameAnsweredAsk(source.executeOrdinaryChildAction) } : {}),
        } satisfies RpcActionExecutorContext & Readonly<{ actionCaller: ActionPluginCaller; signal: AbortSignal }>;
        // A bare press admits the pressed Action's own host effects (owner-approved
        // Save-defaults precedent). Deployment setup owns one exact repository read.
        const parentInput = params.seed.reviewedParentByPress && params.seed.reviewedParent?.input;
        const parentOperands = isJsonObject(parentInput) ? parentInput.input : undefined;
        const selected = isJsonObject(parentOperands) && params.seed.contribution?.id === GITHUB_EVENT_SETUP_ACTIONS_V1.deploymentReview
            && params.seed.plugin.id === GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId
            ? ConnectedAccountActionFormTeamSelectionV1Schema.safeParse(parentOperands.credentialRef) : null;
        const isDeploymentRepositoryLookup = selected?.success && selected.data.selection.deliveryMode === 'brokered'
            && contributionRef?.pluginId === GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId
            && contributionRef.localId === GITHUB_EVENT_SETUP_ACTIONS_V1.repository
            && isJsonObject(parentOperands) && typeof parentOperands.repository === 'string'
            && sameStrictJsonValue(input, { repository: parentOperands.repository, credentialRef: selected.data });
        const confirmedParent = params.seed.currentIntentParent;
        const designParent = confirmedParent ?? (params.seed.reviewedParentByPress ? params.seed.reviewedParent : undefined);
        const designParentInput = designParent?.input;
        const confirmedInput = confirmedParent?.input;
        const confirmedOperands = isJsonObject(confirmedInput) ? confirmedInput.input : undefined;
        const confirmedTaskDelete = actionId === 'tasks.internal.delete'
            && params.seed.plugin.id === INTERNAL_TASK_SOURCE_V1.pluginId
            && params.seed.contribution?.id === 'tasks/delete-v1';
        // Bind the child to every reviewed operand, including the whole graph preview when supplied.
        const reviewedDelete = confirmedTaskDelete && isJsonObject(confirmedOperands) && confirmedOperands.v === 1
            ? InternalTaskDeleteInputSchema.safeParse(Object.fromEntries(
                Object.entries(confirmedOperands).filter(([key]) => key !== 'v'),
            )) : null;
        // A person's live approval admits the approved Action's own host effects; another
        // contributed Action keeps its own review.
        const scopedArtifactId = params.seed.scopedArtifactId;
        const scopedHostEffect = scopedArtifactId !== undefined && confirmedParent !== undefined
            && actionId === ARTIFACT_UPDATE_ACTION_ID_V1 && readRecord(parsedPluginInput.data).artifactId === scopedArtifactId;
        const confirmedHostEffect = isDesignCreation
            ? actionId === ARTIFACT_CREATE_ACTION_ID_V1 && isJsonObject(designParentInput)
                && matchesReviewedDesignSave(designParentInput.input, parsedPluginInput.data, designUpload)
            : scopedArtifactId !== undefined ? scopedHostEffect
            : confirmedTaskDelete ? reviewedDelete?.success === true && sameStrictJsonValue(parsedPluginInput.data, reviewedDelete.data)
            : confirmedParent !== undefined && actionId !== ACTION_INVOKE_ACTION_ID_V1;
        // The host stamps only its own signed, mounted Action after admitting the exact input.
        // For trigger enrollment that press also covers the future steps disclosed on the form.
        const requesterBinding = source?.externalActionExecutionAuthorization?.binding;
        const triggerInput = readRecord(parsedPluginInput.data);
        const mountedTriggerMutation = (actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID
            && triggerInput.actionApproval === 'automatic')
            || (actionId === WORKFLOW_TRIGGER_UPDATE_ACTION_ID
            && isMountedScheduleChange(triggerInput));
        const mountedTriggerAccountId = mountedTriggerMutation
            && source?.mountedHostedUiEffect && requesterBinding
            ? readAuthenticatedActionRequesterAccountIdV1(requesterBinding) : null;
        const mountedTriggerParent = mountedTriggerAccountId && source && params.seed.contribution
            ? createHostReviewedChildPortV1({
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                input: { action: { pluginId: params.seed.plugin.id, localId: params.seed.contribution.id }, input: params.seed.actionInput },
                context: source,
                reviewAdmitted: true,
            }).parent : undefined;
        // The press, typed command or approval of the parent answers the default questions of its own host steps.
        const candidateReviewedParent = confirmedHostEffect
            ? isDesignCreation ? designParent : confirmedParent
            : !isDesignCreation && (!(params.seed.reviewedParentByPress && (actionId === ACTION_INVOKE_ACTION_ID_V1
                // Typed itself, this step would still ask; so it does here.
                || source?.surface === 'cli' && asksAfterTypedCommandV1(spec))) || isDeploymentRepositoryLookup)
                ? params.seed.reviewedParent ?? mountedTriggerParent : undefined;
        // A mounted press can carry its own reviewed parent into the daemon. It never answers an "Ask first" that the
        // person, their Team or the profile saved for the step. The same applies to a saved Artifact Allow.
        const savedAsk = (!confirmedHostEffect || scopedHostEffect || isDesignCreation) && (candidateReviewedParent !== undefined || params.seed.reviewedParentByPress === true)
            && (await hasSavedAsk(spec.id, parsedPluginInput.data, source, executionContext, invocationExecutor.readApprovalScope)
                // The maintenance switch follows the choice saved for changing a Domain.
                || spec.id === DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1 && await hasSavedAsk(DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1,
                    parsedPluginInput.data, source, executionContext, invocationExecutor.readApprovalScope));
        const reviewedParent = savedAsk || (isDesignCreation && reviewedDesignSaveClaimed) ? undefined : candidateReviewedParent;
        // Claim after the policy read, before any await can let a sibling save use the same review.
        if (isDesignCreation && reviewedParent) reviewedDesignSaveClaimed = true;
        // An exact service read on the Action's installed Machine uses its captured
        // service owner. Relaying it would spend the root proof on a different RPC effect.
        const executeLocalServiceDetail = executionMachineId && spec.bindings?.rpcMethod === RPC_METHODS.MACHINES_SERVICE_DETAIL
            && isJsonObject(parsedPluginInput.data as JsonValue | undefined) && (parsedPluginInput.data as Readonly<Record<string, JsonValue>>).machineId === executionMachineId
            ? source?.executeHostReviewedChildAction : undefined;
        // The issuing Session's executor owns its Discussion publisher. A
        // registry executor has no admitted Session transport of its own.
        const executeSessionPublication = confirmedHostEffect && isDiscussionAgentPublicationActionIdV1(actionId)
            && readInitiatingActionCallerV1(source?.actionCaller)?.kind === 'session'
            ? source?.executeHostReviewedChildAction : undefined;
        const executeReviewedChild = executeLocalServiceDetail ?? executeSessionPublication;
        // A saved trigger keeps consent from an exact, admitted save on the person's own open
        // plugin page, including a save allowed by settings or resumed with approval.
        const confirmedCall = reviewedParent?.actionId === ACTION_INVOKE_ACTION_ID_V1
            && isJsonObject(reviewedParent.input) ? reviewedParent.input : undefined;
        const triggerPerson = mountedTriggerAccountId
            && confirmedCall && sameStrictJsonValue(confirmedCall.action,
                { pluginId: params.seed.plugin.id, localId: params.seed.contribution?.id })
            && sameStrictJsonValue(confirmedCall.input, params.seed.actionInput)
            ? mountedTriggerAccountId : null;
        // A Run keeps who said yes to the Action that starts it: the owner's own yes covers its steps.
        const approvedBy = triggerPerson ? { accountId: triggerPerson }
            : actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && confirmedParent && reviewedParent === confirmedParent ? params.seed.approvedBy : undefined;
        // Ordinary schedule creation can have staged data owned by the mounted handler.
        // The native executor applies the saved policy and returns the result to that handler.
        const retainsMountedSchedule = actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID
            && originalPersonAwaitsLiveResult(spec, executionContext, parsedPluginInput.data);
        const effectExecutor = (savedAsk || retainsMountedSchedule)
            && source?.mountedHostedUiEffect && executionSurface === 'plugin'
            && Boolean(executionContext.externalActionExecutionAuthorization) && !signedRetainedInput
            ? bindRetainedInvocation(true) : invocationExecutor;
        const execute = () => reviewedParent ? invokeHostReviewedChildV1({
            parent: reviewedParent,
            context: executionContext,
            ...(approvedBy ? { approvedBy } : {}),
            requesterCustodySource: source,
            // Contribution refs already have their canonical action.invoke
            // envelope. The shared issuer owns target preparation, not this adapter.
            child: { action: actionId, role: 'actions.execute', input: parsedPluginInput.data as JsonValue },
            admittedReview: { action: actionId, role: 'actions.execute', surface: executionSurface },
            execute: (input, childContext, childActionId) => executeReviewedChild
                ? executeReviewedChild(childActionId, input, childContext)
                : invocationExecutor.execute(childActionId, input,
                // The issuer preserves this ordinary plugin provenance and
                // augments it with host-private review; it does not replace the caller.
                childContext as typeof executionContext),
        }) : effectExecutor.execute(actionId, parsedPluginInput.data, savedAsk
            ? { ...executionContext, approvalDeciderRequirement: 'person' as const } : executionContext);
        const result = await execute().finally(() => {
            invocationRetirement?.abort();
        });
        const inactiveStartDetails = actionId === 'execution.run.start'
            ? withExecutionRunStartFailureDetails(undefined, 'outcomeUnknown')
            : undefined;
        // A contributed child's owner decides what a Stop returns. Its settled effect, such as an
        // accepted provider bill, is reported as it happened; retirement applies at the next call.
        if (!contributionRef) throwIfInactive(activeSeed, signal, inactiveStartDetails);
        if (!result.ok) {
            if (canonicalActionId === 'action.invoke') {
                const failure = projectContributedActionExecuteResult(result);
                if (failure.status !== 'executed' && failure.data) throw contributedActionFailureError(failure);
            }
            throw failWorkflowApproval(executorFailure(actionId, result));
        }

        const deferredApproval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
        if (deferredApproval.success) {
            if (deferredApproval.data.actionId !== actionId) {
                throw new PluginError({
                    code: 'plugin_action_result_schema_invalid',
                    message: 'Plugin Action approval result does not match the invoked Action',
                });
            }
            return deferredApproval.data;
        }

        let projectedResult = result.result;
        if (spec.surfaceBindings?.plugin?.projectOutput) {
            try {
                projectedResult = await spec.surfaceBindings.plugin.projectOutput(result.result, surfaceContext);
            } catch {
                throw new PluginError({
                    code: 'plugin_action_result_projection_failed',
                    message: 'Plugin action result could not be projected for the caller',
                    ...(inactiveStartDetails ? { details: inactiveStartDetails } : {}),
                });
            }
        }
        const outputSchema = spec.surfaceBindings?.plugin?.outputSchema ?? spec.outputSchema;
        const parsedResult = outputSchema?.safeParse(projectedResult);
        if (!parsedResult?.success) {
            throw new PluginError({
                code: 'plugin_action_result_schema_invalid',
                message: 'Plugin action result does not match its canonical output schema',
                ...(inactiveStartDetails ? { details: inactiveStartDetails } : {}),
            });
        }
        return parsedResult.data;
    };

    // Status publication retains one live invocation while the canonical
    // Action approval waiter owns consent and execution. Repeated source wakes
    // observe that invocation, rather than creating another approval. This is
    // service-local interest only; settlement and retirement release it.
    const pendingStatusReports: Array<Readonly<{ input: JsonValue; signal: AbortSignal; result: Promise<unknown> }>> = [];
    const execute: typeof executeOnce = async (actionOrRef, input, options, executionOriginRequest) => {
        if (actionOrRef !== 'automation.event.source.status.report') {
            return await executeOnce(actionOrRef, input, options, executionOriginRequest);
        }
        const signal = options?.signal ?? params.seed.signal;
        throwIfInactive(params.seed, signal);
        const parsed = StrictJsonValueSchema.safeParse(input);
        if (!parsed.success) return await executeOnce(actionOrRef, input, options, executionOriginRequest);
        const pending = pendingStatusReports.find(report => report.signal === signal && sameStrictJsonValue(report.input, parsed.data));
        if (pending) return await pending.result;
        const report = { input: parsed.data, signal, result: executeOnce(actionOrRef, parsed.data, options, executionOriginRequest) };
        pendingStatusReports.push(report);
        try {
            return await report.result;
        } finally {
            pendingStatusReports.splice(pendingStatusReports.indexOf(report), 1);
        }
    };

    const executeWithExecutionOrigin = async (
        action: PluginContributionRef,
        input: JsonValue,
        options?: ContributedActionExecutionWithOriginOptions,
    ): Promise<ContributedActionExecutionWithOriginResult> => {
        const expectedExecutionOrigin = readExpectedExecutionOrigin(options?.expectedExecutionOrigin);
        const expectedExecutionRouting = readExpectedExecutionRouting(options?.expectedExecutionRouting);
        let executionOrigin: PluginMachineExecutionOriginV1 | undefined;
        const result = await execute(action, input, options, {
            ...(expectedExecutionOrigin === undefined ? {} : { expectedExecutionOrigin }),
            ...(expectedExecutionRouting === undefined ? {} : { expectedExecutionRouting }),
            onExecuted: origin => { executionOrigin = origin; },
        });
        if (!executionOrigin) {
            throw new PluginError({
                code: 'plugin_action_execution_origin_unavailable',
                message: 'Current target execution origin is unavailable',
            });
        }
        return Object.freeze({
            result: StrictJsonValueSchema.parse(result),
            executionOrigin,
        });
    };

    const executeAdmittedTargetedOperationWithExecutionOrigin = async <
        TInput extends JsonValue,
        TResult extends JsonValue | void,
    >(
        operation: AdmittedTargetedOperationExecutionHandle<TInput, TResult>,
        input: NoInfer<TInput>,
        options?: AdmittedTargetedOperationExecutionWithOriginOptions,
    ): Promise<Readonly<{
        result: TResult;
        executionOrigin: PluginMachineExecutionOriginV1;
        executionMaterialization?: PluginMachineMaterializationRefV1;
    }>> => {
        const signal = composeActionSignal(params.seed.signal, options?.signal);
        const binding = requireAdmittedTargetedOperationExecutionBinding(operation, params.seed,
            (await params.seed.readCurrentTargetedDeclarations?.(signal))?.declarations);
        const admittedInput = await resolveAdmittedTargetedOperationInput({
            seed: params.seed,
            assertCurrent: () => throwIfInactive(params.seed, signal, undefined, true),
            binding,
            input,
            expectedSelectedConnectedAccountRef: options?.expectedSelectedConnectedAccountRef,
            selectedActionInputClaimed,
            signal,
        });
        const result = await invokeContributedActionWithCaller(
            binding,
            admittedInput,
            options,
            operation,
            true,
            options?.expectedExecutionOrigin,
            options?.expectedExecutionRouting,
        );
        if (!result.executionOrigin) {
            throw new PluginError({
                code: 'plugin_action_execution_origin_unavailable',
                message: 'Current target execution origin is unavailable',
            });
        }
        return Object.freeze({
            result: result.value as TResult,
            executionOrigin: result.executionOrigin,
            ...(result.executionMaterialization ? { executionMaterialization: result.executionMaterialization } : {}),
        });
    };

    const executeWithRequestId = withRequestId(execute);
    return Object.freeze({
        async getCurrentExecutionRouting(options?: PluginCancellationOptions): Promise<PluginMachineExecutionRoutingV1 | null> {
            const signal = composeActionSignal(params.seed.signal, options?.signal);
            if (signal.aborted || !params.seed.isOccurrenceCurrent()) return null;
            const caller = resolveInvocationActionCaller(params.seed, readAgentWitness());
            if (!caller) return null;
            const origin = await resolvePluginInvocationCallerExecutionOrigin(caller, params.seed.resolveCurrentPluginExecutionOrigin, signal);
            if (!origin || signal.aborted || !params.seed.isOccurrenceCurrent()) return null;
            return Object.freeze(getPluginMachineExecutionRouting(origin));
        },
        execute: (...args: Parameters<typeof execute>) => typeof args[0] !== 'string' || args[0] === 'action.invoke'
            ? executeWithRequestId(...args) : execute(...args),
        observe: withRequestId(observe),
        executeAdmittedTargetedOperation: withRequestId(executeAdmittedTargetedOperation),
        observeAdmittedTargetedOperation: withRequestId(observeAdmittedTargetedOperation),
        executeWithExecutionOrigin: withRequestId(executeWithExecutionOrigin),
        executeAdmittedTargetedOperationWithExecutionOrigin: withRequestId(executeAdmittedTargetedOperationWithExecutionOrigin),
    }) as ActionsService;
}
