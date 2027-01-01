import type { BackendTargetRefV1} from '@happier-dev/protocol/backends/targets/backendTargetRef';
import type { BackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { HomeCloudModelsListSelection } from '@happier-dev/protocol/actions/specs/agentCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { buildProviderCliCapabilityId } from '@/capabilities/cliCapabilityId';
import { machineCapabilitiesInvoke } from '@/sync/ops/capabilities';
import {
    isDynamicModelProbeCacheFresh,
    readDynamicModelProbeCache,
    runDynamicModelProbeDedupe,
    writeDynamicModelProbeCacheError,
    writeDynamicModelProbeCacheUnavailable,
    writeDynamicModelProbeCacheSuccess,
    writeDynamicModelProbeCacheTransientSuccess,
    type DynamicModelProbeCacheEntry,
} from '@/sync/domains/models/dynamicModelProbeCache';
import { parsePreflightModelListFromProbeModelsResult } from '@/sync/domains/models/parsePreflightModelListFromProbeModelsResult';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { invokeAgentInventoryProbeAction } from './actions/agentInventoryActionDeps';
import type { MachineCapabilitiesInvokeResult } from './capabilities';
import type { LazyActionAccountContext } from './actions/actionAccountContext';
import { SpawnFailureV1Schema, type SpawnFailureV1 } from '@happier-dev/protocol/machines/processes/spawnFailureV1';
import type { ProbedResourceFailure } from '@/sync/runtime/probedResources/createPersistentProbedResourceCache';
import { AgentModelsProbeObservationSchema, CLOUD_MODEL_CATALOG_NOT_PUBLISHED, readCapabilityInvokeFailure } from '@happier-dev/protocol/capabilities';
import { findModelOptionForEffectiveModelId } from '@happier-dev/agents';
import { projectPluginFailureMessage } from '@happier-dev/protocol/plugins/failureProjection';
import { readSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { selectActivePoolTeamModelV1 } from '@happier-dev/protocol/teams/credentials/teamCredentialModelCatalogV1';
import { captureLazyActionAccountContext } from './actions/actionAccountContext';
import { readBorrowedPoolTeamCatalog, type BorrowedPoolTeamCredential } from './connectedAccounts/prepareForeignStartPools';

/** Shared discovery lifecycle for model pickers and voice catalog requests. */
type MachineModelDiscoveryParams = Readonly<{
    cacheKey: string;
    agentType: string;
    machineId: string;
    serverId?: string | null;
    backendTarget?: BackendTargetRefV1 | BackendTargetRefV2 | null;
    successMaxAgeMs?: number;
    timeoutMs?: number;
    capabilityParams: Readonly<Record<string, unknown>>;
    bypassCache?: boolean;
    /** Read again after an observer gap without forcing the daemon's own cache. */
    revalidate?: boolean;
    signal?: AbortSignal;
}>;

export async function discoverMachineModels(params: MachineModelDiscoveryParams): Promise<DynamicModelProbeCacheEntry | null> {
    return await discoverModelsWithTransport(params, (signal) => invokeAgentInventoryProbeAction({
        agentId: params.agentType, machineId: params.machineId, serverId: params.serverId,
        backendTarget: params.backendTarget,
        capabilityParams: params.capabilityParams,
        transportTimeoutMs: params.timeoutMs,
        bypassCache: params.bypassCache,
        signal,
    }, 'probeModels'));
}

/** The inventory Action is already admitted; do not recurse into its own front door. */
export async function discoverMachineModelsForActions(params: MachineModelDiscoveryParams): Promise<DynamicModelProbeCacheEntry | null> {
    return await discoverModelsWithTransport(params, (signal) => machineCapabilitiesInvoke(params.machineId, {
        id: buildProviderCliCapabilityId(params.agentType), method: 'probeModels',
        params: { ...params.capabilityParams, ...(params.backendTarget ? { backendTarget: params.backendTarget } : {}),
            ...(params.bypassCache ? { bypassCache: true } : {}) },
    }, { ...(params.serverId ? { serverId: params.serverId } : {}), ...(params.timeoutMs ? { timeoutMs: params.timeoutMs } : {}), signal }));
}

export async function discoverHomeCloudModels(params: Readonly<{
    cacheKey: string;
    scope: ServerAccountScope;
    selection: HomeCloudModelsListSelection;
    signal: AbortSignal;
    account?: LazyActionAccountContext;
}>): Promise<DynamicModelProbeCacheEntry | null> {
    return await discoverModelsWithTransport({ ...params, revalidate: true, capabilityParams: {} }, async signal => {
        const { executeAccountHomeCloudModelsList } = await import('@/sync/api/externalActionAccountTransport');
        const action = await executeAccountHomeCloudModelsList({ ...params, signal });
        if (!action.ok) {
            if (action.errorCode === CLOUD_MODEL_CATALOG_NOT_PUBLISHED) {
                return { supported: true, response: { ok: true, result: {
                    source: 'static', availableModels: [], supportsFreeform: true, cacheable: false,
                    failureCause: { phase: 'client_start', code: CLOUD_MODEL_CATALOG_NOT_PUBLISHED, failureReason: 'unknown', retryable: false },
                } } };
            }
            return { supported: false, reason: 'error', ...readCapabilityInvokeFailure(action) };
        }
        const observation = AgentModelsProbeObservationSchema.safeParse(
            action.result && typeof action.result === 'object' && 'probeObservation' in action.result
                ? action.result.probeObservation : undefined,
        );
        return { supported: true, response: { ok: true, result: observation.success ? { ...observation.data, cacheable: false } : null } };
    });
}

export async function discoverBorrowedPoolModels(params: Readonly<{
    cacheKey: string;
    scope: ServerAccountScope;
    credential: BorrowedPoolTeamCredential;
    agentTargetKey: string;
    machineId: string;
    signal: AbortSignal;
}>): Promise<DynamicModelProbeCacheEntry | null> {
    return await discoverModelsWithTransport({ ...params, revalidate: true, capabilityParams: {} }, async signal => {
        const account = await captureLazyActionAccountContext(params.scope.serverId, signal, undefined, params.scope);
        try {
            const resource = await readBorrowedPoolTeamCatalog(account, params.credential, params, signal);
            const availableModels = [...new Set(resource.providerModels.map(model => model.selection.modelId))].flatMap(modelId => {
                const { selection } = selectActivePoolTeamModelV1({ resource, agentTargetKey: params.agentTargetKey, modelId, allowDirect: true });
                const model = selection && resource.providerModels.find(row => row.selection === selection);
                return model ? [{ ...model.descriptor, id: modelId }] : [];
            });
            return { supported: true, response: { ok: true, result: {
                source: 'dynamic', availableModels, supportsFreeform: false, cacheable: false,
            } } };
        } finally { account.dispose(); }
    });
}

async function discoverModelsWithTransport(params: Pick<MachineModelDiscoveryParams,
    'cacheKey' | 'successMaxAgeMs' | 'bypassCache' | 'revalidate' | 'signal' | 'capabilityParams'>, invoke: (signal: AbortSignal) => Promise<MachineCapabilitiesInvokeResult>): Promise<DynamicModelProbeCacheEntry | null> {
    const readEntry = () => readDynamicModelProbeCache(params.cacheKey, params.successMaxAgeMs);
    const cached = readEntry();
    if (!params.bypassCache && !params.revalidate && isDynamicModelProbeCacheFresh(cached)) return cached;

    return runDynamicModelProbeDedupe(params.cacheKey, async (signal) => {
        let spawnFailure: SpawnFailureV1 | undefined;
        let failure: ProbedResourceFailure | undefined;
        try {
            const response = await invoke(signal);
            if (signal.aborted) return readEntry();
            if (!response.supported) failure = {
                reason: response.reason,
                ...(response.errorCode ? { errorCode: response.errorCode } : {}),
                ...(response.retryable === undefined ? {} : { retryable: response.retryable }),
                ...(response.requestDisposition ? { requestDisposition: response.requestDisposition } : {}),
                ...(response.failureCause ? { failureCause: response.failureCause } : {}),
            };
            if (response.supported && !response.response.ok) failure = {
                reason: 'error',
                ...readCapabilityInvokeFailure({ ...response.response.error, errorCode: response.response.error.code }),
            };
            if (response.supported && response.response.ok) {
                const result = response.response.result;
                const record = result && typeof result === 'object' && !Array.isArray(result)
                    ? result as Record<string, unknown> : null;
                // Older daemons ignore session runtime context and return account-default rows.
                const runtimeAccepted = params.capabilityParams.runtimeDescriptorV1 == null
                    || record?.runtimeDescriptorV1Accepted === true;
                const parsed = runtimeAccepted ? parsePreflightModelListFromProbeModelsResult(result) : null;
                if (runtimeAccepted) {
                    const failure = SpawnFailureV1Schema.safeParse(record?.spawnFailure);
                    if (failure.success) spawnFailure = failure.data;
                }
                if (parsed && record) {
                    const failureCause = readSessionRuntimeFailureCause(record);
                    const failed = Boolean(spawnFailure) || record.refreshError === true;
                    const detail = (failed || parsed.unavailable) && typeof record.refreshErrorMessage === 'string'
                        ? record.refreshErrorMessage.trim() : '';
                    if (failureCause || detail) failure = {
                        ...(failureCause ? { failureCause } : {}),
                        ...(detail ? { diagnosticDetail: projectPluginFailureMessage(detail) } : {}),
                    };
                    if (parsed.unavailable === true) {
                        writeDynamicModelProbeCacheUnavailable(params.cacheKey, Date.now(), spawnFailure, failure);
                        return readEntry();
                    }
                    const previous = readDynamicModelProbeCache(params.cacheKey, params.successMaxAgeMs);
                    const previousList = previous?.kind === 'success' && !previous.value.unavailable ? previous.value : null;
                    const list = previousList && stableJsonStringify(previousList) === stableJsonStringify(parsed) ? previousList : parsed;
                    const observedAt = typeof record.observedAt === 'number' && Number.isFinite(record.observedAt)
                        ? record.observedAt : Date.now();
                    if (!failed) {
                        const configuredDefaultModel = AgentModelsProbeObservationSchema.shape.configuredDefaultModel.safeParse(record.configuredDefaultModel);
                        const configured = configuredDefaultModel.success ? configuredDefaultModel.data : undefined;
                        const unavailableConfiguredDefaultModel = record.source === 'dynamic' && !failureCause
                            && configured && configured.modelId !== 'default'
                            && !findModelOptionForEffectiveModelId(list.availableModels, configured.modelId, model => model.id)
                            ? configured : undefined;
                        if (record.cacheable === false) {
                            writeDynamicModelProbeCacheTransientSuccess(params.cacheKey, list, observedAt, false, unavailableConfiguredDefaultModel);
                        } else {
                            writeDynamicModelProbeCacheSuccess(params.cacheKey, list, observedAt, unavailableConfiguredDefaultModel);
                        }
                        return readEntry();
                    }
                    if (!previousList || (record.source !== 'static' && typeof record.observedAt === 'number' && previous?.kind === 'success' && record.observedAt > previous.updatedAt)) {
                        // A daemon can retain a real last-good observation after failure. A static fallback
                        // is display-only and must never acquire a successful-observation timestamp.
                        writeDynamicModelProbeCacheTransientSuccess(params.cacheKey, list, observedAt, record.source === 'static' || typeof record.observedAt !== 'number');
                    }
                }
            }
        } catch (error) {
            failure = { reason: 'error', ...readCapabilityInvokeFailure(error) };
            // Transport failures are visible through the resource error state, including retained data.
        }
        if (signal.aborted) return readEntry();
        writeDynamicModelProbeCacheError(params.cacheKey, Date.now(), spawnFailure, failure);
        return readEntry();
    }, params.signal);
}
