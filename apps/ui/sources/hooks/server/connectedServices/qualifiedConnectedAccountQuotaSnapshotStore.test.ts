import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetQualifiedConnectedAccountQuotaSnapshotStore } from '@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore';
import { createQualifiedQuotaTestHarness, quotaTestProviderUsageResponse, quotaTestProviderUsageSnapshot, quotaTestResponse } from './qualifiedConnectedAccountQuotaTestHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { buildProviderAccountUsageMaterialChangesV1 } from '@happier-dev/protocol/changes/providerAccountUsage';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import type { QualifiedConnectedAccountQuotaSnapshotV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import {
    resolveConnectedServiceSettingsErrorMessage,
} from '@/components/settings/connectedServices/connectedServiceSettingsErrors';
import { t } from '@/text';

const {
    getQuotaMock,
    snapshotFixture,
    runtime,
} = vi.hoisted(() => ({
    getQuotaMock: vi.fn(),
    snapshotFixture: vi.fn(),
    runtime: { active: true, listeners: new Set<() => void>() },
}));

// Runtime visibility is an environment boundary; keep the reader/store real.
vi.mock('@/utils/runtime/isRuntimeActive', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/runtime/isRuntimeActive')>(),
    isRuntimeActive: () => runtime.active,
    subscribeToRuntimeActiveChange: (listener: () => void) => {
        runtime.listeners.add(listener);
        return () => runtime.listeners.delete(listener);
    },
}));

function setRuntimeActive(active: boolean): void {
    runtime.active = active;
    for (const listener of [...runtime.listeners]) listener();
}

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
installDisconnectedServerSocketBoundary();

let boundary: Awaited<ReturnType<typeof createQualifiedQuotaTestHarness>>;
function installQuotaReadBoundary(): void {
    // Control HTTP only; the real API, scope admission and ciphertext parser stay live.
    boundary.read.mockImplementation(async requestedRef => {
        const response = await getQuotaMock(requestedRef);
        if (response instanceof Response) return response;
        if (!response) return Response.json({ error: 'connect_quotas_not_found' }, { status: 404 });
        const snapshot = { ...snapshotFixture({ response }), activeAccountId: 'provider-work' };
        return Response.json(quotaTestResponse(snapshot, response.metadata?.status ?? 'ok', response.metadata?.refreshRequestedAt));
    });
}
const ref = {
    service: {
        pluginId: 'happier.agent.claude',
        localId: 'anthropic',
    },
    accountId: 'work',
};
const sourceResolution = { recordId: 'pau-record' };

function buildContext(serverId: string, generation: number) {
    const current = getActiveServerSnapshot();
    if (serverId === 'server-a' && generation === 1) return boundary.context(ref);
    return {
        credentials: boundary.account.credentials,
        credentialScope: `${serverId}\u0000credentials`,
        ref,
        serverBasis: {
            serverId: serverId === 'server-a' ? current.serverId : serverId,
            generation: serverId === 'server-a' && generation === 1 ? current.generation : generation,
        },
    };
}

/** Selecting the same healthy Home again keeps its generation (6cc1f1de730); only another Home advances it. */
function switchedHomeHarness() {
    return createQualifiedQuotaTestHarness({ serverUrl: 'https://qualified-quota-switched-home.test',
        serverIdentityId: 'srv_qualified_quota_switched_home' });
}

async function flushAsyncTurns(turns = 8): Promise<void> {
    await flushHookEffects({ cycles: turns, turns });
}

describe('qualifiedConnectedAccountQuotaSnapshotStore', () => {
    it('opens simultaneous cold quota snapshots through one v4 batch', async () => {
        await boundary.dispose();
        const refs = [ref, { ...ref, accountId: 'other' }];
        const batches: unknown[] = [];
        const home = await createQualifiedQuotaTestHarness({ serverUrl: 'https://qualified-quota-batch-fixture.test',
            serverIdentityId: 'srv_qualified_quota_batch_fixture', request: async (url, init) => {
            if (new URL(String(url)).pathname !== PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH) return null;
            batches.push(JSON.parse(String(init?.body)));
            const frames = refs.map((selected, index) => ({ index, kind: 'quota', value: { status: 200,
                body: quotaTestResponse({ v: 1, ref: selected, activeAccountId: 'provider-work', fetchedAt: 12 + index,
                    staleAfterMs: 60_000, planLabel: null, accountLabel: null, meters: [] }) } }));
            return new Response(frames.map(frame => JSON.stringify(frame)).join('\n') + '\n', {
                headers: { 'Content-Type': 'application/x-ndjson' },
            });
        } });
        try {
            const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
            const keys = refs.map(selected => {
                const context = home.context(selected);
                const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
                store.loadQualifiedQuotaSnapshotOnce(key, context);
                return key;
            });
            await vi.waitFor(() => expect(keys.every(key => store.getQualifiedQuotaSnapshotEntry(key).read)).toBe(true));
            expect(batches).toEqual([{ queries: refs.map(selected => ({ quota: { ref: selected } })) }]);
            expect(home.read).not.toHaveBeenCalled();
            expect(keys.map(key => store.getQualifiedQuotaSnapshotEntry(key).snapshot?.fetchedAt)).toEqual([12, 13]);
        } finally {
            await home.dispose();
        }
    });

    it.each([
        { label: 'fresh', stale: false, producerPending: false, reads: 0 },
        { label: 'stale', stale: true, producerPending: false, reads: 1 },
        { label: 'producer-pending', stale: false, producerPending: true, reads: 1 },
    ])('PC-5 reattaches a $label cached snapshot using only necessary reads', async ({ stale, producerPending, reads }) => {
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const snapshot = { v: 1, ref, activeAccountId: 'provider-work', fetchedAt: Date.now() - (stale ? 60_001 : 0),
            staleAfterMs: 60_000, planLabel: null, accountLabel: null, meters: [] };
        getQuotaMock.mockResolvedValue({ ref, sourceResolution,
            ...(producerPending ? { metadata: { refreshRequestedAt: Date.now() } } : {}),
        });
        snapshotFixture.mockReturnValue(snapshot);
        store.loadQualifiedQuotaSnapshotOnce(key, context);
        await vi.waitFor(() => expect(store.getQualifiedQuotaSnapshotEntry(key).read).toBe(true));
        const heldView = store.getQualifiedQuotaSnapshotEntry(key);
        const held = heldView.snapshot;
        expect(held).toEqual(snapshot);
        getQuotaMock.mockClear();
        const listener = vi.fn();
        const unsubscribe = store.subscribeQualifiedQuotaSnapshotEntry(key, listener);

        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        await flushAsyncTurns();
        expect(getQuotaMock).toHaveBeenCalledTimes(reads);
        expect(store.getQualifiedQuotaSnapshotEntry(key).snapshot).toBe(held);
        expect(listener).not.toHaveBeenCalled();
        expect(store.getQualifiedQuotaSnapshotEntry(key)).toBe(heldView);
        release();
        unsubscribe();
    });

    it('PC-5 retries a failed cached read on reopen and preserves foreground recovery', async () => {
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const snapshot = { v: 1, ref, activeAccountId: 'provider-work', fetchedAt: Date.now(), staleAfterMs: 60_000,
            planLabel: null, accountLabel: null, meters: [] };
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });
        snapshotFixture.mockReturnValue(snapshot);
        store.loadQualifiedQuotaSnapshotOnce(key, context);
        await vi.waitFor(() => expect(store.getQualifiedQuotaSnapshotEntry(key).read).toBe(true));
        const held = store.getQualifiedQuotaSnapshotEntry(key).snapshot;
        expect(held).toEqual(snapshot);
        getQuotaMock.mockResolvedValue(new Response('{}', { status: 400 }));
        await store.reloadQualifiedQuotaSnapshotAfterRecovery(context);
        expect(store.getQualifiedQuotaSnapshotEntry(key).error).not.toBeNull();
        expect(store.getQualifiedQuotaSnapshotEntry(key).snapshot).toBe(held);
        getQuotaMock.mockClear();
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });

        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        await vi.waitFor(() => expect(getQuotaMock).toHaveBeenCalledTimes(1));
        await flushAsyncTurns();
        expect(store.getQualifiedQuotaSnapshotEntry(key).error).toBeNull();
        expect(store.getQualifiedQuotaSnapshotEntry(key).snapshot).toBe(held);

        setRuntimeActive(false);
        setRuntimeActive(true);
        await flushAsyncTurns();
        expect(getQuotaMock).toHaveBeenCalledTimes(2);
        expect(store.getQualifiedQuotaSnapshotEntry(key).snapshot).toBe(held);
        release();
    });

    it('ownership unproven withdraws the cached quota and record binding until a later successful read', async () => {
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const now = Date.now();
        const quotaAt = (used: number, fetchedAt: number) => quotaTestResponse({
            v: 1, ref, activeAccountId: 'provider-work', fetchedAt, staleAfterMs: 60_000,
            planLabel: null, accountLabel: null,
            meters: [{ meterId: 'weekly', label: 'Weekly', used, limit: 100, unit: 'requests',
                utilizationPct: used, resetsAt: null, status: 'ok', details: {} }],
        });
        const initial = quotaAt(20, now - 1_000);
        getQuotaMock.mockResolvedValue(Response.json(initial));
        store.loadQualifiedQuotaSnapshotOnce(key, context);
        await vi.waitFor(() => expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({
            snapshot: { meters: [{ used: 20 }] }, usageRecordId: initial.sourceResolution!.recordId, supported: true, read: true,
        }));

        getQuotaMock.mockResolvedValue(Response.json({ error: 'ownership_unproven' }, { status: 409 }));
        await store.reloadQualifiedQuotaSnapshotAfterRecovery(context);
        const refused = store.getQualifiedQuotaSnapshotEntry(key);
        expect.soft({ hasSnapshot: refused.snapshot !== null, usageRecordId: refused.usageRecordId, supported: refused.supported,
            read: refused.read, loading: refused.loading }).toEqual({
            hasSnapshot: false, usageRecordId: null, supported: true, read: true, loading: false,
        });
        expect.soft(refused.error).toMatch(/ownership/i);

        const recovered = quotaAt(45, now);
        getQuotaMock.mockResolvedValue(Response.json(recovered));
        await store.reloadQualifiedQuotaSnapshotAfterRecovery(context);
        expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({
            snapshot: { meters: [{ used: 45 }] }, usageRecordId: recovered.sourceResolution!.recordId, supported: true, error: null,
        });
    });

    it('keeps settled retain and release quiet, preserving the view and equal snapshot through reload', async () => {
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const snapshot = { v: 1, ref, activeAccountId: 'provider-work', fetchedAt: Date.now(), staleAfterMs: 60_000,
            planLabel: null, accountLabel: null, meters: [] };
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });
        snapshotFixture.mockImplementation(() => ({ ...snapshot, meters: [] }));
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        await flushAsyncTurns();
        await vi.waitFor(() => expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({ loading: false, read: true }));
        const before = store.getQualifiedQuotaSnapshotEntry(key);
        const listener = vi.fn();
        const unsubscribe = store.subscribeQualifiedQuotaSnapshotEntry(key, listener);
        const releaseAgain = store.retainQualifiedQuotaSnapshotPolling(key, context);
        releaseAgain();
        releaseAgain();
        release();
        expect(store.getQualifiedQuotaSnapshotEntry(key)).toBe(before);
        expect(listener).not.toHaveBeenCalled();
        await store.reloadQualifiedQuotaSnapshotAfterRecovery(context);
        expect(store.getQualifiedQuotaSnapshotEntry(key).snapshot).toBe(before.snapshot);
        expect(listener).not.toHaveBeenCalled();
        expect(store.getQualifiedQuotaSnapshotEntry(key).loading).toBe(false);
        unsubscribe();
    });

    it.each([
        { ageAtFetchMs: null, reading: 'legacy fetch time' },
        { ageAtFetchMs: 40, reading: 'provider observation time' },
    ])('publishes the stale deadline once from $reading without another read', async ({ ageAtFetchMs }) => {
        vi.useFakeTimers();
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const fetchedAt = Date.now();
        const observedAtMs = ageAtFetchMs === null ? fetchedAt : fetchedAt - ageAtFetchMs;
        const snapshot = { v: 1, ref, activeAccountId: 'provider-work', fetchedAt, staleAfterMs: 100,
            ...(ageAtFetchMs === null ? {} : { evidence: { observedAtMs } }),
            planLabel: null, accountLabel: null, meters: [] };
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });
        snapshotFixture.mockReturnValue(snapshot);
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        await vi.advanceTimersByTimeAsync(0);
        await flushAsyncTurns();
        const before = store.getQualifiedQuotaSnapshotEntry(key);
        expect(before).toMatchObject({ snapshot, loading: false, read: true });
        const listener = vi.fn();
        const unsubscribe = store.subscribeQualifiedQuotaSnapshotEntry(key, listener);
        await vi.advanceTimersByTimeAsync(observedAtMs + snapshot.staleAfterMs - Date.now() - 1);
        expect(store.getQualifiedQuotaSnapshotEntry(key)).toBe(before);
        expect(listener).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        const stale = store.getQualifiedQuotaSnapshotEntry(key);
        expect(stale).not.toBe(before);
        expect(stale.snapshot).toBe(before.snapshot);
        expect(listener).toHaveBeenCalledTimes(1);
        expect(getQuotaMock).toHaveBeenCalledTimes(1);
        release();
        release();
        expect(store.getQualifiedQuotaSnapshotEntry(key)).toBe(stale);
        expect(listener).toHaveBeenCalledTimes(1);
        unsubscribe();
        vi.useRealTimers();
    });

    it.each([
        { intent: 'retry', policy: 'poll' },
        { intent: 'retry', policy: 'cached' },
        { intent: 'join', policy: 'poll' },
        { intent: 'cancel', policy: 'poll' },
    ] as const)('handles an unresolved native refresh on $intent for a $policy consumer', async ({ intent, policy }) => {
        vi.useFakeTimers();
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const snapshot = { v: 1, ref, activeAccountId: 'provider-work', fetchedAt: 1, staleAfterMs: 30 * 60_000, planLabel: null, accountLabel: null, meters: [] };
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });
        snapshotFixture.mockReturnValue(snapshot);
        let finishRequest!: (response: Response) => void;
        boundary.refresh.mockReturnValueOnce(new Promise<Response>((resolve) => { finishRequest = resolve; }));
        const retain = () => {
            const release = policy === 'poll'
                ? store.retainQualifiedQuotaSnapshotPolling(key, context)
                : store.loadQualifiedQuotaSnapshotOnce(key, context);
            const unsubscribe = store.subscribeQualifiedQuotaSnapshotEntry(key, () => {});
            return () => { unsubscribe(); release(); };
        };
        const release = retain();
        let releaseAgain = () => {};
        try {
            await vi.waitFor(() => expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({
                snapshot, loading: false, read: true,
            }));
            getQuotaMock.mockResolvedValue({ ref, sourceResolution, metadata: { refreshRequestedAt: snapshot.fetchedAt + 1 } });
            const first = store.refreshQualifiedQuotaSnapshot(key, context);
            await vi.waitFor(() => expect(boundary.refresh).toHaveBeenCalledTimes(1));
            if (intent !== 'join') release();
            if (intent === 'retry') releaseAgain = retain();
            const retry = intent !== 'cancel' ? store.refreshQualifiedQuotaSnapshot(key, context) : undefined;
            const joined = intent === 'retry' ? store.refreshQualifiedQuotaSnapshot(key, context) : undefined;
            expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({ refreshing: intent !== 'cancel', snapshot, error: null });
            finishRequest(new Response(JSON.stringify({ success: true }), { status: 200 }));
            await Promise.all([first, retry, joined]);
            expect(boundary.refresh).toHaveBeenCalledTimes(intent === 'retry' ? 2 : 1);
            expect(getQuotaMock).toHaveBeenCalledTimes(intent === 'cancel' ? 1 : 2);
            snapshotFixture.mockReturnValue({ ...snapshot, fetchedAt: 2 });
            getQuotaMock.mockResolvedValue({ ref, sourceResolution });
            publishHomeAccountChange(context.serverBasis.serverId, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
            await vi.advanceTimersByTimeAsync(0);
            await vi.waitFor(() => expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({
                loading: false,
                refreshing: false, snapshot: { fetchedAt: intent === 'cancel' ? 1 : 2 }, error: null,
            }));
        } finally {
            release();
            releaseAgain();
            store.__resetQualifiedConnectedAccountQuotaSnapshotStore();
            vi.useRealTimers();
        }
    });

    it('ignores a pre-marker read begun during the refresh POST after acceptance', async () => {
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const snapshot = { v: 1, ref, activeAccountId: 'provider-work', fetchedAt: Date.now(), staleAfterMs: 30 * 60_000,
            planLabel: null, accountLabel: null, meters: [] } satisfies QualifiedConnectedAccountQuotaSnapshotV4;
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });
        snapshotFixture.mockReturnValue(snapshot);
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        let acceptPost!: (response: Response) => void;
        let finishOldRead!: (response: Response) => void;
        try {
            await vi.waitFor(() => expect(store.getQualifiedQuotaSnapshotEntry(key).loading).toBe(false));
            boundary.refresh.mockImplementationOnce(() => new Promise<Response>(resolve => { acceptPost = resolve; }));
            const refresh = store.refreshQualifiedQuotaSnapshot(key, context);
            await vi.waitFor(() => expect(boundary.refresh).toHaveBeenCalledTimes(1));
            getQuotaMock.mockImplementationOnce(() => new Promise<Response>(resolve => { finishOldRead = resolve; }));
            const oldRead = store.reloadQualifiedQuotaSnapshotAfterRecovery(context);
            await vi.waitFor(() => expect(getQuotaMock).toHaveBeenCalledTimes(2));
            getQuotaMock.mockResolvedValue({ ref, sourceResolution, metadata: { refreshRequestedAt: snapshot.fetchedAt + 1 } });
            acceptPost(Response.json({ success: true }));
            await refresh;
            expect(getQuotaMock).toHaveBeenCalledTimes(3);
            expect(store.getQualifiedQuotaSnapshotEntry(key).refreshing).toBe(true);
            // This response predates the POST marker despite arriving after its acknowledgement.
            finishOldRead(Response.json(quotaTestResponse(snapshot)));
            await oldRead;
            expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({ refreshing: true, snapshot });
            getQuotaMock.mockResolvedValue({ ref, sourceResolution });
            publishHomeAccountChange(context.serverBasis.serverId, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
            await vi.waitFor(() => expect(store.getQualifiedQuotaSnapshotEntry(key).refreshing).toBe(false));
        } finally {
            acceptPost?.(Response.json({ success: true }));
            finishOldRead?.(Response.json(quotaTestResponse(snapshot)));
            release();
            store.__resetQualifiedConnectedAccountQuotaSnapshotStore();
        }
    });

    it.each([
        { wake: 'before the GET', early: true, late: false, outcome: 'success', addressedReads: 0 },
        { wake: 'after the GET starts', early: false, late: true, outcome: 'success', addressedReads: 1 },
        { wake: 'before and after the GET starts', early: true, late: true, outcome: 'success', addressedReads: 1 },
        { wake: 'before a failed GET', early: true, late: false, outcome: 'get failure', addressedReads: 1 },
        { wake: 'before a refused POST', early: true, late: false, outcome: 'post refusal', addressedReads: 1 },
    ])('reads an addressed wake observed $wake during manual refresh', async ({ early, late, outcome, addressedReads }) => {
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const initial = { v: 1, ref, activeAccountId: 'provider-work', fetchedAt: Date.now() - 3_000,
            staleAfterMs: 60_000, planLabel: null, accountLabel: null, meters: [] } satisfies QualifiedConnectedAccountQuotaSnapshotV4;
        const fresh = { ...initial, fetchedAt: initial.fetchedAt + 1_000 };
        const latestAt = fresh.fetchedAt + (late || outcome !== 'success' ? 1_000 : 0);
        const usage = quotaTestProviderUsageSnapshot(latestAt);
        const publishWake = () => publishHomeAccountChange(context.serverBasis.serverId,
            buildProviderAccountUsageMaterialChangesV1(usage.recordId).map(change => change.entityId),
            { changeKinds: ['account'], providerAccountUsageRecordIds: [usage.recordId] });
        const view = () => store.getQualifiedQuotaSnapshotEntry(key);
        getQuotaMock.mockImplementation(async () => Response.json(quotaTestResponse(initial)));
        boundary.usageRead.mockImplementation(async () => Response.json({
            ...quotaTestProviderUsageResponse(usage), sources: [{ bindingKind: 'account', ref }],
        }));
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        const post = createDeferred<Response>();
        const requiredRead = createDeferred<Response>();
        const olderResponse = createDeferred<Response>();
        try {
            await vi.waitFor(() => expect(view()).toMatchObject({ loading: false, usageRecordId: usage.recordId }));
            boundary.refresh.mockReturnValueOnce(post.promise);
            const refresh = store.refreshQualifiedQuotaSnapshot(key, context);
            await vi.waitFor(() => expect(boundary.refresh).toHaveBeenCalledOnce());
            if (outcome === 'get failure') {
                // A read already in flight when the wake arrives cannot discharge it.
                getQuotaMock.mockReturnValueOnce(olderResponse.promise);
                const olderRead = store.reloadQualifiedQuotaSnapshotAfterRecovery(context);
                await vi.waitFor(() => expect(boundary.read).toHaveBeenCalledTimes(2));
                publishWake();
                olderResponse.resolve(Response.json(quotaTestResponse(initial)));
                await olderRead;
            } else if (early) {
                publishWake();
            }
            expect(boundary.usageRead).not.toHaveBeenCalled();
            boundary.read.mockClear();
            if (outcome !== 'post refusal') getQuotaMock.mockReturnValueOnce(requiredRead.promise);
            post.resolve(outcome === 'post refusal' ? Response.json({ error: 'connect_group_not_found' }, { status: 404 })
                : Response.json({ success: true }));
            if (outcome !== 'post refusal') {
                await vi.waitFor(() => expect(boundary.read).toHaveBeenCalledOnce());
                if (late) publishWake();
                requiredRead.resolve(outcome === 'get failure' ? Response.json({ error: 'not_found' }, { status: 404 })
                    : Response.json(quotaTestResponse(fresh)));
            }
            await refresh;
            await flushAsyncTurns();
            expect(view()).toMatchObject({ snapshot: { fetchedAt: latestAt }, loading: false, refreshing: false });
            expect(boundary.read).toHaveBeenCalledTimes(outcome === 'post refusal' ? 0 : 1);
            expect(boundary.usageRead).toHaveBeenCalledTimes(addressedReads);
            if (addressedReads) expect(boundary.usageRead).toHaveBeenCalledWith(usage.recordId);
        } finally {
            post.resolve(Response.json({ success: true }));
            olderResponse.resolve(Response.json(quotaTestResponse(initial)));
            requiredRead.resolve(Response.json(quotaTestResponse(fresh)));
            release();
        }
    });

    it('settles an unchanged snapshot when a pushed read clears the producer refresh request', async () => {
        vi.useFakeTimers();
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const snapshot = { v: 1, ref, activeAccountId: 'provider-work', fetchedAt: Date.now(), staleAfterMs: 30 * 60_000, planLabel: null, accountLabel: null, meters: [] };
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });
        snapshotFixture.mockReturnValue(snapshot);
        const release = store.loadQualifiedQuotaSnapshotOnce(key, context);
        const unsubscribe = store.subscribeQualifiedQuotaSnapshotEntry(key, () => {});
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(getQuotaMock).toHaveBeenCalledTimes(1);
            // The server accepts a same-timestamp write to clear this request.
            getQuotaMock.mockResolvedValue({ ref, sourceResolution, metadata: { refreshRequestedAt: snapshot.fetchedAt } });
            await store.refreshQualifiedQuotaSnapshot(key, context);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(store.getQualifiedQuotaSnapshotEntry(key).refreshing).toBe(true);
            expect(getQuotaMock).toHaveBeenCalledTimes(2);
            getQuotaMock.mockResolvedValue({ ref, sourceResolution });
            publishHomeAccountChange(context.serverBasis.serverId, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
            await vi.advanceTimersByTimeAsync(0);
            expect(getQuotaMock).toHaveBeenCalledTimes(3);
            await vi.waitFor(() => expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({
                loading: false, refreshing: false, snapshot,
            }));
            const reads = getQuotaMock.mock.calls.length;
            await vi.advanceTimersByTimeAsync(60_000);
            expect(getQuotaMock.mock.calls.length).toBe(reads);
        } finally {
            unsubscribe();
            release();
            store.__resetQualifiedConnectedAccountQuotaSnapshotStore();
            vi.useRealTimers();
        }
    });
    it.each(['snapshot', 'error'] as const)('keeps an accepted native refresh pending until a newer %s arrives', async (outcome) => {
        vi.useFakeTimers();
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const snapshot = { v: 1, ref, activeAccountId: 'provider-work', fetchedAt: 1, staleAfterMs: 30 * 60_000, planLabel: null, accountLabel: null, meters: [] };
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });
        snapshotFixture.mockReturnValue(snapshot);
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        try {
            await vi.advanceTimersByTimeAsync(0);
            getQuotaMock.mockResolvedValue({ ref, sourceResolution, metadata: { status: 'error', refreshRequestedAt: snapshot.fetchedAt + 1 } });
            await store.refreshQualifiedQuotaSnapshot(key, context);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({ refreshing: true, snapshot, error: null });
            snapshotFixture.mockReturnValue({ ...snapshot, fetchedAt: 2, diagnostics: outcome === 'error' ? [{ kind: 'provider_http', code: '-32081', observedAtMs: 2 }] : [] });
            getQuotaMock.mockResolvedValue({ ref, sourceResolution, metadata: { status: outcome === 'error' ? 'error' : 'ok' } });
            publishHomeAccountChange(context.serverBasis.serverId, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
            await vi.advanceTimersByTimeAsync(0);
            await vi.waitFor(() => expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({
                loading: false,
                refreshing: false,
                snapshot: { fetchedAt: 2 },
                error: outcome === 'error' ? t('connectedServices.errors.quotaRefreshNoLogin') : null,
            }));
        } finally {
            release();
            store.__resetQualifiedConnectedAccountQuotaSnapshotStore();
            vi.useRealTimers();
        }
    });

    it('retains the last native snapshot while an accepted refresh awaits its producer', async () => {
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const snapshot = { v: 1, ref, activeAccountId: 'provider-work', fetchedAt: 1, staleAfterMs: 30 * 60_000, planLabel: null, accountLabel: null, meters: [] };
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });
        snapshotFixture.mockReturnValue(snapshot);
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        try {
            await flushAsyncTurns();
            getQuotaMock.mockResolvedValue({ ref, sourceResolution, metadata: { refreshRequestedAt: 2 } });
            await store.refreshQualifiedQuotaSnapshot(key, context);
            expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({ snapshot, refreshing: true, error: null });
        } finally {
            release();
        }
    });

    it('stops pending native refresh polling when its last consumer leaves', async () => {
        vi.useFakeTimers();
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const snapshot = { v: 1, ref, activeAccountId: 'provider-work', fetchedAt: 1,
            staleAfterMs: 60_000, planLabel: null, accountLabel: null, meters: [] };
        snapshotFixture.mockReturnValue(snapshot);
        getQuotaMock.mockResolvedValue({ ref, sourceResolution, metadata: { refreshRequestedAt: 2 } });
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        try {
            await vi.advanceTimersByTimeAsync(0);
            await store.refreshQualifiedQuotaSnapshot(key, context);
            expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({ snapshot, refreshing: true, error: null });
            release();
            expect(store.getQualifiedQuotaSnapshotEntry(key).refreshing).toBe(true);
            const reads = getQuotaMock.mock.calls.length;
            await vi.advanceTimersByTimeAsync(120_000);
            expect(getQuotaMock.mock.calls.length).toBe(reads);
        } finally {
            release();
            store.__resetQualifiedConnectedAccountQuotaSnapshotStore();
            vi.useRealTimers();
        }
    });

    beforeEach(async () => {
        vi.clearAllMocks();
        __resetQualifiedConnectedAccountQuotaSnapshotStore();
        runtime.active = true;
        boundary = await createQualifiedQuotaTestHarness();
        installQuotaReadBoundary();
    });
    afterEach(async () => {
        __resetQualifiedConnectedAccountQuotaSnapshotStore();
        vi.useRealTimers();
        await boundary?.dispose();
        vi.restoreAllMocks();
    });

    it('parks retained reads while inactive and refreshes immediately on return, retaining the last snapshot', async () => {
        vi.useFakeTimers();
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const initialListeners = new Set(runtime.listeners);
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const snapshot = { v: 1, ref, activeAccountId: 'provider-work', fetchedAt: 1, staleAfterMs: 60_000, planLabel: null, accountLabel: null, meters: [] };
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });
        snapshotFixture.mockReturnValue(snapshot);
        setRuntimeActive(false);
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        const retainedListeners = [...runtime.listeners].filter((listener) => !initialListeners.has(listener));
        try {
            expect(retainedListeners.length).toBeGreaterThan(0);
            await vi.advanceTimersByTimeAsync(120_000);
            expect(getQuotaMock).not.toHaveBeenCalled();
            setRuntimeActive(true);
            await flushAsyncTurns();
            expect(store.getQualifiedQuotaSnapshotEntry(key).snapshot).toEqual(snapshot);
            expect(getQuotaMock).toHaveBeenCalledTimes(1);

            setRuntimeActive(false);
            await vi.advanceTimersByTimeAsync(1_000);
            expect(store.getQualifiedQuotaSnapshotEntry(key).snapshot).toEqual(snapshot);
            snapshotFixture.mockReturnValue({ ...snapshot, fetchedAt: 2 });
            setRuntimeActive(true);
            await flushAsyncTurns();
            expect(store.getQualifiedQuotaSnapshotEntry(key).snapshot?.fetchedAt).toBe(2);
            expect(getQuotaMock).toHaveBeenCalledTimes(2);
            setRuntimeActive(false);
            await vi.advanceTimersByTimeAsync(120_000);
            expect(getQuotaMock).toHaveBeenCalledTimes(2);
        } finally {
            release();
            store.__resetQualifiedConnectedAccountQuotaSnapshotStore();
            // Account restoration may add its own listener asynchronously;
            // only listeners acquired by this retain must be detached here.
            for (const listener of retainedListeners) expect(runtime.listeners.has(listener)).toBe(false);
            vi.useRealTimers();
        }
    });

    it.each(['poll', 'once'] as const)('reloads the consumed account in the admitted Home generation without requesting another provider refresh (%s)', async (fetchPolicy) => {
        const snapshot = { v: 1, ref, activeAccountId: 'provider-work', fetchedAt: 1, staleAfterMs: 60_000, planLabel: null, accountLabel: null, meters: [] };
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });
        snapshotFixture.mockReturnValue(snapshot);
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const current = buildContext('server-a', 1);
        const other = buildContext('server-b', 1);
        const currentKey = store.buildQualifiedQuotaSnapshotScopeKey(current);
        const otherKey = store.buildQualifiedQuotaSnapshotScopeKey(other);
        const releaseOther = store.retainQualifiedQuotaSnapshotPolling(otherKey, other);
        const releaseCurrent = fetchPolicy === 'poll'
            ? store.retainQualifiedQuotaSnapshotPolling(currentKey, current)
            : store.loadQualifiedQuotaSnapshotOnce(currentKey, current);
        await flushAsyncTurns();
        const refreshed = { ...snapshot, fetchedAt: 2, recoveryCredits: { availableCount: 1, credits: [] } };
        snapshotFixture.mockReturnValue(refreshed);
        await store.reloadQualifiedQuotaSnapshotAfterRecovery(current);
        expect(store.getQualifiedQuotaSnapshotEntry(currentKey).snapshot).toEqual(refreshed);
        expect(store.getQualifiedQuotaSnapshotEntry(otherKey).snapshot).toBeNull();
        expect(boundary.refresh).not.toHaveBeenCalled();
        releaseCurrent();
        releaseOther();
    });

    it('deduplicates the qualified read across concurrent consumers', async () => {
        const response = { ref, sourceResolution };
        const snapshot = {
            v: 1,
            ref,
            activeAccountId: 'provider-work',
            fetchedAt: 1,
            staleAfterMs: 60_000,
            planLabel: null,
            accountLabel: null,
            meters: [],
        };
        getQuotaMock.mockResolvedValue(response);
        snapshotFixture.mockReturnValue(snapshot);
        const {
            buildQualifiedQuotaSnapshotScopeKey,
            getQualifiedQuotaSnapshotEntry,
            retainQualifiedQuotaSnapshotPolling,
        } = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = buildQualifiedQuotaSnapshotScopeKey(context);

        const releaseFirst =
            retainQualifiedQuotaSnapshotPolling(key, context);
        const releaseSecond =
            retainQualifiedQuotaSnapshotPolling(key, context);
        await flushAsyncTurns();

        expect(getQuotaMock).toHaveBeenCalledOnce();
        expect(getQualifiedQuotaSnapshotEntry(key)).toEqual(
            expect.objectContaining({
                snapshot,
                supported: true,
                loading: false,
                error: null,
            }),
        );
        releaseFirst();
        releaseSecond();
    });

    it('keeps a newly connected account refreshable when its first read has no snapshot', async () => {
        getQuotaMock.mockResolvedValue(null);
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        try {
            await flushAsyncTurns();
            expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({
                snapshot: { state: 'not_loaded', meters: [] },
                supported: true,
                read: true,
                loading: false,
            });
            await store.refreshQualifiedQuotaSnapshot(key, context);
            expect(boundary.refresh).toHaveBeenCalledWith(ref);
            expect(getQuotaMock).toHaveBeenCalledTimes(2);
        } finally {
            release();
        }
    });

    it('shows a producer refresh failure while retaining its last-known usage', async () => {
        const snapshot = {
            v: 1, ref, activeAccountId: 'provider-work', fetchedAt: 1,
            staleAfterMs: 60_000, planLabel: 'Existing plan', accountLabel: null, meters: [],
        };
        snapshotFixture.mockReturnValue(snapshot);
        getQuotaMock.mockResolvedValue({ metadata: { status: 'error' } });
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        try {
            await flushAsyncTurns();
            expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({
                snapshot,
                supported: true,
                loading: false,
                error: t('connectedServices.errors.quotaRefreshFailed'),
            });
        } finally {
            release();
        }
    });

    it.each(['answered', 'refused'] as const)('refreshes an open quota at its reset and stays quiet after release (%s)', async (outcome) => {
        vi.useFakeTimers();
        const now = Date.now();
        const resetAt = now + 20_000;
        const snapshot: QualifiedConnectedAccountQuotaSnapshotV4 = {
            v: 1, ref, activeAccountId: 'provider-work', fetchedAt: now,
            staleAfterMs: 120_000, planLabel: null, accountLabel: null,
            meters: [{ meterId: 'five_hour', label: '5-hour', used: 10, limit: 100, unit: 'requests',
                utilizationPct: 10, resetsAt: resetAt, status: 'ok', details: {} }],
        };
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });
        snapshotFixture.mockReturnValue(snapshot);
        boundary.refresh.mockImplementation(async () => {
            if (outcome === 'refused') return Response.json({ error: 'unavailable' }, { status: 503 });
            snapshotFixture.mockReturnValue({ ...snapshot, fetchedAt: Date.now(), meters: [{
                ...snapshot.meters[0], used: 0, utilizationPct: 0, resetsAt: resetAt + 18_000_000,
            }] });
            return Response.json({ success: true });
        });
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        try {
            await vi.advanceTimersByTimeAsync(0);
            await flushAsyncTurns();
            await vi.waitFor(() => expect(store.getQualifiedQuotaSnapshotEntry(key).snapshot?.meters[0]?.used).toBe(10));
            await vi.advanceTimersByTimeAsync(resetAt - Date.now() - 1);
            expect(boundary.refresh).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(1);
            await vi.waitFor(() => expect(boundary.refresh).toHaveBeenCalledExactlyOnceWith(ref));
            await vi.waitFor(() => expect(store.getQualifiedQuotaSnapshotEntry(key).refreshing).toBe(false));
            // Nobody asked for this reading, so its failure leaves the dated one without an error.
            expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({ error: null,
                snapshot: { meters: [{ used: outcome === 'answered' ? 0 : 10 }] } });
            release();
            await vi.advanceTimersByTimeAsync(resetAt + 18_000_000 - Date.now());
            expect(boundary.refresh).toHaveBeenCalledTimes(1);
        } finally {
            release();
            vi.useRealTimers();
        }
    });

    it('publishes the retained backoff until its deadline without fetching usage again', async () => {
        vi.useFakeTimers();
        const now = Date.now();
        const retryAtMs = now + 45_000;
        const snapshot = {
            v: 1, ref, activeAccountId: 'provider-work', fetchedAt: now - 20_000,
            staleAfterMs: 60_000, planLabel: 'Existing plan', accountLabel: null, state: 'error_last_known_good',
            meters: [{ meterId: 'five_hour', label: '5-hour', used: 5, limit: 10, unit: 'requests',
                utilizationPct: 50, resetsAt: null, status: 'ok', details: {} }],
            diagnostics: [{ kind: 'provider_http', code: 'provider_backoff', status: 429, observedAtMs: now, retryAtMs }],
        };
        snapshotFixture.mockReturnValue(snapshot);
        getQuotaMock.mockResolvedValue({ metadata: { status: 'error' } });
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        try {
            await vi.advanceTimersByTimeAsync(0);
            await flushAsyncTurns();
            await vi.advanceTimersByTimeAsync(44_999);
            const backoff = store.getQualifiedQuotaSnapshotEntry(key);
            expect(backoff).toMatchObject({
                snapshot,
                backoffRetryAtMs: retryAtMs,
                refreshing: false,
                error: t('connectedServices.errors.quotaRefreshRetryAt', {
                    error: t('connectedServices.errors.quotaRefreshRateLimited'),
                    time: new Date(retryAtMs).toLocaleString(),
                }),
            });
            await vi.advanceTimersByTimeAsync(1);
            const expired = store.getQualifiedQuotaSnapshotEntry(key);
            expect(expired).toMatchObject({ backoffRetryAtMs: null, error: null });
            expect(expired.snapshot).toBe(backoff.snapshot);
            expect(getQuotaMock).toHaveBeenCalledTimes(1);
            expect(boundary.refresh).not.toHaveBeenCalled();
        } finally {
            release();
            vi.useRealTimers();
        }
    });

    it('marks quota support unavailable only when refresh admission proves the operation unsupported', async () => {
        getQuotaMock.mockResolvedValue(null);
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        boundary.control.mockResolvedValue({ status: 'unavailable', code: 'connected_account_v4_operation_unsupported' });
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        try {
            await flushAsyncTurns();
            await store.refreshQualifiedQuotaSnapshot(key, context);
            expect(store.getQualifiedQuotaSnapshotEntry(key).supported).toBe(false);
            expect(boundary.refresh).not.toHaveBeenCalled();
        } finally {
            release();
        }
    });

    it('omits a provider retry time that has already passed', async () => {
        snapshotFixture.mockReturnValue({
            v: 1, ref, activeAccountId: 'provider-work', fetchedAt: 1,
            staleAfterMs: 60_000, planLabel: 'Existing plan', accountLabel: null, meters: [],
            diagnostics: [{ kind: 'provider_http', code: 'provider_backoff', status: 429, observedAtMs: 1, retryAtMs: Date.now() - 60_000 }],
        });
        getQuotaMock.mockResolvedValue({ metadata: { status: 'error' } });
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        try {
            await flushAsyncTurns();
            expect(store.getQualifiedQuotaSnapshotEntry(key).error).toBe(t('connectedServices.errors.quotaRefreshRateLimited'));
        } finally {
            release();
        }
    });

    it('shows safe provider retry guidance and clears it after a successful observation', async () => {
        const retryAtMs = Date.now() + 60_000;
        const snapshot = {
            v: 1, ref, activeAccountId: 'provider-work', fetchedAt: 1,
            staleAfterMs: 60_000, planLabel: 'Existing plan', accountLabel: null, meters: [],
            diagnostics: [{
                kind: 'provider_http', code: 'provider_backoff', status: 429,
                message: 'Untranslated provider detail', observedAtMs: 1, retryAtMs,
                headers: { 'x-provider-detail': 'Untranslated header detail' },
            }],
        };
        snapshotFixture.mockReturnValue(snapshot);
        getQuotaMock.mockResolvedValue({ metadata: { status: 'error' } });
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        try {
            await flushAsyncTurns();
            const entry = store.getQualifiedQuotaSnapshotEntry(key);
            expect(entry.snapshot).toEqual(snapshot);
            expect(entry.error).toBe(t('connectedServices.errors.quotaRefreshRetryAt', {
                error: t('connectedServices.errors.quotaRefreshRateLimited'),
                time: new Date(retryAtMs).toLocaleString(),
            }));
            // The status code stays diagnostic-only, like the provider's own message and headers.
            expect(entry.error).not.toContain('429');
            expect(entry.error).not.toContain('Untranslated');
            expect(entry.error).not.toContain('provider_backoff');

            const recovered = { ...snapshot, fetchedAt: 2, diagnostics: [] };
            snapshotFixture.mockReturnValue(recovered);
            getQuotaMock.mockResolvedValue({ metadata: { status: 'ok' } });
            await store.refreshQualifiedQuotaSnapshot(key, context);
            expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({
                snapshot: recovered, error: null, supported: true, refreshing: false,
            });
        } finally {
            release();
        }
    });

    it('isolates cache identity when the active Home changes', async () => {
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });
        const snapshot = {
            v: 1,
            ref,
            activeAccountId: 'provider-work',
            fetchedAt: 1,
            staleAfterMs: 60_000,
            planLabel: null,
            accountLabel: null,
            meters: [],
        };
        snapshotFixture.mockReturnValue(snapshot);
        const {
            buildQualifiedQuotaSnapshotScopeKey,
            getQualifiedQuotaSnapshotEntry,
            retainQualifiedQuotaSnapshotPolling,
        } = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const serverA = buildContext('server-a', 1);
        const keyA = buildQualifiedQuotaSnapshotScopeKey(serverA);
        const releaseA = retainQualifiedQuotaSnapshotPolling(keyA, serverA);
        await flushAsyncTurns();
        await boundary.dispose();
        boundary = await switchedHomeHarness();
        installQuotaReadBoundary();
        snapshotFixture.mockReturnValue({ ...snapshot, fetchedAt: 2 });
        const serverB = buildContext('server-a', 1);
        const keyB = buildQualifiedQuotaSnapshotScopeKey(serverB);
        const releaseB = retainQualifiedQuotaSnapshotPolling(keyB, serverB);
        await flushAsyncTurns();

        expect(keyB).not.toBe(keyA);
        expect(getQualifiedQuotaSnapshotEntry(keyA).snapshot?.fetchedAt).toBe(1);
        expect(getQualifiedQuotaSnapshotEntry(keyB).snapshot?.fetchedAt).toBe(2);
        releaseA();
        releaseB();
    });

    it('keeps the last-known-good snapshot and localizes a failed refresh', async () => {
        const snapshot = {
            v: 1,
            ref,
            activeAccountId: 'provider-work',
            fetchedAt: 1,
            staleAfterMs: 60_000,
            planLabel: null,
            accountLabel: null,
            meters: [],
        };
        const failure = Object.assign(new Error('not found'), {
            code: 'connect_group_not_found',
        });
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });
        snapshotFixture.mockReturnValue(snapshot);
        boundary.refresh.mockImplementation(async () => new Response(JSON.stringify({ error: failure.code }), { status: 404 }));
        const {
            buildQualifiedQuotaSnapshotScopeKey,
            getQualifiedQuotaSnapshotEntry,
            refreshQualifiedQuotaSnapshot,
            retainQualifiedQuotaSnapshotPolling,
        } = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = buildQualifiedQuotaSnapshotScopeKey(context);

        const release = retainQualifiedQuotaSnapshotPolling(key, context);
        await flushAsyncTurns();
        await refreshQualifiedQuotaSnapshot(key, context);

        expect(getQualifiedQuotaSnapshotEntry(key)).toEqual(
            expect.objectContaining({
                snapshot,
                supported: true,
                refreshing: false,
                error: resolveConnectedServiceSettingsErrorMessage(failure),
            }),
        );
        release();
    });

    it('settles an accepted refresh on a quota read refusal while retaining the last snapshot', async () => {
        const store = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = store.buildQualifiedQuotaSnapshotScopeKey(context);
        const snapshot = { v: 1, ref, activeAccountId: 'provider-work', fetchedAt: 1, staleAfterMs: 60_000, planLabel: null, accountLabel: null, meters: [] };
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });
        snapshotFixture.mockReturnValue(snapshot);
        const release = store.retainQualifiedQuotaSnapshotPolling(key, context);
        try {
            await flushAsyncTurns();
            getQuotaMock.mockResolvedValue(Response.json({ error: 'not_found' }, { status: 404 }));
            await store.refreshQualifiedQuotaSnapshot(key, context);
            expect(boundary.refresh).toHaveBeenCalledWith(ref);
            expect(store.getQualifiedQuotaSnapshotEntry(key)).toMatchObject({
                snapshot, refreshing: false,
                error: resolveConnectedServiceSettingsErrorMessage({ code: 'not_found' }, { phase: 'usage' }),
            });
        } finally {
            release();
        }
    });

    it('does not claim quota support when the first read fails', async () => {
        const failure = Object.assign(new Error('unavailable'), {
            code: 'connected_account_v4_operation_unsupported',
        });
        getQuotaMock.mockImplementation(async () => Response.json({ error: failure.code }, { status: 400 }));
        const {
            buildQualifiedQuotaSnapshotScopeKey,
            getQualifiedQuotaSnapshotEntry,
            retainQualifiedQuotaSnapshotPolling,
        } = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const context = buildContext('server-a', 1);
        const key = buildQualifiedQuotaSnapshotScopeKey(context);

        const release = retainQualifiedQuotaSnapshotPolling(key, context);
        await flushAsyncTurns();

        expect(getQualifiedQuotaSnapshotEntry(key)).toEqual(
            expect.objectContaining({
                snapshot: null,
                supported: null,
                loading: false,
                error: resolveConnectedServiceSettingsErrorMessage(failure),
            }),
        );
        release();
    });

    it('keeps failed reads idle and recovers immediately through pushes and explicit recovery', async () => {
        vi.useFakeTimers();
        try {
            const snapshot = {
                v: 1,
                ref,
                activeAccountId: 'provider-work',
                fetchedAt: 1,
                staleAfterMs: 30_000,
                planLabel: null,
                accountLabel: null,
                meters: [],
            };
            snapshotFixture.mockReturnValue(snapshot);
            getQuotaMock.mockImplementation(async () => Response.json({ error: 'unavailable' }, { status: 400 }));
            const {
                buildQualifiedQuotaSnapshotScopeKey,
                retainQualifiedQuotaSnapshotPolling,
                getQualifiedQuotaSnapshotEntry,
                reloadQualifiedQuotaSnapshotAfterRecovery,
            } = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
            const context = buildContext('server-a', 1);
            const key = buildQualifiedQuotaSnapshotScopeKey(context);

            const release = retainQualifiedQuotaSnapshotPolling(key, context);
            await flushAsyncTurns();
            expect(getQuotaMock).toHaveBeenCalledTimes(1);

            await vi.waitFor(() => expect(getQualifiedQuotaSnapshotEntry(key).loading).toBe(false));
            await vi.advanceTimersByTimeAsync(120_000);
            await flushAsyncTurns();
            expect(getQuotaMock).toHaveBeenCalledTimes(1);

            getQuotaMock.mockResolvedValue({ ref, sourceResolution });
            const recoveredAt = Date.now();
            snapshotFixture.mockReturnValue({ ...snapshot, fetchedAt: recoveredAt });
            publishHomeAccountChange(getActiveServerSnapshot().serverId,
                [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
            await flushAsyncTurns();
            await vi.waitFor(() => expect(getQualifiedQuotaSnapshotEntry(key)).toMatchObject({
                snapshot: { fetchedAt: recoveredAt }, loading: false, error: null,
            }));
            expect(getQuotaMock).toHaveBeenCalledTimes(2);

            getQuotaMock.mockImplementation(async () => Response.json({ error: 'unavailable' }, { status: 400 }));
            await reloadQualifiedQuotaSnapshotAfterRecovery(context);
            expect(getQuotaMock).toHaveBeenCalledTimes(3);
            expect(getQualifiedQuotaSnapshotEntry(key).loading).toBe(false);
            expect(getQualifiedQuotaSnapshotEntry(key).error).not.toBeNull();
            await vi.advanceTimersByTimeAsync(120_000);
            await flushAsyncTurns();
            expect(getQuotaMock).toHaveBeenCalledTimes(3);

            release();
        } finally {
            vi.useRealTimers();
        }
    });

    it('evicts released entries only once their credential scope is superseded', async () => {
        const snapshot = {
            v: 1,
            ref,
            activeAccountId: 'provider-work',
            fetchedAt: 1,
            staleAfterMs: 60_000,
            planLabel: null,
            accountLabel: null,
            meters: [],
        };
        getQuotaMock.mockResolvedValue({ ref, sourceResolution });
        snapshotFixture.mockReturnValue(snapshot);
        const {
            buildQualifiedQuotaSnapshotScopeKey,
            getQualifiedQuotaSnapshotEntry,
            retainQualifiedQuotaSnapshotPolling,
        } = await import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore');
        const serverA = buildContext('server-a', 1);
        const keyA = buildQualifiedQuotaSnapshotScopeKey(serverA);

        const releaseA = retainQualifiedQuotaSnapshotPolling(keyA, serverA);
        await flushAsyncTurns();
        releaseA();

        // Unmounting the only reader keeps the cached snapshot: remounting the
        // same account under the same credential scope must not flash empty.
        expect(getQualifiedQuotaSnapshotEntry(keyA).snapshot).toEqual(snapshot);

        await boundary.dispose();
        boundary = await switchedHomeHarness();
        installQuotaReadBoundary();
        const serverB = buildContext('server-a', 1);
        const keyB = buildQualifiedQuotaSnapshotScopeKey(serverB);
        const releaseB = retainQualifiedQuotaSnapshotPolling(keyB, serverB);
        await flushAsyncTurns();

        expect(getQualifiedQuotaSnapshotEntry(keyA).snapshot).toBeNull();
        expect(getQualifiedQuotaSnapshotEntry(keyB).snapshot).toEqual(snapshot);
        releaseB();
    });
});
