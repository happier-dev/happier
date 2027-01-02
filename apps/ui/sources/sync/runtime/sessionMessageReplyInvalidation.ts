import type { SessionMessageReplyPendingHintV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionMessageReplyKey } from '@/sync/api/session/sessionMessageReplyApi';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import type { createHomeReadRecovery } from './homeReadRecovery';

type ReplyReadRecovery = Pick<ReturnType<typeof createHomeReadRecovery>, 'onFirstConnect'>;
type ReplyListeners = Map<string, Set<Readonly<{ refresh: () => void; recovery: ReplyReadRecovery }>>>;
const listeners = new Map<string, Readonly<{ requests: ReplyListeners; detach: () => void }>>();
function scopeKey(scope: ServerAccountScope) {
    return JSON.stringify([resolveServerProfileScopeIdForIdentifier(scope.serverId), scope.accountId]);
}
function requestKey(request: SessionMessageReplyKey) { return JSON.stringify([request.sessionId, request.localId]); }

function reconnectListeners(requests: ReplyListeners) {
    return new Set([...requests.values()].flatMap(set => [...set]));
}

/** Original custody and the returned transcript remain the only reply state. */
export function subscribeSessionMessageReplyInvalidation(
    scope: ServerAccountScope,
    requests: readonly SessionMessageReplyKey[],
    refresh: () => void,
    recovery: ReplyReadRecovery,
): () => void {
    const keys = new Set(requests.map(requestKey));
    if (!keys.size) return () => {};
    const scopedId = scopeKey(scope);
    let home = listeners.get(scopedId);
    if (!home) {
        const byRequest: ReplyListeners = new Map();
        const detach = subscribeHomeAccountChange(event => {
            // The secondary runtime publishes its scoped reply reconnect directly.
            if (event.source !== 'connected' || !event.changesCatchUp) return;
            const active = getActiveServerAccountScope();
            if (!active || scopeKey(active) !== scopedId) return;
            for (const listener of reconnectListeners(byRequest)) {
                if (event.firstConnect) listener.recovery.onFirstConnect();
                else listener.refresh();
            }
        }, { serverIds: [scope.serverId],
            reconnect: { readNotCurrent: () => true },
        });
        home = { requests: byRequest, detach };
        listeners.set(scopedId, home);
    }
    const { requests: byRequest, detach } = home;
    const listener = { refresh, recovery };
    for (const id of keys) {
        const set = byRequest.get(id) ?? new Set();
        set.add(listener);
        byRequest.set(id, set);
    }
    return () => {
        for (const id of keys) {
            const set = byRequest.get(id);
            set?.delete(listener);
            if (set?.size === 0) byRequest.delete(id);
        }
        if (!byRequest.size) {
            detach();
            listeners.delete(scopedId);
        }
    };
}

export function publishSessionMessageReplyInvalidation(scope: ServerAccountScope, hint: SessionMessageReplyPendingHintV1): void {
    for (const listener of listeners.get(scopeKey(scope))?.requests.get(requestKey({ sessionId: hint.sessionId, localId: hint.requestLocalId })) ?? []) {
        listener.refresh();
    }
}

/** Reconnect reconciles only live demand; closed rows retain no subscription. */
export function publishSessionMessageRepliesReconnected(scope: ServerAccountScope): void {
    const requests = listeners.get(scopeKey(scope))?.requests;
    if (requests) for (const listener of reconnectListeners(requests)) listener.refresh();
}
