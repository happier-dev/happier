import { z } from 'zod';
import { SideChatPlacementSchema, type SideChatPlacement } from '@happier-dev/protocol/actions/appShellActionFamily';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { serverAccountScopedStorageKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { FrameRect } from '@happier-dev/plugin-ui/presentation';
import type { SessionAddress } from './sessionAddress';

export type SideChatDeviceState = Readonly<{
    recents: readonly SessionAddress[];
    placement?: SideChatPlacement;
    rects: Readonly<Record<string, FrameRect>>;
    dockWidth?: number;
}>;

export const EMPTY_SIDE_CHAT_DEVICE: SideChatDeviceState = { recents: [], rects: {} };

// One device-local view projection. Session history and record associations belong to Sessions.
const localKey = (scope: ServerAccountScope) => serverAccountScopedStorageKey('side-chat-presentation-v1', scope);
const savedStateSchema = z.object({
    recents: z.array(z.object({ serverId: z.string(), sessionId: z.string().min(1) })),
    placement: z.optional(SideChatPlacementSchema),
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
        return parsed.success ? parsed.data : EMPTY_SIDE_CHAT_DEVICE;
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

/** The projection and its stored snapshot use the same retirement edit. */
export function withoutSideChatSession(state: SideChatDeviceState, sessionId: string): SideChatDeviceState {
    const recents = state.recents.filter(recent => recent.sessionId !== sessionId);
    if (recents.length === state.recents.length && !Object.hasOwn(state.rects, sessionId)) return state;
    const { [sessionId]: _retired, ...rects } = state.rects;
    return { ...state, recents, rects };
}

const retirementListeners = new Map<string, Set<(sessionId: string) => void>>();

export function subscribeSideChatSessionRetirement(scope: ServerAccountScope, listener: (sessionId: string) => void): () => void {
    const key = localKey(scope);
    let listeners = retirementListeners.get(key);
    if (!listeners) retirementListeners.set(key, listeners = new Set());
    const registered = listeners;
    registered.add(listener);
    return () => {
        registered.delete(listener);
        if (registered.size === 0) retirementListeners.delete(key);
    };
}

export function retireSideChatSession(scope: ServerAccountScope, sessionId: string): void {
    const stored = readSideChatDeviceState(scope);
    const next = withoutSideChatSession(stored, sessionId);
    if (next !== stored) saveSideChatDeviceState(scope, next);
    for (const listener of retirementListeners.get(localKey(scope)) ?? []) listener(sessionId);
}
