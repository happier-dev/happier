import { afterEach, describe, expect, it, vi } from 'vitest';

const runtimeState = vi.hoisted(() => ({
    activelyViewed: true,
    changeListeners: new Set<() => void>(),
    intervalCallback: null as (() => void) | null,
    intervalDispose: vi.fn(),
}));

vi.mock('@/utils/runtime/isRuntimeActive', () => ({
    isHostActivelyViewed: () => runtimeState.activelyViewed,
    subscribeToRuntimeActiveChange: (listener: () => void) => {
        runtimeState.changeListeners.add(listener);
        return () => {
            runtimeState.changeListeners.delete(listener);
        };
    },
    startRuntimeActiveGatedInterval: (tick: () => void) => {
        runtimeState.intervalCallback = tick;
        return runtimeState.intervalDispose;
    },
}));

class MemoryStorage {
    private readonly values = new Map<string, string>();
    getItem(key: string): string | null {
        return this.values.get(key) ?? null;
    }
    setItem(key: string, value: string): void {
        this.values.set(key, value);
    }
    removeItem(key: string): void {
        this.values.delete(key);
    }
}

describe('webFocusedTabPresence', () => {
    afterEach(() => {
        runtimeState.activelyViewed = true;
        runtimeState.changeListeners.clear();
        runtimeState.intervalCallback = null;
        runtimeState.intervalDispose.mockClear();
        vi.unstubAllGlobals();
    });

    it('publishes active tab foreground behavior, honors TTL, and clears only on matching tab ownership', async () => {
        const localStorageStub = new MemoryStorage();
        vi.stubGlobal('localStorage', localStorageStub);

        const {
            WEB_FOCUSED_TAB_PRESENCE_KEY,
            publishWebFocusedTabPresence,
            readFocusedWebTabBehavior,
        } = await import('./webFocusedTabPresence');

        let behavior: 'full' | 'silent' | 'off' = 'off';
        const now = Date.now();
        const publisher = publishWebFocusedTabPresence({
            tabId: 'tab-a',
            readBehavior: () => behavior,
        });

        expect(readFocusedWebTabBehavior({ nowMs: now })).toBe('off');
        expect(readFocusedWebTabBehavior({ nowMs: now, excludeTabId: 'tab-a' })).toBeNull();
        expect(readFocusedWebTabBehavior({ nowMs: now, excludeTabId: 'tab-other' })).toBe('off');

        behavior = 'silent';
        publisher.syncNow();
        expect(readFocusedWebTabBehavior({ nowMs: now })).toBe('silent');

        // Another tab writing its own record must not be cleared when tab-a loses focus later.
        localStorageStub.setItem(WEB_FOCUSED_TAB_PRESENCE_KEY, JSON.stringify({
            tabId: 'tab-other',
            updatedAtMs: now,
            foregroundBehavior: 'off',
        }));
        runtimeState.activelyViewed = false;
        for (const listener of runtimeState.changeListeners) {
            listener();
        }
        expect(readFocusedWebTabBehavior({ nowMs: now })).toBe('off');
        expect(readFocusedWebTabBehavior({ nowMs: now, excludeTabId: 'tab-a' })).toBe('off');

        // Expired records are treated as absent.
        expect(readFocusedWebTabBehavior({ nowMs: now + 60_000 })).toBeNull();

        publisher.dispose();
        expect(runtimeState.intervalDispose).toHaveBeenCalledTimes(1);
    });

    it('clears its own presence record when actively viewed transitions to false or disposed', async () => {
        const localStorageStub = new MemoryStorage();
        vi.stubGlobal('localStorage', localStorageStub);

        const {
            publishWebFocusedTabPresence,
            readFocusedWebTabBehavior,
        } = await import('./webFocusedTabPresence');

        const publisher = publishWebFocusedTabPresence({
            tabId: 'tab-a',
            readBehavior: () => 'off',
        });
        expect(readFocusedWebTabBehavior()).toBe('off');

        runtimeState.activelyViewed = false;
        for (const listener of runtimeState.changeListeners) {
            listener();
        }
        expect(readFocusedWebTabBehavior()).toBeNull();

        runtimeState.activelyViewed = true;
        for (const listener of runtimeState.changeListeners) {
            listener();
        }
        expect(readFocusedWebTabBehavior()).toBe('off');

        publisher.dispose();
        expect(readFocusedWebTabBehavior()).toBeNull();
    });
});
