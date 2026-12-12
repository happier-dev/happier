import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { HostDatabaseWorkbench } from '@happier-dev/plugin-ui/hostApi';
import { LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { act, reactNativeWebAppState, renderHook, standardCleanup } from '@/dev/testkit';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { removeServerProfile, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import {
    getLocalServiceLauncherState, publishLocalServiceLauncherSnapshot, resetLocalServiceLauncherStoreForTests,
    subscribeLocalServiceLauncherStore,
} from '@/sync/domains/local/services/launch/sharedStore';
import * as machineRpc from '@/sync/domains/local/services/launch/machineRpc';
import { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useWorktreeDatabaseTargetChanges } from './useWorktreeDatabaseTargetChanges';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

let home: Readonly<{ id: string; serverUrl: string }> | undefined;

afterEach(async () => {
    await standardCleanup();
    reactNativeWebAppState.emit('active');
    resetLocalServiceLauncherStoreForTests();
    vi.restoreAllMocks();
    if (home) {
        await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
        await removeServerProfile(home.id);
        home = undefined;
    }
});

it('releases the workspace watch while hidden and refreshes the catalogue once for a missed membership change', async () => {
    const accountId = 'database-owner';
    home = await upsertServerProfile({ name: 'DB services', serverUrl: 'https://db-services.test' });
    const serverId = home.id;
    expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId }, {
        token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
    })).toBe(true);
    const credential = await renderHook(() => useServerCredentialAccountScopeBinding(serverId));
    await vi.waitFor(() => expect(credential.getCurrent().binding?.accountId).toBe(accountId));
    const { binding } = credential.getCurrent();
    if (!binding?.credentialKey) throw new Error('Expected the signed-in binding');
    const workspace = { serverId, machineId: 'db-machine', workspaceId: 'db-workspace', rootPath: '/repo' };
    const scope = { kind: 'worktree', accountId, installationId: 'db-plugins', projectKey: 'db-project',
        workspace } satisfies NonNullable<Parameters<NonNullable<HostDatabaseWorkbench['useWorktreeTargetChanges']>>[0]>;
    const key = { ...workspace, serverId: binding.serverId, accountId, credentialKey: binding.credentialKey,
        scope: 'workspace' as const, workspaceRoot: workspace.rootPath, projection: 'managed_bindings' as const };
    const snapshot = LocalServiceLauncherSnapshotV1Schema.parse({
        v: 1, machineId: workspace.machineId, updatedAt: 1_000,
        targets: [{
            id: 'managed:db', source: 'managed_service', sourceClass: { kind: 'managed_service', managedServiceId: 'db' },
            machineId: workspace.machineId, workspace, startedByAccountId: accountId, title: 'Database',
            confidence: 'high', state: 'available', serviceState: 'running', actions: ['manage'],
        }],
    });
    let currentSnapshot = snapshot;
    const watch = vi.spyOn(machineRpc, 'watchLocalServiceLauncherSnapshotViaMachineRpc').mockImplementation(({ signal }) =>
        new Promise(resolve => signal?.addEventListener('abort', () => resolve({ ok: true, changed: false }), { once: true })));
    const read = vi.fn(async () => ({ ok: true as const, snapshot: currentSnapshot }));
    const release = subscribeLocalServiceLauncherStore(key, () => {}, {
        snapshotClient: read,
    });
    try {
        await vi.waitFor(() => expect(getLocalServiceLauncherState(key).targetsById.size).toBe(1));
        const invalidateCatalogue = vi.fn();
        function CredentialScope({ children }: PropsWithChildren) {
            return <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={credential.getCurrent()}>
                {children}
            </ServerCredentialAccountScopeBindingProvider>;
        }
        const recoverRead = vi.fn();
        const observer = await renderHook(() => {
            useWorktreeDatabaseTargetChanges(scope, invalidateCatalogue, { replayHeldMembership: false });
            useWorktreeDatabaseTargetChanges(scope, recoverRead);
        }, { wrapper: CredentialScope });
        try {
            expect(invalidateCatalogue).toHaveBeenCalledTimes(0);
            expect(recoverRead).toHaveBeenCalledTimes(1);
            await act(async () => publishLocalServiceLauncherSnapshot(key, { ...snapshot, updatedAt: 2_000, targets: [] }));
            expect(invalidateCatalogue).toHaveBeenCalledTimes(1);
            await act(async () => publishLocalServiceLauncherSnapshot(key, { ...snapshot, updatedAt: 3_000, targets: [] }));
            expect(invalidateCatalogue).toHaveBeenCalledTimes(1);

            release();
            await vi.waitFor(() => expect(watch).toHaveBeenCalled());
            const activeWatches = () => watch.mock.calls.filter(([input]) => !input.signal?.aborted).length;
            expect(activeWatches()).toBe(1);
            const readsBeforeHide = read.mock.calls.length;
            await act(async () => { reactNativeWebAppState.emit('background'); });
            expect(activeWatches()).toBe(0);
            expect(read).toHaveBeenCalledTimes(readsBeforeHide);
            expect(invalidateCatalogue).toHaveBeenCalledTimes(1);

            currentSnapshot = { ...snapshot, updatedAt: 4_000 };
            await act(async () => { reactNativeWebAppState.emit('active'); });
            await vi.waitFor(() => expect(invalidateCatalogue).toHaveBeenCalledTimes(2));
            expect(read).toHaveBeenCalledTimes(readsBeforeHide + 1);
            expect(activeWatches()).toBe(1);
        } finally { await observer.unmount(); }
    } finally { release(); await credential.unmount(); }
});
