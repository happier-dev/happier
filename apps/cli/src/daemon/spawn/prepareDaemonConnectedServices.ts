import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import type { TransitionConnectedServiceAdmission } from '@/session/agentTransition/failedFirstLaunch';
import { createRequesterPluginSettingsSource } from '@/daemon/sessionEncryption/requesterPluginSettings';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { prepareDaemonAgentIsolationIdentity, type PreparedDaemonAgentIsolationIdentity, type PrepareAgentIsolationMember } from './prepareDaemonAgentIsolationIdentity';
export type { PrepareAgentIsolationMember } from './prepareDaemonAgentIsolationIdentity';
import { resolveConnectedServiceMaterializedRootDir } from '../connectedServices/materialize/resolveConnectedServiceMaterializedRootDir';
import { resolveConnectedServicesProviderStateSharingPolicyV1 } from '@happier-dev/protocol/account/settings/connected-services';
import type { ConnectedServiceBindingsV2, ConnectedServiceMaterializationIdentityV1, SessionProviderBindingMetadataV1 } from '@happier-dev/protocol';

import type { PreparedManagedPurposeLaunch } from '@/providers/lifecycle/managedPurposeLaunch';
import { createAllowedEnvKeySet, isAllowedEnvKey } from '@/utils/env/envKeyAllowlist';
import { mergeProcessEnv, stripUnsetEnvironmentVariables, type ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import type {
    SessionSyncPendingInputServerContractResult,
} from '@/api/clientCompatibility/sessionSyncPendingInputServerContract';
import { configuration } from '@/configuration';
import { getActiveAccountSettingsSnapshot, type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SpawnSessionOptions, SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { REQUESTER_AGENT_HOME_UNAVAILABLE_MESSAGE, SPAWN_SESSION_ERROR_CODES, projectSpawnValidationFailure } from '@/session/shared/spawnSessionContract';
import { logger } from '@/ui/logger';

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
import { resolveConnectedServiceAuthForLaunch, type ConnectedServiceLaunchAuthGroupCoordinatorFactory } from '../connectedServices/resolveConnectedServiceAuthForLaunch';
import {
    ConnectedServiceQualifiedPurposeAuthorityError,
    ConnectedServiceSpawnNoEligibleMemberError,
    ConnectedServiceSpawnResumeUnreachableError,
    resolveConnectedServiceAuthForSpawn,
} from '../connectedServices/resolveConnectedServiceAuthForSpawn';
import { ConnectedServiceAuthGroupQuotaProbeIncompleteError } from '../connectedServices/accountGroups/quotas/preTurnQuotaProbe';
import {
    resolveQualifiedPurposeBindingSnapshotForAgentSpawn,
    type AgentSpawnPurposeContributions,
} from '../connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import {
    sanitizeConnectedServiceDiagnosticError,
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
import { expandSpawnProfileEnvironment } from './resolveSpawnChildEnvironment';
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

export function buildConnectedServiceQuotaPreflightIncompleteSpawnErrorResult(): Extract<SpawnSessionResult, { type: 'error' }> {
    return projectSpawnValidationFailure('connected_service_quota_preflight_incomplete');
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

export async function prepareDaemonConnectedServices(input: Readonly<{
    preparedAgentIsolationIdentity?: PreparedDaemonAgentIsolationIdentity;
    prepareAgentIsolationMember?: PrepareAgentIsolationMember;
    signal?: AbortSignal;
    options: SpawnSessionOptions;
    onCredentialPreflightRefused?: () => void;
    transitionAccountAdmission?: TransitionConnectedServiceAdmission;
    managedPurpose?: Pick<PreparedManagedPurposeLaunch, 'agentConnectedServices'>;
    providerMaterialization?: SessionProviderBindingMetadataV1['materialization'];
    profileEnvironmentVariables?: Readonly<Record<string, string>>;
    normalizedExistingSessionId: string;
    requestedSessionId: string;
    effectiveResume: string;
    candidatePersistedSessionFile?: string | null;
    catalogAgentId: CatalogAgentId | null;
    credentials: SpawnCredentials;
    /** Null when no Account's Settings apply to this launch; omitted reads the installed Account. */
    accountSettingsSnapshot?: ActiveAccountSettingsSnapshot | null;
    /** False when the Machine's native Agent sign-in is not this launch's own; omitted follows the requester bootstrap. */
    allowNativeAccountCredentials?: boolean;
    activeServerDir?: string;
    qualifiedConnectedAccountApi?: Parameters<typeof resolveConnectedServiceAuthForSpawn>[0]['qualifiedConnectedAccountApi'];
    connectedAccountsOwner?: Parameters<typeof resolveConnectedServiceAuthForSpawn>[0]['connectedAccountsOwner'];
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
        vendorResumeId: string | null;
    }>) => Promise<MissingConnectedServiceMaterializationIdentityRepair | null>;
}>): Promise<PreparedDaemonConnectedServices | Readonly<{
    ok: false;
    result: Extract<SpawnSessionResult, { type: 'error' }>;
}>> {
    const admittedBindings = ConnectedServicesBindingsIngressSchema.safeParse(
        input.managedPurpose ? input.managedPurpose.agentConnectedServices ?? undefined : input.options.connectedServices,
    );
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
    const allowNativeAccountCredentials = input.allowNativeAccountCredentials ?? allowsNativeAccountCredentials(input.options);
    const granted = input.sessionGrantConnectedAccounts;
    const activatePurposeBindings = granted ? granted.owner.activatePurposeBindings : input.activatePurposeBindings;
    const accountPluginSettingsSource = input.options.requesterSessionBootstrap
        ? createRequesterPluginSettingsSource({ bootstrap: input.options.requesterSessionBootstrap,
            isCurrent: input.isAccountRuntimeCurrent, signal: input.signal })
        : undefined;
    const shouldResolveAuth = shouldResolveConnectedServiceAuthForSpawn(admittedOptions);
    let materializationIdentity =
        readConnectedServiceMaterializationIdentityFromSpawnOptions(input.options)
        ?? readConnectedServiceMaterializationIdentityFromEnvironment(input.options.environmentVariables);
    let missingIdentityRepair: MissingConnectedServiceMaterializationIdentityRepair | null = null;
    if (shouldResolveAuth && !materializationIdentity) {
        if (input.normalizedExistingSessionId) {
            const connectedServices = admittedBindings.data ?? null;
            if (
                input.catalogAgentId
                && connectedServiceBindingsRequireMaterializationIdentity(connectedServices)
                && input.repairMissingMaterializationIdentity
            ) {
                missingIdentityRepair = await input.repairMissingMaterializationIdentity({
                    sessionId: input.normalizedExistingSessionId,
                    agentId: input.catalogAgentId,
                    connectedServices,
                    vendorResumeId: input.effectiveResume || null,
                });
                materializationIdentity = missingIdentityRepair?.identity ?? null;
            }
            if (!materializationIdentity) {
                return {
                    ok: false,
                    result: buildMaterializationIdentityMissingSpawnErrorResult({
                        agentId: input.catalogAgentId,
                        reason: 'missing_identity_and_resume_state',
                    }),
                };
            }
        } else {
            materializationIdentity = resolveConnectedServiceMaterializationIdentityForSpawn({
                options: input.options,
            });
        }
    }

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
        admittedBindings.data && input.catalogAgentId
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
            auth = await resolveConnectedServiceAuthForLaunch({
                signal: input.signal,
                ...(agentLaunchTarget ? { agentLaunchTarget } : {}),
                agentId: input.catalogAgentId,
                modelId: options.modelSelection?.ref.modelId,
                connectedServicesBindingsRaw: options.connectedServices,
                ...(accountAdmission ? { admittedAuth: accountAdmission.auth,
                    retainAdmittedAccount: input.transitionAccountAdmission?.retainAdmittedAccount ?? true } : {}),
                materializationKey,
                requesterWorkAttributionV1: options.requesterSessionBootstrap?.attribution
                    ?? options.requesterWorkAttributionV1,
                activeServerDir: input.activeServerDir ?? configuration.activeServerDir,
                baseDir: input.connectedServicesMaterializationBaseDir,
                sessionDirectory: options.directory,
                credentials: input.credentials,
                connectedAccountsOwner: granted ? granted.owner : input.connectedAccountsOwner,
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
                ...(options.runtimeDescriptorV1
                    ? { runtimeDescriptorV1: options.runtimeDescriptorV1 }
                    : {}),
                resumeReachabilityRequired: spawnSharedStateContinuityRequested,
                userInitiated: options.executionAuthorization?.provenance === 'user_request',
                resolveQualifiedPurposeBindingSnapshot: (bindings) =>
                    resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
                        agentId: input.catalogAgentId!,
                        bindings,
                        sessionSource: options.runtimeDescriptorV1?.agent.source === 'cloud' ? 'cloud' : 'local',
                        teamCredentialBindings: options.teamCredentialBindings,
                        contributions: input.pluginRuntimeRegistry.contributes,
                        catalogEntry,
                    }),
                ...(activatePurposeBindings
                    ? {
                        activateQualifiedPurposeBindings: (snapshot) => {
                            const consumer = snapshot.purposes[0]?.consumer;
                            if (!consumer) {
                                throw new Error(
                                    'connected_account_materialization_consumer_unavailable',
                                );
                            }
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
                                bindings: snapshot.bindings,
                                ...(snapshot.directMaterialOrigins
                                    ? { directMaterialOrigins: snapshot.directMaterialOrigins }
                                    : {}),
                            });
                        },
                    }
                    : {}),
            }, input.createConnectedServiceLaunchAuthGroupCoordinator ?? (async () => null));
        } catch (error) {
            if (error instanceof ConnectedServiceSpawnNoEligibleMemberError) {
                return { ok: false, result: {
                    type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
                    errorMessage: error.code,
                    errorDetail: { kind: 'launch_error', code: error.failureCause?.code ?? error.code,
                        ...(error.failureCause ? { failureCause: error.failureCause } : {}),
                        message: error.failureCause ? 'The selected pool has reached its usage limits.'
                            : 'No connected account in the selected pool is available.',
                        connectedAccountPool: { serviceId: error.serviceId, excluded: [...error.excluded] } },
                } };
            }
            if (error instanceof ConnectedServiceQualifiedPurposeAuthorityError) {
                return {
                    ok: false,
                    result: {
                        type: 'error',
                        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
                        errorMessage: error.code,
                        errorDetail: {
                            kind: 'launch_error',
                            code: error.code,
                            message: `Selected Connected Account is not authorized for this Agent (${error.reason})`,
                        },
                    },
                };
            }
            if (error instanceof ConnectedServiceAuthGroupQuotaProbeIncompleteError) {
                logger.warn('[DAEMON RUN] Connected-services quota preflight incomplete; failing closed before spawn', {
                    agentId: input.catalogAgentId,
                    reason: error.result.reason,
                    requestedProfileCount: error.result.requestedProfileCount,
                    completedProfileCount: error.result.completedProfileCount,
                });
                return {
                    ok: false,
                    result: buildConnectedServiceQuotaPreflightIncompleteSpawnErrorResult(),
                };
            }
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
            const credentialError = buildConnectedServiceCredentialSpawnErrorResult({
                agentId: input.catalogAgentId,
                error,
            });
            if (credentialError) {
                if (!input.effectiveResume) input.onCredentialPreflightRefused?.();
                logger.warn('[DAEMON RUN] Connected services credential preflight failed; failing closed before spawn', {
                    agentId: input.catalogAgentId,
                    code: credentialError.errorCode,
                    ...readConnectedServiceSpawnFailureLogFields(credentialError),
                });
                return { ok: false, result: credentialError };
            }
            // An unclassified resolution failure is still upstream/plugin text:
            // it can name a credential or a local path, and it crosses both the
            // retained daemon log and the spawn result to the requesting client.
            const safeResolutionFailure = sanitizeConnectedServiceDiagnosticError(error);
            logger.debug('[DAEMON RUN] Connected services resolution failed', {
                reason: safeResolutionFailure,
            });
            return {
                ok: false,
                result: projectSpawnValidationFailure('connected_service_resolution_failed', `Connected services resolution failed: ${safeResolutionFailure}`),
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
    const providerNativeHomeDescriptor = !auth && !requiresRequesterNativeHome && materializationIdentity
        && input.providerMaterialization === 'spawnEnv'
        ? await catalogEntry?.getConnectedServiceStateSharingDescriptor?.() : null;
    const providerNativeHome = providerNativeHomeDescriptor?.providerSupportStatus === 'supported'
        ? providerNativeHomeDescriptor.nativeHome : undefined;
    let providerHomeSource: ProcessEnvInput | undefined;
    if (providerNativeHome) {
        const profileEnvironment = expandSpawnProfileEnvironment(
            input.profileEnvironmentVariables ?? options.environmentVariables ?? {}, options.profileId, input.processEnv,
        );
        const homeKeys = createAllowedEnvKeySet([providerNativeHome.environmentKey]);
        let explicitHome: string | undefined;
        const profileEntries = Object.entries(profileEnvironment);
        for (let index = profileEntries.length - 1; index >= 0; index -= 1) {
            const entry = profileEntries[index];
            if (!entry || !isAllowedEnvKey(entry[0], homeKeys)) continue;
            explicitHome = entry[1].trim();
            break;
        }
        // Keep a valid explicit home. The committed materialization identity
        // otherwise gives the Agent the same native home after Stop.
        if (!explicitHome || !isAbsolute(explicitHome)) {
            providerHomeSource = stripUnsetEnvironmentVariables(
                mergeProcessEnv({ baseEnv: input.processEnv, explicitEnv: profileEnvironment }),
                [
                    ...(explicitHome === undefined ? [] : [providerNativeHome.environmentKey]),
                    ...(providerNativeHome.sourceEnvironmentKey ? [providerNativeHome.sourceEnvironmentKey] : []),
                ],
            );
        }
    }

    if (!auth && input.catalogAgentId && (requiresRequesterNativeHome || providerHomeSource)) {
        const ownedHomeKey = materializationIdentity?.id || input.normalizedExistingSessionId || input.requestedSessionId;
        // A home no Session names could be handed to the next person's launch.
        if (!allowNativeAccountCredentials && !ownedHomeKey) {
            return { ok: false, result: projectSpawnValidationFailure('requester_agent_credential_isolation_unavailable', REQUESTER_AGENT_HOME_UNAVAILABLE_MESSAGE) };
        }
        try {
            const isolated = await materializeConnectedServicesForSpawn({ agentId: input.catalogAgentId,
                ...(agentLaunchTarget ? { agentLaunchTarget } : {}),
                materializationKey, activeServerDir: input.activeServerDir ?? configuration.activeServerDir,
                baseDir: input.connectedServicesMaterializationBaseDir, sessionDirectory: options.directory,
                recordsByServiceId: new Map(), allowNativeAccountState: Boolean(providerHomeSource),
                retainedForSession: !allowNativeAccountCredentials && Boolean(input.normalizedExistingSessionId),
                ...(providerHomeSource ? { processEnv: providerHomeSource, nativeHomeOnly: true, signal: input.signal } : {}),
                ...(accountPluginSettingsSource ? { accountPluginSettingsSource } : {}),
                ...(input.isAccountRuntimeCurrent ? { isAccountRuntimeCurrent: input.isAccountRuntimeCurrent } : {}),
                accountSettings: input.accountSettingsSnapshot?.settings
                    ?? (providerHomeSource ? getActiveAccountSettingsSnapshot()?.settings : null) ?? null });
            if (!isolated) throw new Error('agent_native_home_unavailable');
            auth = { ...isolated, cleanupOnFailure: isolated.cleanupOnFailure ?? null,
                cleanupOnExit: isolated.cleanupOnExit ?? null,
                connectedServicesBindings: (providerHomeSource && admittedBindings.data) || { v: 2, bindingsByServiceId: {} },
                qualifiedPurposeBindingSnapshot: null };
        } catch (error) {
            if (providerHomeSource) {
                return { ok: false, result: error instanceof ConnectedServiceMaterializationBlockedError
                    ? buildConnectedServiceMaterializationSpawnErrorResult({ agentId: input.catalogAgentId, diagnostics: error.diagnostics })
                    : projectSpawnValidationFailure('connected_service_resolution_failed', 'Agent native home unavailable') };
            }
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
