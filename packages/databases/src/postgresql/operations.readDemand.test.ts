import { describe, expect, it } from 'vitest';
import { executePostgresqlOperation, type PostgresqlQuery } from './operations.js';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { POSTGRESQL_WORKBENCH_READ_PREFIX } from './workbenchIdentity.js';

describe('PostgreSQL page and cell demand', () => {
    it('decodes built-in array columns without a query for native type names', async () => {
        const target = createDatabaseDescriptorV1Fixture().target;
        const sql = "SELECT ARRAY[1,2] AS ids, ARRAY['one','two'] AS labels, ARRAY[TRUE,FALSE] AS flags";
        const statements: string[] = [];
        const query: PostgresqlQuery = async ({ text }) => {
            statements.push(text);
            return text === sql
                ? { fields: [{ name: 'ids', dataTypeID: 1007 }, { name: 'labels', dataTypeID: 1009 }, { name: 'flags', dataTypeID: 1000 }],
                    rows: [['{1,2}', '{one,two}', '{t,f}']], command: 'SELECT', rowCount: 1 }
                : { fields: [{ name: 'oid', dataTypeID: 25 }, { name: 'native_type', dataTypeID: 25 }],
                    rows: [['1007', 'integer[]'], ['1009', 'text[]'], ['1000', 'boolean[]']], command: 'SELECT', rowCount: 3 };
        };
        const result = await executePostgresqlOperation({ operation: 'statement.run', target, mode: 'read',
            statement: { sql, parameters: [] } }, query);

        expect(result).toMatchObject({
            ok: true, results: [{ columns: [
                { nativeType: 'integer[]', semanticType: 'unknown' },
                { nativeType: 'text[]', semanticType: 'unknown' },
                { nativeType: 'boolean[]', semanticType: 'unknown' },
            ], rows: [{ cells: [
                { type: 'text', value: '{1,2}' }, { type: 'text', value: '{one,two}' }, { type: 'text', value: '{t,f}' },
            ] }] }],
        });
        expect(statements).toEqual([sql]);
    });

    it('resolves repeated enum columns in one catalogue read and skips it for built-in results', async () => {
        const target = createDatabaseDescriptorV1Fixture().target;
        const statements: string[] = [];
        const query: PostgresqlQuery = async ({ text }) => {
            statements.push(text);
            if (text === 'SELECT 1 AS id') {
                return { fields: [{ name: 'id', dataTypeID: 23 }], rows: [['1']], command: 'SELECT', rowCount: 1 };
            }
            if (text === 'SELECT status, status AS previous, id FROM invoices') {
                return {
                    fields: [{ name: 'status', dataTypeID: 16541 }, { name: 'previous', dataTypeID: 16541 }, { name: 'id', dataTypeID: 23 }],
                    rows: [['paid', 'paid', '1'], ['draft', 'draft', '2']], command: 'SELECT', rowCount: 2,
                };
            }
            return { fields: [{ name: 'oid', dataTypeID: 25 }, { name: 'native_type', dataTypeID: 25 }],
                rows: [['16541', 'invoice_status']], command: 'SELECT', rowCount: 1 };
        };
        const read = (sql: string) => executePostgresqlOperation({ operation: 'statement.run', target, mode: 'read',
            statement: { sql, parameters: [] } }, query);

        expect(await read('SELECT 1 AS id')).toMatchObject({
            ok: true, results: [{ columns: [{ nativeType: 'int4' }] }],
        });
        expect(statements.splice(0)).toHaveLength(1);

        expect(await read('SELECT status, status AS previous, id FROM invoices')).toMatchObject({
            ok: true,
            results: [{
                columns: [
                    { name: 'status', nativeType: 'invoice_status' },
                    { name: 'previous', nativeType: 'invoice_status' },
                    { name: 'id', nativeType: 'int4' },
                ],
                rows: [{ cells: [{ type: 'text', value: 'paid' }, { type: 'text', value: 'paid' }, { type: 'integer', value: '1' }] },
                    { cells: [{ type: 'text', value: 'draft' }, { type: 'text', value: 'draft' }, { type: 'integer', value: '2' }] }],
            }],
        });
        expect(statements).toHaveLength(2);
    });

    it('reads only columns and primary-key metadata per page and cell while Structure keeps its foreign keys', async () => {
        const relation = { schema: 'public', name: 'items' };
        const target = createDatabaseDescriptorV1Fixture().target;
        const queries: string[] = [];
        const query: PostgresqlQuery = async ({ text }) => {
            queries.push(text);
            const sql = text.startsWith(POSTGRESQL_WORKBENCH_READ_PREFIX) ? text.slice(POSTGRESQL_WORKBENCH_READ_PREFIX.length) : text;
            const fields = sql.startsWith('SELECT "id"') ? [{ name: 'id', dataTypeID: 20 }] : [];
            let rows: (string | null)[][];
            if (text.includes('SELECT selected.relkind')) rows = [['r',
                JSON.stringify([['id', '20', 'bigint', 'true', null, 'false'], ['body', '25', 'text', 'false', null, 'false']]),
                '["id"]', ...(text.includes('pg_catalog.pg_constraint') ? [
                    JSON.stringify([['items_pkey', 'true', 'true', '["id"]', null, '["id"]', '["asc"]']]),
                    JSON.stringify([['items_parent', 'public', 'parent', '["id"]', '["id"]', 'true']]), null,
                ] : [])]];
            else if (sql.startsWith('SELECT "id"')) rows = [['7'], ['8']];
            else if (sql.startsWith('SELECT substring')) rows = [['\\xefbbbf68', '5']];
            else throw new Error('Unexpected PostgreSQL statement');
            return { fields, rows, command: 'SELECT', rowCount: rows.length };
        };
        const structure = await executePostgresqlOperation({ operation: 'relation.structure', target, relation }, query);
        expect(structure).toMatchObject({ ok: true, structure: { primaryKey: ['id'], foreignKeys: [{ name: 'items_parent' }] } });
        expect.soft(queries.splice(0)).toHaveLength(1);

        const page = await executePostgresqlOperation({ operation: 'rows.read', target, relation, columns: ['id'], order: [], page: { rows: 1 } }, query);
        expect(page).toMatchObject({ ok: true, result: {
            rows: [{ identity: { key: [{ column: 'id', value: { type: 'integer', value: '7' } }] } }],
            completeness: { continuation: { kind: 'keyset' } },
        } });
        expect.soft(queries.splice(0)).toHaveLength(2);
        const cell = await executePostgresqlOperation({ operation: 'cell.read', target, relation, column: 'body',
            key: [{ column: 'id', value: { type: 'integer', value: '7' } }], range: { unit: 'utf8_bytes', offset: 0, length: 4 } }, query);
        expect(cell).toMatchObject({ ok: true, value: { type: 'partial', valueType: 'text', value: '\uFEFFh', range: { length: 4 } },
            completeness: { complete: false, continuation: { range: { offset: 4 } } } });
        expect.soft(queries.splice(0)).toHaveLength(2);
        const applied = await executePostgresqlOperation({ operation: 'edits.apply', target, relation,
            changes: [{ kind: 'insert', values: [] }] }, async statement => {
            if (statement.text.startsWith('INSERT ')) {
                queries.push(statement.text);
                return { fields: [], rows: [], command: 'INSERT', rowCount: 1 };
            }
            return query(statement);
        });
        expect(applied).toMatchObject({ ok: true, inserted: '1' });
        expect(queries).toHaveLength(2);
    });
});
