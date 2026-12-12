import { z } from 'zod';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { serverAccountScopedStorageKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { EMPTY_SIDE_CHAT_DEVICE, type SideChatDeviceState } from './sideChatPresentation';

// One device-local view projection. Session history and record associations belong to Sessions.
const localKey = (scope: ServerAccountScope) => serverAccountScopedStorageKey('side-chat-presentation-v1', scope);
const savedStateSchema = z.object({
    recents: z.array(z.object({ serverId: z.string(), sessionId: z.string().min(1) })),
    placement: z.enum(['docked', 'floating']),
    placementExplicit: z.boolean().optional(),
    rects: z.record(z.string(), z.object({
        x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive(),
    })),
    dockWidth: z.number().positive().optional(),
});

export function readSideChatDeviceState(scope: ServerAccountScope): SideChatDeviceState {
    try {
        const value = getPersistenceStorage().getString(localKey(scope));
        if (!value) return EMPTY_SIDE_CHAT_DEVICE;
        const parsed = savedStateSchema.safeParse(JSON.parse(value));
        if (!parsed.success) return EMPTY_SIDE_CHAT_DEVICE;
        // Opening a Session used to persist the automatic default alongside recents. Old
        // records cannot distinguish that write from an explicit Dock selection.
        return parsed.data.placementExplicit ? parsed.data
            : { ...parsed.data, placement: EMPTY_SIDE_CHAT_DEVICE.placement };
    } catch {
        return EMPTY_SIDE_CHAT_DEVICE;
    }
}

export function saveSideChatDeviceState(scope: ServerAccountScope, state: SideChatDeviceState): void {
    try {
        const storage = getPersistenceStorage();
        const key = localKey(scope);
        const serialized = JSON.stringify(state);
        if (storage.getString(key) !== serialized) storage.set(key, serialized);
    } catch {
        // The current overlay retains its position and recents for the lifetime of the shell.
    }
}
