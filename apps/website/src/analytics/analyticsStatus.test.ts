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

    vi.stubGlobal('window', {
        location: { pathname: '/', search },
        addEventListener: () => {},
        get localStorage() {
            if (refusesStorage) throw new DOMException('The operation is insecure.', 'SecurityError');
            return {
                getItem: (key: string) => storage.get(key) ?? null,
                setItem: (key: string, value: string) => storage.set(key, value),
                removeItem: (key: string) => storage.delete(key),
            };
        },
    });
    vi.stubGlobal('navigator', { globalPrivacyControl: gpc });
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

    it('applies Off and renewed consent from a neighboring tab before attempting capture', async () => {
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
            analytics.optIn();

            const changeFromSibling = async (change: () => void) => {
                const delivered = new Promise<void>(resolve => window.addEventListener('storage', () => resolve(), { once: true }));
                change();
                await delivered;
                window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
            };

            analytics.track('before_off');
            await changeFromSibling(() => sibling.localStorage.setItem('happier:analytics', 'off'));
            analytics.track('after_off');
            await changeFromSibling(() => sibling.localStorage.removeItem('happier:analytics'));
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
