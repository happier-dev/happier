import { admitSessionAllowedActionHistory, omitChildSessionAllowedActionHistory, publishSettledSessionAllowedAction, type AdmittedSessionAllowedAction } from '@happier-dev/protocol/actions/executor/coreInvocation';
import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { withActionFailureDiagnostic, carryActionFailureDiagnostic, readActionOutputDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { randomUUID } from 'node:crypto';
import { CHANNELS_PLUGIN_ID, SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1/action-ids';
import { CONVERSATION_MANAGEMENT_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/channelManagementActionIdsV1';
import { isJsonObject, sameStrictJsonValue, type JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { projectTargetActionApprovalInput, resolveTargetActionConfirmationPresentation } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { isTargetActionApprovalInputEdit } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { fetchAccountProfile } from '@/api/accountProfile';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolvePluginObservationAccount } from './services/observationAccount';
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { logger } from '@/ui/logger';
import { readTargetActionDiagnosticConfidentiality } from './diagnostics';
import { projectContributedActionExecuteResult } from './services/actions';
import { createMachineProvisionersInvocationService } from './services/machineProvisioners';
import { readPluginActionError, readPluginActionFailureAuthorPayload } from '@happier-dev/protocol/plugins/actions/invocation';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { REVIEWED_ARTIFACT_DESIGN_BUILD_AUDIENCE_FIELD_V1, ReviewedArtifactDesignBuildAudienceV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import type { DesignBuildAudiencePreparation } from './designBuildAudience';
import { createPluginActionHandlerNotStartedError } from '@happier-dev/cli-common/plugins/registration/actionHandlerInvocation';
import { runTracedExternalActionInnerStage } from '@/daemon/externalActions/externalActionPhase';
import { bindTargetActionRequester } from './bindTargetActionRequester';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { readAdmittedActionRequesterAccountId } from '@/daemon/lifecycle/requesterWorkAttribution';
import { PLUGIN_MANIFEST as TRIAGE_MANIFEST, TRIAGE_TASKS_COPY_JOB_ACTION_LOCAL_ID_V1 } from '@happier-dev/plugins-triage/manifest';
import { readWorkflowPaidWorkSourceUsage, retainAutomaticPaidActionResultAfterStop } from '@/daemon/workflows/paidWorkAction';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { projectWorkflowTriggerEventInvocationBinding } from '@/daemon/workflows/workflowActionAdmission';
import { isAgentCaller } from '@happier-dev/protocol/actions/executor/callerContext';
import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { areServerProfileIdentifiersEquivalent } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';

import { ActionOperationProgressV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { FileDownloadDestinationV1Schema, FileUploadSourceV1Schema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import type { ActionExecuteResult, ActionOperationCredentialUseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { parseActionExecuteFailure, withActionAutomationNoticesV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readDeploymentRefusalRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { AgentRuntimeJsonValueV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { ActionRequiredAuthority } from '@happier-dev/protocol/actions/metadata';
import { consumeApprovedEnvironmentApprovalScopeV1, readPersonsYesV1,
    type ActionApprovalRoutingDecision, type ActionEnvironmentApprovalScopeAdmissionV1 } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { ActionArtifactApprovalScopeV1, ActionPluginTargetApprovalScopeV1 } from '@happier-dev/protocol/actions/actionSettings';
import { DeploymentRunBranchCreateInputV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import type { WorkflowActionApprovalContext } from '@/daemon/workflows/actionApproval';
import { projectPluginActionApprovalScopeV1 } from '@happier-dev/protocol/plugins/actions/approvalScope';
import { withMachineLocalDatabaseAgentLevelV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import type { PluginAutomationSubjectKindDeclarationV1 } from '@happier-dev/protocol/automations/automationPluginSubjectV1';
import { createActionAutomationInvocationV1 } from '@happier-dev/protocol/actions/executor/actionSettlement';
import { isActionEffectHookableV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { createPluginActionInvocation, pluginActionRequiresPresentUserIntent } from '@happier-dev/protocol/plugins/actions/invocation';
import { PluginHostAccessRequestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import type { PluginActionPresentUserGatePolicy, PluginActionInputParser } from '@happier-dev/protocol';
import type { PluginUiSelectedActionInputCarrierV1 } from '@happier-dev/protocol/plugins/ui';
import type {
    ActionOperationDeclarationV1,
    MessageActionAvailableSnapshotV1,
    PluginActionAvailabilityV2,
    PluginActionConfirmationV2,
    PluginActionDangerLevelV2,
    PluginMachineMaterializationRefV1,
    PluginSourceCustodyV1,
    TargetActionApprovalReplayPlacementV1,
} from '@happier-dev/protocol';

import {
    PluginError,
    type JsonValue,
    type PluginActionOperationProgressUpdateV1,
    type PluginInvocationCaller,
    type PluginInvocationContext,
    type PluginServices,
    type Disposable,
} from '@happier-dev/plugin-sdk';
import type { PluginActionReadObserver } from '@happier-dev/plugin-sdk/actions';
import { bindActionSessionTargetOperands, readActionSessionTargetOperands } from '@happier-dev/protocol/actions/executor/sessionTargets';
import type { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createHostReviewedChildPortV1, readHostReviewedParentV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { isHomeAdmittedPresentUserHostInvocation, isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import { isActionSessionReadSetV1, normalizeSessionTargetV1, type ActionSessionReadSetFailureV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import {
    type PluginActionHandlerInvocation,
} from '@happier-dev/plugin-sdk/actions';
import {
    type PluginInvocationSurface,
} from '@happier-dev/plugin-sdk/interactions';
import type { PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import {
    createTargetActionExecutor,
    projectTargetActionFailure,
    type TargetActionExecutionResult,
    type ResolvedTargetAction,
    type TargetActionCurrentIntentRequest,
    type TargetActionCurrentIntentResult,
    type AdmittedTargetActionIntent,
} from './actionExecutor';
import type { TargetActionAuthorizationFacts } from '../policy/evaluate';
import type {
    ResolveTargetActionHostBinding,
    TargetActionHostAccessRequest,
} from '../hostAccess/resolve';
import { fingerprintPluginHostAccessRequest } from '../hostAccess/scope';
import type {
    BeginPluginInvocationDiagnosticScope,
    CreatePluginInvocationServices,
    PluginExternalActionContext,
    PluginInvocationServiceBinding,
    ManagedBootstrapCredentialInvocationBinding,
    ManagedNativeCredentialInvocationBinding,
    PluginInvocationServicesSeed,
} from './services/types';
import { createPluginInvocationPresentation } from './services/interactions';
import { readReviewedSharedSaveAdmission } from './sharedSaveAdmission';
import type { PluginSharedSaveAdmission } from '../context/secrets';
import {
    createPluginInvocationLifetime,
    type PluginInvocationLifetime,
} from './lifetime';
import {
    resolveInvocationContributionPolicyFacts,
    resolveTargetActionAvailability,
    type ContributionPolicyFacts,
    type TargetActionPolicyDecision,
} from '../policy/evaluate';
import {
    createHostSessionPresentationOwner,
    type HostCurrentSessionUiServices,
} from '@/agent/runtime/state/currentSessionUiTypes';

const DESIGN_BUILD_SAVE_ID = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave });
const DESIGN_CREATE_ID = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.create });

export type DesignBuildHostScope = Pick<PluginInvocationServicesSeed,
    'audienceApproval' | 'audienceApprovalAuthorization' | 'readAdmittedBuildImage'> & Readonly<{
    savedBuildNumber?: number;
}>;

type StoredDesignBuildAudience = ReturnType<typeof ReviewedArtifactDesignBuildAudienceV1Schema.parse>;

/** Reads the audience carried by a prepared Build save. Raw plugin input never owns it. */
export function readPreparedDesignBuildAudience(qualifiedActionId: string, input: unknown): boolean {
    return qualifiedActionId === DESIGN_BUILD_SAVE_ID && input !== null && typeof input === 'object'
        && REVIEWED_ARTIFACT_DESIGN_BUILD_AUDIENCE_FIELD_V1 in input
        && readStoredDesignBuildAudience(input[REVIEWED_ARTIFACT_DESIGN_BUILD_AUDIENCE_FIELD_V1]) !== undefined;
}

function readStoredDesignBuildAudience(value: unknown): StoredDesignBuildAudience | undefined {
    const parsed = ReviewedArtifactDesignBuildAudienceV1Schema.safeParse(value);
    return parsed.success && parsed.data.principals.length > 0 ? parsed.data : undefined;
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
    return Array.isArray(value);
}

export type TargetActionDefinition = Readonly<{
    id: string;
    personOnly?: PluginActionPresentUserGatePolicy['personOnly'];
    dangerLevel: PluginActionDangerLevelV2;
    readOnly?: import('@happier-dev/protocol/plugins/actions/v2').PluginActionContributionV2['readOnly'];
    returnsContent?: import('@happier-dev/protocol/plugins/actions/v2').PluginActionContributionV2['returnsContent'];
    approvalScope?: import('@happier-dev/protocol/plugins/actions/v2').PluginActionContributionV2['approvalScope'];
    sessionTarget?: import('@happier-dev/protocol/plugins/actions/v2').PluginActionContributionV2['sessionTarget'];
    scopes: readonly string[];
    surfaces: readonly string[];
    inputSchema?: object;
    secretInputPaths?: readonly string[];
    secretInputLabels?: Readonly<Record<string, string>>;
    resultSchema?: object;
    hostAccessRequests?: readonly TargetActionHostAccessRequest[];
    availability?: PluginActionAvailabilityV2 | null;
    confirmation?: PluginActionConfirmationV2;
    confirmationWhen?: PluginActionPresentUserGatePolicy['confirmationWhen'];
    operation?: ActionOperationDeclarationV1;
}>;

/**
 * Invocation-bound bridge to the daemon's canonical operation runner. The
 * runner owns start and terminal state; this registry can only forward
 * plugin-authored progress while the handler remains unsettled.
 */
export type TargetActionOperationProgressPort = Readonly<{
    update(progress: PluginActionOperationProgressUpdateV1): void;
}>;

export type TargetActionInvocationRegistration = Readonly<{
    family?: string;
    pluginId: string;
    pluginVersion: string;
    /** Process-local target occurrence, projected by the runtime owner. */
    occurrenceId: PluginRuntimeOccurrenceId;
    /** Durable source custody stamped by the runtime owner. */
    sourceCustody?: PluginSourceCustodyV1;
    localId: string;
    /** The declared name a review shows; not part of the fingerprinted policy. */
    title?: ResolvedTargetAction['title'];
    definition: TargetActionDefinition;
    inputParser?: PluginActionInputParser;
    resultParser?: PluginActionInputParser;
    handler(input: JsonValue, context: PluginInvocationContext, admitted?: ActionExecutorContext,
        designBuildScope?: DesignBuildHostScope): JsonValue | void | Promise<JsonValue | void>;
    observeRead?: PluginActionReadObserver;
    prepareApproval?(input: JsonValue, context: PluginInvocationContext): unknown;
}>;

export type TargetActionInvocationResult = TargetActionExecutionResult & Pick<ActionExecuteResult, 'automationNotices'>
    & Pick<Extract<ActionExecuteResult, { ok: true }>, 'allowedInSession'>
    /** The input of an approved request no longer fits the form the Action has now. */
    & Readonly<{ savedInputOutdated?: true }>;

type TargetActionPreDispatchResult = Readonly<{
    status: 'unavailable' | 'invalid';
    code: string;
    message: string;
}>;
type TargetActionFormAdmission = Readonly<{
    status: 'admitted';
    connectedAccountPurposeTarget?: import('@happier-dev/protocol').QualifiedConnectedAccountPurposeBindingTargetV1;
    connectedAccountTeamPrincipal?: Extract<import('@happier-dev/protocol/plugins/contributions/v2').DeploymentTargetRoleCommonInputV1['credentialPrincipal'], { kind: 'team' }>;
    connectedAccountPlatformOperation?: Extract<import('@happier-dev/protocol/teams/credentials/directMaterialV1').TeamCredentialDirectMaterialConsumerV1, { kind: 'platform_operation' }>;
    connectedAccountPurposeRuntime?: ReturnType<typeof import('@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime').createDaemonConnectedAccountPurposeBindingRuntime>;
    connectedAccountPurposeBindings?: ReadonlyMap<string, import('@/daemon/connectedServices/purposeBindings/deriveRegistryConnectedAccountPurposeAuthorizations').AdmittedRegistryConnectedAccountActionBinding>;
    deploymentSource?: PluginInvocationServicesSeed['deploymentSource'];
    managedWorkloads?: PluginInvocationServicesSeed['managedWorkloads'];
    branchEffect?: import('@/deployments/targets/admitDeploymentTargetRoleForHost').DeploymentTargetRoleAdmissionForHost['branchEffect'];
    settleDataRemoval?: (remove: () => Promise<JsonValue | void>) => Promise<JsonValue | void>;
    /** Captured by target-role admission, never derived from handler input. */
    readDataRole?: PluginInvocationServicesSeed['readDataRole'];
}>;

type TargetActionConnectedAccountOperationBinding = Readonly<{
    exactPurposeBindingSubjectId?: string;
    watcherHttpAdapter?: PluginInvocationServiceBinding['watcherHttpAdapter'];
    executeBrokeredAction?: Extract<import('@/daemon/connectedServices/purposeBindings/teamDirectMaterialAdmission').ActionPurposeBindingAdmission, { kind: 'brokered' }>['execute'];
    connectedAccountsOwner?: import('./services/connectedAccounts').StablePluginConnectedAccountsOwner;
    dispose(): void;
}>;

export type BrokeredActionCustodianGrant = import('@happier-dev/protocol/teams/credentials/resourceRefV1').TeamCredentialResourceRefV1 & Readonly<{
    purpose: import('@happier-dev/protocol').QualifiedConnectedAccountPurposeV1;
    source: import('@happier-dev/protocol/teams/credentials/sourceBindingV1').TeamCredentialSourceBindingV1;
    deploymentSource?: PluginInvocationServicesSeed['deploymentSource'];
}>;

export type InvokeTargetActionParams = Readonly<{
    /** Existing originating operation identity, diagnostic only. */
    requestId?: string;
    /** Host-private sink captured from an admitted Domain's controller and receiver. */
    machineConnectorSecrets?: PluginServices['machineConnectorSecrets'];
    /**
     * Set only by in-process host code that hands the executed value to a native
     * executor as operands. That value skips the diagnostic redaction which
     * corrupts machine data (URL userinfo). Failures and every other caller keep
     * the public projection; the host consumer owns keeping it out of output.
     */
    hostConsumesExecutedValue?: true;
    pluginId: string;
    localId: string;
    input: unknown;
    /** Validated and retained by the approval decision owner, separate from the immutable subject. */
    approvedInputEdit?: JsonObject;
    surface: NonNullable<ActionExecutorContext['surface']> & PluginInvocationSurface;
    /** Actual host invocation origin, distinct from the target capability surface. */
    invocationSurface?: PluginInvocationSurface;
    /** Captured at the host ingress independently of its presentation surface. */
    invocationAuthority?: ActionRequiredAuthority;
    /** Authority for the declaration's confirmation default, separate from effect admission. */
    confirmationAuthority?: ActionRequiredAuthority;
    /** Host-stamped provenance for a plugin-to-plugin edge. */
    caller?: PluginInvocationCaller;
    initiatingActionCaller?: import('@happier-dev/protocol/actions').ActionCaller;
    startedBy?: import('@happier-dev/protocol').WorkflowRunStartedByV1;
    /** Host-private external API authority; never projected into plugin context. */
    externalActionContext?: PluginExternalActionContext;
    /** Catalog title from the admitted contribution and its plugin. Never derived from forwarded input. */
    sessionAllowedActionTitle?: () => string;
    /** Original host-admitted source, distinct from immediate plugin capability identity. */
    approvalContext?: import('@happier-dev/protocol').ActionExecutorContext & Readonly<{
        machineAdmission?: Pick<SocketRpcMachineAdmissionContextV1, 'actorAccountId' | 'machineId' | 'installationId'>;
        authenticatedLocalRootCustody?: import('@/api/rpc/types').RpcLocalActionContext['authenticatedLocalRootCustody'];
        callerInputAuthorization?: RpcActionExecutorContext['callerInputAuthorization'];
    }>;
    /** Current daemon identity from the already matched approval replay placement. */
    approvalReplayMachine?: PluginInvocationContext['chosenMachine'];
    isApprovalReplay?: true;
    /** Host-read: who approved the calling Action of this internal step; their yes covers the step's own host effects. */
    callerApprovedBy?: Readonly<{ accountId: string }>;
    approvedActionPreparation?: TargetActionCurrentIntentRequest['approvalPreparation'];
    /** Account custody retained by the admitted containing Session. */
    requesterAccount?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1;
    /** Another person's request without their own Saved Secret custody; Account Secret reads refuse. */
    requesterSavedSecretCustodyWithheld?: true;
    /** Another person's work: the Action's services don't use what is the executing Account's own. */
    accountUseRefusal?: PluginInvocationServicesSeed['accountUseRefusal'];
    /**
     * Exact target-occurrence fact from an admitted targeted operation. It is
     * private Action-dispatch evidence, not a caller assertion or SDK input.
     */
    expectedAdmittedTargetOccurrence?: Readonly<{
        pluginId: string;
        occurrenceId: string;
    }>;
    /**
     * Local liveness of the admitted mount at the point of target effect.
     * This is request-scoped evidence, never persisted caller authority.
     */
    isMountedCallerCurrent?: () => boolean | Promise<boolean>;
    /** Untrusted transient settlement from the mounted UI ingress only. */
    selectedActionInputCarrier?: PluginUiSelectedActionInputCarrierV1;
    /** Bounded whole-message disclosure stamped by the ingress host. */
    messageAction?: MessageActionAvailableSnapshotV1;
    sessionId?: string;
    signal?: AbortSignal;
    /** Resource-only constraint, enforced on the canonical normalized operand. */
    requiredReadOnly?: true;
    resourceSessionId?: string;
    /** Host-private subscription sink; never authored Action input. */
    readObservation?: Readonly<{ authorityPurpose?: string; invalidate(): void;
        emit?(result: JsonValue): Promise<void>;
        retire?(error?: import('@happier-dev/protocol/plugins/errors').PluginErrorContract): void;
        accept(subscription: Disposable): void }>;
    facts?: ContributionPolicyFacts;
    requestCurrentIntent?: (request: TargetActionCurrentIntentRequest) => Promise<TargetActionCurrentIntentResult>;
    /** The same Build effect waiting on a new ordinary question after Home's no-effect refusal. */
    /** Host-stamped durable target for exact API approval replay. */
    replayPlacement?: TargetActionApprovalReplayPlacementV1;
    /** Require consent for this admission even when the initial policy does not ask. */
    requireCurrentIntent?: true;
    /** Only the requester App can open this Action's saved data. Prior review cannot supply it. */
    askedForSavedData?: true;
    approvedEnvironmentScope?: ActionEnvironmentApprovalScopeAdmissionV1['scope'];
    /** Current host Action-settings policy, retaining a person-only approval when required. */
    isApprovalRequiredByActionSettings?: (manifestDefault: boolean, input?: unknown,
        environmentAdmission?: ActionEnvironmentApprovalScopeAdmissionV1, isReadOnly?: boolean,
        targetApprovalScope?: ActionArtifactApprovalScopeV1 | ActionPluginTargetApprovalScopeV1) => boolean | NonNullable<ActionApprovalRoutingDecision['deciderRequirement']> | 'answeredBySavedAllow'
        | { allowedInSession: true; answeredBySavedAllow?: true; instruction?: string };
    /** Uses ordinary Action policy for a write requested at the checkout port. */
    requiresCheckoutWriteApproval?: (input: unknown, environmentAdmission?: ActionEnvironmentApprovalScopeAdmissionV1,
        artifactApprovalScope?: ActionArtifactApprovalScopeV1) => boolean;
    resolveEnvironmentApprovalScope?: ActionExecutorDeps['resolveEnvironmentApprovalScope'];
    /** Present only when the daemon operation runner already owns this invocation. */
    operationProgress?: TargetActionOperationProgressPort;
    operationAcceptance?: import('@happier-dev/protocol').ActionExecutorContext['operationAcceptance'];
    operationOwnerUpdate?: import('@happier-dev/protocol').ActionExecutorContext['operationOwnerUpdate'];
    /** Host-private custody admission; never projected into plugin context. */
    beforeHandlerInvocation?: () => Promise<void>;
    authorizeWorkspaceWrite?: () => Promise<void>;
    /** Live host-owned managed credential lease, never selected by plugin code. */
    exactPurposeBindingSubjectId?: string;
    /** Host-private custodian broker grant: Home verified this exact Team resource, purpose, and input digest. */
    brokeredGrant?: BrokeredActionCustodianGrant;
    /** Captured host route after managed custody admission. */
    executeBrokeredAction?: TargetActionConnectedAccountOperationBinding['executeBrokeredAction'];
    /** Host-only streaming observer for an admitted managed native Exec role. */
    execInvocationSignal?: AbortSignal;
    execOutputObserver?: (output: import('@happier-dev/plugin-sdk/exec').PluginProcessOutput) => void;
    /** Host-only input of an admitted managed native `stream` channel. */
    execChannelInput?: (process: Pick<import('@happier-dev/plugin-sdk/exec').PluginProcessHandle, 'write' | 'closeStdin'>) => () => void;
    execInvocationTimeoutMs?: number | null;
    /** Host-private exact admitted row material; never projected into SDK context. */
    managedBootstrapCredential?: ManagedBootstrapCredentialInvocationBinding;
    managedSshHostTrust?: PluginInvocationServicesSeed['managedSshHostTrust'];
    managedNativeCredentials?: ManagedNativeCredentialInvocationBinding;
}>;

type TargetActionRunOptions = Readonly<{
    signal?: AbortSignal;
    operationProgress?: TargetActionOperationProgressPort;
    operationAcceptance?: ActionExecutorContext['operationAcceptance'];
    operationOwnerUpdate?: ActionExecutorContext['operationOwnerUpdate'];
    retainedRequesterAuthorization?: ActionExecutorContext['externalActionExecutionAuthorization'];
}>;

export type TargetActionInvocationPreparation = Readonly<
    | { kind: 'settled'; result: TargetActionInvocationResult }
    | { kind: 'ready'; run(options?: TargetActionRunOptions): Promise<TargetActionInvocationResult> }
>;

function projectPluginOperationProgress(
    update: PluginActionOperationProgressUpdateV1,
): PluginActionOperationProgressUpdateV1 {
    const hasCurrent = update.current !== undefined;
    const hasTotal = update.total !== undefined;
    const hasPhase = update.phase !== undefined;
    if (hasCurrent || hasTotal) {
        if (!hasCurrent || !hasTotal) {
            throw new TypeError('Determinate operation progress requires current and total');
        }
        const candidate = {
            kind: 'determinate' as const,
            current: update.current,
            total: update.total,
            ...(update.label === undefined ? {} : { label: update.label }),
        };
        const parsed = ActionOperationProgressV1Schema.safeParse(candidate);
        if (!parsed.success || parsed.data.kind !== 'determinate') {
            throw new TypeError('Invalid determinate operation progress');
        }
        return Object.freeze({
            current: parsed.data.current,
            total: parsed.data.total,
            ...(parsed.data.label === undefined ? {} : { label: parsed.data.label }),
        });
    }
    if (hasPhase) {
        if (update.label === undefined) {
            throw new TypeError('Phase operation progress requires a label');
        }
        const parsed = ActionOperationProgressV1Schema.safeParse({
            kind: 'phase',
            phase: update.phase,
            label: update.label,
            ...(update.review ? { review: update.review } : {}),
        });
        if (!parsed.success || parsed.data.kind !== 'phase') {
            throw new TypeError('Invalid phase operation progress');
        }
        return Object.freeze({ phase: parsed.data.phase, label: parsed.data.label, ...(parsed.data.review ? { review: parsed.data.review } : {}) });
    }
    const parsed = ActionOperationProgressV1Schema.safeParse({
        kind: 'indeterminate',
        ...(update.label === undefined ? {} : { label: update.label }),
    });
    if (!parsed.success) throw new TypeError('Invalid indeterminate operation progress');
    return Object.freeze(parsed.data.label === undefined ? {} : { label: parsed.data.label });
}

function actionKey(pluginId: string, localId: string): string {
    return `${pluginId}\u0000${localId}`;
}

function unavailable(code: string, message: string): TargetActionInvocationResult {
    return Object.freeze({
        status: 'unavailable',
        code,
        message,
        actionHandlerInvocation: 'notStarted',
    });
}

function projectRequesterSession(
    approvalContext: InvokeTargetActionParams['approvalContext'],
): Pick<PluginInvocationContext, 'requesterSessionId' | 'requesterTurnId'> {
    const caller = approvalContext?.actionCaller;
    if (caller?.kind !== 'session') return {};
    const source = approvalContext?.sessionInputSource;
    const turnId = source && typeof source === 'object'
        && 'sourceSessionId' in source && source.sourceSessionId === caller.sessionId
        && 'sourceTurnId' in source && typeof source.sourceTurnId === 'string' && source.sourceTurnId.trim()
        ? source.sourceTurnId : undefined;
    return { requesterSessionId: caller.sessionId, ...(turnId === undefined ? {} : { requesterTurnId: turnId }) };
}

export function createTargetActionInvocationRegistry(params: Readonly<{
    actions: readonly TargetActionInvocationRegistration[];
    publishDocumentListener?: import('@/api/api').ApiClient['publishDocumentListener'];
    executionRealm?: 'account';
    admitContributedSessionReadSet?: ReturnType<typeof createActionExecutor>['admitContributedSessionReadSet'];
    resourceSessionHomeServerId?: string;
    subjectKinds?: readonly PluginAutomationSubjectKindDeclarationV1[];
    expectedActions?: readonly Readonly<{ pluginId: string; localId: string }>[];
    readActions?: () => readonly TargetActionInvocationRegistration[];
    resolveEnvironmentApprovalScope?: ActionExecutorDeps['resolveEnvironmentApprovalScope'];
    /** Required: a host without the Machine-local level reader would drop worktree/manual database approval floors (F10). */
    readMachineLocalDatabaseAgentLevel: Parameters<typeof withMachineLocalDatabaseAgentLevelV1>[1];
    resolveAuthorizationFacts: (action: ResolvedTargetAction) => TargetActionAuthorizationFacts;
    evaluateCatalogPolicy?: (params: Readonly<{
        pluginId: string;
        localId: string;
    }>) => TargetActionPolicyDecision;
    /**
     * The runtime final-policy owner supplies this read-only projection. The
     * invocation registry only delegates; it does not derive policy facts.
     */
    resolvePresentUserGatePolicy?: (
        pluginId: string,
        localId: string,
    ) => PluginActionPresentUserGatePolicy | null;
    resolveHostBinding: ResolveTargetActionHostBinding;
    createServices: CreatePluginInvocationServices;
    prepareDesignBuildAudience?(input: JsonValue, context: ActionExecutorContext,
        invocation: Pick<PluginInvocationContext, 'session' | 'services' | 'signal'>): Promise<DesignBuildAudiencePreparation | undefined>;
    readLocalObservationAccount?: import('./services/observationAccount').ReadLocalPluginObservationAccount;
    /** Join the host's exact demand before synchronous invocation services are exposed, including warm Actions. */
    prepareInvocationServices?(input: Readonly<{ pluginId: string; localId: string }>): Promise<void>;
    beginDiagnosticScope?: BeginPluginInvocationDiagnosticScope;
    /** `purpose: 'result'` projects a successful result: credential material only, not declared operands. */
    redactDiagnosticText?: (
        scope: Readonly<{ pluginId: string; occurrenceId: string; correlationId: string }>,
        value: string,
        purpose?: 'result',
    ) => string;
    completeDiagnosticScope?: (
        scope: Readonly<{ pluginId: string; occurrenceId: string; correlationId: string }>,
    ) => void;
    /**
     * Host-private current materialization for the exact target invocation.
     * It is the sole source for restamping a plugin-to-plugin caller edge.
     */
    resolveCurrentPluginMaterializationRef?(pluginId: string): PluginMachineMaterializationRefV1 | null;
    /** Canonical process-local occurrence authority for final Action admission. */
    readCurrentPluginOccurrenceId?(pluginId: string): string | null;
    resolveCurrentSessionUi?: (sessionId: string) => HostCurrentSessionUiServices | null;
    /**
     * Host-owned Action-form recheck. It runs after canonical
     * input-schema admission and immediately before the target handler.
     */
    revalidateActionFormInput?(input: Readonly<{
        pluginId: string;
        localId: string;
        input: unknown;
        sessionId?: string;
        requesterAccountId?: string;
        signal: AbortSignal;
        isCurrent(): boolean;
        approvalContext?: import('@happier-dev/protocol').ActionExecutorContext;
        brokeredGrant?: BrokeredActionCustodianGrant;
        exactPurposeBindingSubjectId?: string;
    }>): Promise<TargetActionPreDispatchResult | TargetActionFormAdmission | null>;
    /**
     * Host-private binding for this one admitted target-Action correlation.
     * It is deliberately neither a occurrenceId nor a background-service lease.
     */
    bindConnectedAccountActionOperation?(input: Readonly<{
        pluginId: string;
        pluginVersion: string;
        caller?: PluginInvocationCaller;
        approvalContext?: import('@happier-dev/protocol').ActionExecutorContext;
        requesterAccountId?: string;
        localId: string;
        input: JsonValue;
        correlationId: string;
        signal: AbortSignal;
        isCurrent(): boolean;
        recordOperationCredentialUse?: import('@happier-dev/protocol').ActionExecutorContext['recordOperationCredentialUse'];
        admittedPurposeTarget?: import('@happier-dev/protocol').QualifiedConnectedAccountPurposeBindingTargetV1;
        admittedTeamPrincipal?: Extract<import('@happier-dev/protocol/plugins/contributions/v2').DeploymentTargetRoleCommonInputV1['credentialPrincipal'], { kind: 'team' }>;
        admittedPlatformOperation?: Extract<import('@happier-dev/protocol/teams/credentials/directMaterialV1').TeamCredentialDirectMaterialConsumerV1, { kind: 'platform_operation' }>;
        admittedPurposeRuntime?: ReturnType<typeof import('@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime').createDaemonConnectedAccountPurposeBindingRuntime>;
        admittedPurposeBindings?: ReadonlyMap<string, import('@/daemon/connectedServices/purposeBindings/deriveRegistryConnectedAccountPurposeAuthorizations').AdmittedRegistryConnectedAccountActionBinding>;
    }>): Promise<TargetActionConnectedAccountOperationBinding | TargetActionPreDispatchResult | null>;
}>): Readonly<{
    expects(pluginId: string, localId: string): boolean;
    has(pluginId: string, localId: string): boolean;
    evaluateCatalogPolicy(pluginId: string, localId: string): TargetActionPolicyDecision;
    resolvePresentUserGatePolicy?(
        pluginId: string,
        localId: string,
    ): PluginActionPresentUserGatePolicy | null;
    prepareApprovalEdit(params: Readonly<{
        pluginId: string; localId: string; input: JsonValue; edit: JsonObject; signal?: AbortSignal;
    }>): JsonObject | null;
    prepare(params: InvokeTargetActionParams): Promise<TargetActionInvocationPreparation>;
    invoke(params: InvokeTargetActionParams): Promise<TargetActionInvocationResult>;
    refresh(): void;
    dispose(): void;
}> {
    const registryController = new AbortController();
    type IndexedAction = Readonly<{
        registration: TargetActionInvocationRegistration;
        invocation: ReturnType<typeof createPluginActionInvocation>;
        /** The exact retirement signal this entry's invocation was prepared against. */
        registrySignal: AbortSignal;
        isCurrent(): boolean;
    }>;

    /**
     * Preparing an invocation compiles the Action's input and result JSON Schemas, which builds a
     * schema compiler and generates a validator for each. When activation publishes new facts,
     * `refresh()` re-indexes every Action, so recompiling an unchanged Action occurrence wastes
     * preparation even when another plugin is the one that changed.
     *
     * A republish may rebuild the JSON declarations of the same occurrence. Keep the prepared
     * invocation when its schemas, read effect and executable parsers still agree so a pending
     * dispatch keeps the admission it already prepared.
     */
    function canReusePreparedInvocation(
        previous: IndexedAction,
        registration: TargetActionInvocationRegistration,
        registrySignal: AbortSignal,
    ): boolean {
        return previous.registrySignal === registrySignal
            && previous.registration.pluginId === registration.pluginId
            && previous.registration.localId === registration.localId
            && previous.registration.occurrenceId === registration.occurrenceId
            && previous.registration.inputParser === registration.inputParser
            && previous.registration.resultParser === registration.resultParser
            && sameStrictJsonValue(previous.registration.definition.readOnly, registration.definition.readOnly)
            && previous.registration.definition.returnsContent === registration.definition.returnsContent
            && sameStrictJsonValue(previous.registration.definition.inputSchema, registration.definition.inputSchema)
            && sameStrictJsonValue(previous.registration.definition.resultSchema, registration.definition.resultSchema);
    }

    function buildIndex(
        registrations: readonly TargetActionInvocationRegistration[],
        previous: ReadonlyMap<string, IndexedAction> = new Map(),
    ): ReadonlyMap<string, IndexedAction> {
        const next = new Map<string, IndexedAction>();
        for (const registration of registrations) {
            if (registration.family !== undefined && registration.family !== 'actions') {
                throw new Error(`Target invocation registration has wrong family '${registration.family}'`);
            }
            if (registration.localId !== registration.definition.id) {
                throw new Error(`Target action publication id '${registration.localId}' does not match manifest id '${registration.definition.id}'`);
            }
            const key = actionKey(registration.pluginId, registration.localId);
            if (next.has(key)) throw new Error(`Duplicate target action '${registration.pluginId}/actions/${registration.localId}'`);
            const definition: TargetActionDefinition = Object.freeze({
                id: registration.definition.id,
                ...(registration.definition.personOnly ? { personOnly: registration.definition.personOnly } : {}),
                dangerLevel: registration.definition.dangerLevel,
                ...(registration.definition.approvalScope === undefined ? {} : { approvalScope: registration.definition.approvalScope }),
                ...(registration.definition.readOnly === undefined ? {} : { readOnly: registration.definition.readOnly }),
                ...(registration.definition.returnsContent === undefined ? {} : { returnsContent: registration.definition.returnsContent }),
                ...(registration.definition.sessionTarget === undefined ? {} : { sessionTarget: registration.definition.sessionTarget }),
                scopes: Object.freeze([...registration.definition.scopes]),
                surfaces: Object.freeze([...registration.definition.surfaces]),
                ...(registration.definition.confirmation === undefined
                    ? {}
                    : { confirmation: registration.definition.confirmation }),
                ...(registration.definition.confirmationWhen === undefined
                    ? {}
                    : { confirmationWhen: registration.definition.confirmationWhen }),
                ...(registration.definition.hostAccessRequests === undefined
                    ? {}
                    : {
                        hostAccessRequests: Object.freeze(registration.definition.hostAccessRequests.map((entry) => Object.freeze({
                            request: PluginHostAccessRequestV2Schema.parse(entry.request),
                            required: entry.required,
                        }))),
                    }),
                ...(registration.definition.inputSchema === undefined ? {} : { inputSchema: registration.definition.inputSchema }),
                secretInputPaths: Object.freeze([...(registration.definition.secretInputPaths ?? [])]),
                ...(registration.definition.secretInputLabels === undefined ? {} : {
                    secretInputLabels: Object.freeze({ ...registration.definition.secretInputLabels }),
                }),
                ...(registration.definition.resultSchema === undefined ? {} : { resultSchema: registration.definition.resultSchema }),
                ...(registration.definition.availability === undefined ? {} : { availability: registration.definition.availability }),
                ...(registration.definition.operation === undefined
                    ? {}
                    : { operation: Object.freeze({ ...registration.definition.operation }) }),
            });
            const storedRegistration = Object.freeze({ ...registration, definition });
            const isRegistrationCurrent = () => (
                !registryController.signal.aborted
                && actionsByKey.get(key)?.registration.occurrenceId === registration.occurrenceId
                && (registration.occurrenceId === undefined
                    || params.readCurrentPluginOccurrenceId?.(registration.pluginId) === registration.occurrenceId)
            );
            const registrySignal = registryController.signal;
            const reusable = previous.get(key);
            const invocation = reusable
                && canReusePreparedInvocation(reusable, storedRegistration, registrySignal)
                ? reusable.invocation
                : createPluginActionInvocation({
                    pluginId: registration.pluginId,
                    localId: registration.localId,
                    declaration: definition,
                    ...(definition.inputSchema === undefined ? {} : { inputSchema: definition.inputSchema }),
                    ...(registration.inputParser === undefined ? {} : { inputParser: registration.inputParser }),
                    ...(definition.resultSchema === undefined ? {} : { resultSchema: definition.resultSchema }),
                    ...(registration.resultParser === undefined ? {} : { resultParser: registration.resultParser }),
                    occurrenceSignal: registrySignal,
                    isCurrent: isRegistrationCurrent,
                });
            next.set(key, Object.freeze({
                registration: storedRegistration,
                invocation,
                registrySignal,
                isCurrent: isRegistrationCurrent,
            }));
        }
        return next;
    }

    let actionsByKey = buildIndex(params.actions);
    const expectedActionKeys = new Set([
        ...params.actions.map((registration) => actionKey(registration.pluginId, registration.localId)),
        ...(params.expectedActions ?? []).map((expected) => actionKey(expected.pluginId, expected.localId)),
    ]);

    const isExpectedAdmittedTargetCurrent = async (
        expected: NonNullable<InvokeTargetActionParams['expectedAdmittedTargetOccurrence']>,
        caller: PluginInvocationCaller | undefined,
    ): Promise<boolean> => {
        if (caller?.kind !== 'plugin' || caller.pluginId !== expected.pluginId) {
            return false;
        }
        try {
            return params.readCurrentPluginOccurrenceId?.(expected.pluginId)
                === expected.occurrenceId;
        } catch {
            return false;
        }
    };

    function readFormAdmission(indexed: IndexedAction, invocation: InvokeTargetActionParams, input: unknown, signal: AbortSignal) {
        const requesterAccountId = readAdmittedActionRequesterAccountId(
            invocation.approvalContext, invocation.externalActionContext?.externalActionExecutionAuthorization,
        );
        return params.revalidateActionFormInput!({
            pluginId: indexed.registration.pluginId,
            localId: indexed.registration.localId,
            input,
            ...(invocation.sessionId ? { sessionId: invocation.sessionId } : {}),
            ...(requesterAccountId === undefined ? {} : { requesterAccountId }),
            signal,
            isCurrent: indexed.isCurrent,
            ...(invocation.approvalContext ? { approvalContext: invocation.approvalContext } : {}),
            ...(invocation.brokeredGrant ? { brokeredGrant: invocation.brokeredGrant } : {}),
            ...(invocation.exactPurposeBindingSubjectId ? { exactPurposeBindingSubjectId: invocation.exactPurposeBindingSubjectId } : {}),
        });
    }

    async function readRequesterDisplayName(
        scope: Parameters<typeof resolvePluginObservationAccount>[0], signal: AbortSignal,
    ): Promise<string | null> {
        const account = await resolvePluginObservationAccount(scope, params.readLocalObservationAccount);
        const profile = account ? await runWithServerHttpBaseUrl(account.serverUrl,
            () => fetchAccountProfile({ token: account.credentials.token, projection: 'self', signal })) : null;
        return profile && profile.id === scope.admittedRequesterAccountId ? profile.name : null;
    }

    function invocationServiceIdentity(
        indexed: IndexedAction,
        invocation: InvokeTargetActionParams,
        correlationId: string,
        lifetime: PluginInvocationLifetime,
    ) {
        const { registration } = indexed;
        const admittedRequesterAccountId = readAdmittedActionRequesterAccountId(
            invocation.approvalContext, invocation.externalActionContext?.externalActionExecutionAuthorization,
        );
        return {
            admittedRequesterAccountId: admittedRequesterAccountId ?? null,
            plugin: Object.freeze({ id: registration.pluginId, version: registration.pluginVersion }),
            contribution: Object.freeze({ id: registration.localId, qualifiedId: indexed.invocation.qualifiedId }),
            occurrenceId: registration.occurrenceId,
            ...(registration.sourceCustody === undefined ? {} : { sourceCustody: registration.sourceCustody }),
            correlationId,
            ...(invocation.requestId === undefined ? {} : { requestId: invocation.requestId }),
            surface: invocation.surface,
            ...(invocation.caller ? { caller: invocation.caller } : {}),
            ...(invocation.initiatingActionCaller ? { initiatingActionCaller: invocation.initiatingActionCaller } : {}),
            ...(invocation.startedBy ? { startedBy: invocation.startedBy } : {}),
            ...(invocation.externalActionContext ? { externalActionContext: invocation.externalActionContext } : {}),
            ...(invocation.requesterAccount ? { requesterAccount: invocation.requesterAccount } : {}),
            ...(invocation.requesterSavedSecretCustodyWithheld ? { requesterSavedSecretCustodyWithheld: true as const } : {}),
            ...(invocation.accountUseRefusal ? { accountUseRefusal: invocation.accountUseRefusal } : {}),
            ...(invocation.sessionId ? { session: Object.freeze({ id: invocation.sessionId }) } : {}),
            signal: lifetime.signal,
            redactionLifetimeSignal: lifetime.redactionLifetimeSignal,
            ...(registration.pluginId === TRIAGE_MANIFEST.id && registration.localId === TRIAGE_TASKS_COPY_JOB_ACTION_LOCAL_ID_V1
                ? { taskEditSettlementSignal: lifetime.redactionLifetimeSignal } : {}),
            isOccurrenceCurrent: indexed.isCurrent,
            retainCleanup: lifetime.retainCleanup,
        };
    }

    async function prepareActionApproval(
        prepare: NonNullable<TargetActionInvocationRegistration['prepareApproval']>,
        input: JsonValue,
        context: PluginInvocationContext,
    ) {
        const parsed = TargetActionApprovalRequestV1Schema.shape.approvalPreparation.safeParse(await prepare(input, context));
        if (!parsed.success || !parsed.data) {
            throw new PluginError({ code: 'plugin_action_approval_preparation_invalid', message: 'Invalid Action approval preparation' });
        }
        return parsed.data;
    }

    function actionInterrupted(indexed: IndexedAction, retirementMessage: string): PluginError {
        return indexed.isCurrent()
            ? new PluginError({ code: 'plugin_action_aborted', message: 'Plugin action invocation was cancelled' })
            : new PluginError({ code: 'plugin_action_generation_retired', message: retirementMessage });
    }

    async function invokeHandler(
        indexed: IndexedAction,
        preparedInput: Extract<ReturnType<IndexedAction['invocation']['prepare']>, { kind: 'ready' }>,
        invocation: InvokeTargetActionParams,
        serviceBinding: PluginInvocationServiceBinding,
        correlationId: string,
        lifetime: PluginInvocationLifetime,
        assertSharedSaveCurrent: () => void,
        sharedSaveAdmission?: PluginSharedSaveAdmission,
        currentIntentAdmitted?: Readonly<{ artifactId?: string; approvedBy?: Readonly<{ accountId: string }>; scopedArtifactId?: string }>,
        approvedCollections?: PluginInvocationServicesSeed['approvedCollections'],
        approvedResult?: Extract<TargetActionCurrentIntentResult, { status: 'approved' }>['approvedResult'],
        reviewedCreate?: TargetActionFormAdmission,
        designBuildScope?: DesignBuildHostScope,
        actionPreparation?: NonNullable<TargetActionCurrentIntentRequest['approvalPreparation']>,
        sessionAnswerConsentSentence?: string,
    ): Promise<TargetActionInvocationResult> {
        const { registration } = indexed;
        const admittedContext = invocation.approvalContext;
        const identity = invocationServiceIdentity(indexed, invocation, correlationId, lifetime);
        const requesterAccountId = identity.admittedRequesterAccountId;
        const readCurrentPluginOccurrenceId = params.readCurrentPluginOccurrenceId;
        const requester = requesterAccountId === null ? {} : { requesterAccountId };
        let actionHandlerInvocation: PluginActionHandlerInvocation | undefined = 'notStarted';
        const operationProgress = registration.definition.operation
            ? invocation.operationProgress
            : undefined;
        let operationSettled = false;
        const invokePrepared = invocation.readObservation ? preparedInput.observe : preparedInput.invoke;
        let admittedPurposeTarget: import('@happier-dev/protocol').QualifiedConnectedAccountPurposeBindingTargetV1 | undefined;
        let admittedTeamPrincipal: Extract<import('@happier-dev/protocol/plugins/contributions/v2').DeploymentTargetRoleCommonInputV1['credentialPrincipal'], { kind: 'team' }> | undefined;
        let admittedPlatformOperation: Extract<import('@happier-dev/protocol/teams/credentials/directMaterialV1').TeamCredentialDirectMaterialConsumerV1, { kind: 'platform_operation' }> | undefined;
        let admittedPurposeRuntime: ReturnType<typeof import('@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime').createDaemonConnectedAccountPurposeBindingRuntime> | undefined;
        let admittedPurposeBindings: ReadonlyMap<string, import('@/daemon/connectedServices/purposeBindings/deriveRegistryConnectedAccountPurposeAuthorizations').AdmittedRegistryConnectedAccountActionBinding> | undefined;
        let deploymentSource: PluginInvocationServicesSeed['deploymentSource'];
        let managedWorkloads: PluginInvocationServicesSeed['managedWorkloads'];
        let readDataRole: PluginInvocationServicesSeed['readDataRole'];
        let branchEffect: TargetActionFormAdmission['branchEffect'];
        let settleDataRemoval: TargetActionFormAdmission['settleDataRemoval'];
        const redactDiagnosticText = params.redactDiagnosticText;
        const qualifiedActionId = indexed.invocation.qualifiedId;
        const automaticPaidEffect = !invocation.readObservation && retainAutomaticPaidActionResultAfterStop(
            qualifiedActionId, preparedInput.input, admittedContext, invocation.caller,
        );
        const retainAfterStop = invocation.signal && automaticPaidEffect;
        const pending = invokePrepared({
            ...(retainAfterStop ? { retainResultAfterCallerCancellation: true as const } : {}),
            recordDiagnostic: diagnostic => logger.warnLocalFile('[Deployment] Unavailable', {
                ...diagnostic, requestId: invocation.requestId ?? correlationId,
            }),
            ...(redactDiagnosticText ? { recordUnexpectedHandlerFailure: (error: unknown) => {
                if (!(error instanceof Error)) return;
                const scope = { pluginId: registration.pluginId, occurrenceId: registration.occurrenceId, correlationId };
                const stack = error.stack;
                const message = error.message;
                const topFrame = stack?.split('\n').slice(1).find(line => /^\s+at /.test(line))?.trim();
                logger.warnLocalFile('Plugin Action handler exception', {
                    pluginId: registration.pluginId, localId: registration.localId,
                    requestId: invocation.requestId ?? correlationId,
                    message: redactDiagnosticText(scope, message),
                    ...(topFrame ? { topFrame: redactDiagnosticText(scope, topFrame) } : {}),
                });
            } } : {}),
            ...(invocation.signal ? { signal: invocation.signal } : {}),
            ...(params.revalidateActionFormInput
                ? {
                    preDispatch: async ({ input, signal }) => {
                        const admission = reviewedCreate ?? await readFormAdmission(indexed, invocation, input, signal);
                        if (admission?.status === 'admitted') {
                            admittedPurposeTarget = admission.connectedAccountPurposeTarget;
                            admittedTeamPrincipal = admission.connectedAccountTeamPrincipal;
                            admittedPurposeRuntime = admission.connectedAccountPurposeRuntime;
                            admittedPurposeBindings = admission.connectedAccountPurposeBindings;
                            admittedPlatformOperation = admission.connectedAccountPlatformOperation;
                            deploymentSource = admission.deploymentSource;
                            managedWorkloads = admission.managedWorkloads;
                            readDataRole = admission.readDataRole;
                            settleDataRemoval = admission.settleDataRemoval;
                            branchEffect = admission.branchEffect;
                            if (reviewedCreate) {
                                try {
                                    await branchEffect?.createReview?.assertCurrent(signal);
                                } catch (error) {
                                    const failure = parseActionExecuteFailure(error);
                                    if (!failure || signal.aborted) throw error;
                                    return { status: 'unavailable' as const, code: failure.errorCode,
                                        message: readDeploymentRefusalRecoveryV1(failure.errorCode)?.remedy ?? failure.error };
                                }
                            }
                            if (branchEffect?.providerProjectId) {
                                const context: WorkflowActionApprovalContext | undefined = invocation.approvalContext;
                                await context?.retainDeploymentBranchProject?.(branchEffect.providerProjectId);
                            }
                            return null;
                        }
                        return admission;
                    },
                }
                : {}),
            handler: async ({ input, qualifiedId, signal, isReadOnly }) => {
                const effectInput = branchEffect?.input ?? input;
                const connectionSave = sharedSaveAdmission ?? (branchEffect?.privateConnectionSave
                    ? readReviewedSharedSaveAdmission(effectInput, assertSharedSaveCurrent) : undefined);
                const abortContext = () => {
                    lifetime.settleContext();
                };
                signal.addEventListener('abort', abortContext, { once: true });
                if (signal.aborted) abortContext();
                const currentSession = invocation.sessionId
                    ? params.resolveCurrentSessionUi?.(invocation.sessionId) ?? null
                    : null;
                // Only managed source custody carries the retained immutable
                // package occurrenceId used to qualify Session presentation
                // keys. Live invocation currentness remains occurrence-owned.
                const presentationOwner = invocation.sessionId && registration.sourceCustody?.kind === 'managed'
                    ? createHostSessionPresentationOwner({
                        pluginId: registration.pluginId,
                        contributionId: registration.localId,
                        generationId: registration.sourceCustody.immutableGenerationId,
                        invocationId: correlationId,
                    })
                    : undefined;
                const messageAction = invocation.messageAction
                    ? Object.freeze({ ...invocation.messageAction })
                    : undefined;
                const destination = isJsonObject(input)
                    ? FileDownloadDestinationV1Schema.safeParse(input.destination) : null;
                const operationAcceptance = invocation.operationAcceptance ?? invocation.approvalContext?.operationAcceptance;
                const operationOwnerUpdate = invocation.operationOwnerUpdate ?? invocation.approvalContext?.operationOwnerUpdate;
                const fileDownload = invocation.approvalContext?.prepareFileDownload
                    && (registration.definition.dangerLevel === 'writesLocal' || registration.definition.dangerLevel === 'destructive')
                    && !isReadOnly
                    && destination?.success ? Object.freeze({ destinationId: destination.data.destinationId,
                        retirementSignal: registryController.signal, operationAcceptance, operationOwnerUpdate,
                        publish: invocation.approvalContext.prepareFileDownload }) : undefined;
                const fileUploadSource = invocation.approvalContext?.receiveFileUpload && operationAcceptance && !isReadOnly
                    && (registration.definition.dangerLevel === 'writesLocal' || registration.definition.dangerLevel === 'destructive')
                    && isJsonObject(input) ? FileUploadSourceV1Schema.safeParse(input.source) : undefined;
                const receiveFileUpload = invocation.approvalContext?.receiveFileUpload;
                let uploadConsumed = false;
                const fileUpload = receiveFileUpload && operationAcceptance && fileUploadSource?.success
                    ? async (source: typeof fileUploadSource.data) => {
                        if (uploadConsumed || source.sourceId !== fileUploadSource.data.sourceId || source.sizeBytes !== fileUploadSource.data.sizeBytes
                            || source.sha256 !== fileUploadSource.data.sha256) {
                            throw new PluginError({ code: 'filesystem_transfer_custody_required' });
                        }
                        uploadConsumed = true;
                        return await receiveFileUpload(fileUploadSource.data, {
                            signal: lifetime.signal, retirementSignal: registryController.signal, operationAcceptance,
                        });
                    } : undefined;
                let observedAuthorityRetired = false;
                const retireObservedRead = (error?: import('@happier-dev/protocol/plugins/errors').PluginErrorContract) => {
                    if (observedAuthorityRetired) return;
                    observedAuthorityRetired = true;
                    if (invocation.readObservation?.retire) invocation.readObservation.retire(error);
                    else invocation.readObservation?.invalidate();
                };
                const retireReadObservation = (error?: import('@happier-dev/protocol/plugins/errors').PluginErrorContract) => {
                    if (lifetime.signal.aborted || !indexed.isCurrent()) return;
                    retireObservedRead(error);
                    lifetime.settleContext();
                };
                const context = invocation.approvalContext;
                const rootBinding = context?.externalActionExecutionAuthorization?.binding;
                const admittedReadRoot = isReadOnly && rootBinding && 'grant' in rootBinding
                    && rootBinding.contributedActionId === formatQualifiedPluginActionId({
                        pluginId: registration.pluginId, localId: registration.localId,
                    });
                // The policy gate has admitted this exact handler input. The
                // person's own app press supplies intent for its nested effects;
                // relaying to the Account host must not create another Ask.
                const ownUiPress = context?.surface === 'ui'
                    && (isPresentUserHostInvocation(context)
                        || isHomeAdmittedPresentUserHostInvocation(context, 'action.invoke'));
                const privateAcceptance = registration.definition.operation && ownUiPress && !invocation.caller
                    && (invocation.invocationSurface ?? invocation.surface) === 'ui'
                    && (!rootBinding || rootBinding.accountEncryptionMode !== undefined)
                    ? operationAcceptance?.acceptInitialResult
                    : undefined;
                // An approved Artifact (live or its durable replay) admits only this Action's own
                // host effects through `currentIntentParent`. The replay's port names this same
                // root; it is that admission, not a reviewed parent for further contributed Actions.
                const carriedReviewParent = readHostReviewedParentV1(context);
                const completedReviewParent = currentIntentAdmitted && carriedReviewParent?.actionId === ACTION_INVOKE_ACTION_ID_V1
                    && sameStrictJsonValue(carriedReviewParent.input,
                        { action: { pluginId: registration.pluginId, localId: registration.localId }, input })
                    ? null : carriedReviewParent;
                // A bare press admits only the pressed Action (owner 2026-11-15, option A).
                // A command the person typed is their yes in the same way (owner 2026-12-24).
                const ownPress = ownUiPress || readPersonsYesV1(context, 'action.invoke', input) === 'typed_command';
                const reviewedParentByPress = !completedReviewParent && ownPress;
                const reviewedParent = completedReviewParent
                    ?? (ownPress && context ? createHostReviewedChildPortV1({
                        actionId: 'action.invoke',
                        input: { action: { pluginId: registration.pluginId, localId: registration.localId }, input },
                        context, reviewAdmitted: true,
                    }).parent : null);
                const seed = Object.freeze({
                    ...identity,
                    ...(invocation.machineConnectorSecrets ? { machineConnectorSecrets: invocation.machineConnectorSecrets } : {}),
                    ...(deploymentSource ? { deploymentSource } : {}),
                    ...(managedWorkloads ? { managedWorkloads } : {}),
                    ...(readDataRole ? { readDataRole } : {}),
                    ...(reviewedParent ? { reviewedParent } : {}),
                    ...(currentIntentAdmitted && context
                        ? { currentIntentParent: createHostReviewedChildPortV1({
                            actionId: 'action.invoke',
                            input: { action: { pluginId: registration.pluginId, localId: registration.localId }, input },
                            context, reviewAdmitted: true,
                        }).parent, ...currentIntentAdmitted } : {}),
                    ...(reviewedParentByPress ? { reviewedParentByPress: true as const } : {}),
                    ...(ownUiPress ? { presentUserIntent: 'confirmed' as const } : {}),
                    ...(operationAcceptance && operationOwnerUpdate ? { finiteOperation: Object.freeze({
                        operationAcceptance, operationOwnerUpdate,
                    }) } : {}),
                    ...(fileDownload ? { fileDownload } : {}),
                    ...(fileUpload ? { fileUpload } : {}),
                    ...(connectionSave ? { sharedSaveAdmission: connectionSave } : {}),
                    ...(context ? { approvalContext: admittedReadRoot
                        ? { ...context, admittedReadOnlyContributedAction: true as const } : context } : {}),
                    ...(approvedCollections ? { approvedCollections } : {}),
                    actionInput: input,
                    ...(invocation.authorizeWorkspaceWrite ? { authorizeWorkspaceWrite: invocation.authorizeWorkspaceWrite } : {}),
                    ...(invocation.selectedActionInputCarrier
                        ? { selectedActionInputCarrier: invocation.selectedActionInputCarrier }
                        : {}),
                    ...(invocation.isMountedCallerCurrent
                        ? { isMountedCallerCurrent: invocation.isMountedCallerCurrent }
                        : {}),
                    ...(params.resolveCurrentPluginMaterializationRef
                        ? {
                            resolveCurrentPluginMaterializationRef: () => (
                                params.resolveCurrentPluginMaterializationRef!(
                                    registration.pluginId,
                                )
                            ),
                        }
                        : {}),
                    ...(messageAction ? { messageAction } : {}),
                    ...(currentSession ? { currentSession } : {}),
                    ...(readCurrentPluginOccurrenceId
                        ? { readCurrentOccurrenceId: () => readCurrentPluginOccurrenceId(registration.pluginId) }
                        : {}),
                    ...(invocation.readObservation ? { retireReadObservation } : {}),
                    ...(invocation.managedBootstrapCredential
                        ? { managedBootstrapCredential: invocation.managedBootstrapCredential }
                        : {}),
                    ...(invocation.managedSshHostTrust ? { managedSshHostTrust: invocation.managedSshHostTrust } : {}),
                    ...(invocation.managedNativeCredentials
                        ? { managedNativeCredentials: invocation.managedNativeCredentials }
                        : {}),
                });
                let connectedAccountOperationBinding:
                    | TargetActionConnectedAccountOperationBinding
                    | null = null;
                const disposeConnectedAccountOperationBinding = () => {
                    const binding = connectedAccountOperationBinding;
                    connectedAccountOperationBinding = null;
                    binding?.dispose();
                };
                const abortConnectedAccountOperationBinding = () => {
                    disposeConnectedAccountOperationBinding();
                };
                signal.addEventListener(
                    'abort',
                    abortConnectedAccountOperationBinding,
                    { once: true },
                );
                try {
                    await runTracedExternalActionInnerStage('contributed.services.prepare', () =>
                        params.prepareInvocationServices?.({
                            pluginId: registration.pluginId,
                            localId: registration.localId,
                        }), { invocationId: correlationId });
                    if (params.prepareInvocationServices) {
                        if (signal.aborted || lifetime.signal.aborted || !indexed.isCurrent()) {
                            throw actionInterrupted(indexed, 'Plugin action retired during service preparation');
                        }
                    }
                    // Currentness was admitted in `prepare` and re-checked once
                    // immediately before this handler (the executor `invoke`
                    // callback). Admitted work now runs under its captured
                    // lease; only cancellation stops it.
                    const operationResult = await runTracedExternalActionInnerStage('contributed.connected_account.bind', async () => invocation.exactPurposeBindingSubjectId === undefined && invocation.executeBrokeredAction === undefined
                        ? await params.bindConnectedAccountActionOperation?.({
                        pluginId: registration.pluginId,
                        pluginVersion: registration.pluginVersion,
                        ...(invocation.caller ? { caller: invocation.caller } : {}),
                        ...(invocation.approvalContext ? { approvalContext: invocation.approvalContext } : {}),
                        ...requester,
                        localId: registration.localId,
                        input: effectInput,
                        correlationId,
                        ...(admittedPurposeTarget ? { admittedPurposeTarget } : {}),
                        ...(admittedTeamPrincipal ? { admittedTeamPrincipal } : {}),
                        ...(admittedPurposeRuntime ? { admittedPurposeRuntime } : {}),
                        ...(admittedPurposeBindings ? { admittedPurposeBindings } : {}),
                        ...(admittedPlatformOperation ? { admittedPlatformOperation } : {}),
                        ...(seed.approvalContext?.recordOperationCredentialUse
                            ? { recordOperationCredentialUse: seed.approvalContext.recordOperationCredentialUse }
                            : {}),
                        signal: lifetime.signal,
                        isCurrent: () => (
                            !signal.aborted
                            && !lifetime.signal.aborted
                            && indexed.isCurrent()
                        ),
                        })
                        : null, { invocationId: correlationId });
                    if (operationResult && 'status' in operationResult) {
                        throw new PluginError({
                            code: operationResult.code,
                            message: operationResult.message,
                        });
                    }
                    connectedAccountOperationBinding = operationResult ?? null;
                    if (signal.aborted || lifetime.signal.aborted) {
                        throw actionInterrupted(indexed, 'Plugin action operation retired before dispatch');
                    }
                    const executeBrokeredAction = invocation.executeBrokeredAction
                        ?? connectedAccountOperationBinding?.executeBrokeredAction;
                    if (executeBrokeredAction) {
                        const carriesGuestHostKey = seed.managedBootstrapCredential?.role === 'acquire'
                            && isJsonObject(input) && typeof input.guestHostPublicKey === 'string';
                        const remote = projectContributedActionExecuteResult(await executeBrokeredAction({
                            input: effectInput,
                            ...(seed.deploymentSource ? { deploymentSource: {
                                source: seed.deploymentSource,
                                execInvocationSignal: invocation.execInvocationSignal,
                                execOutputObserver: invocation.execOutputObserver,
                            } } : {}),
                            ...(carriesGuestHostKey ? { readGuestHostPrivateKey: async () => {
                                const service = createMachineProvisionersInvocationService({ seed });
                                if (!service) throw new PluginError({ code: 'plugin_service_unavailable' });
                                const lease = await service.materializeGuestHostCredential();
                                try { return new TextDecoder().decode(lease.bytes); }
                                finally { await lease.dispose(); }
                            } } : {}),
                            ...(invocation.beforeHandlerInvocation ? { beforeHandlerInvocation: invocation.beforeHandlerInvocation } : {}),
                        }));
                        if (remote.status !== 'executed') {
                            const failure = { code: remote.code, message: remote.message,
                                ...(remote.retryable === undefined ? {} : { retryable: remote.retryable }),
                                ...readPluginActionFailureAuthorPayload(remote.data) };
                            if (remote.actionHandlerInvocation === 'notStarted') throw createPluginActionHandlerNotStartedError(failure);
                            actionHandlerInvocation = undefined;
                            throw new PluginError(failure);
                        }
                        actionHandlerInvocation = undefined;
                        return remote.value;
                    }
                    const exactPurposeBindingSubjectId = invocation.exactPurposeBindingSubjectId
                        ?? connectedAccountOperationBinding?.exactPurposeBindingSubjectId;
                    const watcherHttpAdapter = connectedAccountOperationBinding?.watcherHttpAdapter;
                    const effectiveServiceBinding = exactPurposeBindingSubjectId !== undefined
                        || watcherHttpAdapter !== undefined
                        || connectedAccountOperationBinding?.connectedAccountsOwner !== undefined
                        || invocation.execOutputObserver !== undefined || invocation.execChannelInput !== undefined
                        || invocation.execInvocationSignal !== undefined || invocation.execInvocationTimeoutMs !== undefined
                        ? Object.freeze({
                            ...serviceBinding,
                            ...(exactPurposeBindingSubjectId === undefined ? {} : { exactPurposeBindingSubjectId }),
                            ...(watcherHttpAdapter ? { watcherHttpAdapter } : {}),
                            ...(connectedAccountOperationBinding?.connectedAccountsOwner
                                ? { connectedAccountsOwner: connectedAccountOperationBinding.connectedAccountsOwner } : {}),
                            ...(invocation.execInvocationSignal === undefined ? {} : { execInvocationSignal: invocation.execInvocationSignal }),
                            ...(invocation.execOutputObserver === undefined ? {} : { execOutputObserver: invocation.execOutputObserver }),
                            ...(invocation.execChannelInput === undefined ? {} : { execChannelInput: invocation.execChannelInput }),
                            ...(invocation.execInvocationTimeoutMs === undefined ? {} : { execInvocationTimeoutMs: invocation.execInvocationTimeoutMs }),
                        })
                        : serviceBinding;
                    const services = params.createServices(seed, effectiveServiceBinding);
                    const localCustody = admittedContext?.authenticatedLocalRootCustody;
                    const savedHealthCheck = admittedContext?.admittedSavedHealthCheck;
                    const scopedContext = admittedContext as import('@/rpc/handlers/_actionDispatchAdapter').RpcActionExecutorContext | undefined;
                    const scopedSessionMachine = scopedContext?.openRequesterSessionHere
                        ? scopedContext.externalActionExecutionAuthorization?.binding
                        : undefined;
                    const chosenMachine = savedHealthCheck?.observer ?? admittedContext?.machineAdmission
                        ?? localCustody ?? invocation.approvalReplayMachine ?? scopedSessionMachine;
                    const boundMachine = admittedContext?.externalActionExecutionAuthorization?.binding;
                    const serverIdentityId = invocation.externalActionContext?.serverIdentityId ?? localCustody?.serverIdentityId
                        ?? admittedContext?.serverIdentityId ?? invocation.approvalReplayMachine?.serverIdentityId ?? boundMachine?.serverIdentityId;
                    const publishDocumentListener = params.publishDocumentListener;
                    const requesterAccount = seed.requesterAccount;
                    const requesterAccountId = seed.admittedRequesterAccountId;
                    const requesterOwned = chosenMachine && boundMachine && 'authentication' in boundMachine
                        && boundMachine.actionId === ACTION_INVOKE_ACTION_ID_V1 && boundMachine.authentication.kind === 'account'
                        && !boundMachine.sessionActionOrigin && !boundMachine.sessionActionSource && !boundMachine.workflowActionOrigin
                        && requesterAccountId === boundMachine.accountId && requesterAccountId === boundMachine.custodianAccountId
                        && chosenMachine.machineId === boundMachine.machineId && chosenMachine.installationId === boundMachine.installationId;
                    const documentListener = privateAcceptance && publishDocumentListener && requesterAccount && requesterAccountId
                        ? Object.freeze({
                            isRequesterCurrent: (signal: AbortSignal) => requesterAccount.isCurrent(signal),
                            publish: ({ port }: Readonly<{ port: number }>) => publishDocumentListener({
                                requesterAccountId, port, signal: lifetime.signal,
                            }),
                        }) : undefined;
                    const displayName = requesterAccountId && seed.plugin.id === CHANNELS_PLUGIN_ID
                        && seed.contribution.id === CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionList
                        ? await readRequesterDisplayName(seed, lifetime.signal).catch(() => null)
                        : undefined;
                    const context: PluginInvocationContext = Object.freeze({
                        plugin: seed.plugin,
                        contribution: seed.contribution,
                        surface: seed.surface,
                        invokedAtMs: lifetime.invokedAtMs,
                        invocationId: seed.correlationId,
                        ...(seed.requestId === undefined ? {} : { requestId: seed.requestId }),
                        ...(seed.caller ? { caller: seed.caller } : {}),
                        ...projectWorkflowTriggerEventInvocationBinding(admittedContext, seed.caller),
                        ...projectRequesterSession(admittedContext),
                        ...(requesterAccountId ? { requesterAccount: Object.freeze({
                            accountId: requesterAccountId, ...(displayName === undefined ? {} : { displayName }),
                        }) } : {}),
                        ...(chosenMachine ? { chosenMachine: Object.freeze({ machineId: chosenMachine.machineId,
                            installationId: chosenMachine.installationId, ...(serverIdentityId ? { serverIdentityId } : {}),
                            ...(requesterOwned ? { requesterOwned: true as const } : {}) }) } : {}),
                        ...(admittedContext ? { agentCaller: isAgentCaller(admittedContext),
                            ...(admittedContext.authority ? { authority: admittedContext.authority } : {}),
                        } : {}),
                        ...(seed.session ? { session: seed.session } : {}),
                        ...(invocation.approvalContext?.sessionTargetsV1
                            ? { sessionTargetsV1: invocation.approvalContext.sessionTargetsV1 } : {}),
                        ...(seed.messageAction ? { messageAction: seed.messageAction } : {}),
                        ...((registration.definition.operation?.progress === 'reported' && operationProgress) || privateAcceptance
                            ? {
                                operation: Object.freeze({
                                    update: (progress: PluginActionOperationProgressUpdateV1): void => {
                                        if (operationSettled || lifetime.signal.aborted || registration.definition.operation?.progress !== 'reported') return;
                                        operationProgress?.update(projectPluginOperationProgress(progress));
                                    },
                                    ...(documentListener ? { documentListener } : {}),
                                    ...(privateAcceptance ? {
                                        accept: (value: JsonValue): void => {
                                            if (operationSettled || lifetime.signal.aborted) return;
                                            privateAcceptance(() => {
                                                const projected = indexed.invocation.projectResult(value);
                                                if (projected.status !== 'executed') {
                                                    throw new PluginError({ code: projected.code, message: projected.message });
                                                }
                                                return projected.value;
                                            });
                                        },
                                    } : {}),
                                }),
                            }
                            : {}),
                        signal: seed.signal,
                        services,
                        ui: createPluginInvocationPresentation({
                            currentSession,
                            signal: seed.signal,
                            isOccurrenceCurrent: seed.isOccurrenceCurrent,
                            ...(presentationOwner ? { presentationOwner } : {}),
                        }),
                    });
                    const preparation = invocation.readObservation ? undefined : actionPreparation;
                    if (registration.prepareApproval && (signal.aborted || lifetime.signal.aborted || !indexed.isCurrent())) {
                        throw actionInterrupted(indexed, 'Plugin action retired during approval preparation');
                    }
                    if (invocation.beforeHandlerInvocation) {
                        await invocation.beforeHandlerInvocation();
                        // The custody transition awaits transport. Retirement during that
                        // wait still forbids the plugin effect, even if the server accepted
                        // the transition and must now recover an ambiguous started lease.
                        if (signal.aborted || lifetime.signal.aborted || !indexed.isCurrent()) {
                            throw actionInterrupted(indexed, 'Plugin action retired during custody admission');
                        }
                    }
                    actionHandlerInvocation = undefined;
                    if (invocation.readObservation) {
                        const observer = registration.observeRead;
                        if (!observer && !invocation.readObservation.authorityPurpose) throw new PluginError({ code: 'plugin_action_read_observation_unavailable', message: 'The read Action has no dependency observer' });
                        const invalidation = Object.freeze(Object.assign(() => {
                            if (!lifetime.signal.aborted && indexed.isCurrent()) invocation.readObservation?.invalidate();
                        }, { retire: retireReadObservation,
                            ...(invocation.readObservation.emit ? { emit: async (value: JsonValue) => {
                                if (lifetime.signal.aborted || !indexed.isCurrent()) return;
                                const emitted = indexed.invocation.projectResult(value);
                                const projected = projectTargetActionFailure(emitted, params.redactDiagnosticText
                                    ? text => params.redactDiagnosticText!({ pluginId: registration.pluginId,
                                        occurrenceId: registration.occurrenceId, correlationId }, text,
                                        emitted.status === 'executed' ? 'result' : undefined) : undefined);
                                if (projected.status !== 'executed') throw new PluginError({ code: projected.code, message: projected.message });
                                await invocation.readObservation?.emit?.(projected.value);
                            } } : {}),
                        }));
                        const subscription = invocation.readObservation.authorityPurpose
                            ? context.services.connectedAccounts.watch(invocation.readObservation.authorityPurpose, () => {})
                            : await observer!(input, invalidation, context);
                        if (!subscription || typeof subscription.dispose !== 'function') {
                            throw new PluginError({ code: 'plugin_action_read_observation_invalid', message: 'The read Action returned an invalid dependency observer' });
                        }
                        if (lifetime.signal.aborted || !indexed.isCurrent()) {
                            await subscription.dispose();
                            throw actionInterrupted(indexed, 'Observed Action authority retired during attachment');
                        }
                        let disposed = false;
                        let cleanup: void | Promise<void>;
                        const onAbort = () => {
                            void Promise.resolve(dispose()).catch(() => {});
                            // A target can retire while its caller Resource remains
                            // demanded. Its authority must be re-read, not silently kept.
                            retireObservedRead();
                        };
                        const dispose = () => {
                            if (disposed) return cleanup;
                            disposed = true;
                            lifetime.signal.removeEventListener('abort', onAbort);
                            try { cleanup = subscription.dispose(); }
                            catch (error) { cleanup = Promise.reject(error); }
                            // Abort cleanup cannot replace the admitted read fact;
                            // the invocation's existing private-cleanup owner retains it.
                            if (cleanup) void cleanup.catch(() => {});
                            return cleanup;
                        };
                        lifetime.retainCleanup({ async dispose() { await dispose(); } });
                        lifetime.signal.addEventListener('abort', onAbort, { once: true });
                        if (lifetime.signal.aborted || !indexed.isCurrent()) dispose();
                        invocation.readObservation.accept(Object.freeze({ dispose }));
                        return null;
                    }
                    const effectContext = preparation
                        ? Object.freeze({
                            ...context,
                            actionPreparation: preparation.retained,
                            ...(sessionAnswerConsentSentence === undefined ? {} : { sessionAnswerConsentSentence }),
                        }) : context;
                    const invokeHandler = async () => await runTracedExternalActionInnerStage('contributed.handler', () =>
                        approvedResult !== undefined ? approvedResult :
                        designBuildScope
                            ? registration.handler(effectInput, effectContext, admittedContext, designBuildScope)
                            : registration.handler(effectInput, effectContext, admittedContext), { invocationId: correlationId });
                    return await (settleDataRemoval ? settleDataRemoval(invokeHandler) : invokeHandler());
                } finally {
                    signal.removeEventListener(
                        'abort',
                        abortConnectedAccountOperationBinding,
                    );
                    if (invocation.readObservation && !lifetime.signal.aborted) {
                        // Its exact purpose selection belongs to the observed
                        // dependency lifetime, not only observer installation.
                        lifetime.retainCleanup({ async dispose() { disposeConnectedAccountOperationBinding(); } });
                    } else disposeConnectedAccountOperationBinding();
                    signal.removeEventListener('abort', abortContext);
                    if (!invocation.readObservation) lifetime.settleContext();
                }
            },
        });
        if (automaticPaidEffect && qualifiedActionId === DATABASE_STATEMENT_RUN_ACTION_ID_V1
            && admittedContext?.retainBoardDigestSourceUsage) {
            // The Resource can refuse its document before this accepted provider effect returns.
            admittedContext.retainBoardDigestSourceUsage(pending.then(result =>
                result.status === 'executed' && isJsonObject(result.value)
                    ? readWorkflowPaidWorkSourceUsage(result.value.cost, preparedInput.input) : undefined,
            () => undefined));
        }
        const result = await pending;
        operationSettled = true;
        if (result.status === 'executed' || actionHandlerInvocation === undefined) {
            return result;
        }
        return Object.freeze({
            ...result,
            actionHandlerInvocation,
        });
    }

    return Object.freeze({
        expects(pluginId, localId) {
            return expectedActionKeys.has(actionKey(pluginId, localId));
        },
        has(pluginId, localId) {
            return actionsByKey.has(actionKey(pluginId, localId));
        },
        evaluateCatalogPolicy(pluginId, localId) {
            return params.evaluateCatalogPolicy?.({ pluginId, localId }) ?? Object.freeze({
                outcome: 'unavailable',
                code: 'plugin_action_authorization_unavailable',
                requiresCurrentIntent: false,
            });
        },
        ...(params.resolvePresentUserGatePolicy
            ? {
                resolvePresentUserGatePolicy(pluginId: string, localId: string) {
                    return params.resolvePresentUserGatePolicy!(pluginId, localId);
                },
            }
            : {}),
        prepareApprovalEdit({ pluginId, localId, input, edit, signal }) {
            const indexed = actionsByKey.get(actionKey(pluginId, localId));
            if (!indexed || !isJsonObject(input)) return null;
            const declaration = indexed.registration.definition;
            const projection = projectTargetActionApprovalInput(input, declaration.secretInputPaths ?? []);
            const confirmation = resolveTargetActionConfirmationPresentation(declaration.confirmation, projection);
            if (!isTargetActionApprovalInputEdit(confirmation ?? {}, edit)) return null;
            const prepared = indexed.invocation.prepare({ ...input, ...edit }, { signal });
            if (prepared.kind !== 'ready' || !isJsonObject(prepared.input)) return null;

            // An executable parser may normalize the edited fields, but must preserve every other operand.
            const normalized = prepared.input;
            const keys = new Set([...Object.keys(input), ...Object.keys(normalized)]);
            if ([...keys].some(key => !Object.hasOwn(edit, key) && !sameStrictJsonValue(input[key], normalized[key]))) return null;
            const editedKeys = Object.keys(edit);
            if (editedKeys.some(key => !Object.hasOwn(normalized, key))) return null;
            return Object.fromEntries(editedKeys.map(key => [key, normalized[key]!]));
        },
        async prepare(invocation: InvokeTargetActionParams): Promise<TargetActionInvocationPreparation> {
            const key = actionKey(invocation.pluginId, invocation.localId);
            const indexed = actionsByKey.get(key);
            if (!indexed) return Object.freeze({
                kind: 'settled' as const,
                result: unavailable('plugin_action_handler_missing', 'No committed target action registration exists'),
            });
            let correlationId: string = randomUUID();
            const generationUnavailable = (
                reason: 'registry_disposed' | 'registration_withdrawn' | 'occurrence_not_current' | 'prepared_invocation_replaced',
            ): TargetActionInvocationResult => {
                const realm = params.executionRealm ?? 'machine';
                const code = 'plugin_action_generation_retired';
                logger.warnLocalFile('Plugin Action generation refused', {
                    pluginId: invocation.pluginId, localId: invocation.localId,
                    code, realm, requestId: invocation.requestId ?? correlationId,
                    reason, occurrenceId: indexed.registration.occurrenceId,
                    currentOccurrenceId: actionsByKey.get(key)?.registration.occurrenceId ?? null,
                    registryRetired: registryController.signal.aborted,
                });
                return Object.freeze({
                    status: 'unavailable',
                    code,
                    message: 'Plugin action occurrence is no longer current',
                    actionHandlerInvocation: 'notStarted',
                    data: { failureCause: {
                        phase: `plugin.action_generation.${realm}`,
                        errorClass: 'Error',
                        errorCode: code,
                        nativeErrorReason: reason,
                        httpStatus: null,
                    } },
                });
            };
            if (registryController.signal.aborted) {
                return Object.freeze({
                    kind: 'settled' as const,
                    result: generationUnavailable('registry_disposed'),
                });
            }
            if (!indexed.isCurrent()) return Object.freeze({
                kind: 'settled' as const,
                result: generationUnavailable('occurrence_not_current'),
            });
            let operationProgress = invocation.operationProgress;
            let operationAcceptance = invocation.operationAcceptance;
            let operationOwnerUpdate = invocation.operationOwnerUpdate;
            let sharedSaveAdmission: PluginSharedSaveAdmission | undefined;
            let approvedCollections: PluginInvocationServicesSeed['approvedCollections'];
            let approvedResult: Extract<TargetActionCurrentIntentResult, { status: 'approved' }>['approvedResult'];
            let sessionConsentInstruction: string | undefined;
            let sessionAllowedAction: AdmittedSessionAllowedAction | undefined;
            let actionPreparation = invocation.approvedActionPreparation;
            const lifetime = createPluginInvocationLifetime(AbortSignal.any([
                registryController.signal,
                ...(invocation.signal ? [invocation.signal] : []),
            ]));
            let diagnosticScope = Object.freeze({
                pluginId: indexed.registration.pluginId,
                occurrenceId: indexed.registration.occurrenceId,
                correlationId,
            });
            const beginDiagnosticScope = (input: JsonValue) => params.beginDiagnosticScope?.(
                diagnosticScope, lifetime.redactionLifetimeSignal, input,
                indexed.registration.definition.secretInputPaths ?? [],
            );
            const complete = async (): Promise<void> => {
                try {
                    params.completeDiagnosticScope?.(diagnosticScope);
                } catch {
                    // Diagnostic lease cleanup cannot replace the action result.
                } finally {
                    await lifetime.complete();
                }
            };
            // Declaration-owned confidential operands must be enrolled before an
            // executable parser can quote rejected raw input in its diagnostics.
            const rawInput = AgentRuntimeJsonValueV1Schema.safeParse(invocation.input);
            // Retain path evidence even when normalization consumes the operand.
            // It belongs to this invocation, independent of approval correlation.
            const rawDiagnosticConfidentiality = rawInput.success
                ? readTargetActionDiagnosticConfidentiality(rawInput.data, indexed.registration.definition.secretInputPaths ?? [])
                : undefined;
            if (rawInput.success) beginDiagnosticScope(rawInput.data);
            // The same normalized value is disclosed, fingerprinted and dispatched.
            // Durable replay must not run a transforming executable parser again.
            const qualifiedActionId = formatQualifiedPluginActionId({ pluginId: invocation.pluginId, localId: invocation.localId });
            const admittedEffect = invocation.requireCurrentIntent === true
                && invocation.approvalContext?.actionAutomationAdmission?.actionId === qualifiedActionId;
            const isDesignBuildSave = qualifiedActionId === DESIGN_BUILD_SAVE_ID;
            let storedDesignBuildAudience: StoredDesignBuildAudience | undefined;
            let executableInput = invocation.input;
            if (isDesignBuildSave && rawInput.success && isJsonObject(rawInput.data)
                && REVIEWED_ARTIFACT_DESIGN_BUILD_AUDIENCE_FIELD_V1 in rawInput.data) {
                const { [REVIEWED_ARTIFACT_DESIGN_BUILD_AUDIENCE_FIELD_V1]: carried, ...pluginInput } = rawInput.data;
                storedDesignBuildAudience = invocation.requireCurrentIntent === true
                    ? readStoredDesignBuildAudience(carried) : undefined;
                if (!storedDesignBuildAudience) {
                    await complete();
                    return Object.freeze({ kind: 'settled' as const, result: Object.freeze({
                        status: 'invalid' as const, code: 'plugin_action_input_schema_invalid',
                        message: 'plugin_action_input_schema_invalid', actionHandlerInvocation: 'notStarted' as const,
                    }) });
                }
                executableInput = pluginInput;
            }
            let preparedInput = indexed.invocation.prepare(executableInput, {
                ...(invocation.signal ? { signal: invocation.signal } : {}),
                ...(invocation.requireCurrentIntent === true ? { inputAlreadyNormalized: true as const } : {}),
                ...(admittedEffect ? { admittedEffect: true as const } : {}),
            });
            if (preparedInput.kind === 'settled') {
                try {
                    return Object.freeze({ kind: 'settled' as const, result: {
                        ...projectTargetActionFailure({ ...preparedInput.result, actionHandlerInvocation: 'notStarted' }, params.redactDiagnosticText
                            ? value => params.redactDiagnosticText!(diagnosticScope, value) : undefined,
                            rawInput.success ? { input: rawInput.data, secretInputPaths: indexed.registration.definition.secretInputPaths ?? [] } : undefined),
                        ...(invocation.isApprovalReplay && preparedInput.result.status === 'invalid' && !preparedInput.result.issues
                            ? { savedInputOutdated: true as const } : {}) } });
                } finally { await complete(); }
            }
            if (invocation.readObservation && !invocation.readObservation.authorityPurpose && !indexed.registration.observeRead) {
                await complete();
                return Object.freeze({ kind: 'settled' as const, result: {
                    ...unavailable('plugin_action_read_observation_unavailable', 'The read Action has no dependency observer'),
                    actionHandlerInvocation: 'notStarted' as const,
                } });
            }
            if ((invocation.requiredReadOnly || invocation.readObservation)
                && !preparedInput.isReadOnly) {
                await complete();
                return Object.freeze({ kind: 'settled' as const,
                    result: { ...unavailable('plugin_action_read_only_required', 'This Resource requires an explicitly declared read operand'), actionHandlerInvocation: 'notStarted' as const } });
            }
            const sessionTarget = indexed.registration.definition.sessionTarget;
            let readSetFailures: readonly ActionSessionReadSetFailureV1[] | undefined;
            if (sessionTarget && isActionSessionReadSetV1(sessionTarget)) {
                const declaration = { ...sessionTarget, field: `input.${sessionTarget.field}` };
                const snapshot = invocation.approvalContext?.sessionTargetsV1;
                const wrappedInput = { input: preparedInput.input, action: { pluginId: invocation.pluginId, localId: invocation.localId } };
                const resourceHome = invocation.resourceSessionId ? params.resourceSessionHomeServerId : undefined;
                const serverId = invocation.approvalContext?.serverId ?? resourceHome;
                if (!preparedInput.isReadOnly || invocation.resourceSessionId && !resourceHome) {
                    await complete();
                    return { kind: 'settled', result: unavailable('plugin_action_read_only_required', 'Session sets require a bound read Action') };
                }
                if (snapshot?.actionId === ACTION_INVOKE_ACTION_ID_V1 && snapshot.field === declaration.field
                    && snapshot.contributedActionId === qualifiedActionId
                    && bindActionSessionTargetOperands(wrappedInput, snapshot, declaration, true)
                    && (!invocation.resourceSessionId || snapshot.targets.length === 1
                        && snapshot.targets[0]?.sessionId === invocation.resourceSessionId
                        && areServerProfileIdentifiersEquivalent(snapshot.targets[0].serverId, resourceHome)
                        && areServerProfileIdentifiersEquivalent(snapshot.targets[0].serverId, serverId))) {
                    // The outer Action admitted these exact operands. Preserve its single decision.
                } else {
                    const admit = params.admitContributedSessionReadSet;
                    if (!admit) {
                        await complete();
                        return { kind: 'settled', result: unavailable('session_target_unavailable', 'Session read admission is unavailable') };
                    }
                    const readSet = await admit(declaration, wrappedInput, {
                        ...invocation.approvalContext,
                        ...(serverId ? { serverId } : {}),
                        surface: invocation.surface,
                        actionCaller: invocation.initiatingActionCaller ?? invocation.approvalContext?.actionCaller,
                        sessionTargetsV1: undefined,
                        signal: lifetime.signal,
                        ...(invocation.resourceSessionId && resourceHome
                            ? { expectedSessionAddress: { serverId: resourceHome, sessionId: invocation.resourceSessionId } } : {}),
                    }).catch(error => { if (lifetime.signal.aborted) return { ok: false as const, errorCode: 'cancelled', error: 'cancelled' }; throw error; });
                    if ('ok' in readSet) {
                        await complete();
                        return { kind: 'settled', result: unavailable(readSet.errorCode, readSet.error) };
                    }
                    if (readSet.targets) {
                        const filtered = indexed.invocation.prepare(readSet.input.input, { signal: lifetime.signal, inputAlreadyNormalized: true });
                        if (filtered.kind === 'settled') {
                            await complete();
                            return { kind: 'settled', result: filtered.result };
                        }
                        preparedInput = filtered;
                        readSetFailures = readSet.failures;
                        invocation = { ...invocation, approvalContext: { ...invocation.approvalContext, sessionTargetsV1: readSet.targets } };
                    } else if (readSet.failures) {
                        await complete();
                        return { kind: 'settled', result: { status: 'executed',
                            value: { kind: 'sessionReadSet', result: null, failures: readSet.failures } } };
                    }
                }
            }
            if (!isActionSessionReadSetV1(sessionTarget) && invocation.resourceSessionId && indexed.registration.definition.sessionTarget
                && preparedInput.input !== null && typeof preparedInput.input === 'object' && !isJsonArray(preparedInput.input)) {
                const operands = readActionSessionTargetOperands(preparedInput.input, indexed.registration.definition.sessionTarget.field);
                if (operands.some(operand => operand.value !== invocation.resourceSessionId)) {
                    await complete();
                    return Object.freeze({ kind: 'settled' as const, result: {
                        ...unavailable('plugin_action_resource_session_mismatch', 'Resource reads retain their exact host-stamped Session'),
                        actionHandlerInvocation: 'notStarted' as const,
                    } });
                }
            }
            if (!isActionSessionReadSetV1(sessionTarget) && invocation.readObservation && indexed.registration.definition.sessionTarget
                && preparedInput.input !== null && typeof preparedInput.input === 'object' && !isJsonArray(preparedInput.input)) {
                const operands = readActionSessionTargetOperands(preparedInput.input, indexed.registration.definition.sessionTarget.field);
                if (operands.some(operand => {
                    try { return typeof normalizeSessionTargetV1(operand.value) !== 'string'; }
                    catch { return true; }
                })) {
                    await complete();
                    return Object.freeze({ kind: 'settled' as const, result: {
                        ...unavailable('plugin_action_read_observation_session_unresolved', 'Read observation requires exact host-resolved Session operands'),
                        actionHandlerInvocation: 'notStarted' as const,
                    } });
                }
            }
            beginDiagnosticScope(preparedInput.input);
            let environmentAdmission: ActionEnvironmentApprovalScopeAdmissionV1 | undefined;
            let ownRuleUnread = false;
            const environmentScoped = indexed.registration.definition.approvalScope === 'environment';
            if (invocation.requireCurrentIntent) {
                const admitted = consumeApprovedEnvironmentApprovalScopeV1(environmentScoped, invocation.approvedEnvironmentScope);
                if (admitted && 'ok' in admitted) {
                    await complete();
                    return { kind: 'settled', result: unavailable(admitted.errorCode, admitted.error) };
                }
                environmentAdmission = admitted;
            } else if (environmentScoped) {
                const resolveEnvironment = invocation.resolveEnvironmentApprovalScope ?? params.resolveEnvironmentApprovalScope
                    ?? (async () => withActionFailureDiagnostic(
                        { ok: false as const, errorCode: 'deployment_unavailable', error: 'deployment_unavailable' },
                        { phase: 'deployment.plugin.approval.scope', causeKind: 'client_required' },
                        diagnostic => logger.warnLocalFile('[Deployment] Unavailable', { ...diagnostic, requestId: invocation.requestId ?? correlationId })));
                // The requester may supply Environment custody. Machine-local policy still comes from this Machine.
                const resolveScope = withMachineLocalDatabaseAgentLevelV1(resolveEnvironment, params.readMachineLocalDatabaseAgentLevel);
                try {
                    const admitted = await resolveScope({
                        actionId: formatQualifiedPluginActionId({ pluginId: invocation.pluginId, localId: invocation.localId }),
                        input: preparedInput.input,
                        context: { ...invocation.approvalContext, signal: lifetime.signal },
                        phase: 'prepare',
                    });
                    // The person's own rule is part of what only their App can open. They are asked without it, and it still
                    // decides once their yes brings it along.
                    ownRuleUnread = invocation.askedForSavedData === true && 'errorCode' in admitted
                        && admitted.errorCode === 'requester_account_material_unavailable';
                    if ('errorCode' in admitted && !ownRuleUnread) {
                        const diagnostic = readActionOutputDiagnostic(admitted);
                        if (diagnostic) logger.warnLocalFile('[Deployment] Unavailable', {
                            ...diagnostic, requestId: invocation.requestId ?? correlationId,
                        });
                        await complete();
                        return Object.freeze({ kind: 'settled' as const, result: carryActionFailureDiagnostic({
                            status: 'failed' as const, code: admitted.errorCode, message: admitted.error,
                            actionHandlerInvocation: 'notStarted' as const,
                        }, admitted) });
                    }
                    environmentAdmission = 'errorCode' in admitted ? { scope: null } : admitted;
                } catch (error) {
                    await complete();
                    return Object.freeze({ kind: 'settled' as const, result: withActionFailureDiagnostic({
                        status: 'failed' as const, code: 'deployment_unavailable', message: 'deployment_unavailable',
                        actionHandlerInvocation: 'notStarted' as const,
                    }, { phase: 'deployment.plugin.approval.scope', causeKind: 'native_failure', error },
                    diagnostic => logger.warnLocalFile('[Deployment] Unavailable', { ...diagnostic, requestId: invocation.requestId ?? correlationId })) });
                }
            }
            const automationPort = invocation.approvalContext?.actionAutomationPort;
            const effectHookable = isActionEffectHookableV1(preparedInput.isReadOnly ? 'read' : 'external');
            const context = { ...invocation.approvalContext,
                actionRequestId: invocation.approvalContext?.actionRequestId || invocation.requestId || correlationId };
            const projected = projectPluginActionApprovalScopeV1({
                actionId: qualifiedActionId,
                declaration: indexed.registration.definition.approvalScope, input: preparedInput.input,
                pluginId: invocation.pluginId, subjectKinds: params.subjectKinds,
                secretInputPaths: indexed.registration.definition.secretInputPaths,
                serverId: context.serverIdentityId ?? context.serverId,
            });
            if (!projected.ok) {
                await complete();
                return Object.freeze({ kind: 'settled' as const, result: Object.freeze({
                    status: projected.code === 'subject_kind_unavailable' ? 'unavailable' as const : 'invalid' as const,
                    code: projected.code === 'subject_kind_unavailable' ? 'plugin_action_generation_retired' : 'plugin_action_input_schema_invalid',
                    message: projected.code, actionHandlerInvocation: 'notStarted' as const,
                }) });
            }
            const { subjects, artifactApprovalScope } = projected;
            if (!invocation.requireCurrentIntent && automationPort && effectHookable && !invocation.readObservation
                && invocation.approvalContext?.actionAutomationAdmission?.actionId !== qualifiedActionId) {
                const selection = await automationPort.select({ actionId: qualifiedActionId, input: preparedInput.input, context,
                    ...(environmentAdmission?.scope ? { approvalScope: environmentAdmission.scope } : {}),
                    ...(subjects.length ? { subjects } : {}),
                    signal: lifetime.signal });
                invocation = { ...invocation, approvalContext: { ...context,
                    actionAutomationAdmission: createActionAutomationInvocationV1({ actionId: qualifiedActionId,
                        context, selection, port: automationPort }) } };
            }
            const settleAutomation = async (result: TargetActionInvocationResult) => {
                const admission = invocation.approvalContext?.actionAutomationAdmission;
                if (!effectHookable || invocation.readObservation || admission?.actionId !== qualifiedActionId
                    || result.status === 'deferred') return result;
                const settled = await admission.settle(withActionAutomationNoticesV1(
                    result.status === 'executed' ? { ok: true, result: result.value }
                        : { ok: false, errorCode: result.code, error: result.message }, result.automationNotices),
                invocation.approvalContext);
                return settled.automationNotices ? { ...result, automationNotices: settled.automationNotices } : result;
            };
            let audience = storedDesignBuildAudience;
            let designBuildPreparation: DesignBuildAudiencePreparation | undefined;
            let reviewInput = preparedInput.input;
            const resolveCurrentAction = (): ResolvedTargetAction | null => {
                const current = actionsByKey.get(key);
                if (!current) return null;
                const { registration } = current;
                if (!registration.sourceCustody) return null;
                const availability = resolveTargetActionAvailability({
                    availability: registration.definition.availability ?? undefined,
                    facts: resolveInvocationContributionPolicyFacts({
                        ...(invocation.sessionId ? { sessionId: invocation.sessionId } : {}),
                        facts: invocation.facts,
                    }),
                });
                return Object.freeze({
                    qualifiedId: `${registration.pluginId}/actions/${registration.localId}`,
                    pluginId: registration.pluginId, localId: registration.localId,
                    ...(registration.title === undefined ? {} : { title: registration.title }),
                    occurrenceId: registration.occurrenceId, dangerLevel: registration.definition.dangerLevel,
                    ...(registration.definition.personOnly ? { personOnly: registration.definition.personOnly } : {}),
                    ...(registration.definition.confirmationWhen === undefined ? {} : { confirmationWhen: registration.definition.confirmationWhen }),
                    sourceCustody: registration.sourceCustody,
                    scopes: registration.definition.scopes, surfaces: registration.definition.surfaces,
                    ...(registration.definition.confirmation === undefined ? {} : { confirmation: registration.definition.confirmation }),
                    ...(designBuildPreparation?.review ? { designBuildReview: designBuildPreparation.review } : {}),
                    hostAccess: (registration.definition.hostAccessRequests ?? []).map(({ request, required }) => ({
                        id: request.id,
                        required,
                        status: 'unavailable' as const,
                        code: 'plugin_host_access_context_unavailable',
                        requestFingerprint: fingerprintPluginHostAccessRequest(request),
                    })),
                    ...(availability ? { availability } : {}),
                    input: reviewInput,
                    ...(environmentAdmission ? { environmentApprovalScope: environmentAdmission.scope } : {}),
                    ...(artifactApprovalScope ? { artifactApprovalScope } : {}),
                    secretInputPaths: registration.definition.secretInputPaths ?? [],
                    ...(registration.definition.secretInputLabels === undefined ? {} : {
                        secretInputLabels: registration.definition.secretInputLabels,
                    }),
                    pluginVersion: registration.pluginVersion,
                    ...(registration.definition.inputSchema === undefined ? {} : { inputSchema: registration.definition.inputSchema }),
                    declaration: registration.definition,
                    // The executor fingerprints the held policy when it requests current intent.
                    policyFingerprint: '',
                });
            };
            const resolveHostBinding = async (action: ResolvedTargetAction) => await params.resolveHostBinding(action, {
                hostAccessRequests: actionsByKey.get(key)?.registration.definition.hostAccessRequests ?? [],
                surface: invocation.surface,
                ...(invocation.sessionId ? { sessionId: invocation.sessionId } : {}),
                signal: lifetime.signal,
            });
            let buildBinding: Awaited<ReturnType<typeof resolveHostBinding>> = null;
            if (isDesignBuildSave && !storedDesignBuildAudience) {
                const selected = resolveCurrentAction();
                try {
                    const prepareAudience = params.prepareDesignBuildAudience;
                    const binding = selected && prepareAudience ? await resolveHostBinding(selected) : null;
                    if (!binding || !prepareAudience) throw new PluginError({ code: 'artifact_design_build_unavailable' });
                    const seed = invocationServiceIdentity(indexed, invocation, correlationId, lifetime);
                    const approvalContext = invocation.approvalContext ?? {};
                    const services = params.createServices({
                        ...seed, approvalContext, actionInput: preparedInput.input,
                    }, binding.serviceBinding);
                    designBuildPreparation = await prepareAudience(preparedInput.input, approvalContext, {
                        session: seed.session, services, signal: lifetime.signal,
                    });
                    audience = designBuildPreparation?.audience;
                    if (audience && isJsonObject(preparedInput.input)) {
                        reviewInput = { ...preparedInput.input, [REVIEWED_ARTIFACT_DESIGN_BUILD_AUDIENCE_FIELD_V1]: audience };
                    }
                    const amended = resolveCurrentAction();
                    if (amended) buildBinding = { ...binding, action: { ...binding.action, ...amended, hostAccess: binding.action.hostAccess } };
                } catch (error) {
                    const refusal = readPluginActionError(error) ?? {
                        code: 'artifact_design_build_unavailable', message: 'artifact_design_build_unavailable',
                    };
                    await complete();
                    return Object.freeze({
                        kind: 'settled' as const,
                        result: projectTargetActionFailure({ status: 'failed', ...refusal, actionHandlerInvocation: 'notStarted' }),
                    });
                }
            } else if (storedDesignBuildAudience && isJsonObject(preparedInput.input)) {
                reviewInput = { ...preparedInput.input, [REVIEWED_ARTIFACT_DESIGN_BUILD_AUDIENCE_FIELD_V1]: storedDesignBuildAudience };
            }

            const buildScopeFor = (intent: AdmittedTargetActionIntent | undefined): DesignBuildHostScope | undefined => {
                if (!audience) {
                    if (designBuildPreparation?.savedBuildNumber !== undefined) {
                        return { savedBuildNumber: designBuildPreparation.savedBuildNumber };
                    }
                    return designBuildPreparation ? { readAdmittedBuildImage: designBuildPreparation.readAdmittedBuildImage } : undefined;
                }
                if (!intent?.artifactId || intent.approvedBy?.accountId !== audience.requesterAccountId
                    || !intent.decisionAuthorization) return undefined;
                return {
                    audienceApproval: {
                        artifactId: intent.artifactId,
                        requesterAccountId: audience.requesterAccountId,
                        sessionId: audience.sessionId,
                        designArtifactId: audience.designArtifactId,
                        principals: audience.principals,
                    },
                    audienceApprovalAuthorization: intent.decisionAuthorization,
                    ...(designBuildPreparation ? { readAdmittedBuildImage: designBuildPreparation.readAdmittedBuildImage } : {}),
                };
            };

            let reviewedCreate: TargetActionFormAdmission | undefined;
            const executor = createTargetActionExecutor({
                resolveBoundActionApproval: async (action, binding) => {
                    const { registration } = indexed;
                    if (registration.prepareApproval && !actionPreparation && !invocation.readObservation) {
                        if (invocation.isApprovalReplay) {
                            throw new PluginError({ code: 'plugin_action_current_intent_mismatch', message: 'The reviewed Action preparation is missing' });
                        }
                        const requesterAccountId = readAdmittedActionRequesterAccountId(invocation.approvalContext,
                            invocation.externalActionContext?.externalActionExecutionAuthorization);
                        if (!requesterAccountId) {
                            throw new PluginError({ code: 'present_user_required', message: 'A requester Account is required' });
                        }
                        const scope = {
                            admittedRequesterAccountId: requesterAccountId,
                            approvalContext: invocation.approvalContext,
                            externalActionContext: invocation.externalActionContext,
                            requesterAccount: invocation.requesterAccount,
                        };
                        await params.prepareInvocationServices?.({ pluginId: registration.pluginId, localId: registration.localId });
                        const displayName = await readRequesterDisplayName(scope, lifetime.signal);
                        const seed: PluginInvocationServicesSeed = {
                            ...scope,
                            plugin: { id: registration.pluginId, version: registration.pluginVersion },
                            contribution: { id: registration.localId, qualifiedId: indexed.invocation.qualifiedId },
                            occurrenceId: registration.occurrenceId,
                            sourceCustody: registration.sourceCustody,
                            correlationId,
                            requestId: invocation.requestId,
                            surface: invocation.surface,
                            caller: invocation.caller,
                            initiatingActionCaller: invocation.initiatingActionCaller,
                            session: invocation.sessionId ? { id: invocation.sessionId } : undefined,
                            actionInput: preparedInput.input,
                            signal: lifetime.signal,
                            isOccurrenceCurrent: indexed.isCurrent,
                            retainCleanup: lifetime.retainCleanup,
                        };
                        actionPreparation = await prepareActionApproval(registration.prepareApproval, preparedInput.input, Object.freeze({
                            plugin: seed.plugin, contribution: seed.contribution, surface: seed.surface,
                            invokedAtMs: lifetime.invokedAtMs, invocationId: correlationId,
                            agentCaller: invocation.approvalContext ? isAgentCaller(invocation.approvalContext) : false,
                            ...projectRequesterSession(invocation.approvalContext),
                            requestId: seed.requestId, caller: seed.caller, session: seed.session,
                            requesterAccount: { accountId: requesterAccountId, displayName },
                            signal: seed.signal,
                            services: params.createServices(seed, binding),
                        }));
                        if (lifetime.signal.aborted || !indexed.isCurrent()) {
                            throw actionInterrupted(indexed, 'Plugin action retired during approval preparation');
                        }
                    }
                    let approvalByActionSettings: ReturnType<NonNullable<InvokeTargetActionParams['isApprovalRequiredByActionSettings']>> | undefined;
                    try {
                        approvalByActionSettings = invocation
                            .isApprovalRequiredByActionSettings?.(!isDesignBuildSave && pluginActionRequiresPresentUserIntent(
                                registration.definition,
                                invocation.invocationSurface ?? invocation.surface,
                                preparedInput.input,
                                invocation.confirmationAuthority ?? invocation.invocationAuthority,
                            ), preparedInput.input, environmentAdmission, preparedInput.isReadOnly,
                                actionPreparation?.sessionConsentScope ?? artifactApprovalScope);
                    } catch {
                        // A missing settings decision cannot let automation decide the approval.
                        approvalByActionSettings = 'person';
                    }
                    if (isDesignBuildSave) {
                        if (audience) approvalByActionSettings = 'person';
                        else approvalByActionSettings ??= false;
                    }
                    // With an unread target rule, a yes that their own rules here already leave to the person stays theirs. Otherwise
                    // their App, which can open that rule, decides whether it asks.
                    const asksEveryTime = audience !== undefined
                        || environmentAdmission?.targetApproval?.databaseAgentLevel === 'readWriteAsk'
                        || ownRuleUnread && approvalByActionSettings !== false && approvalByActionSettings !== 'answeredBySavedAllow'
                            && typeof approvalByActionSettings !== 'object';
                    sessionConsentInstruction = typeof approvalByActionSettings === 'object'
                        ? approvalByActionSettings.instruction : undefined;
                    // The data has to be asked for. The person's saved Allow may answer it, through their App.
                    if (invocation.askedForSavedData && approvalByActionSettings !== 'person') approvalByActionSettings = true;
                    return Object.freeze({
                        ...action,
                        ...(approvalByActionSettings === undefined
                            ? {}
                            : { approvalRequiredByActionSettings: approvalByActionSettings === true || approvalByActionSettings === 'person' }),
                        ...(approvalByActionSettings === 'answeredBySavedAllow' || typeof approvalByActionSettings === 'object'
                            && approvalByActionSettings.answeredBySavedAllow ? { answeredBySavedAllow: true as const } : {}),
                        ...(typeof approvalByActionSettings === 'object' && !asksEveryTime
                            ? { allowedInSession: approvalByActionSettings.allowedInSession } : {}),
                        ...(approvalByActionSettings === 'person' ? { deciderRequirement: approvalByActionSettings } : {}),
                        ...(asksEveryTime ? { targetAsksEveryTime: true as const } : {}),
                    });
                },
                rawDiagnosticConfidentiality,
                ...(invocation.hostConsumesExecutedValue ? { hostConsumesExecutedValue: true as const } : {}),
                diagnostic: fact => {
                    if (fact.status === 'failed') {
                        logger.warnLocalFile('Plugin Action failed', {
                            pluginId: invocation.pluginId, localId: invocation.localId, code: fact.code,
                            requestId: invocation.requestId ?? correlationId,
                            ...(fact.causeClass ? { causeClass: fact.causeClass } : {}),
                            ...(fact.causeCode ? { causeCode: fact.causeCode } : {}),
                            ...(fact.projectionCollapsed ? { projectionCollapsed: true } : {}),
                            ...(fact.failureCause ? { failureCause: fact.failureCause } : {}),
                            ...(fact.refusalReason ? { refusalReason: fact.refusalReason } : {}),
                        });
                    }
                },
                resolve: resolveCurrentAction,
                resolveAuthorizationFacts: params.resolveAuthorizationFacts,
                resolveHostBinding: async action => buildBinding ?? await resolveHostBinding(action),
                invoke: async (action, args, serviceBinding) => {
                    const current = actionsByKey.get(key);
                    if (!current) return generationUnavailable('registration_withdrawn');
                    if (!indexed.isCurrent()) {
                        return generationUnavailable(registryController.signal.aborted ? 'registry_disposed' : 'occurrence_not_current');
                    }
                    if (current.invocation !== indexed.invocation) return generationUnavailable('prepared_invocation_replaced');
                    if (invocation.isMountedCallerCurrent) {
                        let mountedCallerCurrent = false;
                        try {
                            mountedCallerCurrent = await invocation.isMountedCallerCurrent();
                        } catch {
                            // The live machine context is external/currentness
                            // evidence. A failed re-read cannot authorize an
                            // already-mounted caller to reach a target handler.
                        }
                        if (!mountedCallerCurrent) {
                            return unavailable(
                                'plugin_mounted_caller_unavailable',
                                'Mounted plugin caller is no longer current',
                            );
                        }
                    }
                    if (
                        invocation.expectedAdmittedTargetOccurrence
                        && !(await isExpectedAdmittedTargetCurrent(
                            invocation.expectedAdmittedTargetOccurrence,
                            invocation.caller,
                        ))
                    ) {
                        return unavailable(
                            'plugin_action_generation_retired',
                            'Admitted target occurrence is no longer current',
                        );
                    }
                    const designBuildScope = isDesignBuildSave ? buildScopeFor(args.currentIntentAdmitted) : undefined;
                    if (audience && !designBuildScope) {
                        return { ...unavailable('plugin_action_current_intent_mismatch', 'The Build needs its requester’s approval.'),
                            actionHandlerInvocation: 'notStarted' };
                    }
                    let handlerInput = preparedInput;
                    if (invocation.approvedInputEdit) {
                        if (!args.currentIntentAdmitted || !isJsonObject(preparedInput.input)) {
                            return unavailable('approval_invalid', 'Edited input requires its retained approval');
                        }
                        const edited = current.invocation.prepare({ ...preparedInput.input, ...invocation.approvedInputEdit }, {
                            signal: lifetime.signal, inputAlreadyNormalized: true, ...(admittedEffect ? { admittedEffect: true } : {}),
                        });
                        if (edited.kind !== 'ready' || edited.isReadOnly !== preparedInput.isReadOnly) {
                            return unavailable('approval_invalid', 'Edited input no longer matches the approved Action');
                        }
                        handlerInput = edited;
                    }
                    const historyTitle = invocation.sessionAllowedActionTitle;
                    if (args.allowedInSession && !preparedInput.isReadOnly && historyTitle) {
                        sessionAllowedAction = admitSessionAllowedActionHistory(invocation.approvalContext, handlerInput.input, historyTitle);
                    }
                    const recordOperationCredentialUse = args.recordOperationCredentialUse;
                    return await invokeHandler(
                        current,
                        handlerInput,
                        Object.freeze({
                            ...invocation,
                            ...(args.authorizeWorkspaceWrite ? { authorizeWorkspaceWrite: args.authorizeWorkspaceWrite } : {}),
                            ...(recordOperationCredentialUse || sessionAllowedAction ? { approvalContext: {
                                ...(sessionAllowedAction
                                    ? omitChildSessionAllowedActionHistory(invocation.approvalContext ?? {})
                                    : invocation.approvalContext),
                                ...(recordOperationCredentialUse ? { recordOperationCredentialUse: (use: ActionOperationCredentialUseV1) => {
                                    recordOperationCredentialUse(use);
                                    invocation.approvalContext?.recordOperationCredentialUse?.(use);
                                } } : {}),
                            } } : {}),
                            ...(operationProgress ? { operationProgress } : {}),
                            ...(operationAcceptance ? { operationAcceptance } : {}),
                            ...(operationOwnerUpdate ? { operationOwnerUpdate } : {}),
                        }),
                        serviceBinding,
                        correlationId,
                        lifetime,
                        assertSharedSaveCurrent,
                        // A host-reviewed parent (e.g. the app's carried confirmation of this exact
                        // action.invoke) admitted these operands instead of a current-intent round.
                        sharedSaveAdmission ?? (args.reviewedChild
                            ? readReviewedSharedSaveAdmission(preparedInput.input, assertSharedSaveCurrent) : undefined),
                        // A Session's standing allowance also covers the matching personal Design save.
                        args.currentIntentAdmitted ?? (invocation.callerApprovedBy
                            ? { approvedBy: invocation.callerApprovedBy } : action.answeredBySavedAllow
                            ? { scopedArtifactId: artifactApprovalScope?.artifactId }
                            : args.allowedInSession && current.invocation.qualifiedId === DESIGN_CREATE_ID
                                && readRecord(readRecord(preparedInput.input).owner).kind !== 'team' ? {} : undefined),
                        approvedCollections,
                        approvedResult,
                        reviewedCreate,
                        designBuildScope,
                        actionPreparation,
                        args.allowedInSession && current.invocation.qualifiedId === SEND_CHANNEL_ANSWER_ACTION_REF
                            ? sessionConsentInstruction : undefined,
                    );
                },
                ...(params.redactDiagnosticText
                    ? {
                        redactFailureText: (_action, value, purpose) => params.redactDiagnosticText!(
                            diagnosticScope,
                            value,
                            purpose,
                        ),
                    }
                    : {}),
            });
            // A shared save needs consent even when the Action's own policy needs none.
            const proposesSharedSave = readReviewedSharedSaveAdmission(preparedInput.input, () => {}) !== undefined;
            const requiresIntentRound = audience !== undefined || invocation.requireCurrentIntent === true || invocation.askedForSavedData === true
                || invocation.approvalContext?.actionAutomationAdmission?.selection.before.length
                || [...(invocation.approvalContext?.actionAutomationAdmission?.selection.before ?? []),
                    ...(invocation.approvalContext?.actionAutomationAdmission?.selection.after ?? [])]
                    .some(row => row.consent && row.consent.status !== 'current');
            const requireCurrentIntent = requiresIntentRound ? true : proposesSharedSave && 'ifUnreviewed';
            const assertSharedSaveCurrent = () => {
                if (lifetime.signal.aborted || !indexed.isCurrent()) {
                    throw actionInterrupted(indexed, 'Shared save Action authority retired');
                }
            };
            const completeAfterSettlement = async () => {
                try {
                    await complete();
                } catch {
                    logger.warn('Plugin invocation private cleanup failed', {
                        code: 'plugin_invocation_private_cleanup_failed',
                        pluginId: diagnosticScope.pluginId,
                        occurrenceId: diagnosticScope.occurrenceId,
                        correlationId: diagnosticScope.correlationId,
                    });
                }
            };
            const prepared = await executor.prepare({
                    pluginId: invocation.pluginId, localId: invocation.localId, input: reviewInput,
                    surface: invocation.surface,
                    ...(invocation.invocationSurface ? { invocationSurface: invocation.invocationSurface } : {}),
                    ...(invocation.invocationAuthority === undefined ? {} : { invocationAuthority: invocation.invocationAuthority }),
                    ...(invocation.sessionId ? { sessionId: invocation.sessionId } : {}),
                    signal: lifetime.signal,
                    ...(invocation.replayPlacement ? { replayPlacement: invocation.replayPlacement } : {}),
                    ...(invocation.approvalContext?.workspaceWrites === 'ask' ? { requiresCheckoutWriteApproval: () =>
                        invocation.requiresCheckoutWriteApproval?.(preparedInput.input, environmentAdmission, artifactApprovalScope) ?? true } : {}),
                    ...(requireCurrentIntent ? { requireCurrentIntent } : {}),
                    ...(invocation.askedForSavedData ? { askedForSavedData: true } : {}),
                    ...(invocation.approvalContext ? { approvalContext: invocation.approvalContext } : {}),
                    ...(invocation.requestCurrentIntent ? {
                        requestCurrentIntent: async (request: TargetActionCurrentIntentRequest) => {
                            if (actionPreparation) {
                                request = { ...request, approvalPreparation: actionPreparation };
                            }
                            const reviewedSave = readReviewedSharedSaveAdmission(request.action.input, assertSharedSaveCurrent);
                            let createAdmission: TargetActionFormAdmission | undefined;
                            if (params.revalidateActionFormInput && !invocation.brokeredGrant
                                && DeploymentRunBranchCreateInputV1Schema.safeParse(request.action.input).success) {
                                const admission = await readFormAdmission(indexed, invocation, request.action.input, request.signal ?? lifetime.signal);
                                if (admission && admission.status !== 'admitted') {
                                    return { status: 'unavailable' as const, code: admission.code, message: admission.message };
                                }
                                if (admission?.branchEffect?.createReview) createAdmission = admission;
                            }
                            const detail = createAdmission?.branchEffect?.createReview?.detail;
                            const result = await invocation.requestCurrentIntent!(detail ? {
                                ...request, effectLifetime: lifetime.signal, approvalInputCustody: 'live_only', preparedInputDetail: detail,
                            } : { ...request, effectLifetime: lifetime.signal });
                            approvedCollections = result.status === 'approved' && result.fingerprint === request.fingerprint
                                ? result.approvedCollections : undefined;
                            approvedResult = result.status === 'approved' && result.fingerprint === request.fingerprint
                                ? result.approvedResult : undefined;
                            if (result.status === 'approved' && result.fingerprint === request.fingerprint) reviewedCreate = createAdmission;
                            sharedSaveAdmission = result.status === 'approved' && result.fingerprint === request.fingerprint
                                ? reviewedSave : undefined;
                            if (result.status === 'approved' && result.fingerprint === request.fingerprint
                                && result.artifactId !== undefined) {
                                // Approval custody, not this preparation attempt, owns replay identity.
                                const previousDiagnosticScope = diagnosticScope;
                                correlationId = result.artifactId;
                                diagnosticScope = Object.freeze({ ...diagnosticScope, correlationId });
                                if (correlationId !== previousDiagnosticScope.correlationId) {
                                    if (rawInput.success) beginDiagnosticScope(rawInput.data);
                                    beginDiagnosticScope(preparedInput.input);
                                    params.completeDiagnosticScope?.(previousDiagnosticScope);
                                }
                            }
                            return result;
                        },
                    } : {}),
            }).catch(async error => {
                await completeAfterSettlement();
                throw error;
            });
            if (prepared.kind === 'settled') {
                const result = await settleAutomation(prepared.result).finally(completeAfterSettlement);
                return { ...prepared, result };
            }
            let runPromise: Promise<TargetActionInvocationResult> | null = null;
            return Object.freeze({
                kind: 'ready' as const,
                run(options?: TargetActionRunOptions): Promise<TargetActionInvocationResult> {
                    if (runPromise) return runPromise;
                    invocation = bindTargetActionRequester(invocation, options?.retainedRequesterAuthorization);
                    operationProgress = options?.operationProgress ?? operationProgress;
                    operationAcceptance = options?.operationAcceptance ?? operationAcceptance;
                    operationOwnerUpdate = options?.operationOwnerUpdate ?? operationOwnerUpdate;
                    const abortFromOperation = () => { lifetime.settleContext(); };
                    options?.signal?.addEventListener('abort', abortFromOperation, { once: true });
                    if (options?.signal?.aborted) abortFromOperation();
                    runPromise = (async () => {
                        let retainObservation = false;
                        try {
                            const result = await settleAutomation(await prepared.run());
                            if (sessionAllowedAction && result.status === 'executed' && result.allowedInSession
                                && !ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.value).success) {
                                await publishSettledSessionAllowedAction(sessionAllowedAction, qualifiedActionId, 'done', true, operationAcceptance);
                            }
                            retainObservation = Boolean(invocation.readObservation
                                && result.status === 'executed' && !lifetime.signal.aborted);
                            if (retainObservation) {
                                // A successful observation retains target-owned services until
                                // its Resource demand or the target occurrence retires.
                                lifetime.signal.addEventListener('abort', () => { void completeAfterSettlement(); }, { once: true });
                            }
                            return readSetFailures && result.status === 'executed' ? { ...result,
                                value: { kind: 'sessionReadSet', result: result.value ?? null, failures: readSetFailures } } : result;
                        } finally {
                            if (!retainObservation) await completeAfterSettlement();
                            options?.signal?.removeEventListener('abort', abortFromOperation);
                        }
                    })();
                    return runPromise;
                },
            });
        },
        async invoke(invocation): Promise<TargetActionInvocationResult> {
            const prepared = await (this as Readonly<{
                prepare(input: InvokeTargetActionParams): Promise<TargetActionInvocationPreparation>;
            }>).prepare(invocation);
            return prepared.kind === 'settled'
                ? prepared.result
                : await prepared.run({
                    ...(invocation.operationProgress
                        ? { operationProgress: invocation.operationProgress }
                        : {}),
                });
        },
        refresh() {
            if (registryController.signal.aborted || !params.readActions) return;
            const next = buildIndex(params.readActions(), actionsByKey);
            for (const key of next.keys()) expectedActionKeys.add(key);
            actionsByKey = next;
        },
        dispose() {
            if (!registryController.signal.aborted) {
                registryController.abort(new PluginError({
                    code: 'plugin_action_generation_retired',
                    message: 'Plugin action occurrence retired',
                }));
            }
        },
    });
}
