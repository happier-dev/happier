import { expect, it, onTestFinished } from 'vitest';

import { storage } from '@/sync/domains/state/storageStore';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';

import { acknowledgeWorkspaceFileWrites } from '@/sync/domains/workspaces/files/workspaceFileAcknowledgements';
import { markWorkspaceRepositoryDirectoryChanged } from '@/sync/domains/workspaces/files/workspaceRepositoryDirectoryRevision';
import { buildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import { createPluginUiPrivatePresentationHost } from './pluginUiPrivatePresentationHost';

it('forwards checkout directory and manifest changes only while the Project observation is held', () => {
    const account = { serverId: 'home', accountId: 'designer' };
    const checkout = { ...account, machineId: 'selected', rootPath: '/repo' };
    const other = { ...checkout, machineId: 'other' };
    const key = buildWorkspaceCacheKey(checkout);
    const lifetime = { scope: account, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const host = createPluginUiPrivatePresentationHost(undefined, { automations: {
        accountLifetime: lifetime,
        target: { kind: 'project', projectKey: 'launch',
            checkout: { serverId: 'home', id: 'checkout', machineId: 'selected', rootPath: '/repo', createdAtMs: 1 } },
        isCurrent: lifetime.isCurrent,
    } });
    let changes = 0;
    const stop = host.subscribeProjectRepositoryCatalog?.({ directory: '.happier/designs', manifest: 'work.json' }, () => { changes += 1; });
    expect(stop).toBeTypeOf('function');
    try {
        markWorkspaceRepositoryDirectoryChanged(buildWorkspaceCacheKey(other), { directoryPath: '.happier/designs' });
        markWorkspaceRepositoryDirectoryChanged(key, { directoryPath: '.happier/designs/hero/frames' });
        acknowledgeWorkspaceFileWrites(other, [{ path: '.happier/designs/hero/work.json', hash: null }]);
        acknowledgeWorkspaceFileWrites({ ...checkout, accountId: 'other-person' }, [{ path: '.happier/designs/hero/work.json', hash: null }]);
        acknowledgeWorkspaceFileWrites(checkout, [{ path: '.happier/designs/hero/frames/desktop.html', hash: null }]);
        expect(changes).toBe(0);

        markWorkspaceRepositoryDirectoryChanged(key, { directoryPath: '.happier/designs/hero' });
        acknowledgeWorkspaceFileWrites(checkout, [{ path: '.happier/designs/hero/work.json', hash: null }]);
        expect(changes).toBe(2);
    } finally {
        stop?.();
    }
    markWorkspaceRepositoryDirectoryChanged(key);
    acknowledgeWorkspaceFileWrites(checkout, [{ path: '.happier/designs/hero/work.json', hash: null }]);
    expect(changes).toBe(2);
});

it('refreshes the held Project when its computer becomes readable', () => {
    const account = { serverId: 'home', accountId: 'designer' };
    const checkout = { ...account, machineId: 'selected', rootPath: '/repo' };
    const locked = createMachineFixture({ id: checkout.machineId, availability: { kind: 'locked', reason: 'recipient_key_pending' } });
    const previous = storage.getState();
    storage.setState({ profileScope: account });
    storage.getState().applyMachines([locked], true, { sourceServerId: account.serverId, sourceAccountId: account.accountId });
    onTestFinished(() => storage.setState(previous, true));
    const lifetime = { scope: account, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const host = createPluginUiPrivatePresentationHost(undefined, { automations: {
        accountLifetime: lifetime,
        target: { kind: 'project', projectKey: 'launch', checkout: { serverId: account.serverId, id: 'checkout', machineId: checkout.machineId, rootPath: checkout.rootPath, createdAtMs: 1 } },
        isCurrent: lifetime.isCurrent,
    } });
    let changes = 0;
    const stop = host.subscribeProjectRepositoryCatalog?.({ directory: '.happier/designs', manifest: 'work.json' }, () => { changes += 1; });
    expect(stop).toBeTypeOf('function');
    for (let index = 0; index < 10; index += 1) {
        storage.getState().applyMachines([{ ...locked, activeAt: locked.activeAt + index + 1 }], false,
            { sourceServerId: account.serverId, sourceAccountId: account.accountId });
    }
    expect(changes).toBe(0);

    const stillLocked = { ...locked, metadataVersion: locked.metadataVersion + 1 };
    storage.getState().applyMachines([stillLocked], false, { sourceServerId: account.serverId, sourceAccountId: account.accountId });
    expect(changes).toBe(0);

    storage.getState().applyMachines([{ ...stillLocked, availability: { kind: 'available' }, metadataVersion: stillLocked.metadataVersion + 1 }], false,
        { sourceServerId: account.serverId, sourceAccountId: account.accountId });
    expect(changes).toBe(1);
    stop?.();
});
