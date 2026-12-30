import { describe, expect, it } from 'vitest';
import { decodePostgresqlResult, executePostgresqlOperation, postgresqlParameter, quotePostgresqlIdentifier, type PostgresqlCompiledStatement } from './operations.js';

describe('PostgreSQL typed native frames', () => {
    it('refuses a missing value before sending an earlier sequence change', async () => {
        const submitted: PostgresqlCompiledStatement[] = [];
        const run = (withValue: boolean) => executePostgresqlOperation({
            operation: 'statement.run', target: { kind: 'connection', ownerAccountId: 'a', connectionId: 's' },
            mode: 'write', executionMode: 'transaction', statements: [
                { sql: "SELECT setval('items_id_seq', $1::bigint)", parameters: [{ type: 'integer', value: '10' }] },
                { sql: "UPDATE items SET note=COALESCE($1, $1, '$2')", parameters: withValue ? [{ type: 'null' }] : [] },
            ],
        }, async statement => {
            submitted.push(statement);
            return { fields: [], rows: [], command: 'UPDATE', rowCount: 1 };
        });
        await expect(run(false)).rejects.toMatchObject({ failure: { code: 'invalid_parameters', reason: 'missing_parameter_value' } });
        expect(submitted).toEqual([]);
        await expect(run(true)).resolves.toMatchObject({ ok: true });
        expect(submitted.map(statement => statement.values)).toEqual([['10'], [null]]);
    });

    it('keeps duplicate labels, SQL NULL, empty text, JSON null and exact native numbers distinct', () => {
        const fields = [
            { name: 'same', dataTypeID: 20 }, { name: 'same', dataTypeID: 25 },
            { name: 'empty', dataTypeID: 25 }, { name: 'json', dataTypeID: 3802 },
            { name: 'number', dataTypeID: 1700 }, { name: 'bytes', dataTypeID: 17 },
            { name: 'time', dataTypeID: 1184 }, { name: 'flag', dataTypeID: 16 },
        ];
        expect(decodePostgresqlResult({ fields, rows: [['9223372036854775807', null, '', 'null', '123.000000000000000001', '\\x00ff', '2026-11-16 12:34:56.123456+00', 'f']], command: 'SELECT', rowCount: 1 })).toEqual({
            columns: [
                { name: 'same', nativeType: 'int8', semanticType: 'integer' },
                { name: 'same', nativeType: 'text', semanticType: 'text' },
                { name: 'empty', nativeType: 'text', semanticType: 'text' },
                { name: 'json', nativeType: 'jsonb', semanticType: 'json' },
                { name: 'number', nativeType: 'numeric', semanticType: 'decimal' },
                { name: 'bytes', nativeType: 'bytea', semanticType: 'binary' },
                { name: 'time', nativeType: 'timestamptz', semanticType: 'temporal' },
                { name: 'flag', nativeType: 'bool', semanticType: 'boolean' },
            ],
            rows: [{ cells: [
                { type: 'integer', value: '9223372036854775807' }, { type: 'null' },
                { type: 'text', value: '' }, { type: 'json', value: 'null' },
                { type: 'decimal', value: '123.000000000000000001' },
                { type: 'binary', encoding: 'base64', value: 'AP8=' },
                { type: 'temporal', nativeType: 'timestamptz', value: '2026-11-16 12:34:56.123456+00' },
                { type: 'boolean', value: false },
            ] }], command: 'SELECT', affectedRows: '1', completeness: { complete: true },
        });
        expect(decodePostgresqlResult({ fields, rows: [], command: 'SELECT', rowCount: 0 }).columns).toHaveLength(8);
    });

    it('quotes identifiers and binds values without confusing DEFAULT, SQL NULL or JSON null', () => {
        expect(quotePostgresqlIdentifier('a"b')).toBe('"a""b"');
        expect(postgresqlParameter({ type: 'null' })).toBeNull();
        expect(postgresqlParameter({ type: 'json', value: 'null' })).toBe('null');
        expect(postgresqlParameter({ type: 'integer', value: '9223372036854775807' })).toBe('9223372036854775807');
        expect(postgresqlParameter({ type: 'binary', encoding: 'base64', value: 'AP8=' })).toEqual(Buffer.from([0, 255]));
    });
});
