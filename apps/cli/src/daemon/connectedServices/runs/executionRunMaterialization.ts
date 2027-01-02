import { BrokerConnectedAccountCredentialDeliveryError } from '@happier-dev/cli-common/connectedAccounts';
import { ProtocolValidationError } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { refreshHeldRunBrokerCredential } from '../brokerMachineCredential';
import { describePoolWithoutAccountV1 } from '@happier-dev/protocol/connect/connectedServiceAuthGroupMemberRuntimeStatePolicy';
import { createSharedPoolRunSignInRefusalV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { readSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { UsageLimitRecoveryAdmissionV1 } from '@happier-dev/protocol/teams/managedDefaults';

import { ConnectedAccountOwnMachineRequiredError } from '../connectedAccountMachinePlacement';
import { REQUESTER_AGENT_HOME_UNAVAILABLE_MESSAGE } from '@/session/shared/spawnSessionContract';
import { randomUUID } from 'node:crypto';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { SessionTeamCredentialBindingRejectedError } from '@/api/session/sessionCreationInitialAccess';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';
import type { BackendTargetRefV1, BackendTargetRefV2Input } from '@happier-dev/protocol';
import { readExecutionRunAgentDefinition } from '@/agent/runtime/bridges/executionRun/backendTargets';
import type { AgentLaunchMaterialization, AgentLaunchMaterializationTarget } from '@/daemon/agentIsolation/agentLaunchMaterials';

import { logger } from '@/ui/logger';
import { CONNECTED_SERVICE_CURRENTNESS_AUTHORITY_FAILURE_CODES } from '@/daemon/connectedServices/accountGroups/generation/groupMutationCurrentnessFailure';
import { isCatalogAgentId } from '@/agent/catalog/resolution';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import { isLegacyServiceKeyedCompatibilityCatalogAgent } from '@/agent/catalog/registry';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import {
    resolveConnectedAccountRequestAuthCapabilityPath,
} from '@happier-dev/agents/request-auth';
import {
    CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { isPersistedExecutionRunConnectedServicesLaunchIdentityExact, normalizePersistedExecutionRunConnectedServicesLaunchV1, ExecutionRunConnectedServicesCleanupReceiptV1Schema } from '@happier-dev/protocol/daemon/executionRuns';

import type { resolveConnectedServiceAuthForSpawn } from '../resolveConnectedServiceAuthForSpawn';
import { ConnectedServiceSpawnModelUnavailableError, ConnectedServiceSpawnNoEligibleMemberError, ConnectedServiceSpawnResumeUnreachableError } from '../resolveConnectedServiceAuthForSpawn';
import { ConnectedServiceMaterializationBlockedError } from '../materialize/materializeConnectedServicesForSpawn';
import type { ConnectedServicesMaterialization } from '../materialization/materializer';
import {
    buildConnectedServiceCredentialSpawnErrorResult,
    boundConnectedServiceMaterializationDiagnosticValue,
} from '../diagnostics/buildConnectedServiceDiagnosticSpawnErrorResult';
import {
    sanitizeConnectedServiceDiagnosticError,
} from '../runtimeAuth/sanitizeConnectedServiceDiagnosticString';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, readConnectedServiceChildSelectionsFromEnv, type ConnectedServiceChildSelection } from '../connectedServiceChildEnvironment';
import { ConnectedServiceRunRejectedStartRequestSchema, ConnectedServiceRunRuntimeAuthRefreshRequestSchema,
    ConnectedServiceRunRuntimeTurnCompletedRequestSchema, type ConnectedServiceRunRuntimeTurnCompletedHandler,
    ConnectedServiceRunRuntimeFailureRecoveryRequestSchema, type ConnectedServiceRunRuntimeFailureRecoveryHandler,
    type ConnectedServiceRunRuntimeAuthRefreshHandler, type ConnectedServiceRunRejectedStartHandler } from './materializeContract';
import { refreshConnectedServiceRuntimeAuthForTarget, resolveCurrentRefreshSelection, type ResolveDaemonAuthBridge } from '../sessionRuntimeAuthRefresh';
import { runtimeTargetOwnsConnectedServiceRuntimeAuthRefreshSelection } from '../runtimeAuthRefreshAuthorization';
import type { ConnectedServiceRuntimeTarget } from '../runtimeRegistry/target';
import type { ConnectedServiceRuntimeFailureClassification } from '../runtimeAuth/types';
import { applyConnectedServiceRuntimeAuthFailureSourceBinding, readConnectedServiceRuntimeAuthFailureSourceBinding } from '../runtimeAuth/handleConnectedServiceRuntimeAuthFailure';
import type { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import type { RequesterSessionRuntimeContext } from '../../sessionEncryption/requesterSessionCredentials';
import { readRetainedRunStateForConnectedServices, type RetainedRunStateReadFailure } from './runnerIdentity';
import { reattestRunningExecutionRunConnectedServices } from './rehydrateExecutionRunTargets';
import { LentConnectedAccountsRefusedError, type ReadLentConnectedAccounts } from '../sessionGrants/lentConnectedAccounts';
import { parseConnectedServiceBindingSelections } from '../parseConnectedServicesBindings';
import { readRequesterHomeWithinActionLifetime } from '../../sessionEncryption/requesterCurrentness';
import { ConnectedServiceCredentialRevisionV1Schema, type ConnectedServiceCredentialRevisionV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import type { ConnectedServiceAuthGroupSwitchCoordinator } from '../accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import type { QualifiedConnectedAccountServiceRef } from '@happier-dev/protocol';
import {
    scopeConnectedAccountPurposeBindingLease,
    type ConnectedAccountPurposeBindingLease,
    type ConnectedAccountPurposeBindingOwner,
} from '../purposeBindings/ConnectedAccountPurposeBindingOwner';
import type {
    ConnectedAccountRequestAuthCapabilityDescriptor,
} from '../requestAuth/capabilityFile';
import type {
    ConnectedAccountRequestAuthSubjectRegistry,
} from '../requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import {
    resolveQualifiedPurposeBindingSnapshotForAgentSpawn,
    resolveQualifiedRequestAuthPurposeBindingsFromSnapshot,
    type AgentSpawnQualifiedPurposeBindingSnapshot,
    type AgentSpawnPurposeContributions,
} from '../requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import {
    CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES,
    ConnectedServiceRunCurrentnessErrorCodeSchema,
    EXECUTION_RUN_ACCOUNTS_CHANGED,
    type ConnectedServiceRunBroughtAgents,
    type ConnectedServiceRunBroughtAgentsReader,
    type ConnectedServiceRunMaterializationHandler,
    type ConnectedServiceRunMaterializeRequest,
    type ConnectedServiceRunTeamPoolSelection,
    type ConnectedServiceRunReleaseHandler,
    type ExecutionRunConnectedServicesRegistrationV1,
} from './materializeContract';

/**
 * Daemon-side execution-run connected-services bridge.
 *
 * ONE resolver: materialization goes through the canonical spawn-auth owner
 * (`resolveConnectedServiceAuthForSpawn`) with a RUN-scoped materialization key (the runId, which
 * is globally unique and path-safe). Run targets register into the shared runtime registry's run
 * keyspace on the canonical runtime registry so its refresh/quota views, canonical group-home
 * ownership, and usage identity cover materialized run roots exactly like session roots. Fail
 * closed: any resolution failure yields a blocked result — the run must not start on the selected
 * auth.
 */

type ResolveAuthForSpawnInput = Readonly<{ parentSessionId: string | null;
    lentConnectedAccounts?: ReadLentConnectedAccounts;
    lentAccountsOwnMachine?: boolean;
    lentAccountsRequesterId?: string;
    requesterSessionBootstrap?: CapturedExecutionRunRunnerIdentity['requesterSessionBootstrap'] }> & Pick<
    Parameters<typeof resolveConnectedServiceAuthForSpawn>[0],
    | 'agentId'
    | 'agentLaunchTarget'
    | 'delivery'
    | 'connectedServicesBindingsRaw'
    | 'materializationKey'
    | 'sessionDirectory'
    | 'vendorResumeId'
    | 'allowQuotaExhaustedPoolLaunch'
    | 'admitTeamGroupMember'
    | 'refuseSharedPoolMember'
    | 'resumeReachabilityRequired'
    | 'reportOvertakenPool'
    | 'modelId'
    | 'resolveQualifiedPurposeBindingSnapshot'
    | 'signal'
> & Readonly<{ activateQualifiedPurposeBindings: (
    snapshot: AgentSpawnQualifiedPurposeBindingSnapshot,
    requesterContext?: RequesterSessionRuntimeContext | null,
    /** The owner that materializes this Run's lent accounts reads the purposes activated on it. */
    lentAccountsOwner?: ConnectedAccountPurposeBindingOwner,
) => Promise<Readonly<{ subjectId: string; dispose(): void | Promise<void> }>> }>;

type CapturedExecutionRunRunnerIdentity = Readonly<{
    /** Canonical tracked Session object, also used by the exact exit owner. */
    identity: object;
    parentSessionId: string | null;
    requesterAccountId?: string;
    usageLimitRecoveryPreference?: UsageLimitRecoveryAdmissionV1;
    teamCredentialBindings?: import('@happier-dev/protocol/teams').SessionTeamCredentialBindingIntentListV1;
    requesterSessionBootstrap?: import('@/daemon/sessionEncryption/requesterSessionCredentials').AdmittedRequesterSessionBootstrap;
    /**
     * Present whenever the Run's person has no sign-in here, also when they lent nothing: then these are its only accounts.
     * Such a Run has no refresh or switch target, because the account's own computer renews it.
     */
    lentConnectedAccounts?: ReadLentConnectedAccounts;
    lentAccountsOwnMachine?: boolean;
    /** The own Agents a guest's device sent for the Runs of this Session. */
    broughtAgents?: NonNullable<ConnectedServiceRunBroughtAgents>;
    isCurrent(): boolean;
}>;

type ExecutionRunRunnerIdentityResult = CapturedExecutionRunRunnerIdentity | RetainedRunStateReadFailure | null;

function runStateUnavailable(failure: RetainedRunStateReadFailure) {
    return { ok: false, errorCode: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.unavailable,
        failureCause: { phase: 'authentication', failureReason: 'unknown', retryable: true, actionCause: failure.failureCause } } as const;
}

export type ConnectedServiceRunTeamPoolMember = Parameters<NonNullable<ResolveAuthForSpawnInput['admitTeamGroupMember']>>[0];

type ResolveAuthForSpawn = (
    input: ResolveAuthForSpawnInput,
) => Promise<(NonNullable<Awaited<ReturnType<typeof resolveConnectedServiceAuthForSpawn>>>
    & Readonly<{ releaseAccountContext?: () => Promise<void>;
        requesterSessionRuntimeContext?: RequesterSessionRuntimeContext | null }>) | null>;

type RunPurposeBindingActivation = Readonly<{
    lease: ConnectedAccountPurposeBindingLease;
    /** Holds the lease when the accounts were lent to this Run. */
    lentAccountsOwner?: ConnectedAccountPurposeBindingOwner;
    releaseAccountContext?: () => Promise<void>;
}>;

type ExecutionRunAgentPurposeContributions =
    AgentSpawnPurposeContributions
    & Readonly<{
        catalogEntriesById?: Readonly<Record<
            string,
            Pick<AgentCatalogEntry, 'connectedServiceIds'>
        >>;
    }>;

export type ExecutionRunTargetRegistration = Readonly<{
    runKey: string;
    runnerPid: number;
    agentId: CatalogAgentId;
    materializationKey: string;
    connectedServicesBindingsRaw: unknown;
    connectedServiceSelectionsEnv: Readonly<Record<string, string>>;
    sessionId: string | null;
    sessionDirectory?: string | null;
    exactPurposeBindingSubjectId?: string;
    requesterSessionBootstrap?: CapturedExecutionRunRunnerIdentity['requesterSessionBootstrap'];
    agentLaunchMaterials?: AgentLaunchMaterialization;
}>;

/** The existing host registration callback; registration is captured runner custody, never wire input. */
export async function registerExecutionRunConnectedServicesTarget(input: Readonly<{
    registry: ConnectedServiceRuntimeRegistry;
    registration: ExecutionRunTargetRegistration;
    signal?: AbortSignal;
    withSessionAccountContext: <T>(sessionId: string | null, operation: (context: RequesterSessionRuntimeContext | null) => Promise<T>,
        attribution?: RequesterSessionRuntimeContext['bootstrap']['attribution'], signal?: AbortSignal,
        requesterSessionBootstrap?: CapturedExecutionRunRunnerIdentity['requesterSessionBootstrap']) => Promise<T>;
    assertSessionAccountCurrent: (sessionId: string | null, context: RequesterSessionRuntimeContext | null,
        attribution?: RequesterSessionRuntimeContext['bootstrap']['attribution'], signal?: AbortSignal) => Promise<void>;
}>): Promise<void> {
    const registration = input.registration;
    // Retryable Home failures occur during context resolution/currentness, before
    // synchronous local registration. Release is local retirement and aggregates
    // cleanup failures, so it cannot repeat this effect as a retryable Home read.
    await readRequesterHomeWithinActionLifetime(() => input.withSessionAccountContext(registration.sessionId, async context => {
        await input.assertSessionAccountCurrent(registration.sessionId, context, undefined, input.signal);
        input.registry.registerRunTarget({ runKey: registration.runKey, pid: registration.runnerPid, agentId: registration.agentId,
            materializationKey: registration.materializationKey, connectedServicesBindingsRaw: registration.connectedServicesBindingsRaw,
            connectedServiceSelectionsEnv: registration.connectedServiceSelectionsEnv,
            exactPurposeBindingSubjectId: registration.exactPurposeBindingSubjectId, sessionId: registration.sessionId,
            sessionDirectory: registration.sessionDirectory,
            ...(registration.agentLaunchMaterials ? { agentLaunchMaterials: registration.agentLaunchMaterials } : {}),
            ...(context ? { requesterWorkAttributionV1: context.bootstrap.attribution } : {}) });
    }, undefined, input.signal, registration.requesterSessionBootstrap), input.signal);
}

export type CreateExecutionRunConnectedServicesBridgeDeps = Readonly<{
    liveRunReattestation?: Pick<Parameters<typeof reattestRunningExecutionRunConnectedServices>[0], 'markers' | 'proveRunnerLive'>;
    recordRuntimeTurnCompleted?: (input: Readonly<{
        runId: string;
        parentSessionId: string | null;
        requesterSessionBootstrap?: CapturedExecutionRunRunnerIdentity['requesterSessionBootstrap'];
        target: ConnectedServiceRuntimeTarget;
        isCurrent(): boolean;
    }>) => Promise<void>;
    classifyRuntimeFailure?: (input: Readonly<{ target: ConnectedServiceRuntimeTarget; diagnostic: unknown }>) => Promise<ConnectedServiceRuntimeFailureClassification | null>;
    recoverRuntimeFailure?: (input: Readonly<{
        runId: string; parentSessionId: string | null; nativeResumeId: string | null; interruptedOriginId: string;
        requesterSessionBootstrap?: CapturedExecutionRunRunnerIdentity['requesterSessionBootstrap'];
        selection: ConnectedServiceChildSelection; classification: ConnectedServiceRuntimeFailureClassification;
        refreshCredential(): ReturnType<ConnectedServiceRunRuntimeAuthRefreshHandler>;
        isCurrent(): boolean; signal: AbortSignal;
        onRecoveryWaiting?: Parameters<ConnectedServiceRunRuntimeFailureRecoveryHandler>[2];
    }>) => ReturnType<ConnectedServiceRunRuntimeFailureRecoveryHandler>;
    getRunRuntimeTarget?: (runKey: string) => ConnectedServiceRuntimeTarget | null;
    isRunRecoveryTargetCurrent?: ConnectedServiceRuntimeRegistry['isRunRecoveryTargetCurrent'];
    adoptRunCredentialRevision?: ConnectedServiceRuntimeRegistry['adoptExactCredentialRevisionForRun'];
    resolveRunCredentialRevisionTarget?: ConnectedServiceRuntimeRegistry['resolveExactRunCredentialRevisionTarget'];
    resolveDaemonAuthBridge?: (serviceId: Parameters<ResolveDaemonAuthBridge>[0],
        requesterSessionBootstrap?: CapturedExecutionRunRunnerIdentity['requesterSessionBootstrap']) => ReturnType<ResolveDaemonAuthBridge>;
    recoverRejectedStart?: (input: Readonly<{
        parentSessionId: string | null;
        requesterSessionBootstrap?: CapturedExecutionRunRunnerIdentity['requesterSessionBootstrap'];
        selection: Extract<ConnectedServiceChildSelection, { kind: 'group' }>;
        modelId: string;
        isCurrent(): boolean;
    }>) => ReturnType<ConnectedServiceAuthGroupSwitchCoordinator<QualifiedConnectedAccountServiceRef>['switchAfterClassifiedFailure']>;
    resolveAuthForSpawn: ResolveAuthForSpawn;
    /** The requester's own native home for one Run. Null when isolation already gives the Agent another home. */
    prepareRequesterHome?(input: Readonly<{ runKey: string; agentId: CatalogAgentId; parentSessionId: string | null;
        sessionDirectory: string; signal?: AbortSignal }>): Promise<ConnectedServicesMaterialization | null>;
    registerRunTargets: (registration: ExecutionRunTargetRegistration, signal?: AbortSignal) => void | Promise<void>;
    unregisterRunTargets: (runKey: string) => void | Promise<void>;
    /** Run lifetime ends independently from an activation's target retirement. */
    finishRunRecovery?: (runKey: string) => Promise<void>;
    resolveRunMaterializedRoot: (input: Readonly<{
        runKey: string;
        agentId: CatalogAgentId;
        parentSessionId: string | null;
    }>) => string | null | Promise<string | null>;
    createAdoptedRootCleanup: (input: Readonly<{
        runKey: string;
        agentId: CatalogAgentId;
        materializedRoot: string;
        parentSessionId: string | null;
        recordedForTerminalCleanup?: true;
    }>) => (() => void | Promise<void>) | null | Promise<(() => void | Promise<void>) | null>;
    captureRunnerIdentity: (input: Readonly<{
        runnerPid: number;
        expectedParentSessionId?: string;
        /** Fresh materialization must belong to this runner's canonical retained Run. */
        runId?: string;
        controllerOccurrenceId?: string;
        /** Only a home is prepared; no Account custody follows from this identity. */
        requesterHome?: true;
        selectedDirectTeamAccount?: true;
        ownAgentDefinitionId?: string;
    }>) => ExecutionRunRunnerIdentityResult | Promise<ExecutionRunRunnerIdentityResult>;
    acquireAgentPurposeContributions: (input: Readonly<{
        agentId: CatalogAgentId;
    }>) => Promise<Readonly<{
        contributions: ExecutionRunAgentPurposeContributions;
        catalogEntry?: AgentCatalogEntry | null;
        prepareTeamPoolAccount?(input: Readonly<{
            member: ConnectedServiceRunTeamPoolMember;
            connectedServices: ConnectedServiceBindingsV2;
            backendTarget: BackendTargetRefV1 | BackendTargetRefV2Input;
            modelId?: string;
            preferredModelId?: string;
            directory: string;
            signal?: AbortSignal;
        }>): Promise<ConnectedServiceRunTeamPoolSelection>;
        isCurrent(): boolean;
        release(): Promise<void>;
    }>>;
    purposeBindingOwner: Readonly<{
        activatePurposeBindings(input: Parameters<ConnectedAccountPurposeBindingOwner['activatePurposeBindings']>[0],
            context: Readonly<{ parentSessionId: string | null; signal?: AbortSignal;
                lentConnectedAccounts?: Readonly<{ read: ReadLentConnectedAccounts; requesterAccountId?: string; connectedServices: unknown; owner?: ConnectedAccountPurposeBindingOwner }>;
                requesterSessionRuntimeContext?: RequesterSessionRuntimeContext | null;
                requesterSessionBootstrap?: CapturedExecutionRunRunnerIdentity['requesterSessionBootstrap'] }>): RunPurposeBindingActivation | Promise<RunPurposeBindingActivation>;
    }>;
    requestAuthRegistry: Pick<
        ConnectedAccountRequestAuthSubjectRegistry,
        'activate' | 'retire'
    >;
    resolveRequestAuthHttpPort: () => number;
    createRedactionLease: () => Readonly<{
        add(values: readonly string[]): void;
        close(): void;
    }>;
    clearTerminalCleanupReceipt: (runKey: string) => Promise<void>;
}>;

export type LentRunAccounts = Readonly<{ connectedAccountsOwner: ConnectedAccountPurposeBindingOwner; exactPurposeBindingSubjectId: string }>;

/** Host-only route. Native placement never comes from a daemon HTTP request. */
export type MaterializeMemberRunConnectedServices = (
    request: Omit<ConnectedServiceRunMaterializeRequest, 'activationId'>,
    options: Readonly<{ signal?: AbortSignal; target: AgentLaunchMaterializationTarget;
        receive(material: AgentLaunchMaterialization): void }>,
) => Promise<Awaited<ReturnType<typeof import('@/daemon/controlClient').requestExecutionRunConnectedServicesMaterialization>>>;

export type ExecutionRunConnectedServicesBridge = Readonly<{
    materialize: ConnectedServiceRunMaterializationHandler;
    materializeForMember: MaterializeMemberRunConnectedServices;
    readBroughtAgents: ConnectedServiceRunBroughtAgentsReader;
    /** A Run on lent accounts keeps them until it ends. Null for a Run whose accounts can change, which its target answers. */
    readLentRunCurrent: (input: Readonly<{ runId: string; runnerPid: number }>) => boolean | null;
    /** Where such a Run's Agent finds the accounts opened for it. They may differ from its Session's. */
    readLentRunAccounts: (input: Readonly<{ runId: string; runnerIdentity: object }>) => LentRunAccounts | null;
    release: ConnectedServiceRunReleaseHandler;
    recoverRejectedStart: ConnectedServiceRunRejectedStartHandler;
    refreshRuntimeAuth: ConnectedServiceRunRuntimeAuthRefreshHandler;
    recoverRuntimeFailure: ConnectedServiceRunRuntimeFailureRecoveryHandler;
    beginProviderRequest: (runId: string, startedAtNs?: bigint) => Readonly<{ scopeId: string; record: (failure: ConnectedServiceRuntimeFailureClassification | null) => void }> | undefined;
    recordRequestAuthUsageLimit: (authority: object, failure: ConnectedServiceRuntimeFailureClassification) => void;
    completeRuntimeTurn: ConnectedServiceRunRuntimeTurnCompletedHandler;
    reattestLiveMaterialization: (input: Pick<Parameters<typeof reattestRunningExecutionRunConnectedServices>[0], 'runId' | 'runnerPid' | 'registration'>) => Promise<boolean>;
    adoptLiveMaterialization: (input: Readonly<{
        runId: string;
        runnerPid: number;
        sessionId: string;
        persistedLaunch: unknown;
    }>) => Promise<boolean>;
    cleanupTerminalMaterialization: (input: Readonly<{
        runId: string;
        runnerPid: number;
        sessionId: string | null;
        /** Existing retained marker cleanup fact, never fresh launch authority. */
        materializedRoot?: string | null;
        receipt: unknown;
    }>) => Promise<boolean>;
    releaseForRunnerExit: (input: Readonly<{
        runnerPid: number;
        runnerIdentity: object;
    }>) => Promise<void>;
}>;

type RunReleaseEntry = {
    modelId: string | null;
    selections: ReadonlyMap<string, ConnectedServiceChildSelection> | null;
    isCurrent(): boolean;
    lent: boolean;
    lentAccounts?: LentRunAccounts;
    /** The other person this Run is for; their access is all it may use. */
    requester?: CapturedExecutionRunRunnerIdentity['requesterSessionBootstrap'];
    activationId: string;
    /**
     * A failed daemon-replacement adoption may retain only exact root-cleanup
     * custody. It must never be mistaken for fresh purpose/request-auth/run
     * target authority on a later idempotent recovery attempt.
     */
    authorityActive: boolean;
    runKey: string;
    runnerPid: number;
    runnerIdentity: object;
    agentId: CatalogAgentId;
    cleanupOnFailure: (() => void | Promise<void>) | null;
    cleanupOnExit: (() => void | Promise<void>) | null;
    releaseMaterializationAccountContext: (() => Promise<void>) | null;
    releasePurposeBindingAccountContext: (() => Promise<void>) | null;
    cleanupPromise: Promise<void> | null;
    stopObservingMaterializationCancellation?: () => void;
    retiring: boolean;
    targetsMayBeRegistered: boolean;
    purposeBindingLease: ConnectedAccountPurposeBindingLease | null;
    requestAuthCapability: ConnectedAccountRequestAuthCapabilityDescriptor | null;
    requestAuthCapabilityRetired: boolean;
    redactionLease: Readonly<{ close(): void }> | null;
    redactionLeaseClosed: boolean;
    contributionLease: Readonly<{ release(): Promise<void> }> | null;
    contributionLeaseReleased: boolean;
};

type PendingRunMaterialization = Readonly<{
    runKey: string;
    runnerPid: number;
    runnerIdentity: object;
}>;

function blocked(errorMessage: string): Readonly<{
    ok: false;
    errorCode: typeof CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.blocked;
    errorMessage: string;
}> {
    return {
        ok: false,
        errorCode: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.blocked,
        errorMessage,
    };
}

function buildRunKey(input: Pick<ConnectedServiceRunMaterializeRequest, 'runId'>): string {
    return input.runId.trim();
}

function readRuntimeIdentityEnv(env: Readonly<Record<string, string>>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(env)) {
        if (
            key === HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY
            || key.endsWith('CONNECTED_SERVICE_SELECTION_IDENTITY')
        ) {
            out[key] = value;
        }
    }
    return out;
}

export function createExecutionRunConnectedServicesBridge(
    deps: CreateExecutionRunConnectedServicesBridgeDeps,
): ExecutionRunConnectedServicesBridge {
    const retainedCleanupByRunKey = new Map<string, RunReleaseEntry>();
    type RequestEvidence = { scopeId: string; refusal: {
        classification: ConnectedServiceRuntimeFailureClassification;
        startedAtNs?: bigint;
    } | null };
    const requestAuthEvidence = new WeakMap<object, RequestEvidence>();
    const beginRequestEvidence = (authority: object): RequestEvidence => {
        const evidence = { scopeId: randomUUID(), refusal: null };
        requestAuthEvidence.set(authority, evidence);
        return evidence;
    };
    const pendingMaterializationByRunKey =
        new Map<string, PendingRunMaterialization>();
    const mutationTailByRunKey = new Map<string, Promise<void>>();

    const withRunKeyMutation = async <T>(
        runKey: string,
        operation: () => Promise<T>,
    ): Promise<T> => {
        const prior = mutationTailByRunKey.get(runKey) ?? Promise.resolve();
        let complete!: () => void;
        const ownCompletion = new Promise<void>((resolve) => {
            complete = resolve;
        });
        const tail = prior.catch(() => undefined).then(
            async () => await ownCompletion,
        );
        mutationTailByRunKey.set(runKey, tail);
        await prior.catch(() => undefined);
        try {
            return await operation();
        } finally {
            complete();
            if (mutationTailByRunKey.get(runKey) === tail) {
                mutationTailByRunKey.delete(runKey);
            }
        }
    };

    const cleanupEntry = async (
        entry: RunReleaseEntry,
        options: Readonly<{
            beforeAdmission?: boolean;
            skipFilesystem?: boolean;
            clearTerminalReceipt?: boolean;
            preserveRecovery?: boolean;
            preserveRegisteredTargets?: boolean;
        }> = {},
    ): Promise<boolean> => {
        entry.cleanupPromise ??= (async () => {
            // Currentness is revoked synchronously before capability or materialized-root I/O.
            entry.retiring = true;
            entry.stopObservingMaterializationCancellation?.();
            entry.stopObservingMaterializationCancellation = undefined;
            entry.purposeBindingLease?.dispose();
            if (entry.targetsMayBeRegistered && !options.preserveRegisteredTargets) {
                entry.targetsMayBeRegistered = false;
                await deps.unregisterRunTargets(entry.runKey);
            }
            if (!options.preserveRecovery) await deps.finishRunRecovery?.(entry.runKey);
            if (
                entry.requestAuthCapability
                && !entry.requestAuthCapabilityRetired
            ) {
                entry.requestAuthCapabilityRetired = true;
                try {
                    await deps.requestAuthRegistry.retire(
                        entry.requestAuthCapability,
                    );
                } catch (error) {
                    // Registry retirement removes authority synchronously. A later full-root cleanup
                    // is the bounded filesystem fallback for a failed capability-file unlink.
                    logger.warn(
                        '[DAEMON RUN] Execution-run request-auth capability file cleanup failed',
                        {
                            runId: entry.runKey,
                            error: sanitizeConnectedServiceDiagnosticError(error),
                        },
                    );
                }
            }
            if (entry.redactionLease && !entry.redactionLeaseClosed) {
                entry.redactionLeaseClosed = true;
                entry.redactionLease.close();
            }
            if (entry.contributionLease && !entry.contributionLeaseReleased) {
                entry.contributionLeaseReleased = true;
                await entry.contributionLease.release().catch((error) => {
                    logger.warn(
                        '[DAEMON RUN] Execution-run Agent contribution lease release failed',
                        {
                            runId: entry.runKey,
                            error: sanitizeConnectedServiceDiagnosticError(error),
                        },
                    );
                });
            }
            if (entry.releasePurposeBindingAccountContext) {
                await entry.releasePurposeBindingAccountContext();
                entry.releasePurposeBindingAccountContext = null;
            }
            if (!options.skipFilesystem) {
                const cleanupFilesystem = options.beforeAdmission
                    ? entry.cleanupOnFailure ?? entry.cleanupOnExit
                    : entry.cleanupOnExit;
                await cleanupFilesystem?.();
                if (options.clearTerminalReceipt !== false) {
                    await deps.clearTerminalCleanupReceipt(entry.runKey);
                }
                if (entry.releaseMaterializationAccountContext) {
                    await entry.releaseMaterializationAccountContext();
                    entry.releaseMaterializationAccountContext = null;
                }
            }
        })();
        try {
            await entry.cleanupPromise;
        } catch (error) {
            entry.cleanupPromise = null;
            logger.warn(
                '[DAEMON RUN] Execution-run connected services cleanup failed',
                {
                    runId: entry.runKey,
                    error: sanitizeConnectedServiceDiagnosticError(error),
                },
            );
            return false;
        }
        if (retainedCleanupByRunKey.get(entry.runKey) === entry) {
            retainedCleanupByRunKey.delete(entry.runKey);
        }
        return true;
    };

    const cleanupPriorRunKey = async (runKey: string): Promise<boolean> => {
        const previousEntry = retainedCleanupByRunKey.get(runKey);
        return previousEntry ? await cleanupEntry(previousEntry) : true;
    };

    const unregisterPreservedRecoveryTarget = async (entry: RunReleaseEntry | null | undefined): Promise<void> => {
        if (!entry?.targetsMayBeRegistered) return;
        entry.targetsMayBeRegistered = false;
        await deps.unregisterRunTargets(entry.runKey);
    };

    const cleanupUnadmittedMaterialization = async (input: Readonly<{
        runKey: string;
        cleanupFilesystem: (() => void | Promise<void>) | null;
        releaseAccountContext?: () => Promise<void>;
        contributionLease: Readonly<{ release(): Promise<void> }>;
    }>): Promise<void> => {
        const cleanupResults = await Promise.allSettled([
            Promise.resolve().then(async () => {
                try {
                    await input.cleanupFilesystem?.();
                } finally {
                    await input.releaseAccountContext?.();
                }
            }),
            Promise.resolve().then(async () => {
                await input.contributionLease.release();
            }),
        ]);
        for (const result of cleanupResults) {
            if (result.status === 'fulfilled') continue;
            logger.warn(
                '[DAEMON RUN] Unadmitted execution-run materialization cleanup failed',
                {
                    runId: input.runKey,
                    error: sanitizeConnectedServiceDiagnosticError(result.reason),
                },
            );
        }
    };

    const prepareEntry = async (input: Readonly<{
        activationId: string;
        modelId?: string;
        runKey: string;
        runnerPid: number;
        agentId: CatalogAgentId;
        runner: CapturedExecutionRunRunnerIdentity;
        connectedServicesBindings: Parameters<
            typeof resolveQualifiedPurposeBindingSnapshotForAgentSpawn
        >[0]['bindings'];
        qualifiedPurposeBindingSnapshot?: AgentSpawnQualifiedPurposeBindingSnapshot | null;
        materializedRoot: string | null;
        requestAuthMaterializedRoot: string | null;
        env: Readonly<Record<string, string>>;
        cleanupOnFailure: (() => void | Promise<void>) | null;
        cleanupOnExit: (() => void | Promise<void>) | null;
        releaseMaterializationAccountContext?: (() => Promise<void>) | null;
        requesterSessionRuntimeContext?: RequesterSessionRuntimeContext | null;
        signal?: AbortSignal;
        contributionLease?: Awaited<
            ReturnType<
                CreateExecutionRunConnectedServicesBridgeDeps[
                    'acquireAgentPurposeContributions'
                ]
            >
        >;
    }>): Promise<RunReleaseEntry> => {
        const contributionLeaseProvided = input.contributionLease !== undefined;
        const contributionLease =
            input.contributionLease
            ?? await deps.acquireAgentPurposeContributions({
                agentId: input.agentId,
            });
        let purposeBindingLease: ConnectedAccountPurposeBindingLease | null =
            null;
        let releasePurposeBindingAccountContext: (() => Promise<void>) | null = null;
        let requestAuthCapability:
            ConnectedAccountRequestAuthCapabilityDescriptor
            | null = null;
        let redactionLease:
            ReturnType<CreateExecutionRunConnectedServicesBridgeDeps[
                'createRedactionLease'
            ]>
            | null = null;
        let activationOpen = true;
        let lentAccounts: LentRunAccounts | undefined;
        let entry: RunReleaseEntry | null = null;
        try {
            const purposeSnapshot = input.qualifiedPurposeBindingSnapshot !== undefined
                ? input.qualifiedPurposeBindingSnapshot
                : resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
                    agentId: input.agentId,
                    bindings: input.connectedServicesBindings,
                    teamCredentialBindings: input.runner.teamCredentialBindings,
                    contributions: contributionLease.contributions,
                    catalogEntry: contributionLease.catalogEntry,
                });
            const requestAuthPurposeBindings =
                resolveQualifiedRequestAuthPurposeBindingsFromSnapshot(
                    purposeSnapshot,
                );
            const subjectIsCurrent = (): boolean => {
                if (
                    !input.runner.isCurrent()
                    || !contributionLease.isCurrent()
                ) {
                    return false;
                }
                if (activationOpen) return true;
                return entry !== null
                    && !entry.retiring
                    && retainedCleanupByRunKey.get(input.runKey) === entry;
            };
            if (purposeSnapshot?.purposes.length) {
                const activation =
                    await deps.purposeBindingOwner.activatePurposeBindings({
                        subject: {
                            kind: 'execution_run',
                            runId: input.runKey,
                            runnerPid: input.runnerPid,
                            agentId: input.agentId,
                            isCurrent: subjectIsCurrent,
                        },
                        purposes: purposeSnapshot.purposes,
                        bindings: purposeSnapshot.bindings,
                        ...(purposeSnapshot.directMaterialOrigins
                            ? { directMaterialOrigins: purposeSnapshot.directMaterialOrigins }
                            : {}),
                    }, { parentSessionId: input.runner.parentSessionId, requesterSessionBootstrap: input.runner.requesterSessionBootstrap,
                        ...(input.runner.lentConnectedAccounts ? { lentConnectedAccounts: {
                            read: input.runner.lentConnectedAccounts, requesterAccountId: input.runner.requesterAccountId, connectedServices: input.connectedServicesBindings } } : {}),
                        requesterSessionRuntimeContext: input.requesterSessionRuntimeContext,
                        ...(input.signal ? { signal: input.signal } : {}) });
                purposeBindingLease = activation.lease;
                if (activation.lentAccountsOwner) lentAccounts = { connectedAccountsOwner: activation.lentAccountsOwner,
                    exactPurposeBindingSubjectId: activation.lease.subjectId };
                releasePurposeBindingAccountContext = activation.releaseAccountContext ?? null;
            }
            if (requestAuthPurposeBindings.length > 0) {
                const legacyConnectedServiceCatalogAgent =
                    isLegacyServiceKeyedCompatibilityCatalogAgent(
                        contributionLease.contributions.catalogEntriesById?.[
                            input.agentId
                        ],
                    );
                const capabilityPath =
                    input.requestAuthMaterializedRoot
                        ? resolveConnectedAccountRequestAuthCapabilityPath(
                            input.requestAuthMaterializedRoot,
                        )
                        : '';
                if (
                    !purposeBindingLease
                    || !purposeSnapshot?.requestAuthUses?.length
                    || !input.requestAuthMaterializedRoot
                    || input.env[
                        CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV
                    ] !== capabilityPath
                ) {
                    throw new Error(
                        'execution_run_request_auth_materialization_unavailable',
                    );
                }
                redactionLease = deps.createRedactionLease();
                requestAuthCapability =
                    await deps.requestAuthRegistry.activate({
                        subject: {
                            ...scopeConnectedAccountPurposeBindingLease({
                                lease: purposeBindingLease,
                                subjectId: purposeBindingLease.subjectId,
                                ...(input.runner.parentSessionId ? { parentSessionId: input.runner.parentSessionId } : {}),
                                uses: purposeSnapshot.requestAuthUses,
                                ...(legacyConnectedServiceCatalogAgent
                                    ? {
                                        legacyServiceKeyedCompatibility:
                                            true as const,
                                    }
                                    : {}),
                                registerRedaction: redactionLease.add,
                            }),
                            readUsageLimitRecoveryPreference: () => input.runner.usageLimitRecoveryPreference,
                        },
                        materializedRootDir: input.requestAuthMaterializedRoot,
                        materializationId: input.runKey,
                        httpPort: deps.resolveRequestAuthHttpPort(),
                    });
                if (requestAuthCapability.path !== capabilityPath) {
                    throw new Error(
                        'execution_run_request_auth_capability_path_mismatch',
                    );
                }
            }
            if (!subjectIsCurrent()) {
                throw new Error('execution_run_authority_not_current');
            }
            entry = {
                modelId: input.modelId ?? null,
                selections: readConnectedServiceChildSelectionsFromEnv(input.env),
                isCurrent: subjectIsCurrent,
                lent: input.runner.lentConnectedAccounts !== undefined,
                ...(lentAccounts ? { lentAccounts } : {}),
                ...(input.runner.requesterSessionBootstrap ? { requester: input.runner.requesterSessionBootstrap } : {}),
                activationId: input.activationId,
                authorityActive: true,
                runKey: input.runKey,
                runnerPid: input.runnerPid,
                runnerIdentity: input.runner.identity,
                agentId: input.agentId,
                cleanupOnFailure: input.cleanupOnFailure,
                cleanupOnExit: input.cleanupOnExit,
                releaseMaterializationAccountContext: input.releaseMaterializationAccountContext ?? null,
                releasePurposeBindingAccountContext,
                cleanupPromise: null,
                retiring: false,
                targetsMayBeRegistered: false,
                purposeBindingLease,
                requestAuthCapability,
                requestAuthCapabilityRetired: false,
                redactionLease,
                redactionLeaseClosed: false,
                contributionLease,
                contributionLeaseReleased: false,
            };
            retainedCleanupByRunKey.set(input.runKey, entry);
            if (purposeBindingLease?.requestAuth) beginRequestEvidence(purposeBindingLease.requestAuth);
            activationOpen = false;
            return entry;
        } catch (error) {
            activationOpen = false;
            purposeBindingLease?.dispose();
            if (requestAuthCapability) {
                await deps.requestAuthRegistry
                    .retire(requestAuthCapability)
                    .catch(() => undefined);
            }
            redactionLease?.close();
            if (!contributionLeaseProvided) {
                await contributionLease.release().catch(() => undefined);
            }
            await releasePurposeBindingAccountContext?.();
            throw error;
        }
    };

    const adoptLiveMaterialization: ExecutionRunConnectedServicesBridge[
        'adoptLiveMaterialization'
    ] = async (input) => {
        const normalized =
            normalizePersistedExecutionRunConnectedServicesLaunchV1(
                input.persistedLaunch,
            );
        if (
            !normalized
            || !isPersistedExecutionRunConnectedServicesLaunchIdentityExact({
                markerRunId: input.runId,
                normalized,
            })
        ) {
            return false;
        }
        const registration = normalized.registration;
        const registrationAgentId = registration.agentId;
        if (
            registration.materializationKey !== registration.runKey
            || !isCatalogAgentId(registrationAgentId)
        ) {
            return false;
        }
        return await withRunKeyMutation(registration.runKey, async () => {
            const runner = await deps.captureRunnerIdentity({
                runnerPid: input.runnerPid,
                expectedParentSessionId: input.sessionId,
            });
            if (!runner || 'failureCause' in runner || !runner.isCurrent()) return false;
            const current = retainedCleanupByRunKey.get(registration.runKey);
            const matchesCurrentRunner = Boolean(
                current
                && !current.retiring
                && current.runnerPid === input.runnerPid
                && current.runnerIdentity === runner.identity
                && current.agentId === registration.agentId
                && (
                    registration.activationId === undefined
                    || current.activationId === registration.activationId
                )
            );
            if (matchesCurrentRunner && current?.authorityActive) {
                return true;
            }

            // A run key names one execution-run materialization. A distinct
            // live runner claiming that key cannot safely inherit or replace
            // the incumbent's cleanup: doing either would either delete the
            // incumbent root or leave the newly discovered root without a
            // release/exit fence. Refuse before creating an unowned cleanup
            // closure; the existing entry remains the sole exact custody.
            if (current && !matchesCurrentRunner) {
                logger.debug(
                    '[DAEMON RUN] Execution-run adoption refused for conflicting live run-key custody',
                    { runId: input.runId, runnerPid: input.runnerPid },
                );
                return false;
            }

            // Retain any disposable-root cleanup separately from runtime authority.
            // Durable provider homes deliberately have no root cleanup; exact runner
            // and contribution custody below still decide whether adoption is valid.
            let cleanupOnExit: (() => void | Promise<void>) | null = null;
            let cleanupOnlyEntry: RunReleaseEntry | null = null;
            if (registration.materializedRoot) {
                cleanupOnExit = matchesCurrentRunner && current
                    ? current.cleanupOnExit
                    : await deps.createAdoptedRootCleanup({
                        runKey: registration.runKey,
                        agentId: registrationAgentId,
                        materializedRoot: registration.materializedRoot,
                        parentSessionId: runner.parentSessionId,
                    });
                if (!current) {
                    cleanupOnlyEntry = {
                        modelId: null,
                        selections: null,
                        isCurrent: () => false,
                        lent: false,
                        activationId: registration.activationId ?? randomUUID(),
                        authorityActive: false,
                        runKey: registration.runKey,
                        runnerPid: input.runnerPid,
                        runnerIdentity: runner.identity,
                        agentId: registrationAgentId,
                        cleanupOnFailure: null,
                        cleanupOnExit,
                        releaseMaterializationAccountContext: null,
                        releasePurposeBindingAccountContext: null,
                        cleanupPromise: null,
                        retiring: false,
                        targetsMayBeRegistered: false,
                        purposeBindingLease: null,
                        requestAuthCapability: null,
                        requestAuthCapabilityRetired: false,
                        redactionLease: null,
                        redactionLeaseClosed: false,
                        contributionLease: null,
                        contributionLeaseReleased: false,
                    };
                    retainedCleanupByRunKey.set(
                        registration.runKey,
                        cleanupOnlyEntry,
                    );
                } else if (matchesCurrentRunner) {
                    cleanupOnlyEntry = current;
                }
            }
            // Reattach the surviving Run using the current trusted contribution. Run and
            // requester custody remain bound independently of the plugin source generation.
            let contributionLease: Awaited<ReturnType<
                CreateExecutionRunConnectedServicesBridgeDeps[
                    'acquireAgentPurposeContributions'
                ]
            >>;
            try {
                contributionLease = await deps.acquireAgentPurposeContributions({
                    agentId: registrationAgentId,
                });
            } catch (error) {
                logger.debug(
                    '[DAEMON RUN] Execution-run adoption refused while recovering Agent contribution authority',
                    {
                        runId: input.runId,
                        runnerPid: input.runnerPid,
                        error: error instanceof Error ? error.message : String(error),
                    },
                );
                return false;
            }
            // The cleanup-only entry above is this exact root's existing
            // custody. Reusing it through the authority transition prevents a
            // valid A→B recovery from deleting B's root before it is admitted.
            if (!cleanupOnlyEntry && !(await cleanupPriorRunKey(registration.runKey))) {
                await contributionLease.release().catch(() => undefined);
                return false;
            }
            let entry: RunReleaseEntry | null = null;
            try {
                const requestAuthMaterializedRoot = await deps.resolveRunMaterializedRoot({
                    runKey: registration.runKey,
                    agentId: registrationAgentId,
                    parentSessionId: runner.parentSessionId,
                });
                entry = await prepareEntry({
                    activationId: registration.activationId ?? randomUUID(),
                    runKey: registration.runKey,
                    runnerPid: input.runnerPid,
                    agentId: registrationAgentId,
                    runner,
                    contributionLease,
                    connectedServicesBindings:
                        registration.connectedServicesBindings,
                    materializedRoot: registration.materializedRoot,
                    requestAuthMaterializedRoot,
                    env: requestAuthMaterializedRoot
                        ? {
                            [CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV]:
                                resolveConnectedAccountRequestAuthCapabilityPath(
                                    requestAuthMaterializedRoot,
                                ),
                        }
                        : {},
                    cleanupOnFailure: null,
                    cleanupOnExit,
                });
                entry.targetsMayBeRegistered = !entry.lent;
                if (!entry.lent) await deps.registerRunTargets({
                    runKey: registration.runKey,
                    runnerPid: input.runnerPid,
                    agentId: registrationAgentId,
                    materializationKey: registration.materializationKey,
                    connectedServicesBindingsRaw:
                        registration.connectedServicesBindings,
                    connectedServiceSelectionsEnv:
                        registration.connectedServiceSelectionsEnv,
                    ...(entry.purposeBindingLease ? { exactPurposeBindingSubjectId: entry.purposeBindingLease.subjectId } : {}),
                    sessionId: runner.parentSessionId,
                    requesterSessionBootstrap: runner.requesterSessionBootstrap,
                    sessionDirectory: registration.sessionDirectory,
                });
                if (!entry.isCurrent()) throw new Error('execution_run_runner_retired');
                return true;
            } catch (error) {
                if (entry) {
                    // The entry owns the lease once `prepareEntry` returns it.
                    await cleanupEntry(entry, { skipFilesystem: true });
                    // `prepareEntry` temporarily replaces the cleanup-only
                    // incumbent while authority is staged. If target
                    // registration fails, restore that exact root custody;
                    // no authority survives, but release/runner-exit must still
                    // delete the already-materialized root exactly once.
                    if (
                        cleanupOnlyEntry
                        && !cleanupOnlyEntry.retiring
                        && runner.isCurrent()
                        && !retainedCleanupByRunKey.has(registration.runKey)
                    ) {
                        retainedCleanupByRunKey.set(
                            registration.runKey,
                            cleanupOnlyEntry,
                        );
                    }
                } else {
                    await contributionLease.release().catch(() => undefined);
                }
                logger.debug(
                    '[DAEMON RUN] Exact execution-run request-auth adoption failed closed',
                    {
                        runId: input.runId,
                        runnerPid: input.runnerPid,
                        error:
                            error instanceof Error
                                ? error.message
                                : String(error),
                    },
                );
                return false;
            }
        });
    };

    const materialize = async (input: ConnectedServiceRunMaterializeRequest, signal?: AbortSignal,
        memberLaunch?: Parameters<MaterializeMemberRunConnectedServices>[1]): ReturnType<ConnectedServiceRunMaterializationHandler> => {
        signal?.throwIfAborted();
        const runKey = buildRunKey(input);
        return await withRunKeyMutation(runKey, async () => {
            signal?.throwIfAborted();
            const agentId = input.agentId.trim();
            if (!isCatalogAgentId(agentId)) {
                return blocked(`Execution-run connected services are not supported for backend '${agentId}'`);
            }

            const runner = await deps.captureRunnerIdentity({
                runnerPid: input.runnerPid,
                runId: input.runId,
                ...(input.controllerOccurrenceId ? { controllerOccurrenceId: input.controllerOccurrenceId } : {}),
                ...(input.requesterHome ? { requesterHome: true as const } : {}),
                ...(parseConnectedServiceBindingSelections(input.connectedServices).some(selection =>
                    selection.kind === 'team_resource' && selection.deliveryMode === 'direct') ? { selectedDirectTeamAccount: true as const } : {}),
            });
            if (runner && 'failureCause' in runner) return runStateUnavailable(runner);
            if (!runner || !runner.isCurrent()) {
                return blocked(
                    'Execution-run connected services runner identity is not current',
                );
            }
            signal?.throwIfAborted();
            // The sealed Run record owns continuation identity. A runner's
            // materialize request is also used during native launch, before
            // the provider is opened, and must not turn a retained Run into
            // a fresh home merely because this is not auth-failure recovery.
            const retained = await readRetainedRunStateForConnectedServices(runKey);
            if ('failureCause' in retained) return runStateUnavailable(retained);
            const retainedRun = retained.record;
            const retainedTarget = retainedRun?.state.launch?.runnerAgentTarget ?? retainedRun?.state.backendTarget;
            if (retainedRun && (retainedRun.state.sessionId !== runner.parentSessionId
                || ((retainedTarget && readExecutionRunAgentDefinition(retainedTarget)?.id)
                    ?? retainedRun.state.backendId) !== agentId)) {
                return blocked('Retained execution-run identity does not match this materialization.');
            }
            const nativeResumeId = input.recovery ? input.recovery.nativeResumeId
                : (retainedRun?.state.resumeHandle?.kind === 'provider_session.v1'
                    ? retainedRun.state.resumeHandle.providerSessionId : null);
            const recoveryEntry = input.recovery ? retainedCleanupByRunKey.get(runKey) ?? null : null;
            if (input.recovery && (!recoveryEntry || recoveryEntry.activationId !== input.recovery.activationId
                || recoveryEntry.runnerPid !== input.runnerPid || recoveryEntry.runnerIdentity !== runner.identity
                || recoveryEntry.agentId !== agentId || !recoveryEntry.authorityActive || recoveryEntry.retiring || !recoveryEntry.isCurrent())) {
                return blocked('Execution-run recovery activation is not current');
            }
            // The existing materializer copies this Run's private state from its retained root
            // before promotion. Retire credentials/capabilities while keeping that checkpoint.
            if (!(recoveryEntry ? await cleanupEntry(recoveryEntry, {
                skipFilesystem: true,
                preserveRecovery: true,
                preserveRegisteredTargets: true,
            }) : await cleanupPriorRunKey(runKey))) {
                await unregisterPreservedRecoveryTarget(recoveryEntry);
                return blocked(
                    'Previous run materialization cleanup failed',
                );
            }
            if (recoveryEntry) {
                // Keep the existing cleanup-only custody if replacement fails before admission.
                // A later exact release still removes this owned root; it grants no new auth.
                recoveryEntry.authorityActive = false;
                recoveryEntry.cleanupPromise = null;
                retainedCleanupByRunKey.set(runKey, recoveryEntry);
            }

            const pendingMaterialization: PendingRunMaterialization = {
                runKey,
                runnerPid: input.runnerPid,
                runnerIdentity: runner.identity,
            };
            pendingMaterializationByRunKey.set(runKey, pendingMaterialization);
            try {
                let contributionLease: Awaited<
                    ReturnType<
                        CreateExecutionRunConnectedServicesBridgeDeps[
                            'acquireAgentPurposeContributions'
                        ]
                    >
                >;
                try {
                    contributionLease =
                        await deps.acquireAgentPurposeContributions({ agentId });
                } catch (error) {
                    return blocked(sanitizeConnectedServiceDiagnosticError(
                        error instanceof Error
                            ? error
                            : 'Agent purpose contributions are unavailable',
                    ));
                }
                if (signal?.aborted || !runner.isCurrent()) {
                    await cleanupUnadmittedMaterialization({
                        runKey,
                        cleanupFilesystem: null,
                        contributionLease,
                    });
                    return blocked(
                        'Execution-run connected services runner identity is not current',
                    );
                }
                const teamHandoff: { selected?: Readonly<{
                    selection: ConnectedServiceRunTeamPoolSelection;
                    soleSelection: boolean;
                }> } = {};
                let resolved: Awaited<ReturnType<ResolveAuthForSpawn>>;
                try {
                    if (input.requesterHome) {
                        if (!deps.prepareRequesterHome) throw new Error('agent_native_home_unavailable');
                        const home = await deps.prepareRequesterHome({ runKey, agentId, parentSessionId: runner.parentSessionId,
                            sessionDirectory: input.cwd, ...(signal ? { signal } : {}) });
                        resolved = { ...(home ?? { env: {}, cleanupOnFailure: null, cleanupOnExit: null }),
                            connectedServicesBindings: { v: 2, bindingsByServiceId: {} }, qualifiedPurposeBindingSnapshot: null };
                    } else resolved = await deps.resolveAuthForSpawn({
                        signal,
                        reportOvertakenPool: true,
                        ...(memberLaunch ? { agentLaunchTarget: memberLaunch.target } : {}),
                        parentSessionId: runner.parentSessionId,
                        requesterSessionBootstrap: runner.requesterSessionBootstrap,
                        delivery: {
                            requesterAccountId: runner.lentConnectedAccounts || runner.requesterSessionBootstrap?.allowNativeAccountCredentials === false
                                ? null : memberLaunch?.target.memberIdentity?.requester.accountId
                                    ?? runner.requesterSessionBootstrap?.attribution.accountId ?? runner.requesterAccountId ?? null,
                            ...(runner.parentSessionId ? { sessionId: runner.parentSessionId } : {}),
                        },
                        ...(runner.lentConnectedAccounts ? { lentConnectedAccounts: runner.lentConnectedAccounts,
                            lentAccountsOwnMachine: runner.lentAccountsOwnMachine, lentAccountsRequesterId: runner.requesterAccountId } : {}),
                        agentId,
                        connectedServicesBindingsRaw: input.connectedServices,
                        materializationKey: runKey,
                        sessionDirectory: input.cwd,
                        vendorResumeId: nativeResumeId,
                        ...(!input.recovery && !runner.lentConnectedAccounts
                            && !runner.requesterSessionBootstrap && runner.lentAccountsOwnMachine === true ? {
                                admitTeamGroupMember: async (member, soleSelection) => {
                                    if (!retainedTarget || !contributionLease.prepareTeamPoolAccount) {
                                        throw new SessionTeamCredentialLaunchUnavailableError();
                                    }
                                    const selection = await contributionLease.prepareTeamPoolAccount({
                                        member, connectedServices: input.connectedServices, backendTarget: retainedTarget, directory: input.cwd, signal,
                                        ...(input.preferTeamPoolModel ? { preferredModelId: input.modelId } : { modelId: input.modelId }),
                                    });
                                    teamHandoff.selected = { selection, soleSelection };
                                    return { deferred: true } as const;
                                },
                            } : {}),
                        ...(!input.recovery && !runner.lentConnectedAccounts && runner.lentAccountsOwnMachine === false
                            && runner.requesterSessionBootstrap?.accountEncryptionMode === 'plain' ? {
                                refuseSharedPoolMember: poolName => {
                                    const refusal = createSharedPoolRunSignInRefusalV1(poolName);
                                    throw new LentConnectedAccountsRefusedError(refusal.code, refusal.message, poolName);
                                },
                            } : {}),
                        allowQuotaExhaustedPoolLaunch: true,
                        resumeReachabilityRequired: Boolean(nativeResumeId
                            && (input.recovery || contributionLease.catalogEntry?.verifyResumeReachable)),
                        ...(input.modelId ? { modelId: input.modelId } : {}),
                        resolveQualifiedPurposeBindingSnapshot: (bindings) =>
                            resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
                                agentId,
                                bindings,
                                teamCredentialBindings: runner.teamCredentialBindings,
                                contributions: contributionLease.contributions,
                                catalogEntry: contributionLease.catalogEntry,
                            }),
                        activateQualifiedPurposeBindings: async (snapshot, requesterContext, lentAccountsOwner) => {
                            const activation = await deps.purposeBindingOwner.activatePurposeBindings({
                                subject: {
                                    kind: 'execution_run',
                                    runId: runKey,
                                    runnerPid: input.runnerPid,
                                    agentId,
                                    isCurrent: () => (
                                        !signal?.aborted && runner.isCurrent()
                                        && contributionLease.isCurrent()
                                    ),
                                },
                                purposes: snapshot.purposes,
                                bindings: snapshot.bindings,
                                ...(snapshot.directMaterialOrigins
                                    ? { directMaterialOrigins: snapshot.directMaterialOrigins }
                                    : {}),
                            }, { parentSessionId: runner.parentSessionId, requesterSessionBootstrap: runner.requesterSessionBootstrap,
                                ...(runner.lentConnectedAccounts ? { lentConnectedAccounts: {
                                    read: runner.lentConnectedAccounts, requesterAccountId: runner.requesterAccountId, connectedServices: input.connectedServices,
                                    ...(lentAccountsOwner ? { owner: lentAccountsOwner } : {}) } } : {}),
                                requesterSessionRuntimeContext: requesterContext,
                                ...(signal ? { signal } : {}) });
                            return {
                                subjectId: activation.lease.subjectId,
                                async dispose() {
                                    try { activation.lease.dispose(); }
                                    finally { await activation.releaseAccountContext?.(); }
                                },
                            };
                        },
                    });
                } catch (error) {
                    await cleanupUnadmittedMaterialization({
                        runKey,
                        cleanupFilesystem: null,
                        contributionLease,
                    });
                    if (error instanceof LentConnectedAccountsRefusedError || error instanceof ConnectedAccountOwnMachineRequiredError) {
                        logger.warn('[DAEMON RUN] Execution-run connected account refused', { runId: input.runId, agentId, errorCode: error.code });
                        return { ...blocked(error.message), failureCause: { code: error.code, phase: 'authentication',
                            failureReason: 'authentication_required', retryable: false },
                            ...(error instanceof LentConnectedAccountsRefusedError && error.poolName ? { poolName: error.poolName } : {}) };
                    }
                    if (error instanceof SessionTeamCredentialLaunchUnavailableError) {
                        return { ...blocked(error.message), failureCause: error.failureCause };
                    }
                    if (error instanceof SessionTeamCredentialBindingRejectedError) {
                        return { ...blocked(error.message), failureCause: {
                            code: error.code, phase: 'authentication', failureReason: 'permission_denied', retryable: false,
                            actionCause: { phase: 'providers.team_credential.resource_catalog', errorClass: 'Error',
                                errorCode: error.code, httpStatus: null, nativeErrorReason: error.reason },
                        } };
                    }
                    if (input.requesterHome) {
                        logger.warn('[DAEMON RUN] Execution-run requester home is unavailable', {
                            runId: input.runId, agentId, error: sanitizeConnectedServiceDiagnosticError(error) });
                        return { ok: false, errorCode: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.requesterHomeUnavailable,
                            errorMessage: REQUESTER_AGENT_HOME_UNAVAILABLE_MESSAGE };
                    }
                    const currentnessCode = ConnectedServiceRunCurrentnessErrorCodeSchema.safeParse(
                        error && typeof error === 'object' && 'code' in error ? error.code
                            : error instanceof Error ? error.message : null,
                    );
                    if (currentnessCode.success) {
                        if (currentnessCode.data === EXECUTION_RUN_ACCOUNTS_CHANGED
                            && (signal?.aborted || !runner.isCurrent() || !contributionLease.isCurrent())) {
                            return blocked('Execution-run connected services authority is no longer current');
                        }
                        logger.warn('[DAEMON RUN] Execution-run connected services currentness refused', {
                            runId: input.runId, agentId, errorCode: currentnessCode.data,
                        });
                        return { ok: false, errorCode: currentnessCode.data, errorMessage: currentnessCode.data === EXECUTION_RUN_ACCOUNTS_CHANGED
                            ? 'The connected account changed while this was starting, so nothing was started. Start it again.'
                            : currentnessCode.data };
                    }
                    if (error instanceof ConnectedServiceSpawnModelUnavailableError) {
                        return { ok: false, errorCode: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.modelUnavailable,
                            modelId: error.modelId, errorMessage: error.message };
                    }
                    if (error instanceof ConnectedServiceSpawnResumeUnreachableError) {
                        logger.warn('[DAEMON RUN] Execution-run resume verification refused', {
                            runId: input.runId, agentId, conversationGone: error.conversationGone,
                            reason: boundConnectedServiceMaterializationDiagnosticValue(error.reason),
                        });
                        // Only the Agent's proof that its conversation is gone means resuming can never succeed;
                        // a failed or unimplemented check is an ordinary refusal.
                        return error.conversationGone
                            ? { ok: false, errorCode: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.resumeUnavailable,
                                errorMessage: 'The retained Agent conversation is unavailable in its prepared home. Restore its native state or start a new conversation from the saved result.' }
                            : blocked('The retained Agent conversation could not be checked in its prepared home.');
                    }
                    if (error instanceof ConnectedServiceMaterializationBlockedError) {
                        // Plugin-authored diagnostic prose reaches the retained
                        // daemon log and the runner bridge, so every open scalar
                        // is bounded and redacted by the one Connected Service
                        // diagnostic privacy owner before it is serialized —
                        // exactly like the canonical spawn producer.
                        logger.warn('[DAEMON RUN] Execution-run connected services materialization blocked; failing closed', {
                            runId: input.runId,
                            agentId,
                            diagnostics: error.diagnostics.map((diagnostic) => ({
                                code: boundConnectedServiceMaterializationDiagnosticValue(diagnostic.code),
                                serviceId: diagnostic.serviceId,
                                reason: boundConnectedServiceMaterializationDiagnosticValue(diagnostic.reason),
                                severity: diagnostic.severity,
                            })),
                        });
                        const reason = error.diagnostics
                            .map((diagnostic) =>
                                boundConnectedServiceMaterializationDiagnosticValue(diagnostic.reason))
                            .filter(Boolean)
                            .join('; ');
                        return blocked(reason || 'Connected service materialization blocked');
                    }
                    // An unclassified resolution failure is still upstream/plugin
                    // text: it can name a credential or a local path, so it passes
                    // the same diagnostic privacy owner before it is retained or
                    // bridged to the runner.
                    const credentialFailure = buildConnectedServiceCredentialSpawnErrorResult({ agentId, error });
                    const uxDiagnostic = credentialFailure?.errorDetail?.kind === 'connected_service_ux_diagnostic'
                        ? credentialFailure.errorDetail.uxDiagnostic : undefined;
                    const failureCause = credentialFailure?.errorDetail?.kind === 'launch_error'
                        ? credentialFailure.errorDetail.failureCause : undefined;
                    const safeResolutionFailure = failureCause?.code ?? uxDiagnostic?.code ?? sanitizeConnectedServiceDiagnosticError(error);
                    logger.warn('[DAEMON RUN] Execution-run connected services resolution failed; failing closed', {
                        runId: input.runId,
                        agentId,
                        error: safeResolutionFailure,
                    });
                    if (error instanceof ConnectedServiceSpawnNoEligibleMemberError) {
                        // Only the owner's detached Workflow receives its native pool name.
                        const poolName = runner.lentAccountsOwnMachine === true && runner.parentSessionId === null
                            && retainedRun?.state.originWorkflowRunId
                            ? boundConnectedServiceMaterializationDiagnosticValue(error.poolName) ?? undefined
                            : undefined;
                        return { ok: false, errorCode: error.code,
                            errorMessage: error.failureCause?.code === 'usage_limit' ? safeResolutionFailure : describePoolWithoutAccountV1(poolName),
                            ...(error.failureCause ? { failureCause: error.failureCause } : {}) };
                    }
                    return { ...blocked(safeResolutionFailure), ...(uxDiagnostic ? { uxDiagnostic } : {}),
                        ...(failureCause ? { failureCause } : {}) };
                }

                if (!resolved) {
                    const teamPoolSelection = teamHandoff.selected?.soleSelection && contributionLease.isCurrent()
                        ? teamHandoff.selected.selection : undefined;
                    await cleanupUnadmittedMaterialization({
                        runKey,
                        cleanupFilesystem: null,
                        contributionLease,
                    });
                    if (teamPoolSelection && !signal?.aborted && runner.isCurrent()) {
                        return { ...blocked('Team pool member requires the Team provider launch'), activationId: input.activationId, teamPoolSelection };
                    }
                    // The runner only asks when it holds a connected selection; an empty resolution means
                    // the selection could not be honored. Fail closed rather than silently running native.
                    return blocked('Connected services selection resolved no materialized auth');
                }

                let cleanupOnFailure: (() => void | Promise<void>) | null =
                    resolved.materializationPurposeLease
                        ? async () => {
                            try {
                                await (resolved.cleanupOnFailure ?? resolved.cleanupOnExit)?.();
                            } finally {
                                await resolved.materializationPurposeLease?.dispose();
                            }
                        }
                        : resolved.cleanupOnFailure ?? resolved.cleanupOnExit;
                let entry: RunReleaseEntry | null = null;
                try {
                    signal?.throwIfAborted();
                    const memberMaterial = resolved.agentLaunchMaterials;
                    if (memberLaunch && (!memberMaterial || memberMaterial.runtimeHome !== memberLaunch.target.runtimeHome
                        || memberMaterial.memberIdentity !== memberLaunch.target.memberIdentity)) {
                        await cleanupUnadmittedMaterialization({
                            runKey,
                            cleanupFilesystem: cleanupOnFailure,
                            releaseAccountContext: resolved.releaseAccountContext,
                            contributionLease,
                        });
                        return { ok: false,
                            errorCode: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.unavailable,
                            errorMessage: 'Selected Connected Account material is unavailable for the member’s native target',
                        };
                    }
                    const env: Record<string, string> = { ...resolved.env };
                    const materializedRoot = resolved.targetMaterializedRoot ?? null;
                    const cleanupOnExit = resolved.cleanupOnExit
                        ?? (materializedRoot
                            ? await deps.createAdoptedRootCleanup({ runKey, agentId, materializedRoot, parentSessionId: runner.parentSessionId })
                            : null);
                    cleanupOnFailure ??= cleanupOnExit;
                    const connectedServicesBindings = resolved.connectedServicesBindings ?? input.connectedServices;
                    const activationId = input.activationId;
                    // Resolution's launch-only subject has finished materializing. Retire it
                    // before the retained activation takes custody of the same real Run subject.
                    await resolved.materializationPurposeLease?.dispose();
                    entry = await prepareEntry({
                        activationId,
                        ...(input.modelId ? { modelId: input.modelId } : {}),
                        runKey,
                        runnerPid: input.runnerPid,
                        agentId,
                        runner,
                        connectedServicesBindings,
                        qualifiedPurposeBindingSnapshot:
                            resolved.qualifiedPurposeBindingSnapshot,
                        materializedRoot,
                        requestAuthMaterializedRoot: resolved.requestAuthMaterializedRoot ?? null,
                        env,
                        cleanupOnFailure,
                        cleanupOnExit,
                        releaseMaterializationAccountContext: resolved.releaseAccountContext ?? null,
                        requesterSessionRuntimeContext: resolved.requesterSessionRuntimeContext,
                        signal,
                        contributionLease,
                    });
                    if (recoveryEntry?.releaseMaterializationAccountContext) {
                        // The newly prepared entry owns cleanup now. Keep the previous
                        // release in that same owner if its asynchronous retirement fails.
                        const releaseCurrentContext = entry.releaseMaterializationAccountContext;
                        entry.releaseMaterializationAccountContext = async () => {
                            await recoveryEntry.releaseMaterializationAccountContext?.();
                            recoveryEntry.releaseMaterializationAccountContext = null;
                            await releaseCurrentContext?.();
                        };
                        await recoveryEntry.releaseMaterializationAccountContext();
                        recoveryEntry.releaseMaterializationAccountContext = null;
                        entry.releaseMaterializationAccountContext = releaseCurrentContext;
                    }
                    const registration: ExecutionRunConnectedServicesRegistrationV1 = {
                        v: 1,
                        activationId,
                        runKey,
                        agentId,
                        materializationKey: runKey,
                        connectedServicesBindings,
                        connectedServiceSelectionsEnv: readRuntimeIdentityEnv(env),
                        sessionDirectory: input.cwd,
                        materializedRoot,
                    };
                    // A home alone has no account to refresh or switch, and a lent one is renewed by its own person's computer.
                    const ownsTarget = !input.requesterHome && !entry.lent;
                    if (ownsTarget) entry.targetsMayBeRegistered = true;
                    if (ownsTarget) await deps.registerRunTargets({
                        runKey,
                        runnerPid: input.runnerPid,
                        agentId,
                        materializationKey: runKey,
                        connectedServicesBindingsRaw: connectedServicesBindings,
                        connectedServiceSelectionsEnv:
                            registration.connectedServiceSelectionsEnv,
                        ...(entry.purposeBindingLease ? { exactPurposeBindingSubjectId: entry.purposeBindingLease.subjectId } : {}),
                        sessionId: runner.parentSessionId,
                        requesterSessionBootstrap: runner.requesterSessionBootstrap,
                        sessionDirectory: input.cwd,
                        ...(memberMaterial ? { agentLaunchMaterials: memberMaterial } : {}),
                    }, ...(signal ? [signal] as const : []));
                    if (recoveryEntry) recoveryEntry.targetsMayBeRegistered = false;
                    signal?.throwIfAborted();
                    if (!entry.isCurrent()) throw new Error('execution_run_runner_retired');

                    // Keep cancellation bound to this exact activation after returning it:
                    // the HTTP caller may disconnect before receiving its release identity.
                    if (signal) {
                        const admittedEntry = entry;
                        const cancel = () => {
                            void withRunKeyMutation(runKey, async () => {
                                if (retainedCleanupByRunKey.get(runKey) === admittedEntry) {
                                    await cleanupEntry(admittedEntry, { beforeAdmission: true });
                                }
                            });
                        };
                        entry.stopObservingMaterializationCancellation = () => signal.removeEventListener('abort', cancel);
                        signal.addEventListener('abort', cancel, { once: true });
                    }

                    if (memberLaunch && memberMaterial) memberLaunch.receive(memberMaterial);
                    return {
                        ok: true,
                        activationId,
                        env,
                        producedConnectedAccountPurposes: resolved.producedConnectedAccountPurposes,
                        ...(resolved.unsetEnvKeys?.length ? { unsetEnvKeys: resolved.unsetEnvKeys } : {}),
                        // The Run process writes the Agent's results; it keeps these out of them.
                        ...(resolved.secretValues?.length ? { secretValues: [...resolved.secretValues] } : {}),
                        connectedServicesBindings,
                        registration,
                        ...(teamHandoff.selected ? { teamPoolSelection: teamHandoff.selected.selection } : {}),
                    };
                } catch (error) {
                    if (entry) {
                        await cleanupEntry(entry, { beforeAdmission: true });
                    } else {
                        await cleanupUnadmittedMaterialization({
                            runKey,
                            cleanupFilesystem: cleanupOnFailure,
                            releaseAccountContext: resolved.releaseAccountContext,
                            contributionLease,
                        });
                    }
                    await unregisterPreservedRecoveryTarget(recoveryEntry);
                    return blocked(sanitizeConnectedServiceDiagnosticError(
                        error instanceof Error
                            ? error
                            : 'Execution-run connected services admission failed',
                    ));
                }
            } finally {
                await unregisterPreservedRecoveryTarget(recoveryEntry);
                if (
                    pendingMaterializationByRunKey.get(runKey)
                    === pendingMaterialization
                ) {
                    pendingMaterializationByRunKey.delete(runKey);
                }
            }
        });
    };

    const readLentRunCurrent: ExecutionRunConnectedServicesBridge['readLentRunCurrent'] = ({ runId, runnerPid }) => {
        const entry = retainedCleanupByRunKey.get(runId);
        return entry?.lent ? entry.runnerPid === runnerPid && entry.authorityActive && !entry.retiring && entry.isCurrent() : null;
    };

    const readBroughtAgents: ConnectedServiceRunBroughtAgentsReader = async ({ definitionId, ...run }) => {
        const runner = await deps.captureRunnerIdentity({ ...run, ownAgentDefinitionId: definitionId });
        if (runner && 'failureCause' in runner) return runStateUnavailable(runner);
        if (!runner || !runner.isCurrent()) return blocked('Execution-run connected services runner identity is not current');
        return { brought: runner.broughtAgents ?? null };
    };

    const readLentRunAccounts: ExecutionRunConnectedServicesBridge['readLentRunAccounts'] = ({ runId, runnerIdentity }) => {
        const entry = retainedCleanupByRunKey.get(runId);
        return entry?.runnerIdentity === runnerIdentity ? entry.lentAccounts ?? null : null;
    };

    const refreshRuntimeAuth: ConnectedServiceRunRuntimeAuthRefreshHandler = async (raw) => {
        const refused = { status: 'unavailable' as const, reason: 'connected_service_run_refresh_forbidden' };
        const parsed = ConnectedServiceRunRuntimeAuthRefreshRequestSchema.safeParse(raw);
        if (!parsed.success) return refused;
        const request = parsed.data;
        const entry = retainedCleanupByRunKey.get(request.runId);
        const runner = await deps.captureRunnerIdentity({ runnerPid: request.runnerPid, runId: request.runId });
        if (runner && 'failureCause' in runner) return { status: 'unavailable', reason: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.unavailable };
        let target = deps.getRunRuntimeTarget?.(request.runId);
        const hasCurrentAuthority = () => Boolean(entry && entry.authorityActive && !entry.retiring
            && retainedCleanupByRunKey.get(request.runId) === entry
            && entry.activationId === request.activationId && entry.runnerPid === request.runnerPid
            && runner?.identity === entry.runnerIdentity && runner.isCurrent() && entry.isCurrent());
        // A held rental's sign-in can refresh here, but does not become a local Account registry target.
        if (entry?.lent) {
            if (!runner || !hasCurrentAuthority()) return { status: 'unavailable', reason: 'run_not_found' };
            const requester = entry.requester;
            const grant = requester?.credentials.heldWorkflowRun?.birth.brokerRefresh;
            const selected = entry.selections?.get(request.serviceId);
            if (!requester || !grant || selected?.kind !== 'profile' || request.selection.kind !== 'profile'
                || selected.profileId !== request.selection.profileId || request.serviceId !== request.selection.serviceId
                || selected.credentialRevision !== request.expectedCredentialRevision) return refused;
            const account = grant.entries.find(pin => pin.account.accountId === selected.profileId
                && buildQualifiedPluginContributionKey(pin.account.service) === request.serviceId)?.account;
            if (!account) return refused;
            try {
                const credential = await refreshHeldRunBrokerCredential({ requester, account, attemptId: request.refreshAttemptId,
                    refusedAccessTokenFingerprint: request.failingAccessTokenFingerprint, isCurrent: hasCurrentAuthority });
                if (!hasCurrentAuthority()) return { status: 'unavailable', reason: 'run_not_found' };
                const { accessToken, providerAccountId } = credential.values;
                if (!accessToken) return { status: 'unavailable', reason: 'connected_account_credential_secret_unavailable' };
                return { status: 'refreshed', result: { accessToken, providerAccountId: providerAccountId ?? null,
                    credentialRevision: request.expectedCredentialRevision } };
            } catch (error) {
                if (!hasCurrentAuthority()) return { status: 'unavailable', reason: 'run_not_found' };
                return { status: 'failed', reason: error instanceof BrokerConnectedAccountCredentialDeliveryError
                    ? error.code : 'runtime_auth_refresh_failed' };
            }
        }
        const isCurrent = () => Boolean(entry && hasCurrentAuthority() && target
            && target.pid === request.runnerPid && target.agentId === entry.agentId && target.materializationKey === request.runId
            && deps.getRunRuntimeTarget?.(request.runId) === target);
        const current = target ? resolveCurrentRefreshSelection({ target, serviceId: request.serviceId }) : null;
        if (!runner || !isCurrent() || !entry || !target || !current || request.serviceId !== request.selection.serviceId
            || !runtimeTargetOwnsConnectedServiceRuntimeAuthRefreshSelection({ target, selection: request.selection })
            || (request.selection.kind === 'profile' && (current.selection.kind !== 'profile'
                || current.selection.profileId !== request.selection.profileId))) return refused;
        const resolveDaemonAuthBridge = deps.resolveDaemonAuthBridge;
        if (!resolveDaemonAuthBridge) return { status: 'unavailable', reason: 'connected_service_daemon_auth_bridge_unavailable' };
        const acceptSettledCredentialRevision = (revision: ConnectedServiceCredentialRevisionV1) => {
            if (!hasCurrentAuthority() || !target) return null;
            const accepted = deps.resolveRunCredentialRevisionTarget?.({ runKey: request.runId, target,
                serviceId: request.serviceId, expectedCredentialRevision: current.credentialRevision,
                credentialRevision: revision });
            if (!hasCurrentAuthority() || !accepted) return null;
            target = accepted;
            return accepted;
        };
        // Do not hold the materialization mutex across provider I/O: release revokes this exact
        // activation while the shared core rechecks authority before disclosing its settlement.
        try {
            const result = await refreshConnectedServiceRuntimeAuthForTarget({ target, request,
                scope: { runId: request.runId }, authority: entry, isCurrent,
                resolveDaemonAuthBridge: serviceId => resolveDaemonAuthBridge(serviceId, runner.requesterSessionBootstrap),
                acceptSettledCredentialRevision });
            if (result.ok && result.result.status === 'refreshed'
                && Object.prototype.hasOwnProperty.call(result.result.result, 'credentialRevision')) {
                const revision = ConnectedServiceCredentialRevisionV1Schema.safeParse(result.result.result.credentialRevision);
                if (!revision.success) return { status: 'failed', reason: 'runtime_auth_refresh_invalid_bridge_result' };
                // A coalesced peer may adopt this proven revision after the shared
                // core returns, before this Run continuation resumes. Reaccept
                // only its exact transition under the captured activation.
                if (!isCurrent()) acceptSettledCredentialRevision(revision.data);
                if (!isCurrent()) return refused;
                const updated = deps.adoptRunCredentialRevision?.({ runKey: request.runId, target,
                    serviceId: request.serviceId, expectedCredentialRevision: resolveCurrentRefreshSelection({ target,
                        serviceId: request.serviceId })?.credentialRevision ?? current.credentialRevision,
                    credentialRevision: revision.data });
                if (!updated) return refused;
                target = updated;
                entry.selections = new Map(updated.connectedServiceSelections.map((selection) => [selection.serviceId, selection]));
                if (!isCurrent()) return refused;
            }
            return result.ok ? result.result : { status: 'unavailable', reason: result.errorCode === 'connected_service_session_refresh_forbidden'
                ? refused.reason : result.errorCode };
        } catch {
            return isCurrent() ? { status: 'failed', reason: 'runtime_auth_refresh_failed' } : refused;
        }
    };

    const completeRuntimeTurn: ConnectedServiceRunRuntimeTurnCompletedHandler = async (raw) => {
        const parsed = ConnectedServiceRunRuntimeTurnCompletedRequestSchema.safeParse(raw);
        const recordRuntimeTurnCompleted = deps.recordRuntimeTurnCompleted;
        if (!parsed.success || !recordRuntimeTurnCompleted) return { ok: true, accepted: false };
        const input = parsed.data;
        return await withRunKeyMutation(input.runId, async () => {
            const entry = retainedCleanupByRunKey.get(input.runId);
            const runner = await deps.captureRunnerIdentity({ runnerPid: input.runnerPid, runId: input.runId });
            const target = deps.getRunRuntimeTarget?.(input.runId);
            if (!entry || !runner || 'failureCause' in runner || !entry.authorityActive || entry.retiring
                || entry.activationId !== input.activationId || entry.runnerPid !== input.runnerPid
                || runner.identity !== entry.runnerIdentity || !runner.isCurrent() || !entry.isCurrent()
                || !target) return { ok: true, accepted: false };
            beginRequestEvidence(entry.purposeBindingLease?.requestAuth ?? entry);
            await recordRuntimeTurnCompleted({ runId: input.runId, parentSessionId: runner.parentSessionId,
                requesterSessionBootstrap: runner.requesterSessionBootstrap, target,
                isCurrent: () => runner.isCurrent() && entry.isCurrent() && !entry.retiring
                    && deps.getRunRuntimeTarget?.(input.runId) === target });
            return { ok: true, accepted: true };
        });
    };

    const reattestLiveMaterialization: ExecutionRunConnectedServicesBridge['reattestLiveMaterialization'] = async (input) => {
        if (!deps.liveRunReattestation) return false;
        return await reattestRunningExecutionRunConnectedServices({
            ...deps.liveRunReattestation,
            ...input,
            adopt: adoptLiveMaterialization,
        }).catch(() => false);
    };

    const recoverRuntimeFailure: ConnectedServiceRunRuntimeFailureRecoveryHandler = async (raw, signal, onRecoveryWaiting) => {
        const parsed = ConnectedServiceRunRuntimeFailureRecoveryRequestSchema.safeParse(raw);
        if (!parsed.success || signal.aborted) return { status: 'failed', reason: 'runtime_recovery_invalid' };
        const input = parsed.data;
        if (!retainedCleanupByRunKey.get(input.runId)?.authorityActive && input.registration?.activationId === input.activationId) {
            await reattestLiveMaterialization({ runId: input.runId, runnerPid: input.runnerPid, registration: input.registration });
        }
        const entry = retainedCleanupByRunKey.get(input.runId);
        const runner = await deps.captureRunnerIdentity({ runnerPid: input.runnerPid, runId: input.runId });
        if (runner && 'failureCause' in runner) return { status: 'failed', reason: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.unavailable };
        // A Home that can't be reached says nothing about the access.
        if (!runner && entry?.requester && !await entry.requester.isCurrent().catch(() => true)) return { status: 'failed', reason: 'requester_session_not_current' };
        const target = deps.getRunRuntimeTarget?.(input.runId);
        const hasCurrentAuthority = () => Boolean(!signal.aborted && entry && entry.authorityActive && !entry.retiring
            && retainedCleanupByRunKey.get(input.runId) === entry && entry.activationId === input.activationId
            && entry.runnerPid === input.runnerPid && runner?.identity === entry.runnerIdentity
            && runner.isCurrent() && entry.isCurrent());
        if (!entry || !runner || !target || !hasCurrentAuthority()) return { status: 'failed', reason: 'runtime_recovery_stale' };
        try {
            const authority = entry.purposeBindingLease?.requestAuth ?? entry;
            const evidence = requestAuthEvidence.get(authority);
            const refusal = evidence?.refusal?.classification ?? null;
            const providerKeyRefusal = refusal?.limitCategory === 'auth_invalid' ? refusal : null;
            if (providerKeyRefusal && evidence) evidence.refusal = null;
            const refusedService = providerKeyRefusal && parseQualifiedPluginContributionKey(providerKeyRefusal.serviceId);
            const refusedAccount = refusedService && providerKeyRefusal?.profileId
                ? { service: refusedService, accountId: providerKeyRefusal.profileId } : null;
            const keyError = providerKeyRefusal ? createProviderErrorV1('provider_endpoint_unauthorized', refusedAccount
                ? { connectedAccountTarget: { kind: 'account', account: refusedAccount } } : {}) : null;
            // The native host can request exact evidence even when continuation is unavailable.
            if (input.diagnostic === null && input.classification === undefined) {
                return { status: 'failed', reason: keyError ?? 'runtime_recovery_source_unavailable' };
            }
            const diagnosticFailure = providerKeyRefusal ?? input.classification ?? (deps.classifyRuntimeFailure
                ? await deps.classifyRuntimeFailure({ target, diagnostic: input.diagnostic }) : null);
            const belongsToRun = (candidate: ConnectedServiceRuntimeFailureClassification) => {
                const selection = target.connectedServiceSelections.find(({ serviceId }) => serviceId === candidate.serviceId);
                const profileId = selection?.kind === 'group' ? selection.activeProfileId : selection?.profileId;
                return Boolean(selection && profileId && candidate.profileId === profileId
                    && candidate.groupId === (selection.kind === 'group' ? selection.groupId : null)
                    && (candidate.groupGeneration == null || (selection.kind === 'group' && candidate.groupGeneration === selection.generation))
                    && (candidate.expectedCredentialRevision == null || candidate.expectedCredentialRevision === selection.credentialRevision));
            };
            let failure = diagnosticFailure;
            if (refusal && !providerKeyRefusal && !input.classification
                && (diagnosticFailure?.kind === 'usage_limit'
                    || readSessionRuntimeFailureCause(input.diagnostic)?.failureReason === 'usage_limit')) {
                // The pool may have moved inside the request: that later refusal is the next account's, not this Run's.
                failure = belongsToRun(refusal) || refusal.profileId === null ? refusal
                    : diagnosticFailure ?? { ...refusal, resetsAtMs: null, profileId: null, groupId: null,
                        groupGeneration: null, expectedCredentialRevision: null };
            }
            const binding = failure ? readConnectedServiceRuntimeAuthFailureSourceBinding(target, failure.serviceId) : null;
            if (failure && binding && binding.credentialRevision !== null
                && (binding.groupId === null || binding.generation !== null)
                && failure.profileId === null && failure.groupId === null
                && failure.groupGeneration == null && failure.expectedCredentialRevision == null) {
                failure = applyConnectedServiceRuntimeAuthFailureSourceBinding(failure, binding);
            }
            const selection = failure ? target.connectedServiceSelections.find((candidate) => candidate.serviceId === failure.serviceId) : null;
            if (!failure || !selection || !belongsToRun(failure) || !deps.recoverRuntimeFailure) return {
                status: 'failed', reason: keyError ?? 'runtime_recovery_source_unavailable',
            };
            const isCurrent = () => hasCurrentAuthority()
                && deps.isRunRecoveryTargetCurrent?.(input.runId, target, selection.serviceId) === true;
            if (!isCurrent()) return { status: 'failed', reason: 'runtime_recovery_source_unavailable' };
            const failingAccessTokenFingerprint = failure.failingAccessTokenFingerprint;
            const classification = binding && !providerKeyRefusal ? applyConnectedServiceRuntimeAuthFailureSourceBinding(failure, binding) : failure;
            const result = await deps.recoverRuntimeFailure({ runId: input.runId, parentSessionId: runner.parentSessionId,
                requesterSessionBootstrap: runner.requesterSessionBootstrap,
                nativeResumeId: input.nativeResumeId, interruptedOriginId: input.interruptedOriginId, selection,
                onRecoveryWaiting,
                classification: classification.kind === 'usage_limit' && runner.usageLimitRecoveryPreference !== undefined
                    ? { ...classification, usageLimitRecoveryPreference: runner.usageLimitRecoveryPreference }
                    : classification,
                isCurrent, signal,
                refreshCredential: async () => {
                    if (!isCurrent() || !binding?.credentialRevision) return { status: 'unavailable', reason: 'runtime_recovery_stale' };
                    const current = resolveCurrentRefreshSelection({ target, serviceId: selection.serviceId });
                    if (!current) return { status: 'unavailable', reason: 'runtime_recovery_stale' };
                    return await refreshRuntimeAuth({ runId: input.runId, runnerPid: input.runnerPid, activationId: input.activationId,
                        serviceId: selection.serviceId, selection: current.selection, expectedCredentialRevision: binding.credentialRevision,
                        ...(failingAccessTokenFingerprint === undefined ? {} : { failingAccessTokenFingerprint }),
                        refreshAttemptId: `runtime-auth-failure:${input.interruptedOriginId}`, reason: 'runtime_auth_failure',
                    });
                } });
            if (!isCurrent()) return { status: 'failed', reason: 'runtime_recovery_stale' };
            if (keyError && result.status === 'failed'
                && !CONNECTED_SERVICE_CURRENTNESS_AUTHORITY_FAILURE_CODES.some(code => code === result.reason)) {
                return { status: 'failed', reason: keyError };
            }
            return result;
        } catch (error) {
            if (error instanceof ProtocolValidationError) return { status: 'failed', reason: error.code };
            return { status: 'failed', reason: CONNECTED_SERVICE_CURRENTNESS_AUTHORITY_FAILURE_CODES
                .find(code => error instanceof Error && error.message === code) ?? 'runtime_recovery_failed' };
        }
    };

    const recoverRejectedStart: ConnectedServiceRunRejectedStartHandler = async (raw) => {
        const parsed = ConnectedServiceRunRejectedStartRequestSchema.safeParse(raw);
        if (!parsed.success) return blocked('Invalid rejected-start evidence');
        const input = parsed.data;
        return await withRunKeyMutation(input.runId, async () => {
            const entry = retainedCleanupByRunKey.get(input.runId);
            const runner = await deps.captureRunnerIdentity({ runnerPid: input.runnerPid, runId: input.runId });
            if (runner && 'failureCause' in runner) return runStateUnavailable(runner);
            const isCurrent = () => Boolean(entry && entry.authorityActive && !entry.retiring
                && entry.activationId === input.activationId && entry.runnerPid === input.runnerPid
                && runner?.identity === entry.runnerIdentity && runner.isCurrent() && entry.isCurrent());
            if (!isCurrent() || !entry) return { ok: false, errorCode: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.stale };
            const failure = input.classification;
            const selection = entry.selections?.get(failure.serviceId);
            if (entry.modelId !== input.modelId || failure.kind !== 'plan'
                || failure.limitCategory !== 'plan_invalid' || failure.quotaScope !== 'model'
                || failure.providerLimitId !== input.modelId || selection?.kind !== 'group'
                || failure.profileId !== selection.activeProfileId || failure.groupId !== selection.groupId
                || failure.groupGeneration !== selection.generation
                || !selection.credentialRevision || failure.expectedCredentialRevision !== selection.credentialRevision) {
                return blocked('Rejected-start evidence does not match the retained Run member');
            }
            if (!deps.recoverRejectedStart) return blocked('Rejected-start pool recovery is unavailable');
            let result: Awaited<ReturnType<NonNullable<CreateExecutionRunConnectedServicesBridgeDeps['recoverRejectedStart']>>>;
            try {
                if (!runner) return { ok: false, errorCode: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.stale };
                result = await deps.recoverRejectedStart({ parentSessionId: runner.parentSessionId,
                    requesterSessionBootstrap: runner.requesterSessionBootstrap, selection, modelId: input.modelId, isCurrent });
            } catch {
                return isCurrent() ? blocked('Rejected-start pool recovery is unavailable')
                    : { ok: false, errorCode: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.stale };
            }
            if (!isCurrent() || result.status === 'stale_context') return { ok: false, errorCode: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.stale };
            if (result.status === 'switched' || result.status === 'observed_generation' || result.status === 'superseded_after_apply') {
                return { ok: true, retry: true };
            }
            if (result.status === 'no_eligible_member') return {
                ok: false, errorCode: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.modelUnavailable,
                modelId: input.modelId, errorMessage: `No enabled pool member can serve model '${input.modelId}'`,
            };
            return blocked(`Rejected-start pool recovery refused (${result.status})`);
        });
    };

    const cleanupTerminalMaterialization: ExecutionRunConnectedServicesBridge[
        'cleanupTerminalMaterialization'
    ] = async (input) => {
        const parsed = ExecutionRunConnectedServicesCleanupReceiptV1Schema
            .safeParse(input.receipt);
        if (!parsed.success || parsed.data.runKey !== input.runId) return false;
        if (!isCatalogAgentId(parsed.data.agentId)) return false;
        return await withRunKeyMutation(parsed.data.runKey, async () => {
            const current = retainedCleanupByRunKey.get(parsed.data.runKey);
            if (current) {
                if (current.activationId !== parsed.data.activationId) {
                    return false;
                }
                return await cleanupEntry(current, {
                    clearTerminalReceipt: false,
                });
            }
            const recordedRoot = parsed.data.materializedRoot;
            const materializedRoot = recordedRoot ?? input.materializedRoot ?? await deps.resolveRunMaterializedRoot({
                runKey: parsed.data.runKey,
                agentId: parsed.data.agentId,
                parentSessionId: input.sessionId,
            });
            if (!materializedRoot) return false;
            const cleanup = await deps.createAdoptedRootCleanup({
                runKey: parsed.data.runKey,
                agentId: parsed.data.agentId,
                materializedRoot,
                parentSessionId: input.sessionId,
                ...(recordedRoot ? { recordedForTerminalCleanup: true } : {}),
            });
            // A durable home has no disposable allocation to reclaim. The exact
            // terminal receipt is already validated, so its cleanup is complete.
            if (!cleanup) return true;
            const runner = input.sessionId
                ? await deps.captureRunnerIdentity({
                    runnerPid: input.runnerPid,
                    expectedParentSessionId: input.sessionId,
                })
                : null;
            if (runner && !('failureCause' in runner) && runner.isCurrent()) {
                const cleanupOnlyEntry: RunReleaseEntry = {
                    modelId: null,
                    selections: null,
                    isCurrent: () => false,
                    lent: false,
                    activationId: parsed.data.activationId,
                    authorityActive: false,
                    runKey: parsed.data.runKey,
                    runnerPid: input.runnerPid,
                    runnerIdentity: runner.identity,
                    agentId: parsed.data.agentId,
                    cleanupOnFailure: null,
                    cleanupOnExit: cleanup,
                    releaseMaterializationAccountContext: null,
                    releasePurposeBindingAccountContext: null,
                    cleanupPromise: null,
                    retiring: false,
                    targetsMayBeRegistered: false,
                    purposeBindingLease: null,
                    requestAuthCapability: null,
                    requestAuthCapabilityRetired: false,
                    redactionLease: null,
                    redactionLeaseClosed: false,
                    contributionLease: null,
                    contributionLeaseReleased: false,
                };
                retainedCleanupByRunKey.set(parsed.data.runKey, cleanupOnlyEntry);
                return await cleanupEntry(cleanupOnlyEntry, {
                    clearTerminalReceipt: false,
                });
            }
            try {
                await cleanup();
                return true;
            } catch (error) {
                logger.warn(
                    '[DAEMON RUN] Terminal execution-run materialized-root cleanup failed',
                    {
                        runId: parsed.data.runKey,
                        error: sanitizeConnectedServiceDiagnosticError(error),
                    },
                );
                return false;
            }
        });
    };

    const release: ConnectedServiceRunReleaseHandler = async (input) => {
        const runKey = buildRunKey(input);
        return await withRunKeyMutation(runKey, async () => {
            const entry = retainedCleanupByRunKey.get(runKey);
            if (
                !entry
                || entry.runnerPid !== input.runnerPid
                || entry.activationId !== input.activationId
            ) {
                return { ok: true, released: false };
            }
            return await cleanupEntry(entry)
                ? { ok: true, released: true }
                : { ok: false, errorCode: 'connected_service_run_cleanup_failed' };
        });
    };

    const releaseForRunnerExit: ExecutionRunConnectedServicesBridge[
        'releaseForRunnerExit'
    ] = async (input) => {
        const runKeys = new Set<string>();
        for (const entry of retainedCleanupByRunKey.values()) {
            if (
                entry.runnerPid === input.runnerPid
                && entry.runnerIdentity === input.runnerIdentity
            ) {
                runKeys.add(entry.runKey);
            }
        }
        for (const pending of pendingMaterializationByRunKey.values()) {
            if (
                pending.runnerPid === input.runnerPid
                && pending.runnerIdentity === input.runnerIdentity
            ) {
                runKeys.add(pending.runKey);
            }
        }
        await Promise.all([...runKeys].map(async (runKey) => {
            await withRunKeyMutation(runKey, async () => {
                const current = retainedCleanupByRunKey.get(runKey);
                if (
                    current
                    && current.runnerPid === input.runnerPid
                    && current.runnerIdentity === input.runnerIdentity
                ) {
                    await cleanupEntry(current);
                }
            });
        }));
    };

    return {
        materialize,
        async materializeForMember(request, options) {
            const response = await materialize({ ...request, activationId: randomUUID() }, options.signal, options);
            if (!response.ok) return response;
            const { ok, producedConnectedAccountPurposes, unsetEnvKeys, secretValues, ...result } = response;
            return { ok, result: { ...result,
                ...(producedConnectedAccountPurposes ? { producedConnectedAccountPurposes: [...producedConnectedAccountPurposes] } : {}),
                ...(unsetEnvKeys ? { unsetEnvKeys: [...unsetEnvKeys] } : {}),
                ...(secretValues ? { secretValues: [...secretValues] } : {}),
            } };
        },
        readLentRunCurrent,
        readBroughtAgents,
        readLentRunAccounts,
        release,
        recoverRejectedStart,
        recoverRuntimeFailure,
        beginProviderRequest(runId, startedAtNs = process.hrtime.bigint()) {
            const entry = retainedCleanupByRunKey.get(runId);
            if (!entry || !entry.authorityActive || entry.retiring || !entry.isCurrent()) return undefined;
            const authority = entry.purposeBindingLease?.requestAuth ?? entry;
            const evidence = requestAuthEvidence.get(authority) ?? beginRequestEvidence(authority);
            return {
                scopeId: evidence.scopeId,
                record(failure) {
                    if (retainedCleanupByRunKey.get(runId) !== entry || !entry.authorityActive || entry.retiring
                        || !entry.isCurrent() || requestAuthEvidence.get(authority) !== evidence) return;
                    const previous = evidence.refusal;
                    const previousAuthRefusal = previous?.classification.limitCategory === 'auth_invalid' ? previous : null;
                    if (previousAuthRefusal?.startedAtNs !== undefined && startedAtNs < previousAuthRefusal.startedAtNs) return;
                    if (failure?.limitCategory === 'auth_invalid') evidence.refusal = { classification: failure, startedAtNs };
                    else if (previousAuthRefusal) evidence.refusal = failure ? { classification: failure, startedAtNs } : null;
                },
            };
        },
        recordRequestAuthUsageLimit(authority, failure) {
            const evidence = requestAuthEvidence.get(authority);
            if (evidence) evidence.refusal = { classification: failure };
        },
        completeRuntimeTurn,
        refreshRuntimeAuth,
        reattestLiveMaterialization,
        adoptLiveMaterialization,
        cleanupTerminalMaterialization,
        releaseForRunnerExit,
    };
}
