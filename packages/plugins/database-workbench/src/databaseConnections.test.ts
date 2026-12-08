import { createWorkbenchAccountCollectionFixture } from './accountCollections.testkit.js';
import { describe, expect, it, vi } from 'vitest';
import { databaseConnections, listDatabaseConnectionPage } from './databaseConnections.js';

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
