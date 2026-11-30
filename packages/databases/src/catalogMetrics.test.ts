import { describe, expect, it } from 'vitest';
import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { executePostgresqlOperation, type PostgresqlQuery } from './postgresql/operations.js';
import { executeMysqlOperation, type MysqlQuery } from './mysql/operations.js';

const target = { kind: 'manual', accountId: 'a', installationId: 'i', projectKey: 'p', savedSecretId: 's',
    workspace: { serverId: 'h', machineId: 'm', workspaceId: 'w', rootPath: '/project' } } as const;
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
            if (!text.includes('estimated_rows')) return { fields: fields.slice(0, 3), rows: [known, unknown] };
            return { fields, rows: values.includes('known')
                ? [[...known, '0', '9007199254741000', '9007199254740993', '7']]
                : [[...unknown, null, null, null, null]] };
        };
        const bulk = DatabaseOperationResultV1Schema.parse(await executeMysqlOperation(input, query));
        expect(bulk).toEqual({ ok: true, operation: 'relations.list', relations: [
            { relation: { schema: 'app', name: 'known' }, kind: 'table' },
            { relation: { schema: 'app', name: 'unknown' }, kind: 'view' },
        ], completeness: { complete: true } });
        expect(reads).toBe(1);
        const exact = (exactName: string) => executeMysqlOperation({ ...input, exactName, page: { rows: 1 } }, query);
        expect(DatabaseOperationResultV1Schema.parse(await exact('known'))).toMatchObject({ ok: true, relations: [
            { estimatedRows: '0', size: { bytes: '9007199254741000', tableBytes: '9007199254740993', indexBytes: '7', measurement: 'table_bytes_estimate' } },
        ] });
        expect(DatabaseOperationResultV1Schema.parse(await exact('unknown'))).toEqual({ ok: true, operation: 'relations.list',
            relations: [{ relation: { schema: 'app', name: 'unknown' }, kind: 'view' }], completeness: { complete: true } });
        expect(reads).toBe(3);
    });
});
