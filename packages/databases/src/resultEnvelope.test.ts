import { describe, expect, it } from 'vitest';
import { DatabaseOperationInputV1Schema, DatabaseOperationResultV1Schema, type DatabaseOperationInputV1, type DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
import {
    EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES, isExternalActionResultWithinResponseEnvelopeLimitV1,
    measureExternalActionResultResponseEnvelopeUtf8BytesV1,
} from '@happier-dev/protocol/actions/externalActionLimits';
import { ExternalActionRequestEnvelopeV1Schema, isExternalActionRequestWithinLimit } from '@happier-dev/protocol/actions/externalActionApi';
import { databaseStatementReadPrefix, fitDatabaseOperationResult, fitDatabaseRowsRead } from './resultEnvelope.js';

const input = DatabaseOperationInputV1Schema.parse({
    operation: 'rows.read', target: { kind: 'worktree', accountId: 'a', installationId: 'i', projectKey: 'p',
        workspace: { serverId: 's', workspaceId: 'w', machineId: 'm', rootPath: '/project' },
        source: { kind: 'service', serviceId: 'db', variable: 'DATABASE_URL' } },
    relation: { schema: 'public', name: 'items' }, columns: ['id', 'body'], order: [], page: { rows: 10 },
});
const columns = [{ name: 'id', nativeType: 'int8', semanticType: 'integer' }, { name: 'body', nativeType: 'text', semanticType: 'text' }];
function rows(bodies: string[]): DatabaseOperationResultV1 {
    return DatabaseOperationResultV1Schema.parse({ ok: true, operation: 'rows.read', result: {
        columns, rows: bodies.map((body, index) => ({ cells: [{ type: 'integer', value: String(index + 1) }, { type: 'text', value: body }],
            identity: { key: [{ column: 'id', value: { type: 'integer', value: String(index + 1) } }] } })),
        completeness: { complete: true },
    } });
}
function fitted(operand: DatabaseOperationInputV1, result: DatabaseOperationResultV1) {
    const value = operand.operation === 'rows.read' && result.ok && result.operation === 'rows.read'
        && !isExternalActionResultWithinResponseEnvelopeLimitV1(result)
        ? fitDatabaseRowsRead(operand, operand.page.continuation?.kind === 'keyset' && operand.page.continuation.direction === 'backward'
            ? [...result.result.rows].reverse() : result.result.rows, {
            columns: result.result.columns,
            output: result.result.columns.map(column => column.name),
            primaryKey: result.result.rows[0]?.identity?.key.map(cell => cell.column) ?? [],
            order: result.result.rows[0]?.identity?.key.map(cell => cell.column) ?? [],
            backward: operand.page.continuation?.kind === 'keyset' && operand.page.continuation.direction === 'backward',
        })
        : fitDatabaseOperationResult(operand, result);
    expect(DatabaseOperationResultV1Schema.safeParse(value).success).toBe(true);
    expect(isExternalActionResultWithinResponseEnvelopeLimitV1(value)).toBe(true);
    return value;
}

describe('database result transport envelope', () => {
    it.each([0, 2])('resumes a prefix-limited statement after the oversized cell at offset %i', oversized => {
        const operand = { operation: 'statement.run', target: input.target, mode: 'read',
            statement: { sql: 'SELECT id, body FROM items ORDER BY id', parameters: [] } } as const;
        const native = rows(Array.from({ length: 3 }, (_, index) =>
            index === oversized ? 'x'.repeat(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES + 1_000) : 'small'));
        if (!native.ok || native.operation !== 'rows.read') throw new Error('Expected native rows');
        let demand: NonNullable<Extract<DatabaseOperationInputV1, { operation: 'statement.run'; mode: 'read' }>['demand']> = { rows: 1 };
        const ids: string[] = [];
        for (let page = 0; ; page++) {
            expect(page).toBeLessThan(4);
            const request = DatabaseOperationInputV1Schema.parse({ ...operand, demand });
            const result = fitted(request, { ok: true, operation: 'statement.run', results: [{
                ...native.result, rows: native.result.rows.slice(0, databaseStatementReadPrefix(request)),
            }] });
            if (!result.ok || result.operation !== 'statement.run') throw new Error('Expected statement result');
            const statement = result.results.at(-1)!;
            expect(statement.rows.length).toBeGreaterThan(0);
            if (demand.window?.kind !== 'cell') {
                for (const { cells: [id] } of statement.rows) {
                    if (id?.type !== 'integer') throw new Error('Expected a row id');
                    ids.push(id.value);
                }
            }
            const next = statement.completeness.complete ? undefined : statement.completeness.continuation;
            if (next?.kind !== 'rerun') break;
            demand = next.demand;
        }
        expect(ids).toEqual(['1', '2', '3']);
    });

    it('preserves complete and already incomplete results which fit without mutation', () => {
        const complete = rows(['', 'hello']);
        expect(fitted(input, complete)).toBe(complete);
        const incomplete = DatabaseOperationResultV1Schema.parse({ ok: true, operation: 'rows.read', result: {
            columns, rows: [], completeness: { complete: false, reason: 'transport_unproven' },
        } });
        expect(fitted(input, incomplete)).toBe(incomplete);
    });

    it('retains complete rows and resumes after the delivered key, including input binding', () => {
        const original = rows(['x'.repeat(13_000_000), 'y'.repeat(13_000_000)]);
        const value = fitted(input, original);
        expect(value).toMatchObject({ ok: true, operation: 'rows.read', result: {
            rows: [{ cells: [{ type: 'integer', value: '1' }, { type: 'text', value: 'x'.repeat(13_000_000) }] }],
            completeness: { complete: false, reason: 'response_envelope', continuation: {
                kind: 'keyset', direction: 'forward', values: [{ column: 'id', value: { type: 'integer', value: '1' } }],
                binding: { target: input.target, relation: { schema: 'public', name: 'items' }, columns: ['id', 'body'], order: [] },
            } },
        } });
    });

    it('retains a valid UTF-8 prefix of an oversized first cell and offers the remaining cell range', () => {
        const original = rows(['😀\u0000'.repeat(3_000_000)]);
        const value = fitted(input, original);
        expect(value.ok && value.operation === 'rows.read').toBe(true);
        if (!value.ok || value.operation !== 'rows.read') return;
        const cell = value.result.rows[0]?.cells[1];
        expect(cell?.type).toBe('partial');
        if (cell?.type !== 'partial' || cell.valueType !== 'text') return;
        expect(cell.value.length).toBeGreaterThan(0);
        expect(cell.value.isWellFormed()).toBe(true);
        expect(cell.range).toEqual({ offset: 0, length: Buffer.byteLength(cell.value), unit: 'utf8_bytes', total: 15_000_000 });
        expect(value.result.completeness).toMatchObject({ complete: false, reason: 'response_envelope', continuation: {
            kind: 'cell', input: { target: input.target, relation: { schema: 'public', name: 'items' }, column: 'body' },
            range: { offset: cell.range.length, length: 15_000_000 - cell.range.length, unit: 'utf8_bytes', total: 15_000_000 },
        } });
    });

    it('uses byte-aligned base64 ranges for a cell read, preserving the original offset', () => {
        const operand = DatabaseOperationInputV1Schema.parse({ operation: 'cell.read', target: input.target,
            relation: { schema: 'public', name: 'items' }, key: [{ column: 'id', value: { type: 'integer', value: '1' } }],
            column: 'body', range: { offset: 7, length: 20_000_000, unit: 'bytes' } });
        const value = fitted(operand, DatabaseOperationResultV1Schema.parse({ ok: true, operation: 'cell.read',
            value: { type: 'partial', valueType: 'binary', encoding: 'base64', value: Buffer.alloc(20_000_000, 255).toString('base64'),
                range: { offset: 7, length: 20_000_000, unit: 'bytes' } },
            completeness: { complete: false, reason: 'page' } }));
        if (!value.ok || value.operation !== 'cell.read' || value.value.type !== 'partial') throw new Error('Expected a retained binary range');
        expect(Buffer.from(value.value.value, 'base64').byteLength).toBe(value.value.range.length);
        expect(value.value.range.offset).toBe(7);
        expect(value.value.range).not.toHaveProperty('total');
        expect(value.completeness).toMatchObject({ continuation: { kind: 'cell', range: {
            offset: 7 + value.value.range.length, length: 20_000_000 - value.value.range.length,
        } } });
    });

    it('marks arbitrary SQL continuation as an explicit non-snapshot rerun with its original operand and increased demand', () => {
        const operand = DatabaseOperationInputV1Schema.parse({ operation: 'statement.run', target: input.target,
            mode: 'read', statement: { sql: 'SELECT id, body FROM items', parameters: [] }, demand: { rows: 2 } });
        const original = rows(['x'.repeat(13_000_000), 'y'.repeat(13_000_000)]);
        if (!original.ok || original.operation !== 'rows.read') throw new Error('rows fixture');
        const value = fitted(operand, { ok: true, operation: 'statement.run', results: [{ ...original.result, command: 'SELECT' }] });
        expect(value).toMatchObject({ results: [{ completeness: { complete: false, continuation: {
            kind: 'rerun', snapshot: false, input: 'original', demand: { rows: 3, window: { kind: 'rows', offset: 1 } },
        } } }] });
    });

    it('applies an explicit SQL row window even when the native result already fits', () => {
        const operand = DatabaseOperationInputV1Schema.parse({ operation: 'statement.run', target: input.target, mode: 'read',
            statement: { sql: 'SELECT id, body FROM items ORDER BY id', parameters: [] },
            demand: { rows: 1, window: { kind: 'rows', offset: 1 } } });
        const native = rows(['first', 'second', 'third']);
        if (!native.ok || native.operation !== 'rows.read') throw new Error('native row fixture');
        const value = fitted(operand, { ok: true, operation: 'statement.run', results: [{ ...native.result,
            rows: native.result.rows.map(row => ({ cells: row.cells })), command: 'SELECT' }] });
        expect(value).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ value: '2' }, { value: 'second' }] }],
            completeness: { complete: false, continuation: { kind: 'rerun', snapshot: false, input: 'original',
                demand: { rows: 2, window: { kind: 'rows', offset: 2 } } } } }] });
    });

    it('projects the requested SQL cell by ordinal and advances its UTF-8 range without accepting write windows', () => {
        const demand = { rows: 1, window: { kind: 'cell', row: 1, column: 1, range: { offset: 2, length: 4, unit: 'utf8_bytes' } } };
        const operand = DatabaseOperationInputV1Schema.parse({ operation: 'statement.run', target: input.target, mode: 'read',
            statement: { sql: "SELECT 'first' AS duplicate, 'ignored' AS duplicate UNION ALL SELECT 'second', 'é🌍tail'", parameters: [] }, demand });
        const native = DatabaseOperationResultV1Schema.parse({ ok: true, operation: 'statement.run', results: [{
            columns: [{ ...columns[1], name: 'duplicate' }, { ...columns[1], name: 'duplicate' }],
            rows: [{ cells: [{ type: 'text', value: 'first' }, { type: 'text', value: 'ignored' }] },
                { cells: [{ type: 'text', value: 'second' }, { type: 'text', value: 'é🌍tail' }] }],
            command: 'SELECT', completeness: { complete: true },
        }] });
        expect(fitted(operand, native)).toMatchObject({ ok: true, results: [{ columns: [{ name: 'duplicate' }],
            rows: [{ cells: [{ type: 'partial', valueType: 'text', value: '🌍', range: { offset: 2, length: 4, total: 10, unit: 'utf8_bytes' } }] }],
            completeness: { complete: false, continuation: { kind: 'rerun', snapshot: false, input: 'original', demand: {
                rows: 2, window: { kind: 'cell', row: 1, column: 1, range: { offset: 6, length: 4, unit: 'utf8_bytes' } },
            } } } }] });
        expect(DatabaseOperationInputV1Schema.safeParse({ operation: 'statement.run', target: input.target, mode: 'write',
            executionMode: 'transaction', statements: [{ sql: 'DELETE FROM items', parameters: [] }], demand }).success).toBe(false);
    });

    it('keeps keyless pages resumable from the existing offset without claiming row identity', () => {
        const operand = DatabaseOperationInputV1Schema.parse({ ...input, page: { rows: 3, continuation: {
            kind: 'offset', offset: 40, binding: { target: input.target, relation: { schema: 'public', name: 'items' }, columns: ['id', 'body'], order: [] },
        } } });
        const original = rows(['x'.repeat(13_000_000), 'y'.repeat(13_000_000)]);
        if (!original.ok || original.operation !== 'rows.read') throw new Error('rows fixture');
        const keyless = { ...original, result: { ...original.result,
            rows: original.result.rows.map(row => ({ cells: row.cells })) } };
        expect(fitted(operand, keyless)).toMatchObject({ result: { rows: [{ cells: original.result.rows[0]!.cells }],
            completeness: { continuation: { kind: 'offset', offset: 41 } } } });
    });

    it('fits the whole ordered write response and never offers to replay already committed SQL', () => {
        const operand = DatabaseOperationInputV1Schema.parse({ operation: 'statement.run', target: input.target, mode: 'write',
            executionMode: 'transaction', statements: [{ sql: 'UPDATE items SET body = body RETURNING body', parameters: [] }] });
        const original = rows(['x'.repeat(13_000_000), 'y'.repeat(13_000_000)]);
        if (!original.ok || original.operation !== 'rows.read') throw new Error('rows fixture');
        const value = fitted(operand, { ok: true, operation: 'statement.run', results: [
            { ...original.result, affectedRows: '2', command: 'UPDATE' },
            { ...original.result, rows: [], affectedRows: '1', command: 'INSERT' },
        ] });
        expect(value).toMatchObject({ results: [{ affectedRows: '2', completeness: { complete: false, reason: 'response_envelope' } },
            { affectedRows: '1', completeness: { complete: true } }] });
        if (!value.ok || value.operation !== 'statement.run') throw new Error('statement response');
        expect(value.results[0]!.completeness).not.toHaveProperty('continuation');
    });

    it('preserves a catalog prefix with a client-held after continuation', () => {
        const operand = DatabaseOperationInputV1Schema.parse({ operation: 'relations.list', target: input.target,
            search: 'item', page: { rows: 2 } });
        const value = fitted(operand, DatabaseOperationResultV1Schema.parse({ ok: true, operation: 'relations.list',
            relations: [1, 2].map(index => ({ relation: { schema: 'public', name: `item${index}` }, kind: 'table', estimatedRows: '1'.repeat(13_000_000) })),
            completeness: { complete: true } }));
        expect(value).toMatchObject({ relations: [{ relation: { name: 'item1' } }], completeness: { complete: false, continuation: {
            kind: 'catalog', operation: 'relations.list', target: input.target, search: 'item', after: { schema: 'public', name: 'item1' },
        } } });
    });

    it('retains two oversized cells and their exact ranges alongside the editable row key', () => {
        const operand = DatabaseOperationInputV1Schema.parse({ ...input, columns: ['id', 'left', 'right'] });
        const large = 'x'.repeat(25_000_000);
        const original = DatabaseOperationResultV1Schema.parse({ ok: true, operation: 'rows.read', result: {
            columns: [columns[0], { ...columns[1], name: 'left' }, { ...columns[1], name: 'right' }],
            rows: [{ cells: [{ type: 'integer', value: '1' }, { type: 'text', value: large }, { type: 'text', value: large }],
                identity: { key: [{ column: 'id', value: { type: 'integer', value: '1' } }] } }], completeness: { complete: true },
        } });
        const value = fitted(operand, original);
        if (!value.ok || value.operation !== 'rows.read') throw new Error('Expected retained row');
        expect(value.result.rows).toHaveLength(1);
        expect(value.result.rows[0]!.identity).toEqual({ key: [{ column: 'id', value: { type: 'integer', value: '1' } }] });
        expect(value.result.rows[0]!.cells.slice(1)).toEqual([expect.objectContaining({ type: 'partial', valueType: 'text',
            range: expect.objectContaining({ offset: 0, total: 25_000_000 }) }), expect.objectContaining({ type: 'partial', valueType: 'text',
            range: expect.objectContaining({ offset: 0, total: 25_000_000 }) })]);
        expect(value.result.completeness).toMatchObject({ complete: false, continuation: { kind: 'cell' } });
    });

    it('settles an unpageable first catalog name instead of returning an empty page with no progress', () => {
        const operand = DatabaseOperationInputV1Schema.parse({ operation: 'relations.list', target: input.target, schema: 'main', page: { rows: 1 } });
        const original = DatabaseOperationResultV1Schema.parse({ ok: true, operation: 'relations.list', relations: [
            { relation: { schema: 'main', name: 'n'.repeat(13_000_000) }, kind: 'table' },
        ], completeness: { complete: true } });
        if (!original.ok || original.operation !== 'relations.list') throw new Error('catalog fixture');
        // The name fits once but cannot also be carried as its after operand.
        expect(fitted(operand, { ...original, completeness: { complete: false, reason: 'page', continuation: {
            kind: 'catalog', operation: 'relations.list', target: input.target, schema: 'main', after: { schema: 'main', name: 'n'.repeat(13_000_000) },
        } } })).toMatchObject({ ok: false, status: 'failed', code: 'database_response_envelope' });
    });

    it('retains a backward page suffix and resumes from its first row without skipping unseen rows', () => {
        const operand = DatabaseOperationInputV1Schema.parse({ ...input, page: { rows: 3, continuation: {
            kind: 'keyset', direction: 'backward', binding: { target: input.target, relation: { schema: 'public', name: 'items' }, columns: ['id', 'body'], order: [] },
            values: [{ column: 'id', value: { type: 'integer', value: '3' } }],
        } } });
        const value = fitted(operand, rows(['x'.repeat(13_000_000), 'y'.repeat(13_000_000)]));
        expect(value).toMatchObject({ result: { rows: [{ cells: [{ type: 'integer', value: '2' }, { type: 'text' }] }],
            completeness: { continuation: { kind: 'keyset', direction: 'backward', values: [{ column: 'id', value: { type: 'integer', value: '2' } }] } },
        } });
    });

    it('keeps SQL recovery usable when the admitted request operand cannot fit inside a reply', () => {
        const operand = DatabaseOperationInputV1Schema.parse({ operation: 'statement.run', target: input.target, mode: 'read',
            statement: { sql: `SELECT id, body FROM items /*${'x'.repeat(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES)}*/`, parameters: [] }, demand: { rows: 1 } });
        const request = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'large-read',
            target: { kind: 'machine', machineId: 'm' }, input: operand });
        expect(isExternalActionRequestWithinLimit(request)).toBe(true);
        const native = rows(['y'.repeat(25_000_000)]);
        if (!native.ok || native.operation !== 'rows.read') throw new Error('native row fixture');
        const inline = { ok: true as const, operation: 'statement.run' as const, results: [{ ...native.result, rows: [],
            completeness: { complete: false as const, reason: 'response_envelope' as const, continuation: {
                kind: 'rerun' as const, snapshot: false as const, input: operand, demand: { rows: 2 },
            } } }] };
        expect(isExternalActionResultWithinResponseEnvelopeLimitV1(inline)).toBe(false);
        const value = fitted(operand, { ok: true, operation: 'statement.run', results: [{ ...native.result,
            rows: native.result.rows.map(row => ({ cells: row.cells })), command: 'SELECT' }] });
        expect(value).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{}, { type: 'partial' }] }],
            completeness: { complete: false, continuation: { kind: 'rerun', snapshot: false, input: 'original' } } }] });
    }, 30_000);

    it('makes cell-range progress when a prefix needs far more JSON escaping than the rest of the value', () => {
        // 40MB escaped JSON; the initial ratio estimates a 9MB prefix whose
        // 11MB overage used to erase the whole range instead of making progress.
        const value = fitted(input, rows(['\u0000'.repeat(5_000_000) + 'x'.repeat(10_000_000)]));
        if (!value.ok || value.operation !== 'rows.read') throw new Error('Expected retained row');
        const cell = value.result.rows[0]?.cells[1];
        expect(cell?.type).toBe('partial');
        if (cell?.type !== 'partial') return;
        expect(cell.range.length).toBeGreaterThan(0);
        expect(value.result.completeness).toMatchObject({ continuation: { kind: 'cell', range: { offset: cell.range.length } } });
    });

    it('delivers an explicitly incomplete successful prefix when settled statement summaries themselves exceed the envelope', () => {
        // Establish the producer's list-completeness contract before exercising
        // the real byte boundary; absence otherwise means every entry arrived.
        DatabaseOperationResultV1Schema.parse({ ok: true, operation: 'statement.run', results: [],
            completeness: { complete: false, reason: 'response_envelope' } });
        const entry = { columns: [], rows: [], command: 'UPDATE', affectedRows: '1', completeness: { complete: true as const } };
        const framing = { ok: true as const, operation: 'statement.run' as const, results: [] };
        const framingBytes = measureExternalActionResultResponseEnvelopeUtf8BytesV1(framing);
        const entryBytes = measureExternalActionResultResponseEnvelopeUtf8BytesV1({ ...framing, results: [entry] }) - framingBytes;
        const count = Math.ceil((EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES - framingBytes) / (entryBytes + 1)) + 1;
        const single = DatabaseOperationInputV1Schema.parse({ operation: 'statement.run', target: input.target, mode: 'write',
            executionMode: 'transaction', statements: [{ sql: 'UPDATE items SET body = body', parameters: [] }] });
        if (single.operation !== 'statement.run' || single.mode !== 'write') throw new Error('write fixture');
        const operand = { ...single, statements: Array.from({ length: count }, () => single.statements[0]!) };
        // Real native acknowledgement shape, repeated to cross the actual shared
        // transport boundary, without a synthetic limit or internal mock.
        const value = fitted(operand, { ...framing, results: Array.from({ length: count }, () => ({ ...entry })) });
        if (!value.ok || value.operation !== 'statement.run') throw new Error('Settled writes must remain successful');
        expect(value).toHaveProperty('completeness', { complete: false, reason: 'response_envelope' });
        expect(value.results.length).toBeGreaterThan(0);
        expect(value.results.length).toBeLessThan(count);
        expect(value.results.every(result => result.command === 'UPDATE' && result.affectedRows === '1')).toBe(true);
        expect(value.results.every(result => !('continuation' in result.completeness))).toBe(true);
    // The real envelope fixture measured 5.36–13.45s under shared load. Use the
    // existing 30s allowance of the canonical Action envelope boundary tests.
    }, 30_000);
});
