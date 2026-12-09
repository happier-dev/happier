import { createWorkbenchAccountCollectionFixture, resolveWorkbenchAccountCollectionFixture } from './accountCollections.testkit.js';
import { describe, expect, it, vi } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/plugin-sdk/protocol';
import { DATABASE_CONNECTION_PERSONAL_SECRET_ACTION_LOCAL_ID_V1 } from './actionIdsDatabaseConnections.js';
import { databaseConnections, listDatabaseConnectionPage } from './databaseConnections.js';
import { createMemoryDaemonStorageFixture } from './daemonStorage.testkit.js';
import { plugin } from './manifest.js';

describe('the database connection catalog', () => {
    it('loads one owner and project page in a single indexed query without row reads', async () => {
        const { collection } = createWorkbenchAccountCollectionFixture({
            definition: databaseConnections,
            pluginId: 'happier.database',
        });
        const base = {
            label: 'Database',
            engine: 'sqlite',
            placement: 'machine',
            agentAccess: 'read',
            savedSecretRef: 'secret-ref',
        } as const;
        const projectConnections = ['a', 'b', 'c'];
        for (const connectionId of projectConnections) {
            await collection.put({ ...base, ownerAccountId: 'owner', connectionId, projectKey: 'project' }, { expectedRevision: 'absent' });
        }
        await collection.put({ ...base, ownerAccountId: 'owner', connectionId: 'other-project', projectKey: 'elsewhere' }, { expectedRevision: 'absent' });
        await collection.put({ ...base, ownerAccountId: 'other', connectionId: 'other-owner', projectKey: 'project' }, { expectedRevision: 'absent' });
        await collection.put({ ...base, ownerAccountId: 'owner', connectionId: 'account-wide' }, { expectedRevision: 'absent' });
        const boundary = { ...collection, query: vi.fn(collection.query), get: vi.fn(collection.get) };
        const signal = new AbortController().signal;

        const page = await listDatabaseConnectionPage(boundary, {
            audience: { kind: 'account', ownerAccountId: 'owner' },
            projectKey: 'project',
        }, signal);

        expect(page.rows.map(row => row.value.connectionId)).toEqual(projectConnections);
        expect(boundary.query).toHaveBeenCalledTimes(1);
        expect(boundary.get).not.toHaveBeenCalled();
    });
});

it('projects the connection engine with its existing value-free login reference', async () => {
    const { collection } = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId: plugin.manifest.id });
    const ref = { ownerAccountId: 'owner', connectionId: 'reports-db' };
    const savedSecretRef = formatSharedSavedSecretRefV1('reports-login');
    await collection.put({ ...ref, label: 'Reports', engine: 'postgresql', savedSecretRef,
        placement: 'machine', agentAccess: 'read' }, { expectedRevision: 'absent' });
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
        storage: { ...createMemoryDaemonStorageFixture().storage, account: {
            get kv(): never { throw new Error('Connection references come from the Connection collection'); },
            collection: declared => resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, collection),
        } },
    } });
    try {
        await expect(kit.invokeAction(DATABASE_CONNECTION_PERSONAL_SECRET_ACTION_LOCAL_ID_V1, ref, {
            requesterAccount: { accountId: ref.ownerAccountId },
        })).resolves.toEqual({ engine: 'postgresql', sharedSecretRef: savedSecretRef });
    } finally {
        await kit.dispose();
    }
});
