import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { HostDatabaseWorkbench } from '@happier-dev/plugin-ui/hostApi';
import { LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { removeServerProfile, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import {
    getLocalServiceLauncherState, publishLocalServiceLauncherSnapshot, resetLocalServiceLauncherStoreForTests,
    subscribeLocalServiceLauncherStore,
} from '@/sync/domains/local/services/launch/sharedStore';
import * as machineRpc from '@/sync/domains/local/services/launch/machineRpc';
import { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useWorktreeDatabaseTargetChanges } from './useWorktreeDatabaseTargetChanges';

let home: Readonly<{ id: string; serverUrl: string }> | undefined;

afterEach(async () => {
    await standardCleanup();
    resetLocalServiceLauncherStoreForTests();
    vi.restoreAllMocks();
    if (home) {
        await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
        await removeServerProfile(home.id);
        home = undefined;
    }
});

it('does not invalidate the catalogue for held membership and forwards the next service stop once', async () => {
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
    vi.spyOn(machineRpc, 'watchLocalServiceLauncherSnapshotViaMachineRpc').mockResolvedValue({ ok: true, changed: false });
    const release = subscribeLocalServiceLauncherStore(key, () => {}, {
        snapshotClient: async () => ({ ok: true, snapshot }),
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
        } finally { await observer.unmount(); }
    } finally { release(); await credential.unmount(); }
});
