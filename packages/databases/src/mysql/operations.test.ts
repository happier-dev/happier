import { describe, expect, it } from 'vitest';
import { compareDatabaseStatsCountersV1 } from '../statsComparisons.js';
import {
    DatabaseOperationInputV1Schema,
    type DatabaseRelationStructureV1,
    type DatabaseRowsReadInputV1,
} from '@happier-dev/plugin-sdk/database';
import {
    compileMysqlEdit, compileMysqlFilter, compileMysqlRowsRead, decodeMysqlResult, decodeMysqlRowsRead,
    executeMysqlOperation, mysqlParameter, quoteMysqlIdentifier, type MysqlCompiledStatement, type MysqlNativeField,
} from './operations.js';

const target = { kind: 'connection', ownerAccountId: 'a', connectionId: 's' } as const;
const relation = { schema: 'app', name: 'items' };
const metadata: DatabaseRelationStructureV1 = {
    relation, kind: 'table', columns: [
        { name: 'id', nativeType: 'bigint', semanticType: 'integer', nullable: false, generated: false },
        { name: 'label', nativeType: 'text', semanticType: 'text', nullable: true, generated: false },
        { name: 'computed', nativeType: 'int', semanticType: 'integer', nullable: true, generated: true },
    ], primaryKey: ['id'], indexes: [], foreignKeys: [],
    capabilities: [{ operation: 'edits.apply', available: true }],
};
const field = (name: string, columnType: number, characterSet = 45): MysqlNativeField => ({ name, columnType, characterSet });

describe('MySQL pure execution semantics', () => {
    it('refuses a missing value before sending any statement in a write run', async () => {
        const writes: MysqlCompiledStatement[] = [];
        const run = (withValue: boolean) => executeMysqlOperation({
            operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [
                { sql: 'INSERT INTO nontransactional(id,label) VALUES (99,?)', parameters: [{ type: 'text', value: 'first' }] },
                { sql: "UPDATE items SET label=COALESCE(?, '?')", parameters: withValue ? [{ type: 'null' }] : [] },
            ],
        }, async statement => {
            writes.push(statement);
            return { fields: [], rows: [], affectedRows: 1 };
        });
        const refused = run(false);
        await expect(refused).rejects.toMatchObject({ failure: { code: 'invalid_parameters', reason: 'missing_parameter_value' } });
        expect(writes).toEqual([]);
        await expect(run(true)).resolves.toMatchObject({ ok: true, results: [{ affectedRows: '1' }, { affectedRows: '1' }] });
        expect(writes.map(statement => statement.values)).toEqual([['first'], [null]]);
    });

    it('compares samples of the same native MySQL digest generation and refuses a recreated digest', async () => {
        const key = 'app:digest';
        const source = { database: 'app', intervalBasis: { bindingKey: 'fixture', databaseIdentity: 'app', selectionKey: 'statements' } };
        let observedAtMs = 1000;
        const sample = async (calls: string, generation: string) => {
            // Return the native driver's digest row, with the generation only when requested in SQL.
            const result = await executeMysqlOperation({ operation: 'stats.read', target,
                request: { kind: 'stats.read', group: 'statements', selection: { page: { rows: 10 }, order: 'calls' } },
            }, async ({ text }) => {
                const names = ['key', 'database', 'calls', 'total_time_ps', 'rows', 'instrumentation_enabled'];
                const row = [key, 'app', calls, '1000000000', calls, 1];
                if (text.includes('AS stats_started_at')) {
                    names.push('stats_started_at');
                    row.push(generation);
                }
                return { fields: names.map(name => field(name, 253)), rows: [row] };
            }, { dialect: 'mysql', stats: source });
            if (!result.ok || result.operation !== 'stats.read' || result.observation.status !== 'available' || result.observation.group !== 'statements') {
                throw new Error('Expected native MySQL statement counters');
            }
            const { coverage, intervalBasis, data } = result.observation;
            expect(coverage.status).toBe('complete');
            expect(intervalBasis.rowResetMarkers?.[key]).toBe(generation);
            return { engineId: 'mysql', observedAtMs: observedAtMs++, coverage, intervalBasis, rows: data.map(row => ({
                key: row.key, calls: row.calls!, totalTimeMs: row.totalTimeMs!, rows: row.rows!,
            })) };
        };
        const before = await sample('7', '1797614931.200001');
        const after = await sample('8', '1797614931.200001');
        const reset = await sample('8', '1797614931.200002');
        const same = compareDatabaseStatsCountersV1(before, after);
        expect(same.status).toBe('available');
        if (same.status !== 'available') throw new Error('Expected one extra call');
        expect(same.rows[0]?.calls).toBe('1');
        const recreated = compareDatabaseStatsCountersV1(after, reset);
        expect(recreated.status).toBe('unavailable');
    });

    it('retains duplicate labels, empty-result fields, exact numbers, raw JSON, temporal strings, NULL and binary', () => {
        const fields = [field('x', 8), field('x', 253), field('empty', 253), field('json', 245), field('decimal', 246),
            field('bytes', 252, 63), field('time', 12), field('bit', 16, 63), field('tiny', 1)];
        const result = decodeMysqlResult({ fields, rows: [['18446744073709551615', null, '', '{"n":18446744073709551615}',
            '1.000000000000000001', Buffer.from([0, 255]), '2026-11-16 12:34:56.123456', Buffer.from([1]), 0]] });
        expect(result.rows[0]!.cells).toEqual([
            { type: 'integer', value: '18446744073709551615' }, { type: 'null' }, { type: 'text', value: '' },
            { type: 'json', value: '{"n":18446744073709551615}' }, { type: 'decimal', value: '1.000000000000000001' },
            { type: 'binary', encoding: 'base64', value: 'AP8=' },
            { type: 'temporal', nativeType: 'DATETIME', value: '2026-11-16 12:34:56.123456' },
            { type: 'binary', encoding: 'base64', value: 'AQ==' }, { type: 'integer', value: '0' },
        ]);
        expect(result.columns.slice(0, 2).map(column => column.name)).toEqual(['x', 'x']);
        expect(decodeMysqlResult({ fields, rows: [] }).columns).toEqual(result.columns);
    });

    it('quotes identifiers and binds operands without interpreting SQL, JSON null or wildcard characters', () => {
        expect(quoteMysqlIdentifier('a`b')).toBe('`a``b`');
        const statement: MysqlCompiledStatement = { text: '', values: [] };
        expect(compileMysqlFilter({ kind: 'comparison', column: 'x` OR TRUE', operator: 'contains',
            value: { type: 'text', value: "%' OR TRUE --" } }, statement)).toBe('(LOCATE(?, CAST(`x`` OR TRUE` AS CHAR)) > 0)');
        expect(statement.values).toEqual(["%' OR TRUE --"]);
        expect(mysqlParameter({ type: 'json', value: 'null' })).toBe('null');
        expect(mysqlParameter({ type: 'null' })).toBeNull();
        expect(mysqlParameter({ type: 'binary', encoding: 'base64', value: 'AP8=' })).toEqual(Buffer.from([0, 255]));
    });

    it('compiles nullable composite keyset order with each positional parameter bound at its actual occurrence', () => {
        const base: DatabaseRowsReadInputV1 = { operation: 'rows.read', target, relation, columns: ['label'],
            order: [{ column: 'label', direction: 'asc', nulls: 'last' }], page: { rows: 2 } };
        const binding = { target, relation, columns: base.columns, order: base.order };
        const input: DatabaseRowsReadInputV1 = { ...base, page: { rows: 2, continuation: { kind: 'keyset', binding,
            values: [{ column: 'label', value: { type: 'text', value: 'a' } }, { column: 'id', value: { type: 'integer', value: '9' } }], direction: 'forward' } } };
        const compiled = compileMysqlRowsRead(input, metadata);
        expect(compiled.statement.text).toContain('(((`label` > ? OR `label` IS NULL)) OR (`label` <=> ? AND (`id` > ?)))');
        expect(compiled.statement.values).toEqual(['a', 'a', '9', 3]);
        expect(compiled.statement.text).toContain('ORDER BY (`label` IS NULL) ASC,`label` ASC,`id` ASC LIMIT ?');
        const page = decodeMysqlRowsRead(input, metadata, compiled, { fields: [field('label', 253), field('id', 8)], rows: [['b', '10'], [null, '11'], [null, '12']] });
        if (!page.ok || page.operation !== 'rows.read') throw new Error('Expected rows');
        const decoded = page.result;
        expect(decoded.rows[0]!.identity!.key).toEqual([{ column: 'id', value: { type: 'integer', value: '10' } }]);
        expect(decoded.completeness).toMatchObject({ complete: false, continuation: { kind: 'keyset', values: [
            { column: 'label', value: { type: 'null' } }, { column: 'id', value: { type: 'integer', value: '11' } },
        ] } });
        expect(() => compileMysqlRowsRead({ ...input, columns: ['id'] }, metadata)).toThrow('invalid_page_continuation');
    });

    it('uses offset continuation for keyless rows and never fabricates a row identity', () => {
        const keyless = { ...metadata, primaryKey: [] };
        const input: DatabaseRowsReadInputV1 = { operation: 'rows.read', target, relation, columns: ['label'], order: [], page: { rows: 1 } };
        const compiled = compileMysqlRowsRead(input, keyless);
        const result = decodeMysqlRowsRead(input, keyless, compiled, { fields: [field('label', 253)], rows: [['a'], ['b']] });
        if (!result.ok || result.operation !== 'rows.read') throw new Error('Expected rows');
        expect(result.result.rows).toEqual([{ cells: [{ type: 'text', value: 'a' }] }]);
        expect(result.result.completeness).toMatchObject({ complete: false, continuation: { kind: 'offset', offset: 1 } });
    });

    it('uses the hidden sort value only in the next page cursor', () => {
        const input: DatabaseRowsReadInputV1 = { operation: 'rows.read', target, relation, columns: ['id'],
            order: [{ column: 'label', direction: 'asc' }], page: { rows: 1 } };
        const plan = compileMysqlRowsRead(input, metadata);
        const result = decodeMysqlRowsRead(input, metadata, plan, { fields: [field('id', 8), field('label', 253)], rows: [['9', 'a'], ['10', 'b']] });
        expect(result).toMatchObject({ ok: true, result: {
            rows: [{ identity: { key: [{ column: 'id', value: { type: 'integer', value: '9' } }] } }],
            completeness: { continuation: { values: [{ column: 'label', value: { type: 'text', value: 'a' } }, { column: 'id', value: { type: 'integer', value: '9' } }] } },
        } });
    });

    it('accepts a filtered continuation after the operation trust boundary parses the wire shape', () => {
        const input: DatabaseRowsReadInputV1 = { operation: 'rows.read', target, relation, columns: ['id'], order: [],
            filter: { kind: 'null', column: 'label', isNull: false }, page: { rows: 1 } };
        const plan = compileMysqlRowsRead(input, metadata);
        const first = decodeMysqlRowsRead(input, metadata, plan, { fields: [field('id', 8)], rows: [['9'], ['10']] });
        if (!first.ok || first.operation !== 'rows.read' || first.result.completeness.complete) throw new Error('Expected continuation');
        const next = DatabaseOperationInputV1Schema.parse({ ...input, page: { rows: 1, continuation: first.result.completeness.continuation } });
        if (next.operation !== 'rows.read') throw new Error('Expected rows operation');
        expect(() => compileMysqlRowsRead(next, metadata)).not.toThrow();
    });

    it('compiles optimistic null-safe edits, permits keyless insert, and refuses views, nontransactional or generated writes', () => {
        const edit = { kind: 'update' as const, key: [{ column: 'id', value: { type: 'integer' as const, value: '9' } }],
            values: [{ column: 'label', value: { kind: 'value' as const, cell: { type: 'text' as const, value: 'new' } } }],
            original: [{ column: 'label', value: { type: 'null' as const } }] };
        const compiled = compileMysqlEdit(relation, edit, metadata);
        expect(compiled).toEqual({ text: 'UPDATE `app`.`items` SET `label`=? WHERE `id` <=> ? AND `label` <=> ?', values: ['new', '9', null] });
        expect(compileMysqlEdit(relation, { kind: 'insert', values: [] }, { ...metadata, primaryKey: [] })).toEqual({ text: 'INSERT INTO `app`.`items` () VALUES ()', values: [] });
        expect(() => compileMysqlEdit(relation, edit, { ...metadata, primaryKey: [] })).toThrow('primary_key_required');
        expect(() => compileMysqlEdit(relation, edit, { ...metadata, kind: 'view' })).toThrow('relation_read_only');
        expect(() => compileMysqlEdit(relation, edit, { ...metadata, capabilities: [{ operation: 'edits.apply', available: false, code: 'database_operation_unavailable', reason: 'nontransactional_storage_engine' }] })).toThrow('nontransactional_storage_engine');
        expect(() => compileMysqlEdit(relation, { ...edit, values: [{ column: 'computed', value: { kind: 'default' } }] }, metadata)).toThrow('column_not_writable');
    });

    it('binds JSON as a parsed JSON operand rather than a JSON string scalar for comparisons and edits', () => {
        const statement: MysqlCompiledStatement = { text: '', values: [] };
        expect(compileMysqlFilter({ kind: 'comparison', column: 'doc', operator: 'eq', value: { type: 'json', value: '{"x":1}' } }, statement)).toBe('`doc` = CAST(? AS JSON)');
        const jsonMetadata = { ...metadata, columns: [...metadata.columns, { name: 'doc', nativeType: 'json', semanticType: 'json' as const, nullable: true, generated: false }] };
        expect(compileMysqlEdit(relation, { kind: 'update', key: [{ column: 'id', value: { type: 'integer', value: '9' } }],
            original: [{ column: 'doc', value: { type: 'json', value: '{"x": 1}' } }],
            values: [{ column: 'doc', value: { kind: 'value', cell: { type: 'json', value: 'null' } } }],
        }, jsonMetadata)).toEqual({ text: 'UPDATE `app`.`items` SET `doc`=CAST(? AS JSON) WHERE `id` <=> ? AND `doc` <=> CAST(? AS JSON)', values: ['null', '9', '{"x": 1}'] });
    });
});
