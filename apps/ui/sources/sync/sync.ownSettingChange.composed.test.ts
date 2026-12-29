import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { BUILT_IN_SETTINGS_DECLARATIONS_V1, buildBuiltInAccountSettingMutationV1, readBuiltInAccountSettingValueV1, readBuiltInSettingDeclarationV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { settingsParse, type Settings } from '@/sync/domains/settings/settings';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { storage } from '@/sync/domains/state/storage';
import { loadPendingAccountSettings, savePendingAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { pendingAccountSettingsKey } from '@/sync/domains/state/pendingAccountSettingsPersistence';
import { getPersistenceStorage, getPersistenceStorageWebKey } from '@/sync/domains/state/persistenceStorage';
import { resetAccountSettingsRawSnapshotsForTests } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { isAccountSettingAllowedToWait } from '@/sync/ops/actions/settingsDeclarationAction';

const modal = vi.hoisted(() => ({ alert: vi.fn() }));
/** The browser window that carries what other tabs store. */
const browser = vi.hoisted(() => {
    const window = Object.assign(new EventTarget(), { localStorage: {}, location: { href: 'https://app.test/' } });
    vi.stubGlobal('window', window);
    return window;
});
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { alert: modal.alert } }).module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

type Answer = 'accept' | 'hold' | 'offline' | 'proxy' | 'too large' | 400 | 403;
type Document = { version: number; raw: Record<string, unknown>; writes: Record<string, unknown>[] };

/** One Home that outlives every page load, with one settings document per Account. */
function createHome(serverUrl: string) {
    const documents = new Map<string, Document>();
    const document = (accountId: string) => {
        const held = documents.get(accountId) ?? { version: 1, raw: { keyboardSingleKeyShortcutsEnabled: false }, writes: [] };
        documents.set(accountId, held);
        return held;
    };
    const home = {
        saves: 'accept' as Answer,
        attempts: 0,
        /** What a held save is finally answered with. */
        late: Promise.withResolvers<Response>(),
        document,
        /** A page load: a new Sync lifetime on the same device storage. */
        async open(accountId: string) {
            resetAccountSettingsRawSnapshotsForTests();
            const { profileDefaults } = await import('@/sync/domains/profiles/profile');
            const page = await restoreServerAccountForTest({
                serverUrl, accountId, configureSocket: configureConnectedServerSocketBoundary,
                request: async (input, init) => {
                    const { pathname } = new URL(String(input));
                    const own = document(accountId);
                    if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                    if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                    if (pathname === '/v1/account/encryption/currentness') {
                        return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: own.version }));
                    }
                    if (pathname === '/v2/account/settings') {
                        if ((init?.method ?? 'GET').toUpperCase() === 'GET') return Response.json({ content: { t: 'plain', v: own.raw }, version: own.version });
                        home.attempts += 1;
                        if (home.saves === 'hold') return await home.late.promise;
                        if (home.saves === 'offline') throw new TypeError('Failed to fetch');
                        if (home.saves === 'proxy') return new Response('<html>403 Forbidden</html>', { status: 403, headers: { 'content-type': 'text/html' } });
                        if (home.saves === 'too large') return Response.json({ success: false, error: 'invalid', reason: 'tooLarge' });
                        if (typeof home.saves === 'number') return Response.json({ error: 'refused' }, { status: home.saves });
                        const body = JSON.parse(String(init?.body));
                        if (body.expectedVersion !== own.version) {
                            return Response.json({ success: false, error: 'version-mismatch', currentVersion: own.version, currentContent: { t: 'plain', v: own.raw } });
                        }
                        own.raw = body.content.v;
                        own.writes.push(own.raw);
                        own.version += 1;
                        return Response.json({ success: true, version: own.version });
                    }
                    if (pathname === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
                    if (pathname === '/v2/cursor') return Response.json({ cursor: 10, changesFloor: 0 });
                    if (pathname === '/v2/changes') return Response.json({ changes: [], nextCursor: 10 });
                    return createEmptyAccountBootstrapHttpResponse(pathname, init);
                },
            });
            const { sync } = await import('./syncEngine');
            await sync.awaitBootstrapForegroundAcquisition();
            const scope = storage.getState().settingsScope;
            if (!scope) throw new Error('Account settings did not load');
            const settingsSync = (sync as unknown as { settingsSync: { invalidateAndAwait(): Promise<void> } }).settingsSync;
            await settingsSync.invalidateAndAwait();
            opened.push(page.dispose);
            return { scope, close: page.dispose, sync: () => settingsSync.invalidateAndAwait(),
                applyQuietly: (delta: Partial<Settings>) => sync.applySettings(delta, { expectedSettingsScope: scope }),
                choose: (delta: Partial<Settings>) => sync.applyOwnAccountSetting(scope, () => delta),
                set: (anchor: string, value: unknown, caller: Partial<ActionExecutorContext> = {}) => createFrontDoorActionExecute()(
                    'settings.set', { anchor, value }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                        serverId: scope.serverId, expectedAccountId: scope.accountId, ...caller }) };
        },
    };
    return home;
}

/** The browser tells this tab that another one changed what waits on this device. */
const announceOtherTab = (scope: AccountSettingsScope) => browser.dispatchEvent(Object.assign(new Event('storage'), {
    key: getPersistenceStorageWebKey(pendingAccountSettingsKey(scope)), storageArea: browser.localStorage,
}));
const opened: Array<() => Promise<void>> = [];
const singleKey = () => storage.getState().settings.keyboardSingleKeyShortcutsEnabled;
afterEach(async () => {
    while (opened.length) await opened.pop()?.();
    resetAccountSettingsRawSnapshotsForTests();
    modal.alert.mockClear();
});

describe('a person changes one of their own settings', () => {
    it('keeps the change through a reload while the Home has not answered, and sends it once', async () => {
        const home = createHome('https://own-setting-reload.test');
        const page = await home.open('reload-account');
        home.saves = 'hold';
        expect(await page.set('keyboard.singleKey', true)).toMatchObject({ ok: true });
        expect(singleKey()).toBe(true);
        // What a reload finds, whatever the page had time to do afterwards.
        expect(loadPendingAccountSettings(page.scope)).toEqual({ keyboardSingleKeyShortcutsEnabled: true });
        await page.close();

        home.saves = 'accept';
        const reloaded = await home.open('reload-account');
        expect(singleKey()).toBe(true);
        await reloaded.sync();
        expect(home.document('reload-account').writes).toEqual([expect.objectContaining({ keyboardSingleKeyShortcutsEnabled: true })]);
        expect(loadPendingAccountSettings(reloaded.scope)).toEqual({});
    });

    it('keeps the change while offline without an error and sends it once later', async () => {
        const home = createHome('https://own-setting-offline.test');
        const page = await home.open('offline-account');
        home.saves = 'offline';
        expect(await page.set('keyboard.singleKey', true)).toMatchObject({ ok: true });
        await vi.waitFor(() => expect(home.attempts).toBeGreaterThan(0), { timeout: 5_000 });
        expect(singleKey()).toBe(true);
        expect(modal.alert).not.toHaveBeenCalled();
        home.saves = 'accept';
        await page.sync();
        expect(home.document('offline-account').writes).toHaveLength(1);
        expect(singleKey()).toBe(true);
    });

    it('keeps a change waiting in another tab and sends both after a reload', async () => {
        const home = createHome('https://own-setting-two-tabs.test');
        const page = await home.open('two-tabs-account');
        home.saves = 'offline';
        // The other tab opened with the same empty record and wrote its own change into it.
        savePendingAccountSettings(page.scope, { analyticsOptOut: true });
        expect(await page.set('keyboard.singleKey', true)).toMatchObject({ ok: true });
        expect(loadPendingAccountSettings(page.scope)).toEqual({ analyticsOptOut: true, keyboardSingleKeyShortcutsEnabled: true });
        await page.close();

        home.saves = 'accept';
        const reloaded = await home.open('two-tabs-account');
        expect(storage.getState().settings).toMatchObject({ analyticsOptOut: true, keyboardSingleKeyShortcutsEnabled: true });
        await reloaded.sync();
        expect(home.document('two-tabs-account').raw).toMatchObject({ analyticsOptOut: true, keyboardSingleKeyShortcutsEnabled: true });
        expect(loadPendingAccountSettings(reloaded.scope)).toEqual({});
    });

    it('stops reporting at once when another tab switched it off while the Home is away', async () => {
        const home = createHome('https://own-setting-other-tab.test');
        const page = await home.open('other-tab-account');
        home.saves = 'offline';
        expect(storage.getState().settings.analyticsOptOut).toBe(false);
        savePendingAccountSettings(page.scope, { analyticsOptOut: true, crashReportsOptOut: true });
        announceOtherTab(page.scope);
        expect(storage.getState().settings).toMatchObject({ analyticsOptOut: true, crashReportsOptOut: true });
        // This tab sends nothing of its own.
        expect(home.attempts).toBe(0);
    });

    describe.each([
        { last: 'off', older: { analyticsOptOut: false, crashReportsOptOut: false }, newer: { analyticsOptOut: true, crashReportsOptOut: true } },
        { last: 'allow', older: { analyticsOptOut: true, crashReportsOptOut: true }, newer: { analyticsOptOut: false, crashReportsOptOut: false } },
    ])('when another tab chose $last after this one chose the opposite', ({ last, older, newer }) => {
        /** The Home has `newer` already when this tab chooses `older`. */
        const start = async (name: string) => {
            const home = createHome(`https://own-setting-last-${name}-${last}.test`);
            Object.assign(home.document('last-account').raw, newer);
            const page = await home.open('last-account');
            return { home, page };
        };

        it.each([
            { then: 'still waits', cleared: false, reload: false }, { then: 'is what the Home has', cleared: true, reload: false },
            { then: 'still waits, after a reload', cleared: false, reload: true },
        ])('keeps the last choice when it $then', async ({ cleared, reload }) => {
            const { home, page } = await start(`${cleared}-${reload}`);
            home.saves = 'offline';
            page.choose(older);
            await vi.waitFor(() => expect(home.attempts).toBeGreaterThan(0), { timeout: 5_000 });
            expect(storage.getState().settings).toMatchObject(older);
            savePendingAccountSettings(page.scope, newer);
            announceOtherTab(page.scope);
            expect(storage.getState().settings).toMatchObject(newer);
            if (cleared) {
                savePendingAccountSettings(page.scope, {});
                announceOtherTab(page.scope);
                expect(storage.getState().settings).toMatchObject(newer);
            }
            if (reload) await page.close();
            home.saves = 'accept';
            const current = reload ? await home.open('last-account') : page;
            await current.sync();
            // A choice still waiting is sent, equal or not; nothing goes out once it is confirmed.
            expect(home.document('last-account').writes).toEqual(cleared ? [] : [expect.objectContaining(newer)]);
            expect(home.document('last-account').raw).toMatchObject(newer);
            expect(storage.getState().settings).toMatchObject(newer);
            expect(loadPendingAccountSettings(current.scope)).toEqual({});
        });

        it('does not send its own again when the other tab was faster', async () => {
            const { home, page } = await start('race');
            home.saves = 'hold';
            page.choose(older);
            await vi.waitFor(() => expect(home.attempts).toBe(1), { timeout: 5_000 });
            // The other tab's choice reaches the Home while this one's is still on its way.
            const document = home.document('last-account');
            document.version += 1;
            savePendingAccountSettings(page.scope, {});
            home.saves = 'accept';
            home.late.resolve(Response.json({ success: false, error: 'version-mismatch', currentVersion: document.version,
                currentContent: { t: 'plain', v: document.raw } }));
            await page.sync();
            expect(document.writes).toEqual([]);
            expect(document.raw).toMatchObject(newer);
            expect(storage.getState().settings).toMatchObject(newer);
        });
    });

    it('still sends a change this device has no room for', async () => {
        const home = createHome('https://own-setting-full-device.test');
        const page = await home.open('full-device-account');
        const persistence = getPersistenceStorage();
        const store = persistence.set.bind(persistence);
        const full = vi.spyOn(persistence, 'set').mockImplementation((key, value) => {
            if (key === pendingAccountSettingsKey(page.scope)) throw new Error('This device is full.');
            store(key, value);
        });
        try {
            page.applyQuietly({ keyboardSingleKeyShortcutsEnabled: true });
            expect(singleKey()).toBe(true);
            await vi.waitFor(() => expect(home.document('full-device-account').raw.keyboardSingleKeyShortcutsEnabled).toBe(true), { timeout: 5_000 });
            await page.sync();
            expect(home.attempts).toBe(1);
            expect(singleKey()).toBe(true);
        } finally {
            full.mockRestore();
        }
    });

    it.each([400, 403, 'too large'] as const)('shows the Home value and the reason again when the Home finally refuses (%s)', async status => {
        const home = createHome(`https://own-setting-refused-${String(status).replace(' ', '-')}.test`);
        const page = await home.open('refused-account');
        home.saves = status;
        await page.set('keyboard.singleKey', true);
        await vi.waitFor(() => expect(modal.alert).toHaveBeenCalledTimes(1), { timeout: 5_000 });
        expect(singleKey()).toBe(false);
        expect(loadPendingAccountSettings(page.scope)).toEqual({});
        await page.sync();
        expect(home.attempts).toBe(1);
    });

    it('keeps the change waiting when a proxy answers in place of the Home', async () => {
        const home = createHome('https://own-setting-proxy.test');
        const page = await home.open('proxy-account');
        home.saves = 'proxy';
        await page.set('keyboard.singleKey', true);
        await vi.waitFor(() => expect(home.attempts).toBeGreaterThan(0), { timeout: 5_000 });
        await new Promise(resolve => setTimeout(resolve, 200));
        expect(modal.alert).not.toHaveBeenCalled();
        expect(singleKey()).toBe(true);
        expect(loadPendingAccountSettings(page.scope)).toEqual({ keyboardSingleKeyShortcutsEnabled: true });
        home.saves = 'accept';
        await page.sync();
        expect(home.document('proxy-account').writes).toHaveLength(1);
    });

    it('delivers two shortcut changes made one right after the other', async () => {
        const home = createHome('https://own-setting-shortcuts.test');
        const page = await home.open('shortcut-account');
        await Promise.all([
            page.set('keyboard.appearance.theme.toggle', { enabled: true, bindings: [{ binding: 'Alt+Shift+9' }] }),
            page.set('keyboard.commandPalette.open', { enabled: true, bindings: [{ binding: 'Alt+Shift+8' }] }),
        ]);
        await page.sync();
        expect(home.document('shortcut-account').raw.keyboardShortcutOverridesV1).toEqual({
            'appearance.theme.toggle': [{ binding: 'Alt+Shift+9' }], 'commandPalette.open': [{ binding: 'Alt+Shift+8' }],
        });
    });

    it('lets a later direct write of the same setting win over an earlier press', async () => {
        const home = createHome('https://own-setting-order.test');
        const page = await home.open('order-account');
        const press = page.set('keyboard.singleKey', true);
        const undoable = createFrontDoorActionExecute()('settings.set', { anchor: 'keyboard.singleKey', value: false, reversal: { kind: 'capture' } },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: page.scope.serverId, expectedAccountId: page.scope.accountId });
        expect(await Promise.all([press, undoable])).toEqual([expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true })]);
        await page.sync();
        expect(home.document('order-account').raw.keyboardSingleKeyShortcutsEnabled).toBe(false);
        expect(singleKey()).toBe(false);
    });

    it('does not keep the next Account waiting behind a save that hangs', async () => {
        const home = createHome('https://own-setting-switch.test');
        const first = await home.open('hanging-account');
        home.saves = 'hold';
        await first.set('keyboard.singleKey', true);
        await vi.waitFor(() => expect(home.attempts).toBe(1), { timeout: 5_000 });
        home.saves = 'accept';
        const second = await home.open('next-account');
        await second.set('keyboard.singleKey', true);
        await vi.waitFor(() => expect(home.document('next-account').writes).toHaveLength(1), { timeout: 5_000 });
        expect(home.document('hanging-account').writes).toEqual([]);
        expect(loadPendingAccountSettings(first.scope)).toEqual({ keyboardSingleKeyShortcutsEnabled: true });
    });

    it.each([
        ['refuses', () => Response.json({ error: 'refused' }, { status: 403 })],
        ['accepts', () => Response.json({ success: true, version: 2 })],
    ] as const)('says nothing in the next Account when the Home finally %s a save of the one that was left', async (_answer, answer) => {
        const home = createHome(`https://own-setting-left-${_answer}.test`);
        const first = await home.open('left-account');
        home.saves = 'hold';
        await first.set('keyboard.singleKey', true);
        await vi.waitFor(() => expect(home.attempts).toBe(1), { timeout: 5_000 });
        home.saves = 'accept';
        const second = await home.open('present-account');
        home.late.resolve(answer());
        await second.sync();
        await new Promise(resolve => setTimeout(resolve, 200));
        expect(modal.alert).not.toHaveBeenCalled();
        expect(singleKey()).toBe(false);
        expect(home.document('present-account').writes).toEqual([]);
        // The late answer is dropped with the Account's connection, so the change still waits for its next visit.
        expect(loadPendingAccountSettings(first.scope)).toEqual({ keyboardSingleKeyShortcutsEnabled: true });
        await second.close();
        const again = await home.open('left-account');
        await again.sync();
        expect(home.document('left-account').writes).toHaveLength(1);
        expect(loadPendingAccountSettings(again.scope)).toEqual({});
    });

    it('never sends a waiting change for another Account', async () => {
        const home = createHome('https://own-setting-accounts.test');
        const first = await home.open('first-account');
        home.saves = 'offline';
        await first.set('keyboard.singleKey', true);
        await first.close();
        home.saves = 'accept';
        const second = await home.open('second-account');
        await second.sync();
        expect(singleKey()).toBe(false);
        expect(home.document('second-account').writes).toEqual([]);
        expect(home.document('first-account').writes).toEqual([]);
        await second.close();
        await (await home.open('first-account')).sync();
        expect(home.document('first-account').writes).toHaveLength(1);
        expect(home.document('second-account').writes).toEqual([]);
    });
});

describe('a change that may not wait on the device', () => {
    it.each([
        ['an Agent', 'keyboard.singleKey', { surface: 'mcp', authority: 'account_automation', actionCaller: undefined }],
        ['a permission setting', 'delegation.approvalReviewerEnabled', {}],
    ] as const)('answers %s with the failure and keeps nothing', async (name, anchor, caller) => {
        const home = createHome(`https://direct-setting-${name.length}.test`);
        const page = await home.open('direct-account');
        const before = storage.getState().settings;
        home.saves = 'offline';
        expect(await page.set(anchor, true, caller)).toMatchObject({ ok: false });
        expect(loadPendingAccountSettings(page.scope)).toEqual({});
        expect(storage.getState().settings).toEqual(before);
    });

    it('keeps what another device decided in the same stored value', async () => {
        const home = createHome('https://shared-value-setting.test');
        const page = await home.open('shared-account');
        const own = home.document('shared-account');
        home.saves = 'offline';
        expect(await page.set('notifications.soundReady', 'none')).toMatchObject({ ok: false });
        expect(loadPendingAccountSettings(page.scope)).toEqual({});
        // Meanwhile, on the other device.
        const encryptedOnly = readBuiltInSettingDeclarationV1('accountSecurity.encryptedNotificationsOnly')!;
        own.raw = { ...own.raw, ...buildBuiltInAccountSettingMutationV1(encryptedOnly, settingsParse(own.raw), true) };
        own.version += 1;
        home.saves = 'accept';
        await page.sync();
        expect(await page.set('notifications.soundReady', 'none')).toMatchObject({ ok: true });
        const stored = settingsParse(own.raw);
        expect(readBuiltInAccountSettingValueV1(encryptedOnly, stored)).toBe(true);
        expect(readBuiltInAccountSettingValueV1(readBuiltInSettingDeclarationV1('notifications.soundReady')!, stored)).toBe('none');
    });

    it('lets no setting wait that another one, outside the shortcuts, writes in part', () => {
        const account = BUILT_IN_SETTINGS_DECLARATIONS_V1.filter(declaration => declaration.storage?.scope === 'account');
        const defaults = settingsParse({});
        const writes = (declaration: (typeof account)[number]) => {
            for (const read of [() => readBuiltInAccountSettingValueV1(declaration, defaults),
                ...[...declaration.storage?.allowedValues ?? [], true, false, null].map(value => () => value)]) {
                try {
                    const keys = Object.keys(buildBuiltInAccountSettingMutationV1(declaration, defaults, read()) ?? {});
                    if (keys.length) return keys;
                } catch { /* This binding takes another value shape. */ }
            }
            return declaration.storage?.key ? [declaration.storage.key] : [];
        };
        const waiting = account.filter(declaration => isAccountSettingAllowedToWait(declaration.anchor));
        const whole = new Set(waiting.flatMap(declaration => declaration.storage?.key ?? []));
        const direct = new Set(account.filter(declaration => !waiting.includes(declaration)).flatMap(writes));
        expect(whole).toContain('keyboardSingleKeyShortcutsEnabled');
        expect(direct).toContain('attentionDeliveryPolicyV1');
        expect([...whole].filter(key => direct.has(key) || key === 'voice')).toEqual([]);
        expect(isAccountSettingAllowedToWait('voicePrivacy.shareSessionSummary')).toBe(false);
    });
});
