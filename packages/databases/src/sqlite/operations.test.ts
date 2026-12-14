import { describe, expect, it } from 'vitest';
import { compileSqliteFilter, decodeSqliteResult, quoteSqliteIdentifier, sqliteParameter, type SqliteCompiledStatement } from './operations.js';

describe('SQLite native dialect', () => {
    it('keeps dynamic native storage values, declared empty-result metadata and lossless JSON/integer text', () => {
        const columns = [{ name: 'same', type: 'INTEGER' }, { name: 'same', type: 'TEXT' }, { name: 'json', type: 'JSON' }, { name: 'mixed', type: 'NUMERIC' }];
        expect(decodeSqliteResult({ columns, rows: [[9223372036854775807n, '', '{"n":9223372036854775807}', 'unchanged text']], changes: 0n })).toMatchObject({
            rows: [{ cells: [{ type: 'integer', value: '9223372036854775807' }, { type: 'text', value: '' }, { type: 'json', value: '{"n":9223372036854775807}' }, { type: 'text', value: 'unchanged text' }] }],
        });
        expect(decodeSqliteResult({ columns, rows: [], changes: 0n }).columns.map(column => column.name)).toEqual(['same', 'same', 'json', 'mixed']);
    });
    it('binds typed operands and quotes identifiers without executable filter interpolation', () => {
        const statement: SqliteCompiledStatement = { text: '', values: [] };
        expect(compileSqliteFilter({ kind: 'comparison', column: 'a"b', operator: 'contains', value: { type: 'text', value: "' OR 1=1 --" } }, statement)).toBe('(instr(CAST("a""b" AS TEXT),CAST(?1 AS TEXT))>0)');
        expect(statement.values).toEqual(["' OR 1=1 --"]);
        expect(sqliteParameter({ type: 'integer', value: '9223372036854775807' })).toBe(9223372036854775807n);
        expect(quoteSqliteIdentifier('a"b')).toBe('"a""b"');
    });
});
