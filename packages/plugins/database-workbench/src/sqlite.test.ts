import { createHook } from 'node:async_hooks';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Worker } from 'node:worker_threads';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import type { DatabaseCellReadInputV1, DatabaseOperationInputV1, DatabaseStatementV1, DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import { DatabaseOperationResultV1Schema, DatabaseTargetV1Schema } from '@happier-dev/plugin-sdk/database';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { openSqliteConnection, type SqliteConnection } from './sqlite.js';

const target: DatabaseTargetV1 = DatabaseTargetV1Schema.parse({ kind: 'worktree', accountId: 'a', installationId: 'i', projectKey: 'p',
    workspace: { serverId: 's', workspaceId: 'w', machineId: 'm', rootPath: '/work' }, source: { kind: 'sqlite_file', path: 'fixture.sqlite' } });
const relation = { schema: 'main', name: 'records' };
const value = (text: string) => ({ kind: 'value' as const, cell: { type: 'text' as const, value: text } });
const cell = (column: string, text: string) => ({ column, value: { type: 'text' as const, value: text } });
const dirs: string[] = []; const connections: SqliteConnection[] = [];
const measurements: Array<{ operation: string; elapsedMs: number }> = [];
afterAll(() => {
    const operations = [...new Set(measurements.map(item => item.operation))];
    console.info('SQLite caller-thread fixture observations', { node: process.version, rows: 4, columns: 8,
        operations: operations.map(operation => { const values = measurements.filter(item => item.operation === operation).map(item => item.elapsedMs); return { operation, samples: values.length, maxMs: Math.max(...values) }; }) });
});
afterEach(async () => { await Promise.all(connections.splice(0).map(connection => connection.close())); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
async function fixture(readOnly = false, encoding?: 'UTF-16le' | 'UTF-16be') {
    const dir = mkdtempSync(join(tmpdir(), 'happier-workbench-sqlite-')); dirs.push(dir);
    const path = join(dir, 'fixture.sqlite'); const db = openSqliteDatabaseSync(path);
    if (encoding) db.exec(`PRAGMA encoding='${encoding}'`);
    db.exec(`CREATE TABLE parent (id INTEGER PRIMARY KEY);
        CREATE TABLE records (id INTEGER PRIMARY KEY, label TEXT DEFAULT 'default', bucket TEXT, amount INTEGER, payload JSON, bytes BLOB, derived TEXT GENERATED ALWAYS AS (upper(label)) VIRTUAL, parent_id INTEGER REFERENCES parent(id));
        CREATE INDEX records_label ON records(label DESC) WHERE label IS NOT NULL;
        CREATE TABLE keyless (label TEXT DEFAULT 'default');
        CREATE VIEW visible AS SELECT id,label FROM records;
        INSERT INTO records(id,label,bucket,amount,payload,bytes) VALUES (1,'',NULL,9223372036854775807,'null',x'00ff'), (2,'two','a',2,'{"n":9223372036854775807}',x''), (3,'three','a',3,NULL,NULL), (4,'four',NULL,4,NULL,NULL);`);
    db.close(); const connection = await openSqliteConnection(path, { readOnly }); connections.push(connection);
    const execute = async (input: DatabaseOperationInputV1) => { const started = performance.now(); const pending = connection.execute(input); measurements.push({ operation: input.operation, elapsedMs: performance.now() - started }); const result = await pending; expect(DatabaseOperationResultV1Schema.safeParse(result).success).toBe(true); return result; };
    return { connection, execute, path, dir };
}
describe('SQLite selected-file operations', () => {
    it.each([1, 4])('follows statement pages with an oversized cell at row %i', async oversizedId => {
        const { execute } = await fixture(true);
        const input = {
            operation: 'statement.run', target, mode: 'read',
            statement: {
                sql: "SELECT id, CASE WHEN id = ? THEN printf('%0*d', ?, 0) ELSE label END AS body FROM records ORDER BY id",
                parameters: [{ type: 'integer', value: String(oversizedId) },
                    { type: 'integer', value: String(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES + 1_000) }],
            },
            demand: { rows: 1 },
        } satisfies DatabaseOperationInputV1;
        let demand: NonNullable<Extract<DatabaseOperationInputV1, { operation: 'statement.run'; mode: 'read' }>['demand']> = input.demand;
        const ids: string[] = [];
        let cellBytes = 0;
        for (let page = 0; ; page++) {
            expect(page).toBeLessThan(5);
            const result = await execute({ ...input, demand });
            if (!result.ok || result.operation !== 'statement.run') throw new Error('Expected statement result');
            const statement = result.results.at(-1)!;
            expect(statement.rows.length).toBeGreaterThan(0);
            for (const row of statement.rows) {
                if (demand.window?.kind !== 'cell') {
                    const id = row.cells[0];
                    if (id?.type !== 'integer') throw new Error('Expected a row id');
                    ids.push(id.value);
                }
                const body = row.cells.at(-1);
                if (body?.type === 'partial') {
                    expect(body.range.offset).toBe(cellBytes);
                    cellBytes += body.range.length;
                }
            }
            const next = statement.completeness.complete ? undefined : statement.completeness.continuation;
            if (next?.kind !== 'rerun') break;
            demand = next.demand;
        }
        expect(cellBytes).toBe(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES + 1_000);
        expect(ids).toEqual(['1', '2', '3', '4']);
    });
    it.each(['UTF-16le', 'UTF-16be'] as const)('reads chained UTF-8 ranges from a %s database', async encoding => {
        const { execute, path } = await fixture(true, encoding);
        const db = openSqliteDatabaseSync(path);
        try {
            db.exec(`UPDATE records SET label=char(233,128512,0,65279,90) WHERE id=1;
                UPDATE records SET label=char(65279,233) WHERE id=2;`);
            expect(db.prepare('SELECT length(CAST(label AS BLOB)) FROM records WHERE id=1').values()).toEqual([[12n]]);
        }
        finally { db.close(); }
        const input = { operation: 'cell.read', target, relation, column: 'label',
            key: [{ column: 'id', value: { type: 'integer', value: '1' } }] } satisfies Omit<DatabaseCellReadInputV1, 'range'>;
        let range = { unit: 'utf8_bytes' as const, offset: 0, length: 4 };
        for (const [segment, nextOffset] of [['é', 2], ['😀', 6], ['\0\uFEFF', 10]] as const) {
            const result = await execute({ ...input, range });
            expect(result).toMatchObject({ ok: true, operation: 'cell.read',
                value: { type: 'partial', valueType: 'text', value: segment, range: { offset: range.offset, total: 11 } },
                completeness: { complete: false, continuation: { kind: 'cell', range: { offset: nextOffset } } } });
            if (!result.ok || result.operation !== 'cell.read' || result.completeness.complete
                || result.completeness.continuation?.kind !== 'cell') throw new Error('Expected a cell continuation');
            range = { unit: 'utf8_bytes', offset: result.completeness.continuation.range.offset, length: result.completeness.continuation.range.length };
        }
        expect(await execute({ ...input, range })).toMatchObject({ ok: true,
            value: { type: 'partial', value: 'Z', range: { offset: 10, length: 1, total: 11 } },
            completeness: { complete: false, reason: 'page' } });
        expect(await execute({ ...input, range: { offset: 0, length: 11, unit: 'utf8_bytes' } })).toMatchObject({
            ok: true, value: { type: 'text', value: 'é😀\0\uFEFFZ' }, completeness: { complete: true } });
        expect(await execute({ ...input, key: [{ column: 'id', value: { type: 'integer', value: '2' } }],
            range: { offset: 0, length: 5, unit: 'utf8_bytes' } })).toMatchObject({
            ok: true, value: { type: 'text', value: '\uFEFFé' }, completeness: { complete: true } });
        expect(await execute({ ...input, column: 'bytes', range: { offset: 1, length: 1, unit: 'bytes' } })).toMatchObject({
            ok: true, value: { type: 'partial', valueType: 'binary', value: '/w==', range: { offset: 1, length: 1, total: 2 } } });
    });
    it('uses one native worker for all operations on a held connection and exits on close', async () => {
        let spawns = 0;
        const hook = createHook({ init(_id, type) { if (type === 'WORKER') spawns++; } }).enable();
        try {
            const { connection, execute } = await fixture();
            const read = { operation: 'statement.run', target, mode: 'read',
                statement: { sql: 'SELECT count(*) FROM records', parameters: [] } } satisfies DatabaseOperationInputV1;
            for (let index = 0; index < 5; index++) {
                expect(await execute(read)).toMatchObject({ ok: true });
            }
            await connection.close();
            await expect(connection.execute(read)).resolves.toMatchObject({ code: 'database_connection_unavailable' });
            expect(spawns).toBe(1);
        } finally {
            hook.disable();
        }
    });
    it('pages schema and relation summaries without hiding valid sqlite-prefixed user tables', async () => {
        const { execute, path } = await fixture(true);
        const db = openSqliteDatabaseSync(path); db.exec('CREATE TABLE sqlitex (id INTEGER)'); db.close();
        expect(await execute({ operation: 'schemas.list', target, page: { rows: 2 } })).toMatchObject({ ok: true, schemas: [{ name: 'main' }], completeness: { complete: true } });
        expect(await execute({ operation: 'relations.list', target, schema: 'main', search: 'sqlitex', page: { rows: 2 } })).toMatchObject({ ok: true, relations: [{ relation: { schema: 'main', name: 'sqlitex' }, kind: 'table' }], completeness: { complete: true } });
        expect(await execute({ operation: 'relations.list', target, schema: 'main', page: { rows: 1 } })).toMatchObject({ ok: true, relations: [{ relation: { name: 'keyless' } }], completeness: { complete: false, continuation: { kind: 'catalog', after: { schema: 'main', name: 'keyless' } } } });
    });
    it('searches all visible schemas and reads exact names before paging', async () => {
        const { execute, path } = await fixture(true);
        const db = openSqliteDatabaseSync(path);
        db.exec('CREATE TABLE "ReCoRdS_archive" (id INTEGER)');
        db.close();
        const search = { operation: 'relations.list', target, search: 'RECORDS' } as const;
        const first = await execute({ ...search, page: { rows: 1 } });
        expect(first).toMatchObject({ ok: true, relations: [{ relation: { schema: 'main', name: 'ReCoRdS_archive' } }],
            completeness: { complete: false, continuation: { search: 'RECORDS', after: { schema: 'main', name: 'ReCoRdS_archive' } } } });
        expect(await execute({ ...search, page: { rows: 1, after: { schema: 'main', name: 'ReCoRdS_archive' } } })).toMatchObject({
            ok: true, relations: [{ relation: { schema: 'main', name: 'records' } }], completeness: { complete: true },
        });
        expect(await execute({ operation: 'relations.list', target, schema: 'main', exactName: 'records', page: { rows: 1 } })).toMatchObject({
            ok: true, relations: [{ relation }], completeness: { complete: true },
        });
    });
    it('preserves native metadata, duplicate labels, NULL/empty/JSON and bigint values through the real SDK', async () => {
        const { execute } = await fixture(true);
        const result = await execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT amount AS same,label AS same,bucket,payload,bytes FROM records WHERE id=?', parameters: [{ type: 'integer', value: '1' }] } });
        expect(result).toMatchObject({ ok: true, results: [{ columns: [{ name: 'same', nativeType: 'INTEGER' }, { name: 'same', nativeType: 'TEXT' }, {}, { nativeType: 'JSON' }, {}], rows: [{ cells: [{ type: 'integer', value: '9223372036854775807' }, { type: 'text', value: '' }, { type: 'null' }, { type: 'json', value: 'null' }, { type: 'binary', value: 'AP8=' }] }] }] });
        expect(await execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT id,label FROM records WHERE 0', parameters: [] } })).toMatchObject({ ok: true, results: [{ columns: [{ name: 'id', nativeType: 'INTEGER' }, { name: 'label', nativeType: 'TEXT' }], rows: [] }] });
        expect(await execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT amount AS same,bytes AS same FROM records WHERE id=1', parameters: [] },
            demand: { rows: 1, window: { kind: 'cell', row: 0, column: 1, range: { unit: 'bytes', offset: 1, length: 1 } } } })).toMatchObject({ ok: true, results: [{
            columns: [{ name: 'same', nativeType: 'BLOB' }], rows: [{ cells: [{ type: 'partial', valueType: 'binary', value: '/w==', range: { unit: 'bytes', offset: 1, length: 1, total: 2 } }] }],
            completeness: { complete: false },
        }] });
    });
    it('binds named, numbered and anonymous parameters in native index order', async () => {
        const { execute } = await fixture(true);
        const one = { type: 'text', value: 'one' } as const;
        const three = { type: 'text', value: 'three' } as const;
        const four = { type: 'integer', value: '9007199254740993' } as const;
        const five = { type: 'text', value: '' } as const;
        const six = { type: 'binary', encoding: 'base64', value: 'AQI=' } as const;
        expect(await execute({ operation: 'statement.run', target, mode: 'read', statement: {
            sql: 'SELECT ?2, ?1, ?', parameters: [one, four, { type: 'null' }],
        } })).toMatchObject({ ok: true, results: [{ rows: [{ cells: [four, one, { type: 'null' }] }] }] });
        expect(await execute({ operation: 'statement.run', target, mode: 'read', statement: {
            sql: 'SELECT ?3, :same, @same, ?, :same AS repeated, ?1, ?4',
            parameters: [one, { type: 'null' }, three, four, five, six],
        } })).toMatchObject({ ok: true, results: [{
            columns: ['?3', ':same', '@same', '?', 'repeated', '?1', '?4'].map(name => ({ name })),
            rows: [{ cells: [three, four, five, six, four, one, four] }],
        }] });
    });
    it('reads native statistics with held file capabilities and typed unavailable groups', async () => {
        const { connection, execute, path } = await fixture(true);
        const indexFixture = openSqliteDatabaseSync(path);
        try {
            indexFixture.exec(`
                CREATE TABLE stat_keys (tenant TEXT, id INTEGER, PRIMARY KEY (tenant, id));
                CREATE INDEX stat_keys_tenant ON stat_keys (tenant);
            `);
        } finally {
            indexFixture.close();
        }
        expect(await execute({ operation: 'statement.run', target, mode: 'read', statement: {
            sql: 'SELECT 1 AS control', parameters: [],
        } })).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'integer', value: '1' }] }] }] });
        const facts = await execute({ operation: 'statement.run', target, mode: 'read', statement: {
            sql: "SELECT file,EXISTS(SELECT 1 FROM pragma_module_list WHERE name='dbstat') FROM pragma_database_list WHERE name='main'", parameters: [],
        } });
        if (!facts.ok || facts.operation !== 'statement.run') throw new Error('Missing native file facts');
        const filename = facts.results[0]?.rows[0]?.cells[0];
        const capability = facts.results[0]?.rows[0]?.cells[1];
        if (filename?.type !== 'text' || capability?.type !== 'integer') throw new Error('Invalid native file facts');
        const dbstat = capability.value === '1';
        const tablesInput = { operation: 'stats.read', target, request: { kind: 'stats.read', group: 'tables', selection: { relation } } } as const;
        const tables = await execute(tablesInput);
        expect(tables).toMatchObject({ ok: true, operation: 'stats.read', observation: {
            status: 'available', group: 'tables', engineId: 'sqlite', scope: { database: filename.value, relation },
            data: [{ relation }], coverage: dbstat ? { status: 'complete' } : { status: 'partial', reasons: ['dbstat_unavailable'] },
        } });
        const size = await execute({ operation: 'stats.read', target, request: { kind: 'stats.read', group: 'size', selection: {} } });
        expect(size).toMatchObject({ ok: true, operation: 'stats.read', observation: {
            status: 'available', group: 'size', scope: { database: filename.value },
            data: { measurement: 'page_allocation', bytes: expect.stringMatching(/^\d+$/u) },
        } });
        const indexes = await execute({ operation: 'stats.read', target, request: {
            kind: 'stats.read', group: 'indexes', selection: { relation: { schema: 'main', name: 'stat_keys' } },
        } });
        expect(indexes).toMatchObject({ ok: true, operation: 'stats.read', observation: {
            status: 'available', data: expect.arrayContaining([
                expect.objectContaining({ columns: ['tenant', 'id'], primary: true, unique: true, constraint: true }),
                expect.objectContaining({ name: 'stat_keys_tenant', primary: false, unique: false, constraint: false }),
            ]),
        } });
        if (!tables.ok || tables.operation !== 'stats.read' || !size.ok || size.operation !== 'stats.read') throw new Error('Missing native statistics');
        expect(size.observation.intervalBasis.databaseIdentity).toEqual(tables.observation.intervalBasis.databaseIdentity);
        expect(size.observation.intervalBasis.bindingKey).toEqual(tables.observation.intervalBasis.bindingKey);
        expect(size.observation.intervalBasis.selectionKey).not.toEqual(tables.observation.intervalBasis.selectionKey);
        expect(await execute(tablesInput)).toMatchObject({ ok: true, operation: 'stats.read', observation: { intervalBasis: tables.observation.intervalBasis } });
        expect(await execute({ operation: 'stats.read', target, request: { kind: 'stats.read', group: 'size', selection: { relation } } })).toMatchObject({ ok: true, operation: 'stats.read', observation: dbstat
            ? { status: 'available', group: 'size', data: { measurement: 'page_allocation', bytes: expect.stringMatching(/^\d+$/u) } }
            : { status: 'unavailable', group: 'size', reason: 'dbstat_unavailable' } });
        expect(await execute({ operation: 'stats.read', target, request: { kind: 'stats.read', group: 'statements', selection: { page: { rows: 2 }, order: 'calls' } } })).toMatchObject({ ok: true, operation: 'stats.read', observation: {
            status: 'unavailable', group: 'statements', reason: 'unsupported_group',
        } });
        const cancelled = new AbortController(); cancelled.abort();
        expect(await connection.execute(tablesInput, cancelled.signal)).toMatchObject({ ok: false, status: 'cancelled', code: 'database_cancelled' });
    });
    it('opens the same SQLite relation from a differently cased foreign key and the directory', async () => {
        const { execute, path } = await fixture(true);
        const db = openSqliteDatabaseSync(path);
        try {
            db.exec(`CREATE TABLE "ParentItem" (id INTEGER PRIMARY KEY);
                INSERT INTO "ParentItem" VALUES (42);
                CREATE TABLE child_item (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parentitem(id),
                    missing_id INTEGER REFERENCES unresolved_parent(id))`);
        } finally { db.close(); }
        const structure = await execute({ operation: 'relation.structure', target, relation: { schema: 'main', name: 'child_item' } });
        const directory = await execute({ operation: 'relations.list', target, schema: 'main', search: 'parentitem', page: { rows: 1 } });
        if (!structure.ok || structure.operation !== 'relation.structure' || !directory.ok || directory.operation !== 'relations.list') {
            throw new Error('Expected the child structure and parent directory entry');
        }
        const linked = structure.structure.foreignKeys.find(key => key.columns.includes('parent_id'))?.target;
        const listed = directory.relations[0]?.relation;
        if (!linked || !listed) throw new Error('Expected both parent links');
        for (const parent of [listed, linked]) {
            expect(await execute({ operation: 'relation.structure', target, relation: parent })).toMatchObject({
                ok: true, structure: { primaryKey: ['id'], incomingForeignKeys: [{ source: { schema: 'main', name: 'child_item' } }] },
            });
            expect(await execute({ operation: 'rows.read', target, relation: parent, columns: [], order: [], page: { rows: 1 } }))
                .toMatchObject({ ok: true, result: { rows: [{ cells: [{ type: 'integer', value: '42' }] }] } });
        }
        expect(linked).toEqual(listed);
        expect(structure.structure.foreignKeys.find(key => key.columns.includes('missing_id'))?.target)
            .toEqual({ schema: 'main', name: 'unresolved_parent' });
    });
    it('returns selected structure and binds filters; pages mixed NULL order with a composite continuation', async () => {
        const { execute } = await fixture(true);
        expect(await execute({ operation: 'relation.structure', target, relation })).toMatchObject({ ok: true, structure: { primaryKey: ['id'], columns: expect.arrayContaining([expect.objectContaining({ name: 'id', nullable: false }), { name: 'derived', nativeType: 'TEXT', semanticType: 'text', nullable: true, generated: true, defaultExpression: null }]), indexes: [expect.objectContaining({ name: 'records_label', columns: [{ kind: 'column', column: 'label', direction: 'desc' }] })], foreignKeys: [{ columns: ['parent_id'], target: { schema: 'main', name: 'parent' }, targetColumns: ['id'], name: expect.any(String) }] } });
        const input = { operation: 'rows.read' as const, target, relation, columns: ['id', 'label'], filter: { kind: 'comparison' as const, column: 'id', operator: 'gte' as const, value: { type: 'integer' as const, value: '1' } }, order: [{ column: 'bucket', direction: 'asc' as const, nulls: 'first' as const }], page: { rows: 2 } };
        const first = DatabaseOperationResultV1Schema.parse(await execute(input));
        expect(first).toMatchObject({ ok: true, result: { rows: [{ cells: [{ value: '1' }, { value: '' }] }, { cells: [{ value: '4' }, { value: 'four' }] }], completeness: { complete: false, continuation: { kind: 'keyset' } } } });
        if (!first.ok || first.operation !== 'rows.read' || first.result.completeness.complete || first.result.completeness.continuation?.kind !== 'keyset') throw new Error('Missing keyset');
        expect(await execute({ ...input, page: { rows: 2, continuation: first.result.completeness.continuation } })).toMatchObject({ ok: true, result: { rows: [{ cells: [{ value: '2' }, { value: 'two' }] }, { cells: [{ value: '3' }, { value: 'three' }] }], completeness: { complete: true } } });
        expect(await execute({ ...input, filter: { kind: 'comparison', column: 'label', operator: 'eq', value: { type: 'text', value: "' OR 1=1 --" } } })).toMatchObject({ ok: true, result: { rows: [] } });
    });
    it('delivers each projected value once plus the editable row key', async () => {
        const { execute } = await fixture();
        const input = { operation: 'rows.read' as const, target, relation, columns: ['id', 'label'],
            order: [{ column: 'bucket', direction: 'asc' as const, nulls: 'first' as const }], page: { rows: 1 } };
        const result = await execute(input);
        if (!result.ok || result.operation !== 'rows.read') throw new Error('Missing projected row page');
        const [row] = result.result.rows;
        expect(Buffer.byteLength(JSON.stringify(row))).toBe(145);
        expect(result.result.completeness).toMatchObject({ complete: false, continuation: {
            kind: 'keyset', values: [{ column: 'bucket', value: { type: 'null' } }, { column: 'id', value: { type: 'integer', value: '1' } }],
        } });
    });
    it('resumes envelope-truncated projected rows in hidden sort order without losing or repeating rows', async () => {
        const { execute, path } = await fixture();
        const db = openSqliteDatabaseSync(path);
        try {
            db.exec('CREATE TABLE projected_page (id INTEGER PRIMARY KEY, payload TEXT, rank INTEGER NOT NULL)');
            // Two projected rows cross the real Action envelope while one complete row fits.
            const payload = 'x'.repeat(Math.floor(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES / 2));
            const insert = db.prepare('INSERT INTO projected_page VALUES (?,?,?)');
            insert.run(1, payload, 30); insert.run(2, payload, 10); insert.run(3, payload, 20);
        } finally { db.close(); }
        const input = { operation: 'rows.read' as const, target, relation: { schema: 'main', name: 'projected_page' },
            columns: ['id', 'payload'], order: [{ column: 'rank', direction: 'asc' as const }], page: { rows: 3 } };
        let page: Extract<DatabaseOperationInputV1, { operation: 'rows.read' }>['page'] = input.page;
        for (const [position, expectedId] of ['2', '3', '1'].entries()) {
            const result = await execute({ ...input, page });
            if (!result.ok || result.operation !== 'rows.read') throw new Error('Missing projected row page');
            expect(result.result.columns.map(column => column.name)).toEqual(['id', 'payload']);
            expect(result.result.rows.map(row => row.cells[0])).toEqual([{ type: 'integer', value: expectedId }]);
            if (position === 2) { expect(result.result.completeness).toEqual({ complete: true }); continue; }
            expect(result.result.completeness).toMatchObject({ complete: false, reason: 'response_envelope', continuation: {
                kind: 'keyset', values: expect.arrayContaining([{ column: 'rank', value: { type: 'integer', value: String((position + 1) * 10) } }]),
            } });
            if (result.result.completeness.complete || result.result.completeness.continuation?.kind !== 'keyset') throw new Error('Missing envelope continuation');
            page = { rows: 3, continuation: result.result.completeness.continuation };
        }
        if (page.continuation?.kind !== 'keyset') throw new Error('Missing forward keyset binding');
        const backward = await execute({ ...input, page: { rows: 3, continuation: {
            kind: 'keyset', direction: 'backward', binding: page.continuation.binding,
            values: [{ column: 'rank', value: { type: 'integer', value: '30' } }, { column: 'id', value: { type: 'integer', value: '1' } }],
        } } });
        expect(backward).toMatchObject({ ok: true, result: {
            rows: [{ cells: [{ type: 'integer', value: '3' }, { type: 'text' }] }],
            completeness: { complete: false, reason: 'response_envelope', continuation: {
                kind: 'keyset', direction: 'backward', values: [{ column: 'rank', value: { type: 'integer', value: '20' } },
                    { column: 'id', value: { type: 'integer', value: '3' } }],
            } },
        } });
    });
    it.each([
        { keyColumns: 'name COLLATE BINARY', storage: '' },
        { keyColumns: 'name COLLATE NOCASE, name COLLATE BINARY', storage: ' WITHOUT ROWID' },
    ])('pages and looks up SQLite row identities with primary key $keyColumns', async ({ keyColumns, storage }) => {
        const { execute, path } = await fixture();
        const collated = { schema: 'main', name: 'collated_keys' };
        const writer = openSqliteDatabaseSync(path);
        try {
            writer.exec(`CREATE TABLE collated_keys (name TEXT COLLATE NOCASE NOT NULL, payload TEXT, note TEXT,
                PRIMARY KEY (${keyColumns}))${storage};
                INSERT INTO collated_keys VALUES ('a','lower','other'),('A','upper','shown'),('Z','last','later');`);
            const browse = { operation: 'rows.read', target, relation: collated, columns: ['name', 'payload'],
                order: [{ column: 'name', direction: 'asc' }], page: { rows: 1 } } satisfies DatabaseOperationInputV1;
            const first = await execute(browse);
            if (!first.ok || first.operation !== 'rows.read' || first.result.completeness.complete
                || first.result.completeness.continuation?.kind !== 'keyset') throw new Error('Expected the first keyed page');
            const selected = first.result.rows[0];
            if (!selected?.identity) throw new Error('Expected the selected row identity');
            expect.soft(selected.cells).toEqual([{ type: 'text', value: 'A' }, { type: 'text', value: 'upper' }]);
            const second = await execute({ ...browse, page: { rows: 2, continuation: first.result.completeness.continuation } });
            expect.soft(second).toMatchObject({ ok: true, result: {
                rows: [{ cells: [{ value: 'a' }, { value: 'lower' }] }, { cells: [{ value: 'Z' }, { value: 'last' }] }],
                completeness: { complete: true },
            } });

            const key = selected.identity.key;
            expect.soft(await execute({ operation: 'cell.read', target, relation: collated, column: 'payload', key,
                range: { offset: 1, length: 3, unit: 'utf8_bytes' } })).toMatchObject({
                ok: true, value: { type: 'partial', valueType: 'text', value: 'ppe' },
            });
            const update = { kind: 'update' as const, key, original: [cell('note', 'shown')],
                values: [{ column: 'note', value: value('changed') }] };
            expect.soft(await execute({ operation: 'edits.apply', target, relation: collated,
                changes: [{ ...update, original: [cell('note', 'other')] }] })).toMatchObject({
                status: 'conflict', code: 'database_edit_conflict', reason: 'row_changed',
            });
            expect.soft(await execute({ operation: 'edits.apply', target, relation: collated, changes: [update] })).toMatchObject({ ok: true, updated: '1' });
            expect.soft(writer.prepare('SELECT name,note FROM collated_keys ORDER BY name COLLATE BINARY').values())
                .toEqual([['A', 'changed'], ['Z', 'later'], ['a', 'other']]);
            expect.soft(await execute({ operation: 'edits.apply', target, relation: collated,
                changes: [{ kind: 'delete', key }] })).toMatchObject({ ok: true, deleted: '1' });
            expect.soft(await execute({ operation: 'edits.apply', target, relation: collated,
                changes: [{ ...update, original: [cell('note', 'stale')] }] })).toMatchObject({
                status: 'conflict', code: 'database_edit_conflict', reason: 'row_missing',
            });
        } finally { writer.close(); }
    });

    it.each([
        { beforeType: 'integer', afterType: 'real' },
        { beforeType: 'real', afterType: 'integer' },
    ] as const)('rejects SQLite $beforeType to $afterType storage drift at the same value', async ({ beforeType, afterType }) => {
        const { execute, path } = await fixture();
        const numeric = { schema: 'main', name: 'dynamic_numeric' };
        const writer = openSqliteDatabaseSync(path);
        try {
            writer.exec(`CREATE TABLE dynamic_numeric (id INTEGER PRIMARY KEY, amount);
                INSERT INTO dynamic_numeric VALUES (1, CAST(7 AS ${beforeType}));`);
            const loaded = await execute({ operation: 'rows.read', target, relation: numeric, columns: ['amount'],
                order: [], page: { rows: 1 } });
            if (!loaded.ok || loaded.operation !== 'rows.read') throw new Error('Expected the native numeric row');
            const row = loaded.result.rows[0];
            const original = row?.cells[0];
            if (!row?.identity || (original?.type !== 'integer' && original?.type !== 'float')) {
                throw new Error('Expected a typed numeric cell with a row key');
            }
            expect(original.type).toBe(beforeType === 'real' ? 'float' : 'integer');
            const update = { kind: 'update' as const, key: row.identity.key, original: [{ column: 'amount', value: original }],
                values: [{ column: 'amount', value: value('replacement') }] };
            writer.exec(`UPDATE dynamic_numeric SET amount=CAST(7 AS ${afterType}) WHERE id=1`);
            expect(await execute({ operation: 'edits.apply', target, relation: numeric,
                changes: [{ kind: 'insert', values: [] }, update] })).toMatchObject({
                status: 'conflict', code: 'database_edit_conflict', changeIndex: 1, reason: 'row_changed',
            });
            expect(writer.prepare('SELECT id,typeof(amount) FROM dynamic_numeric').values()).toEqual([[1n, afterType]]);
            writer.exec(`UPDATE dynamic_numeric SET amount=CAST(7 AS ${beforeType}) WHERE id=1`);
            expect(await execute({ operation: 'edits.apply', target, relation: numeric, changes: [update] }))
                .toMatchObject({ ok: true, updated: '1' });
        } finally { writer.close(); }
    });

    it('preserves a concurrent same-byte BLOB and rolls back the Apply batch', async () => {
        const { execute, path } = await fixture();
        const loaded = await execute({ operation: 'rows.read', target, relation, columns: ['label'],
            order: [], page: { rows: 4 } });
        if (!loaded.ok || loaded.operation !== 'rows.read') throw new Error('Missing loaded rows');
        const original = loaded.result.rows[1]?.cells[0];
        expect(original).toEqual({ type: 'text', value: 'two' });
        if (original?.type !== 'text') throw new Error('Expected the loaded text cell');
        const key = [{ column: 'id', value: { type: 'integer' as const, value: '2' } }];
        const update = { kind: 'update' as const, key, original: [{ column: 'label', value: original }],
            values: [{ column: 'label', value: value('changed') }] };

        const writer = openSqliteDatabaseSync(path);
        try {
            writer.exec("UPDATE records SET label=CAST(label AS BLOB) WHERE id=2");
            const applied = await execute({ operation: 'edits.apply', target, relation,
                changes: [{ kind: 'insert', values: [{ column: 'label', value: value('rolled back') }] }, update] });
            expect(applied).toMatchObject({ ok: false, status: 'conflict', code: 'database_edit_conflict',
                changeIndex: 1, reason: 'row_changed' });
            expect(writer.prepare('SELECT typeof(label) AS storage, hex(label) AS bytes FROM records WHERE id=2').get())
                .toEqual({ storage: 'blob', bytes: '74776F' });
            expect(writer.prepare('SELECT count(*) AS total FROM records').get()).toEqual({ total: 4 });
            writer.exec("UPDATE records SET label=CAST(label AS TEXT) WHERE id=2");
            expect(await execute({ operation: 'edits.apply', target, relation, changes: [update] }))
                .toMatchObject({ ok: true, updated: '1' });
        } finally {
            writer.close();
        }
    });
    it.each([
        { indexed: 'lower(label)', constraint: 'apply_refusal_label_key' },
        { indexed: 'label', constraint: undefined },
    ])('identifies the refused Apply change for SQLite UNIQUE $indexed', async ({ indexed, constraint }) => {
        const { execute, path } = await fixture();
        const db = openSqliteDatabaseSync(path);
        try {
            db.exec(`CREATE TABLE apply_refusal (id INTEGER PRIMARY KEY, label TEXT);
                CREATE UNIQUE INDEX apply_refusal_label_key ON apply_refusal (${indexed});
                INSERT INTO apply_refusal VALUES (1, 'reserved');`);
        } finally { db.close(); }
        const insert = (id: string, label: string) => ({ kind: 'insert' as const, values: [
            { column: 'id', value: { kind: 'value' as const, cell: { type: 'integer' as const, value: id } } },
            { column: 'label', value: value(label) },
        ] });
        const result = await execute({ operation: 'edits.apply', target, relation: { schema: 'main', name: 'apply_refusal' },
            changes: [insert('2', 'roll back'), insert('3', 'reserved')] });
        expect(await execute({ operation: 'statement.run', target, mode: 'read',
            statement: { sql: 'SELECT id, label FROM apply_refusal', parameters: [] } })).toMatchObject({ ok: true, results: [{ rows: [
            { cells: [{ type: 'integer', value: '1' }, { type: 'text', value: 'reserved' }] },
        ] }] });
        expect(result, 'defect 5 native cause').toMatchObject({ ok: false, status: 'failed', code: 'database_engine_error',
            cause: { source: 'engine', statementIndex: 1, message: expect.stringContaining('UNIQUE constraint failed'),
                ...(constraint ? { constraint } : {}) } });
        expect(result).not.toHaveProperty('cause.message', expect.stringContaining('reserved'));
        if (!constraint) expect(result).not.toHaveProperty('cause.constraint');
    });

    it('refuses a write run with an unbound value and accepts an explicit null on retry', async () => {
        const { execute } = await fixture();
        const run = (parameters: DatabaseStatementV1['parameters']) => execute({
            operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
                { sql: 'UPDATE records SET label=?1 WHERE id=2', parameters: [{ type: 'text', value: 'changed' }] },
                { sql: 'UPDATE records SET label=?1 WHERE id=3', parameters },
            ],
        });
        const read = () => execute({ operation: 'statement.run', target, mode: 'read',
            statement: { sql: 'SELECT label FROM records WHERE id IN (2,3) ORDER BY id', parameters: [] } });

        const refused = await run([]);
        expect(await read()).toMatchObject({ ok: true, results: [{ rows: [
            { cells: [{ type: 'text', value: 'two' }] }, { cells: [{ type: 'text', value: 'three' }] },
        ] }] });
        expect(refused).toMatchObject({ ok: false, code: 'invalid_parameters', reason: 'missing_parameter_value' });
        expect(await execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
            { sql: 'DELETE FROM nonexistent_table', parameters: [] },
            { sql: 'UPDATE records SET label=?1 WHERE id=3', parameters: [] },
        ] })).toMatchObject({ ok: false, code: 'invalid_parameters', reason: 'missing_parameter_value' });
        expect(await run([{ type: 'null' }])).toMatchObject({ ok: true });
        expect(await read()).toMatchObject({ ok: true, results: [{ rows: [
            { cells: [{ type: 'text', value: 'changed' }] }, { cells: [{ type: 'null' }] },
        ] }] });
    });

    it('refuses an unbound read and accepts one empty string for a repeated slot', async () => {
        const { execute } = await fixture(true);
        const run = (parameters: DatabaseStatementV1['parameters']) => execute({
            operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT ?1, ?1', parameters },
        });
        expect(await run([])).toMatchObject({ ok: false, code: 'invalid_parameters' });
        expect(await run([{ type: 'text', value: '' }])).toMatchObject({ ok: true, results: [{ rows: [
            { cells: [{ type: 'text', value: '' }, { type: 'text', value: '' }] },
        ] }] });
    });

    it('applies changes atomically and rolls back earlier writes on optimistic conflicts and statement failures', async () => {
        const { execute } = await fixture();
        const key = [{ column: 'id', value: { type: 'integer' as const, value: '2' } }];
        expect(await execute({ operation: 'edits.apply', target, relation, changes: [{ kind: 'insert', values: [{ column: 'label', value: value('inserted') }] }, { kind: 'update', key, original: [cell('label', 'stale')], values: [{ column: 'label', value: value('changed') }] }] })).toMatchObject({ status: 'conflict', code: 'database_edit_conflict', changeIndex: 1 });
        expect(await execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: "SELECT count(*) AS count FROM records WHERE label='inserted'", parameters: [] } })).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ value: '0' }] }] }] });
        expect(await execute({ operation: 'edits.apply', target, relation, changes: [{ kind: 'update', key, original: [cell('label', 'two')], values: [{ column: 'label', value: value('changed') }] }, { kind: 'delete', key: [{ column: 'id', value: { type: 'integer', value: '3' } }] }] })).toMatchObject({ ok: true, updated: '1', deleted: '1' });
        expect(await execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [{ sql: "INSERT INTO keyless VALUES ('rolled back')", parameters: [] }, { sql: 'INSERT INTO missing VALUES (1)', parameters: [] }] })).toMatchObject({ ok: false, status: 'failed', cause: { source: 'engine', code: expect.any(String), statementIndex: 1 } });
        expect(await execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT * FROM keyless', parameters: [] } })).toMatchObject({ ok: true, results: [{ rows: [] }] });
        expect(await execute({ operation: 'edits.apply', target, relation, changes: [{ kind: 'insert', values: [{ column: 'parent_id', value: { kind: 'value', cell: { type: 'integer', value: '999' } } }] }] })).toMatchObject({ ok: false, status: 'failed', cause: { source: 'engine' } });
    });
    it('keeps views read-only and keyless tables insert-only, including DEFAULT and generated columns', async () => {
        const { execute } = await fixture();
        expect(await execute({ operation: 'edits.apply', target, relation: { schema: 'main', name: 'visible' }, changes: [{ kind: 'insert', values: [] }] })).toMatchObject({ ok: false, status: 'unavailable' });
        expect(await execute({ operation: 'edits.apply', target, relation: { schema: 'main', name: 'keyless' }, changes: [{ kind: 'insert', values: [{ column: 'label', value: { kind: 'default' } }] }] })).toMatchObject({ ok: true, inserted: '1' });
        expect(await execute({ operation: 'edits.apply', target, relation: { schema: 'main', name: 'keyless' }, changes: [{ kind: 'delete', key: [cell('label', 'default')] }] })).toMatchObject({ ok: false, status: 'unavailable' });
        expect(await execute({ operation: 'edits.apply', target, relation, changes: [{ kind: 'insert', values: [{ column: 'derived', value: value('bad') }] }] })).toMatchObject({ ok: false, code: 'invalid_action_input' });
    });
    it('edits and reads a row by a primary key declared without NOT NULL', async () => {
        const { execute, path } = await fixture();
        const people = { schema: 'main', name: 'people' };
        const writer = openSqliteDatabaseSync(path);
        try {
            writer.exec(`CREATE TABLE people (id TEXT PRIMARY KEY,label TEXT);
                INSERT INTO people VALUES ('a','first'),('b','second'),(NULL,'unkeyed');`);
            const key = [cell('id', 'a')];
            const read = await execute({ operation: 'rows.read', target, relation: people, columns: ['label'],
                order: [{ column: 'label', direction: 'asc' }], page: { rows: 1 } });
            expect(read).toMatchObject({ ok: true, result: { rows: [{ identity: { key } }],
                completeness: { continuation: { kind: 'offset' } } } });
            const unkeyed = await execute({ operation: 'rows.read', target, relation: people, columns: ['label'],
                filter: { kind: 'comparison', column: 'label', operator: 'eq', value: { type: 'text', value: 'unkeyed' } }, order: [], page: { rows: 2 } });
            if (!unkeyed.ok || unkeyed.operation !== 'rows.read') throw new Error('Missing unkeyed row');
            expect(unkeyed.result.rows).toEqual([{ cells: [{ type: 'text', value: 'unkeyed' }] }]);
            expect(await execute({ operation: 'cell.read', target, relation: people, key, column: 'label',
                range: { unit: 'utf8_bytes', offset: 0, length: 5 } })).toMatchObject({ ok: true, value: { value: 'first' } });
            expect(await execute({ operation: 'edits.apply', target, relation: people, changes: [
                { kind: 'update', key, original: [cell('label', 'first')], values: [{ column: 'label', value: value('changed') }] },
                { kind: 'delete', key: [cell('id', 'b')] },
            ] })).toMatchObject({ ok: true, updated: '1', deleted: '1' });
            expect(await execute({ operation: 'edits.apply', target, relation: people,
                changes: [{ kind: 'delete', key: [{ column: 'id', value: { type: 'null' } }] }] }))
                .toMatchObject({ ok: false, status: 'unavailable', reason: 'primary_key_required' });
            expect(writer.prepare('SELECT id, label FROM people ORDER BY id').all())
                .toEqual([{ id: null, label: 'unkeyed' }, { id: 'a', label: 'changed' }]);
        } finally {
            writer.close();
        }
    });
    it('allows browsing and inserts but refuses keyed operations on an empty composite primary key', async () => {
        const { execute, path } = await fixture();
        const ambiguous = { schema: 'main', name: 'ambiguous' };
        const key = [{ column: 'a', value: { type: 'null' as const } }, cell('b', 'same')];
        const writer = openSqliteDatabaseSync(path);
        try {
            writer.exec(`CREATE TABLE ambiguous (a TEXT,b TEXT,label TEXT,PRIMARY KEY(a,b));
                INSERT INTO ambiguous VALUES (NULL,'same','first'),(NULL,'same','second');`);
        } finally {
            writer.close();
        }
        expect(await execute({ operation: 'rows.read', target, relation: ambiguous, columns: ['label'],
            order: [{ column: 'label', direction: 'asc' }], page: { rows: 1 } }))
            .toMatchObject({ ok: true, result: { rows: [{ cells: [{ value: 'first' }] }],
                completeness: { continuation: { kind: 'offset' } } } });
        expect(await execute({ operation: 'edits.apply', target, relation: ambiguous,
            changes: [{ kind: 'insert', values: [{ column: 'label', value: value('third') }] }] }))
            .toMatchObject({ ok: true, inserted: '1' });
        const range = { unit: 'utf8_bytes' as const, offset: 0, length: 5 };
        expect(await execute({ operation: 'cell.read', target, relation,
            key: [{ column: 'id', value: { type: 'integer', value: '2' } }], column: 'label', range }))
            .toMatchObject({ ok: true, value: { type: 'text', value: 'two' } });
        const ambiguousRead = await execute({ operation: 'cell.read', target, relation: ambiguous, key, column: 'label', range });
        const ambiguousEdit = await execute({ operation: 'edits.apply', target, relation: ambiguous,
            changes: [{ kind: 'delete', key }] });
        expect(ambiguousRead).toMatchObject({ ok: false, reason: 'primary_key_required' });
        expect(ambiguousEdit).toMatchObject({ ok: false, status: 'unavailable', reason: 'primary_key_required' });
    });
    it('reads binary and UTF-8 cell ranges and provides a single SQLite query plan', async () => {
        const { execute, path } = await fixture();
        expect(await execute({ operation: 'statement.run', target, mode: 'read',
            statement: { sql: 'SELECT count(*) FROM records', parameters: [] } })).toMatchObject({
            ok: true, results: [{ durationMs: expect.any(Number), rows: [{ cells: [{ value: '4' }] }] }],
        });
        const key = [{ column: 'id', value: { type: 'integer' as const, value: '1' } }];
        expect(await execute({ operation: 'cell.read', target, relation, key, column: 'bytes', range: { unit: 'bytes', offset: 0, length: 1 } })).toMatchObject({ ok: true, value: { type: 'partial', valueType: 'binary', value: 'AA==', range: { total: 2, length: 1 } }, completeness: { complete: false, continuation: { kind: 'cell', range: { offset: 1 } } } });
        expect(await execute({ operation: 'statement.explain', target, statement: { sql: 'SELECT * FROM records WHERE id=?', parameters: [{ type: 'integer', value: '1' }] }, mode: 'plan', accessMode: 'read' })).toMatchObject({ ok: true, format: 'text', plan: expect.stringContaining('SEARCH') });
        expect(await execute({ operation: 'statement.explain', target, statement: { sql: 'SELECT 1', parameters: [] }, mode: 'analyze', accessMode: 'read' })).toMatchObject({ ok: false, status: 'unavailable' });
        const db = openSqliteDatabaseSync(path); db.exec("UPDATE records SET label=x'00ff' WHERE id=1"); db.close();
        expect(await execute({ operation: 'cell.read', target, relation, key, column: 'label', range: { unit: 'bytes', offset: 0, length: 1 } })).toMatchObject({ ok: true, value: { type: 'partial', valueType: 'binary', value: 'AA==', range: { total: 2 } } });
    });
    it('never creates a missing selected database and enforces readonly admission at the native boundary', async () => {
        const { execute, dir } = await fixture(true); const missing = join(dir, 'missing.sqlite');
        await expect(openSqliteConnection(missing, { readOnly: false })).rejects.toThrow(); expect(existsSync(missing)).toBe(false);
        expect(await execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: "INSERT INTO keyless VALUES ('forbidden')", parameters: [] } })).toMatchObject({ ok: false, status: 'failed', cause: { source: 'engine' } });
        expect(await execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: "COMMIT; INSERT INTO keyless VALUES ('forbidden')", parameters: [] } })).toMatchObject({ ok: false, status: 'failed' });
        const escaped = join(dir, 'vacuum-copy.sqlite');
        expect(await execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: 'VACUUM main INTO ?', parameters: [{ type: 'text', value: escaped }] } })).toMatchObject({ ok: false, code: 'unsupported_action' });
        expect(existsSync(escaped)).toBe(false);
        const cancelled = new AbortController(); cancelled.abort();
        const { connection } = await fixture(); expect(await connection.execute({ operation: 'schemas.list', target, page: { rows: 3 } }, cancelled.signal)).toMatchObject({ status: 'cancelled' });
    });
    it('leaves a read-only selected file and its folder unchanged under ATTACH, PRAGMA, extension and temp-store statements', async () => {
        const { execute, path, dir } = await fixture(true); const before = readFileSync(path);
        const side = join(dir, 'attached.sqlite'); const text = (value: string) => ({ type: 'text' as const, value });
        const read = (sql: string, parameters: Array<ReturnType<typeof text>> = []) =>
            execute({ operation: 'statement.run', target, mode: 'read', statement: { sql, parameters } });
        expect(await read('ATTACH ? AS side', [text(side)])).toMatchObject({ ok: false, code: 'unsupported_action' });
        expect(await read('/* lead */ attach database ? as side', [text(side)])).toMatchObject({ ok: false, code: 'unsupported_action' });
        expect(await read('DETACH main')).toMatchObject({ ok: false, code: 'unsupported_action' });
        // A raw read-only handle still writes VACUUM INTO copies (bun:sqlite probe); the statement owner refuses it.
        expect(await read('vacuum/**/"main"/**/into ?', [text(join(dir, 'copy.sqlite'))])).toMatchObject({ ok: false, code: 'unsupported_action' });
        expect(await read('PRAGMA user_version=7')).toMatchObject({ ok: false, status: 'failed' });
        expect(await read("PRAGMA main.journal_mode='wal'")).toMatchObject({ ok: false, status: 'failed' });
        expect(await read('SELECT load_extension(?)', [text(join(dir, 'missing-extension'))])).toMatchObject({ ok: false, cause: { source: 'engine' } });
        await read('CREATE TEMP TABLE scratch (x)');
        expect(await read('SELECT count(*) FROM keyless')).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ value: '0' }] }] }] });
        expect(readFileSync(path).equals(before)).toBe(true);
        expect(readdirSync(dir).sort()).toEqual(['fixture.sqlite']);
    });
    it('keeps expression/partial indexes, keyless offset paging and UTF-8 byte boundaries explicit', async () => {
        const { execute, path } = await fixture();
        const db = openSqliteDatabaseSync(path);
        db.exec(`CREATE INDEX records_expr ON records(lower(label),id DESC) WHERE id>1;
            CREATE TABLE nullable_pk (a TEXT,b TEXT,PRIMARY KEY(a,b));
            INSERT INTO nullable_pk VALUES (NULL,'x'),(NULL,'x');
            CREATE TABLE descending_pk (id INTEGER PRIMARY KEY DESC);
            INSERT INTO descending_pk VALUES (NULL),(NULL);
            INSERT INTO keyless VALUES ('one'),('two');
            UPDATE records SET label='é🙂tail' WHERE id=1;`);
        db.close();
        const result = await execute({ operation: 'relation.structure', target, relation });
        expect(result).toMatchObject({ ok: true, structure: { indexes: expect.arrayContaining([expect.objectContaining({ name: 'records_expr', columns: [{ kind: 'expression', expression: 'lower(label)', direction: 'asc' }, { kind: 'column', column: 'id', direction: 'desc' }], predicate: 'id>1' })]) } });
        expect(await execute({ operation: 'rows.read', target, relation: { schema: 'main', name: 'nullable_pk' }, columns: [], order: [], page: { rows: 1 } })).toMatchObject({ ok: true, result: { rows: [{ cells: [{ type: 'null' }, { value: 'x' }] }], completeness: { complete: false, continuation: { kind: 'offset', offset: 1 } } } });
        expect(await execute({ operation: 'rows.read', target, relation: { schema: 'main', name: 'descending_pk' }, columns: [], order: [], page: { rows: 1 } })).toMatchObject({ ok: true, result: { completeness: { complete: false, continuation: { kind: 'offset', offset: 1 } } } });
        const first = await execute({ operation: 'rows.read', target, relation: { schema: 'main', name: 'keyless' }, columns: [], order: [], page: { rows: 1 } });
        expect(first).toMatchObject({ ok: true, result: { completeness: { complete: false, continuation: { kind: 'offset', offset: 1 } } } });
        const key = [{ column: 'id', value: { type: 'integer' as const, value: '1' } }];
        expect(await execute({ operation: 'cell.read', target, relation, key, column: 'label', range: { unit: 'utf8_bytes', offset: 0, length: 4 } })).toMatchObject({ ok: true, value: { type: 'partial', value: 'é', range: { length: 2, total: 10 } }, completeness: { continuation: { kind: 'cell', range: { offset: 2 } } } });
        expect(await execute({ operation: 'cell.read', target, relation, key, column: 'label', range: { unit: 'utf8_bytes', offset: 1, length: 4 } })).toMatchObject({ ok: false, code: 'invalid_action_input', reason: 'invalid_cell_range_boundary' });
    });
    it('detects concurrent byte changes even with case-insensitive column collation and never replays RETURNING writes', async () => {
        const { execute, path } = await fixture();
        const db = openSqliteDatabaseSync(path);
        db.exec("CREATE TABLE nocase (id INTEGER PRIMARY KEY,label TEXT COLLATE NOCASE); INSERT INTO nocase VALUES (1,'TWO')"); db.close();
        expect(await execute({ operation: 'edits.apply', target, relation: { schema: 'main', name: 'nocase' }, changes: [{ kind: 'update', key: [{ column: 'id', value: { type: 'integer', value: '1' } }], values: [{ column: 'label', value: value('changed') }], original: [cell('label', 'two')] }] })).toMatchObject({ status: 'conflict', reason: 'row_changed' });
        const inserted = await execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [{ sql: "INSERT INTO keyless VALUES ('only once') RETURNING label", parameters: [] }] });
        expect(inserted).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ value: 'only once' }] }] }] });
        if (!inserted.ok || inserted.operation !== 'statement.run') throw new Error('Missing statement result');
        expect(inserted.results[0]).not.toHaveProperty('affectedRows');
        expect(await execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT count(*) FROM keyless', parameters: [] } })).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ value: '1' }] }] }] });
    });
});
describe('SQLite active native operation lifecycle', () => {
    let held: Awaited<ReturnType<typeof fixture>>;
    beforeEach(async () => { held = await fixture(); });
    it('keeps the caller responsive during heavy SQL and rolls back cancellation before a later mutation on the held connection', async () => {
        const { connection, execute, path } = held;
        const turn = () => new Promise<void>(resolve => setImmediate(resolve));
        const cancel = new AbortController();
        let transactionSettled = false;
        const transaction = connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
            { sql: "WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<1000000) INSERT INTO keyless SELECT printf('%016x',n) FROM numbers", parameters: [] },
            { sql: "INSERT INTO keyless VALUES ('after heavy query')", parameters: [] },
        ] }, cancel.signal);
        void transaction.then(() => { transactionSettled = true; });
        // The journal appears during the million-row native INSERT. Cancellation
        // must roll it back after that call, without reaching the next mutation.
        while (!existsSync(`${path}-journal`) && !transactionSettled) await turn();
        expect(transactionSettled, 'the write transaction is active when cancellation is requested').toBe(false);
        await turn();
        cancel.abort();
        expect(await transaction).toMatchObject({ ok: false, status: 'cancelled', code: 'database_cancelled' });
        expect(await execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT count(*) FROM keyless', parameters: [] } })).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ value: '0' }] }] }] });
    });
    it('returns a committed write when cancellation arrives after the native result settles', async () => {
        const { connection, execute } = held;
        const late = new AbortController();
        const emit = Worker.prototype.emit;
        // Genuine Worker transport: deliver the abort after native COMMIT but
        // before the facade's result continuation can resume.
        const delivery = vi.spyOn(Worker.prototype, 'emit').mockImplementation(function (this: Worker, event: string | symbol, ...args: unknown[]) {
            const message = args[0];
            if (event === 'message' && message && typeof message === 'object' && 'kind' in message && message.kind === 'result') late.abort();
            return emit.call(this, event, ...args);
        });
        try {
            const committed = await connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [{ sql: "INSERT INTO keyless VALUES ('committed')", parameters: [] }] }, late.signal);
            expect(late.signal.aborted).toBe(true);
            expect(committed).toMatchObject({ ok: true, results: [{ affectedRows: '1' }] });
        } finally { delivery.mockRestore(); }
        expect(await execute({ operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT count(*) FROM keyless', parameters: [] } })).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ value: '1' }] }] }] });
    });
    it('rolls back an active native transaction before closing the connection', async () => {
        const { connection, path } = held;
        const sql = "WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<1000000) SELECT sum((n%97)*(n%89)) AS checksum,sum(length(printf('%016x',n))) AS formatted_bytes FROM numbers";
        const turn = () => new Promise<void>(resolve => setImmediate(resolve));
        let disposingSettled = false;
        const disposing = connection.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
            { sql: "INSERT INTO keyless VALUES ('before close')", parameters: [] }, { sql, parameters: [] },
            { sql: "INSERT INTO keyless VALUES ('after close')", parameters: [] },
        ] });
        void disposing.then(() => { disposingSettled = true; });
        while (!existsSync(`${path}-journal`) && !disposingSettled) await turn();
        expect(disposingSettled).toBe(false);
        const closing = connection.close();
        expect(await disposing).toMatchObject({ ok: false, status: 'cancelled' });
        await closing;
        const inspect = openSqliteDatabaseSync(path);
        try { expect(inspect.prepare('SELECT count(*) FROM keyless').values()).toEqual([[0n]]); }
        finally { inspect.close(); }
        expect(await connection.execute({ operation: 'schemas.list', target, page: { rows: 1 } })).toMatchObject({ ok: false, code: 'database_connection_unavailable' });
    });
});
