import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

let harness: LightSqliteHarness;

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-session-delete-cost-',
        initAuth: false, initEncrypt: false, initFiles: false,
    });
}, 120_000);

afterAll(async () => {
    await harness?.close();
});

// Deleting a row makes the database look for it in every table that points at
// it. Without an index that is a pass over the whole table.
it.each(['Session', 'AccountPetPackage'])('finds what points at a deleted %s without reading whole tables', (parent) => {
    const connection = new DatabaseSync(harness.dbPath, { readOnly: true });
    try {
        const links = new Map<string, { child: string; fields: string[] }>();
        for (const { child, id, field } of connection.prepare(`
            SELECT t.name AS child, f.id, f."from" AS field FROM sqlite_schema t, pragma_foreign_key_list(t.name) f
            WHERE t.type = 'table' AND f."table" = ? ORDER BY t.name, f.id, f.seq`).all(parent)) {
            const link = links.get(`${child}:${id}`) ?? { child: String(child), fields: [] };
            link.fields.push(String(field));
            links.set(`${child}:${id}`, link);
        }
        const wholeTableReads = [...links.values()].filter(({ child, fields }) => connection
            .prepare(`EXPLAIN QUERY PLAN SELECT rowid FROM "${child}" WHERE ${fields.map(field => `"${field}" = ?`).join(' AND ')}`)
            .all(...fields.map(() => null))
            .some(row => String(row.detail).startsWith('SCAN')));
        expect(links.size).toBeGreaterThan(0);
        expect(wholeTableReads).toEqual([]);
    } finally {
        connection.close();
    }
});
