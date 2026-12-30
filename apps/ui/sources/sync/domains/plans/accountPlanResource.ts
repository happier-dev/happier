import * as React from 'react';

import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { AccountPlanQuotaV1, AccountPlanResponseV1, DeploymentCredentialCustodyV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { log } from '@/log';
import { fetchAccountPlan } from '@/sync/api/account/apiAccountPlan';
import { captureActiveServerAccountScopeCurrentness, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { serverFetch } from '@/sync/http/client';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot, subscribeActiveServer } from '@/sync/domains/server/serverRuntime';
import { invalidateLeavingSessions } from '@/sync/domains/session/retention/leavingSessionsResource';
import { invalidateHostedVoiceBalance } from '@/sync/domains/voice/hostedVoiceBalanceResource';
import { createServerRequestWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

/**
 * The one loader of `GET /v1/account/plan` (plan 01, consumed by plan 04).
 *
 * Demand-driven: it reads for the first consumer and again on a plan change hint while demand
 * remains, or on Check again. Native store startup also borrows this read to attach the store observer on eligible Homes. Last-known data is
 * kept per server, so reopening the page shows it at once while the fresh read runs, and a failed
 * read keeps it with an error status: a surface must never fall back to "Free" after a failure.
 * While a quota reader is mounted (the Plans page), every read also asks for this month's quota; launch
 * reads never do.
 *
 * A consumer reads the focused Home's plan unless it names a Home: a surface for another Home reads that Home's own
 * plan through its server-scoped request (one entry per Home), never the focused Home's. Plan change hints and Check
 * again follow the focused Home; another Home's plan is read when a consumer mounts.
 */

export type AccountPlanStatus = 'idle' | 'loading' | 'ready' | 'error' | 'unavailable';

export type AccountPlanEntry = Readonly<{
    data: AccountPlanResponseV1 | null;
    status: AccountPlanStatus;
    deploymentCredentialCustody?: DeploymentCredentialCustodyV1;
    privateBrokerConfigured?: boolean;
    /** Availability from the last Home answer, including compatibility with older Homes. */
    privateBrokerAvailable?: boolean;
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
/** How often a Home's plan was retired: a surface for a Home it does not focus reads that Home again after one. */
const retirements = new Map<string, number>();

function activeServerId(): string {
    return getActiveServerSnapshot().serverId;
}

/** The Home an entry belongs to: the focused Home unless a Home is named (an alias of the focused Home is the focused Home). */
function planHome(serverId?: string): string {
    const focused = activeServerId();
    if (serverId === undefined || areServerProfileIdentifiersEquivalent(serverId, focused)) return focused;
    return resolveServerProfileScopeIdForIdentifier(serverId) || serverId;
}

function publish(serverId: string, next: AccountPlanEntry): void {
    const previous = entries.get(serverId) ?? IDLE_ENTRY;
    if (previous.data === next.data && previous.status === next.status && previous.readAtMs === next.readAtMs
        && previous.deploymentCredentialCustody === next.deploymentCredentialCustody
        && previous.privateBrokerConfigured === next.privateBrokerConfigured
        && previous.privateBrokerAvailable === next.privateBrokerAvailable) return;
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
    // The focused Home reads under the Account in focus, which retires it. Any other Home is read through its own
    // server-scoped request, and `retireAccountPlan` ends it when that Home's credentials go.
    const focused = serverId === activeServerId();
    const account = focused ? captureActiveServerAccountScopeCurrentness() : null;
    const retirement = account?.onRetire(() => controller.abort());
    const isCurrent = () => !controller.signal.aborted && (account === null || activeServerId() === serverId && account.isCurrent());
    // `preferScoped`: right after a switch starts, the selected Home is not yet the connected one, so the focused transport can be another Home's.
    const request = focused ? undefined : createServerRequestWithServerScope({
        serverId, preferScoped: true, activeRequest: (path, init, options) => serverFetch(path, init, options),
    });
    const promise = (async () => {
        try {
            const result = await fetchAccountPlan(controller.signal, request, { includeQuota: quota });
            if (!isCurrent()) return;
            const previous = entries.get(serverId) ?? IDLE_ENTRY;
            // Older Homes answered without the offer. Only a response confirms that case.
            const privateBrokerAvailable = (result.kind === 'unavailable'
                ? result.privateBrokerConfigured : result.plan.offers?.privateBrokerConfigured) ?? true;
            if (result.kind === 'unavailable') {
                lastSuccessfulReadAt.delete(serverId);
                publish(serverId, { data: null, status: 'unavailable', readAtMs: null,
                    deploymentCredentialCustody: result.deploymentCredentialCustody, privateBrokerConfigured: result.privateBrokerConfigured,
                    privateBrokerAvailable });
                return;
            }
            // A read without the quota keeps the last quota while a quota reader is still open.
            const read = !quota && previous.data?.quota && (quotaDemand.get(serverId) ?? 0) > 0
                ? { ...result.plan, quota: previous.data.quota } : result.plan;
            const data = samePlan(previous.data, read) ? previous.data : read;
            lastSuccessfulReadAt.set(serverId, Date.now());
            publish(serverId, { data, status: 'ready', readAtMs: null, privateBrokerAvailable });
        } catch (error) {
            if (!isCurrent()) return;
            const previous = entries.get(serverId) ?? IDLE_ENTRY;
            publish(serverId, { ...previous, status: 'error', readAtMs: lastSuccessfulReadAt.get(serverId) ?? null });
            log.log(`[plans] account plan read failed: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            retirement?.dispose();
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
 * Registers one consumer; the first one reads, and so does one that finds the Home's plan retired (the sync
 * reset drops it under a reader that stays mounted, so a later reader is no longer the first). `quota` marks a reader of
 * this month's quota: the first one reads again when the last answer carries none. Returns the release function.
 */
export function retainAccountPlan(options: Readonly<{ quota?: boolean; serverId?: string }> = {}): () => void {
    const serverId = planHome(options.serverId);
    const first = adjust(demand, serverId, 1) === 1;
    const firstQuota = options.quota === true && adjust(quotaDemand, serverId, 1) === 1;
    if (first || !entries.has(serverId) || (firstQuota && !entries.get(serverId)?.data?.quota)) void load(serverId);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        adjust(demand, serverId, -1);
        if (options.quota === true) adjust(quotaDemand, serverId, -1);
    };
}

/**
 * A plan change hint (push or change cursor): re-read only while someone is looking. The Home sends the same hint when
 * it credits a Voice Pack, so a shown Voice balance is read again too. How long history stays follows the plan, so
 * the list of leaving Sessions is read again as well.
 */
export function invalidateAccountPlan(homeId?: string): void {
    const serverId = activeServerId();
    if (homeId !== undefined && !areServerProfileIdentifiersEquivalent(homeId, serverId)) return;
    if ((demand.get(serverId) ?? 0) > 0) void load(serverId, true);
    invalidateHostedVoiceBalance();
    invalidateLeavingSessions();
}

/** Reads the focused Home's plan, or joins the read already running: for a caller that only needs an answer, not one newer than a write. */
export function loadAccountPlan(): Promise<void> {
    return load(activeServerId());
}

/** Check again / Retry: the read-your-own-write path. A read already running may predate the write, so it settles first. */
export async function refreshAccountPlan(options: Readonly<{ serverId?: string }> = {}): Promise<void> {
    const serverId = planHome(options.serverId);
    const sentBefore = inFlight.get(serverId);
    if (sentBefore) await sentBefore.promise;
    // Another Home came into focus meanwhile: it reads its own plan.
    if (options.serverId !== undefined || activeServerId() === serverId) await load(serverId);
}

/**
 * A read that must reflect the Home now (a new store purchase checks the plan's availability): the plan only when
 * a read sent after this call succeeded and no change hint queued a newer one, never the last-known data a failed
 * or unavailable read keeps on screen.
 */
export async function readCurrentAccountPlan(): Promise<AccountPlanResponseV1 | null> {
    const serverId = activeServerId();
    const refreshed = refreshAccountPlan();
    // Held demand makes a hint during these reads queue a reread even when no page is mounted.
    const release = retainAccountPlan();
    try {
        await refreshed;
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
        if (entries.delete(serverId)) {
            retirements.set(serverId, (retirements.get(serverId) ?? 0) + 1);
            changed = true;
        }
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
 * fact from re-rendering on another; it must return a stable value for equal input. `serverId` names the Home whose
 * plan is read; without it, the focused Home's.
 */
export function useAccountPlan<T>(select: (entry: AccountPlanEntry) => T, options: Readonly<{ quota?: boolean; enabled?: boolean; serverId?: string }> = {}): T {
    const focusedServerId = React.useSyncExternalStore(subscribeActiveServer, activeServerId, activeServerId);
    const quota = options.quota === true;
    const enabled = options.enabled !== false;
    // Which Home is named depends on which is focused (an alias of it is it), so the focus is a dependency.
    const home = React.useMemo(() => planHome(options.serverId), [options.serverId, focusedServerId]);
    // Leaving a Home retires its plan (the sync reset), though a surface for that Home still wants it: read it again.
    const named = options.serverId !== undefined;
    const retired = React.useSyncExternalStore(subscribe, () => (named ? retirements.get(home) ?? 0 : 0), () => 0);
    React.useEffect(() => (enabled ? retainAccountPlan({ quota, serverId: home }) : undefined), [home, quota, enabled, retired]);
    const getSnapshot = React.useCallback(() => select(entries.get(home) ?? IDLE_ENTRY), [select, home]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const readPrivateBrokerConfigured = (entry: AccountPlanEntry) => entry.data?.offers?.privateBrokerConfigured ?? entry.privateBrokerConfigured;

const selectPrivateBrokerAvailable = (entry: AccountPlanEntry): boolean => entry.privateBrokerAvailable === true;

export function usePrivateBrokerAvailable(serverId: string | undefined, enabled: boolean): boolean {
    return useAccountPlan(selectPrivateBrokerAvailable, { serverId, enabled });
}

const selectPrivateBrokerConfigured = (entry: AccountPlanEntry): boolean => readPrivateBrokerConfigured(entry) === true;

/** True only once the Home said that it has a private Broker. */
export function usePrivateBrokerConfigured(serverId: string | undefined, enabled: boolean): boolean {
    return useAccountPlan(selectPrivateBrokerConfigured, { serverId, enabled });
}

/** Selects without adding demand: for leaves under a surface that already retains the read. */
export function useAccountPlanValue<T>(select: (entry: AccountPlanEntry) => T): T {
    const getSnapshot = React.useCallback(() => select(getAccountPlanEntry()), [select]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function resetAccountPlanResourceForTests(): void {
    retireAccountPlan();
    retirements.clear();
    demand.clear();
    quotaDemand.clear();
    listeners.clear();
}
