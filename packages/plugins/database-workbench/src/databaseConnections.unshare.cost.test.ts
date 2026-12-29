import { describe, expect, it } from 'vitest';
import { type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createWorkbenchAccountCollectionFixture } from './accountCollections.testkit.js';
import { databaseConnections, unshareDatabaseConnectionAction } from './databaseConnections.js';

describe('W71 database-workbench concurrency cost contracts', () => {
  it('revokes all Team grants in one request in unshareDatabaseConnectionAction', async () => {
    const { collection } = createWorkbenchAccountCollectionFixture({
      definition: databaseConnections,
      pluginId: 'happier.database',
    });
    const ref = { ownerAccountId: 'owner', connectionId: 'conn-shared' };
    await collection.put({
      ...ref,
      label: 'Shared DB',
      engine: 'sqlite',
      placement: 'machine',
      agentAccess: 'read',
      savedSecretRef: 'sec-1',
    }, { expectedRevision: 'absent' });

    const requests: (readonly string[])[] = [];
    const wrappedCollection = {
      ...collection,
      sharing: {
        ...collection.sharing,
        async revokeTeamGrants(rowIds: readonly string[]) {
          requests.push(rowIds);
          return { changed: true };
        },
      },
    };

    const context = {
      requesterAccount: { accountId: 'owner' },
      signal: new AbortController().signal,
      services: {
        storage: {
          account: {
            collection: () => wrappedCollection,
          },
        },
      },
    } as unknown as PluginInvocationContext;

    const result = await unshareDatabaseConnectionAction.run({ target: ref }, context);
    expect(result).toEqual({ ok: true });
    expect(requests).toEqual([[ref.connectionId]]);
  });
});
