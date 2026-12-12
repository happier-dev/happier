import { expect, it } from 'vitest';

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
