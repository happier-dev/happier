import { describe, expect, it } from 'vitest';
import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { executePostgresqlOperation, type PostgresqlQuery } from './postgresql/operations.js';
import { executeMysqlOperation, type MysqlQuery } from './mysql/operations.js';

const target = { kind: 'connection', ownerAccountId: 'a', connectionId: 's' } as const;
const input = { operation: 'relations.list', target, schema: 'app', page: { rows: 3 } } as const;

describe('catalog directory metrics', () => {
    it('returns PostgreSQL heap/table/index/total bytes and leaves unknown estimates absent in one catalog read', async () => {
        let reads = 0;
        // The native query is the process boundary; the operation and schema stay real.
        const query: PostgresqlQuery = async () => {
            reads++;
            return { fields: [], command: 'SELECT', rowCount: 2,
                rows: [['known', 'r', 'app', '9007199254740993', '10', '20', '30', '50'], ['unknown', 'v', 'app', null, null, null, null, null]] };
        };
        const result = DatabaseOperationResultV1Schema.parse(await executePostgresqlOperation(input, query));
        expect(result).toMatchObject({ ok: true, relations: [
            { estimatedRows: '9007199254740993', size: { bytes: '50', relationBytes: '10', tableBytes: '20', indexBytes: '30', measurement: 'table_bytes_estimate' } },
            { relation: { name: 'unknown' } },
        ] });
        if (!result.ok || result.operation !== 'relations.list') throw new Error('Expected relations');
        expect(result.relations[1]).not.toHaveProperty('estimatedRows');
        expect(result.relations[1]).not.toHaveProperty('size');
        expect(reads).toBe(1);
    });

    it('labels MySQL table-byte estimates and preserves unknown sizes and row counts', async () => {
        let reads = 0;
        const fields = ['TABLE_NAME', 'TABLE_TYPE', 'TABLE_SCHEMA', 'estimated_rows', 'size_bytes', 'table_bytes', 'index_bytes']
            .map(name => ({ name, columnType: 253, characterSet: 45 }));
        const query: MysqlQuery = async ({ text, values }) => {
            reads++;
            const known = ['known', 'BASE TABLE', 'app'];
            const unknown = ['unknown', 'VIEW', 'app'];
            const measured = [[...known, '0', '9007199254741000', '9007199254740993', '7'], [...unknown, null, null, null, null]];
            if (!text.includes('estimated_rows')) return { fields: fields.slice(0, 3), rows: [known, unknown] };
            return { fields, rows: values.includes('known') ? measured.slice(0, 1) : measured };
        };
        const knownTable = { relation: { schema: 'app', name: 'known' }, kind: 'table', estimatedRows: '0',
            size: { bytes: '9007199254741000', tableBytes: '9007199254740993', indexBytes: '7', measurement: 'table_bytes_estimate' } };
        // The list a person looks through carries the same figures as the one table they open.
        expect(DatabaseOperationResultV1Schema.parse(await executeMysqlOperation(input, query))).toEqual({ ok: true, operation: 'relations.list',
            relations: [knownTable, { relation: { schema: 'app', name: 'unknown' }, kind: 'view' }], completeness: { complete: true } });
        expect(reads).toBe(1);
        expect(DatabaseOperationResultV1Schema.parse(await executeMysqlOperation({ ...input, exactName: 'known', page: { rows: 1 } }, query)))
            .toMatchObject({ ok: true, relations: [knownTable] });
        expect(reads).toBe(2);
    });
});
