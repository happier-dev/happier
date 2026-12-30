import * as React from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';
import { matchesPendingRequestOccurrence, pendingRequestOccurrenceFacts, type PendingRequestOccurrence } from '@happier-dev/session-core/pending';

import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { sendPlanAdoption, type PlanAdoption } from './sendPlanAdoption';

type Delivery = Readonly<{
    status: 'waiting' | 'sending' | 'failed';
    occurrence: PendingRequestOccurrence;
    adoption: PlanAdoption;
}>;
type Deliveries = ReadonlyMap<string, Delivery>;

// The permission prompt unmounts on answer. The conversation card can still present its delivery and retry.
const accounts = new WeakMap<ServerAccountScopeLifetime, StoreApi<Deliveries>>();
const empty = createStore<Deliveries>(() => new Map());

function accountDeliveries(account: ServerAccountScopeLifetime) {
    const existing = accounts.get(account);
    if (existing) return existing;
    const store = createStore<Deliveries>(() => new Map());
    accounts.set(account, store);
    account.onRetire(() => store.setState(new Map(), true));
    return store;
}

function update(store: StoreApi<Deliveries>, key: string, delivery?: Delivery) {
    const entries = new Map(store.getState());
    if (delivery) entries.set(key, delivery);
    else entries.delete(key);
    store.setState(entries, true);
}

function send(store: StoreApi<Deliveries>, key: string, delivery: Delivery) {
    if (store.getState().get(key) !== delivery || !delivery.adoption.accountLifetime?.isCurrent()) return;
    const sending: Delivery = { ...delivery, status: 'sending' };
    update(store, key, sending);
    void sendPlanAdoption(sending.adoption).then(() => {
        if (store.getState().get(key) === sending) update(store, key);
    }, () => {
        if (store.getState().get(key) === sending) update(store, key, { ...sending, status: 'failed' });
    });
}

export function useNativePlanTaskLinks(account: ServerAccountScopeLifetime | null, request: PendingRequestOccurrence & { sessionId: string }) {
    const source = useSessionTranscriptSource();
    // The native request id is the Start version. The Home deduplicates this localId in the same Session.
    const localId = `plan-native-start:${request.requestId}`;
    const key = JSON.stringify([request.sessionId, localId]);
    const store = account ? accountDeliveries(account) : empty;
    const delivery = useStore(store, entries => entries.get(key));
    const completion = source.useAgentStateSelection(state => {
        if (!account) return undefined;
        const expected = delivery?.occurrence ?? request;
        const answer = state?.completedRequests?.[expected.requestId];
        const actual = { sessionId: request.sessionId, serverId: request.serverId, requestId: request.requestId,
            ...pendingRequestOccurrenceFacts(answer) };
        return answer && matchesPendingRequestOccurrence(expected, actual) ? answer.status : undefined;
    });
    React.useEffect(() => {
        if (delivery?.status !== 'waiting' || !completion || store.getState().get(key) !== delivery) return;
        if (completion === 'approved') send(store, key, delivery);
        else update(store, key);
    }, [completion, delivery, key, store]);

    return {
        approved: completion === 'approved' || delivery?.status === 'sending' || delivery?.status === 'failed',
        retry: source.kind === 'app' && delivery?.status === 'failed' ? () => send(store, key, delivery) : undefined,
        deliver: (plan: PlanAdoption['plan'], saved: NonNullable<PlanAdoption['saved']>, admittedAccount: ServerAccountScopeLifetime, waiting: boolean) => {
            if (!admittedAccount.isCurrent()) return;
            const admittedStore = accountDeliveries(admittedAccount);
            if (admittedStore.getState().has(key)) return;
            const next: Delivery = { status: 'waiting', occurrence: request, adoption: {
                plan, saved, displayText: t('session.planOutput.planTasksMessage'), localId, sessionId: request.sessionId, serverId: admittedAccount.scope.serverId, accountLifetime: admittedAccount,
            } };
            update(admittedStore, key, next);
            if (!waiting) send(admittedStore, key, next);
        },
    };
}
