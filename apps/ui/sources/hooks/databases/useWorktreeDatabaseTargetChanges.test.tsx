import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { HostDatabaseWorkbench } from '@happier-dev/plugin-ui/hostApi';
import { DaemonLocalServiceInventoryWatchRequestV1Schema } from '@happier-dev/protocol/local/services/inventory/v1';
import { LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { act, flushHookEffects, reactNativeWebAppState, renderHook, standardCleanup } from '@/dev/testkit';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { removeServerProfile, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import {
    getLocalServiceLauncherState, resetLocalServiceLauncherStoreForTests,
    subscribeLocalServiceLauncherStore,
} from '@/sync/domains/local/services/launch/sharedStore';
import { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createLocalServiceInventoryRegistry } from '../../../../cli/src/daemon/local/services/inventory/registry';
import { createLocalServiceInventoryRoutes } from '../../../../cli/src/daemon/local/services/inventory/routes';
import { useWorktreeDatabaseTargetChanges } from './useWorktreeDatabaseTargetChanges';

const transport = vi.hoisted(() => ({ call: vi.fn() }));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(transport.call);
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

let home: Readonly<{ id: string; serverUrl: string }> | undefined;

afterEach(async () => {
    await standardCleanup();
    reactNativeWebAppState.emit('active');
    resetLocalServiceLauncherStoreForTests();
    transport.call.mockReset();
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
    const registry = createLocalServiceInventoryRegistry();
    const routes = createLocalServiceInventoryRoutes({ registry });
    const read = vi.fn(async () => ({ protocolVersion: 1, snapshot: currentSnapshot }));
    transport.call.mockImplementation(async ({ method, payload, signal }: { method: string; payload: unknown; signal?: AbortSignal }) => {
        if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) return await read();
        if (method !== RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) throw new Error(`Unexpected Machine RPC ${method}`);
        const { launcherProjection } = DaemonLocalServiceInventoryWatchRequestV1Schema.parse(payload);
        if (!launcherProjection) throw new Error('Expected the Workbench launcher projection');
        const reply = await routes.watchLauncherSnapshot({
            targets: launcherProjection.targets, worktreePorts: launcherProjection.worktreePorts,
            readSnapshot: async () => currentSnapshot, signal,
        });
        return { protocolVersion: 1, ...reply };
    });
    const release = subscribeLocalServiceLauncherStore(key, () => {});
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
            await vi.waitFor(() => expect(routes.watcherCount()).toBe(1));
            await act(async () => {
                currentSnapshot = { ...snapshot, updatedAt: 2_000, targets: [] };
                registry.invalidate();
            });
            await vi.waitFor(() => expect(invalidateCatalogue).toHaveBeenCalledTimes(1));
            await vi.waitFor(() => expect(routes.watcherCount()).toBe(1));
            const requestsBeforeUnrelatedUpdate = transport.call.mock.calls.length;
            await act(async () => {
                currentSnapshot = { ...currentSnapshot, updatedAt: 3_000 };
                registry.invalidate();
                await flushHookEffects();
            });
            expect(invalidateCatalogue).toHaveBeenCalledTimes(1);
            expect(transport.call).toHaveBeenCalledTimes(requestsBeforeUnrelatedUpdate);

            release();
            expect(routes.watcherCount()).toBe(1);
            const readsBeforeHide = read.mock.calls.length;
            await act(async () => { reactNativeWebAppState.emit('background'); });
            await vi.waitFor(() => expect(routes.watcherCount()).toBe(0));
            currentSnapshot = { ...snapshot, updatedAt: 4_000 };
            registry.invalidate();
            await flushHookEffects();
            expect(read).toHaveBeenCalledTimes(readsBeforeHide);
            expect(invalidateCatalogue).toHaveBeenCalledTimes(1);

            await act(async () => { reactNativeWebAppState.emit('active'); });
            await vi.waitFor(() => expect(invalidateCatalogue).toHaveBeenCalledTimes(2));
            expect(read).toHaveBeenCalledTimes(readsBeforeHide + 1);
            await vi.waitFor(() => expect(routes.watcherCount()).toBe(1));
        } finally { await observer.unmount(); }
    } finally { release(); await credential.unmount(); }
});
