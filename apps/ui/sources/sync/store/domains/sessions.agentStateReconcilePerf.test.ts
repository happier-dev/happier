import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionMessagesFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import * as warmCachePersistence from '@/sync/domains/state/warmCachePersistence';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { setActiveServerId, setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { projectManager } from '@/sync/runtime/orchestration/projectManager';
import type { StorageState } from '@/sync/store/types';

import * as messagesDomainModule from './messages';
import { areStoredSessionsEqual } from './areStoredSessionsEqual';
import { createSessionsDomain } from './sessions';

const SERVER_ID = 'srv_agent_state_perf';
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
        profile: { ...initial.profile, id: 'account_a' },
    }));
    const domain = store.getState();
    cleanup.push(() => domain.clearSessionLocalStateScope());
    return { get: store.getState, set: store.setState, domain };
}

describe('sessions domain: agentState reconcile & equality hot-loop cost contracts', () => {
    it('does not re-run applyAgentStateUpdateToSessionMessages on repeated snapshots when agentState and sessionMessages are unchanged', () => {
        const { get, set, domain } = createHarness();
        const completedRequests: Record<string, any> = {};
        for (let i = 0; i < 50; i += 1) {
            completedRequests[`req-${i}`] = {
                tool: 'Bash',
                arguments: { command: `echo ${i}` },
                createdAt: 1_000 + i,
                completedAt: 2_000 + i,
                status: 'approved',
                decision: 'approved',
            };
        }

        const baseSession = createSessionFixture({
            id: 's-hot-1',
            serverId: getActiveServerSnapshot().serverId,
            seq: 10,
            createdAt: 1_000,
            updatedAt: 2_000,
            active: true,
            presence: 'online',
            agentStateVersion: 5,
            agentState: { requests: {}, completedRequests } as any,
        });

        domain.applySessions([baseSession]);
        set({
            sessionMessages: {
                ...get().sessionMessages,
                's-hot-1': createSessionMessagesFixture({ isLoaded: true }),
            },
        });

        const reconcileSpy = vi.spyOn(messagesDomainModule, 'applyAgentStateUpdateToSessionMessages');

        // First apply reconciles the newly loaded transcript against agentState (reload recovery contract).
        domain.applySessions([baseSession]);
        expect(reconcileSpy).toHaveBeenCalledTimes(1);

        // 100 subsequent snapshots with unchanged agentState (e.g. presence/pendingCount/metadata ticks)
        // must NOT re-run full agentState reducer reconciliation.
        for (let tick = 1; tick <= 100; tick += 1) {
            domain.applySessions([{
                ...baseSession,
                pendingCount: tick % 2,
                pendingVersion: tick + 1,
                updatedAt: 2_000 + tick,
            }]);
        }
        expect(reconcileSpy).toHaveBeenCalledTimes(1);

        // A genuine agentState update MUST still reconcile immediately.
        domain.applySessions([{
            ...baseSession,
            agentStateVersion: 6,
            agentState: {
                requests: {
                    'req-new': { kind: 'permission', tool: 'Edit', arguments: { path: 'a.ts' }, createdAt: 9_000 },
                },
                completedRequests,
            } as any,
        }]);
        expect(reconcileSpy).toHaveBeenCalledTimes(2);
        const loaded = get().sessionMessages['s-hot-1']!;
        expect(Object.values(loaded.messagesById).some((m) => m.kind === 'tool-call' && m.tool.id === 'req-new')).toBe(true);
    });

    it('does not call JSON.stringify during areStoredSessionsEqual', () => {
        const sessionA = createSessionFixture({
            id: 's-eq-1',
            pendingActivationAuthorization: { status: 'allowed', reason: 'ok' } as any,
        });
        const sessionB = createSessionFixture({
            id: 's-eq-1',
            pendingActivationAuthorization: { status: 'allowed', reason: 'ok' } as any,
        });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        for (let i = 0; i < 200; i += 1) {
            expect(areStoredSessionsEqual(sessionA, sessionB)).toBe(true);
        }
        expect(stringifySpy).toHaveBeenCalledTimes(0);
    });
});
