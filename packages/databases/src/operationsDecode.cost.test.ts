import { describe, expect, it, vi } from 'vitest';
import { decodeSqliteResult, executeSqliteOperation, type SqliteNativeResult } from './sqlite/operations.js';
import { decodePostgresqlResult, executePostgresqlOperation, type PostgresqlNativeResult } from './postgresql/operations.js';

describe('database result decode & column lookup cost contracts', () => {
    it('decodeSqliteResult resolves semanticType once per column instead of once per cell', () => {
        const colCount = 10;
        const rowCount = 500;
        const result: SqliteNativeResult = {
            columns: Array.from({ length: colCount }, (_, c) => ({
                name: `col_${c}`,
                type: c === 0 ? 'INTEGER' : c === 1 ? 'JSON' : 'TEXT',
            })),
            rows: Array.from({ length: rowCount }, (_, r) =>
                Array.from({ length: colCount }, (_, c) =>
                    c === 0 ? BigInt(r) : c === 1 ? '{"a":1}' : `val_${r}_${c}`,
                ),
            ),
            changes: null,
        };

        const upperSpy = vi.spyOn(String.prototype, 'toUpperCase');
        let decoded: ReturnType<typeof decodeSqliteResult>;
        let upperCalls = 0;
        try {
            decoded = decodeSqliteResult(result);
            upperCalls = upperSpy.mock.calls.length;
        } finally {
            upperSpy.mockRestore();
        }

        expect(decoded.rows).toHaveLength(rowCount);
        expect(decoded.rows[0]!.cells[0]).toEqual({ type: 'integer', value: '0' });
        expect(decoded.rows[0]!.cells[1]).toEqual({ type: 'json', value: '{"a":1}' });
        // Before: 5,010 toUpperCase() calls (10 for columns + 5,000 for cells).
        // After: 10 toUpperCase() calls (1 per column).
        expect(upperCalls).toBe(colCount);
    });

    it('decodePostgresqlResult resolves column OID metadata once per column instead of once per cell', () => {
        const colCount = 10;
        const rowCount = 500;
        let dataTypeIdReads = 0;
        const fields = Array.from({ length: colCount }, (_, c) => {
            const oid = c === 0 ? 20 : c === 1 ? 1184 : 25;
            return {
                name: `col_${c}`,
                get dataTypeID() {
                    dataTypeIdReads += 1;
                    return oid;
                },
            };
        });
        const result: PostgresqlNativeResult = {
            fields,
            rows: Array.from({ length: rowCount }, (_, r) =>
                Array.from({ length: colCount }, (_, c) =>
                    c === 0 ? String(r) : c === 1 ? '2026-12-07 00:00:00+00' : `val_${r}_${c}`,
                ),
            ),
            command: 'SELECT',
            rowCount,
        };

        const decoded = decodePostgresqlResult(result);
        expect(decoded.rows).toHaveLength(rowCount);
        expect(decoded.rows[0]!.cells[0]).toEqual({ type: 'integer', value: '0' });
        expect(decoded.rows[0]!.cells[1]).toEqual({ type: 'temporal', nativeType: 'timestamptz', value: '2026-12-07 00:00:00+00' });
        // Before: 5,020 reads (2x per column + 1x per cell). After: 10 reads (1x per column).
        expect(dataTypeIdReads).toBe(colCount);
    });

    it('executeSqliteOperation rows.read indexes wide-table columns in O(C) rather than O(C^2)', () => {
        const colCount = 80;
        const selected = Array.from({ length: colCount }, (_, c) => `col_${c}`);
        let columnNameReads = 0;
        const nativeCols = selected.map((name, c) => [c, name, 'TEXT', 1, null, c === 0 ? 1 : 0, 0]);
        const query = (stmt: { text: string }): SqliteNativeResult => {
            if (stmt.text.includes('sqlite_schema')) return { columns: [], rows: [['table', 'CREATE TABLE t (...)']], changes: null };
            if (stmt.text.includes('pragma_table_xinfo')) return { columns: [], rows: nativeCols, changes: null };
            if (stmt.text.includes('pragma_index_list')) return { columns: [], rows: [], changes: null };
            return {
                columns: selected.map((name) => ({ name, type: 'TEXT' })),
                rows: [selected.map((name) => `v_${name}`)],
                changes: null,
            };
        };

        const findSpy = vi.spyOn(Array.prototype, 'find');
        let res: ReturnType<typeof executeSqliteOperation>;
        let findCalls = 0;
        try {
            res = executeSqliteOperation(
                {
                    operation: 'rows.read',
                    target: { kind: 'connection', ownerAccountId: 'a', connectionId: 'db' },
                    relation: { schema: 'main', name: 'wide_table' },
                    columns: selected,
                    order: [],
                    page: { rows: 10 },
                },
                query,
            );
            findCalls = findSpy.mock.calls.length;
        } finally {
            findSpy.mockRestore();
        }
        void columnNameReads;
        expect(res.ok).toBe(true);
        // O(C) lookup via Map: no 80x Array.prototype.find scans over metadata.columns.
        expect(findCalls).toBeLessThanOrEqual(5);
    });

    it('executePostgresqlOperation rows.read indexes wide-table columns in O(C) rather than O(C^2)', async () => {
        const colCount = 80;
        const selected = Array.from({ length: colCount }, (_, c) => `col_${c}`);
        const metadataJson = JSON.stringify(selected.map((name) => [name, '25', 'text', 'true', null, 'false']));
        const pkJson = JSON.stringify(['col_0']);
        const query = async (stmt: { text: string }): Promise<PostgresqlNativeResult> => {
            if (stmt.text.includes('pg_catalog.pg_class')) {
                return { fields: [], rows: [['r', metadataJson, pkJson]], command: 'SELECT', rowCount: 1 };
            }
            return {
                fields: selected.map((name) => ({ name, dataTypeID: 25 })),
                rows: [selected.map((name) => `v_${name}`)],
                command: 'SELECT',
                rowCount: 1,
            };
        };

        const findSpy = vi.spyOn(Array.prototype, 'find');
        let res: Awaited<ReturnType<typeof executePostgresqlOperation>>;
        let findCalls = 0;
        try {
            res = await executePostgresqlOperation(
                {
                    operation: 'rows.read',
                    target: { kind: 'connection', ownerAccountId: 'a', connectionId: 'db' },
                    relation: { schema: 'public', name: 'wide_table' },
                    columns: selected,
                    order: [],
                    page: { rows: 10 },
                },
                query,
            );
            findCalls = findSpy.mock.calls.length;
        } finally {
            findSpy.mockRestore();
        }
        expect(res.ok).toBe(true);
        // O(C) lookup via Map: no 80x Array.prototype.find scans over metadata.columns.
        expect(findCalls).toBeLessThanOrEqual(5);
    });
});
