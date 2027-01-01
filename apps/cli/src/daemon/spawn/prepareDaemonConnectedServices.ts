import { randomUUID } from 'node:crypto';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { describeDirectSharedSignInRefusal } from '@/cli/commands/session/shared/teamCredentialRefusalText';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { isDeepStrictEqual } from 'node:util';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { projectConnectedAccountPoolSpawnRefusal } from './projectConnectedAccountPoolSpawnRefusal';

import type { TransitionConnectedServiceAdmission } from '@/session/agentTransition/failedFirstLaunch';
import { createRequesterPluginSettingsSource } from '@/daemon/sessionEncryption/requesterPluginSettings';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { prepareDaemonAgentIsolationIdentity, type PreparedDaemonAgentIsolationIdentity, type PrepareAgentIsolationMember } from './prepareDaemonAgentIsolationIdentity';
export type { PrepareAgentIsolationMember } from './prepareDaemonAgentIsolationIdentity';
import { resolveConnectedServiceMaterializedRootDir } from '../connectedServices/materialize/resolveConnectedServiceMaterializedRootDir';
import { resolveConnectedServicesProviderStateSharingPolicyV1 } from '@happier-dev/protocol/account/settings/connected-services';
import type { ConnectedServiceBindingsV2, ConnectedServiceMaterializationIdentityV1 } from '@happier-dev/protocol';

import type { BrokerConnectedAccountCredentialDelivery } from '@happier-dev/cli-common/connectedAccounts';
import type { PreparedManagedPurposeLaunch } from '@/providers/lifecycle/managedPurposeLaunch';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import type {
    SessionSyncPendingInputServerContractResult,
} from '@/api/clientCompatibility/sessionSyncPendingInputServerContract';
import { configuration } from '@/configuration';
import { getActiveAccountSettingsSnapshot, type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SpawnSessionOptions, SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { REQUESTER_AGENT_HOME_UNAVAILABLE_MESSAGE, SPAWN_SESSION_ERROR_CODES, projectSpawnValidationFailure } from '@/session/shared/spawnSessionContract';
import { logger } from '@/ui/logger';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';

import {
    buildSpawnResumeUnreachableErrorResult,
    resolveSafeResumeUnreachableDiagnosticReason,
} from '../connectedServices/buildSpawnResumeUnreachableErrorResult';
import {
    boundConnectedServiceMaterializationDiagnosticValue,
    buildConnectedServiceCredentialSpawnErrorResult,
    buildConnectedServiceDiagnosticSpawnValidationErrorResult,
    buildConnectedServiceMaterializationSpawnErrorResult,
    readConnectedServiceSpawnFailureLogFields,
} from '../connectedServices/diagnostics/buildConnectedServiceDiagnosticSpawnErrorResult';
import { buildConnectedServiceUxDiagnostic } from '../connectedServices/diagnostics/connectedServiceUxDiagnostics';
import { ConnectedServiceMaterializationBlockedError, materializeConnectedServicesForSpawn } from '../connectedServices/materialize/materializeConnectedServicesForSpawn';
import {
    readConnectedServiceMaterializationIdentityFromEnvironment,
    readConnectedServiceMaterializationIdentityFromSpawnOptions,
    resolveConnectedServiceMaterializationIdentityForSpawn,
    resolveSessionMaterializationKey,
} from '../connectedServices/materialization/identity';
import type { ConnectedServiceRefreshCoordinator } from '../connectedServices/refresh/ConnectedServiceRefreshCoordinator';
import { createConnectedServiceLaunchAuthGroupSwitch, resolveConnectedServiceAuthForLaunch, type ConnectedServiceLaunchAuthGroupCoordinatorFactory } from '../connectedServices/resolveConnectedServiceAuthForLaunch';
import {
    admitConnectedServiceAuthForSpawn,
    type ConnectedServiceSpawnAdmission,
    ConnectedServiceQualifiedPurposeAuthorityError,
    ConnectedServiceRequestAuthCredentialRevisionRequiredError,
    ConnectedServiceSpawnNoEligibleMemberError,
    ConnectedServiceSpawnResumeUnreachableError,
    resolveConnectedServiceAuthForSpawn,
} from '../connectedServices/resolveConnectedServiceAuthForSpawn';
import {
    bindSpawnPurposeSelections,
    resolveQualifiedPurposeBindingSnapshotForAgentSpawn,
    type AgentSpawnPurposeContributions,
} from '../connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import {
    sanitizeConnectedServiceDiagnosticError,
    sanitizeConnectedServiceDiagnosticString,
} from '../connectedServices/runtimeAuth/sanitizeConnectedServiceDiagnosticString';
import {
    CONNECTED_SERVICE_LOCAL_PATH_REDACTION_MARKER,
    CONNECTED_SERVICE_PROVIDER_RESUME_ID_REDACTION_MARKER,
} from '../connectedServices/runtimeAuth/sensitiveConnectedServiceDiagnosticFields';
import { shouldResolveConnectedServiceAuthForSpawn } from '../connectedServices/shouldResolveConnectedServiceAuthForSpawn';
import type { ConnectedAccountPurposeBindingOwner } from '../connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import type { SessionGrantConnectedAccounts } from '../connectedServices/sessionGrants/sessionGrantConnectedAccounts';
import { ConnectedServicesBindingsIngressSchema } from '../connectedServices/parseConnectedServicesBindings';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { allowsNativeAccountCredentials } from './scopedSessionLaunch';

type SpawnCredentials = NonNullable<Parameters<typeof resolveConnectedServiceAuthForSpawn>[0]['credentials']>;
type SpawnApi = Parameters<typeof resolveConnectedServiceAuthForSpawn>[0]['api'];
type SpawnAccountUsageStore = Parameters<typeof resolveConnectedServiceAuthForSpawn>[0]['accountUsageStore'];
type SpawnPredictiveSwitchGuard = Parameters<typeof resolveConnectedServiceAuthForSpawn>[0]['predictiveSwitchGuard'];
type ConnectedServiceAuth = Awaited<ReturnType<typeof resolveConnectedServiceAuthForSpawn>>;

export type MissingConnectedServiceMaterializationIdentityRepair = Readonly<{
    identity: ConnectedServiceMaterializationIdentityV1;
    persistAfterMaterialization: () => Promise<void>;
}>;

function readConnectedServiceBindingsOrNull(raw: unknown): ConnectedServiceBindingsV2 | null {
    const parsed = ConnectedServicesBindingsIngressSchema.safeParse(raw);
    return parsed.success ? parsed.data ?? null : null;
}

function connectedServiceBindingsRequireMaterializationIdentity(
    bindings: ConnectedServiceBindingsV2 | null,
): bindings is ConnectedServiceBindingsV2 {
    return Boolean(
        bindings
        && Object.values(bindings.bindingsByServiceId)
            .some((binding) => binding.source === 'connected' || binding.source === 'team_resource'),
    );
}

function buildMaterializationIdentityMissingSpawnErrorResult(input: Readonly<{
    /** Absent for a configured backend target, which has no catalog Agent identity. */
    agentId: CatalogAgentId | null;
    reason: string;
}>): Extract<SpawnSessionResult, { type: 'error' }> {
    return buildConnectedServiceDiagnosticSpawnValidationErrorResult({
        errorMessage: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceMaterializationIdentityMissing,
        uxDiagnostic: buildConnectedServiceUxDiagnostic({
            code: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceMaterializationIdentityMissing,
            failurePhase: 'materialization',
            source: 'spawn_resume',
            ...(input.agentId ? { agentId: input.agentId } : {}),
            retryable: false,
            diagnostics: { reason: input.reason },
        }),
    });
}

export type PreparedDaemonConnectedServices = Readonly<{
    agentLaunchMaterials?: import('../agentIsolation/agentLaunchMaterials').AgentLaunchMaterialization;
    ok: true;
    auth: ConnectedServiceAuth;
    sessionConnectedAccounts?: NonNullable<ConnectedServiceAuth>['sessionConnectedAccounts'];
    materializationIdentity: ConnectedServiceMaterializationIdentityV1 | null;
    options: SpawnSessionOptions;
    effectiveBindings: SpawnSessionOptions['connectedServices'];
    materializationKey: string;
    authSessionId: string | undefined;
    qualifiedPurposeBindingSnapshot: ReturnType<
        typeof resolveQualifiedPurposeBindingSnapshotForAgentSpawn
    >;
}>;

type PrepareDaemonConnectedServicesInput = Readonly<{
    preparedAgentIsolationIdentity?: PreparedDaemonAgentIsolationIdentity;
    prepareAgentIsolationMember?: PrepareAgentIsolationMember;
    signal?: AbortSignal;
    options: SpawnSessionOptions;
    onCredentialPreflightRefused?: () => void;
    transitionAccountAdmission?: TransitionConnectedServiceAdmission;
    birthAccountAdmission?: BirthAccountAdmission;
    managedPurpose?: Pick<PreparedManagedPurposeLaunch, 'agentConnectedServices'>;
    inactiveSessionControl?: true;
    normalizedExistingSessionId: string;
    requestedSessionId: string;
    effectiveResume: string;
    candidatePersistedSessionFile?: string | null;
    resumeReachabilityContext?: 'session_open';
    catalogAgentId: CatalogAgentId | null;
    credentials: SpawnCredentials;
    /** Null when no Account's Settings apply to this launch; omitted reads the installed Account. */
    accountSettingsSnapshot?: ActiveAccountSettingsSnapshot | null;
    /** False when the Machine's native Agent sign-in is not this launch's own; omitted follows the requester bootstrap. */
    allowNativeAccountCredentials?: boolean;
    ownMachine?: boolean;
    activeServerDir?: string;
    qualifiedConnectedAccountApi?: Parameters<typeof resolveConnectedServiceAuthForSpawn>[0]['qualifiedConnectedAccountApi'];
    connectedAccountsOwner?: Parameters<typeof resolveConnectedServiceAuthForSpawn>[0]['connectedAccountsOwner'];
    delivery?: BrokerConnectedAccountCredentialDelivery;
    /** A Restricted birth's own granted connected accounts: they replace the Account owner and admission for this launch. */
    sessionGrantConnectedAccounts?: SessionGrantConnectedAccounts;
    isAccountRuntimeCurrent?: () => Promise<boolean>;
    api: SpawnApi;
    providerAccountUsageStore?: SpawnAccountUsageStore;
    connectedServiceRefreshCoordinator: ConnectedServiceRefreshCoordinator | null;
    createConnectedServiceLaunchAuthGroupCoordinator?: ConnectedServiceLaunchAuthGroupCoordinatorFactory;
    predictiveSwitchGuard?: SpawnPredictiveSwitchGuard;
    processEnv: NodeJS.ProcessEnv;
    connectedServicesMaterializationBaseDir: string;
    pluginRuntimeRegistry: Readonly<{
        contributes: AgentSpawnPurposeContributions;
        acquireAgentCatalogEntry?: ResolvedExecutablePluginRuntimeRegistry['acquireAgentCatalogEntry'];
    }>;
    activatePurposeBindings?: ConnectedAccountPurposeBindingOwner['activatePurposeBindings'];
    serverContract?:
        SessionSyncPendingInputServerContractResult | null;
    repairMissingMaterializationIdentity?: (repair: Readonly<{
        sessionId: string;
        agentId: CatalogAgentId;
        connectedServices: ConnectedServiceBindingsV2;
    }>) => Promise<MissingConnectedServiceMaterializationIdentityRepair | null>;
}>;

async function resolveLaunchMaterializationIdentity(
    input: Pick<PrepareDaemonConnectedServicesInput, 'options' | 'catalogAgentId' | 'repairMissingMaterializationIdentity'>,
    existingSessionId: string | undefined,
    connectedServices: ConnectedServiceBindingsV2 | null,
    shouldResolveAuth: boolean,
    preparedRepair?: MissingConnectedServiceMaterializationIdentityRepair,
): Promise<Readonly<{
    identity: ConnectedServiceMaterializationIdentityV1 | null;
    missingIdentityRepair?: MissingConnectedServiceMaterializationIdentityRepair;
}>> {
    const identity = readConnectedServiceMaterializationIdentityFromSpawnOptions(input.options)
        ?? readConnectedServiceMaterializationIdentityFromEnvironment(input.options.environmentVariables);
    if (!shouldResolveAuth || identity) return { identity };
    if (!existingSessionId) return { identity: resolveConnectedServiceMaterializationIdentityForSpawn({ options: input.options }) };
    const missingIdentityRepair = preparedRepair ?? (
        input.catalogAgentId && connectedServiceBindingsRequireMaterializationIdentity(connectedServices)
            ? await input.repairMissingMaterializationIdentity?.({
                sessionId: existingSessionId, agentId: input.catalogAgentId, connectedServices,
            })
            : null
    );
    return missingIdentityRepair ? { identity: missingIdentityRepair.identity, missingIdentityRepair } : { identity: null };
}

type LaunchCatalogEntry = Awaited<ReturnType<NonNullable<ResolvedExecutablePluginRuntimeRegistry['acquireAgentCatalogEntry']>>>;
type BirthAccountAdmission = Readonly<{ auth: ConnectedServiceSpawnAdmission; catalogEntry: LaunchCatalogEntry | undefined }>;

function readLaunchBindings(input: Pick<PrepareDaemonConnectedServicesInput, 'options' | 'managedPurpose'>) {
    return ConnectedServicesBindingsIngressSchema.safeParse(
        input.managedPurpose ? input.managedPurpose.agentConnectedServices ?? undefined : input.options.connectedServices,
    );
}

function createLaunchPurposeSnapshotResolver(
    input: Pick<PrepareDaemonConnectedServicesInput, 'pluginRuntimeRegistry'>,
    options: SpawnSessionOptions, agentId: CatalogAgentId, catalogEntry: LaunchCatalogEntry | undefined,
) {
    return (bindings: ConnectedServiceBindingsV2) => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
        agentId,
        bindings,
        sessionSource: options.runtimeDescriptorV1?.agent.source === 'cloud' ? 'cloud' : 'local',
        teamCredentialBindings: options.teamCredentialBindings,
        contributions: input.pluginRuntimeRegistry.contributes,
        catalogEntry,
    });
}

function projectCredentialAdmissionError(
    agentId: CatalogAgentId, error: unknown, onCredentialPreflightRefused?: () => void,
) {
    if (error instanceof ConnectedServiceSpawnNoEligibleMemberError) {
        return projectConnectedAccountPoolSpawnRefusal(error);
    }
    if (error instanceof ConnectedServiceQualifiedPurposeAuthorityError) {
        return {
            ...projectSpawnValidationFailure(error.code, `Selected Connected Account is not authorized for this Agent (${error.reason})`),
            errorMessage: error.code,
        };
    }
    if (error instanceof ConnectedServiceRequestAuthCredentialRevisionRequiredError) {
        return projectSpawnValidationFailure(error.kind, error.message);
    }
    const result = buildConnectedServiceCredentialSpawnErrorResult({ agentId, error });
    if (result) {
        onCredentialPreflightRefused?.();
        logger.warn('[DAEMON RUN] Connected services credential preflight failed; failing closed before spawn', {
            agentId, code: result.errorCode, ...readConnectedServiceSpawnFailureLogFields(result),
        });
    }
    return result;
}

/** Admit native accounts before the Session birth or the planned restart takes effect. */
export async function admitDaemonConnectedServices(input: Pick<PrepareDaemonConnectedServicesInput,
    'options' | 'managedPurpose' | 'catalogAgentId' | 'credentials' | 'ownMachine' | 'api' | 'qualifiedConnectedAccountApi'
    | 'providerAccountUsageStore' | 'connectedServiceRefreshCoordinator' | 'predictiveSwitchGuard'
    | 'createConnectedServiceLaunchAuthGroupCoordinator' | 'pluginRuntimeRegistry' | 'signal' | 'repairMissingMaterializationIdentity'
> & Readonly<{
    existingSessionId?: string;
    authGroupSwitchCoordinator?: Parameters<typeof admitConnectedServiceAuthForSpawn>[0]['authGroupSwitchCoordinator'];
}>): Promise<Readonly<{
    ok: true;
    options: SpawnSessionOptions;
    admission?: BirthAccountAdmission;
    restartAdmission?: TransitionConnectedServiceAdmission;
}>
    | Readonly<{ ok: false; result: Extract<SpawnSessionResult, { type: 'error' }> }>> {
    const bindings = readLaunchBindings(input);
    if (!bindings.success) return { ok: false, result: projectSpawnValidationFailure('connected_service_bindings_invalid') };
    const agentId = input.catalogAgentId;
    if (!agentId || !bindings.data || !Object.values(bindings.data.bindingsByServiceId).some(binding => binding.source === 'connected')) {
        return { ok: true, options: input.options };
    }
    const existing = input.existingSessionId;
    const { identity, missingIdentityRepair } = await resolveLaunchMaterializationIdentity(input, existing, bindings.data, true);
    if (!identity) return { ok: false, result: buildMaterializationIdentityMissingSpawnErrorResult({
        agentId, reason: 'missing_identity_and_resume_state',
    }) };
    const options = { ...input.options, connectedServiceMaterializationIdentityV1: identity };
    const catalogEntry = await input.pluginRuntimeRegistry.acquireAgentCatalogEntry?.(agentId);
    try {
        const auth = await admitConnectedServiceAuthForSpawn({
            agentId, sessionId: existing, ownMachine: input.ownMachine, modelId: options.modelSelection?.ref.modelId, signal: input.signal,
            connectedServicesBindingsRaw: bindings.data, materializationKey: identity.id,
            credentials: input.credentials, api: input.api, qualifiedConnectedAccountApi: input.qualifiedConnectedAccountApi,
            allowQuotaExhaustedPoolLaunch: !input.managedPurpose,
            accountUsageStore: input.providerAccountUsageStore, predictiveSwitchGuard: input.predictiveSwitchGuard,
            credentialRefreshService: input.connectedServiceRefreshCoordinator,
            authGroupSwitchCoordinator: input.authGroupSwitchCoordinator ?? createConnectedServiceLaunchAuthGroupSwitch(
                input.createConnectedServiceLaunchAuthGroupCoordinator ?? (async () => null), input.signal),
            resolveQualifiedPurposeBindingSnapshot: createLaunchPurposeSnapshotResolver(input, options, agentId, catalogEntry),
        });
        if (!auth) return { ok: true, options };
        return existing
            ? { ok: true, options, restartAdmission: {
                agentId, bindings: bindings.data, materializationId: identity.id, retainAdmittedAccount: true, auth,
                ...(missingIdentityRepair ? { missingIdentityRepair } : {}),
            } }
            : { ok: true, options, admission: { auth, catalogEntry } };
    } catch (error) {
        const result = projectCredentialAdmissionError(agentId, error);
        if (!result) throw error;
        return { ok: false, result };
    }
}

export async function prepareDaemonConnectedServices(input: PrepareDaemonConnectedServicesInput): Promise<PreparedDaemonConnectedServices | Readonly<{
    ok: false;
    result: Extract<SpawnSessionResult, { type: 'error' }>;
}>> {
    const admittedBindings = readLaunchBindings(input);
    if (!admittedBindings.success) {
        return {
            ok: false,
            result: projectSpawnValidationFailure('connected_service_bindings_invalid'),
        };
    }
    const admittedOptions = {
        ...input.options,
        ...(input.managedPurpose || admittedBindings.data ? { connectedServices: admittedBindings.data } : {}),
    };
    const allowNativeAccountCredentials = input.allowNativeAccountCredentials
        ?? allowsNativeAccountCredentials(input.options, { token: input.credentials.token });
    const granted = input.sessionGrantConnectedAccounts;
    const delivery = !allowNativeAccountCredentials || granted
        ? { requesterAccountId: null, sessionId: input.normalizedExistingSessionId || undefined }
        : input.delivery ?? {
            requesterAccountId: input.options.requesterSessionBootstrap?.attribution.accountId
                ?? input.options.requesterWorkAttributionV1?.accountId
                ?? readAccountIdFromToken(input.credentials.token),
            sessionId: input.normalizedExistingSessionId || undefined,
        };
    const activatePurposeBindings = granted ? granted.owner.activatePurposeBindings : input.activatePurposeBindings;
    const accountPluginSettingsSource = input.options.requesterSessionBootstrap
        ? createRequesterPluginSettingsSource({ bootstrap: input.options.requesterSessionBootstrap,
            isCurrent: input.isAccountRuntimeCurrent, signal: input.signal })
        : undefined;
    const shouldResolveAuth = shouldResolveConnectedServiceAuthForSpawn(admittedOptions);
    const { identity: materializationIdentity, missingIdentityRepair } = await resolveLaunchMaterializationIdentity(
        input, input.normalizedExistingSessionId, admittedBindings.data ?? null, shouldResolveAuth,
        input.transitionAccountAdmission?.missingIdentityRepair,
    );
    if (shouldResolveAuth && !materializationIdentity) return {
        ok: false,
        result: buildMaterializationIdentityMissingSpawnErrorResult({
            agentId: input.catalogAgentId, reason: 'missing_identity_and_resume_state',
        }),
    };

    const options: SpawnSessionOptions = materializationIdentity
        ? { ...admittedOptions, connectedServiceMaterializationIdentityV1: materializationIdentity }
        : admittedOptions;
    const accountAdmission = input.transitionAccountAdmission ?? options.multiProviderPoolLaunchAdmission?.account;
    if (accountAdmission && (!shouldResolveAuth || !input.catalogAgentId
        || !areSameAgentRoutingIdentity(accountAdmission.agentId, input.catalogAgentId)
        || input.transitionAccountAdmission
            && input.transitionAccountAdmission.materializationId !== materializationIdentity?.id
        || !isDeepStrictEqual(accountAdmission.bindings, options.connectedServices))) {
        return { ok: false, result: projectSpawnValidationFailure('connected_service_bindings_invalid') };
    }
    const materializationKey = resolveSessionMaterializationKey(materializationIdentity,
        input.normalizedExistingSessionId
        || input.requestedSessionId
        || 'unmaterialized-connected-services');
    const authSessionId = input.normalizedExistingSessionId || undefined;
    let auth: ConnectedServiceAuth = null;
    const catalogStartedAt = performance.now();
    const [catalogResult, isolationResult] = await Promise.allSettled([
        input.birthAccountAdmission ? Promise.resolve(input.birthAccountAdmission.catalogEntry)
            : admittedBindings.data && input.catalogAgentId
            ? Promise.resolve(input.pluginRuntimeRegistry.acquireAgentCatalogEntry?.(input.catalogAgentId))
            : Promise.resolve(undefined),
        input.preparedAgentIsolationIdentity
            ? Promise.resolve({ ok: true as const, ...input.preparedAgentIsolationIdentity })
            : prepareDaemonAgentIsolationIdentity({
                hasAgentRuntime: input.catalogAgentId !== null, prepareAgentIsolationMember: input.prepareAgentIsolationMember,
                requesterWorkAttributionV1: options.requesterSessionBootstrap?.attribution ?? options.requesterWorkAttributionV1,
                signal: input.signal,
            }),
    ]);
    logger.info('[DAEMON RUN] Connected-services preparation phase', {
        phase: 'catalog_entry', durationMs: Math.round(performance.now() - catalogStartedAt),
    });
    if (catalogResult.status === 'rejected') throw catalogResult.reason;
    if (isolationResult.status === 'rejected') throw isolationResult.reason;
    const catalogEntry = catalogResult.value;
    if (!isolationResult.value.ok) return isolationResult.value;
    const isolationIdentity: PreparedDaemonAgentIsolationIdentity = isolationResult.value;
    const { memberIdentity, nativeIdentity } = isolationIdentity;
    const agentLaunchTarget = nativeIdentity && input.catalogAgentId ? {
        ...(memberIdentity ? { memberIdentity } : {}),
        runtimeHome: resolveConnectedServiceMaterializedRootDir({ baseDir: nativeIdentity.home,
            agentId: input.catalogAgentId, materializationKey }),
    } : undefined;

    if (shouldResolveAuth && input.catalogAgentId) {
        const activeAccountSettings = input.accountSettingsSnapshot === undefined
            ? getActiveAccountSettingsSnapshot() : input.accountSettingsSnapshot;
        const spawnSharedStateContinuityRequested = resolveConnectedServicesProviderStateSharingPolicyV1(
            (activeAccountSettings?.settings as { connectedServicesProviderStateSharingSettingsV1?: unknown } | null)
                ?.connectedServicesProviderStateSharingSettingsV1,
            input.catalogAgentId,
        ).stateMode === 'shared';
        try {
            const retained = options.scopedSessionReopen?.retainedConversationTranscript;
            const source = retained && areSameAgentRoutingIdentity(retained.agentId, input.catalogAgentId)
                ? retained.source : undefined;
            const retainedHome = source
                ? (await catalogEntry?.getConnectedServiceStateSharingDescriptor?.())?.nativeHome?.runtimeDescriptorHome
                : undefined;
            const descriptor = options.runtimeDescriptorV1;
            const retainedPath = source && retainedHome ? source[retainedHome.pathField] : undefined;
            // The materializer checks this attested candidate against the requester's managed
            // homes before exact-file import. The runner's home label can reflect the daemon Account.
            const materializationDescriptor = retainedHome && typeof retainedPath === 'string'
                ? { ...descriptor, v: 1 as const, agentId: input.catalogAgentId, agent: {
                    ...descriptor?.agent, [retainedHome.scopeField]: retainedHome.scopeValue,
                    [retainedHome.pathField]: retainedPath,
                } }
                : descriptor;
            auth = await resolveConnectedServiceAuthForLaunch({
                signal: input.signal,
                ...(agentLaunchTarget ? { agentLaunchTarget } : {}),
                agentId: input.catalogAgentId,
                modelId: options.modelSelection?.ref.modelId,
                allowQuotaExhaustedPoolLaunch: !input.managedPurpose && !input.inactiveSessionControl && !input.onCredentialPreflightRefused,
                connectedServicesBindingsRaw: options.connectedServices,
                ...(accountAdmission ? { admittedAuth: accountAdmission.auth,
                    retainAdmittedAccount: input.transitionAccountAdmission?.retainAdmittedAccount ?? true }
                    : input.birthAccountAdmission ? { admittedAuth: input.birthAccountAdmission.auth } : {}),
                materializationKey,
                requesterWorkAttributionV1: options.requesterSessionBootstrap?.attribution
                    ?? options.requesterWorkAttributionV1,
                activeServerDir: input.activeServerDir ?? configuration.activeServerDir,
                baseDir: input.connectedServicesMaterializationBaseDir,
                sessionDirectory: options.directory,
                credentials: input.credentials,
                ownMachine: input.ownMachine ?? options.requesterSessionBootstrap?.allowNativeAccountCredentials,
                connectedAccountsOwner: granted ? granted.owner : input.connectedAccountsOwner,
                delivery,
                ...(granted ? { grantedCredentialRevisionsByServiceId: granted.credentialRevisionsByServiceId } : {}),
                allowNativeAccountState: allowNativeAccountCredentials,
                ...(accountPluginSettingsSource ? { accountPluginSettingsSource } : {}),
                ...(input.isAccountRuntimeCurrent ? { isAccountRuntimeCurrent: input.isAccountRuntimeCurrent } : {}),
                ...(input.qualifiedConnectedAccountApi ? { qualifiedConnectedAccountApi: input.qualifiedConnectedAccountApi } : {}),
                api: input.api,
                accountUsageStore: input.providerAccountUsageStore ?? null,
                nowMs: () => Date.now(),
                ...(authSessionId ? { sessionId: authSessionId } : {}),
                predictiveSwitchGuard: input.predictiveSwitchGuard ?? null,
                accountSettings: activeAccountSettings?.settings ?? null,
                processEnv: input.processEnv,
                credentialRefreshService: input.connectedServiceRefreshCoordinator,
                vendorResumeId: input.effectiveResume || null,
                candidatePersistedSessionFile: input.candidatePersistedSessionFile,
                ...(materializationDescriptor ? { runtimeDescriptorV1: materializationDescriptor } : {}),
                resumeReachabilityRequired: spawnSharedStateContinuityRequested,
                ...(input.resumeReachabilityContext ? { resumeReachabilityContext: input.resumeReachabilityContext } : {}),
                resolveQualifiedPurposeBindingSnapshot: createLaunchPurposeSnapshotResolver(
                    input, options, input.catalogAgentId, catalogEntry),
                ...(activatePurposeBindings
                    ? {
                        activateQualifiedPurposeBindings: (snapshot, selectionsByServiceId) => {
                            const consumer = snapshot.purposes[0]?.consumer;
                            if (!consumer) {
                                throw new Error(
                                    'connected_account_materialization_consumer_unavailable',
                                );
                            }
                            const bindings = accountAdmission || !input.normalizedExistingSessionId && !input.effectiveResume
                                ? bindSpawnPurposeSelections(snapshot.bindings, selectionsByServiceId)
                                : snapshot.bindings;
                            return activatePurposeBindings({
                                subject: {
                                    kind: 'operation',
                                    operationId: randomUUID(),
                                    consumer,
                                    consumers: snapshot.purposes.map(purpose => purpose.consumer),
                                    // The Session this launch materializes for:
                                    // its direct Team material opens only
                                    // through that Session's Home-admitted
                                    // Team binding (lane 10 child 06 §15).
                                    ...(authSessionId ? { sessionId: authSessionId } : {}),
                                    isCurrent: () => true,
                                },
                                purposes: snapshot.purposes,
                                bindings,
                                ...(snapshot.directMaterialOrigins
                                    ? { directMaterialOrigins: snapshot.directMaterialOrigins }
                                    : {}),
                            });
                        },
                    }
                    : {}),
            }, input.createConnectedServiceLaunchAuthGroupCoordinator ?? (async () => null));
        } catch (error) {
            const admissionRefusal = projectCredentialAdmissionError(
                input.catalogAgentId, error, input.effectiveResume ? undefined : input.onCredentialPreflightRefused,
            );
            if (admissionRefusal) return { ok: false, result: admissionRefusal };
            if (error instanceof ConnectedServiceSpawnResumeUnreachableError) {
                logger.warn('[DAEMON RUN] Connected services resume reachability re-verify failed; failing closed before spawn', {
                    agentId: error.agentId,
                    errorCode: error.errorCode,
                    failurePhase: error.failurePhase,
                    vendorResumeId: CONNECTED_SERVICE_PROVIDER_RESUME_ID_REDACTION_MARKER,
                    cwd: CONNECTED_SERVICE_LOCAL_PATH_REDACTION_MARKER,
                    targetMaterializedRoot: error.targetMaterializedRoot
                        ? CONNECTED_SERVICE_LOCAL_PATH_REDACTION_MARKER
                        : null,
                    reason: resolveSafeResumeUnreachableDiagnosticReason(error),
                });
                return { ok: false, result: buildSpawnResumeUnreachableErrorResult(error) };
            }
            if (error instanceof ConnectedServiceMaterializationBlockedError) {
                logger.warn('[DAEMON RUN] Connected services materialization failed; failing closed before spawn', {
                    agentId: input.catalogAgentId,
                    // Plugin-authored diagnostic prose reaches the retained
                    // daemon log — and the remote log sink when the dangerous
                    // remote-debug setting is on — so every open scalar is
                    // bounded and redacted by the one Connected Service
                    // diagnostic privacy owner before it is serialized.
                    diagnostics: error.diagnostics.map((diagnostic) => ({
                        code: boundConnectedServiceMaterializationDiagnosticValue(diagnostic.code),
                        providerId: diagnostic.providerId,
                        serviceId: diagnostic.serviceId,
                        reason: boundConnectedServiceMaterializationDiagnosticValue(diagnostic.reason),
                        severity: diagnostic.severity,
                    })),
                });
                return {
                    ok: false,
                    result: buildConnectedServiceMaterializationSpawnErrorResult({
                        agentId: input.catalogAgentId,
                        diagnostics: error.diagnostics,
                    }),
                };
            }
            if (error instanceof PairingContentRelinkRequiredError) {
                return { ok: false, result: projectSpawnValidationFailure(error.code, describeDirectSharedSignInRefusal(error.code)) };
            }
            const pluginFailure = isPluginError(error)
                ? { code: error.code, message: sanitizeConnectedServiceDiagnosticString(error.message.trim()) }
                : null;
            if (pluginFailure?.code.startsWith('plugin_connected_account_direct_')) {
                return { ok: false, result: projectSpawnValidationFailure(pluginFailure.code, pluginFailure.message) };
            }
            const safeResolutionFailure = sanitizeConnectedServiceDiagnosticError(error);
            logger.debug('[DAEMON RUN] Connected services resolution failed', {
                reason: safeResolutionFailure,
            });
            return {
                ok: false,
                result: projectSpawnValidationFailure('connected_service_resolution_failed',
                    `Connected services resolution failed: ${pluginFailure?.message ?? safeResolutionFailure}`),
            };
        }
        if (missingIdentityRepair) {
            try {
                await missingIdentityRepair.persistAfterMaterialization();
            } catch (error) {
                try {
                    await auth?.cleanupOnFailure?.();
                } catch (cleanupError) {
                    logger.warn('[DAEMON RUN] Connected-service materialization cleanup failed after identity repair refusal', {
                        reason: sanitizeConnectedServiceDiagnosticError(cleanupError),
                    });
                }
                logger.warn('[DAEMON RUN] Failed to persist repaired connected-service materialization identity after exact existing-session materialization', {
                    reason: sanitizeConnectedServiceDiagnosticError(error),
                });
                return {
                    ok: false,
                    result: buildMaterializationIdentityMissingSpawnErrorResult({
                        agentId: input.catalogAgentId,
                        reason: 'identity_repair_persist_failed',
                    }),
                };
            }
        }
    } else if (shouldResolveAuth && !input.catalogAgentId) {
        logger.warn('[DAEMON RUN] Ignoring connected-services spawn request for configured backend target');
    }

    const requiresRequesterNativeHome = Boolean(agentLaunchTarget || !allowNativeAccountCredentials);
    // A Provider start keeps the person's own home: its conversations stay where a start on their own sign-in
    // looks for them, and that sign-in is there when they leave the Provider.
    if (!auth && input.catalogAgentId && requiresRequesterNativeHome) {
        try {
            const isolated = await materializeConnectedServicesForSpawn({ agentId: input.catalogAgentId,
                ...(agentLaunchTarget ? { agentLaunchTarget } : {}),
                materializationKey, activeServerDir: input.activeServerDir ?? configuration.activeServerDir,
                baseDir: input.connectedServicesMaterializationBaseDir, sessionDirectory: options.directory,
                recordsByServiceId: new Map(), allowNativeAccountState: false,
                retainedForSession: !allowNativeAccountCredentials && Boolean(input.normalizedExistingSessionId),
                ...(accountPluginSettingsSource ? { accountPluginSettingsSource } : {}),
                ...(input.isAccountRuntimeCurrent ? { isAccountRuntimeCurrent: input.isAccountRuntimeCurrent } : {}),
                accountSettings: input.accountSettingsSnapshot?.settings ?? null });
            if (!isolated) throw new Error('agent_native_home_unavailable');
            auth = { ...isolated, cleanupOnFailure: isolated.cleanupOnFailure ?? null,
                cleanupOnExit: isolated.cleanupOnExit ?? null,
                connectedServicesBindings: { v: 2, bindingsByServiceId: {} }, qualifiedPurposeBindingSnapshot: null };
        } catch {
            return { ok: false, result: projectSpawnValidationFailure('requester_agent_credential_isolation_unavailable', REQUESTER_AGENT_HOME_UNAVAILABLE_MESSAGE) };
        }
    }
    const effectiveBindings = auth?.connectedServicesBindings ?? options.connectedServices;
    const effectiveBindingsV1 = readConnectedServiceBindingsOrNull(effectiveBindings);
    const qualifiedPurposeBindingSnapshot =
        auth
        ? auth.qualifiedPurposeBindingSnapshot
        : effectiveBindingsV1 && input.catalogAgentId
        ? resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
            agentId: input.catalogAgentId,
            bindings: effectiveBindingsV1,
            sessionSource: options.runtimeDescriptorV1?.agent.source === 'cloud' ? 'cloud' : 'local',
            teamCredentialBindings: options.teamCredentialBindings,
            contributions: input.pluginRuntimeRegistry.contributes,
            catalogEntry,
        })
        : null;
    return {
        ok: true,
        auth,
        ...(auth?.agentLaunchMaterials ? { agentLaunchMaterials: auth.agentLaunchMaterials } : {}),
        ...(auth?.sessionConnectedAccounts ? { sessionConnectedAccounts: auth.sessionConnectedAccounts } : {}),
        materializationIdentity,
        options: {
            ...options,
            ...(effectiveBindings ? { connectedServices: effectiveBindings } : {}),
        },
        effectiveBindings,
        materializationKey,
        authSessionId,
        qualifiedPurposeBindingSnapshot,
    };
}
