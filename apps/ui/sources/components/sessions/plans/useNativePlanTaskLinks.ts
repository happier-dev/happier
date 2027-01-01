import * as React from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';
import { matchesPendingRequestOccurrence, type PendingRequestOccurrence } from '@happier-dev/session-core/pending';
import type { ToolCall } from '@happier-dev/session-core/messages';

import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { sendConfirmedPlanAdoption, type PlanAdoption } from './sendPlanAdoption';
import type { PlanSubmission } from './usePlanStart';
import type { PlanTaskSaveOffer, PrepareOfferStart } from './usePlanTaskSave';

type Submit = () => Promise<unknown>;
type OfferAnswer = Readonly<{
    responseId: string;
    retry: () => Promise<PlanSubmission>;
    start?: Readonly<{ taskSave: PlanTaskSaveOffer; submit: (prepare: PrepareOfferStart) => Promise<void> }>;
}>;
type PendingDelivery = Readonly<{
    occurrence?: PendingRequestOccurrence;
    offerAnswer?: OfferAnswer;
    submit: Submit;
}> & (
    | Readonly<{ status: 'waiting' | 'sending' }>
    | Readonly<{ status: 'failed'; error: unknown }>
);
type Delivery = PendingDelivery | Readonly<{ status: 'complete'; taskSave: PlanTaskSaveOffer }>;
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

function send(account: ServerAccountScopeLifetime, store: StoreApi<Deliveries>, key: string, delivery: PendingDelivery, submit = delivery.submit) {
    if (store.getState().get(key) !== delivery || !account.isCurrent()) return;
    const sending: PendingDelivery = { ...delivery, status: 'sending' };
    update(store, key, sending);
    void submit().then(() => {
        if (store.getState().get(key) !== sending) return;
        const taskSave = sending.offerAnswer?.start?.taskSave;
        update(store, key, taskSave ? { status: 'complete', taskSave } : undefined);
    }, error => {
        if (store.getState().get(key) === sending) update(store, key, { ...sending, status: 'failed', error });
    });
}

export function usePlanInputDelivery(account: ServerAccountScopeLifetime | null, sessionId: string, localId: string) {
    const key = JSON.stringify([sessionId, localId]);
    const store = account ? accountDeliveries(account) : empty;
    const delivery = useStore(store, entries => entries.get(key));
    function taskSaveOf(entry: Delivery | undefined) {
        return entry?.status === 'complete' ? entry.taskSave : entry?.offerAnswer?.start?.taskSave;
    }
    const taskSave = taskSaveOf(delivery);
    useStore(store, entries => taskSaveOf(entries.get(key))?.presented);
    const refreshTaskSave = React.useCallback((offer: PlanTaskSaveOffer) => {
        if (taskSaveOf(store.getState().get(key)) !== offer) return false;
        store.setState(entries => new Map(entries), true);
        return true;
    }, [key, store]);
    const sendWaiting = React.useCallback((waiting: PendingDelivery, approved: boolean) => {
        if (!account || store.getState().get(key) !== waiting) return;
        if (approved) send(account, store, key, waiting);
        else update(store, key);
    }, [account, key, store]);
    const stage = (
        admittedAccount: ServerAccountScopeLifetime,
        submit: Submit,
        waitingFor: Pick<PendingDelivery, 'occurrence' | 'offerAnswer'>,
    ) => {
        if (!admittedAccount.isCurrent()) return null;
        const admittedStore = accountDeliveries(admittedAccount);
        if (admittedStore.getState().has(key)) return null;
        const next: PendingDelivery = { status: 'waiting', submit, ...waitingFor };
        update(admittedStore, key, next);
        return (approved: boolean) => {
            if (admittedStore.getState().get(key) !== next) return;
            if (approved) send(admittedAccount, admittedStore, key, next);
            else update(admittedStore, key);
        };
    };
    return {
        delivery, sendWaiting, stage, taskSave, refreshTaskSave,
        retry: account && delivery?.status === 'failed' ? () => send(account, store, key, delivery) : undefined,
        retryOfferStart: (prepare: PrepareOfferStart) => {
            if (!account || delivery?.status !== 'failed' || !delivery.offerAnswer?.start) return;
            const { submit } = delivery.offerAnswer.start;
            send(account, store, key, delivery, () => submit(prepare));
        },
        deliver: (admittedAccount: ServerAccountScopeLifetime, submit: Submit, pendingRequest?: PendingRequestOccurrence) => {
            const settle = stage(admittedAccount, submit, { occurrence: pendingRequest });
            if (!pendingRequest) settle?.(true);
        },
    };
}

export function useNativePlanTaskLinks(
    account: ServerAccountScopeLifetime | null,
    request: PendingRequestOccurrence & { sessionId: string },
    answer: Readonly<{ status: NonNullable<ToolCall['permission']>['status']; occurrence: PendingRequestOccurrence }> | null,
) {
    const source = useSessionTranscriptSource();
    // The native request id is the Start version. The Home deduplicates this localId in the same Session.
    const localId = `plan-native-start:${request.requestId}`;
    const { delivery, sendWaiting, deliver, retry } = usePlanInputDelivery(account, request.sessionId, localId);
    const completion = answer && (!delivery || delivery.status === 'complete' || !delivery.occurrence
        || matchesPendingRequestOccurrence(delivery.occurrence, answer.occurrence)) ? answer.status : null;
    React.useEffect(() => {
        if (delivery?.status === 'waiting' && completion) sendWaiting(delivery, completion === 'approved');
    }, [completion, delivery, sendWaiting]);

    return {
        approved: completion === 'approved' || delivery?.status === 'sending' || delivery?.status === 'failed',
        retry: source.kind === 'app' && retry && delivery?.status === 'failed'
            ? { onSendAgain: retry, error: delivery.error } : undefined,
        deliver: (start: Pick<PlanAdoption, 'plan' | 'saved' | 'included'>, admittedAccount: ServerAccountScopeLifetime, waiting: boolean) => {
            deliver(admittedAccount, () => sendConfirmedPlanAdoption({
                ...start, displayText: t('session.planOutput.planTasksMessage'), localId, sessionId: request.sessionId, serverId: admittedAccount.scope.serverId, accountLifetime: admittedAccount,
                ...(start.included ? { requestedAction: { v: 1, kind: 'steer_if_active' } } : {}),
            }), waiting ? request : undefined);
        },
    };
}
