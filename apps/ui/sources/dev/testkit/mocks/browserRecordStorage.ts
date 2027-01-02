type BrowserRecordStorageModule = typeof import('@/sync/domains/state/browserRecordStorage');

class MockBrowserRecordDatabaseOpenError extends Error {
    readonly code = 'indexeddb_open_failed';

    constructor(cause: unknown) {
        super('Could not open the local records database.', { cause });
        this.name = 'BrowserRecordDatabaseOpenError';
    }
}

/** IndexedDB boundary fixture; keeps the synchronous transactional update contract. */
export function createBrowserRecordStorageModuleMock(): BrowserRecordStorageModule {
    const records = new Map<string, string>();
    const clearListeners = new Set<() => void>();
    const updateBrowserRecords: BrowserRecordStorageModule['updateBrowserRecords'] = async (keys, update) => {
        const next = update(new Map(keys.map((key) => [key, records.get(key)])));
        if (next.deletePrefix !== undefined) {
            for (const key of [...records.keys()]) {
                if (key.startsWith(next.deletePrefix)) records.delete(key);
            }
        }
        for (const [key, value] of next.values) {
            if (value === undefined) records.delete(key);
            else records.set(key, value);
        }
        return next.result;
    };
    const updateBrowserRecord: BrowserRecordStorageModule['updateBrowserRecord'] = (key, update) =>
        updateBrowserRecords([key], (current) => {
            const next = update(current.get(key));
            return { values: new Map([[key, next.value]]), result: next.result };
        });
    const deleteBrowserRecordsWhere: BrowserRecordStorageModule['deleteBrowserRecordsWhere'] = async (matches) => {
        for (const key of records.keys()) {
            if (matches(key)) records.delete(key);
        }
    };
    return {
        // This fixture substitutes record transactions; callers needing raw IndexedDB must install that OS boundary.
        BrowserRecordDatabaseOpenError: MockBrowserRecordDatabaseOpenError,
        openBrowserRecordDatabase: async () => { throw new Error('Raw IndexedDB is not configured by the browser record fixture'); },
        readBrowserRecord: async (key) => records.get(key),
        readBrowserRecords: async (keys) => new Map(keys.flatMap((key) => {
            const value = records.get(key);
            return value === undefined ? [] : [[key, value] as const];
        })),
        updateBrowserRecord,
        updateBrowserRecords,
        writeBrowserRecord: (key, value) => updateBrowserRecord(key, () => ({ value, result: undefined })),
        deleteBrowserRecord: (key) => updateBrowserRecord(key, () => ({ value: undefined, result: undefined })),
        deleteBrowserRecordsByPrefix: (prefix) => deleteBrowserRecordsWhere(key => key.startsWith(prefix)),
        deleteBrowserRecordsWhere,
        listBrowserRecords: async (prefix) => new Map([...records].filter(([key]) => key.startsWith(prefix))),
        clearBrowserRecords: async () => {
            records.clear();
            for (const listener of clearListeners) listener();
        },
        onBrowserRecordsCleared: (listener) => {
            clearListeners.add(listener);
            return () => { clearListeners.delete(listener); };
        },
        clearEmbedBrowserRecords: () => { records.clear(); },
    };
}
