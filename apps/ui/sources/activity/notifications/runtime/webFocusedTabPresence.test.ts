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
        window,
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

    it('publishes the focused tab presence and reads fresh observations from peers in the same scope', async () => {
        installBrowserFocus();
        const localStorageStub = new MemoryStorage();
        vi.stubGlobal('localStorage', localStorageStub);

        const {
            publishWebFocusedTabPresence,
            hasFocusedWebNotificationTab,
        } = await import('./webFocusedTabPresence');

        const now = Date.now();
        const publisher = publishWebFocusedTabPresence({
            tabId: 'tab-a',
            readScope: () => scope,
        });

        expect(hasFocusedWebNotificationTab(scope, 'tab-a', now)).toBe(false);
        expect(hasFocusedWebNotificationTab(scope, 'tab-other', now)).toBe(true);
        expect(hasFocusedWebNotificationTab({ ...scope, accountId: 'account-b' }, 'tab-other', now))
            .toBe(false);

        vi.advanceTimersByTime(60_000);
        expect(hasFocusedWebNotificationTab(scope, 'tab-other')).toBe(true);
        expect(hasFocusedWebNotificationTab(scope, 'tab-other', Date.now() + 60_000)).toBe(false);

        publisher.dispose();
    });

    it('withdraws its own presence on blur, scope change, or disposal', async () => {
        const browser = installBrowserFocus();
        const localStorageStub = new MemoryStorage();
        vi.stubGlobal('localStorage', localStorageStub);

        const {
            publishWebFocusedTabPresence,
            hasFocusedWebNotificationTab,
        } = await import('./webFocusedTabPresence');

        let currentScope: ServerAccountScope | null = scope;
        const publisher = publishWebFocusedTabPresence({
            tabId: 'tab-a',
            readScope: () => currentScope,
        });
        expect(hasFocusedWebNotificationTab(scope, 'tab-other')).toBe(true);

        browser.setFocus(false);
        expect(hasFocusedWebNotificationTab(scope, 'tab-other')).toBe(false);

        browser.setFocus(true);
        expect(hasFocusedWebNotificationTab(scope, 'tab-other')).toBe(true);

        browser.setVisibility('hidden');
        vi.advanceTimersByTime(60_000);
        expect(hasFocusedWebNotificationTab(scope, 'tab-other')).toBe(false);
        browser.setVisibility('visible');
        expect(hasFocusedWebNotificationTab(scope, 'tab-other')).toBe(true);

        browser.window.dispatchEvent(new Event('pagehide'));
        vi.advanceTimersByTime(60_000);
        expect(hasFocusedWebNotificationTab(scope, 'tab-other')).toBe(false);
        browser.window.dispatchEvent(new Event('pageshow'));
        expect(hasFocusedWebNotificationTab(scope, 'tab-other')).toBe(true);

        const nextScope = { ...scope, serverId: 'server-b' };
        currentScope = nextScope;
        publisher.syncNow();
        expect(hasFocusedWebNotificationTab(scope, 'tab-other')).toBe(false);
        expect(hasFocusedWebNotificationTab(nextScope, 'tab-other')).toBe(true);

        currentScope = null;
        publisher.syncNow();
        expect(hasFocusedWebNotificationTab(nextScope, 'tab-other')).toBe(false);

        currentScope = nextScope;
        publisher.syncNow();
        publisher.dispose();
        expect(hasFocusedWebNotificationTab(nextScope, 'tab-other')).toBe(false);
    });

    it('keeps new focus when a different tab publishes during the previous tab cleanup', async () => {
        installBrowserFocus();
        const localStorageStub = new MemoryStorage();
        vi.stubGlobal('localStorage', localStorageStub);
        const { publishWebFocusedTabPresence, hasFocusedWebNotificationTab } = await import('./webFocusedTabPresence');
        const previous = publishWebFocusedTabPresence({
            tabId: 'previous',
            readScope: () => scope,
        });

        let disposeNext: () => void = () => {};
        localStorageStub.beforeRemove = () => {
            localStorageStub.beforeRemove = undefined;
            disposeNext = publishWebFocusedTabPresence({
                tabId: 'next',
                readScope: () => scope,
            }).dispose;
        };
        previous.dispose();

        expect(hasFocusedWebNotificationTab(scope, 'observer')).toBe(true);
        disposeNext();
    });
});
