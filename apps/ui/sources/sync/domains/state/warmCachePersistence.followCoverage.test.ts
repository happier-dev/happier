import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';

const { webStorage } = vi.hoisted(() => ({ webStorage: new Map<string, string>() }));

vi.mock('react-native-mmkv', () => ({
    MMKV: class {
        getString(key: string) { return webStorage.get(key); }
        getAllKeys() { return [...webStorage.keys()]; }
        delete(key: string) { webStorage.delete(key); }
        set(key: string, value: string) {
            const candidate = new Map(webStorage).set(key, value);
            const size = [...candidate].reduce((total, [name, text]) => total + name.length + text.length, 0);
            if (size > 5 * 1024 * 1024) throw new DOMException('Storage quota reached', 'QuotaExceededError');
            webStorage.set(key, value);
        }
    },
}));

beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('document', {});
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
});

afterEach(() => {
    webStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const query = 'follow-candidates';
const account = 'quota-account';
const current = () => true;
function coverage(serverId: string, c: string) {
    return {
        serverId,
        sessionIds: Array.from({ length: 4_000 }, (_, i) => `candidate-${i}`),
        coverage: {
            cursor: '42',
            changesFloor: 0,
            binding: 'quota-fixture',
            projection: { t: 'encrypted' as const, c },
        },
    };
}

it('retains the complete Follow candidate witness across reload when its projection exceeds Web Storage quota', async () => {
    const home = 'quota-home';
    const ordinary = { ordinary: { serverId: home, sessionIds: ['ordinary-session'] } };
    const entry = coverage(home, 'a'.repeat(5 * 1024 * 1024));
    const seeded = await import('./warmCachePersistence');
    seeded.saveSessionListQueryMembershipWarmCacheEntries(home, account, ordinary);
    await seeded.saveCoveredSessionListQueryWarmCacheEntry(home, account, query, entry, current);

    vi.resetModules();
    const reloaded = await import('./warmCachePersistence');
    expect(await reloaded.loadCoveredSessionListQueryWarmCacheEntry(home, account, query)).toEqual(entry);
    expect(reloaded.loadSessionListQueryMembershipWarmCacheEntries(home, account)).toEqual(ordinary);
});

it('clears an in-flight browser coverage write on credential removal and preserves another Home', async () => {
    const home = 'retired-home';
    const otherHome = 'other-home';
    const { replayHomeCredentialMutation } = await import('@/auth/storage/tokenStorage');
    const cache = await import('./warmCachePersistence');
    const opened = cache.saveCoveredSessionListQueryWarmCacheEntry(home, account, query, coverage(home, 'pending'), current);
    replayHomeCredentialMutation({ kind: 'credentials_removed', serverId: home, serverUrl: 'https://retired-home.test' });
    const other = coverage(otherHome, 'retained');
    await Promise.all([opened, cache.saveCoveredSessionListQueryWarmCacheEntry(otherHome, account, query, other, current)]);
    expect(await cache.loadCoveredSessionListQueryWarmCacheEntry(home, account, query)).toBeUndefined();
    expect(await cache.loadCoveredSessionListQueryWarmCacheEntry(otherHome, account, query)).toEqual(other);
});

it('reports unavailable IndexedDB as a miss without falling back to Web Storage', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const home = 'unavailable-home';
    const cache = await import('./warmCachePersistence');
    await cache.saveCoveredSessionListQueryWarmCacheEntry(home, account, query, coverage(home, 'unavailable'), current);
    expect(await cache.loadCoveredSessionListQueryWarmCacheEntry(home, account, query)).toBeUndefined();
    expect(webStorage.size).toBe(0);
    expect(warning).toHaveBeenCalledWith('[warm-cache] Browser Follow coverage unavailable.', {
        recordKey: 'session-list-query-warm-cache-v1', operation: 'read',
    });
});

it.each(['{invalid', '{"query":{"serverId":0}}'])('reports and discards an invalid derived record %s without printing its contents', async (invalid) => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const home = 'private-home';
    const cache = await import('./warmCachePersistence');
    cache.saveSessionListQueryMembershipWarmCacheEntries(home, account, {
        ordinary: { serverId: home, sessionIds: ['ordinary-session'] },
    });
    const [key] = [...webStorage.keys()];
    expect(key).toBeDefined();
    webStorage.set(key!, invalid);

    expect(cache.loadSessionListQueryMembershipWarmCacheEntries(home, account)).toEqual({});
    expect(cache.loadSessionListQueryMembershipWarmCacheEntries(home, account)).toEqual({});
    expect(webStorage.has(key!)).toBe(false);
    expect(warning.mock.calls).toEqual([[
        '[warm-cache] Derived cache dropped.',
        { recordKey: 'session-list-query-warm-cache-v1', reason: 'invalid_record' },
    ]]);
});
