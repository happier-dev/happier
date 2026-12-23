import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/plugin-sdk/actions/external-action-limits';
import type { DatabaseRowsReadInputV1 } from '@happier-dev/plugin-sdk/database';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { expect, it } from 'vitest';

import { executeSqliteOperation, registerSqliteOperationFunctions, type SqliteNativeValue, type SqliteQuery } from './operations.js';

it.each([
    { layout: 'id INTEGER PRIMARY KEY', pageRows: 2, kind: 'keyset' },
    { layout: 'id INTEGER PRIMARY KEY', pageRows: 1, kind: 'keyset' },
    { layout: 'id INTEGER', pageRows: 2, kind: 'offset' },
] as const)('pages past a partial first row with $kind at page size $pageRows', ({ layout, pageRows, kind }) => {
    const db = openSqliteDatabaseSync(':memory:');
    try {
        db.exec(`CREATE TABLE items (${layout}, body TEXT); INSERT INTO items VALUES (2, 'next');`);
        const body = 'x'.repeat(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES + 1);
        db.prepare('INSERT INTO items VALUES (1, ?)').run(body);
        const query: SqliteQuery = statement => {
            const prepared = db.prepare(statement.text, statement);
            return { columns: prepared.columns(), rows: prepared.values(...statement.values) as SqliteNativeValue[][], changes: null };
        };
        const input: DatabaseRowsReadInputV1 = { operation: 'rows.read', target: createDatabaseDescriptorV1Fixture().target,
            relation: { schema: 'main', name: 'items' }, columns: ['id', 'body'],
            order: [{ column: 'id', direction: 'asc' }], page: { rows: pageRows } };
        const first = executeSqliteOperation(input, query);
        if (!first.ok || first.operation !== 'rows.read' || first.result.completeness.complete) {
            throw new Error('Expected an incomplete first page');
        }
        expect(first.result.rows).toHaveLength(1);
        const row = first.result.rows[0]!;
        const cell = row.cells[1];
        if (cell?.type !== 'partial' || cell.range.total === undefined) throw new Error('Expected a partial cell');
        if (kind === 'keyset') {
            if (!row.identity) throw new Error('Expected the key for full-value demand');
            const offset = cell.range.offset + cell.range.length;
            const rest = executeSqliteOperation({ operation: 'cell.read', target: input.target, relation: input.relation,
                key: row.identity.key, column: 'body', range: { offset, length: cell.range.total - offset, unit: 'utf8_bytes' } }, query);
            if (!rest.ok || rest.operation !== 'cell.read' || !('value' in rest.value)) {
                throw new Error('Expected the remaining cell bytes');
            }
            expect(cell.value + rest.value.value === body).toBe(true);
        }

        const continuation = first.result.completeness.continuation;
        if (continuation?.kind !== kind) throw new Error(`Expected an advancing ${kind} continuation`);
        expect(executeSqliteOperation({ ...input, page: { rows: pageRows, continuation } }, query)).toMatchObject({
            ok: true, operation: 'rows.read', result: { rows: [{ cells: [{ value: '2' }, { value: 'next' }] }], completeness: { complete: true } },
        });
        if (kind === 'keyset') {
            expect(executeSqliteOperation({ ...input, filter: { kind: 'comparison', column: 'id', operator: 'eq',
                value: { type: 'integer', value: '1' } } }, query)).toMatchObject({ ok: true, operation: 'rows.read',
                result: { completeness: { continuation: { kind: 'cell' } } } });
        }
    } finally { db.close(); }
});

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

it('skips the primary-index read for a keyless page and observes an externally added primary key', () => {
    const db = openSqliteDatabaseSync(':memory:');
    try {
        db.exec(`CREATE TABLE items (id INTEGER, body TEXT);
            CREATE INDEX items_body ON items(body);
            INSERT INTO items VALUES (7, 'before'), (8, 'next');`);
        let reads = 0;
        const query: SqliteQuery = statement => {
            reads++;
            const prepared = db.prepare(statement.text, statement);
            return { columns: prepared.columns(), rows: prepared.values(...statement.values) as SqliteNativeValue[][], changes: null };
        };
        const input: DatabaseRowsReadInputV1 = { operation: 'rows.read', target: createDatabaseDescriptorV1Fixture().target,
            relation: { schema: 'main', name: 'items' }, columns: ['id', 'body'], order: [{ column: 'id', direction: 'asc' }],
            page: { rows: 1 } };
        const view = () => executeSqliteOperation(input, query);
        const first = view();
        expect(first).toMatchObject({ ok: true, operation: 'rows.read', result: {
            rows: [{ cells: [{ value: '7' }, { value: 'before' }] }], completeness: { continuation: { kind: 'offset' } },
        } });
        expect.soft(reads).toBe(3);
        reads = 0;
        expect(view()).toEqual(first);
        expect.soft(reads).toBe(3);

        db.exec(`DROP TABLE items;
            CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT);
            INSERT INTO items VALUES (6, 'changed'), (8, 'next');`);
        reads = 0;
        const changed = view();
        expect(changed).toMatchObject({ ok: true, operation: 'rows.read', result: {
            rows: [{ cells: [{ value: '6' }, { value: 'changed' }], identity: { key: [{ column: 'id', value: { type: 'integer', value: '6' } }] } }],
            completeness: { continuation: { kind: 'keyset' } },
        } });
        expect(reads).toBe(4);
    } finally { db.close(); }
});

it('projects only the cell and composite key columns on repeated SQLite reads', () => {
    const db = openSqliteDatabaseSync(':memory:');
    try {
        const extraColumns = Array.from({ length: 64 }, (_, index) => `extra_${index} TEXT`).join(',');
        db.exec(`CREATE TABLE items (id TEXT COLLATE NOCASE, tenant TEXT, body TEXT, ${extraColumns},
            PRIMARY KEY (id, tenant)) WITHOUT ROWID;
            INSERT INTO items (id, tenant, body) VALUES ('Example', 'a', 'hello');`);
        const catalogRows: number[] = [];
        const query: SqliteQuery = statement => {
            const prepared = db.prepare(statement.text, statement);
            const rows = prepared.values(...statement.values) as SqliteNativeValue[][];
            if (statement.text.includes('pragma_table_xinfo')) catalogRows.push(rows.length);
            return { columns: prepared.columns(), rows, changes: null };
        };
        const input = { operation: 'cell.read', target: createDatabaseDescriptorV1Fixture().target,
            relation: { schema: 'main', name: 'items' }, column: 'body', key: [
                { column: 'id', value: { type: 'text', value: 'EXAMPLE' } },
                { column: 'tenant', value: { type: 'text', value: 'a' } },
            ], range: { offset: 0, length: 2, unit: 'utf8_bytes' } } as const;
        const first = executeSqliteOperation(input, query);
        expect(first).toMatchObject({ ok: true, operation: 'cell.read', value: { type: 'partial', valueType: 'text', value: 'he' } });
        expect(executeSqliteOperation(input, query)).toEqual(first);

        db.exec(`UPDATE items SET body = X'686579' WHERE id = 'Example' AND tenant = 'a';`);
        const changed = executeSqliteOperation({ ...input, range: { ...input.range, unit: 'bytes' } }, query);
        expect(changed).toMatchObject({ ok: true, operation: 'cell.read', value: { type: 'partial', valueType: 'binary', value: 'aGU=' } });
        expect(catalogRows).toEqual([3, 3, 3]);
    } finally { db.close(); }
});

it('pages a Unicode case-insensitive cross-schema catalog with one native statement per page, including duplicate names', () => {
    const db = openSqliteDatabaseSync(':memory:');
    try {
        registerSqliteOperationFunctions(db);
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
