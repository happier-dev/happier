// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';

import { renderSettingsView } from '@/dev/testkit/harness/settingsViewHarness';
import { renderWithBoundAccountSettings } from '@/dev/testkit/harness/renderWithBoundAccountSettings';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { getPersistenceStorageWebKey } from '@/sync/domains/state/persistenceStorageKeys';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native-mmkv', async () => {
    // Use the actual SDK backing so the fault enters through Storage.setItem.
    const { createMMKV } = await import('../../../../../../../node_modules/react-native-mmkv/src/createMMKV.web');
    return { MMKV: class { constructor(config = { id: 'mmkv.default' }) { return createMMKV(config); } } };
});

installDisconnectedServerSocketBoundary();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');
const { storage } = await import('@/sync/domains/state/storageStore');
const { WorkspaceRouteBody: AppearanceScreen } = await import('@/app/(app)/settings/appearance');
const { Modal } = await import('@/modal');
const { t } = await import('@/text');
const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');

async function openAppearance(disableSettingsWrites = false) {
    await homes.reset();
    const serverUrl = 'https://appearance-full-storage.test';
    const accountId = 'alice';
    const serverId = await homes.addHome({ name: 'Home', serverUrl, accountId });
    let saved: Record<string, unknown> = {
        wrapChatCodeBlocks: true, showChatCodeBlockWrapControls: true,
        actionsSettingsV1: disableSettingsWrites
            ? { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } }
            : { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
    };
    let version = 1;
    let unreachable = false;
    let homeReads = 0;
    let refusedWrites = 0;
    const writes: unknown[][] = [];
    homes.answer(serverId, 'GET /v2/account/settings', { select: () => {
        homeReads++;
        return { body: { version, content: { t: 'plain', v: saved } } };
    } });
    homes.answer(serverId, 'POST /v2/account/settings', { select: input => {
        const update = AccountSettingsV2UpdateRequestSchema.parse(input);
        if (update.expectedVersion !== version) return { body: { success: false, error: 'version-mismatch', currentVersion: version } };
        if (update.content?.t !== 'plain' || typeof update.content.v !== 'object'
            || update.content.v === null || Array.isArray(update.content.v)) throw new Error('Expected plain Settings');
        saved = update.content.v;
        writes.push([saved.showChatCodeBlockWrapControls, saved.wrapChatCodeBlocks]);
        return { body: { success: true, version: ++version } };
    } });
    const restore = async () => {
        const connection = await restoreServerAccountForTest({ serverUrl, accountId, request: async (url, init) => {
            if (unreachable && new URL(String(url)).pathname === '/v2/account/settings') throw new TypeError('Failed to fetch');
            return homes.request(url, init);
        } });
        onTestFinished(() => connection.dispose());
        await vi.waitFor(() => expect(storage.getState().settingsVersion).toBe(version));
        return connection;
    };
    const connection = await restore();
    const alert = vi.spyOn(Modal, 'alert');
    onTestFinished(() => { standardCleanup(); alert.mockRestore(); });
    const screen = await renderWithBoundAccountSettings(renderSettingsView, <AppearanceScreen />, {
        scope: { serverId: connection.home.id }, credentials: connection.credentials,
    });
    const find = (key = 'wrapChatCodeBlocks') => screen.findAllByTestId(`settings-appearance-${key}-switch`)
        .find(node => typeof node.props.onValueChange === 'function')!;
    const set = (key = 'wrapChatCodeBlocks', value = false) => act(async () => { find(key).props.onValueChange(value); });
    expect(find().props.value).toBe(true);
    function fillStorage(refuseSnapshot = false) {
        const setItem = localStorage.setItem.bind(localStorage);
        const pendingPrefix = getPersistenceStorageWebKey('pending-account-settings:v2:');
        const snapshotPrefix = getPersistenceStorageWebKey('account-settings:v2:');
        const boundary = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
            if (key.startsWith(pendingPrefix) || (refuseSnapshot && key.startsWith(snapshotPrefix))) {
                refusedWrites++;
                throw new DOMException('Device storage is full', 'QuotaExceededError');
            }
            setItem(key, value);
        });
        onTestFinished(() => boundary.mockRestore());
    }
    return { alert, find, set, screen, writes, fillStorage, restore, version: () => version, homeReads: () => homeReads,
        refusedWrites: () => refusedWrites, setUnreachable: (value: boolean) => { unreachable = value; } };
}

describe('Appearance preferences through Actions with full browser storage', () => {
    it('shows one refusal when a device Appearance preference is turned off by Action policy', async () => {
        const view = await openAppearance(true);
        const before = storage.getState().localSettings.titleStripThemeToggleVisible;
        const toggle = () => view.screen.findAllByTestId('settings-appearance-theme-toggle-visible.switch')
            .find(node => typeof node.props.onValueChange === 'function')!;
        await act(async () => { toggle().props.onValueChange(!before); });
        expect(storage.getState().localSettings.titleStripThemeToggleVisible).toBe(before);
        expect(toggle().props.value).toBe(before);
        await vi.waitFor(() => expect(view.alert).toHaveBeenCalledTimes(1));
        expect(view.alert.mock.calls[0]?.[1]).toBe(t('actionConfirmations.turnedOffMessage'));
    });

    it('saves through the Home with space available', async () => {
        const view = await openAppearance();
        await view.set();
        await vi.waitFor(() => expect(view.writes).toEqual([[true, false]]));
        expect(view.alert).not.toHaveBeenCalled();
    });

    it('saves once through the Home, keeps the value after a fresh read, and shows no error', async () => {
        const view = await openAppearance();
        view.fillStorage(true);
        await view.set();
        await vi.waitFor(() => expect(view.writes).toEqual([[true, false]]));
        expect(view.refusedWrites()).toBeGreaterThan(0);
        await vi.waitFor(() => expect(view.find().props.value).toBe(false));
        const readsBeforeReload = view.homeReads();
        await act(async () => {
            await disconnectActiveServerConnection();
            // The new connection must read the Home rather than opening from its warm device copy.
            for (const key of Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))) {
                if (key?.startsWith(getPersistenceStorageWebKey('account-settings:v2:'))) localStorage.removeItem(key);
            }
            await view.restore();
        });
        expect(view.homeReads()).toBeGreaterThan(readsBeforeReload);
        expect(view.find().props.value).toBe(false);
        expect(view.writes).toEqual([[true, false]]);
        expect(view.alert).not.toHaveBeenCalled();
    });

    it('reports the failed save in translated text and retains the kept value', async () => {
        const view = await openAppearance();
        view.setUnreachable(true);
        view.fillStorage();
        await view.set();
        await vi.waitFor(() => expect(view.alert).toHaveBeenCalledWith(
            t('common.error'), t('common.requestFailed'),
        ));
        expect(view.refusedWrites()).toBeGreaterThan(0);
        expect(view.find().props.value).toBe(true);
        expect(view.writes).toEqual([]);
        view.setUnreachable(false);
        await sync.refreshAccountSettingsFromServer(view.version(), storage.getState().settingsScope);
        expect(view.find().props.value).toBe(true);
        expect(view.writes).toEqual([]);
    });

    it('sends an earlier waiting Action before the edit that could not be queued', async () => {
        const view = await openAppearance();
        view.setUnreachable(true);
        await view.set('showChatCodeBlockWrapControls');
        await vi.waitFor(() => expect(view.find('showChatCodeBlockWrapControls').props.value).toBe(false));
        expect(view.writes).toEqual([]);
        view.fillStorage();
        view.setUnreachable(false);
        await view.set();
        await vi.waitFor(() => expect(view.writes).toEqual([[false, true], [false, false]]));
        expect(view.refusedWrites()).toBeGreaterThan(0);
        expect(view.alert).not.toHaveBeenCalled();
    });

    it('completes leaving the Account when its pending flush is refused', async () => {
        const view = await openAppearance();
        view.setUnreachable(true);
        await view.set();
        await vi.waitFor(() => expect(view.find().props.value).toBe(false));
        // A separate admitted local edit is still in the debounce window when the Account leaves.
        view.fillStorage();
        await act(async () => {
            sync.applySettings({ showChatCodeBlockWrapControls: false }, { expectedSettingsScope: storage.getState().settingsScope });
        });
        const refusedBeforeDisconnect = view.refusedWrites();
        expect(refusedBeforeDisconnect).toBeGreaterThan(0);
        await act(async () => {
            await disconnectActiveServerConnection();
        });
        expect(view.refusedWrites()).toBeGreaterThan(refusedBeforeDisconnect);
        expect(storage.getState().settingsScope).toBeNull();
        expect(view.writes).toEqual([]);
    });
});
