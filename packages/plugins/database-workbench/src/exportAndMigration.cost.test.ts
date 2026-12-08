import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCanonicalJsonSigningInput, type JsonValue } from '@happier-dev/plugin-sdk';
import type { StorageService } from '@happier-dev/plugin-sdk/storage';
import type { DatabaseSelectedRowsExportInputV1 } from '@happier-dev/database-protocol';
import { createWorkbenchAccountCollectionFixture } from './accountCollections.testkit.js';
import { databaseConnections } from './databaseConnections.js';
import { migrateManualDatabaseTargets, type DatabaseManualIdentity, type DatabaseManualScope } from './manualTargets.js';
import { exportSelectedRows } from './selectedExport.js';

const directories: string[] = [];
const databases: DatabaseSync[] = [];
afterEach(async () => {
    for (const database of databases.splice(0)) database.close();
    await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

const identity = (accountId: string): DatabaseManualIdentity => ({
    requesterAccount: { accountId },
    chosenMachine: { machineId: 'machine', installationId: 'installation' },
});
const scope = (accountId: string, projectKey: string): DatabaseManualScope => ({
    kind: 'worktree',
    accountId,
    installationId: 'installation',
    projectKey,
    workspace: { serverId: 'profile', machineId: 'machine', workspaceId: `ws-${projectKey}`, rootPath: `/project/${projectKey}` },
});

describe('Database Workbench export & migration cost contracts', () => {
    it('batches manual target page reads through storage.getMany instead of N sequential storage.get calls', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'dbw-manual-cost-'));
        directories.push(directory);
        const sqlite = new DatabaseSync(join(directory, 'daemon-kv.sqlite'));
        databases.push(sqlite);
        sqlite.exec('CREATE TABLE kv(key TEXT PRIMARY KEY, value TEXT NOT NULL)');

        let getCalls = 0;
        let getManyCalls = 0;
        const pageSize = 100;
        const storage: Pick<StorageService['daemon'], 'get' | 'getMany' | 'set' | 'delete' | 'list'> = {
            async get<T extends JsonValue = JsonValue>(key: string): Promise<T | null> {
                getCalls += 1;
                const row = sqlite.prepare('SELECT value FROM kv WHERE key=?').get(key);
                return row ? JSON.parse(String(row.value)) as T : null;
            },
            async getMany<T extends JsonValue = JsonValue>(keys: readonly string[]): Promise<readonly (T | null)[]> {
                getManyCalls += 1;
                const stmt = sqlite.prepare('SELECT value FROM kv WHERE key=?');
                return keys.map(key => {
                    const row = stmt.get(key);
                    return row ? JSON.parse(String(row.value)) as T : null;
                });
            },
            async set(key, value) {
                sqlite.prepare('INSERT INTO kv VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
                    .run(key, JSON.stringify(value));
            },
            async delete(key) {
                sqlite.prepare('DELETE FROM kv WHERE key=?').run(key);
            },
            async list(options) {
                const prefix = options?.prefix ?? '';
                const rows = sqlite.prepare('SELECT key FROM kv WHERE substr(key,1,length(?))=? AND key>? ORDER BY key LIMIT ?')
                    .all(prefix, prefix, options?.cursor ?? '', pageSize + 1);
                const items = rows.slice(0, pageSize).map(row => ({ key: String(row.key) }));
                return { items, ...(rows.length > pageSize ? { nextCursor: items.at(-1)!.key } : {}) };
            },
        };

        const count = 40;
        for (let i = 0; i < count; i += 1) {
            const targetScope = scope('owner', `project-${i}`);
            const secretId = `secret-${i}`;
            const key = `manual-targets/v1/${encodeURIComponent(createCanonicalJsonSigningInput(targetScope))}/${encodeURIComponent(secretId)}`;
            await storage.set(key, {
                target: { ...targetScope, kind: 'manual', savedSecretId: secretId },
                label: `DB ${i}`,
                engine: 'sqlite',
                agentAccess: 'none',
            });
        }

        const { collection } = createWorkbenchAccountCollectionFixture({
            definition: databaseConnections,
            pluginId: 'happier.database',
        });

        await expect(migrateManualDatabaseTargets({
            storage,
            collection,
            identity: identity('owner'),
        })).resolves.toEqual({ migrated: count });

        // Cost contract: 1 batched getMany read per page instead of 40 sequential get calls.
        expect(getManyCalls).toBe(1);
        expect(getCalls).toBe(0);
    });

    it('exports CSV in a single cell-array pass without nested flatMap empty-array churn while preserving exact fidelity', () => {
        const rowCount = 200;
        let cellsPropertyReads = 0;
        const rows = Array.from({ length: rowCount }, (_, i) => {
            const rawCells: DatabaseSelectedRowsExportInputV1['result']['rows'][number]['cells'] = [
                { type: 'integer', value: String(i) },
                { type: 'text', value: i % 5 === 0 ? '' : i % 5 === 1 ? '\\N' : i % 5 === 2 ? 'a,"b"\nc' : `row-${i}` },
                { type: 'null' },
                { type: 'boolean', value: i % 2 === 0 },
                { type: 'decimal', value: '12345678901234567890.125' },
                { type: 'float', value: 3.5 },
                { type: 'binary', encoding: 'base64', value: i % 10 === 0 ? '' : 'AA==' },
                i === 17
                    ? { type: 'partial', valueType: 'text', value: 'cut', encoding: 'utf8', range: { offset: 0, length: 3, total: 99, unit: 'utf8_bytes' } }
                    : { type: 'json', value: '{"k":"v"}' },
            ];
            return Object.defineProperty({} as { cells: typeof rawCells }, 'cells', {
                enumerable: true,
                get() {
                    cellsPropertyReads += 1;
                    return rawCells;
                },
            });
        });

        const columns: DatabaseSelectedRowsExportInputV1['result']['columns'] = [
            { name: 'id', nativeType: 'int8', semanticType: 'integer', nullable: false, generated: false },
            { name: 'note,1', nativeType: 'text', semanticType: 'text', nullable: true, generated: false },
            { name: 'empty', nativeType: 'text', semanticType: 'text', nullable: true, generated: false },
            { name: 'ok', nativeType: 'bool', semanticType: 'boolean', nullable: false, generated: false },
            { name: 'amount', nativeType: 'numeric', semanticType: 'decimal', nullable: false, generated: false },
            { name: 'ratio', nativeType: 'float8', semanticType: 'float', nullable: false, generated: false },
            { name: 'blob', nativeType: 'bytea', semanticType: 'binary', nullable: true, generated: false },
            { name: 'meta', nativeType: 'jsonb', semanticType: 'json', nullable: true, generated: false },
        ];

        const flatMapSpy = vi.spyOn(Array.prototype, 'flatMap');
        try {
            const exported = exportSelectedRows({
                format: 'csv',
                result: { columns, rows, completeness: { complete: true } },
            });

            // Cost contract: single-pass CSV serialization with zero flatMap churn.
            expect(flatMapSpy).toHaveBeenCalledTimes(0);
            expect(cellsPropertyReads).toBe(rowCount);

            expect(exported.rowCount).toBe(rowCount);
            expect(exported.partialCells).toEqual([{
                row: 17,
                column: 7,
                range: { offset: 0, length: 3, total: 99, unit: 'utf8_bytes' },
            }]);
            const lines = exported.content.split('\r\n');
            expect(lines[0]).toBe('id,"note,1",empty,ok,amount,ratio,blob,meta');
            expect(lines[1]).toBe('0,"",\\N,true,12345678901234567890.125,3.5,"","{""k"":""v""}"');
            expect(lines[2]).toBe('1,"\\N",\\N,false,12345678901234567890.125,3.5,AA==,"{""k"":""v""}"');
            expect(lines[3]).toBe('2,"a,""b""\nc",\\N,true,12345678901234567890.125,3.5,AA==,"{""k"":""v""}"');
            expect(lines[18]).toBe('17,"a,""b""\nc",\\N,false,12345678901234567890.125,3.5,AA==,cut');
        } finally {
            flatMapSpy.mockRestore();
        }
    });
});
