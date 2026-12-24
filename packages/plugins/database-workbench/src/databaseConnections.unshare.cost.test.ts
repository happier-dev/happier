import { describe, expect, it } from 'vitest';
import { type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createWorkbenchAccountCollectionFixture } from './accountCollections.testkit.js';
import { databaseConnections, unshareDatabaseConnectionAction } from './databaseConnections.js';

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('W71 database-workbench concurrency cost contracts', () => {
  it('revokes multiple team grants concurrently in unshareDatabaseConnectionAction', async () => {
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

    let inFlight = 0;
    let maxInFlight = 0;
    const overlapped = createDeferred();
    const revoked: string[] = [];

    const wrappedCollection = {
      ...collection,
      sharing: {
        ...collection.sharing,
        async listGrants() {
          return {
            grants: [
              { principal: { kind: 'team' as const, teamId: 'team-1' } },
              { principal: { kind: 'team' as const, teamId: 'team-2' } },
              { principal: { kind: 'team' as const, teamId: 'team-3' } },
              { principal: { kind: 'team' as const, teamId: 'team-4' } },
            ],
          };
        },
        async revokeGrant(_rowId: string, args: { principal: { kind: string; teamId?: string } }) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          if (inFlight >= 4) overlapped.resolve();
          await Promise.race([overlapped.promise, new Promise((r) => setTimeout(r, 30))]);
          inFlight -= 1;
          revoked.push(args.principal.teamId ?? '');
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
    expect(revoked.sort()).toEqual(['team-1', 'team-2', 'team-3', 'team-4']);
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
  });
});
