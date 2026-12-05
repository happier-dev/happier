import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { expect, it } from 'vitest';

import { executeSqliteOperation, registerSqliteOperationFunctions, type SqliteNativeValue, type SqliteQuery } from './operations.js';

it('keeps page and cell statement counts independent of SQLite secondary indexes', () => {
    const db = openSqliteDatabaseSync(':memory:');
    try {
        db.exec(`CREATE TABLE parent (id INTEGER PRIMARY KEY);
            CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT, parent_id INTEGER REFERENCES parent(id));
            INSERT INTO items (id, body) VALUES (7, 'a' || char(65279) || 'hi'), (8, 'next');
            CREATE INDEX items_body ON items(body);
            CREATE INDEX items_parent ON items(parent_id);
            CREATE INDEX items_lower_body ON items(lower(body)) WHERE body IS NOT NULL;`);
        const target = createDatabaseDescriptorV1Fixture().target;
        const relation = { schema: 'main', name: 'items' };
        const statements: string[] = [];
        const query: SqliteQuery = statement => {
            statements.push(statement.text);
            const prepared = db.prepare(statement.text, statement);
            // The native adapter returns SQLite storage values in column order.
            return { columns: prepared.columns(), rows: prepared.values(...statement.values) as SqliteNativeValue[][], changes: null };
        };
        const structure = executeSqliteOperation({ operation: 'relation.structure', target, relation }, query);
        expect(structure).toMatchObject({ ok: true, structure: {
            primaryKey: ['id'], indexes: expect.arrayContaining([{ name: 'items_lower_body', unique: false, primary: false,
                columns: [{ kind: 'expression', expression: 'lower(body)', direction: 'asc' }], predicate: 'body IS NOT NULL' }]),
            foreignKeys: [{ name: 'items_fk_0', columns: ['parent_id'] }],
        } });
        expect.soft(statements.splice(0)).toHaveLength(4);

        const page = executeSqliteOperation({ operation: 'rows.read', target, relation, columns: ['id'], order: [], page: { rows: 1 } }, query);
        expect(page).toMatchObject({ ok: true, result: {
            rows: [{ identity: { key: [{ column: 'id', value: { type: 'integer', value: '7' } }] } }],
            completeness: { continuation: { kind: 'keyset' } },
        } });
        expect.soft(statements.splice(0)).toHaveLength(4);
        const cell = executeSqliteOperation({ operation: 'cell.read', target, relation, column: 'body',
            key: [{ column: 'id', value: { type: 'integer', value: '7' } }], range: { unit: 'utf8_bytes', offset: 1, length: 5 } }, query);
        expect(cell).toMatchObject({ ok: true, value: { type: 'partial', valueType: 'text', value: '\uFEFFhi', range: { offset: 1, length: 5 } } });
        expect.soft(statements.at(-1)?.match(/CAST\(/gu)).toHaveLength(1);
        expect(statements.splice(0)).toHaveLength(4);

        const edit = executeSqliteOperation({ operation: 'edits.apply', target, relation, changes: [
            { kind: 'insert', values: [{ column: 'body', value: { kind: 'value', cell: { type: 'text', value: 'new' } } }] },
        ] }, statement => {
            if (statement.text.startsWith('INSERT')) {
                statements.push(statement.text);
                const prepared = db.prepare(statement.text, statement);
                return { columns: [], rows: [], changes: BigInt(prepared.run(...statement.values).changes) };
            }
            return query(statement);
        });
        expect(edit).toMatchObject({ ok: true, inserted: '1' });
        expect(statements).toHaveLength(4);
    } finally { db.close(); }
});

it('pages a Unicode case-insensitive cross-schema catalog with one native statement per page, including duplicate names', () => {
    const db = openSqliteDatabaseSync(':memory:');
    try {
        registerSqliteOperationFunctions(db, false);
        db.exec(`ATTACH DATABASE ':memory:' AS archive;
            CREATE TABLE main.Équipe (id INTEGER);
            CREATE VIEW archive.Équipe AS SELECT 1 AS id;
            CREATE TABLE archive.equipe (id INTEGER);`);
        const target = createDatabaseDescriptorV1Fixture().target;
        let reads = 0;
        const query: SqliteQuery = statement => {
            reads++;
            const prepared = db.prepare(statement.text, statement);
            return { columns: prepared.columns(), rows: prepared.values(...statement.values) as SqliteNativeValue[][], changes: null };
        };
        const search = { operation: 'relations.list', target, search: 'équipe' } as const;
        const first = executeSqliteOperation({ ...search, page: { rows: 1 } }, query);
        expect(first).toMatchObject({ ok: true, relations: [{ relation: { schema: 'archive', name: 'Équipe' }, kind: 'view' }],
            completeness: { complete: false, continuation: { after: { schema: 'archive', name: 'Équipe' } } } });
        expect(reads).toBe(1);
        if (!first.ok || first.operation !== 'relations.list' || first.completeness.complete ||
            first.completeness.continuation?.kind !== 'catalog' || first.completeness.continuation.operation !== 'relations.list') {
            throw new Error('Expected a relation cursor');
        }
        const next = executeSqliteOperation({ ...search, page: { rows: 1, after: first.completeness.continuation.after } }, query);
        expect(next).toMatchObject({ ok: true, relations: [{ relation: { schema: 'main', name: 'Équipe' }, kind: 'table' }],
            completeness: { complete: true } });
        expect(reads).toBe(2);
    } finally { db.close(); }
});
