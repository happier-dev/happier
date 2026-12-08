import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { describe, expect, it } from 'vitest';
import { executeMysqlOperation, type MysqlNativeResult, type MysqlQuery } from './operations.js';

describe('MySQL page and cell demand', () => {
    it('reads only columns and primary-key metadata per page and cell while Structure keeps its foreign keys', async () => {
        const relation = { schema: 'app', name: 'items' };
        const target = createDatabaseDescriptorV1Fixture().target;
        const queries: string[] = [];
        const query: MysqlQuery = async ({ text }) => {
            queries.push(text);
            let rows: MysqlNativeResult['rows'];
            const fields = text.startsWith('SELECT `id`') ? [{ name: 'id', columnType: 8, characterSet: 63 }] : [];
            if (text.includes('WITH selected AS')) rows = [
                [0, 'BASE TABLE', 'YES', null, null, null, null, 0],
                [1, 'id', 'bigint', 'bigint', 'NO', null, '', 1],
                [1, 'body', 'text', 'text', 'YES', null, '', 2],
                [2, 'PRIMARY', '0', 'id', 'A', null, null, 1],
                ...(text.includes('information_schema.KEY_COLUMN_USAGE') ? [[3, 'items_parent', 'app', 'parent', 'id', 'id', null, 1]] : []),
            ];
            else if (text.startsWith('SELECT `id`')) rows = [['7'], ['8']];
            else if (text.includes('SUBSTRING(')) rows = [[Buffer.from('\uFEFFhi'), '5']];
            else throw new Error('Unexpected MySQL statement');
            return { rows, fields };
        };

        const structure = await executeMysqlOperation({ operation: 'relation.structure', target, relation }, query);
        expect(structure).toMatchObject({ ok: true, structure: { primaryKey: ['id'], foreignKeys: [{ name: 'items_parent' }] } });
        expect.soft(queries.splice(0)).toHaveLength(1);

        const page = await executeMysqlOperation({ operation: 'rows.read', target, relation, columns: ['id'], order: [], page: { rows: 1 } }, query);
        expect(page).toMatchObject({ ok: true, result: {
            rows: [{ identity: { key: [{ column: 'id', value: { type: 'integer', value: '7' } }] } }],
            completeness: { continuation: { kind: 'keyset' } },
        } });
        expect.soft(queries.splice(0)).toHaveLength(2);

        const cell = await executeMysqlOperation({ operation: 'cell.read', target, relation, column: 'body',
            key: [{ column: 'id', value: { type: 'integer', value: '7' } }], range: { unit: 'utf8_bytes', offset: 0, length: 5 } }, query);
        expect(cell).toMatchObject({ ok: true, value: { type: 'text', value: '\uFEFFhi' }, completeness: { complete: true } });
        expect.soft(queries.at(-1)?.match(/CAST\(/gu)).toHaveLength(1);
        expect.soft(queries.splice(0)).toHaveLength(2);
        const applied = await executeMysqlOperation({ operation: 'edits.apply', target, relation,
            changes: [{ kind: 'insert', values: [] }] }, async statement => {
            if (statement.text.startsWith('INSERT ')) {
                queries.push(statement.text);
                return { fields: [], rows: [], affectedRows: 1 };
            }
            return query(statement);
        });
        expect(applied).toMatchObject({ ok: true, inserted: '1' });
        expect(queries).toHaveLength(2);
    });
});
