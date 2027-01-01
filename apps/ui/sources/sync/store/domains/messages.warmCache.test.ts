import { expect, it, vi } from 'vitest';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storageStore';
import { prepareWarmCacheEncryptionKey } from '@/sync/domains/state/warmCacheEncryptionKey';
import { saveWarmSessionCacheForState } from '@/sync/store/domains/sessionListIndexFinalization';

const disk = vi.hoisted(() => ({ values: new Map<string, string>(), getBytes: 0, sets: 0 }));
vi.mock('react-native-mmkv', () => ({
    MMKV: class {
        getString(key: string) {
            const text = disk.values.get(key);
            if (key.includes('warm-cache')) disk.getBytes += text?.length ?? 0;
            return text;
        }
        set(key: string, value: string) {
            if (key.includes('warm-cache')) disk.sets++;
            disk.values.set(key, value);
        }
        delete(key: string) { disk.values.delete(key); }
        getAllKeys() { return [...disk.values.keys()]; }
        trim() {}
    },
}));
vi.mock('expo-secure-store', () => ({
    getItemAsync: async () => 'ABCDEFGHIJKLMNOP',
    setItemAsync: async () => {},
    deleteItemAsync: async () => {},
}));

import { loadSessionListWarmCacheEntries, setWarmCacheAccountScope } from '@/sync/domains/state/warmCachePersistence';

it('coalesces committed message warm-cache work and retires queued work on sign-out and Home change', async () => {
    await loadSyncSingletonForTests();
    await prepareWarmCacheEncryptionKey();
    const serverId = getActiveServerSnapshot().serverId;
    const accountId = 'warm-transcript-account';
    const target = createSessionFixture({ id: 's0', serverId, seq: 1, createdAt: 100, updatedAt: 100, meaningfulActivityAt: 100,
        active: true, metadata: { name: 'Target', path: '/repo', host: 'dev' } });
    const row = buildSessionListRenderableFromSession(target);
    const rows = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => ['s' + i, {
        ...row, id: 's' + i, createdAt: 100 + i, updatedAt: 100 + i, meaningfulActivityAt: 100 + i,
    }]));
    let reads = 0;
    const memberIds = new Proxy(Object.keys(rows), {
        get(list, property, receiver) {
            if (typeof property === 'string' && /^\d+$/.test(property)
                && new Error().stack?.includes('pickOrdinarySessionListRows')) reads++;
            return Reflect.get(list, property, receiver);
        },
    });
    function seed() {
        setWarmCacheAccountScope(accountId);
        storage.setState({ sessions: { s0: target }, sessionListRowsByServerId: { [serverId]: rows },
            ordinarySessionListMembershipByServerId: { [serverId]: memberIds } });
        saveWarmSessionCacheForState(storage.getState());
        reads = 0;
        disk.sets = 0;
    }
    function commit(seq: number) {
        storage.getState().applyMessages('s0', [{
            id: 'm-' + seq, localId: null, seq, createdAt: 10_000 + seq, role: 'agent', isSidechain: false,
            content: [{ type: 'text', text: 'Reply ' + seq, uuid: 'm-' + seq, parentUUID: null }],
        }]);
    }
    vi.useFakeTimers();
    try {
        seed();
        commit(2);
        commit(3);
        expect(storage.getState().sessions.s0.seq).toBe(3);
        expect(reads).toBe(0);
        expect(disk.sets).toBe(0);
        await vi.runOnlyPendingTimersAsync();
        expect(reads).toBe(1000);
        expect(disk.sets).toBe(1);
        expect(loadSessionListWarmCacheEntries(serverId, accountId).s0).toBeDefined();

        commit(4);
        storage.getState().clearSessionLocalStateScope();
        await vi.runOnlyPendingTimersAsync();
        expect(disk.sets).toBe(1);

        commit(5);
        storage.getState().activateSessionLocalStateScope({ serverId: 'other-home', accountId });
        await vi.runOnlyPendingTimersAsync();
        expect(disk.sets).toBe(1);
    } finally {
        vi.useRealTimers();
        setWarmCacheAccountScope(null);
        storage.setState(storage.getInitialState(), true);
    }
});
