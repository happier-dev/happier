import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps, ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol';
import { ActionExecuteFailureSchema, createActionExecuteFailureError, projectActionFailureCauseV1, readActionErrorCodeV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { completeSpawnActionResult, normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { isManagedPresetAcquireInputV1, ManagedAcquireInputV1Schema, ManagedCredentialInstallInputV1Schema, ManagedMachineActionOutputSchemasV1, ManagedGetOutputV1Schema, type ManagedAcquireInputV1, type ManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { projectNativeJsonValueForTransport, sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { resolveAccountExecutionRuntime, type AccountExecutionRuntime } from '@/plugins/runtime/accountExecutionRuntime';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveSessionSpawnIsolation } from '@/session/creation/resolveSessionSpawnManagedDefaults';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { isSessionPresetMadeByHomeV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { openManagedMachineRead, readManagedMachine } from '@/machines/managed/readManagedMachine';
import type { SessionSpawnNewTargetedAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { SessionProjectFilesV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import { bindManagedAgentStartV1, readManagedAcquireSessionStartV1 } from '@happier-dev/protocol/machines/managed/agentStartV1';
import type { SessionSpawnNewInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { projectManagedWorkflowGuestProjectV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { ManagedMachineFullV1, ManagedMachineV1, ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedPolicyPurposeV1Schema, type ManagedPendingAcquisitionWakeV1, type ManagedPolicyPurposeV1 } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import type { ApiMachineClient } from '@/api/apiMachine';
import { readTriggerPresetV1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isManagedWakeStartedForRequesterActionId } from '@happier-dev/protocol/actions/agentStartActions';
import { logger } from '@/ui/logger';
import { MACHINE_PRESET_PREPARE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/machinePresetActionIdsV1';
import { ManagedMachineControllerError, ManagedRetentionWaitSuperseded } from '@/machines/managed/controllerErrors';
import { MANAGED_MACHINE_POLICY_RETENTION_SATISFIED_ABORT } from '@/machines/managed/managedRetentionPolicy';
import { canManagedControllerAcquirePresetForRequesterV1, ManagedIntentResultSchema, type ManagedPresetAcquisitionWakeV1, type ManagedWakeTargetV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { waitForObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { ManagedMachineOperationSettlementContext } from '@/machines/managed/managedIntentReconciler';

import { projectExternalActionIssuerFailure } from '@/api/externalActionIssuerRefusal';
import { prepareInstalledWorkflowActionAuthorizationResult } from '@/api/installedWorkflowActionAuthorization';
import type { ExternalActionMachineRequestSigningKey } from '@/api/externalActionExecutionAuthorization';
import { isMachineCliSignIn, type StoredCredentials } from '@/persistence';
import type { CurrentMachineExecutionOriginContext } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { resolveCurrentCliHomeTarget } from '@/server/homeTarget';
import type { ManagedProviderOperationAuthority } from '../connectedServices/purposeBindings/managedProviderOperationAuthority';
import type { ConnectedAccountPurposeBindingOwner } from '../connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { readAccountIdFromToken, readCredentialEpochFromToken } from '@/cloud/decodeJwtPayload';
import type { RecordedApprovalExecutionObservationArgs } from '@/session/actions/createCliActionExecutorHarness';
import type { PrepareExternalActionRequesterAccountContext } from '../externalActions/executeExternalAction';
import type { RuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import type { ManagedGuestLocalStop } from '@/machines/managed/managedRetentionPolicy';
import type { AcquireSessionIsolationSandbox } from '@/session/actions/cliActionDeps/types';
import { ManagedAcceptedV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1, MANAGED_AGENT_START_PHASE_V1, MANAGED_HTTP_EFFECT_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SESSION_MANAGED_TARGET_BUSY_CODE } from '@happier-dev/protocol/spawnSession';
import { invokeHostReviewedChildV1, isHostAdmittedReviewedChildPolicyV1, readHostReviewedChildOperationV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { managedCreationAcquisition, readManagedCreationContinuationResultPort,
    type ManagedCreationAcquisitionOptions, type ManagedCreationAcquisitionContext } from '@/machines/managed/creationContinuation';
import { prepareMachinePresetOnHost } from './machinePresetPreparation';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ManagedNativeFailureDetailsV1Schema, readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { WorkflowRunStartResultV1Schema, type WorkflowRunStartRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { ManagedCreationContinuationResult } from '../actionOperations/actionOperationTypes';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

/**
 * Whose Preset an encrypted Account's automatic start may use, decided before any computer is acquired.
 * A Run's own Trigger says it. A webhook delivery has no Trigger, so only the person's own Preset counts.
 */
async function readExpectedPresetOwner(input: Readonly<{
    wake: ManagedPresetAcquisitionWakeV1;
    accountId: string;
    credentials: StoredCredentials;
    serverBaseUrl: string;
    signal: AbortSignal;
}>) {
    const { isAvailableE2eeAutomationAccountEncryptionV1, resolveAutomationWorkerAccountEncryption } =
        await import('@/plugins/runtime/automations/automationAccountCurrentness');
    const encryption = await resolveAutomationWorkerAccountEncryption({ token: input.credentials.token,
        credentials: input.credentials, serverBaseUrl: input.serverBaseUrl, signal: input.signal });
    if (encryption.kind !== 'available') throw new ManagedMachineControllerError('credential_unavailable');
    if (!isAvailableE2eeAutomationAccountEncryptionV1(encryption)) return undefined;
    const { createAutomationStoredContentReader } = await import('@/daemon/workflows/openAutomationStoredContent');
    const reader = createAutomationStoredContentReader(encryption, input.signal);
    try {
        const { definitionEnvelope } = input.wake;
        const chosen = readTriggerPresetV1(definitionEnvelope === undefined ? null
            : await reader.open(definitionEnvelope, 'automation_template_payload'), input.wake);
        if (chosen.kind !== 'available') throw new ManagedMachineControllerError(chosen.code);
        return chosen.expectedOwner;
    } finally {
        reader.dispose();
    }
}

/** The incumbent daemon factory binds the current controller to its driver. */
type ManagedMachineActionAdapterParams = Readonly<{
    credentials: StoredCredentials;
    /** Installed native custody is separate from an admitted foreign requester's policy/Ask. */
    controllerCredentials?: StoredCredentials;
    preparationShutdownSignal?: AbortSignal;
    machineId: string;
    serverBaseUrl: string;
    serverId: string;
    readGuestHomeHostIdentity?: import('@/machines/managed/acquire').ManagedMachineAcquisitionDriverInput['readGuestHomeHostIdentity'];
    executeSessionStart?: (input: SessionSpawnNewTargetedAuthoringInputV2, context: ActionExecutorContext, machine: ManagedMachineV1,
        creationTag?: import('@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1').SessionCreationTagV1,
        approvedAsk?: NonNullable<ActionExecutorContext['externalRequesterPolicy']>['approvedAsk']) => Promise<ActionExecuteResult>;
    executeWorkflowStart?: (input: WorkflowRunStartRequestV1, project: WorkflowProjectTargetV1,
        context: ActionExecutorContext, machine: ManagedMachineV1) => Promise<ActionExecuteResult>;
    executeEnvironmentSetup?: (machine: ManagedMachineFullV1, context: ActionExecutorContext, isCurrent: () => Promise<boolean>) => Promise<ActionExecuteResult>;
    subscribeEnvironmentSetupChanges?: (context: ActionExecutorContext, callbacks: Readonly<{ onChange(): void; onError(error: unknown): void }>) => Promise<{ dispose(): void | Promise<void> }>;
    observeRecordedApprovalExecution?: (args: RecordedApprovalExecutionObservationArgs) => Promise<ActionExecuteResult>;
    preflightSessionStart?: (context: ActionExecutorContext) => Promise<boolean>;
    resolveCurrentMachineExecutionOriginContext?: (signal?: AbortSignal) => Promise<CurrentMachineExecutionOriginContext | null>;
    installationIdentity: Readonly<{ installationId: string; privateKey: ExternalActionMachineRequestSigningKey }> | null;
    managedProviderOperationAuthority?: ManagedProviderOperationAuthority;
    executeTeamCredentialBrokerAction?: Parameters<typeof resolveAccountExecutionRuntime>[0]['executeTeamCredentialBrokerAction'];
    managedGuestLocalStop?: ManagedGuestLocalStop;
    observeActionExecution?: ApiMachineClient['observeActionExecution'];
    waitForActionOperationCompletion?: ApiMachineClient['waitForActionOperationCompletion'];
    findActionOperationByRequestIdentity?: ApiMachineClient['findActionOperationByRequestIdentity'];
    readTargetCurrent?: Parameters<typeof import('@/machines/managed/acquire').createManagedMachineAcquisitionDriver>[0]['readTargetCurrent'];
    readPolicyCurrent?: (managedId: string, signal?: AbortSignal) => Promise<ManagedMachineV1 | null>;
    prepareTeamCredentialNativeSource?: RuntimeProviderModelManagementServices['prepareTeamCredentialNativeSource'];
    subscribeManagedMachineChanges?: ApiMachineClient['onManagedMachinePolicyInvalidated'];
    onSessionTargetNativeAbsent?: (input: Readonly<{ sessionId: string; managedId: string }>) => Promise<void>;
    executeManagedPolicyAction?: <Machine extends ManagedMachineReadSnapshotV1>(machine: Machine, context: ActionExecutorContext,
        runApproved: (context: ActionExecutorContext) => Promise<Machine>, purpose: ManagedPolicyPurposeV1,
        actionOrigin?: ExternalActionExecutionAuthorizationV1, reviewedMachineRead?: ManagedMachineReadV1, cause?: import('@/machines/managed/acquire').ManagedPolicyStartCause) => Promise<Machine>;
    prepareRequesterAccountContext?: PrepareExternalActionRequesterAccountContext;
    acquireRuntimeRegistryLease(): Promise<PluginRuntimeRegistryLease>;
}>;

export type ManagedMachinePolicyRequest = Readonly<{ machine: ManagedMachineV1; purpose: ManagedPolicyPurposeV1; signal?: AbortSignal; actionOrigin?: ExternalActionExecutionAuthorizationV1;
    retentionRequestId?: string; retentionContinuationRequestId?: string; response?: 'admission' }>;

type TargetHolderPlacements = NonNullable<Parameters<typeof import('@/machines/managed/acquire').createManagedMachineAcquisitionDriver>[1]>;

async function withBoundDriver<T>(params: ManagedMachineActionAdapterParams, signal: AbortSignal | undefined,
    execute: (driver: ReturnType<typeof import('@/machines/managed/acquire').createManagedMachineAcquisitionDriver>,
        controllerCredentials: StoredCredentials, host: Readonly<{ homeId: string; installationId: string;
            registry: PluginRuntimeRegistryLease['registry']; isCurrent(): boolean;
            readCredentialConfigurationRevision: ConnectedAccountPurposeBindingOwner['readCredentialConfigurationRevision'] }>) => Promise<T>,
    holderPlacements?: TargetHolderPlacements): Promise<T> {
        if (!params.managedProviderOperationAuthority) {
            throw new ManagedMachineControllerError('admission_unavailable');
        }
        const origin = await params.resolveCurrentMachineExecutionOriginContext?.(signal);
        if (!origin || origin.machineId !== params.machineId || !params.installationIdentity) {
            throw new ManagedMachineControllerError('controller_unavailable');
        }
        const homeTarget = await resolveCurrentCliHomeTarget();
        if (homeTarget.homeServerIdentityId !== origin.serverIdentityId) {
            throw new ManagedMachineControllerError('controller_unavailable');
        }
        const lease = await params.acquireRuntimeRegistryLease();
        let accountRuntime: Promise<AccountExecutionRuntime> | undefined;
        let current = true;
        try {
            const { createManagedMachineAcquisitionDriver } = await import('@/machines/managed/acquire');
            const controllerCredentials = params.controllerCredentials ?? params.credentials;
            const isCurrent = () => current && !signal?.aborted;
            const resolveAccountRuntime = async () => {
                accountRuntime ??= runWithServerHttpBaseUrl(params.serverBaseUrl, async () => {
                    await ensureCliActionPolicySettings(controllerCredentials, params.serverBaseUrl);
                    const snapshot = getActiveAccountSettingsSnapshot();
                    if (!snapshot) throw new ManagedMachineControllerError('credential_unavailable');
                    const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
                    const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({
                        credentials: controllerCredentials, snapshot, serverHttpBaseUrl: params.serverBaseUrl,
                        isCurrent: async () => isCurrent() && lifetime === getActiveAccountSettingsSnapshotLifetimeToken(),
                    });
                    return await resolveAccountExecutionRuntime({ signal,
                        executeTeamCredentialBrokerAction: params.executeTeamCredentialBrokerAction,
                        credentialRuntimeRegistry: lease.registry,
                        accountExecution: { credentials: controllerCredentials, serverUrl: params.serverBaseUrl,
                            serverId: params.serverId, serverIdentityId: origin.serverIdentityId,
                            machineId: params.machineId, explicitMachineId: params.machineId,
                            savedSecretOperationContext, isCurrent,
                        } });
                });
                const runtime = await accountRuntime;
                if (!runtime.purposeRuntime) throw new ManagedMachineControllerError('credential_unavailable');
                return { runtimeRegistry: runtime.registry,
                    readCredentialConfigurationRevision: runtime.purposeRuntime.purposes.readCredentialConfigurationRevision,
                    managedProviderOperationAuthority:
                    params.managedProviderOperationAuthority!.forPurposeBindingOwner(runtime.purposeRuntime.purposes) };
            };
            const readCredentialConfigurationRevision: ConnectedAccountPurposeBindingOwner['readCredentialConfigurationRevision'] =
                async (account, signal) => (await resolveAccountRuntime()).readCredentialConfigurationRevision(account, signal);
            return await execute(createManagedMachineAcquisitionDriver({
                token: controllerCredentials.token, serverUrl: params.serverBaseUrl,
                homeId: origin.serverIdentityId,
                controller: { machineId: params.machineId, installationId: params.installationIdentity.installationId },
                runtimeRegistry: lease.registry,
                resolveAccountRuntime,
                readCredentialConfigurationRevision,
                installationIdentity: params.installationIdentity,
                externalActionMachineRequestPrivateKey: params.installationIdentity.privateKey,
                managedProviderOperationAuthority: params.managedProviderOperationAuthority,
                ...(params.managedGuestLocalStop ? { managedGuestLocalStop: params.managedGuestLocalStop } : {}),
                credentials: controllerCredentials,
                observeRecordedApprovalExecution: params.observeRecordedApprovalExecution,
                preparationShutdownSignal: params.preparationShutdownSignal,
                ...(params.waitForActionOperationCompletion ? { waitForActionOperationCompletion: params.waitForActionOperationCompletion } : {}),
                homeTarget,
                readGuestHomeHostIdentity: params.readGuestHomeHostIdentity,
                ...(params.readPolicyCurrent ? { readPolicyCurrent: params.readPolicyCurrent } : {}),
                ...(params.readTargetCurrent ? { readTargetCurrent: params.readTargetCurrent } : {}),
                ...(params.prepareTeamCredentialNativeSource ? { prepareTeamCredentialNativeSource: params.prepareTeamCredentialNativeSource } : {}),
                ...(params.subscribeManagedMachineChanges ? { subscribeManagedMachineChanges: params.subscribeManagedMachineChanges } : {}),
            }, holderPlacements), controllerCredentials, { homeId: origin.serverIdentityId, installationId: params.installationIdentity.installationId,
                // Finite Prepare retains this registry until its owned cleanup
                // settles; the operation signal separately stops new work.
                registry: lease.registry, isCurrent: () => current, readCredentialConfigurationRevision });
        } finally {
            current = false;
            try {
                if (accountRuntime) await accountRuntime.then(runtime => runtime.registry.dispose(), () => {});
            } catch {
                try { logger.warnLocalFile('[managed] Failed to dispose the bound Account runtime'); }
                catch { /* Logging cannot replace the Action result. */ }
            } finally {
                await lease.release();
            }
        }
}

/** Explicit callers and automatic host policy work consume the same bound native owner. */
// Factories are also created by finite execution paths. The live resource
// writer therefore belongs to this module, not an individual adapter instance.
// Entries contain only joined work, never desired policy or replay authority.
const nativeCredentialWrites = new Map<string, Promise<void>>();

async function serializeNativeCredentialWrite<T>(homeId: string, managedId: string, signal: AbortSignal | undefined,
    execute: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([homeId, managedId]);
    const previous = nativeCredentialWrites.get(key) ?? Promise.resolve();
    const result = previous.then(async () => { signal?.throwIfAborted(); return execute(); });
    const settled = result.then(() => {}, () => {});
    nativeCredentialWrites.set(key, settled);
    try { return await result; }
    finally { if (nativeCredentialWrites.get(key) === settled) nativeCredentialWrites.delete(key); }
}

/**
 * Another person's terminal, Run or new Session that came without their sign-in. This computer then asks Home under its own Account, and
 * Home decides from the verified request: start by itself, or ask this computer's owner first.
 */
function startsWithoutRequesterSignIn(actionOrigin: ExternalActionExecutionAuthorizationV1): boolean {
    return actionOrigin.managedFiniteWake?.requesterAccountContext === undefined
        && isManagedWakeStartedForRequesterActionId(actionOrigin.binding.actionId);
}

export function createDaemonManagedMachineActionAdapter(params: ManagedMachineActionAdapterParams) {
    const ownAccountId = () => readAccountIdFromToken(params.credentials.token);
    // Both target opens use fresh bound drivers. The adapter carries only
    // verified placement facts across that boundary.
    const holderPlacements: TargetHolderPlacements = new Map();
    const executeNativeActionNow: NonNullable<ActionExecutorDeps['managedMachineAction']> = async ({ actionId, input, context, signal }) => {
        // The Home asks this Machine to read without an accepted request behind it; only an effect needs that request's id.
        const requestId = context.actionRequestId ?? (getActionSpec(actionId).sideEffectClass === 'read' ? randomUUID() : undefined);
        if (!requestId) throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
        // This identity is stamped by the accepted in-process FIN invocation;
        // the public Action/RPC payload cannot supply it. Home independently
        // checks the signed installation's persisted Run assignment and cause.
        const runId = context.executionRunWorkflowRunId;
        // Preflight reads retain the invoking Action's context; they do not
        // become separately authorized Workflow effects.
        if (runId && getActionSpec(actionId).sideEffectClass !== 'read' && !context.externalActionExecutionAuthorization) {
            const installation = params.installationIdentity;
            const origin = await params.resolveCurrentMachineExecutionOriginContext?.(signal);
            if (!installation || !origin || origin.machineId !== params.machineId) {
                throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
            }
            const target = { kind: 'machine' as const, machineId: params.machineId };
            const issued = await prepareInstalledWorkflowActionAuthorizationResult({ actionId, input, context: { ...context, ...(signal ? { signal } : {}) }, target,
                machineId: params.machineId, credentials: params.credentials, serverId: params.serverId, serverIdentityId: origin.serverIdentityId,
                serverHttpBaseUrl: params.serverBaseUrl, installationId: installation.installationId, privateKey: installation.privateKey,
            });
            if (!issued) throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
            if ('ok' in issued) return projectExternalActionIssuerFailure(issued, 'admission_unavailable');
            context = { ...context, externalActionExecutionAuthorization: issued.authorization,
                originalActionEnvelope: issued.envelope, externalActionTarget: target };
        }
        const agentStart = actionId === 'machines.managed.acquire' ? readManagedAcquireSessionStartV1(ManagedAcquireInputV1Schema.parse(input).agentStart) : undefined;
        const isolation = (context as ManagedCreationAcquisitionContext)[managedCreationAcquisition];
        if (isolation && (actionId !== MANAGED_ACQUIRE_ACTION_ID_V1
            || !sameStrictJsonValue(isolation.input, input)
            || !isHostAdmittedReviewedChildPolicyV1(readHostReviewedChildOperationV1(context, actionId, input), actionId, input))) {
            throw new ManagedMachineControllerError('admission_unavailable');
        }
        const isolationOptions = isolation?.take(context);
        const executeSessionStart = params.executeSessionStart;
        if ((agentStart || isolationOptions?.sessionPresetPlacement?.placement.kind === 'remote')
            && (!executeSessionStart || !context.operationOwnerUpdate
                || (context.externalActionCredential && !context.externalActionExecutionAuthorization)
                || (context.externalActionExecutionAuthorization && context.actionCaller?.kind === 'session' && !params.observeRecordedApprovalExecution)
                || (context.externalActionExecutionAuthorization && (!params.preflightSessionStart
                    || !await params.preflightSessionStart({ ...context, actionRequestId: isolationOptions?.requestId ?? context.actionRequestId }))))) {
            throw new ManagedMachineControllerError('admission_unavailable');
        }
        const result = await withBoundDriver(params, signal, async (driver, controllerCredentials) => await driver.execute(actionId, input, { requestId, context, signal,
                ...isolationOptions,
                ...(params.subscribeEnvironmentSetupChanges ? { subscribeEnvironmentSetupChanges: callbacks => params.subscribeEnvironmentSetupChanges!(context, callbacks) } : {}),
                ...(params.executeEnvironmentSetup ? { runEnvironmentSetup: async ({ machine, context: admittedContext, isCurrent }) => {
                    if (!machine.enrolledMachineId || !machine.preset) throw Object.assign(new Error('intent_changed'), { code: 'intent_changed' });
                    const setup = await params.executeEnvironmentSetup!(machine, context, isCurrent);
                    if (!setup.ok) throw ManagedMachineControllerError.fromActionFailure(setup, 'machines.setup.apply');
                    const read = ManagedGetOutputV1Schema.parse(await driver.execute('machines.managed.get',
                        { homeId: machine.homeId, managedId: machine.id }, { requestId, context: admittedContext, signal }));
                    return await openManagedMachineRead({ credentials: controllerCredentials, serverHttpBaseUrl: params.serverBaseUrl,
                        read, ...(signal ? { signal } : {}) });
                } } : {}),
                ...(agentStart && executeSessionStart ? { runAgentStart: async ({ machine, projectFiles }) => {
                    if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
                    if (!machine.enrolledMachineId) {
                        throw Object.assign(new Error('intent_changed'), { code: 'intent_changed' });
                    }
                    // The machine joined. What still runs, and can still be refused, is only its Session. Dropping this
                    // request would not take back a Session the machine already started, so from here the Start is read out.
                    context.operationOwnerUpdate?.update({ cancellation: 'unsupported',
                        progress: { phase: MANAGED_AGENT_START_PHASE_V1, label: 'Starting Session' } });
                    const result = await executeSessionStart(bindManagedAgentStartV1(agentStart, {
                        executionTarget: { serverId: params.serverId, machineId: machine.enrolledMachineId },
                        managedCreation: { homeId: machine.homeId, managedId: machine.id, controller: machine.controller },
                        ...(projectFiles ? { projectFiles } : {}),
                    }), context, machine);
                    const completed = result.ok ? completeSpawnActionResult(result.result) : result;
                    if (!completed.ok) {
                        const refusal = SessionSpawnNewActionResultV1Schema.safeParse(completed.details);
                        // Keep the enrolled target used by the existing Agent setup recovery.
                        const details = refusal.success && refusal.data.type === 'error' && 'agentId' in refusal.data
                            && typeof refusal.data.agentId === 'string'
                            ? { kind: 'managedAgentStart' as const, machineId: machine.enrolledMachineId, agentId: refusal.data.agentId,
                                failure: refusal.data }
                            : completed.details;
                        throw ManagedMachineControllerError.fromActionFailure({ ...completed, details }, 'session.spawn_new');
                    }
                    const spawn = SessionSpawnNewActionResultV1Schema.safeParse(completed.result);
                    if (!spawn.success) throw Object.assign(new Error('invalid_action_output'), { code: 'invalid_action_output' });
                    if (spawn.success && spawn.data.type === 'pending') {
                        if (!context.operationOwnerUpdate) throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
                        context.operationOwnerUpdate.update({ observation: { kind: 'outcome_uncertain', code: 'outcome_uncertain' } });
                    } else if (spawn.success && spawn.data.type === 'success') {
                        context.operationOwnerUpdate?.update({ observation: null,
                            domainRef: { kind: 'managedMachine', id: machine.id, controller: machine.controller,
                                resource: machine.resource, childSessionId: spawn.data.sessionId,
                                ...('agentUpdate' in spawn.data && spawn.data.agentUpdate ? { agentUpdate: spawn.data.agentUpdate } : {}) },
                        });
                    }
                } } : {}),
            }));
        return result;
    };
    const executeNativeAction: NonNullable<ActionExecutorDeps['managedMachineAction']> = async request => {
        if (request.actionId === MANAGED_ACQUIRE_ACTION_ID_V1) {
            const requestId = request.context.actionRequestId;
            const logRefusal = (failure: ActionExecuteFailure) => {
                if (!requestId) return;
                try {
                    const cause = failure.failureCause ?? projectActionFailureCauseV1(failure, MANAGED_ACQUIRE_ACTION_ID_V1);
                    const details = ManagedNativeFailureDetailsV1Schema.safeParse(failure.details);
                    const native = details.success ? details.data.nativeCause : undefined;
                    // Keep the native classification without stderr, schema paths or the raw exception.
                    const nativeCause = !native ? undefined : 'localCause' in native
                        ? { localCause: native.localCause,
                            ...('command' in native ? { command: native.command, exitCode: native.exitCode } : {}) }
                        : 'httpStatusClass' in native ? { httpStatusClass: native.httpStatusClass, code: native.code } : native;
                    logger.warnLocalFile('[managed-acquire.refused]', {
                        requestId, code: readActionErrorCodeV1({ code: failure.errorCode }) ?? 'action_failed', cause,
                        ...(nativeCause ? { nativeCause } : {}),
                    });
                } catch { /* Logging cannot replace the acquisition result. */ }
            };
            let result;
            try {
                result = await executeNativeActionNow(request);
            } catch (error) {
                if (error instanceof ManagedMachineControllerError) {
                    const failure = error.toActionFailure(MANAGED_ACQUIRE_ACTION_ID_V1);
                    logRefusal(failure);
                    throw createActionExecuteFailureError(failure, requestId ?? undefined);
                }
                logRefusal({ ok: false, ...normalizeActionExecutorThrownError(error, MANAGED_ACQUIRE_ACTION_ID_V1) });
                throw error;
            }
            const failure = ActionExecuteFailureSchema.safeParse(result);
            if (failure.success) logRefusal(failure.data);
            return result;
        }
        if (request.actionId !== MANAGED_HTTP_EFFECT_ACTION_IDS_V1.credentialInstall[0]) return executeNativeActionNow(request);
        const input = ManagedCredentialInstallInputV1Schema.parse(request.input);
        return serializeNativeCredentialWrite(input.homeId, input.managedId, request.signal,
            () => executeNativeActionNow(request));
    };
    const actionAdapter: NonNullable<ActionExecutorDeps['managedMachineAction']> = async request => {
        const { actionId, input, context, signal } = request;
        const runId = context.executionRunWorkflowRunId;
        const observe = params.observeActionExecution;
        const settlementContext: ManagedMachineOperationSettlementContext = context;
        const observesNativeSettlement = actionId === 'machines.managed.inspect' && observe
            && !settlementContext.settleManagedNativeOperation;
        // Detached Ask replay has no live parent's ports. Bind once through the
        // existing operation owner. Inspect binds only its private settlement
        // port; it remains read-only and creates no operation of its own.
        if (!context.operationAcceptance && (observesNativeSettlement || (getActionSpec(actionId).operation && (runId || observe)))) {
            if (!context.actionRequestId || !observe) throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
            const creationContinuationResult = readManagedCreationContinuationResultPort(context);
            const observed = await observe({ actionId, input, actionRequestId: context.actionRequestId,
                ...(creationContinuationResult ? { creationContinuationResult } : {}),
                execute: async operation => {
                    if (runId && actionId !== 'machines.managed.inspect' && !operation.operationAcceptance) throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
                    // A detached Ask replay is only the admission carrier. Once
                    // the durable operation owns the accepted effect, ending the
                    // approving HTTP request must not cancel native dispatch.
                    // Explicit operation cancellation remains authoritative.
                    const lifetime = actionId === 'machines.managed.inspect' ? signal ?? operation.signal : operation.signal;
                    // The driver retains all native admission requirements,
                    // including acceptance for acquisition and lifecycle effects.
                    const result = await executeNativeAction({ ...request, context: { ...context, ...operation, signal: lifetime }, signal: lifetime });
                    const failure = ActionExecuteFailureSchema.safeParse(result);
                    return failure.success ? failure.data : { ok: true, result };
                } });
            return observed.ok ? observed.result : observed;
        }
        return await executeNativeAction(request);
    };
    return Object.assign(actionAdapter, {
        preparePreset: (async request => {
            const shutdown = params.preparationShutdownSignal;
            const signal = shutdown && request.signal ? AbortSignal.any([shutdown, request.signal]) : shutdown ?? request.signal;
            try {
                return await withBoundDriver(params, signal, async (_driver, _credentials, host) =>
                    await prepareMachinePresetOnHost({ ...request, signal, context: { ...request.context, signal } },
                        { ...host, machineId: params.machineId, serverBaseUrl: params.serverBaseUrl, daemonShutdownSignal: shutdown }));
            } catch (error) {
                // The generic executor hides a thrown error's code; this owner's typed failure keeps it, as its siblings do.
                if (error instanceof ManagedMachineControllerError) return error.toActionFailure(MACHINE_PRESET_PREPARE_ACTION_ID_V1);
                throw error;
            }
        }) satisfies NonNullable<ActionExecutorDeps['machinePresetPrepare']>,
        acquireRunSandbox: (request: Readonly<{ runId: string; managedCreationId?: string; requesterToken: string; signal?: AbortSignal;
            selection: import('../workflows/production').OpenWorkflowRunSandboxRequest['selection'];
            prepareProjectFiles?: (presetFiles?: SessionProjectFilesV1) => Promise<void>;
            readMachineMetadata: () => unknown;
        }>) => withBoundDriver(params, request.signal, async (driver, credentials, host) => {
            const workflow = { requestId: request.runId, workflowRequesterToken: request.requesterToken,
                acquisitionMode: 'resource-bound' as const, signal: request.signal };
            if (request.managedCreationId) {
                await driver.recoverRunSandbox(request.managedCreationId, workflow);
                return request.managedCreationId;
            }
            const isolation = resolveSessionSpawnIsolation({}, request.readMachineMetadata(), undefined, {
                kind: 'machine', target: { serverId: params.serverId, machineId: params.machineId },
                configuredSandbox: request.selection,
            });
            if (isolation?.choice.kind !== 'sandbox' || !isolation.configuredSandbox) {
                throw new Error('Configured Run Sandbox did not resolve to a Sandbox');
            }
            const controller = { machineId: params.machineId, installationId: host.installationId };
            const { readManagedAcquirePreset } = await import('@/machines/managed/acquire');
            const configuredPreset = await readManagedAcquirePreset({ serverUrl: params.serverBaseUrl, credentials },
                { homeId: host.homeId, id: isolation.configuredSandbox.presetId }, request.signal);
            const result = await driver.executeNow(MANAGED_ACQUIRE_ACTION_ID_V1, {
                selection: { kind: 'preset', homeId: host.homeId, id: configuredPreset.id, revision: configuredPreset.revision }, controller,
                retention: { kind: 'until-delete' },
                ...(isolation.choice.lifecycle === 'fresh' ? { creationScopeRetention: { effect: 'delete' } } : {}),
            }, { ...workflow, expectedProvisioner: isolation.configuredSandbox.provisioner, configuredPreset,
                ...(request.prepareProjectFiles ? { onLocalSessionPlacement: (_placement, projectFiles) =>
                    request.prepareProjectFiles!(projectFiles) } : {}),
            });
            return ManagedAcceptedV1Schema.parse(result).managedId;
        }),
        acquireSessionIsolationSandbox: Object.assign((async request => {
            const origin = await params.resolveCurrentMachineExecutionOriginContext?.(request.signal);
            if (!origin || !params.installationIdentity) throw new ManagedMachineControllerError('controller_unavailable');
            const homeId = origin.serverIdentityId;
            const controller = { machineId: params.machineId, installationId: params.installationIdentity.installationId };
            const configured = 'configuredSandbox' in request ? request : undefined;
            let acquisition: ManagedAcquireInputV1;
            let configuredPreset: ManagedCreationAcquisitionOptions['configuredPreset'];
            if ('acquisition' in request) acquisition = ManagedAcquireInputV1Schema.parse(request.acquisition);
            else {
                const { readManagedAcquirePreset } = await import('@/machines/managed/acquire');
                configuredPreset = await readManagedAcquirePreset({
                    serverUrl: params.serverBaseUrl, credentials: params.controllerCredentials ?? params.credentials,
                }, { homeId, id: request.configuredSandbox.presetId }, request.signal);
                acquisition = ManagedAcquireInputV1Schema.parse({
                    selection: { kind: 'preset', homeId, id: configuredPreset.id, revision: configuredPreset.revision }, controller,
                    ...(request.lifecycle === 'fresh' ? { creationScopeRetention: { effect: 'delete' as const } }
                        : { retention: { kind: 'until-delete' as const } }),
                });
            }
            // Preparation selected the carrier. This receiving owner consumes it;
            // it never chooses another Pool member or a different Home.
            const madeByHome = isSessionPresetMadeByHomeV1(request.context.externalActionExecutionAuthorization?.binding.sessionPresetAcquisition);
            if (!isManagedPresetAcquireInputV1(acquisition) || acquisition.selection.homeId !== homeId
                || (madeByHome ? acquisition.controller !== undefined || !('enrolledSession' in request && request.enrolledSession)
                    : !sameStrictJsonValue(acquisition.controller, controller))) {
                throw new ManagedMachineControllerError('controller_unavailable');
            }
            let sandboxTypeSupportsNativeSandbox = false;
            let presetProjectFiles: SessionProjectFilesV1 | undefined;
            let nativeSandbox: 'on' | 'off' | undefined;
            const enrolledSession = 'enrolledSession' in request ? request.enrolledSession : undefined;
            const preparedPlacement = request.context.sessionCreationPresetPlacement;
            let continuationContext = request.context;
            let sessionResult: ActionExecuteResult | undefined;
            const executeSession = params.executeSessionStart;
            const options: ManagedCreationAcquisitionOptions = enrolledSession && executeSession ? {
                sessionPresetPlacement: preparedPlacement,
                freshSession: true,
                requestId: request.context.externalActionExecutionAuthorization?.binding.requestId,
                runCreationContinuation: async ({ machine, projectFiles }) => {
                    if (!machine.enrolledMachineId) throw new ManagedMachineControllerError('intent_changed');
                    const authoredPlacement = enrolledSession.input.sessionPlacement;
                    const source = authoredPlacement?.kind === 'preset' ? authoredPlacement : undefined;
                    const result = await executeSession({ ...enrolledSession.input,
                        executionTarget: { serverId: params.serverId, machineId: machine.enrolledMachineId },
                        sessionPlacement: { kind: 'managed', projectFiles: source?.projectFiles ?? projectFiles,
                            projectFilesSource: source?.projectFilesSource },
                        managedCreation: { homeId: machine.homeId, managedId: machine.id, controller: machine.controller },
                    }, continuationContext, machine, enrolledSession.tag, enrolledSession.approvedAsk);
                    sessionResult = result.ok ? completeSpawnActionResult(result.result) : result;
                    if (!sessionResult.ok) throw ManagedMachineControllerError.fromActionFailure(sessionResult, request.parent.actionId);
                },
            } : {
                acquisitionMode: 'resource-bound',
                ...(preparedPlacement ? { sessionPresetPlacement: preparedPlacement } : {}),
                ...(configured ? { expectedProvisioner: configured.configuredSandbox.provisioner } : {}),
                ...(configuredPreset ? { configuredPreset } : {}),
                onLocalSessionPlacement: (placement, projectFiles) => {
                    presetProjectFiles = projectFiles;
                    sandboxTypeSupportsNativeSandbox = placement.supportsAgentNativeSandbox === true;
                    nativeSandbox = request.resolveNativeSandbox?.(sandboxTypeSupportsNativeSandbox);
                },
                ...(configured?.lifecycle === 'shared-kept' ? { reuseIdle: true } : { freshSession: true }),
            };
            if (enrolledSession && (!executeSession || preparedPlacement?.placement.kind !== 'remote'
                || !options.requestId)) throw new ManagedMachineControllerError('admission_unavailable');
            let consumed = false;
            const operation = request.context.operationAcceptance;
            // A confirmed busy birth had no effect. The existing fresh root operation
            // lets this reviewed child acquire again without replaying the occupied row.
            const previousFailure = operation?.previousSessionCreationFailure;
            const context = operation && previousFailure?.code === 'spawn_failed'
                && previousFailure.launchError?.code === SESSION_MANAGED_TARGET_BUSY_CODE
                ? { ...request.context, actionRequestId: operation.operationId } : request.context;
            const result = await invokeHostReviewedChildV1({
                parent: { ...request.parent, input: projectNativeJsonValueForTransport(request.parent.input) as Record<string, JsonValue> },
                context,
                child: { action: MANAGED_ACQUIRE_ACTION_ID_V1, role: 'acquire-session-sandbox', input: projectNativeJsonValueForTransport(acquisition) },
                execute: (_input, context) => request.executeSessionIsolationAcquire(acquisition, { ...context,
                    [managedCreationAcquisition]: { input: acquisition,
                        ...(enrolledSession ? { creationContinuationResult: {
                            read: () => sessionResult, restore: (result: ActionExecuteResult) => { sessionResult = result; },
                        } } : {}), take: (admittedContext: ActionExecutorContext) => {
                        if (consumed) throw new ManagedMachineControllerError('admission_unavailable');
                        continuationContext = admittedContext;
                        consumed = true;
                        return options;
                    } },
                } as ManagedCreationAcquisitionContext),
            });
            if (!result.ok) {
                if (enrolledSession) return { sessionResult: sessionResult ?? result };
                throw ManagedMachineControllerError.fromActionFailure(result, MANAGED_ACQUIRE_ACTION_ID_V1);
            }
            const accepted = ManagedAcceptedV1Schema.parse(result.result);
            if (accepted.operation) {
                const waitForCompletion = params.waitForActionOperationCompletion;
                const accountId = request.context.externalActionExecutionAuthorization?.binding.accountId ?? request.context.runtimeAccountId;
                if (!waitForCompletion || !accountId) throw new ManagedMachineControllerError('admission_unavailable');
                // Admitting the cold acquisition operation lets opted-in Session
                // callers receive the pending operation receipt without holding
                // the HTTP invocation open across guest boot and continuation.
                if (operation?.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1) {
                    operation.accept({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' });
                }
                const completed = await waitForCompletion({ accountId, machineId: params.machineId }, accepted.operation.operationId,
                    enrolledSession ? result => { sessionResult = result; } : undefined);
                const terminal = completed ? readActionOperationTerminalResultV1(completed) : null;
                if (!terminal) throw new ManagedMachineControllerError('admission_unavailable');
                if (!terminal.ok) {
                    if (enrolledSession) return { sessionResult: sessionResult ?? terminal };
                    throw ManagedMachineControllerError.fromActionFailure(terminal, MANAGED_ACQUIRE_ACTION_ID_V1);
                }
            }
            if (enrolledSession) return { sessionResult: sessionResult ?? {
                ok: false, errorCode: 'continuation_unavailable', error: 'continuation_unavailable',
            } };
            return { managedCreation: { homeId, managedId: accepted.managedId, controller }, sandboxTypeSupportsNativeSandbox,
                projectFiles: request.projectFiles ?? presetProjectFiles,
                ...(nativeSandbox ? { nativeSandbox } : {}) };
        }) satisfies AcquireSessionIsolationSandbox, {
            preparePresetPlacement: ({ acquisition, binding, signal, requireAccountAuthorship }: Parameters<NonNullable<
                import('@/session/actions/cliActionDeps/types').SessionIsolationSandboxAcquisition['preparePresetPlacement']>>[0]) =>
                withBoundDriver(params, signal, driver => driver.readSessionPresetPlacement(acquisition, binding, signal, requireAccountAuthorship))
                    // The start asks before anything is created; the generic executor would hide why it can't go on.
                    .catch(error => { throw error instanceof ManagedMachineControllerError
                        ? createActionExecuteFailureError(error.toActionFailure(SESSION_SPAWN_NEW_ACTION_ID_V1)) : error; }),
        }),
        acquireWorkflowPlacement: (async request => {
            const preparation = request.context.workflowPreparation;
            const authorization = request.context.externalActionExecutionAuthorization;
            const executeChild = request.context.executeHostReviewedChildAction;
            const executeWorkflow = params.executeWorkflowStart;
            const waitForCompletion = params.waitForActionOperationCompletion;
            if (!preparation || !authorization || !executeChild || !executeWorkflow || !waitForCompletion) {
                return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
            }
            let workflowResult: ManagedCreationContinuationResult | undefined;
            let continuationContext = request.context;
            let consumed = false;
            const acquisition = preparation.acquisition;
            const options: ManagedCreationAcquisitionOptions = { requestId: request.start.runId,
                runCreationContinuation: async ({ machine, projectFiles }) => {
                    if (!machine.enrolledMachineId) throw new ManagedMachineControllerError('intent_changed');
                    const project = projectManagedWorkflowGuestProjectV1(preparation.project, machine.homeId, machine.enrolledMachineId);
                    if (!project) throw new ManagedMachineControllerError('intent_changed');
                    const { managedProjectFiles: authoredProjectFiles, ...start } = request.start;
                    const managedProjectFiles = authoredProjectFiles ?? projectFiles;
                    const result = await executeWorkflow({ ...start,
                        ...(managedProjectFiles === undefined ? {} : { managedProjectFiles }),
                        managedCreation: { homeId: machine.homeId, managedId: machine.id, controller: machine.controller },
                    }, project, continuationContext, machine);
                    workflowResult = result.ok ? { ...result, result: WorkflowRunStartResultV1Schema.parse(result.result) } : result;
                    if (!workflowResult.ok) throw ManagedMachineControllerError.fromActionFailure(workflowResult, WORKFLOW_RUN_START_ACTION_ID_V1);
                } };
            const acquired = await invokeHostReviewedChildV1({
                parent: { actionId: WORKFLOW_RUN_START_ACTION_ID_V1, input: projectNativeJsonValueForTransport(request.start) as Record<string, JsonValue> },
                context: request.context,
                child: { action: MANAGED_ACQUIRE_ACTION_ID_V1, role: 'acquire-workflow-placement', input: projectNativeJsonValueForTransport(acquisition) },
                execute: (_input, context) => {
                    return executeChild(MANAGED_ACQUIRE_ACTION_ID_V1, acquisition, { ...context,
                        [managedCreationAcquisition]: { input: acquisition, creationContinuationResult: {
                            read: () => workflowResult, restore: result => { workflowResult = result; },
                        }, take: admittedContext => {
                            if (consumed) throw new ManagedMachineControllerError('admission_unavailable');
                            continuationContext = admittedContext;
                            consumed = true;
                            return options;
                        } },
                    } as ManagedCreationAcquisitionContext);
                },
            });
            if (!acquired.ok) return workflowResult ?? acquired;
            const accepted = ManagedAcceptedV1Schema.parse(acquired.result);
            if (accepted.operation) {
                const completed = await waitForCompletion({ accountId: authorization.binding.accountId, machineId: params.machineId },
                    accepted.operation.operationId, result => { workflowResult = result; });
                if (!workflowResult && completed) {
                    const failure = readActionOperationTerminalResultV1(completed);
                    if (failure && !failure.ok) return failure;
                }
            }
            return workflowResult ?? { ok: false, errorCode: 'continuation_unavailable', error: 'continuation_unavailable' };
        }) satisfies NonNullable<ActionExecutorDeps['acquireWorkflowPlacement']>,
        /**
         * A Session placed on a managed target: the bound driver (and its runtime
         * lease) stays held for the Session's lifetime, because the target's
         * channels live as long as the Session; it is released when `lifetime` ends.
         */
        openSessionTarget: (request: import('@/machines/managed/acquire').ManagedSessionTargetRequest) =>
            new Promise<import('@/machines/managed/acquire').ManagedSessionTarget>((resolve, reject) => {
                void withBoundDriver(params, request.lifetime, async driver => {
                    const sessionId = request.committedSessionId;
                    resolve(await driver.openSessionTarget({ ...request,
                        ...(sessionId && params.onSessionTargetNativeAbsent ? { onNativeAbsent: () =>
                            params.onSessionTargetNativeAbsent!({ sessionId, managedId: request.managedId }) } : {}),
                    }));
                    if (request.lifetime.aborted) return;
                    await new Promise(settle => request.lifetime.addEventListener('abort', settle, { once: true }));
                }, holderPlacements).catch(reject);
            }),
        openWorkspaceSyncTarget: (request: import('@/machines/managed/acquire').ManagedWorkspaceSyncTargetRequest) =>
            new Promise<import('@/machines/managed/acquire').ManagedWorkspaceSyncTarget>((resolve, reject) => {
                void withBoundDriver(params, request.lifetime, async driver => {
                    resolve(await driver.openWorkspaceSyncTarget(request));
                    if (request.lifetime.aborted) return;
                    await new Promise(settle => request.lifetime.addEventListener('abort', settle, { once: true }));
                }, holderPlacements).catch(reject);
            }),
        openProjectWorkspaceTarget: (request: import('@/machines/managed/acquire').ManagedProjectWorkspaceTargetRequest) =>
            new Promise<import('@/machines/managed/acquire').ManagedSessionTarget>((resolve, reject) => {
                void withBoundDriver(params, request.lifetime, async driver => {
                    const target = await driver.openProjectWorkspaceTarget(request);
                    resolve(target);
                    if (target.lifetime.aborted) return;
                    await new Promise(settle => target.lifetime.addEventListener('abort', settle, { once: true }));
                }).catch(reject);
            }),
        openRepositoryPresenceTarget: (request: import('@/machines/managed/acquire').ManagedRepositoryPresenceTargetRequest) =>
            new Promise<import('@/machines/managed/acquire').ManagedRepositoryPresenceTarget>((resolve, reject) => {
                void withBoundDriver(params, request.lifetime, async driver => {
                    resolve(await driver.openRepositoryPresenceTarget(request));
                    if (request.lifetime.aborted) return;
                    await new Promise(settle => request.lifetime.addEventListener('abort', settle, { once: true }));
                }).catch(reject);
            }),
        snapshotAdmitted: async (request: import('@/machines/managed/acquire').ManagedNativeSnapshotRequest) =>
            withBoundDriver(params, request.options.signal, driver => driver.snapshotAdmitted(request)),
        supportsNativeLifetimeRenewal: async (machine: ManagedMachineV1, signal: AbortSignal): Promise<boolean> =>
            withBoundDriver(params, signal, async driver => driver.supportsNativeLifetimeRenewal(machine, { requestId: machine.id, signal })),
        reconcileObservation: async (machine: ManagedMachineV1, signal: AbortSignal,
            recordRenewalEligibility: (eligible: boolean) => void): Promise<ManagedMachineV1> =>
            withBoundDriver(params, signal, async driver => {
                const actionId = 'machines.managed.inspect';
                const input = { homeId: machine.homeId, managedId: machine.id };
                const requestId = randomUUID();
                const inspect = (context?: ManagedMachineOperationSettlementContext) => driver.execute(actionId, input, {
                    requestId, signal, context, policyMachine: machine, policyPurpose: { kind: 'retention' },
                    recordRenewalEligibility,
                });
                // Bind the incumbent operation owner's private settlement port. A
                // connection refresh is still an Inspect and creates no receipt.
                const observed = await params.observeActionExecution?.({
                    actionId, input, actionRequestId: requestId,
                    execute: async context => ({ ok: true, result: await inspect(context) }),
                });
                if (observed && !observed.ok) throw ManagedMachineControllerError.fromActionFailure(observed, actionId);
                return ManagedMachineActionOutputSchemasV1[actionId].parse(observed ? observed.result : await inspect()).machine;
            }),
        reconcileNativeCredentials: async (machine: ManagedMachineV1, signal: AbortSignal): Promise<void> =>
            serializeNativeCredentialWrite(machine.homeId, machine.id, signal, () =>
                withBoundDriver(params, signal, driver => driver.reconcileNativeCredentials(machine, {
                    requestId: randomUUID(), signal,
                }))),
        observePolicy: async (request: Readonly<{ target: ManagedWakeTargetV1; actionOrigin: ExternalActionExecutionAuthorizationV1;
            operationId?: string; signal: AbortSignal }>): Promise<ActionExecuteResult> => {
            const refused = { ok: false as const, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
            const { target, actionOrigin } = request;
            const binding = actionOrigin.binding;
            if (request.signal.aborted || !params.findActionOperationByRequestIdentity || !params.waitForActionOperationCompletion
                || target.origin.kind !== 'finite-command' || target.origin.actionRequestId !== binding.requestId
                || target.homeId !== binding.serverIdentityId || target.enrolledMachineId !== binding.machineId
                || target.controller?.machineId !== params.machineId
                || target.controller.installationId !== params.installationIdentity?.installationId) return refused;
            const scope = { accountId: startsWithoutRequesterSignIn(actionOrigin) ? ownAccountId() ?? binding.accountId : binding.accountId,
                machineId: params.machineId };
            const operation = params.findActionOperationByRequestIdentity(scope, 'machines.managed.power.set', binding.requestId);
            if (!operation || request.operationId && operation.operationId !== request.operationId
                || operation.domainRef?.kind !== 'managedMachine' || operation.domainRef.id !== target.managedId) return refused;
            const completed = await waitForObservation(params.waitForActionOperationCompletion(scope, operation.operationId), request.signal);
            return completed ? readActionOperationTerminalResultV1(completed)
                ?? { ok: false, errorCode: 'action_outcome_unknown', error: 'action_outcome_unknown' } : refused;
        },
        executePolicy: async (request: ManagedMachinePolicyRequest): Promise<ActionExecuteResult> => {
            if (!params.observeActionExecution || !params.executeManagedPolicyAction) throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
            request.signal?.throwIfAborted();
            if (request.purpose.kind === 'accepted-input-start' && request.purpose.target.origin.kind === 'finite-command'
                && (!request.actionOrigin || request.actionOrigin.binding.accountId !== ownAccountId() && !startsWithoutRequesterSignIn(request.actionOrigin))) {
                const prepared = request.actionOrigin && params.prepareRequesterAccountContext
                    ? await params.prepareRequesterAccountContext({ authorization: request.actionOrigin,
                        purpose: { kind: 'managed_finite_wake', target: request.purpose.target },
                        ...(request.signal ? { signal: request.signal } : {}) }) : null;
                try {
                    return prepared?.executeManagedFiniteWake ? await prepared.executeManagedFiniteWake(request)
                        : { ok: false, errorCode: 'requester_account_context_unavailable', error: 'requester_account_context_unavailable' };
                } finally { await prepared?.dispose(); }
            }
            const actionId = request.purpose.kind === 'creation-cleanup'
                || (request.purpose.kind === 'retention' && request.machine.retention.kind !== 'until-delete'
                    && request.machine.retention.effect === 'delete') ? 'machines.managed.delete' : 'machines.managed.power.set';
            const finiteRequestId = request.purpose.kind === 'accepted-input-start' && request.purpose.target.origin.kind === 'finite-command'
                ? request.purpose.target.origin.actionRequestId : undefined;
            const finiteTarget = finiteRequestId !== undefined && request.purpose.kind === 'accepted-input-start'
                ? request.purpose.target : undefined;
            const requestId = finiteRequestId ?? request.retentionRequestId ?? randomUUID();
            const schedulerSignal = finiteRequestId === undefined ? request.signal : undefined;
            type BoundDriver = Parameters<Parameters<typeof withBoundDriver>[2]>[0];
            type WakeQualification = NonNullable<Awaited<ReturnType<BoundDriver['qualifyWakeTakeover']>>>;
            const observe = params.observeActionExecution;
            const observePolicy = async (takeover?: { driver: BoundDriver; qualification: WakeQualification }): Promise<ActionExecuteResult> => {
                let completion: Promise<ActionExecuteResult> | undefined;
                // Who asked: a person never waits for the answer to somebody else's question, nor to their Agent's or their token's.
                const origin = finiteTarget && request.actionOrigin?.binding;
                const requester = origin ? [origin.accountId, 'credentialId' in origin ? origin.credentialId : null,
                    origin.sessionActionOrigin?.caller.sessionId ?? null] : null;
                const observed = await observe({ actionId,
                    input: { managedId: request.machine.id, purpose: request.purpose, ...(requester ? { requester } : {}) },
                    ...(finiteTarget ? { joinEarlierActive: (input: unknown) => {
                        if (!input || typeof input !== 'object' || Reflect.get(input, 'managedId') !== request.machine.id
                            || !isDeepStrictEqual(Reflect.get(input, 'requester') ?? null, requester)) return false;
                        const purpose = ManagedPolicyPurposeV1Schema.safeParse(Reflect.get(input, 'purpose'));
                        if (!purpose.success || purpose.data.kind !== 'accepted-input-start'
                            || purpose.data.target.origin.kind !== 'finite-command') return false;
                        const target = purpose.data.target;
                        return target.homeId === finiteTarget.homeId && target.managedId === finiteTarget.managedId
                            && target.expectedIntentRevision === finiteTarget.expectedIntentRevision
                            && target.enrolledMachineId === finiteTarget.enrolledMachineId
                            && target.controller?.machineId === finiteTarget.controller?.machineId
                            && target.controller?.installationId === finiteTarget.controller?.installationId;
                    } } : {}),
                    ...(request.response ? { response: request.response } : {}),
                    actionRequestId: requestId, execute: operation => {
                        operation.operationOwnerUpdate?.update({ domainRef: { kind: 'managedMachine', id: request.machine.id } });
                        completion = (async () => {
                            // Scheduler withdrawal retires scheduler work. Finite RPC
                            // transport retirement only detaches its observer.
                            const lifetime = schedulerSignal ? AbortSignal.any([operation.signal, schedulerSignal]) : operation.signal;
                            const cancel = () => {
                                try { logger.warnLocalFile('[managed-policy.operation-abort]', { managedId: request.machine.id,
                                    operationId: operation.operationAcceptance?.operationId,
                                    reasonCode: operation.signal.aborted ? 'operation_cancelled' : 'policy_scheduler_aborted' }); } catch { /* Diagnostic only. */ }
                            };
                            lifetime.addEventListener('abort', cancel, { once: true });
                            if (lifetime.aborted) cancel();
                            let retained: Awaited<ReturnType<NonNullable<NonNullable<ReturnType<typeof readRequesterAccountActionContext>>['retainForOperation']>>> | undefined;
                            try {
                                if (finiteTarget && operation.earlierActiveResult) {
                                    return await waitForObservation(operation.earlierActiveResult, lifetime);
                                }
                                if (finiteTarget && request.machine.intentRevision !== finiteTarget.expectedIntentRevision) {
                                    return { ok: false as const, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
                                }
                                const requester = finiteRequestId === undefined ? null : readRequesterAccountActionContext(request.actionOrigin);
                                retained = await requester?.retainForOperation?.(lifetime);
                                const actionOrigin = retained?.authorization ?? request.actionOrigin;
                                const context = { ...operation, signal: lifetime };
                                const executePolicy = (driver: BoundDriver) => driver.executePolicy(
                                    request.machine, request.purpose, { requestId, context, signal: lifetime,
                                        policySchedulerSignal: schedulerSignal,
                                        ...(request.retentionContinuationRequestId ? { retentionContinuationRequestId: request.retentionContinuationRequestId } : {}),
                                        ...(actionOrigin ? { actionOrigin } : {}),
                                        runPolicyAction: (machine, runApproved, reviewedMachineRead, cause) => params.executeManagedPolicyAction!(
                                            machine, context, runApproved, request.purpose, actionOrigin, reviewedMachineRead, cause) },
                                    takeover?.qualification,
                                );
                                const result = await (takeover ? executePolicy(takeover.driver) : withBoundDriver(params, lifetime, executePolicy));
                                return { ok: true as const, result };
                            } catch (error) {
                                const actionFailure = error && typeof error === 'object' && 'actionFailure' in error
                                    ? ActionExecuteFailureSchema.safeParse(error.actionFailure) : null;
                                if (!lifetime.aborted && actionFailure?.success) return actionFailure.data;
                                if (lifetime.reason === MANAGED_MACHINE_POLICY_RETENTION_SATISFIED_ABORT
                                    && operation.operationAcceptance?.operationId) {
                                    return { ok: true as const, result: ManagedIntentResultSchema.parse({
                                        kind: 'accepted', managedId: request.machine.id,
                                        intentRevision: request.machine.intentRevision,
                                        operation: { operationId: operation.operationAcceptance.operationId },
                                    }) };
                                }
                                const supersededWait = request.purpose.kind === 'retention' && error instanceof ManagedRetentionWaitSuperseded;
                                if (supersededWait) {
                                    try { logger.warnLocalFile('[managed-policy.wait-superseded]', { managedId: request.machine.id,
                                        operationId: operation.operationAcceptance?.operationId, reasonCode: error.code }); } catch { /* Diagnostic only. */ }
                                }
                                if (lifetime.aborted || supersededWait) {
                                    return { ok: false as const, errorCode: 'cancelled', error: 'cancelled' };
                                }
                                return error instanceof ManagedMachineControllerError
                                    ? error.toActionFailure(actionId)
                                    : { ok: false as const, ...normalizeActionExecutorThrownError(error, actionId) };
                            } finally {
                                lifetime.removeEventListener('abort', cancel);
                                await retained?.dispose();
                            }
                        })();
                        return completion;
                    } });
                // Finite RPC acknowledges admission; scheduler callers continue
                // awaiting this same host operation's terminal result.
                return request.response === 'admission' ? observed : completion ? await completion : observed;
            };
            if (request.purpose.kind !== 'accepted-input-start' || request.purpose.target.origin.kind !== 'session-input'
                || !request.machine.controller || request.machine.controller.machineId === params.machineId) return observePolicy();
            return withBoundDriver(params, schedulerSignal, async driver => {
                const qualification = await driver.qualifyWakeTakeover(request.machine, request.purpose, { requestId, signal: schedulerSignal });
                return qualification ? observePolicy({ driver, qualification })
                    : { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
            });
        },
        acquirePendingCreation: async (wake: ManagedPendingAcquisitionWakeV1, signal: AbortSignal): Promise<void> => {
            await withBoundDriver(params, signal, driver => driver.acquirePendingCreation(wake, signal));
        },
        acquirePresetForRun: async (wake: ManagedPresetAcquisitionWakeV1, signal: AbortSignal): Promise<void> => {
            signal.throwIfAborted();
            const installation = params.installationIdentity;
            if (!installation
                || wake.controller.machineId !== params.machineId
                || wake.controller.installationId !== installation.installationId) {
                throw new ManagedMachineControllerError('controller_unavailable');
            }
            const controllerCredentials = params.controllerCredentials ?? params.credentials;
            const custodianAccountId = readAccountIdFromToken(controllerCredentials.token);
            const requesterAccountId = wake.runAccountId;
            if (!custodianAccountId || !canManagedControllerAcquirePresetForRequesterV1(requesterAccountId, custodianAccountId)) {
                throw new ManagedMachineControllerError('requester_account_context_unavailable');
            }
            const requestId = wake.runId;
            const { bindPresetAcquiredMachine } = await import('./managedMachinePolicyRuntime');
            await withBoundDriver(params, signal, async (driver, boundCredentials, host) => {
                if (wake.homeId !== host.homeId) throw new ManagedMachineControllerError('controller_unavailable');
                const { token, encryption } = boundCredentials;
                const read = { credentials: boundCredentials, serverHttpBaseUrl: params.serverBaseUrl, homeId: host.homeId, signal };
                const observe = params.observeActionExecution;
                if (!observe) throw new ManagedMachineControllerError('admission_unavailable');
                const tokenEpochHint = readCredentialEpochFromToken(token);
                // Only this computer's own sign-in wakes a Machine. The mint below states automation for it.
                if (tokenEpochHint === null || !isMachineCliSignIn(boundCredentials)) throw new ManagedMachineControllerError('admission_unavailable');

                // The Home names the Preset and its owner. An encrypted Account checks both.
                const expectedOwner = await readExpectedPresetOwner({ wake, accountId: custodianAccountId, credentials: boundCredentials,
                    serverBaseUrl: params.serverBaseUrl, signal });
                const { readManagedAcquirePreset } = await import('@/machines/managed/acquire');
                const configuredPreset = await readManagedAcquirePreset({ serverUrl: params.serverBaseUrl, credentials: boundCredentials },
                    { homeId: wake.homeId, id: wake.presetId }, signal);
                if (expectedOwner && (configuredPreset.id !== wake.presetId || configuredPreset.homeId !== wake.homeId
                    || !sameStrictJsonValue(configuredPreset.owner, expectedOwner))) {
                    throw new ManagedMachineControllerError('source_unavailable');
                }
                const acquisition = ManagedAcquireInputV1Schema.parse({
                    selection: { kind: 'preset', homeId: wake.homeId, id: configuredPreset.id, revision: configuredPreset.revision,
                        ...(wake.poolId ? { poolId: wake.poolId } : {}) },
                    controller: wake.controller,
                });
                const observed = await observe({ actionId: MANAGED_ACQUIRE_ACTION_ID_V1, input: acquisition,
                    actionRequestId: requestId, response: 'terminal', execute: async operation => {
                        const lifetime = AbortSignal.any([signal, operation.signal]);
                        const { resolveCliAccountContentStorageContext } = await import('@/api/client/accountKvJsonTransport');
                        const { prepareExternalActionRequesterAccountAuthorizationResult } = await import('@/api/externalActionExecutionAuthorization');
                        const { projectExternalActionAccountMaterialV2 } = await import('@happier-dev/protocol/actions/externalActionEncryption');
                        const account = await resolveCliAccountContentStorageContext({ credentials: boundCredentials,
                            serverBaseUrl: params.serverBaseUrl, signal: lifetime });
                        const actionCrypto = account.mode === 'e2ee' ? {
                            material: projectExternalActionAccountMaterialV2(account.material),
                            writePolicy: account.admittedWritePolicy,
                        } : undefined;
                        const target = { kind: 'machine' as const, machineId: wake.controller.machineId };
                        const issued = await prepareExternalActionRequesterAccountAuthorizationResult({
                            actionId: MANAGED_ACQUIRE_ACTION_ID_V1, input: acquisition, requestId, target,
                            machineId: target.machineId, accountId: requesterAccountId, accountEncryptionMode: account.mode,
                            token, tokenEpochHint, ...(actionCrypto ? { actionCrypto } : {}), serverId: params.serverId,
                            serverIdentityId: host.homeId, serverHttpBaseUrl: params.serverBaseUrl,
                            installationId: installation.installationId, privateKey: installation.privateKey,
                            isCurrent: async () => host.isCurrent(), signal: lifetime, authorityCeiling: 'account_automation',
                        });
                        if (!('authorization' in issued)) {
                            const code = issued.code ?? 'admission_unavailable';
                            return { ok: false, errorCode: code, error: code,
                                ...(issued.requestId === undefined ? {} : { requestId: issued.requestId }),
                                ...(issued.details === undefined ? {} : { details: issued.details }),
                                ...(issued.failureCause === undefined ? {} : { failureCause: issued.failureCause }) };
                        }
                        const actionsSettings = await runWithServerHttpBaseUrl(params.serverBaseUrl, async () => {
                            await ensureCliActionPolicySettings(boundCredentials, params.serverBaseUrl);
                            return createActionSettingsProvider({
                                scopeKey: resolveAccountSettingsScopeKeyForToken(token),
                            }).getActionsSettings();
                        });
                        const context: ActionExecutorContext = { ...operation, signal: lifetime, surface: 'cli',
                            runtimeAccountId: requesterAccountId, actionsSettings,
                            authority: 'account_automation', actionCaller: { kind: 'host' }, serverId: params.serverId,
                            externalActionExecutionAuthorization: issued.authorization, externalActionTarget: target,
                            originalActionEnvelope: issued.envelope };
                        return { ok: true, result: await driver.execute(MANAGED_ACQUIRE_ACTION_ID_V1, acquisition, {
                            requestId, signal: lifetime, context, configuredPreset,
                            workflowEnrollmentCredentials: boundCredentials,
                        }) };
                    },
                });
                if (!observed.ok) throw ManagedMachineControllerError.fromActionFailure(observed, MANAGED_ACQUIRE_ACTION_ID_V1);
                signal.throwIfAborted();
                const { managedId } = ManagedAcceptedV1Schema.parse(observed.result);
                const machine = await readManagedMachine({ ...read, managedId });
                if (!machine.enrolledMachineId) throw new ManagedMachineControllerError('intent_changed');
                await bindPresetAcquiredMachine({
                    homeId: host.homeId, controller: wake.controller, custodianAccountId,
                    privateKey: installation.privateKey, token, serverUrl: params.serverBaseUrl, runId: wake.runId,
                    managedId, enrolledMachineId: machine.enrolledMachineId, signal,
                });
            });
        },
    });
}
