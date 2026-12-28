import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderSettingsView, standardCleanup } from '@/dev/testkit';
import 'fake-indexeddb/auto';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { buildSessionOrganizationServerKey } from '@/sync/domains/session/organization/keys';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storageStore';
import { installSessionSettingsEntryModuleMocks, resetSessionSettingsEntryState } from './sessionSettingsEntryTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installSessionSettingsEntryModuleMocks();
installDisconnectedServerSocketBoundary();

const TITLE = 'screenCapture.privacy.hiddenTagsTitle';
const initialStorage = storage.getState();
let account: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | undefined;

afterEach(async () => {
    standardCleanup();
    await account?.dispose();
    account = undefined;
    storage.setState(initialStorage, true);
    resetSessionSettingsEntryState();
});

async function renderPage(options: Readonly<{
    tags: Readonly<Record<string, string>>;
    chosen?: readonly string[];
    tagsEnabled?: boolean;
}>) {
    account = await createSecretSettingsTestHarness({ sharedEnabled: false, settings: settingsParse({
        sessionTagsEnabled: options.tagsEnabled !== false,
    }) });
    const { serverId } = account.scope;
    account.replaceSettings(settingsParse({
        sessionTagsEnabled: options.tagsEnabled !== false,
        sessionListHiddenTagIdsWhileRecording: { 'other-home': ['secret'], ...(options.chosen ? { [serverId]: [...options.chosen] } : {}) },
    }), { publish: true });
    const tag = (tagId: string, label: string) => ({
        tagId, tagKey: tagId, sortKey: null, archivedAt: null, createdAt: 1, updatedAt: 1,
        display: { t: 'plain' as const, v: { label } }, displayState: { status: 'available' as const, value: null },
    });
    const { default: Page } = await import('@/app/(app)/settings/session');
    const credentials = account.credentials;
    const wrapper = ({ children }: React.PropsWithChildren) => <InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider>;
    const screen = await renderSettingsView(<Page />, { wrapper });
    await act(async () => storage.setState((state) => ({
        sessionOrganizationSchemaVersionByServerId: { ...state.sessionOrganizationSchemaVersionByServerId, [serverId]: 1 },
        sessionOrganizationTagsByTagKey: {
            ...Object.fromEntries(Object.entries(options.tags).map(([id, label]) => [buildSessionOrganizationServerKey(serverId, id), tag(id, label)])),
            [buildSessionOrganizationServerKey('other-home', 'secret')]: tag('secret', 'Elsewhere'),
        },
    })));
    const menu = () => screen.findAllByType(DropdownMenu).find((node) => node.props.itemTrigger?.title === TITLE);
    const row = () => screen.findAllByType(Item).find((node) => node.props.title === TITLE);
    return { serverId, menu, row };
}

describe('Session settings private Session tags', () => {
    it('chooses tags of this Home and keeps the choice of another Home', async () => {
        const page = await renderPage({ tags: { t2: 'Clients', t1: 'Budget' } });

        expect(page.row()?.props.subtitle).toBe('screenCapture.privacy.hiddenTagsDescription');
        expect(page.row()?.props.accessibilityLabel).toContain('sessionTags.none');
        expect(page.menu()?.props.items.map((item: { title: string }) => item.title)).toEqual(['Budget', 'Clients']);

        await act(async () => page.menu()!.props.onSelect('t1'));
        await act(async () => page.menu()!.props.onSelect('t2'));
        await vi.waitFor(() => expect(account?.persistedSettings.sessionListHiddenTagIdsWhileRecording)
            .toEqual({ 'other-home': ['secret'], [page.serverId]: ['t1', 't2'] }));
        expect(page.row()?.props.accessibilityLabel).toContain('Budget, Clients');
        expect(page.menu()?.props.items.every((item: { checked: boolean }) => item.checked)).toBe(true);

        await act(async () => page.menu()!.props.onSelect('t1'));
        await act(async () => page.menu()!.props.onSelect('t2'));
        await vi.waitFor(() => expect(account?.persistedSettings.sessionListHiddenTagIdsWhileRecording)
            .toEqual({ 'other-home': ['secret'] }));
    });

    it('says there are no tags yet without offering a control', async () => {
        const page = await renderPage({ tags: {} });

        expect(page.menu()).toBeUndefined();
        expect(page.row()?.props.detail).toBe('sessionTags.noTagsFound');
        expect(page.row()?.props.onPress).toBeUndefined();
    });

    it('locks the row and names the prerequisite while tags are off, still naming what stays hidden', async () => {
        const page = await renderPage({ tags: { t1: 'Budget' }, chosen: ['t1'], tagsEnabled: false });

        expect(page.menu()).toBeUndefined();
        expect(page.row()?.props.disabled).toBe(true);
        expect(page.row()?.props.subtitle).toBe('settingsSession.sessionList.tagsDisabledSubtitle');
        expect(page.row()?.props.detail).toBe('Budget');
    });
});
