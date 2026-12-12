import { z } from 'zod';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { serverAccountScopedStorageKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { EMPTY_SIDE_CHAT_DEVICE, type SideChatDeviceState } from './sideChatPresentation';

// One device-local view projection. Session history and record associations belong to Sessions.
const localKey = (scope: ServerAccountScope) => serverAccountScopedStorageKey('side-chat-presentation-v1', scope);
const savedStateSchema = z.object({
    recents: z.array(z.object({ serverId: z.string(), sessionId: z.string().min(1) })),
    placement: z.enum(['docked', 'floating']),
    rects: z.record(z.string(), z.object({
        x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive(),
    })),
    dockWidth: z.number().positive().optional(),
});

type SideChatStorage = ReturnType<typeof getPersistenceStorage>;
type CachedReadEntry = Readonly<{ raw: string; state: SideChatDeviceState }>;
type CachedSaveEntry = Readonly<{ stateRef: SideChatDeviceState; serialized: string }>;

const readCacheByStorage = new WeakMap<SideChatStorage, Map<string, CachedReadEntry>>();
const saveCacheByStorage = new WeakMap<SideChatStorage, Map<string, CachedSaveEntry>>();

function getReadCache(storage: SideChatStorage): Map<string, CachedReadEntry> {
    let map = readCacheByStorage.get(storage);
    if (!map) {
        map = new Map();
        readCacheByStorage.set(storage, map);
    }
    return map;
}

function getSaveCache(storage: SideChatStorage): Map<string, CachedSaveEntry> {
    let map = saveCacheByStorage.get(storage);
    if (!map) {
        map = new Map();
        saveCacheByStorage.set(storage, map);
    }
    return map;
}

export function readSideChatDeviceState(scope: ServerAccountScope): SideChatDeviceState {
    try {
        const storage = getPersistenceStorage();
        const key = localKey(scope);
        const value = storage.getString(key);
        if (!value) return EMPTY_SIDE_CHAT_DEVICE;
        const readCache = getReadCache(storage);
        const cached = readCache.get(key);
        if (cached && cached.raw === value) return cached.state;
        const parsed = savedStateSchema.safeParse(JSON.parse(value));
        if (!parsed.success) return EMPTY_SIDE_CHAT_DEVICE;
        readCache.set(key, { raw: value, state: parsed.data });
        return parsed.data;
    } catch {
        return EMPTY_SIDE_CHAT_DEVICE;
    }
}

export function saveSideChatDeviceState(scope: ServerAccountScope, state: SideChatDeviceState): void {
    try {
        const storage = getPersistenceStorage();
        const key = localKey(scope);
        const saveCache = getSaveCache(storage);
        const cached = saveCache.get(key);
        const serialized = cached && cached.stateRef === state ? cached.serialized : JSON.stringify(state);
        if (!cached || cached.stateRef !== state || cached.serialized !== serialized) {
            saveCache.set(key, { stateRef: state, serialized });
        }
        if (storage.getString(key) !== serialized) storage.set(key, serialized);
    } catch {
        // The current overlay retains its position and recents for the lifetime of the shell.
    }
}
