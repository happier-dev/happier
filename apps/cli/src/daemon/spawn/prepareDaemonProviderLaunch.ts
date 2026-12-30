import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { readSessionModelSelectionProviderConnectionId, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { join } from 'node:path';

import type {
    BackendTargetRefV2,
    ArtifactSharingResourceV1,
    ConnectedServiceBindingsV2,
    SessionProviderBindingMetadataV1,
} from '@happier-dev/protocol';
import { readSessionSpawnModelChoice } from '@happier-dev/protocol/actions/executor/sessionSpawn';
import { readSessionStartupFailurePreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { TeamCredentialProviderModelCatalogEntryV1 } from '@happier-dev/protocol/teams';

import type { CatalogAgentId } from '@/agent/catalog/ids';
import { resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import type { DaemonSpawnHooks } from '@/daemon/spawnHooks';
import type { SpawnSessionOptions, SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { SPAWN_SESSION_ERROR_CODES, projectSpawnValidationFailure } from '@/session/shared/spawnSessionContract';
import { configuration } from '@/configuration';
import { readLeasedAgentProviderRequirements } from '@/plugins/runtime/providerBindings/adapter';
import { createProviderRuntimeStateStore } from '@/providers/runtimeState';
import type { ProviderRuntimeModelProjectionReader } from '@/providers/spawn/runtimeCatalog';
import { prepareProviderLaunch, type PreparedProviderLaunch } from '@/providers/lifecycle/prepareLaunch';
import type { ManagedPurposeLaunchContext, PreparedManagedPurposeLaunch } from '@/providers/lifecycle/managedPurposeLaunch';
import { resolveProviderBrokerLocalCredential } from '@/providers/broker/providerBrokerPrivateProtocol';
import { readConnectedAccountCatalogDeclarations, readProviderConnectedAccountSessionBindings } from '@/providers/modelManagement/connectedAccountCatalog';
import type { ProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import type { ProviderSpawnAuthorizationAttempt } from '@/providers/spawn/authorize';
import { createRuntimeProviderSpawnAuthorizationAttempt, filterSuppressedConnectedServiceBindings } from '@/providers/spawn/authorize';
import { resolveAgentNativeSpawnDefinitiveRejection } from '@/providers/spawn/currentDefinitiveRejection';
import {
    getActiveAccountSettingsSnapshot,
    type ActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { validateSpawnProfileEnvironment } from '@/settings/profiles/validateSpawnProfile';
import { readProfileSettingsFromAccountSnapshot } from '@/settings/profiles/readProfilesFromAccountSettings';
import { logger } from '@/ui/logger';
import type {
    ResolveManagedProviderPurposeBindingIntent,
} from '@/providers/managed/resolvePurposeBindingSnapshot';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';

import { resolveSpawnChildEnvironment, type AdmittedProviderToolPrerequisites, type AdmittedSpawnAgentCliLaunch } from './resolveSpawnChildEnvironment';
import type { AdmittedPresetEnvironment } from './resolveSpawnLaunchProfileDefaults';
import type { SpawnPluginRuntimeLease } from './spawnPluginRuntimeLease';
import { buildProviderSpawnErrorResult } from './buildProviderSpawnErrorResult';
import { projectConnectedAccountPoolSpawnRefusal } from './projectConnectedAccountPoolSpawnRefusal';
import { projectChildEnvironmentFailure } from './projectChildEnvironmentFailure';

type PreparedDaemonProviderLaunch = Readonly<{
    ok: true;
    options: SpawnSessionOptions;
    attempt: ProviderSpawnAuthorizationAttempt | null;
    managedPurpose?: PreparedManagedPurposeLaunch;
    preparedProvider?: PreparedProviderLaunch;
    /** The Session's accounts with those the Provider replaces, which `options` leaves out of this start only. */
    retainedConnectedServices?: ConnectedServiceBindingsV2;
    agentTargetKey: string | null;
    providerSessionId: string | null;
    admittedAgentCliLaunch?: AdmittedSpawnAgentCliLaunch;
    providerToolPrerequisitesAdmitted?: AdmittedProviderToolPrerequisites;
}>;

type DaemonProviderLaunchRefusal = Readonly<{
    ok: false;
    result: Extract<SpawnSessionResult, { type: 'error' }>;
}>;

export async function prepareDaemonProviderLaunch(input: Readonly<{
    admittedAgentCliLaunch?: AdmittedSpawnAgentCliLaunch;
    agentIsolation?: import('../agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchContext;
    signal?: AbortSignal;
    options: SpawnSessionOptions;
    effectiveBackendTarget: BackendTargetRefV2;
    catalogAgentId: CatalogAgentId | null;
    modelSelection?: SessionModelSelection;
    /** Exact requester-owned Provider launch retained by the planned restart owner. */
    preparedManagedPurpose?: PreparedManagedPurposeLaunch;
    preparedProvider?: PreparedProviderLaunch;
    preparedRestartReasoningEffort?: string;
    /** Exact offered source row resolved by Session launch composition. Not authentication authority. */
    teamModelRow?: TeamCredentialProviderModelCatalogEntryV1;
    profileEnvironmentVariables: Readonly<Record<string, string>>;
    savedSecretEnvironmentNames?: readonly string[];
    allowNativeAccountCredentials?: boolean;
    daemonSpawnHooks: DaemonSpawnHooks | null;
    persistedProviderBinding: SessionProviderBindingMetadataV1 | null;
    normalizedExistingSessionId: string;
    pluginRuntimeLease: SpawnPluginRuntimeLease;
    launchResourceScope: ProviderLaunchResourceScope;
    resolveProvidersFeatureEnabled?: () => boolean | Promise<boolean>;
    resolveManagedPurposeBindingIntent?: ResolveManagedProviderPurposeBindingIntent;
    resolveManagedPurposeBindingIntentSelection?: import('@/providers/modelManagement/connectedAccountCatalog').ResolveManagedProviderPurposeBindingIntentSelection;
    managedProviderAccountAuthority?: import('@/plugins/runtime/providerBindings/runtimeTypes').ManagedProviderInvocationAccountAuthority | null;
    processEnv: NodeJS.ProcessEnv;
    admittedPresetEnvironment?: AdmittedPresetEnvironment | null;
    launchProfileArtifacts?: ReadonlyMap<string, ArtifactSharingResourceV1>;
    externalDeploymentOnly?: true;
    /** Null when no Account's Settings apply to this launch; omitted reads the installed Account. */
    accountSettingsSnapshot?: ActiveAccountSettingsSnapshot | null;
    readAccountSettingsSnapshot?: () => ActiveAccountSettingsSnapshot | null;
    providerRuntimeHomeDir?: string;
    savedSecretOperationContext?: SavedSecretOperationContextV1;
    sessionGrantedSecrets?: ReadonlyMap<string, string>;
    readModelProjection?: ProviderRuntimeModelProjectionReader;
}> & Pick<ManagedPurposeLaunchContext, 'readSessionAccountPorts' | 'suppliedModel' | 'purposeBindings' | 'connectedAccountRequestAuth' | 'restartCredentialAdmission' | 'providerConnectionHttpTransport' | 'resolveProviderAddresses' | 'observeConnectedAccountSourceModels'>): Promise<PreparedDaemonProviderLaunch | DaemonProviderLaunchRefusal> {
    const sourceModel = input.teamModelRow;
    if (sourceModel && (sourceModel.availability !== 'available'
        || sourceModel.selection.agentTargetKey !== input.modelSelection?.ref.agentTargetKey
        || sourceModel.selection.modelId !== input.modelSelection?.ref.modelId)) {
        return { ok: false, result: projectSpawnValidationFailure('team_credential_provider_selection_not_current') };
    }
    const readAccountSettingsSnapshot = input.readAccountSettingsSnapshot
        ?? (() => input.accountSettingsSnapshot === undefined ? getActiveAccountSettingsSnapshot() : input.accountSettingsSnapshot);
    const nativePreflight = resolveAgentNativeSpawnDefinitiveRejection({
        agentId: input.catalogAgentId,
        ...(sourceModel ? { sourceModel: sourceModel.descriptor } : {}),
        selection: {
            modelId: input.preparedManagedPurpose?.selection.modelId ?? input.modelSelection?.ref.modelId,
            // A Team model without its row here is admitted when the Session's Agent opens it.
            ...(input.preparedManagedPurpose ? {} : { modelSelection: input.modelSelection?.ref }),
            providerConnectionId: !input.preparedManagedPurpose && input.modelSelection
                ? readSessionModelSelectionProviderConnectionId(input.modelSelection) : undefined,
            acpSessionModeId: input.options.agentModeId,
            sessionConfigOptionOverrides: input.options.sessionConfigOptionOverrides,
        },
    });
    if (!nativePreflight.ok) {
        return {
            ok: false,
            result: {
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
                errorMessage: nativePreflight.launchError.message,
                errorDetail: nativePreflight.launchError,
            },
        };
    }

    const appliedPluginRuntimeLease = await input.pluginRuntimeLease.acquire();

    if (input.admittedPresetEnvironment !== null
        && typeof input.options.profileId === 'string' && input.options.profileId.trim().length > 0) {
        const reservedEnvironmentVariableNames = new Set(
            input.catalogAgentId
                ? readLeasedAgentProviderRequirements({
                    lease: appliedPluginRuntimeLease,
                    agentId: input.catalogAgentId,
                })
                    ?.authIsolation.ownedEnvKeys ?? []
                : [],
        );
        try {
            const admittedEnvironment = input.admittedPresetEnvironment;
            const accountSnapshot = admittedEnvironment ? undefined
                : input.accountSettingsSnapshot === undefined ? readAccountSettingsSnapshot() : input.accountSettingsSnapshot;
            const validation = validateSpawnProfileEnvironment(admittedEnvironment
                ? { admittedEnvironment, reservedEnvironmentVariableNames }
                : {
                    rawSettings: readProfileSettingsFromAccountSnapshot(accountSnapshot),
                    profileCatalog: accountSnapshot?.profileCatalog,
                    profileId: input.options.profileId,
                    artifactsById: input.launchProfileArtifacts,
                    reservedEnvironmentVariableNames,
                });
            if (!validation.ok) throw new Error(validation.message);
        } catch (error) {
            return {
                ok: false,
                result: {
                    type: 'error',
                    errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_ENVIRONMENT_VARIABLES,
                    errorMessage: error instanceof Error ? error.message : 'Invalid Profile launch environment',
                },
            };
        }
    }

    const { callerInputConstraints: _callerInputConstraints, ...launchOptions } = input.options;
    let optionsWithProviderIsolation: SpawnSessionOptions = {
        ...launchOptions,
        backendTarget: input.effectiveBackendTarget,
    };
    const providerSessionId = input.normalizedExistingSessionId || input.options.scopedSessionReopen?.sessionId || null;
    let admittedAgentCliLaunch: AdmittedSpawnAgentCliLaunch | undefined;
    let providerToolPrerequisitesAdmitted: AdmittedProviderToolPrerequisites | undefined;
    const connectedServices = ConnectedServiceBindingsV2IngressSchema.safeParse(input.options.connectedServices).data ?? null;
    const prepared = input.preparedManagedPurpose ?? input.preparedProvider ?? await prepareProviderLaunch<DaemonProviderLaunchRefusal>({
        ...(input.options.callerInputConstraints ? { callerInputConstraints: input.options.callerInputConstraints } : {}),
        permissionMode: input.options.permissionMode ?? 'default',
        ...(input.modelSelection ? { selection: input.modelSelection } : {}),
        backendTarget: input.effectiveBackendTarget,
        machineId: input.options.machineId,
        agentId: input.catalogAgentId,
        previousBinding: input.persistedProviderBinding,
        connectedServices,
        featureEnabled: input.resolveProvidersFeatureEnabled ?? (() => false),
        managedPurposeContext: { lease: appliedPluginRuntimeLease, readModelProjection: input.readModelProjection,
            happyHomeDir: input.providerRuntimeHomeDir ?? configuration.happyHomeDir, signal: input.signal,
            resolveManagedPurposeBindingIntentSelection: input.resolveManagedPurposeBindingIntentSelection,
            purposeBindings: input.purposeBindings, connectedAccountRequestAuth: input.connectedAccountRequestAuth,
            restartCredentialAdmission: input.restartCredentialAdmission,
            observeConnectedAccountSourceModels: input.observeConnectedAccountSourceModels,
            providerConnectionHttpTransport: input.providerConnectionHttpTransport, resolveProviderAddresses: input.resolveProviderAddresses,
            accountAuthority: input.managedProviderAccountAuthority,
            readSessionAccountPorts: input.readSessionAccountPorts, suppliedModel: input.suppliedModel },
        resolvePrerequisites: async (providerBindingContext) => {
            const providerPrerequisites = await resolveSpawnChildEnvironment({
                admittedAgentCliLaunch: input.admittedAgentCliLaunch,
                signal: input.signal,
                agentIsolation: input.agentIsolation,
                happyHomeDir: configuration.happyHomeDir,
                pluginRuntimeRegistry: appliedPluginRuntimeLease.registry,
                options: optionsWithProviderIsolation,
                resolvedAgentId: input.catalogAgentId,
                savedSecretOperationContext: input.savedSecretOperationContext,
                profileEnvironmentVariables: input.profileEnvironmentVariables,
                admittedPresetEnvironment: input.admittedPresetEnvironment ?? undefined,
                savedSecretEnvironmentNames: input.savedSecretEnvironmentNames,
                allowNativeAccountCredentials: input.allowNativeAccountCredentials,
                daemonSpawnHooks: input.daemonSpawnHooks,
                processEnv: input.processEnv,
                logDebug: (message) => logger.debug(message),
                logInfo: (message) => logger.info(message),
                logWarn: (message) => logger.warn(message),
                connectedServiceAuth: null,
                providerBindingContext: { v: 1, ...providerBindingContext },
                providerBindingPrerequisitesOnly: true,
            });
            if (providerPrerequisites.cleanupOnFailure || providerPrerequisites.cleanupOnExit) {
                input.launchResourceScope.register({
                    onFailure: providerPrerequisites.cleanupOnFailure ?? (() => {}),
                    onExit: providerPrerequisites.cleanupOnExit ?? (() => {}),
                });
            }
            if (providerPrerequisites.ok) {
                admittedAgentCliLaunch = providerPrerequisites.admittedAgentCliLaunch;
                providerToolPrerequisitesAdmitted = providerPrerequisites.providerToolPrerequisitesAdmitted;
            }
            return providerPrerequisites.ok
                ? { ok: true as const }
                : {
                    ok: false as const,
                    result: projectChildEnvironmentFailure(providerPrerequisites),
                };
        },
        createAuthorizationAttempt: async ({
            selection,
            machineId,
            agentTargetKey,
            agentId,
            managedPurposeBindingSnapshot,
        }) => {
            return createRuntimeProviderSpawnAuthorizationAttempt({
                signal: input.signal,
                externalDeploymentOnly: input.externalDeploymentOnly,
                selection,
                machineId,
                agentTargetKey,
                agentId,
                sessionConfigOptionOverrides: input.options.sessionConfigOptionOverrides,
                ...(input.persistedProviderBinding ? { reopensSession: true as const } : {}),
                lease: appliedPluginRuntimeLease,
                getAccountSettingsSnapshot: readAccountSettingsSnapshot,
                runtimeStateStore: createProviderRuntimeStateStore({
                    happyHomeDir: input.providerRuntimeHomeDir ?? configuration.happyHomeDir,
                    machineId,
                }),
                ...(input.readModelProjection ? { readModelProjection: input.readModelProjection } : {}),
                materializationBaseDir: join(input.providerRuntimeHomeDir ?? configuration.happyHomeDir, 'providers', 'materialized'),
                ...(input.savedSecretOperationContext ? { savedSecretOperationContext: input.savedSecretOperationContext } : {}),
                ...(input.sessionGrantedSecrets ? { sessionGrantedSecrets: input.sessionGrantedSecrets } : {}),
                ...(providerSessionId ? { sessionId: providerSessionId } : {}),
                ...(input.resolveManagedPurposeBindingIntent
                    ? {
                        resolveManagedPurposeBindingIntent:
                            input.resolveManagedPurposeBindingIntent,
                    }
                    : {}),
                ...(managedPurposeBindingSnapshot
                    ? { managedPurposeBindingSnapshot }
                    : {}),
            });
        },
    });
    if (!prepared.ok) {
        if ('result' in prepared) return prepared;
        return { ok: false, result: prepared.poolRefusal
            ? projectConnectedAccountPoolSpawnRefusal(prepared.poolRefusal)
            : buildProviderSpawnErrorResult(prepared.error) };
    }
    if (prepared.kind === 'native') {
        let retainedConnectedServices: ConnectedServiceBindingsV2 | undefined;
        if (input.catalogAgentId && connectedServices) {
            const contributions = appliedPluginRuntimeLease.registry.contributes;
            const providerSelections = readProviderConnectedAccountSessionBindings({ registry: contributions, connectedServices });
            if (providerSelections.length > 0) {
                const launchPurposes = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({
                    agentId: input.catalogAgentId, contributions,
                });
                const agentAndToolServices = new Set(launchPurposes?.authorizedPurposes.flatMap(
                    scope => scope.serviceRefs.map(buildQualifiedPluginContributionKey),
                ));
                const isolated = filterSuppressedConnectedServiceBindings({ bindings: connectedServices,
                    suppressConnectedServiceIds: providerSelections.map(({ binding: { target } }) =>
                        buildQualifiedPluginContributionKey(target.kind === 'account' ? target.account.service : target.service),
                    ).filter(serviceId => !agentAndToolServices.has(serviceId)),
                });
                if (isolated.suppressedServiceIds.length > 0) {
                    if ((!providerSessionId || input.options.freshSessionCreation === true)
                        && !input.options.scopedSessionReopen
                        && !input.persistedProviderBinding
                        && !readNonBlankOpaqueIdentifier(input.options.resume)
                        && readSessionSpawnModelChoice({
                            modelSelection: input.modelSelection ?? input.options.modelSelection,
                            // Explicit Automatic still occupies the model slot in the creation recipe.
                            configuration: input.options.sessionCreationCorrespondence?.recipe.configuration ?? undefined,
                            teamCredentialBindings: input.options.teamCredentialBindings,
                        }, input.effectiveBackendTarget) === undefined) {
                        const agent = readLeasedAgentProviderRequirements({ lease: appliedPluginRuntimeLease, agentId: input.catalogAgentId });
                        const hasApplicablePool = agent && providerSelections.some(({ provider, binding }) => {
                            const { target } = binding;
                            if (target.kind !== 'group' || agentAndToolServices.has(buildQualifiedPluginContributionKey(target.service))) return false;
                            return readConnectedAccountCatalogDeclarations({
                                registry: contributions, provider, target, purpose: binding.purpose.purpose, protocols: agent.acceptsProtocols,
                            }).some(({ endpoints }) => endpoints.some(endpoint => resolveProviderBrokerLocalCredential(endpoint.protocol, agent).ok));
                        });
                        if (hasApplicablePool) {
                            const code = 'agent_startup_model_reconciliation_failed';
                            const failureCause = { code, phase: 'client_start', failureReason: 'model_selection_required', retryable: false } as const;
                            return { ok: false, result: projectSpawnValidationFailure({
                                kind: 'launch_error', code, failureCause,
                                message: readSessionStartupFailurePreview(code, undefined, failureCause)!,
                            }) };
                        }
                    }
                    // Retain Provider inputs for later picks without using them as Agent credentials.
                    retainedConnectedServices = connectedServices;
                    optionsWithProviderIsolation = {
                        ...optionsWithProviderIsolation,
                        connectedServices: isolated.bindings ?? { v: 2, bindingsByServiceId: {} },
                    };
                }
            }
        }
        return {
            ok: true,
            options: optionsWithProviderIsolation,
            ...(retainedConnectedServices ? { retainedConnectedServices } : {}),
            attempt: null,
            agentTargetKey: null,
            providerSessionId: null,
        };
    }

    if (prepared.kind === 'managedPurpose') {
        const { preparedRestartReasoningEffort, modelSelection } = input;
        if (input.preparedManagedPurpose && modelSelection && preparedRestartReasoningEffort !== undefined) {
            const updatedAt = modelSelection.updatedAt;
            const retained = optionsWithProviderIsolation.sessionConfigOptionOverrides;
            optionsWithProviderIsolation = {
                ...optionsWithProviderIsolation,
                sessionConfigOptionOverrides: {
                    v: 1,
                    updatedAt: Math.max(updatedAt, retained?.updatedAt ?? 0),
                    overrides: { ...retained?.overrides,
                        [PROVIDER_REASONING_EFFORT_OPTION_ID]: { updatedAt, value: preparedRestartReasoningEffort } },
                },
            };
        }
        return { ok: true, options: optionsWithProviderIsolation, attempt: null, managedPurpose: prepared,
            agentTargetKey: prepared.agentTargetKey, providerSessionId };
    }
    input.launchResourceScope.register({
        onFailure: prepared.attempt.cleanupOnFailure,
        onExit: () => {},
    });
    optionsWithProviderIsolation = {
        ...optionsWithProviderIsolation,
        connectedServices: prepared.connectedServices ?? { v: 2, bindingsByServiceId: {} },
    };
    if (prepared.suppressedConnectedServiceIds.length > 0) {
        logger.info(
            `[DAEMON RUN] Provider binding suppressed conflicting connected services for this spawn: ${prepared.suppressedConnectedServiceIds.join(', ')}`,
        );
    }
    return {
        ok: true,
        options: optionsWithProviderIsolation,
        ...(connectedServices && prepared.suppressedConnectedServiceIds.length > 0 ? { retainedConnectedServices: connectedServices } : {}),
        attempt: prepared.attempt,
        preparedProvider: prepared,
        agentTargetKey: prepared.agentTargetKey,
        providerSessionId,
        admittedAgentCliLaunch,
        providerToolPrerequisitesAdmitted,
    };
}
