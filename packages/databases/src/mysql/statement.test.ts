import { describe, expect, it } from 'vitest';
import { admitMysqlWorkbenchStatement, mysqlStatementRanges, normalizeMysqlStatement } from './statement.js';

describe('MySQL lexical boundary', () => {
    it('recognizes MySQL quotes, line comments, and executable version-comment SQL', () => {
        const sql = "SELECT 'a;secret', `semi;colon`, 'it\\\'s;secret'; # ;comment\n /*!80000 SELECT 'other;secret' */;";
        expect(mysqlStatementRanges(sql).map(range => sql.slice(range.start, range.end))).toEqual([
            "SELECT 'a;secret', `semi;colon`, 'it\\\'s;secret'", "/*!80000 SELECT 'other;secret' */",
        ]);
        expect(normalizeMysqlStatement("SELECT _utf8mb4'private', 0xDEAD, ? -- private\n").shape).toBe('select ? , ? , ?');
        expect(normalizeMysqlStatement("SELECT 'private'")).toEqual(normalizeMysqlStatement("select 'changed';"));
    });
    it.each(['SELECT 1; SELECT 2', 'COMMIT', 'SET autocommit=1', 'SET @@session.transaction_read_only = OFF',
        'CREATE TABLE unsafe (id int)', 'ALTER TABLE t ADD id int', 'TRUNCATE t', 'RENAME TABLE t TO u',
        'DROP TABLE t', 'LOCK TABLES t WRITE', "PREPARE p FROM 'DROP TABLE t'", 'EXECUTE p',
        '/*!80000 COMMIT */'])('refuses transaction or implicit-commit escape %s', sql => {
        expect(() => admitMysqlWorkbenchStatement(sql)).toThrow(expect.objectContaining({ code: 'unsupported_action' }));
    });
    it('lets a write create, change and drop tables, and still refuses to end or change the transaction itself', () => {
        for (const sql of ['CREATE INDEX by_label ON t(label)', 'ALTER TABLE t ADD id int', 'TRUNCATE t', 'DROP TABLE t']) {
            expect(admitMysqlWorkbenchStatement(sql, undefined, 'write')).toBe(sql);
        }
        // A procedure may commit by itself, as a schema change does.
        expect(admitMysqlWorkbenchStatement('CALL close_month(?)', undefined, 'write')).toBe('CALL close_month(?)');
        for (const sql of ['COMMIT', 'SET autocommit=1', 'LOCK TABLES t WRITE', 'EXECUTE p']) {
            expect(() => admitMysqlWorkbenchStatement(sql, undefined, 'write')).toThrow(expect.objectContaining({ code: 'unsupported_action' }));
        }
    });
    it('says a read refused a schema change because it changes the database', () => {
        expect(() => admitMysqlWorkbenchStatement('CREATE INDEX by_label ON t(label)'))
            .toThrow(expect.objectContaining({ reason: 'statement_changes_database' }));
        expect(() => admitMysqlWorkbenchStatement('CALL close_month()'))
            .toThrow(expect.objectContaining({ reason: 'statement_changes_database' }));
        expect(() => admitMysqlWorkbenchStatement('COMMIT')).toThrow(expect.objectContaining({ reason: 'mysql_transaction_control' }));
    });
    it('keeps ordinary read and write effects at the engine', () => {
        expect(admitMysqlWorkbenchStatement('EXPLAIN ANALYZE SELECT 1')).toBe('EXPLAIN ANALYZE SELECT 1');
        expect(admitMysqlWorkbenchStatement('UPDATE t SET value = ?')).toBe('UPDATE t SET value = ?');
    });
});

it('uses the observed MySQL string mode rather than assuming backslash escapes', () => {
    const sql = "SELECT 'slash\\'; SELECT 'private'";
    expect(mysqlStatementRanges(sql, { noBackslashEscapes: true })).toHaveLength(2);
    expect(normalizeMysqlStatement(sql, { noBackslashEscapes: true }).shape).toBe('select ? ; select ?');
});
