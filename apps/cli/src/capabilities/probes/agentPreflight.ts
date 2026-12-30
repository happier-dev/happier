import { isSessionModelRefSourceBound, SessionModelSelectionSchema } from '@happier-dev/protocol/providers/selection/v2';
import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { isRecord, PluginError } from '@happier-dev/plugin-sdk';
import { resolveModelProbeRuntimeTarget, type CloudModelProbeRuntimeTarget } from './resolveModelProbeRuntimeTarget';
import { projectSessionRuntimeFailureCause, SessionRuntimeFailureCauseV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import { resolveAgentNativeHomeLaunchEnvironment } from '@/agent/runtime/resolveAgentNativeHomeLaunchEnvironment';
import type { CreateAgentInvocationServices } from '@/plugins/runtime/invocation/services/types';
import type { AgentProviderCatalogObservationService } from '@/providers/probe/agentCatalogObservation';
import type { ResolveContributedProviderCatalogParsers } from '@/providers/probe/runtimeServices';
import { projectNativeCatalogModels } from './nativeCatalogModels';
import { readAgentStructuredOutputCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import type { ConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import type { ResolvedAgentContribution, ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type { CapabilitiesInvokeResponse } from '@/capabilities/types';
import type { PreflightCatalogCleanupScope } from './preflightCatalogCleanupScope';
import { ConnectedServicesProviderStateSharingSettingsV1Schema } from '@happier-dev/protocol/account/settings/connected-services';
import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { SecretReferenceOverlayV1Schema } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { AgentPassiveRealtimeSetupResultV1Schema } from '@happier-dev/protocol/capabilities/agentPassiveRealtimeSetup';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ProbedCatalogOptionValueSchema } from '@happier-dev/protocol/capabilities';
import { NonBlankOpaqueIdentifierSchema } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { z } from 'zod/mini';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { isProviderSourceModelCatalogConfidenceUsable } from '@happier-dev/protocol/rpc/providers';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { configuration } from '@/configuration';
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';
import { buildScopedProcessEnv, stripUnsetEnvironmentVariables } from '@/utils/processEnv/buildScopedProcessEnv';
import { getAgentModelConfig } from '@happier-dev/agents/models';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { readDeclaredCatalogConnectedServiceIds, resolveCatalogAgentConnectedServiceIds, readDeclaredCatalogConnectedAccountServiceIds, resolveCatalogAgentConnectedAccountServiceIds } from '@/agent/catalog/registry';
import { resolveProbeBackendContext } from '@/rpc/handlers/capabilitiesProbeContext';
import { resolveAgentProbeAccountScope, resolveAgentProbeRuntimeCacheKey } from './agentProbeRuntimeCacheKey';
import {
    admitConnectedServiceAuthForSpawn,
    resolveConnectedServiceAuthForSpawn,
    serializeAdmittedConnectedServiceSelections,
    type ConnectedServiceSpawnAdmission,
} from '@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn';
import { buildConnectedServiceCredentialSpawnErrorResult } from '@/daemon/connectedServices/diagnostics/buildConnectedServiceDiagnosticSpawnErrorResult';
import { isConnectedServiceUxDiagnosticSpawnErrorDetail } from '@happier-dev/protocol/spawnSession';
import { resolveQualifiedPurposeBindingsForAgentProbe, type AgentSpawnQualifiedPurposeBindingSnapshot } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { parseConnectedServiceBindingSelections } from '@/daemon/connectedServices/parseConnectedServicesBindings';
import { createExecutionRunRequesterHomePreparer } from '@/daemon/connectedServices/runs/requesterHome';
import { resolveAgentCliLaunchSpecForRuntime } from '@/packagedRuntime/managedTools/agentCliLaunchSpec';
import { resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import { generateConnectedServiceMaterializationIdentityV1 } from '@/daemon/connectedServices/materialization/identity';
import { resolveConnectedServiceMaterializedRootDir } from '@/daemon/connectedServices/materialize/resolveConnectedServiceMaterializedRootDir';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { sanitizeEnvVarRecord } from '@/terminal/runtime/envVarSanitization';
import { stripSessionControlEnvOverrides } from '@/session/runtime/control/sessionControlEnvironment';
import { isDynamicModelProbeEnabled, resolveNativeCatalogTarget, type NativeCatalogTargetResolution } from '@/providers/probe/nativeCatalogCredential';
import { resolveNativeCatalogObservationContext } from '@/providers/probe/resolveNativeCatalogObservationContext';
import { ProviderProbeCancelledError } from '@/providers/probe/client';
import {
    PreflightPreparationResponseError,
    probeAgentModelsBestEffort,
    type PreparedColdModelsProbe,
} from './agentModelsProbe';
import { isAgentPreflightDeadlineAbort } from './preflightDeadline';
import { logger } from '@/ui/logger';
import { probeAgentModesBestEffort } from './agentModesProbe';
import { probeAgentConfigOptionsBestEffort } from './agentConfigOptionsProbe';
import { probeAgentCatalogs } from './agentCatalogsProbe';
import { resolvePreflightSessionControlsProbeAdapter } from './resolvePreflightSessionControlsProbeAdapter';
import { prepareProfileProbeEnvironment, type ProfileProbeEnvironment } from './resolveProfileProbeEnvironment';
import { resolvePreflightSessionControlsProbeEnvironment, withPreflightSessionControlsProbeEnvironment } from './preflightSessionControlsProbeEnvironment';

const DEFAULT_PROBE_MODELS_TIMEOUT_MS = 30_000;
const ConfigOptionOverridesSchema = z.record(NonBlankOpaqueIdentifierSchema, ProbedCatalogOptionValueSchema);

type ConnectedServiceProbeCredentials = NonNullable<
    Awaited<ReturnType<typeof resolveProbeBackendContext>>['credentials']
>;
type ConnectedServiceProbeApi = Parameters<typeof resolveConnectedServiceAuthForSpawn>[0]['api'];

export type CliProbeDependencies = Readonly<{
    savedSecretOperationContext?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1;
    secretSources?: import('@/plugins/runtime/lifecycle/contributions/targetSecretSources').TargetSecretSourcesV1;
    accountContext?: NonNullable<Parameters<typeof resolveProbeBackendContext>[1]>['accountContext'];
    createAgentInvocationServices?: CreateAgentInvocationServices;
    agentCatalogEntry?: AgentCatalogEntry | null;
    agentRuntimeCacheKey?: string;
    createApiClient?: (credentials: ConnectedServiceProbeCredentials) => Promise<ConnectedServiceProbeApi>;
    getAgentCatalogObservation?: () => Readonly<{
        machineId: string;
        service: AgentProviderCatalogObservationService;
    }> | null;
    agentRegistrySnapshot?: ResolvedContributionRegistry;
    resolveContributedCatalogParsers?: ResolveContributedProviderCatalogParsers;
    activatePurposeBindings?: ConnectedAccountPurposeBindingOwner['activatePurposeBindings'];
    connectedAccountsOwner?: Parameters<CreateAgentInvocationServices>[0]['connectedAccountsOwner'];
    isAgentRegistryCurrent?: () => boolean;
    resolveNativeCatalogTarget?: (input: Parameters<typeof resolveNativeCatalogTarget>[0]) => Promise<NativeCatalogTargetResolution>;
}>;

export type CliProbeRequestContext = Readonly<{
    cloudModelAdmission?: Readonly<{
        target: CloudModelProbeRuntimeTarget;
        requester: import('@/daemon/sessionEncryption/requesterAccountActionContext').RequesterAccountActionContext;
    }>;
    machineAdmission?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1['machineAdmission'];
    signal?: AbortSignal;
    withholdAccount?: true;
    deadlineSignal?: AbortSignal;
    deadlineAtMs?: number;
    cleanupScope?: PreflightCatalogCleanupScope;
}>;

type ConnectedServiceProbeEnvironment = Readonly<{
    exactPurposeBindingSubjectId?: string;
    modelContextWindows?: PreparedColdModelsProbe['modelContextWindows'];
    materializedEnv: Readonly<Record<string, string>> | null;
    unsetEnvKeys: readonly string[];
    connectedServiceSelectionCacheKey: string | null;
    cleanup: (() => Promise<void>) | null;
}>;

type PreparedNativeLaunch = Readonly<{
    env: NodeJS.ProcessEnv;
    materializedEnv: Readonly<Record<string, string>>;
    acquireEnvironment: (signal?: AbortSignal) => Promise<NodeJS.ProcessEnv>;
    commandArgsSuffix?: readonly string[];
    modelContextWindows?: PreparedColdModelsProbe['modelContextWindows'];
    connectedServiceSelectionCacheKey: string | null;
    profileCacheKey: string | null;
    dispose: () => Promise<void>;
}>;

function mapConnectedServicePreflightError(
    agentId: string,
    error: unknown,
): CapabilitiesInvokeResponse {
    const failure = buildConnectedServiceCredentialSpawnErrorResult({ agentId, error });
    const failureCause = projectSessionRuntimeFailureCause(error, 'client_start', 'capabilities.preflight.credentials');
    if (failure && isConnectedServiceUxDiagnosticSpawnErrorDetail(failure.errorDetail)) {
        const diagnostic = failure.errorDetail.uxDiagnostic;
        return { ok: false, error: {
            code: diagnostic.code,
            message: diagnostic.code,
            retryable: diagnostic.retryable,
            failureCause,
        } };
    }
    // The capability service owns typed exception projection. Never
    // forward credential-bearing messages or arbitrary error metadata.
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') throw error;
    return {
        ok: false,
        error: {
            code: 'connected-service-preflight-failed',
            message: 'Could not prepare the selected connected-service account for this probe.',
            failureCause,
        },
    };
}

function buildConnectedServicePurposeSnapshotResolver(params: Readonly<{
    purposeBindingSnapshot: AgentSpawnQualifiedPurposeBindingSnapshot | null;
    nativeCatalog: boolean;
    stateSharing: Awaited<ReturnType<NonNullable<AgentCatalogEntry['getConnectedServiceStateSharingDescriptor']>>> | null;
    hasPreparePreflightLaunchEnvironment: boolean;
}>): () => AgentSpawnQualifiedPurposeBindingSnapshot | null {
    return () => {
        const snapshot = params.purposeBindingSnapshot;
        if (params.nativeCatalog && snapshot) {
            // A purpose declaration alone does not put credentials in a native process.
            // The Agent's native preparation hook is also a credential
            // destination and runs below with this exact admitted purpose.
            for (const binding of snapshot.bindings) {
                const key = qualifiedPurposeKey(binding.purpose);
                const hasEnvironment = snapshot.environmentUses?.some(use => qualifiedPurposeKey(use.purpose) === key);
                const hasFileEnvironment = snapshot.fileEnvironmentUses?.some(use => qualifiedPurposeKey(use.purpose) === key);
                const hasNativeHome = params.stateSharing?.providerSupportStatus === 'supported'
                    && params.stateSharing.nativeHome
                    && params.stateSharing.authIsolation.secretEntries.length > 0
                    && snapshot.fileMaterializationPurposes?.some(scope => qualifiedPurposeKey(scope.purpose) === key);
                if (!hasEnvironment && !hasFileEnvironment && !hasNativeHome
                    && !params.hasPreparePreflightLaunchEnvironment) {
                    throw new Error('Selected Connected Account has no declared native catalog credential destination');
                }
            }
        }
        return snapshot;
    };
}

const resolveProbeMaterializationBaseDir = () =>
    join(configuration.happyHomeDir, 'daemon', 'connected-services', 'materialized');

/** The home and project settings a launch for someone other than this computer's owner gets, for this probe only. */
async function prepareRequesterHomeProbeEnvironment(params: Readonly<{
    agentId: string;
    cwd: string;
    runtimeSpec: ResolvedAgentContribution['runtimeSpec'] | undefined;
    processEnv: NodeJS.ProcessEnv;
    signal?: AbortSignal;
}>): Promise<ConnectedServiceProbeEnvironment> {
    const baseDir = resolveProbeMaterializationBaseDir();
    const materializationKey = generateConnectedServiceMaterializationIdentityV1().id;
    const home = await createExecutionRunRequesterHomePreparer({
        activeServerDir: configuration.activeServerDir,
        // An isolated person's probe already runs as their own OS user.
        readIsolation: () => undefined,
        resolveBaseDir: async () => baseDir,
    })({ runKey: materializationKey, agentId: params.agentId, parentSessionId: null, sessionDirectory: params.cwd,
        ...(params.signal ? { signal: params.signal } : {}) });
    // The program itself stays the one installed on this computer, also when it lies in the owner's home.
    const installed = params.runtimeSpec
        ? resolveAgentCliLaunchSpecForRuntime(params.runtimeSpec, { processEnv: params.processEnv, cwd: params.cwd }) : null;
    return {
        materializedEnv: { ...home?.env,
            ...(params.runtimeSpec && installed ? { [resolveAgentCliOverrideEnvKey(params.runtimeSpec.id)]: installed.resolvedPath } : {}) },
        unsetEnvKeys: home?.unsetEnvKeys ?? [],
        connectedServiceSelectionCacheKey: null,
        cleanup: async () => {
            await Promise.allSettled([Promise.resolve(home?.cleanupOnExit?.())]);
            await rm(resolveConnectedServiceMaterializedRootDir({ baseDir, agentId: params.agentId, materializationKey }),
                { recursive: true, force: true });
        },
    };
}

async function resolveConnectedServiceProbeEnvironment(params: Readonly<{
    agentId: string;
    cwd: string;
    connectedServices: ReturnType<typeof ConnectedServiceBindingsV2IngressSchema.parse> | null;
    purposeBindingSnapshot: AgentSpawnQualifiedPurposeBindingSnapshot | null;
    credentials: Awaited<ReturnType<typeof resolveProbeBackendContext>>['credentials'];
    accountSettings: Record<string, unknown> | null;
    requiresMaterializedAuth: boolean;
    nativeCatalog: boolean;
    signal?: AbortSignal;
    cleanupScope?: PreflightCatalogCleanupScope;
    dependencies: CliProbeDependencies;
    processEnv: NodeJS.ProcessEnv;
    isRegistryCurrent?: () => boolean;
    admittedAuth?: ConnectedServiceSpawnAdmission;
    api?: ConnectedServiceProbeApi;
    materializationIdentity?: ReturnType<typeof generateConnectedServiceMaterializationIdentityV1>;
}>): Promise<ConnectedServiceProbeEnvironment> {
    if (!params.requiresMaterializedAuth || !params.connectedServices) {
        return {
            materializedEnv: null,
            unsetEnvKeys: [],
            connectedServiceSelectionCacheKey: null,
            cleanup: null,
        };
    }
    if (!params.credentials) {
        throw new Error('Connected-service credentials are unavailable for this preflight probe');
    }
    if (!params.api && !params.dependencies.createApiClient) {
        throw new Error('Connected-service API owner is unavailable for this preflight probe');
    }

    const materializationIdentity = params.materializationIdentity ?? generateConnectedServiceMaterializationIdentityV1();
    const materializationBaseDir = resolveProbeMaterializationBaseDir();
    const registry = params.dependencies.agentRegistrySnapshot ?? readCurrentContributionRegistry();
    const consumer = registry.agentDefinitionsById.get(params.agentId)?.identity ?? null;
    const stateSharing = params.nativeCatalog
        ? await params.dependencies.agentCatalogEntry?.getConnectedServiceStateSharingDescriptor?.() ?? null
        : null;
    params.signal?.throwIfAborted();
    // Catalog probes need selected credentials but never persisted conversation state.
    const probeStateSharing = ConnectedServicesProviderStateSharingSettingsV1Schema.parse(
        params.accountSettings?.connectedServicesProviderStateSharingSettingsV1,
    );
    const isRegistryCurrent = params.isRegistryCurrent
        ?? (() => params.dependencies.isAgentRegistryCurrent?.() === true);
    const resolved = await resolveConnectedServiceAuthForSpawn({
        signal: params.signal,
        retainCleanup: params.cleanupScope?.retain,
        agentId: params.agentId,
        sessionDirectory: params.cwd,
        connectedServicesBindingsRaw: params.connectedServices,
        materializationKey: materializationIdentity.id,
        probePurpose: 'probe',
        activeServerDir: configuration.activeServerDir,
        baseDir: materializationBaseDir,
        credentials: params.credentials,
        api: params.api ?? await params.dependencies.createApiClient!(params.credentials),
        ...(params.admittedAuth ? { admittedAuth: params.admittedAuth } : {}),
        connectedAccountsOwner: params.dependencies.connectedAccountsOwner,
        accountSettings: {
            ...params.accountSettings,
            connectedServicesProviderStateSharingSettingsV1: {
                ...probeStateSharing,
                byAgentId: {
                    ...probeStateSharing.byAgentId,
                    [params.agentId]: { ...probeStateSharing.byAgentId[params.agentId], stateMode: 'isolated' },
                },
            },
        },
        processEnv: params.processEnv,
        resolveQualifiedPurposeBindingSnapshot: buildConnectedServicePurposeSnapshotResolver({
            purposeBindingSnapshot: params.purposeBindingSnapshot,
            nativeCatalog: params.nativeCatalog,
            stateSharing,
            hasPreparePreflightLaunchEnvironment: Boolean(params.dependencies.agentCatalogEntry?.preparePreflightLaunchEnvironment),
        }),
        ...(params.dependencies.activatePurposeBindings && consumer
            ? {
                activateQualifiedPurposeBindings: (snapshot) =>
                    params.dependencies.activatePurposeBindings!({
                        subject: {
                            kind: 'operation',
                            operationId: materializationIdentity.id,
                            consumer,
                            isCurrent: () => !params.signal?.aborted && isRegistryCurrent(),
                        },
                        purposes: snapshot.purposes,
                        bindings: snapshot.bindings,
                    }),
            }
            : {}),
        // Capability probes observe the current selection. Spawn/runtime owners alone may refresh
        // credentials or advance an auth group.
        authGroupSwitchCoordinator: null,
        credentialRefreshService: null,
    });
    if (!resolved) {
        throw new Error('The selected connected-service account could not be materialized for this preflight probe');
    }

    const ephemeralRoot = resolveConnectedServiceMaterializedRootDir({
        baseDir: materializationBaseDir,
        agentId: params.agentId,
        materializationKey: materializationIdentity.id,
    });
    return {
        materializedEnv: resolved.env,
        modelContextWindows: resolved.modelContextWindows,
        unsetEnvKeys: resolved.unsetEnvKeys ?? [],
        exactPurposeBindingSubjectId: resolved.materializationPurposeLease?.subjectId,
        connectedServiceSelectionCacheKey:
            resolved.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY] ?? null,
        cleanup: async () => {
            // The materialization cleanups publish awaited removal receipts;
            // this probe's own receipt is the bounded rm of the ephemeral
            // root below, so cleanup failures here are observed, not decisive.
            await Promise.allSettled([
                Promise.resolve(resolved.cleanupOnExit?.()),
                Promise.resolve(resolved.cleanupOnFailure?.()),
                Promise.resolve(resolved.materializationPurposeLease?.dispose()),
            ]);
            await rm(ephemeralRoot, { recursive: true, force: true });
        },
    };
}

export function resolveCliProbeInvokeParams(params?: Record<string, unknown>): Readonly<{
    cwd: string;
    timeoutMs: number;
}> {
    const rawParams = params ?? {};
    const timeoutMsRaw = rawParams.timeoutMs;
    const cwdRaw = rawParams.cwd;
    return {
        cwd: typeof cwdRaw === 'string' && cwdRaw.trim().length > 0 ? expandHomeDirPath(cwdRaw.trim(), sessionProcessEnvironment()) : sessionWorkingDirectory(),
        timeoutMs: typeof timeoutMsRaw === 'number' ? timeoutMsRaw : DEFAULT_PROBE_MODELS_TIMEOUT_MS,
    };
}

export async function invokeCliPreflightMethod(
    agentId: AgentCatalogEntry['id'],
    method: string,
    params: Record<string, unknown> | undefined,
    dependencies: CliProbeDependencies,
    requestContext: CliProbeRequestContext,
): Promise<CapabilitiesInvokeResponse> {
    const processEnv = sessionProcessEnvironment();
    const { cwd, timeoutMs } = resolveCliProbeInvokeParams(params);
    const operationSignal = requestContext.signal && requestContext.deadlineSignal
        ? AbortSignal.any([requestContext.signal, requestContext.deadlineSignal])
        : requestContext.signal ?? requestContext.deadlineSignal;
    const modelTarget = method === 'probeModels'
        ? requestContext.cloudModelAdmission?.target ?? resolveModelProbeRuntimeTarget(agentId, params)
        : null;
    if (modelTarget?.kind === 'invalid') return { ok: false, error: { code: 'invalid_params', message: modelTarget.message } };
    if (modelTarget?.kind === 'cloud') {
        const { probeCloudAgentModels } = await import('./probeCloudAgentModels');
        try {
            return { ok: true, result: await probeCloudAgentModels({
                agentId,
                modelTarget,
                cwd,
                dependencies,
                context: { ...requestContext, ...(operationSignal ? { signal: operationSignal } : {}) },
            }) };
        } catch (error) {
            if (!(error instanceof PluginError)) throw error;
            return { ok: false, error: { code: error.code, message: error.code, retryable: error.data.retryable,
                failureCause: projectSessionRuntimeFailureCause(error, 'client_start', 'capabilities.preflight.cloud_models') ?? undefined } };
        }
    }
    const registrySnapshot = dependencies.agentRegistrySnapshot ?? readCurrentContributionRegistry();
    const probeDeadlineAtMs = requestContext.deadlineAtMs ?? Date.now() + timeoutMs;
    const configOverrides = params?.configOptionOverrides === undefined ? null
        : ConfigOptionOverridesSchema.safeParse(params.configOptionOverrides);
    if (configOverrides && !configOverrides.success) {
        return { ok: false, error: { code: 'invalid_params', message: 'Configuration overrides must contain opaque option ids and scalar values.' } };
    }
    const configOptionOverrides = configOverrides?.success ? configOverrides.data : undefined;
    const selectedModel = params?.modelId === undefined ? null : NonBlankOpaqueIdentifierSchema.safeParse(params.modelId);
    if (selectedModel && !selectedModel.success) {
        return { ok: false, error: { code: 'invalid_params', message: 'The selected model must be a nonblank identifier.' } };
    }
    const modelId = selectedModel?.success ? selectedModel.data : undefined;
    const parsedConnectedServices = ConnectedServiceBindingsV2IngressSchema.safeParse(params?.connectedServices);
    if (params?.connectedServices != null && !parsedConnectedServices.success) {
        return { ok: false, error: { code: 'connected-service-preflight-failed', message: 'Could not prepare the selected connected-service account for this probe.' } };
    }
    const probePurposeBindings = parsedConnectedServices.success ? resolveQualifiedPurposeBindingsForAgentProbe({
        agentId, bindings: parsedConnectedServices.data, contributions: registrySnapshot,
        catalogEntry: dependencies.agentCatalogEntry,
    }) : null;
    const connectedServices = probePurposeBindings?.bindings ?? null;
    const connectedServiceSelections = parseConnectedServiceBindingSelections(connectedServices);
    // Team material requires an admitted Session. These operation probes have
    // neither that authority nor a direct-material origin, so do not reinterpret
    // the requested resource as personal Account credentials or native auth.
    if (connectedServiceSelections.some((selection) => selection.kind === 'team_resource')) {
        return {
            ok: false,
            error: {
                code: 'connected-service-preflight-failed',
                message: 'Could not prepare the selected connected-service account for this probe.',
                failureCause: {
                    phase: 'client_start',
                    failureReason: 'permission_denied',
                    actionCause: {
                        phase: 'capabilities.preflight.credentials',
                        errorClass: 'Error',
                        errorCode: null,
                        nativeErrorReason: 'team_credential_session_admission_required',
                        httpStatus: null,
                    },
                },
            },
        };
    }
    const hasConnectedServiceSelection = connectedServiceSelections.length > 0;
    const explicitEnvironment = method === 'probeCatalogs'
        ? stripSessionControlEnvOverrides(sanitizeEnvVarRecord(params?.environmentVariables))
        : {};
    const materializationAgentId =
        (dependencies.agentCatalogEntry === undefined
            ? resolveCatalogAgentConnectedServiceIds(agentId).length + resolveCatalogAgentConnectedAccountServiceIds(agentId).length
            : readDeclaredCatalogConnectedServiceIds(dependencies.agentCatalogEntry).length
                + readDeclaredCatalogConnectedAccountServiceIds(dependencies.agentCatalogEntry).length) > 0
            ? agentId
            : null;
    if (hasConnectedServiceSelection && !materializationAgentId) {
        return { ok: false, error: { code: 'connected-service-preflight-failed', message: 'Could not prepare the selected connected-service account for this probe.' } };
    }
    const preflightAdapter = method === 'probePassiveRealtimeSetup'
        ? await resolvePreflightSessionControlsProbeAdapter(agentId, dependencies.agentCatalogEntry).catch(() => null)
        : null;
    if (
        method === 'probePassiveRealtimeSetup'
        && (
            !materializationAgentId
            || !hasConnectedServiceSelection
        )
    ) {
        return { ok: true, result: { v: 1, status: 'unavailable' } };
    }
    const requiresMaterializedAuth = Boolean(
        materializationAgentId
        && hasConnectedServiceSelection,
    );
    const modelSelection = SessionModelSelectionSchema.safeParse(params?.modelSelection);
    const needsManagedServer = requiresMaterializedAuth || (modelSelection.success && isSessionModelRefSourceBound(modelSelection.data.ref));
    const { machineAdmission, withholdAccount: requesterWithholdsAccount, guestCacheKey } = resolveAgentProbeAccountScope({
        machineAdmission: requestContext.machineAdmission,
        savedSecretOperationContext: dependencies.savedSecretOperationContext,
        withholdAccount: requestContext.withholdAccount,
    });
    const probeContext = await resolveProbeBackendContext(
        { ...params, agentId },
        { requireCredentials: requiresMaterializedAuth,
          needsManagedServer,
          nativeLocalModels: modelTarget?.kind === 'native' && !needsManagedServer,
          catalogEntry: dependencies.agentCatalogEntry, signal: operationSignal,
          withholdAccount: requesterWithholdsAccount,
          accountContext: dependencies.accountContext },
    );
    const withholdAccount = probeContext.withholdAccount ?? requesterWithholdsAccount;
    const acpCatalogSnapshot = dependencies.savedSecretOperationContext?.readSnapshot()?.acpCatalog;
    // Cache evidence per Account without changing the executable occurrence
    // supplied to the invocation-services owner for native preparation.
    const runtimeCacheKey = resolveAgentProbeRuntimeCacheKey(
        dependencies.agentRuntimeCacheKey, probeContext.credentials, guestCacheKey,
    );
    const modelConfig = method === 'probeModels' ? getAgentModelConfig(agentId) : null;
    if (method === 'probeModels' && !isDynamicModelProbeEnabled({
        modelConfig,
        accountSettings: probeContext.accountSettings,
        environment: processEnv,
    })) {
        return { ok: true, result: await probeAgentModelsBestEffort({
            agentId,
            catalogEntry: dependencies.agentCatalogEntry,
            registrySnapshot,
            runtimeCacheKey,
            acpCatalogSnapshot,
            savedSecretOperationContext: dependencies.savedSecretOperationContext,
            secretSources: dependencies.secretSources,
            machineAdmission,
            ...(requestContext.signal ? { signal: requestContext.signal } : {}),
            ...(requestContext.deadlineSignal ? { deadlineSignal: requestContext.deadlineSignal } : {}),
            backendTarget: probeContext.backendTarget,
            runtimeDescriptorV1: probeContext.runtimeDescriptorV1,
            runtimeKindOverride: probeContext.runtimeKindOverride,
            homeServerIds: probeContext.homeServerIds,
            withholdAccount,
            pluginSettings: probeContext.pluginSettings,
            configOptionOverrides,
            modelId,
            cwd,
            timeoutMs,
            accountSettings: probeContext.accountSettings,
            credentials: probeContext.credentials,
            env: processEnv,
        }) };
    }
    // Keep one observation and preparation path when nativeCatalogObservation
    // is active with an observation runtime; use lazy preparation for the
    // cached `probeAgentModelsBestEffort` path.
    const hasObservationServicePath = Boolean(
        method === 'probeModels'
        && modelConfig?.nativeCatalogObservation
        && dependencies.getAgentCatalogObservation?.(),
    );
    const useLazyModelsPreparation = method === 'probeModels' && !hasObservationServicePath;
    let preparedProfile: Awaited<ReturnType<typeof prepareProfileProbeEnvironment>> = null;
    let profilePreparationFailure: CapabilitiesInvokeResponse | null = null;
    const profileFailure = (error: unknown) => ({
        ok: false, error: {
            code: 'profile-preflight-failed',
            message: 'Could not prepare the selected backend profile for this probe.',
            failureCause: projectSessionRuntimeFailureCause(error, 'client_start', 'capabilities.preflight.profile'),
        },
    } as const);
    requestContext.signal?.throwIfAborted();
    try {
        const secretReferenceOverlay = params?.secretReferenceOverlay == null
            ? undefined : SecretReferenceOverlayV1Schema.parse(params.secretReferenceOverlay);
        preparedProfile = await prepareProfileProbeEnvironment({
            agentId,
            profileId: params?.profileId,
            secretReferenceOverlay,
            accountSettings: probeContext.accountSettings,
            credentials: probeContext.credentials,
            processEnv: { ...processEnv, ...explicitEnvironment },
            savedSecretOperationContext: dependencies.savedSecretOperationContext,
            machineAdmission,
            secretSources: dependencies.secretSources,
            // Shared lazy preparation materializes profile secrets strictly under
            // the deduped operation's own signal, never the first caller's signal.
            signal: useLazyModelsPreparation ? undefined : operationSignal,
        });
    } catch (error) {
        return profileFailure(error);
    }

    const preparePreflightNativeLaunch = async (options: Readonly<{
        signal?: AbortSignal;
        cancellationSignal?: AbortSignal;
        cleanupScope?: PreflightCatalogCleanupScope;
        retainInCleanupScope: boolean;
        isRegistryCurrent: () => boolean;
        nativeCatalog: boolean;
        admittedAuth?: ConnectedServiceSpawnAdmission;
        admittedApi?: ConnectedServiceProbeApi;
        admittedMaterializationIdentity?: ReturnType<typeof generateConnectedServiceMaterializationIdentityV1>;
        onProfileFailure?: (response: CapabilitiesInvokeResponse) => void;
    }>): Promise<PreparedNativeLaunch> => {
        options.cancellationSignal?.throwIfAborted();
        options.signal?.throwIfAborted();
        let materializedProfile: ProfileProbeEnvironment | null = null;
        const materializeProfile = async (signal?: AbortSignal): Promise<ProfileProbeEnvironment | null> => {
            const acquisitionSignal = options.signal && signal
                ? AbortSignal.any([options.signal, signal])
                : signal ?? options.signal;
            options.cancellationSignal?.throwIfAborted();
            acquisitionSignal?.throwIfAborted();
            if (!preparedProfile) return null;
            try {
                const materialized = await preparedProfile.materialize(acquisitionSignal);
                materializedProfile = materialized;
                return materialized;
            } catch (error) {
                if (options.cancellationSignal?.aborted || isAgentPreflightDeadlineAbort(acquisitionSignal)) throw error;
                const failure = profileFailure(error);
                options.onProfileFailure?.(failure);
                throw new PreflightPreparationResponseError(failure);
            }
        };

        const needsEagerProfileMaterialization = (
            method === 'probeCatalogs' && Boolean(dependencies.agentCatalogEntry?.resolveSessionRuntimePreferences)
        ) || requiresMaterializedAuth;
        const initialProfile = needsEagerProfileMaterialization
            ? await materializeProfile(options.signal)
            : preparedProfile;
        const nativeLaunchEnvironment = method === 'probeCatalogs'
            ? await resolveAgentNativeHomeLaunchEnvironment({
                agent: dependencies.agentCatalogEntry,
                settings: withholdAccount ? {} : probeContext.accountSettings ?? {},
                pluginSettings: probeContext.pluginSettings,
                admittedPluginSettings: withholdAccount ? probeContext.pluginSettings : undefined,
                environment: { ...processEnv, ...explicitEnvironment, ...(initialProfile?.env ?? {}) },
                signal: options.signal,
            })
            : {};
        options.signal?.throwIfAborted();
        const profileProcessEnv: NodeJS.ProcessEnv = {
            ...processEnv,
            ...nativeLaunchEnvironment,
            ...explicitEnvironment,
            ...(initialProfile?.env ?? {}),
        };

        let connectedEnv: ConnectedServiceProbeEnvironment = {
            materializedEnv: null,
            unsetEnvKeys: [],
            connectedServiceSelectionCacheKey: null,
            cleanup: null,
        };
        if (requiresMaterializedAuth && materializationAgentId) {
            try {
                connectedEnv = await resolveConnectedServiceProbeEnvironment({
                    agentId: materializationAgentId,
                    cwd,
                    connectedServices,
                    purposeBindingSnapshot: probePurposeBindings?.snapshot ?? null,
                    credentials: probeContext.credentials,
                    accountSettings: probeContext.accountSettings,
                    requiresMaterializedAuth,
                    nativeCatalog: options.nativeCatalog,
                    signal: options.signal,
                    cleanupScope: options.cleanupScope,
                    dependencies,
                    processEnv: profileProcessEnv,
                    isRegistryCurrent: options.isRegistryCurrent,
                    admittedAuth: options.admittedAuth,
                    api: options.admittedApi,
                    materializationIdentity: options.admittedMaterializationIdentity,
                });
            } catch (error) {
                if (options.cancellationSignal?.aborted || isAgentPreflightDeadlineAbort(options.signal)) throw error;
                throw new PreflightPreparationResponseError(mapConnectedServicePreflightError(materializationAgentId, error));
            }
        } else if (requesterWithholdsAccount &&
            (await dependencies.agentCatalogEntry?.getConnectedServiceStateSharingDescriptor?.())?.nativeHome?.requesterEnvironment) {
            connectedEnv = await prepareRequesterHomeProbeEnvironment({ agentId, cwd,
                runtimeSpec: registrySnapshot.agentDefinitionsById.get(agentId)?.runtimeSpec,
                processEnv: profileProcessEnv, signal: options.signal });
        }
        // Retain credential-home cleanup BEFORE launch preparation so
        // LIFO disposal always stops the launch before releasing the home.
        if (options.retainInCleanupScope && connectedEnv.cleanup && options.cleanupScope) {
            await options.cleanupScope.retain(connectedEnv.cleanup);
        }

        let preparedLaunch: Awaited<ReturnType<NonNullable<AgentCatalogEntry['preparePreflightLaunchEnvironment']>>> | undefined;
        const preparationLifetime = new AbortController();
        const preparationSignal = options.signal
            ? AbortSignal.any([options.signal, preparationLifetime.signal])
            : preparationLifetime.signal;
        let launchDisposePromise: Promise<void> | undefined;
        const disposePreparedLaunch = async () => {
            preparationLifetime.abort();
            const launch = preparedLaunch;
            if (launch) {
                launchDisposePromise ??= Promise.resolve(launch.dispose());
                await launchDisposePromise;
            }
        };
        const reportCleanupFailure = (error: unknown) => {
            logger.warnLocalFile('[agent-preflight] Prepared model probe launch cleanup failed', {
                agentId,
                error: projectActionFailureCauseV1(error, 'capabilities.preflight.cleanup', { allowUnknownErrorCode: false }),
            });
        };
        const dispose = async () => {
            await disposePreparedLaunch().catch(reportCleanupFailure);
            await connectedEnv.cleanup?.().catch(reportCleanupFailure);
        };

        try {
            options.signal?.throwIfAborted();
            const ambientEnv = stripUnsetEnvironmentVariables(processEnv, connectedEnv.unsetEnvKeys);
            let materializedEnv = buildScopedProcessEnv({
                baseEnv: {
                    ...nativeLaunchEnvironment,
                    ...explicitEnvironment,
                    ...((initialProfile ?? preparedProfile)?.env ?? {}),
                },
                explicitEnv: connectedEnv.materializedEnv ?? {},
                unsetEnvKeys: connectedEnv.unsetEnvKeys,
            });
            if (requiresMaterializedAuth && materializationAgentId && dependencies.agentCatalogEntry?.preparePreflightLaunchEnvironment) {
                const agent = dependencies.agentRegistrySnapshot?.agentDefinitionsById.get(agentId);
                const identity = agent?.identity;
                const target = dependencies.agentRegistrySnapshot?.activationTargets.find(candidate => candidate.pluginId === identity?.pluginId);
                if (!identity || !target || !dependencies.agentRuntimeCacheKey || !dependencies.createAgentInvocationServices
                    || !connectedEnv.exactPurposeBindingSubjectId) {
                    throw new PreflightPreparationResponseError({
                        ok: false,
                        error: { code: 'connected-service-preflight-failed', message: 'Native account preparation is unavailable for this probe.' },
                    });
                }
                // Retained AFTER credential-home cleanup so LIFO disposal stops
                // the prepared launch before releasing the credential home.
                if (options.retainInCleanupScope && options.cleanupScope) {
                    await options.cleanupScope.retain(disposePreparedLaunch);
                }
                const environment = (await resolvePreflightSessionControlsProbeEnvironment({
                    agentId, registrySnapshot, catalogEntry: dependencies.agentCatalogEntry, modelConfig,
                    processEnv: ambientEnv, materializedEnv,
                })).env;
                const values = Object.fromEntries(Object.entries(environment).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
                const services = await dependencies.createAgentInvocationServices({
                    pluginId: identity.pluginId, pluginVersion: target.manifest.version, agentId,
                    occurrenceId: dependencies.agentRuntimeCacheKey, correlationId: randomUUID(), cwd,
                    exactPurposeBindingSubjectId: connectedEnv.exactPurposeBindingSubjectId,
                    connectedAccountsOwner: dependencies.connectedAccountsOwner,
                    environment: values, signal: preparationSignal,
                    isOccurrenceCurrent: options.isRegistryCurrent,
                });
                try {
                    preparedLaunch = await dependencies.agentCatalogEntry.preparePreflightLaunchEnvironment({
                        environment: values, modelId, connectedAccounts: services.connectedAccounts, signal: preparationSignal,
                    });
                } catch (error) {
                    if (options.cancellationSignal?.aborted || isAgentPreflightDeadlineAbort(options.signal)) throw error;
                    const cause = isRecord(error) && isRecord(error.details)
                        ? SessionRuntimeFailureCauseV1Schema.safeParse(error.details.failureCause) : null;
                    if (method !== 'probeModels' || !cause?.success || cause.data.failureReason !== 'model_selection_required') {
                        throw error;
                    }
                    // A known selection prerequisite is a typed refusal at the probe
                    // boundary too; callers must not infer it from display text.
                    throw new PreflightPreparationResponseError({
                        ok: false,
                        error: {
                            code: cause.data.failureReason,
                            message: 'Choose an explicit model; this Connected Account has no verified Agent catalog or default.',
                            retryable: cause.data.retryable,
                            details: { phase: cause.data.phase },
                            failureCause: cause.data,
                        },
                    });
                }
                if (preparationLifetime.signal.aborted || options.signal?.aborted) {
                    await disposePreparedLaunch().catch(reportCleanupFailure);
                    options.signal?.throwIfAborted();
                }
                if (method === 'probeModels' && !isProviderSourceModelCatalogConfidenceUsable(preparedLaunch.catalogConfidence)) {
                    throw new PreflightPreparationResponseError({
                        ok: true,
                        result: {
                            agentId,
                            availableModels: [],
                            supportsFreeform: modelConfig?.supportsSelection === true && modelConfig.supportsFreeform === true,
                            source: 'unavailable',
                            refreshError: true,
                            cacheable: false,
                            refreshErrorMessage: 'account_unverified: The Agent cannot verify model membership for this Connected Account.',
                        },
                    });
                }
                materializedEnv = { ...preparedLaunch.environment };
                for (const key of preparedLaunch.unset ?? []) delete materializedEnv[key];
            }
            const probeProcessEnv = (await resolvePreflightSessionControlsProbeEnvironment({
                agentId,
                modelConfig,
                registrySnapshot,
                catalogEntry: dependencies.agentCatalogEntry,
                // Preparation receives the complete cold launch environment. Do not
                // reintroduce an inherited native home/key that it explicitly removed.
                processEnv: preparedLaunch ? {} : ambientEnv,
                materializedEnv,
            })).env;
            const acquireEnvironment = async (signal?: AbortSignal) => {
                const profile = materializedProfile ?? await materializeProfile(signal);
                const nativeMaterializedEnv = preparedLaunch ? materializedEnv : buildScopedProcessEnv({
                    baseEnv: { ...nativeLaunchEnvironment, ...explicitEnvironment, ...(profile?.env ?? {}) },
                    explicitEnv: connectedEnv.materializedEnv ?? {},
                    unsetEnvKeys: connectedEnv.unsetEnvKeys,
                });
                return (await resolvePreflightSessionControlsProbeEnvironment({
                    agentId, modelConfig, registrySnapshot, catalogEntry: dependencies.agentCatalogEntry,
                    processEnv: preparedLaunch ? {} : ambientEnv, materializedEnv: nativeMaterializedEnv,
                })).env;
            };
            return {
                env: probeProcessEnv,
                materializedEnv,
                modelContextWindows: connectedEnv.modelContextWindows,
                acquireEnvironment,
                commandArgsSuffix: preparedLaunch?.commandArgsSuffix,
                connectedServiceSelectionCacheKey: connectedEnv.connectedServiceSelectionCacheKey,
                profileCacheKey: (materializedProfile ?? preparedProfile)?.cacheKey ?? null,
                dispose,
            };
        } catch (error) {
            if (!options.retainInCleanupScope) {
                await dispose();
            }
            throw error;
        }
    };

    if (useLazyModelsPreparation) {
        let admittedAuth: ConnectedServiceSpawnAdmission | undefined;
        let admittedApi: ConnectedServiceProbeApi | undefined;
        let admittedMaterializationIdentity: ReturnType<typeof generateConnectedServiceMaterializationIdentityV1> | undefined;
        let connectedServiceSelectionCacheKey: string | null = null;
        if (requiresMaterializedAuth && materializationAgentId) {
            try {
                if (!probeContext.credentials) {
                    throw new Error('Connected-service credentials are unavailable for this preflight probe');
                }
                if (!dependencies.createApiClient) {
                    throw new Error('Connected-service API owner is unavailable for this preflight probe');
                }
                requestContext.signal?.throwIfAborted();
                admittedApi = await dependencies.createApiClient(probeContext.credentials);
                admittedMaterializationIdentity = generateConnectedServiceMaterializationIdentityV1();
                const admitted = await admitConnectedServiceAuthForSpawn({
                    signal: operationSignal,
                    agentId: materializationAgentId,
                    modelId,
                    connectedServicesBindingsRaw: connectedServices,
                    materializationKey: admittedMaterializationIdentity.id,
                    credentials: probeContext.credentials,
                    api: admittedApi,
                    resolveQualifiedPurposeBindingSnapshot: buildConnectedServicePurposeSnapshotResolver({
                        purposeBindingSnapshot: probePurposeBindings?.snapshot ?? null,
                        nativeCatalog: false,
                        stateSharing: null,
                        hasPreparePreflightLaunchEnvironment: Boolean(dependencies.agentCatalogEntry?.preparePreflightLaunchEnvironment),
                    }),
                    authGroupSwitchCoordinator: null,
                    credentialRefreshService: null,
                });
                if (!admitted) {
                    throw new Error('The selected connected-service account could not be materialized for this preflight probe');
                }
                admittedAuth = admitted;
                connectedServiceSelectionCacheKey = serializeAdmittedConnectedServiceSelections(admitted);
            } catch (error) {
                if (requestContext.signal?.aborted) throw error;
                return mapConnectedServicePreflightError(materializationAgentId, error);
            }
        }
        requestContext.signal?.throwIfAborted();
        const routingMaterializedEnv = buildScopedProcessEnv({
            baseEnv: {
                ...explicitEnvironment,
                ...(preparedProfile?.env ?? {}),
            },
            explicitEnv: {},
            unsetEnvKeys: [],
        });
        const routingProbeEnv = (await resolvePreflightSessionControlsProbeEnvironment({
            agentId,
            modelConfig,
            registrySnapshot,
            catalogEntry: dependencies.agentCatalogEntry,
            processEnv,
            materializedEnv: routingMaterializedEnv,
        })).env;
        try {
            const result = await probeAgentModelsBestEffort({
                agentId,
                catalogEntry: dependencies.agentCatalogEntry,
                registrySnapshot,
                runtimeCacheKey,
                expectedRuntimeOccurrenceId: dependencies.agentRuntimeCacheKey,
                acpCatalogSnapshot,
                savedSecretOperationContext: dependencies.savedSecretOperationContext,
                secretSources: dependencies.secretSources,
                machineAdmission,
                ...(requestContext.signal ? { signal: requestContext.signal } : {}),
                ...(requestContext.deadlineSignal ? { deadlineSignal: requestContext.deadlineSignal } : {}),
                ...(requestContext.cleanupScope ? { cleanupScope: requestContext.cleanupScope } : {}),
                backendTarget: probeContext.backendTarget,
                runtimeDescriptorV1: probeContext.runtimeDescriptorV1,
                runtimeKindOverride: probeContext.runtimeKindOverride,
                homeServerIds: probeContext.homeServerIds,
                withholdAccount,
                pluginSettings: probeContext.pluginSettings,
                configOptionOverrides,
                modelId,
                cwd,
                timeoutMs: requestContext.deadlineAtMs === undefined ? timeoutMs : Math.max(0, requestContext.deadlineAtMs - Date.now()),
                accountSettings: probeContext.accountSettings,
                credentials: probeContext.credentials,
                env: routingProbeEnv,
                materializedEnv: routingMaterializedEnv,
                profileCacheKey: preparedProfile?.cacheKey ?? null,
                connectedServiceSelectionCacheKey,
                prepareColdProbe: async ({ signal: sharedSignal, deadlineSignal: sharedDeadlineSignal, cleanupScope: sharedCleanupScope, isRegistryCurrent }) => {
                    const coldSignal = AbortSignal.any([sharedSignal, sharedDeadlineSignal]);
                    const cold = await preparePreflightNativeLaunch({
                        signal: coldSignal,
                        cancellationSignal: sharedSignal,
                        cleanupScope: sharedCleanupScope,
                        retainInCleanupScope: true,
                        isRegistryCurrent,
                        nativeCatalog: false,
                        admittedAuth,
                        admittedApi,
                        admittedMaterializationIdentity,
                    });
                    return {
                        env: cold.env,
                        materializedEnv: cold.materializedEnv,
                        modelContextWindows: cold.modelContextWindows,
                        acquireEnvironment: cold.acquireEnvironment,
                        commandArgsSuffix: cold.commandArgsSuffix,
                    };
                },
                bypassCache: params?.bypassCache === true,
                currentOnly: params?.currentOnly === true,
                includeConfiguredDefaultModel: params?.includeConfiguredDefaultModel === true
                    && typeof params.cwd === 'string' && params.cwd.trim().length > 0 && isAbsolute(cwd),
            });
            return { ok: true, result };
        } catch (error) {
            if (error instanceof PreflightPreparationResponseError) return error.response;
            throw error;
        }
    }

    let prepared: PreparedNativeLaunch;
    try {
        prepared = await preparePreflightNativeLaunch({
            signal: operationSignal,
            cancellationSignal: requestContext.signal,
            cleanupScope: requestContext.cleanupScope,
            retainInCleanupScope: false,
            isRegistryCurrent: () => dependencies.isAgentRegistryCurrent?.() === true,
            nativeCatalog: method === 'probeCatalogs',
            onProfileFailure: (failure) => { profilePreparationFailure = failure; },
        });
    } catch (error) {
        if (error instanceof PreflightPreparationResponseError) return error.response;
        throw error;
    }
    try {
    const commonProbeArgs = {
        agentId,
        catalogEntry: dependencies.agentCatalogEntry,
        registrySnapshot,
        runtimeCacheKey,
        acpCatalogSnapshot,
        savedSecretOperationContext: dependencies.savedSecretOperationContext,
        secretSources: dependencies.secretSources,
        machineAdmission,
        ...(operationSignal ? { signal: operationSignal } : {}),
        ...(requestContext.deadlineSignal ? { deadlineSignal: requestContext.deadlineSignal } : {}),
        ...(requestContext.cleanupScope ? { cleanupScope: requestContext.cleanupScope } : {}),
        backendTarget: probeContext.backendTarget,
        runtimeDescriptorV1: probeContext.runtimeDescriptorV1,
        runtimeKindOverride: probeContext.runtimeKindOverride,
        homeServerIds: probeContext.homeServerIds,
        withholdAccount,
        pluginSettings: probeContext.pluginSettings,
        configOptionOverrides,
        modelId,
        cwd,
        timeoutMs: requestContext.deadlineAtMs === undefined ? timeoutMs : Math.max(0, requestContext.deadlineAtMs - Date.now()),
        accountSettings: probeContext.accountSettings,
        credentials: probeContext.credentials,
        env: prepared.env,
        acquireEnvironment: prepared.acquireEnvironment,
        materializedEnv: prepared.materializedEnv,
        modelContextWindows: prepared.modelContextWindows,
        commandArgsSuffix: prepared.commandArgsSuffix,
        profileCacheKey: prepared.profileCacheKey,
        connectedServiceSelectionCacheKey: prepared.connectedServiceSelectionCacheKey,
        bypassCache: params?.bypassCache === true,
    };

      const runProbe = async (): Promise<CapabilitiesInvokeResponse> => {
      operationSignal?.throwIfAborted();
      if (method === 'probeCatalogs') {
          return { ok: true, result: await probeAgentCatalogs(commonProbeArgs) };
      }
      if (method === 'probePassiveRealtimeSetup') {
        const result = await withPreflightSessionControlsProbeEnvironment({
          agentId,
          modelConfig,
          registrySnapshot,
          catalogEntry: dependencies.agentCatalogEntry,
          processEnv: prepared.env,
          materializedEnv: commonProbeArgs.materializedEnv,
          acquireEnvironment: prepared.acquireEnvironment,
        }, async ({ env, acquireEnvironment }) => {
          if (!preflightAdapter?.probePassiveRealtimeSetupRaw) return { v: 1, status: 'unavailable' } as const;
          const raw = await preflightAdapter.probePassiveRealtimeSetupRaw({
            backendTarget: probeContext.backendTarget,
            runtimeDescriptorV1: probeContext.runtimeDescriptorV1,
            runtimeKindOverride: probeContext.runtimeKindOverride,
            homeServerIds: probeContext.homeServerIds,
            withholdAccount,
            pluginSettings: probeContext.pluginSettings,
            probeKind: 'passiveRealtimeSetup',
            cwd,
            timeoutMs,
            accountSettings: probeContext.accountSettings,
            env,
            acquireEnvironment,
            commandArgsSuffix: prepared.commandArgsSuffix,
            ...(operationSignal ? { signal: operationSignal } : {}),
            ...(requestContext.deadlineSignal ? { deadlineSignal: requestContext.deadlineSignal } : {}),
            ...(requestContext.cleanupScope ? { cleanupScope: requestContext.cleanupScope } : {}),
          });
          const parsed = AgentPassiveRealtimeSetupResultV1Schema.safeParse(raw);
          return parsed.success ? parsed.data : { v: 1, status: 'unavailable' } as const;
        }).catch((error: unknown) => ({ v: 1, status: 'unavailable',
          failureCause: projectActionFailureCauseV1(error, 'capabilities.preflight.passive_realtime_setup', { allowUnknownErrorCode: false }),
        } as const));
        if (dependencies.isAgentRegistryCurrent?.() === false) {
          return { ok: true, result: { v: 1, status: 'unavailable' } };
        }
        return { ok: true, result };
      }
      if (method === 'probeModels') {
        const observation = modelConfig?.nativeCatalogObservation;
        const observationRuntime = dependencies.getAgentCatalogObservation?.() ?? null;
        if (observation && observationRuntime) {
            const registry = dependencies.agentRegistrySnapshot ?? readCurrentContributionRegistry();
            const structuredOutputFormats = readAgentStructuredOutputCapabilities(
                registry.agentDefinitionsById.get(agentId)?.richDefinition?.definition,
            )?.formats;
            const resolveContributedCatalogParsers = dependencies.resolveContributedCatalogParsers;
            const isCurrent = (): boolean => operationSignal?.aborted !== true
                && (dependencies.isAgentRegistryCurrent?.() ?? true);
            const agent = registry.agentDefinitionsById.get(agentId);
            const consumer = agent?.identity;
            const snapshot = probePurposeBindings?.snapshot ?? null;
            const qualifiedPurpose = snapshot?.purposes.find((candidate) =>
                candidate.purpose === observation.purpose
                && candidate.consumer.pluginId === consumer?.pluginId
                && candidate.consumer.localId === consumer.localId);
            const purposeKey = qualifiedPurpose ? qualifiedPurposeKey(qualifiedPurpose) : null;
            const binding = purposeKey
                ? snapshot?.bindings.find((candidate) => qualifiedPurposeKey(candidate.purpose) === purposeKey) ?? null
                : null;
            const requestAuthUse = purposeKey
                ? snapshot?.requestAuthUses?.find((candidate) => qualifiedPurposeKey(candidate.purpose) === purposeKey) ?? null
                : null;
            const provider = consumer
                ? registry.providersByContributionKey?.get(`${consumer.pluginId}/${observation.providerLocalId}`)
                : null;
            if (consumer && qualifiedPurpose && binding && requestAuthUse && provider) {
                const result = await observationRuntime.service.observe({
                    machineId: observationRuntime.machineId,
                    operationId: randomUUID(),
                    consumer,
                    purpose: qualifiedPurpose,
                    binding,
                    requestAuthUse,
                    provider: provider.definition,
                    ...(resolveContributedCatalogParsers ? {
                        resolveContributedCatalogParsers: () => resolveContributedCatalogParsers(provider.identity),
                    } : {}),
                    trigger: params?.bypassCache === true ? 'manual_refresh' : 'picker_open',
                    currentOnly: params?.currentOnly === true,
                    isCurrent,
                    ...(operationSignal ? { signal: operationSignal } : {}),
                });
                if (!isCurrent()) throw new ProviderProbeCancelledError();
                return {
                    ok: true,
                    result: {
                        agentId,
                        availableModels: projectNativeCatalogModels(result.models, modelConfig, structuredOutputFormats),
                        supportsFreeform: modelConfig?.supportsSelection === true && modelConfig.supportsFreeform === true,
                        source: result.source,
                        observedAt: result.observedAt,
                        refreshError: result.refreshError ?? (result.source === 'static' || result.stale),
                    },
                };
            }
            const nativeContext = observation.nativeTarget
                ? resolveNativeCatalogObservationContext({ agentId, observation, registry, catalogEntry: dependencies.agentCatalogEntry })
                : null;
            if (nativeContext && observation.nativeTarget) {
                const signal = operationSignal;
                const catalog = nativeContext.provider.catalog;
                const probe = catalog.source === 'static+probe' ? catalog.probes[0] : undefined;
                const defaultEndpointUrl = nativeContext.provider.endpointTemplates.find(endpoint => endpoint.id === probe?.endpointTemplateId)?.baseUrl;
                const enabledSettingSources = await nativeContext.catalogEntry?.resolveNativeCatalogSettingSources?.({
                    pluginSettings: probeContext.pluginSettings ?? {},
                }) ?? [];
                const target = defaultEndpointUrl ? await (dependencies.resolveNativeCatalogTarget ?? resolveNativeCatalogTarget)({
                    observation,
                    catalogEntry: nativeContext.catalogEntry,
                    environment: await prepared.acquireEnvironment(signal),
                    cwd,
                    defaultEndpointUrl,
                    enabledSettingSources,
                    retainCleanup: requestContext.cleanupScope?.retain,
                    ...(signal ? { signal } : {}),
                    deadlineAtMs: probeDeadlineAtMs,
                }) : { status: 'unavailable' as const };
                if (target.status === 'unavailable') {
                    return { ok: true, result: {
                        agentId,
                        availableModels: projectNativeCatalogModels(modelConfig?.staticModels ?? [], modelConfig, structuredOutputFormats),
                        supportsFreeform: modelConfig?.supportsSelection === true && modelConfig.supportsFreeform === true,
                        source: 'static', refreshError: true,
                    } };
                }
                if (target.status === 'ready') {
                    const result = await observationRuntime.service.observeNative({
                        machineId: observationRuntime.machineId,
                        operationId: randomUUID(),
                        consumer: nativeContext.consumer,
                        purpose: nativeContext.purpose,
                        requestAuthUse: nativeContext.requestAuthUse,
                        provider: nativeContext.provider,
                        ...(resolveContributedCatalogParsers ? {
                            resolveContributedCatalogParsers: () => resolveContributedCatalogParsers(nativeContext.providerIdentity),
                        } : {}),
                        service: { pluginId: nativeContext.consumer.pluginId, localId: observation.connectedServiceId },
                        target,
                        wallDeadlineAtMs: probeDeadlineAtMs,
                        trigger: params?.bypassCache === true ? 'manual_refresh' : 'picker_open',
                        currentOnly: params?.currentOnly === true,
                        isCurrent,
                        ...(signal ? { signal } : {}),
                    });
                    if (!isCurrent()) throw new ProviderProbeCancelledError();
                    return {
                        ok: true,
                        result: {
                            agentId,
                            availableModels: projectNativeCatalogModels(result.models, modelConfig, structuredOutputFormats),
                            supportsFreeform: modelConfig?.supportsSelection === true && modelConfig.supportsFreeform === true,
                            source: result.source,
                        observedAt: result.observedAt,
                        refreshError: result.refreshError ?? (result.source === 'static' || result.stale),
                        },
                    };
                }
            }
        }
          return { ok: true, result: await probeAgentModelsBestEffort({ ...commonProbeArgs,
            ...(requestContext.signal ? { signal: requestContext.signal } : {}),
            ...(requestContext.deadlineSignal ? { deadlineSignal: requestContext.deadlineSignal } : {}),
            isCacheWriteCurrent: () => dependencies.isAgentRegistryCurrent?.() ?? true,
            currentOnly: params?.currentOnly === true,
            includeConfiguredDefaultModel: params?.includeConfiguredDefaultModel === true
                && typeof params.cwd === 'string' && params.cwd.trim().length > 0 && isAbsolute(cwd),
          }) };
      }
      if (method === 'probeModes') {
          return { ok: true, result: await probeAgentModesBestEffort(commonProbeArgs) };
      }
      return { ok: true, result: await probeAgentConfigOptionsBestEffort(commonProbeArgs) };
      };
      try {
          const result = await runProbe();
          return profilePreparationFailure ?? result;
      } catch (error) {
          if (error instanceof PreflightPreparationResponseError) return error.response;
          if (profilePreparationFailure) return profilePreparationFailure;
          throw error;
      }
    } finally {
      await prepared.dispose();
    }
}


