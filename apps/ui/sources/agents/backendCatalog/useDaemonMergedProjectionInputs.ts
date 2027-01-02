import * as React from 'react';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { ALWAYS_ACTIVE, useActiveGatedExternalStore, type ActiveSignal } from '@/utils/react/activeGatedExternalStore';
import { useSetting } from '@/sync/domains/state/storage';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';

import {
    getMachineContributionRegistryProjectionAuthorityRevision,
    getMachineContributionRegistryProjectionRevision,
    subscribeMachineContributionRegistryProjectionInvalidation,
    type DaemonProjectionHydrationDiagnostic,
    type MachineContributionRegistryProjectionFailureReason,
} from '@/sync/ops/machineContributionRegistryProjection';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useServerCredentialAccountScopeStates } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { retryServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeMachineRpcRecovery } from '@/sync/runtime/orchestration/serverScopedRpc/subscribeMachineRpcRecovery';

import {
    loadDaemonMergedProjectionCacheEntry,
    readCachedDaemonMergedProjectionCacheEntry,
    readReusableDaemonMergedProjectionCacheEntry,
    readObservedDaemonMergedProjectionCacheEntry,
    subscribeDaemonMergedProjectionSummary,
    captureDaemonMergedProjectionReader,
    type DaemonMergedProjectionInputs,
    type DaemonMergedProjectionSummary,
    type DaemonProjectionSectionDemand,
} from './loadDaemonMergedProjectionInputs';
import type { ProjectionCacheEntry } from './daemonMergedProjectionCache';

/**
 * Why the merged projection is not currently authoritative. `unsupported` is
 * a daemon fact; `error` includes read/transport failures. Neither phase alone
 * establishes that the Machine is disconnected or has no integrations.
 */
export type DaemonMergedProjectionPhase = 'idle' | 'loading' | 'ready' | 'unsupported' | 'error';

export type DaemonMergedProjectionInputsState = Readonly<{
    phase: DaemonMergedProjectionPhase;
    inputs: DaemonMergedProjectionInputs | null;
    /** Present with `phase: 'error'`: the classified reason the read failed. */
    failureReason?: MachineContributionRegistryProjectionFailureReason;
}> & DaemonProjectionHydrationDiagnostic;

function presentProjectionFailure(
    entry: Extract<ProjectionCacheEntry, { kind: 'error' }>,
    previousInputs: DaemonMergedProjectionInputs | null = null,
): DaemonMergedProjectionInputsState {
    return {
        phase: 'error',
        inputs: entry.inputs ?? previousInputs,
        failureReason: entry.reason,
        ...(entry.deferredHydrationRejection ? { deferredHydrationRejection: entry.deferredHydrationRejection } : {}),
        ...(entry.deferredProjectionIssuePaths ? { deferredProjectionIssuePaths: entry.deferredProjectionIssuePaths } : {}),
    };
}

function normalizeKeyPart(value: string | null | undefined): string {
    return String(value ?? '').trim();
}

/** Inert session chrome shares the cache owner's summary and binding, never the detail hook's lifecycle. */
export function useDaemonMergedProjectionSummary(params: Readonly<{
    machineId: string | null | undefined;
    serverId?: string | null;
    gate?: ActiveSignal;
    agentId?: string | null;
    agentIds?: readonly string[];
}>): DaemonMergedProjectionSummary {
    useSetting('preferredLanguage');
    const gate = params.gate ?? ALWAYS_ACTIVE;
    const machineId = normalizeKeyPart(params.machineId);
    const serverId = normalizeKeyPart(params.serverId);
    const active = useActiveServerSnapshot(!serverId);
    const effectiveServerId = serverId || active.serverId;
    const profilesGeneration = useServerProfilesGeneration();
    const agentIdsKey = params.agentIds ? params.agentIds.join('\u0000') : '';
    const reader = React.useMemo(() => captureDaemonMergedProjectionReader({
        machineId,
        serverId: effectiveServerId,
        ...(params.agentIds !== undefined ? { agentIds: params.agentIds }
            : params.agentId !== undefined ? { agentId: params.agentId } : {}),
    }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [effectiveServerId, machineId, profilesGeneration, params.agentId, agentIdsKey]);
    return useActiveGatedExternalStore(gate, reader.subscribeSummary, reader.readSummary);
}

export function useDaemonMergedProjectionInputs(params: Readonly<{
    /** Reuse a mounted caller's exact routed lifetime instead of resolving it again. */
    accountLifetime?: ActiveServerAccountScopeLifetime | null;
    machineId: string | null | undefined;
    serverId?: string | null;
    enabled?: boolean;
    /**
     * Explicit fresh demand only (`0`): re-read on mount. Mounted readers never
     * impose an age boundary; the Machine projection revision owns currentness.
     */
    staleMs?: 0;
    refreshKey?: unknown;
    /**
     * Keeps the last projection available as stale metadata while a route-driven scope
     * replacement loads. Callers must gate daemon-authoritative mutations on `phase === 'ready'`.
     */
    retainInputsAcrossScopeChange?: boolean;
    /**
     * `false`: serve only what is already cached and never ask the machine (a summary on a page
     * that should not start daemon work). Defaults to loading when stale or missing.
     */
    load?: boolean;
    /**
     * Required: the sections this reader's fields read, or `'complete'` for a
     * reader that presents the whole catalogue. Base facts and installed
     * packages always load (`demandedDaemonProjectionSections`).
     */
    sections: DaemonProjectionSectionDemand;
    /**
     * `false`: a demand-only caller that reads nothing back. It acquires and re-asks exactly the same,
     * but the cache's answers (other readers' included) do not re-render it.
     */
    observe?: boolean;
}>): DaemonMergedProjectionInputsState {
    const sectionsKey = params.sections === 'complete' ? null : params.sections.join('\0');
    const sections = React.useMemo(() => sectionsKey === null ? undefined : sectionsKey === '' ? [] : sectionsKey.split('\0'), [sectionsKey]);
    const stateSectionsKeyRef = React.useRef(sectionsKey);
    const enabled = params.enabled !== false;
    const machineId = normalizeKeyPart(params.machineId);
    const serverId = normalizeKeyPart(params.serverId);
    const staleMs = params.staleMs;
    const hasProjectionScope = enabled && Boolean(machineId);
    const locale = usePreferredLanguage(hasProjectionScope);
    const routedStates = useServerCredentialAccountScopeStates(
        params.accountLifetime === undefined && hasProjectionScope && serverId ? [serverId] : [],
    );
    // A routed projection uses that Home's credential-bound lifetime, even
    // while another Home is focused. The binding is itself the lifetime.
    const routedState = routedStates.values().next().value;
    const routedAccountLifetime: ActiveServerAccountScopeLifetime | null = routedState?.binding ?? null;
    const activeAccountLifetime = useActiveServerAccountScopeLifetime(hasProjectionScope && params.accountLifetime === undefined && !serverId);
    const accountLifetime = params.accountLifetime !== undefined ? params.accountLifetime : serverId
        ? routedAccountLifetime
        : activeAccountLifetime;
    const projectionScope = React.useMemo(() => (
        enabled && machineId
            ? { machineId, serverId: serverId || null }
            : null
    ), [enabled, machineId, serverId]);
    const subscribeProjectionInvalidation = React.useCallback((listener: () => void) => (
        projectionScope
            ? subscribeMachineContributionRegistryProjectionInvalidation(projectionScope, listener)
            : () => {}
    ), [projectionScope]);
    const getProjectionRevision = React.useCallback(() => (
        projectionScope
            ? getMachineContributionRegistryProjectionRevision(projectionScope)
            : 0
    ), [projectionScope]);
    const projectionRevision = React.useSyncExternalStore(
        subscribeProjectionInvalidation,
        getProjectionRevision,
        getProjectionRevision,
    );

    const refreshKeyRef = React.useRef(params.refreshKey);
    const projectionRevisionRef = React.useRef(projectionRevision);
    const authorityRevisionRef = React.useRef(machineId ? getMachineContributionRegistryProjectionAuthorityRevision({ machineId, serverId: serverId || null }) : 0);
    const localeRef = React.useRef(locale);
    const machineIdRef = React.useRef(machineId);
    const serverIdRef = React.useRef(serverId);
    const hasProjectionScopeRef = React.useRef(hasProjectionScope);

    const observes = params.observe !== false;
    const [state, replaceObservedState] = React.useState<DaemonMergedProjectionInputsState>(() => {
        if (!hasProjectionScope) {
            return { phase: 'idle', inputs: null };
        }
        if (!accountLifetime) {
            return { phase: 'loading', inputs: null };
        }
        const cached = readReusableDaemonMergedProjectionCacheEntry({
            machineId,
            serverId: serverId || null,
            accountLifetime,
            staleMs,
            sections,
        });
        if (!cached) {
            const stale = readCachedDaemonMergedProjectionCacheEntry({ machineId, serverId: serverId || null, sections });
            return { phase: 'loading', inputs: stale?.kind === 'ready' || stale?.kind === 'error' ? stale.inputs ?? null : null };
        }
        if (cached.kind === 'ready') {
            return { phase: 'ready', inputs: cached.inputs };
        }
        return { phase: cached.kind, inputs: null };
    });
    const replaceState = React.useCallback((update: React.SetStateAction<DaemonMergedProjectionInputsState>) => {
        if (observes) replaceObservedState(update);
    }, [observes]);
    // Cache observation and this reader's own load can deliver the same answer.
    // Keep one publication boundary for both, including warm cached demand.
    const setState = React.useCallback((update: React.SetStateAction<DaemonMergedProjectionInputsState>) => {
        replaceState(previous => {
            const next = typeof update === 'function' ? update(previous) : update;
            return previous.phase === next.phase && previous.inputs === next.inputs
                && previous.failureReason === next.failureReason
                && previous.deferredHydrationRejection === next.deferredHydrationRejection
                && previous.deferredProjectionIssuePaths === next.deferredProjectionIssuePaths ? previous : next;
        });
    }, [replaceState]);
    // A response is never visible under a successor Account. The effect below
    // publishes the new Account's state; this render-time fence prevents one
    // stale render before that effect has run.
    const stateAccountLifetimeRef = React.useRef<ActiveServerAccountScopeLifetime | null>(accountLifetime);

    const readObservedCacheState = React.useCallback((): DaemonMergedProjectionInputsState | null => {
        const reusable = readReusableDaemonMergedProjectionCacheEntry({ machineId, serverId, accountLifetime, staleMs, sections });
        if (reusable?.kind === 'ready') return { phase: 'ready', inputs: reusable.inputs };
        if (reusable?.kind === 'unsupported') return { phase: 'unsupported', inputs: null };
        const cached = readObservedDaemonMergedProjectionCacheEntry({ machineId, serverId, accountLifetime, sections });
        // A failed read is observable state, never an answer that suppresses
        // renewed demand. All mounted readers must withdraw its old authority.
        if (cached?.kind === 'error') {
            return presentProjectionFailure(cached);
        }
        return null;
    }, [accountLifetime, machineId, serverId, staleMs, sections]);

    React.useEffect(() => {
        if (!observes || !hasProjectionScope || !accountLifetime) return;
        // App-shell and detail readers publish through this same cache. A
        // mounted reader must observe their answers even when it owns no RPC.
        return subscribeDaemonMergedProjectionSummary({ machineId, serverId }, () => {
            const observed = readObservedCacheState();
            if (!observed) return;
            stateAccountLifetimeRef.current = accountLifetime;
            setState(observed);
        });
    }, [accountLifetime, hasProjectionScope, machineId, observes, readObservedCacheState, serverId, setState]);

    // A short disconnect leaves the Machine's published revision as it was, so a failed read waits for the reconnect itself.
    const [recovery, recover] = React.useReducer((count: number) => count + 1, 0);
    const failed = state.phase === 'error';
    const recoveryAccountId = accountLifetime?.scope.accountId;
    const subscribeRecovery = React.useCallback(() => subscribeMachineRpcRecovery({
        machineId, serverId: serverId || null, expectedAccountId: recoveryAccountId,
    }, () => recover()), [machineId, recoveryAccountId, serverId]);
    React.useEffect(() => {
        if (!observes || !failed || !hasProjectionScope || params.load === false) return;
        return subscribeRecovery();
    }, [failed, hasProjectionScope, observes, params.load, subscribeRecovery]);

    React.useEffect(() => {
        const refreshRequested = refreshKeyRef.current !== params.refreshKey;
        const authorityRevision = machineId ? getMachineContributionRegistryProjectionAuthorityRevision({ machineId, serverId: serverId || null }) : 0;
        // Revalidating a held answer under the same authority, locale and explicit refresh
        // (a content refresh or an aged answer) keeps it; an authority change withdraws it.
        const sameAuthority = !refreshRequested && localeRef.current === locale
            && authorityRevisionRef.current === authorityRevision;
        authorityRevisionRef.current = authorityRevision;
        const forceReload = refreshRequested || localeRef.current !== locale;
        const targetScopeChanged = hasProjectionScopeRef.current !== hasProjectionScope
            || machineIdRef.current !== machineId
            || serverIdRef.current !== serverId;
        stateSectionsKeyRef.current = sectionsKey;
        const previousMachineId = machineIdRef.current;
        const previousServerId = serverIdRef.current;
        const accountLifetimeChanged = stateAccountLifetimeRef.current !== accountLifetime;
        // A changed target scope must settle the render-time fence even when its
        // cached payload is shared with the previous scope.
        const publishState = targetScopeChanged || accountLifetimeChanged ? replaceState : setState;
        refreshKeyRef.current = params.refreshKey;
        projectionRevisionRef.current = projectionRevision;
        localeRef.current = locale;
        machineIdRef.current = machineId;
        serverIdRef.current = serverId;
        hasProjectionScopeRef.current = hasProjectionScope;
        if (!hasProjectionScope || !machineId) {
            stateAccountLifetimeRef.current = accountLifetime;
            publishState({ phase: 'idle', inputs: null });
            return;
        }
        if (!accountLifetime) {
            if (refreshRequested && serverId && routedState?.resolution.kind === 'unavailable') {
                retryServerCredentialAccountScope(serverId);
            }
            const previousStateServerId = stateAccountLifetimeRef.current?.scope.serverId;
            const retainRouteMetadata = params.retainInputsAcrossScopeChange === true
                && Boolean(serverId && (
                    (previousServerId && !areServerProfileIdentifiersEquivalent(previousServerId, serverId))
                    || (previousStateServerId && !areServerProfileIdentifiersEquivalent(previousStateServerId, serverId))
                ));
            // A route replacement may keep inert catalog labels while its Home
            // binds. A missing binding on the same Home withdraws Account data.
            stateAccountLifetimeRef.current = accountLifetime;
            if (routedState && routedState.resolution.kind !== 'resolving') {
                publishState({
                    phase: 'error', inputs: null,
                    failureReason: routedState.resolution.kind === 'signed_out'
                        ? 'authentication-required' : 'authentication-unavailable',
                });
            } else {
                publishState(previous => ({ phase: 'loading', inputs: retainRouteMetadata ? previous.inputs : null }));
            }
            return;
        }

        const cached = readCachedDaemonMergedProjectionCacheEntry({
            machineId,
            serverId: serverId || null,
            sections,
        });
        const reusable = readReusableDaemonMergedProjectionCacheEntry({
            machineId,
            serverId: serverId || null,
            accountLifetime,
            staleMs,
            sections,
        });
        if (params.load === false) {
            stateAccountLifetimeRef.current = accountLifetime;
            publishState(readObservedCacheState()
                ?? { phase: 'idle', inputs: cached?.kind === 'ready' || cached?.kind === 'error' ? cached.inputs ?? null : null });
            return;
        }
        if (cached) {
            stateAccountLifetimeRef.current = accountLifetime;
            if ((forceReload || !reusable) && cached.kind === 'ready' && sameAuthority && !targetScopeChanged && !accountLifetimeChanged) {
                // Keep only the ready answer this reader already holds for this Account and scope.
                const revalidating: DaemonMergedProjectionInputsState = { phase: 'loading', inputs: cached.inputs };
                publishState(previous => previous.phase === 'ready' ? previous : revalidating);
            } else if (forceReload || !reusable) {
                publishState({
                    phase: 'loading',
                    inputs: cached.kind === 'ready' || cached.kind === 'error'
                        ? (cached.inputs ?? null)
                        : null,
                });
            } else if (cached.kind === 'ready') {
                publishState({ phase: 'ready', inputs: cached.inputs });
            } else {
                publishState({ phase: cached.kind, inputs: null });
            }
            // `unsupported` is a real daemon answer and keeps the freshness gate;
            // a cached failure never suppresses revalidation.
            if (!forceReload && reusable) {
                return;
            }
        } else {
            stateAccountLifetimeRef.current = accountLifetime;
            publishState((previous) => {
                // Widening or narrowing section demand on the same Machine, Account, and authority
                // keeps the already-ready projection alive while additional sections load.
                if (!targetScopeChanged && !accountLifetimeChanged && sameAuthority && !forceReload
                    && previous.phase === 'ready' && previous.inputs !== null) {
                    return previous;
                }
                return {
                    phase: 'loading',
                    inputs: params.retainInputsAcrossScopeChange === true
                        || (!accountLifetimeChanged
                            && previousMachineId === machineId
                            && previousServerId === serverId)
                        ? previous.inputs : null,
                };
            });
        }

        let alive = true;
        const abort = new AbortController();
        let stopRecovery: (() => void) | undefined;
        void (async () => {
            try {
                const entry = await loadDaemonMergedProjectionCacheEntry({
                    machineId,
                    sections: sections ?? 'complete',
                    reuseFreshReady: !forceReload && readReusableDaemonMergedProjectionCacheEntry({
                        machineId, serverId: serverId || null, accountLifetime, staleMs, sections: [],
                    }) !== null,
                    serverId: serverId || null,
                    ...(accountLifetime ? { accountLifetime } : {}),
                    signal: abort.signal,
                    coalesceSameTick: true,
                });
                if (!alive || !accountLifetime.isCurrent()) return;
                stateAccountLifetimeRef.current = accountLifetime;
                if (!entry) {
                    // The shared read may be interrupted while this reader is still mounted.
                    // Settle its pending UI while preserving any ready answer already observed.
                    publishState(previous => previous.phase === 'ready' ? previous : {
                        phase: 'error', inputs: previous.inputs, failureReason: 'aborted',
                    });
                } else if (entry.kind === 'ready') {
                    publishState({ phase: 'ready', inputs: entry.inputs });
                } else if (entry.kind === 'error') {
                    // Acquisition-only readers don't publish a local error state to arm recovery.
                    if (!observes) stopRecovery = subscribeRecovery();
                    publishState(previous => presentProjectionFailure(entry, previous.inputs));
                } else {
                    publishState({ phase: entry.kind, inputs: null });
                }
            } catch {
                if (!alive) return;
                stateAccountLifetimeRef.current = accountLifetime;
                publishState((previous) => ({
                    phase: 'error',
                    inputs: previous.inputs,
                }));
            }
        })();

        return () => {
            alive = false;
            stopRecovery?.();
            abort.abort();
        };
    }, [
        accountLifetime,
        hasProjectionScope,
        locale,
        machineId,
        replaceState,
        setState,
        routedState?.resolution.kind,
        params.load,
        params.refreshKey,
        params.retainInputsAcrossScopeChange,
        projectionRevision,
        readObservedCacheState,
        recovery,
        serverId,
        staleMs,
        sections,
        sectionsKey,
        observes,
        subscribeRecovery,
    ]);

    if (hasProjectionScope && stateAccountLifetimeRef.current !== accountLifetime) {
        return {
            phase: 'loading',
            inputs: params.retainInputsAcrossScopeChange === true ? state.inputs : null,
        };
    }
    // Target-scope changes are first visible during render; the effect that
    // publishes their loading state runs after commit. Fence that render so a
    // consumer cannot start work for B with A's still-ready projection.
    // Widening or narrowing sections on the same target keeps the ready state
    // while additional sections load in the background.
    const scopeChanged = hasProjectionScopeRef.current !== hasProjectionScope
        || machineIdRef.current !== machineId
        || serverIdRef.current !== serverId;
    if (scopeChanged) {
        return {
            phase: 'loading',
            inputs: params.retainInputsAcrossScopeChange === true ? state.inputs : null,
        };
    }
    if (
        refreshKeyRef.current !== params.refreshKey
        || (projectionRevisionRef.current !== projectionRevision && authorityRevisionRef.current !== (machineId
            ? getMachineContributionRegistryProjectionAuthorityRevision({ machineId, serverId: serverId || null }) : 0))
        || localeRef.current !== locale
    ) {
        return { phase: 'loading', inputs: state.inputs };
    }
    return state;
}
