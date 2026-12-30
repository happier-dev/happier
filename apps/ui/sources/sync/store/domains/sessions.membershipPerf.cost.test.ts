import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import { createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import * as warmCachePersistence from '@/sync/domains/state/warmCachePersistence';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { setActiveServerId, setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { projectManager } from '@/sync/runtime/orchestration/projectManager';
import type { StorageState } from '@/sync/store/types';

import { createSessionsDomain } from './sessions';
import { doesActiveSessionListIndexProjectionNeedRepair } from './sessionListIndexFinalization';

const SERVER_ID = 'srv_membership_perf';
const cleanup: Array<() => void> = [];

beforeAll(async () => { await warmCachePersistence.prepareWarmCacheStorage(); });
beforeEach(async () => {
    projectManager.clear();
    const profile = await upsertServerProfile({ serverUrl: `https://${SERVER_ID}.test` });
    await setServerProfileIdentityForUrl(`https://${SERVER_ID}.test`, SERVER_ID);
    await setActiveServerId(profile.id, { scope: 'device' });
});
afterEach(() => {
    vi.restoreAllMocks();
    for (const run of cleanup.splice(0).reverse()) run();
});

function createHarness() {
    const initial = storage.getInitialState();
    const store = createStore<StorageState>()((set, get) => ({
        ...initial,
        ...createSessionsDomain<StorageState>({ set, get }),
        machines: {},
        machineDisplayById: {},
        sessionMessages: {},
        sessionMessagesHistoryStartLoaded: {},
        profile: { ...initial.profile, id: 'account_perf' },
    }));
    const domain = store.getState();
    cleanup.push(() => domain.clearSessionLocalStateScope());
    return { get: store.getState, set: store.setState, domain };
}

describe('sessions domain: membership & index repair O(N^2) cost contracts', () => {
    it('archives and unarchives a row via applyServerScopedSessionListRowPatches without O(N^2) Array.includes scans', () => {
        const { get, domain } = createHarness();
        const activeServerId = String(getActiveServerSnapshot().serverId);
        const ordinaryCount = 1_500;
        const archivedCount = 100;

        const ordinaryRows = Array.from({ length: ordinaryCount }, (_, i) =>
            createSessionListRenderableSessionFixture({
                id: `ord-${i}`,
                serverId: activeServerId,
                archivedAt: null,
                updatedAt: 10_000 + i,
            }),
        );
        const archivedRows = Array.from({ length: archivedCount }, (_, i) =>
            createSessionListRenderableSessionFixture({
                id: `arch-${i}`,
                serverId: activeServerId,
                archivedAt: 5_000 + i,
                updatedAt: 5_000 + i,
            }),
        );

        domain.applyServerScopedSessionListRows(activeServerId, ordinaryRows, { source: 'ordinary', mode: 'replace' });
        domain.applyServerScopedSessionListRows(activeServerId, archivedRows, { source: 'archived', mode: 'replace' });

        const includesSpy = vi.spyOn(Array.prototype, 'includes');

        domain.applyServerScopedSessionListRowPatches(activeServerId, [
            { sessionId: 'ord-42', patch: { archivedAt: 99_999 } },
        ]);
        domain.applyServerScopedSessionListRowPatches(activeServerId, [
            { sessionId: 'arch-7', patch: { archivedAt: null } },
        ]);

        const membershipIncludesCalls = includesSpy.mock.instances.filter(
            (instance) => Array.isArray(instance) && instance.length >= archivedCount,
        ).length;
        expect(membershipIncludesCalls).toBe(0);

        const nextOrdinary = get().ordinarySessionListMembershipByServerId[activeServerId] ?? [];
        const nextArchived = get().archivedSessionListMembershipByServerId[activeServerId] ?? [];
        expect(nextOrdinary).toHaveLength(ordinaryCount);
        expect(nextOrdinary).not.toContain('ord-42');
        expect(nextOrdinary).toContain('arch-7');
        expect(nextArchived).toHaveLength(archivedCount);
        expect(nextArchived).toContain('ord-42');
        expect(nextArchived).not.toContain('arch-7');
    });

    it('coalesces bulk archival transitions in applySessions to O(N+K) instead of O(K*N) per-row membership rebuilds', () => {
        const { get, domain } = createHarness();
        const activeServerId = String(getActiveServerSnapshot().serverId);
        const total = 600;
        const archiveCount = 150;

        const baseSessions = Array.from({ length: total }, (_, i) =>
            createSessionFixture({
                id: `s-bulk-${i}`,
                serverId: activeServerId,
                seq: 1,
                createdAt: 1_000 + i,
                updatedAt: 2_000 + i,
                active: false,
                archivedAt: null,
            }),
        );
        domain.applySessions(baseSessions);
        domain.applyServerScopedSessionListRows(
            activeServerId,
            baseSessions.map((s) =>
                createSessionListRenderableSessionFixture({
                    id: s.id,
                    serverId: activeServerId,
                    archivedAt: null,
                    updatedAt: s.updatedAt,
                }),
            ),
            { source: 'ordinary', mode: 'replace' },
        );

        const archivedBatch = baseSessions.slice(0, archiveCount).map((s) => ({
            ...s,
            updatedAt: s.updatedAt + 100,
            archivedAt: 50_000,
        }));

        const filterSpy = vi.spyOn(Array.prototype, 'filter');
        const includesSpy = vi.spyOn(Array.prototype, 'includes');

        domain.applySessions(archivedBatch);

        const largeMembershipFilters = filterSpy.mock.instances.filter(
            (instance) => Array.isArray(instance) && instance.length >= total - archiveCount && typeof instance[0] === 'string' && instance[0].startsWith('s-bulk-'),
        ).length;
        const largeMembershipIncludes = includesSpy.mock.instances.filter(
            (instance) => Array.isArray(instance) && instance.length >= total - archiveCount && typeof instance[0] === 'string' && instance[0].startsWith('s-bulk-'),
        ).length;

        expect(largeMembershipFilters).toBeLessThanOrEqual(2);
        expect(largeMembershipIncludes).toBe(0);

        const nextOrdinary = get().ordinarySessionListMembershipByServerId[activeServerId] ?? [];
        const nextArchived = get().archivedSessionListMembershipByServerId[activeServerId] ?? [];
        expect(nextOrdinary).toHaveLength(total - archiveCount);
        expect(nextArchived).toHaveLength(archiveCount);
        expect(nextOrdinary).not.toContain('s-bulk-0');
        expect(nextArchived).toContain('s-bulk-0');
        expect(nextArchived).toContain(`s-bulk-${archiveCount - 1}`);
    });

    it('checks changed rows in doesActiveSessionListIndexProjectionNeedRepair without O(M*N) membership.includes scans', () => {
        const { get, domain } = createHarness();
        const activeServerId = String(getActiveServerSnapshot().serverId);
        const ordinaryCount = 1_000;
        const nonOrdinaryCount = 150;

        const ordinaryRows = Array.from({ length: ordinaryCount }, (_, i) =>
            createSessionListRenderableSessionFixture({
                id: `rep-ord-${i}`,
                serverId: activeServerId,
                archivedAt: null,
            }),
        );
        domain.applyServerScopedSessionListRows(activeServerId, ordinaryRows, { source: 'ordinary', mode: 'replace' });

        // Prove baseline current
        const baselineState = get();
        expect(doesActiveSessionListIndexProjectionNeedRepair(baselineState)).toBe(false);

        // Mutate 150 non-ordinary rows (so user-facing status flips, forcing the membership check)
        const changedIds: string[] = [];
        const nextRows = { ...(baselineState.sessionListRowsByServerId[activeServerId] ?? {}) };
        for (let i = 0; i < nonOrdinaryCount; i += 1) {
            const id = `rep-extra-${i}`;
            changedIds.push(id);
            nextRows[id] = createSessionListRenderableSessionFixture({
                id,
                serverId: activeServerId,
                archivedAt: null,
            });
        }
        const nextState = {
            ...baselineState,
            sessionListRowsByServerId: {
                ...baselineState.sessionListRowsByServerId,
                [activeServerId]: nextRows,
            },
        };

        const includesSpy = vi.spyOn(Array.prototype, 'includes');
        expect(
            doesActiveSessionListIndexProjectionNeedRepair(nextState, {
                state: baselineState,
                changedSessionIds: changedIds,
            }),
        ).toBe(false);

        const membershipIncludesCalls = includesSpy.mock.instances.filter(
            (instance) => Array.isArray(instance) && instance.length === ordinaryCount,
        ).length;
        expect(membershipIncludesCalls).toBe(0);
    });

    it('skips ordinary membership delta Set/filter scans when applyServerScopedSessionListRows keeps identical membership', () => {
        const { get, domain } = createHarness();
        const activeServerId = String(getActiveServerSnapshot().serverId);
        const ordinaryCount = 500;

        const ordinaryRows = Array.from({ length: ordinaryCount }, (_, i) =>
            createSessionListRenderableSessionFixture({
                id: `same-ord-${i}`,
                serverId: activeServerId,
                archivedAt: null,
                updatedAt: 10_000 + i,
            }),
        );
        domain.applyServerScopedSessionListRows(activeServerId, ordinaryRows, { source: 'ordinary', mode: 'replace' });

        const filterSpy = vi.spyOn(Array.prototype, 'filter');

        // 1. Identical replace (membership unchanged, 0 changed rows).
        domain.applyServerScopedSessionListRows(activeServerId, ordinaryRows, { source: 'ordinary', mode: 'replace' });
        // 2. Single rowOnly update (membership unchanged, 1 changed row).
        domain.applyServerScopedSessionListRows(
            activeServerId,
            [{ ...ordinaryRows[0]!, updatedAt: 99_999, thinking: true }],
            { source: 'rowOnly', mode: 'append' },
        );

        const membershipFilterCalls = filterSpy.mock.instances.filter(
            (instance) => Array.isArray(instance)
                && instance.length === ordinaryCount
                && instance[0] === 'same-ord-0',
        ).length;
        expect(membershipFilterCalls).toBe(0);
        expect(get().sessionListRowsByServerId[activeServerId]?.['same-ord-0']?.thinking).toBe(true);

        // 3. Real membership change still adds/removes accurately.
        const addedRow = createSessionListRenderableSessionFixture({
            id: 'same-ord-added',
            serverId: activeServerId,
            archivedAt: null,
            updatedAt: 100_000,
        });
        domain.applyServerScopedSessionListRows(
            activeServerId,
            [...ordinaryRows.slice(1), addedRow],
            { source: 'ordinary', mode: 'replace' },
        );
        const nextMembership = get().ordinarySessionListMembershipByServerId[activeServerId] ?? [];
        expect(nextMembership).toHaveLength(ordinaryCount);
        expect(nextMembership).not.toContain('same-ord-0');
        expect(nextMembership).toContain('same-ord-added');
    });
});
