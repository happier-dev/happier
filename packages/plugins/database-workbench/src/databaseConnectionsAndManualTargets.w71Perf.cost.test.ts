import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCanonicalJsonSigningInput, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { StorageScopeService } from '@happier-dev/plugin-sdk/storage';
import { createWorkbenchAccountCollectionFixture } from './accountCollections.testkit.js';
import { databaseConnections, unshareDatabaseConnectionAction } from './databaseConnections.js';
import { migrateManualDatabaseTargets, type DatabaseManualIdentity, type DatabaseManualScope } from './manualTargets.js';

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

const directories: string[] = [];
const databases: DatabaseSync[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) db.close();
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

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

  it('reads manual target page entries concurrently when storage.getMany is unavailable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dbw-w71-'));
    directories.push(dir);
    const sqlite = new DatabaseSync(join(dir, 'kv.sqlite'));
    databases.push(sqlite);
    sqlite.exec('CREATE TABLE kv(key TEXT PRIMARY KEY, value TEXT NOT NULL)');

    let inFlight = 0;
    let maxInFlight = 0;
    const overlapped = createDeferred();

    const storage: Pick<StorageScopeService, 'get' | 'set' | 'delete' | 'list'> = {
      async get<T extends JsonValue = JsonValue>(key: string): Promise<T | null> {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        if (inFlight >= 4) overlapped.resolve();
        await Promise.race([overlapped.promise, new Promise((r) => setTimeout(r, 30))]);
        inFlight -= 1;
        const row = sqlite.prepare('SELECT value FROM kv WHERE key=?').get(key);
        return row ? JSON.parse(String(row.value)) as T : null;
      },
      async set(key, value) {
        sqlite.prepare('INSERT INTO kv VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
      },
      async delete(key) { sqlite.prepare('DELETE FROM kv WHERE key=?').run(key); },
      async list(options) {
        const prefix = options?.prefix ?? '';
        const rows = sqlite.prepare('SELECT key FROM kv WHERE substr(key,1,length(?))=? AND key>? ORDER BY key LIMIT ?').all(prefix, prefix, options?.cursor ?? '', 10);
        return { items: rows.map((r) => ({ key: String(r.key) })) };
      },
    };

    const identity: DatabaseManualIdentity = {
      requesterAccount: { accountId: 'owner' },
      chosenMachine: { machineId: 'machine', installationId: 'installation' },
    };

    for (let i = 0; i < 4; i += 1) {
      const scope: DatabaseManualScope = {
        kind: 'worktree',
        accountId: 'owner',
        installationId: 'installation',
        projectKey: `proj-${i}`,
        workspace: { serverId: 'profile', machineId: 'machine', workspaceId: `ws-${i}`, rootPath: `/proj-${i}` },
      };
      const savedSecretId = `sec-${i}`;
      const key = `manual-targets/v1/${encodeURIComponent(createCanonicalJsonSigningInput(scope))}/${encodeURIComponent(savedSecretId)}`;
      await storage.set(key, {
        target: { ...scope, kind: 'manual', savedSecretId },
        label: `DB ${i}`,
        engine: 'sqlite',
        agentAccess: 'none',
      });
    }

    const { collection } = createWorkbenchAccountCollectionFixture({
      definition: databaseConnections,
      pluginId: 'happier.database',
    });
    const res = await migrateManualDatabaseTargets({ storage, collection, identity });
    expect(res).toEqual({ migrated: 4 });
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
  });
});
