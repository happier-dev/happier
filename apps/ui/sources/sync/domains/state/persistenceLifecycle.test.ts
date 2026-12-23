import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';

describe('clearPersistence storage lifecycle', () => {
    let platform: typeof import('react-native').Platform;
    let originalPlatform: typeof platform.OS;

    beforeEach(async () => {
        vi.resetModules();
        vi.stubGlobal('indexedDB', new IDBFactory());
        platform = (await import('react-native')).Platform;
        originalPlatform = platform.OS;
    });

    afterEach(() => {
        Object.defineProperty(platform, 'OS', { configurable: true, value: originalPlatform });
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('keeps native clearing synchronous without browser storage', async () => {
        Object.defineProperty(platform, 'OS', { configurable: true, value: 'ios' });
        vi.stubGlobal('indexedDB', undefined);
        const { clearPersistence, getPersistenceStorage } = await import('./persistence');
        const legacy = getPersistenceStorage();
        legacy.set('settings', 'native settings');
        const completion = clearPersistence();
        expect(legacy.getAllKeys()).toEqual([]);
        await completion;
    });

    it('clears durable browser records and pending draft writes before completing', async () => {
        Object.defineProperty(platform, 'OS', { configurable: true, value: 'web' });
        const records = await import('./browserRecordStorage');
        const drafts = await import('../../ops/sessionDrafts/sessionDraftPersistenceStorage');
        const storage = drafts.getSessionDraftPersistenceStorage();
        if (!('prepare' in storage)) throw new Error('Expected browser storage');
        await storage.prepare();
        const { clearPersistence, getPersistenceStorage } = await import('./persistence');
        const legacy = getPersistenceStorage();
        legacy.set('settings', 'browser settings');
        await records.writeBrowserRecord('session-pending-outbox-v1:test', 'pending outbox');
        storage.set('session-drafts-repository-v1:test', '{"v":2,"replicas":{}}');
        const writing = storage.flush();
        await clearPersistence();
        await writing;
        await storage.flush();
        expect(await records.listBrowserRecords('')).toEqual(new Map());
        expect(storage.getString('session-drafts-repository-v1:test')).toBeUndefined();
        expect(legacy.getAllKeys()).toEqual([]);
    });

    it('keeps existing browser notification choices through Account sign-out without keeping Account data', async () => {
        Object.defineProperty(platform, 'OS', { configurable: true, value: 'web' });
        vi.stubGlobal('window', new EventTarget());
        vi.stubGlobal('document', new EventTarget());
        const { clearPersistence, getPersistenceStorage, loadLocalSettings } = await import('./persistence');
        const accountStorage = getPersistenceStorage();
        const choices = {
            localNotificationsEnabled: false,
            localNotificationsShowReadyMessageText: false,
            localNotificationsForegroundBehavior: 'off',
        };
        accountStorage.set('local-settings', JSON.stringify({ ...choices, debugMode: true }));
        accountStorage.set('profile', JSON.stringify({ id: 'old-account' }));
        expect(loadLocalSettings()).toMatchObject(choices);

        await clearPersistence({ retainDevicePreferences: true });

        expect(accountStorage.getAllKeys()).toEqual(['local-settings']);
        expect(JSON.parse(accountStorage.getString('local-settings') ?? 'null')).toMatchObject(choices);
        expect(loadLocalSettings()).toMatchObject({ ...choices, debugMode: false });
    });
});
