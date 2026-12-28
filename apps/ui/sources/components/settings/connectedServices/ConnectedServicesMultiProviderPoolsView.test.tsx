import * as React from 'react';
import { act } from 'react-test-renderer';
import type { Socket } from 'socket.io-client';
import type { MultiProviderPoolV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountSettingsHttpBoundary } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { deliverServerSocketUpdate } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { connectedServicesModuleState, installConnectedServicesCommonModuleMocks } from './connectedServicesTestHelpers';

installConnectedServicesCommonModuleMocks();
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const sockets: Socket[] = [];
vi.mock('socket.io-client', async (importOriginal) => {
    const { createSocketIoClientBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const boundary = await createSocketIoClientBoundary(importOriginal);
    const io = Object.assign((...args: Parameters<typeof boundary.io>) => {
        const socket = boundary.io(...args);
        sockets.push(socket);
        return socket;
    }, boundary.io);
    return { ...boundary, io, connect: io, default: io };
});
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();

const [{ InjectedAuthProvider }, { MultiProviderPoolFrames }, engineOptions] = await Promise.all([
    import('@/auth/context/AuthContext'),
    import('@/components/dev/connectedServices/multiProviderPoolFrames'),
    import('@/components/sessions/agentPicker/buildSessionAgentPickerOptions'),
]);

it('keeps the open pool engine catalog stable when the pool name changes', async () => {
    // Measure the real picker projection. The renderer replaces only the external list and platform boundaries.
    const builds = vi.spyOn(engineOptions, 'buildSessionAgentPickerOptions');
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}><MultiProviderPoolFrames frame="editor" /></InjectedAuthProvider>);
    try {
        await screen.pressByTestIdAsync('multi-provider-pool:cell:0:1-agentTarget');
        await flushHookEffects();
        expect(builds.mock.calls.length).toBeGreaterThan(0);
        builds.mockClear();
        await act(async () => screen.findByTestId('multi-provider-pool:name')?.props.onChangeText('Renamed pool'));
        expect(screen.findByTestId('multi-provider-pool:name')?.props.value).toBe('Renamed pool');
        expect(builds.mock.calls.length).toBe(0);
    } finally {
        builds.mockRestore();
        await screen.unmount();
    }
});

const [{ ConnectedServicesMultiProviderPoolsView }, { CollectionAddMenu }, { storage }, { Modal }, { router }, { profileDefaults }] = await Promise.all([
    import('./ConnectedServicesMultiProviderPoolsView'),
    import('@/components/ui/lists/collection/CollectionAddMenu'),
    import('@/sync/domains/state/storage'),
    import('@/modal'),
    import('expo-router'),
    import('@/sync/domains/profiles/profile'),
]);

const pool: MultiProviderPoolV1 = {
    id: 'work', label: 'Work pool',
    legs: [
        { group: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'primary' } },
        { group: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, groupId: 'secondary' } },
    ],
    models: [],
};
const otherPool: MultiProviderPoolV1 = { ...pool, id: 'personal', label: 'Personal pool' };

async function mountPool(fixtureId: string, route: 'saved' | 'new' = 'saved') {
    connectedServicesModuleState.searchParams = route === 'saved' ? { poolId: pool.id } : { add: '1' };
    const { accountId, serverId } = await account.restore({
        accountId: fixtureId,
        settings: { multiProviderPoolsV1: [pool, otherPool], showLineNumbers: true },
        waivedActions: ['settings.set'],
        ...(route === 'new' ? {
            features: createRootLayoutFeaturesResponse({
                capabilities: { connectedServices: { credentialDelete: { revisionGuard: false }, qualifiedAccounts: { protocolVersion: 4 } } },
            }),
            httpAnswers: {
                '/v1/account/profile': { body: { ...profileDefaults, id: fixtureId, connectedAccountGroupsV4: [{
                    v: 1, ref: pool.legs[0]!.group, incarnation: 'work-rotation-incarnation',
                    displayName: 'Work rotation', policy: {}, activeConnectedAccountId: null,
                    generation: 1, runtimeStateRevision: 0, createdAt: 1, updatedAt: 1, members: [],
                }] } },
            },
        } : {}),
    });
    const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}>
        <ConnectedServicesMultiProviderPoolsView />
    </InjectedAuthProvider>);
    const name = () => screen.findByTestId('multi-provider-pool:name');
    await vi.waitFor(() => expect(name()?.props.value).toBe(route === 'saved' ? pool.label : ''));

    const state = storage.getState();
    const version = state.settingsVersion!;
    const request = account.home.requests.find(request => request.serverId === serverId)!;
    const http = createAccountSettingsHttpBoundary({ serverUrl: request.serverUrl, initialAccounts: [{
        accountId, snapshot: { version, content: { t: 'plain', v: state.settings } },
    }] });
    account.home.answer(serverId, '/v2/account/settings', { select: async (_input, request) => {
        const response = http.handle(request.url, request.init)!;
        return { status: response.status, body: await response.json() };
    } });
    return {
        screen, name, version,
        rename: async (label: string) => { await act(async () => name()!.props.onChangeText(label)); },
        save: () => screen.pressByTestIdAsync('multi-provider-pool:save'),
        async receive(pools: MultiProviderPoolV1[], showLineNumbers = true) {
            const snapshot = { version: version + 1, content: { t: 'plain' as const,
                v: { ...state.settings, multiProviderPoolsV1: pools, showLineNumbers } } };
            http.replaceAccountSettings(accountId, snapshot);
            const socket = sockets.find(socket => socket.connected && typeof socket.auth === 'object' && socket.auth.clientPurpose === 'sync');
            if (!socket) throw new Error('The Account has no connected Settings socket');
            await act(async () => {
                deliverServerSocketUpdate(socket, { id: `remote-settings-${fixtureId}`, seq: 2, createdAt: 2,
                    body: { t: 'update-account', id: accountId, settingsV2: snapshot } });
            });
            await vi.waitFor(() => expect(storage.getState().settingsVersion).toBe(snapshot.version));
        },
    };
}

describe('saving a multi-provider pool', () => {
    afterEach(async () => {
        connectedServicesModuleState.searchParams = {};
        sockets.length = 0;
        await account.reset();
    });

    it.each([
        { change: 'reordered', remote: { ...pool, legs: [...pool.legs].reverse() } },
        { change: 'deleted', remote: null },
    ])('retains the rename draft and preserves a pool $change on another device', async ({ change, remote }) => {
        const { screen, name, version, rename, receive, save } = await mountPool(change);
        try {
            vi.mocked(Modal.alert).mockClear();
            vi.mocked(router.replace).mockClear();
            await rename('Local draft');
            await receive(remote ? [remote, otherPool] : [otherPool]);
            expect(name()?.props.value).toBe('Local draft');
            await save();
            await vi.waitFor(() => {
                expect(vi.mocked(Modal.alert).mock.calls.length > 0 || storage.getState().settingsVersion === version + 2).toBe(true);
            });
            expect(storage.getState().settings.multiProviderPoolsV1.find(entry => entry.id === pool.id)).toEqual(remote ?? undefined);
            expect(storage.getState().settingsVersion).toBe(version + 1);
            expect(Modal.alert).toHaveBeenCalledWith('common.error', 'settings.writeContextChanged');
            expect(name()?.props.value).toBe('Local draft');
            await screen.pressByTestIdAsync('multi-provider-pool:cancel');
            expect(router.replace).not.toHaveBeenCalled();
            if (remote) {
                expect(name()?.props.value).toBe(remote.label);
                expect(screen.findByTestId('multi-provider-pool:save')).toBeNull();
            } else {
                expect(name()).toBeNull();
                expect(screen.getTextContent()).toContain('multiProviderPools.missingPool');
            }
        } finally {
            await screen.unmount();
        }
    });

    it('saves across unrelated changes, then saves another edit and deletes the pool', async () => {
        const { screen, name, version, rename, receive, save } = await mountPool('unrelated-change');
        try {
            const updatedOther = { ...otherPool, label: 'Updated personal pool' };
            await rename('First rename');
            await receive([pool, updatedOther], false);
            await save();
            await vi.waitFor(() => expect(screen.findByTestId('multi-provider-pool:save')).toBeNull());
            expect(storage.getState().settingsVersion).toBe(version + 2);
            expect(storage.getState().settings).toMatchObject({
                multiProviderPoolsV1: [{ ...pool, label: 'First rename' }, updatedOther], showLineNumbers: false,
            });

            expect(name()?.props.value).toBe('First rename');
            await rename('Second rename');
            await save();
            await vi.waitFor(() => expect(screen.findByTestId('multi-provider-pool:save')).toBeNull());
            expect(storage.getState().settings.multiProviderPoolsV1).toEqual([{ ...pool, label: 'Second rename' }, updatedOther]);

            vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
            await screen.pressByTestIdAsync('multi-provider-pool:delete');
            await vi.waitFor(() => expect(storage.getState().settings.multiProviderPoolsV1).toEqual([updatedOther]));
        } finally {
            await screen.unmount();
        }
    });

    it('creates a new pool without replacing the saved pools', async () => {
        const { screen, rename, save } = await mountPool('create-pool', 'new');
        try {
            const menu = await vi.waitFor(() => {
                const menu = screen.findAllByType(CollectionAddMenu)[0];
                expect(menu?.props.items).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Work rotation' })]));
                return menu!;
            });
            const group = menu.props.items.find((item: { title: string }) => item.title === 'Work rotation');
            await act(async () => menu.props.onSelect(group.id));
            await rename('New pool');
            await save();
            await vi.waitFor(() => expect(storage.getState().settings.multiProviderPoolsV1).toEqual([
                pool, otherPool, { id: expect.any(String), label: 'New pool', legs: [pool.legs[0]], models: [] },
            ]));
        } finally {
            await screen.unmount();
        }
    });
});
