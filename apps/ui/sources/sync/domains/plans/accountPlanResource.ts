import * as React from 'react';

import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { AccountPlanQuotaV1, AccountPlanResponseV1, DeploymentCredentialCustodyV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { log } from '@/log';
import { fetchAccountPlan } from '@/sync/api/account/apiAccountPlan';
import { captureActiveServerAccountScopeCurrentness, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot, subscribeActiveServer } from '@/sync/domains/server/serverRuntime';

/**
 * The one loader of `GET /v1/account/plan` (plan 01, consumed by plan 04).
 *
 * Demand-driven: it reads for the first consumer and again on a plan change hint while demand
 * remains, or on Check again. Native store startup also borrows this read to attach the store observer on eligible Homes. Last-known data is
 * kept per server, so reopening the page shows it at once while the fresh read runs, and a failed
 * read keeps it with an error status: a surface must never fall back to "Free" after a failure.
 * While a quota reader is mounted (the Plans page), every read also asks for this month's quota; launch
 * reads never do.
 */

export type AccountPlanStatus = 'idle' | 'loading' | 'ready' | 'error' | 'unavailable';

export type AccountPlanEntry = Readonly<{
    data: AccountPlanResponseV1 | null;
    status: AccountPlanStatus;
    deploymentCredentialCustody?: DeploymentCredentialCustodyV1;
    /** Epoch ms of the last successful read, exposed when a refresh fails. */
    readAtMs: number | null;
}>;

const IDLE_ENTRY: AccountPlanEntry = Object.freeze({ data: null, status: 'idle', readAtMs: null });

const entries = new Map<string, AccountPlanEntry>();
const lastSuccessfulReadAt = new Map<string, number>();
const demand = new Map<string, number>();
const quotaDemand = new Map<string, number>();
const inFlight = new Map<string, { controller: AbortController; promise: Promise<void> }>();
/** A hint that arrived while a read was in flight: the in-flight body may predate the change. */
const rereadAfterFlight = new Set<string>();
const listeners = new Set<() => void>();

function activeServerId(): string {
    return getActiveServerSnapshot().serverId;
}

function publish(serverId: string, next: AccountPlanEntry): void {
    const previous = entries.get(serverId) ?? IDLE_ENTRY;
    if (previous.data === next.data && previous.status === next.status && previous.readAtMs === next.readAtMs
        && previous.deploymentCredentialCustody === next.deploymentCredentialCustody) return;
    entries.set(serverId, next);
    for (const listener of listeners) listener();
}

/** The response is plain JSON parsed through one schema, so field order is stable. */
function samePlan(left: AccountPlanResponseV1 | null, right: AccountPlanResponseV1): boolean {
    return left !== null && (left === right || sameStrictJsonValue(left, right, { omitUndefinedObjectMembers: true }));
}

function load(serverId: string, rerunIfStarted = false): Promise<void> {
    const quota = (quotaDemand.get(serverId) ?? 0) > 0;
    const running = inFlight.get(serverId);
    if (running) {
        if (rerunIfStarted) rereadAfterFlight.add(serverId);
        return running.promise;
    }
    const current = entries.get(serverId) ?? IDLE_ENTRY;
    if (current.data === null && current.status !== 'loading') publish(serverId, { ...current, status: 'loading' });
    const controller = new AbortController();
    const account = captureActiveServerAccountScopeCurrentness();
    const retirement = account.onRetire(() => controller.abort());
    const isCurrent = () => !controller.signal.aborted && activeServerId() === serverId && account.isCurrent();
    const promise = (async () => {
        try {
            const result = await fetchAccountPlan(controller.signal, undefined, { includeQuota: quota });
            if (!isCurrent()) return;
            const previous = entries.get(serverId) ?? IDLE_ENTRY;
            if (result.kind === 'unavailable') {
                lastSuccessfulReadAt.delete(serverId);
                publish(serverId, { data: null, status: 'unavailable', readAtMs: null,
                    deploymentCredentialCustody: result.deploymentCredentialCustody });
                return;
            }
            // A read without the quota keeps the last quota while a quota reader is still open.
            const read = !quota && previous.data?.quota && (quotaDemand.get(serverId) ?? 0) > 0
                ? { ...result.plan, quota: previous.data.quota } : result.plan;
            const data = samePlan(previous.data, read) ? previous.data : read;
            lastSuccessfulReadAt.set(serverId, Date.now());
            publish(serverId, { data, status: 'ready', readAtMs: null });
        } catch (error) {
            if (!isCurrent()) return;
            const previous = entries.get(serverId) ?? IDLE_ENTRY;
            publish(serverId, { ...previous, status: 'error', readAtMs: lastSuccessfulReadAt.get(serverId) ?? null });
            log.log(`[plans] account plan read failed: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            retirement.dispose();
            if (inFlight.get(serverId)?.controller === controller) {
                inFlight.delete(serverId);
                const invalidated = rereadAfterFlight.delete(serverId);
                // A lean response only needs a follow-up when a quota reader is still present.
                const needsQuota = !quota && (quotaDemand.get(serverId) ?? 0) > 0;
                if ((invalidated || needsQuota) && activeServerId() === serverId && (demand.get(serverId) ?? 0) > 0) void load(serverId);
            }
        }
    })();
    inFlight.set(serverId, { controller, promise });
    return promise;
}

function adjust(counts: Map<string, number>, serverId: string, by: 1 | -1): number {
    const next = (counts.get(serverId) ?? 0) + by;
    if (next <= 0) counts.delete(serverId);
    else counts.set(serverId, next);
    return next;
}

/**
 * Registers one consumer; the first one reads. `quota` marks a reader of this month's quota: the
 * first one reads again when the last answer carries none. Returns the release function.
 */
export function retainAccountPlan(options: Readonly<{ quota?: boolean }> = {}): () => void {
    const serverId = activeServerId();
    const first = adjust(demand, serverId, 1) === 1;
    const firstQuota = options.quota === true && adjust(quotaDemand, serverId, 1) === 1;
    if (first || (firstQuota && !entries.get(serverId)?.data?.quota)) void load(serverId);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        adjust(demand, serverId, -1);
        if (options.quota === true) adjust(quotaDemand, serverId, -1);
    };
}

/** A plan change hint (push or change cursor): re-read only while someone is looking. */
export function invalidateAccountPlan(homeId?: string): void {
    const serverId = activeServerId();
    if (homeId !== undefined && !areServerProfileIdentifiersEquivalent(homeId, serverId)) return;
    if ((demand.get(serverId) ?? 0) > 0) void load(serverId, true);
}

/** Check again / Retry: the read-your-own-write path. */
export function refreshAccountPlan(): Promise<void> {
    return load(activeServerId());
}

/**
 * A read that must reflect the Home now (a new store purchase checks the plan's availability): the plan only when
 * a read sent after this call succeeded and no change hint queued a newer one, never the last-known data a failed
 * or unavailable read keeps on screen.
 */
export async function readCurrentAccountPlan(): Promise<AccountPlanResponseV1 | null> {
    const serverId = activeServerId();
    const sentBefore = inFlight.get(serverId);
    // Held demand makes a hint during these reads queue a reread even when no page is mounted.
    const release = retainAccountPlan();
    try {
        // A read already running may predate the call: let it settle, then read (or join a reread that began since).
        if (sentBefore) await sentBefore.promise;
        await load(serverId);
        // A hint during that read queued another; only the last one answers for now.
        for (let running = inFlight.get(serverId); running; running = inFlight.get(serverId)) await running.promise;
    } finally {
        release();
    }
    const entry = entries.get(serverId) ?? IDLE_ENTRY;
    return entry.status === 'ready' ? entry.data : null;
}

/** A successful reset can carry the Home's quota projection read after the grant committed. */
export async function publishAccountPlanAfterReset(account: ActiveServerAccountScopeLifetime,
    quota: AccountPlanQuotaV1 | undefined): Promise<void> {
    if (!account.isCurrent()) return;
    const serverId = activeServerId();
    const running = inFlight.get(serverId);
    inFlight.delete(serverId);
    running?.controller.abort();
    const invalidated = rereadAfterFlight.delete(serverId);
    const previous = entries.get(serverId) ?? IDLE_ENTRY;
    if (quota && previous.data) {
        const plan = { ...previous.data, quota };
        const data = samePlan(previous.data, plan) ? previous.data : plan;
        publish(serverId, { ...previous, data });
    } else {
        // Older Homes return only the receipt.
        await load(serverId);
        return;
    }
    if (invalidated && (demand.get(serverId) ?? 0) > 0) void load(serverId);
}

export function getAccountPlanEntry(): AccountPlanEntry {
    return entries.get(activeServerId()) ?? IDLE_ENTRY;
}

/** Retains the signed Plan until it publishes a matching fact or the owning Account retires. */
export async function waitForAccountPlan(
    account: ActiveServerAccountScopeLifetime,
    matches: (plan: AccountPlanResponseV1) => boolean,
): Promise<boolean> {
    const serverId = activeServerId();
    if (!account.isCurrent() || !areServerProfileIdentifiersEquivalent(account.scope.serverId, serverId)) return false;
    const hasMatch = () => {
        const entry = entries.get(serverId);
        return entry?.status === 'ready' && entry.data !== null && matches(entry.data);
    };
    if (hasMatch()) return true;

    const release = retainAccountPlan();
    let unsubscribe: (() => void) | undefined;
    let retirement: ReturnType<ActiveServerAccountScopeLifetime['onRetire']> | undefined;
    try {
        return await new Promise<boolean>(resolve => {
            const onPlan = () => { if (hasMatch()) resolve(true); };
            listeners.add(onPlan);
            unsubscribe = () => { listeners.delete(onPlan); };
            retirement = account.onRetire(() => resolve(false));
        });
    } finally {
        unsubscribe?.();
        retirement?.dispose();
        release();
    }
}

/** Drops account-owned data when a Home changes Accounts or all credentials are removed. */
export function retireAccountPlan(homeId?: string): void {
    const serverIds = new Set([...entries.keys(), ...inFlight.keys()]);
    let changed = false;
    for (const serverId of serverIds) {
        if (homeId !== undefined && !areServerProfileIdentifiersEquivalent(homeId, serverId)) continue;
        const running = inFlight.get(serverId);
        inFlight.delete(serverId);
        rereadAfterFlight.delete(serverId);
        lastSuccessfulReadAt.delete(serverId);
        running?.controller.abort();
        changed = entries.delete(serverId) || changed;
    }
    if (changed) for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    const releaseServer = subscribeActiveServer(listener);
    return () => {
        listeners.delete(listener);
        releaseServer();
    };
}

/**
 * Mounts demand for the plan read and selects one fact of it. A selector keeps a consumer of one
 * fact from re-rendering on another; it must return a stable value for equal input.
 */
export function useAccountPlan<T>(select: (entry: AccountPlanEntry) => T, options: Readonly<{ quota?: boolean; enabled?: boolean }> = {}): T {
    const serverId = React.useSyncExternalStore(subscribeActiveServer, activeServerId, activeServerId);
    const quota = options.quota === true;
    const enabled = options.enabled !== false;
    React.useEffect(() => (enabled ? retainAccountPlan({ quota }) : undefined), [serverId, quota, enabled]);
    const getSnapshot = React.useCallback(() => select(getAccountPlanEntry()), [select]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Selects without adding demand: for leaves under a surface that already retains the read. */
export function useAccountPlanValue<T>(select: (entry: AccountPlanEntry) => T): T {
    const getSnapshot = React.useCallback(() => select(getAccountPlanEntry()), [select]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function resetAccountPlanResourceForTests(): void {
    retireAccountPlan();
    demand.clear();
    quotaDemand.clear();
    listeners.clear();
}
