import * as React from 'react';

import type { HostedVoiceBalance } from '@happier-dev/protocol/voice/hostedVoice';
import { fetchHostedVoiceBalance, HostedVoiceBalanceRequestError } from '@/sync/api/voice/apiVoice';
import { resolveRuntimeFeatureDecisionOrThrow } from '@/sync/domains/features/featureDecisionInputs';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { retainDeep, retainShallow } from '@/sync/domains/state/structuralSharing';
import { createServerFetchForActiveServer } from '@/sync/http/client';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

export type HostedVoiceBalanceEntry = Readonly<{
    data: HostedVoiceBalance | null;
    status: 'idle' | 'loading' | 'ready' | 'unavailable' | 'error';
}>;

const IDLE: HostedVoiceBalanceEntry = Object.freeze({ data: null, status: 'idle' });
const UNAVAILABLE: HostedVoiceBalanceEntry = Object.freeze({ data: null, status: 'unavailable' });
// QA saw hub-to-Dictation balance reads about 1.3 seconds apart. Reuse a
// recent answer across a same-document handoff without a background refresh.
const BALANCE_ROUTE_HANDOFF_MS = 2_000;

type ActiveBalance = {
    account: ActiveServerAccountScopeLifetime;
    controller: AbortController;
    entry: HostedVoiceBalanceEntry;
    demand: number;
    inFlight: Promise<void> | null;
    invalidated: boolean;
    freshUntilMs: number;
};

let activeBalance: ActiveBalance | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

function publish(balance: ActiveBalance, entry: HostedVoiceBalanceEntry): void {
    const next = retainShallow(balance.entry, entry);
    if (next === balance.entry) return;
    balance.entry = next;
    for (const listener of listeners) listener();
}

function load(balance: ActiveBalance): Promise<void> {
    if (balance.inFlight) return balance.inFlight;
    const server = getAppliedActiveServerSnapshot();
    const signal = balance.controller.signal;
    const inFlight = Promise.resolve().then(async () => {
        if (balance.entry.status === 'idle') publish(balance, { data: null, status: 'loading' });
        while (balance.demand > 0 && balance.account.isCurrent()) {
            balance.invalidated = false;
            let entry: HostedVoiceBalanceEntry;
            try {
                const decision = await resolveRuntimeFeatureDecisionOrThrow({
                    featureId: 'voice.happierVoice',
                    serverId: balance.account.scope.serverId,
                    signal,
                });
                if (!balance.account.isCurrent() || balance.demand === 0) return;
                if (decision.state !== 'enabled') {
                    publish(balance, UNAVAILABLE);
                    return;
                }
                // Refreshes during feature discovery are included in this balance read.
                balance.invalidated = false;
                const request = createServerFetchForActiveServer(server);
                const data = await fetchHostedVoiceBalance(undefined, { signal, request });
                entry = { data: retainDeep(balance.entry.data ?? undefined, data), status: 'ready' };
            } catch (error) {
                entry = error instanceof HostedVoiceBalanceRequestError && (error.status === 401 || error.status === 404)
                    ? UNAVAILABLE : { data: balance.entry.data, status: 'error' };
            }
            if (!balance.account.isCurrent()) return;
            // A settlement or checkout may have happened after the in-flight response was produced.
            if (balance.invalidated) continue;
            balance.freshUntilMs = entry.status === 'ready' ? Date.now() + BALANCE_ROUTE_HANDOFF_MS : 0;
            publish(balance, entry);
            return;
        }
    }).finally(() => { balance.inFlight = null; });
    balance.inFlight = inFlight;
    return inFlight;
}

function retain(account: ActiveServerAccountScopeLifetime): () => void {
    if (!account.isCurrent()) return () => {};
    if (activeBalance?.account !== account) {
        const balance: ActiveBalance = {
            account, controller: new AbortController(), entry: IDLE, demand: 0, inFlight: null, invalidated: false, freshUntilMs: 0,
        };
        activeBalance = balance;
        account.onRetire(() => {
            if (activeBalance === balance) activeBalance = null;
            balance.controller.abort();
        });
    }
    const balance = activeBalance;
    balance.demand += 1;
    if (balance.demand === 1 && Date.now() >= balance.freshUntilMs) void load(balance);
    return () => { balance.demand -= 1; };
}

/** Re-read after a checkout or on Retry. Coalesces invalidations during an older read. */
export function refreshHostedVoiceBalance(account?: ActiveServerAccountScopeLifetime | null): Promise<void> {
    const balance = activeBalance;
    if (!balance || (account !== undefined && balance.account !== account) || !balance.account.isCurrent()) {
        return Promise.resolve();
    }
    balance.freshUntilMs = 0;
    balance.invalidated = true;
    return balance.demand > 0 ? load(balance) : Promise.resolve();
}

/** An explicit balance read also works without a mounted Voice surface. */
export async function readRefreshedHostedVoiceBalance(account: ActiveServerAccountScopeLifetime): Promise<HostedVoiceBalanceEntry> {
    const release = retain(account);
    try {
        await refreshHostedVoiceBalance(account);
        return activeBalance?.account === account ? activeBalance.entry : UNAVAILABLE;
    } finally {
        release();
    }
}

/** Settlement callers can pass the Account lifetime they captured when starting Voice. */
export function invalidateHostedVoiceBalance(account?: ActiveServerAccountScopeLifetime | null): void {
    void refreshHostedVoiceBalance(account);
}

const unsubscribe = () => () => {};

/** Only presented Voice surfaces retain the shared read. A selector should return a stable value. */
export function useHostedVoiceBalance<T>(select: (entry: HostedVoiceBalanceEntry) => T, enabled = true): T {
    const account = useActiveServerAccountScopeLifetime(enabled);
    React.useEffect(() => account ? retain(account) : undefined, [account]);
    const getSnapshot = React.useCallback(() => select(account
        ? (activeBalance?.account === account ? activeBalance.entry : IDLE)
        : (enabled ? UNAVAILABLE : IDLE)), [account, enabled, select]);
    return React.useSyncExternalStore(account ? subscribe : unsubscribe, getSnapshot, getSnapshot);
}
