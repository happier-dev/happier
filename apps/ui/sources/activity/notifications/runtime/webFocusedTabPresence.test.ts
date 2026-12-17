import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

const scope = { serverId: 'server-a', accountId: 'account-a' };

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'web' }, AppState: { currentState: 'active' } });
});

function installBrowserFocus() {
    let focused = true;
    const document = Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => focused });
    const window = new EventTarget();
    vi.stubGlobal('document', document);
    vi.stubGlobal('window', window);
    return {
        setFocus(next: boolean) {
            focused = next;
            window.dispatchEvent(new Event(next ? 'focus' : 'blur'));
        },
        setVisibility(visibilityState: 'visible' | 'hidden') {
            document.visibilityState = visibilityState;
            document.dispatchEvent(new Event('visibilitychange'));
        },
    };
}

class MemoryStorage {
    private readonly values = new Map<string, string>();
    beforeRemove?: () => void;

    get length(): number {
        return this.values.size;
    }

    key(index: number): string | null {
        return Array.from(this.values.keys())[index] ?? null;
    }

    getItem(key: string): string | null {
        return this.values.get(key) ?? null;
    }
    setItem(key: string, value: string): void {
        this.values.set(key, value);
    }
    removeItem(key: string): void {
        this.beforeRemove?.();
        this.values.delete(key);
    }
}

describe('webFocusedTabPresence', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('publishes the focused tab preferences and reads fresh presence from peers in the same scope', async () => {
        installBrowserFocus();
        const localStorageStub = new MemoryStorage();
        vi.stubGlobal('localStorage', localStorageStub);

        const {
            publishWebFocusedTabPresence,
            readFocusedWebTabPreferences,
        } = await import('./webFocusedTabPresence');

        let behavior: 'full' | 'silent' | 'off' = 'off';
        const now = Date.now();
        const publisher = publishWebFocusedTabPresence({
            tabId: 'tab-a',
            readScope: () => scope,
            readPreferences: () => ({ localNotificationsForegroundBehavior: behavior }),
        });

        expect(readFocusedWebTabPreferences({ scope, nowMs: now, excludeTabId: 'tab-a' })).toBeNull();
        expect(readFocusedWebTabPreferences({ scope, nowMs: now, excludeTabId: 'tab-other' }))
            .toMatchObject({ localNotificationsForegroundBehavior: 'off' });
        expect(readFocusedWebTabPreferences({ scope: { ...scope, accountId: 'account-b' }, nowMs: now, excludeTabId: 'tab-other' }))
            .toBeNull();

        behavior = 'silent';
        publisher.syncNow();
        expect(readFocusedWebTabPreferences({ scope, nowMs: now, excludeTabId: 'tab-other' }))
            .toMatchObject({ localNotificationsForegroundBehavior: 'silent' });

        vi.advanceTimersByTime(60_000);
        expect(readFocusedWebTabPreferences({ scope, excludeTabId: 'tab-other' }))
            .toMatchObject({ localNotificationsForegroundBehavior: 'silent' });
        expect(readFocusedWebTabPreferences({ scope, nowMs: Date.now() + 60_000, excludeTabId: 'tab-other' })).toBeNull();

        publisher.dispose();
    });

    it('withdraws its own presence on blur, scope change, or disposal', async () => {
        const browser = installBrowserFocus();
        const localStorageStub = new MemoryStorage();
        vi.stubGlobal('localStorage', localStorageStub);

        const {
            publishWebFocusedTabPresence,
            readFocusedWebTabPreferences,
        } = await import('./webFocusedTabPresence');

        let currentScope: ServerAccountScope | null = scope;
        const publisher = publishWebFocusedTabPresence({
            tabId: 'tab-a',
            readScope: () => currentScope,
            readPreferences: () => ({ localNotificationsForegroundBehavior: 'off' }),
        });
        expect(readFocusedWebTabPreferences({ scope, excludeTabId: 'tab-other' }))
            .toMatchObject({ localNotificationsForegroundBehavior: 'off' });

        browser.setFocus(false);
        expect(readFocusedWebTabPreferences({ scope, excludeTabId: 'tab-other' })).toBeNull();

        browser.setFocus(true);
        expect(readFocusedWebTabPreferences({ scope, excludeTabId: 'tab-other' }))
            .toMatchObject({ localNotificationsForegroundBehavior: 'off' });

        browser.setVisibility('hidden');
        vi.advanceTimersByTime(60_000);
        expect(readFocusedWebTabPreferences({ scope, excludeTabId: 'tab-other' })).toBeNull();
        browser.setVisibility('visible');
        expect(readFocusedWebTabPreferences({ scope, excludeTabId: 'tab-other' }))
            .toMatchObject({ localNotificationsForegroundBehavior: 'off' });

        const nextScope = { ...scope, serverId: 'server-b' };
        currentScope = nextScope;
        publisher.syncNow();
        expect(readFocusedWebTabPreferences({ scope, excludeTabId: 'tab-other' })).toBeNull();
        expect(readFocusedWebTabPreferences({ scope: nextScope, excludeTabId: 'tab-other' })).not.toBeNull();

        currentScope = null;
        publisher.syncNow();
        expect(readFocusedWebTabPreferences({ scope: nextScope, excludeTabId: 'tab-other' })).toBeNull();

        currentScope = nextScope;
        publisher.syncNow();
        publisher.dispose();
        expect(readFocusedWebTabPreferences({ scope: nextScope, excludeTabId: 'tab-other' })).toBeNull();
    });

    it('keeps new focus when a different tab publishes during the previous tab cleanup', async () => {
        installBrowserFocus();
        const localStorageStub = new MemoryStorage();
        vi.stubGlobal('localStorage', localStorageStub);
        const { publishWebFocusedTabPresence, readFocusedWebTabPreferences } = await import('./webFocusedTabPresence');
        const previous = publishWebFocusedTabPresence({
            tabId: 'previous',
            readScope: () => scope,
            readPreferences: () => ({ localNotificationsForegroundBehavior: 'off' }),
        });

        let disposeNext: () => void = () => {};
        localStorageStub.beforeRemove = () => {
            localStorageStub.beforeRemove = undefined;
            disposeNext = publishWebFocusedTabPresence({
                tabId: 'next',
                readScope: () => scope,
                readPreferences: () => ({ localNotificationsForegroundBehavior: 'silent' }),
            }).dispose;
        };
        previous.dispose();

        expect(readFocusedWebTabPreferences({ scope, excludeTabId: 'observer' }))
            .toMatchObject({ localNotificationsForegroundBehavior: 'silent' });
        disposeNext();
    });
});
