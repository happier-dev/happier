import { describe, expect, it, vi } from 'vitest';
import type { SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';
// The app entry creates the store before any listing module; this suite loads in the same order.
import { storage } from '@/sync/domains/state/storageStore';

import {
    createSessionListQueryHomeController,
    canSessionListOrdinaryPageAnswerQuery,
    type SessionListQueryHomeState,
    type SessionListQueryPageRequest,
} from './sessionListQueryController';
import { buildSessionListQueryKey } from './sessionListQueryKey';
import { HappyError } from '@/utils/errors/errors';
import { planSyncActionsFromChanges, plannedChangesAffectSessionListQuery, plannedSessionListRowMembershipFacets } from '@/sync/runtime/orchestration/changesPlanner';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { subscribeSessionListQueryHomeInvalidation } from './sessionListQueryInvalidation';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { captureSessionListRetirementFence, wasSessionRetiredSinceFence } from '@/sync/store/domains/sessions';
import { isSessionListQueryHomeCoverageComplete } from './sessionListHomeObservation';
import { resolveSessionListQueryPresentation } from './sessionListIndexPresentation';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';

const QUERY_A: SessionListQueryV1 = {
    v: 1,
    storage: 'active',
    includeInactive: false,
    scope: 'all_accessible',
    attention: 'any',
    audiences: { include: [{ kind: 'team', teamId: 'team-a' }], exclude: [] },
    tagIds: { include: [], exclude: [] },
    includeAttention: true,
    // These progressive-page fixtures return one visible row per response.
    limit: 1,
};

const QUERY_B: SessionListQueryV1 = {
    ...QUERY_A,
    audiences: { include: [{ kind: 'team', teamId: 'team-b' }], exclude: [] },
};

const QUERY_ARCHIVED: SessionListQueryV1 = { ...QUERY_A, storage: 'archived' };
const QUERY_ORDINARY: SessionListQueryV1 = {
    ...QUERY_A,
    scope: 'my_work',
    audiences: { include: [], exclude: [] },
};

const KEY_A = buildSessionListQueryKey('home-a', QUERY_A);
const KEY_B = buildSessionListQueryKey('home-a', QUERY_B);
const KEY_ARCHIVED = buildSessionListQueryKey('home-a', QUERY_ARCHIVED);

function result(
    sessionIds: string[],
    cursors: Partial<Readonly<{
        nextCursor: string | null;
        hasNext: boolean;
        attentionNextCursor: string | null;
        attentionHasNext: boolean;
        current: boolean;
    }>> = {},
) {
    return {
        sessionIds,
        nextCursor: cursors.nextCursor ?? null,
        hasNext: cursors.hasNext ?? false,
        attentionNextCursor: cursors.attentionNextCursor ?? null,
        attentionHasNext: cursors.attentionHasNext ?? false,
        current: cursors.current ?? true,
        source: 'v2' as const,
    };
}

describe('SessionListQueryHomeController', () => {
    it('forwards the declared page hydration, and declares none by default', async () => {
        const hydrations: Array<SessionListQueryPageRequest['hydration']> = [];
        const read = async (hydration?: 'required') => {
            const controller = createSessionListQueryHomeController({
                serverId: 'home-a',
                openCompleteQueryCoverage: async () => null,
                fetchPage: async request => { hydrations.push(request.hydration); return result(['only']); },
            });
            try {
                await controller.update({ query: QUERY_ORDINARY, selected: true, supported: true, online: true,
                    queryMembership: 'rowOnly', ...(hydration ? { hydration } : {}) });
            } finally { controller.dispose(); }
        };
        await read();
        await read('required');
        expect(hydrations).toEqual([undefined, 'required']);
    });

    it('marks a Follow coverage miss before the full fallback walk', async () => {
        const observed: string[] = [];
        const wasEnabled = syncPerformanceTelemetry.isEnabled();
        syncPerformanceTelemetry.configure({ enabled: true });
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            openCompleteQueryCoverage: async () => null,
            fetchPage: async request => {
                if (!request.cursor) {
                    observed.push(...syncPerformanceTelemetry.snapshot().events.map(event => event.name));
                    return result(['first'], { hasNext: true, nextCursor: 'next' });
                }
                return result(['last']);
            },
        });
        try {
            await controller.update({
                query: { ...QUERY_ORDINARY, scope: 'all_accessible', includeAttention: false, accountFollowCandidates: true },
                selected: true, supported: true, online: true, queryMembership: 'rowOnly', readMode: 'complete',
            });
            expect(observed.filter(name => name.startsWith('ui.app.phase.session-follow-'))).toEqual([
                'ui.app.phase.session-follow-coverage-miss', 'ui.app.phase.session-follow-full-walk',
            ]);
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual(['first', 'last']);
        } finally {
            controller.dispose();
            syncPerformanceTelemetry.configure({ enabled: wasEnabled });
        }
    });

    it('reports the full Follow fallback once before paging with performance capture disabled', async () => {
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const wasEnabled = syncPerformanceTelemetry.isEnabled();
        syncPerformanceTelemetry.configure({ enabled: false });
        const warningsAtFirstPage: unknown[][] = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            openCompleteQueryCoverage: async () => null,
            fetchPage: async request => {
                if (request.cursor) return result(['last']);
                warningsAtFirstPage.push(...warning.mock.calls);
                return result(['first'], { hasNext: true, nextCursor: 'next' });
            },
        });
        try {
            await controller.update({
                query: { ...QUERY_ORDINARY, scope: 'all_accessible', includeAttention: false, accountFollowCandidates: true },
                selected: true, supported: true, online: true, queryMembership: 'rowOnly', readMode: 'complete',
            });
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual(['first', 'last']);
            expect(warningsAtFirstPage).toContainEqual(['[sync] Coverage miss → full read.', { owner: 'activity-follow' }]);
            expect(warning.mock.calls.filter(([message]) => message === '[sync] Coverage miss → full read.')).toHaveLength(1);
        } finally {
            controller.dispose();
            syncPerformanceTelemetry.configure({ enabled: wasEnabled });
            warning.mockRestore();
        }
    });

    it('updates a mounted Follow list from its Changes witness without walking the Home again', async () => {
        let currentRows = ['first'];
        let retainedRows: readonly string[] | undefined;
        const readFullPage = vi.fn(async () => result(currentRows));
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: readFullPage,
            openCompleteQueryCoverage: async ({ restore }) => ({
                sessionIds: restore && retainedRows ? currentRows : undefined,
                save: async ids => { retainedRows = ids; },
            }),
        });
        try {
            await controller.update({
                query: { ...QUERY_ORDINARY, scope: 'all_accessible', includeAttention: false, accountFollowCandidates: true },
                selected: true, supported: true, online: true, queryMembership: 'rowOnly', readMode: 'complete',
            });
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual(['first']);
            currentRows = ['new'];
            await controller.refresh();
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual(['new']);
            expect(readFullPage).toHaveBeenCalledTimes(1);
        } finally {
            controller.dispose();
        }
    });

    // P03 ORCH ruling 2026-12-01 10:50Z: a first view reads one candidate window; every further window is a demand
    // (scroll, Load more, Search older). Filling a page through sparse windows drained whole corpora at boot.
    it('reads one candidate window for a first view and the next window only on demand', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage: async request => {
            requests.push(request);
            if (!request.cursor) return result([], { nextCursor: 'window-1', hasNext: true });
            if (request.cursor === 'window-1') return result(['a'], { nextCursor: 'window-2', hasNext: true });
            return result(['b', 'c'], { nextCursor: 'window-3', hasNext: true });
        } });
        try {
            const input = { query: { ...QUERY_ORDINARY, limit: 3 }, selected: true, online: true, supported: true } as const;
            await controller.update(input);
            expect(requests.map(request => request.cursor)).toEqual([undefined]);
            // An empty window with more behind it is "more available", not an empty corpus.
            expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', addresses: [], nextCursor: 'window-1', hasNext: true });
            // Re-applying the same first view is not a new demand.
            await controller.update(input);
            expect(requests).toHaveLength(1);
            await controller.loadNext();
            expect(requests.map(request => request.cursor)).toEqual([undefined, 'window-1']);
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual(['a']);
            expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', nextCursor: 'window-2', hasNext: true });
        } finally { controller.dispose(); }
    });

    it('costs one request per demand on an entirely quiet corpus, never a walk to exhaustion', async () => {
        let requests = 0;
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage: async request => {
            requests += 1;
            const index = Number(request.cursor ?? 0) + 1;
            return result([], { nextCursor: index < 24 ? String(index) : null, hasNext: index < 24 });
        } });
        try {
            await controller.update({ query: { ...QUERY_ORDINARY, limit: 3 }, selected: true, online: true, supported: true });
            expect(requests).toBe(1);
            expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', addresses: [], hasNext: true, nextCursor: '1' });
        } finally { controller.dispose(); }
    });

    it('retains manual pages while an unavailable smart branch keeps coverage partial', async () => {
        const query = { ...QUERY_ORDINARY, membership: { mode: 'filter_or_manual' as const, tagIds: ['member'] } };
        let smartAvailable = false;
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage: async () => ({
            ...result(['manual']), ...(smartAvailable ? {} : { membershipUnavailableReason: 'following' as const }),
        }) });
        try {
            await controller.update({ query, selected: true, online: true, supported: true });
            const state = controller.getSnapshot();
            expect(state.addresses.map(address => address.sessionId)).toEqual(['manual']);
            expect(isSessionListQueryHomeCoverageComplete({ state, requestedQueryKey: buildSessionListQueryKey('home-a', query), query })).toBe(false);
            expect(resolveSessionListQueryPresentation({ selectedServerIds: ['home-a'], statesByServerId: { 'home-a': state },
                coverageComplete: false, retainedRowCount: 1 })).toEqual({ kind: 'partial', unavailableHomes: [{ serverId: 'home-a', reason: 'unsupported' }] });
            smartAvailable = true;
            await controller.refresh();
            expect(isSessionListQueryHomeCoverageComplete({ state: controller.getSnapshot(),
                requestedQueryKey: buildSessionListQueryKey('home-a', query), query })).toBe(true);
        } finally { controller.dispose(); }
    });
    it('keeps manual membership corpora distinct and refuses an ordinary GET adapter', () => {
        const query = { ...QUERY_ORDINARY, membership: { mode: 'filter_or_manual' as const, tagIds: ['b', 'a'],
            filter: { scope: 'all_accessible' as const, attention: 'any' as const, audiences: { include: [], exclude: [] }, tagIds: { include: ['smart-b', 'smart-a'], exclude: [] } } } };
        const key = buildSessionListQueryKey('home-a', query);
        expect(key).toBe(buildSessionListQueryKey('home-a', { ...query, membership: { ...query.membership,
            tagIds: ['a', 'b'], filter: { ...query.membership.filter, tagIds: { include: ['smart-a', 'smart-b'], exclude: [] } } } }));
        expect(key).not.toBe(buildSessionListQueryKey('home-a', { ...query, membership: { ...query.membership, tagIds: ['other'] } }));
        expect(key).not.toBe(buildSessionListQueryKey('home-a', { ...query, membership: { ...query.membership, mode: 'manual_only' } }));
        expect(canSessionListOrdinaryPageAnswerQuery(query)).toBe(false);
    });
    it('publishes zero complete membership changes for equal pages and replaces only one address for a real id change', async () => {
        const rows = Array.from({ length: 1_000 }, (_, index) => `identity-${index}`);
        let requests = 0;
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage: async request => {
            requests++;
            const offset = Number(request.cursor ?? 0);
            return result(rows.slice(offset, offset + 500), offset === 0 ? { hasNext: true, nextCursor: '500' } : {});
        } });
        try {
            await controller.update({ query: QUERY_A, selected: true, online: true, supported: true, readMode: 'complete' });
            const original = controller.getSnapshot().addresses;
            let previous = original;
            let membershipChanges = 0;
            controller.subscribe(() => {
                const next = controller.getSnapshot().addresses;
                if (next !== previous) membershipChanges++;
                previous = next;
            });
            await controller.refresh();
            expect(controller.getSnapshot().addresses).toBe(original);
            expect(membershipChanges).toBe(0);
            rows[500] = 'replaced-id';
            await controller.refresh();
            const changed = controller.getSnapshot().addresses;
            expect(changed.map(address => address.sessionId)).toEqual(rows);
            expect(changed.filter((address, index) => address !== original[index])).toHaveLength(1);
            expect(membershipChanges).toBe(1);
            expect(requests).toBe(6);
        } finally { controller.dispose(); }
    });

    it('keeps a progressive first page and its committed membership when a refetch answers the same ids', async () => {
        const rows = ['one', 'two', 'three'];
        const committed: (readonly string[] | null)[] = [];
        const controller = createSessionListQueryHomeController({ serverId: 'home-a',
            commitMembership: (_key, ids) => { if (committed.at(-1) !== ids) committed.push(ids); },
            fetchPage: async () => result([...rows]) });
        try {
            await controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
            const original = controller.getSnapshot().addresses;
            let previous = original;
            let membershipChanges = 0;
            controller.subscribe(() => {
                const next = controller.getSnapshot().addresses;
                if (next !== previous) membershipChanges++;
                previous = next;
            });
            await controller.refresh();
            await controller.invalidate();
            expect(controller.getSnapshot()).toMatchObject({ phase: 'ready' });
            expect(controller.getSnapshot().addresses).toBe(original);
            expect(membershipChanges).toBe(0);
            expect(committed).toHaveLength(1);
            rows[1] = 'replaced';
            await controller.refresh();
            const changed = controller.getSnapshot().addresses;
            expect(changed.map(address => address.sessionId)).toEqual(rows);
            expect(changed.filter((address, index) => address !== original[index])).toHaveLength(1);
            expect(membershipChanges).toBe(1);
            expect(committed).toHaveLength(2);
        } finally { controller.dispose(); }
    });

    it('publishes the exhausted base corpus to passive readers and retains it through failure and Archive', async () => {
        const published = new Map<string, { ids: readonly string[]; coverage: string | undefined }>();
        let failed = false;
        let requests = 0;
        const controller = createSessionListQueryHomeController({ serverId: 'home-a',
            commitMembership: (key, ids, coverage?: string) => {
                if (ids) published.set(key, { ids, coverage });
                else published.delete(key);
            },
            fetchPage: async (request) => {
                requests++;
                if (failed) throw new Error('Home unreachable');
                if (request.source.kind === 'query' && request.source.body.storage === 'archived') return result(['archived']);
                return request.cursor ? result(['last']) : result(['first'], { nextCursor: 'tail', hasNext: true });
            },
        });
        const input = { query: QUERY_A, selected: true, online: true, supported: true } as const;
        try {
            await controller.update(input);
            expect(published.get(KEY_A)).toEqual({ ids: ['first'], coverage: 'partial' });
            await controller.loadNext();
            const full = published.get(KEY_A);
            expect(full).toEqual({ ids: ['first', 'last'], coverage: 'complete' });
            failed = true;
            await controller.refresh();
            expect(published.get(KEY_A)).toEqual({ ids: full?.ids, coverage: 'retained' });
            expect(published.get(KEY_A)?.ids).toBe(full?.ids);
            failed = false;
            await controller.update({ ...input, query: QUERY_ARCHIVED });
            expect(published.get(KEY_ARCHIVED)).toEqual({ ids: ['archived'], coverage: 'complete' });
            expect(published.get(KEY_A)).toEqual({ ids: full?.ids, coverage: 'retained' });
            expect(requests).toBe(4);
        } finally { controller.dispose(); }
    });

    it('applies a complete read once after ordinary and attention pages exhaust', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const applied: string[][] = [];
        const controller = createSessionListQueryHomeController({ serverId: 'home-a',
            commitMembership: (_key, ids) => { if (ids) applied.push([...ids]); },
            fetchPage: async request => {
                requests.push(request);
                if (request.attentionCursor) return { ...result(['attention']), metadataUpgradeRequiredCount: 3 };
                if (request.cursor) return { ...result(['middle']), metadataUpgradeRequiredCount: 2 };
                return { ...result(['head'], { nextCursor: 'ordinary', hasNext: true,
                    attentionNextCursor: 'attention', attentionHasNext: true }), metadataUpgradeRequiredCount: 1 };
            } });
        try {
            await controller.update({ query: QUERY_A, selected: true, online: true, supported: true, readMode: 'complete' });
            expect(requests.map(request => [request.cursor ?? null, request.attentionCursor ?? null]))
                .toEqual([[null, null], ['ordinary', null], [null, 'attention']]);
            expect(applied).toEqual([['head', 'middle', 'attention']]);
            expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', hasNext: false, attentionHasNext: false,
                metadataUpgradeRequiredCount: 6 });
        } finally { controller.dispose(); }
    });

    it('rechecks early-page retirement at complete commit and retains that answer while queued refresh starts', async () => {
        const tail = createDeferred<ReturnType<typeof result>>();
        const replacement = createDeferred<ReturnType<typeof result>>();
        const previousState = storage.getState();
        let requests = 0;
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage: async () => {
            requests++;
            if (requests === 1) {
                const fence = captureSessionListRetirementFence();
                return { ...result(['keep', 'complete-retired'], { hasNext: true, nextCursor: 'tail' }),
                    isSessionCurrent: (id: string) => !wasSessionRetiredSinceFence(fence, 'home-a', id) };
            }
            return requests === 2 ? tail.promise : replacement.promise;
        } });
        const input = { query: QUERY_A, selected: true, online: true, supported: true, readMode: 'complete' } as const;
        const initial = controller.update(input);
        let invalidation: Promise<void> | undefined;
        try {
            await Promise.resolve();
            expect(requests).toBe(2);
            expect(controller.getSnapshot().appliedQueryKey).toBeNull();
            storage.getState().deleteSession('complete-retired', 'home-a');
            controller.retire('complete-retired');
            invalidation = controller.invalidate('structural');
            tail.resolve(result(['tail']));
            await initial;
            expect(requests).toBe(3);
            expect(controller.getSnapshot()).toMatchObject({ phase: 'refreshing', appliedQueryKey: KEY_A,
                hasNext: false, attentionHasNext: false,
                addresses: [{ serverId: 'home-a', sessionId: 'keep' }, { serverId: 'home-a', sessionId: 'tail' }] });
        } finally {
            controller.dispose();
            tail.resolve(result([]));
            replacement.resolve(result([]));
            await Promise.all([initial, invalidation]);
            storage.setState(previousState, true);
        }
    });

    it.each([{ ids: [] }, { ids: ['one'] }])('keeps a complete answer applied when its queued replacement fails immediately: %j', async ({ ids }) => {
        const first = createDeferred<ReturnType<typeof result>>();
        let requests = 0;
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage: async () => {
            if (++requests === 1) return first.promise;
            throw new Error('Home unavailable');
        } });
        const initial = controller.update({ query: QUERY_A, selected: true, online: true, supported: true, readMode: 'complete' });
        const invalidation = controller.invalidate();
        try {
            first.resolve(result(ids));
            await Promise.all([initial, invalidation]);
            expect(controller.getSnapshot()).toMatchObject({ phase: 'error', appliedQueryKey: KEY_A,
                hasNext: false, attentionHasNext: false });
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual(ids);
        } finally { controller.dispose(); first.resolve(result([])); await Promise.all([initial, invalidation]); }
    });

    it('keeps the last complete answer after a continuation fails and restarts the whole read on retry', async () => {
        const requests: Array<string | null> = [];
        let failing = false;
        let version = 'old';
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage: async request => {
            requests.push(request.cursor ?? null);
            if (request.cursor && failing) throw new Error('Home unavailable');
            return request.cursor ? result([`${version}-tail`]) : result([`${version}-head`], { hasNext: true, nextCursor: 'tail' });
        } });
        try {
            await controller.update({ query: QUERY_A, selected: true, online: true, supported: true, readMode: 'complete' });
            const answer = controller.getSnapshot().addresses;
            failing = true;
            version = 'new';
            await controller.refresh();
            expect(controller.getSnapshot()).toMatchObject({ phase: 'error', failedOperation: 'replace' });
            expect(controller.getSnapshot().addresses).toBe(answer);
            expect(answer.map(address => address.sessionId)).toEqual(['old-head', 'old-tail']);
            failing = false;
            await controller.retry();
            expect(requests).toEqual([null, 'tail', null, 'tail', null, 'tail']);
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual(['new-head', 'new-tail']);
        } finally { controller.dispose(); }
    });

    it.each(['ordinary', 'attention'] as const)('rejects a non-advancing complete %s cursor without applying a prefix', async family => {
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage: async () => result(['prefix'],
            family === 'ordinary' ? { hasNext: true, nextCursor: 'same' } : { attentionHasNext: true, attentionNextCursor: 'same' }) });
        try {
            await controller.update({ query: QUERY_A, selected: true, online: true, supported: true, readMode: 'complete' });
            expect(controller.getSnapshot()).toMatchObject({ phase: 'error', failureReason: 'cursor_not_advancing',
                appliedQueryKey: null, addresses: [] });
        } finally { controller.dispose(); }
    });

    it('withdraws a progressive prefix when complete mode replaces an in-flight continuation', async () => {
        const held = createDeferred<ReturnType<typeof result>>();
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage: async request => {
            requests.push(request);
            if (requests.length === 1) return result(['prefix'], { hasNext: true, nextCursor: 'tail' });
            if (requests.length === 2) return held.promise;
            return result(['complete']);
        } });
        const input = { query: QUERY_A, selected: true, online: true, supported: true } as const;
        let pending: Promise<void> | undefined;
        try {
            await controller.update(input);
            pending = controller.loadNext();
            await controller.update({ ...input, readMode: 'complete' });
            expect(requests[1]?.signal.aborted).toBe(true);
            expect(requests[2]?.cursor).toBeUndefined();
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual(['complete']);
            held.resolve(result(['late-prefix-tail']));
            await pending;
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual(['complete']);
        } finally { controller.dispose(); held.resolve(result([])); await pending; }
    });

    it.each(['offline', 'support', 'dispose'] as const)('fences a complete read between pages on %s retirement', async reason => {
        const held = createDeferred<ReturnType<typeof result>>();
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage: async request => {
            requests.push(request);
            return requests.length === 1 ? result(['prefix'], { hasNext: true, nextCursor: 'tail' }) : held.promise;
        } });
        const input = { query: QUERY_A, selected: true, online: true, supported: true, readMode: 'complete' } as const;
        const initial = controller.update(input);
        try {
            await Promise.resolve();
            expect(requests).toHaveLength(2);
            if (reason === 'dispose') controller.dispose();
            else await controller.update({ ...input, ...(reason === 'offline' ? { online: false } : { supported: false }) });
            expect(requests[1]?.signal.aborted).toBe(true);
            held.resolve(result(['late-tail']));
            await initial;
            expect(controller.getSnapshot().addresses).toEqual([]);
            expect(controller.getSnapshot().appliedQueryKey).toBeNull();
        } finally { controller.dispose(); held.resolve(result([])); await initial; }
    });

    it('keeps a settled 1,000-row receiver corpus through row-only arrivals and pages only the changed Home', async () => {
        const requests: Array<{ serverId: string; cursor: string | null }> = [];
        const rows = Array.from({ length: 1_000 }, (_, index) => `session-${index}`);
        const query: SessionListQueryV1 = { ...QUERY_ORDINARY, scope: 'all_accessible', includeInactive: true, includeAttention: false, limit: 50 };
        const makeController = (serverId: string) => createSessionListQueryHomeController({ serverId,
            fetchPage: async request => {
                requests.push({ serverId, cursor: request.cursor ?? null });
                const offset = Number(request.cursor ?? 0);
                const next = offset + (request.limit ?? 50);
                return result(rows.slice(offset, next), { hasNext: next < rows.length, nextCursor: next < rows.length ? String(next) : null });
            },
        });
        const changed = makeController('home-a');
        const untouched = makeController('home-b');
        const controllers = new Map([['home-a', changed], ['home-b', untouched]]);
        const unsubscribe = subscribeSessionListQueryHomeInvalidation(() => controllers);
        // The receiver's passive effect demands the next ready page until its corpus is settled.
        const settle = async () => {
            for (const controller of controllers.values()) {
                await controller.loadNext();
                while (controller.getSnapshot().phase === 'ready' && controller.getSnapshot().hasNext) await controller.loadNext();
            }
        };
        const input = { query, selected: true, online: true, supported: true, queryMembership: 'rowOnly' } as const;
        try {
            await Promise.all([...controllers.values()].map(controller => controller.update(input)));
            await settle();
            expect(requests).toHaveLength(40);
            const settledA = changed.getSnapshot();
            const settledB = untouched.getSnapshot();
            requests.length = 0;
            for (let index = 0; index < 32; index++) {
                // Real detailed catch-up classifies a known-row transcript/metadata write.
                const plan = planSyncActionsFromChanges([{ cursor: index + 1, kind: 'session',
                    entityId: rows[index]!, changedAt: index + 1, hint: { lastMessageSeq: index + 1, lastMessageId: `message-${index}` } }],
                { isSessionListMember: id => rows.includes(id) });
                expect(plannedChangesAffectSessionListQuery(plan)).toBe('structural');
                publishHomeAccountChange('home-a', plan.sessionRowRefreshIds, {
                    changeKinds: ['session'], sessionListQueryAffects: plannedChangesAffectSessionListQuery(plan),
                });
                await changed.update({ ...input, query: { ...query } });
                await settle();
            }
            expect(requests).toHaveLength(0);
            expect(changed.getSnapshot()).toBe(settledA);
            expect(untouched.getSnapshot()).toBe(settledB);

            // A real membership change still re-reads every demanded page of exactly that Home.
            rows.push('new-session');
            publishHomeAccountChange('home-a', ['new-session'], { changeKinds: ['session'], sessionListQueryAffects: true });
            await settle();
            expect(requests).toHaveLength(21);
            expect(new Set(requests.map(request => request.serverId))).toEqual(new Set(['home-a']));
            expect(changed.getSnapshot().addresses).toHaveLength(1_001);
            expect(changed.getSnapshot().addresses.at(-1)?.sessionId).toBe('new-session');
            expect(untouched.getSnapshot()).toBe(settledB);
        } finally {
            unsubscribe();
            for (const controller of controllers.values()) controller.dispose();
        }
    });

    it('pages nothing for a Project corpus through streamed row writes and Machine changes, but re-reads movable membership', async () => {
        const requests: string[] = [];
        const projectQuery: SessionListQueryV1 = { ...QUERY_ORDINARY, scope: 'all_accessible', includeInactive: true,
            includeAttention: false, projectKeys: { include: ['project-a'], exclude: [] } };
        const attentionQuery: SessionListQueryV1 = { ...QUERY_ORDINARY, scope: 'all_accessible', includeInactive: true,
            includeAttention: false, attention: 'needs_my_attention' };
        const project = createSessionListQueryHomeController({ serverId: 'home-a',
            fetchPage: async () => { requests.push('project'); return result(['session-1']); } });
        const attention = createSessionListQueryHomeController({ serverId: 'home-b',
            fetchPage: async () => { requests.push('attention'); return result(['session-1']); } });
        const controllers = new Map([['home-a', project], ['home-b', attention]]);
        const unsubscribe = subscribeSessionListQueryHomeInvalidation(() => controllers);
        // Mirrors the focused-Home catch-up publication of each consumed page.
        const publishPage = (serverId: string, changes: Parameters<typeof planSyncActionsFromChanges>[0]) => {
            const plan = planSyncActionsFromChanges(changes, { isSessionListMember: id => id === 'session-1' });
            publishHomeAccountChange(serverId, changes.map(change => change.entityId), {
                feedPageConsumed: true, changeKinds: changes.map(change => change.kind),
                sessionListQueryAffects: plannedChangesAffectSessionListQuery(plan),
                sessionListRowFacets: plannedSessionListRowMembershipFacets(plan),
            });
        };
        try {
            await project.update({ query: projectQuery, selected: true, online: true, supported: true });
            await attention.update({ query: attentionQuery, selected: true, online: true, supported: true });
            requests.length = 0;
            for (let index = 1; index <= 20; index++) {
                publishPage('home-a', [
                    { cursor: index * 3, kind: 'session', entityId: 'session-1', changedAt: index, hint: { lastMessageSeq: index, lastMessageId: `m-${index}` } },
                    { cursor: index * 3 + 1, kind: 'session', entityId: 'session-1', changedAt: index, hint: { agentStateVersion: index } },
                    { cursor: index * 3 + 2, kind: 'machine', entityId: 'machine-1', changedAt: index },
                ]);
                await project.update({ query: { ...projectQuery }, selected: true, online: true, supported: true });
            }
            // 20 streamed turns of transcript, Agent-state and Machine rows: zero Project list re-reads.
            expect(requests).toEqual([]);

            // A metadata write can move the Project key, so that corpus still re-reads.
            publishPage('home-a', [{ cursor: 100, kind: 'session', entityId: 'session-1', changedAt: 100, hint: { metadataVersion: 7 } }]);
            await project.update({ query: { ...projectQuery }, selected: true, online: true, supported: true });
            expect(requests).toEqual(['project']);

            // An attention corpus is decided by the batch-read row's published attention
            // fact, so it is placed in place (sessionListRowPlacement) rather than re-read.
            publishPage('home-b', [{ cursor: 101, kind: 'session', entityId: 'session-1', changedAt: 101, hint: { lastMessageSeq: 50, lastMessageId: 'm-50' } }]);
            await attention.update({ query: { ...attentionQuery }, selected: true, online: true, supported: true });
            expect(requests).toEqual(['project']);
        } finally {
            unsubscribe();
            project.dispose();
            attention.dispose();
        }
    });

    it.each([
        { includeInactive: false }, { includeAttention: true }, { attention: 'needs_my_attention' as const },
    ])('leaves a row-decided all-accessible corpus to in-place placement after a row write: %j', async selector => {
        let pages = 0;
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage: async () => {
            pages++;
            return result(['before']);
        } });
        try {
            await controller.update({ query: { ...QUERY_ORDINARY, scope: 'all_accessible', includeInactive: true,
                includeAttention: false, ...selector }, selected: true, online: true, supported: true });
            await controller.invalidate('structural');
            expect(pages).toBe(1);
        } finally { controller.dispose(); }
    });

    it.each([
        { scope: 'following' as const }, { tagIds: { include: ['tag-a'], exclude: [] } }, { folderIds: ['folder-a'] },
        { projectKeys: { include: ['project-a'], exclude: [] } },
        { audiences: QUERY_A.audiences }, { coordinator: 'coordinator' as const }, { underSessionId: 'parent' },
    ])('refreshes a row-dependent all-accessible corpus after a row write: %j', async selector => {
        let pages = 0;
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage: async () => {
            pages++;
            return result(pages === 1 ? ['before'] : ['after']);
        } });
        try {
            await controller.update({ query: { ...QUERY_ORDINARY, scope: 'all_accessible', includeInactive: true,
                includeAttention: false, ...selector }, selected: true, online: true, supported: true });
            await controller.invalidate('structural');
            expect(pages).toBe(2);
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual(['after']);
        } finally { controller.dispose(); }
    });

    it.each([
        { error: new HappyError('Invalid response', false, { code: 'invalid_response' }), reason: 'response', code: 'invalid_response' },
        { error: { status: 503, code: 'list_failed' }, reason: 'response', code: 'list_failed' },
        { error: { status: 404 }, reason: 'response', code: null },
        { error: { status: 429 }, reason: 'response', code: null },
        { error: new TypeError('Failed to fetch'), reason: 'network', code: null },
        { error: { status: 0, code: 'ECONNRESET' }, reason: 'network', code: 'ECONNRESET' },
    ])('classifies a failed page as $reason for $error', async ({ error, reason, code }) => {
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async () => { throw error; },
        });
        try {
            await controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
            expect(controller.getSnapshot()).toMatchObject({
                phase: 'error', failureReason: reason, failureCode: code, failedOperation: 'replace',
            });
        } finally { controller.dispose(); }
    });

    it('replaces membership when accepted Project selection changes and cannot broaden it to an ordinary GET', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage: async request => {
            requests.push(request);
            return result([request.source.kind === 'query' ? request.source.body.projectKeys?.include[0] ?? 'all' : 'ordinary']);
        } });
        const update = (include: string[]) => controller.update({ query: { ...QUERY_ORDINARY, projectKeys: { include, exclude: [] } },
            selected: true, online: true, supported: true });
        try {
            expect(canSessionListOrdinaryPageAnswerQuery({ ...QUERY_ORDINARY, projectKeys: { include: ['one'], exclude: [] } })).toBe(false);
            await update(['one', 'two']);
            await update(['two', 'one']);
            expect(requests).toHaveLength(1);
            await update(['different']);
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual(['different']);
            expect(requests).toHaveLength(2);
        } finally { controller.dispose(); }
    });

    it('changes structural Section corpus before paging and refetches on switch-back without per-space caching', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage: async request => {
            requests.push(request);
            return result([request.source.kind === 'query' ? request.source.body.folderIds?.[0] ?? 'all' : 'ordinary']);
        } });
        const update = (folderIds: string[]) => controller.update({ query: { ...QUERY_A, folderIds },
            selected: true, online: true, supported: true });
        try {
            expect(canSessionListOrdinaryPageAnswerQuery({ ...QUERY_ORDINARY, folderIds: ['one'] })).toBe(false);
            await update(['one', 'two']);
            await update(['two', 'one', 'one']);
            expect(requests).toHaveLength(1);
            await update(['different']);
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual(['different']);
            await update(['one', 'two']);
            expect(requests).toHaveLength(3);
            expect(requests.every(request => request.cursor === undefined && request.attentionCursor === undefined)).toBe(true);
        } finally { controller.dispose(); }
    });
    it('publishes currentness independently of corpus changes and retains the ordinary success fallback through first failure', async () => {
        let failing = true;
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a', now: () => 3_000,
            fetchPage: async () => {
                if (failing) throw new Error('Home unavailable');
                return result(['one', 'two']);
            },
        });
        try {
            controller.observeOrdinaryLastSuccessAt(1_000);
            await controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
            expect(controller.getSnapshot().homeObservation).toEqual({ phase: 'error', lastSuccessAt: 1_000 });
            controller.observeOrdinaryLastSuccessAt(2_000);
            expect(controller.getSnapshot().homeObservation).toEqual({ phase: 'error', lastSuccessAt: 2_000 });
            failing = false;
            await controller.retry();
            const success = controller.getSnapshot().homeObservation;
            expect(success).toEqual({ phase: 'ready', lastSuccessAt: 3_000 });
            controller.retire('two');
            controller.observeOrdinaryLastSuccessAt(4_000);
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual(['one']);
            expect(controller.getSnapshot().homeObservation).toBe(success);
            failing = true;
            await controller.refresh();
            expect(controller.getSnapshot().homeObservation).toEqual({ phase: 'error', lastSuccessAt: 3_000 });
        } finally { controller.dispose(); }
    });

    it.each(['replace', 'ordinary', 'attention'] as const)('retries the failed %s operation and clears its recovery state after success', async (operation) => {
        const requests: SessionListQueryPageRequest[] = [];
        let failing = false;
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async request => {
                requests.push(request);
                if (failing) throw new Error('Home unavailable');
                if (request.cursor || request.attentionCursor) return result(['tail']);
                return result(['head'], operation === 'attention'
                    ? { attentionNextCursor: 'attention-next', attentionHasNext: true }
                    : { nextCursor: 'ordinary-next', hasNext: true });
            },
        });
        await controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
        failing = true;
        await (operation === 'replace' ? controller.invalidate() : controller.loadNext());
        expect(controller.getSnapshot()).toMatchObject({ phase: 'error', failedOperation: operation });
        const failedRequest = requests.at(-1)!;
        failing = false;
        await controller.retry();
        expect(requests.at(-1)).toMatchObject({
            ...(operation === 'ordinary' ? { cursor: failedRequest.cursor } : {}),
            ...(operation === 'attention' ? { attentionCursor: failedRequest.attentionCursor } : {}),
        });
        if (operation === 'replace') {
            expect(requests.at(-1)?.cursor).toBeUndefined();
            expect(requests.at(-1)?.attentionCursor).toBeUndefined();
        }
        expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', failedOperation: undefined });
        controller.dispose();
    });

    it('settles an offline Home before feature discovery and keeps a reachable undecided Home pending', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async request => {
                requests.push(request);
                return result(['bot-a']);
            },
        });
        const input = { query: QUERY_A, selected: true, supported: null } as const;
        await controller.update({ ...input, online: false });
        expect(controller.getSnapshot()).toMatchObject({ phase: 'offline', addresses: [] });
        expect(requests).toEqual([]);
        await controller.update({ ...input, online: true });
        expect(controller.getSnapshot().phase).toBe('idle');
        expect(requests).toEqual([]);
        await controller.update({ ...input, online: true, supported: true });
        expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', addresses: [{ serverId: 'home-a', sessionId: 'bot-a' }] });
    });

    it('does not notify when the same unavailable input is re-applied', async () => {
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async () => result(['row-a']),
        });
        let notifications = 0;
        controller.subscribe(() => { notifications += 1; });
        for (const online of [false, null] as const) {
            await controller.update({ query: QUERY_A, selected: true, online, supported: true });
            const settled = controller.getSnapshot();
            notifications = 0;
            // Surfaces re-apply their input on every socket or machine-status change.
            await controller.update({ query: QUERY_A, selected: true, online, supported: true });
            await controller.update({ query: QUERY_A, selected: true, online, supported: true });
            expect(notifications).toBe(0);
            expect(controller.getSnapshot()).toBe(settled);
        }
    });

    it('skips a row-level (structural-only) invalidation for a corpus the ordinary list can answer', async () => {
        let requests = 0;
        const makeController = () => createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async () => {
                requests += 1;
                return result(['row-a']);
            },
        });
        const ordinary = makeController();
        await ordinary.update({ query: QUERY_ORDINARY, selected: true, online: true, supported: true });
        const structural = makeController();
        await structural.update({ query: QUERY_A, selected: true, online: true, supported: true });
        requests = 0;

        await ordinary.invalidate('structural');
        expect(requests).toBe(0);
        expect(ordinary.getSnapshot().phase).toBe('ready');

        await structural.invalidate('structural');
        expect(requests).toBe(1);

        await ordinary.invalidate();
        expect(requests).toBe(2);
    });

    it.each([401, 403, 503])('retains stale membership only while access permits it after HTTP %s', async (status) => {
        let failure: { status: number } | null = null;
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async () => {
                if (failure) throw failure;
                return result(['private-row'], {
                    nextCursor: 'ordinary-next', hasNext: true,
                    attentionNextCursor: 'attention-next', attentionHasNext: true,
                });
            },
        });
        await controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
        failure = { status };
        await controller.refresh();

        expect(controller.getSnapshot()).toMatchObject(status === 503 ? {
            addresses: [{ serverId: 'home-a', sessionId: 'private-row' }],
            nextCursor: 'ordinary-next', hasNext: true,
            attentionNextCursor: 'attention-next', attentionHasNext: true,
            phase: 'error', failureReason: 'response',
        } : {
            addresses: [], appliedQueryKey: null, freshnessAt: null,
            nextCursor: null, hasNext: false,
            attentionNextCursor: null, attentionHasNext: false,
            phase: 'error', failureReason: 'access_denied',
        });

        failure = null;
        await controller.refresh();
        expect(controller.getSnapshot()).toMatchObject({
            addresses: [{ serverId: 'home-a', sessionId: 'private-row' }],
            appliedQueryKey: KEY_A, phase: 'ready', failureReason: null,
        });
    });

    it('lets the first page land when the same input is re-applied while it is in flight', async () => {
        // The sessions surface re-applies its input on unrelated renders. Re-applying an identical
        // query before the first page lands must not abort and restart that page: on a busy Account
        // the list would never leave its skeleton.
        const requests: SessionListQueryPageRequest[] = [];
        let release!: () => void;
        const firstPageHeld = new Promise<void>((resolve) => { release = resolve; });
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async (request) => {
                requests.push(request);
                await firstPageHeld;
                return result(['row-1']);
            },
        });
        const input = { query: QUERY_ORDINARY, selected: true, online: true, supported: true } as const;
        const first = controller.update(input);
        await Promise.resolve();
        const again = controller.update({ ...input });
        release();
        await Promise.all([first, again]);

        expect(requests).toHaveLength(1);
        expect(requests[0]?.signal.aborted).toBe(false);
        expect(controller.getSnapshot()).toMatchObject({
            addresses: [{ serverId: 'home-a', sessionId: 'row-1' }],
            phase: 'ready',
        });
    });

    it('ignores a slow old query after a newer query becomes current', async () => {
        let resolveA!: (value: ReturnType<typeof result>) => void;
        const slowA = new Promise<ReturnType<typeof result>>((resolve) => {
            resolveA = resolve;
        });
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async ({ source }) => source.kind === 'query' && source.body.audiences.include[0]?.kind === 'team'
                && source.body.audiences.include[0].teamId === 'team-a'
                ? slowA
                : result(['b']),
            now: () => 100,
        });

        const first = controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
        const second = controller.update({ query: QUERY_B, selected: true, online: true, supported: true });
        await second;
        resolveA(result(['a']));
        await first;

        expect(controller.getSnapshot()).toMatchObject({
            requestedQueryKey: KEY_B,
            appliedQueryKey: KEY_B,
            addresses: [{ serverId: 'home-a', sessionId: 'b' }],
            phase: 'ready',
        });
    });

    it('keeps pull-to-refresh pending until its queued replacement finishes', async () => {
        const resolvers: Array<(value: ReturnType<typeof result>) => void> = [];
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: (request) => {
                requests.push(request);
                return new Promise((resolve) => resolvers.push(resolve));
            },
        });

        const initial = controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
        let refreshSettled = false;
        const refresh = controller.refresh().then(() => { refreshSettled = true; });

        resolvers[0]!(result(['stale']));
        await initial;
        expect(requests).toHaveLength(2);
        expect(refreshSettled).toBe(false);

        resolvers[1]!(result(['fresh']));
        await refresh;
        expect(refreshSettled).toBe(true);
        expect(controller.getSnapshot()).toMatchObject({
            addresses: [{ serverId: 'home-a', sessionId: 'fresh' }],
            phase: 'ready',
        });
    });

    it('keeps invalidation pending until its queued replacement applies membership', async () => {
        const resolvers: Array<(value: ReturnType<typeof result>) => void> = [];
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: (request) => {
                requests.push(request);
                return new Promise((resolve) => resolvers.push(resolve));
            },
        });

        const initial = controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
        // Consumed as the declared promise, without a cast: a fire-and-forget
        // `void` return would not compile here. Settlement is recorded with the
        // snapshot observed at that instant, so an implementation that resolved
        // when the replacement *starts* — rather than when its membership
        // applies — would be caught by the recorded phase.
        const settlements: SessionListQueryHomeState[] = [];
        const invalidation = controller.invalidate().then(() => {
            settlements.push(controller.getSnapshot());
        });

        resolvers[0]!(result(['stale']));
        await initial;
        expect(requests).toHaveLength(2);
        expect(settlements).toHaveLength(0);

        resolvers[1]!(result(['fresh']));
        await invalidation;
        expect(settlements).toHaveLength(1);
        expect(settlements[0]).toMatchObject({
            addresses: [{ serverId: 'home-a', sessionId: 'fresh' }],
            appliedQueryKey: KEY_A,
            phase: 'ready',
        });
    });

    it('resolves an invalidation whose queued replacement fails, so a void caller cannot reject', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        let finishInitial!: (value: ReturnType<typeof result>) => void;
        let failReplacement!: (error: Error) => void;
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: (request) => {
                requests.push(request);
                if (requests.length === 1) {
                    return new Promise((resolve) => { finishInitial = resolve; });
                }
                // Held, not eagerly rejected: the queued replacement must still be
                // in flight when settlement is asserted below, so this proves
                // chaining rather than a microtask-ordering coincidence.
                return new Promise((_resolve, reject) => { failReplacement = reject; });
            },
        });

        const initial = controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
        const settlements: SessionListQueryHomeState[] = [];
        const rejections: unknown[] = [];
        const invalidation = controller.invalidate().then(
            () => { settlements.push(controller.getSnapshot()); },
            (error: unknown) => { rejections.push(error); },
        );

        finishInitial(result(['stale']));
        await initial;
        expect(requests).toHaveLength(2);
        expect(settlements).toHaveLength(0);

        failReplacement(new Error('replacement failed'));
        await invalidation;
        // The failed replacement is reported through the typed snapshot, never as
        // a rejected invalidation: `void controller.invalidate()` is the intended
        // fire-and-forget form at the Account-change and reminder leaves, and a
        // rejecting promise there would surface as an unhandled rejection.
        expect(rejections).toEqual([]);
        expect(settlements).toEqual([expect.objectContaining({
            phase: 'error',
            failureReason: 'network',
            addresses: [{ serverId: 'home-a', sessionId: 'stale' }],
        })]);
    });

    it('settles an in-flight invalidation without a replacement when the Home goes offline', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        let finishInitial!: (value: ReturnType<typeof result>) => void;
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: (request) => {
                requests.push(request);
                return new Promise((resolve) => { finishInitial = resolve; });
            },
        });
        const online = { query: QUERY_A, selected: true, online: true, supported: true };

        const initial = controller.update(online);
        const settlements: SessionListQueryHomeState[] = [];
        const rejections: unknown[] = [];
        const invalidation = controller.invalidate().then(
            () => { settlements.push(controller.getSnapshot()); },
            (error: unknown) => { rejections.push(error); },
        );

        await controller.update({ ...online, online: false });
        expect(requests[0]?.signal.aborted).toBe(true);
        finishInitial(result(['stale']));
        await initial;
        await invalidation;

        // The queued refresh cannot survive the request that lost currentness, so
        // no replacement is issued — but the promise the caller already holds must
        // still settle rather than hang behind a refresh that will never run.
        expect(requests).toHaveLength(1);
        expect(rejections).toEqual([]);
        expect(settlements).toEqual([expect.objectContaining({ phase: 'offline' })]);
    });

    it('settles an in-flight invalidation when the controller is disposed', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        let finishInitial!: (value: ReturnType<typeof result>) => void;
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: (request) => {
                requests.push(request);
                return new Promise((resolve) => { finishInitial = resolve; });
            },
        });

        const initial = controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
        let settled = false;
        const rejections: unknown[] = [];
        const invalidation = controller.invalidate().then(
            () => { settled = true; },
            (error: unknown) => { rejections.push(error); },
        );

        controller.dispose();
        expect(requests[0]?.signal.aborted).toBe(true);
        finishInitial(result(['stale']));
        await initial;
        await invalidation;

        // Disposal drops the queued refresh. The promise a caller already holds
        // must still resolve, so the `void controller.invalidate()` leaves cannot
        // leak a forever-pending chain or an unhandled rejection past teardown.
        expect(requests).toHaveLength(1);
        expect(settled).toBe(true);
        expect(rejections).toEqual([]);
    });

    it('never applies a late replacement after its settled membership lifetime is disposed', async () => {
        let finishReplacement!: (value: ReturnType<typeof result>) => void;
        let requestCount = 0;
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: () => {
                requestCount += 1;
                if (requestCount === 1) {
                    return Promise.resolve(result(['account-a'], {
                        nextCursor: 'account-a-next',
                        hasNext: true,
                    }));
                }
                return new Promise((resolve) => { finishReplacement = resolve; });
            },
        });

        await controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
        const replacement = controller.refresh();
        controller.dispose();
        finishReplacement(result(['account-a-late'], {
            nextCursor: 'late-next',
            hasNext: true,
        }));
        await replacement;

        expect(controller.getSnapshot()).toMatchObject({
            addresses: [{ serverId: 'home-a', sessionId: 'account-a' }],
            nextCursor: 'account-a-next',
        });
    });

    it('continues attention independently, preserves the ordinary frontier, and stops a repeated cursor', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async (request) => {
                requests.push(request);
                if (requests.length === 1) {
                    return result(['first'], {
                        nextCursor: 'ordinary-1',
                        hasNext: true,
                        attentionNextCursor: 'attention-1',
                        attentionHasNext: true,
                    });
                }
                if (requests.length === 2) {
                    return result(['ordinary-row'], {
                        nextCursor: null,
                        hasNext: false,
                    });
                }
                return result(['attention-row'], {
                    attentionNextCursor: 'attention-1',
                    attentionHasNext: true,
                });
            },
        });

        await controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
        await controller.loadNext();
        expect(controller.getSnapshot()).toMatchObject({
            nextCursor: null,
            hasNext: false,
            attentionNextCursor: 'attention-1',
            attentionHasNext: true,
        });

        await controller.loadNext();
        expect(requests[2]?.attentionCursor).toBe('attention-1');
        expect('cursor' in requests[2]!).toBe(false);
        expect(controller.getSnapshot()).toMatchObject({
            addresses: [
                { serverId: 'home-a', sessionId: 'first' },
                { serverId: 'home-a', sessionId: 'ordinary-row' },
                { serverId: 'home-a', sessionId: 'attention-row' },
            ],
            phase: 'error',
            failureReason: 'cursor_not_advancing',
            nextCursor: null,
            hasNext: false,
            attentionNextCursor: null,
            attentionHasNext: false,
        });
    });

    it('retains membership while offline and marks an unselected Home explicitly', async () => {
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async () => result(['one']),
        });
        await controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
        await controller.update({ query: QUERY_A, selected: true, online: false, supported: true });
        expect(controller.getSnapshot()).toMatchObject({
            phase: 'offline',
            addresses: [{ serverId: 'home-a', sessionId: 'one' }],
        });

        await controller.update({ query: QUERY_A, selected: false, online: true, supported: true });
        expect(controller.getSnapshot()).toMatchObject({
            phase: 'not_selected',
            addresses: [{ serverId: 'home-a', sessionId: 'one' }],
        });
    });

    it('keeps a row placement that lands while a replacement read is in flight', async () => {
        // P03-RECONNECT-REST: after a return, rows that left the corpus while its re-read was in
        // flight came back when that read (answered before the change) published, and stayed for minutes.
        const facts = (active: boolean, sortKey: number) => ({ sortKey, pinned: false, needsAttention: false, archived: false,
            active, relevant: true, ownerOrDirect: true });
        const sortKeys: Record<string, number> = { a: 30, b: 20, c: 10, d: 25 };
        let reads = 0;
        const held = createDeferred<ReturnType<typeof result>>();
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async () => (++reads === 1 ? result(['a', 'b', 'c']) : held.promise),
        });
        const online = { query: QUERY_ORDINARY, selected: true, online: true, supported: true };
        await controller.update(online);
        const replacing = controller.refresh();
        // Presence recovery reads b (now inactive) and d (newly active) while the re-read is in flight.
        controller.place([{ sessionId: 'b', facts: facts(false, 20) }, { sessionId: 'd', facts: facts(true, 25) }],
            sessionId => sortKeys[sessionId] ?? null);
        // The server answered the re-read before those changes.
        held.resolve(result(['a', 'b', 'c']));
        await replacing;

        expect(reads).toBe(2);
        expect(controller.getSnapshot()).toMatchObject({
            phase: 'ready',
            addresses: [
                { serverId: 'home-a', sessionId: 'a' },
                { serverId: 'home-a', sessionId: 'd' },
                { serverId: 'home-a', sessionId: 'c' },
            ],
        });
    });

    it('keeps a current corpus through an outage that missed no change, and still places fresh rows', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async (request) => {
                requests.push(request);
                return result(['older', 'oldest']);
            },
        });
        const online = { query: QUERY_ORDINARY, selected: true, online: true, supported: true };
        await controller.update(online);
        const held = controller.getSnapshot();

        await controller.update({ ...online, online: false });
        // The recovered presence of a row arrives over HTTP while the socket is still down.
        controller.place([{
            sessionId: 'newest',
            facts: { sortKey: 30, pinned: false, needsAttention: false, archived: false, active: true, relevant: true, ownerOrDirect: true },
        }], (sessionId) => (sessionId === 'older' ? 20 : 10));
        // A row write this row-decided corpus places from the batch read, and a reconnect
        // wake that asks only for a lost answer, are not missed changes.
        await controller.invalidate('structural');
        await controller.invalidate('recover');
        await controller.update(online);

        // Foreground recovery re-reads what can have changed (the changes catch-up and
        // presence placement), not the whole corpus it already held.
        expect(requests).toHaveLength(1);
        expect(controller.getSnapshot()).toMatchObject({
            phase: 'ready',
            appliedQueryKey: held.appliedQueryKey,
            addresses: [
                { serverId: 'home-a', sessionId: 'newest' },
                { serverId: 'home-a', sessionId: 'older' },
                { serverId: 'home-a', sessionId: 'oldest' },
            ],
        });

        // A corpus whose read was still in flight when the transport dropped is not current.
        let finish!: (value: ReturnType<typeof result>) => void;
        const pending = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: (request) => {
                requests.push(request);
                if (requests.length === 2) return new Promise((resolve) => { finish = resolve; });
                return Promise.resolve(result(['fresh']));
            },
        });
        const first = pending.update(online);
        await pending.update({ ...online, online: false });
        finish(result(['stale']));
        await first;
        await pending.update(online);
        expect(requests).toHaveLength(3);
        expect(pending.getSnapshot()).toMatchObject({ phase: 'ready', addresses: [{ serverId: 'home-a', sessionId: 'fresh' }] });
    });

    it('replaces a settled offline corpus immediately on reconnect without reusing either cursor', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        let finishReconnect!: (value: ReturnType<typeof result>) => void;
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: (request) => {
                requests.push(request);
                if (requests.length === 1) {
                    return Promise.resolve(result(['stale'], {
                        nextCursor: 'ordinary-next',
                        hasNext: true,
                        attentionNextCursor: 'attention-next',
                        attentionHasNext: true,
                    }));
                }
                return new Promise((resolve) => { finishReconnect = resolve; });
            },
        });
        const online = { query: QUERY_A, selected: true, online: true, supported: true };

        await controller.update(online);
        await controller.update({ ...online, online: false });
        expect(controller.getSnapshot()).toMatchObject({
            phase: 'offline',
            addresses: [{ serverId: 'home-a', sessionId: 'stale' }],
            nextCursor: 'ordinary-next',
            attentionNextCursor: 'attention-next',
        });
        // A change reached this Home while its corpus could not read it.
        await controller.invalidate();
        expect(requests).toHaveLength(1);

        const reconnect = controller.update(online);
        expect(requests).toHaveLength(2);
        expect(requests[1]?.cursor).toBeUndefined();
        expect(requests[1]?.attentionCursor).toBeUndefined();
        expect(controller.getSnapshot()).toMatchObject({
            phase: 'refreshing',
            addresses: [{ serverId: 'home-a', sessionId: 'stale' }],
        });

        finishReconnect(result(['fresh']));
        await reconnect;
        expect(controller.getSnapshot()).toMatchObject({
            phase: 'ready',
            addresses: [{ serverId: 'home-a', sessionId: 'fresh' }],
            nextCursor: null,
            attentionNextCursor: null,
        });
    });

    it('re-reads a ready corpus on a secondary Home reconnect, whose transport has no changes catch-up', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const pending: Array<() => void> = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-secondary',
            fetchPage: (request) => {
                requests.push(request);
                return new Promise((resolve) => { pending.push(() => resolve(result(['row']))); });
            },
        });
        const dispose = subscribeSessionListQueryHomeInvalidation(() => new Map([['home-secondary', controller]]));
        const settle = async () => { while (pending.length) pending.shift()!(); await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
        try {
            const first = controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
            await settle(); await first;
            expect(controller.getSnapshot().phase).toBe('ready');
            requests.length = 0;
            // A Session created during a socket-only blip is visible only through a re-read.
            publishHomeAccountChange('home-secondary', undefined, { source: 'connected' });
            await settle();
            expect(requests).toHaveLength(1);
        } finally { dispose(); controller.dispose(); }
    });

    it('recovers the scoped archive when its pre-reconnect read fails after the Home returns', async () => {
        const firstPage = createDeferred<ReturnType<typeof result>>();
        const fetchPage = vi.fn()
            .mockImplementationOnce(() => firstPage.promise)
            .mockResolvedValueOnce(result(['archived-report']));
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage });
        const query = { ...QUERY_ARCHIVED, underSessionId: 'lead' };
        try {
            const initial = controller.update({ query, selected: true, online: true, supported: true, queryMembership: 'rowOnly' });
            await vi.waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(1));
            const recovered = Promise.all([controller.invalidate('recover'), controller.invalidate('recover')]);
            firstPage.reject(new Error('Home restarted'));
            await initial;
            await recovered;
            expect(controller.getSnapshot()).toMatchObject({
                phase: 'ready',
                addresses: [{ serverId: 'home-a', sessionId: 'archived-report' }],
                failureReason: null,
            });
        } finally { controller.dispose(); }
    });

    it('re-reads on a socket reconnect only the corpus the outage left without a current answer', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        let failNext = false;
        const pending: Array<() => void> = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-reconnect',
            fetchPage: (request) => {
                requests.push(request);
                if (failNext) { failNext = false; return Promise.reject(new Error('network down')); }
                return new Promise((resolve) => { pending.push(() => resolve(result(['row']))); });
            },
        });
        const dispose = subscribeSessionListQueryHomeInvalidation(() => new Map([['home-reconnect', controller]]));
        const settle = async () => { while (pending.length) pending.shift()!(); await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
        const online = { query: QUERY_A, selected: true, online: true, supported: true };
        try {
            const first = controller.update(online);
            await settle(); await first;
            expect(controller.getSnapshot().phase).toBe('ready');
            // A socket drop on a reachable Home: the changes catch-up owns what changed while away.
            requests.length = 0;
            publishHomeAccountChange('home-reconnect', undefined, { source: 'connected', changesCatchUp: true });
            await settle();
            expect(requests).toHaveLength(0);

            // A transport outage that missed no change: the held corpus is still current, so neither
            // going online nor the reconnect wake re-reads it.
            await controller.update({ ...online, online: false });
            const back = controller.update(online);
            publishHomeAccountChange('home-reconnect', undefined, { source: 'connected', changesCatchUp: true });
            await settle(); await back; await settle();
            expect(requests).toHaveLength(0);
            expect(controller.getSnapshot().phase).toBe('ready');

            // A change published while offline: going online replaces the corpus once; the wake joins it.
            await controller.update({ ...online, online: false });
            publishHomeAccountChange('home-reconnect');
            const backAfterChange = controller.update(online);
            publishHomeAccountChange('home-reconnect', undefined, { source: 'connected', changesCatchUp: true });
            await settle(); await backAfterChange; await settle();
            expect(requests).toHaveLength(1);

            // A corpus whose last read failed has no current answer: the reconnect retries it.
            requests.length = 0;
            failNext = true;
            await controller.invalidate().catch(() => undefined);
            expect(controller.getSnapshot().phase).toBe('error');
            publishHomeAccountChange('home-reconnect', undefined, { source: 'connected', changesCatchUp: true });
            await settle();
            expect(requests).toHaveLength(2);
        } finally { dispose(); controller.dispose(); }
    });

    it('keeps retained membership refreshing while Home transport ownership is transferring', async () => {
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async () => result(['retained']),
        });
        const online = { query: QUERY_A, selected: true, online: true, supported: true };

        await controller.update(online);
        await controller.update({ ...online, online: null });

        expect(controller.getSnapshot()).toMatchObject({
            phase: 'refreshing',
            addresses: [{ serverId: 'home-a', sessionId: 'retained' }],
            failureReason: null,
            failureCode: null,
        });
    });

    it('fails a selected Home closed when filtered listing is unsupported without issuing a request', async () => {
        let requestCount = 0;
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async () => {
                requestCount += 1;
                return result(['unexpected']);
            },
        });

        await controller.update({
                        query: QUERY_A,
            selected: true,
            online: true,
            supported: false,
        });

        expect(requestCount).toBe(0);
        expect(controller.getSnapshot()).toMatchObject({
            requestedQueryKey: KEY_A,
            appliedQueryKey: null,
            phase: 'error',
            failureReason: 'unsupported',
            failureCode: 'filtered_session_listing_unavailable',
        });
    });
    it.each([undefined, null, false])('admits no entry point until support is true (%s)', async (supported) => {
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async (request) => { requests.push(request); return result(['one']); },
        });
        await controller.update({ query: QUERY_A, selected: true, online: true, supported });
        await controller.refresh();
        void controller.invalidate();
        await controller.loadNext();
        expect(requests).toHaveLength(0);
        expect(controller.getSnapshot()).toMatchObject(supported === false
            ? { phase: 'error', failureReason: 'unsupported' }
            : { phase: 'idle', failureReason: null });
        await controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
        expect(controller.getSnapshot().addresses).toEqual([{ serverId: 'home-a', sessionId: 'one' }]);
        expect(requests).toHaveLength(1);
    });

    it.each(['ordinary', 'attention'] as const)('blocks %s continuation and refresh after revocation, then re-enables', async (family) => {
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async (request) => {
                requests.push(request);
                return result(['one'], family === 'ordinary'
                    ? { hasNext: true, nextCursor: 'next' }
                    : { attentionHasNext: true, attentionNextCursor: 'attention-next' });
            },
        });
        const input = { query: QUERY_A, selected: true, online: true };
        await controller.update({ ...input, supported: true });
        await controller.update({ ...input, supported: false });
        await controller.loadNext();
        await controller.refresh();
        void controller.invalidate();
        expect(requests).toHaveLength(1);
        expect(controller.getSnapshot().failureReason).toBe('unsupported');
        await controller.update({ ...input, supported: true });
        expect(requests).toHaveLength(2);
        expect(requests[1]?.cursor).toBeUndefined();
        expect(requests[1]?.attentionCursor).toBeUndefined();
        expect(controller.getSnapshot().phase).toBe('ready');
    });

    it('aborts an admitted request and discards queued refresh when support is revoked during fetch', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        let finish!: (value: ReturnType<typeof result>) => void;
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: (request) => {
                requests.push(request);
                return requests.length === 1
                    ? new Promise((resolve) => { finish = resolve; })
                    : Promise.resolve(result(['unexpected']));
            },
        });
        const input = { query: QUERY_A, selected: true, online: true };
        const pending = controller.update({ ...input, supported: true });
        const refresh = controller.refresh();
        void controller.invalidate();
        await controller.update({ ...input, supported: null });
        expect(requests[0]?.signal.aborted).toBe(true);
        finish(result(['stale']));
        await Promise.all([pending, refresh]);
        await controller.refresh();
        expect(requests).toHaveLength(1);
        expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', addresses: [], appliedQueryKey: null });
    });

    it('discards an offline request\'s queued refresh without dropping a later committed invalidation', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        let finishInitial!: (value: ReturnType<typeof result>) => void;
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: (request) => {
                requests.push(request);
                if (requests.length === 1) {
                    return new Promise((resolve) => { finishInitial = resolve; });
                }
                return Promise.resolve(result([`row-${requests.length}`]));
            },
        });
        const online = { query: QUERY_A, selected: true, online: true, supported: true };

        const initial = controller.update(online);
        const staleRefresh = controller.refresh();
        await controller.update({ ...online, online: false });
        expect(requests[0]?.signal.aborted).toBe(true);
        finishInitial(result(['stale']));
        await Promise.all([initial, staleRefresh]);

        await controller.update(online);
        await Promise.resolve();
        expect(requests).toHaveLength(2);
        expect(controller.getSnapshot()).toMatchObject({
            phase: 'ready',
            addresses: [{ serverId: 'home-a', sessionId: 'row-2' }],
        });

        void controller.invalidate();
        await Promise.resolve();
        expect(requests).toHaveLength(3);
        expect(controller.getSnapshot()).toMatchObject({
            phase: 'ready',
            addresses: [{ serverId: 'home-a', sessionId: 'row-3' }],
        });
    });

    it('serves an archived corpus through its released GET adapter when filtered listing is unavailable', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async (request) => {
                requests.push(request);
                return result(request.cursor ? ['archived-2'] : ['archived-1'], {
                    nextCursor: request.cursor ? null : 'cursor-1',
                    hasNext: !request.cursor,
                });
            },
            now: () => 100,
        });

        await controller.update({
                        query: QUERY_ARCHIVED,
            selected: true,
            online: true,
            supported: false,
            ordinaryAdapter: { path: '/v2/sessions/archived', allowV1Fallback: false, membership: 'archived' },
        });
        await controller.loadNext();

        expect(requests.map((request) => request.source)).toEqual([
            { kind: 'ordinary', path: '/v2/sessions/archived', allowV1Fallback: false },
            { kind: 'ordinary', path: '/v2/sessions/archived', allowV1Fallback: false },
        ]);
        expect(requests.every((request) => request.membership === 'archived')).toBe(true);
        expect(requests[1]?.cursor).toBe('cursor-1');
        expect(controller.getSnapshot()).toMatchObject({
            appliedQueryKey: KEY_ARCHIVED,
            addresses: [
                { serverId: 'home-a', sessionId: 'archived-1' },
                { serverId: 'home-a', sessionId: 'archived-2' },
            ],
            phase: 'ready',
            failureReason: null,
        });
    });

    it('advances the ordinary adapter independently on every selected Home', async () => {
        const requestCountByHome = new Map<string, number>();
        const createHome = (serverId: string) => createSessionListQueryHomeController({
            serverId,
            fetchPage: async (request) => {
                const requestCount = (requestCountByHome.get(serverId) ?? 0) + 1;
                requestCountByHome.set(serverId, requestCount);
                return result(
                    serverId === 'home-b' && request.cursor ? ['older-external-session'] : [],
                    {
                        nextCursor: request.cursor ? null : `next:${serverId}`,
                        hasNext: !request.cursor,
                    },
                );
            },
        });
        const homeA = createHome('home-a');
        const homeB = createHome('home-b');
        const ordinaryAdapter = {
            path: '/v2/sessions',
            allowV1Fallback: true,
            membership: 'ordinary',
        } as const;

        await Promise.all([homeA, homeB].map((controller) => controller.update({
            query: QUERY_ORDINARY,
            selected: true,
            online: true,
            supported: false,
            ordinaryAdapter,
        })));
        await Promise.all([homeA.loadNext(), homeB.loadNext()]);

        expect(requestCountByHome).toEqual(new Map([
            ['home-a', 2],
            ['home-b', 2],
        ]));
        expect(homeA.getSnapshot().addresses).toEqual([]);
        expect(homeB.getSnapshot().addresses).toEqual([
            { serverId: 'home-b', sessionId: 'older-external-session' },
        ]);
    });

    it('advances an active local-search corpus by exactly one ordinary page per load-next action', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const ordinaryQuery: SessionListQueryV1 = {
            v: 1,
            storage: 'active',
            includeInactive: false,
            scope: 'my_work',
            attention: 'any',
            audiences: { include: [], exclude: [] },
            tagIds: { include: [], exclude: [] },
            includeAttention: true,
        };
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async (request) => {
                requests.push(request);
                return result(request.cursor ? ['older-match'] : [], {
                    nextCursor: request.cursor ? null : 'cursor-1',
                    hasNext: !request.cursor,
                });
            },
        });

        await controller.update({
            query: ordinaryQuery,
            selected: true,
            online: true,
            supported: false,
            ordinaryAdapter: { path: '/v2/sessions', allowV1Fallback: true, membership: 'ordinary' },
        });

        expect(controller.getSnapshot()).toMatchObject({
            addresses: [],
            hasNext: true,
            phase: 'ready',
        });

        await controller.loadNext();

        expect(requests).toHaveLength(2);
        expect(requests.map((request) => request.source)).toEqual([
            { kind: 'ordinary', path: '/v2/sessions', allowV1Fallback: true },
            { kind: 'ordinary', path: '/v2/sessions', allowV1Fallback: true },
        ]);
        expect(requests[1]?.cursor).toBe('cursor-1');
        expect(requests.every((request) => request.membership === 'ordinary')).toBe(true);
        expect(controller.getSnapshot()).toMatchObject({
            addresses: [{ serverId: 'home-a', sessionId: 'older-match' }],
            hasNext: false,
            phase: 'ready',
        });
    });

    it('keeps strict query admission at supported === true when a corpus also has a GET adapter', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async (request) => {
                requests.push(request);
                return result(['s1']);
            },
            now: () => 100,
        });

        await controller.update({
                        query: QUERY_ARCHIVED,
            selected: true,
            online: true,
            supported: true,
            ordinaryAdapter: { path: '/v2/sessions/archived', allowV1Fallback: false, membership: 'archived' },
        });

        expect(requests).toHaveLength(1);
        expect(requests[0]?.source.kind).toBe('query');
        expect(requests[0]?.membership).toBe('query');
    });

    it('can hydrate strict-query rows without publishing them as the mounted query membership', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async (request) => {
                requests.push(request);
                return result(['personal-1']);
            },
            now: () => 100,
        });

        await controller.update({
            query: QUERY_A,
            selected: true,
            online: true,
            supported: true,
            queryMembership: 'rowOnly',
        });

        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
            source: { kind: 'query' },
            membership: 'rowOnly',
        });
        expect(controller.getSnapshot()).toMatchObject({
            appliedSourceKind: 'query',
            addresses: [{ serverId: 'home-a', sessionId: 'personal-1' }],
        });
    });

    it('still reports unsupported when a corpus has no released GET adapter', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async (request) => {
                requests.push(request);
                return result(['s1']);
            },
            now: () => 100,
        });

        await controller.update({
                        query: QUERY_A,
            selected: true,
            online: true,
            supported: false,
        });

        expect(requests).toHaveLength(0);
        expect(controller.getSnapshot()).toMatchObject({
            phase: 'error',
            failureReason: 'unsupported',
            failureCode: 'filtered_session_listing_unavailable',
        });
    });

    it('never requests attention continuation through the released GET adapter', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async (request) => {
                requests.push(request);
                // A released GET response carries no independent attention frontier.
                return result(['archived-1'], { attentionNextCursor: 'attention-1', attentionHasNext: true });
            },
            now: () => 100,
        });

        await controller.update({
                        query: QUERY_ARCHIVED,
            selected: true,
            online: true,
            supported: false,
            ordinaryAdapter: { path: '/v2/sessions/archived', allowV1Fallback: false, membership: 'archived' },
        });
        await controller.loadNext();

        expect(requests).toHaveLength(1);
        expect(requests.every((request) => request.attentionCursor === undefined)).toBe(true);
    });

    it('reads one full visible page per demand across both continuation families', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async (request) => {
                requests.push(request);
                return result([`row-${requests.length}`], {
                    nextCursor: requests.length === 1 ? 'ordinary-1' : null,
                    hasNext: requests.length === 1,
                    attentionNextCursor: requests.length <= 2 ? 'attention-1' : null,
                    attentionHasNext: requests.length <= 2,
                });
            },
        });

        await controller.update({
            query: { ...QUERY_A, limit: 12 },
            selected: true,
            online: true,
            supported: true,
        });
        await controller.loadNext();
        await controller.loadNext();

        expect(requests).toHaveLength(3);
        // Each demand is one window of the caller's page size; a short window does not shrink the next one.
        expect(requests.map((request) => request.limit)).toEqual([12, 12, 12]);
        expect(requests.map((request) => (
            request.source.kind === 'query' ? request.source.body.limit : null
        ))).toEqual([12, 12, 12]);
        expect(requests[1]?.cursor).toBe('ordinary-1');
        expect(requests[2]?.attentionCursor).toBe('attention-1');
    });

    it('derives one query identity from the normalized query, so selector order alone never refetches', async () => {
        const requests: SessionListQueryPageRequest[] = [];
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async (request) => {
                requests.push(request);
                return result(['one']);
            },
        });

        const reordered: SessionListQueryV1 = {
            ...QUERY_A,
            audiences: { include: [{ kind: 'team', teamId: 'team-b' }, { kind: 'team', teamId: 'team-a' }], exclude: [] },
            tagIds: { include: ['tag-b', 'tag-a'], exclude: [] },
        };
        const sameCorpus: SessionListQueryV1 = {
            ...QUERY_A,
            audiences: { include: [{ kind: 'team', teamId: 'team-a' }, { kind: 'team', teamId: 'team-b' }], exclude: [] },
            tagIds: { include: ['tag-a', 'tag-b'], exclude: [] },
        };

        await controller.update({ query: reordered, selected: true, online: true, supported: true });
        const appliedAfterFirst = controller.getSnapshot().appliedQueryKey;
        await controller.update({ query: sameCorpus, selected: true, online: true, supported: true });

        expect(requests).toHaveLength(1);
        expect(controller.getSnapshot().appliedQueryKey).toBe(appliedAfterFirst);
        expect(controller.getSnapshot().requestedQueryKey).toBe(appliedAfterFirst);

        await controller.update({ query: QUERY_B, selected: true, online: true, supported: true });
        expect(requests).toHaveLength(2);
        expect(controller.getSnapshot().appliedQueryKey).not.toBe(appliedAfterFirst);
    });

    it('records which request adapter answered the applied query', async () => {
        const controller = createSessionListQueryHomeController({
            serverId: 'home-a',
            fetchPage: async () => result(['one']),
        });

        await controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
        expect(controller.getSnapshot().appliedSourceKind).toBe('query');

        await controller.update({
            query: QUERY_ARCHIVED,
            selected: true,
            online: true,
            supported: false,
            ordinaryAdapter: { path: '/v2/sessions/archived', allowV1Fallback: false, membership: 'archived' },
        });
        expect(controller.getSnapshot()).toMatchObject({
            appliedSourceKind: 'ordinary',
            phase: 'ready',
        });
    });

});

describe('SessionListQueryHomeController cancellation', () => {
    it('re-reads a page a lower layer cancelled, and never reports it as a failure', async () => {
        // Live 12-21 (Start review Who list): the snapshot layer threw its "read superseded" AbortError while this
        // controller's request was still current, and the list showed "Couldn't load your sessions" until Try again.
        const requests: SessionListQueryPageRequest[] = [];
        const phases: string[] = [];
        const controller = createSessionListQueryHomeController({ serverId: 'home-a', fetchPage: async (request) => {
            requests.push(request);
            if (requests.length === 1) throw Object.assign(new Error('Session list read superseded'), { name: 'AbortError' });
            return result(['session-1']);
        } });
        const unsubscribe = controller.subscribe(() => { phases.push(controller.getSnapshot().phase); });
        try {
            await controller.update({ query: QUERY_A, selected: true, online: true, supported: true });
            expect(phases).not.toContain('error');
            expect(requests).toHaveLength(2);
            await vi.waitFor(() => expect(controller.getSnapshot().phase).toBe('ready'));
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual(['session-1']);
        } finally { unsubscribe(); controller.dispose(); }
    });
});
