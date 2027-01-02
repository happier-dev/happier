import * as React from 'react';
import {
    readExternalAgentObservationSessionState,
    type ExternalAgentObservationSnapshotV1,
} from '@happier-dev/agents';
import type { ExternalSessionStatusGetResponse } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { createExternalSessionViewerLease } from '@happier-dev/sync-client';
import { isExternalSessionTakeoverRequiredV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { allSignals, followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import { readExternalSessionLink } from '@/sync/domains/session/external/readExternalSessionLink';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import type { Metadata } from '@happier-dev/session-core/state';
import { isRunningSessionConversation, readSessionConversationLink } from '@/sync/ops/runningSessionConversation';
import {
    machineExternalSessionAttach,
    machineExternalSessionDetach,
    machineExternalSessionStatusGet,
} from '@/sync/ops/machineExternalSessions';
import { isRunningOutsideHome } from '@/sync/ops/runningSessionFollow';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { createHomeReadRecovery } from '@/sync/runtime/homeReadRecovery';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { StorageState } from '@/sync/store/types';
import { isRuntimeActive, subscribeToRuntimeActiveChange } from '@/utils/runtime/isRuntimeActive';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { usePreferredServerIdForSession } from '@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession';
import {
    replaceExternalSessionStatusDemandViewport,
} from '@/sync/runtime/orchestration/externalSessions/externalSessionStatusDemandCoordinator';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { isTerminalAuthError } from '@/sync/runtime/connectivity/authErrors';
import { sync } from '@/sync/sync';
import {
    createExternalSessionTranscriptLeaseScopeKeyFromLink,
} from '@/sync/runtime/external/externalSessionTranscriptAuthority';

export type ExternalSessionRuntimeStatus = Extract<ExternalSessionStatusGetResponse, { ok: true }>;

type UseExternalSessionRuntimeParams = Readonly<{
    sessionId: string;
    metadata: Metadata | null | undefined;
    /** Exact Home owning the Session when the caller already has a qualified address. */
    serverId?: string | null;
    enabled?: boolean;
    loadTakeoverStatus?: boolean;
    /**
     * The host surface's own demand (its focus), followed by subscription together with layout
     * presentation and the app being in the foreground: while it is off the runtime holds no lease and
     * no status demand, keeps the status it last showed, and renders nothing for the change.
     */
    active?: Readonly<{ get: () => boolean; subscribe: (listener: () => void) => () => void }>;
}>;

export type UseExternalSessionRuntimeResult = Readonly<{
    externalSessionLink: ReturnType<typeof readExternalSessionLink>;
    /** False for a linked Session Happier itself ran: it goes on like any other Session. */
    takeoverRequired: boolean;
    externalAgent: ExternalAgentObservationSnapshotV1 | null;
    sessionServerId: string | null;
    status: ExternalSessionRuntimeStatus | null;
    refreshNow: () => Promise<ExternalSessionRuntimeStatus | null>;
}>;

type ExternalSessionTarget = Readonly<{
    machineId: string;
    agentId: NonNullable<ReturnType<typeof readExternalSessionLink>>['agentId'];
    remoteSessionId: string;
    source: NonNullable<ReturnType<typeof readExternalSessionLink>>['source'];
}>;

const ALWAYS_ACTIVE = Object.freeze({ get: () => true, subscribe: () => () => {} });

/** The app in the foreground (and its web document visible), as a subscription. */
const RUNTIME_ACTIVE_SIGNAL = Object.freeze({
    get: isRuntimeActive,
    subscribe: subscribeToRuntimeActiveChange,
});

export function useExternalSessionRuntime(params: UseExternalSessionRuntimeParams): UseExternalSessionRuntimeResult {
    const runtimeEnabled = params.enabled !== false;
    const presentation = useLayoutPresentationSignal();
    const hostActive = params.active ?? ALWAYS_ACTIVE;
    const activity = React.useMemo(() => allSignals(hostActive, presentation, RUNTIME_ACTIVE_SIGNAL),
        [hostActive, presentation]);
    const normalizedSessionId = React.useMemo(() => normalizeSessionId(params.sessionId), [params.sessionId]);
    const externalSessionLink = React.useMemo(
        () => readExternalSessionLink(params.metadata),
        [params.metadata],
    );
    const takeoverRequired = externalSessionLink !== null && isExternalSessionTakeoverRequiredV1(params.metadata);
    const externalAgent = React.useMemo(
        () => readExternalAgentObservationSessionState(params.metadata ?? {}).value,
        [params.metadata],
    );
    const onlySessionAnswers = useStorage(React.useCallback((state: StorageState) => {
        const session = state.sessions[normalizedSessionId];
        return session !== undefined && isRunningSessionConversation(readSessionConversationLink(state, session));
    }, [normalizedSessionId]));
    // The computer is asked only for what it answers this person.
    const machineLink = onlySessionAnswers ? null : externalSessionLink;
    const externalSessionTargetKey = React.useMemo(() => {
        if (!machineLink) return null;
        return createExternalSessionTranscriptLeaseScopeKeyFromLink(machineLink);
    }, [machineLink]);
    const externalSessionTarget = React.useMemo<ExternalSessionTarget | null>(() => {
        if (!machineLink) return null;
        return {
            machineId: machineLink.machineId,
            agentId: machineLink.agentId,
            remoteSessionId: machineLink.remoteSessionId,
            source: machineLink.source,
        };
    }, [externalSessionTargetKey]);
    const [status, setStatus] = React.useState<ExternalSessionRuntimeStatus | null>(null);
    const statusRef = React.useRef<ExternalSessionRuntimeStatus | null>(null);
    const inFlightRefreshRef = React.useRef<Promise<ExternalSessionRuntimeStatus | null> | null>(null);
    const refreshControllerRef = React.useRef<AbortController | null>(null);
    const generationRef = React.useRef(0);
    const previousServerIdRef = React.useRef<string | null | undefined>(undefined);
    const previousRuntimeScopeRef = React.useRef<string | null>(null);
    const explicitServerId = typeof params.serverId === 'string' && params.serverId.trim().length > 0
        ? params.serverId.trim()
        : null;
    const preferredSessionServerId = usePreferredServerIdForSession(
        { serverId: explicitServerId, sessionId: normalizedSessionId },
        runtimeEnabled,
    );
    // An explicit, exact Session address needs no lookup: it stays the same while the surface is hidden,
    // so a hide/show keeps this runtime's identity. Only the legacy bare-id lookup follows `runtimeEnabled`.
    const sessionServerId = explicitServerId !== null && normalizedSessionId
        ? normalizeSessionAddress(explicitServerId, normalizedSessionId)?.serverId ?? preferredSessionServerId
        : preferredSessionServerId;
    React.useEffect(() => {
        const abortRefresh = () => {
            generationRef.current += 1;
            refreshControllerRef.current?.abort();
            refreshControllerRef.current = null;
            inFlightRefreshRef.current = null;
        };
        // Going inactive ends an in-flight read, as a scope change does.
        const unfollow = runtimeEnabled ? followSignal(activity, (active) => active ? undefined : abortRefresh()) : null;
        return () => { unfollow?.(); abortRefresh(); };
    }, [activity, externalSessionTargetKey, normalizedSessionId, runtimeEnabled, sessionServerId]);
    const statusDemandViewportId = React.useId();
    const statusDemandEntry = React.useMemo(() => {
        const linkGeneration = machineLink?.linkedAtMs;
        if (
            !runtimeEnabled
            || !machineLink
            || typeof linkGeneration !== 'number'
            || !Number.isFinite(linkGeneration)
        ) {
            return null;
        }
        const serverId = String(
            sessionServerId ?? getActiveServerSnapshot().serverId,
        ).trim();
        if (!serverId) {
            return null;
        }
        return {
            serverId,
            sessionId: normalizedSessionId,
            machineId: machineLink.machineId,
            linkGeneration: String(linkGeneration),
            demand: 'open' as const,
        };
    }, [
        machineLink?.linkedAtMs,
        machineLink?.machineId,
        normalizedSessionId,
        runtimeEnabled,
        sessionServerId,
    ]);

    React.useEffect(() => {
        statusRef.current = status;
    }, [status]);

    React.useEffect(() => {
        if (previousServerIdRef.current === sessionServerId) {
            return;
        }
        if (previousServerIdRef.current !== undefined) {
            inFlightRefreshRef.current = null;
            generationRef.current += 1;
            if (statusRef.current !== null) {
                statusRef.current = null;
                setStatus(null);
            }
        }
        previousServerIdRef.current = sessionServerId;
    }, [sessionServerId]);

    React.useEffect(() => {
        if (!runtimeEnabled) {
            return;
        }
        if (!statusDemandEntry) {
            replaceExternalSessionStatusDemandViewport(statusDemandViewportId, []);
            return;
        }
        return followSignal(activity, (active) => {
            replaceExternalSessionStatusDemandViewport(statusDemandViewportId, active ? [statusDemandEntry] : []);
            return active ? () => { replaceExternalSessionStatusDemandViewport(statusDemandViewportId, []); } : undefined;
        });
    }, [
        activity,
        runtimeEnabled,
        statusDemandEntry,
        statusDemandViewportId,
    ]);

    React.useEffect(() => {
        const nextRuntimeScope = runtimeEnabled && externalSessionTargetKey
            ? `${normalizedSessionId}:${externalSessionTargetKey}`
            : null;

        if (previousRuntimeScopeRef.current === nextRuntimeScope) {
            return;
        }

        if (previousRuntimeScopeRef.current !== null) {
            inFlightRefreshRef.current = null;
            generationRef.current += 1;
            if (statusRef.current !== null) {
                statusRef.current = null;
                setStatus(null);
            }
        }

        previousRuntimeScopeRef.current = nextRuntimeScope;
    }, [externalSessionTargetKey, normalizedSessionId, runtimeEnabled]);

    // Commands read the current gate when they run, so a hide/show keeps `refreshNow`'s identity.
    const runtimeEnabledRef = React.useRef(runtimeEnabled);
    runtimeEnabledRef.current = runtimeEnabled;
    const refreshNow = React.useCallback(async (): Promise<ExternalSessionRuntimeStatus | null> => {
        if (!runtimeEnabledRef.current) {
            if (statusRef.current !== null) {
                statusRef.current = null;
                setStatus(null);
            }
            return null;
        }
        // An inactive surface reads nothing; it keeps the status it last showed.
        if (!activity.get()) return null;

        if (!externalSessionTarget) {
            if (statusRef.current !== null) {
                statusRef.current = null;
                setStatus(null);
            }
            return null;
        }

        if (inFlightRefreshRef.current) {
            return inFlightRefreshRef.current;
        }

        const currentGeneration = generationRef.current;
        // Status is Account-scoped: it is read from Account A's machine with
        // Account A's credentials. A switch to Account B mid-read must not
        // publish or return Account A's runtime state into Account B's scope.
        const accountCurrentness = captureActiveServerAccountScopeCurrentness();
        const controller = new AbortController();
        refreshControllerRef.current = controller;
        const retirement = accountCurrentness.onRetire(() => controller.abort());
        let refreshPromise: Promise<ExternalSessionRuntimeStatus | null> | null = null;
        refreshPromise = (async () => {
            if (!accountCurrentness.isCurrent()) {
                return null;
            }
            const statusResult = await machineExternalSessionStatusGet({
                machineId: externalSessionTarget.machineId,
                sessionId: normalizedSessionId,
                agentId: externalSessionTarget.agentId,
                remoteSessionId: externalSessionTarget.remoteSessionId,
                source: externalSessionTarget.source,
            }, { serverId: sessionServerId ?? undefined, signal: controller.signal })
                .then((response) => ({ ok: true as const, response }))
                .catch((error: unknown) => ({ ok: false as const, error }));
            if (!statusResult.ok) {
                if (isTerminalAuthError(statusResult.error)) {
                    throw statusResult.error;
                }
                return null;
            }
            const response = statusResult.response;
            if (!response.ok) {
                return null;
            }

            if (
                generationRef.current !== currentGeneration
                || !accountCurrentness.isCurrent()
            ) {
                return null;
            }

            statusRef.current = response;
            setStatus(response);
            return response;
        })().finally(() => {
            retirement.dispose();
            if (refreshControllerRef.current === controller) refreshControllerRef.current = null;
            if (inFlightRefreshRef.current === refreshPromise) {
                inFlightRefreshRef.current = null;
            }
        });

        inFlightRefreshRef.current = refreshPromise;
        return refreshPromise;
    }, [activity, externalSessionTarget, normalizedSessionId, sessionServerId]);

    React.useEffect(() => {
        if (!params.loadTakeoverStatus || !runtimeEnabled || !externalSessionTarget) return;
        return followSignal(activity, (active) => {
            if (active) fireAndForget(refreshNow(), { tag: 'externalSession.takeoverStatus', logError: false });
        });
    }, [activity, externalSessionTarget, params.loadTakeoverStatus, refreshNow, runtimeEnabled]);

    React.useEffect(() => {
        if (!externalSessionTarget || !runtimeEnabled) return;
        const target = externalSessionTarget;
        const startLease = (): (() => void) => {
            const accountCurrentness = captureActiveServerAccountScopeCurrentness();
            const controller = new AbortController();
            const retirement = accountCurrentness.onRetire(() => controller.abort());
            const lease = createExternalSessionViewerLease({
                signal: controller.signal,
                readCursor: () => sync.getAcceptedExternalSessionTailCursor(normalizedSessionId),
                attach: ({ leaseId, cursor, signal }) => machineExternalSessionAttach({
                    machineId: target.machineId,
                    sessionId: normalizedSessionId,
                    agentId: target.agentId,
                    remoteSessionId: target.remoteSessionId,
                    source: target.source,
                    ...(leaseId ? { leaseId } : {}),
                    ...(cursor ? { acceptedTailCursor: cursor } : {}),
                }, { serverId: sessionServerId ?? undefined, signal }),
                detach: async (leaseId) => {
                    // Lease release outlives the viewer, within the originating Account.
                    if (!accountCurrentness.isCurrent()) return;
                    const release = new AbortController();
                    const releaseRetirement = accountCurrentness.onRetire(() => release.abort());
                    try {
                        await machineExternalSessionDetach({
                            machineId: target.machineId, sessionId: normalizedSessionId, leaseId,
                        }, { serverId: sessionServerId ?? undefined, signal: release.signal });
                    } finally {
                        releaseRetirement.dispose();
                    }
                },
            });
            const unsubscribeCursor = sync.subscribeAcceptedExternalSessionTailCursor(normalizedSessionId, lease.cursorChanged);
            void lease.refresh();
            return () => {
                unsubscribeCursor();
                retirement.dispose();
                void lease.dispose().catch(() => undefined);
            };
        };
        return followSignal(activity, (active) => active ? startLease() : undefined);
    }, [activity, externalSessionTarget, normalizedSessionId, runtimeEnabled, sessionServerId]);

    const outsideTurn = useStorage(React.useCallback((state: StorageState) => {
        const session = state.sessions[normalizedSessionId];
        return isRunningOutsideHome(session) ? `${session?.latestTurnId ?? ''}:${session?.latestTurnStatus ?? ''}` : null;
    }, [normalizedSessionId]));
    const runningOutsideHome = outsideTurn !== null;
    const followAgainRef = React.useRef<(() => void) | null>(null);
    React.useEffect(() => {
        if (!runningOutsideHome || !runtimeEnabled) return;
        return followSignal(activity, (active) => {
            if (!active) return undefined;
            let current: AbortController | null = null;
            const readRecovery = createHomeReadRecovery(() => follow());
            const follow = () => {
                current?.abort();
                const own = current = new AbortController();
                readRecovery.beginRead();
                fireAndForget(sync.followRunningSessionConversation(normalizedSessionId, own.signal, () => {
                    if (current === own && !own.signal.aborted) readRecovery.beginRead();
                }).then(() => {
                    if (current === own && !own.signal.aborted) readRecovery.settle('ready');
                }, error => {
                    if (current === own && !own.signal.aborted) readRecovery.settle('failed');
                    throw error;
                })
                    .finally(() => { if (current === own) current = null; }),
                    { tag: 'externalSession.followRunningSession', logError: false });
            };
            const unsubscribe = isEmbedWindowContext() ? apiSocket.onReconnected(follow) : subscribeHomeAccountChange(event => {
                if (event.source !== 'connected') return;
                if (event.firstConnect) readRecovery.onFirstConnect();
                else follow();
            }, { serverIds: [sessionServerId ?? getActiveServerSnapshot().serverId],
                reconnect: { readNotCurrent: () => true },
            });
            const followAgain = () => { if (!current) follow(); };
            followAgainRef.current = followAgain;
            follow();
            return () => {
                unsubscribe(); current?.abort();
                if (followAgainRef.current === followAgain) followAgainRef.current = null;
            };
        });
    }, [activity, normalizedSessionId, runningOutsideHome, runtimeEnabled, sessionServerId]);
    // A wait breaks off when the Session's host is replaced; the turn that starts or ends next shows it is there again.
    React.useEffect(() => { if (outsideTurn !== null) followAgainRef.current?.(); }, [outsideTurn]);

    return React.useMemo(() => ({
        externalSessionLink,
        takeoverRequired,
        externalAgent,
        sessionServerId,
        status,
        refreshNow,
    }), [externalSessionLink, takeoverRequired, externalAgent, sessionServerId, status, refreshNow]);
}
