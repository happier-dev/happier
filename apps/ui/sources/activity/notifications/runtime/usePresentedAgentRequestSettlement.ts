import * as React from 'react';
import { Platform } from 'react-native';

import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent, subscribeServerProfiles } from '@/sync/domains/server/serverProfiles';
import { subscribeAppliedActiveServer, subscribeAppliedActiveServerRuntimeAvailability } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { readSessionPresentationCompletedRequests } from '@/sync/domains/session/presentation/readSessionPresentationCompletedRequests';
import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { loadExpoNotifications } from '@/utils/platform/loadExpoNotifications';
import { dismissSettledAgentRequestNotifications } from './agentRequestNotificationSettlement';
import { subscribeAppStateChange } from '@/utils/runtime/isRuntimeActive';

const PROFILE_SCOPE_SUBSCRIPTION = Object.freeze({ profileScope: true } as const);

function sameSessionIdSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
    if (left.size !== right.size) return false;
    for (const id of left) {
        if (!right.has(id)) return false;
    }
    return true;
}

function didSessionSettlementInputsChange(
    previous: Session | undefined,
    next: Session | undefined,
): boolean {
    if (previous === next || !next) return false;
    if (!previous) return true;
    if (previous.serverId !== next.serverId) return true;
    if (previous.agentState?.requests !== next.agentState?.requests) return true;
    if (previous.agentState?.completedRequests !== next.agentState?.completedRequests) return true;
    if (previous.access !== next.access || previous.accessLevel !== next.accessLevel) return true;
    if (previous.metadataLayoutVersion !== next.metadataLayoutVersion) return true;
    if (previous.metadata !== next.metadata && isSessionAccessRecipient(next.access, next.accessLevel)) return true;
    return false;
}

/** Native presentation follows proven full-Session completion; compact rows do not prove settlement. */
export function usePresentedAgentRequestSettlement(): () => void {
    const reconcileRef = React.useRef<() => void>(() => {});
    const reconcile = React.useCallback(() => reconcileRef.current(), []);
    React.useEffect(() => {
        if (Platform.OS === 'web') return;
        let disposed = false;
        let dirty = false;
        let running: Promise<void> | null = null;
        let received: { remove(): void } | undefined;
        let presentedSessionIds: ReadonlySet<string> = new Set<string>();
        let unsubscribePresentedSessions: (() => void) | null = null;
        const syncPresentedSessionSubscription = (nextSessionIds: Set<string>) => {
            if (disposed || sameSessionIdSet(presentedSessionIds, nextSessionIds)) return;
            unsubscribePresentedSessions?.();
            unsubscribePresentedSessions = null;
            presentedSessionIds = nextSessionIds;
            if (presentedSessionIds.size === 0) return;
            const watchedIds = [...presentedSessionIds];
            unsubscribePresentedSessions = storage.subscribe((state, previous) => {
                for (let i = 0; i < watchedIds.length; i += 1) {
                    const id = watchedIds[i]!;
                    if (didSessionSettlementInputsChange(previous.sessions[id], state.sessions[id])) {
                        requestSweep();
                        return;
                    }
                }
            }, { sessions: watchedIds });
        };
        const sweep = () => dismissSettledAgentRequestNotifications((notice) => {
            // Read the active scope and completed state after the native inventory await.
            const scope = getActiveServerAccountScope();
            if (disposed || !scope) return null;
            const { sessionId, requestId, kind } = notice;
            const session = storage.getState().sessions[sessionId];
            if (!session?.serverId || !areServerProfileIdentifiersEquivalent(session.serverId, scope.serverId)) return null;
            const completed = readSessionPresentationCompletedRequests(session)?.[requestId];
            if (!completed || typeof completed !== 'object') return null;
            const turnId = Reflect.get(completed, 'turnId');
            const createdAt = Reflect.get(completed, 'createdAt');
            if (typeof turnId !== 'string' || !turnId) return null;
            const pending = session.agentState?.requests?.[requestId];
            if (pending?.turnId === turnId
                && (notice.requestCreatedAt === undefined || pending.createdAt === createdAt)) return null;
            return { ...scope, sessionId, requestId, kind, turnId,
                ...(notice.requestCreatedAt !== undefined && typeof createdAt === 'number' ? { requestCreatedAt: createdAt } : {}) };
        }, syncPresentedSessionSubscription);
        const requestSweep = () => {
            dirty = true;
            if (running || disposed) return;
            running = (async () => {
                while (dirty && !disposed) {
                    dirty = false;
                    await sweep();
                }
            })().catch(() => {
                console.warn('[notifications] Settled request notification cleanup unavailable');
            }).finally(() => {
                running = null;
                if (dirty && !disposed) requestSweep();
            });
        };
        reconcileRef.current = requestSweep;
        const unsubscribeProfileScope = storage.subscribe((state, previous) => {
            if (state.profileScope !== previous.profileScope) requestSweep();
        }, PROFILE_SCOPE_SUBSCRIPTION);
        const unsubscribeServer = subscribeAppliedActiveServer(requestSweep);
        const unsubscribeAvailability = subscribeAppliedActiveServerRuntimeAvailability(requestSweep);
        const unsubscribeProfiles = subscribeServerProfiles(requestSweep);
        const appState = subscribeAppStateChange(state => { if (state === 'active') requestSweep(); });
        void loadExpoNotifications().then(notifications => {
            if (!disposed) received = notifications.addNotificationReceivedListener(requestSweep);
        }).catch(() => {
            console.warn('[notifications] Request notification receipt cleanup unavailable');
        });
        requestSweep();
        return () => {
            disposed = true;
            reconcileRef.current = () => {};
            unsubscribeProfileScope();
            unsubscribePresentedSessions?.();
            unsubscribePresentedSessions = null;
            unsubscribeServer(); unsubscribeAvailability(); unsubscribeProfiles();
            appState(); received?.remove();
        };
    }, []);
    return reconcile;
}
