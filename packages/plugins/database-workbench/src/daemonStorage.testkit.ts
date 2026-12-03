import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { StorageScopeService, StorageService } from '@happier-dev/plugin-sdk/storage';

export function createMemoryDaemonStorageFixture(onRead?: () => void): {
    entries: Map<string, JsonValue>;
    storage: StorageService;
} {
    const entries = new Map<string, JsonValue>();
    // The test caller supplies T for the JSON stored at each key, as with the host scope.
    const read = <T extends JsonValue>(key: string) => (entries.get(key) ?? null) as T | null;
    const scope: StorageScopeService = {
        async get<T extends JsonValue = JsonValue>(key: string) {
            onRead?.();
            return read<T>(key);
        },
        async set(key, value) { entries.set(key, value); },
        async delete(key) { entries.delete(key); },
        async list(options) {
            return { items: [...entries.keys()].filter(key => key.startsWith(options?.prefix ?? '')).map(key => ({ key })) };
        },
        consistency() { return { kind: 'authoritativeSerializable' }; },
        async transaction(run) { return run(scope); },
    };
    return {
        entries,
        storage: {
            daemon: {
                ...scope,
                async getMany<T extends JsonValue = JsonValue>(keys: readonly string[]) {
                    onRead?.();
                    return keys.map(key => read<T>(key));
                },
                async database(): Promise<never> { throw new Error('No daemon database requested'); },
            },
            daemonSession: scope,
            ephemeral: scope,
        },
    };
}
