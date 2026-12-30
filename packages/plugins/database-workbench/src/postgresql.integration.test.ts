import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DatabaseOperationInputV1Schema, DatabaseOperationResultV1Schema, DatabaseReadStatementInputV1Schema, type DatabaseRowsContinuationV1 } from '@happier-dev/plugin-sdk/database';
import { createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { createWorkbenchInstance, workbenchTargetKey } from './ui/workbench.js';
import type { WorkbenchLocation } from './ui/models.js';
import { displayDatabaseStatementShape } from '@happier-dev/plugin-ui/components';
import { openPostgresqlConnection } from './postgresql.js';
import { createDatabaseConnectionResourceRuntime } from './resources.js';
import { mintOneTimeConnectionId } from './targetIdentity.js';

const run = promisify(execFile);
const binaries = process.env.HAPPIER_TEST_POSTGRES_BIN ?? '/usr/lib/postgresql/16/bin';
const target = { kind: 'connection', ownerAccountId: 'account', connectionId: 'fixture' } as const;

describe('PostgreSQL demand connection against the real engine', () => {
    let directory: string;
    let started = false;
    let databaseUrl: string;
    let connection: Awaited<ReturnType<typeof openPostgresqlConnection>>;
    beforeAll(async () => {
        directory = await mkdtemp(join(tmpdir(), 'dbw-pg-'));
        await run(join(binaries, 'initdb'), ['-D', join(directory, 'data'), '-A', 'trust', '-U', 'fixture', '--no-locale', '-E', 'UTF8']);
        await run(join(binaries, 'pg_ctl'), ['-D', join(directory, 'data'), '-l', join(directory, 'postgres.log'), '-o', `-c listen_addresses='' -c log_statement=all -c shared_preload_libraries=pg_stat_statements -k ${directory}`, '-w', 'start']);
        started = true;
        databaseUrl = `postgresql://fixture@localhost/postgres?host=${encodeURIComponent(directory)}`;
        connection = await openPostgresqlConnection(databaseUrl);
        const setup = await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
            { sql: 'CREATE TABLE items (id bigint PRIMARY KEY, note text, amount numeric, doc jsonb)', parameters: [] },
            { sql: "CREATE TYPE fixture_mood AS ENUM ('quiet','busy')", parameters: [] },
            { sql: "INSERT INTO items VALUES (1,NULL,1.000000000000000001,'null'),(2,'',2.1,'{}')", parameters: [] },
        ] });
        expect(setup.ok).toBe(true);
    });
    afterAll(async () => {
        if (connection) await connection.close();
        if (started) await run(join(binaries, 'pg_ctl'), ['-D', join(directory, 'data'), '-m', 'immediate', '-w', 'stop']);
        if (directory) await rm(directory, { recursive: true, force: true });
    });

    it('identifies the refused Apply change and the PostgreSQL unique constraint', async () => {
        const relation = { schema: 'public', name: 'apply_refusal' };
        expect(await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
            { sql: 'CREATE TABLE apply_refusal (id bigint PRIMARY KEY, label text CONSTRAINT apply_refusal_label_key UNIQUE)', parameters: [] },
            { sql: "INSERT INTO apply_refusal VALUES (1, 'reserved')", parameters: [] },
        ] })).toMatchObject({ ok: true });
        const insert = (id: string, label: string) => ({ kind: 'insert' as const, values: [
            { column: 'id', value: { kind: 'value' as const, cell: { type: 'integer' as const, value: id } } },
            { column: 'label', value: { kind: 'value' as const, cell: { type: 'text' as const, value: label } } },
        ] });
        try {
            const result = await connection.execute({ operation: 'edits.apply', target, relation,
                changes: [insert('2', 'roll back'), insert('3', 'reserved')] });
            expect(await connection.execute({ operation: 'rows.read', target, relation, columns: ['id', 'label'], order: [], page: { rows: 10 } }))
                .toMatchObject({ ok: true, result: { rows: [{ cells: [{ type: 'integer', value: '1' }, { type: 'text', value: 'reserved' }] }] } });
            expect(DatabaseOperationResultV1Schema.parse(result), 'defect 5 native cause').toMatchObject({ ok: false, status: 'failed', code: 'database_engine_error',
                cause: { source: 'engine', code: '23505', statementIndex: 1, constraint: 'apply_refusal_label_key',
                    message: expect.stringContaining('violates unique constraint') } });
            expect(result).not.toHaveProperty('cause.message', expect.stringContaining('reserved'));
        } finally {
            await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
                { sql: 'DROP TABLE apply_refusal', parameters: [] },
            ] });
        }
    });

    it('pairs binary cells with bytea metadata on a real table', async () => {
        expect(await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
            { sql: 'CREATE TABLE binary_fixture (id bigint PRIMARY KEY, label text, data bytea)', parameters: [] },
            { sql: "INSERT INTO binary_fixture VALUES (1, '00ff', decode('00ff', 'hex'))", parameters: [] },
        ] })).toMatchObject({ ok: true });
        expect(await connection.execute({ operation: 'rows.read', target, relation: { schema: 'public', name: 'binary_fixture' },
            columns: ['label', 'data'], order: [], page: { rows: 1 } })).toMatchObject({
            ok: true, result: { columns: [{ name: 'label', semanticType: 'text' }, { name: 'data', semanticType: 'binary' }],
                rows: [{ cells: [{ type: 'text', value: '00ff' }, { type: 'binary', encoding: 'base64', value: 'AP8=' }] }] },
        });
    });

    it.each(['update', 'delete', 'insert'] as const)('handles an unknown %s committed after Review reloads the table', async kind => {
        expect(await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
            { sql: 'CREATE TABLE pending_apply (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, label text)', parameters: [] },
            { sql: "INSERT INTO pending_apply (label) VALUES ('before')", parameters: [] },
        ] })).toMatchObject({ ok: true });
        // Use the owning connection for reads and writes, with only the Action reply lost in transit.
        const relation = { schema: 'public', name: 'pending_apply' };
        const descriptor = { ...createDatabaseDescriptorV1Fixture(), target };
        const targetKey = workbenchTargetKey(target);
        const location: WorkbenchLocation = { targetKey, relation, mode: 'data', sort: [], columns: [], page: { rows: 20, offset: 0 }, fkTrail: [] };
        const unexpected = async (): Promise<never> => { throw new Error('Unexpected Workbench demand'); };
        const instance = createWorkbenchInstance({
            client: { operation: input => connection.execute(input), targets: unexpected, access: unexpected,
                subscribeOwnWrites: () => () => {}, navigate: async () => {}, openRoot: async () => {},
                setUnsavedChanges: async () => {}, presentDeviceStorageError(error) { throw error; } },
            scope: { kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
                workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/project' } },
            location, selectedTarget: descriptor, cataloguePageRows: 20, statementRanges: () => [],
            consoleStorage: () => ({ read: async () => null, write: async () => {} }),
        });
        const key = [{ column: 'id', value: { type: 'integer', value: '1' } }] as const;
        const original = [{ column: 'label', value: { type: 'text', value: 'before' } }] as const;
        const values = [{ column: 'label', value: { kind: 'value', cell: { type: 'text', value: 'after' } } }] as const;
        const change = kind === 'update' ? { kind, key: [...key], original: [...original], values: [...values] }
            : kind === 'delete' ? { kind, key: [...key] } : { kind, values: [...values] };
        const stage = { targetKey, relation, rowKey: 'staged', label: 'Pending', change };
        const options = { signal: new AbortController().signal };
        try {
            instance.drafts.stage(instance.draftKey(stage), stage);
            const apply = instance.apply(relation).controller;
            const first = DatabaseOperationInputV1Schema.parse((await apply.prepare(options))?.input);
            apply.onSettled({ ok: false, errorCode: 'outcome_unknown', error: 'Outcome unknown', effectAttempted: true });
            expect(await apply.prepare(options)).toBeNull();
            await instance.reloadAfterUnknownApply(stage);
            expect(instance.page(location).get()).toMatchObject({ status: 'ready', data: { rows: [{ cells: expect.arrayContaining([original[0].value]) }] } });
            expect(instance.drafts.changes()).toEqual([stage]);

            // The first request can still land after the page read. The new proposal must use the original operands.
            expect(await connection.execute(first)).toMatchObject({ ok: true, operation: 'edits.apply' });
            const retry = await apply.prepare(options);
            if (kind === 'insert') {
                expect(retry).toBeNull();
                instance.takeBackChanges(stage, [stage.rowKey]);
                const replacement = { ...stage, rowKey: 'replacement' };
                instance.drafts.stage(instance.draftKey(replacement), replacement);
                expect(await apply.prepare(options)).not.toBeNull();
            } else {
                expect(retry?.input).toEqual(first);
                const result = await connection.execute(DatabaseOperationInputV1Schema.parse(retry?.input));
                expect(result).toMatchObject({ ok: false, status: 'conflict', reason: kind === 'update' ? 'row_changed' : 'row_missing' });
            }
        } finally {
            instance.close();
            await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
                { sql: 'DROP TABLE pending_apply', parameters: [] },
            ] });
        }
    });

    it('runs a supplied session guard before exposing its connection', async () => {
        const setup = await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
            { sql: 'CREATE ROLE fixture_reader LOGIN', parameters: [] },
            { sql: 'GRANT SELECT ON items TO fixture_reader', parameters: [] },
        ] });
        expect(setup.ok).toBe(true);
        const sessionGuardSql = `DO $guard$
BEGIN
    IF current_user <> 'fixture_reader' THEN
        RAISE insufficient_privilege;
    END IF;
END
$guard$`;
        await expect(openPostgresqlConnection(databaseUrl, undefined, { sessionGuardSql }))
            .rejects.toMatchObject({ code: '42501' });
        const readOnlyUrl = databaseUrl.replace('fixture@', 'fixture_reader@');
        const reader = await openPostgresqlConnection(readOnlyUrl, undefined, { sessionGuardSql });
        try {
            expect(await reader.execute({ operation: 'statement.run', target, mode: 'read', statement: {
                sql: 'SELECT note FROM items WHERE id = $1', parameters: [{ type: 'integer', value: '1' }],
            } })).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'null' }] }] }] });
        } finally { await reader.close(); }
    });

    it('reuses Connect once sessions for unchanged statistics, Refresh after external installation, and Workbench Enable', async () => {
        const openDemand = async () => {
            const target = { kind: 'connection', ownerAccountId: 'account', connectionId: mintOneTimeConnectionId() } as const;
            const descriptor = { ...createDatabaseDescriptorV1Fixture(), engine: 'postgresql' as const, target };
            const opens = { read: 0, write: 0 };
            const runtime = createDatabaseConnectionResourceRuntime({ async resolve({ access, input, signal }) {
                if (!input.oneTimeConnection || (access !== 'read' && access !== 'write')) throw new Error('Expected Connect once database access');
                const session = await openPostgresqlConnection(input.oneTimeConnection.connectionString, signal, { access });
                opens[access]++;
                return { descriptor, connection: session };
            } });
            const context = createTestResourceInvocationContext({
                requesterAccount: { accountId: target.ownerAccountId },
                secrets: { async readSavedSecret() { throw new Error('Connect once does not use Saved Secrets'); } },
                context: { kind: 'surface', mountInstanceKey: target.connectionId, launchInput: { operation: 'describe', target } },
            });
            const producer = await runtime.createProducer!(context);
            const invoke = async (input: Parameters<NonNullable<typeof producer.invoke>>[0]) =>
                producer.invoke!(input, { signal: context.signal });
            try {
                expect(await invoke({ operation: 'describe', target,
                    oneTimeConnection: { connectionString: databaseUrl, placement: descriptor.placement },
                })).toMatchObject({ result: { ok: true, operation: 'describe' } });
            } catch (error) {
                await producer.dispose();
                throw error;
            }
            return { producer, opens, enable: () => invoke({ write: { operation: 'stats.enable', target } }),
                statements: () => invoke({ operation: 'stats.read', target, request: {
                    kind: 'stats.read', group: 'statements', selection: { page: { rows: 10 }, order: 'calls' },
                } }),
                indexAdvice: () => invoke({ operation: 'stats.read', target, request: {
                    kind: 'stats.read', group: 'indexAdvice', selection: { statementKey: '1' },
                } }),
            };
        };
        const runDdl = async (...sql: string[]) => {
            expect(await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction',
                statements: sql.map(statement => ({ sql: statement, parameters: [] })),
            })).toMatchObject({ ok: true });
        };
        const counts: Record<string, { read: number; write: number }> = {};
        const measure = async <T>(name: string, demand: Awaited<ReturnType<typeof openDemand>>, action: () => Promise<T>) => {
            const before = { ...demand.opens };
            const result = await action();
            counts[name] = { read: demand.opens.read - before.read, write: demand.opens.write - before.write };
            return result;
        };
        const available = { result: { ok: true, observation: { status: 'available', group: 'statements' } } };
        const missing = { result: { ok: true, observation: { status: 'unavailable', reason: 'extension_missing' } } };
        const log = join(directory, 'postgres.log');
        const beforeConnect = (await readFile(log, 'utf8')).length;
        const demand = await openDemand();
        try {
            expect((await readFile(log, 'utf8')).slice(beforeConnect)).not.toContain('pg_extension');
            expect(await demand.statements()).toMatchObject(missing);
            await runDdl('CREATE SCHEMA "fixture stats"', 'CREATE EXTENSION pg_stat_statements SCHEMA "fixture stats"');
            expect(await measure('Refresh after external install', demand, demand.statements)).toMatchObject(available);
            for (const reads of [2, 20]) {
                await measure(`${reads} statements`, demand, async () => {
                    for (let i = 0; i < reads; i++) expect(await demand.statements()).toMatchObject(available);
                });
                await measure(`${reads} indexAdvice`, demand, async () => {
                    for (let i = 0; i < reads; i++) {
                        expect(await demand.indexAdvice()).toMatchObject({ result: { ok: true, observation: { group: 'indexAdvice' } } });
                    }
                });
            }
        } finally { await demand.producer.dispose(); }
        await runDdl('DROP EXTENSION pg_stat_statements');
        const toEnable = await openDemand();
        try {
            expect(await toEnable.statements()).toMatchObject(missing);
            expect(await measure('Enable', toEnable, toEnable.enable)).toMatchObject({
                result: { ok: true, operation: 'stats.enable', status: 'enabled' },
            });
            expect(await measure('Read after Enable', toEnable, toEnable.statements)).toMatchObject(available);
        } finally { await toEnable.producer.dispose(); }
        expect(counts).toEqual({
            'Refresh after external install': { read: 0, write: 0 },
            '2 statements': { read: 0, write: 0 },
            '2 indexAdvice': { read: 1, write: 0 },
            '20 statements': { read: 0, write: 0 },
            '20 indexAdvice': { read: 0, write: 0 },
            'Enable': { read: 0, write: 1 },
            'Read after Enable': { read: 0, write: 0 },
        });
    });

    it('preserves PostgreSQL operators from statement statistics in the displayed shape', async () => {
        const sql = `SELECT doc->>'a', doc->'a', doc#>>'{a,b}', id::text || "select"
            FROM (SELECT items.*, note AS "select" FROM items) sample
            WHERE id <> 0 AND id != 3 AND id >= 1 AND doc @> '{}'::jsonb`;
        await run(join(binaries, 'psql'), ['-X', '-v', 'ON_ERROR_STOP=1', databaseUrl, '-c',
            `CREATE EXTENSION IF NOT EXISTS pg_stat_statements; ${sql}`]);
        const demand = await openPostgresqlConnection(databaseUrl);
        try {
            const result = await demand.execute({ operation: 'stats.read', target, request: {
                kind: 'stats.read', group: 'statements', selection: { page: { rows: 100 }, order: 'calls' },
            } });
            if (!result.ok || result.operation !== 'stats.read' || result.observation.status !== 'available'
                || result.observation.group !== 'statements') throw new Error('Statement statistics unavailable');
            const shape = result.observation.data.find(row => row.shape?.includes('sample'))?.shape;
            expect(shape).toBeDefined();
            expect(displayDatabaseStatementShape(shape!)).toBe(
                'SELECT doc ->> ?, doc -> ?, doc #>> ?, id::text || "select" FROM (SELECT items.*, note AS "select" FROM items) sample WHERE id <> ? AND id != ? AND id >= ? AND doc @> ?::jsonb',
            );
        } finally { await demand.close(); }
    });

    it('reports the duration of a native statement after result validation', async () => {
        const result = DatabaseOperationResultV1Schema.parse(await connection.execute({ operation: 'statement.run', target, mode: 'read',
            statement: { sql: 'SELECT 1 FROM pg_sleep(0.03)', parameters: [] } }));
        expect(result).toMatchObject({ ok: true, operation: 'statement.run', results: [{ durationMs: expect.any(Number) }] });
        if (!result.ok || result.operation !== 'statement.run') throw new Error('Expected the timed statement result');
        const [statement] = result.results;
        if (!statement || !('durationMs' in statement)) throw new Error('Expected a statement duration');
        expect(statement.durationMs).toBeGreaterThanOrEqual(30);
    });

    it('keeps the workload copy of a Browse query without counting the Workbench read', async () => {
        await run(join(binaries, 'psql'), ['-X', '-v', 'ON_ERROR_STOP=1', databaseUrl, '-c',
            'CREATE EXTENSION IF NOT EXISTS pg_stat_statements; SELECT "id" FROM "public"."items" ORDER BY "id" ASC NULLS LAST LIMIT 3']);
        const demand = await openPostgresqlConnection(databaseUrl);
        try {
            expect(await demand.execute({ operation: 'rows.read', target, relation: { schema: 'public', name: 'items' },
                columns: ['id'], order: [], page: { rows: 2 } })).toMatchObject({ ok: true, operation: 'rows.read' });
            const result = await demand.execute({ operation: 'stats.read', target, request: {
                kind: 'stats.read', group: 'statements', selection: { page: { rows: 100 }, order: 'calls' },
            } });
            if (!result.ok || result.operation !== 'stats.read' || result.observation.status !== 'available'
                || result.observation.group !== 'statements') throw new Error('Statement statistics unavailable');
            expect(result.observation.data.filter(row => row.shape?.startsWith('select "id" from "public"')))
                .toMatchObject([{ calls: '1' }]);
        } finally { await demand.close(); }
    });

    it('reads lossless ordered typed rows and zero-row metadata over the same demand connection', async () => {
        const statement = { sql: "SELECT 9223372036854775807::bigint AS duplicate, ''::text AS duplicate, NULL::text AS absent, 'null'::jsonb AS doc, 1.000000000000000001::numeric AS exact", parameters: [] };
        const result = await connection.execute({ operation: 'statement.run', target, mode: 'read', statement });
        expect(result).toMatchObject({ ok: true, operation: 'statement.run', results: [{
            columns: [{ name: 'duplicate', nativeType: 'int8' }, { name: 'duplicate', nativeType: 'text' }, { name: 'absent' }, { name: 'doc' }, { name: 'exact' }],
            rows: [{ cells: [{ type: 'integer', value: '9223372036854775807' }, { type: 'text', value: '' }, { type: 'null' }, { type: 'json', value: 'null' }, { type: 'decimal', value: '1.000000000000000001' }] }],
        }] });
        const empty = await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT id, note FROM items WHERE false', parameters: [] } });
        expect(empty).toMatchObject({ ok: true, results: [{ columns: [{ name: 'id', nativeType: 'int8' }, { name: 'note', nativeType: 'text' }], rows: [] }] });
        const before = (await readFile(join(directory, 'postgres.log'), 'utf8')).length;
        expect(await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: "SELECT 'quiet'::fixture_mood AS mood", parameters: [] } })).toMatchObject({ ok: true, results: [{ columns: [{ nativeType: 'fixture_mood' }], rows: [{ cells: [{ type: 'text', value: 'quiet' }] }] }] });
        const log = (await readFile(join(directory, 'postgres.log'), 'utf8')).slice(before);
        expect(log.match(/execute <unnamed>: SELECT /gu)).toHaveLength(1);
    });

    it('advances the returned read-SQL continuation beyond an oversized duplicate-label cell prefix', async () => {
        const input = DatabaseReadStatementInputV1Schema.parse({ operation: 'statement.run', target, mode: 'read', demand: { rows: 1 },
            statement: { sql: "SELECT repeat('x',25_000_000) AS duplicate, 'tail' AS duplicate", parameters: [] } });
        const original = await connection.execute(input);
        if (!original.ok || original.operation !== 'statement.run') throw new Error('Expected a read-SQL result');
        const first = original.results[0];
        const firstCell = first?.rows[0]?.cells[0];
        if (!first || firstCell?.type !== 'partial' || first.completeness.complete) throw new Error('Expected an oversized partial read-SQL cell');
        const continuation = first.completeness.continuation;
        if (continuation?.kind !== 'rerun') throw new Error('Expected a read-SQL rerun continuation');
        expect(continuation.input).toBe('original');
        const resumed = await connection.execute({ ...input, demand: continuation.demand });
        if (!resumed.ok || resumed.operation !== 'statement.run') throw new Error('Expected the resumed read-SQL result');
        expect(resumed.results[0]?.columns.map(column => column.name)).toEqual(['duplicate']);
        expect(resumed.results[0]?.rows[0]?.cells).toHaveLength(1);
        const resumedCell = resumed.results[0]?.rows[0]?.cells[0];
        if (resumedCell?.type !== 'partial') throw new Error('Expected the resumed native value range');
        console.info('PostgreSQL read-SQL recovery ranges', { originalOffset: firstCell.range.offset,
            originalLength: firstCell.range.length, resumedOffset: resumedCell.range.offset, resumedLength: resumedCell.range.length });
        expect(resumedCell.range.offset).toBe(firstCell.range.offset + firstCell.range.length);
    }, 30_000); // Match the existing canonical Action-envelope boundary test allowance.

    it('rolls back an ordered write list on later failure and keeps read mode read-only', async () => {
        const failed = await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
            { sql: "UPDATE items SET note='changed' WHERE id=1", parameters: [] },
            { sql: 'INSERT INTO items(id) VALUES (1)', parameters: [] },
        ] });
        expect(failed).toMatchObject({ ok: false, code: 'database_engine_error', cause: { code: '23505', statementIndex: 1 } });
        const read = await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT note FROM items WHERE id=1', parameters: [] } });
        expect(read).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'null' }] }] }] });
        const refused = await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: "UPDATE items SET note='escape'", parameters: [] } });
        expect(refused).toMatchObject({ ok: false, code: 'database_engine_error', cause: { code: '25006' } });
        const escaped = await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: "COMMIT; UPDATE items SET note='escape'", parameters: [] } });
        expect(escaped.ok).toBe(false);
        const analyze = await connection.execute({ operation: 'statement.explain', target, mode: 'analyze', accessMode: 'read', statement: { sql: 'SELECT * FROM items', parameters: [] } });
        expect(analyze.ok).toBe(true);
    });

    it('pages cross-schema search by schema and exact relation name', async () => {
        const setup = await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
            { sql: 'CREATE SCHEMA w9_catalog', parameters: [] },
            { sql: 'CREATE TABLE w9_catalog.items (id bigint)', parameters: [] },
            { sql: 'CREATE TABLE w9_catalog.items_archive (id bigint)', parameters: [] },
        ] });
        expect(setup.ok).toBe(true);
        const search = { operation: 'relations.list', target, search: 'ITEMS' } as const;
        const first = await connection.execute({ ...search, page: { rows: 1 } });
        expect(first).toMatchObject({ ok: true, relations: [{ relation: { schema: 'public', name: 'items' } }],
            completeness: { complete: false, continuation: { operation: 'relations.list', search: 'ITEMS', after: { schema: 'public', name: 'items' } } } });
        if (!first.ok || first.operation !== 'relations.list' || first.completeness.complete ||
            first.completeness.continuation?.kind !== 'catalog' || first.completeness.continuation.operation !== 'relations.list') {
            throw new Error('Expected a relation cursor');
        }
        const next = DatabaseOperationInputV1Schema.parse({ ...search, page: { rows: 2, after: first.completeness.continuation.after } });
        expect(await connection.execute(next)).toMatchObject({ ok: true, completeness: { complete: true }, relations: [
            { relation: { schema: 'w9_catalog', name: 'items' } }, { relation: { schema: 'w9_catalog', name: 'items_archive' } },
        ] });
        expect(await connection.execute({ operation: 'relations.list', target, schema: 'w9_catalog', exactName: 'items', page: { rows: 1 } }))
            .toMatchObject({ ok: true, relations: [{ relation: { schema: 'w9_catalog', name: 'items' }, size: { measurement: 'table_bytes_estimate' } }],
                completeness: { complete: true } });
    });

    it('lists real enum labels in database order and leaves checked text unrestricted', async () => {
        expect(await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
            { sql: "CREATE TYPE allowed_status AS ENUM ('z, ''quoted''','a','')", parameters: [] },
            { sql: "CREATE TABLE allowed_values (status allowed_status, checked text CHECK (checked IN ('first','second')))", parameters: [] },
        ] })).toMatchObject({ ok: true });
        try {
            const result = DatabaseOperationResultV1Schema.parse(await connection.execute({ operation: 'relation.structure', target,
                relation: { schema: 'public', name: 'allowed_values' } }));
            expect(result).toMatchObject({ ok: true, operation: 'relation.structure', structure: { columns: [
                { name: 'status', allowedValues: ["z, 'quoted'", 'a', ''] }, { name: 'checked' },
            ] } });
            if (result.ok && result.operation === 'relation.structure') expect(result.structure.columns[1]).not.toHaveProperty('allowedValues');
        } finally {
            await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
                { sql: 'DROP TABLE allowed_values', parameters: [] },
                { sql: 'DROP TYPE allowed_status', parameters: [] },
            ] });
        }
    });

    it('loads selected relation structure, typed filters and keyset pages without losing NULL or empty values', async () => {
        expect(await connection.execute({ operation: 'schemas.list', target, page: { rows: 10 } })).toMatchObject({ ok: true, schemas: expect.arrayContaining([{ name: 'public' }]) });
        expect(await connection.execute({ operation: 'relations.list', target, schema: 'public', page: { rows: 10 } })).toMatchObject({ ok: true, relations: expect.arrayContaining([expect.objectContaining({ relation: { schema: 'public', name: 'items' }, kind: 'table' })]) });
        const relation = { schema: 'public', name: 'items' };
        expect(await connection.execute({ operation: 'relation.structure', target, relation })).toMatchObject({ ok: true, structure: { primaryKey: ['id'], columns: [{ name: 'id', nativeType: 'bigint' }, { name: 'note', nullable: true }, { name: 'amount' }, { name: 'doc' }] } });
        const first = await connection.execute({ operation: 'rows.read', target, relation, columns: ['id', 'note'], order: [], page: { rows: 1 } });
        expect(first).toMatchObject({ ok: true, result: { rows: [{ cells: [{ type: 'integer', value: '1' }, { type: 'null' }], identity: { key: [{ column: 'id', value: { type: 'integer', value: '1' } }] } }], completeness: { complete: false, reason: 'page', continuation: { kind: 'keyset' } } } });
        if (!first.ok || first.operation !== 'rows.read' || first.result.completeness.complete) throw new Error('Expected a keyset page');
        const continuation = first.result.completeness.continuation;
        if (continuation?.kind !== 'keyset') throw new Error('Expected a keyset continuation');
        const second = await connection.execute({ operation: 'rows.read', target, relation, columns: ['id', 'note'], order: [], page: { rows: 1, continuation } });
        expect(second).toMatchObject({ ok: true, result: { rows: [{ cells: [{ type: 'integer', value: '2' }, { type: 'text', value: '' }] }], completeness: { complete: true } } });
        expect(await connection.execute({ operation: 'rows.read', target, relation, columns: ['id'], order: [], filter: { kind: 'comparison', column: 'note', operator: 'eq', value: { type: 'text', value: '' } }, page: { rows: 10 } })).toMatchObject({ ok: true, result: { rows: [{ cells: [{ type: 'integer', value: '2' }] }] } });
        const filtered = DatabaseOperationInputV1Schema.parse({ operation: 'rows.read', target, relation, columns: ['id'], order: [], filter: { kind: 'comparison', column: 'id', operator: 'gte', value: { type: 'integer', value: '1' } }, page: { rows: 1 } });
        const filteredFirst = await connection.execute(filtered);
        if (!filteredFirst.ok || filteredFirst.operation !== 'rows.read' || filteredFirst.result.completeness.complete) throw new Error('Expected a filtered continuation');
        const filteredNext = DatabaseOperationInputV1Schema.parse({ ...filtered, page: { rows: 1, continuation: filteredFirst.result.completeness.continuation } });
        expect(await connection.execute(filteredNext)).toMatchObject({ ok: true, result: { rows: [{ cells: [{ type: 'integer', value: '2' }] }], completeness: { complete: true } } });
    });

    it('applies optimistic changes atomically and detects a stale original value', async () => {
        const relation = { schema: 'public', name: 'items' };
        const key = [{ column: 'id', value: { type: 'integer', value: '1' } }] as const;
        const conflict = await connection.execute({ operation: 'edits.apply', target, relation, changes: [
            { kind: 'insert', values: [{ column: 'id', value: { kind: 'value', cell: { type: 'integer', value: '3' } } }] },
            { kind: 'update', key: [...key], values: [{ column: 'note', value: { kind: 'value', cell: { type: 'text', value: 'changed' } } }], original: [{ column: 'note', value: { type: 'text', value: 'stale' } }] },
        ] });
        expect(conflict).toMatchObject({ ok: false, status: 'conflict', code: 'database_edit_conflict', changeIndex: 1 });
        expect(await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT id FROM items WHERE id=3', parameters: [] } })).toMatchObject({ ok: true, results: [{ rows: [] }] });
        expect(await connection.execute({ operation: 'edits.apply', target, relation, changes: [{ kind: 'update', key: [...key], values: [{ column: 'note', value: { kind: 'value', cell: { type: 'text', value: 'changed' } } }], original: [{ column: 'note', value: { type: 'null' } }] }] })).toMatchObject({ ok: true, status: 'committed', updated: '1' });
    });

    it('range-reads long UTF-8 cells by stable primary key and completes the retained value', async () => {
        await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [{ sql: 'UPDATE items SET note=$1 WHERE id=1', parameters: [{ type: 'text', value: 'a🌍b' }] }] });
        const operand = { operation: 'cell.read', target, relation: { schema: 'public', name: 'items' }, key: [{ column: 'id', value: { type: 'integer', value: '1' } }], column: 'note' } as const;
        const first = await connection.execute({ ...operand, key: [...operand.key], range: { offset: 0, length: 5, unit: 'utf8_bytes' } });
        expect(first).toMatchObject({ ok: true, value: { type: 'partial', valueType: 'text', value: 'a🌍', encoding: 'utf8', range: { offset: 0, length: 5, unit: 'utf8_bytes', total: 6 } }, completeness: { complete: false, continuation: { kind: 'cell', range: { offset: 5 } } } });
        const last = await connection.execute({ ...operand, key: [...operand.key], range: { offset: 5, length: 5, unit: 'utf8_bytes' } });
        expect(last).toMatchObject({ ok: true, value: { type: 'partial', valueType: 'text', value: 'b' }, completeness: { complete: false } });
        expect(await connection.execute({ ...operand, key: [...operand.key], range: { offset: 0, length: 6, unit: 'utf8_bytes' } })).toMatchObject({ ok: true, value: { type: 'text', value: 'a🌍b' }, completeness: { complete: true } });
        expect(await connection.execute({ ...operand, key: [...operand.key], range: { offset: 0, length: Number.MAX_SAFE_INTEGER, unit: 'utf8_bytes' } })).toMatchObject({ ok: true, value: { type: 'text', value: 'a🌍b' }, completeness: { complete: true } });
    });

    it('refuses to overwrite a text somebody else changed only in case, where the column ignores case', async () => {
        const write = (...statements: string[]) => connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction',
            statements: statements.map(sql => ({ sql, parameters: [] })) });
        expect(await write("CREATE COLLATION nocase (provider=icu, locale='und-u-ks-level2', deterministic=false)",
            'CREATE TABLE nocase_items (id int PRIMARY KEY, label text COLLATE nocase, fixed char(9))',
            "INSERT INTO nocase_items VALUES (1,'ALICE','ab')")).toMatchObject({ ok: true });
        const apply = (column: string, from: string, to: string) => connection.execute({ operation: 'edits.apply', target,
            relation: { schema: 'public', name: 'nocase_items' }, changes: [{ kind: 'update', key: [{ column: 'id', value: { type: 'integer', value: '1' } }],
                original: [{ column, value: { type: 'text', value: from } }], values: [{ column, value: { kind: 'value', cell: { type: 'text', value: to } } }] }] });
        try {
            expect(await apply('label', 'alice', 'Bob')).toMatchObject({ ok: false, status: 'conflict', reason: 'row_changed' });
            expect(await apply('label', 'ALICE', 'Bob')).toMatchObject({ ok: true, updated: '1' });
            expect(await apply('fixed', 'ab       ', 'cd')).toMatchObject({ ok: true, updated: '1' });
        } finally { await write('DROP TABLE nocase_items', 'DROP COLLATION nocase'); }
    });

    it('reports a dropped staged relation as a reload conflict', async () => {
        expect((await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
            { sql: 'CREATE TABLE dropped_fixture(id int PRIMARY KEY, note text)', parameters: [] },
            { sql: 'DROP TABLE dropped_fixture', parameters: [] },
        ] })).ok).toBe(true);
        expect(await connection.execute({ operation: 'edits.apply', target, relation: { schema: 'public', name: 'dropped_fixture' }, changes: [{ kind: 'update',
            key: [{ column: 'id', value: { type: 'integer', value: '1' } }], original: [{ column: 'note', value: { type: 'null' } }],
            values: [{ column: 'note', value: { kind: 'value', cell: { type: 'text', value: 'new' } } }],
        }] })).toMatchObject({ ok: false, status: 'conflict', code: 'database_edit_conflict', reason: 'relation_changed', changeIndex: 0 });
    });

    it('compares JSON and native values without equality operators through their exact original text', async () => {
        expect((await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
            { sql: 'CREATE TABLE compare_fixture(id int PRIMARY KEY, doc json, markup xml)', parameters: [] },
            { sql: `INSERT INTO compare_fixture VALUES(1,'{"large":9223372036854775807}','<old/>')`, parameters: [] },
        ] })).ok).toBe(true);
        expect(await connection.execute({ operation: 'edits.apply', target, relation: { schema: 'public', name: 'compare_fixture' }, changes: [{ kind: 'update',
            key: [{ column: 'id', value: { type: 'integer', value: '1' } }],
            original: [{ column: 'doc', value: { type: 'json', value: '{"large":9223372036854775807}' } }, { column: 'markup', value: { type: 'text', value: '<old/>' } }],
            values: [{ column: 'doc', value: { kind: 'value', cell: { type: 'json', value: 'null' } } }, { column: 'markup', value: { kind: 'value', cell: { type: 'text', value: '<new/>' } } }],
        }] })).toMatchObject({ ok: true, status: 'committed', updated: '1' });
    });

    it('pages NULL sort values and composite keys with mixed directions without repeating rows', async () => {
        expect((await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
            { sql: 'CREATE TABLE sort_fixture(a int,b int,n int,PRIMARY KEY(a,b))', parameters: [] },
            { sql: 'INSERT INTO sort_fixture VALUES(1,1,NULL),(1,2,NULL),(2,1,0),(2,2,0),(3,1,1)', parameters: [] },
        ] })).ok).toBe(true);
        const input = { operation: 'rows.read', target, relation: { schema: 'public', name: 'sort_fixture' }, columns: ['a', 'b'], order: [{ column: 'n', direction: 'asc', nulls: 'first' }, { column: 'b', direction: 'desc' }], page: { rows: 2 } } as const;
        const ids: string[] = [];
        let continuation: DatabaseRowsContinuationV1 | undefined;
        do {
            const result = await connection.execute({ ...input, columns: [...input.columns], order: [...input.order], page: { rows: 2, ...(continuation ? { continuation } : {}) } });
            if (!result.ok || result.operation !== 'rows.read') throw new Error('Expected a typed page');
            ids.push(...result.result.rows.map(row => row.cells.slice(0, 2).map(cell => cell.type === 'integer' ? cell.value : '?').join(':')));
            const next = result.result.completeness.complete ? undefined : result.result.completeness.continuation;
            if (next && next.kind !== 'keyset') throw new Error('Expected a composite keyset');
            if (next) expect(next.values).toEqual(expect.arrayContaining([{ column: 'n', value: expect.objectContaining({ type: expect.any(String) }) }]));
            continuation = next;
        } while (continuation);
        expect(ids).toEqual(['1:2', '1:1', '2:2', '2:1', '3:1']);
    });

    it('establishes the shared lexer string mode even when connection options start with legacy strings', async () => {
        const address = new URL(databaseUrl);
        address.searchParams.set('options', '-c standard_conforming_strings=off');
        const demand = await openPostgresqlConnection(address.toString());
        try {
            expect(await demand.execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: 'SHOW standard_conforming_strings', parameters: [] } })).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: 'on' }] }] }] });
        } finally { await demand.close(); }
    });

    it('reports an unknown write outcome when cancellation reaches the real COMMIT boundary', async () => {
        expect((await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
            { sql: 'CREATE TABLE commit_fixture(id int PRIMARY KEY)', parameters: [] },
            { sql: 'CREATE FUNCTION commit_fixture_wait() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(60); RETURN NEW; END $$', parameters: [] },
            { sql: 'CREATE CONSTRAINT TRIGGER commit_fixture_wait AFTER INSERT ON commit_fixture DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION commit_fixture_wait()', parameters: [] },
        ] })).ok).toBe(true);
        const demand = await openPostgresqlConnection(databaseUrl);
        const controller = new AbortController();
        try {
            const backend = await demand.execute({ operation: 'statement.run', target, mode: 'read',
                statement: { sql: 'SELECT pg_catalog.pg_backend_pid()', parameters: [] } });
            if (!backend.ok || backend.operation !== 'statement.run') throw new Error('Could not identify the fixture backend');
            const pid = backend.results[0]?.rows[0]?.cells[0];
            if (pid?.type !== 'integer') throw new Error('Expected an integer backend PID');
            const active = demand.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [{ sql: 'INSERT INTO commit_fixture VALUES(1)', parameters: [] }] }, controller.signal);
            for (;;) {
                const observed = await connection.execute({ operation: 'statement.run', target, mode: 'read', statement: {
                    sql: "SELECT count(*)::int FROM pg_stat_activity WHERE pid=$1 AND query='COMMIT' AND state='active'", parameters: [pid],
                } });
                if (!observed.ok || observed.operation !== 'statement.run') throw new Error('Could not observe the fixture COMMIT');
                const cell = observed.results[0]?.rows[0]?.cells[0];
                if (cell?.type === 'integer' && cell.value === '1') break;
            }
            controller.abort();
            expect(await active).toMatchObject({ ok: false, status: 'outcome_unknown', code: 'database_outcome_unknown', cause: { code: '57014' } });
        } finally { controller.abort(); await demand.close(); }
    });

    it.each(['signal', 'close'] as const)('cancels the real active backend query on %s and disposes the demand', async method => {
        const observer = await openPostgresqlConnection(databaseUrl);
        const demand = await openPostgresqlConnection(databaseUrl);
        const controller = new AbortController();
        const statement = { sql: "SELECT pg_sleep(60) /* dbw-cancel-target */", parameters: [] };
        const active = demand.execute({ operation: 'statement.run', target, mode: 'read', statement }, controller.signal);
        const observe = async () => {
            const result = await observer.execute({ operation: 'statement.run', target, mode: 'read', statement: {
                sql: "SELECT count(*)::int FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND query LIKE '%dbw-cancel-target%' AND state='active'", parameters: [],
            } });
            if (!result.ok || result.operation !== 'statement.run') throw new Error('Could not observe fixture query');
            const cell = result.results[0]!.rows[0]!.cells[0]!;
            if (cell.type !== 'integer') throw new Error('Could not read the backend count');
            return cell.value;
        };
        try {
            while (await observe() === '0') { /* Await the real backend boundary, not elapsed time. */ }
            if (method === 'signal') controller.abort(); else await demand.close();
            expect(await active).toMatchObject({ ok: false, status: 'cancelled', code: 'database_cancelled' });
            expect(await observe()).toBe('0');
            expect(await demand.execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT 1', parameters: [] } })).toMatchObject({ ok: false, code: 'database_connection_unavailable' });
        } finally { controller.abort(); await demand.close(); await observer.close(); }
    });
});
