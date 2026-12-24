import { describe, expect, it } from 'vitest';
import { admitSqliteWorkbenchStatement, sqliteStatementRanges } from './statement.js';
import { normalizeSqliteStatement } from './normalization.js';

describe('SQLite lexical boundary', () => {
    it('keeps quoted and bracketed identifiers, literal semicolons, binary and numbered binds intact', () => {
        const sql = "SELECT 'a;secret', [semi;colon], `back;tick`; -- ;comment\n SELECT X'CAFE', ?12, :named";
        expect(sqliteStatementRanges(sql).map(range => sql.slice(range.start, range.end).trim())).toEqual([
            "SELECT 'a;secret', [semi;colon], `back;tick`", "SELECT X'CAFE', ?12, :named",
        ]);
        expect(normalizeSqliteStatement("SELECT 'secret', X'CAFE', ?12, :named, 9223372036854775807").shape).toBe('select ? , ? , ? , ? , ?');
    });
    it.each(['COMMIT', 'ROLLBACK', 'BEGIN', 'SAVEPOINT x', 'RELEASE x', 'END', 'SELECT 1; SELECT 2', 'PRAGMA query_only=OFF', "ATTACH DATABASE 'other.db' AS other", 'DETACH other', "VACUUM INTO 'copy.db'"])('refuses transaction escape %s', sql => {
        expect(() => admitSqliteWorkbenchStatement(sql)).toThrow(expect.objectContaining({ code: 'unsupported_action' }));
    });
    it('does not interpret SQLite strings as MySQL backslash escapes', () => {
        expect(sqliteStatementRanges("SELECT 'backslash\\'; SELECT 2")).toHaveLength(2);
        expect(admitSqliteWorkbenchStatement('UPDATE t SET value = ?')).toBe('UPDATE t SET value = ?');
    });
});

it('keeps PRAGMA reads available while recognizing quoted mode mutations', () => {
    const inputs = ['PRAGMA query_only', "PRAGMA 'query_only'=off", "PRAGMA main.'query_only'('off')",
        'PRAGMA main."query_only"=OFF', 'PRAGMA [query_only](OFF)'];
    const outcomes = inputs.map(sql => {
        try { return admitSqliteWorkbenchStatement(sql); }
        catch (error) { return error instanceof Error && 'reason' in error ? error.reason : error; }
    });
    expect(outcomes).toEqual(['PRAGMA query_only', ...Array(4).fill('sqlite_transaction_control')]);
});
