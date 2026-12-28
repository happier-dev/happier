import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { compileSqliteStatsV1 } from './stats.js';

it.each([true, false])('lists user tables and indexes starting with sqlite (dbstat=%s)', dbstat => {
    const db = new DatabaseSync(':memory:');
    try {
        db.exec(`CREATE TABLE sqliteJobs (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT);
            CREATE INDEX sqliteJobsValue ON sqliteJobs(value);
            INSERT INTO sqliteJobs (value) VALUES ('ready');
            ANALYZE;`);
        const selection = { schema: 'main', page: { rows: 10 } };
        for (const [group, column, expected] of [
            ['tables', 'relation_name', 'sqliteJobs'],
            ['indexes', 'index_name', 'sqliteJobsValue'],
        ] as const) {
            const plan = compileSqliteStatsV1({ kind: 'stats.read', group, selection }, { dbstat });
            if (plan.status !== 'compiled') throw new Error('Expected compiled SQLite stats');
            const statement = plan.statements[0]!;
            const bindings = Object.fromEntries(statement.parameters.map((value, index) => [`?${index + 1}`, value]));
            expect(db.prepare(statement.sql).all(bindings).map(row => row[column])).toEqual([expected]);
        }
    } finally { db.close(); }
});

it('projects SQLite index details only for the selected page and lookahead', () => {
    const db = new DatabaseSync(':memory:');
    try {
        db.exec('PRAGMA trusted_schema = ON; CREATE TABLE items (id INTEGER, value TEXT)');
        const names = Array.from({ length: 60 }, (_, index) => `items_${String(index + 10).padStart(2, '0')}`);
        for (const name of names) db.exec(`CREATE INDEX ${name} ON items (value)`);

        // Wrap a snapshot of native dbstat rows to count which indexes SQLite actually measures.
        const measured = new Set<string>();
        db.function('measure_index_page', { useBigIntArguments: true }, (name, bytes) => {
            measured.add(String(name));
            return bytes;
        });
        db.exec(`CREATE TABLE sampled_pages AS SELECT name, pgsize FROM dbstat;
            CREATE VIRTUAL TABLE temp.native_fixture_dbstat USING dbstat(main);
            CREATE VIEW dbstat AS SELECT name, measure_index_page(name, pgsize) AS pgsize FROM sampled_pages;`);

        const read = (offset: number, selected: readonly string[]) => {
            measured.clear();
            const plan = compileSqliteStatsV1({ kind: 'stats.read', group: 'indexes', selection: {
                schema: 'main', search: 'items', page: { rows: 2, offset },
            } }, { dbstat: true });
            if (plan.status !== 'compiled') throw new Error('Expected compiled index stats');
            const statement = plan.statements[0]!;
            const bindings = Object.fromEntries(statement.parameters.map((value, index) => [`?${index + 1}`, value]));
            expect(db.prepare(statement.sql).all(bindings)).toMatchObject(selected.map(name => ({
                index_name: name, columns_json: '["value"]', size_bytes: expect.stringMatching(/^[1-9]\d*$/u),
            })));
            return measured.size;
        };
        const offset = 12;
        const original = names.slice(offset, offset + 3);
        const first = read(offset, original);
        const unchanged = read(offset, original);
        db.exec(`CREATE INDEX items_00 ON items (value);
            INSERT INTO sampled_pages SELECT name, pgsize FROM native_fixture_dbstat WHERE name = 'items_00'`);
        const changed = read(offset, names.slice(offset - 1, offset + 2));
        expect([first, unchanged, changed]).toEqual([3, 3, 3]);
    } finally { db.close(); }
});
