import * as React from 'react';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readBackendTargetRefV2, type BackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { readActiveConnectedAccountPoolMemberV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { CLOUD_MODEL_CATALOG_NOT_PUBLISHED } from '@happier-dev/protocol/capabilities';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { getAgentCore, isBundledAgentId } from '@/agents/catalog/catalog';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { resolveCatalogAgentIdForBackendTarget } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { discoverBorrowedPoolModels, discoverHomeCloudModels, discoverMachineModels } from '@/sync/ops/modelDiscovery';
import type { HomeCloudModelsListSelection } from '@happier-dev/protocol/actions/specs/agentCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    getModelOptionsForAgentTypeOrPreflight,
    type PreflightModelList,
} from '@/sync/domains/models/modelOptions';
import { buildDynamicModelProbeCacheKey } from '@/sync/domains/models/dynamicModelProbeCacheKey';
import {
    dynamicModelProbeRetryAt,
    findRetainedDynamicModelName,
    hasDynamicModelProbeStaticFallbackFastRetry,
    isDynamicModelProbeCacheFresh,
    isDynamicModelProbePending,
    readDynamicModelProbeCache,
    subscribeDynamicModelProbeCache,
    type DynamicModelProbeCacheEntry,
    type UnavailableConfiguredDefaultModel,
} from '@/sync/domains/models/dynamicModelProbeCache';
import {
    buildNewSessionCapabilityProbeContextKey,
    withoutNewSessionConfigOptionKeyParts,
    withoutNewSessionSelectedModel,
    normalizeNewSessionCapabilityProbeContextCacheKeySuffixParts,
    type NewSessionCapabilityProbeContext,
} from '@/components/sessions/new/modules/newSessionCapabilityProbeContext';
import { NEW_SESSION_MODEL_PROBE_TIMEOUT_MS } from '@/components/sessions/new/modules/newSessionCapabilityProbeTimeoutMs';
import type { SpawnFailureV1 } from '@happier-dev/protocol/machines/processes/spawnFailureV1';
import type { ProbedResourceFailure } from '@/sync/runtime/probedResources/createPersistentProbedResourceCache';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams';
import { presentCapabilityInvokeFailure } from '@/components/capabilities/status/presentCapabilityInvokeFailure';
import { presentSessionStartupFailureCause, readSessionAgentAvailabilityFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { resolvePickedAccountModelsMachineId } from '@/providers/actions/pickedAccountModelsMachine';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storageStore';
import { useProviderPickerMachineIsShared } from '@/providers/hooks/useProviderModelProjection';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useQualifiedConnectedAccountTargetPresentations } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountTargetPresentations';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import { t } from '@/text';

/** Static fallback before a vendor catalog can be read. */
const UNLISTED_CLOUD_MODELS: PreflightModelList = {
    availableModels: [],
    supportsFreeform: true,
    failureCause: { phase: 'client_start', code: CLOUD_MODEL_CATALOG_NOT_PUBLISHED, failureReason: 'unknown', retryable: false },
};

export function useNewSessionPreflightModelsState(params: Readonly<{
    backendTarget: BackendTargetRefV2 | null | undefined;
    /** The catalog owns identity when the operational target is a compatibility carrier. */
    backendTargetKey?: string;
    providerConnectionId?: string | null;
    runtimeCarrierAgentId?: string | null;
    selectedMachineId: string | null;
    selectedMachineOffline?: boolean;
    retainedCloudSession?: boolean;
    homeCloudModels?: Readonly<{
        scope: ServerAccountScope;
        selection: HomeCloudModelsListSelection;
        connectedAccountId: string;
        serviceKey: string;
    }>;
    capabilityServerId: string;
    cwd?: string | null;
    includeConfiguredDefaultModel?: boolean;
    probeContext?: NewSessionCapabilityProbeContext | null;
    selectedTeamCredentialModel?: TeamCredentialProviderModelSelectionV1 | null;
    includeBorrowedPoolModels?: boolean;
    enabled?: boolean;
}>): Readonly<{
    /** Configuration discovery must use the same source as model discovery. */
    usesNativeCatalog: boolean;
    usesHostedCatalog: boolean;
    /** A borrowed Pool belongs to the requester and cannot use private machine discovery. */
    connectedServicesForProviderProjection: ConnectedServiceBindingsV2 | undefined;
    usesBorrowedPoolCatalog: boolean;
    connectedAccountSelected: boolean;
    preflightModels: PreflightModelList | null;
    preflightModelsTargetKey: string | null;
    unavailableConfiguredDefaultModel: UnavailableConfiguredDefaultModel | null;
    modelOptions: ReturnType<typeof getModelOptionsForAgentTypeOrPreflight>;
    probe: Readonly<{
        phase: 'idle' | 'loading' | 'refreshing';
        failed: boolean;
        refreshedAt: number | null;
        spawnFailure: SpawnFailureV1 | null;
        reason?: ProbedResourceFailure['reason'];
        errorCode?: string;
        retryable?: boolean;
        refreshErrorMessage?: string;
        diagnosticDetail?: string;
        requestDisposition?: ProbedResourceFailure['requestDisposition'];
        failureCause?: ProbedResourceFailure['failureCause'];
        onRefresh?: () => void;
        /** The refusal shown stays the same until the person chooses another computer or Agent. */
        retryCannotHelp?: boolean;
        /** The catalog has not answered yet, so a model missing from it is not known to be unknown. */
        namesPending: boolean;
        retainedModelName?: (modelId: string) => string | null;
    }>;
}> {
    // Presentation starts and stops probing by subscription: a retained host hidden and shown again does
    // not render for it.
    const presentation = useLayoutPresentationSignal();
    const enabled = params.enabled !== false;
    const [preflightModels, setPreflightModels] = React.useState<PreflightModelList | null>(null);
    const [preflightModelsTargetKey, setPreflightModelsTargetKey] = React.useState<string | null>(null);
    const [probePhase, setProbePhase] = React.useState<'idle' | 'loading' | 'refreshing'>('idle');
    const [modelDiscoveryFailed, setModelDiscoveryFailed] = React.useState(false);
    const [spawnFailure, setSpawnFailure] = React.useState<SpawnFailureV1 | null>(null);
    const [failure, setFailure] = React.useState<ProbedResourceFailure>({});
    const [refreshedAt, setRefreshedAt] = React.useState<number | null>(null);
    const [refreshNonce, setRefreshNonce] = React.useState(0);
    const [retryNonce, setRetryNonce] = React.useState(0);
    const lastHandledRefreshNonceRef = React.useRef(0);
    const [configuredModel, setConfiguredModel] = React.useState<Readonly<{
        key: string;
        model: UnavailableConfiguredDefaultModel;
        observedAt: number;
    }> | null>(null);
    const includeConfiguredDefaultModelRef = React.useRef(params.includeConfiguredDefaultModel);
    includeConfiguredDefaultModelRef.current = params.includeConfiguredDefaultModel;
    const preflightModelsRef = React.useRef<PreflightModelList | null>(null);
    const lastCacheKeyRef = React.useRef<string | null>(null);

    const onRefresh = React.useCallback(() => {
        setRefreshNonce((n) => n + 1);
    }, []);

    const backendTarget = params.backendTarget ?? null;
    const backendTargetKey = React.useMemo(() => {
        if (!backendTarget) return null;
        return params.backendTargetKey ?? resolveBackendTargetKeyV2(backendTarget);
    }, [backendTarget, params.backendTargetKey]);

    // Team catalog rows are already provided by the recipient-safe catalog.
    // Native operation probes have no Session authority for either Team delivery
    // mode, and a previous native observation must not become the Team's list.
    const connectedServices = params.probeContext?.capabilityParams?.connectedServices;
    const bindingsByServiceId = connectedServices?.bindingsByServiceId;
    const { hasTeamResourceBinding, connectedAccountSelected } = React.useMemo(() => {
        let teamResource = false;
        let connected = false;
        if (bindingsByServiceId) {
            for (const key of Object.keys(bindingsByServiceId)) {
                const source = bindingsByServiceId[key]?.source;
                if (source === 'team_resource') teamResource = true;
                else if (source === 'connected') connected = true;
                if (teamResource && connected) break;
            }
        }
        return { hasTeamResourceBinding: teamResource, connectedAccountSelected: connected };
    }, [bindingsByServiceId]);
    const teamCatalogSelected = params.selectedTeamCredentialModel?.agentTargetKey === backendTargetKey || hasTeamResourceBinding;
    const hasPool = params.includeBorrowedPoolModels && !teamCatalogSelected
        && Object.values(bindingsByServiceId ?? {}).some(binding => binding.source === 'connected' && binding.selection === 'group');
    const foreignPool = useProviderPickerMachineIsShared(params.capabilityServerId, hasPool ? params.selectedMachineId : null);
    const { binding: poolAccount } = useServerCredentialAccountScopeBinding(foreignPool ? params.capabilityServerId : null);
    const poolProfile = useQualifiedConnectedAccountTargetPresentations({
        binding: poolAccount, targets: [], readAccounts: foreignPool, allowProfileFetch: enabled,
    });
    const borrowedPool = React.useMemo(() => {
        if (!foreignPool || !poolAccount || !bindingsByServiceId) return null;
        for (const group of poolProfile.groups) {
            const serviceKey = buildQualifiedPluginContributionKey(group.ref.service);
            const selected = bindingsByServiceId[serviceKey];
            if (selected?.source !== 'connected' || selected.selection !== 'group' || selected.groupId !== group.ref.groupId) continue;
            const member = readActiveConnectedAccountPoolMemberV4(group);
            if (member?.kind === 'shared') return { serviceKey, groupId: group.ref.groupId, scope: poolAccount.scope, credential: member.teamCredential };
        }
        return null;
    }, [bindingsByServiceId, foreignPool, poolAccount, poolProfile.groups]);
    const poolProfilePending = foreignPool && !poolProfile.resolved && !poolProfile.error;
    const usesBorrowedPoolCatalog = poolProfilePending || borrowedPool !== null;
    const connectedServicesForProviderProjection = React.useMemo(() => {
        if (!connectedServices || !usesBorrowedPoolCatalog) return connectedServices;
        const bindings = Object.entries(connectedServices.bindingsByServiceId).filter(([serviceKey, binding]) =>
            poolProfilePending ? binding.source !== 'connected' || binding.selection !== 'group' : serviceKey !== borrowedPool?.serviceKey);
        return { ...connectedServices, bindingsByServiceId: Object.fromEntries(bindings) };
    }, [borrowedPool, connectedServices, poolProfilePending, usesBorrowedPoolCatalog]);

    const backendTargetForProbe = React.useMemo(() => {
        if (!backendTarget) return null;
        // Stabilize by semantic identity (backendTargetKey) so effects don't thrash on object identity churn.
        return readBackendTargetRefV2(backendTarget);
    }, [backendTargetKey, backendTarget?.backendId, backendTarget?.configuredBackendId, backendTarget?.sourceKind]);

    const agentType = React.useMemo<string | null>(() => {
        if (!backendTarget || teamCatalogSelected || poolProfilePending) return null;
        if (backendTarget.configuredBackendId) {
            return params.runtimeCarrierAgentId ?? null;
        }
        if (!isBundledAgentId(backendTarget.backendId)) {
            return params.runtimeCarrierAgentId ?? null;
        }
        // For built-in backends the backend id is already a canonical agent id.
        // For plugin-contributed backends the provider may still override it.
        return resolveCatalogAgentIdForBackendTarget(backendTarget) ?? backendTarget.backendId;
    }, [backendTarget, params.runtimeCarrierAgentId, poolProfilePending, teamCatalogSelected]);

    const dynamicProbeEnabled = React.useMemo(() => {
        if (!agentType) return false;
        // An Agent with no bundled model config declares probing through its own
        // contribution; the bundled static-only veto does not apply to it.
        return !isBundledAgentId(agentType)
            || (getAgentCore(agentType)?.model?.dynamicProbe !== 'static-only' && getAgentCore(agentType)?.model?.supportsSelection !== false);
    }, [agentType]);

    const modelListContext = React.useMemo(() => withoutNewSessionSelectedModel(params.probeContext), [params.probeContext]);
    const probeContextKey = buildNewSessionCapabilityProbeContextKey(modelListContext);
    const probeContextCacheKeySuffixParts = React.useMemo(
        () => normalizeNewSessionCapabilityProbeContextCacheKeySuffixParts(modelListContext),
        [probeContextKey],
    );
    const probeContextCapabilityParams = React.useMemo(
        () => modelListContext?.capabilityParams ?? null,
        [probeContextKey],
    );
    const usesHostedCatalog = params.retainedCloudSession === true
        || probeContextCapabilityParams?.runtimeDescriptorV1?.agent.source === 'cloud';
    const suppliedHomeModels = params.homeCloudModels;
    // Stabilize by semantic identity, like the target above: picking a model hands over the same Agent and account anew.
    const homeCloudModels = React.useMemo(() => suppliedHomeModels,
        [backendTargetKey, suppliedHomeModels?.scope, suppliedHomeModels?.connectedAccountId, suppliedHomeModels?.serviceKey]);
    const readHomeCatalog = Boolean(homeCloudModels || borrowedPool);
    const hostedCatalogUnlisted = usesHostedCatalog && !params.selectedMachineId && !homeCloudModels;
    const modelSuccessCacheMaxAgeMs = modelListContext?.modelSuccessCacheMaxAgeMs ?? undefined;

    const homeCatalogKey = React.useMemo(() => homeCloudModels ? {
        accountId: homeCloudModels.scope.accountId,
        connectedAccountId: homeCloudModels.connectedAccountId,
        serviceKey: homeCloudModels.serviceKey,
    } : undefined, [homeCloudModels]);
    const catalogServerId = homeCloudModels?.scope.serverId ?? params.capabilityServerId;
    const preflightModelsKey = React.useMemo(() => {
        if (!backendTargetKey || !agentType) return null;
        return buildDynamicModelProbeCacheKey({
            machineId: params.selectedMachineId,
            homeCloud: homeCatalogKey,
            targetKey: backendTargetKey,
            providerConnectionId: params.providerConnectionId ?? null,
            serverId: catalogServerId,
            cwd: homeCatalogKey ? null : params.cwd ?? null,
            extraKeySuffixParts: homeCatalogKey ? undefined : borrowedPool
                ? [borrowedPool.scope.accountId, borrowedPool.serviceKey, borrowedPool.groupId, borrowedPool.credential.teamId, borrowedPool.credential.resourceId]
                : probeContextCacheKeySuffixParts,
        });
    }, [agentType, backendTargetKey, borrowedPool, catalogServerId, homeCatalogKey, params.cwd, params.providerConnectionId, params.selectedMachineId, probeContextCacheKeySuffixParts]);

    // The identity of the rows this hook holds. A config-only re-key reads again but keeps showing them.
    const catalogScopeKey = React.useMemo(() => {
        if (readHomeCatalog) return preflightModelsKey;
        if (!backendTargetKey || !agentType) return null;
        return buildDynamicModelProbeCacheKey({
            machineId: params.selectedMachineId,
            targetKey: backendTargetKey,
            providerConnectionId: params.providerConnectionId ?? null,
            serverId: params.capabilityServerId,
            cwd: params.cwd ?? null,
            extraKeySuffixParts: withoutNewSessionConfigOptionKeyParts(probeContextCacheKeySuffixParts),
        });
    }, [agentType, backendTargetKey, params.capabilityServerId, params.cwd, params.providerConnectionId, params.selectedMachineId, preflightModelsKey, probeContextCacheKeySuffixParts, readHomeCatalog]);

    React.useEffect(() => {
        const core = agentType ? getAgentCore(agentType) : null;
        if (!preflightModelsKey || !agentType || (!borrowedPool && (core?.model?.dynamicProbe === 'static-only' || core?.model?.supportsSelection === false))) {
            setPreflightModels(null);
            preflightModelsRef.current = null;
            setPreflightModelsTargetKey(null);
            setProbePhase('idle');
            setModelDiscoveryFailed(false);
            setSpawnFailure(null);
            setFailure({});
            setRefreshedAt(null);
            lastCacheKeyRef.current = catalogScopeKey;
            return;
        }

        let retryTimeout: ReturnType<typeof setTimeout> | null = null;
        const cacheEntry = readDynamicModelProbeCache(preflightModelsKey, modelSuccessCacheMaxAgeMs);
        const scopeStable = lastCacheKeyRef.current === catalogScopeKey;
        lastCacheKeyRef.current = catalogScopeKey;
        let appliedEntry: DynamicModelProbeCacheEntry | null | undefined;
        const applyEntry = (entry: DynamicModelProbeCacheEntry | null) => {
            appliedEntry = entry;
            const configured = entry?.kind === 'success' && isDynamicModelProbeCacheFresh(entry)
                ? entry.unavailableConfiguredDefaultModel : undefined;
            setConfiguredModel(configured && entry?.kind === 'success'
                ? { key: preflightModelsKey, model: configured, observedAt: entry.updatedAt }
                : null);
            const failed = entry?.kind === 'error' || (entry?.kind === 'success' && entry.errorUpdatedAt !== undefined);
            const credentialMissing = entry?.errorCode === 'cloud_credential_missing';
            const accessRefused = credentialMissing || entry?.errorCode === 'credential_scope_denied'
                || entry?.errorCode === 'credential_unavailable' || entry?.errorCode === 'action_account_scope_changed'
                || entry?.failureCause?.actionCause?.httpStatus === 401 || entry?.failureCause?.actionCause?.httpStatus === 403;
            if (readHomeCatalog && (accessRefused || ((!entry || failed) && !params.retainedCloudSession))) {
                setPreflightModels(null);
                preflightModelsRef.current = null;
                setPreflightModelsTargetKey(null);
                setRefreshedAt(null);
            } else if (entry?.kind === 'success' && (!readHomeCatalog || !failed)) {
                setPreflightModels(entry.value);
                preflightModelsRef.current = entry.value;
                setPreflightModelsTargetKey(backendTargetKey);
                setRefreshedAt(entry.staticFallback || entry.value.unavailable
                    || entry.value.failureCause?.code === CLOUD_MODEL_CATALOG_NOT_PUBLISHED ? null : entry.updatedAt);
            }
            // New Session offers its existing account consent flow when nothing is disclosed.
            setModelDiscoveryFailed(failed && (!credentialMissing || params.retainedCloudSession === true));
            setSpawnFailure(entry?.spawnFailure ?? null);
            setFailure({ reason: entry?.reason, errorCode: entry?.errorCode, retryable: entry?.retryable,
                requestDisposition: entry?.requestDisposition, failureCause: entry?.failureCause, diagnosticDetail: entry?.diagnosticDetail });
        };
        if (!readHomeCatalog && cacheEntry?.kind === 'success') {
            applyEntry(cacheEntry);
        } else {
            if (!scopeStable) {
                setPreflightModels(null);
                preflightModelsRef.current = null;
                setPreflightModelsTargetKey(null);
                setRefreshedAt(null);
            }
            // A new opening awaits the Home. An in-place refresh keeps rows already shown.
            applyEntry(readHomeCatalog ? null : cacheEntry);
        }
        setProbePhase('idle');
        const scheduleRetry = (entry: DynamicModelProbeCacheEntry | null) => {
            if (retryTimeout) clearTimeout(retryTimeout);
            retryTimeout = null;
            if (readHomeCatalog || !enabled || !presentation.get()) return;
            const retryAt = dynamicModelProbeRetryAt(entry);
            if (retryAt === null) return;
            // The cache owns the fast-retry budget for every consumer of this catalog;
            // a spent static fallback waits out the error backoff or an explicit refresh.
            if (entry?.kind === 'success' && entry.staticFallback && !hasDynamicModelProbeStaticFallbackFastRetry(entry)) return;
            retryTimeout = setTimeout(() => {
                setRetryNonce((n) => n + 1);
            }, Math.max(0, retryAt - Date.now()));
        };
        if (!enabled || hostedCatalogUnlisted) return;
        return followSignal(presentation, (presented) => {
            if (!presented) return;
            let cancelled = false;
            const controller = new AbortController();
            let firstObserver = false;
            const unsubscribe = readHomeCatalog ? undefined : subscribeDynamicModelProbeCache(preflightModelsKey, () => {
                const entry = readDynamicModelProbeCache(preflightModelsKey, modelSuccessCacheMaxAgeMs);
                applyEntry(entry);
                scheduleRetry(entry);
            }, () => { firstObserver = true; });
            const force = refreshNonce !== lastHandledRefreshNonceRef.current;
            lastHandledRefreshNonceRef.current = refreshNonce;
            // A successful catalog is retained for immediate display, but a new demand
            // interval still revalidates. Overlapping observers join the same probe;
            // unavailable/unknown outcomes keep their existing retry/Action policy.
            const cacheEntry = readDynamicModelProbeCache(preflightModelsKey, modelSuccessCacheMaxAgeMs);
            // A catalog that changed while hidden is shown as soon as the surface is presented again.
            if (!readHomeCatalog && cacheEntry !== appliedEntry) applyEntry(cacheEntry);
            const revalidate = readHomeCatalog || cacheEntry?.kind === 'success' && dynamicModelProbeRetryAt(cacheEntry) === null
                && cacheEntry.reason !== 'outcomeUnknown' && cacheEntry.retryable !== false
                && (firstObserver || isDynamicModelProbePending(preflightModelsKey));
            if (!force && !revalidate && isDynamicModelProbeCacheFresh(cacheEntry)) {
                scheduleRetry(cacheEntry);
            } else {
                setProbePhase(preflightModelsRef.current ? 'refreshing' : 'loading');
                const cwd = typeof params.cwd === 'string' ? params.cwd.trim() : '';
                const discovery = homeCloudModels ? discoverHomeCloudModels({
                    cacheKey: preflightModelsKey, scope: homeCloudModels.scope,
                    selection: homeCloudModels.selection, signal: controller.signal,
                }) : borrowedPool && backendTargetKey && params.selectedMachineId ? discoverBorrowedPoolModels({
                    cacheKey: preflightModelsKey, scope: borrowedPool.scope, credential: borrowedPool.credential,
                    agentTargetKey: backendTargetKey, machineId: params.selectedMachineId, signal: controller.signal,
                }) : discoverMachineModels({
                    cacheKey: preflightModelsKey,
                    agentType,
                    machineId: params.selectedMachineId!,
                    serverId: params.capabilityServerId,
                    backendTarget: backendTargetForProbe,
                    successMaxAgeMs: modelSuccessCacheMaxAgeMs,
                    timeoutMs: NEW_SESSION_MODEL_PROBE_TIMEOUT_MS,
                    bypassCache: force,
                    revalidate,
                    signal: controller.signal,
                    capabilityParams: {
                        timeoutMs: NEW_SESSION_MODEL_PROBE_TIMEOUT_MS,
                        ...probeContextCapabilityParams,
                        ...(cwd ? { cwd } : {}),
                        ...(includeConfiguredDefaultModelRef.current && cwd ? { includeConfiguredDefaultModel: true } : {}),
                    },
                });
                void discovery.then((entry) => {
                    if (cancelled) return;
                    applyEntry(entry);
                    setProbePhase('idle');
                    scheduleRetry(entry);
                }).catch(() => {
                    if (!cancelled) setProbePhase('idle');
                });
            }
            return () => {
                cancelled = true;
                controller.abort();
                unsubscribe?.();
                if (retryTimeout) clearTimeout(retryTimeout);
            };
        });
    }, [agentType, backendTargetForProbe, backendTargetKey, borrowedPool, preflightModelsKey, modelSuccessCacheMaxAgeMs, enabled, homeCloudModels, hostedCatalogUnlisted, presentation, params.capabilityServerId, params.cwd, params.selectedMachineId, params.retainedCloudSession, readHomeCatalog, refreshNonce, retryNonce, probeContextCapabilityParams]);

    const hasCurrentIdentity = lastCacheKeyRef.current === catalogScopeKey;
    // A remounted picker renders before its effect can adopt the retained
    // snapshot. Read that exact current key so the first frame keeps its rows.
    const retainedEntry = !readHomeCatalog && dynamicProbeEnabled && !hasCurrentIdentity && preflightModelsKey
        ? readDynamicModelProbeCache(preflightModelsKey, modelSuccessCacheMaxAgeMs) : null;
    const observedModels = hasCurrentIdentity ? preflightModels
        : retainedEntry?.kind === 'success' ? retainedEntry.value : null;
    const currentModels = hostedCatalogUnlisted || (homeCloudModels && !observedModels) ? UNLISTED_CLOUD_MODELS : observedModels;
    const currentModelsTargetKey = currentModels === UNLISTED_CLOUD_MODELS ? backendTargetKey
        : hasCurrentIdentity ? preflightModelsTargetKey : backendTargetKey;
    const modelOptions = React.useMemo(
        () => {
            if (!agentType) {
                return [] as ReturnType<typeof getModelOptionsForAgentTypeOrPreflight>;
            }
            return getModelOptionsForAgentTypeOrPreflight({
                agentType,
                connectedAccountSelected: connectedAccountSelected || usesHostedCatalog,
                preflight: currentModels,
                preflightTargetKey: currentModelsTargetKey,
                currentTargetKey: backendTargetKey,
            });
        },
        [agentType, backendTargetKey, connectedAccountSelected, currentModels, currentModelsTargetKey, usesHostedCatalog],
    );

    const canRefresh = !homeCloudModels || modelDiscoveryFailed
        || (observedModels != null && observedModels.failureCause?.code !== CLOUD_MODEL_CATALOG_NOT_PUBLISHED);
    const namesPending = dynamicProbeEnabled && !currentModels && !(hasCurrentIdentity && modelDiscoveryFailed);
    const retainedModelName = React.useCallback((modelId: string) => (
        preflightModelsKey ? findRetainedDynamicModelName(preflightModelsKey, modelId) : null
    ), [preflightModelsKey]);

    const probeUsesPreset = Boolean(probeContextCapabilityParams?.profileId);
    const probe = React.useMemo(() => {
        const failureCode = hasCurrentIdentity ? failure.errorCode ?? failure.failureCause?.code : undefined;
        const availability = readSessionAgentAvailabilityFailure(failureCode);
        // A Preset-scoped probe reports on the program it tried, independently of the ordinary installation.
        const ordinaryProgramMissing = availability === 'notInstalled' && !probeUsesPreset;
        // With a picked account another computer than the chosen one may have answered.
        const listed = hasCurrentIdentity && connectedAccountSelected && params.selectedMachineId && (failure.errorCode || availability)
            ? resolvePickedAccountModelsMachineId(params.capabilityServerId, params.selectedMachineId) : params.selectedMachineId;
        const listedOn = listed ? resolveServerScopedMachine(storage.getState(), params.capabilityServerId, listed) : null;
        // This computer never opens the Settings of somebody it is shared with, so asking again changes nothing.
        // Its owner can meet the same cause while their Settings still load, and keeps Retry.
        const settingsStayClosed = hasCurrentIdentity && !connectedAccountSelected && listedOn?.isShared === true
            && failure.failureCause?.providerErrorCode === 'account-settings-unavailable';
        const startupReason = hasCurrentIdentity && failure.failureCause
            ? presentSessionStartupFailureCause(failure.failureCause.code, undefined, failure.failureCause, undefined, agentType ?? undefined)
            : null;
        const refreshErrorMessage = ordinaryProgramMissing && listedOn && listed !== params.selectedMachineId
            ? t('settingsAgents.detailPage.notInstalledOnMachine', { machine: getMachineDisplayName(listedOn) ?? listedOn.id })
            : !usesBorrowedPoolCatalog && connectedAccountSelected && listedOn?.isShared && hasCurrentIdentity && failure.errorCode
            ? t('settingsProviders.errors.ownComputerNeededDescription')
            : ordinaryProgramMissing && agentType
            ? t('settingsAgents.detailPage.installTitle', { agent: resolveAgentCatalogTitle(agentType) })
            : probeUsesPreset && availability === 'notInstalled' && failureCode
            ? presentCapabilityInvokeFailure({ errorCode: failureCode, retryable: failure.retryable })
            : failureCode === RPC_ERROR_CODES.OUTCOME_UNKNOWN
            ? t(listed === params.selectedMachineId && params.selectedMachineOffline
                ? 'session.machineOfflineNoticeTitle' : 'agentInput.model.unavailable')
            : settingsStayClosed
            ? t('agentInput.model.unavailable')
            : startupReason ?? (hasCurrentIdentity && failure.errorCode
                ? presentCapabilityInvokeFailure({ errorCode: failure.errorCode, retryable: failure.retryable })
                : undefined);
        return {
            namesPending,
            ...(dynamicProbeEnabled ? { retainedModelName } : {}),
            phase: teamCatalogSelected ? 'idle' : probePhase,
            failed: hasCurrentIdentity && modelDiscoveryFailed,
            refreshedAt: hasCurrentIdentity ? refreshedAt : null,
            spawnFailure: hasCurrentIdentity ? spawnFailure : null,
            ...(hasCurrentIdentity ? failure : {}),
            ...(refreshErrorMessage === undefined ? {} : { refreshErrorMessage }),
            ...(dynamicProbeEnabled && preflightModelsKey && enabled && !hostedCatalogUnlisted && canRefresh && !settingsStayClosed ? { onRefresh } : {}),
            ...(settingsStayClosed ? { retryCannotHelp: true } : {}),
        };
    }, [agentType, canRefresh, namesPending, retainedModelName, hasCurrentIdentity, probePhase, modelDiscoveryFailed, refreshedAt, spawnFailure, failure, dynamicProbeEnabled, preflightModelsKey, enabled, hostedCatalogUnlisted, onRefresh, probeUsesPreset, teamCatalogSelected, connectedAccountSelected, params.capabilityServerId, params.selectedMachineId, params.selectedMachineOffline, usesBorrowedPoolCatalog]);
    const unavailableConfiguredDefaultModel = params.includeConfiguredDefaultModel && !modelDiscoveryFailed
        && configuredModel?.key === preflightModelsKey && configuredModel.observedAt === refreshedAt ? configuredModel.model : null;
    return { usesNativeCatalog: !teamCatalogSelected && !usesHostedCatalog && !usesBorrowedPoolCatalog, usesHostedCatalog, connectedAccountSelected, preflightModels: currentModels,
        connectedServicesForProviderProjection, usesBorrowedPoolCatalog,
        preflightModelsTargetKey: currentModels ? currentModelsTargetKey : null,
        unavailableConfiguredDefaultModel, modelOptions, probe };

}
