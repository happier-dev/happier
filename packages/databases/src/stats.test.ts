import { DatabaseSync } from 'node:sqlite';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { DatabaseStatsObservationV1Schema } from '@happier-dev/plugin-sdk/database';
import { describe, expect, it, vi } from 'vitest';
import { compilePostgresqlStatsV1 } from './postgresql/stats.js';
import { compileMysqlStatsV1 } from './mysql/stats.js';
import { compileSqliteStatsV1 } from './sqlite/stats.js';
import type { DatabaseStatsNativeRowV1, DatabaseStatsSqlPlanV1 } from './stats.js';
import { executeSqliteOperation, type SqliteNativeValue } from './sqlite/operations.js';

const context = { observedAtMs: 1000, database: 'main', intervalBasis: { bindingKey: 'one', databaseIdentity: 'main', selectionKey: 'size' } };
function compiled(plan: DatabaseStatsSqlPlanV1) {
    expect(plan.status).toBe('compiled');
    if (plan.status !== 'compiled') throw new Error(plan.reason);
    return plan;
}
function executeSqlite(plan: DatabaseStatsSqlPlanV1, setup = 'CREATE TABLE selected(first TEXT, second TEXT); CREATE INDEX selected_reverse ON selected(second,first); CREATE TABLE neighbor(private TEXT);') {
    const operation = compiled(plan);
    const statement = operation.statements[0]!;
    const database = new DatabaseSync(':memory:');
    database.exec(setup);
    const rows = database.prepare(statement.sql).all(...statement.parameters) as DatabaseStatsNativeRowV1[];
    database.close();
    return operation.decode([rows.map(row => ({ ...row }))], context);
}
describe('shared stats dialects', () => {
    it('pages SQLite tables by numeric allocation with dbstat and by name without it', () => {
        const setup = `CREATE TABLE alpha(payload BLOB); CREATE TABLE beta(payload BLOB);
            CREATE TABLE zeta(payload BLOB); INSERT INTO zeta VALUES (zeroblob(16000));`;
        const read = (offset: number, dbstat: boolean) => executeSqlite(compileSqliteStatsV1({
            kind: 'stats.read', group: 'tables', selection: { schema: 'main', page: { rows: 1, offset } },
        }, { dbstat }), setup);
        for (const [offset, name] of ['zeta', 'alpha', 'beta'].entries()) {
            expect(read(offset, true)).toMatchObject({ status: 'available', data: [{ relation: { name } }] });
        }
        expect(read(0, false)).toMatchObject({ status: 'available', coverage: { status: 'partial' },
            data: [{ relation: { name: 'alpha' } }] });
    });
    it('reads SQLite table allocation in one dbstat pass however many tables the page orders', () => {
        const database = new DatabaseSync(':memory:');
        database.exec('CREATE TABLE alpha(payload BLOB); CREATE TABLE beta(payload BLOB); CREATE TABLE zeta(payload BLOB); INSERT INTO zeta VALUES (zeroblob(16000));');
        const statementFor = (selection: Parameters<typeof compileSqliteStatsV1>[0]['selection']) =>
            compiled(compileSqliteStatsV1({ kind: 'stats.read', group: 'tables', selection }, { dbstat: true })).statements[0]!;
        const dbstatScans = (selection: Parameters<typeof compileSqliteStatsV1>[0]['selection']) => {
            const statement = statementFor(selection);
            const plan = database.prepare(`EXPLAIN QUERY PLAN ${statement.sql}`).all(...statement.parameters) as { detail: string }[];
            return plan.filter(row => row.detail.includes('dbstat')).length;
        };
        expect(dbstatScans({ schema: 'main', page: { rows: 50 } })).toBe(1);
        expect(dbstatScans({ schema: 'main', search: 'et', page: { rows: 50 } })).toBe(1);
        expect(dbstatScans({ relation: { schema: 'main', name: 'beta' } })).toBe(1);
        const read = (selection: Parameters<typeof compileSqliteStatsV1>[0]['selection']) => {
            const statement = statementFor(selection);
            return (database.prepare(statement.sql).all(...statement.parameters) as { relation_name: string; size_bytes: string }[])
                .map(row => row.relation_name);
        };
        expect(read({ schema: 'main', page: { rows: 50 } })).toEqual(['zeta', 'alpha', 'beta']);
        expect(read({ schema: 'main', search: 'et', page: { rows: 50 } })).toEqual(['zeta', 'beta']);
        expect(read({ relation: { schema: 'main', name: 'beta' } })).toEqual(['beta']);
        database.close();
    });
    it('retains PostgreSQL automatic maintenance timestamps independently from manual maintenance', () => {
        const plan = compiled(compilePostgresqlStatsV1({ kind: 'stats.read', group: 'tables', selection: { relation: { schema: 'public', name: 'items' } } }));
        const result = plan.decode([[{ key: '1', schema_name: 'public', relation_name: 'items', size_bytes: '0',
            last_vacuum: null, last_analyze: 'manual', last_autovacuum: 'automatic-vacuum', last_autoanalyze: 'automatic-analyze' }]], context);
        expect(result).toMatchObject({ status: 'available', data: [{ lastAnalyze: 'manual', lastAutovacuum: 'automatic-vacuum', lastAutoanalyze: 'automatic-analyze' }] });
    });
    it('leaves unavailable MySQL table sizes and estimates absent without inventing zero', () => {
        const plan = compiled(compileMysqlStatsV1({ kind: 'stats.read', group: 'tables', selection: { relation: { schema: 'app', name: 'items' } } }));
        const result = plan.decode([[{ key: 'app:items', schema_name: 'app', relation_name: 'items', estimated_rows: null,
            size_bytes: null, table_bytes: null, index_bytes: null }]], context);
        expect(result).toMatchObject({ status: 'available', data: [{ relation: { schema: 'app', name: 'items' } }] });
        if (result.status !== 'available' || result.group !== 'tables') throw new Error('Expected table evidence');
        expect(result.data[0]).not.toHaveProperty('estimatedRows');
        expect(result.data[0]).not.toHaveProperty('size');
    });
    it('executes SQLite stats through the shared operation owner and preserves typed unsupported groups', () => {
        const target = { kind: 'connection', ownerAccountId: 'a', connectionId: 's' } as const;
        const database = openSqliteDatabaseSync(':memory:');
        try {
            database.exec('CREATE TABLE selected(id INTEGER)');
            const query: Parameters<typeof executeSqliteOperation>[1] = statement => {
                const prepared = database.prepare(statement.text, statement);
                return { columns: prepared.columns(), rows: prepared.values(...statement.values) as SqliteNativeValue[][], changes: null };
            };
            const options = { stats: { database: 'main', intervalBasis: context.intervalBasis } };
            expect(executeSqliteOperation({ operation: 'stats.read', target, request: { kind: 'stats.read', group: 'size', selection: {} } }, query, options))
                .toMatchObject({ ok: true, operation: 'stats.read', observation: { status: 'available', data: { bytes: '8192', measurement: 'page_allocation' } } });
            expect(executeSqliteOperation({ operation: 'stats.read', target, request: { kind: 'stats.read', group: 'statements', selection: { page: { rows: 1 }, order: 'calls' } } }, query, options))
                .toMatchObject({ ok: true, operation: 'stats.read', observation: { status: 'unavailable', reason: 'unsupported_group' } });
        } finally { database.close(); }
    });
    it('reads allocated SQLite bytes in one statement while unsupported statement counters stay unavailable', () => {
        const plan = compiled(compileSqliteStatsV1({ kind: 'stats.read', group: 'size', selection: {} }));
        expect(plan.statements).toHaveLength(1);
        expect(executeSqlite(plan, 'CREATE TABLE sample(id INTEGER PRIMARY KEY)'))
            .toMatchObject({ status: 'available', group: 'size', data: { measurement: 'page_allocation', bytes: '8192' } });
        expect(compileSqliteStatsV1({ kind: 'stats.read', group: 'statements', selection: { page: { rows: 20 }, order: 'totalTime' } }))
            .toEqual({ status: 'unavailable', reason: 'unsupported_group' });
    });
    it('compiles a selected relation as bound values and retains lossless PostgreSQL size bytes', () => {
        const plan = compiled(compilePostgresqlStatsV1({ kind: 'stats.read', group: 'size', selection: { relation: { schema: 'public', name: 'name\";DROP TABLE private' } } }));
        expect(plan.statements).toHaveLength(1);
        expect(plan.statements[0]!.sql).not.toContain('DROP TABLE');
        expect(plan.statements[0]!.parameters).toEqual(['public', 'name\";DROP TABLE private']);
        expect(plan.decode([[{ size_bytes: '9007199254740993', relation_bytes: '100', table_bytes: '200', index_bytes: '300' }]], context))
            .toMatchObject({ data: { bytes: '9007199254740993', measurement: 'table_bytes_estimate' } });
    });
    it('reads selected SQLite structure and ordered index columns without inventing workload counters', () => {
        const tables = executeSqlite(compileSqliteStatsV1({ kind: 'stats.read', group: 'tables', selection: { relation: { schema: 'main', name: 'selected' } } }));
        expect(tables).toMatchObject({ status: 'available', group: 'tables', coverage: { status: 'partial', reasons: ['dbstat_unavailable'] },
            data: [{ relation: { schema: 'main', name: 'selected' } }] });
        if (tables.status === 'available' && tables.group === 'tables') {
            expect(tables.data).toHaveLength(1);
            expect(tables.data[0]).not.toHaveProperty('liveRows');
        }
        const indexes = executeSqlite(compileSqliteStatsV1({ kind: 'stats.read', group: 'indexes', selection: { relation: { schema: 'main', name: 'selected' } } }));
        expect(indexes).toMatchObject({ data: [{ name: 'selected_reverse', columns: ['second', 'first'], primary: false }] });
    });
    it('uses held PostgreSQL extension namespace/version without per-read catalog discovery', () => {
        const operation = { kind: 'stats.read', group: 'statements', selection: { page: { rows: 12, offset: 24 }, order: 'totalTime' } } as const;
        const plan = compiled(compilePostgresqlStatsV1(operation, { pgStatStatements: { schema: 'custom stats', version: '1.11' } }));
        expect(plan.statements).toHaveLength(1);
        expect(plan.statements[0]!.sql).toContain('"custom stats"."pg_stat_statements"');
        expect(plan.statements[0]!.sql).not.toContain('pg_catalog.pg_extension');
        expect(plan.statements[0]!.parameters).toEqual(expect.arrayContaining([13, 24, '1.11']));
        const result = plan.decode([[{ key: '7:8:9:true', database: 'main', user_id: '8', top_level: true, calls: '9007199254740993', total_time_ms: '120', rows: '40', blocks_read: '10', blocks_hit: '90', query: "ALTER USER me PASSWORD 'secret'", extension_version: '1.11', stats_reset: 'today', deallocated: '0', engine_started_at: 'boot' }]], context);
        expect(result).toMatchObject({ status: 'available', data: [{ key: '7:8:9:true', calls: '9007199254740993', totalTimeMs: 120, blocksRead: '10', blocksHit: '90' }] });
        expect(JSON.stringify(result)).not.toContain('secret');
        expect(compilePostgresqlStatsV1(operation, { pgStatStatements: null })).toEqual({ status: 'unavailable', reason: 'extension_missing' });
    });
    it('normalizes MySQL picoseconds and keeps schema in digest identity without reading query samples', () => {
        const plan = compiled(compileMysqlStatsV1({ kind: 'stats.read', group: 'statements', selection: { page: { rows: 20 }, order: 'totalTime' } }));
        expect(plan.statements).toHaveLength(1);
        expect(plan.statements[0]!.sql).not.toContain('QUERY_SAMPLE_TEXT');
        const result = plan.decode([[{ key: 'main:digest', database: 'main', calls: '123', total_time_ps: '1500000000', rows: '14', rows_examined: '21' }]], context);
        expect(result).toMatchObject({ status: 'available', data: [{ totalTimeMs: 1.5, nativeTimeUnit: 'picoseconds' }] });
    });
    it('decodes statsSqlPlan observations without redundant inner DatabaseStatsObservationV1Schema.parse', async () => {
        const { DatabaseStatsObservationV1Schema: nativeObservationSchema } = await import('../../plugin-sdk/src/database/schemas/databaseStats.js');
        const plan = compiled(compileSqliteStatsV1({ kind: 'stats.read', group: 'size', selection: {} }));
        const parseSpy = vi.spyOn(nativeObservationSchema._zod, 'run');
        let observation: unknown;
        try {
            observation = executeSqlite(plan, 'CREATE TABLE sample(id INTEGER PRIMARY KEY)');
            expect(parseSpy).toHaveBeenCalledTimes(0);
        } finally {
            parseSpy.mockRestore();
        }
        expect(DatabaseStatsObservationV1Schema.safeParse(observation).success).toBe(true);
    });
});
