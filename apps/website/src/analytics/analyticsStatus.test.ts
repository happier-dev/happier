import { beforeEach, describe, expect, it, vi } from 'vitest';

const posthog = {
    capture: vi.fn(),
    init: vi.fn((_key: string, config: { loaded?: () => void }) => config.loaded?.()),
    set_config: vi.fn(),
};

vi.mock('posthog-js/dist/module.slim.no-external', () => ({ default: posthog }));

function installBrowser({ gpc = false, optedOut = false, search = '', refusesStorage = false } = {}) {
    const storage = new Map<string, string>();
    if (optedOut) storage.set('happier:analytics', 'off');

    const windowEvents = new EventTarget();
    const readStorage = vi.fn((key: string) => storage.get(key) ?? null);
    vi.stubGlobal('window', {
        location: { pathname: '/', search },
        addEventListener: windowEvents.addEventListener.bind(windowEvents),
        get localStorage() {
            if (refusesStorage) throw new DOMException('The operation is insecure.', 'SecurityError');
            return {
                getItem: readStorage,
                setItem: (key: string, value: string) => storage.set(key, value),
                removeItem: (key: string) => storage.delete(key),
            };
        },
    });
    const navigator = { globalPrivacyControl: gpc };
    vi.stubGlobal('navigator', navigator);
    return {
        navigator,
        readStorage,
        restorePage: () => windowEvents.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })),
    };
}

describe('analytics status', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test');
        installBrowser();
    });

    it('notifies the footer when lazy analytics becomes active and when the user opts out', async () => {
        const analytics = await import('./analytics');
        const statuses: string[] = [];
        const unsubscribe = analytics.subscribeAnalyticsStatus(() => {
            statuses.push(analytics.getAnalyticsStatus());
        });

        analytics.initAnalytics();
        await vi.waitFor(() => expect(analytics.getAnalyticsStatus()).toBe('active'));

        analytics.optOut();
        expect(analytics.getAnalyticsStatus()).toBe('opted-out');

        analytics.optIn();
        expect(analytics.getAnalyticsStatus()).toBe('active');
        expect(statuses).toEqual(['active', 'opted-out', 'active']);
        unsubscribe();
    });

    it('keeps saved Off after restoring a page when reading storage fails', async () => {
        const browser = installBrowser();
        const analytics = await import('./analytics');
        analytics.initAnalytics();
        await vi.waitFor(() => expect(analytics.getAnalyticsStatus()).toBe('active'));
        analytics.track('before_off');

        analytics.optOut();
        expect(window.localStorage.getItem('happier:analytics')).toBe('off');
        browser.readStorage.mockImplementation(() => {
            throw new DOMException('The operation is insecure.', 'SecurityError');
        });
        browser.restorePage();
        expect.soft(analytics.getAnalyticsStatus()).toBe('opted-out');
        analytics.track('after_restore');

        browser.navigator.globalPrivacyControl = true;
        browser.restorePage();
        expect(analytics.getAnalyticsStatus()).toBe('browser-refused');
        browser.navigator.globalPrivacyControl = false;
        browser.restorePage();
        expect.soft(analytics.getAnalyticsStatus()).toBe('opted-out');
        analytics.track('after_gpc');

        browser.readStorage.mockReset();
        analytics.optIn();
        expect(analytics.getAnalyticsStatus()).toBe('active');
        analytics.track('after_explicit_on');

        expect(posthog.capture.mock.calls.map(([event]) => event)).toEqual(['before_off', 'after_explicit_on']);
    });

    it.each([false, true])('applies Off and renewed consent across tabs (earlier On write failed: %s)', async onWriteFailed => {
        // @ts-expect-error jsdom ships no types, and only this test opens a window of its own.
        const { JSDOM } = await import('jsdom');
        const { window } = new JSDOM('<iframe></iframe>', { url: 'https://website.example.test' });
        try {
            vi.stubGlobal('window', window);
            const sibling = window.document.querySelector('iframe')!.contentWindow!;
            const analytics = await import('./analytics');
            analytics.initAnalytics();
            await vi.waitFor(() => expect(analytics.getAnalyticsStatus()).toBe('active'));
            // This page's earlier local Allow must not hide a later shared refusal.
            if (onWriteFailed) {
                const removeItem = vi.spyOn(window.Storage.prototype, 'removeItem').mockImplementationOnce(() => {
                    throw new DOMException('The operation is insecure.', 'SecurityError');
                });
                analytics.optIn();
                expect(removeItem).toHaveBeenCalledWith('happier:analytics');
                removeItem.mockRestore();
            } else {
                analytics.optIn();
            }

            const changeFromSibling = async (change: () => void) => {
                const delivered = new Promise<void>(resolve => window.addEventListener('storage', () => resolve(), { once: true }));
                change();
                await delivered;
                window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
            };

            analytics.track('before_off');
            await changeFromSibling(() => sibling.localStorage.setItem('happier:analytics', 'off'));
            expect.soft(analytics.getAnalyticsStatus()).toBe('opted-out');
            analytics.track('after_off');
            if (onWriteFailed) {
                analytics.optIn();
            } else {
                await changeFromSibling(() => sibling.localStorage.removeItem('happier:analytics'));
            }
            expect(analytics.getAnalyticsStatus()).toBe('active');
            analytics.track('after_allow');

            expect(posthog.capture.mock.calls.map(([event]) => event)).toEqual(['before_off', 'after_allow']);
        } finally {
            window.close();
        }
    });

    it('reports Global Privacy Control as the reason analytics did not start', async () => {
        installBrowser({ gpc: true });
        const analytics = await import('./analytics');

        analytics.initAnalytics();

        expect(analytics.getAnalyticsStatus()).toBe('browser-refused');
        expect(posthog.init).not.toHaveBeenCalled();
    });

    it.each([
        { refusal: 'the address', search: '?analytics=off' },
        { refusal: 'the footer', search: '' },
    ])('keeps a refusal from $refusal when the browser refuses storage', async ({ search }) => {
        installBrowser({ search, refusesStorage: true });
        const analytics = await import('./analytics');

        analytics.initAnalytics();
        // The footer can say no while the client is still loading.
        if (!search) analytics.optOut();
        await vi.dynamicImportSettled();

        expect(analytics.getAnalyticsStatus()).toBe('opted-out');
        expect(posthog.init).not.toHaveBeenCalled();

        // The visitor's own later yes on the same page counts more than the address.
        analytics.optIn();
        await vi.waitFor(() => expect(analytics.getAnalyticsStatus()).toBe('active'));
    });

    it.each([false, true])('starts once from ?analytics=on (storage refused: %s)', async refusesStorage => {
        installBrowser({ search: '?analytics=on', optedOut: true, refusesStorage });
        const analytics = await import('./analytics');

        analytics.initAnalytics();
        await vi.waitFor(() => expect(analytics.getAnalyticsStatus()).toBe('active'));
        await vi.dynamicImportSettled();

        expect(posthog.init).toHaveBeenCalledTimes(1);
    });

    it('lets Global Privacy Control win over ?analytics=on', async () => {
        installBrowser({ search: '?analytics=on', gpc: true });
        const analytics = await import('./analytics');

        analytics.initAnalytics();
        await vi.dynamicImportSettled();

        expect(analytics.getAnalyticsStatus()).toBe('browser-refused');
        expect(posthog.init).not.toHaveBeenCalled();
    });
});
