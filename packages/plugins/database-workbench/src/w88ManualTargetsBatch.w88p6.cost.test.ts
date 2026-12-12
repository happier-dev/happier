import { describe, expect, it, vi } from 'vitest';
import { createCanonicalJsonSigningInput, type JsonValue } from '@happier-dev/plugin-sdk';
import type { StorageScopeService } from '@happier-dev/plugin-sdk/storage';
import { createWorkbenchAccountCollectionFixture } from './accountCollections.testkit.js';
import { databaseConnections } from './databaseConnections.js';
import {
  migrateManualDatabaseTargets,
  type DatabaseManualIdentity,
  type DatabaseManualScope,
} from './manualTargets.js';

describe('Database-Workbench migrateManualDatabaseTargets batch cost contract (W88-P6 W11)', () => {
  it('writes eligible targets via one collection.batch call instead of N collection.put calls', async () => {
    const identity: DatabaseManualIdentity = {
      requesterAccount: { accountId: 'owner' },
      chosenMachine: { machineId: 'machine-1', installationId: 'install-1' },
    };
    const entries = new Map<string, JsonValue>();
    for (let i = 0; i < 8; i += 1) {
      const scope: DatabaseManualScope = {
        kind: 'worktree',
        accountId: 'owner',
        installationId: 'install-1',
        projectKey: `proj-${i}`,
        workspace: { serverId: 'srv', machineId: 'machine-1', workspaceId: `ws-${i}`, rootPath: `/proj/${i}` },
      };
      const key = `manual-targets/v1/${encodeURIComponent(createCanonicalJsonSigningInput(scope))}/${encodeURIComponent(`sec-${i}`)}`;
      entries.set(key, {
        target: { ...scope, kind: 'manual', savedSecretId: `sec-${i}` },
        label: `DB ${i}`,
        engine: 'sqlite',
        agentAccess: 'none',
      });
    }

    const storage: Pick<StorageScopeService, 'list' | 'get' | 'delete'> = {
      async list() {
        return { items: [...entries.keys()].map((key) => ({ key })) };
      },
      async get<T extends JsonValue = JsonValue>(key: string): Promise<T | null> {
        return (entries.get(key) ?? null) as T | null;
      },
      async delete(key: string) {
        entries.delete(key);
      },
    };

    const { collection } = createWorkbenchAccountCollectionFixture({
      definition: databaseConnections,
      pluginId: 'happier.database',
    });
    const batchSpy = vi.spyOn(collection, 'batch');
    const putSpy = vi.spyOn(collection, 'put');

    const result = await migrateManualDatabaseTargets({
      storage,
      collection,
      identity,
    });

    expect(result).toEqual({ migrated: 8 });
    expect(entries.size).toBe(0);
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(putSpy).toHaveBeenCalledTimes(0);
  });
});
