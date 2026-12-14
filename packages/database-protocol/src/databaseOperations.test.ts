import { describe, expect, it } from 'vitest';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { DatabaseTargetV1Schema, DatabaseCellV1Schema, DatabaseDescriptorV1Schema, DatabaseForeignKeyV1Schema, DatabaseOperationInputV1Schema, DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';

const target = {
    kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
    workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/project' },
    source: { kind: 'service', serviceId: 'api', variable: 'DATABASE_URL' },
};
const relation = { schema: 'public', name: 'items' };
const cells = [
    { type: 'null' }, { type: 'text', value: '' }, { type: 'integer', value: '9223372036854775807' },
    { type: 'decimal', value: '123456789.000000000000000001' }, { type: 'boolean', value: false },
    { type: 'float', value: 'NaN' }, { type: 'float', value: 'Infinity' }, { type: 'float', value: '-Infinity' },
    { type: 'json', value: 'null' },
    { type: 'json', value: '{"large":9223372036854775807}' },
    { type: 'binary', encoding: 'base64', value: 'AAEC/w==' },
    { type: 'temporal', nativeType: 'timestamp with time zone', value: '2026-11-16T19:00:00.123456Z' },
];

describe('database v1 wire contracts', () => {
    it('exposes executable portable schemas at the operation boundary', () => {
        const schema = defineProtocolObject({ input: DatabaseOperationInputV1Schema,
            result: DatabaseOperationResultV1Schema }, { policy: 'closed' });
        const value = { input: { operation: 'describe', target },
            result: { ok: false, status: 'cancelled', code: 'database_cancelled' } };
        expect(schema.parse(value)).toEqual(value);
    });

    it('keeps routing operands closed and credential-free through JSON', () => {
        expect(DatabaseTargetV1Schema.parse(JSON.parse(JSON.stringify(target)))).toEqual(target);
        expect(DatabaseTargetV1Schema.safeParse({ ...target, url: 'postgres://secret' }).success).toBe(false);
        expect(DatabaseTargetV1Schema.safeParse({ ...target, source: { ...target.source, password: 'secret' } }).success).toBe(false);
        expect(DatabaseTargetV1Schema.safeParse({ ...target, workspace: { ...target.workspace, routingOverride: 'other' } }).success).toBe(false);
    });

    it('uses the strict JSON boundary for canonical Machine and managed workspace addresses', () => {
        const addresses = [
            target.workspace,
            { v: 2, kind: 'managed', serverId: 'home', workspaceId: 'workspace', managedId: 'guest',
                controller: { machineId: 'machine', installationId: 'installation' }, rootPath: '/project' },
        ];
        for (const workspace of addresses) {
            const parsed = DatabaseTargetV1Schema.parse({ ...target, workspace });
            if (parsed.kind !== 'worktree') throw new Error('Expected the selected worktree target');
            expect(JSON.parse(JSON.stringify(parsed.workspace))).toEqual(workspace);
            expect(DatabaseTargetV1Schema.safeParse({ ...target, workspace: { ...workspace, password: 'secret' } }).success).toBe(false);
            const undefinedTag = 'managedId' in workspace ? { machineId: undefined } : { kind: undefined };
            expect(DatabaseTargetV1Schema.safeParse({ ...target, workspace: { ...workspace, ...undefinedTag } }).success).toBe(false);
        }
    });

    it('round-trips distinct SQL values without coercion or precision loss', () => {
        expect(cells.map(cell => DatabaseCellV1Schema.parse(JSON.parse(JSON.stringify(cell))))).toEqual(cells);
        expect(DatabaseCellV1Schema.safeParse({ type: 'integer', value: 9223372036854775807 }).success).toBe(false);
        expect(DatabaseCellV1Schema.safeParse({ type: 'float', value: Number.POSITIVE_INFINITY }).success).toBe(false);
        expect(DatabaseCellV1Schema.safeParse({ type: 'float', value: Number.NEGATIVE_INFINITY }).success).toBe(false);
        expect(DatabaseCellV1Schema.safeParse({ type: 'json', value: { large: 9223372036854775807 } }).success).toBe(false);
    });

    it('preserves exact numeric spellings and large padded binary values', () => {
        for (const value of ['+001', '-0', '0']) {
            expect(DatabaseCellV1Schema.parse({ type: 'integer', value })).toEqual({ type: 'integer', value });
        }
        for (const value of ['1.', '.25', '-1.25e+4', '+001']) {
            expect(DatabaseCellV1Schema.parse({ type: 'decimal', value })).toEqual({ type: 'decimal', value });
        }
        for (const value of ['1.5', '1e3', ' 1', '']) {
            expect(DatabaseCellV1Schema.safeParse({ type: 'integer', value }).success).toBe(false);
        }
        for (const value of ['.', '1e', 'NaN', ' 1']) {
            expect(DatabaseCellV1Schema.safeParse({ type: 'decimal', value }).success).toBe(false);
        }
        // Exercise the large-cell path that a repeated four-character regexp overflows.
        for (const value of ['', 'AAE=', 'AA==', 'A'.repeat(1_000_000)]) {
            expect(DatabaseCellV1Schema.parse({ type: 'binary', encoding: 'base64', value }))
                .toEqual({ type: 'binary', encoding: 'base64', value });
        }
        for (const value of ['A', 'AAA', 'A===', 'AA?=', 'AA==\n']) {
            expect(DatabaseCellV1Schema.safeParse({ type: 'binary', encoding: 'base64', value }).success).toBe(false);
        }
    });

    it('preserves ordered typed columns for duplicate labels and zero rows', () => {
        const columns = [
            { name: 'duplicate', nativeType: 'int8', semanticType: 'integer' },
            { name: 'duplicate', nativeType: 'text', semanticType: 'text' },
        ];
        const result = { ok: true, operation: 'statement.run', results: [{ columns, rows: [], command: 'SELECT', completeness: { complete: true } }] };
        expect(DatabaseOperationResultV1Schema.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
    });

    it('marks an omitted settled statement tail without relabeling retained effects as failed', () => {
        const result = { ok: true, operation: 'statement.run', results: [{ columns: [], rows: [], command: 'UPDATE', affectedRows: '1',
            completeness: { complete: false, reason: 'response_envelope' } }],
            completeness: { complete: false, reason: 'response_envelope' } };
        expect(DatabaseOperationResultV1Schema.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
        expect(DatabaseOperationResultV1Schema.safeParse({ ...result, completeness: { complete: true, reason: 'response_envelope' } }).success).toBe(false);
    });

    it('separates single read statements, ordered transactional writes and write Analyze', () => {
        const statement = { sql: 'select $1', parameters: [{ type: 'integer', value: '1' }] };
        const inputs = [
            { operation: 'statement.run', target, mode: 'read', statement },
            { operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [statement, { sql: 'update items set x = $1', parameters: [{ type: 'text', value: '' }] }] },
            { operation: 'statement.explain', target, mode: 'analyze', accessMode: 'write', statement },
        ];
        expect(inputs.map(input => DatabaseOperationInputV1Schema.parse(input))).toEqual(inputs);
        expect(DatabaseOperationInputV1Schema.safeParse({ ...inputs[0], statements: [statement] }).success).toBe(false);
        expect(DatabaseOperationInputV1Schema.safeParse({ ...inputs[1], statements: [] }).success).toBe(false);
    });

    it('distinguishes write DEFAULT from SQL NULL and carries original comparison values', () => {
        const input = { operation: 'edits.apply', target, relation, changes: [
            { kind: 'insert', values: [{ column: 'id', value: { kind: 'default' } }, { column: 'note', value: { kind: 'value', cell: { type: 'null' } } }] },
            { kind: 'update', key: [{ column: 'id', value: { type: 'integer', value: '1' } }], values: [{ column: 'note', value: { kind: 'value', cell: { type: 'text', value: '' } } }], original: [{ column: 'note', value: { type: 'null' } }] },
        ] };
        expect(DatabaseOperationInputV1Schema.parse(input)).toEqual(input);
        expect(DatabaseOperationInputV1Schema.safeParse({ ...input, changes: [{ ...input.changes[1], original: undefined }] }).success).toBe(false);
    });

    it('retains explicit incompleteness and a caller-held original read reference', () => {
        const original = { operation: 'statement.run', target, mode: 'read', statement: { sql: 'select * from items', parameters: [] } };
        const result = { ok: true, operation: 'statement.run', results: [{ columns: [], rows: [], completeness: {
            complete: false, reason: 'response_envelope', continuation: { kind: 'rerun', snapshot: false, input: 'original', demand: { rows: 200 } },
        } }] };
        expect(DatabaseOperationResultV1Schema.parse(result)).toEqual(result);
        expect(DatabaseOperationResultV1Schema.safeParse({ ...result, results: [{ ...result.results[0], completeness: {
            ...result.results[0]!.completeness, continuation: { ...result.results[0]!.completeness.continuation, input: original },
        } }] }).success).toBe(false);
        expect(DatabaseOperationResultV1Schema.safeParse({ ...result, results: [{ columns: [], rows: [], completeness: { complete: true, continuation: result.results[0]!.completeness.continuation } }] }).success).toBe(false);
    });

    it('preserves native engine cause and position instead of flattening failures', () => {
        const result = { ok: false, status: 'failed', code: 'database_engine_error', cause: { source: 'engine', code: '42601', message: 'syntax error', position: 8 } };
        expect(DatabaseOperationResultV1Schema.parse(result)).toEqual(result);
    });

    it('accepts typed navigation but refuses executable SQL fragments in filters', () => {
        const input = { operation: 'rows.read', target, subscriptionId: 'watch', relation,
            columns: ['id', 'note'], order: [{ column: 'id', direction: 'asc' }], page: { rows: 40 },
            filter: { kind: 'and', filters: [
                { kind: 'null', column: 'note', isNull: false },
                { kind: 'comparison', column: 'note', operator: 'eq', value: { type: 'text', value: '' } },
            ] } };
        expect(DatabaseOperationInputV1Schema.parse(input)).toEqual(input);
        expect(DatabaseOperationInputV1Schema.safeParse({ ...input, filter: { sql: '1=1; drop table items' } }).success).toBe(false);
        const filter = { kind: 'not', filter: { kind: 'or', filters: [input.filter, { kind: 'and', filters: [] }] } };
        expect(DatabaseOperationInputV1Schema.parse({ ...input, filter })).toEqual({ ...input, filter });
        expect(DatabaseOperationInputV1Schema.safeParse({ ...input, filter: {
            ...filter, filter: { ...filter.filter, filters: [{ kind: 'null', column: 'note', isNull: false, sql: '1=1' }] },
        } }).success).toBe(false);
    });

    it('does not declare retained partial cells complete or drop column alignment', () => {
        const result = { ok: true, operation: 'rows.read', result: {
            columns: [{ name: 'note', nativeType: 'text', semanticType: 'text' }],
            rows: [{ cells: [{ type: 'partial', valueType: 'text', value: 'abc', encoding: 'utf8', range: { offset: 0, length: 3, unit: 'utf8_bytes', total: 20 } }] }],
            completeness: { complete: false, reason: 'response_envelope' },
        } };
        expect(DatabaseOperationResultV1Schema.parse(result)).toEqual(result);
        expect(DatabaseOperationResultV1Schema.safeParse({ ...result, result: { ...result.result, completeness: { complete: true } } }).success).toBe(false);
        expect(DatabaseOperationResultV1Schema.safeParse({ ...result, result: { ...result.result, columns: [] } }).success).toBe(false);
        expect(DatabaseOperationResultV1Schema.safeParse({ ...result, result: { ...result.result,
            rows: [...result.result.rows, { cells: [] }] } }).success).toBe(false);
        const statement = { ok: true, operation: 'statement.run', results: [{ ...result.result, command: 'SELECT' }] };
        expect(DatabaseOperationResultV1Schema.parse(statement)).toEqual(statement);
        expect(DatabaseOperationResultV1Schema.safeParse({ ...statement,
            results: [{ ...statement.results[0], completeness: { complete: true } }] }).success).toBe(false);
    });

    it('preserves positional pairing in composite foreign keys', () => {
        const foreignKey = { name: 'items_parent', columns: ['parent_id', 'tenant_id'], target: relation,
            targetColumns: ['id', 'tenant_id'] };
        expect(DatabaseForeignKeyV1Schema.parse(foreignKey)).toEqual(foreignKey);
        expect(DatabaseForeignKeyV1Schema.safeParse({ ...foreignKey, targetColumns: ['id'] }).success).toBe(false);
    });

    it('keeps binary ranges byte-encoded and incomplete single-cell reads explicit', () => {
        const cell = { type: 'partial', valueType: 'binary', value: 'AAE=', encoding: 'base64', range: { offset: 0, length: 2, unit: 'bytes', total: 8 } };
        expect(DatabaseCellV1Schema.parse(cell)).toEqual(cell);
        expect(DatabaseCellV1Schema.safeParse({ ...cell, encoding: 'utf8' }).success).toBe(false);
        expect(DatabaseCellV1Schema.safeParse({ ...cell, range: { ...cell.range, unit: 'utf8_bytes' } }).success).toBe(false);
        const result = { ok: true, operation: 'cell.read', value: cell, completeness: { complete: false, reason: 'response_envelope' } };
        expect(DatabaseOperationResultV1Schema.parse(result)).toEqual(result);
        expect(DatabaseOperationResultV1Schema.safeParse({ ...result, completeness: { complete: true } }).success).toBe(false);
    });

    it('carries canonical access and stats observations through the shared operation envelope', () => {
        const request = { operation: 'stats.read', target, subscriptionId: 'watch', request: { kind: 'stats.read', group: 'size', selection: {} } };
        expect(DatabaseOperationInputV1Schema.parse(request)).toEqual(request);
        const result = { ok: true, operation: 'stats.read', observation: {
            v: 1, observedAtMs: 1, engineId: 'postgresql', scope: { database: 'app' },
            intervalBasis: { bindingKey: 'service:api', databaseIdentity: 'app', selectionKey: 'size' },
            status: 'unavailable', group: 'size', reason: 'visibility_restricted',
        } };
        expect(DatabaseOperationResultV1Schema.parse(result)).toEqual(result);
        const descriptor = { target, label: 'App', engine: 'postgresql', origin: { label: 'api' }, capabilities: [],
            placement: { serverId: 'home', accountId: 'account', machineId: 'machine', installationId: 'installation' },
            access: { canRead: true, canWrite: false, reason: 'database_editing_off' },
        };
        expect(DatabaseDescriptorV1Schema.parse(descriptor)).toEqual(descriptor);
    });
});
