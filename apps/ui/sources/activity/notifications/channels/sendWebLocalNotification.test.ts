import { afterEach, expect, it, vi } from 'vitest';

import { isWebLocalNotificationPermissionGranted, subscribeWebLocalNotificationPermission } from './sendWebLocalNotification';

afterEach(() => vi.unstubAllGlobals());

it('tracks permission changes from the browser without an in-app prompt', async () => {
    const status = new EventTarget();
    let permission: NotificationPermission = 'denied';
    vi.stubGlobal('Notification', class {
        static get permission() { return permission; }
    });
    vi.stubGlobal('navigator', { permissions: { query: async () => status } });
    const observed: boolean[] = [];
    const unsubscribe = subscribeWebLocalNotificationPermission(() => {
        observed.push(isWebLocalNotificationPermissionGranted());
    });
    await Promise.resolve();
    try {
        expect(isWebLocalNotificationPermissionGranted()).toBe(false);
        permission = 'granted';
        status.dispatchEvent(new Event('change'));
        permission = 'denied';
        status.dispatchEvent(new Event('change'));
        expect(observed).toEqual([true, false]);
    } finally {
        unsubscribe();
    }
    permission = 'granted';
    status.dispatchEvent(new Event('change'));
    expect(observed).toEqual([true, false]);
});
