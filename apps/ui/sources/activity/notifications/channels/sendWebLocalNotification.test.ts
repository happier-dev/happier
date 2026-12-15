import { afterEach, describe, expect, it, vi } from 'vitest';

import { installBrowserNotificationApiStub } from '@/dev/testkit/mocks/browserNotification';

import {
    readBrowserNotificationPermission,
    requestWebLocalNotificationPermission,
    sendWebLocalNotification,
    subscribeBrowserNotificationPermissionChange,
} from './sendWebLocalNotification';

describe('sendWebLocalNotification', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('shows a system notification when the browser already granted permission', async () => {
        const browser = installBrowserNotificationApiStub('granted');

        const sent = await sendWebLocalNotification({ title: 'Ready session', body: 'Everything is ready.', tag: 'session-1' });

        expect(sent).toBe(true);
        expect(browser.shown).toHaveLength(1);
        expect(browser.shown[0]).toMatchObject({
            title: 'Ready session',
            options: { body: 'Everything is ready.', tag: 'session-1' },
        });
    });

    it.each(['default', 'denied'] as const)('never prompts or shows a notification while permission is %s', async (permission) => {
        const browser = installBrowserNotificationApiStub(permission);

        await expect(sendWebLocalNotification({ title: 'Ready session', body: 'Done.' })).resolves.toBe(false);

        expect(browser.shown).toHaveLength(0);
        expect(browser.requestPermission).not.toHaveBeenCalled();
    });

    it('focuses the page, closes the notification, and opens its target when clicked', async () => {
        const browser = installBrowserNotificationApiStub('granted');
        const focus = vi.fn();
        vi.stubGlobal('focus', focus);
        const onClick = vi.fn();

        await sendWebLocalNotification({ title: 'Ready session', body: 'Done.', onClick });
        browser.shown[0].onclick?.();

        expect(focus).toHaveBeenCalledTimes(1);
        expect(browser.shown[0].close).toHaveBeenCalledTimes(1);
        expect(onClick).toHaveBeenCalledTimes(1);
    });

    it('asks for permission only while the browser has not decided yet', async () => {
        const undecided = installBrowserNotificationApiStub('default');
        await requestWebLocalNotificationPermission();
        expect(undecided.requestPermission).toHaveBeenCalledTimes(1);

        const denied = installBrowserNotificationApiStub('denied');
        await requestWebLocalNotificationPermission();
        expect(denied.requestPermission).not.toHaveBeenCalled();
    });

    it('does nothing where the browser has no Notification API', async () => {
        vi.stubGlobal('Notification', undefined);

        await expect(sendWebLocalNotification({ title: 'Ready session', body: 'Done.' })).resolves.toBe(false);
        await expect(requestWebLocalNotificationPermission()).resolves.toBeUndefined();
        expect(readBrowserNotificationPermission()).toBeNull();
    });

    it.each(['granted', 'denied', 'default'] as const)(
        'reads the current browser notification permission state (%s)',
        (permission) => {
            installBrowserNotificationApiStub(permission);
            expect(readBrowserNotificationPermission()).toBe(permission);
        },
    );

    it('returns null when Notification is present on globalThis but not a constructor function', () => {
        vi.stubGlobal('Notification', { permission: 'granted' });
        expect(readBrowserNotificationPermission()).toBeNull();
    });

    it('subscribes to navigator.permissions notifications change events and cleans up on dispose', async () => {
        const listeners = new Set<() => void>();
        const addEventListener = vi.fn((event: string, listener: () => void) => {
            if (event === 'change') listeners.add(listener);
        });
        const removeEventListener = vi.fn((event: string, listener: () => void) => {
            if (event === 'change') listeners.delete(listener);
        });
        const query = vi.fn(async () => ({
            addEventListener,
            removeEventListener,
        }));
        vi.stubGlobal('navigator', { permissions: { query } });

        const onChange = vi.fn();
        const unsubscribe = subscribeBrowserNotificationPermissionChange(onChange);
        await Promise.resolve();
        await Promise.resolve();

        expect(query).toHaveBeenCalledWith({ name: 'notifications' });
        expect(listeners.size).toBe(1);

        for (const listener of listeners) {
            listener();
        }
        expect(onChange).toHaveBeenCalledTimes(1);

        unsubscribe();
        expect(removeEventListener).toHaveBeenCalledTimes(1);
        expect(listeners.size).toBe(0);
    });

    it('returns a safe no-op cleanup when navigator.permissions is missing or rejects', async () => {
        vi.stubGlobal('navigator', {
            permissions: {
                query: vi.fn(async () => {
                    throw new Error('Unsupported');
                }),
            },
        });
        const unsubscribe = subscribeBrowserNotificationPermissionChange(vi.fn());
        await Promise.resolve();
        expect(() => unsubscribe()).not.toThrow();

        vi.stubGlobal('navigator', undefined);
        const missingUnsubscribe = subscribeBrowserNotificationPermissionChange(vi.fn());
        expect(() => missingUnsubscribe()).not.toThrow();
    });
});
