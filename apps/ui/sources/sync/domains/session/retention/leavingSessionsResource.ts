import * as React from 'react';
import { ALWAYS_ACTIVE, useActiveGatedExternalStore, type ActiveSignal } from '@/utils/react/activeGatedExternalStore';

import { log } from '@/log';
import { getCachedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import type { ServerFeaturesRuntimeSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import {
    compareLeavingSessions,
    fetchAllSessionLeavingPages,
    fetchSessionLeavingPage,
    type SessionLeavingPage,
    type SessionLeavingRow,
    type SessionLeavingRule,
} from '@/sync/api/session/apiSessionLeaving';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot, subscribeActiveServer } from '@/sync/domains/server/serverRuntime';
import { captureActiveServerAccountScopeCurrentness, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { isRuntimeActive, subscribeToRuntimeActiveChange } from '@/utils/runtime/isRuntimeActive';

/**
 * The session list's shared loader for the first page of `GET /v2/sessions/leaving`.
 *
 * The Session list and Account Storage share the first page. A consumer reads on first demand
 * and on a foreground transition. A warm reopen reuses the settled page for the same
 * observed retention policy. Without demand, a foreground transition retires the page without reading again.
 * The Keep stack reads the complete batch separately. A pin made after the read does not
 * re-read: consumers drop pinned sessions locally (see `useLeavingSessionsView`), so a Keep is one
 * pin write and nothing else. A session crossing into the window is seen at the next foreground.
 *
 * The Home publishes each deadline after applying the shared retention rule.
 */

export function readLeavingSessionPolicy(snapshot: ServerFeaturesRuntimeSnapshot | null) {
    const policy = snapshot?.status === 'ready' ? snapshot.features.capabilities.server.retention : undefined;
    if (!policy?.enabled || policy.sessions.mode === 'keep_forever'
        || policy.startsAt === undefined || policy.noticeDays === undefined) return null;
    return { startsAt: policy.startsAt, noticeDays: policy.noticeDays, sessions: policy.sessions };
}

export function leavingSessionPolicyKey(policy: ReturnType<typeof readLeavingSessionPolicy>): string | null {
    return policy && JSON.stringify([policy.startsAt, policy.noticeDays, policy.sessions]);
}

function cachedPolicyKey(serverId: string): string | null | undefined {
    const snapshot = getCachedServerFeaturesSnapshot({ serverId });
    return snapshot?.status === "ready" ? leavingSessionPolicyKey(readLeavingSessionPolicy(snapshot)) : undefined;
}

export type LeavingSession = Readonly<SessionLeavingRow>;

export type LeavingSessionsData = Readonly<{
    rule: SessionLeavingRule;
    /** Server-side count of leaving sessions; the page may hold fewer when it exceeds the route's page. */
    count: number;
    newestLeavesAt: number | null;
    batchId?: string | null;
    /** Soonest first. */
    sessions: readonly LeavingSession[];
    leavesAtById: ReadonlyMap<string, number>;
}>;

export type LeavingSessionsStatus = 'idle' | 'loading' | 'ready' | 'off' | 'error';

export type LeavingSessionsEntry = Readonly<{
    serverId: string;
    status: LeavingSessionsStatus;
    data: LeavingSessionsData | null;
}>;

type CachedEntry = LeavingSessionsEntry & Readonly<{ policyKey: string }>;
const entries = new Map<string, CachedEntry>();
const demand = new Map<string, number>();
const inFlight = new Map<string, { controller: AbortController; promise: Promise<void>; policyKey: string }>();
const listeners = new Set<() => void>();
let stopForegroundListener: (() => void) | null = null;
let wasRuntimeActive = true;

function activeServerId(): string {
    return getActiveServerSnapshot().serverId;
}

const idleEntries = new Map<string, LeavingSessionsEntry>();

/** One idle object per server, so a snapshot read before the first load stays referentially stable. */
function idleEntry(serverId: string): LeavingSessionsEntry {
    let entry = idleEntries.get(serverId);
    if (!entry) {
        entry = Object.freeze({ serverId, status: 'idle' as const, data: null });
        idleEntries.set(serverId, entry);
    }
    return entry;
}

function publish(serverId: string, next: CachedEntry): void {
    const previous = entries.get(serverId);
    if (previous && previous.status === next.status && previous.data === next.data && previous.policyKey === next.policyKey) return;
    entries.set(serverId, next);
    for (const listener of listeners) listener();
}

function toData(page: SessionLeavingPage): LeavingSessionsData {
    const sessions = [...page.sessions].sort(compareLeavingSessions);
    return {
        rule: page.rule,
        count: page.count,
        newestLeavesAt: page.newestLeavesAt,
        batchId: page.batchId,
        sessions,
        leavesAtById: new Map(sessions.map((session) => [session.id, session.leavesAt])),
    };
}

/** A re-read with the same facts keeps the previous object, so no consumer re-renders. */
function sameData(left: LeavingSessionsData | null, right: LeavingSessionsData): boolean {
    if (!left) return false;
    if (left.count !== right.count || left.newestLeavesAt !== right.newestLeavesAt || left.batchId !== right.batchId) return false;
    if (left.rule.retentionDays !== right.rule.retentionDays
        || left.rule.noticeDays !== right.rule.noticeDays
        || left.rule.floorAt !== right.rule.floorAt) return false;
    if (left.sessions.length !== right.sessions.length) return false;
    return left.sessions.every((session, index) => (
        session.id === right.sessions[index]!.id && session.leavesAt === right.sessions[index]!.leavesAt
        && session.archivedAt === right.sessions[index]!.archivedAt
    ));
}

function load(serverId: string, policyKey = cachedPolicyKey(serverId)): Promise<void> {
    if (policyKey === undefined) return Promise.resolve();
    const running = inFlight.get(serverId);
    if (running && running.policyKey === policyKey) return running.promise;
    if (running) {
        inFlight.delete(serverId);
        running.controller.abort();
    }
    if (policyKey === null) {
        if (entries.has(serverId)) retireEntries(id => id === serverId);
        return Promise.resolve();
    }
    const current = entries.get(serverId) ?? idleEntry(serverId);
    if (current.data === null && current.status !== 'loading') publish(serverId, { ...current, policyKey, status: 'loading' });
    const controller = new AbortController();
    const account = captureActiveServerAccountScopeCurrentness();
    const retirement = account.onRetire(() => controller.abort());
    const isCurrent = () => !controller.signal.aborted && activeServerId() === serverId && account.isCurrent();
    const promise = (async () => {
        try {
            const result = await fetchSessionLeavingPage(controller.signal);
            if (!isCurrent()) return;
            const previous = entries.get(serverId) ?? idleEntry(serverId);
            if (result.kind === 'off') {
                publish(serverId, { serverId, policyKey, status: 'off', data: null });
                return;
            }
            const next = toData(result.page);
            publish(serverId, { serverId, policyKey, status: 'ready', data: sameData(previous.data, next) ? previous.data : next });
        } catch {
            if (!isCurrent()) return;
            const previous = entries.get(serverId) ?? idleEntry(serverId);
            // Retain the successful snapshot for comparison on Retry.
            publish(serverId, { ...previous, policyKey, status: 'error' });
            log.log('[retention] leaving sessions read failed');
        } finally {
            retirement.dispose();
            if (inFlight.get(serverId)?.controller === controller) inFlight.delete(serverId);
        }
    })();
    inFlight.set(serverId, { controller, promise, policyKey });
    return promise;
}

function handleRuntimeActiveChange(): void {
    const active = isRuntimeActive();
    const cameToForeground = active && !wasRuntimeActive;
    wasRuntimeActive = active;
    if (!cameToForeground) return;
    const serverId = activeServerId();
    const hasDemand = demand.has(serverId);
    retireEntries(id => id !== serverId || !hasDemand);
    if (hasDemand) void load(serverId);
}

function stopForegroundListenerIfUnused(): void {
    // The existing listener also expires a settled result when no view is holding demand.
    if (demand.size > 0 || entries.size > 0) return;
    stopForegroundListener?.();
    stopForegroundListener = null;
}

/** Registers one mounted consumer and returns its release. */
export function retainLeavingSessions(policyKey = cachedPolicyKey(activeServerId())): () => void {
    const serverId = activeServerId();
    if (policyKey == null) {
        if (policyKey === null) void load(serverId, null);
        return () => {};
    }
    const count = demand.get(serverId) ?? 0;
    demand.set(serverId, count + 1);
    if (!stopForegroundListener) {
        wasRuntimeActive = isRuntimeActive();
        stopForegroundListener = subscribeToRuntimeActiveChange(handleRuntimeActiveChange);
    }
    const entry = entries.get(serverId);
    const observedPolicy = inFlight.get(serverId)?.policyKey ?? entry?.policyKey ?? null;
    const settled = entry?.status === 'ready' || entry?.status === 'off';
    if (observedPolicy !== policyKey || (count === 0 && !settled)) void load(serverId, policyKey);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const remaining = (demand.get(serverId) ?? 1) - 1;
        if (remaining <= 0) demand.delete(serverId);
        else demand.set(serverId, remaining);
        stopForegroundListenerIfUnused();
    };
}

/** Re-read the passive page without changing its demand. */
export function refreshLeavingSessions(): Promise<void> {
    return load(activeServerId());
}

/**
 * A plan change can move every date on the page. An open list is read again, past a read the change may have
 * overtaken; without one the page is dropped, and the next look reads it.
 */
export function invalidateLeavingSessions(): void {
    const serverId = activeServerId();
    if (!demand.has(serverId)) {
        retireEntries(id => id === serverId);
        return;
    }
    const running = inFlight.get(serverId);
    inFlight.delete(serverId);
    running?.controller.abort();
    void load(serverId);
}

export async function readLeavingSessionsForReview(controller: AbortController): Promise<Readonly<{
    serverId: string;
    accountId: string;
    data: LeavingSessionsData | null;
}>> {
    const serverId = activeServerId();
    const scope = getActiveServerAccountScope();
    if (!scope) throw new Error('Leaving Session review requires a connected Account');
    const account = captureActiveServerAccountScopeCurrentness();
    const retirement = account.onRetire(() => controller.abort());
    try {
        const result = await fetchAllSessionLeavingPages({
            signal: controller.signal,
            assertScope: () => {
                if (activeServerId() !== serverId || !account.isCurrent()) controller.abort();
                controller.signal.throwIfAborted();
            },
        });
        return { serverId, accountId: scope.accountId, data: result.kind === 'page' ? toData(result.page) : null };
    } finally {
        retirement.dispose();
    }
}

export function getLeavingSessionsEntry(): LeavingSessionsEntry {
    const serverId = activeServerId();
    return entries.get(serverId) ?? idleEntry(serverId);
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    const releaseServer = subscribeActiveServer(listener);
    return () => {
        listeners.delete(listener);
        releaseServer();
    };
}

function retireEntries(matches: (serverId: string) => boolean): void {
    const knownServerIds = new Set([...entries.keys(), ...inFlight.keys(), ...idleEntries.keys()]);
    let changed = false;
    for (const serverId of knownServerIds) {
        if (!matches(serverId)) continue;
        const running = inFlight.get(serverId);
        inFlight.delete(serverId);
        running?.controller.abort();
        idleEntries.delete(serverId);
        changed = entries.delete(serverId) || changed;
    }
    stopForegroundListenerIfUnused();
    if (changed) for (const listener of listeners) listener();
}

/** Retire account-owned notice data when a Home changes Accounts or credentials are removed. */
export function retireLeavingSessions(homeId?: string): void {
    retireEntries(serverId => homeId === undefined || areServerProfileIdentifiersEquivalent(homeId, serverId));
}

/** Selects without adding demand: for leaves under a surface that already retains the read. */
export function useLeavingSessionsValue<T>(select: (entry: LeavingSessionsEntry) => T, gate: ActiveSignal = ALWAYS_ACTIVE): T {
    const getSnapshot = React.useCallback(() => select(getLeavingSessionsEntry()), [select]);
    return useActiveGatedExternalStore(gate, subscribe, getSnapshot);
}

export function resetLeavingSessionsResourceForTests(): void {
    retireLeavingSessions();
    idleEntries.clear();
    demand.clear();
    listeners.clear();
    stopForegroundListener?.();
    stopForegroundListener = null;
    wasRuntimeActive = true;
}
