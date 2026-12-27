import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

vi.mock('expo-file-system', async (importOriginal) => {
    const expo = await importOriginal<typeof import('expo-file-system')>();
    return { ...expo, Paths: { ...expo.Paths, document: 'file:///document' } };
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { AppPaneProvider, useAppPaneContext } = await import('./AppPaneProvider');
const { storage } = await import('@/sync/domains/state/storage');
const { getPersistenceStorage, publishPersistenceStorageCleared } = await import('@/sync/domains/state/persistenceStorage');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
const { paneUiState } = await import('@/sync/domains/state/filePaneUiState');
const { forgetStoredAccounts } = await import('@/sync/domains/state/forgetStoredAccounts');
const wrapper: React.ComponentType<React.PropsWithChildren> = ({ children }) => <AppPaneProvider>{children}</AppPaneProvider>;

type Host = Awaited<ReturnType<typeof renderHook<ReturnType<typeof useAppPaneContext>, unknown>>>;
const openPanes = () => renderHook(useAppPaneContext, { wrapper }) as Promise<Host>;
const openFile = (host: Host, scopeId: string, path: string) => act(async () => host.getCurrent().dispatch({
    type: 'openDetailsTab', scopeId, openAs: 'pinned', tab: { key: `file:${path}`, kind: 'file', title: path, resource: { kind: 'file', path } },
}));
const files = (host: Host, scopeId: string) => Object.values(host.getCurrent().state.scopes[scopeId]?.details.tabsByKey ?? {}).map(tab => tab.title);
const saved = () => {
    const device = getPersistenceStorage();
    return device.getAllKeys().map(key => device.getString(key) ?? '').join('\n');
};

describe('saved panes of two Accounts on one Home', () => {
    beforeEach(async () => { standardCleanup(); await harness.reset(); getPersistenceStorage().clearAll(); });

    async function openHome() {
        const serverId = await harness.addHome({ name: 'Shared Home', serverUrl: 'https://pane-accounts.test', accountId: 'bob' });
        const use = async (accountId: string) => {
            storage.getState().activateProfileScope({ serverId, accountId });
            await storage.getState().activateSettingsScope({ serverId, accountId });
            publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        };
        await use('bob');
        return { serverId, switchTo: (accountId: string) => act(async () => { await harness.switchAccount(serverId, accountId); await use(accountId); }) };
    }

    it.each(['session', 'discussion'] as const)('erasing one Account removes its saved %s files and keeps the other', async kind => {
        const { serverId, switchTo } = await openHome();
        // Both Accounts can open the same shared Session.
        const scopeId = kind === 'session' ? createSessionPaneScopeId('shared', serverId) : 'discussion:shared';
        const bob = await openPanes();
        await openFile(bob, scopeId, '/bob/plan.md');
        await bob.unmount();
        await switchTo('cara');
        const cara = await openPanes();
        expect(files(cara, scopeId)).toEqual([]);
        await openFile(cara, scopeId, '/cara/notes.md');
        await cara.unmount();
        expect(saved()).toContain('/bob/plan.md');

        await forgetStoredAccounts({ homeIds: [serverId], accountId: 'bob' });

        expect(saved()).not.toContain('/bob/plan.md');
        const reopened = await openPanes();
        expect(files(reopened, scopeId)).toEqual(['/cara/notes.md']);
        await reopened.unmount();
    });

    it('swaps to the files of the Account that signs in while the App stays open', async () => {
        const { serverId, switchTo } = await openHome();
        const scopeId = createSessionPaneScopeId('shared', serverId);
        const host = await openPanes();
        await openFile(host, scopeId, '/bob/plan.md');
        await switchTo('cara');
        expect(files(host, scopeId)).toEqual([]);
        await openFile(host, scopeId, '/cara/notes.md');
        await act(async () => { host.getCurrent().flushPersistence?.(); });
        expect(files(host, scopeId)).toEqual(['/cara/notes.md']);
        await switchTo('bob');
        expect(files(host, scopeId)).toEqual(['/bob/plan.md']);
        await host.unmount();
    });

    it('does not write an erased Account back while the App stays open', async () => {
        const { serverId } = await openHome();
        const scopeId = createSessionPaneScopeId('shared', serverId);
        const host = await openPanes();
        await openFile(host, scopeId, '/bob/plan.md');
        await act(async () => {
            const { TokenStorage } = await import('@/auth/storage/tokenStorage');
            await TokenStorage.removeCredentialsForServerUrl('https://pane-accounts.test', { serverId });
            storage.setState({ profileScope: null });
            await forgetStoredAccounts({ homeIds: [serverId], accountId: 'bob' });
        });
        await act(async () => { host.getCurrent().flushPersistence?.(); });
        expect(saved()).not.toContain('/bob/plan.md');
        await host.unmount();
    });

    it('files what was opened before the Account was known under that Account', async () => {
        const { serverId } = await openHome();
        storage.setState({ profileScope: null });
        const host = await openPanes();
        await openFile(host, 'discussion:shared', '/bob/plan.md');
        await act(async () => { storage.getState().activateProfileScope({ serverId, accountId: 'bob' }); });
        expect(files(host, 'discussion:shared')).toEqual(['/bob/plan.md']);
        await host.unmount();
        await forgetStoredAccounts({ homeIds: [serverId], accountId: 'bob' });
        expect(saved()).not.toContain('/bob/plan.md');
    });

    /** What an App before this one left on the device: the pane scope is the whole key. */
    function leaveOlderPane(scopeId: string) {
        const slot = { isOpen: false, activeTabId: null, tabState: {} };
        getPersistenceStorage().set(`ui-state:pane-scopes-v1:${scopeId}`, JSON.stringify({ right: slot, bottom: slot, details: {
            isOpen: true, activeTabKey: 'file:/bob/plan.md', tabState: { 'file:/bob/plan.md': { isEditingFile: true, editorText: 'not saved yet' } },
            tabs: [{ key: 'file:/bob/plan.md', kind: 'file', title: '/bob/plan.md', resource: { kind: 'file', path: '/bob/plan.md' }, isPreview: false, isPinned: true }],
        } }));
        publishPersistenceStorageCleared();
    }
    const unsavedText = (host: Host, scopeId: string) => host.getCurrent().state.scopes[scopeId]?.details.tabState['file:/bob/plan.md'];

    it.each([['bob', false], ['cara', true]] as const)('keeps an older pane and its unsaved text for the Account signed in; erasing %s leaves it: %s', async (erased, left) => {
        const { serverId } = await openHome();
        const scopeId = createSessionPaneScopeId('shared', serverId);
        leaveOlderPane(scopeId);
        const host = await openPanes();
        expect(files(host, scopeId)).toEqual(['/bob/plan.md']);
        expect(unsavedText(host, scopeId)).toMatchObject({ editorText: 'not saved yet' });
        await host.unmount();
        await forgetStoredAccounts({ homeIds: [serverId], accountId: erased });
        expect(saved().includes('not saved yet')).toBe(left);
    });

    it('lets an older pane wait on the device until the Account is known', async () => {
        const { serverId, switchTo } = await openHome();
        storage.setState({ profileScope: null });
        leaveOlderPane('discussion:shared');
        const host = await openPanes();
        await openFile(host, 'app', '/elsewhere.md');
        expect(saved()).toContain('not saved yet');
        await act(async () => { storage.getState().activateProfileScope({ serverId, accountId: 'bob' }); });
        expect(unsavedText(host, 'discussion:shared')).toMatchObject({ editorText: 'not saved yet' });
        // It is his from now on.
        await switchTo('cara');
        expect(files(host, 'discussion:shared')).toEqual([]);
        await host.unmount();
        await forgetStoredAccounts({ homeIds: [serverId], accountId: 'bob' });
        expect(saved()).not.toContain('not saved yet');
    });

    it('does not replace the pane an Account saved itself with an older one', async () => {
        const { serverId } = await openHome();
        const scopeId = createSessionPaneScopeId('shared', serverId);
        const before = await openPanes();
        await openFile(before, scopeId, '/bob/own.md');
        await before.unmount();
        leaveOlderPane(scopeId);
        const host = await openPanes();
        expect(files(host, scopeId)).toEqual(['/bob/own.md']);
        await host.unmount();
        expect(saved()).toContain('/bob/own.md');
    });
});
