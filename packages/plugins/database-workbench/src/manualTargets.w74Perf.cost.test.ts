import { describe, expect, it } from 'vitest';
import { createCanonicalJsonSigningInput, type JsonValue } from '@happier-dev/plugin-sdk';
import type { StorageScopeService } from '@happier-dev/plugin-sdk/storage';
import { migrateManualDatabaseTargets, type DatabaseManualIdentity, type DatabaseManualScope } from './manualTargets.js';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

describe('migrateManualDatabaseTargets concurrency cost contract (W74)', () => {
    it('executes per-page collection.put and storage.delete concurrently across distinct targets', async () => {
        const identity: DatabaseManualIdentity = {
            requesterAccount: { accountId: 'owner' },
            chosenMachine: { machineId: 'machine-1', installationId: 'install-1' },
        };
        const entries = new Map<string, JsonValue>();
        for (let i = 0; i < 6; i += 1) {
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

        let inFlightPuts = 0;
        let maxInFlightPuts = 0;
        let inFlightDeletes = 0;
        let maxInFlightDeletes = 0;
        const putIds: string[] = [];

        const storage: Pick<StorageScopeService, 'list' | 'get' | 'delete'> = {
            async list() {
                return { items: [...entries.keys()].map(key => ({ key })) };
            },
            async get<T extends JsonValue = JsonValue>(key: string): Promise<T | null> {
                return (entries.get(key) ?? null) as T | null;
            },
            async delete(key: string) {
                inFlightDeletes += 1;
                maxInFlightDeletes = Math.max(maxInFlightDeletes, inFlightDeletes);
                await delay(15);
                entries.delete(key);
                inFlightDeletes -= 1;
            },
        };

        const collection = {
            async get() { return null; },
            async put(value: { connectionId: string }) {
                inFlightPuts += 1;
                maxInFlightPuts = Math.max(maxInFlightPuts, inFlightPuts);
                await delay(15);
                putIds.push(value.connectionId);
                inFlightPuts -= 1;
                return { rowId: value.connectionId, revision: 1, value, updatedAt: 1, createdAt: 1 };
            },
        };

        const result = await migrateManualDatabaseTargets({
            storage,
            collection: collection as unknown as Parameters<typeof migrateManualDatabaseTargets>[0]['collection'],
            identity,
        });
        expect(result).toEqual({ migrated: 6 });
        expect(putIds).toHaveLength(6);
        expect(entries.size).toBe(0);
        expect(maxInFlightPuts).toBeGreaterThanOrEqual(4);
        expect(maxInFlightDeletes).toBeGreaterThanOrEqual(4);
    });
});
