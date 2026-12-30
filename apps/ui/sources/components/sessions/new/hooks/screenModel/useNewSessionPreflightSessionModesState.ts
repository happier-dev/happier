import * as React from 'react';
import { readBackendTargetRefV2, type BackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

import { getAgentCore, isBundledAgentId } from '@/agents/catalog/catalog';
import { resolveCatalogAgentIdForBackendTarget } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { invokeAgentInventoryProbeAction } from '@/sync/ops/actions/agentInventoryActionDeps';
import { tLoose, type TranslationKeyNoParams } from '@/text';
import {
    getSessionModeOptionsForPreflightModeList,
    type PreflightSessionModeList,
    type SessionModeOption,
} from '@/sync/domains/sessionModes/sessionModeOptions';
import { buildDynamicSessionModeProbeCacheKey } from '@/sync/domains/sessionModes/dynamicSessionModeProbeCacheKey';
import {
    DYNAMIC_SESSION_MODE_PROBE_ERROR_BACKOFF_MS,
    readDynamicSessionModeProbeCache,
    runDynamicSessionModeProbeDedupe,
    writeDynamicSessionModeProbeCacheError,
    writeDynamicSessionModeProbeCacheSuccess,
    writeDynamicSessionModeProbeCacheUnavailable,
} from '@/sync/domains/sessionModes/dynamicSessionModeProbeCache';
import {
    buildNewSessionCapabilityProbeContextKey,
    normalizeNewSessionCapabilityProbeContextCacheKeySuffixParts,
    type NewSessionCapabilityProbeContext,
} from '@/components/sessions/new/modules/newSessionCapabilityProbeContext';
import { NEW_SESSION_CAPABILITY_PROBE_TIMEOUT_MS } from '@/components/sessions/new/modules/newSessionCapabilityProbeTimeoutMs';
import type { ProbedResourceFailure } from '@/sync/runtime/probedResources/createPersistentProbedResourceCache';
import { readCapabilityInvokeFailure } from '@happier-dev/protocol/capabilities';
import {
    scheduleProbedResourceRetryAfterDelay,
    scheduleProbedResourceRetryAfterExpiry,
} from './probedResourceRetrySchedule';

export function useNewSessionPreflightSessionModesState(params: Readonly<{
    backendTarget: BackendTargetRefV2;
    runtimeCarrierAgentId?: string | null;
    selectedMachineId: string | null;
    capabilityServerId: string;
    cwd?: string | null;
    probeContext?: NewSessionCapabilityProbeContext | null;
    enabled?: boolean;
    canProbeWhenOpened?: boolean;
}>): Readonly<{
    preflightModes: PreflightSessionModeList | null;
    modeOptions: readonly SessionModeOption[];
    probe: Readonly<{
        phase: 'idle' | 'loading' | 'refreshing';
        refreshedAt: number | null;
        reason?: ProbedResourceFailure['reason'];
        errorCode?: string;
        retryable?: boolean;
        requestDisposition?: ProbedResourceFailure['requestDisposition'];
        failureCause?: ProbedResourceFailure['failureCause'];
        onRefresh?: () => void;
        onOpen?: () => void;
    }>;
}> {
    const [preflightModes, setPreflightModes] = React.useState<PreflightSessionModeList | null>(null);
    const [probePhase, setProbePhase] = React.useState<'idle' | 'loading' | 'refreshing'>('idle');
    const [refreshedAt, setRefreshedAt] = React.useState<number | null>(null);
    const [failure, setFailure] = React.useState<ProbedResourceFailure>({});
    const [refreshNonce, setRefreshNonce] = React.useState(0);
    const lastHandledRefreshNonceRef = React.useRef(0);
    const preflightModesRef = React.useRef<PreflightSessionModeList | null>(null);
    const refreshedAtRef = React.useRef<number | null>(null);
    const lastProbeIdentityRef = React.useRef<{ scopeKey: string | null; cacheKey: string | null } | null>(null);

    const backendTarget = params.backendTarget;

    const agentType = React.useMemo<string | null>(() => {
        if (backendTarget.configuredBackendId) {
            return params.runtimeCarrierAgentId ?? null;
        }
        if (!isBundledAgentId(backendTarget.backendId)) {
            return params.runtimeCarrierAgentId ?? null;
        }
        // For built-in backends the backend id is already a canonical agent id.
        // For plugin-contributed backends the provider may still override it.
        return resolveCatalogAgentIdForBackendTarget(backendTarget) ?? backendTarget.backendId;
    }, [backendTarget, params.runtimeCarrierAgentId]);

    const backendTargetKey = React.useMemo(() => resolveBackendTargetKeyV2(backendTarget), [backendTarget]);
    const backendTargetForProbe = React.useMemo(() => {
        // Stabilize by semantic identity (backendTargetKey) so effects don't thrash on object identity churn.
        return readBackendTargetRefV2(backendTarget);
    }, [backendTargetKey]);

    const probeContextKey = buildNewSessionCapabilityProbeContextKey(params.probeContext);
    const probeContextCacheKeySuffixParts = React.useMemo(
        () => normalizeNewSessionCapabilityProbeContextCacheKeySuffixParts(params.probeContext),
        [probeContextKey],
    );
    const probeContextCapabilityParams = React.useMemo(
        () => params.probeContext?.capabilityParams ?? null,
        [probeContextKey],
    );

    const preflightModesKey = React.useMemo(() => {
        return buildDynamicSessionModeProbeCacheKey({
            machineId: params.selectedMachineId,
            targetKey: backendTargetKey,
            serverId: params.capabilityServerId,
            cwd: params.cwd ?? null,
            extraKeySuffixParts: probeContextCacheKeySuffixParts,
        });
    }, [backendTargetKey, params.capabilityServerId, params.cwd, params.selectedMachineId, probeContextCacheKeySuffixParts]);

    const onRefresh = React.useCallback(() => {
        if (preflightModesKey) setRefreshNonce((n) => n + 1);
    }, [preflightModesKey]);

    const probeScopeKey = React.useMemo(() => {
        const machineId = String(params.selectedMachineId ?? '').trim();
        if (!machineId) return null;
        const serverId = String(params.capabilityServerId ?? '').trim() || 'active';
        return JSON.stringify([
            'dynamicSessionModeProbeScope',
            serverId,
            machineId,
            backendTargetKey,
            ...(probeContextCacheKeySuffixParts ?? []),
        ]);
    }, [backendTargetKey, params.capabilityServerId, params.selectedMachineId, probeContextCacheKeySuffixParts]);

    const supportsPreflightModeProbe = React.useMemo(() => {
        if (!agentType) return false;
        const core = isBundledAgentId(agentType) ? getAgentCore(agentType) : null;
        // `sessionModes` is a bundled-only declaration, so an installed Agent
        // has no core to name an ACP mode kind. Treating that absence as a veto
        // is what makes the session-mode probe structurally unreachable for
        // every installed Agent; it declares its modes through its own
        // contribution, exactly as the models probe already assumes.
        if (!core) return true;
        const kind = core.sessionModes.kind;
        return kind === 'acpAgentModes' || kind === 'acpPolicyPresets';
    }, [agentType]);

    const staticModeOptions = React.useMemo((): readonly SessionModeOption[] => {
        if (!agentType) return [];
        const core = getAgentCore(agentType);
        if (core?.sessionModes.kind !== 'staticAgentModes') return [];

        const raw = core.sessionModes.staticOptions ?? [];
        if (!Array.isArray(raw) || raw.length === 0) return [];

        const mapped: SessionModeOption[] = raw
            .filter((opt): opt is Readonly<{ id: string; nameKey: TranslationKeyNoParams; descriptionKey?: TranslationKeyNoParams }> =>
                Boolean(opt && typeof opt.id === 'string' && typeof (opt as any).nameKey === 'string'))
            .map((opt) => ({
                id: opt.id,
                name: tLoose(opt.nameKey),
                ...(opt.descriptionKey ? { description: tLoose(opt.descriptionKey) } : {}),
            }))
            .filter((opt) => opt.id.trim().length > 0 && opt.name.trim().length > 0);

        const seen = new Set<string>();
        const deduped = mapped.filter((opt) => {
            if (seen.has(opt.id)) return false;
            seen.add(opt.id);
            return true;
        });

        const hasDefault = deduped.some((opt) => opt.id === 'default');
        return hasDefault
            ? [
                ...deduped.filter((opt) => opt.id === 'default'),
                ...deduped.filter((opt) => opt.id !== 'default'),
            ]
            : [
                { id: 'default', name: tLoose('common.default') },
                ...deduped,
            ];
    }, [agentType]);

    React.useEffect(() => {
        preflightModesRef.current = preflightModes;
        refreshedAtRef.current = refreshedAt;
    }, [preflightModes, refreshedAt]);

    React.useEffect(() => {
        if (!agentType || !supportsPreflightModeProbe || !preflightModesKey) {
            setFailure({});
            setPreflightModes(null);
            preflightModesRef.current = null;
            setProbePhase('idle');
            setRefreshedAt(null);
            refreshedAtRef.current = null;
            lastProbeIdentityRef.current = { scopeKey: probeScopeKey, cacheKey: preflightModesKey };
            return;
        }
        let retryTimeout: ReturnType<typeof setTimeout> | null = null;
        const shouldForceProbe = refreshNonce !== 0 && refreshNonce !== lastHandledRefreshNonceRef.current;
        if (shouldForceProbe) {
            lastHandledRefreshNonceRef.current = refreshNonce;
        }

        const cacheEntry = readDynamicSessionModeProbeCache(preflightModesKey);
        setFailure({ reason: cacheEntry?.reason, errorCode: cacheEntry?.errorCode, retryable: cacheEntry?.retryable,
            requestDisposition: cacheEntry?.requestDisposition, failureCause: cacheEntry?.failureCause });
        const cached = cacheEntry?.value ?? null;
        const cachedUpdatedAt = cacheEntry?.kind === 'error' ? cacheEntry.valueUpdatedAt : cacheEntry?.updatedAt;
        const scopeStable = probeScopeKey !== null && lastProbeIdentityRef.current?.scopeKey === probeScopeKey;
        const retainedCacheKey = scopeStable && params.enabled !== false ? lastProbeIdentityRef.current?.cacheKey ?? null : null;
        lastProbeIdentityRef.current = { scopeKey: probeScopeKey, cacheKey: cached ? preflightModesKey : retainedCacheKey };
        if (cached) {
            setPreflightModes(cached);
            preflightModesRef.current = cached;
            setRefreshedAt(cachedUpdatedAt ?? null);
            refreshedAtRef.current = cachedUpdatedAt ?? null;
        } else if (!scopeStable || params.enabled === false) {
            setPreflightModes(null);
            preflightModesRef.current = null;
            setRefreshedAt(null);
            refreshedAtRef.current = null;
        }

        if (params.enabled === false && !(params.canProbeWhenOpened && shouldForceProbe)) {
            setProbePhase('idle');
            return;
        }

        const nowMs = Date.now();
        if (!shouldForceProbe && cacheEntry && (cacheEntry.reason === 'outcomeUnknown' || (nowMs >= 0 && nowMs < cacheEntry.expiresAt))) {
            setProbePhase('idle');
            retryTimeout = cacheEntry.reason === 'outcomeUnknown' ? null : scheduleProbedResourceRetryAfterExpiry(cacheEntry, nowMs, () => {
                setRefreshNonce((n) => n + 1);
            });
            return () => {
                if (retryTimeout) clearTimeout(retryTimeout);
            };
        }

        let cancelled = false;
        const controller = new AbortController();
        const run = async () => {
            const probeAgentType = agentType;
            if (!probeAgentType || !supportsPreflightModeProbe) return;
            if (!params.selectedMachineId) return;
            const cwd = typeof params.cwd === 'string' ? params.cwd.trim() : '';

            setProbePhase(preflightModesRef.current ? 'refreshing' : 'loading');
            const attempt = await runDynamicSessionModeProbeDedupe<Readonly<{
                list?: PreflightSessionModeList;
                cacheable?: boolean;
                failure?: ProbedResourceFailure;
            }> | null>(preflightModesKey, async (signal) => {
                const res = await invokeAgentInventoryProbeAction({
                    agentId: probeAgentType,
                    machineId: params.selectedMachineId!,
                    serverId: params.capabilityServerId,
                    backendTarget: backendTargetForProbe,
                    signal,
                    capabilityParams: {
                            timeoutMs: NEW_SESSION_CAPABILITY_PROBE_TIMEOUT_MS,
                            ...(probeContextCapabilityParams ? probeContextCapabilityParams : {}),
                            ...(cwd ? { cwd } : {}),
                            ...(shouldForceProbe ? { bypassCache: true } : {}),
                    },
                }, 'probeModes');

                if (!res.supported) return { failure: {
                    reason: res.reason,
                    ...(res.errorCode ? { errorCode: res.errorCode } : {}),
                    ...(res.retryable === undefined ? {} : { retryable: res.retryable }),
                    ...(res.requestDisposition ? { requestDisposition: res.requestDisposition } : {}),
                    ...(res.failureCause ? { failureCause: res.failureCause } : {}),
                } };
                if (!res.response.ok) return { failure: { reason: 'error',
                    ...readCapabilityInvokeFailure({ ...res.response.error, errorCode: res.response.error.code }) } };

                const result = res.response.result;
                if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
                const rec = result as Record<string, unknown>;
                const source = typeof rec.source === 'string' ? rec.source : null;
                const unavailable = source === 'unavailable';
                const modesRaw = (rec as { availableModes?: unknown }).availableModes;
                if (!Array.isArray(modesRaw)) return null;

                const availableModes = modesRaw
                    .filter((m: any) => m && typeof m.id === 'string' && typeof m.name === 'string')
                    .map((m: any) => ({
                        id: String(m.id),
                        name: String(m.name),
                        ...(typeof m.description === 'string' ? { description: m.description } : {}),
                    }));
                if (availableModes.length === 0 && !unavailable) return null;
                const parsed: PreflightSessionModeList = {
                    availableModes,
                    ...(unavailable ? { unavailable: true } : {}),
                };
                const cacheable = source !== 'static' && source !== 'unavailable';
                return { list: parsed, cacheable };
            }, controller.signal);

            if (cancelled) return;
            const commitNowMs = Date.now();
            const probeFailure = attempt?.failure;
            setFailure(probeFailure ?? {});
            if (probeFailure?.reason === 'outcomeUnknown') {
                writeDynamicSessionModeProbeCacheError(preflightModesKey, commitNowMs, probeFailure);
                setProbePhase('idle');
                return;
            }
            const list = attempt?.list ?? null;
            if (list) lastProbeIdentityRef.current = { scopeKey: probeScopeKey, cacheKey: preflightModesKey };
            if (list && attempt?.cacheable !== false) {
                writeDynamicSessionModeProbeCacheSuccess(preflightModesKey, list, commitNowMs);
                setPreflightModes(list);
                setRefreshedAt(commitNowMs);
                setProbePhase('idle');
                return;
            }
            if (list?.unavailable === true && attempt?.cacheable === false) {
                writeDynamicSessionModeProbeCacheUnavailable(preflightModesKey, list, commitNowMs);
                setPreflightModes(list);
                setRefreshedAt(commitNowMs);
                setProbePhase('idle');
                if (params.enabled !== false) retryTimeout = scheduleProbedResourceRetryAfterDelay(DYNAMIC_SESSION_MODE_PROBE_ERROR_BACKOFF_MS, () => {
                    setRefreshNonce((n) => n + 1);
                });
                return;
            }

            if (list && attempt?.cacheable === false && !cached) {
                writeDynamicSessionModeProbeCacheError(preflightModesKey, commitNowMs);
                setPreflightModes(list);
                setRefreshedAt(commitNowMs);
                setProbePhase('idle');
                return;
            }

            if (cached) {
                // Keep stale-but-usable mode lists sticky if a refresh probe fails.
                if (cached.unavailable === true) {
                    writeDynamicSessionModeProbeCacheUnavailable(preflightModesKey, cached, commitNowMs, probeFailure);
                } else if (probeFailure) {
                    writeDynamicSessionModeProbeCacheError(preflightModesKey, commitNowMs, probeFailure);
                } else {
                    writeDynamicSessionModeProbeCacheSuccess(preflightModesKey, cached, commitNowMs);
                }
                setPreflightModes(cached);
                setRefreshedAt(commitNowMs);
                setProbePhase('idle');
                return;
            }

            const stale = preflightModesRef.current;
            const staleUpdatedAt = refreshedAtRef.current;
            if (stale && staleUpdatedAt) {
                if (probeFailure) writeDynamicSessionModeProbeCacheError(preflightModesKey, commitNowMs, probeFailure);
                setPreflightModes(stale);
                setRefreshedAt(staleUpdatedAt);
                setProbePhase('idle');
                return;
            }

            writeDynamicSessionModeProbeCacheError(preflightModesKey, commitNowMs, probeFailure);
            setProbePhase('idle');
            if (params.enabled !== false) retryTimeout = setTimeout(() => {
                setRefreshNonce((n) => n + 1);
            }, DYNAMIC_SESSION_MODE_PROBE_ERROR_BACKOFF_MS);
        };

        void run().catch(() => {
            if (!cancelled) setProbePhase('idle');
        });
        return () => {
            cancelled = true;
            controller.abort();
            if (retryTimeout) clearTimeout(retryTimeout);
        };
    }, [agentType, backendTargetForProbe, preflightModesKey, params.enabled, params.canProbeWhenOpened, params.selectedMachineId, params.capabilityServerId, params.cwd, probeContextKey, probeContextCapabilityParams, probeScopeKey, refreshNonce, supportsPreflightModeProbe]);

    const canProbe = supportsPreflightModeProbe && preflightModesKey !== null;
    const scopeMatches = lastProbeIdentityRef.current?.scopeKey === probeScopeKey
        && (params.enabled !== false || lastProbeIdentityRef.current?.cacheKey === preflightModesKey);
    const cachedEntry = canProbe && !scopeMatches ? readDynamicSessionModeProbeCache(preflightModesKey) : null;
    const currentModes = canProbe ? (scopeMatches ? preflightModes : cachedEntry?.value ?? null) : null;
    const canOpenToDiscover = params.canProbeWhenOpened === true && canProbe && currentModes === null;
    const modeOptions = React.useMemo(() => {
        if (staticModeOptions.length > 0) return staticModeOptions;
        if (currentModes) {
            return getSessionModeOptionsForPreflightModeList(currentModes);
        }
        if ((params.enabled !== false && canProbe) || canOpenToDiscover) {
            // Provide a stable placeholder so the UI can show loading/refreshing states.
            return [{ id: 'default', name: 'Default' }];
        }
        return [];
    }, [canOpenToDiscover, canProbe, currentModes, params.enabled, staticModeOptions]);

    const onOpen = React.useCallback(() => {
        if (params.enabled === false) onRefresh();
    }, [onRefresh, params.enabled]);

    const probe = React.useMemo(() => ({
        phase: probePhase,
        refreshedAt,
        ...failure,
        ...(canProbe && (params.enabled !== false || params.canProbeWhenOpened) ? { onRefresh } : {}),
        ...(canOpenToDiscover ? { onOpen } : {}),
    }), [canOpenToDiscover, canProbe, failure, onOpen, onRefresh, params.canProbeWhenOpened, params.enabled, probePhase, refreshedAt]);

    return {
        preflightModes: currentModes,
        modeOptions,
        probe,
    };
}
