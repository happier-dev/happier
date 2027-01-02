import { projectDeploymentReadAdmissionV1, isEnvironmentIssuesReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { readEnvironmentTelemetryActionCarrier } from '@/sync/ops/machinePluginActionRequest';
import { resolveEnvironmentDatabaseSurfaceActionTarget, type EnvironmentDatabaseSurfaceTarget } from './environmentDatabaseSurfaceCarrier';
import { FileUploadSourceV1Schema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { ARTIFACT_CREATE_ACTION_ID_V1, ARTIFACT_UPDATE_ACTION_ID_V1, isArtifactLocalBinaryTransferActionIdV1, isCloudDesignPreviewOwnerActionIdV1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { isArtifactHeaderOnlyUpdateV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { ReviewGetHttpBodyV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { OFFICE_ACTION_REFS, OfficeInspectInputSchema, OfficeInspectResultSchema } from '@happier-dev/plugins-document-previews/office-action-contract';
import { isDiscussionPostActionIdV1, isDiscussionReplyActionIdV1 } from '@happier-dev/protocol/discussions/actionIds';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID } from '@happier-dev/plugins-social/action-ids';
import { isMountedScheduleChange } from '@happier-dev/protocol/actions/specs/workflows';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { isSocialScheduledPostActionIdV1 } from '@happier-dev/protocol/growth/actionIdsSocialPostsV1';
import { isPortableRelativePath } from '@happier-dev/protocol/filesystem/portablePathSegment';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { fingerprintPluginAccountActionConfirmation, pluginActionConfirmationDependsOnInput, readPluginActionError } from '@happier-dev/protocol/plugins/actions/invocation';
import { getActionSpec, isPluginActionCallerPolicySatisfied, PluginInvocableActionIdSchema, resolveActionExecutionPlacementForInput, type PublicActionResultById } from '@happier-dev/protocol/actions/actionSpecs';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE, createPluginActionInvocation, createPluginActionPresentUserGate, pluginActionRequiresPresentUserIntent, type PluginActionCurrentIntentRequest, type PluginActionCurrentIntentResult } from '@happier-dev/protocol/plugins/actions/invocation';
import { DESIGN_BUILD_ADD_PICTURE_ACTION_REF_V1, DESIGN_BUILD_SAVE_ACTION_REF_V1 } from '@happier-dev/protocol/artifacts/artifactDesignBuildActionIdsV1';
import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { pluginActionIsInternalStep } from '@happier-dev/protocol/plugins/actions/internalStep';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { pluginActionDeclarationIsReadOnlyForInput, readPluginActionCallerRefusal } from '@happier-dev/protocol/plugins/actions/invocation';
import { PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { evaluateContributionAvailability, resolveInvocationContributionPolicyFacts } from '@happier-dev/protocol/plugins/contributions/public-types';
import { pluginSourceCustodyV1Equal, type PluginSourceCustodyV1 } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import { arePluginMachineExecutionOriginsEqual, getPluginMachineExecutionOriginRef } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { projectActionFailureCauseV1, withActionAutomationNoticesV1, type ActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext, ActionExecutorDeps, ActionPrepareResult } from '@happier-dev/protocol/actions/executor/types';
import { isDesignRepositoryMachineAccessRefusal, readContributedActionMachineAccess } from '@/sync/domains/machines/readContributedActionMachineAccess';
import { createPluginActionCallerContext, PLUGIN_ACTION_CALLER_AUTHORITY } from './pluginActionCallerContext';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionSpawnNewActionIdV1';
import { INTERNAL_TASK_TRANSITION_ACTION_ID_V1, TRIAGE_TASKS_COPY_JOB_ACTION_LOCAL_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { createActionAutomationInvocationV1, readActionAutomationExecutionMachineV1 } from '@happier-dev/protocol/actions/executor/actionSettlement';
import { projectPluginActionApprovalScopeV1 } from '@happier-dev/protocol/plugins/actions/approvalScope';
import { createHostReviewedChildPortV1, invokeHostReviewedChildV1, isHostAdmittedReviewedChildPolicyV1, readHostAdmittedReviewedParentV1, readHostReviewedChildOperationV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { projectedActionToDefinition } from '@/components/appShell/currentUiContext/contributedActionDefinition';
import { resolveAccountMessageActionReference } from '@/sync/api/session/sessionMessageActionReference';
import { projectMarkdownFindText } from '@/components/markdown/rendering/markdownFindProjection';
import { bindActionSessionTargetOperands, readActionSessionReadSetOperand, readActionSessionTargetField, readActionSessionTargetOperands, registerHostSelectedActionSessionAddressV1, validateActionSessionAddressV1, validateContributedActionSessionAddressV1 } from '@happier-dev/protocol/actions/executor/sessionTargets';
import { isActionSessionReadSetV1, normalizeSessionTargetV1, type ActionSessionAddressV1, type ActionResolvedSessionTargetsV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { ACTION_INVOKE_ACTION_ID_V1, COMPUTER_TARGETS_LIST_ACTION_ID_V1, MACHINE_LIST_ACTION_ID_V1, SESSION_INPUT_HANDOFF_ACTION_ID_V1, WORKFLOW_RUN_LIST_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, isSessionListActionId, isWorkflowRunSummaryActionIdV1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { createConfirmedSessionSendClaimV1, isPresentUserHostInvocation, resolveInvocationAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { isActionEnabledByActionsSettings } from '@happier-dev/protocol/actions/actionSettings';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import type { ActionEnvironmentApprovalScopeAdmissionV1 } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { createUiDeploymentActionDeps } from '@/sync/api/deployments/deploymentActions';
import { readActionSecretInputAdmission } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import type { ActionRequiredAuthority } from '@happier-dev/protocol/actions/metadata';
import type { ActionOperationDeclarationV1 } from '@happier-dev/protocol/actions/operations/v1';
import type { DaemonPluginStructuredMessageActionInvocationV1, DaemonPluginStructuredMessageActionMountedBinding } from '@happier-dev/protocol/plugins/actions/daemonInvocationV1';
import type { InteractionTransientRequesterV1 } from '@happier-dev/protocol/plugins/interactions/transientV1';
import { MessageActionAvailableSnapshotV1Schema, type MessageActionAvailableSnapshotV1, type MessageActionReferenceV1 } from '@happier-dev/protocol/sessions/messages/messageActionReferenceV1';
import { SessionStatusActionResultV1Schema } from '@happier-dev/protocol/sessions/control/contract';
import { PluginMachineMaterializationRefV1Schema } from '@happier-dev/protocol/plugins/availability/materializationRefV1';
import type { PluginJsonValueV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import type { PopoverAnchor } from '@/components/ui/popover';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginReference } from '@happier-dev/plugin-sdk';
import { qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { readPluginActionInputParser, readPluginActionResultParser, readPluginActionReadObserver } from '@happier-dev/cli-common/plugins/registration/actionInputParser';
import type { ConnectedAccountInvocationPurposeBinding } from '@happier-dev/cli-common/connectedAccounts';
import { projectTargetActionFailure } from '@happier-dev/cli-common/plugins/registration';
import type {
    ActionExecutionOptions,
    PluginActionInvocationSurfaceV2,
    PluginClientActionHandler,
    PluginClientActionUi,
    PluginAccountActionHandler,
    PluginAccountActionContext,
} from '@happier-dev/plugin-sdk/actions';
import type { PluginUiActionExecutionOptions, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import type { PluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import {
    normalizePluginUiMountedContributedActionReferenceV1,
    PluginUiExecuteActionRequestV1Schema,
    PluginUiQualifiedActionReferenceV1Schema,
    pluginUiSelectedActionInputMatchesOperation,
    reconstructPluginUiSelectedActionInput,
    PluginUiSelectActionInputResultV1Schema,
    PluginUiSelectActionInputRequestV1Schema,
    describePluginUiSelectActionInputRefusalV1,
    PLUGIN_UI_HOST_API_VERSION_V1,
    PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
    PluginUiSessionStateV1Schema,
    ComposerRefV1Schema,
    ComposerTransactionV1Schema,
} from '@happier-dev/protocol/plugins/ui';
import type {
    PluginUiHostApiErrorPayloadV1,
    PluginUiHostApiRequestEnvelopeV1,
    PluginUiHostMethodV1,
    PluginUiJsonValueV1,
    CurrentUiContextSnapshotV1,
    PluginUiMountedActionReferenceV1,
    PluginUiResourceSubscriptionEventV1,
    PluginUiSelectActionInputResultV1,
    PluginUiSurfaceContextV1,
    PluginUiTargetedContributionOperationV1,
} from '@happier-dev/protocol/plugins/ui';

import {
    machinePluginActionSchemasRead,
    machinePluginStructuredMessageActionExecute,
    machinePluginUiTargetedContributionsRead,
} from '@/sync/ops/machineContributionRegistryProjection';
import { observeDaemonActionRead } from './daemonActionRead';
import {
    admittedAccountActionRequester, areServerAccountScopesEqual, type AdmittedAccountActionRequester,
    type ServerAccountScope, type ServerAccountScopeLifetime,
} from '@/sync/domains/scope/serverAccountScope';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import {
    resolvePluginUiClientActionRegistration,
    resolvePluginUiClientActionRefusal,
    type PluginUiClientExecutableRegistration,
} from '@/components/plugins/reactNative/clientExecutableContributions';
import { resolvePluginUiClientExecutablePlatform } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { readPluginUiAccountExecutableOrigin } from '@/components/plugins/reactNative/executableModuleHost';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { readPluginUiContributionMachineId, readPluginUiContributionOrigin, readPluginUiContributionSupplies, resolvePluginUiExecutionDeclaration } from '@/sync/domains/plugins/ui/projectionUnion';
import { acquirePluginSurfaceContributedAction, acquirePluginSurfaceMachineAction, isPresentedPluginSurfaceActionControl, resolveProjectedContributedAction } from './pluginSurfaceActionAcquisition';
import { createPluginActionHandlerNotStartedError } from '@happier-dev/cli-common/plugins/registration/actionHandlerInvocation';
import {
    type PluginUiActionProjection,
    type PluginUiProjectionModel,
    createPluginUiProjectedActionResolver,
} from '@/sync/domains/plugins/ui/projection';
import { buildV2PluginProjectionById } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { loadDaemonMergedProjectionCacheEntry } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { selectPluginUiTargetedContributionOperationV1 } from '@happier-dev/protocol/plugins/ui/targetedContributions';
import { createSelectedActionInputCustody } from '../hostApi/selectedActionInputCustody';
import { createPluginActionInputSelector } from './pluginActionInputSelectionHostApi';
import { createPluginOpenAutomationEventHandler } from './pluginOpenAutomationEventHostApi';
import { createPluginRevealSessionInputHandler } from './pluginRevealSessionInput';

import { t } from '@/text';
import { isPluginPageCodeForeign, isPluginPageFromOwnComputer, type PluginSurfacePageOrigin } from '@/sync/domains/plugins/availability/pluginCodeOrigin';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { resolveActionsSettingsV1FromState } from '@/sync/domains/settings/actionsSettings';
import { getStorage } from '@/sync/domains/state/storageStore';
import { acknowledgeWorkspaceFileWrites } from '@/sync/domains/workspaces/files/workspaceFileAcknowledgements';
import { readCurrentProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import { randomUUID } from '@/platform/randomUUID';
import { getCurrentAuth } from '@/auth/context/currentAuth';
import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resolveCurrentUiActionMachineId } from '@/sync/ops/actions/accountActionDeps';
import { createUiActionAutomationPortV1 } from '@/sync/ops/actions/actionAutomations';
import { readMachineControlTargetForSession, readMachineTargetForSession } from '@/sync/ops/sessionMachineTarget';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import { createForeignPageRefusalV1, FOREIGN_PAGE_REFUSAL_CAUSE } from '@happier-dev/protocol/actions/executor/foreignPageRefusal';

import {
    createPluginActionCurrentIntentHandler,
    createPluginSurfaceFeedbackHandlers,
} from './pluginSurfaceFeedback';
import {
    createPluginSurfaceResourceReadHandler,
    type PluginSurfaceResourceBinding,
} from './pluginSurfaceResourceRead';
import {
    createPluginSurfaceResourceWatchHandlers,
    type PluginSurfaceResourceWatchTransport,
} from './pluginSurfaceResourceWatch';
import {
    createPluginSurfaceHostApiError,
    createPluginSurfaceHostApiPluginErrorData,
    createPluginSurfaceHostApi,
    type PluginSurfaceHostApiHandlers,
    type PluginSurfaceHostApiMethodHandler,
    type PluginSurfaceHostApiRequestOptions,
    type PluginSurfaceHostApiV1,
    readPluginSurfaceHostApiErrorPayload,
    readPluginSurfaceHostApiFailureMetadata,
} from './createPluginSurfaceHostApi';
import { refuseForeignPageHostRequest } from './pluginForeignPageHostRequests';
import { executeWithHostedTermsConsent } from './pluginSurfaceHostedTerms';
import {
    contributedActionUnavailableFailure,
    createPluginSurfaceActionFailure as failure,
    createPluginSurfaceActionPreInvocationFailure as preInvocationFailure,
    createPluginSurfaceActionFailureError as pluginActionDispatchFailureError,
    createPluginSurfaceActionFailurePayload,
    actionDeclinedFailure,
    actionOutcomeUnknownFailure,
    clientActionFailure,
    projectPluginActionFailure,
    clientActionPreparationFailure,
    projectClientActionInvocationFailure,
    projectDaemonActionPreparationFailure,
    type PluginSurfaceActionDispatchOutcome,
} from './actionFailure';
export type { PluginSurfaceActionDispatchOutcome } from './actionFailure';
import {
    createPluginSurfaceOpenSurfaceHandler,
    type PluginSurfaceOpenHandler,
} from './openPluginSurface';
import {
    createPluginSurfaceOpenableContentHandlers,
    readMountedWorkspaceFileViewerLaunch,
    type PluginSurfaceOpenableContentBinding,
} from './pluginSurfaceOpenableContent';
import { createAttachOpenableContentToSessionHandler } from './attachOpenableContentToSession';
import { createPluginSurfaceLocalHostHandlers } from './pluginSurfaceLocalHostHandlers';
import { holdPluginSurfaceAction } from './holdPluginSurfaceAction';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { executePreparedPluginSurfaceAction, type PluginSurfaceSpokenActionRequest } from './pluginSurfaceActionPreparation';
import { settlePluginAccountExecution, type PluginAccountExecutionAdmission } from '@/sync/domains/plugins/availability/reader';
import { derivePluginUiEphemeralSharedScopeIdentity, getPluginUiEphemeralSharedScope } from './pluginUiEphemeralSharedScope';
import { createPluginOpenNewSessionHandler } from './pluginOpenNewSessionHostApi';
import {
    getMachineContributionRegistryProjectionRevision,
    publishMachineContributionRegistryProjectionInvalidation,
    type MachineContributionRegistryProjectionScope,
} from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy';
import { readReviewedDatabaseLoginShare } from './reviewedDatabaseLoginShare';
import { readReviewedDatabaseReadOnlyShare } from './reviewedDatabaseReadOnlyShare';
import { createPluginSurfaceAccountActionServices } from './pluginSurfaceAccountActionServices';
import { ensureAccountActionExecutable } from '@/components/plugins/reactNative/addressedAccountExecutables';
import { executeContributedActionAtRuntimeHost, resolvesAccountActionLocally } from './accountActionPlacement';
import { readAccountTargetedContributionSnapshot } from './accountTargetedContributionSnapshot';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createPluginSurfaceSessionHandlers } from './pluginSurfaceSessionState';
import {
    readMountedComposerPresentationSnapshot,
    readMountedComposerAttachmentComposition,
    createComposerPresentationTransactionApplier,
} from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { readOrPresentSessionHandoffComposer } from '@/components/sessions/sideChat/sideChatActionOwner';

/** Exact producer-owned mounted binding, preserved only until RPC projection. */
export type PluginSurfaceActionMountedBinding = DaemonPluginStructuredMessageActionMountedBinding;

function isPluginActionInputRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Route the writer's successful receipt to the checkout named by the admitted operands. */
function acknowledgeActionWorkspaceFileWrite(
    scope: ServerAccountScope | undefined,
    input: unknown,
    result: unknown,
    boundDaemonMachineId?: string,
    daemonAction?: PluginUiActionProjection,
) {
    if (!scope || !isPluginActionInputRecord(result) || !isPluginActionInputRecord(result.workspaceFileWrite)
        || !isPluginActionInputRecord(input)) return;
    if (daemonAction && pluginActionDeclarationIsReadOnlyForInput(daemonAction, input)) return;
    const ref = boundDaemonMachineId ? input.ref : input.target;
    if (!isPluginActionInputRecord(ref)
        || (boundDaemonMachineId ? ref.machineId !== boundDaemonMachineId : !pluginJsonValuesEqual(ref, result.ref))) return;
    const { workspaceId, path, hash } = result.workspaceFileWrite;
    const { machineId } = ref;
    if (typeof machineId !== 'string' || typeof workspaceId !== 'string' || workspaceId !== ref.workspaceId
        || typeof path !== 'string' || !isPortableRelativePath(path)
        || typeof hash !== 'string' || !/^[a-f0-9]{64}$/u.test(hash)) return;
    const rows = readCurrentProjectAccountRows(getStorage().getState());
    if (!rows || !areServerAccountScopesEqual(scope, rows.scope)) return;
    const checkout = resolveWorkspaceRefById(rows.workspaceRefs, workspaceId, scope.serverId);
    if (checkout.kind !== 'resolved' || isManagedWorkspaceRefV2(checkout.ref) || checkout.ref.machineId !== machineId) return;
    acknowledgeWorkspaceFileWrites({ ...scope, machineId, rootPath: checkout.ref.rootPath }, [{ path, hash }]);
}

/** A host control may carry current Composer/Message intent, never a mount binding. */
export type PluginSurfaceHostPresentedActionInvocation = Extract<
    DaemonPluginStructuredMessageActionInvocationV1,
    Readonly<{ kind: 'hostPresentedComposer' | 'hostPresentedMessage' }>
>;
type PluginSurfaceUnMountedActionInvocation = Exclude<
    DaemonPluginStructuredMessageActionInvocationV1,
    Readonly<{ kind: 'mountedPluginSurface' }>
>;

/**
 * The canonical plugin-surface action dispatcher (plan §3.5).
 *
 * One owner parses `{ action, input }` and selects exactly one branch:
 *
 *  1. **Host ActionSpec** — a bare string the master-owned `surfaces.plugin`
 *     ActionSurface key admits, validated through the canonical
 *     `PluginInvocableActionIdSchema`. It runs through the canonical
 *     ActionExecutor front door with a host-stamped `surface: 'plugin'` and
 *     `actionCaller`.
 *  2. **Contributed action** — anything else. A bare string binds to the CALLING
 *     plugin; a structured `{ pluginId, localId }` reference may name any plugin.
 *     Direct host presentation has no caller and therefore admits only that exact
 *     structured reference.
 *     Cross-plugin invocation is permitted and policed only by the target
 *     action's own declared surfaces/scopes at `evaluateTargetActionPolicy`; no
 *     caller-plugin allowlist exists here, because `ActionsService.execute`
 *     already grants plugin backend code the same reach.
 *
 * **The two stamps are different fields with different owners (UI-D26).** Branch 1
 * stamps `surface: 'plugin'` on the ActionSpec executor. Branch 2 stamps
 * `executionSurface` from this dispatcher's `invocationSurface` on the
 * contributed-action front door (`ui` by default, or `voice` from the Voice
 * bridge). That stamp is an INVARIANT of this dispatcher — it is deliberately
 * absent from every caller binding, so no mount or transport can omit or
 * downgrade it.
 *
 * A failed dispatch is ALWAYS a typed failure. `ok: false` is never returned as a
 * successful action result (UI-D08).
 */

export type PluginSurfaceHostActionExecute = ((
    actionId: ActionId,
    input: unknown,
    context?: ActionExecutorContext,
) => Promise<ActionExecuteResult>) & Readonly<{
    confirmed?: (actionId: ActionId, input: unknown, context?: ActionExecutorContext) => Promise<ActionExecuteResult>;
    prepare?: (actionId: ActionId, input: unknown, context?: ActionExecutorContext) => Promise<ActionPrepareResult>;
}>;

/** Branch 1 wiring: the canonical ActionExecutor plus the host front-door context. */
export type PluginSurfaceActionExecutorContext = ActionExecutorContext & AdmittedAccountActionRequester & Readonly<{
    /** The mounted Account Action awaits this exact child write until it settles. */
    mountedWriteApprovalIsCurrent?: () => boolean;
    /** Rebinds the mounted control to a new request issued for its accepted review. Never serialized. */
    onActionControlRequestReissued?: (requestId: string) => void;
    /** The live mount's presentation capability, carried only through this in-process invocation. */
    requestContributedActionCurrentIntent?: PluginSurfaceActionCurrentIntentPresenter;
    /** Resource read custody survives canonical Session admission and in-process reentry. */
    resourceActionInvocation?: Pick<DispatchPluginSurfaceActionInput,
        'resourceCaller' | 'requiredReadOnly' | 'readObservation' | 'signal' | 'isCurrent'>;
    /** Existing caller and selected-operation custody retained across canonical in-process dispatch. */
    contributedActionInvocation?: Readonly<{
        /** Exact live declaration and continuation; private to this host preparation. */
        listContributedActionDefinitions?: NonNullable<ActionExecutorDeps['listContributedActionDefinitions']>;
        readProjection?: () => PluginUiProjectionModel | null;
        resume?: (request: Parameters<NonNullable<ActionExecutorDeps['invokeContributedAction']>>[0],
            hostAction: PluginSurfaceHostActionBinding) => Promise<ActionExecuteResult>;
        caller: Pick<DispatchPluginSurfaceActionInput, 'callerPluginId' | 'callerContributionLocalId'
            | 'callerBinding' | 'callerSourceCustody' | 'targetSourceCustody' | 'invocation' | 'actionRequestId' | 'onDaemonActionOperationAdmitted'
            | 'targetedOperation' | 'selectedActionInput' | 'isMachineAvailable' | 'isContributedActionAvailable' | 'onPreInvocationUnavailable'
            | 'requiredReadOnly' | 'readObservation' | 'actionAccountLifetime' | 'onInvocationAdmitted'>;
        contributedAction?: PluginSurfaceContributedActionBinding;
        clientAction?: PluginSurfaceClientActionBinding;
        signal?: AbortSignal;
        isCurrent?: () => boolean;
    }>;
}>;

export type PluginSurfaceHostActionBinding = Readonly<{
    execute: PluginSurfaceHostActionExecute;
    openSurface?: PluginSurfaceOpenHandler;
    context?: PluginSurfaceActionExecutorContext;
}>;

export type PluginSurfaceContributedActionTransport =
    typeof machinePluginStructuredMessageActionExecute;

/**
 * Exact lookup over the daemon-admitted V2 Action projection for the current
 * UI owner. The resolver carries raw projection facts only; it cannot invent a
 * target, registration, or daemon binding.
 */
export type PluginSurfaceContributedActionDescriptorResolver = (
    identity: PluginContributionIdentityV1,
) => PluginUiActionProjection | null;

/**
 * Branch 2 wiring. Note the absence of `executionSurface`: the stamp belongs to
 * the dispatcher, so a caller can neither omit nor downgrade it (UI-D26).
 */
export type PluginSurfaceContributedActionBinding = Readonly<{
    machineId: string;
    serverId?: string | null;
    /** Borrowed host authority, never part of the plugin invocation DTO. */
    accountLifetime?: ServerAccountScopeLifetime | null;
    onApprovalPending?: (registration: ActionApprovalRegistration) => void;
    sessionId?: string;
    /** Opaque server-issued message identity, resolved by the daemon before dispatch. */
    messageActionReference?: MessageActionReferenceV1;
    timeoutMs?: number;
    execute?: PluginSurfaceContributedActionTransport;
}>;

/** UI dispatch can originate from an interactive surface or the Voice bridge. */
export type PluginSurfaceActionInvocationSurface = Extract<
    PluginActionInvocationSurfaceV2,
    'ui' | 'voice' | 'agent' | 'mcp' | 'cli' | 'plugin'
>;

/**
 * Exact non-daemon facts for one client-targeted Action invocation. The generic
 * executable composition remains the registration/index owner; this binding
 * provides only the caller's current projection and incumbent UI capabilities.
 */
export type PluginSurfaceClientActionBinding = Readonly<{
    /** Optional transport adapter only; exact routing comes from the selected registration. */
    execute?: PluginSurfaceContributedActionTransport;
    sessionId?: string;
    openSurface?: PluginSurfaceOpenHandler;
    currentUiContext?: () => CurrentUiContextSnapshotV1 | null | undefined;
    /** Opaque committed identity; resolved after the client's Action admission. */
    messageActionReference?: MessageActionReferenceV1;
}>;

/** The incumbent UI confirmation lifecycle, bound to one presenting owner. */
export type PluginSurfaceActionCurrentIntentPresenter = (
    request: PluginActionCurrentIntentRequest<PluginUiActionProjection>,
    options?: Readonly<{ heldWithUndo?: true }>,
) => Promise<PluginActionCurrentIntentResult>;

const claimPressedSessionSend = Symbol('claimPressedSessionSend');
/** The Action around this host call runs from its own plugin's active UI, on this Account. */
const ownMountedActionEffect = Symbol('ownMountedActionEffect');
/** The Action around this call runs because the person pressed it, on its own page or a control of the App. */
const startedByPersonPress = Symbol('startedByPersonPress');

function readActionFileSource(input: unknown) {
    return isPluginActionInputRecord(input) ? FileUploadSourceV1Schema.safeParse(input.source).data : undefined;
}

function isSameActionFileSource(file: MountedActionFile, input: unknown): boolean {
    const source = readActionFileSource(input);
    return source?.sourceId === file.source.sourceId && source.sha256 === file.source.sha256 && source.sizeBytes === file.source.sizeBytes;
}

type MountedActionFile = Readonly<{ file: Blob; source: import('@happier-dev/protocol/actions/filesystemActionFamily').FileUploadSourceV1 }>;

type ResumeMountedActionResponse = (signal?: AbortSignal) => Promise<Readonly<{ outcome: PluginSurfaceActionDispatchOutcome; unresolved?: true }>>;

export type DispatchPluginSurfaceActionInput = Readonly<{
    /** Owned by the mounted facade for a press that has lost its response. */
    retainActionResponse?: (resume: ResumeMountedActionResponse) => boolean;
    /** The bound Environment placement may relay its own contributed page reads. */
    environmentDatabaseTarget?: EnvironmentDatabaseSurfaceTarget;
    actionFile?: MountedActionFile;
    /** An ordinary child goes back to the pending Session that requested this mounted work. */
    admittedDaemonChild?: Readonly<{
        source: 'selectedPreparation' | 'pinnedCommand';
        execute: NonNullable<ActionExecutorContext['executeOrdinaryChildAction']> | null;
    }>;
    [claimPressedSessionSend]?: ReturnType<typeof createConfirmedSessionSendClaimV1>;
    [ownMountedActionEffect]?: true;
    [startedByPersonPress]?: true | 'taskAttribution';
    /** Containing Action admission proof; routing custody only, never child execution context. */
    admittedParentSessionTargetsV1?: ActionResolvedSessionTargetsV1;
    /** Existing host Account admission, independent of a selected Machine. */
    actionAccountLifetime?: ServerAccountScopeLifetime;
    /** UI-owned trigger location for input selection requested by a local Action. */
    actionInputAnchor?: PopoverAnchor;
    /** Existing host-admitted role selection; never supplied by a public Action operand. */
    connectedAccountPurposeBinding?: ConnectedAccountInvocationPurposeBinding;
    managedBootstrapCredential?: import('@happier-dev/protocol/actions/executor/types').ManagedBootstrapCredentialInvocationBinding;
    /** Trusted mounted renderer activity, carried only by this finite request. */
    activeMountedUi?: true;
    onHeld?: PluginUiActionExecutionOptions['onHeld'];
    mountedDepartureSignal?: AbortSignal;
    /** The native selection outlives its finite Action and owns the shared detail snapshot. */
    mountedSelectionSignal?: AbortSignal;
    /** The installed web bridge admitted this finite request from the active guest. */
    activeHostedWebUi?: true;
    /** Decided once by the first pass. Action review resumes this request under the plugin's own context. */
    admittedDirectMountedUi?: boolean;
    /** Host-owned dynamic Resource identity, never a mounted surface or Action. */
    resourceCaller?: Readonly<{
        pluginId: string;
        serverId: string;
        contributionLocalId: string;
        occurrenceId: string;
        sourceCustody: PluginSourceCustodyV1;
        pluginVersion?: string;
        sessionId?: string;
    }>;
    requiredReadOnly?: true;
    /** Host source reads may execute only a contribution declared safe. */
    requiredDangerLevel?: 'safe';
    readObservation?: Readonly<{
        invalidate(): void;
        retire?(): void;
        watchResult?(failure: string | null): void;
        accept(subscription: import('@happier-dev/plugin-sdk').Disposable): void;
    }>;
    /** Host-only placement for an effect already owned by a mounted Account client. */
    admissionOnly?: true;
    /** Host-local spoken intent; the shared Action front door decides authority. */
    spokenActionRequest?: PluginSurfaceSpokenActionRequest;
    /** Exact host request identity for Action approval custody and daemon operation observation. */
    actionRequestId?: string;
    /**
     * The one admission moment for host-side Action-operation presentation.
     *
     * Invoked at most once, synchronously, after every local refusal gate and
     * immediately before the daemon transport, with the exact admitted
     * operation declaration. A caller that presents an operation registers
     * here rather than guessing from its own projection read, so a refused
     * launch leaves nothing behind and a synchronous operation snapshot cannot
     * arrive before its presentation custody exists.
     */
    onDaemonActionOperationAdmitted?: (operation: ActionOperationDeclarationV1, requestId: string) => void;
    /**
     * The mounted plugin owning the request (host-stamped, never author-supplied).
     * Direct host presentation deliberately has no plugin caller.
     */
    callerPluginId?: string;
    /** The declaring surface contribution, stamped from the mounted context. */
    callerContributionLocalId?: string;
    /**
     * Exact producer-owned mounted binding for a plugin invocation. Absent is
     * a deliberate host-presentation origin, but a declared caller contribution
     * without this binding fails closed.
    */
    callerBinding?: PluginSurfaceActionMountedBinding;
    /** Whose computer the mounted page comes from. Absent counts as another person's. */
    callerPageOrigin?: PluginSurfacePageOrigin;
    /** Producer-owned custody of the exact mounted caller, including deferred host approvals. */
    callerSourceCustody?: PluginSourceCustodyV1;
    /** Admitted target-operation source; independent of the mounted caller's source. */
    targetSourceCustody?: PluginSourceCustodyV1;
    action: PluginUiMountedActionReferenceV1;
    input?: PluginUiJsonValueV1;
    sessionAddress?: ActionSessionAddressV1;
    hostAction?: PluginSurfaceHostActionBinding;
    contributedAction?: PluginSurfaceContributedActionBinding;
    /** Exact client-side projection/lifecycle binding; never a daemon fallback. */
    clientAction?: PluginSurfaceClientActionBinding;
    /**
     * A mounted surface's own confirmation presenter (its requester and
     * retirement). Absent, the dispatcher presents the same app-shell
     * confirmation for the Action itself. Either way the dispatcher alone
     * decides whether the person is asked, for both execution placements.
     */
    requestCurrentIntent?: PluginSurfaceActionCurrentIntentPresenter;
    /** Admitted UI projection; resolves the author's confirmation wording. */
    pluginUiProjection?: PluginUiProjectionModel | null;
    /** Current Account publication for an unpinned Action that joins startup. */
    readPluginUiProjection?: () => PluginUiProjectionModel | null;
    /** UI is the default; Voice supplies its own canonical invoking surface. */
    invocationSurface?: PluginSurfaceActionInvocationSurface;
    /** Host-private root origin, retained across autonomous plugin continuations. */
    originSurface?: Exclude<PluginSurfaceActionInvocationSurface, 'plugin'>;
    /**
     * The current raw V2 Action projection. Target selection belongs to this
     * producer-owned descriptor, never to a daemon binding or caller-local
     * availability predicate.
     */
    resolveContributedAction?: PluginSurfaceContributedActionDescriptorResolver;
    /** Wait for the exact Account client declaration acquired before this invocation. */
    settleAcquiredAccountClientAction?: (action: PluginUiActionProjection) => Promise<void>;
    /** A cancellable host read can wait for the initial Account catalogue and Machine inventory. */
    waitForAccountReadiness?: true;
    /** Exact source retained by an admitted targeted-operation handle, never author supplied. */
    expectedContributorOccurrenceId?: string;
    /**
     * Exact present-user host intent. Mounted provenance is derived here from
     * the bound controller's private caller binding; a host control cannot
     * publish or manufacture that third union arm.
     */
    invocation?: PluginSurfaceUnMountedActionInvocation;
    /** Connection-owner fact for native declaration discovery, independent of Action eligibility. */
    isMachineAvailable?: () => boolean;
    /** Daemon Action eligibility, including the mount's projection and origin admission. */
    isContributedActionAvailable?: () => boolean;
    /** Reuse the mounted facade's connection settlement before a daemon invocation. */
    settleContributedAction?: PluginSurfaceContributedActionSettlement;
    machineAvailability?: ActionExecutionOptions['machineAvailability'];
    /** Exact local refusal phase; never inherited by an entered caller's nested Action. */
    onPreInvocationUnavailable?: () => void;
    /** Host-private admission notification: finite work no longer borrows its presenting command's lifetime. */
    onInvocationAdmitted?: () => void;
    signal?: AbortSignal;
    isCurrent?: () => boolean;
    /** Exact target-scoped admission handle retained host-private after form selection. */
    targetedOperation?: PluginUiTargetedContributionOperationV1;
    /** Complete host-selected settlement paired with `targetedOperation`. */
    selectedActionInput?: Extract<
        PluginUiSelectActionInputResultV1,
        Readonly<{ kind: 'submitted' }>
    >;
}>;

type PluginSurfaceActionDispatchFailure = Extract<
    PluginSurfaceActionDispatchOutcome,
    Readonly<{ ok: false }>
>;

type SettledPluginAccountExecution = Extract<PluginAccountExecutionAdmission, { kind: 'available' }>;

type PluginSurfaceContributedActionSettlement = (
    identity: PluginContributionIdentityV1,
    options: Readonly<{ signal?: AbortSignal; requestId?: string; placement: 'daemon' | 'client' | 'account'; expectedAction?: PluginUiActionProjection;
        machineAvailability?: ActionExecutionOptions['machineAvailability'] }>,
) => Promise<Readonly<{ ok: true; binding: PluginSurfaceContributedActionBinding | undefined }> | PluginSurfaceActionDispatchFailure>;

/** Occurrence custody supplied by an exact target or a mounted Machine caller. */
export function isPluginSurfaceClientActionOccurrencePinned(input: Pick<DispatchPluginSurfaceActionInput,
    'expectedContributorOccurrenceId' | 'hostAction' | 'callerBinding' | 'invocation' | 'resourceCaller' | 'contributedAction'>): boolean {
    const caller = input.callerBinding ?? (input.invocation?.kind === 'clientPluginAction'
        ? input.invocation.clientActionBinding : input.resourceCaller);
    return input.expectedContributorOccurrenceId !== undefined
        || input.hostAction?.context?.externalActionTarget?.kind === 'machine'
        || (caller ? caller.pluginVersion === undefined : input.contributedAction !== undefined);
}

function readActionOriginSurface(input: DispatchPluginSurfaceActionInput) {
    const surface = input.invocationSurface ?? 'ui';
    return input.originSurface ?? (surface === 'plugin' ? null : surface);
}

/** A daemon refusal withdraws the old projection, never replays its Action. */
function staleDaemonProjectionFailure(
    code: string,
    scope: MachineContributionRegistryProjectionScope,
    revision: number,
    accountLifetime?: ServerAccountScopeLifetime | null,
    preInvocation = false,
): PluginSurfaceActionDispatchFailure | null {
    if (code !== 'plugin_generation_stale'
        && code !== 'plugin_occurrence_stale'
        && code !== 'plugin_action_generation_retired') return null;
    // A concurrent refusal or reconnect may already have requested the new
    // projection. Keep recovery with that existing currentness observation.
    if ((accountLifetime === undefined || accountLifetime?.isCurrent() === true)
        && getMachineContributionRegistryProjectionRevision(scope) === revision) {
        publishMachineContributionRegistryProjectionInvalidation(scope, 'authority');
    }
    const author = { message: resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: code }).body };
    return preInvocation ? preInvocationFailure('stale_surface', code, author) : failure('stale_surface', code, author);
}

function readString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

type MountedPluginActionCaller = Readonly<{
    pluginId: string;
    contributionLocalId: string;
    occurrenceId: string;
    materialization?: ReturnType<typeof PluginMachineMaterializationRefV1Schema.parse>;
    mountedBinding: PluginSurfaceActionMountedBinding;
}>;

/**
 * One UI-side gate for every plugin Action edge. The binding is producer-owned
 * mount metadata, not raw caller JSON; the daemon independently revalidates it
 * before deriving invocation authority.
 */
function resolveMountedPluginActionCaller(
    input: DispatchPluginSurfaceActionInput,
): MountedPluginActionCaller | null {
    const pluginId = readString(input.callerPluginId);
    const contributionLocalId = readString(input.callerContributionLocalId);
    const mountedBinding = input.callerBinding;
    if (!pluginId || !contributionLocalId || !mountedBinding) return null;
    const occurrenceId = readString(mountedBinding.occurrenceId);
    const materialization = mountedBinding.materializationRef === undefined
        ? null
        : PluginMachineMaterializationRefV1Schema.safeParse(mountedBinding.materializationRef);
    if (
        !occurrenceId
        || mountedBinding.pluginId !== pluginId
        || mountedBinding.contributionLocalId !== contributionLocalId
        || (materialization !== null && !materialization.success)
        || (materialization?.success === true && materialization.data.pluginId !== pluginId)
        || (
            input.contributedAction !== undefined
            && materialization?.success === true
            && materialization.data.machineId !== input.contributedAction.machineId
        )
    ) {
        return null;
    }
    return Object.freeze({
        pluginId,
        contributionLocalId,
        occurrenceId,
        ...(materialization?.success === true ? { materialization: materialization.data } : {}),
        mountedBinding,
    });
}

/** The only currentness/cancellation decision in the plugin-surface action path. */
function preflightFailure(
    input: DispatchPluginSurfaceActionInput,
): PluginSurfaceActionDispatchOutcome | null {
    if (input.signal?.aborted) return preInvocationFailure('unavailable', 'plugin_ui_invocation_aborted');
    if (input.isCurrent && !input.isCurrent()) {
        return preInvocationFailure('stale_surface', 'plugin_ui_generation_retired');
    }
    return null;
}

function resolveContributedActionIdentity(input: DispatchPluginSurfaceActionInput) {
    if (input.callerPluginId !== undefined) {
        return normalizePluginUiMountedContributedActionReferenceV1({
            callerPluginId: input.callerPluginId,
            action: input.action,
        });
    }

    // The mounted-action normalizer rightly requires a caller for a bare local
    // id. A catalog/whole-message host presents only an exact target identity
    // and has no plugin caller to authenticate or manufacture.
    const directHostReference = PluginUiQualifiedActionReferenceV1Schema.safeParse(input.action);
    return directHostReference.success ? directHostReference.data : null;
}

/** Waiting and dispatch retain the same addressed execution, not descriptor allocation identity. */
export function arePluginSurfaceContributedActionExecutionsEqual(
    expected: PluginUiActionProjection,
    current: PluginUiActionProjection | null | undefined,
): boolean {
    return resolvePluginUiExecutionDeclaration(expected, { current: current ?? null }) !== null;
}

type ClientContributedActionSelection = Readonly<{
    action: PluginUiActionProjection;
    authorization: NonNullable<PluginUiActionProjection['authorization']>;
    binding: PluginSurfaceClientActionBinding;
    registration: PluginUiClientExecutableRegistration;
    /** Opaque generic-registration value, narrowed at the public SDK boundary. */
    handler: PluginClientActionHandler | PluginAccountActionHandler;
    pluginVersion: string;
    isCurrent: () => boolean;
}>;

/** Account Actions and live contribution callbacks share the same portable context. */
export function createPluginSurfaceAccountActionContext(
    input: Omit<PluginAccountActionContext, 'invokedAtMs'>,
): PluginAccountActionContext {
    return { ...input, invokedAtMs: Date.now() };
}

function clientActionInvocation(selection: ClientContributedActionSelection, projection: PluginUiProjectionModel | null | undefined): Extract<
    DaemonPluginStructuredMessageActionInvocationV1, { kind: 'clientPluginAction' }
> {
    const { action, registration } = selection;
    const { executionOrigin, occurrenceId } = registration;
    const accountOrigin = readPluginUiAccountExecutableOrigin(action);
    let sourceCustody: PluginSourceCustodyV1 | undefined = accountOrigin?.sourceCustody;
    if (!accountOrigin && executionOrigin) {
        if ('sourceRef' in executionOrigin) {
            sourceCustody = executionOrigin.sourceRef.sourceCustody;
        } else {
            const supply = readPluginUiContributionSupplies(action).find(candidate => candidate.occurrenceId === occurrenceId
                && candidate.executionOrigin && arePluginMachineExecutionOriginsEqual(candidate.executionOrigin, executionOrigin));
            const installed = projection?.installedPackagesById[action.pluginId];
            // A scoped Machine projection can carry the same facts on its installed package.
            // Bind to the registering occurrence and origin, even when other Machines supply this Action.
            sourceCustody = supply?.sourceCustody ?? (installed?.occurrenceId === occurrenceId && installed.executionOrigin
                && arePluginMachineExecutionOriginsEqual(installed.executionOrigin, executionOrigin) ? installed.sourceCustody : undefined);
        }
    }
    return {
        kind: 'clientPluginAction',
        clientActionBinding: {
            pluginId: registration.contribution.pluginId,
            contributionLocalId: registration.contribution.localId,
            occurrenceId,
            ...(sourceCustody === undefined ? {} : { sourceCustody }),
            ...(accountOrigin ? { pluginVersion: selection.pluginVersion } : {}),
            // Source-backed development occurrences have no materialization.
            ...(executionOrigin && 'materializationRef' in executionOrigin ? { materializationRef: executionOrigin.materializationRef } : {}),
        },
    };
}

/**
 * Admits one Action from the producer-owned executable index. The selected
 * registration and Account lifetime own its cancellation; policy and declaration
 * changes apply to the next admission.
 */
function resolveClientContributedActionSelection(
    input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1,
    expectedAction: PluginUiActionProjection,
): ClientContributedActionSelection | null {
    const binding = input.clientAction;
    if (
        !binding
    ) {
        return null;
    }
    const action = resolveProjectedContributedAction(input, identity);
    if (
        !arePluginSurfaceContributedActionExecutionsEqual(expectedAction, action)
        || !action
        || action.execution.target === 'daemon'
        || !action.authorization
    ) {
        return null;
    }
    const platform = resolvePluginUiClientExecutablePlatform();
    const resolvedRegistration = resolvePluginUiClientActionRegistration({
        action,
        platform,
    });
    if (!resolvedRegistration) return null;
    const { registration, handler, pluginVersion, authorization } = resolvedRegistration;
    const isCurrent = (): boolean => {
        if (input.isCurrent?.() === false) return false;
        if (!registration.lifecycle.isCurrent() || registration.lifecycle.signal.aborted) return false;
        if (registration.accountLifetime?.isCurrent() === false) return false;
        return true;
    };
    return isCurrent()
        ? Object.freeze({ action, authorization, binding, registration, handler, pluginVersion, isCurrent })
        : null;
}

function clientActionOpenSurface(
    selection: ClientContributedActionSelection,
    invocationSignal: AbortSignal,
): PluginUiHostApi['openSurface'] {
    return async (view: PluginReference, actionInput, options): Promise<void> => {
        if (!selection.isCurrent()) {
            throw new PluginError({ code: 'plugin_action_generation_retired' });
        }
        if (invocationSignal.aborted || options?.signal?.aborted) {
            throw new PluginError({ code: 'plugin_action_aborted' });
        }
        const openSurface = selection.binding.openSurface;
        if (!openSurface) {
            throw new PluginError({ code: 'plugin_surface_open_unavailable' });
        }
        // The shared identity owner only qualifies this bare reference. It
        // adapts the Action capability to the incumbent navigation owner; it
        // does not resolve a route or create a second surface owner.
        const destination = qualifyPluginContributionReferenceV1(
            view,
            selection.action.pluginId,
        );
        const outcome = await openSurface({
            destination,
            ...(actionInput === undefined ? {} : { input: actionInput }),
            ...(options?.subPath === undefined ? {} : { subPath: options.subPath }),
            ...(options?.instanceKey === undefined ? {} : { instanceKey: options.instanceKey }),
        });
        if (!outcome.ok) {
            throw new PluginError({ code: outcome.reason });
        }
    };
}

function nestedClientHostAction(
    binding: DispatchPluginSurfaceActionInput['hostAction'],
    hostActionChild: boolean,
    expectedAccountId?: string,
): DispatchPluginSurfaceActionInput['hostAction'] {
    if (!binding) return undefined;
    const { actionAutomationAdmission: _parentAutomation, prepareAdmittedExecutionOrigin: _parentExecutionOrigin,
        mountedWriteApprovalIsCurrent: _parentMountApproval,
        ...context } = binding.context ?? {};
    return { ...binding, context: { ...context,
        actionRequestId: randomUUID(),
        sessionTargetsV1: undefined,
        expectedSessionAddress: undefined,
        localAccountSessionReadSet: undefined,
        // Only host Action children consume the host's review. Contributed
        // calls keep their own Plugin caller and ordinary approval path.
        hostReviewedChild: hostActionChild ? context.hostReviewedChild : undefined,
        ...(expectedAccountId !== undefined && context.expectedAccountId === undefined
            ? { expectedAccountId } : {}),
        requestContributedActionCurrentIntent: undefined,
        contributedActionInvocation: undefined,
    } };
}

function clientActionExecuteAction(
    input: DispatchPluginSurfaceActionInput,
    selection: ClientContributedActionSelection,
    invocationSignal: AbortSignal,
    selectedInputs: ReturnType<typeof createSelectedActionInputCustody>,
    selectedExecutionTarget: () => Readonly<{ machineId: string; serverId?: string }> | undefined,
): PluginUiHostApi['executeAction'] {
    // Dynamic dispatch validates each selected Action's input schema; the SDK
    // generic result relationship is restored at this host boundary.
    return (async (action: PluginReference, actionInput?: PluginUiJsonValueV1, options?: PluginUiActionExecutionOptions) => {
        if (!selection.isCurrent()) {
            throw new PluginError({ code: 'plugin_action_generation_retired' });
        }
        const sourceLifetime = options?.sessionAddress === undefined ? undefined : selection.registration.accountLifetime;
        const sourceCancellation = new AbortController();
        const sourceRetirement = sourceLifetime?.onRetire(() => sourceCancellation.abort());
        if (sourceLifetime?.isCurrent() === false) sourceCancellation.abort();
        const cancellation = mergeAbortSignals([invocationSignal, options?.signal,
            ...(sourceLifetime ? [sourceCancellation.signal] : [])]);
        try {
            const consume = (options as (PluginUiActionExecutionOptions & Readonly<{ consumeSelectedActionInput?: unknown }>) | undefined)
                ?.consumeSelectedActionInput === true;
            const custody = selectedInputs.settle(action, options?.selectedActionInput, consume);
            if (!custody.ok) throw new PluginError({ code: 'plugin_surface_targeted_selection_invalid' });
            const selected = custody.selected;
            // Activation already bound this exact transport authority. The
            // outer adapter may supply a transport implementation, never the
            // machine/generation of a different ambient projection.
            const registeredAuthority = selection.registration.authority;
            const authority = registeredAuthority && 'machineId' in registeredAuthority ? registeredAuthority : selectedExecutionTarget();
            const placement = selection.action.execution;
            const prepare = placement.target === 'account' ? placement.agentInvokingUi?.preparation : undefined;
            const operation = selected?.carrier.operation;
            const admittedDaemonChild = prepare && operation && input.invocationSurface === 'agent'
                && operation.role === prepare.role && operation.point.pointId === prepare.point.pointId
                && operation.point.protocol.id === prepare.point.protocol.id
                && operation.point.protocol.version === prepare.point.protocol.version
                ? { source: 'selectedPreparation' as const, execute: input.hostAction?.context?.executeOrdinaryChildAction ?? null } : undefined;
            const execute = selection.binding.execute ?? input.contributedAction?.execute;
            const contributedAction = authority ? {
                ...input.contributedAction,
                machineId: authority.machineId,
                serverId: authority.serverId,
                ...(selection.binding.sessionId ? { sessionId: selection.binding.sessionId } : {}),
                ...(execute ? { execute } : {}),
            } : input.contributedAction;
            const invocation = clientActionInvocation(selection, input.pluginUiProjection);
            const hostAction = nestedClientHostAction(input.hostAction,
                typeof action === 'string' && PluginInvocableActionIdSchema.safeParse(action).success,
                sourceLifetime?.scope.accountId);
            const outcome = await dispatchPluginSurfaceAction({
                actionRequestId: hostAction?.context?.actionRequestId ?? randomUUID(),
                onDaemonActionOperationAdmitted: input.onDaemonActionOperationAdmitted,
                callerPluginId: selection.action.pluginId,
                ...(options?.sessionAddress !== undefined && input.hostAction?.context?.sessionTargetsV1
                    ? { admittedParentSessionTargetsV1: input.hostAction.context.sessionTargetsV1 } : {}),
                ...(selection.registration.accountLifetime ? { actionAccountLifetime: selection.registration.accountLifetime } : {}),
                ...(selected ? {
                    callerSourceCustody: invocation.clientActionBinding.sourceCustody,
                    targetSourceCustody: selected.carrier.result.selection.target.sourceCustody,
                    targetedOperation: selected.carrier.operation,
                    selectedActionInput: selected.carrier.result,
                } : {}),
                ...(admittedDaemonChild === undefined ? {} : { admittedDaemonChild }),
                action,
                ...(input[claimPressedSessionSend]
                    ? { [claimPressedSessionSend]: input[claimPressedSessionSend] } : {}),
                [startedByPersonPress]: input[startedByPersonPress],
                ...(actionInput === undefined ? {} : { input: actionInput }),
                ...(options?.sessionAddress === undefined ? {} : { sessionAddress: options.sessionAddress }),
                ...(hostAction === undefined ? {} : { hostAction }),
                ...(contributedAction === undefined ? {} : { contributedAction }),
                clientAction: selection.binding,
                ...(input.resolveContributedAction === undefined
                    ? {}
                    : { resolveContributedAction: input.resolveContributedAction }),
                invocationSurface: input.invocationSurface ?? 'ui',
                ...(input.originSurface ? { originSurface: input.originSurface } : {}),
                invocation,
                signal: cancellation.signal,
                isCurrent: selection.isCurrent,
            });
            if (!outcome.ok) throw pluginActionDispatchFailureError(outcome);
            return outcome.result;
        } finally {
            sourceRetirement?.dispose();
            cancellation.dispose();
        }
    }) as PluginUiHostApi['executeAction'];
}

function createClientActionUi(
    input: DispatchPluginSurfaceActionInput,
    selection: ClientContributedActionSelection,
    signal: AbortSignal,
    accountContext?: (options?: Parameters<PluginClientActionUi['context']>[0],
        machine?: Readonly<{ machineId: string; serverId?: string }>) => ReturnType<PluginClientActionUi['context']>,
) {
    const selectedInputs = createSelectedActionInputCustody();
    const registeredAuthority = selection.registration.authority;
    const initialAuthority = registeredAuthority && 'machineId' in registeredAuthority ? registeredAuthority
        : accountContext ? input.contributedAction : undefined;
    let authority: Readonly<{ machineId: string; serverId?: string }> | undefined =
        initialAuthority ? { machineId: initialAuthority.machineId, serverId: initialAuthority.serverId ?? undefined } : undefined;
    const accountLifetime = selection.registration.accountLifetime;
    const resolvedSessionTargets = input.hostAction?.context?.sessionTargetsV1;
    const hasSessionScope = () => !!accountLifetime && (!resolvedSessionTargets
        || resolvedSessionTargets.targets.every(target => areServerProfileIdentifiersEquivalent(
            target.serverId, accountLifetime.scope.serverId,
        )));
    const executeAction = clientActionExecuteAction(input, selection, signal, selectedInputs, () => authority);
    const isCurrent = () => selection.isCurrent() && !signal.aborted;
    const sessionReader = accountLifetime ? createPluginSurfaceSessionHandlers({
        accountScope: accountLifetime.scope, accountLifetime, isCurrent,
        // This invocation exposes snapshots only; it establishes no watches.
        deliver: () => {},
    }) : null;
    function assertCurrent() {
        if (!selection.isCurrent()) throw new PluginError({ code: 'plugin_action_generation_retired' });
        if (signal.aborted) throw new PluginError({ code: 'plugin_action_aborted' });
    }
    const context: PluginClientActionUi['context'] = async (options) => {
        assertCurrent();
        if (accountContext) return await accountContext(options, authority);
        if (!authority || !accountLifetime) return { targetedContributions: null,
            ...(accountLifetime ? { accountScope: accountLifetime.scope } : {}) };
        const cancellation = mergeAbortSignals([signal, options?.signal]);
        try {
            const result = await machinePluginUiTargetedContributionsRead(authority.machineId, {
                serverId: authority.serverId,
                pluginId: selection.action.pluginId,
                accountLifetime,
                signal: cancellation.signal,
            });
            assertCurrent();
            if (!result.supported) throw new PluginError({ code: 'plugin_action_target_context_unavailable' });
            if (result.targetedContributions.target.occurrenceId !== selection.registration.occurrenceId) {
                throw new PluginError({ code: 'plugin_action_generation_retired' });
            }
            return { targetedContributions: result.targetedContributions, accountScope: accountLifetime.scope };
        } finally {
            cancellation.dispose();
        }
    };
    const ui: PluginClientActionUi = {
        version: () => ({
            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
            wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
            methods: ['context', 'executeAction', 'selectActionInput',
                ...(accountLifetime ? ['openNewSession' as const] : []),
                ...(accountLifetime ? ['readSession' as const, 'revealSessionInput' as const, 'readComposer' as const, 'applyComposer' as const, 'openAutomationEvent' as const] : []),
                ...(selection.binding.openSurface ? ['openSurface' as const] : [])],
        }),
        context,
        readSession: async (sessionId, options) => {
            assertCurrent();
            if (!sessionReader || !hasSessionScope()) throw new PluginError({ code: 'plugin_action_session_read_unavailable' });
            const cancellation = mergeAbortSignals([signal, options?.signal]);
            try {
                const result = await sessionReader.readSession(sessionId, {
                    signal: cancellation.signal,
                    includeActivity: options?.includeActivity,
                    includeArchivedStop: options?.includeArchivedStop,
                    taskClaimRunIds: options?.taskClaimRunIds,
                    includeWaitingAnswer: options?.includeWaitingAnswer,
                });
                const failure = readPluginSurfaceHostApiErrorPayload(result);
                if (failure) throw new PluginError(createPluginSurfaceHostApiPluginErrorData(failure.code, failure.diagnostics, failure.message, failure));
                assertCurrent();
                return result === null ? null : PluginUiSessionStateV1Schema.parse(result);
            } finally { cancellation.dispose(); }
        },
        readComposer: async (ref, options) => {
            assertCurrent();
            if (options?.signal?.aborted) throw new PluginError({ code: 'plugin_action_aborted' });
            const parsed = ComposerRefV1Schema.parse(ref);
            if (!accountLifetime || !hasSessionScope()) return { status: 'unavailable', reason: 'scopeClosed' };
            if (parsed.kind === 'session' && options?.presentSession && readActionOriginSurface(input) === 'ui') {
                const cancellation = mergeAbortSignals([signal, options.signal]);
                try {
                    const { snapshot } = await readOrPresentSessionHandoffComposer({
                        scope: accountLifetime.scope, sessionId: parsed.sessionId, mayPresent: true,
                        needsAttachmentComposition: options.presentSession.needsAttachmentComposition,
                        signal: cancellation.signal,
                    });
                    assertCurrent();
                    return snapshot ? { status: 'ready', snapshot } : { status: 'unavailable', reason: 'scopeClosed' };
                } finally { cancellation.dispose(); }
            }
            const snapshot = readMountedComposerPresentationSnapshot({ ref: parsed, scope: accountLifetime.scope });
            return snapshot ? { status: 'ready', snapshot } : { status: 'unavailable', reason: 'scopeClosed' };
        },
        applyComposer: async (ref, transaction, options) => {
            assertCurrent();
            if (options?.signal?.aborted) throw new PluginError({ code: 'plugin_action_aborted' });
            const parsedRef = ComposerRefV1Schema.parse(ref);
            const parsedTransaction = ComposerTransactionV1Schema.parse(transaction);
            if (!accountLifetime || !hasSessionScope() || !readMountedComposerPresentationSnapshot({ ref: parsedRef, scope: accountLifetime.scope })) {
                return { status: 'composerUnavailable' };
            }
            const composition = readMountedComposerAttachmentComposition({ ref: parsedRef, scope: accountLifetime.scope });
            const composerAttachmentsById = composition?.composerAttachmentsById ?? {};
            const attachmentEntry = Object.values(composerAttachmentsById)
                .find(entry => entry.identity.pluginId === selection.action.pluginId);
            const applier = createComposerPresentationTransactionApplier({
                composerAttachmentsById,
                ...(composition?.localize ? { localize: composition.localize } : {}),
                scope: accountLifetime.scope,
                ...(parsedRef.kind === 'session' ? { sessionAddress: {
                    serverId: accountLifetime.scope.serverId, sessionId: parsedRef.sessionId,
                } } : {}),
            });
            const cancellation = mergeAbortSignals([signal, options?.signal]);
            try {
                return await applier.applyWithAttachmentCustody({
                    ref: parsedRef, transaction: parsedTransaction,
                    admittedContributor: attachmentEntry ? {
                        identity: { pluginId: selection.action.pluginId, localId: selection.action.id },
                        occurrenceId: attachmentEntry.occurrenceId,
                    } : null,
                    signal: cancellation.signal, isCurrent,
                });
            } finally { cancellation.dispose(); }
        },
        selectActionInput: async (request, options) => {
            assertCurrent();
            const parsed = PluginUiSelectActionInputRequestV1Schema.safeParse(request);
            if (!parsed.success) {
                const refusal = describePluginUiSelectActionInputRefusalV1(parsed.error.issues, randomUUID());
                throw new PluginError(createPluginSurfaceHostApiPluginErrorData(refusal.code, [], undefined, refusal));
            }
            const cancellation = mergeAbortSignals([signal, options?.signal]);
            try {
                const targeted = 'operation' in parsed.data ? await context({ signal: cancellation.signal }) : null;
                // The Account reference names a declared role. Once a Machine is
                // selected, the canonical declaration merge supplies that role's
                // process-local occurrence rather than its portable Account id.
                const requestedOperation = 'operation' in parsed.data ? parsed.data.operation : undefined;
                const operation = requestedOperation && accountContext && authority && targeted?.targetedContributions
                    ? selectPluginUiTargetedContributionOperationV1(targeted.targetedContributions, {
                        pointId: requestedOperation.point.pointId, protocol: requestedOperation.point.protocol,
                        contributor: requestedOperation.contributor, role: requestedOperation.role,
                    }) : requestedOperation;
                if (requestedOperation && (!operation || operation.action.pluginId !== requestedOperation.action.pluginId
                    || operation.action.localId !== requestedOperation.action.localId)) {
                    throw new PluginError(createPluginSurfaceHostApiPluginErrorData('stale_surface', ['action_retired']));
                }
                const selectionRequest = 'operation' in parsed.data && operation ? { ...parsed.data, operation } : parsed.data;
                const accountDeclarations = 'operation' in parsed.data && accountContext && accountLifetime
                    ? readPluginAccountAvailability(accountLifetime.scope).readAccountUiProjection() : null;
                const accountProjection = 'operation' in parsed.data && accountDeclarations?.actionsById[
                    buildQualifiedPluginContributionKey(parsed.data.operation.action)] ? accountDeclarations : null;
                const projection = 'operation' in parsed.data && !accountProjection && authority && accountLifetime
                    ? await loadDaemonMergedProjectionCacheEntry({ machineId: authority.machineId,
                        serverId: authority.serverId, accountLifetime, signal: cancellation.signal, reuseFreshReady: false,
                        sections: ['actionsById', 'familiesById.inputTypes', 'familiesById.pluginUi',
                            'familiesById.connectedAccounts', 'resourcesById'],
                    })
                    : null;
                assertCurrent();
                if ('operation' in parsed.data && !accountProjection && projection?.kind !== 'ready') {
                    const cause = projection?.kind === 'error' ? projection.reason
                        : projection?.kind === 'unsupported' ? 'daemon_projection_unsupported' : 'host_unavailable';
                    throw new PluginError(createPluginSurfaceHostApiPluginErrorData(
                        'plugin_action_input_selection_unavailable', [cause],
                    ));
                }
                const selectionInputs = accountProjection
                    ? { pluginUiProjection: accountProjection, pluginProjectionById: buildV2PluginProjectionById(accountProjection) }
                    : projection?.kind === 'ready' ? projection.inputs : null;
                const selectionProjection = selectionInputs?.pluginUiProjection ?? null;
                const select = createPluginActionInputSelector({
                    anchor: input.actionInputAnchor,
                    ...(selectionInputs ? {
                        pluginProjectionById: selectionInputs.pluginProjectionById,
                        pluginUiProjection: selectionProjection,
                    } : {}),
                    targetedContributions: targeted?.targetedContributions,
                    ...(selectionProjection ? { resolveContributedAction: createPluginUiProjectedActionResolver(selectionProjection.actionsById) } : {}),
                    host: {
                        machineId: authority?.machineId,
                        serverId: authority?.serverId ?? accountLifetime?.scope.serverId,
                        targetPluginId: selection.action.pluginId,
                        sessionId: selection.binding.sessionId,
                        accountLifetime,
                        signal: cancellation.signal,
                        isCurrent,
                    },
                    isCurrent,
                });
                const result = await select(selectionRequest, { signal: cancellation.signal });
                const failure = readPluginSurfaceHostApiErrorPayload(result);
                if (failure) throw new PluginError(createPluginSurfaceHostApiPluginErrorData(failure.code, failure.diagnostics, failure.message, failure));
                const selected = PluginUiSelectActionInputResultV1Schema.safeParse(result);
                if (!selected.success) throw new PluginError({ code: 'plugin_action_input_selection_invalid' });
                // Account Actions have no mounted Machine. The host picker's result
                // supplies the target for the subsequent selection and execution.
                if (accountContext && selected.data.kind === 'sessionPlacement') {
                    authority = { machineId: selected.data.candidate.machineId, serverId: selected.data.candidate.serverId };
                } else if (accountContext && selected.data.kind === 'serverStartDraft') {
                    authority = selected.data.draft.executionTarget;
                }
                if (selected.data.kind === 'submitted' && operation && requestedOperation) {
                    selectedInputs.retain(operation, selected.data, options?.signal, requestedOperation);
                }
                return selected.data;
            } finally {
                cancellation.dispose();
            }
        },
        executeAction,
        openSurface: clientActionOpenSurface(selection, signal),
        openAutomationEvent: async (request, options) => {
            assertCurrent();
            if (!accountLifetime) throw new PluginError({ code: 'plugin_action_automation_event_unavailable' });
            const open = createPluginOpenAutomationEventHandler({ accountLifetime, lifetimeSignal: signal, isCurrent });
            const result = await open(request, options);
            const failure = readPluginSurfaceHostApiErrorPayload(result);
            if (failure) throw new PluginError(createPluginSurfaceHostApiPluginErrorData(failure.code, failure.diagnostics, failure.message, failure));
        },
        revealSessionInput: async (request, options) => {
            assertCurrent();
            if (!accountLifetime) throw new PluginError({ code: 'unavailable' });
            const reveal = createPluginRevealSessionInputHandler({ accountLifetime, lifetimeSignal: signal, isCurrent });
            const result = await reveal(request, options);
            const failure = readPluginSurfaceHostApiErrorPayload(result);
            if (failure) throw new PluginError(createPluginSurfaceHostApiPluginErrorData(failure.code, failure.diagnostics, failure.message, failure));
        },
        openNewSession: async (request, options) => {
            assertCurrent();
            if (!accountLifetime) throw new PluginError({ code: 'plugin_action_new_session_unavailable' });
            const retained = options?.preparedReviewWorkspace === undefined ? undefined : selectedInputs.resolve(options.preparedReviewWorkspace);
            if (options?.preparedReviewWorkspace !== undefined && !retained) throw new PluginError({ code: 'plugin_surface_targeted_selection_invalid' });
            const openNewSession = createPluginOpenNewSessionHandler({
                pluginId: selection.registration.contribution.pluginId,
                contributionLocalId: selection.registration.contribution.localId,
                accountLifetime,
                lifetimeSignal: signal,
                isCurrent,
                ...(authority ? { executionTarget: { machineId: authority.machineId, serverId: authority.serverId ?? accountLifetime.scope.serverId } } : {}),
                executeSelectedOperation: async (payload, operationOptions) => {
                    const executionOptions = {
                        ...(operationOptions?.signal ? { signal: operationOptions.signal } : {}),
                        ...(retained ? { selectedActionInput: options?.preparedReviewWorkspace, consumeSelectedActionInput: true } : {}),
                    };
                    const executePrepared = clientActionExecuteAction({
                        ...input,
                        onDaemonActionOperationAdmitted: (_operation, requestId) => {
                            operationOptions?.onDaemonActionOperationAdmitted?.(requestId);
                        },
                    }, selection, signal, selectedInputs, () => authority);
                    return await executePrepared(payload.action, payload.input, executionOptions);
                },
            });
            const outcome = await openNewSession(request, {
                ...(options?.signal ? { signal: options.signal } : {}),
                ...(retained ? { targetedOperation: retained.carrier.operation, selectedActionInput: retained.carrier.result } : {}),
            });
            const failure = readPluginSurfaceHostApiErrorPayload(outcome);
            if (failure) throw new PluginError(createPluginSurfaceHostApiPluginErrorData(failure.code, failure.diagnostics, failure.message, failure));
        },
    };
    return { ui, dispose: () => { selectedInputs.dispose(); sessionReader?.dispose(); } };
}

function readClientActionCurrentUiContext(
    selection: ClientContributedActionSelection,
): CurrentUiContextSnapshotV1 | undefined {
    try {
        return selection.binding.currentUiContext?.() ?? undefined;
    } catch {
        return undefined;
    }
}

/**
 * Adapt the shared Action disposition to the contributed current-intent presenter.
 */
function requiresContributedActionCurrentIntent(
    identity: PluginContributionIdentityV1,
    invocationSurface: PluginSurfaceActionInvocationSurface,
    action: Pick<PluginUiActionProjection, 'dangerLevel' | 'confirmation' | 'confirmationWhen'>,
    normalizedInput?: unknown,
    invocationAuthority?: ActionRequiredAuthority,
    context?: ActionExecutorContext,
    environmentAdmission?: ActionEnvironmentApprovalScopeAdmissionV1,
    reviewRequired = false,
    declarationAuthority = invocationAuthority,
): boolean {
    try {
        // A button another person wrote asks where their Agent would be asked.
        const declarationDefault = context?.contentFromAnotherPerson === true
            ? pluginActionRequiresPresentUserIntent(action, 'agent', normalizedInput, 'account_automation')
            : pluginActionRequiresPresentUserIntent(action, invocationSurface, normalizedInput, declarationAuthority);
        const routing = resolveActionApprovalRouting({
            actionId: 'action.invoke',
            profileActionId: formatQualifiedPluginActionId(identity),
            spec: getActionSpec('action.invoke'),
            settings: context?.actionsSettings ?? resolveActionsSettingsV1FromState(getStorage().getState()),
            context: { ...context, surface: invocationSurface, authority: invocationAuthority },
            input: normalizedInput,
            defaultConfirmation: declarationDefault,
            defaultUiConfirmation: declarationDefault,
            approvalScope: environmentAdmission?.scope ?? undefined,
            ...(environmentAdmission?.targetApproval ? { targetApproval: environmentAdmission.targetApproval } : {}),
            reviewRequired,
        });
        return routing.required || routing.uiConfirmationRequired === true;
    } catch {
        // An unreadable settings snapshot cannot waive the person's decision.
        return true;
    }
}

function isContributedActionEnabled(
    identity: PluginContributionIdentityV1,
    surface: PluginSurfaceActionInvocationSurface,
    context?: ActionExecutorContext,
): boolean {
    return isActionEnabledByActionsSettings(
        formatQualifiedPluginActionId(identity),
        context?.actionsSettings ?? resolveActionsSettingsV1FromState(getStorage().getState()),
        { surface, callerSurface: context?.callerSurface },
    );
}

/** Names the Action, so the person's notice can lead to exactly that Action's setting. */
function contributedActionTurnedOffFailure(identity: PluginContributionIdentityV1) {
    return preInvocationFailure('denied', 'plugin_action_disabled', { details: { reason: 'plugin_action_disabled', actionId: formatQualifiedPluginActionId(identity) } });
}

function isDirectActiveMountedUi(
    input: DispatchPluginSurfaceActionInput,
    context: ActionExecutorContext | undefined,
): boolean {
    if (input.admittedDirectMountedUi !== undefined) return input.admittedDirectMountedUi;
    return (input.activeMountedUi === true || input.activeHostedWebUi === true)
        && (input.invocationSurface ?? 'ui') === 'ui'
        && readActionOriginSurface(input) === 'ui'
        && !input.resourceCaller && !input.invocation
        && isPresentUserHostInvocation({ ...context, surface: 'ui', authority: context?.authority ?? 'present_user' });
}

/** A press that the App may take as the person's yes, whichever way the page's call then goes. */
function isPressOnOwnComputersPage(input: DispatchPluginSurfaceActionInput, context: ActionExecutorContext | undefined): boolean {
    return isDirectActiveMountedUi(input, context)
        && isPluginPageFromOwnComputer(input.callerPageOrigin, input.actionAccountLifetime?.scope);
}

/** The person acts in this plugin's own active page, on whoever's computer. */
function isPluginsActivePage(
    input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1,
    context: ActionExecutorContext | undefined,
): boolean {
    return isDirectActiveMountedUi(input, context)
        && resolveMountedPluginActionCaller(input)?.pluginId === identity.pluginId;
}

/** The same page, on the person's own computer. */
function isOwnActivePage(
    input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1,
    context: ActionExecutorContext | undefined,
): boolean {
    return isPluginsActivePage(input, identity, context) && isPressOnOwnComputersPage(input, context);
}

/**
 * The person's press in this page stands for the decision this declaration asks for. An Action that
 * takes the present person's press takes it from any plugin's page in front (a source's settings page
 * adds itself to PRs & Issues); one that only a person may run takes it from its own plugin's page.
 */
function isPressedForAction(
    input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1,
    context: ActionExecutorContext | undefined,
    action: PluginUiActionProjection,
): boolean {
    if (action.personOnly === true) return isPluginsActivePage(input, identity, context);
    return action.confirmationWhen !== undefined && 'presentUserUi' in action.confirmationWhen
        && isDirectActiveMountedUi(input, context) && resolveMountedPluginActionCaller(input) !== null;
}

/** The same press, in a page from the person's own computer. */
function isActivePressedAction(
    input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1,
    context: ActionExecutorContext | undefined,
    action: PluginUiActionProjection,
): boolean {
    return isPressedForAction(input, identity, context, action) && isPressOnOwnComputersPage(input, context);
}

/**
 * The Action that the person pressed in this App calls this one. As on the Machine, this one's
 * own policy decides as the same press (docs/actions.md, owner 2026-11-15, option A).
 */
function continuesPersonPress(input: DispatchPluginSurfaceActionInput, action: PluginUiActionProjection): boolean {
    return input[startedByPersonPress] === true && !input.resourceCaller && action.personOnly !== true
        && action.confirmationWhen !== undefined && 'presentUserUi' in action.confirmationWhen;
}

async function captureOwnMountedDeclarationAuthority(
    serverId: string,
    mountScope: ServerAccountScope,
    signal?: AbortSignal,
) {
    const account = await captureLazyActionAccountContext(serverId, signal, undefined, mountScope);
    try {
        account.assertCurrent();
        return {
            account,
            authority: resolveInvocationAuthority({ credential: account.credentialAuthorityKind, surface: 'ui' }),
        };
    } catch (error) {
        account.dispose();
        throw error;
    }
}

async function contributedInvocationAuthority(
    input: DispatchPluginSurfaceActionInput,
    targetServerId?: string | null,
): Promise<ActionRequiredAuthority> {
    if (input.resourceCaller || input.invocation?.kind === 'clientPluginAction' || resolveMountedPluginActionCaller(input)) {
        return PLUGIN_ACTION_CALLER_AUTHORITY;
    }
    if (input.hostAction?.context?.authority) return input.hostAction.context.authority;
    return signedInInvocationAuthority(input, targetServerId);
}

/** What the signed-in Account on this Action's Home may decide itself on this surface. */
async function signedInInvocationAuthority(
    input: DispatchPluginSurfaceActionInput,
    targetServerId?: string | null,
): Promise<ActionRequiredAuthority> {
    const serverId = (targetServerId ?? input.contributedAction?.serverId ?? input.hostAction?.context?.serverId)?.trim();
    const surface = input.invocationSurface ?? 'ui';
    if (!serverId) return resolveInvocationAuthority({
        credential: getCurrentAuth()?.credentialAuthorityKind ?? 'none', surface,
    });
    try {
        const account = await captureLazyActionAccountContext(serverId, input.signal);
        try {
            account.assertCurrent();
            return resolveInvocationAuthority({ credential: account.credentialAuthorityKind, surface });
        } finally { account.dispose(); }
    } catch {
        // An unavailable target credential cannot inherit the focused Home's authority.
        return 'account_automation';
    }
}

/**
 * The one present-user confirmation presenter for a dispatch. A mounted
 * surface supplies its own; every other UI entry point gets the same app-shell
 * confirmation, requested on behalf of the Action itself.
 */
function resolveCurrentIntentPresenter(
    input: DispatchPluginSurfaceActionInput,
    projectedAction: PluginUiActionProjection,
    invocationSurface: PluginSurfaceActionInvocationSurface,
): PluginSurfaceActionCurrentIntentPresenter {
    return input.requestCurrentIntent ?? input.hostAction?.context?.requestContributedActionCurrentIntent ?? createPluginActionCurrentIntentHandler({
        requester: {
            pluginId: projectedAction.pluginId,
            contributionId: projectedAction.id,
            occurrenceId: projectedAction.occurrenceId,
            invocationId: `${invocationSurface}-action:${projectedAction.occurrenceId}`,
        },
        ...(input.signal ? { signal: input.signal } : {}),
        isCurrent: input.isCurrent ?? (() => true),
        pluginUiProjection: input.pluginUiProjection,
        accountScope: input.actionAccountLifetime?.scope,
        // The person pressed the button of the form they wrote it in.
        composedByPerson: isPresentedPluginSurfaceActionControl(input),
        fromAnotherPerson: input.hostAction?.context?.contentFromAnotherPerson === true,
    });
}

/** The person already decided on these operands in the Review their control was pressed in. */
function carriesAdmittedReview(input: DispatchPluginSurfaceActionInput): boolean {
    const context = input.hostAction?.context;
    return !input.admissionOnly && (readActionOriginSurface(input) ?? 'plugin') === 'ui' && context?.surface === 'ui'
        && isPresentUserHostInvocation(context)
        && readHostAdmittedReviewedParentV1(context.hostReviewedChild)?.actionId === ACTION_INVOKE_ACTION_ID_V1;
}

/**
 * Settles present-user intent for a daemon-target Action before its RPC. The
 * person is asked here, in the UI, exactly when the shared requirement rule
 * says so; the daemon admits the carried result and creates no approval
 * artifact. A decline or an unanswerable dialog sends nothing.
 */
async function settleDaemonActionPresentUserIntent(
    input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1,
    projectedAction: PluginUiActionProjection,
    settledInput: PluginUiJsonValueV1 | undefined,
    preparedInput?: Readonly<{ input: unknown }>,
    requestedByDaemon = false,
    /** The computer this call names. The page keeps its own, which decides whose page it is. */
    addressed?: Readonly<{ binding: PluginSurfaceContributedActionBinding; accountScope?: ServerAccountScope }>,
): Promise<Readonly<{
    ok: true;
    presentUserIntent?: 'confirmed';
    confirmedInvocation?: Readonly<{
        input: Readonly<{ action: PluginContributionIdentityV1; input?: unknown }>;
        inputDigest: string;
    }>;
}> | PluginSurfaceActionDispatchFailure> {
    // Match the daemon's physical-origin policy; nested plugin admission does
    // not waive the originating surface's current-intent requirement.
    const invocationSurface = readActionOriginSurface(input) ?? 'plugin';
    // A caller-owned writer (admission only) validates its own input; the ordinary
    // per-Action default reads those operands rather than a no-input fallback.
    let normalizedInput: unknown = preparedInput?.input ?? (input.admissionOnly ? settledInput : undefined);
    const hostContext = input.hostAction?.context;
    const isReviewedChild = carriesAdmittedReview(input);
    // The receiving daemon owns Environment admission. Skip Machine-RPC schema
    // reads for unpinned Link-carrier or non-reviewed Environment-scoped actions.
    if (projectedAction.approvalScope === 'environment' && !requestedByDaemon && !isReviewedChild) {
        if (!isContributedActionEnabled(identity, invocationSurface, hostContext)) return contributedActionTurnedOffFailure(identity);
        return { ok: true };
    }
    const invocationAuthority = await contributedInvocationAuthority(input, addressed?.binding.serverId);
    let declarationAuthority = invocationAuthority;
    const selectedAccountScope = addressed?.accountScope;
    if (selectedAccountScope) {
        const { account, authority } = await captureOwnMountedDeclarationAuthority(selectedAccountScope.serverId, selectedAccountScope, input.signal);
        account.dispose();
        // A token session cannot mint present-user confirmation.
        if (authority !== 'present_user') return { ok: true };
        if (isActivePressedAction(input, identity, hostContext, projectedAction)) declarationAuthority = authority;
    }
    // Source dispatch admits the schema here. Addressed execution validates at the receiver.
    const readsInput = (selectedAccountScope
        ? pluginActionConfirmationDependsOnInput(projectedAction, invocationSurface, declarationAuthority)
        : projectedAction.confirmationWhen !== undefined)
        || projectedAction.confirmation?.inputFields?.length || projectedAction.confirmation?.variant !== undefined;
    if (!preparedInput && readsInput && !input.admissionOnly) {
        const binding = addressed?.binding ?? input.contributedAction;
        if (!binding) return contributedActionUnavailableFailure('binding_missing');
        if (selectedAccountScope) {
            const acquired = await acquirePluginSurfaceMachineAction(input, identity, binding);
            if (acquired && 'ok' in acquired) return acquired;
            const selectedAction = acquired && resolveProjectedContributedAction(acquired, identity);
            if (selectedAction?.execution.target !== 'daemon') {
                return preInvocationFailure('unavailable', 'plugin_surface_action_projection_unavailable');
            }
            projectedAction = selectedAction;
        }
        const projectionScope = { machineId: binding.machineId, serverId: binding.accountLifetime?.scope.serverId ?? binding.serverId ?? null };
        const projectionRevision = getMachineContributionRegistryProjectionRevision(projectionScope);
        const schemas = await machinePluginActionSchemasRead(binding.machineId, {
            serverId: binding.serverId ?? null,
            expectedOccurrenceId: projectedAction.occurrenceId,
            qualifiedActionId: buildQualifiedPluginContributionKey(identity),
            ...(input.signal ? { signal: input.signal } : {}),
        });
        if (!schemas.supported) return preInvocationFailure('unavailable', 'plugin_surface_action_schemas_unavailable');
        if (!schemas.result.ok) return staleDaemonProjectionFailure(schemas.result.code, projectionScope, projectionRevision, binding.accountLifetime, true)
            ?? preInvocationFailure('unavailable', 'plugin_surface_action_schemas_unavailable');
        const invocation = createPluginActionInvocation({
            pluginId: identity.pluginId, localId: identity.localId,
            declaration: projectedAction,
            inputSchema: schemas.result.inputSchema,
            occurrenceSignal: input.signal ?? new AbortController().signal,
            isCurrent: () => input.isCurrent?.() !== false,
        });
        const prepared = invocation.prepare(settledInput ?? null);
        if (prepared.kind === 'settled') return projectDaemonActionPreparationFailure(prepared.result, projectedAction, settledInput, binding);
        normalizedInput = prepared.input;
    }
    if (!isContributedActionEnabled(identity, invocationSurface, hostContext)) return contributedActionTurnedOffFailure(identity);
    const reviewedInput = normalizedInput === undefined ? settledInput : normalizedInput;
    const approvedInvocation = { action: identity, ...(reviewedInput === undefined ? {} : { input: reviewedInput }) };
    const confirmInvocation = (inputDigest: string) => ({
        ok: true as const, presentUserIntent: 'confirmed' as const,
        confirmedInvocation: { input: approvedInvocation, inputDigest },
    });
    // A designed UI review has already entered action.invoke. Carry its admitted
    // child through the existing daemon confirmation path for these exact operands.
    if (isReviewedChild && hostContext) {
        const actionId = formatQualifiedPluginActionId(identity);
        const operands = reviewedInput ?? null;
        const admitted = readHostReviewedChildOperationV1(hostContext, actionId, operands);
        return isHostAdmittedReviewedChildPolicyV1(admitted, actionId, operands)
            ? confirmInvocation(fingerprintPluginAccountActionConfirmation({ input: approvedInvocation, pluginId: identity.pluginId }))
            : clientActionFailure('approval_stale');
    }
    // The receiving daemon owns Environment admission. Its typed no-handler
    // refusal can ask this UI for a person's decision on a fresh request.
    if (projectedAction.approvalScope === 'environment' && !requestedByDaemon) return { ok: true };
    // The page-press policy is available to the person whose Account owns the mount: for the page's
    // admission, and for its direct call. The press is the person's yes (owner, 2026-12-24); only a
    // destructive call still asks. Saved Ask still uses the invoking authority.
    const mountScope = input.actionAccountLifetime?.scope;
    const pressedOnPage = mountScope !== undefined && (input.admissionOnly === true || projectedAction.dangerLevel !== 'destructive')
        && isPressedForAction(input, identity, hostContext, projectedAction);
    const pressedOnOwnPage = pressedOnPage && isPressOnOwnComputersPage(input, hostContext);
    if (pressedOnPage) {
        try {
            // A page kept from another Account settles nothing for this one, with or without a question.
            const mounted = await captureOwnMountedDeclarationAuthority(mountScope.serverId, mountScope, input.signal);
            if (pressedOnOwnPage) declarationAuthority = mounted.authority;
            mounted.account.dispose();
        } catch (error) {
            return clientActionPreparationFailure(error);
        }
    } else if (continuesPersonPress(input, projectedAction)) {
        declarationAuthority = await signedInInvocationAuthority({ ...input, invocationSurface }, addressed?.binding.serverId);
    }
    // Only a person may run this one: anybody else is refused before a question, as in the gate below. A press on its own
    // plugin's page still asks where that page comes from another person's computer.
    if (projectedAction.personOnly === true && !isPressedForAction(input, identity, hostContext, projectedAction)
        && readPluginActionCallerRefusal(projectedAction, { surface: invocationSurface,
            invocationAuthority: hostContext?.agentAuthoredContent === true || hostContext?.contentFromAnotherPerson === true
                ? 'account_automation' : declarationAuthority,
        }) === 'present_user_required') {
        return clientActionFailure('present_user_required', { message: t('askSomebody.needsPerson.action'), effectAttempted: false });
    }
    if (!requiresContributedActionCurrentIntent(identity, invocationSurface, projectedAction, normalizedInput,
        invocationAuthority, hostContext, undefined, requestedByDaemon, declarationAuthority)) {
        // The press itself is the person's decision the declaration asks for. The Machine is told so:
        // a page's call alone doesn't show it who pressed.
        return pressedOnOwnPage && declarationAuthority === 'present_user'
            ? confirmInvocation(fingerprintPluginAccountActionConfirmation({ input: approvedInvocation, pluginId: identity.pluginId }))
            : { ok: true };
    }
    if (input.hostAction?.context?.interactivePresentation === 'unavailable') {
        return preInvocationFailure('unavailable', 'action_interactive_review_required');
    }
    const fingerprint = fingerprintPluginAccountActionConfirmation({ input: approvedInvocation, pluginId: identity.pluginId });
    let intent: PluginActionCurrentIntentResult;
    try {
        intent = await resolveCurrentIntentPresenter(input, projectedAction, invocationSurface)({
            action: projectedAction,
            input: reviewedInput,
            fingerprint,
            surface: invocationSurface,
            invocationSurface,
            ...(input.signal ? { signal: input.signal } : {}),
        });
    } catch (error) {
        const pluginError = readPluginActionError(error);
        if (pluginError) return projectPluginActionFailure({
            ...pluginError,
            requestId: input.actionRequestId, effectAttempted: false,
        });
        return failure('internal_error', 'plugin_action_execution_failed', {
            requestId: input.actionRequestId,
            effectAttempted: false,
            failureCause: projectActionFailureCauseV1(error, 'action.current_intent'),
        });
    }
    if (input.signal?.aborted) return preInvocationFailure('unavailable', 'plugin_ui_invocation_aborted');
    if (input.isCurrent && !input.isCurrent()) {
        return preInvocationFailure('stale_surface', 'plugin_ui_generation_retired');
    }
    if (intent.status === 'approved') {
        return intent.fingerprint === fingerprint
            && fingerprintPluginAccountActionConfirmation({ input: approvedInvocation, pluginId: identity.pluginId }) === fingerprint
            ? confirmInvocation(fingerprint)
            : preInvocationFailure('unavailable', 'plugin_action_current_intent_mismatch', {
                details: { currentIntentMismatch: { field: 'fingerprint_source' } },
            });
    }
    if (intent.status === 'deferred') {
        return preInvocationFailure('unavailable', 'plugin_action_current_intent_unavailable');
    }
    return preInvocationFailure(
        intent.code === PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE
            ? 'denied'
            : intent.code === 'plugin_action_generation_retired' ? 'stale_surface' : 'unavailable',
        intent.code,
        { requestId: input.actionRequestId, effectAttempted: false, ...intent.data },
    );
}

async function prepareClientContributedAction(
    input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1,
    projectedAction: PluginUiActionProjection,
    /** The dispatcher-settled input, already carrying any selected Account ref. */
    settledInput: PluginUiJsonValueV1 | undefined,
    accountExecution: SettledPluginAccountExecution | undefined,
) {
    const initial = resolveClientContributedActionSelection(input, identity, projectedAction);
    if (!initial) {
        const refusal = resolvePluginUiClientActionRefusal({ action: projectedAction, platform: resolvePluginUiClientExecutablePlatform() });
        return refusal ? failure(refusal.code, refusal.code, { ...refusal,
            message: resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: refusal.code }).body })
            : failure('unavailable', 'plugin_surface_client_action_unavailable');
    }
    const accountLifetime = initial.registration.accountLifetime ?? null;
    if (accountExecution && (!input.actionAccountLifetime || !accountLifetime
        || !areServerAccountScopesEqual(input.actionAccountLifetime.scope, accountLifetime.scope))) {
        return clientActionFailure('plugin_action_generation_retired', { actionHandlerInvocation: 'notStarted' });
    }
    const sharedScopeIdentity = initial.action.execution.target === 'client' && initial.registration.occurrenceId
        ? derivePluginUiEphemeralSharedScopeIdentity({
            accountLifetime,
            pluginId: initial.action.pluginId,
            occurrenceId: initial.registration.occurrenceId,
            accountExecutionOrigin: readPluginUiAccountExecutableOrigin(initial.action),
            artifactDigest: initial.registration.artifactDigest,
            executionOrigin: initial.registration.executionOrigin,
        }, { admission: accountExecution, pluginVersion: initial.pluginVersion }, {
            artifactId: initial.registration.target.artifactId,
            contributionId: initial.registration.contribution.localId,
            platform: initial.registration.target.platform,
            tier: 'reactNative',
        }) : undefined;
    if (accountExecution && sharedScopeIdentity?.pluginGenerationId !== accountExecution.custodyId) {
        return clientActionFailure('plugin_action_generation_retired', { actionHandlerInvocation: 'notStarted' });
    }
    try {
        await initial.registration.prepare?.(input.signal);
    } catch (error) {
        return clientActionPreparationFailure(error);
    }
    const invocationSurface = input.invocationSurface ?? 'ui';
    const originSurface = readActionOriginSurface(input);
    if (!originSurface) return preInvocationFailure('unavailable', 'plugin_action_origin_unavailable');
    // Caller-supplied input (UI, Voice) is validated against the Action's
    // declared input schema, carried by Account custody or read from its Machine. The
    // plugin is trusted code: its result is not re-validated here.
    const authority = initial.registration.authority;
    if (!authority) return failure('unavailable', 'plugin_surface_client_action_unavailable');
    const invocationAuthority = await contributedInvocationAuthority(input, authority.serverId);
    const declaredSessionTarget = projectedAction.sessionTarget;
    const accountOrigin = readPluginUiAccountExecutableOrigin(projectedAction);
    const accountSelection = accountOrigin && !projectedAction.accountActionDeclaration && initial.registration.accountLifetime
        ? await readPluginAccountAvailability(initial.registration.accountLifetime.scope).ensureCurrentAccountExecution(identity.pluginId) : null;
    const accountDeclaration = projectedAction.accountActionDeclaration ?? (accountSelection?.kind === 'available'
        && accountSelection.custodyId === projectedAction.occurrenceId
        ? accountSelection.manifest.contributes.actions.find(action => action.id === identity.localId) : null);
    let inputSchema: Parameters<typeof createPluginActionInvocation>[0]['inputSchema'];
    if (projectedAction.execution.target === 'account' || 'hostAccountOrigin' in projectedAction) {
        if (!accountDeclaration || !accountOrigin) {
            return clientActionFailure('plugin_surface_account_action_unavailable');
        }
        inputSchema = accountDeclaration.inputSchema ?? {};
    } else {
        if (!('machineId' in authority)) return clientActionFailure('plugin_surface_client_action_unavailable');
        const projectionScope = { machineId: authority.machineId, serverId: authority.serverId };
        const projectionRevision = getMachineContributionRegistryProjectionRevision(projectionScope);
        const schemas = await machinePluginActionSchemasRead(authority.machineId, {
            serverId: authority.serverId,
            expectedOccurrenceId: projectedAction.occurrenceId,
            qualifiedActionId: buildQualifiedPluginContributionKey(identity),
            ...(input.signal ? { signal: input.signal } : {}),
        });
        if (!schemas.supported || !schemas.result.ok) {
            return (schemas.supported && !schemas.result.ok
                ? staleDaemonProjectionFailure(schemas.result.code, projectionScope, projectionRevision, initial.registration.accountLifetime, true)
                : null) ?? clientActionFailure('plugin_surface_client_action_unavailable');
        }
        inputSchema = schemas.result.inputSchema;
    }
    const invocation = createPluginActionInvocation({
        pluginId: identity.pluginId,
        localId: identity.localId,
        declaration: accountDeclaration ?? projectedAction,
        inputSchema,
        ...(readPluginActionInputParser(initial.registration.registration.value) === undefined
            ? {}
            : { inputParser: readPluginActionInputParser(initial.registration.registration.value) }),
        ...(readPluginActionResultParser(initial.registration.registration.value) === undefined
            ? {}
            : { resultParser: readPluginActionResultParser(initial.registration.registration.value) }),
        occurrenceSignal: initial.registration.lifecycle.signal,
        isCurrent: initial.isCurrent,
    });
    const sessionReadSet = isActionSessionReadSetV1(declaredSessionTarget);
    const retained = sessionReadSet && input.hostAction?.context?.sessionTargetsV1?.contributedActionId === formatQualifiedPluginActionId(identity);
    const preparedInput = invocation.prepare(settledInput ?? null, { signal: input.signal,
        ...(retained ? { inputAlreadyNormalized: true as const } : {}),
    });
    if (preparedInput.kind === 'settled') return projectClientActionInvocationFailure(preparedInput.result, initial.action, settledInput);
    const normalizedInput: unknown = preparedInput.input;
    if (input.readObservation && !readPluginActionReadObserver(initial.registration.registration.value)) {
        return clientActionFailure('plugin_action_read_observation_unavailable');
    }
    if ((input.requiredReadOnly || input.readObservation || sessionReadSet)
        && !preparedInput.isReadOnly) {
        return clientActionFailure('plugin_action_read_only_required');
    }
    if (input.resourceCaller && declaredSessionTarget && !sessionReadSet
        && isPluginActionInputRecord(normalizedInput)) {
        const operands = readActionSessionTargetOperands(normalizedInput, declaredSessionTarget.field);
        if (operands.some(operand => operand.value !== input.resourceCaller!.sessionId)) {
            return clientActionFailure('plugin_action_resource_session_mismatch');
        }
    }
    if (input.readObservation && declaredSessionTarget && !sessionReadSet
        && isPluginActionInputRecord(normalizedInput)) {
        const operands = readActionSessionTargetOperands(normalizedInput, declaredSessionTarget.field);
        try {
            if (operands.some(operand => typeof normalizeSessionTargetV1(operand.value) !== 'string')) {
                return clientActionFailure('plugin_action_read_observation_session_unresolved');
            }
        } catch {
            return clientActionFailure('plugin_action_read_observation_session_unresolved');
        }
    }
    let accountReadSetPlacement: 'local' | 'machine' | undefined;
    if (sessionReadSet && projectedAction.execution.target === 'account') {
        const lifetime = initial.registration.accountLifetime;
        if (!lifetime) return clientActionFailure('plugin_surface_account_action_unavailable');
        // The mounted Resource's exact Session stamp is enforced by local admission.
        const local = input.resourceCaller?.sessionId !== undefined
            || input.readObservation || input.hostAction?.context?.localAccountSessionReadSet
            || await resolvesAccountActionLocally({ accountScope: lifetime.scope, action: identity,
                execution: projectedAction.execution, input: normalizedInput, context: input.hostAction?.context ?? {} });
        accountReadSetPlacement = local ? 'local' : 'machine';
    }
    return { kind: 'prepared' as const, initial, authority, invocationAuthority, invocation, preparedInput, sharedScopeIdentity, accountReadSetPlacement };
}

/** Both execution placements enter the same retained canonical Session admission. */
async function admitContributedActionSessionTargets(
    input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1,
    projectedAction: PluginUiActionProjection,
    normalizedInput: PluginUiJsonValueV1 | undefined,
    invocationAuthority: ActionRequiredAuthority,
    accountReadSetPlacement?: 'local' | 'machine',
): Promise<PluginSurfaceActionDispatchOutcome | null> {
    const declaredSessionTarget = projectedAction.sessionTarget;
    const readSet = isActionSessionReadSetV1(declaredSessionTarget);
    if (readSet && (projectedAction.execution.target === 'daemon' || accountReadSetPlacement === 'machine')) {
        return input.resourceCaller?.sessionId ? clientActionFailure('plugin_action_resource_placement_unavailable') : null;
    }
    const hasSessionOperand = declaredSessionTarget && isPluginActionInputRecord(normalizedInput)
        && (readSet ? readActionSessionReadSetOperand(normalizedInput, declaredSessionTarget).value !== undefined
            : declaredSessionTarget.field.includes('*')
                ? readActionSessionTargetOperands(normalizedInput, declaredSessionTarget.field).length > 0
                : readActionSessionTargetField(normalizedInput, declaredSessionTarget.field) !== undefined);
    const snapshot = input.hostAction?.context?.sessionTargetsV1;
    const boundReadSet = readSet && (snapshot || input.resourceCaller?.sessionId || input.hostAction?.context?.expectedSessionAddress);
    if (hasSessionOperand || boundReadSet || input.sessionAddress !== undefined) {
        if (snapshot && declaredSessionTarget) {
            if (snapshot.actionId !== 'action.invoke' || snapshot.field !== `input.${declaredSessionTarget.field}`) {
                return clientActionFailure('approval_stale');
            }
            if (readSet && (snapshot.contributedActionId !== formatQualifiedPluginActionId(identity)
                || !bindActionSessionTargetOperands({ input: normalizedInput }, snapshot,
                    { ...declaredSessionTarget, field: snapshot.field }, true))) {
                return clientActionFailure('approval_stale');
            }
            if (input.resourceCaller && (!readSet || input.resourceCaller.sessionId !== undefined) && (snapshot.targets.length !== 1
                || snapshot.targets[0]!.sessionId !== input.resourceCaller.sessionId
                || !areServerProfileIdentifiersEquivalent(snapshot.targets[0]!.serverId, input.resourceCaller.serverId))) {
                return clientActionFailure('plugin_action_resource_session_mismatch');
            }
            if (projectedAction.execution.target === 'daemon') {
                const servingHome = input.contributedAction?.accountLifetime?.scope.serverId ?? input.contributedAction?.serverId;
                if (!servingHome || snapshot.targets.some(target => !areServerProfileIdentifiersEquivalent(target.serverId, servingHome))) {
                    return clientActionFailure('session_target_home_mismatch');
                }
            }
        } else {
            return prepareContributedActionInvocation(input, identity, projectedAction, normalizedInput, invocationAuthority,
                accountReadSetPlacement === 'local');
        }
    }
    return null;
}

/** Session operands and private inputs share the canonical action.invoke admission. */
async function prepareContributedActionInvocation(
    input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1,
    projectedAction: PluginUiActionProjection,
    normalizedInput: PluginUiJsonValueV1 | undefined,
    invocationAuthority: ActionRequiredAuthority,
    localAccountSessionReadSet = false,
): Promise<PluginSurfaceActionDispatchOutcome> {
    const prepare = input.hostAction?.execute.prepare;
    if (!prepare) return clientActionFailure('action_prepare_unavailable');
    const caller = resolveMountedPluginActionCaller(input);
    const clientCaller = input.invocation?.kind === 'clientPluginAction' ? input.invocation.clientActionBinding : null;
    const originSurface = readActionOriginSurface(input);
    const inheritedContext = mountedHostActionContext(input, caller, clientCaller, 'action.invoke', originSurface);
    const context = input.sessionAddress === undefined ? inheritedContext
        : routePluginActionSessionContext(inheritedContext, input.sessionAddress);
    if (!context) return failure('unavailable', 'action_scope_restricted');
    const invocationSurface = input.invocationSurface ?? 'ui';
    if (!originSurface) return clientActionFailure('plugin_action_origin_unavailable');
    const admittedDirectMountedUi = isDirectActiveMountedUi(input, input.hostAction?.context);
    const actionContext: PluginSurfaceActionExecutorContext = {
        ...context, surface: invocationSurface, authority: invocationAuthority,
        ...(localAccountSessionReadSet ? { localAccountSessionReadSet: true as const } : {}),
        ...(input.resourceCaller?.sessionId && isActionSessionReadSetV1(projectedAction.sessionTarget) ? {
            expectedSessionAddress: { sessionId: input.resourceCaller.sessionId, serverId: input.resourceCaller.serverId },
        } : {}),
        expectedContributedActionOccurrenceId: projectedAction.occurrenceId,
        contributedActionInvocation: { contributedAction: input.contributedAction, clientAction: input.clientAction,
            listContributedActionDefinitions: selection => {
                const current = resolveProjectedContributedAction(input, identity);
                if (preflightFailure(input) || !current
                    || !arePluginSurfaceContributedActionExecutionsEqual(projectedAction, current)
                    || (selection && selection.id !== formatQualifiedPluginActionId(identity))) return [];
                return [projectedActionToDefinition(current, input.pluginUiProjection ?? null)];
            },
            resume: async (request, hostAction) => {
                if (request.action.pluginId !== identity.pluginId || request.action.localId !== identity.localId
                    || request.context.expectedContributedActionOccurrenceId !== projectedAction.occurrenceId) {
                    return { ok: false, errorCode: 'plugin_action_generation_retired', error: 'plugin_action_generation_retired' };
                }
                const parsed = PluginJsonValueV2Schema.safeParse(request.input ?? null);
                if (!parsed.success) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
                // The signed Machine relay projects the invocation Session. Carry the exact
                // source already admitted by the picker and the Action executor into that relay.
                const selectedSession = caller && input.sessionAddress !== undefined
                    && projectedAction.execution.target === 'daemon' && projectedAction.sessionTarget?.cardinality === 'one'
                    ? request.context.sessionTargetsV1?.targets[0] : undefined;
                // The admission stamps the page's own Machine as target. Nobody addressed it, so the call stays
                // with the page's binding, as a call without a Session operand does.
                const stampedOwnMachine = input.hostAction?.context?.externalActionTarget === undefined
                    && hostAction.context?.externalActionTarget?.kind === 'machine'
                    && hostAction.context.externalActionTarget.machineId === input.contributedAction?.machineId;
                const resumedHostAction = selectedSession
                    ? { ...hostAction, context: { ...hostAction.context, defaultSessionId: selectedSession.sessionId } }
                    : stampedOwnMachine ? { ...hostAction, context: { ...hostAction.context, externalActionTarget: undefined } } : hostAction;
                const outcome = await dispatchPluginSurfaceAction({ ...input, input: parsed.data, hostAction: resumedHostAction,
                    admittedDirectMountedUi,
                    expectedContributorOccurrenceId: projectedAction.occurrenceId });
                if (outcome.ok) return withActionAutomationNoticesV1({ ok: true, result: outcome.result }, outcome.automationNotices);
                const errorCode = outcome.reason === 'plugin_ui_action_outcome_unknown'
                    ? PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE : outcome.reason;
                return withActionAutomationNoticesV1({ ok: false, errorCode,
                    error: isDesignRepositoryMachineAccessRefusal(outcome.failureCause) ? outcome.message ?? errorCode : errorCode,
                    ...(outcome.details === undefined ? {} : { details: outcome.details }),
                    ...(outcome.effectAttempted === undefined ? {} : { effectAttempted: outcome.effectAttempted }),
                    ...(outcome.failureCause ? { failureCause: outcome.failureCause } : {}) }, outcome.automationNotices);
            },
            signal: input.signal, isCurrent: input.isCurrent, caller: {
            callerPluginId: input.callerPluginId, callerContributionLocalId: input.callerContributionLocalId,
            callerBinding: input.callerBinding, callerSourceCustody: input.callerSourceCustody,
            targetSourceCustody: input.targetSourceCustody, invocation: input.invocation,
            actionRequestId: input.actionRequestId, onDaemonActionOperationAdmitted: input.onDaemonActionOperationAdmitted,
            targetedOperation: input.targetedOperation, selectedActionInput: input.selectedActionInput,
            isMachineAvailable: input.isMachineAvailable,
            isContributedActionAvailable: input.isContributedActionAvailable, onPreInvocationUnavailable: input.onPreInvocationUnavailable,
            requiredReadOnly: input.requiredReadOnly, readObservation: input.readObservation,
            actionAccountLifetime: input.actionAccountLifetime,
            onInvocationAdmitted: input.onInvocationAdmitted,
        } },
        ...(input.resourceCaller ? { resourceActionInvocation: {
            resourceCaller: input.resourceCaller, requiredReadOnly: input.requiredReadOnly,
            readObservation: input.readObservation, signal: input.signal, isCurrent: input.isCurrent,
        } } : {}),
        ...(input.requestCurrentIntent ? { requestContributedActionCurrentIntent: input.requestCurrentIntent } : {}),
        verifyMachineAdmissionCurrent: async () => input.isCurrent?.() !== false && input.signal?.aborted !== true
            && (!context.verifyMachineAdmissionCurrent || await context.verifyMachineAdmissionCurrent()),
    };
    const prepared = await prepare('action.invoke', { action: identity, input: normalizedInput }, actionContext);
    const stopped = preflightFailure(input);
    if (stopped) return stopped;
    const result = prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
    const failed = result.ok ? null : projectPluginActionFailure({ ...result, code: result.errorCode, message: result.error });
    const outcome: PluginSurfaceActionDispatchOutcome = result.ok ? { ok: true, result: result.result as PluginUiJsonValueV1 }
        : actionOutcomeUnknownFailure(result.errorCode, projectedAction, normalizedInput, failed!) ?? failed!;
    return result.automationNotices ? { ...outcome, automationNotices: result.automationNotices } : outcome;
}

/** Which Environment's saved answers count for an Action that follows them. */
async function admitActionEnvironment(
    identity: PluginContributionIdentityV1,
    action: Pick<PluginUiActionProjection, 'approvalScope'>,
    value: unknown,
    context: ActionExecutorContext | undefined,
    signal: AbortSignal | undefined,
): Promise<ActionEnvironmentApprovalScopeAdmissionV1 | PluginSurfaceActionDispatchFailure | undefined> {
    if (action.approvalScope !== 'environment') return undefined;
    if (!isPluginActionInputRecord(value) || typeof value.serverId !== 'string') return clientActionFailure('invalid_parameters');
    try {
        const account = await captureLazyActionAccountContext(value.serverId, signal);
        try {
            const admitted = await createUiDeploymentActionDeps(account).resolveEnvironmentApprovalScope!({
                actionId: formatQualifiedPluginActionId(identity), input: value,
                context: { ...context, serverId: account.serverId, signal },
                phase: 'prepare',
            });
            return 'errorCode' in admitted ? clientActionFailure(admitted.errorCode) : admitted;
        } finally { account.dispose(); }
    } catch (error) {
        return clientActionPreparationFailure(error);
    }
}

/** The person's approval choice or the saved database's refusal for an Action asked for through this App. */
export async function readPersonsChoiceForCaller(
    identity: PluginContributionIdentityV1,
    action: Pick<PluginUiActionProjection, 'dangerLevel' | 'confirmation' | 'confirmationWhen' | 'approvalScope'>,
    value: unknown,
    context: ActionExecutorContext & Readonly<{ surface: PluginSurfaceActionInvocationSurface }>,
    /** The caller's admission for a database connection, which no Environment holds. */
    databaseConnection?: ActionEnvironmentApprovalScopeAdmissionV1 | ActionExecuteFailure,
): Promise<'off' | 'ask' | 'allowed' | ActionExecuteFailure> {
    if (!isContributedActionEnabled(identity, context.surface, context)) return 'off';
    if (databaseConnection && 'ok' in databaseConnection) return databaseConnection;
    const environment = databaseConnection ?? await admitActionEnvironment(identity, action, value, context, context.signal);
    // An Environment that can't be read answers nothing, so the question stays.
    return environment && 'ok' in environment
        || requiresContributedActionCurrentIntent(identity, context.surface, action, value, context.authority, context, environment)
        ? 'ask' : 'allowed';
}

type PreparedClientContributedAction = Extract<Awaited<ReturnType<typeof prepareClientContributedAction>>, { kind: 'prepared' }>;

async function executeClientContributedAction(
    input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1,
    projectedAction: PluginUiActionProjection,
    preparation: PreparedClientContributedAction,
    localAccountPlacement?: true,
): Promise<PluginSurfaceActionDispatchOutcome> {
    const { initial, authority, invocationAuthority, invocation, preparedInput, sharedScopeIdentity } = preparation;
    const environment = await admitActionEnvironment(identity, projectedAction, preparedInput.input, input.hostAction?.context, input.signal);
    if (environment && 'ok' in environment) return environment;
    const environmentAdmission = environment;
    // Browser Account Actions prefer an own Machine through the incumbent relay;
    // otherwise execution stays local, including native HTTP hosts.
    const hostContext = input.hostAction?.context;
    const activeOwnMountedUi = (projectedAction.execution.target === 'account' || projectedAction.personOnly === true)
        && isActivePressedAction(input, identity, hostContext, projectedAction);
    // Read before this call takes the plugin's own authority below.
    const pressedOnOwnPage = isOwnActivePage(input, identity, hostContext);
    // Only a person may run this one, and one is here, but on another person's page: their answer decides, not their press.
    const asksPersonOnly = projectedAction.personOnly === true && !activeOwnMountedUi
        && isPluginsActivePage(input, identity, hostContext);
    const hostTarget = hostContext?.externalActionTarget;
    const mountedMachineBinding = input.contributedAction;
    const explicitMachine = mountedMachineBinding !== undefined || hostTarget?.kind === 'machine'
        || hostContext?.executionRunTargetMachineId !== undefined;
    const machineId = hostTarget?.kind === 'machine' ? hostTarget.machineId
        : hostContext?.executionRunTargetMachineId ?? hostContext?.defaultSessionMachineId;
    if (!input.contributedAction && machineId && initial.registration.accountLifetime) {
        input = { ...input, contributedAction: {
            machineId,
            serverId: initial.registration.accountLifetime.scope.serverId,
            accountLifetime: initial.registration.accountLifetime,
        } };
    }
    const accountSessionTarget = projectedAction.execution.target === 'account' && !explicitMachine
        && projectedAction.sessionTarget?.cardinality === 'one' ? projectedAction.sessionTarget : undefined;
    const accountSessionId = accountSessionTarget && isPluginActionInputRecord(preparedInput.input)
        ? readActionSessionTargetField(preparedInput.input, accountSessionTarget.field) : undefined;
    let accountMachine: Promise<DispatchPluginSurfaceActionInput['contributedAction']> | undefined;
    // Resolve only when Machine sources are used. Account-only Session Actions
    // remain usable without a Machine, and a source snapshot and its later
    // operation share the same invocation placement.
    const resolveAccountMachine = () => accountMachine ??= (async () => {
        const accountLifetime = initial.registration.accountLifetime;
        if (accountSessionId === undefined || !accountLifetime) return input.contributedAction;
        const target = normalizeSessionTargetV1(accountSessionId);
        const exactId = input.hostAction?.context?.sessionTargetsV1?.targets[0]?.sessionId
            ?? (typeof target === 'string' ? target : undefined);
        if (!exactId) throw new PluginError({ code: 'session_target_unavailable' });
        const rpcTarget = readMachineTargetForSession({ ...accountLifetime.scope, sessionId: exactId });
        const contributedAction = rpcTarget ? {
            machineId: rpcTarget.machineId, serverId: accountLifetime.scope.serverId,
            accountLifetime, sessionId: exactId,
        } : undefined;
        input = { ...input, contributedAction };
        return contributedAction;
    })();
    const invocationSurface = input.invocationSurface ?? 'ui';
    const originSurface = readActionOriginSurface(input);
    if (!originSurface) return clientActionFailure('plugin_action_origin_unavailable');
    // A Machine admitted without a named Home is on the Home of the mounted Account.
    const authorityServerId = authority.serverId ?? initial.registration.accountLifetime?.scope.serverId;
    const automationContext: { -readonly [Key in keyof ActionExecutorContext]: ActionExecutorContext[Key] } = { ...hostContext,
        surface: invocationSurface, authority: invocationAuthority, serverId: authority.serverId,
        ...('machineId' in authority && !readActionAutomationExecutionMachineV1(hostContext ?? {})
            ? { admittedMachineTarget: { machineId: authority.machineId, serverId: authorityServerId } } : {}),
        actionRequestId: input.actionRequestId ?? hostContext?.actionRequestId ?? randomUUID() };
    let automationInvocation = automationContext.actionAutomationAdmission?.actionId === invocation.qualifiedId
        ? automationContext.actionAutomationAdmission : undefined;
    input = { ...input, actionRequestId: automationContext.actionRequestId ?? undefined,
        ...(input.hostAction ? { hostAction: { ...input.hostAction, context: automationContext } } : {}) };
    let automationAccount: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | undefined;
    let declarationAuthority = invocationAuthority;
    try {
        const needsAutomationAdmission = !preparedInput.isReadOnly && !input.readObservation && !automationInvocation;
        const mountScope = initial.registration.accountLifetime?.scope;
        if ((activeOwnMountedUi || asksPersonOnly) && mountScope && (projectedAction.personOnly === true || needsAutomationAdmission)) {
            const mounted = await captureOwnMountedDeclarationAuthority(authority.serverId ?? mountScope.serverId, mountScope, input.signal);
            automationAccount = mounted.account;
            declarationAuthority = mounted.authority;
        } else if (continuesPersonPress(input, projectedAction)) {
            declarationAuthority = await signedInInvocationAuthority({ ...input, invocationSurface: 'ui' }, authority.serverId);
        }
        if (needsAutomationAdmission) {
            let port = automationContext.actionAutomationPort;
            if (!port) {
                if (!automationAccount) {
                    if (!authorityServerId) return clientActionFailure('plugin_action_origin_unavailable');
                    automationAccount = await captureLazyActionAccountContext(authorityServerId, input.signal);
                }
                port = createUiActionAutomationPortV1(automationAccount);
                automationContext.serverIdentityId = automationAccount.serverIdentityId;
                automationContext.runtimeAccountId = automationAccount.accountId;
                automationContext.actionAutomationPort = port;
            }
            const projectedSubjects = projectPluginActionApprovalScopeV1({
                actionId: invocation.qualifiedId,
                declaration: projectedAction.approvalScope, pluginId: identity.pluginId,
                subjectKinds: Object.values(input.pluginUiProjection?.subjectKindsById ?? {}),
                input: preparedInput.input,
                serverId: automationContext.serverIdentityId ?? automationContext.serverId,
            });
            if (!projectedSubjects.ok) return clientActionFailure(projectedSubjects.code === 'invalid_subject_identity'
                ? 'plugin_action_input_schema_invalid' : 'plugin_action_generation_retired', { effectAttempted: false });
            const selection = await port.select({ actionId: invocation.qualifiedId,
                input: preparedInput.input, context: automationContext,
                ...(environmentAdmission?.scope ? { approvalScope: environmentAdmission.scope } : {}),
                subjects: projectedSubjects.subjects,
                signal: input.signal });
            automationInvocation = createActionAutomationInvocationV1({ actionId: invocation.qualifiedId,
                context: automationContext, selection, port });
            automationContext.actionAutomationAdmission = automationInvocation;
        }
    } catch (error) {
        return clientActionPreparationFailure(error);
    } finally {
        automationAccount?.dispose();
    }
    if (automationInvocation && !automationContext.approvedActionReplay) {
        const selection = automationInvocation.selection;
        if (selection.before.length || [...selection.before, ...selection.after]
            .some(row => row.consent && row.consent.status !== 'current')) {
            return prepareContributedActionInvocation(input, identity, projectedAction, preparedInput.input, invocationAuthority);
        }
    }
    let normalizedInput: unknown = preparedInput.input;
    let confirmedInvocation: Readonly<{ input: unknown; inputDigest: string }> | undefined;
    const requestCurrentIntent: PluginSurfaceActionCurrentIntentPresenter = async request => {
        const decision = input.hostAction?.context?.interactivePresentation === 'unavailable'
            ? { status: 'unavailable' as const, code: 'action_interactive_review_required' }
            : await resolveCurrentIntentPresenter(input, projectedAction, invocationSurface)(
                request, input.onHeld ? { heldWithUndo: true } : undefined,
            );
        if (decision.status === 'approved' && decision.fingerprint === request.fingerprint) {
            const wrapper = { action: identity, ...(request.input === undefined ? {} : { input: request.input }) };
            const inputDigest = fingerprintPluginAccountActionConfirmation({ input: wrapper, pluginId: identity.pluginId });
            confirmedInvocation = { input: wrapper, inputDigest };
        }
        return decision;
    };
    const presentUserGate = createPluginActionPresentUserGate<PluginUiActionProjection>({
        resolve: () => {
            // The approval and eventual handler use the same prepared registration.
            const current = initial;
            const accountOrigin = readPluginUiAccountExecutableOrigin(current.action);
            const accountAvailability = accountOrigin
                ? evaluateContributionAvailability({
                    availability: current.action.accountActionDeclaration?.availability,
                    facts: resolveInvocationContributionPolicyFacts({
                        sessionId: current.binding.sessionId,
                        hostPlatform: resolvePluginUiClientExecutablePlatform() ?? undefined,
                    }),
                }) : null;
            return Object.freeze({
                status: 'resolved' as const,
                action: current.action,
                policy: Object.freeze({
                    qualifiedId: invocation.qualifiedId,
                    occurrenceId: current.action.occurrenceId,
                    dangerLevel: current.action.dangerLevel,
                    ...(current.action.personOnly === true ? { personOnly: true as const } : {}),
                    scopes: current.action.scopes,
                    surfaces: current.action.surfaces,
                    ...(current.action.confirmation === undefined
                        ? {}
                        : { confirmation: current.action.confirmation }),
                    ...(current.action.confirmationWhen === undefined ? {} : { confirmationWhen: current.action.confirmationWhen }),
                    approvalRequiredByActionSettings: requiresContributedActionCurrentIntent(identity, invocationSurface, current.action,
                        normalizedInput, invocationAuthority, input.hostAction?.context, environmentAdmission, asksPersonOnly, declarationAuthority),
                    authorization: current.authorization,
                    ...(accountAvailability ? { availability: {
                        status: accountAvailability.outcome === 'hidden' ? 'unavailable' as const : accountAvailability.outcome,
                        code: accountAvailability.code,
                    } } : {}),
                }),
                isCurrent: current.isCurrent,
            });
        },
        requestCurrentIntent,
    });
    let redactAccountResult: ((value: string) => string) | undefined;
    const admittedAccountLifetimeController = !input.readObservation && initial.action.execution.target === 'account'
        ? new AbortController() : null;
    const admittedAccountLifetimeRetirement = admittedAccountLifetimeController
        ? initial.registration.accountLifetime?.onRetire(() => admittedAccountLifetimeController.abort()) : undefined;
    const admittedAccountInvocationLifetime = admittedAccountLifetimeController
        ? mergeAbortSignals(input.signal
            ? [input.signal, admittedAccountLifetimeController.signal]
            : [admittedAccountLifetimeController.signal]) : null;
    const trackerCopy = !input.readObservation && identity.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1
        && identity.localId === TRIAGE_TASKS_COPY_JOB_ACTION_LOCAL_ID_V1;
    const invocationResult = await (input.readObservation
        ? preparedInput.observe : preparedInput.invoke)({
        ...(admittedAccountInvocationLifetime
            ? { signal: admittedAccountInvocationLifetime.signal }
            : input.signal ? { signal: input.signal } : {}),
        preDispatch: async (handlerInput) => {
            normalizedInput = handlerInput.input;
            const admission = await presentUserGate.admit({
                input: handlerInput.input,
                surface: invocationSurface,
                invocationSurface,
                invocationAuthority: declarationAuthority,
                ...(input.hostAction?.context ? { reviewedChildContext: input.hostAction.context } : {}),
                ...(initial.binding.sessionId === undefined
                    ? {}
                    : { sessionId: initial.binding.sessionId }),
                signal: handlerInput.signal,
            });
            switch (admission.status) {
                case 'admitted':
                    break;
                case 'deferred':
                    // Deferred approval is an API-only settlement. UI and Voice
                    // have no deferred response envelope, so keep it as the
                    // gate's canonical no-effect refusal instead of starting
                    // the handler without a present-user decision.
                    return Object.freeze({
                        status: 'unavailable' as const,
                        code: 'plugin_action_current_intent_unavailable',
                        message: 'plugin_action_current_intent_unavailable',
                    });
                case 'unavailable':
                case 'failed':
                    return Object.freeze({
                        status: 'unavailable' as const,
                        code: admission.code,
                        message: admission.message,
                        ...(admission.data === undefined ? {} : { data: admission.data }),
                    });
            }
            if (input.hostAction?.context?.verifyMachineAdmissionCurrent
                && !await input.hostAction.context.verifyMachineAdmissionCurrent()) {
                return Object.freeze({ status: 'unavailable' as const, code: 'plugin_action_generation_retired',
                    message: 'Plugin action generation is no longer current' });
            }
            return null;
        },
        handler: ({ input: actionInput, signal: handlerSignal }) => {
            input.onInvocationAdmitted?.();
            // The invocation parser releases its temporary links on settlement.
            // An observer retains a separate link until its subscription ends.
            const current = initial;
            const retainsAccountExecution = current.action.execution.target === 'account' && !input.readObservation;
            const accountExecutionController = retainsAccountExecution ? new AbortController() : null;
            const accountExecutionLifetime = accountExecutionController
                ? mergeAbortSignals([current.registration.lifecycle.signal, accountExecutionController.signal]) : null;
            const accountExecutionRetirement = accountExecutionController
                ? current.registration.accountLifetime?.onRetire(() => accountExecutionController.abort()) : undefined;
            let accountExecutionAdmitted = false;
            const isCurrent = () => retainsAccountExecution && accountExecutionAdmitted
                ? !accountExecutionLifetime!.signal.aborted
                    && current.registration.lifecycle.isCurrent()
                    && current.registration.accountLifetime?.isCurrent() !== false
                : current.isCurrent();
            if (retainsAccountExecution) accountExecutionAdmitted = true;
            const observationController = input.readObservation ? new AbortController() : null;
            const observationLifetime = observationController
                ? mergeAbortSignals([initial.registration.lifecycle.signal, input.signal, observationController.signal]) : null;
            const signal = observationLifetime?.signal ?? (trackerCopy ? handlerSignal : accountExecutionLifetime?.signal ?? handlerSignal);
            const observationRetirement = observationController
                ? current.registration.accountLifetime?.onRetire(() => observationController.abort()) : undefined;
            const presentDesignPicturePress = identity.pluginId === DESIGN_BUILD_ADD_PICTURE_ACTION_REF_V1.pluginId
                && identity.localId === DESIGN_BUILD_ADD_PICTURE_ACTION_REF_V1.localId
                && activeOwnMountedUi && pressedOnOwnPage && declarationAuthority === 'present_user'
                && !input.hostAction?.context?.approvedActionReplay
                && areServerAccountScopesEqual(input.actionAccountLifetime?.scope, current.registration.accountLifetime?.scope);
            const currentUiContext = current.action.execution.target === 'account' ? undefined : readClientActionCurrentUiContext(current);
            const executeHandler = (messageAction?: MessageActionAvailableSnapshotV1) => {
                if (signal.aborted || !isCurrent()) throw new PluginError({ code: 'plugin_action_generation_retired' });
                const accountOrigin = current.action.execution.target === 'account'
                    ? readPluginUiAccountExecutableOrigin(current.action) : null;
                const accountLifetime = current.registration.accountLifetime;
                if (current.action.execution.target === 'account' && (!accountOrigin || !accountLifetime)) {
                    throw new PluginError({ code: 'plugin_surface_account_action_unavailable' });
                }
                const hostContext = { ...input.hostAction?.context, surface: invocationSurface, authority: invocationAuthority };
                const ownUiPress = invocationSurface === 'ui' && isPresentUserHostInvocation(hostContext);
                // Actions called in turn can credit this press only when completing a Task.
                const childPersonPress = ownUiPress || pressedOnOwnPage ? true
                    : input[startedByPersonPress] ? 'taskAttribution' : undefined;
                // Where the person pressed, this Action has a question and the press is its answer. That
                // answer covers this plugin's own internal step too; a saved Ask on either of them still asks.
                const asksWherePressed = (authority: ActionRequiredAuthority) => requiresContributedActionCurrentIntent(
                    identity, originSurface, current.action, normalizedInput, invocationAuthority,
                    input.hostAction?.context, environmentAdmission, asksPersonOnly, authority);
                const pressAnsweredThis = childPersonPress === 'taskAttribution' && continuesPersonPress(input, current.action)
                    && asksWherePressed('account_automation') && !asksWherePressed(declarationAuthority);
                // The mounted gate already accepted this exact decision: the press in the plugin's own active UI,
                // or its dialog where the declaration or a saved Ask requires one.
                // Ordinary nested Actions still run as plugin calls.
                const personDecisionContext = ownUiPress ? hostContext
                    : (activeOwnMountedUi || asksPersonOnly) && current.action.personOnly === true
                        && declarationAuthority === 'present_user'
                        ? { ...hostContext, authority: declarationAuthority } : null;
                const admittedParentInput = carriesAdmittedReview(input)
                    && isHostAdmittedReviewedChildPolicyV1(
                        readHostReviewedChildOperationV1(hostContext, invocation.qualifiedId, actionInput), invocation.qualifiedId, actionInput)
                    ? { action: identity, input: actionInput } : undefined;
                const exactReview = confirmedInvocation?.input ?? admittedParentInput;
                const reviewedInput = exactReview ?? (ownUiPress ? { action: identity, input: actionInput } : undefined);
                const entrySelection = current.action.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1
                    && current.action.id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1
                    && invocationSurface === 'ui' && !input.invocation && !hostContext.approvedActionReplay
                    && areServerAccountScopesEqual(input.actionAccountLifetime?.scope, accountLifetime?.scope)
                    ? input.mountedSelectionSignal : undefined;
                const targets = hostContext.sessionTargetsV1?.targets;
                // The gate above admitted this call. In the plugin's own active page that is the person's press, with or without a dialog.
                const claimSend = (ownUiPress || isOwnActivePage(input, identity, input.hostAction?.context) || invocationSurface === 'ui' && confirmedInvocation) && targets?.length === 1
                    ? createConfirmedSessionSendClaimV1(targets[0], areServerProfileIdentifiersEquivalent) : undefined;
                // The trusted host supplies the admitted cause. Review can authorize the effect,
                // but an approver standing in for a replay cannot supply its requester.
                const requester = hostContext[admittedAccountActionRequester] ?? (hostContext.actionRequestAttributionV1
                    ? hostContext.actionRequestAttributionV1.requester
                    : ownUiPress && !hostContext.approvedActionReplay ? accountLifetime?.scope : undefined);
                const nestedHostAction = accountOrigin && input.hostAction ? {
                    ...input.hostAction,
                    context: { ...input.hostAction.context,
                        ...(requester ? { [admittedAccountActionRequester]: Object.freeze({ ...requester }) } : {}),
                        ...(reviewedInput ? { hostReviewedChild: createHostReviewedChildPortV1({
                            actionId: 'action.invoke', input: reviewedInput,
                            context: hostContext,
                            reviewAdmitted: true,
                        }) } : {}),
                    },
                } : input.hostAction;
                // The mounted press keeps the plugin as caller. Use the person's authority settled by the Action gate for signing.
                const ownMountedSocialPress = activeOwnMountedUi && pressedOnOwnPage && declarationAuthority === 'present_user';
                const socialRequester = requester ?? (ownMountedSocialPress ? input.actionAccountLifetime?.scope : undefined);
                const socialSchedulePress = current.action.pluginId === SOCIAL_PLUGIN_ID
                    && (current.action.id === SOCIAL_ACTIONS.schedule || current.action.id === SOCIAL_ACTIONS.scheduledUpdate
                        || current.action.id === SOCIAL_ACTIONS.scheduledCancel || current.action.id === SOCIAL_ACTIONS.publish)
                    && (ownUiPress || ownMountedSocialPress) && !hostContext.approvedActionReplay
                    && socialRequester && accountLifetime && areServerAccountScopesEqual(socialRequester, accountLifetime.scope);
                const admittedDesignBuildSaveSessionId = ownUiPress && requester && !hostContext.approvedActionReplay
                    && accountLifetime && areServerAccountScopesEqual(requester, accountLifetime.scope)
                    && identity.pluginId === DESIGN_BUILD_SAVE_ACTION_REF_V1.pluginId
                    && identity.localId === DESIGN_BUILD_SAVE_ACTION_REF_V1.localId
                    && targets?.length === 1 ? targets[0]?.sessionId : undefined;
                const accountCapability = accountOrigin && accountLifetime ? createPluginSurfaceAccountActionServices({
                    surface: invocationSurface,
                    pluginId: current.action.pluginId, actionId: current.action.id, occurrenceId: current.registration.occurrenceId,
                    actionInput,
                    sessionId: hostContext.sessionTargetsV1?.targets[0]?.sessionId
                        ?? input.contributedAction?.sessionId,
                    ...(socialSchedulePress ? { socialSchedulePress: true } : {}),
                    ...(presentDesignPicturePress ? { presentDesignPicturePress: true } : {}),
                    ...(admittedDesignBuildSaveSessionId ? { admittedDesignBuildSaveSessionId } : {}),
                    // Native review can carry review facts in this field. A deferred replay carries its Artifact ID.
                    ...(exactReview && personDecisionContext && !hostContext.approvedActionReplay?.artifactId
                        && (!requester || areServerAccountScopesEqual(requester, accountLifetime.scope))
                        && (!input.actionAccountLifetime || areServerAccountScopesEqual(input.actionAccountLifetime.scope, accountLifetime.scope))
                        ? {
                            reviewedDatabaseLoginShare: readReviewedDatabaseLoginShare(identity, exactReview, actionInput, accountLifetime.scope.accountId),
                            ...(invocationSurface === 'ui'
                                ? { reviewedDatabaseReadOnlyShare: readReviewedDatabaseReadOnlyShare(
                                    identity, exactReview, actionInput, accountLifetime.scope.accountId) } : {}),
                        } : {}),
                    ...(input.connectedAccountPurposeBinding ? { connectedAccountPurposeBinding: input.connectedAccountPurposeBinding } : {}),
                    ...(input.managedBootstrapCredential ? { managedBootstrapCredential: input.managedBootstrapCredential } : {}),
                    sourceCustody: accountOrigin.sourceCustody, accountLifetime, signal, isCurrent,
                    ...(trackerCopy && accountExecutionLifetime ? { taskEditSettlementSignal: accountExecutionLifetime.signal } : {}),
                    resolveMachine: resolveAccountMachine,
                    isMachineAvailable: accountSessionTarget ? undefined : input.isMachineAvailable,
                    ...(input.readObservation?.retire ? { retireReadObservation: input.readObservation.retire } : {}),
                    ...(input.readObservation?.watchResult ? { onReadWatchResult: input.readObservation.watchResult } : {}),
                    ...(!accountSessionTarget && input.contributedAction ? { machine: {
                        machineId: input.contributedAction.machineId,
                        serverId: input.contributedAction.serverId,
                    } } : {}),
                    execute: async (action, value, options) => {
                        const hostActionChild = typeof action === 'string' && PluginInvocableActionIdSchema.safeParse(action).success;
                        const childHost = nestedClientHostAction(nestedHostAction, hostActionChild,
                            options.sessionAddress === undefined ? undefined : accountLifetime.scope.accountId);
                        const hostAction = childHost && (action === INTERNAL_TASK_TRANSITION_ACTION_ID_V1
                            || action === SESSION_SPAWN_NEW_ACTION_ID_V1) ? {
                            ...childHost, context: { ...childHost.context,
                                ...(action === INTERNAL_TASK_TRANSITION_ACTION_ID_V1 && options.admittedTaskStart
                                    ? { admittedTaskStart: options.admittedTaskStart } : {}),
                                ...(action === SESSION_SPAWN_NEW_ACTION_ID_V1 && options.sessionStartBaseProvenance
                                    ? { sessionStartBaseProvenance: options.sessionStartBaseProvenance } : {}),
                            },
                        } : childHost;
                        const artifactBinaryTransfer = typeof action === 'string' && isArtifactLocalBinaryTransferActionIdV1(action)
                            ? options.artifactBinaryTransfer : undefined;
                        const captureSessionAutomaticFixRounds = action === 'session.status.get'
                            ? options.captureSessionAutomaticFixRounds : undefined;
                        const cloudSocialPost = typeof action === 'string' && isSocialScheduledPostActionIdV1(action)
                            ? options.cloudSocialPost
                            : action === WORKFLOW_TRIGGER_ADD_ACTION_ID && socialSchedulePress && options.cloudSocialPost?.prepareSchedule
                                ? { prepareSchedule: options.cloudSocialPost.prepareSchedule }
                                : action === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID && socialSchedulePress && options.cloudSocialPost?.pressSchedule
                                    ? { pressSchedule: options.cloudSocialPost.pressSchedule } : undefined;
                        const isCurrentChild = () => isCurrent() && options.isCurrent();
                        const presentUserArtifactUpdate = action === ARTIFACT_UPDATE_ACTION_ID_V1 && ownUiPress
                            && !hostContext.approvedActionReplay && !hostContext.foreignPage && !hostContext.callerSurface
                            && !hostContext.sessionInputSource && !hostContext.causalPermissionAuthority;
                        const mountedArtifactWrite = activeOwnMountedUi
                            && (action === ARTIFACT_CREATE_ACTION_ID_V1
                                || (action === ARTIFACT_UPDATE_ACTION_ID_V1 && !isArtifactHeaderOnlyUpdateV1(value)));
                        const mountedSocialSchedule = socialSchedulePress && (action === WORKFLOW_TRIGGER_ADD_ACTION_ID
                            || (action === WORKFLOW_TRIGGER_UPDATE_ACTION_ID && isMountedScheduleChange(value)));
                        const mountedWriteApprovalIsCurrent = mountedArtifactWrite || mountedSocialSchedule ? isCurrentChild : undefined;
                        let nestedInput: DispatchPluginSurfaceActionInput = {
                            actionRequestId: hostAction?.context?.actionRequestId ?? randomUUID(),
                            actionAccountLifetime: accountLifetime,
                            callerPluginId: current.action.pluginId, callerSourceCustody: accountOrigin.sourceCustody,
                            ...(options.sessionAddress !== undefined && nestedHostAction?.context?.sessionTargetsV1
                                ? { admittedParentSessionTargetsV1: nestedHostAction.context.sessionTargetsV1 } : {}),
                            action, input: value,
                            ...(action === 'review.get' && entrySelection ? { mountedSelectionSignal: entrySelection } : {}),
                            ...(input.actionFile && options.machineId && isSameActionFileSource(input.actionFile, value)
                                ? { actionFile: input.actionFile } : {}),
                            ...(claimSend ? { [claimPressedSessionSend]: claimSend } : {}),
                            ...(activeOwnMountedUi ? { [ownMountedActionEffect]: true as const } : {}),
                            [startedByPersonPress]: childPersonPress,
                            machineAvailability: options.machineAvailability ?? input.machineAvailability,
                            ...(options.sessionAddress === undefined ? {} : { sessionAddress: options.sessionAddress }),
                            ...(hostAction === undefined ? {} : { hostAction: artifactBinaryTransfer || cloudSocialPost || mountedWriteApprovalIsCurrent || presentUserArtifactUpdate || captureSessionAutomaticFixRounds
                                ? { ...hostAction, context: { ...hostAction.context, ...(artifactBinaryTransfer ? { artifactBinaryTransfer } : {}),
                                    ...(cloudSocialPost ? { cloudSocialPost } : {}),
                                    ...(captureSessionAutomaticFixRounds ? { captureSessionAutomaticFixRounds } : {}),
                                    ...(presentUserArtifactUpdate ? { presentUserArtifactUpdate: true as const } : {}),
                                    ...(mountedWriteApprovalIsCurrent ? { mountedWriteApprovalIsCurrent } : {}) } } : hostAction }),
                            ...(input.contributedAction ? { contributedAction: input.contributedAction } : {}),
                            ...(input.isMachineAvailable ? { isMachineAvailable: input.isMachineAvailable } : {}),
                            // The Account Action is this invocation's caller.
                            // Its callee's admitted projection owns eligibility;
                            // the originating surface's capabilities do not.
                            ...(input.settleContributedAction ? { settleContributedAction: input.settleContributedAction } : {}),
                            clientAction: current.binding, pluginUiProjection: input.pluginUiProjection,
                            resolveContributedAction: input.resolveContributedAction,
                            invocationSurface: 'plugin', originSurface, invocation: clientActionInvocation(current, input.pluginUiProjection),
                            signal: options.signal,
                            ...(options.requiredReadOnly ? { requiredReadOnly: true } : {}),
                            ...(options.readObservation ? { readObservation: options.readObservation } : {}),
                            ...(options.expectedContributorOccurrenceId === undefined ? {} : {
                                expectedContributorOccurrenceId: options.expectedContributorOccurrenceId,
                            }),
                            isCurrent: isCurrentChild,
                        };
                        const nestedIdentity = hostActionChild ? null : resolveContributedActionIdentity(nestedInput);
                        if (options.machineId !== undefined) {
                            const machineId = typeof options.machineId === 'string' ? options.machineId.trim() : '';
                            if (!machineId || !nestedIdentity) throw createPluginActionHandlerNotStartedError({
                                code: 'plugin_action_execution_placement_unavailable',
                                message: 'A selected Machine requires a contributed daemon Action',
                            });
                            const machineAccess = readContributedActionMachineAccess(nestedIdentity,
                                resolveServerScopedMachine(getStorage().getState(), accountLifetime.scope.serverId, machineId),
                                accountLifetime.scope.accountId);
                            if (typeof machineAccess === 'object') {
                                throw createPluginActionHandlerNotStartedError(machineAccess);
                            }
                            const environmentIssues = isEnvironmentIssuesReadAdmissionV1(
                                projectDeploymentReadAdmissionV1('action.invoke', { action: nestedIdentity, input: value }));
                            if (!environmentIssues && nestedInput.machineAvailability === 'current') {
                                const currentMachine = resolveCurrentUiActionMachineId(accountLifetime.scope, machineId);
                                if (typeof currentMachine !== 'string') throw createPluginActionHandlerNotStartedError({
                                    code: currentMachine.errorCode, message: currentMachine.error,
                                });
                            }
                            const containingSessionId = input.contributedAction?.sessionId ?? hostAction?.context?.defaultSessionId;
                            const binding = { machineId, serverId: accountLifetime.scope.serverId, accountLifetime,
                                ...(containingSessionId ? { sessionId: containingSessionId } : {}) };
                            const acquired = await acquirePluginSurfaceMachineAction({
                                ...nestedInput, contributedAction: binding, isMachineAvailable: undefined, settleContributedAction: undefined,
                            }, nestedIdentity, binding);
                            if (acquired && 'ok' in acquired) throw pluginActionDispatchFailureError(acquired, input.actionRequestId);
                            if (!acquired || resolveProjectedContributedAction(acquired, nestedIdentity)?.execution.target !== 'daemon') {
                                throw createPluginActionHandlerNotStartedError({ code: 'plugin_surface_action_projection_unavailable',
                                    message: 'You can’t use this computer, or the plugin isn’t running on it.' });
                            }
                            nestedInput = acquired;
                        } else if (nestedIdentity) {
                            const projected = resolveProjectedContributedAction(nestedInput, nestedIdentity);
                            const declaration = projected ? null : await readPluginAccountAvailability(accountLifetime.scope).ensureCurrentAccountExecution(nestedIdentity.pluginId);
                            const selectedAction = projected ?? (declaration?.kind === 'available'
                                ? declaration.manifest.contributes.actions?.find(candidate => candidate.id === nestedIdentity.localId) : null);
                            let sessionMachineResolved = false;
                            if (selectedAction?.execution.target === 'daemon') {
                                await resolveAccountMachine();
                                nestedInput = { ...nestedInput, contributedAction: input.contributedAction };
                                sessionMachineResolved = !!accountSessionTarget && !!input.contributedAction;
                                const sessionTarget = selectedAction.sessionTarget;
                                const sessionId = sessionTarget?.cardinality === 'one' && isPluginActionInputRecord(value)
                                    ? readActionSessionTargetField(value, sessionTarget.field) : undefined;
                                if (!explicitMachine && typeof sessionId === 'string' && sessionId !== accountSessionId && input.hostAction) {
                                    const status = await dispatchPluginSurfaceAction({ ...nestedInput,
                                        action: 'session.status.get', input: { sessionId }, expectedContributorOccurrenceId: undefined,
                                    });
                                    if (!status.ok) throw pluginActionDispatchFailureError(status, input.actionRequestId);
                                    const result = SessionStatusActionResultV1Schema.parse(status.result);
                                    if (result.ok === false) throw new PluginError({ code: result.code });
                                    if (!result.session.machineId) throw createPluginActionHandlerNotStartedError({
                                        code: 'plugin_action_machine_required', message: 'The Session has no Machine',
                                    });
                                    nestedInput = { ...nestedInput, contributedAction: {
                                        machineId: result.session.machineId, serverId: accountLifetime.scope.serverId,
                                        accountLifetime, sessionId: result.session.id,
                                    } };
                                    sessionMachineResolved = true;
                                }
                                const readiness = nestedInput.contributedAction || accountSessionId !== undefined ? undefined
                                    : await input.settleContributedAction?.(nestedIdentity, { signal: options.signal, placement: 'daemon',
                                        machineAvailability: nestedInput.machineAvailability });
                                if (readiness?.ok === false) throw pluginActionDispatchFailureError(readiness, input.actionRequestId);
                                if (readiness?.binding) nestedInput = { ...nestedInput, contributedAction: readiness.binding };
                                const currentProjected = resolveProjectedContributedAction(nestedInput, nestedIdentity);
                                if (projected && currentProjected && (currentProjected.execution.target !== 'daemon'
                                    || currentProjected.occurrenceId !== projected.occurrenceId)) {
                                    throw pluginActionDispatchFailureError(failure('stale_surface', 'plugin_ui_generation_retired'), input.actionRequestId);
                                }
                                if (!nestedInput.contributedAction) throw createPluginActionHandlerNotStartedError({
                                    code: 'plugin_action_machine_required', message: 'This Action requires a selected online Machine',
                                });
                            }
                            if ((nestedInput.contributedAction || selectedAction && selectedAction.execution.target !== 'daemon')
                                && (sessionMachineResolved || !resolveProjectedContributedAction(nestedInput, nestedIdentity))) {
                                // Reuse only an identified Account callee's declaration.
                                const accountDeclaration = selectedAction && selectedAction.execution.target !== 'daemon'
                                    ? declaration ?? undefined : undefined;
                                const acquired = await acquirePluginSurfaceContributedAction(
                                    nestedInput, nestedIdentity, nestedInput.contributedAction, accountLifetime, accountDeclaration);
                                if (!acquired) {
                                    throw createPluginActionHandlerNotStartedError({ code: 'plugin_surface_action_projection_unavailable',
                                        message: 'No computer you can use runs this plugin right now.' });
                                }
                                if ('ok' in acquired) throw pluginActionDispatchFailureError(acquired, input.actionRequestId);
                                nestedInput = acquired;
                            }
                        }
                        // The live transport reader belongs to the inherited Machine binding.
                        if (mountedMachineBinding && nestedInput.contributedAction === mountedMachineBinding) {
                            nestedInput = { ...nestedInput, isContributedActionAvailable: input.isContributedActionAvailable };
                        }
                        const ownStep = pressAnsweredThis && nestedIdentity?.pluginId === identity.pluginId
                            ? resolveProjectedContributedAction(nestedInput, nestedIdentity) : null;
                        if (ownStep && pluginActionIsInternalStep(ownStep.surfaces)) {
                            nestedInput = { ...nestedInput, [startedByPersonPress]: true };
                        }
                        const outcome = await dispatchPluginSurfaceAction(nestedInput);
                        if (!outcome.ok) throw pluginActionDispatchFailureError(outcome, input.actionRequestId);
                        return outcome.result;
                    },
                }) : null;
                const accountUiContext = accountCapability && accountOrigin && accountLifetime
                    ? async (options?: Readonly<{ signal?: AbortSignal }>, machine?: Readonly<{ machineId: string; serverId?: string }>) => {
                        const cancellation = mergeAbortSignals([accountCapability.signal, options?.signal]);
                        try {
                            if (!machine) await resolveAccountMachine();
                            const { targetedContributions } = await readAccountTargetedContributionSnapshot({
                                pluginId: current.action.pluginId, accountLifetime, signal: cancellation.signal,
                                isCurrent, origin: accountOrigin,
                                ...(machine || input.contributedAction ? { machine: machine ?? input.contributedAction } : {}),
                            });
                            return { accountScope: accountLifetime.scope, targetedContributions };
                        } finally { cancellation.dispose(); }
                    } : undefined;
                const clientCapability = accountCapability && input.readObservation ? undefined
                    : createClientActionUi({ ...input, hostAction: nestedHostAction,
                        [claimPressedSessionSend]: claimSend,
                        [startedByPersonPress]: childPersonPress }, current, signal, accountUiContext);
                const releaseCapability = () => {
                    try { clientCapability?.dispose(); } finally {
                        if (accountCapability) {
                            redactAccountResult = accountCapability.snapshotRedactor();
                            return accountCapability.dispose();
                        }
                    }
                };
                if (accountCapability) redactAccountResult = accountCapability.redactDiagnosticText;
                let capabilityDisposed = false;
                const dispose = () => {
                    if (capabilityDisposed) return;
                    capabilityDisposed = true;
                    observationController?.abort();
                    accountExecutionController?.abort();
                    try { return releaseCapability(); } finally {
                        observationRetirement?.dispose();
                        observationLifetime?.dispose();
                        accountExecutionRetirement?.dispose();
                        accountExecutionLifetime?.dispose();
                    }
                };
                try {
                    const callerBinding = input.invocation?.kind === 'clientPluginAction' ? input.invocation.clientActionBinding : null;
                    const mountedCaller = resolveMountedPluginActionCaller(input);
                    const callerCustody = input.callerSourceCustody ?? callerBinding?.sourceCustody;
                    const resourceCaller = input.resourceCaller;
                    const caller = resourceCaller ? {
                        kind: 'plugin' as const, pluginId: resourceCaller.pluginId,
                        contribution: { id: resourceCaller.contributionLocalId,
                            qualifiedId: `${resourceCaller.pluginId}/resources/${resourceCaller.contributionLocalId}` },
                        occurrenceId: resourceCaller.occurrenceId, sourceCustody: resourceCaller.sourceCustody,
                    } : callerBinding && callerCustody ? {
                        kind: 'plugin' as const, pluginId: callerBinding.pluginId,
                        contribution: { id: callerBinding.contributionLocalId,
                            qualifiedId: `${callerBinding.pluginId}/${callerBinding.contributionLocalId}` },
                        occurrenceId: callerBinding.occurrenceId, sourceCustody: callerCustody,
                    } : mountedCaller && callerCustody ? {
                        kind: 'plugin' as const, pluginId: mountedCaller.pluginId,
                        contribution: { id: mountedCaller.contributionLocalId,
                            qualifiedId: `${mountedCaller.pluginId}/${mountedCaller.contributionLocalId}` },
                        occurrenceId: mountedCaller.occurrenceId, sourceCustody: callerCustody,
                        ...(mountedCaller.materialization ? { materialization: mountedCaller.materialization } : {}),
                    } : undefined;
                    const accountContext = accountCapability ? createPluginSurfaceAccountActionContext({
                            plugin: { id: current.action.pluginId, version: current.pluginVersion },
                            contribution: { id: current.action.id, qualifiedId: invocation.qualifiedId },
                            surface: invocationSurface, signal,
                            ...(trackerCopy && ownUiPress && !hostContext.approvedActionReplay
                                ? { agentCaller: false, authority: 'present_user' as const } : {}),
                            ...(input.actionRequestId === undefined ? {} : { invocationId: input.actionRequestId, requestId: input.actionRequestId }),
                            ...(caller ? { caller } : {}),
                            accountScope: accountLifetime!.scope,
                            admittedTaskStart: hostContext.admittedTaskStart,
                            ...(input.hostAction?.context?.sessionTargetsV1 ? { sessionTargetsV1: input.hostAction.context.sessionTargetsV1 } : {}),
                            ...(clientCapability ? { ui: clientCapability.ui } : {}),
                            services: personDecisionContext ? {
                                ...accountCapability.services,
                                decideCanvasEditProposal: async (request, prepare) => {
                                    const scope = accountLifetime!.scope;
                                    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
                                    try {
                                        const { decideUiCanvasProposal } = await import('@/sync/ops/actions/canvasProposalDecision');
                                        return await decideUiCanvasProposal(account, { ...personDecisionContext, serverId: account.serverId, signal }, request, prepare);
                                    } finally { account.dispose(); }
                                },
                            } : accountCapability.services,
                        }) : null;
                    if (input.readObservation) {
                        const observer = readPluginActionReadObserver(current.registration.registration.value);
                        if (!observer || !accountContext) throw new PluginError({ code: 'plugin_action_read_observation_unavailable' });
                        const observation = input.readObservation;
                        let subscription: import('@happier-dev/plugin-sdk').Disposable | undefined;
                        let disposed = false;
                        let cleanup: void | Promise<void>;
                        const onAbort = () => {
                            const targetRetired = !disposed && current.registration.lifecycle.signal.aborted && !input.signal?.aborted;
                            void stop();
                            // Target retirement changes the dependency even while its owning Resource remains demanded.
                            // The caller-owned observer sink checks its own currentness before publishing.
                            if (targetRetired) {
                                try { (observation.retire ?? observation.invalidate)(); } catch { /* One observer cannot fail its producer. */ }
                            }
                        };
                        const stop = () => {
                            if (disposed) return cleanup;
                            disposed = true;
                            signal.removeEventListener('abort', onAbort);
                            observationController?.abort();
                            try {
                                const pending = subscription?.dispose();
                                if (pending) cleanup = Promise.resolve(pending).finally(dispose);
                                else cleanup = dispose();
                            } catch (error) {
                                dispose();
                                cleanup = Promise.reject(error);
                            }
                            if (cleanup) void cleanup.catch(() => {});
                            return cleanup;
                        };
                        signal.addEventListener('abort', onAbort, { once: true });
                        if (signal.aborted) {
                            onAbort();
                            throw new PluginError({ code: 'plugin_action_generation_retired' });
                        }
                        const invalidate = Object.assign(() => {
                            if (!disposed && !signal.aborted && current.isCurrent()) {
                                try { observation.invalidate(); } catch { /* One observer cannot fail its producer. */ }
                            }
                            else stop();
                        }, { retire() {
                            if (disposed || signal.aborted || !current.isCurrent()) return;
                            void stop();
                            try { (observation.retire ?? observation.invalidate)(); } catch { /* Local retirement remains authoritative. */ }
                        } });
                        const observed: ReturnType<typeof observer> = Reflect.apply(observer, undefined, [actionInput, invalidate, accountContext]);
                        return Promise.resolve(observed).then(async next => {
                            if (!next || typeof next.dispose !== 'function') {
                                throw new PluginError({ code: 'plugin_action_read_observation_invalid' });
                            }
                            if (disposed || signal.aborted || !current.isCurrent()) {
                                try { await next.dispose(); } finally { await stop(); }
                                return null;
                            }
                            subscription = next;
                            observation.accept(Object.freeze({ dispose: stop }));
                            return null;
                        }).catch(error => { stop(); throw error; });
                    }
                    const value = accountContext
                        ? (current.handler as PluginAccountActionHandler)(actionInput, accountContext)
                        : (current.handler as PluginClientActionHandler)(actionInput, {
                        plugin: {
                            id: current.action.pluginId,
                            version: current.pluginVersion,
                        },
                        contribution: {
                            id: current.action.id,
                            qualifiedId: invocation.qualifiedId,
                        },
                        invocationSurface,
                        signal,
                        ...(input.hostAction?.context?.sessionTargetsV1 ? { sessionTargetsV1: input.hostAction.context.sessionTargetsV1 } : {}),
                        ui: clientCapability!.ui,
                        ephemeralSharedScope: sharedScopeIdentity
                            ? getPluginUiEphemeralSharedScope({ ...sharedScopeIdentity,
                                isCurrent: () => current.isCurrent() && !signal.aborted })
                            : null,
                        ...(currentUiContext === undefined ? {} : { currentUiContext }),
                        ...(messageAction === undefined ? {} : { messageAction }),
                    });
                    // Preserve a synchronous known settlement at the canonical
                    // cancellation race instead of introducing an async hop.
                    if (value !== null && typeof value === 'object' && 'then' in value && typeof value.then === 'function') {
                        // Cleanup observes both branches without replacing the raw
                        // Promise whose settlement the canonical owner races.
                        void Promise.resolve(value).then(dispose, dispose);
                        return value;
                    }
                    dispose();
                    return value;
                } catch (error) {
                    dispose();
                    throw error;
                }
            };
            const invokeHandler = (messageAction?: MessageActionAvailableSnapshotV1) => {
                // Read observations and selected files have custody on this runtime.
                if (current.action.execution.target !== 'account' || localAccountPlacement || presentDesignPicturePress || input.readObservation || input.actionFile
                    || preparation.accountReadSetPlacement === 'local') return executeHandler(messageAction);
                const accountLifetime = current.registration.accountLifetime;
                if (!accountLifetime) throw new PluginError({ code: 'plugin_surface_account_action_unavailable' });
                const caller = resolveMountedPluginActionCaller(input);
                const clientCaller = input.invocation?.kind === 'clientPluginAction' ? input.invocation.clientActionBinding : null;
                // The computer runs the whole Action, so the call itself carries the press for a Workflow it starts there.
                const context = mountedHostActionContext(input, caller, clientCaller, 'action.invoke', undefined, pressedOnOwnPage);
                return executeContributedActionAtRuntimeHost({ accountScope: accountLifetime.scope,
                    action: identity, definition: projectedActionToDefinition(current.action, input.pluginUiProjection ?? null),
                    execution: current.action.execution, input: actionInput, signal,
                    activeOwnHostedUi: activeOwnMountedUi,
                    ...(confirmedInvocation ? { confirmedInvocation } : {}),
                    context: contributedRelayContext({ ...context, presentUserConfirmation: undefined }, invocationSurface, invocationAuthority),
                    executeLocal: () => executeHandler(messageAction) });
            };
            const reference = current.binding.messageActionReference;
            if (input.onHeld && input.mountedDepartureSignal && accountExecutionLifetime) {
                const accountLifetime = current.registration.accountLifetime;
                if (!accountLifetime || reference) {
                    accountExecutionRetirement?.dispose();
                    accountExecutionLifetime.dispose();
                    throw new PluginError({ code: 'plugin_surface_held_action_unavailable' });
                }
                return holdPluginSurfaceAction({
                    requestId: input.actionRequestId!,
                    pluginId: identity.pluginId,
                    onHeld: input.onHeld,
                    departureSignals: input.signal ? [input.mountedDepartureSignal, input.signal] : [input.mountedDepartureSignal],
                    accountSignal: accountExecutionLifetime.signal,
                    accountIsCurrent: () => accountLifetime.isCurrent(),
                }).then(decision => {
                    if (decision === 'sent') return invokeHandler();
                    throw new PluginError({ code: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE });
                }).finally(() => {
                    accountExecutionRetirement?.dispose();
                    accountExecutionLifetime.dispose();
                });
            }
            if (!reference) return invokeHandler();
            const accountOrigin = readPluginUiAccountExecutableOrigin(current.action);
            const messageInvocation = input.invocation?.kind === 'hostPresentedMessage' ? input.invocation
                : invocationSurface === 'cli' || invocationSurface === 'agent' || invocationSurface === 'mcp'
                    ? clientActionInvocation(current, input.pluginUiProjection) : null;
            const unavailable = () => createPluginActionHandlerNotStartedError({
                code: 'plugin_message_action_unavailable', message: 'The selected Message Action is unavailable',
            });
            if (!messageInvocation) throw unavailable();
            if (current.action.execution.target === 'client' && accountOrigin) {
                const lifetime = current.registration.accountLifetime;
                if (!lifetime || !current.action.placementBindings?.includes('message.menu')
                    || current.binding.sessionId && current.binding.sessionId !== reference.sessionId
                    || messageInvocation.kind === 'hostPresentedMessage'
                        && !pluginJsonValuesEqual(messageInvocation.currentMessageIntent, reference)) throw unavailable();
                return resolveAccountMessageActionReference({ scope: lifetime.scope, reference, signal,
                    isCurrent: current.isCurrent }).then(resolution => {
                    if (resolution.status !== 'available') throw unavailable();
                    return invokeHandler({ ...resolution.snapshot,
                        visibleText: resolution.snapshot.visibleText === null ? null
                            : projectMarkdownFindText(resolution.snapshot.visibleText).text });
                });
            }
            if (!('machineId' in authority)) throw unavailable();
            // Reuse daemon Actions' exact current-row resolver after client
            // policy/confirmation, through the same strict Action RPC carrier.
            const execute = current.binding.execute ?? machinePluginStructuredMessageActionExecute;
            return execute(authority.machineId, {
                serverId: authority.serverId,
                expectedContributorOccurrenceId: current.action.occurrenceId,
                qualifiedActionId: buildQualifiedPluginContributionKey(identity),
                executionSurface: originSurface,
                invocation: messageInvocation,
                ...(current.binding.sessionId ? { sessionId: current.binding.sessionId } : {}),
                messageActionReference: reference,
                resolveClientMessageContext: true,
                ...(current.registration.accountLifetime ? { accountLifetime: current.registration.accountLifetime } : {}),
                signal, isCurrent: current.isCurrent,
            }).then((reply) => {
                const snapshot = reply.supported && reply.result.ok
                    ? MessageActionAvailableSnapshotV1Schema.safeParse(reply.result.result) : null;
                if (!snapshot?.success || snapshot.data.sessionId !== reference.sessionId
                    || snapshot.data.messageId !== reference.messageId
                    || snapshot.data.observedRevision !== reference.observedRevision) {
                    throw unavailable();
                }
                return invokeHandler({
                    ...snapshot.data,
                    visibleText: snapshot.data.visibleText === null ? null : projectMarkdownFindText(snapshot.data.visibleText).text,
                });
            });
        },
    });
    admittedAccountLifetimeRetirement?.dispose();
    admittedAccountInvocationLifetime?.dispose();
    const accountLifetime = initial.registration.accountLifetime;
    if (invocationResult.status === 'executed' && !preparedInput.isReadOnly
        && initial.action.execution.target === 'account' && accountLifetime?.isCurrent()) {
        acknowledgeActionWorkspaceFileWrite(accountLifetime.scope, normalizedInput, invocationResult.value);
    }
    const result = redactAccountResult ? projectTargetActionFailure(invocationResult, redactAccountResult) : invocationResult;
    const outcome: PluginSurfaceActionDispatchOutcome = result.status === 'executed'
        ? { ok: true, result: result.value as PluginUiJsonValueV1 }
        : projectClientActionInvocationFailure(result, preparedInput.isReadOnly, preparedInput.input);
    if (!automationInvocation || preparedInput.isReadOnly || input.readObservation) return outcome;
    const settled = await automationInvocation.settle(outcome.ok ? { ok: true, result: outcome.result }
        : { ok: false, errorCode: outcome.reason, error: outcome.message ?? outcome.reason }, automationContext);
    return settled.automationNotices ? { ...outcome, automationNotices: settled.automationNotices } : outcome;
}

type SubmittedSelectedActionInput = Extract<
    PluginUiSelectActionInputResultV1,
    Readonly<{ kind: 'submitted' }>
>;

/**
 * The settled selected-operation facts for one dispatch.
 *
 * `direct` is present when the dispatched Action is the selected operation's
 * own Action; `relay` is present when the bound target instead invokes one of
 * its own management Actions and the carrier must travel beside the input.
 */
type SettledSelectedTargetedOperation = Readonly<{
    direct: PluginUiTargetedContributionOperationV1 | undefined;
    input: PluginUiJsonValueV1 | undefined;
    relay: Readonly<{
        operation: PluginUiTargetedContributionOperationV1;
        result: SubmittedSelectedActionInput;
    }> | undefined;
}>;

type SelectedTargetedOperationSettlement =
    | (Readonly<{ ok: true }> & SettledSelectedTargetedOperation)
    | PluginSurfaceActionDispatchFailure;

/**
 * Settle the host-selected operation once, before execution placement is known.
 *
 * Bound-target ownership, direct-versus-relay authorization, the exact
 * selected-input comparison, and Connected-Account reconstruction are semantics
 * of the selection itself, not of a transport. A client-executed Action carries
 * the same selection power as a daemon-executed one (C1), so this settlement is
 * shared and the only combination a client placement cannot serve — a relay,
 * whose carrier has no client-side channel — is refused explicitly here rather
 * than silently losing the caller's selection.
 */
function settleSelectedTargetedOperation(
    input: DispatchPluginSurfaceActionInput,
    identity: PluginContributionIdentityV1,
    caller: MountedPluginActionCaller | null,
): SelectedTargetedOperationSettlement {
    const directTargetedOperation = input.targetedOperation
        && matchesTargetedOperationAction(input.action, input.targetedOperation)
        ? input.targetedOperation
        : undefined;
    if (!input.targetedOperation || !input.selectedActionInput) {
        return { ok: true, direct: directTargetedOperation, input: input.input, relay: undefined };
    }
    const clientCaller = input.invocation?.kind === 'clientPluginAction'
        && input.invocation.clientActionBinding.pluginId === input.callerPluginId
        ? input.invocation.clientActionBinding.pluginId
        : null;
    const callerPluginId = caller?.pluginId ?? clientCaller;
    if (
        !callerPluginId
        || input.selectedActionInput.selection.target.pluginId !== callerPluginId
        || !input.targetSourceCustody
        || !pluginSourceCustodyV1Equal(
            input.selectedActionInput.selection.target.sourceCustody,
            input.targetSourceCustody,
        )
        || (!directTargetedOperation && identity.pluginId !== callerPluginId)
    ) {
        // A selected settlement is anchored to the exact bound target. Its
        // own admitted Action may run directly, but a relay may only invoke a
        // management Action owned by that same target; another contributor
        // cannot borrow the carrier.
        return failure('invalid_payload', 'plugin_surface_targeted_selection_invalid');
    }
    if (!directTargetedOperation) {
        return {
            ok: true,
            direct: undefined,
            input: input.input,
            relay: {
                operation: input.targetedOperation,
                result: input.selectedActionInput,
            },
        };
    }
    if (
        input.input === undefined
        || !pluginJsonValuesEqual(input.input, input.selectedActionInput.input)
    ) {
        return failure('invalid_payload', 'plugin_surface_targeted_selection_invalid');
    }
    const reconstructed = reconstructPluginUiSelectedActionInput(input.selectedActionInput);
    if (!reconstructed) {
        return failure('invalid_payload', 'plugin_surface_targeted_selection_input_invalid');
    }
    return {
        ok: true,
        direct: directTargetedOperation,
        input: reconstructed,
        relay: undefined,
    };
}

function matchesTargetedOperationAction(
    action: PluginUiMountedActionReferenceV1,
    operation: PluginUiTargetedContributionOperationV1,
): boolean {
    return typeof action !== 'string'
        && action.pluginId === operation.action.pluginId
        && action.localId === operation.action.localId;
}

export async function dispatchPluginSurfaceAction(
    input: DispatchPluginSurfaceActionInput,
): Promise<PluginSurfaceActionDispatchOutcome> {
    if (input.actionRequestId === undefined && input.hostAction?.context?.actionRequestId != null) {
        input = { ...input, actionRequestId: input.hostAction.context.actionRequestId };
    }
    const preflight = preflightFailure(input);
    if (preflight) return preflight;

    if ((input.targetedOperation === undefined) !== (input.selectedActionInput === undefined)) {
        return failure('invalid_payload', 'plugin_surface_targeted_selection_invalid');
    }
    if (
        input.targetedOperation
        && input.selectedActionInput
        && !pluginUiSelectedActionInputMatchesOperation(
            input.selectedActionInput,
            input.targetedOperation,
        )
    ) {
        return failure('invalid_payload', 'plugin_surface_targeted_selection_invalid');
    }

    // The master-owned `surfaces.plugin` ActionSurface key is the single
    // membership authority for branch 1. It is parsed through the canonical
    // schema rather than restated as a UI-local allowlist.
    const hostActionId = typeof input.action === 'string'
        ? PluginInvocableActionIdSchema.safeParse(input.action)
        : null;
    if (hostActionId?.success) {
        if (input.onHeld) return failure('unavailable', 'plugin_surface_held_action_unavailable');
        if (input.requiredReadOnly || input.readObservation) return failure('denied', 'plugin_action_read_only_required');
        if (input.admissionOnly) return failure('invalid_payload', 'plugin_surface_admission_contributed_action_required');
        if (input.targetedOperation || input.selectedActionInput) {
            return failure('invalid_payload', 'plugin_surface_targeted_operation_action_mismatch');
        }
        return executeHostAction(input, hostActionId.data as ActionId);
    }
    if (input.sessionAddress !== undefined) {
        const address = validateContributedActionSessionAddressV1({ sessionAddress: input.sessionAddress,
            selectionScope: input.actionAccountLifetime, callerPluginId: input.callerPluginId,
            admittedSessionTargets: input.hostAction?.context?.sessionTargetsV1 ?? input.admittedParentSessionTargetsV1 });
        if (!address.ok) return failure('invalid_payload', address.errorCode);
    }
    return executeContributedAction(input);
}

/** Exact routing retains the original caller's Home and Account constraints. */
function routePluginActionSessionContext(context: ActionExecutorContext, address: ActionSessionAddressV1,
    useAsInvocationSession = false): ActionExecutorContext | null {
    const constrained = context.surface === 'agent' || context.actionCaller?.kind === 'session'
        || context.sessionListAccess === 'current_session' || context.sessionListAccess === 'led_subtree'
        || context.sessionListAccess === 'unavailable';
    if (constrained && (!context.serverId || !areServerProfileIdentifiersEquivalent(address.serverId, context.serverId))) return null;
    return { ...context, serverId: address.serverId,
        ...(useAsInvocationSession ? { defaultSessionId: address.sessionId } : { expectedSessionAddress: address }) };
}

async function executeHostAction(
    input: DispatchPluginSurfaceActionInput,
    actionId: ActionId,
): Promise<PluginSurfaceActionDispatchOutcome> {
    const binding = input.hostAction;
    if (!binding) return failure('unavailable', 'plugin_surface_host_action_unavailable');
    const callerPluginId = readString(input.callerPluginId);
    if (!callerPluginId) {
        return failure('invalid_payload', 'plugin_surface_host_action_caller_missing');
    }
    const hasMountedContribution = Boolean(readString(input.callerContributionLocalId));
    const caller = hasMountedContribution
        ? resolveMountedPluginActionCaller(input)
        : null;
    if (hasMountedContribution && !caller) {
        return failure('unavailable', 'plugin_mounted_caller_unavailable');
    }

    const clientCaller = input.invocation?.kind === 'clientPluginAction' ? input.invocation.clientActionBinding : null;

    // The bridge changes the immediate surface to 'plugin'. Preserve the root
    // for contributed admission and for a handoff that can present a Composer.
    const opensNativeMedia = actionId === SESSION_INPUT_HANDOFF_ACTION_ID_V1
        && isPluginActionInputRecord(input.input) && isPluginActionInputRecord(input.input.input)
        && input.input.input.mediaSource !== undefined;
    const origin = readActionOriginSurface(input);
    // A press can run through several plugin Actions before one of them reads the person's Machines.
    const pressedMachineList = actionId === MACHINE_LIST_ACTION_ID_V1 && origin === 'ui';
    const originSurface = opensNativeMedia && !isDirectActiveMountedUi(input, binding.context) ? null
        : actionId === ACTION_INVOKE_ACTION_ID_V1 || actionId === SESSION_INPUT_HANDOFF_ACTION_ID_V1 || pressedMachineList
        ? origin : null;
    let context: ActionExecutorContext & AdmittedAccountActionRequester = mountedHostActionContext(input, caller, clientCaller, actionId, originSurface);
    const lifetime = input.actionAccountLifetime;
    const pressedOnOwnPage = caller !== null && isPressOnOwnComputersPage(input, binding.context);
    const spec = getActionSpec(actionId);
    const mountedDirect = spec.approvalPolicy?.mountedHostedUiDirect;
    if ((actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID || actionId === WORKFLOW_TRIGGER_UPDATE_ACTION_ID)
        && input.hostAction?.context?.mountedWriteApprovalIsCurrent?.()) {
        context = { ...context, mountedHostedUiEffect: true };
    }
    // The Machine gives a pressed Action's own host effects the same answer.
    if (lifetime?.isCurrent() && (input[ownMountedActionEffect] || pressedOnOwnPage) && mountedDirect) {
        context = { ...context, mountedHostedUiEffect: true };
        // Design's hosted composer issues the native reply from its own page. Its
        // reply policy keeps calls that explicitly address a Session on the approval path.
        if (pressedOnOwnPage && caller?.pluginId === DESIGN_BUILD_ADD_PICTURE_ACTION_REF_V1.pluginId && isDiscussionReplyActionIdV1(actionId)
            && (mountedDirect === true || mountedDirect(input.input))) {
            context = { ...context, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
                [admittedAccountActionRequester]: lifetime.scope,
                externalActionTarget: undefined, bypassApprovals: false };
        }
    }
    if (lifetime?.isCurrent() && pressedOnOwnPage && caller?.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1
        && isDiscussionPostActionIdV1(actionId) && isPluginActionInputRecord(input.input)
        && input.input.anchorTask !== undefined && isPluginActionInputRecord(input.input.content)
        && input.input.content.taskChangeRequest === true) {
        // An active Task detail sends the person's own Activity comment after delivery.
        context = { ...context, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
            [admittedAccountActionRequester]: lifetime.scope,
            externalActionTarget: undefined, bypassApprovals: false };
    }
    if (caller?.pluginId === DESIGN_BUILD_ADD_PICTURE_ACTION_REF_V1.pluginId && isCloudDesignPreviewOwnerActionIdV1(actionId)
        && isPluginActionInputRecord(input.input) && input.input.cloudDestination !== undefined
        && isDirectActiveMountedUi(input, binding.context)) {
        const lifetime = input.actionAccountLifetime;
        if (!lifetime?.isCurrent()) return failure('unavailable', 'action_account_scope_changed');
        // The current Studio mount supplies this native owner control. Preserve the Home
        // fence and ordinary UI confirmations while Directory custody admits the Cloud target.
        context = { ...context, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
            [admittedAccountActionRequester]: lifetime.scope,
            externalActionTarget: undefined, bypassApprovals: false,
            // The person's own page keeps the ordinary confirmations; any other page's change is asked about first.
            ...(spec.safety === 'safe' || isPressOnOwnComputersPage(input, binding.context)
                ? {} : { requesterReviewRequired: true as const }) };
    }
    if (input.sessionAddress !== undefined) {
        // The Computer owner takes this Session from the invocation, while its input names the Machine.
        const lifetime = input.actionAccountLifetime;
        const fromComputerSessionPicker = actionId === COMPUTER_TARGETS_LIST_ACTION_ID_V1 && caller !== null
            && lifetime?.isCurrent() === true && isDirectActiveMountedUi(input, binding.context)
            && areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, input.sessionAddress.serverId);
        const address = fromComputerSessionPicker
            ? validateContributedActionSessionAddressV1({ sessionAddress: input.sessionAddress,
                selectionScope: lifetime, callerPluginId })
            : validateActionSessionAddressV1({ actionId, sessionTarget: spec.sessionTarget,
                input: input.input, sessionAddress: input.sessionAddress,
                admittedParentSessionTargets: input.admittedParentSessionTargetsV1 });
        if (!address.ok) return failure('invalid_payload', address.errorCode);
        const routedContext = routePluginActionSessionContext(context, address.sessionAddress,
            fromComputerSessionPicker || ('workflowOrigin' in address && address.workflowOrigin === true));
        if (!routedContext) return failure('unavailable', 'action_scope_restricted');
        context = routedContext;
    }
    const mountHome = input.actionAccountLifetime?.scope.serverId;
    const claimSend = input[claimPressedSessionSend]
        // The plugin's mounted UI made this call itself, without an Action of its own around it.
        ?? (caller && mountHome && isPressOnOwnComputersPage(input, binding.context)
            ? createConfirmedSessionSendClaimV1({ serverId: mountHome }, areServerProfileIdentifiersEquivalent) : undefined);
    const pressedSend = claimSend?.(actionId, input.input, context.serverId ?? undefined);
    if (pressedSend) context = { ...context, presentUserSessionSend: pressedSend };
    const selection = input.mountedSelectionSignal;
    const requester = context[admittedAccountActionRequester];
    const linkedReview = actionId === 'review.get' && selection && lifetime
        && (!requester || areServerAccountScopesEqual(requester, lifetime.scope))
        && (!context.expectedAccountId || context.expectedAccountId === lifetime.scope.accountId)
        && (!context.serverId || areServerProfileIdentifiersEquivalent(context.serverId, lifetime.scope.serverId))
        ? ReviewGetHttpBodyV1Schema.safeParse(input.input).data : undefined;
    const reviewedParent = readHostAdmittedReviewedParentV1(context.hostReviewedChild);
    const execute = (operand: PluginUiJsonValueV1 | undefined) => reviewedParent ? invokeHostReviewedChildV1({
        parent: reviewedParent, context,
        child: { action: actionId, role: 'actions.execute', input: operand ?? {} },
        admittedReview: { action: actionId, role: 'actions.execute', surface: 'plugin' },
        execute: (operand, childContext, childActionId) => binding.execute(childActionId, operand, childContext),
    }) : binding.execute(actionId, operand, context);
    let result: ActionExecuteResult;
    if (linkedReview && selection && lifetime) {
        // The native selection has an exact Account even for a passive read.
        // Keep all caller authority and address the one signed read to that Account.
        context = { ...context, serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId };
        if (linkedReview.roundOrdinal !== undefined) {
            result = await execute(linkedReview);
        } else {
            const { shareMountedEntryReviewGet } = await import('@/sync/engine/reviews/detail');
            result = await shareMountedEntryReviewGet(lifetime, linkedReview.reviewId, selection, includeContentArtifact =>
                execute(includeContentArtifact ? { ...linkedReview, includeContentArtifact: true } : linkedReview));
            if (result.ok && isPluginActionInputRecord(result.result)) {
                // The first caller asked for metadata. Only the host opens the bundled record.
                const { contentArtifact: _hostRecord, contentArtifactUnchanged: _hostValidator, ...metadata } = result.result;
                result = { ...result, result: metadata };
            }
        }
    } else result = await execute(input.input);
    if (result.ok) {
        if (isSessionListActionId(actionId) && input.actionAccountLifetime) {
            // The host validated these rows before disclosure. Recent menus
            // retain the same exact-address custody as the native picker.
            const list = result.result as PublicActionResultById['session.list'];
            if (!('view' in list)) {
                for (const row of list.sessions) {
                    if (typeof row.serverId === 'string' && row.serverId.length > 0) {
                        registerHostSelectedActionSessionAddressV1(input.actionAccountLifetime, callerPluginId,
                            { serverId: row.serverId, sessionId: row.id });
                    }
                }
            }
        }
        return { ok: true, result: projectNativeJsonValueForTransport(result.result),
            ...(result.automationNotices ? { automationNotices: result.automationNotices } : {}) };
    }
    const projected = projectHostActionFailure(result, input.actionRequestId);
    const outcome = spec.sideEffectClass === 'read'
        ? actionOutcomeUnknownFailure(projected.code, true, input.input, projected) ?? projected
        : projected;
    return result.automationNotices ? { ...outcome, automationNotices: result.automationNotices } : outcome;
}

/** What the executor must know about a page whose code another person's computer supplied. */
export function readForeignPluginPage(origin: PluginSurfacePageOrigin | undefined, scope: ServerAccountScope | undefined): ActionExecutorContext['foreignPage'] {
    if (!isPluginPageCodeForeign(origin, scope)) return undefined;
    return { machineId: (origin?.kind === 'machine' && origin.machineId) || null,
        readSessionMachineId: sessionId => scope && readMachineControlTargetForSession({ ...scope, sessionId })?.machineId };
}

/**
 * A plugin's own Action runs for such a page only on that page's computer. One that only a person may run
 * keeps its own rule: such a page never counts as the person, so it is asked about or refused.
 */
function refuseForeignPageAction(input: DispatchPluginSurfaceActionInput, action: PluginUiActionProjection | null | undefined,
    page: ActionExecutorContext['foreignPage']): PluginSurfaceActionDispatchOutcome | null {
    if (!page || !action || action.personOnly === true) return null;
    const target = input.hostAction?.context?.externalActionTarget;
    const machineId = target?.kind === 'machine' ? target.machineId
        : target?.kind === 'session' ? page.readSessionMachineId(target.sessionId) : input.contributedAction?.machineId;
    return action.execution.target === 'daemon' && machineId !== undefined && machineId === page.machineId ? null
        : projectHostActionFailure(createForeignPageRefusalV1(), input.actionRequestId);
}

function projectHostActionFailure(result: ActionExecuteFailure, actionRequestId?: string) {
    const fromForeignPage = isPluginActionInputRecord(result.details) && result.details.cause === FOREIGN_PAGE_REFUSAL_CAUSE;
    return projectPluginActionFailure({ ...result, code: result.errorCode,
        message: fromForeignPage ? t('pluginRuntime.pageFromOtherComputer') : result.error,
        details: result.details as PluginUiJsonValueV1 | undefined, requestId: result.requestId ?? actionRequestId });
}

/**
 * Whether the person's own Account does this work, so that the Machine a page is open on has no part in it.
 * Input that an App Action's own schema refuses names no place, so it doesn't count.
 */
export function isOwnAccountWork(action: DispatchPluginSurfaceActionInput['action'], actionInput: unknown,
    readDeclared?: () => PluginUiActionProjection | null | undefined): boolean {
    const hostActionId = PluginInvocableActionIdSchema.safeParse(action);
    if (!hostActionId.success) {
        const declared = readDeclared?.();
        return declared?.execution.target === 'account' && readPluginUiAccountExecutableOrigin(declared) !== null;
    }
    const spec = getActionSpec(hostActionId.data);
    const operand = spec.inputSchema.safeParse(actionInput ?? {});
    return operand.success && resolveActionExecutionPlacementForInput(spec, operand.data, { kind: 'plugin' }, 'plugin') === 'account';
}

/** Execution and Resource admission stamp exactly the same mounted caller. */
function mountedHostActionContext(input: DispatchPluginSurfaceActionInput, caller: MountedPluginActionCaller | null,
    clientCaller: Extract<NonNullable<DispatchPluginSurfaceActionInput['invocation']>, { kind: 'clientPluginAction' }>['clientActionBinding'] | null,
    actionId: ActionId, originSurface?: ReturnType<typeof readActionOriginSurface>,
    /** The mounted press is the provenance for a Workflow start or a Task transition. */
    personBegan = (actionId === INTERNAL_TASK_TRANSITION_ACTION_ID_V1 && input[startedByPersonPress] !== undefined)
        || (actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && input[startedByPersonPress] === true)): ActionExecutorContext {
    const declarationBinding = caller?.mountedBinding ?? clientCaller;
    const sourceCustody = input.callerSourceCustody ?? declarationBinding?.sourceCustody;
    const { sessionListAccess, resourceActionInvocation: _resourceActionInvocation,
        presentUserSessionSend: _presentUserSessionSend, mountedHostedUiEffect: _mountedHostedUiEffect,
        ...hostContext } = input.hostAction?.context ?? {};
    const resourceCaller = input.resourceCaller;
    // A mounted read belongs to one invocation. Re-derive it at each entry;
    // a nested autonomous Action cannot retain its parent's UI read scope.
    const inheritedSessionListAccess = sessionListAccess === 'mounted_ui' ? undefined : sessionListAccess;
    const pluginCaller = resourceCaller ? {
        pluginId: resourceCaller.pluginId,
        contributionLocalId: resourceCaller.contributionLocalId,
        occurrenceId: resourceCaller.occurrenceId,
        sourceCustody: resourceCaller.sourceCustody,
        ...(resourceCaller.pluginVersion ? { pluginVersion: resourceCaller.pluginVersion } : {}),
    } : caller || clientCaller ? {
        pluginId: caller?.pluginId ?? clientCaller!.pluginId,
        contributionLocalId: caller?.contributionLocalId ?? clientCaller!.contributionLocalId,
        occurrenceId: caller?.occurrenceId ?? clientCaller!.occurrenceId,
        ...(clientCaller && !caller ? { mountedInvocationKind: 'clientPluginAction' as const } : {}),
        ...(declarationBinding?.pluginVersion === undefined ? {} : { pluginVersion: declarationBinding.pluginVersion }),
        ...(sourceCustody === undefined ? {} : { sourceCustody }),
        ...((caller?.materialization ?? clientCaller?.materializationRef) === undefined
            ? {}
            : { materialization: caller?.materialization ?? clientCaller?.materializationRef }),
        ...(personBegan ? { startedBy: 'user' as const } : {}),
    } : undefined;
    const foreignPage = caller ? readForeignPluginPage(input.callerPageOrigin, input.actionAccountLifetime?.scope) : undefined;
    const pageBinding = caller && hostContext.externalActionTarget === undefined ? input.contributedAction : undefined;
    const pageServerId = pageBinding?.accountLifetime?.scope.serverId ?? pageBinding?.serverId ?? hostContext.serverId;
    // Nobody chose the page's Machine for this call. The person's own Account work, with what it says and their
    // sign-in, goes there only when they are known to manage it; otherwise it finds one of their own Machines.
    // Run summaries and repository history read the person's Account at Home.
    // The installation Machine is unrelated to these reads.
    const repositoryRunHistory = actionId === WORKFLOW_RUN_LIST_ACTION_ID_V1
        && isPluginActionInputRecord(input.input) && input.input.repositoryWorkflows !== undefined;
    const homeRunRead = (isWorkflowRunSummaryActionIdV1(actionId) || repositoryRunHistory)
        && foreignPage === undefined && !clientCaller && !resourceCaller;
    const sparesPageMachine = pageBinding !== undefined && (homeRunRead
        || (isOwnAccountWork(actionId === ACTION_INVOKE_ACTION_ID_V1 ? input.action : actionId, input.input, () => {
            const identity = resolveContributedActionIdentity(input);
            return identity ? input.resolveContributedAction?.(identity) : null;
        }) && !canManageMachine(resolveServerScopedMachine(getStorage().getState(), pageServerId, pageBinding.machineId))));
    const context: ActionExecutorContext = {
        ...hostContext,
        ...(foreignPage ? { foreignPage } : {}),
        ...(pageBinding ? { serverId: pageServerId } : {}),
        ...(pageBinding && !sparesPageMachine
            ? { externalActionTarget: { kind: 'machine' as const, machineId: pageBinding.machineId } } : {}),
        // The person's own page may name another computer; the Home and that computer decide. A page
        // that another person supplied stays on theirs: its input alone is judged below, not the address.
        ...(caller && !foreignPage && hostContext.externalActionTarget?.kind === 'machine' && hostContext.executionRunTargetMachineId !== undefined
            ? { executionRunTargetMachineId: hostContext.externalActionTarget.machineId } : {}),
        ...(sparesPageMachine && hostContext.executionRunTargetMachineId === pageBinding?.machineId
            ? { executionRunTargetMachineId: undefined } : {}),
        ...(inheritedSessionListAccess === undefined ? {} : { sessionListAccess: inheritedSessionListAccess }),
        // Admission belongs to the continued parent, not an Action it invokes.
        ...(clientCaller || resourceCaller ? { bypassApprovals: false } : {}),
        ...(input.actionRequestId ? { actionRequestId: input.actionRequestId } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
        surface: 'plugin',
        ...createPluginActionCallerContext(pluginCaller),
        // Only the actual mounted UI may browse its Account's Sessions. This
        // read scope does not grant human authority or flow into autonomous
        // client Action continuations, Voice, or a stricter inherited corpus.
        ...(isSessionListActionId(actionId) && caller && !clientCaller && (input.invocationSurface ?? 'ui') === 'ui'
            && inheritedSessionListAccess === undefined
            ? { sessionListAccess: 'mounted_ui' as const }
            : {}),
    };
    return originSurface && context.actionCaller?.kind === 'plugin'
        ? { ...context, actionCaller: { ...context.actionCaller, originSurface } }
        : context;
}

/** Carry the resolved host authority alongside the exact mounted plugin caller. */
function contributedRelayContext(context: ActionExecutorContext, surface: PluginSurfaceActionInvocationSurface,
    authority: ActionRequiredAuthority): ActionExecutorContext {
    return { ...context, surface, ...(context.actionCaller?.kind === 'plugin' ? {} : { authority }) };
}

/** Admit a borrowed host Resource without invoking the read effect. */
export async function preparePluginSurfaceHostRead(input: DispatchPluginSurfaceActionInput,
    actionId: ActionId): Promise<PluginSurfaceActionDispatchOutcome> {
    const stopped = preflightFailure(input);
    if (stopped) return stopped;
    const caller = resolveMountedPluginActionCaller(input);
    if (!caller) return failure('unavailable', 'plugin_mounted_caller_unavailable');
    const spec = getActionSpec(actionId);
    const context = mountedHostActionContext(input, caller, null, actionId);
    if (!spec.surfaces.plugin || !spec.pluginCallerPolicy
        || !isPluginActionCallerPolicySatisfied(spec.pluginCallerPolicy, context.actionCaller)) {
        return failure('unavailable', 'plugin_action_caller_forbidden');
    }
    const prepare = input.hostAction?.execute.prepare;
    if (!prepare) return failure('unavailable', 'action_prepare_unavailable');
    const prepared = await prepare(actionId, input.input, context);
    const late = preflightFailure(input);
    if (late) return late;
    if (prepared.kind === 'settled') return prepared.result.ok
        ? failure('unavailable', 'plugin_resource_admission_unavailable')
        : projectPluginActionFailure({ ...prepared.result, code: prepared.result.errorCode, message: prepared.result.error,
            details: prepared.result.details as PluginUiJsonValueV1 | undefined,
            requestId: prepared.result.requestId ?? input.actionRequestId });
    const resourceInput = input.input;
    if (actionId === CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1 && resourceInput
        && typeof resourceInput === 'object' && 'teamCredential' in resourceInput) {
        return failure('denied', 'plugin_quota_personal_scope_required');
    }
    return { ok: true, result: null };
}

async function executeContributedAction(
    input: DispatchPluginSurfaceActionInput,
    accountSuccessor?: PluginUiActionProjection,
): Promise<PluginSurfaceActionDispatchOutcome> {
    const identity = resolveContributedActionIdentity(input);
    if (!identity) return preInvocationFailure('invalid_payload', 'plugin_surface_action_reference_invalid');
    if (input.onHeld && (identity.pluginId !== TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1
        || identity.localId !== TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1 || !input.actionRequestId
        || !input.mountedDepartureSignal || input.mountedDepartureSignal.aborted
        || input.invocation || input.admissionOnly || input.readObservation || input.sessionAddress
        || input.targetedOperation || input.actionFile
        || input.hostAction?.context?.approvedActionReplay || input.hostAction?.context?.externalActionTarget
        || !isOwnActivePage(input, identity, input.hostAction?.context))) {
        return preInvocationFailure('unavailable', 'plugin_surface_held_action_unavailable');
    }
    const foreignPage = readString(input.callerContributionLocalId)
        ? readForeignPluginPage(input.callerPageOrigin, input.actionAccountLifetime?.scope) : undefined;
    if (!foreignPage && input.environmentDatabaseTarget && input.hostAction && identity.pluginId === input.callerPluginId) {
        const externalActionTarget = resolveEnvironmentDatabaseSurfaceActionTarget(
            input.environmentDatabaseTarget, identity, input.input, 'pageRead');
        if (externalActionTarget) {
            const result = await input.hostAction.execute(ACTION_INVOKE_ACTION_ID_V1, { action: identity, input: input.input }, {
                ...input.hostAction.context, signal: input.signal, actionRequestId: input.actionRequestId,
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                externalActionTarget, bypassApprovals: false,
            });
            return result.ok ? { ok: true, result: projectNativeJsonValueForTransport(result.result) }
                : projectPluginActionFailure({ ...result, code: result.errorCode, message: result.error,
                    details: result.details === undefined ? undefined : projectNativeJsonValueForTransport(result.details),
                    requestId: result.requestId ?? input.actionRequestId });
        }
    }
    if (input.resourceCaller && (input.callerBinding || input.invocation || input.callerContributionLocalId
        || input.callerPluginId !== input.resourceCaller.pluginId || !input.requiredReadOnly)) {
        return preInvocationFailure('invalid_payload', 'plugin_action_resource_caller_invalid');
    }
    const hasMountedContribution = Boolean(readString(input.callerContributionLocalId));
    const caller = hasMountedContribution
        ? resolveMountedPluginActionCaller(input)
        : null;
    if (hasMountedContribution && !caller) {
        input.onPreInvocationUnavailable?.();
        return preInvocationFailure('unavailable', 'plugin_mounted_caller_unavailable');
    }
    if (caller && input.invocation) {
        return preInvocationFailure('invalid_payload', 'plugin_surface_action_invocation_ambiguous');
    }

    const lifetime = input.actionAccountLifetime ?? input.contributedAction?.accountLifetime;
    const memberCarrier = caller && !foreignPage && lifetime && !input.admissionOnly && !input.actionFile
        && input.expectedContributorOccurrenceId === undefined && readActionOriginSurface(input) === 'ui'
        && input.hostAction?.context?.externalActionTarget === undefined
        ? readEnvironmentTelemetryActionCarrier(projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1,
            { action: identity, input: input.input }), input.input)
        : undefined;
    const memberRead = memberCarrier?.kind === 'environmentMemberRead';
    if (memberRead) {
        if (!lifetime || !areServerProfileIdentifiersEquivalent(memberCarrier.serverId, lifetime.scope.serverId)) {
            return preInvocationFailure('unavailable', 'plugin_surface_action_projection_unavailable');
        }
        const binding = { machineId: memberCarrier.machineId, serverId: lifetime.scope.serverId, accountLifetime: lifetime };
        const acquired = await acquirePluginSurfaceMachineAction({ ...input, contributedAction: binding,
            originSurface: readActionOriginSurface(input) ?? undefined }, identity, binding);
        const stopped = preflightFailure(input);
        if (stopped) return stopped;
        if (acquired && 'ok' in acquired) return acquired;
        if (!acquired) return preInvocationFailure('unavailable', 'plugin_surface_action_projection_unavailable');
        // Home admits reads on the Environment's addressed Collector. The mount's
        // Machine availability describes a different binding, which may be absent.
        input = { ...acquired, isContributedActionAvailable: undefined };
    }

    // Targeted mounts may omit callees, including their own plugin's
    // Actions. Resolve that demand through the same loader as nested Actions,
    // before admission; a pending failure still uses the facade's readiness waiter.
    if (!input.resolveContributedAction?.(identity)) {
        const acquired = await acquirePluginSurfaceContributedAction(input, identity, input.contributedAction);
        const stopped = preflightFailure(input);
        if (stopped) return stopped;
        if (acquired && 'ok' in acquired) return acquired;
        if (acquired) input = acquired;
    }
    // Join Account startup before borrowing any executable occurrence. The
    // initial declaration only determines whether this is a client Action.
    let accountExecution: SettledPluginAccountExecution | undefined;
    const accountLifetime = input.actionAccountLifetime;
    const initialAction = input.resolveContributedAction?.(identity);
    if (accountSuccessor && !arePluginSurfaceContributedActionExecutionsEqual(accountSuccessor, initialAction)) {
        return clientActionFailure('plugin_action_generation_retired', { actionHandlerInvocation: 'notStarted' });
    }
    const machineClientOrigin = initialAction?.execution.target === 'client'
        && !readPluginUiAccountExecutableOrigin(initialAction) ? initialAction.executionOrigin : null;
    const handoffInput = !accountSuccessor && machineClientOrigin && input.readPluginUiProjection
        && !isPluginSurfaceClientActionOccurrencePinned(input) ? input : undefined;
    // A Machine-projected client executable belongs to that exact occurrence,
    // regardless of which adapter invokes it. Home scope remains Account-owned.
    if (machineClientOrigin && accountLifetime) {
        input = { ...input, contributedAction: input.contributedAction ?? {
            machineId: getPluginMachineExecutionOriginRef(machineClientOrigin).machineId,
            serverId: accountLifetime.scope.serverId,
            accountLifetime,
        } };
    }
    if (!input.admissionOnly && input.clientAction && accountLifetime
        && !machineClientOrigin && !isPluginSurfaceClientActionOccurrencePinned(input)
        && initialAction?.execution.target === 'client') {
        const retirement = new AbortController();
        const link = accountLifetime.onRetire(() => retirement.abort());
        const cancellation = mergeAbortSignals([input.signal, retirement.signal]);
        try {
            const admission = await settlePluginAccountExecution(readPluginAccountAvailability(accountLifetime.scope),
                identity.pluginId, cancellation.signal);
            const stopped = preflightFailure(input);
            if (stopped) return stopped;
            if (!admission || !accountLifetime.isCurrent()) {
                return clientActionFailure('plugin_action_generation_retired', { actionHandlerInvocation: 'notStarted' });
            }
            if (admission.kind === 'unavailable') return clientActionFailure(admission.code, { actionHandlerInvocation: 'notStarted' });
            accountExecution = admission;
        } finally {
            link.dispose();
            cancellation.dispose();
        }
    }
    let projectedAction = resolveProjectedContributedAction(input, identity);
    // A retained declaration can precede its Machine binding or exact client
    // registration. Both placements borrow this mount's existing admission
    // waiter, never replaying an already-entered Account caller.
    const declaredAction = projectedAction ?? input.resolveContributedAction?.(identity);
    const refused = refuseForeignPageAction(input, declaredAction, foreignPage);
    if (refused) return refused;
    // Explicit daemon placement uses the same whole-Action target admission
    // and requester transport as Account Actions. The mounting Machine does
    // not own readiness for an Action addressed to another Machine. A Voice
    // provider addressing its own Machine stays with that Machine's binding,
    // and so does a relayed selection: only that binding carries it.
    const selectedTarget = input.hostAction?.context?.externalActionTarget;
    const relaysSelection = input.targetedOperation !== undefined && input.selectedActionInput !== undefined
        && !matchesTargetedOperationAction(input.action, input.targetedOperation);
    if (!input.admissionOnly && declaredAction?.execution.target === 'daemon'
        && selectedTarget?.kind === 'machine'
        && !((input.invocationSurface === 'voice' || relaysSelection) && selectedTarget.machineId === input.contributedAction?.machineId)
        && input.admittedDaemonChild?.source !== 'pinnedCommand'
        && !input.resourceCaller && !input.requiredReadOnly && !input.readObservation && !input.actionFile) {
        const selected = settleSelectedTargetedOperation(input, identity, caller);
        if (!selected.ok) return selected;
        if (selected.relay) return preInvocationFailure('unsupported_method', 'plugin_surface_targeted_selection_relay_unsupported');
        const lifetime = input.actionAccountLifetime ?? input.contributedAction?.accountLifetime;
        const context = mountedHostActionContext(input, caller,
            input.invocation?.kind === 'clientPluginAction' ? input.invocation.clientActionBinding : null,
            ACTION_INVOKE_ACTION_ID_V1, readActionOriginSurface(input));
        const serverId = lifetime?.scope.serverId ?? context.serverId;
        const accountId = lifetime?.scope.accountId ?? context.expectedAccountId ?? context.runtimeAccountId;
        if (!serverId || !accountId) return clientActionFailure('plugin_surface_account_action_unavailable');
        const machineAccess = readContributedActionMachineAccess(identity,
            resolveServerScopedMachine(getStorage().getState(), serverId, selectedTarget.machineId), accountId);
        if (typeof machineAccess === 'object') return preInvocationFailure(machineAccess.code, machineAccess.code, machineAccess);
        try {
            const accountScope = { serverId, accountId };
            // A Review's decision is complete; only an unreviewed own-page press asks whose Account it is.
            const reviewed = carriesAdmittedReview(input);
            const intent = reviewed || caller && isDirectActiveMountedUi(input, input.hostAction?.context)
                ? await settleDaemonActionPresentUserIntent(input, identity, declaredAction, selected.input, undefined, false, {
                    binding: { machineId: selectedTarget.machineId, serverId, accountLifetime: lifetime },
                    ...(reviewed ? {} : { accountScope }),
                })
                : null;
            if (intent && !intent.ok) return intent;
            const stopped = preflightFailure(input);
            if (stopped) return stopped;
            const authority = await contributedInvocationAuthority(input, serverId);
            input.onInvocationAdmitted?.();
            // What the person saw came from this Machine's plugin version, so only that version may run it.
            const expectedContributorOccurrenceId = selectedTarget.machineId === input.contributedAction?.machineId
                && !declaredAction.unpinnedCarrier ? declaredAction.occurrenceId : undefined;
            const confirmed = intent?.confirmedInvocation && { ...intent.confirmedInvocation.input,
                ...(expectedContributorOccurrenceId === undefined ? {} : { expectedContributorOccurrenceId }) };
            const confirmedInvocation = confirmed && { input: confirmed,
                inputDigest: fingerprintPluginAccountActionConfirmation({ input: confirmed, pluginId: identity.pluginId }) };
            const result = await executeContributedActionAtRuntimeHost({ accountScope, expectedContributorOccurrenceId,
                action: identity,
                definition: declaredAction.unpinnedCarrier ? undefined : projectedActionToDefinition(declaredAction, input.pluginUiProjection ?? null),
                execution: declaredAction.execution, useSelectedHost: true,
                input: confirmedInvocation ? confirmedInvocation.input.input : selected.input,
                ...(confirmedInvocation ? { confirmedInvocation } : {}),
                activeOwnHostedUi: isActivePressedAction(input, identity, input.hostAction?.context, declaredAction),
                signal: input.signal ?? new AbortController().signal,
                context: contributedRelayContext(context, input.invocationSurface ?? 'ui', authority),
                executeLocal: () => { throw new PluginError({ code: 'plugin_surface_contributed_action_unavailable' }); } });
            return { ok: true, result: projectNativeJsonValueForTransport(result) };
        } catch (error) { return clientActionPreparationFailure(error); }
    }
    if (!memberRead && !input.admissionOnly && declaredAction && input.settleContributedAction) {
        const readiness = await input.settleContributedAction(identity, { signal: input.signal,
            machineAvailability: input.machineAvailability,
            requestId: input.actionRequestId, placement: declaredAction.execution.target, expectedAction: declaredAction });
        if (!readiness.ok) return readiness;
        const stopped = preflightFailure(input);
        if (stopped) return stopped;
        input = { ...input, contributedAction: readiness.binding };
        projectedAction = resolveProjectedContributedAction(input, identity);
        // A cold mount can settle during readiness without naming this Action (a chosen
        // editor's mount on a shared Machine). The readiness-bound Machine's projection
        // owns it; acquire through the same owner the pre-admission step uses.
        if (!projectedAction && readiness.binding) {
            const acquired = await acquirePluginSurfaceContributedAction(input, identity, readiness.binding);
            const stoppedAcquisition = preflightFailure(input);
            if (stoppedAcquisition) return stoppedAcquisition;
            if (acquired && 'ok' in acquired) return acquired;
            if (acquired) {
                input = acquired;
                projectedAction = resolveProjectedContributedAction(input, identity);
            }
        }
        // Exact mounts keep their captured declaration. An Account startup
        // join leaves the caller unpinned through executable activation.
        if (!accountExecution && projectedAction && !resolvePluginUiExecutionDeclaration(declaredAction, { current: projectedAction })) {
            return preInvocationFailure('stale_surface', 'plugin_ui_generation_retired');
        }
    }
    if (accountExecution && input.readPluginUiProjection) {
        input = { ...input, pluginUiProjection: input.readPluginUiProjection() };
    }
    if (input.onHeld && projectedAction?.execution.target !== 'account') {
        return preInvocationFailure('unavailable', 'plugin_surface_held_action_unavailable');
    }
    if (!projectedAction) {
        if (declaredAction?.execution.target === 'client' && input.expectedContributorOccurrenceId !== undefined
            && declaredAction.occurrenceId !== input.expectedContributorOccurrenceId) {
            return clientActionFailure('plugin_action_generation_retired', { actionHandlerInvocation: 'notStarted' });
        }
        input.onPreInvocationUnavailable?.();
        return preInvocationFailure('unavailable', 'plugin_surface_action_projection_unavailable');
    }
    // A listed row can precede its Machine's occurrence. The schema read, the person's question and
    // the execution all name that occurrence, so the Machine's own declaration supplies it once, here.
    if (input.contributedAction && projectedAction.execution.target === 'daemon' && projectedAction.occurrenceId === undefined
        && projectedAction.dangerLevel !== 'safe' && projectedAction.approvalScope !== 'environment') {
        const acquired = await acquirePluginSurfaceMachineAction(input, identity, input.contributedAction);
        const stopped = preflightFailure(input);
        if (stopped) return stopped;
        if (acquired && 'ok' in acquired) return acquired;
        const declared = acquired && resolveProjectedContributedAction(acquired, identity);
        if (!acquired || declared?.execution.target !== 'daemon') {
            return preInvocationFailure('unavailable', 'plugin_surface_action_projection_unavailable');
        }
        input = acquired;
        projectedAction = declared;
    }
    if (input.requiredDangerLevel === 'safe' && projectedAction.dangerLevel !== 'safe') {
        return failure('denied', 'plugin_action_read_requires_safe', { actionHandlerInvocation: 'notStarted' });
    }
    if (projectedAction.execution.target === 'client' && input.hostAction?.context?.interactivePresentation === 'unavailable') {
        return preInvocationFailure('unavailable', 'action_interactive_review_required');
    }
    if ((input.requiredReadOnly || input.readObservation) && projectedAction.execution.target === 'client') {
        return preInvocationFailure('denied', 'plugin_action_read_only_required');
    }
    if (input.resourceCaller && projectedAction.execution.target === 'daemon') {
        return preInvocationFailure('unavailable', 'plugin_action_resource_placement_unavailable');
    }
    if (!isContributedActionEnabled(identity, input.invocationSurface ?? 'ui', input.hostAction?.context)) {
        return contributedActionTurnedOffFailure(identity);
    }
    if (input.admissionOnly) {
        if (!projectedAction.surfaces.includes(input.invocationSurface ?? 'ui')) {
            return preInvocationFailure('denied', 'plugin_action_surface_unavailable');
        }
        const admitted = await settleDaemonActionPresentUserIntent(input, identity, projectedAction, input.input);
        if (!admitted.ok) return admitted;
        const stopped = preflightFailure(input);
        if (stopped) return stopped;
        if (!resolvePluginUiExecutionDeclaration(projectedAction, { current: resolveProjectedContributedAction(input, identity) })) {
            return preInvocationFailure('stale_surface', 'plugin_ui_generation_retired');
        }
        return { ok: true, result: { admitted: true } };
    }
    // Execution placement is chosen after the selected-operation carrier is
    // settled, so a client Action cannot bypass ownership, comparison, or
    // Connected-Account reconstruction that a daemon Action must satisfy.
    const settlement = settleSelectedTargetedOperation(input, identity, caller);
    if (!settlement.ok) return settlement;
    const runMachineAccountAction = async (
        dispatch: DispatchPluginSurfaceActionInput,
        action: PluginUiActionProjection,
        accountScope: ServerAccountScope,
        value: PluginUiJsonValueV1 | undefined,
        readOnly: boolean,
        sourceMachineId?: string,
        portableMachinePlacement?: true,
        runLocally?: (input: DispatchPluginSurfaceActionInput) => Promise<PluginSurfaceActionDispatchOutcome>,
    ): Promise<PluginSurfaceActionDispatchOutcome> => {
        if (action.execution.target !== 'account') return clientActionFailure('plugin_surface_account_action_unavailable');
        const execution = action.execution;
        const run = async (input: DispatchPluginSurfaceActionInput): Promise<PluginSurfaceActionDispatchOutcome> => {
            const context = mountedHostActionContext(input, caller,
                input.invocation?.kind === 'clientPluginAction' ? input.invocation.clientActionBinding : null, 'action.invoke',
                undefined, isOwnActivePage(input, identity, input.hostAction?.context));
            const authority = await contributedInvocationAuthority(input, accountScope.serverId);
            let localInput: DispatchPluginSurfaceActionInput | undefined;
            try {
                const result = await executeContributedActionAtRuntimeHost({ accountScope, action: identity, execution,
                    definition: projectedActionToDefinition(action, input.pluginUiProjection ?? null),
                    input: value, sourceMachineId, readOnly, preferredMachineId: input.contributedAction?.machineId,
                    waitForAccountReadiness: readOnly ? input.waitForAccountReadiness : undefined,
                    activeOwnHostedUi: isActivePressedAction(input, identity, input.hostAction?.context, action),
                    // A portable Account custody id is outside the admitting Machine's occurrence namespace.
                    expectedContributorOccurrenceId: portableMachinePlacement ? undefined : action.occurrenceId,
                    ...(sourceMachineId || isActionSessionReadSetV1(action.sessionTarget) ? { useSelectedHost: true as const } : {}),
                    signal: input.signal ?? new AbortController().signal,
                    context: contributedRelayContext(context, input.invocationSurface ?? 'ui', authority),
                    onRelayAdmitted: input.onInvocationAdmitted,
                    executeLocal: () => {
                        if (!runLocally) throw new PluginError({ code: 'plugin_surface_account_action_unavailable' });
                        localInput = input;
                    } });
                if (localInput && runLocally) return runLocally(localInput);
                const lifetime = input.actionAccountLifetime ?? input.contributedAction?.accountLifetime;
                if (!readOnly && lifetime?.isCurrent() !== false) {
                    acknowledgeActionWorkspaceFileWrite(accountScope, value, result);
                }
                return { ok: true, result: result as PluginUiJsonValueV1 };
            } catch (error) {
                const stopped = input.waitForAccountReadiness && input.signal?.aborted ? preflightFailure(input) : null;
                return stopped ?? clientActionPreparationFailure(error);
            }
        };
        return dispatch.spokenActionRequest && (dispatch.invocationSurface ?? 'ui') === 'voice'
            ? executePreparedPluginSurfaceAction({ input: dispatch, identity, action, normalizedInput: value, run })
            : run(dispatch);
    };
    // Machine-hosted Account effects enter their existing whole-Action owner.
    // A selected file stays with the runtime that opened it until the admitted Machine child consumes it.
    const sourceMachineId = readPluginUiContributionMachineId(projectedAction);
    const accountOrigin = readPluginUiAccountExecutableOrigin(projectedAction);
    // An Action that prefers the invoking App still runs on its computer when only that computer has the plugin.
    if (projectedAction.execution.target === 'account' && !input.actionFile
        && !input.readObservation && (!accountOrigin && sourceMachineId
            || accountOrigin && (projectedAction.execution.requiresNativeHttp === true
                || !projectedAction.execution.invokingUi && !input.resourceCaller
                && !resolveClientContributedActionSelection(input, identity, projectedAction))
            && !await resolvesAccountActionLocally({ accountScope: accountOrigin, action: identity,
                execution: projectedAction.execution, input: settlement.input, context: input.hostAction?.context ?? {} }))) {
        if (input.onHeld) return preInvocationFailure('unavailable', 'plugin_surface_held_action_unavailable');
        if (input.resourceCaller?.sessionId && isActionSessionReadSetV1(projectedAction.sessionTarget)) {
            return preInvocationFailure('unavailable', 'plugin_action_resource_placement_unavailable');
        }
        if (settlement.relay) return preInvocationFailure('unsupported_method', 'plugin_surface_targeted_selection_relay_unsupported');
        const lifetime = input.actionAccountLifetime ?? input.contributedAction?.accountLifetime;
        const serverId = lifetime?.scope.serverId ?? input.hostAction?.context?.serverId ?? readPluginUiContributionOrigin(projectedAction)?.serverId;
        const accountId = lifetime?.scope.accountId ?? input.hostAction?.context?.expectedAccountId;
        if (!serverId || !accountId) return clientActionFailure('plugin_surface_account_action_unavailable');
        const readOnly = pluginActionDeclarationIsReadOnlyForInput(
            projectedAction.accountActionDeclaration ?? projectedAction, settlement.input);
        if (input.requiredReadOnly && !readOnly) {
            return clientActionFailure('plugin_action_read_only_required');
        }
        return runMachineAccountAction(input, projectedAction, { serverId, accountId }, settlement.input, readOnly,
            sourceMachineId ?? undefined, accountOrigin ? true : undefined,
            localInput => prepareAndRun({ ...localInput, spokenActionRequest: undefined }, projectedAction, identity, settlement, true));
    }
    return prepareAndRun(input, projectedAction, identity, settlement);

    async function prepareAndRun(
        input: DispatchPluginSurfaceActionInput, projectedAction: PluginUiActionProjection,
        identity: PluginContributionIdentityV1, settlement: SettledSelectedTargetedOperation, localAccountPlacement?: true,
    ): Promise<PluginSurfaceActionDispatchOutcome> {
        if (projectedAction.execution.target === 'account' && accountOrigin
            && areServerAccountScopesEqual(input.actionAccountLifetime?.scope, accountOrigin)
            && !resolveClientContributedActionSelection(input, identity, projectedAction)) {
            const accountLifetime = input.actionAccountLifetime!;
            await ensureAccountActionExecutable({ identity, action: projectedAction, accountLifetime,
                platform: resolvePluginUiClientExecutablePlatform(), signal: input.signal,
                isCurrent: () => accountLifetime.isCurrent() && input.isCurrent?.() !== false });
            const stopped = preflightFailure(input);
            if (stopped) return stopped;
        }
        // Missing confidential operands enter the existing request producer before
        // either placement's executable schema can reject the value-free input. That
        // producer asks for secret form fields; `secretInputPaths` only hides values.
        if (readActionSecretInputAdmission({ inputHints: projectedAction.inputHints }, settlement.input).missingPaths.length > 0) {
            const targetServerId = projectedAction.execution.target === 'daemon' ? undefined
                : resolveClientContributedActionSelection(input, identity, projectedAction)?.registration.authority?.serverId;
            return prepareContributedActionInvocation(input, identity, projectedAction, settlement.input,
                await contributedInvocationAuthority(input, targetServerId));
        }
        let clientPreparation: PreparedClientContributedAction | undefined;
        let normalizedInput = settlement.input;
        let daemonPreparedInput: Readonly<{ input: unknown }> | undefined;
        let invocationAuthority: ActionRequiredAuthority;
        if (projectedAction.execution.target !== 'daemon') {
            const prepared = await prepareClientContributedAction(input, identity, projectedAction, settlement.input, accountExecution);
            if (!('kind' in prepared)) {
                // The lazy Account declaration can take custody while the Machine
                // answers its schema read. Only an unbound, unstarted call can move.
                if (handoffInput && accountLifetime?.isCurrent() && !preflightFailure(handoffInput)
                    && prepared.reason === 'plugin_action_generation_retired' && prepared.actionHandlerInvocation === 'notStarted') {
                    const successor = resolveProjectedContributedAction(handoffInput, identity);
                    const origin = successor?.execution.target === 'client' ? readPluginUiAccountExecutableOrigin(successor) : null;
                    if (successor && origin && areServerAccountScopesEqual(accountLifetime.scope, origin)) {
                        await handoffInput.settleAcquiredAccountClientAction?.(successor);
                        const stopped = preflightFailure(handoffInput);
                        return stopped ?? executeContributedAction(handoffInput, successor);
                    }
                }
                return prepared;
            }
            clientPreparation = prepared;
            normalizedInput = prepared.preparedInput.input;
            invocationAuthority = prepared.invocationAuthority;
        } else {
            if (input.isContributedActionAvailable?.() === false) {
                input.onPreInvocationUnavailable?.();
                return contributedActionUnavailableFailure('interaction_disabled');
            }
            invocationAuthority = await contributedInvocationAuthority(input);
            const declaration = projectedAction.sessionTarget;
            if (declaration || input.spokenActionRequest) {
                const binding = input.contributedAction;
                if (!binding) return contributedActionUnavailableFailure('binding_missing');
                const projectionScope = { machineId: binding.machineId, serverId: binding.serverId ?? null };
                const projectionRevision = getMachineContributionRegistryProjectionRevision(projectionScope);
                const schemas = await machinePluginActionSchemasRead(binding.machineId, { serverId: binding.serverId ?? null,
                    expectedOccurrenceId: projectedAction.occurrenceId, qualifiedActionId: buildQualifiedPluginContributionKey(identity),
                    ...(input.signal ? { signal: input.signal } : {}) });
                if (!schemas.supported || !schemas.result.ok) return schemas.supported && !schemas.result.ok
                    ? staleDaemonProjectionFailure(schemas.result.code, projectionScope, projectionRevision, binding.accountLifetime, true)
                        ?? clientActionFailure('plugin_surface_action_schemas_unavailable', { actionHandlerInvocation: 'notStarted' })
                    : clientActionFailure('plugin_surface_action_schemas_unavailable', { actionHandlerInvocation: 'notStarted' });
                const invocation = createPluginActionInvocation({ pluginId: identity.pluginId, localId: identity.localId,
                    declaration: projectedAction, inputSchema: schemas.result.inputSchema, occurrenceSignal: input.signal ?? new AbortController().signal,
                    isCurrent: () => input.isCurrent?.() !== false });
                const prepared = invocation.prepare(normalizedInput);
                if (prepared.kind === 'settled') return projectDaemonActionPreparationFailure(prepared.result, projectedAction, normalizedInput, binding);
                normalizedInput = prepared.input;
                daemonPreparedInput = { input: normalizedInput };
            }
        }
        const runPrepared = async (input: DispatchPluginSurfaceActionInput): Promise<PluginSurfaceActionDispatchOutcome> => {
            const admitted = await admitContributedActionSessionTargets(input, identity, projectedAction, normalizedInput, invocationAuthority,
                clientPreparation?.accountReadSetPlacement);
            if (admitted) return admitted;
            if (clientPreparation?.accountReadSetPlacement === 'machine') {
                return runMachineAccountAction({ ...input, spokenActionRequest: undefined }, projectedAction,
                    clientPreparation.initial.registration.accountLifetime!.scope,
                    normalizedInput, true);
            }
            if (projectedAction.execution.target !== 'daemon') {
                if (settlement.relay) {
                    // The relay carrier is a daemon-request field. A client placement
                    // has no channel for it, so the combination is refused at this one
                    // owner instead of executing with the selection silently dropped.
                    return preInvocationFailure('unsupported_method', 'plugin_surface_targeted_selection_relay_unsupported');
                }
                return executeClientContributedAction(input, identity, projectedAction, clientPreparation!, localAccountPlacement);
            }

            if (input.isContributedActionAvailable?.() === false) {
                input.onPreInvocationUnavailable?.();
                return contributedActionUnavailableFailure('interaction_disabled');
            }
            const binding = input.contributedAction;
            if (!binding) {
                input.onPreInvocationUnavailable?.();
                return contributedActionUnavailableFailure('binding_missing');
            }
            if (!memberRead && caller?.materialization && caller.materialization.machineId !== binding.machineId) {
                return preInvocationFailure('unavailable', 'plugin_mounted_caller_unavailable');
            }

            if (input.admittedDaemonChild) {
                const { source, execute } = input.admittedDaemonChild;
                if (!execute || (source === 'selectedPreparation' && !settlement.direct)) return clientActionFailure('admission_unavailable', { actionHandlerInvocation: 'notStarted' });
                // The exact occurrence belongs to the Machine that published the mounted command.
                // An explicitly selected endpoint must use that binding through the original Session.
                if (source === 'pinnedCommand' && selectedTarget?.kind === 'machine' && selectedTarget.machineId !== binding.machineId) {
                    return clientActionFailure('plugin_action_generation_retired', { actionHandlerInvocation: 'notStarted' });
                }
                const currentFailure = preflightFailure(input);
                if (currentFailure) return currentFailure;
                input.onInvocationAdmitted?.();
                const result = await execute(ACTION_INVOKE_ACTION_ID_V1, {
                    action: identity, input: normalizedInput, expectedContributorOccurrenceId: projectedAction.occurrenceId,
                }, { signal: input.signal, externalActionTarget: { kind: 'machine', machineId: binding.machineId } });
                const outcome = result.ok ? { ok: true as const, result: result.result as PluginUiJsonValueV1 }
                    : projectPluginActionFailure({ ...result, code: result.errorCode, message: result.error });
                return result.automationNotices ? { ...outcome, automationNotices: result.automationNotices } : outcome;
            }
            const presentUserIntent = await settleDaemonActionPresentUserIntent(input, identity, projectedAction, normalizedInput, daemonPreparedInput);
            if (!presentUserIntent.ok) return presentUserIntent;
            if (input.hostAction?.context?.verifyMachineAdmissionCurrent
                && !await input.hostAction.context.verifyMachineAdmissionCurrent()) {
                return clientActionFailure('plugin_action_generation_retired', { actionHandlerInvocation: 'notStarted' });
            }
            const currentFailure = preflightFailure(input);
            if (currentFailure) return currentFailure;
            if (input.isContributedActionAvailable?.() === false) {
                return contributedActionUnavailableFailure('interaction_disabled');
            }
            if (binding.accountLifetime !== undefined && binding.accountLifetime?.isCurrent() !== true) {
                return preInvocationFailure('stale_surface', 'plugin_ui_generation_retired');
            }
            const originSurface = readActionOriginSurface(input);
            if (!originSurface) return preInvocationFailure('unavailable', 'plugin_action_origin_unavailable');
            const execute = binding.execute ?? machinePluginStructuredMessageActionExecute;
            input.onInvocationAdmitted?.();
            // Every invocation retains the host's request identity for diagnostics and
            // approval custody. Only declared operations establish progress observation.
            const admittedOperation = input.readObservation ? undefined : projectedAction.operation;
            const admittedRequestId = input.actionRequestId;
            if (input.actionFile && (!admittedOperation || input.invocation?.kind !== 'clientPluginAction'
                || !isSameActionFileSource(input.actionFile, normalizedInput))) {
                return preInvocationFailure('unavailable', 'filesystem_transfer_custody_required');
            }
            if (admittedOperation && admittedRequestId) {
                input.onDaemonActionOperationAdmitted?.(admittedOperation, admittedRequestId);
            }
            const actionInput = normalizedInput;
            // The private host control preserves the Person who pressed it through Home admission.
            const presentedByPerson = isPresentedPluginSurfaceActionControl(input);
            const mountedHostedUiAction = !input.requiredReadOnly && !input.readObservation && !settlement.relay
                && !binding.messageActionReference && isActivePressedAction(input, identity, input.hostAction?.context, projectedAction);
            const projectionScope = {
                machineId: binding.machineId,
                serverId: binding.accountLifetime?.scope.serverId ?? binding.serverId ?? null,
            };
            const projectionRevision = getMachineContributionRegistryProjectionRevision(projectionScope);
            const options: Parameters<typeof execute>[1] = {
                serverId: binding.serverId ?? null,
                ...(binding.accountLifetime === undefined ? {} : { accountLifetime: binding.accountLifetime }),
                ...(binding.onApprovalPending ? { onApprovalPending: binding.onApprovalPending } : {}),
                ...(admittedOperation ? { operation: admittedOperation } : {}),
                ...(input.actionFile ? { actionFile: input.actionFile } : {}),
                ...(presentedByPerson ? { presentedByPerson: true } : {}),
                ...(mountedHostedUiAction ? { mountedHostedUiAction: true } : {}),
                ...(input.retainActionResponse && admittedOperation ? { retainResponseRecovery: true } : {}),
                ...(caller && readForeignPluginPage(input.callerPageOrigin, input.actionAccountLifetime?.scope) ? { foreignPage: true } : {}),
                // Local admission consumes the view's currentness. The finite result
                // belongs to its Account after this point, even if that view detaches.
                isCurrent: admittedOperation
                    ? () => binding.accountLifetime === undefined || binding.accountLifetime?.isCurrent() === true
                    : () => input.isCurrent?.() !== false && input.isContributedActionAvailable?.() !== false,
                ...(projectedAction.unpinnedCarrier ? {} : { expectedContributorOccurrenceId: projectedAction.occurrenceId }),
                ...(input.requiredReadOnly ? { requiredReadOnly: true } : {}),
                qualifiedActionId: buildQualifiedPluginContributionKey(identity),
                ...(admittedRequestId ? { requestId: admittedRequestId } : {}),
                ...(actionInput === undefined
                    ? {}
                    : {
                        // The SDK makes JSON containers readonly for authors while
                        // Protocol's equivalent recursive JSON type is mutable. The
                        // RPC owner immediately schema-parses this same value.
                        input: actionInput as PluginJsonValueV2,
                    }),
                // UI-D26: the dispatcher owns this stamp; no caller can omit it.
                executionSurface: originSurface,
                // A mounted host supplies the exact producer binding at this one
                // canonical projection point. Host-presented Composer/Message controls
                // instead forward their typed current intent; neither can impersonate
                // the other provenance arm.
                ...(caller
                    ? {
                        invocation: {
                            kind: 'mountedPluginSurface' as const,
                            mountedBinding: caller.mountedBinding,
                        },
                    }
                    : input.invocation ? { invocation: input.invocation } : {}),
                ...(binding.sessionId ? { sessionId: binding.sessionId } : {}),
                ...(binding.messageActionReference
                    ? { messageActionReference: binding.messageActionReference }
                    : {}),
                ...(binding.timeoutMs === undefined ? {} : { timeoutMs: binding.timeoutMs }),
                ...(settlement.relay
                    ? { selectedActionInputCarrier: settlement.relay }
                    : {}),
                ...(presentUserIntent.presentUserIntent
                    ? { presentUserIntent: presentUserIntent.presentUserIntent }
                    : {}),
                ...(!admittedOperation && input.signal ? { signal: input.signal } : {}),
            };
            let result = input.readObservation
                ? await observeDaemonActionRead(binding.machineId, options, input.readObservation)
                : await execute(binding.machineId, options);
            if (!input.readObservation && !presentUserIntent.presentUserIntent && projectedAction.approvalScope === 'environment'
                && result.supported && !result.result.ok
                && result.result.code === 'plugin_action_current_intent_unavailable'
                && result.result.actionHandlerInvocation === 'notStarted') {
                const confirmed = await settleDaemonActionPresentUserIntent(input, identity, projectedAction, normalizedInput, daemonPreparedInput, true);
                if (!confirmed.ok) return confirmed;
                result = await execute(binding.machineId, { ...options, presentUserIntent: confirmed.presentUserIntent });
            }

            const projectSettlement = (settlement: Awaited<ReturnType<typeof execute>>): PluginSurfaceActionDispatchOutcome => {
                if (!settlement.supported) {
                    if (settlement.reason === 'outcomeUnknown') {
                        return actionOutcomeUnknownFailure(PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE, projectedAction, actionInput, { failureCause: settlement.failureCause })
                            ?? actionOutcomeUnknownFailure(PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE, projectedAction, actionInput)!;
                    }
                    return failure('unavailable', 'plugin_ui_action_host_unavailable');
                }
                if (settlement.result.ok) {
                    // The daemon response is the canonical action settlement. Once it reports
                    // success, a later local abort or generation observation must not hide an
                    // outward result already known — that would invite a blind mutation retry.
                    if (binding.accountLifetime?.isCurrent()) {
                        acknowledgeActionWorkspaceFileWrite(binding.accountLifetime.scope, actionInput, settlement.result.result, binding.machineId, projectedAction);
                    }
                    return { ok: true, result: settlement.result.result as PluginUiJsonValueV1 };
                }
                const metadata = projectPluginActionFailure({ ...settlement.result, requestId: settlement.result.requestId ?? input.actionRequestId });
                // Refresh a superseded Machine projection even when the daemon supplied a typed refusal.
                const stale = staleDaemonProjectionFailure(settlement.result.code, projectionScope, projectionRevision, binding.accountLifetime);
                return actionOutcomeUnknownFailure(settlement.result.code, projectedAction, actionInput, metadata)
                    ?? (metadata.failureCause ? metadata : stale ?? metadata);
            };
            const outcome = projectSettlement(result);
            if (!outcome.ok && !result.supported && result.resumeResponse && input.retainActionResponse) {
                const resume = result.resumeResponse;
                const uncertain = { ...outcome, requestId: admittedRequestId, retryable: true } as const;
                const retained = input.retainActionResponse(async signal => {
                    const recovered = await resume(signal);
                    return !recovered.supported && recovered.reason === 'outcomeUnknown'
                        ? { outcome: uncertain, unresolved: true } : { outcome: projectSettlement(recovered) };
                });
                if (retained) return uncertain;
            }
            return outcome;
        };
        if (input.spokenActionRequest && (input.invocationSurface ?? 'ui') === 'voice') {
            return executePreparedPluginSurfaceAction({ input, identity, action: projectedAction,
                normalizedInput, run: runPrepared });
        }
        return runPrepared(input);
    }
}

type RetainedMountedActionResponse = {
    payload: string;
    resume: ResumeMountedActionResponse;
    pending?: Promise<PluginUiJsonValueV1>;
};

export type CreatePluginSurfaceActionDispatchHandlerInput = Readonly<{
    pluginId: string;
    /** Existing captured mount scope; only an exact-address option borrows its Account fence. */
    actionAccountLifetime?: ActiveServerAccountScopeLifetime;
    /** The existing physical controller lifetime cancels pending mounted Actions as well as reads. */
    lifetimeSignal?: AbortSignal;
    /** Exact mounted caller custody for Action provenance. */
    callerSourceCustody?: PluginSourceCustodyV1;
    /** Admitted target-operation source; independent of the mounted caller's source. */
    targetSourceCustody?: PluginSourceCustodyV1;
    /** Exact declaring contribution from the bound mount's validated context. */
    contributionId?: string;
    callerBinding?: PluginSurfaceActionMountedBinding;
    callerPageOrigin?: PluginSurfacePageOrigin;
    environmentDatabaseTarget?: EnvironmentDatabaseSurfaceTarget;
    hostAction?: PluginSurfaceHostActionBinding;
    contributedAction?: PluginSurfaceContributedActionBinding;
    clientAction?: PluginSurfaceClientActionBinding;
    /** The mount's own confirmation presenter, used for both placements. */
    requestCurrentIntent?: PluginSurfaceActionCurrentIntentPresenter;
    invocationSurface?: PluginSurfaceActionInvocationSurface;
    resolveContributedAction?: PluginSurfaceContributedActionDescriptorResolver;
    isMachineAvailable?: () => boolean;
    isContributedActionAvailable?: () => boolean;
    settleContributedAction?: PluginSurfaceContributedActionSettlement;
    isCurrent?: () => boolean;
}>;

/**
 * The mounted `executeAction` handler parses the Protocol-owned raw request
 * grammar and defers every identity, policy and settlement decision to
 * {@link dispatchPluginSurfaceAction}.
 *
 * There is no `actionId` alias: `packages/protocol/src/plugins/**` does not exist
 * in any released tag, nor in the `remote-dev` predecessor, so no reachable
 * client can send the predecessor spelling (§4 atomic direct cutover).
 */
export function createPluginSurfaceActionDispatchHandler(
    input: CreatePluginSurfaceActionDispatchHandlerInput,
    retainedResponses = new Map<string, RetainedMountedActionResponse>(),
): PluginSurfaceHostApiMethodHandler {
    return async (
        request: PluginUiHostApiRequestEnvelopeV1,
        options?: PluginSurfaceHostApiRequestOptions,
    ): Promise<PluginUiJsonValueV1> => {
        const payload = PluginUiExecuteActionRequestV1Schema.safeParse(request.payload);
        if (!payload.success) {
            return createPluginSurfaceHostApiError(
                'invalid_payload',
                ['plugin_surface_action_payload_invalid'],
            );
        }
        const source = options?.actionFile ? readActionFileSource(payload.data.input) : undefined;
        if (options?.actionFile && (!source || source.sizeBytes !== options.actionFile.size)) {
            return createPluginSurfaceHostApiError('invalid_payload', ['filesystem_transfer_source_mismatch']);
        }
        const callerContributionLocalId = readString(input.contributionId);
        const targetedOperation = options?.targetedOperation;
        let selectedActionInput: Extract<
            PluginUiSelectActionInputResultV1,
            Readonly<{ kind: 'submitted' }>
        > | undefined;
        if (targetedOperation || options?.selectedActionInput !== undefined) {
            const selected = PluginUiSelectActionInputResultV1Schema.safeParse(
                options.selectedActionInput,
            );
            if (
                !targetedOperation
                || !selected.success
                || selected.data.kind !== 'submitted'
                || selected.data.selection.target.pluginId !== input.pluginId
                || !pluginUiSelectedActionInputMatchesOperation(selected.data, targetedOperation)
            ) {
                return createPluginSurfaceHostApiError(
                    'invalid_payload',
                    ['plugin_surface_targeted_selection_invalid'],
                );
            }
            selectedActionInput = selected.data;
        }

        const { sessionAddress, externalActionTarget } = payload.data;
        const addressed = sessionAddress !== undefined || externalActionTarget !== undefined;
        if (addressed && input.actionAccountLifetime?.isCurrent() === false) {
            return createPluginSurfaceHostApiError('unavailable', ['action_account_scope_changed']);
        }
        if (externalActionTarget && !input.hostAction) {
            return createPluginSurfaceHostApiError('unavailable', ['plugin_surface_host_action_unavailable']);
        }
        const hostAction = addressed && input.hostAction
            ? { ...input.hostAction, context: { ...input.hostAction.context,
                ...(input.hostAction.context?.expectedAccountId === undefined && input.actionAccountLifetime
                    ? { expectedAccountId: input.actionAccountLifetime.scope.accountId } : {}),
                ...(externalActionTarget && !input.hostAction.context?.externalActionExecutionAuthorization
                    ? { externalActionTarget } : {}) } }
            : input.hostAction;
        const cancellation = mergeAbortSignals([input.lifetimeSignal, options?.signal]);
        const retained = retainedResponses.get(request.requestId);
        if (retained) {
            if (!options?.activeMountedUi || retained.payload !== JSON.stringify(payload.data)
                || input.isCurrent?.() === false || input.actionAccountLifetime?.isCurrent() === false) {
                cancellation.dispose();
                return createPluginSurfaceHostApiError('unavailable', ['plugin_ui_generation_retired']);
            }
            if (retained.pending) {
                cancellation.dispose();
                return retained.pending;
            }
            retained.pending = retained.resume(cancellation.signal).then(({ outcome, unresolved }) => {
                if (unresolved) retained.pending = undefined;
                return outcome.ok ? outcome.result : createPluginSurfaceActionFailurePayload(outcome);
            }).finally(cancellation.dispose);
            return retained.pending;
        }
        let connectionPendingEligible = false;
        const outcome = await dispatchPluginSurfaceAction({
            actionRequestId: request.requestId,
            ...(options?.activeMountedUi ? {
                retainActionResponse: (resume: ResumeMountedActionResponse) => {
                    if (input.isCurrent?.() === false || input.lifetimeSignal?.aborted) return false;
                    retainedResponses.set(request.requestId, { payload: JSON.stringify(payload.data), resume });
                    return true;
                },
            } : {}),
            ...(options?.onHeld ? { onHeld: options.onHeld, mountedDepartureSignal: options.mountedDepartureSignal } : {}),
            ...(!options?.onHeld && !targetedOperation && !addressed && input.environmentDatabaseTarget
                ? { environmentDatabaseTarget: input.environmentDatabaseTarget } : {}),
            ...(source && options?.actionFile ? { actionFile: { source, file: options.actionFile } } : {}),
            ...(options?.activeMountedUi ? { activeMountedUi: true as const } : {}),
            ...(options?.activeMountedUi && options.signal ? { mountedSelectionSignal: options.signal } : {}),
            ...(options?.activeHostedWebUi ? { activeHostedWebUi: true as const } : {}),
            ...(options?.onDaemonActionOperationAdmitted ? {
                onDaemonActionOperationAdmitted: (_operation, requestId) => options.onDaemonActionOperationAdmitted?.(requestId),
            } : {}),
            ...(input.actionAccountLifetime ? { actionAccountLifetime: input.actionAccountLifetime } : {}),
            callerPluginId: input.pluginId,
            callerSourceCustody: input.callerSourceCustody,
            targetSourceCustody: input.targetSourceCustody,
            ...(callerContributionLocalId
                ? { callerContributionLocalId }
                : {}),
            ...(input.callerBinding ? { callerBinding: input.callerBinding } : {}),
            ...(input.callerPageOrigin ? { callerPageOrigin: input.callerPageOrigin } : {}),
            action: payload.data.action,
            // The public action input permits an omitted value for declarative
            // commands, while explicit JSON `null` is an author value. Keep
            // the property absent at the dispatch boundary in the former case.
            ...(payload.data.input === undefined ? {} : { input: payload.data.input }),
            ...(payload.data.sessionAddress === undefined ? {} : { sessionAddress: payload.data.sessionAddress }),
            ...(hostAction ? { hostAction } : {}),
            ...(input.contributedAction ? { contributedAction: input.contributedAction } : {}),
            ...(input.clientAction ? { clientAction: input.clientAction } : {}),
            ...(input.requestCurrentIntent ? { requestCurrentIntent: input.requestCurrentIntent } : {}),
            ...(input.invocationSurface ? { invocationSurface: input.invocationSurface } : {}),
            ...(input.resolveContributedAction
                ? { resolveContributedAction: input.resolveContributedAction }
                : {}),
            ...(input.isContributedActionAvailable
                ? { isContributedActionAvailable: input.isContributedActionAvailable }
                : {}),
            ...(input.isMachineAvailable ? { isMachineAvailable: input.isMachineAvailable } : {}),
            ...(input.settleContributedAction ? { settleContributedAction: input.settleContributedAction } : {}),
            onPreInvocationUnavailable: () => { connectionPendingEligible = true; },
            ...(cancellation.signal ? { signal: cancellation.signal } : {}),
            ...(targetedOperation ? { targetedOperation } : {}),
            ...(selectedActionInput ? { selectedActionInput } : {}),
            ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
        }).finally(cancellation.dispose);
        if (!outcome.ok) return createPluginSurfaceActionFailurePayload(outcome, { connectionPendingEligible });
        return outcome.result;
    };
}

/**
 * Compose the canonical surface Host API for an interactive mount: action
 * dispatch plus the feedback and confirmation handlers, which delegate to
 * Happier's own presentation and interaction owners (§3.4). Every other method
 * keeps the shared factory's fail-closed default.
 *
 * `openSurface` is installed only when the placement supplies a destination
 * selector (EU-5a). A placement that cannot select a destination advertises no
 * `openSurface`, so the method fails with a typed `unsupported_method` instead
 * of resolving after doing nothing — the installed set stays factual (UI-D02).
 */
/** Committed optional Machine services; requester and Account lifetimes stay with the facade. */
export type PluginSurfaceMachineHostApiBindings = Readonly<{
    /** Existing selected routing, known even before its executable occurrence arrives. */
    executionTarget?: Readonly<{ machineId: string; serverId: string | null }>;
    contributedAction?: PluginSurfaceContributedActionBinding;
    resource?: PluginSurfaceResourceBinding;
    allowPluginResources?: boolean;
    admissionMethods?: readonly PluginUiHostMethodV1[];
    selectActionInput?: PluginSurfaceHostApiMethodHandler;
    createOpenNewSession?: (executeSelectedOperation: PluginSurfaceHostApiMethodHandler) => PluginSurfaceHostApiMethodHandler;
    openAutomationEvent?: PluginSurfaceHostApiMethodHandler;
}>;

export function createPluginSurfaceActionHostApi(input: Readonly<{
    environmentDatabaseTarget?: EnvironmentDatabaseSurfaceTarget;
    surfaceContext: PluginUiSurfaceContextV1;
    /** Account retirement settles this mount's host calls independently of Action routing. */
    accountLifetime?: ActiveServerAccountScopeLifetime;
    /** Host-private captured scope from the canonical bound controller, never author input. */
    actionAccountLifetime?: ActiveServerAccountScopeLifetime;
    /** Structural support projected by the canonical bound controller. */
    admissionMethods?: readonly PluginUiHostMethodV1[];
    /** Exact mounted caller custody supplied by its declaration owner. */
    callerSourceCustody?: PluginSourceCustodyV1;
    /** Admitted target-operation source; independent of the mounted caller's source. */
    targetSourceCustody?: PluginSourceCustodyV1;
    hostAction?: PluginSurfaceHostActionBinding;
    contributedAction?: PluginSurfaceContributedActionBinding;
    /** Exact client projection facts, extended only with incumbent UI capabilities below. */
    clientAction?: PluginSurfaceClientActionBinding;
    invocationSurface?: PluginSurfaceActionInvocationSurface;
    resolveContributedAction?: PluginSurfaceContributedActionDescriptorResolver;
    callerBinding?: PluginSurfaceActionMountedBinding;
    callerPageOrigin?: PluginSurfacePageOrigin;
    /** The message box this page is shown in. */
    mountedComposer?: ComposerRefV1;
    openSurface?: PluginSurfaceOpenHandler;
    resourceNavigation?: import('@/utils/url/openResource').OpenResourceContext['navigation'];
    /** Target-scoped input selection producer; never an Action executor. */
    selectActionInput?: PluginSurfaceHostApiMethodHandler;
    /** Dedicated mounted New Session producer, composed over this exact dispatcher. */
    createOpenNewSession?: (
        executeSelectedOperation: PluginSurfaceHostApiMethodHandler,
    ) => PluginSurfaceHostApiMethodHandler;
    openAutomationEvent?: PluginSurfaceHostApiMethodHandler;
    /**
     * The daemon binding for the resource snapshot authority (§3.6). Present
     * only when the mount can address a machine and a projected generation, so
     * `readResource` is installed — and therefore advertised — exactly where it
     * can actually be served.
     */
    resource?: PluginSurfaceResourceBinding;
    /** Borrowed Account read entries, after this exact mounted caller's Action admission. */
    hostResourceStore?: PluginUiResourceStore;
    /** The bound controller's existing mount lifetime for Resource work and mounted Actions. */
    resourceLifetimeSignal?: AbortSignal;
    /**
     * EU-4b: the mount's sink for live resource invalidations. `watchResource`
     * is installed — and therefore advertised — only when the mount can both
     * address the daemon AND deliver an event back into the surface, so a mount
     * that cannot deliver never advertises a subscription it could not serve.
     */
    resourceInvalidation?: Readonly<{
        deliver: (event: PluginUiResourceSubscriptionEventV1) => void;
        transport?: Partial<PluginSurfaceResourceWatchTransport>;
        /** Host reads can watch without widening a static plugin Resource's ceiling. */
        allowPluginResources?: boolean;
    }>;
    /** Exact selected workspace-file viewer binding; absent means no file custody. */
    openableContent?: PluginSurfaceOpenableContentBinding;
    /** The mounted Office file as an edit names it: Keep on a copy of a kept letter returns to that letter, and an earlier picture is remembered. */
    mountedOfficeFile?: NonNullable<ReturnType<typeof readMountedWorkspaceFileViewerLaunch>>['workspaceFile'];
    viewerMethods?: ReadonlySet<PluginUiHostApiRequestEnvelopeV1['method']>;
    /** Exact mounted provenance for app-scope transient presentation. */
    interactionRequester?: InteractionTransientRequesterV1;
    /**
     * The mount's admitted UI projection. Presentation-only: it resolves the
     * author's declared Action-confirmation wording for the current locale.
     */
    pluginUiProjection?: PluginUiProjectionModel | null;
    /** Live controller capability for daemon-owned host methods. */
    isMethodAvailable?: (method: PluginUiHostMethodV1) => boolean;
    /** Context stays with the bound controller; error provenance stays with the facade. */
    resolveUnavailableError?: (error: PluginUiHostApiErrorPayloadV1, request: PluginUiHostApiRequestEnvelopeV1) => PluginUiHostApiErrorPayloadV1 | undefined;
    isConnectionPending?: (error: PluginUiHostApiErrorPayloadV1, request: PluginUiHostApiRequestEnvelopeV1,
        options?: PluginSurfaceHostApiRequestOptions) => boolean;
    /** Live controller capability for the daemon branch of `executeAction`. */
    isContributedActionAvailable?: () => boolean;
    /** Connection availability for native declarations read by Account Actions. */
    isMachineAvailable?: () => boolean;
    /** The mount's classified outage when the known Machine has no current route. */
    readMachineActionOutage?: () => Readonly<{ code: string; message: string }> | undefined;
    /**
     * Exact host-owned semantics for this physical mount. These supplement the
     * canonical facade; they never replace Action, Resource, or local handlers.
     */
    mountedHostApiHandlers?: PluginSurfaceHostApiHandlers;
    readMountedHostApiHandlers?: () => PluginSurfaceHostApiHandlers;
    /** Updated only by the bound controller's existing committed binding owner. */
    readMachineBindings?: () => PluginSurfaceMachineHostApiBindings;
    /** Retires effects owned by `mountedHostApiHandlers` with this same mount. */
    disposeMountedHostApiHandlers?: () => void;
    isCurrent?: () => boolean;
}>): PluginSurfaceHostApiV1 {
    // The openable binding owns the file methods. Other methods must come from
    // the selected viewer's declaration and an existing mount owner.
    const openableHandlers = input.openableContent ? createPluginSurfaceOpenableContentHandlers({
        binding: input.openableContent,
        ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
    }) : undefined;
    const readForeignPage = () => readForeignPluginPage(input.callerPageOrigin,
        input.actionAccountLifetime?.scope ?? (openableHandlers ? input.accountLifetime?.scope : undefined));
    const { watchOpenableContent, saveOpenableContent, ...openableReadHandlers } = openableHandlers ?? {};
    const uploadLifetime = input.actionAccountLifetime ?? input.accountLifetime;
    const requester = input.interactionRequester;
    const mountSignal = input.resourceLifetimeSignal;
    const attachOpenableContentToSession = input.openableContent?.ref.kind === 'artifact'
        && uploadLifetime && requester && mountSignal && input.viewerMethods?.has('attachOpenableContentToSession')
        ? createAttachOpenableContentToSessionHandler({
            binding: input.openableContent, scope: uploadLifetime.scope,
            isCurrent: () => !mountSignal.aborted && uploadLifetime.isCurrent() && input.isCurrent?.() !== false,
            async confirmCopy({ computerName, ownerName, sessionTitle }, signal) {
                const { createAppShellTransientInteractions } = await import('@/components/appShell/plugins/appShellQuestionInteractions');
                const interactions = createAppShellTransientInteractions({ requester, signal: mountSignal,
                    isCurrent: () => uploadLifetime.isCurrent() && input.isCurrent?.() !== false });
                const result = await interactions.confirm({ kind: 'confirmation',
                    message: ownerName
                        ? t('pluginSurfaces.wordCopyConfirmation.messageOwner', { computer: computerName, owner: ownerName, session: sessionTitle })
                        : t('pluginSurfaces.wordCopyConfirmation.message', { computer: computerName, session: sessionTitle }),
                }, { signal, presentationContext: {
                    title: t('pluginSurfaces.wordCopyConfirmation.title'),
                    confirmLabel: t('pluginSurfaces.wordCopyConfirmation.confirm'),
                } });
                return result.status === 'approved';
            },
        }) : undefined;
    const readOpenableHandlers = (): PluginSurfaceHostApiHandlers => readForeignPage()
        ? openableReadHandlers
        : attachOpenableContentToSession ? { ...openableHandlers, attachOpenableContentToSession } : openableHandlers ?? {};
    const refuseRequest = (request: PluginUiHostApiRequestEnvelopeV1) => {
        if (openableHandlers && request.method !== 'saveOpenableContent' && !input.viewerMethods?.has(request.method)) return undefined;
        const page = readForeignPage();
        return page && refuseForeignPageHostRequest(request, page, input.mountedComposer,
            () => createPluginSurfaceActionFailurePayload(projectHostActionFailure(createForeignPageRefusalV1())));
    };
    if (openableHandlers && !input.viewerMethods?.size) {
        return createPluginSurfaceHostApi({
            surfaceContext: input.surfaceContext,
            ...(input.accountLifetime ? { accountLifetime: input.accountLifetime } : {}),
            ...(input.admissionMethods ? { admissionMethods: input.admissionMethods } : {}),
            ...(input.isMethodAvailable ? { isMethodAvailable: input.isMethodAvailable } : {}),
            ...(input.resolveUnavailableError ? { resolveUnavailableError: input.resolveUnavailableError } : {}),
            ...(input.isConnectionPending ? { isConnectionPending: input.isConnectionPending } : {}),
            ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
            readHandlers: readOpenableHandlers,
            refuseRequest,
            ...(input.disposeMountedHostApiHandlers
                ? { onDispose: input.disposeMountedHostApiHandlers }
                : {}),
        });
    }
    let hostAdmissionCurrent = true;
    const feedback = createPluginSurfaceFeedbackHandlers({
        pluginUiProjection: input.pluginUiProjection,
        surfaceId: input.surfaceContext.surfaceId,
        accountScope: input.actionAccountLifetime?.scope,
        accountLifetime: input.accountLifetime,
        resolveActionPolicy: (reference) => {
            const identity = normalizePluginUiMountedContributedActionReferenceV1({
                callerPluginId: input.surfaceContext.pluginId,
                action: reference,
            });
            if (!identity) return null;
            // Direct Account writes need declaration/policy, not a daemon handler.
            const action = input.resolveContributedAction?.(identity);
            if (!action || action.pluginId !== identity.pluginId || action.id !== identity.localId) return null;
            const surface = input.invocationSurface ?? 'ui';
            return {
                enabled: action.available === true && action.surfaces.includes(surface) && isContributedActionEnabled(identity, surface),
                approvalRequired: requiresContributedActionCurrentIntent(identity, surface, action),
            };
        },
        ...(input.interactionRequester ? { interactionRequester: input.interactionRequester } : {}),
        ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
    });
    let machineBindings: PluginSurfaceMachineHostApiBindings = input.readMachineBindings?.() ?? {
        ...(input.contributedAction ? { executionTarget: { machineId: input.contributedAction.machineId,
            serverId: input.contributedAction.serverId ?? null } } : {}),
        contributedAction: input.contributedAction, resource: input.resource,
        allowPluginResources: input.resourceInvalidation?.allowPluginResources,
        admissionMethods: input.admissionMethods, selectActionInput: input.selectActionInput,
        createOpenNewSession: input.createOpenNewSession,
        openAutomationEvent: input.openAutomationEvent,
    };
    const resourceWatch = (machineBindings.resource || input.hostResourceStore || input.readMachineBindings) && input.resourceInvalidation
        ? createPluginSurfaceResourceWatchHandlers({
            pluginId: input.surfaceContext.pluginId,
            ...(input.callerBinding ? { callerBinding: input.callerBinding } : {}),
            ...(machineBindings.resource ? { resource: machineBindings.resource } : {}),
            canWatchPluginResources: () => machineBindings.allowPluginResources !== false,
            ...(input.hostResourceStore ? { hostResourceStore: input.hostResourceStore } : {}),
            ...(input.isContributedActionAvailable ? { isDaemonAvailable: input.isContributedActionAvailable } : {}),
            deliver: input.resourceInvalidation.deliver,
            ...(input.resourceInvalidation.transport
                ? { transport: input.resourceInvalidation.transport }
                : {}),
            ...(input.resourceLifetimeSignal
                ? { lifetimeSignal: input.resourceLifetimeSignal }
                : {}),
            ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
        })
        : null;
    const readMountedHandlers = () => input.readMountedHostApiHandlers?.() ?? input.mountedHostApiHandlers ?? {};
    const mountedDisposeHostResource: PluginSurfaceHostApiMethodHandler = (request, options) =>
        readMountedHandlers().disposeHostResource?.(request, options) ?? null;
    const resourceDisposeHostResource = resourceWatch?.disposeHostResource;
    const retainedResponses = new Map<string, RetainedMountedActionResponse>();
    const createExecuteAction = (machine: PluginSurfaceMachineHostApiBindings) => createPluginSurfaceActionDispatchHandler({
        pluginId: input.surfaceContext.pluginId,
        environmentDatabaseTarget: input.environmentDatabaseTarget,
        ...(input.actionAccountLifetime ? { actionAccountLifetime: input.actionAccountLifetime } : {}),
        ...(input.resourceLifetimeSignal ? { lifetimeSignal: input.resourceLifetimeSignal } : {}),
        ...(input.callerSourceCustody
            ? { callerSourceCustody: input.callerSourceCustody }
            : {}),
        get targetSourceCustody() { return input.targetSourceCustody; },
        contributionId: input.surfaceContext.contributionId,
        ...(input.callerBinding ? { callerBinding: input.callerBinding } : {}),
        ...(input.callerPageOrigin ? { callerPageOrigin: input.callerPageOrigin } : {}),
        ...(input.hostAction ? { hostAction: input.hostAction } : {}),
        ...(machine.contributedAction ? { contributedAction: machine.contributedAction } : {}),
        ...(input.clientAction
            ? {
                clientAction: {
                    ...input.clientAction,
                    ...(input.openSurface ? { openSurface: input.openSurface } : {}),
                },
            }
            : {}),
        // The mount's confirmation presenter serves both execution placements.
        ...(feedback.requestCurrentIntent
            ? { requestCurrentIntent: feedback.requestCurrentIntent }
            : {}),
        ...(input.invocationSurface ? { invocationSurface: input.invocationSurface } : {}),
        ...(input.resolveContributedAction
            ? { resolveContributedAction: input.resolveContributedAction }
            : {}),
        ...(input.isContributedActionAvailable
            ? { isContributedActionAvailable: input.isContributedActionAvailable }
            : {}),
        ...(input.isMachineAvailable ? { isMachineAvailable: input.isMachineAvailable } : {}),
        settleContributedAction: async (identity, options) => {
            const daemon = options.placement === 'daemon';
            const requestedTarget = machine.executionTarget;
            const request: PluginUiHostApiRequestEnvelopeV1 = { version: 1,
                requestId: options.requestId ?? 'nested-action-admission', surface: input.surfaceContext,
                method: 'executeAction', payload: { action: identity } };
            // Current availability can skip readiness only once the invocation has a Machine to check.
            if (!daemon || options.machineAvailability !== 'current' || !requestedTarget) await hostApi.waitForConnectionSettlement?.({ code: 'unavailable',
                diagnostics: [daemon ? 'plugin_surface_contributed_action_unavailable' : 'plugin_surface_client_action_unavailable'] }, request,
                { signal: options.signal, expectedContributedAction: options.expectedAction });
            if (options.signal?.aborted) return preInvocationFailure('unavailable', 'plugin_ui_invocation_aborted');
            if (!hostAdmissionCurrent || input.isCurrent?.() === false) return preInvocationFailure('stale_surface', 'plugin_ui_generation_retired');
            refreshMachineBindings();
            const currentTarget = machineBindings.executionTarget;
            if (daemon && requestedTarget && (!currentTarget || requestedTarget.machineId !== currentTarget.machineId
                || (requestedTarget.serverId !== null && (currentTarget.serverId === null
                    || !areServerProfileIdentifiersEquivalent(requestedTarget.serverId, currentTarget.serverId))))) {
                return preInvocationFailure('stale_surface', 'plugin_ui_generation_retired');
            }
            if (daemon && (!currentTarget || input.isMachineAvailable?.() === false)) {
                const outage = input.readMachineActionOutage?.();
                if (outage) return projectPluginActionFailure({ ...outage, retryable: true, actionHandlerInvocation: 'notStarted' });
            }
            // A selected Machine which finished admission with a genuine
            // outage is not an absent selection. Preserve its canonical
            // unavailable diagnostic so the facade can publish the target
            // owner's classified failure, even before a binding ever arrived.
            if (daemon && currentTarget && input.isMachineAvailable?.() === false) {
                return contributedActionUnavailableFailure('machine_unavailable');
            }
            return { ok: true, binding: machineBindings.contributedAction };
        },
        isCurrent: () => hostAdmissionCurrent && input.isCurrent?.() !== false,
    }, retainedResponses);
    let executeCurrentAction = createExecuteAction(machineBindings);
    let returnWordCopy: ReturnType<typeof import('@/components/artifacts/wordCopyReturn').createWordCopyReturn> | undefined;
    const executeAction: PluginSurfaceHostApiMethodHandler = async (request, options) => {
        const execute = () => executeWithHostedTermsConsent(request, options, (next, nextOptions) => executeCurrentAction(next, nextOptions),
            requestHostedTermsAcceptance);
        const { mountedOfficeFile: file, openableContent: content } = input;
        if (!file || !content || !uploadLifetime?.isCurrent() || readForeignPage()) return execute();
        let result: Awaited<ReturnType<typeof execute>>;
        if (file.path.toLowerCase().endsWith('.docx')) {
            const { createWordCopyReturn } = await import('@/components/artifacts/wordCopyReturn');
            returnWordCopy ??= createWordCopyReturn({ file, content, scope: uploadLifetime.scope,
                isCurrent: () => uploadLifetime.isCurrent() && input.isCurrent?.() !== false });
            const cancellation = mergeAbortSignals([input.resourceLifetimeSignal, options?.signal]);
            try {
                result = await returnWordCopy(request, cancellation.signal, execute);
            } finally {
                cancellation.dispose();
            }
        } else {
            result = await execute();
        }
        const { recordOpenedPictureNotice } = content;
        if (!recordOpenedPictureNotice || !uploadLifetime.isCurrent()
            || input.isCurrent?.() === false || options?.signal?.aborted || readForeignPage()) return result;
        const payload = PluginUiExecuteActionRequestV1Schema.safeParse(request.payload);
        if (!payload.success) return result;
        const { action } = payload.data;
        if (typeof action === 'string' || action.pluginId !== OFFICE_ACTION_REFS.inspect.pluginId
            || action.localId !== OFFICE_ACTION_REFS.inspect.localId) return result;
        const operand = OfficeInspectInputSchema.safeParse(payload.data.input);
        if (!operand.success || !('observedSha256' in operand.data) || !operand.data.observedSha256
            || operand.data.source.kind !== 'workspaceFile' || operand.data.source.workspaceId !== file.workspaceId
            || operand.data.source.machineId !== file.machineId || operand.data.source.path !== file.path) return result;
        const inspection = OfficeInspectResultSchema.safeParse(result);
        const facts = inspection.success && (inspection.data.kind === 'no_review'
            || (inspection.data.kind === 'review' && inspection.data.state !== 'could_not_check'))
            ? inspection.data : {};
        recordOpenedPictureNotice(operand.data.observedSha256, facts);
        return result;
    };
    const localHostHandlers = createPluginSurfaceLocalHostHandlers({
        surfaceContext: input.surfaceContext,
        ...(input.actionAccountLifetime ? { deviceScope: input.actionAccountLifetime.scope } : {}),
        accountLifetime: input.accountLifetime,
        readMachineId: () => machineBindings.executionTarget?.machineId,
        mountSignal: input.resourceLifetimeSignal,
        ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
        executeAction,
        resourceContext: { navigation: input.resourceNavigation },
    });
    const createMachineHandlers = (machine: PluginSurfaceMachineHostApiBindings): PluginSurfaceHostApiHandlers => ({
        ...((machine.resource && machine.admissionMethods?.includes('readResource') !== false) || input.hostResourceStore ? { readResource: createPluginSurfaceResourceReadHandler({
            pluginId: input.surfaceContext.pluginId,
            ...(machine.resource && machine.admissionMethods?.includes('readResource') !== false ? { resource: machine.resource } : {}),
            ...(input.hostResourceStore ? { hostResourceStore: input.hostResourceStore } : {}),
            ...(input.isContributedActionAvailable ? { isDaemonAvailable: input.isContributedActionAvailable } : {}),
            ...(input.resourceLifetimeSignal ? { lifetimeSignal: input.resourceLifetimeSignal } : {}),
            ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
        }) } : {}),
        ...(resourceWatch && (machine.resource || input.hostResourceStore)
            ? { watchResource: resourceWatch.watchResource } : {}),
        ...(machine.selectActionInput ? { selectActionInput: machine.selectActionInput } : {}),
        ...(machine.createOpenNewSession ? { openNewSession: machine.createOpenNewSession(executeAction) } : {}),
        ...(machine.openAutomationEvent ? { openAutomationEvent: machine.openAutomationEvent } : {}),
    });
    let machineHandlers = createMachineHandlers(machineBindings);
    const refreshMachineBindings = () => {
        const next = input.readMachineBindings?.();
        if (!next || next === machineBindings) return;
        machineBindings = next;
        resourceWatch?.updateResource(next.resource);
        executeCurrentAction = createExecuteAction(next);
        machineHandlers = createMachineHandlers(next);
    };
    const hostApiInput: Parameters<typeof createPluginSurfaceHostApi>[0] = {
        surfaceContext: input.surfaceContext,
        ...(input.accountLifetime ? { accountLifetime: input.accountLifetime } : {}),
        ...(input.admissionMethods ? { admissionMethods: input.admissionMethods } : {}),
        ...(input.isMethodAvailable ? { isMethodAvailable: input.isMethodAvailable } : {}),
        ...(input.resolveUnavailableError ? { resolveUnavailableError: input.resolveUnavailableError } : {}),
        ...(input.isConnectionPending ? { isConnectionPending: input.isConnectionPending } : {}),
        ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
        handlers: {
            ...localHostHandlers,
            executeAction,
            admitAction: async (request, options) => {
                const contributedAction = machineBindings.contributedAction;
                const payload = PluginUiExecuteActionRequestV1Schema.safeParse(request.payload);
                if (!payload.success) return createPluginSurfaceHostApiError('invalid_payload');
                const cancellation = mergeAbortSignals([input.resourceLifetimeSignal, options?.signal]);
                try {
                    const outcome = await dispatchPluginSurfaceAction({
                        admissionOnly: true,
                        ...(options?.activeMountedUi ? { activeMountedUi: true as const } : {}),
                        ...(input.actionAccountLifetime ? { actionAccountLifetime: input.actionAccountLifetime } : {}),
                        callerPluginId: input.surfaceContext.pluginId,
                        ...(input.hostAction ? { hostAction: input.hostAction } : {}),
                        ...(contributedAction ? { contributedAction } : {}),
                        ...(input.callerSourceCustody ? { callerSourceCustody: input.callerSourceCustody } : {}),
                        ...(input.callerBinding ? {
                            callerContributionLocalId: input.surfaceContext.contributionId,
                            callerBinding: input.callerBinding,
                        } : {}),
                        ...(input.callerPageOrigin ? { callerPageOrigin: input.callerPageOrigin } : {}),
                        action: payload.data.action,
                        ...(payload.data.input === undefined ? {} : { input: payload.data.input }),
                        ...(input.resolveContributedAction ? { resolveContributedAction: input.resolveContributedAction } : {}),
                        ...(feedback.requestCurrentIntent ? { requestCurrentIntent: feedback.requestCurrentIntent } : {}),
                        ...(input.invocationSurface ? { invocationSurface: input.invocationSurface } : {}),
                        ...(cancellation.signal ? { signal: cancellation.signal } : {}),
                        isCurrent: () => input.isCurrent?.() !== false && hostAdmissionCurrent,
                    });
                    if (outcome.ok) return outcome.result;
                    if (outcome.reason === PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE) return { admitted: false };
                    return createPluginSurfaceActionFailurePayload(outcome);
                } finally {
                    cancellation.dispose();
                }
            },
            notify: feedback.notify,
            confirm: feedback.confirm,
            ...(input.openSurface
                ? {
                    openSurface: createPluginSurfaceOpenSurfaceHandler(
                        input.openSurface,
                        input.isCurrent,
                    ),
                }
                : {}),
        },
        onDispose: () => {
            hostAdmissionCurrent = false;
            retainedResponses.clear();
            resourceWatch?.dispose();
            feedback.dispose();
            input.disposeMountedHostApiHandlers?.();
        },
    };
    const disposeHostResource: PluginSurfaceHostApiMethodHandler = async (request, options) => {
        const mountedResult = await mountedDisposeHostResource(request, options);
        const resourceResult = resourceDisposeHostResource ? await resourceDisposeHostResource(request) : null;
        return resourceResult ?? mountedResult;
    };
    const hostApi = createPluginSurfaceHostApi({ ...hostApiInput,
        refuseRequest,
        get admissionMethods() {
            if (openableHandlers && readForeignPage()) return [];
            refreshMachineBindings();
            return machineBindings.admissionMethods;
        },
        readHandlers: () => {
            refreshMachineBindings();
            const mounted = readMountedHandlers();
            if (openableHandlers) {
                if (readForeignPage()) return openableReadHandlers;
                const handlers: PluginSurfaceHostApiHandlers = { ...readOpenableHandlers() };
                for (const method of input.viewerMethods ?? []) {
                    if (method === 'context') continue;
                    const handler = method === 'executeAction' ? executeAction
                        : method === 'writeClipboard' || method === 'deviceState' ? localHostHandlers[method]
                        : method === 'notify' ? feedback.notify
                        : method === 'selectActionInput' ? machineHandlers.selectActionInput : mounted[method];
                    if (handler) handlers[method] = handler;
                }
                // A viewer that may copy may copy a picture too, where this App has a clipboard for one.
                if (input.viewerMethods?.has('writeClipboard') && localHostHandlers.writeClipboardImage) {
                    handlers.writeClipboardImage = localHostHandlers.writeClipboardImage;
                }
                return handlers;
            }
            return { ...mounted, ...hostApiInput.handlers, ...machineHandlers,
                ...(resourceDisposeHostResource || mounted.disposeHostResource ? { disposeHostResource } : {}),
            };
        },
    });
    return hostApi;
}
