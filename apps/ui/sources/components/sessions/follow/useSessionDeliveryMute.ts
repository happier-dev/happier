import * as React from 'react';
import { SESSION_DELIVERY_MUTE_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    followDeliveryMuteScopeKeyV1,
    type FollowDeliveryMuteScopeV1,
} from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';

import { executeSessionFollowAction } from '@/sync/api/session/sessionFollowApi';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createSharedSubscriptionStore } from '@/sync/runtime/subscriptions/sharedSubscriptionStore';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';

type Receiver = Readonly<{ serverId: string; accountId: string; sessionId: string; credentialKey?: string }>;
type MuteState = 'idle' | 'busy' | 'muted' | 'failed';
type MuteStates = ReadonlyMap<string, MuteState>;
const EMPTY: MuteStates = new Map();

async function listMutes(input: Receiver, signal?: AbortSignal): Promise<readonly FollowDeliveryMuteScopeV1[]> {
    const result = await executeSessionFollowAction({
        actionId: SESSION_DELIVERY_MUTE_LIST_ACTION_ID_V1,
        input: { receiver: { kind: 'session', sessionId: input.sessionId } },
        serverId: input.serverId,
        expectedAccountId: input.accountId,
        signal,
    });
    return result.kind === 'ok' ? result.value.scopes : [];
}

function applyList(current: MuteStates, scopes: readonly FollowDeliveryMuteScopeV1[]): MuteStates {
    const next = new Map(current);
    // Keep commands that began while this one list read was in flight, including an explicit Undo.
    for (const scope of scopes) {
        const key = followDeliveryMuteScopeKeyV1(scope);
        if (!next.has(key)) next.set(key, 'muted');
    }
    return next;
}

const sessionMutes = createSharedSubscriptionStore<Receiver, MuteStates, readonly FollowDeliveryMuteScopeV1[], typeof listMutes>({
    emptyState: EMPTY,
    createState: () => EMPTY,
    normalizeInput: input => input,
    storeKey: ({ serverId, accountId, sessionId, credentialKey }) => JSON.stringify([serverId, accountId, sessionId, credentialKey]),
    defaultSnapshotClient: listMutes,
    refresh: async ({ input, snapshotClient, signal }) => {
        const scopes = await snapshotClient(input, signal);
        return current => applyList(current, scopes);
    },
    applySnapshot: applyList,
});

/** A displayed Mute/Undo control acquires the receiver's shared list and selects only its worker. */
export function useSessionDeliveryMute(serverId: string, sessionId: string, scope: FollowDeliveryMuteScopeV1) {
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const activeScope = selectActiveServerAccountScopeForServer(activeLifetime?.scope ?? null, serverId);
    const { binding } = useServerCredentialAccountScopeBinding(activeScope ? null : serverId);
    const lifetime = activeScope ? activeLifetime : binding;
    const homeId = lifetime?.scope.serverId;
    const accountId = lifetime?.scope.accountId;
    const credentialKey = binding?.credentialKey;
    const receiver = React.useMemo<Receiver | null>(() => homeId && accountId
        ? { serverId: homeId, accountId, sessionId, credentialKey } : null,
    [homeId, accountId, sessionId, credentialKey]);
    const key = followDeliveryMuteScopeKeyV1(scope);
    const subscribe = React.useCallback((notify: () => void) => {
        if (!receiver || !lifetime?.isCurrent()) return () => {};
        const unsubscribe = sessionMutes.subscribe(receiver, notify);
        const retirement = lifetime.onRetire(() => { unsubscribe(); notify(); });
        return () => { retirement.dispose(); unsubscribe(); };
    }, [receiver, lifetime]);
    const read = React.useCallback((): MuteState => receiver && lifetime?.isCurrent()
        ? sessionMutes.getState(receiver).get(key) ?? 'idle' : 'idle', [receiver, lifetime, key]);
    const state = React.useSyncExternalStore(subscribe, read, read);

    async function change(muted: boolean): Promise<void> {
        if (!receiver || !lifetime?.isCurrent() || read() === 'busy') return;
        const publish = (next: MuteState) => sessionMutes.publishUpdate(receiver, current => new Map(current).set(key, next));
        publish('busy');
        const result = await executeSessionFollowAction({
            actionId: muted ? 'session.delivery.mute.set' : 'session.delivery.mute.remove',
            input: { receiver: { kind: 'session', sessionId }, scope },
            serverId: receiver.serverId,
            expectedAccountId: receiver.accountId,
        }).catch(() => null);
        if (lifetime.isCurrent()) {
            publish(result?.kind === 'ok' ? (result.value.disposition === 'muted' ? 'muted' : 'idle') : 'failed');
        }
    }

    return { state, change };
}
