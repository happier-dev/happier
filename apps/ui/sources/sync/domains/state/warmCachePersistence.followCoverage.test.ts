import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { SESSION_LIST_PAGE_MAX_LIMIT } from '@happier-dev/protocol/sessions/listing/query';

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
function coverage(serverId: string, c: string, count = 1) {
    return {
        serverId,
        sessionIds: Array.from({ length: count }, (_, i) => `candidate-${i}`),
        coverage: {
            cursor: '42',
            changesFloor: 0,
            binding: 'quota-fixture',
            projections: Array.from({ length: Math.ceil(count / SESSION_LIST_PAGE_MAX_LIMIT) }, (_, index) => ({
                t: 'encrypted' as const, c: `${index}:${c}`,
            })),
        },
    };
}

it('retains the complete Follow candidate witness across reload when its projection exceeds Web Storage quota', async () => {
    const home = 'quota-home';
    const ordinary = { ordinary: { serverId: home, sessionIds: ['ordinary-session'] } };
    const entry = coverage(home, 'a'.repeat(280_000), 4_000);
    const { listBrowserRecords, deleteBrowserRecord, writeBrowserRecord } = await import('./browserRecordStorage');
    const scope = `session-list-query-warm-cache-v1:${home}:${account}`;
    await writeBrowserRecord(scope, JSON.stringify({ [query]: {
        serverId: home, sessionIds: entry.sessionIds,
        coverage: { cursor: '42', changesFloor: 0, binding: 'quota-fixture', projection: { t: 'encrypted', c: 'old-derived-record' } },
    } }));
    const seeded = await import('./warmCachePersistence');
    expect(await seeded.loadCoveredSessionListQueryWarmCacheEntry(home, account, query, current)).toBeUndefined();
    seeded.saveSessionListQueryMembershipWarmCacheEntries(home, account, ordinary);
    await seeded.saveCoveredSessionListQueryWarmCacheEntry(home, account, query, entry, current);

    const records = await listBrowserRecords(scope);
    expect(records.has(scope)).toBe(false);
    expect(records.size).toBe(21);
    expect(Math.max(...Array.from(records.values(), raw => raw.length))).toBeLessThan(281_000);

    vi.resetModules();
    const reloaded = await import('./warmCachePersistence');
    expect(await reloaded.loadCoveredSessionListQueryWarmCacheEntry(home, account, query, current)).toEqual(entry);
    expect(reloaded.loadSessionListQueryMembershipWarmCacheEntries(home, account)).toEqual(ordinary);

    const [chunkKey] = [...records].find(([, raw]) => raw.includes(entry.coverage.projections[1]!.c))!;
    await deleteBrowserRecord(chunkKey);
    expect(await reloaded.loadCoveredSessionListQueryWarmCacheEntry(home, account, query, current)).toBeUndefined();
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
    expect(await cache.loadCoveredSessionListQueryWarmCacheEntry(home, account, query, current)).toBeUndefined();
    expect(await cache.loadCoveredSessionListQueryWarmCacheEntry(otherHome, account, query, current)).toEqual(other);
});

it('clears the previous Account’s chunk set and fences a pending replacement when switching Accounts', async () => {
    const home = 'switch-home';
    const nextAccount = `${account}-next`;
    const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { replayHomeCredentialMutation } = await import('@/auth/storage/tokenStorage');
    const { listBrowserRecords } = await import('./browserRecordStorage');
    const cache = await import('./warmCachePersistence');
    const previous = coverage(home, 'previous', SESSION_LIST_PAGE_MAX_LIMIT + 1);
    const next = coverage(home, 'next');
    await cache.saveCoveredSessionListQueryWarmCacheEntry(home, account, query, previous, current);
    await cache.saveCoveredSessionListQueryWarmCacheEntry(home, nextAccount, query, next, current);
    let active = true;
    const pending = cache.saveCoveredSessionListQueryWarmCacheEntry(home, account, query,
        coverage(home, 'pending', SESSION_LIST_PAGE_MAX_LIMIT + 1), () => active);
    active = false;
    replayHomeCredentialMutation({ kind: 'credentials_set', serverId: home, serverUrl: 'https://switch-home.test',
        previousCredentials: { token: createAccountTokenForTests(account) },
        credentials: { token: createAccountTokenForTests(nextAccount) },
    });
    await pending;
    expect((await listBrowserRecords(`session-list-query-warm-cache-v1:${home}:${account}\0`)).size).toBe(0);
    expect(await cache.loadCoveredSessionListQueryWarmCacheEntry(home, nextAccount, query, current)).toEqual(next);
});

it('reports unavailable IndexedDB as a miss without falling back to Web Storage', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const home = 'unavailable-home';
    const cache = await import('./warmCachePersistence');
    await cache.saveCoveredSessionListQueryWarmCacheEntry(home, account, query, coverage(home, 'unavailable'), current);
    expect(await cache.loadCoveredSessionListQueryWarmCacheEntry(home, account, query, current)).toBeUndefined();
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
