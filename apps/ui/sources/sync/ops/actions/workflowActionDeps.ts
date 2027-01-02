import { bindUiBrokerAccount } from '@/sync/ops/connectedAccounts/connectedAccountBroker';

import { readHostedPushWebhookVerifier } from '@/sync/api/plugins/webhooks/endpointActions';
import { reconcileInstalledBrokerWebhookPermissions } from './actionBrokerWebhookPermission';
import { WORKFLOW_RUN_EDIT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { lendAccountEncryptionObservation } from '@/sync/http/accountEncryptionObservationBinding';
import { createUiSessionRead } from './sessionReadAction';
import { isAvailableE2eeAutomationAccountEncryptionV1, resolveValidatedAutomationAccountEncryptionV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { projectWorkflowRepositoryDefinitionV1, resolveWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionResolverV1';
import type { AutomationCloudGrowthTarget } from '@happier-dev/protocol/automations/automationApiV3';
import { seoSitesListRef } from '@happier-dev/seo-protocol/v1';
import { createPluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { projectWorkflowPluginSourceV1 } from '@happier-dev/protocol/workflows/workflowPluginSourceContractV1';
import { ExecutionRunGetResponseAnswerSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { isExecutionRunTerminalStatus } from '@happier-dev/protocol/execution/runs/waitForTerminal';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { WorkflowRunSummaryV1Reader } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readWorkflowRetainedRefusedMessage } from '@happier-dev/protocol/workflows/workflowActionOutputRefusalV1';
import { WorkflowActionOutputSchemasV1, WorkflowInvocationGetResultV1Schema, WorkflowRepositoryDefinitionGetResultV1Schema, WorkflowRunStartRequestV1Schema, parseWorkflowRunStartActionResultReferenceV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { ManagedBrokerRentalJobV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { hasActiveTerminalRecoveryKey } from '@/auth/terminal/resolveProvisioningMaterial';
import { prepareUiBrokerRentalStart } from '@/sync/api/machines/brokerRentalAccountStart';
import { waitForUiBrokerRentalEnrollment } from '@/sync/api/machines/brokerRentalAccountEnrollment';
import { deriveBrokerWorkflowRunNowOperationIdV1 } from '@happier-dev/protocol/deployments/privateBrokerOccurrenceIdV1';
import { MANAGED_GET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { createManagedMachineActionClient, ManagedMachineActionError } from '@/sync/api/machines/managedMachineActions';
import type { ActionExecutorDeps, WorkflowActionExecute, WorkflowActionExecuteArgs } from '@happier-dev/protocol/actions/executor/types';
import { ensureHostedTermsOptIn, hostedTermsDeclined } from '@/components/account/auth/ensureHostedTermsOptIn';
import { isPresentUserHostInvocation, resolveHostStampedAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { createWorkflowActorConsentPortV1, isWorkflowTriggerAgentCallerV1, readWorkflowTriggerSessionCapabilities, type WorkflowTriggerActionsDependencies } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import type { ActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import type { AutomationTemplateRetainedSessionV1 } from '@happier-dev/protocol/automations/automationTemplateStoredV1';
import { WorkflowStepExecutionSelectionSchema } from '@happier-dev/protocol/workflows/workflowV1';
import { resolveWorkflowApprovalProfileSelectionV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { readArmedWorkflowFixedReadAccountsV1, readWorkflowDefinitionApprovalProfileIdsV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { ManagedGetOutputV1Schema, managedMachineActionEndpointPathV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import {
    createAccountWorkflowTriggerActions,
    createWorkflowActionExecutor,
    createWorkflowDefinitionActions,
    createWorkflowAccountRunActionOwner,
    type WorkflowTriggerAutomationOperations,
} from '@happier-dev/protocol/actions';
import {
    SESSION_PULL_REQUEST_BINDING_ACTION_ID_V1,
    SessionPullRequestBindingInputV1Schema,
    SessionPullRequestBindingResultV1Schema,
    SESSION_PULL_REQUEST_LINKS_ACTION_ID_V1,
    SessionPullRequestLinksResultV1Schema,
    type SessionPullRequestBindingInputV1,
} from '@happier-dev/channels-protocol/v1';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { SessionGoalGetRequestV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { isWorkflowHostAdmittedChildActionIdV1 } from '@happier-dev/protocol/actions/clientDispatchV1';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { ExternalActionTargetV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { WORKFLOW_DEFINITION_GET_ACTION_ID_V1, WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1, WORKFLOW_RUN_RESUME_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { projectAccountEncryptionIdentity, readRpcRequestDisposition } from '@happier-dev/sync-client';
import { createAccountScopedCryptoMaterialSnapshotV1, type ReadAccountScopedPredecessorHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { withInstalledAccountRecoverySigningSeed, withInstalledBrokerJobSigningSeed } from './actionAccountAutomationArming';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { selectAdmittedMachinePresetReadProjectionV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';

import { projectWorkflowHomeDisabledActionFailureV1, WorkflowActionFailureV1Schema, type WorkflowActionFailureV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { ActionExecuteFailureAnswerSchema, type ActionExecuteFailure, type ActionExecuteResult, createActionExecuteFailureError, isActionOutcomeUnknownErrorCodeV1, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { fetchAccountEncryptionCurrentness } from '@/sync/api/account/apiAccountEncryptionMode';
import { readAccountResourceSealRecipient } from '@/sync/api/account/readAccountResourceSealRecipient';
import { BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1, CloudComputerOfferV1Schema } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { bindUiBrokerAccountCustody } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { prepareBrokerRentalSchedule, withdrawBrokerRentalSchedule } from './actionBrokerRentalSchedule';
import { createMachinePresetActionClient } from '@/sync/api/machines/managedMachinePresets';
import { getServerFeaturesSnapshot, observeAuthenticatedServerFeaturesFresh } from '@/sync/api/capabilities/serverFeaturesClient';
import { resolveRuntimeFeatureDecisionFromSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import { isServerFeaturesProbeRetryable } from '@/sync/api/capabilities/serverFeaturesProbeRetryability';
import { isExplicitlyRetryableError, readServerUnreachableFetchCode } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { createWorkflowRunAccountStorage } from '@/sync/api/automations/apiWorkflowRunStorage';
import { createUiDeploymentActionDeps } from '@/sync/api/deployments/deploymentActions';
import { subscribeVisibleWorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import {
    AutomationApiError,
    createAutomationDefinition,
    deleteAutomationDefinition,
    getAutomationDefinition,
    listAutomationDefinitions,
    listAutomationDefinitionDetails,
    readAutomationTriggerEventDeclarations,
    reconcileAutomationDefinition,
    runAutomationDefinitionNow,
    updateAutomationSchedulePolicy,
} from '@/sync/api/automations/apiAutomations';
import { deriveAccountScopedCryptoMaterialSnapshot, resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { resolveScopedAccountEncryption, resolveSessionContentReader } from '@/sync/encryption/scopedAccountEncryption';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { setHostedWorkflowCustody } from '@/sync/ops/settings/hostedWorkflowCustody';
import { readTrustedProvisionBroker, registerProvisionArm, withdrawProvisionArm } from '@/sync/ops/settings/provisionBroker';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { invalidateAutomationReadAcquisitions } from '@/sync/api/automations/apiAutomationHttp';
import { AutomationRunStateV3Schema } from '@happier-dev/protocol/automations/automationRunStateV3';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { loadDaemonMergedProjectionCacheEntry, loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { projectedActionToDefinition } from '@/components/appShell/currentUiContext/contributedActionDefinition';
import { parseQualifiedPluginActionId, type QualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createPluginUiProjectedActionResolver, isPluginProjectedActionExecutable } from '@/sync/domains/plugins/ui/projection';
import { mountedPluginUiSections } from '@/sync/domains/plugins/ui/projectionSections';
import { resolveSessionActionDefaultBackend } from '@/sync/domains/session/resolveSessionActionDefaultBackend';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionTriggerProject } from '@/sync/domains/workflows/workflowProjectTarget';
import { readSessionByIdHttp } from '@/sync/engine/sessions/sessionByIdHttp';
import { sessionRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readOwnSessionKeysOnMachine } from '@/sync/api/session/sessionDataKeyEnvelopesApi';
import { readSessionSnapshotForAuthority, SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { resolveSessionWorkspaceRootForMachine } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import { bindPresentUserActionConfirmation } from './presentUserConfirmation';
import { randomUUID } from '@/platform/randomUUID';
import { canBorrowRetainedRunKeys, createWorkflowRunDataKeyOpener } from './workflowRunDataKeyOpener';
import { createUiWorkflowTriggerPrepareArm } from './workflowTriggerArm';
import type { AutomationTriggerId } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { WorkflowTriggerArmingPreset } from '@/sync/domains/workflows/triggerArmingCustody';
import { disarmHostedDataViewTriggers } from '@/sync/domains/workflows/hostedDataViewDeliveryBroker';
import { createEncryptionFromAuthCredentials, readKeptRotatedAccountBinding } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createRecoverySelectedResealHistoryReader } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { parseCompatSessionByIdResponse } from '@/sync/engine/sessions/sessionHttpCompat';
import { createSessionDataKeyHydrationPlan, hydrateSessionDataKeys, readSessionDataKeyCredentialKind } from '@/sync/encryption/sessionDataKeyHydration';
import { resolveAbsolutePath } from '@/utils/path/pathUtils';
import { listSessionsForVoiceTool } from '@/voice/tools/actionImpl/sessionList';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';
import { createUiAccountAction, resolveUiAccountActionFallbackMachineId } from './accountActionDeps';
import type { AccountActionTransport } from './accountActionTransport';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { executeDefaultActionInCapturedAccount } from './lazyDefaultActionExecutor';
import { readMachineRows } from '@/sync/api/machines/machineRowsApi';
import { MACHINE_PREPARED_BIRTH_PROJECTION_V1 } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { prepareAutomationKeptStartGrantV1, sealKeptWorkflowStartV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { MachinePublishedRowV1 } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { requireMachineRequesterCustodyAccessV1 } from '@happier-dev/protocol/sessions/creation/requesterCustodyAccessV1';
import { readOpenedExecutorKeyPin } from '@/sync/api/externalActionAccountTransport';
import { loadMachineRowRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { prepareRequesterSessionForSpawn } from './requesterSessionSpawnPreparation';
import { prepareInstalledRequestSealerV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { canRequestWorkflowRunRetainedHistoryV1, type WorkflowAccountRunActionDeps } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { isRetainedWorkflowRunCensusV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { readMachineWorkflowPluginSource } from '../machineWorkflowPluginSource';
import { createWorkflowMaterializationHostV1 } from '@happier-dev/protocol/actions/executor/workflowMaterializationHost';
import { formatWorkflowDefinitionRefV1, parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { listWorkflowRunTeamIdsV1 } from '@happier-dev/protocol/workflows/workflowRunVisibilityV1';
import { createUiAccountRoleSourceReader, readUiAccountRoleOverrides, readUiRequesterRoles } from '@/sync/ops/roles/roleSources';
import { readSelectedProfileCatalogProfileInContext } from '@/sync/api/account/apiProfileCatalog';
import { readAcpCatalogInContext } from '@/sync/api/account/apiAcpCatalog';
import { readInstalledBrokerClient } from '@/sync/runtime/installedBrokerClient';
import { freezeWorkflowActionContractV1, readCompleteActionSpecV1 } from '@happier-dev/protocol/actions/actionCatalog';

function targetUnavailable(): never {
    throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
}

export function isUnfilteredAccountDetailCensusRequest(
    input: Parameters<WorkflowTriggerAutomationOperations['listDetails']>[0],
): boolean {
    return Object.values(input).every(value => value === undefined);
}

/**
 * Resolves a Session for its trigger set under the captured Home. A missing owner projection
 * is hydrated through the canonical exact-Home reader without publishing into UI state. Only an opened
 * runtime's native-goal ownership is host-dependent, so only that check reaches the Session's
 * Machine (the same `session.goal.get` live path the CLI host reads); a closed Session needs none.
 */
export function createUiTriggerSessionResolver(account: LazyActionAccountContext): NonNullable<WorkflowTriggerActionsDependencies['resolveSession']> {
    return async (sessionId, caller, options) => {
        account.assertCurrent();
        if (!areServerProfileIdentifiersEquivalent(getActiveServerSnapshot().serverId, account.serverId)) targetUnavailable();
        const cachedSession = storage.getState().sessions[sessionId];
        const cachedOwner = cachedSession ? readSessionOwnerMetadataView(cachedSession) : null;
        const signal = caller?.signal ?? account.invocationSignal;
        const session = readSessionTriggerProject(cachedOwner) ? cachedSession
            : await runWithServerRequestAuthorityForServerAccountScope({
                scope: account.accountLifetime.scope, activeRequest: account.request,
            }, async (authority) => (await readSessionSnapshotForAuthority({
                authority: { ...authority, request: lendAccountEncryptionObservation((path: string, init?: RequestInit, options?: Parameters<typeof authority.request>[2]) => authority.request(path,
                    { ...init, ...(signal ? { signal } : {}) }, options), authority.request) },
                sessionId, includeTurns: false, isCurrent: account.accountLifetime.isCurrent,
            })).session);
        account.assertCurrent();
        throwIfAborted(signal);
        const ownerMetadata = session ? readSessionOwnerMetadataView(session) : null;
        const project = readSessionTriggerProject(ownerMetadata);
        if (!session || !project) targetUnavailable();
        const agentTarget = resolveSessionActionDefaultBackend({ session })?.agentTarget;
        const selection = agentTarget ? WorkflowStepExecutionSelectionSchema.safeParse({
            agentTarget, ...(ownerMetadata?.permissionMode ? { permissionMode: ownerMetadata.permissionMode } : {}),
        }) : null;
        const facts = { project, ...(selection?.success ? { executionSelection: selection.data } : {}) };
        if (session.active !== true) return { ...facts, nativeGoalOwner: false };
        if (options?.checkNativeGoalOwner !== true) return { ...facts, nativeGoalOwner: null };
        const capabilities = await readWorkflowTriggerSessionCapabilities(payload =>
            withActionAccountRequestSignal(account, caller?.signal, signal => sessionRpcWithServerScope<unknown, SessionGoalGetRequestV1>({
                sessionId, serverId: account.serverId, method: SESSION_RPC_METHODS.SESSION_GOAL_GET,
                payload, timeoutMs: null, signal,
            })).catch(() => null), options.rolePolicy);
        account.assertCurrent();
        return { ...facts, ...capabilities };
    };
}

type WorkflowStartConfirmation = Readonly<{
    reviewDigest?: string;
    /** On another person's Machine, what the person confirmed about their sign-in there. */
    requesterDisclosure?: NonNullable<WorkflowActionExecuteArgs['context']['presentUserConfirmation']>['requesterDisclosure'];
    /** The Workflow files the person agreed to in that Machine's review, by path. */
    agreedWorkflowFiles?: Readonly<Record<string, string>>;
}> | Readonly<{ formDisclosure: NonNullable<NonNullable<WorkflowActionExecuteArgs['context']['presentUserConfirmation']>['requesterDisclosure']> }>;

/** Compose Account content owners and the existing exact-Machine effect relay. */
export async function readUiWorkflowRoleSelection(
    account: LazyActionAccountContext,
    roleIds: readonly string[],
    signal?: AbortSignal,
    readRoleSources = createUiAccountRoleSourceReader(account),
) {
    const [roleSourceInventory, overrides] = await Promise.all([
        readRoleSources(signal, { roleIds }),
        readUiAccountRoleOverrides(account, signal),
    ]);
    account.assertCurrent();
    if (overrides.status !== 'ready') {
        throw Object.assign(new Error('account_role_overrides_unavailable'), { code: 'account_role_overrides_unavailable' });
    }
    return { roleSourceInventory, settingsOverrides: overrides.overrides };
}

export type UiWorkflowAction = WorkflowActionExecute
    & ((args: WorkflowActionExecuteArgs, confirmation: WorkflowStartConfirmation) => ReturnType<WorkflowActionExecute>)
    & Readonly<{
    actionAutomationChecks: ReturnType<typeof createWorkflowActorConsentPortV1> & Required<Pick<ActionAutomationPortV1, 'wait' | 'cancel'>>;
    readCheckHistory: ReturnType<typeof createWorkflowAccountRunActionOwner>['readCheckHistory'];
    readCheckHistoryPage: ReturnType<typeof createWorkflowAccountRunActionOwner>['readCheckHistoryPage'];
    prepareSessionInitialTriggers: (input: Omit<Parameters<ReturnType<typeof createAccountWorkflowTriggerActions>['prepareSessionInitialTriggers']>[0], 'caller' | 'project'>, signal?: AbortSignal) =>
        ReturnType<ReturnType<typeof createAccountWorkflowTriggerActions>['prepareSessionInitialTriggers']>;
    openOwnActionTriggers: ReturnType<typeof createAccountWorkflowTriggerActions>['openOwnActionTriggers'];
    reconcileWebhookEndpointPermissions: ReturnType<typeof createAccountWorkflowTriggerActions>['reconcileWebhookEndpointPermissions'];
    prepareTriggerMutation: NonNullable<WorkflowActionExecute['prepareTriggerMutation']>;
    checkRetryApproval: NonNullable<WorkflowActionExecute['checkRetryApproval']>;
    prepareRunUpdateApproval: NonNullable<WorkflowActionExecute['prepareRunUpdateApproval']>;
    /** The start's effective target, including a Project inherited from the origin Session. */
    resolveStartContext: (args: WorkflowActionExecuteArgs<'workflow.run.start'>) =>
        Promise<WorkflowActionExecuteArgs['context'] | ActionExecuteFailure>;
    /** Turns off every Workflow this Account signed for a Broker, once the Account no longer allows that. */
    turnOffPrivateProvisionWorkflows: (signal?: AbortSignal) => Promise<void>;
}>;

/** The exact live App invocation of a mounted Social schedule, including its private Cloud handoff. */
export type MountedWorkflowSchedule = Readonly<{
    actionId: typeof WORKFLOW_TRIGGER_ADD_ACTION_ID | typeof WORKFLOW_TRIGGER_UPDATE_ACTION_ID;
    signal: AbortSignal;
    prepareSchedule?: NonNullable<WorkflowActionExecuteArgs['context']['cloudSocialPost']>['prepareSchedule'];
}>;

type UiWorkflowActionInput = Readonly<{
    account: LazyActionAccountContext;
    workflowTriggerArmingPreset?: WorkflowTriggerArmingPreset;
    newWorkflowTriggerId?: AutomationTriggerId;
    mountedWorkflowSchedule?: MountedWorkflowSchedule;
    readAdmittedSettings?: () => Awaited<ReturnType<LazyActionAccountContext['readSettings']>>;
    transport?: AccountActionTransport;
    listContributedActionDefinitions?: ActionExecutorDeps['listContributedActionDefinitions'];
    /** The ordinary Session start's own default Agent on this Machine. */
    resolveDefaultAgentTarget?: (machineId: string) => Promise<AgentExecutionTargetV1 | undefined>;
    homeDomainAction?: NonNullable<ActionExecutorDeps['homeDomainAction']>;
    retryRefusedMessage?: (sessionId: string, localId: string,
        context: WorkflowActionExecuteArgs['context']) => Promise<Extract<ActionExecuteResult, { ok: false }> | undefined>;
}>;

export function deferUiWorkflowActionAutomationChecks(
    read: () => UiWorkflowAction['actionAutomationChecks'],
): UiWorkflowAction['actionAutomationChecks'] {
    return {
        prepareMatching: (...args) => read().prepareMatching(...args),
        resolveConsent: (...args) => read().resolveConsent(...args),
        allowConsent: args => read().allowConsent(args),
        wait: args => read().wait(args),
        cancel: args => read().cancel(args),
    };
}

export function createUiWorkflowAction(params: UiWorkflowActionInput): UiWorkflowAction {
    // An ordinary Action may never select a Workflow or an automatic check.
    // Prepare their shared owner on first demand using this invocation's Account.
    let bound: UiWorkflowAction | undefined;
    const read = () => bound ??= buildUiWorkflowAction(params);
    const execute = (args: WorkflowActionExecuteArgs, confirmation?: WorkflowStartConfirmation) =>
        confirmation ? read()(args, confirmation) : read()(args);
    const actionAutomationChecks = deferUiWorkflowActionAutomationChecks(() => read().actionAutomationChecks);
    const prepareTriggerMutation: UiWorkflowAction['prepareTriggerMutation'] = args => read().prepareTriggerMutation(args);
    const checkRetryApproval: UiWorkflowAction['checkRetryApproval'] = args => read().checkRetryApproval(args);
    const prepareRunUpdateApproval: UiWorkflowAction['prepareRunUpdateApproval'] = args => read().prepareRunUpdateApproval(args);
    const resolveStartContext: UiWorkflowAction['resolveStartContext'] = args => read().resolveStartContext(args);
    const openOwnActionTriggers: UiWorkflowAction['openOwnActionTriggers'] = (references, options) => read().openOwnActionTriggers(references, options);
    const turnOffPrivateProvisionWorkflows: UiWorkflowAction['turnOffPrivateProvisionWorkflows'] = signal => read().turnOffPrivateProvisionWorkflows(signal);
    const reconcileWebhookEndpointPermissions: UiWorkflowAction['reconcileWebhookEndpointPermissions'] =
        (webhookEndpointId, signal) => read().reconcileWebhookEndpointPermissions(webhookEndpointId, signal);
    const prepareSessionInitialTriggers: UiWorkflowAction['prepareSessionInitialTriggers'] = (input, signal) => read().prepareSessionInitialTriggers(input, signal);
    const readCheckHistory: UiWorkflowAction['readCheckHistory'] = (triggerIds, signal) => read().readCheckHistory(triggerIds, signal);
    const readCheckHistoryPage: UiWorkflowAction['readCheckHistoryPage'] = (triggerId, cursor, signal) => read().readCheckHistoryPage(triggerId, cursor, signal);
    return Object.assign(execute, { actionAutomationChecks, readCheckHistory, readCheckHistoryPage, openOwnActionTriggers, prepareTriggerMutation, prepareSessionInitialTriggers, checkRetryApproval, prepareRunUpdateApproval, resolveStartContext, turnOffPrivateProvisionWorkflows, reconcileWebhookEndpointPermissions });
}

function buildUiWorkflowAction(params: UiWorkflowActionInput): UiWorkflowAction {
    const account = params.account;
    const ordinaryAccountCredential = account.credentialAuthorityKind === 'account' || account.credentialAuthorityKind === 'terminal';
    const executeRelay = createUiAccountAction(params);
    const resolveOriginSessionProject = async ({ context, input, signal }: WorkflowActionExecuteArgs<'workflow.run.start'>) => {
        // Signed invocations, approved replays, Discussion starts and Run-again have their own placement.
        if (context.externalActionExecutionAuthorization || context.externalActionCredential || context.rpcSessionAuthorization
            || context.presentUserConfirmation || context.presentUserApproval || context.approvedActionReplay
            || input.origin || (input.source.kind === 'inline' && input.source.replay)) return undefined;
        const sessionId = context.defaultSessionId?.trim();
        if (!sessionId || (context.actionCaller?.kind === 'session' && context.actionCaller.sessionId !== sessionId)) return undefined;
        const requestSignal = signal ?? context.signal;
        const opened = await withActionAccountRequestSignal(account, requestSignal, signal =>
            runWithServerRequestAuthorityForServerAccountScope({
                scope: account.accountLifetime.scope, activeRequest: account.request,
            }, authority => readSessionSnapshotForAuthority({ authority, sessionId, signal,
                includeTurns: false, isCurrent: account.accountLifetime.isCurrent })))
            .catch(error => { if (error instanceof SessionSnapshotReadError) return null; throw error; });
        account.assertCurrent();
        throwIfAborted(requestSignal);
        const metadata = opened ? readSessionOwnerMetadataView(opened.session) : null;
        const machineId = resolveSessionMachineId(metadata);
        if (!machineId) return undefined;
        const directory = resolveSessionWorkspaceRootForMachine({ metadata, machineId, candidatePath: metadata?.path?.trim() ?? '' }).machinePath;
        return directory ? { machineId, directory } : undefined;
    };
    const prepareKeptWorkflow = async ({ id: machineId, access, accessClass }: MachinePublishedRowV1,
        { installationId, installationXWingPublicKey }: NonNullable<Awaited<ReturnType<typeof loadMachineRowRecipientV1>>>,
        readKeptWorkflow: NonNullable<NonNullable<Parameters<typeof deliverRequesterCustody>[1]>['readKeptWorkflow']>,
        accountMode: 'plain' | 'e2ee') => {
        const homeId = account.serverIdentityId;
        if (!homeId || !access) targetUnavailable();
        const { readKeptWorkflowSignInsInContext } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
        const readSessionKey = async (sessionId: string): Promise<Uint8Array | null> => {
            if (accountMode === 'plain') return null;
            const [named] = await runWithServerRequestAuthorityForServerAccountScope({ scope: account.accountLifetime.scope, activeRequest: account.request },
                authority => readOwnSessionKeysOnMachine({ authority, sessionIds: [sessionId], machineId,
                    signal: account.invocationSignal, assertCurrent: account.assertCurrent }));
            return named?.dataKey ?? null;
        };
        const requesterSettings = account.readSettings();
        let explicitSave = false;
        const [start, settings, census, encryption] = await Promise.all([
            readKeptWorkflow({ accountId: access.custodian.accountId, installationId, installationXWingPublicKey },
                async (start, renewal, keepStartContent) => {
                    explicitSave = !renewal;
                    const { prepareKeptWorkflowPresets } = await import('./prepareKeptWorkflowPresets');
                    const { readWorkflowStartApprovalProfileSnapshot } = await import('./readWorkflowStartApprovalProfiles');
                    const { definition, workflowCopy } = start;
                    const root = workflowCopy.target?.definition ?? definition.inlineDefinition;
                    const approvals = await readWorkflowStartApprovalProfileSnapshot(account, root
                        ? readWorkflowDefinitionApprovalProfileIdsV1({ root, read: ref => workflowCopy.children[ref]?.definition },
                            resolveWorkflowApprovalProfileSelectionV1({ triggerSet: definition }))
                        : [], account.invocationSignal);
                    const { launchProfiles, launchPresets, jobPresetWorkSettings, startEnvironments } = await prepareKeptWorkflowPresets(account, start, renewal, account.invocationSignal, accessClass);
                    const kept = await readKeptWorkflowSignInsInContext(account, { ...start, launchProfiles },
                        { machineId, custodianAccountId: access.custodian.accountId }, renewal, account.invocationSignal, keepStartContent,
                        accessClass === 'restricted' && account.accountId !== access.custodian.accountId ? (await requesterSettings).sessionDefaultPermissionModeByTargetKey : undefined);
                    return { ...kept, launchProfiles, launchPresets, ...(jobPresetWorkSettings ? { jobPresetWorkSettings } : {}), ...approvals, ...(startEnvironments.length ? {
                        signIns: { accounts: [], defaultsByAgentTargetKey: {}, ...kept.signIns, startEnvironments },
                    } : {}) };
                }, readSessionKey, params.homeDomainAction ? async workspace => {
                    const [{ readKeptWorkflowSavedSettingsV1 }, { createUiManagedSessionDefaultsContextLoader },
                        { resolveServerProfileScopeIdForIdentifier }, rawSettings] = await Promise.all([
                        import('@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1'),
                        import('@/sync/api/projects/projectSessionDefaultsActions'),
                        import('@/sync/domains/server/serverProfiles'),
                        account.readRawSettings(),
                    ]);
                    const serverId = resolveServerProfileScopeIdForIdentifier(account.serverId);
                    return readKeptWorkflowSavedSettingsV1(workspace && { ...workspace, serverId },
                        createUiManagedSessionDefaultsContextLoader(account, params.homeDomainAction!, {
                            surface: 'ui', signal: account.invocationSignal,
                        }), rawSettings);
                } : undefined), requesterSettings,
            accountMode === 'e2ee' ? runStorage.execute({ operation: 'run-key.census', runId: randomUUID(), sourceArtifactId: null, visibleTeamId: null },
                { signal: account.invocationSignal }) : undefined,
            accountMode === 'e2ee' ? resolveEncryption(account.invocationSignal) : undefined,
        ]);
        account.assertCurrent();
        const computer = { homeId, accountId: account.accountId, machineId, installationId, installationXWingPublicKey };
        const fixedReadAccounts = explicitSave && start.signIns?.accounts.length
            ? readArmedWorkflowFixedReadAccountsV1(start.workflowCopy.target?.definition ?? start.content.inlineDefinition,
                start.content.actionApprovals, start.triggerId)
            : [];
        for (const { account: fixedReadAccount, content } of start.signIns?.accounts ?? []) {
            if ('refusal' in content || !fixedReadAccounts.some(fixedRead => sameQualifiedConnectedAccountRef(fixedRead, fixedReadAccount))) continue;
            const { tellRequesterMachineScheduleAccount } = await import('@/sync/ops/account/requesterMachineNotice');
            const told = await tellRequesterMachineScheduleAccount(account, homeId, machineId,
                fixedReadAccount, account.invocationSignal).catch(() => false);
            account.assertCurrent();
            account.invocationSignal?.throwIfAborted();
            if (!told) throw createActionExecuteFailureError({ ok: false, errorCode: 'requester_account_material_unavailable',
                error: 'requester_account_material_unavailable', effectAttempted: false });
        }
        if (accountMode === 'plain') return { start, settings, computer, mode: 'plain' as const };
        const contentRoot = encryption && isAvailableE2eeAutomationAccountEncryptionV1(encryption) ? encryption.material.material.contentRoot : undefined;
        if (!contentRoot) throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
        const runKeyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse(census);
        return { start, settings, computer, mode: 'e2ee' as const, contentRoot, runKeyCensus, randomBytes: getRandomBytes };
    };
    // Both paths start with the published, pinned installation. A Restricted start returns its grant to the Automation write.
    const deliverRequesterCustody: NonNullable<WorkflowAccountRunActionDeps['workflowRequesterCustody']>['retain'] = async (input, options) => {
        const readKeptWorkflow = options?.readKeptWorkflow;
        account.assertCurrent();
        const readTransport = account.readTransport;
        if (!readTransport) targetUnavailable();
        const machine = (await readMachineRows({ readTransport, projection: MACHINE_PREPARED_BIRTH_PROJECTION_V1,
            machineIds: [input.machineId], includeAccessClass: true, signal: account.invocationSignal })).get(input.machineId);
        account.assertCurrent();
        const restricted = machine?.accessClass === 'restricted';
        if (options?.keptStartKind === 'conversation' && !restricted) return;
        const custodyAccess = await requireMachineRequesterCustodyAccessV1({ requesterAccountId: account.accountId, machine,
            scopedStart: readKeptWorkflow !== undefined && (!restricted || options?.keptStartKind !== undefined),
            accountEncryptionMode: () => account.resolveAccountMode(account.invocationSignal), keptStartRefusal: options?.keptStartRefusal });
        if (custodyAccess === 'local') return;
        if (custodyAccess === 'unavailable' || !machine) targetUnavailable();
        const recipient = await loadMachineRowRecipientV1(machine);
        account.assertCurrent();
        if (!recipient || (input.machineInstallationId !== undefined && input.machineInstallationId !== recipient.installationId)) targetUnavailable();
        const accountMode = await account.resolveAccountMode(account.invocationSignal);
        const seal = prepareInstalledRequestSealerV1({ ...recipient, machineId: input.machineId, randomBytes: getRandomBytes,
            executorKeyPin: accountMode === 'e2ee' ? readOpenedExecutorKeyPin(account, input.machineId) : undefined });
        if (restricted && readKeptWorkflow) {
            if (accountMode !== 'plain' && accountMode !== 'e2ee') targetUnavailable();
            const material = await prepareKeptWorkflow(machine, recipient, readKeptWorkflow, accountMode);
            const { triggerId: _triggerId, session: _session, ...start } = material.start;
            return await prepareAutomationKeptStartGrantV1({ ...material, start, machineRole: machine.access?.role, armingGrantId: randomUUID(),
                keepStartContent: start.signIns?.startContent?.kind === 'keep_saved' });
        }
        const requesterBootstrap = await prepareRequesterSessionForSpawn(account, input.machineId, account.invocationSignal);
        const material = readKeptWorkflow && accountMode === 'e2ee'
            ? await prepareKeptWorkflow(machine, recipient, readKeptWorkflow, accountMode) : undefined;
        const sealArmedWorkflow = material?.mode === 'e2ee' ? (templateVersion = material.start.templateVersion) => sealKeptWorkflowStartV1({
            ...material, start: { ...material.start, templateVersion }, armingGrantId: randomUUID(),
        }) : undefined;
        const deliver = async (armedWorkflow?: string) => {
            account.assertCurrent();
            const payload = seal({
                kind: 'requester_session_bootstrap_v1', scope: 'workflow_trigger',
                input: { executionTarget: { serverId: account.serverId, machineId: input.machineId },
                    scopeId: input.scopeId, ...(input.automationId ? { automationId: input.automationId } : {}), operation: 'retain' }, requesterBootstrap,
                ...(armedWorkflow ? { armedWorkflow } : {}),
            });
            const response = await machineRpcWithServerScope<unknown, typeof payload>({
                machineId: input.machineId, serverId: account.serverId, accountId: account.accountId,
                method: RPC_METHODS.DAEMON_WORKFLOW_REQUESTER_CUSTODY, payload, requireEncryptedPayload: true,
                signal: account.invocationSignal, operationTimeoutMs: null,
            });
            account.assertCurrent();
            const refusal = ActionExecuteFailureAnswerSchema.safeParse(response);
            if (refusal.success) throw createActionExecuteFailureError(refusal.data);
            if (!response || typeof response !== 'object' || !('ok' in response) || response.ok !== true) targetUnavailable();
        };
        if (sealArmedWorkflow && options?.publishKeptWorkflowAfterCommit) {
            options.publishKeptWorkflowAfterCommit(async templateVersion =>
                await deliver(await sealArmedWorkflow(templateVersion)));
            return;
        }
        await deliver(await sealArmedWorkflow?.());
    };
    const workflowRequesterCustody: NonNullable<WorkflowAccountRunActionDeps['workflowRequesterCustody']> = {
        retain: deliverRequesterCustody,
        // The receiving daemon retires custody from Account changes and reconnect reconciliation.
        retire: async () => {},
    };
    const resolveSession = createUiTriggerSessionResolver(account);
    const invokePullRequestBinding = async (
        input: Extract<SessionPullRequestBindingInputV1, { kind: 'attach' | 'removeTrigger' }> & Readonly<{ sessionId: string }>,
        caller: Parameters<typeof resolveSession>[1],
    ) => {
        if (!caller) targetUnavailable();
        const { project } = await resolveSession(input.sessionId, caller);
        const result = await executeRelay({
            actionId: 'action.invoke',
            input: { action: { pluginId: 'happier.channels', localId: SESSION_PULL_REQUEST_BINDING_ACTION_ID_V1 },
                input: SessionPullRequestBindingInputV1Schema.parse(input) },
            context: { ...caller, serverId: account.serverId, runtimeAccountId: account.accountId,
                defaultSessionId: input.sessionId, externalActionTarget: { kind: 'machine', machineId: project.machineId } },
            ...(caller.signal ? { signal: caller.signal } : {}),
        });
        const failure = ActionExecuteFailureAnswerSchema.safeParse(result);
        if (failure.success) throw createActionExecuteFailureError(failure.data);
        const parsed = SessionPullRequestBindingResultV1Schema.safeParse(result);
        if (!parsed.success) targetUnavailable();
        return parsed.data;
    };
    const current = async <T>(operation: () => Promise<T>): Promise<T> => {
        account.assertCurrent();
        const result = await operation();
        account.assertCurrent();
        return result;
    };
    const admitHostedComputerTerms = async <T>(caller: WorkflowActionExecuteArgs['context'] | undefined, operation: () => Promise<T>): Promise<T> => {
        try {
            return await current(operation);
        } catch (error) {
            if (!(error instanceof AutomationApiError) || !error.hostedTermsContexts.includes('cloud_machine')
                || !caller || caller.surface !== 'ui' || !isPresentUserHostInvocation(caller)) throw error;
            if (!await ensureHostedTermsOptIn({ account, contexts: error.hostedTermsContexts, signal: caller.signal })) {
                throw hostedTermsDeclined();
            }
            return await current(operation);
        }
    };
    const withSiteAnalytics = async <T extends { cloudGrowth?: AutomationCloudGrowthTarget }>(
        input: T, caller: WorkflowActionExecuteArgs['context'] | undefined, signal: AbortSignal | undefined,
    ): Promise<T> => {
        const target = input.cloudGrowth;
        if (target?.jobKind !== 'workflow_template' || target.siteAnalytics !== undefined) return input;
        const workflow = parseWorkflowDefinitionRefV1(target.workflow);
        if (workflow?.kind !== 'plugin') return input;
        const { SOCIAL_PLUGIN_ID, SOCIAL_WEEKLY_LEARNING, readSitePage } = await import('@happier-dev/plugins-social/ui');
        if (workflow.contribution.pluginId !== SOCIAL_PLUGIN_ID || workflow.contribution.localId !== SOCIAL_WEEKLY_LEARNING) return input;
        return withActionAccountRequestSignal(account, signal ?? caller?.signal, async signal => {
            const siteAnalytics: NonNullable<Extract<AutomationCloudGrowthTarget, { jobKind: 'workflow_template' }>['siteAnalytics']> = [];
            let cursor: string | undefined;
            do {
                const result = await current(() => executeDefaultActionInCapturedAccount(account, 'action.invoke', {
                    action: seoSitesListRef,
                    input: target.siteId !== null ? { siteId: target.siteId } : cursor ? { cursor } : {},
                }, { ...caller, surface: caller?.surface ?? 'ui', signal }));
                throwIfAborted(signal);
                if (!result.ok) break;
                const page = readSitePage(result.result);
                for (const site of page.items) {
                    if (!site.id || !site.environmentId || (target.siteId !== null && target.siteId !== site.id)
                        || !areServerProfileIdentifiersEquivalent(account.serverId, site.serverId)) continue;
                    siteAnalytics.push({ siteId: site.id, environmentId: site.environmentId,
                        ...(site.conversionGoalEvent ? { goalEvent: site.conversionGoalEvent } : {}) });
                }
                cursor = target.siteId === null ? page.nextCursor : undefined;
            } while (cursor);
            return siteAnalytics.length ? { ...input, cloudGrowth: { ...target, siteAnalytics } } : input;
        });
    };
    // Trigger sets are Account-persisted Automations: the captured Home's HTTP
    // owner serves them with no Machine reachable (03 §3.1).
    const automations: WorkflowTriggerAutomationOperations = {
        list: (input) => current(() => listAutomationDefinitions(account.credentials, input, account)),
        listDetails: (input) => current(async () => {
            if (isUnfilteredAccountDetailCensusRequest(input)
                && areServerAccountScopesEqual(account.accountLifetime.scope, getActiveServerAccountScope())) {
                const completeCensus = await sync.ensureCompleteFocusedAutomationDetails(account.accountLifetime, {
                    signal: account.invocationSignal,
                });
                if (completeCensus !== null) return { automations: [...completeCensus], nextCursor: null };
            }
            return listAutomationDefinitionDetails(account.credentials, input, account, { hostedWorkflowSite: true });
        }),
        readTriggerEventDeclarations: (input) => current(() => readAutomationTriggerEventDeclarations(account.credentials, input, account)),
        get: (automationId, options) => current(async () => {
            try {
                return await getAutomationDefinition(account.credentials, automationId, account, { ...options, hostedWorkflowSite: true });
            } catch (error) {
                if (error instanceof AutomationApiError && error.status === 404) return null;
                throw error;
            }
        }),
        updateSchedulePolicy: (automationId, input, signal) => current(async () => {
            const detail = await updateAutomationSchedulePolicy(account.credentials, automationId, input, account,
                signal ?? account.invocationSignal);
            account.assertCurrent();
            if (areServerAccountScopesEqual(account.accountLifetime.scope, getActiveServerAccountScope())) {
                storage.getState().applyAutomationDefinitionDetail(detail, { replaceEqualRevision: true });
            }
            return detail;
        }),
        create: async (input, _beforeWrite, signal, caller) => {
            const captured = await withSiteAnalytics(input, caller, signal);
            return admitHostedComputerTerms(caller, () => createAutomationDefinition(account.credentials, captured, account, { hostedWorkflowSite: true }));
        },
        reconcile: async (automationId, input, previous, _beforeWrite, signal, caller) => {
            const disarm = previous?.hostedDataViewArtifactId
                ? await disarmHostedDataViewTriggers(previous, triggerId => !input.enabled
                    || input.removedTriggers.some(trigger => trigger.triggerId === triggerId)
                    || input.triggers.some(trigger => trigger.kind === 'existing' && trigger.triggerId === triggerId && trigger.enabled === false),
                { accountLifetime: account.accountLifetime, signal: signal ?? account.invocationSignal })
                : undefined;
            const captured = await withSiteAnalytics(input, caller, signal);
            const detail = await admitHostedComputerTerms(caller, () => reconcileAutomationDefinition(account.credentials, automationId, captured, account, { hostedWorkflowSite: true }));
            if (areServerAccountScopesEqual(account.accountLifetime.scope, getActiveServerAccountScope())) {
                storage.getState().applyAutomationDefinitionDetail(detail, { replaceEqualRevision: true });
            }
            return disarm ? { ...detail, ...disarm } : detail;
        },
        delete: async (automationId, previous, signal) => {
            const disarm = previous?.hostedDataViewArtifactId
                ? await disarmHostedDataViewTriggers(previous, () => true,
                    { accountLifetime: account.accountLifetime, signal: signal ?? account.invocationSignal })
                : undefined;
            const deleted = await current(() => deleteAutomationDefinition(account.credentials, automationId, account));
            return disarm ? { ...deleted, ...disarm } : deleted;
        },
        runNow: (automationId, options, caller) => admitHostedComputerTerms(caller, () => runAutomationDefinitionNow(account.credentials, automationId, account,
            resolveHostStampedAuthority(caller ?? {}) === 'present_user' ? options : { ...options, authorityCeiling: 'account_automation' })),
    };
    const prefetchedWorkflowArtifacts = new Map<string, PromiseSettledResult<Awaited<ReturnType<typeof account.workflowArtifacts.read>>>>();
    const workflowArtifactStore: typeof account.workflowArtifacts = {
        ...account.workflowArtifacts,
        read: async (artifactId, options) => {
            const hit = prefetchedWorkflowArtifacts.get(artifactId);
            if (hit) {
                prefetchedWorkflowArtifacts.delete(artifactId);
                if (hit.status === 'fulfilled') return hit.value;
                throw hit.reason;
            }
            return await account.workflowArtifacts.read(artifactId, options);
        },
    };
    const readPluginWorkflowOnMachine = async (machineId: string, workflow: string, signal?: AbortSignal) => {
        account.assertCurrent();
        const source = await readMachineWorkflowPluginSource({ machineId, serverId: account.serverId,
            accountId: account.accountId, workflow, signal });
        account.assertCurrent();
        return source ? [source] : [];
    };
    const readWorkflowContributedActionDefinitions = async (selection: Readonly<{ id: QualifiedPluginActionId }>, machineId: string | undefined,
        caller: WorkflowActionExecuteArgs['context'] | undefined) => {
        const identity = parseQualifiedPluginActionId(selection.id);
        if (!identity) return [];
        if (!machineId) return await params.listContributedActionDefinitions?.(selection) ?? [];
        account.assertCurrent();
        const inputs = await loadDaemonMergedProjectionInputs({
            machineId, serverId: account.serverId, accountLifetime: account.accountLifetime,
            signal: caller?.signal ?? account.invocationSignal, sections: mountedPluginUiSections(identity.pluginId),
        });
        account.assertCurrent();
        const projection = inputs?.pluginUiProjection;
        if (!projection) return [];
        const action = createPluginUiProjectedActionResolver(projection.actionsById)(identity);
        return action && isPluginProjectedActionExecutable(action) ? [{ ...projectedActionToDefinition(action, projection),
            ...(action.secretInputPaths === undefined ? {} : { secretInputPaths: action.secretInputPaths }) }] : [];
    };
    const listContributedActionDefinitions: NonNullable<Parameters<typeof createAccountWorkflowTriggerActions>[0]['listContributedActionDefinitions']>
        = async (selection, caller, placement) => readWorkflowContributedActionDefinitions(selection,
            placement?.machineId ?? (caller?.externalActionTarget?.kind === 'machine' ? caller.externalActionTarget.machineId : undefined), caller);
    const definitions = createWorkflowDefinitionActions({
        readReadingActionDefinition: async (id, context, caller) => {
            const machineId = caller?.externalActionTarget?.kind === 'machine' ? caller.externalActionTarget.machineId
                : context?.machineId ?? resolveUiAccountActionFallbackMachineId(account) ?? undefined;
            return machineId ? (await readWorkflowContributedActionDefinitions({ id }, machineId, caller))[0] : undefined;
        },
        allocateDefinitionId: async (owner, signal) => owner?.kind === 'team' ? randomUUID()
            : account.allocateLibraryArtifactId(undefined, signal),
        referenceServerId: account.serverId,
        artifactStore: {
            ...workflowArtifactStore,
            readPublicLinkResource: (id, signal) => account.readArtifactPublicLinkResource(id, signal, { prepareRecipientKeys: false }),
            readListScope: () => ({ accountId: account.accountId, homeId: account.serverIdentityId ?? account.serverId }),
        },
        readWorkflowTriggerSummaries: (definitionIds) => triggers.readWorkflowSummaries(definitionIds),
        readWorkflowTriggerEvents: (input) => triggers.readWorkflowTriggerEvents(input),
        encodeListCursor: account.encodeArtifactListCursor,
        readPluginWorkflows: async (workflow, signal) => {
            account.assertCurrent();
            const machineId = resolveUiAccountActionFallbackMachineId(account);
            if (!machineId) {
                if (resolveUiAccountActionFallbackMachineId(account, { allowUnreachableFallback: true }) === null) return [];
                if (workflow !== undefined) {
                    throw Object.assign(new Error('target_unavailable'), {
                        code: 'target_unavailable',
                        details: { code: 'target_unavailable', reason: 'machine_check_failed' },
                    });
                }
                return undefined;
            }
            if (workflow !== undefined) return readPluginWorkflowOnMachine(machineId, workflow, signal);
            const entry = await loadDaemonMergedProjectionCacheEntry({ machineId, serverId: account.serverId,
                accountLifetime: account.accountLifetime, reuseFreshReady: true, sections: ['familiesById.workflows'] });
            account.assertCurrent();
            // A computer that lists no plugin Workflows has none. A failed read is not that answer: the plugin
            // page fails, so its reader keeps the last rows and offers Retry. Saved Workflows are their own page.
            if (entry?.kind === 'unsupported') return [];
            if (entry?.kind !== 'ready') return targetUnavailable();
            const readText = createPluginLocalizedTextResolver({ projection: null });
            return Object.values(entry.inputs.pluginProjectionV2?.familiesById.workflows?.entriesById ?? {}).flatMap((workflow) =>
                workflow.pluginId ? [projectWorkflowPluginSourceV1({ pluginId: workflow.pluginId,
                    pluginVersion: workflow.pluginVersion, definition: workflow.definition }, readText)] : []);
        },
        removeWorkflowTriggers: (definitionId, caller) => triggers.removeForWorkflow(definitionId, caller),
        saveWorkflowSchedule: (input, caller) => triggers.saveWorkflowSchedule(input, caller),
        assertDefinitionWriteAllowed: (_definition, _context, caller) => {
            // Other callers retain the canonical host authorization/materializer.
            if (caller?.authority !== 'present_user') {
                throw Object.assign(new Error('run_access_denied'), { code: 'run_access_denied' });
            }
        },
    });
    const readExactEncryptionCurrentness = (signal?: AbortSignal) =>
        fetchAccountEncryptionCurrentness(account.credentials, { request: account.request, signal });
    const resolveEncryption = async (signal?: AbortSignal, read = readExactEncryptionCurrentness) => {
        account.assertCurrent();
        const currentnessSignal = signal ?? new AbortController().signal;
        const currentness = read(currentnessSignal);
        let readPredecessorHistory: ReadAccountScopedPredecessorHistory | undefined;
        const resolved = await resolveValidatedAutomationAccountEncryptionV1({
            signal: currentnessSignal,
            resolveAccountEncryptionCurrentness: () => currentness,
            resolveAccountEncryptionMaterial: async () => {
                const observed = await currentness;
                const fingerprint = observed.rotatedContentKeyFingerprint;
                if (!fingerprint) return deriveAccountScopedCryptoMaterialSnapshot(account.credentials, account.serverId, true);
                const encryption = await resolveScopedAccountEncryption({ serverId: account.serverId, serverUrl: account.endpointUrl,
                    credentials: account.credentials, observedIdentity: projectAccountEncryptionIdentity(observed) });
                if (!encryption) return null;
                const contentRoot = await encryption.borrowAdmittedRotatedContentRoot(fingerprint);
                if (!contentRoot) return null;
                if (ordinaryAccountCredential && !account.prepareRequest) {
                    readPredecessorHistory = () => withActionAccountRequestSignal(account, signal, historySignal => {
                        account.assertCurrent();
                        return encryption.readAdmittedAccountResealHistory(fingerprint, historySignal);
                    });
                }
                return createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
                    material: { type: 'contentRoot', contentRoot } });
            },
        });
        account.assertCurrent();
        if (resolved.kind === 'unavailable' && 'cause' in resolved) {
            const code = readServerUnreachableFetchCode(resolved.cause);
            if (code) throw Object.assign(new Error(code, { cause: resolved.cause }), { code });
            if (isExplicitlyRetryableError(resolved.cause)) throw resolved.cause;
        }
        if (resolved.kind !== 'available') {
            throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
        }
        return isAvailableE2eeAutomationAccountEncryptionV1(resolved) && readPredecessorHistory
            ? { ...resolved, readPredecessorHistory } : resolved;
    };
    const runStorage = createWorkflowRunAccountStorage(account);
    const readRunSummary = async (runId: string, signal?: AbortSignal) => {
        const stored = await runStorage.execute({ operation: 'get', runId }, signal ? { signal } : undefined);
        const run = WorkflowRunSummaryV1Reader.safeParse(stored && typeof stored === 'object' && 'run' in stored ? stored.run : undefined);
        if (!run.success || run.data.id !== runId) targetUnavailable();
        account.assertCurrent();
        return run.data;
    };
    const borrowsRetainedRunKeys = canBorrowRetainedRunKeys(account);
    const prefetchedRunGets = new WeakMap<AbortSignal, Promise<unknown>>();
    const runs = createWorkflowAccountRunActionOwner({
        definitions,
        readScheduledRepositoryFiles: (refs, signal) => triggers.readScheduledRepositoryFiles(refs, signal),
        signWorkflowActionApproval: async (message, signal) => {
            throwIfAborted(signal);
            return await withInstalledAccountRecoverySigningSeed({
                homeId: account.serverIdentityId ?? undefined, accountId: account.accountId, credentials: account.credentials,
                isCurrent: () => account.accountLifetime.isCurrent() && !signal?.aborted,
            }, async seed => encodeBase64(await signAccountMlDsa65(message, seed, getRandomBytes), 'base64url'));
        },
        storage: {
            ...runStorage,
            execute: async (operation, options) => {
                if (operation.operation === 'get' && !operation.prepareAdmission && options?.signal) {
                    const cachedGet = prefetchedRunGets.get(options.signal);
                    if (cachedGet) return await cachedGet;
                }
                return await runStorage.execute(operation, options);
            },
            observeChanges: (runId, onChange, onError, options) => {
                account.assertCurrent();
                const unsubscribe = subscribeVisibleWorkflowRunListInvalidation({
                    lifetime: account.accountLifetime, runId,
                    isVisibleWindowLoaded: () => true,
                    invalidate: ({ summaryTargets, attentionUnchanged }) => {
                        if (options?.suppressProgressOnly && summaryTargets?.length === 0 && attentionUnchanged) return;
                        onChange();
                    },
                });
                const retirement = account.accountLifetime.onRetire(() => onError(new Error('action_account_scope_changed')));
                return { dispose: () => { retirement.dispose(); unsubscribe(); } };
            },
        },
        assertCurrent: account.assertCurrent,
        resolveAccountId: async () => { account.assertCurrent(); return account.accountId; },
        resolveSubjectServerId: async () => { account.assertCurrent(); return account.serverIdentityId ?? null; },
        readHostedDataViewReadingGrants: async (checks, signal) => {
            const { readHostedDataViewReadingGrants } = await import('@/sync/domains/workflows/hostedDataViewDeliveryBroker');
            return await readHostedDataViewReadingGrants({ account, checks, signal });
        },
        resolveEncryption,
        resolveReadEncryption: async signal => {
            throwIfAborted(signal);
            const current = await resolveEncryption(signal, account.readBorrowedAccountEncryptionCurrentness)
                .finally(() => throwIfAborted(signal));
            return isAvailableE2eeAutomationAccountEncryptionV1(current)
                ? { witness: { mode: 'e2ee' }, material: current.material, readPredecessorHistory: current.readPredecessorHistory }
                : { witness: { mode: 'plain' } };
        },
        ...(borrowsRetainedRunKeys ? { resolveRetainedRunDataKeyOpener: (signal?: AbortSignal) => createWorkflowRunDataKeyOpener(account, signal) } : {}),
        normalizeAbsolutePath: resolveAbsolutePath,
        sessionRead: createUiSessionRead(account),
        sessionList: async (input) => {
            account.assertCurrent();
            const result = await listSessionsForVoiceTool({ ...input, serverId: input.serverId ?? account.serverId });
            account.assertCurrent();
            return result;
        },
        randomBytes: getRandomBytes,
    });
    const turnOffPrivateProvisionWorkflows = (signal?: AbortSignal) => triggers.turnOffPrivateProvisionWorkflows(signal ? { signal } : undefined);
    const renewsTrigger = params.workflowTriggerArmingPreset !== undefined && 'renewal' in params.workflowTriggerArmingPreset;
    const triggers: ReturnType<typeof createAccountWorkflowTriggerActions> = createAccountWorkflowTriggerActions({
        readHostedPushWebhookVerifier: (endpointId, signal) =>
            readHostedPushWebhookVerifier(account.request, endpointId, signal),
        refreshServiceDatabaseFinding: async (sources, signal) =>
            (await import('@/sync/api/automations/refreshServiceDatabaseFinding')).refreshServiceDatabaseFinding(account, sources, signal),
        usesPrivateWebhookVerifier: async () => {
            const binding = bindUiBrokerAccount(account);
            return binding.kind === 'bound'
                && await withInstalledBrokerJobSigningSeed(await binding.broker.authority(), true, async () => true) === true;
        },
        reconcileWebhookPermissions: async (change, signal) => {
            const binding = bindUiBrokerAccount(account, signal);
            if (binding.kind !== 'bound') {
                if ([change.previous, change.next].some(row => row?.executionRecipe?.v === 2
                    && row.executionRecipe.placement === 'hosted_deploy_on_push' && row.enabled)) {
                    throw createActionExecuteFailureError({
                        ok: false, errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable',
                    });
                }
                return;
            }
            await reconcileInstalledBrokerWebhookPermissions(binding.broker, change, async input => {
                if (!change.caller) throw createActionExecuteFailureError({
                    ok: false, errorCode: 'present_user_required', error: 'present_user_required',
                });
                const { createUiDeploymentActionDeps } = await import('@/sync/api/deployments/deploymentActions');
                const result = await createUiDeploymentActionDeps(account).readPushBrokerTarget(binding.broker, input,
                    { ...change.caller, signal });
                if (!result.ok) throw createActionExecuteFailureError(result);
                return result;
            });
        },
        preparePrivateGscSchedule: async (draft, signal) => {
            const { prepareHostedSearchConsoleSchedule } = await import('@/sync/domains/workflows/hostedSearchConsoleBroker');
            return prepareHostedSearchConsoleSchedule(account, draft, signal);
        },
        withdrawPrivateGscSchedule: async (permission, signal, withdrawalTarget) => {
            const { withdrawHostedSearchConsoleSchedule } = await import('@/sync/domains/workflows/hostedSearchConsoleBroker');
            await withdrawHostedSearchConsoleSchedule(account, permission, signal, withdrawalTarget);
        },
        prepareHostedCheckPress: ({ row, triggerId, idempotencyKey, caller }) => withActionAccountRequestSignal(account, caller.signal, async signal => {
            if (!isPresentUserHostInvocation(caller) || !caller.runtimeAccountId) return targetUnavailable();
            const replay = caller.approvedActionReplay;
            const origin = replay?.origin;
            let requester: { accountId: string; sessionId: string | null } = { accountId: caller.runtimeAccountId, sessionId: null };
            if (replay?.hostedCheckNow || (origin?.caller && origin.caller.kind !== 'host')) {
                if (!replay?.hostedCheckNow || !origin?.accountId || origin.caller?.kind !== 'session') return targetUnavailable();
                requester = { accountId: origin.accountId, sessionId: origin.caller.sessionId };
            }
            const binding = bindUiBrokerAccount(account, signal);
            if (binding.kind !== 'bound') return targetUnavailable();
            const { prepareHostedCheckPress } = await import('@/sync/domains/workflows/hostedDataViewDeliveryBroker');
            return prepareHostedCheckPress(binding.broker, { row, triggerId, idempotencyKey, requester });
        }),
        registerPrivateProvisionArm: (arm, signal) => registerProvisionArm(account, arm, signal),
        withdrawPrivateProvisionArm: (arm, signal) => 'kind' in arm
            ? withdrawBrokerRentalSchedule(bindUiBrokerAccountCustody(account, signal), account.accountId, arm)
            : withdrawProvisionArm(account, arm, signal),
        ...(renewsTrigger ? { automaticRenewal: { accountId: account.accountId } } : {}),
        readActionsSettings: async () => (await account.readSettings()).actionsSettingsV1,
        readApprovalProfileVersions: async (ids, signal) => {
            const { readWorkflowStartApprovalProfileSnapshot } = await import('./readWorkflowStartApprovalProfiles');
            return (await readWorkflowStartApprovalProfileSnapshot(account, ids, signal ?? account.invocationSignal)).approvalProfileVersions;
        },
        readProviderConnections: async () => (await import('@/sync/api/account/apiProviderCatalog'))
            .readProviderCatalogInContext(account, account.invocationSignal),
        readRequesterRoles: (roleIds, signal) => readUiRequesterRoles(account, signal ?? account.invocationSignal, roleIds),
        listContributedActionDefinitions,
        workflowRequesterCustody,
        runBrokerRentalNow: (request, caller) => withActionAccountRequestSignal(account, caller.signal, async signal => {
            const { automationId, idempotencyKey, armBinding, prepareStart } = request;
            account.assertCurrent();
            signal?.throwIfAborted();
            if (readInstalledBrokerClient() === null || account.credentialAuthorityKind !== 'account'
                || !hasActiveTerminalRecoveryKey(account.credentials)) {
                throw Object.assign(new Error('automation_rearm_required'), { code: 'automation_rearm_required' });
            }
            const bound = bindUiBrokerAccountCustody(account, signal);
            if (!signal || !bound || caller.runtimeAccountId !== account.accountId) return targetUnavailable();
            const { accountId } = account;
            const { brokerId, homeId } = bound.pin;
            if (armBinding && (armBinding.accountId !== accountId || armBinding.brokerId !== brokerId || armBinding.homeId !== homeId)) {
                return targetUnavailable();
            }
            const operationId = idempotencyKey === undefined ? randomUUID() : deriveBrokerWorkflowRunNowOperationIdV1({
                brokerId, homeId, accountId, automationId, idempotencyKey,
            });
            const readReceipt = (managedId: string) => current(() => runAutomationDefinitionNow(
                account.credentials, automationId, { ...account, invocationSignal: signal },
                { brokerRental: { managedId, operationId }, idempotencyKey },
            ));
            const retained = idempotencyKey === undefined ? undefined
                : await createManagedMachineActionClient(account).execute(MANAGED_GET_ACTION_ID_V1,
                    { homeId, creationRequestId: operationId }, { signal }).catch((error: unknown) => {
                    if (error instanceof ManagedMachineActionError && error.status === 404 && error.code === 'managed_not_found') return undefined;
                    throw error;
                });
            account.assertCurrent();
            if (retained && !('machine' in retained)) return targetUnavailable();
            const machine = retained?.machine;
            let managedId = machine?.id;
            if (managedId !== undefined) {
                // The receipt exists only after the rented guest admitted this exact Run.
                try {
                    return await readReceipt(managedId);
                } catch (error) {
                    if (!(error instanceof AutomationApiError) || error.status !== 409 || error.code !== 'currentness_conflict') throw error;
                }
            }

            const input = await prepareStart();
            const startRefusal = machine?.startRefusal;
            if (startRefusal) {
                const { ManagedMachineControllerError } = await import('@happier-dev/cli-common/machines/managed');
                // Terminal rental refusals are retained only for confirmed 409 responses.
                throw createActionExecuteFailureError(new ManagedMachineControllerError(startRefusal, 409)
                    .toActionFailure(WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID));
            }
            if (managedId === undefined) {
                const { presetId, templateVersion, triggerId } = input;
                const result = await createMachinePresetActionClient(account).execute('machines.presets.get', { homeId, id: presetId }, { signal });
                account.assertCurrent();
                if (result.kind !== 'found') throw Object.assign(new Error(result.code), { code: result.code });
                const job = await prepareUiBrokerRentalStart({ account, funding: input.funding, operationId, signal,
                    workflow: { automationId, templateVersion, triggerId },
                    retention: { kind: 'run', endsAt: Date.now() + input.durationMs } });
                if (!job) return targetUnavailable();
                const { executeUiManagedAccountAcquire } = await import('@/sync/api/machines/managedMachineAccountAcquire');
                const { ManagedMachineControllerError } = await import('@happier-dev/cli-common/machines/managed');
                ({ managedId } = await executeUiManagedAccountAcquire({ account, context: {
                        ...caller, signal, originalActionEnvelope: undefined,
                    }, signal, requestId: operationId, presetSnapshot: result.preset,
                    input: { selection: { kind: 'preset', homeId, id: presetId, revision: result.preset.revision },
                        homeFunding: input.funding, brokerRental: ManagedBrokerRentalJobV1Schema.parse(job) },
                }).catch((error: unknown) => {
                    if (error instanceof ManagedMachineControllerError) {
                        throw createActionExecuteFailureError(error.toActionFailure(WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID));
                    }
                    throw error;
                }));
            }
            const machineId = await waitForUiBrokerRentalEnrollment({ account, managedId, operationId, signal });
            account.assertCurrent();
            const brokerRental = { managedId, operationId };
            const start = await execute({
                actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
                input: WorkflowRunStartRequestV1Schema.parse({ ...input.workflow, runId: operationId, brokerRental }),
                context: { ...caller, originalActionEnvelope: undefined,
                    externalActionTarget: { kind: 'machine', machineId }, signal },
                signal,
            });
            const refusal = ActionExecuteFailureAnswerSchema.safeParse(start);
            if (refusal.success) throw createActionExecuteFailureError(refusal.data);
            if (parseWorkflowRunStartActionResultReferenceV1(start, 'answer')?.runId !== operationId) return targetUnavailable();
            return readReceipt(managedId);
        }),
        prepareArm: createUiWorkflowTriggerPrepareArm({ account, runStorage, observedPreset: params.workflowTriggerArmingPreset,
            readArmedRunContentRoot: async signal => {
                const current = await resolveEncryption(signal);
                return isAvailableE2eeAutomationAccountEncryptionV1(current) ? current.material.material.contentRoot : undefined;
            }, prepareBrokerArm: async (input, signal, caller) => {
            const reviewed = input.presetTarget && (input.scheduled ?? input.eventRental);
            if (input.armingCustody !== 'hosted' || !reviewed
                || input.presetTarget.homeId !== account.serverIdentityId) return null;
            // A browser can't sign for the Broker, so saving there again never helps.
            if (readInstalledBrokerClient() === null) throw Object.assign(new Error('automation_installed_app_required'), { code: 'automation_installed_app_required' });
            const { homeId, presetId } = input.presetTarget;
            const result = await createMachinePresetActionClient(account).execute('machines.presets.get', { homeId, id: presetId }, { signal });
            account.assertCurrent();
            if (result.kind !== 'found') throw Object.assign(new Error(result.code), { code: result.code });
            const { preset } = result;
            if (preset.id !== presetId || preset.homeId !== homeId || preset.owner.kind !== 'account'
                || preset.owner.accountId !== account.accountId || preset.controller || preset.controllerPoolId
                || preset.contentEncryptionMode !== 'e2ee' || preset.archivedAt !== undefined) return null;
            const recipientProjection = selectAdmittedMachinePresetReadProjectionV1(preset, account.accountId);
            if (typeof recipientProjection === 'string') return null;

            const observation = await observeAuthenticatedServerFeaturesFresh({
                request: (path, init, options) => account.request(path, { ...init, signal }, options),
            });
            account.assertCurrent();
            signal?.throwIfAborted();
            if (observation.status !== 'ready' || observation.serverIdentityId !== homeId) {
                throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
            }
            const home = observation.features.homeConnectionDescriptor;
            if (!home || home.homeServerIdentityId !== homeId) {
                const code = !home && !observation.features.capabilities.server.canonicalServerUrl
                    ? 'home_sign_in_address_missing' : 'admission_unavailable';
                throw Object.assign(new Error(code), { code });
            }
            const { prepareHostedWorkflowAutomationArmV1 } = await import('@/sync/ops/machines/managedMachinePresetCustody');
            account.assertCurrent();
            signal?.throwIfAborted();

            const [current, owner, settings] = await Promise.all([
                resolveEncryption(signal),
                readAccountResourceSealRecipient({ request: account.request, accountId: account.accountId, homeId, signal,
                    assertCurrent: account.assertCurrent,
                    readLocalXWingPublicKey: async () => (await account.resolveAccountEncryption(signal)).encryption?.readOwnAccountXWingPublicKey() }),
                account.readSettings(),
            ]);
            if (!isAvailableE2eeAutomationAccountEncryptionV1(current)) return null;
            const contentRoot = current.material.material.contentRoot;
            if (!contentRoot) return null;
            return await prepareHostedWorkflowAutomationArmV1({ account, renewal: renewsTrigger, preset: { ...preset, recipientProjection }, signal,
                interactiveTerms: !renewsTrigger && caller?.surface === 'ui' && isPresentUserHostInvocation(caller),
                material: { accountId: account.accountId, armingGrantId: randomUUID(),
                    contentRoot,
                    definition: { automationId: input.automationId, templateVersion: input.templateVersion,
                        presetTarget: input.presetTarget, content: input.context },
                    workflowCopy: input.workflowCopy,
                    roles: input.roles,
                    settings,
                    runKeyCensus: { ownerAccountId: account.accountId, ownerAccountCurrentness: current.witness,
                        ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(owner.recipient.publicKey),
                            bindingFingerprint: owner.recipient.bindingFingerprint } },
                }, authoring: { resources: input.resources },
                readPrivateProvision: async funding => {
                    if (funding?.kind === 'home') {
                        const response = await account.request(BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1, { method: 'GET', signal });
                        account.assertCurrent();
                        signal?.throwIfAborted();
                        if (response.status !== 404) {
                            if (!response.ok) throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
                            const offer = CloudComputerOfferV1Schema.parse(await response.json());
                            const providers = offer.providers?.filter(provider => provider.sizes?.includes(funding.size));
                            if (providers?.[0]?.entryDigest) {
                                const bound = bindUiBrokerAccountCustody(account, signal);
                                if (!bound?.pin.rentalReceiptPublicKey) {
                                    throw Object.assign(new Error('automation_installed_app_required'), { code: 'automation_installed_app_required' });
                                }
                                const published = observation.publishedHomeConnectionDescriptor;
                                if (!published) throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
                                return { brokerRental: prepareBrokerRentalSchedule(bound, published, reviewed, providers) };
                            }
                        }
                    }
                    // The fixed start of an older private service knows due times only.
                    const scheduled = input.presetTarget && input.scheduled;
                    if (!scheduled) return {};
                    const { triggerId, trigger, withdrawalPublicKey } = scheduled;
                    const broker = await readTrustedProvisionBroker(account, signal);
                    if (!broker) {
                        await setHostedWorkflowCustody(account, { enabled: false }, turnOffPrivateProvisionWorkflows, signal);
                        throw Object.assign(new Error('automation_broker_changed'), { code: 'automation_broker_changed' });
                    }
                    const published = observation.publishedHomeConnectionDescriptor;
                    if (!published) throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
                    return { privateBroker: { broker, home: published, triggerId, trigger, withdrawalPublicKey } };
                },
            });
        } }),
        resolveMaterializer: async (target, caller) => {
            const signal = caller.signal ?? account.invocationSignal;
            const readRoleSources = createUiAccountRoleSourceReader(account);
            return createWorkflowMaterializationHostV1({
                serverId: account.serverId, serverIdentityId: account.serverIdentityId,
                isHomeEquivalent: serverId => areServerProfileIdentifiersEquivalent(account.serverId, serverId),
                requesterFixedRead: {
                    readSource: async () => {
                        const { PLUGIN_MANIFEST, SENTRY_ACTION_IDS } = await import('@happier-dev/plugins-sentry/manifest');
                        return { pluginId: PLUGIN_MANIFEST.id, localId: SENTRY_ACTION_IDS.scan, actions: PLUGIN_MANIFEST.contributes.actions };
                    },
                    readConnectedAccount: async (ref, signal) => {
                        if (caller.runtimeAccountId !== account.accountId) return null;
                        const { readFixedReadConnectedAccountInContext } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
                        return readFixedReadConnectedAccountInContext(account, ref, signal);
                    },
                },
                readAuthorizedSession: (sessionId, signal) => withActionAccountRequestSignal(account, signal, async signal => {
                    const opened = await runWithServerRequestAuthorityForServerAccountScope({
                        scope: account.accountLifetime.scope, activeRequest: account.request,
                    }, authority => readSessionSnapshotForAuthority({ authority, sessionId, signal,
                        includeTurns: false, isCurrent: account.accountLifetime.isCurrent }));
                    account.assertCurrent();
                    const metadata = opened.session ? readSessionOwnerMetadataView(opened.session) : undefined;
                    const machineId = metadata?.machineId?.trim();
                    return machineId ? { target: { sessionId }, machineId, metadata } : null;
                }),
                callMachineAction: input => withActionAccountRequestSignal(account, input.signal, async signal => {
                    const result = await machineRpcWithServerScope({ machineId: input.machineId,
                        serverId: account.serverId, accountId: account.accountId, method: input.method,
                        payload: input.request, signal, operationTimeoutMs: null });
                    account.assertCurrent();
                    return result;
                }),
                readRoleSelection: (roleId, signal) => readUiWorkflowRoleSelection(account, [roleId], signal, readRoleSources),
                readLaunchProfile: (profileId, signal) => readSelectedProfileCatalogProfileInContext(account, profileId, { signal }),
                ...(params.resolveDefaultAgentTarget ? { readDefaultSessionAgentTarget: machine => params.resolveDefaultAgentTarget!(machine.machineId) } : {}),
                ...(params.homeDomainAction ? { readScheduledRoleManagedDefaults: (project, machine) =>
                    withActionAccountRequestSignal(account, machine.signal, async signal => {
                        const [{ loadWorkspaceManagedSessionDefaultsContextV1 }, { createUiManagedSessionDefaultsContextLoader },
                            { resolveServerProfileScopeIdForIdentifier }, { projectStoredAccountLeveledSettingsV1 }] = await Promise.all([
                            import('@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1'),
                            import('@/sync/api/projects/projectSessionDefaultsActions'),
                            import('@/sync/domains/server/serverProfiles'),
                            import('@happier-dev/protocol/teams/leveledSettingsV1'),
                        ]);
                        const [defaults, storedSettings] = await Promise.all([
                            loadWorkspaceManagedSessionDefaultsContextV1({ ...project,
                                serverId: resolveServerProfileScopeIdForIdentifier(account.serverId),
                            }, createUiManagedSessionDefaultsContextLoader(account, params.homeDomainAction!, { ...caller, signal })),
                            account.readRawSettings(),
                        ]);
                        return { ...defaults, memberDefaults: { ...defaults.memberDefaults,
                            settings: projectStoredAccountLeveledSettingsV1(storedSettings) } };
                    }) } : {}),
                readSetupConnectedServiceFacts: async (choices, target, overrides, machine) => {
                    const { readSessionStartConnectedServiceFactsInContext } = await import('./readSessionStartConnectedServiceFacts');
                    return readSessionStartConnectedServiceFactsInContext(account, choices, target, machine,
                        { ...caller, signal: machine.signal }, overrides);
                },
                readAcpCatalog: async signal => (await readAcpCatalogInContext(account, signal)).catalog,
                readWorkflowDefinition: async (ref, signal) => {
                    const source = await resolveWorkflowDefinitionRefV1(formatWorkflowDefinitionRefV1(ref), {
                        readPluginWorkflows: definitions.readPluginWorkflows,
                        readArtifact: (definitionId, signal) => definitions.get({ definitionId, ...(signal ? { signal } : {}) }), signal,
                    });
                    return source ? { ...source, sourceKey: formatWorkflowDefinitionRefV1(ref) } : null;
                },
                readHostActionContract: async (actionId, target) => freezeWorkflowActionContractV1(await readCompleteActionSpecV1({ actionId,
                    ...(target.signal ? { signal: target.signal } : {}), read: async input => {
                        const result = await executeRelay({ actionId: 'action.spec.get', input, context: { ...caller,
                            serverId: account.serverId, runtimeAccountId: account.accountId,
                            externalActionTarget: { kind: 'machine', machineId: target.machineId,
                                project: { machineId: target.machineId, directory: target.directory } } }, signal: target.signal });
                        const failure = ActionExecuteFailureAnswerSchema.safeParse(result);
                        if (failure.success) throw Object.assign(new Error(failure.data.error), { code: failure.data.errorCode });
                        return result;
                    } })),
            })({ ...target, ...(signal ? { signal } : {}) });
        },
        sessionRead: createUiSessionRead(account),
        automations,
        deploymentAction: createUiDeploymentActionDeps(account).deploymentAction,
        nativeAccount: { accountId: account.accountId, serverId: account.serverId,
            isCurrent: async () => account.credentialAuthorityKind === 'account' && account.accountLifetime.isCurrent() },
        sessionList: async (input) => {
            account.assertCurrent();
            const result = await listSessionsForVoiceTool({ ...input, serverId: account.serverId });
            account.assertCurrent();
            return result;
        },
        resolveEncryption: () => resolveEncryption(),
        resolveReadEncryption: () => resolveEncryption(undefined, account.readBorrowedAccountEncryptionCurrentness),
        resolveRetainedSession: async (sessionId): Promise<AutomationTemplateRetainedSessionV1 | null> => {
            account.assertCurrent();
            const response = await withActionAccountRequestSignal(account, account.invocationSignal, signal => readSessionByIdHttp({ sessionId, serverId: account.serverId,
                token: account.credentials.token, accessProjectionVersion: 1, readTransport: account.readTransport,
                request: (path, init) => account.request(path, init, { includeAuth: false }),
                signal }));
            account.assertCurrent();
            if (!response.ok) return null;
            const session = parseCompatSessionByIdResponse(response.body)?.session;
            account.assertCurrent();
            if (!session || session.id !== sessionId || (session.encryptionMode !== 'plain' && session.encryptionMode !== 'e2ee')) return null;
            if (session.encryptionMode === 'plain') return { sessionId, encryptionMode: 'plain' };
            const locked = { sessionId, encryptionMode: 'e2ee' as const };
            const credentialKind = readSessionDataKeyCredentialKind(account.credentials);
            if (credentialKind === 'keyless') return locked;
            // Kept keys from after a recovery-key replacement open older content through the Account's history.
            const kept = ordinaryAccountCredential && !account.prepareRequest ? await readKeptRotatedAccountBinding(account.credentials) : null;
            const reader = kept && resolveSessionContentReader(await resolveScopedAccountEncryption({ serverId: account.serverId,
                serverUrl: account.endpointUrl, credentials: account.credentials }), account.serverId);
            const encryption = reader ?? await createEncryptionFromAuthCredentials(account.credentials);
            account.assertCurrent();
            // The Session key here and the template at the caller share one history request.
            const historyRead = reader?.beginSessionRecoveryHistoryRead();
            const lease = kept && reader ? createRecoverySelectedResealHistoryReader(() => withActionAccountRequestSignal(account, account.invocationSignal,
                signal => reader.readAdmittedAccountResealHistory(kept.contentKeyFingerprint, signal, historyRead))) : null;
            const history = lease && { read: lease.read, dispose: () => { lease.dispose(); historyRead?.dispose(); } };
            let handedOver = false;
            try {
                // The Session crypto owner opens this authenticated envelope with no cached-key admission.
                const hydrated = await hydrateSessionDataKeys({
                    plan: createSessionDataKeyHydrationPlan({ sessions: [session], credentialKind, sessionDataKeys: new Map() }),
                    encryption, sessionDataKeys: new Map(), scope: { accountId: account.accountId, serverId: account.serverId,
                        ...(history ? { workClass: 'interactive' as const, recoveryHistory: historyRead } : {}) },
                    shouldContinue: account.accountLifetime.isCurrent,
                });
                account.assertCurrent();
                const state = hydrated.states.get(sessionId);
                if (hydrated.stale || (state !== 'ready' && state !== 'legacy_fallback_ready')) return locked;
                handedOver = true;
                return { ...locked, material: resolveAccountScopedCryptoMaterialFromCredentials(account.credentials, true, true), ...(history ? { history } : {}) };
            } finally {
                if (!handedOver) history?.dispose();
            }
        },
        randomBytes: getRandomBytes,
        newId: randomUUID,
        ...(params.newWorkflowTriggerId ? { newTriggerId: params.newWorkflowTriggerId } : {}),
        resolveWorkflow: async (ref, selection) => {
            const machineId = selection?.project?.machineId;
            const resolved = await resolveWorkflowDefinitionRefV1(ref, {
                signal: selection?.caller?.signal,
                readRepository: async workflow => {
                    const project = selection?.project;
                    if (!project) return null;
                    const result = await executeRelay({
                        actionId: WORKFLOW_DEFINITION_GET_ACTION_ID_V1, input: { workflow },
                        context: { surface: 'ui', ...selection?.caller, serverId: account.serverId, runtimeAccountId: account.accountId,
                            externalActionTarget: { kind: 'machine', machineId: project.machineId, project } },
                    });
                    const failure = ActionExecuteFailureAnswerSchema.safeParse(result);
                    if (failure.success) throw createActionExecuteFailureError(failure.data);
                    return projectWorkflowRepositoryDefinitionV1(WorkflowRepositoryDefinitionGetResultV1Schema.parse(result));
                },
                readPluginWorkflows: machineId === undefined ? definitions.readPluginWorkflows
                    : (workflow, signal) => workflow === undefined ? Promise.resolve([]) : readPluginWorkflowOnMachine(machineId, workflow, signal),
                readArtifact: (definitionId, signal) => definitions.read({ definitionId, ...(signal ? { signal } : {}) }),
            });
            if (!resolved) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
            return resolved;
        },
        resolveWorkflows: async (refs) => {
            const uniqueRefs = [...new Set(refs)];
            const artifactIds = [...new Set(uniqueRefs.flatMap(ref => {
                const parsed = parseWorkflowDefinitionRefV1(ref);
                return parsed?.kind === 'artifact' ? [parsed.artifactId] : [];
            }))];
            if (artifactIds.length > 0 && account.workflowArtifacts.readMany) {
                const results = await account.workflowArtifacts.readMany(artifactIds);
                for (let index = 0; index < artifactIds.length; index++) {
                    const settled = results[index];
                    if (settled) prefetchedWorkflowArtifacts.set(artifactIds[index]!, settled);
                }
            }
            try {
                const entries = await Promise.allSettled(uniqueRefs.map(async ref => {
                    const resolved = await resolveWorkflowDefinitionRefV1(ref, {
                        readPluginWorkflows: definitions.readPluginWorkflows,
                        readArtifact: (definitionId, signal) => definitions.get({ definitionId, ...(signal ? { signal } : {}) }),
                    });
                    if (!resolved) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
                    return resolved;
                }));
                const resolvedMap = new Map<string, PromiseSettledResult<Awaited<ReturnType<WorkflowTriggerActionsDependencies['resolveWorkflow']>>>>();
                for (let index = 0; index < uniqueRefs.length; index++) {
                    const ref = uniqueRefs[index]!;
                    const entry = entries[index];
                    if (entry) resolvedMap.set(ref, entry);
                }
                return resolvedMap;
            } finally {
                for (const artifactId of artifactIds) prefetchedWorkflowArtifacts.delete(artifactId);
            }
        },
        readWorkflowChildBodyVersions: async (artifactIds, signal) => {
            const headers = await account.readArtifactHeaders(artifactIds, { signal, fresh: true });
            return headers.map(header => header.status === 'fulfilled' && header.value?.isDecrypted ? header.value.bodyVersion : undefined);
        },
        resolveWorkflowTeamIds: async (artifactId) => {
            return listWorkflowRunTeamIdsV1(await account.artifactAccessGrants.list({ artifactId }));
        },
        resolveWorkflowContent: async (workflowId) => {
            const opened = await account.readArtifactContent(workflowId, { includeAssociatedContentOpener: true });
            if (!opened?.openAssociatedContent || !opened.sealAssociatedContent) {
                throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
            }
            return { revision: opened.revision, openAssociatedContent: opened.openAssociatedContent,
                sealAssociatedContent: opened.sealAssociatedContent };
        },
        resolveSession,
        resolveManagedMachine: async (input, caller) => {
            account.assertCurrent();
            if (input.homeId !== account.serverIdentityId) targetUnavailable();
            const response = await account.request(managedMachineActionEndpointPathV1('machines.managed.get'), {
                method: 'POST', headers: { Authorization: `Bearer ${account.credentials.token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(input), ...(caller?.signal ? { signal: caller.signal } : {}),
            }, { includeAuth: false });
            account.assertCurrent();
            if (!response.ok) targetUnavailable();
            return unwrapManagedMachineReadV1(ManagedGetOutputV1Schema.parse(await response.json()));
        },
        readPresetOwner: async ({ homeId, presetId }, caller) => {
            account.assertCurrent();
            if (homeId !== account.serverIdentityId) targetUnavailable();
            const result = await createMachinePresetActionClient(account).execute('machines.presets.get', { homeId, id: presetId },
                caller?.signal ? { signal: caller.signal } : undefined);
            account.assertCurrent();
            if (result.kind === 'refused') targetUnavailable();
            return result.preset.owner;
        },
        pullRequests: {
            listLinks: async (sessionId, caller) => {
                const result = await current(() => executeDefaultActionInCapturedAccount(account, 'action.invoke', {
                    action: { pluginId: 'happier.channels', localId: SESSION_PULL_REQUEST_LINKS_ACTION_ID_V1 },
                    input: { sessionId },
                }, { ...caller, surface: caller?.surface ?? 'ui', defaultSessionId: sessionId }));
                if (!result.ok) targetUnavailable();
                const links = SessionPullRequestLinksResultV1Schema.safeParse(result.result);
                if (!links.success || links.data.sessionId !== sessionId) targetUnavailable();
                return [...links.data.pullRequestLinks];
            },
            attach: async ({ sessionId, pullRequest, automationId, triggerId, triggerRevision, triggerKind }, caller) => {
                const result = await invokePullRequestBinding({ kind: 'attach', sessionId, pullRequest,
                    target: { automationId, triggerId, triggerRevision, triggerKind, origin: 'automatic' } }, caller);
                if (result.kind !== 'attached') targetUnavailable();
            },
            removeTrigger: async (input, caller) => {
                const result = await invokePullRequestBinding({ kind: 'removeTrigger', ...input }, caller);
                if (result.kind !== 'removed') targetUnavailable();
            },
        },
        resolveRunSource: async (source, caller) => {
            account.assertCurrent();
            if (source.kind === 'workflow_run') {
                // The existing Account storage read authorizes the exact Run;
                // no private opening or lifecycle fact is invented by this adapter.
                const run = await readRunSummary(source.runId, caller?.signal);
                return { terminal: isTerminalAutomationRunStateV3(run.state) };
            } else {
                const result = await executeRelay({ actionId: 'execution.run.get', input: { runId: source.runId },
                    context: { ...caller, surface: caller?.surface ?? 'ui', serverId: account.serverId, runtimeAccountId: account.accountId,
                        ...(source.sessionId ? { defaultSessionId: source.sessionId } : {}),
                        externalActionTarget: { kind: 'machine', machineId: source.machineId } } });
                const failure = ActionExecuteFailureAnswerSchema.safeParse(result);
                if (failure.success) throw Object.assign(new Error(failure.data.error), { code: failure.data.errorCode });
                const run = ExecutionRunGetResponseAnswerSchema.safeParse(result);
                if (!run.success || run.data.run.runId !== source.runId) targetUnavailable();
                account.assertCurrent();
                return { terminal: isExecutionRunTerminalStatus(run.data.run.status) };
            }
        },
    });
    const readWorkflowFeatureAvailability = async () => {
        const [snapshot, settings] = await Promise.all([
            getServerFeaturesSnapshot({ serverId: account.serverId }),
            params.readAdmittedSettings ? params.readAdmittedSettings() : account.readSettings(),
        ]);
        account.assertCurrent();
        const decision = resolveRuntimeFeatureDecisionFromSnapshot({ featureId: 'workflows', settings, snapshot });
        if (decision?.state === 'unknown' && isServerFeaturesProbeRetryable(snapshot)) {
            throw Object.assign(new Error('storage_unavailable'), { code: 'storage_unavailable' });
        }
        return projectWorkflowHomeDisabledActionFailureV1(decision) ?? (decision?.state === 'enabled');
    };
    const executeAccount = createWorkflowActionExecutor({
        definitions, runs, triggers,
        isWorkflowFeatureEnabled: async () => {
            const availability = await readWorkflowFeatureAvailability();
            if (typeof availability !== 'boolean') throw createActionExecuteFailureError(availability);
            return availability;
        },
    });
    const unavailable = { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' } as const;
    const normalizeAccountCallerContext = (context: WorkflowActionExecuteArgs['context']) => {
        try { account.assertCurrent(); } catch { return null; }
        if (!areServerProfileIdentifiersEquivalent(context.serverId, account.serverId)
            || context.runtimeAccountId !== account.accountId) return null;
        return context.serverId === account.serverId ? context : { ...context, serverId: account.serverId };
    };
    const mountedScheduleFor = (args: WorkflowActionExecuteArgs) =>
        params.mountedWorkflowSchedule?.actionId === args.actionId && params.mountedWorkflowSchedule.signal === args.context.signal
            ? params.mountedWorkflowSchedule : undefined;
    const resolveExecutionPlacement = (args: WorkflowActionExecuteArgs) => {
        const restrictedResource = args.context.externalActionTarget && args.context.externalActionTarget.kind !== 'machine';
        const directMachineInvocationGet = args.actionId === 'workflow.run.invocations.get'
            && args.context.externalActionTarget?.kind === 'machine';
        const coordinatorRunId = args.actionId === WORKFLOW_RUN_EDIT_ACTION_ID_V1
            || args.actionId === WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1
            || (args.actionId === WORKFLOW_RUN_RESUME_ACTION_ID_V1 && args.input.mode === 'recover') ? args.input.runId : undefined;
        const machineOrHostOperation = args.actionId === WORKFLOW_RUN_START_ACTION_ID_V1
            || coordinatorRunId !== undefined
            || directMachineInvocationGet
            || (args.actionId === 'workflow.trigger.run_now' && isWorkflowTriggerAgentCallerV1(args.context))
            || (isWorkflowHostAdmittedChildActionIdV1(args.actionId) && args.context.authority !== 'present_user'
                && !mountedScheduleFor(args));
        return { accountOperation: ordinaryAccountCredential && !restrictedResource && !machineOrHostOperation, coordinatorRunId, directMachineInvocationGet };
    };
    // The one owner of a start's effective target: an omitted Project comes from the admitted origin
    // Session, resolved before review so the requester review, its confirmation and the relay share it.
    const resolveStartContext = async (args: WorkflowActionExecuteArgs<'workflow.run.start'>):
        Promise<WorkflowActionExecuteArgs['context'] | WorkflowActionFailureV1> => {
        const target = args.context.externalActionTarget;
        if (target && (target.kind !== 'machine' || target.project)) return args.context;
        const project = args.context.workflowStartProject ?? (ordinaryAccountCredential ? await resolveOriginSessionProject(args) : undefined);
        if (!project) return args.context;
        const projected = ExternalActionTargetV1Schema.safeParse({ ...(target ?? { kind: 'machine', machineId: project.machineId }), project });
        if (!projected.success) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
        return { ...args.context, externalActionTarget: projected.data };
    };
    const execute = async (rawArgs: WorkflowActionExecuteArgs,
        confirmation?: WorkflowStartConfirmation): ReturnType<WorkflowActionExecute> => {
        const context = normalizeAccountCallerContext(rawArgs.context);
        if (!context) return unavailable;
        const args = context === rawArgs.context ? rawArgs : { ...rawArgs, context };
        if ('admittedArtifactDeleteRevision' in args && args.admittedArtifactDeleteRevision) return executeAccount(args);
        const restrictedResource = args.context.externalActionTarget && args.context.externalActionTarget.kind !== 'machine';
        const savedOccurrence = args.actionId === 'workflow.trigger.run_now';
        const startingRun = args.actionId === WORKFLOW_RUN_START_ACTION_ID_V1;
        // The signed-in Account owns timer writes from its mounted App controls.
        // Agent and Workflow writes use the host's agent-start policy and materializer.
        let result: unknown;
        let capacityOriginSessionId: string | undefined;
        try {
            const { accountOperation, coordinatorRunId, directMachineInvocationGet } = resolveExecutionPlacement(args);
            // Account reads are admitted by the Workflow executor; ordinary Machine operations
            // consume the same UI policy before relaying. Scoped credentials keep host admission.
            if (ordinaryAccountCredential && !accountOperation) {
                const availability = await readWorkflowFeatureAvailability();
                if (availability !== true) return availability || unavailable;
            }
            let relayArgs = args;
            if (startingRun) {
                let startContext = await resolveStartContext(args);
                if ('ok' in startContext) return startContext;
                if (confirmation && !('formDisclosure' in confirmation)) {
                    startContext = bindPresentUserActionConfirmation(args.actionId, args.input, startContext, confirmation.reviewDigest);
                    if (startContext.presentUserConfirmation && confirmation.requesterDisclosure) startContext = { ...startContext,
                        presentUserConfirmation: { ...startContext.presentUserConfirmation, requesterDisclosure: confirmation.requesterDisclosure,
                            ...(confirmation.agreedWorkflowFiles ? { agreedWorkflowFiles: confirmation.agreedWorkflowFiles } : {}) } };
                }
                if (startContext !== args.context) relayArgs = { ...args, context: startContext };
            }
            const target = args.context.externalActionTarget;
            const editingCapacity = args.actionId === WORKFLOW_RUN_EDIT_ACTION_ID_V1;
            const retryingOriginalInput = args.actionId === WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1
                && args.input.input.kind === 'original' && params.retryRefusedMessage !== undefined
                && isPresentUserHostInvocation(args.context);
            let retryingOwnRun = false;
            if (ordinaryAccountCredential && !restrictedResource && coordinatorRunId !== undefined
                && (editingCapacity || target === undefined || retryingOriginalInput)) {
                // The retained Run binds its coordinator and lead on the same Account read.
                const run = await readRunSummary(coordinatorRunId, args.signal ?? args.context.signal);
                if (run.machineId === null || (target?.kind === 'machine' && target.machineId !== run.machineId)) {
                    targetUnavailable();
                }
                retryingOwnRun = retryingOriginalInput && run.ownerAccountId === account.accountId;
                if (editingCapacity) {
                    if (run.ownerAccountId !== account.accountId || !run.origin.originSessionId) targetUnavailable();
                    capacityOriginSessionId = run.origin.originSessionId;
                }
                if (target === undefined) relayArgs = { ...args, context: { ...args.context,
                    externalActionTarget: { kind: 'machine', machineId: run.machineId } } };
            }
            if (args.actionId === WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1 && retryingOwnRun && params.retryRefusedMessage) {
                const signal = args.signal ?? args.context.signal;
                const read = await execute({ actionId: 'workflow.run.invocations.get',
                    input: { runId: args.input.runId, invocationId: args.input.invocation.recordId },
                    context: relayArgs.context, signal });
                const invocation = WorkflowInvocationGetResultV1Schema.safeParse(read).data?.invocation;
                if (invocation?.index.id === args.input.invocation.recordId && invocation.index.lifecycle === 'failed'
                    && invocation.parentRevision === args.input.expectedRevision
                    && !invocation.progress.uncertainPriorEffects
                    && invocation.recoveryAvailability?.retry.kind === 'available'
                    && invocation.recoveryAvailability.retry.causalInvocationIds.length === args.input.causalInvocationIds.length
                    && invocation.recoveryAvailability.retry.causalInvocationIds.every((id, index) => id === args.input.causalInvocationIds[index])) {
                    const retained = readWorkflowRetainedRefusedMessage(invocation.progress, args.input.runId, invocation.index.id);
                    if (retained) {
                        const failure = await params.retryRefusedMessage(retained.sessionId, retained.localId, { ...args.context, signal });
                        if (failure) return failure;
                    }
                }
            }
            if (ordinaryAccountCredential && !restrictedResource && directMachineInvocationGet) {
                // Target Machine is already known: route directly to the Machine and fall back to Account
                // once only if the Machine is unreachable or returns a failure, avoiding readRunSummary and extra Account reads.
                let directSucceeded = false;
                try {
                    const observed = await executeRelay(relayArgs);
                    if (!ActionExecuteFailureAnswerSchema.safeParse(observed).success) {
                        result = observed;
                        directSucceeded = true;
                    }
                } catch (error) {
                    account.assertCurrent();
                    if ((args.signal ?? args.context.signal)?.aborted) throw error;
                }
                if (!directSucceeded) {
                    result = await executeAccount(args);
                }
            } else if (ordinaryAccountCredential && !restrictedResource && args.actionId === 'workflow.run.invocations.get') {
                // Resolve placement from one Account get upfront so interrupted Runs relay directly
                // to their Machine (0 Account invocations.get) and non-interrupted fallback reuses the snapshot.
                const callerSignal = args.signal ?? args.context.signal;
                const routedController = new AbortController();
                if (callerSignal?.aborted) routedController.abort(callerSignal.reason);
                const onCallerAbort = () => routedController.abort(callerSignal?.reason);
                callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
                const routedArgs: WorkflowActionExecuteArgs = {
                    ...args,
                    signal: routedController.signal,
                    context: { ...args.context, signal: routedController.signal },
                };
                const runId = args.input.runId;
                const requestHistory = borrowsRetainedRunKeys && canRequestWorkflowRunRetainedHistoryV1(args.context);
                const rawGetPromise = runStorage.execute({ operation: 'get', runId,
                    ...(requestHistory ? { retainedHistory: true } : {}) }, { signal: routedController.signal });
                prefetchedRunGets.set(routedController.signal, rawGetPromise);
                try {
                    let run: WorkflowRunSummaryV1 | undefined;
                    let historyOnly = false;
                    try {
                        const stored = await rawGetPromise;
                        if (requestHistory && stored && typeof stored === 'object' && 'keyCensus' in stored) {
                            const census = WorkflowRunRecipientCensusResponseV1Schema.safeParse(stored.keyCensus);
                            historyOnly = census.success && isRetainedWorkflowRunCensusV1(census.data);
                        }
                        const parsed = WorkflowRunSummaryV1Reader.safeParse(
                            stored && typeof stored === 'object' && 'run' in stored ? stored.run : undefined,
                        );
                        if (!parsed.success || parsed.data.id !== runId) targetUnavailable();
                        account.assertCurrent();
                        run = parsed.data;
                    } catch (error) {
                        account.assertCurrent();
                        if (routedController.signal.aborted
                            || (error instanceof AutomationApiError && (error.status === 401 || error.status === 403))) {
                            throw error;
                        }
                        prefetchedRunGets.delete(routedController.signal);
                    }
                    const target = args.context.externalActionTarget;
                    let relaySucceeded = false;
                    if (!historyOnly && run?.state === 'interrupted' && run.machineId !== null
                        && (!target || (target.kind === 'machine' && target.machineId === run.machineId))) {
                        try {
                            const observed = await executeRelay({
                                ...args,
                                context: {
                                    ...args.context,
                                    externalActionTarget: { kind: 'machine', machineId: run.machineId },
                                },
                            });
                            if (!ActionExecuteFailureAnswerSchema.safeParse(observed).success) {
                                result = observed;
                                relaySucceeded = true;
                            }
                        } catch (error) {
                            account.assertCurrent();
                            if (callerSignal?.aborted) throw error;
                        }
                    }
                    if (!relaySucceeded) {
                        result = await executeAccount(routedArgs);
                    }
                } finally {
                    prefetchedRunGets.delete(routedController.signal);
                    callerSignal?.removeEventListener('abort', onCallerAbort);
                }
            } else {
                const prepareSchedule = mountedScheduleFor(args)?.prepareSchedule;
                result = await (accountOperation
                    ? executeAccount(prepareSchedule ? { ...args, context: { ...args.context,
                        cloudSocialPost: { prepareSchedule },
                    } } : args) : executeRelay(confirmation && 'formDisclosure' in confirmation
                        ? { ...relayArgs, workflowRequesterDisclosure: confirmation.formDisclosure }
                        : relayArgs));
            }
        } catch (error) {
            try { account.assertCurrent(); } catch { return unavailable; }
            if (!startingRun) throw error;
            // Only the transport's explicit not-sent witness proves rejection.
            // A missing reply (including timeout) may follow committed admission.
            const code = readRpcRequestDisposition(error) === 'notSent'
                ? 'target_unavailable' : 'workflow_outcome_unresolved';
            return { ok: false, errorCode: code, error: code, failureCause: projectActionFailureCauseV1(error) };
        }
        try { account.assertCurrent(); } catch { return unavailable; }
        if (startingRun) {
            const actionFailure = ActionExecuteFailureAnswerSchema.safeParse(result);
            if (actionFailure.success && isActionOutcomeUnknownErrorCodeV1(actionFailure.data.errorCode)) {
                // HTTP issuance can settle as a typed unknown result as well as a
                // thrown transport error. Both retain the reviewed Run admission.
                const { details: _transportDetails, ...failure } = actionFailure.data;
                return { ...failure, errorCode: 'workflow_outcome_unresolved', error: 'workflow_outcome_unresolved' };
            }
            if (result && typeof result === 'object' && !Array.isArray(result)
                && 'ok' in result && (result as { ok?: unknown }).ok === true
                && 'result' in result) {
                const unwrapped = WorkflowActionOutputSchemasV1['workflow.run.start'].safeParse((result as { result: unknown }).result);
                if (unwrapped.success) return unwrapped.data as Awaited<ReturnType<WorkflowActionExecute>>;
            }
        }
        const failure = WorkflowActionFailureV1Schema.safeParse(result);
        if (failure.success) return failure.data;
        if (args.actionId === WORKFLOW_RUN_EDIT_ACTION_ID_V1 && capacityOriginSessionId) {
            const receipt = WorkflowActionOutputSchemasV1[WORKFLOW_RUN_EDIT_ACTION_ID_V1].safeParse(result);
            if (!receipt.success || receipt.data.originSessionId !== capacityOriginSessionId
                || receipt.data.runId !== args.input.runId || receipt.data.workCapacityShare !== args.input.workCapacityShare) {
                return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
            }
            return receipt.data;
        }
        if (savedOccurrence) {
            // Project only after the trigger owner has admitted and bound the exact receipt.
            // An addressed Home must not publish private content into another focused Account.
            const receipt = WorkflowActionOutputSchemasV1['workflow.trigger.run_now'].safeParse(result);
            if (receipt.success) {
                if (receipt.data.run.automationId !== args.input.automationId) return unavailable;
                const active = getActiveServerAccountScope();
                if (active?.accountId === account.accountId
                    && areServerProfileIdentifiersEquivalent(active.serverId, account.serverId)) {
                    storage.getState().upsertAutomationRun(receipt.data.run);
                }
                return receipt.data;
            }
            // Pending human approval is not an admission receipt; preserve its existing relay result.
        }
        if (args.actionId === 'workflow.run.cancel') {
            const control = WorkflowActionOutputSchemasV1['workflow.run.cancel'].safeParse(result);
            if (control.success && 'run' in control.data) publishCancelledRun(account, control.data.run);
        }
        return result as Awaited<ReturnType<WorkflowActionExecute>>;
    };
    const actorConsentChecks = createWorkflowActorConsentPortV1({ actions: triggers, accountId: account.accountId,
        resolveProject: async context => {
            const target = context.externalActionTarget;
            const sessionId = target?.kind === 'session' ? target.sessionId
                : context.actionCaller?.kind === 'session' ? context.actionCaller.sessionId : context.defaultSessionId;
            return sessionId ? (await resolveSession(sessionId, context)).project : undefined;
        },
    });
    const actionAutomationChecks: UiWorkflowAction['actionAutomationChecks'] = {
        ...actorConsentChecks,
        allowConsent: async args => {
            const context = normalizeAccountCallerContext(args.context);
            if (!context) throw createActionExecuteFailureError(unavailable);
            return actorConsentChecks.allowConsent({ ...args, context });
        },
        wait: async args => {
            if (!executeAccount.waitAutomaticCheck) targetUnavailable();
            return executeAccount.waitAutomaticCheck(args);
        },
        cancel: async args => {
            if (!executeAccount.cancelAutomaticCheck) targetUnavailable();
            await executeAccount.cancelAutomaticCheck(args);
        },
    };
    return Object.assign(execute, { actionAutomationChecks, readCheckHistory: runs.readCheckHistory, readCheckHistoryPage: runs.readCheckHistoryPage,
        openOwnActionTriggers: triggers.openOwnActionTriggers, turnOffPrivateProvisionWorkflows,
        reconcileWebhookEndpointPermissions: triggers.reconcileWebhookEndpointPermissions,
        prepareSessionInitialTriggers: async (input: Parameters<UiWorkflowAction['prepareSessionInitialTriggers']>[0], signal?: AbortSignal) => {
            account.assertCurrent();
            if (!ordinaryAccountCredential || !account.serverIdentityId) targetUnavailable();
            return triggers.prepareSessionInitialTriggers({ ...input, caller: {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: account.serverId, serverIdentityId: account.serverIdentityId,
                runtimeAccountId: account.accountId, signal,
            } });
        },
        resolveStartContext: async (rawArgs: WorkflowActionExecuteArgs<'workflow.run.start'>) => {
            const context = normalizeAccountCallerContext(rawArgs.context);
            const resolved = context ? await resolveStartContext({ ...rawArgs, context }) : context;
            // Only the target is decided here; the caller's own context passes through otherwise.
            if (!resolved || resolved === context) return rawArgs.context;
            return 'ok' in resolved ? resolved : { ...rawArgs.context, externalActionTarget: resolved.externalActionTarget };
        },
        prepareRunUpdateApproval: async (rawArgs: Parameters<UiWorkflowAction['prepareRunUpdateApproval']>[0]) => {
            const context = normalizeAccountCallerContext(rawArgs.context);
            if (!context || !ordinaryAccountCredential) return unavailable;
            return executeAccount.prepareRunUpdateApproval({ ...rawArgs, context });
        },
        checkRetryApproval: async (rawArgs: Parameters<UiWorkflowAction['checkRetryApproval']>[0]) => {
            const context = normalizeAccountCallerContext(rawArgs.context);
            if (!context || !ordinaryAccountCredential
                || (context.externalActionTarget && context.externalActionTarget.kind !== 'machine')) return unavailable;
            return executeAccount.checkRetryApproval({ ...rawArgs, context });
        },
        prepareTriggerMutation: async (rawArgs: Parameters<NonNullable<WorkflowActionExecute['prepareTriggerMutation']>>[0]) => {
            const context = normalizeAccountCallerContext(rawArgs.context);
            if (!context) return unavailable;
            // Relayed work is prepared by its receiving executor, which owns that invocation's row.
            if (!resolveExecutionPlacement(rawArgs).accountOperation) return null;
            return executeAccount.prepareTriggerMutation({ ...rawArgs, context });
        },
    });
}

/**
 * A committed cancel reaches readers the same way occurrence controls do: pre-cancel
 * Automation read acquisitions are superseded, and the bounded Run projection that
 * occurrence surfaces read carries the returned lifecycle facts. Approval replay runs
 * through this same owner.
 */
function publishCancelledRun(account: LazyActionAccountContext, run: WorkflowRunSummaryV1): void {
    invalidateAutomationReadAcquisitions(account);
    if (!areServerAccountScopesEqual(account.accountLifetime.scope, getActiveServerAccountScope())) return;
    const stored = storage.getState().workflowRunsById[workflowRunStoreKey(run.id)]?.automation;
    const state = AutomationRunStateV3Schema.safeParse(run.state);
    if (!stored || !state.success || stored.revision >= run.revision) return;
    const finishedAt = run.finishedAt === null ? null : Date.parse(run.finishedAt);
    const updatedAt = Date.parse(run.updatedAt);
    storage.getState().upsertAutomationRun({
        ...stored,
        state: state.data,
        revision: run.revision,
        finishedAt: finishedAt !== null && Number.isFinite(finishedAt) ? finishedAt : stored.finishedAt,
        updatedAt: Number.isFinite(updatedAt) ? Math.max(updatedAt, stored.updatedAt) : stored.updatedAt,
    });
}
