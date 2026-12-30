import { DatabaseStatementError, databaseStatementWords, normalizeScannedStatement, scanSqlStatements, type MysqlLexicalOptions } from '../statement.js';
export type { MysqlLexicalOptions } from '../statement.js';

export const mysqlStatementRanges = (sql: string, options?: MysqlLexicalOptions) => scanSqlStatements(sql, 'mysql', options).ranges;
export const normalizeMysqlStatement = (sql: string, options?: MysqlLexicalOptions) => normalizeScannedStatement(sql, scanSqlStatements(sql, 'mysql', options));

/** Changes to tables, indexes and rights. MySQL 8.4 commits each by itself, with whatever ran before it.
 * https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html
 * A called procedure can hold any of them. */
const selfCommitting: ReadonlySet<string | undefined> = new Set(['ALTER', 'CREATE', 'DROP', 'TRUNCATE', 'RENAME', 'GRANT', 'REVOKE',
    'ANALYZE', 'CHECK', 'OPTIMIZE', 'REPAIR', 'CALL']);
export function mysqlStatementCommits(sql: string, options?: MysqlLexicalOptions): boolean {
    return selfCommitting.has(databaseStatementWords(sql, scanSqlStatements(sql, 'mysql', options).tokens)[0]);
}

/** A read stays inside its read-only transaction. A write may also change the schema: the Console says those changes stay.
 * Neither may end the transaction or change the session it runs in. */
export function admitMysqlWorkbenchStatement(sql: string, options?: MysqlLexicalOptions, mode: 'read' | 'write' = 'read'): string {
    return readMysqlWorkbenchStatement(sql, options, mode).text;
}

export function readMysqlWorkbenchStatement(sql: string, options?: MysqlLexicalOptions, mode: 'read' | 'write' = 'read') {
    const { tokens, ranges, hasExecutableComments } = scanSqlStatements(sql, 'mysql', options);
    if (ranges.length !== 1) throw new DatabaseStatementError('unsupported_multi_result');
    // MariaDB skips some MySQL version comments and executes its own. The first
    // lexical word alone cannot prove which statement would reach the server.
    if (options?.dialect === 'mariadb' && hasExecutableComments) throw new DatabaseStatementError('mysql_transaction_control');
    const words = databaseStatementWords(sql, tokens);
    const first = words[0];
    const transaction = ['BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'START', 'XA'].includes(first ?? '');
    const implicitCommit = ['INSTALL', 'UNINSTALL',
        'LOCK', 'UNLOCK', 'CACHE', 'FLUSH', 'LOAD', 'RESET', 'STOP', 'CHANGE', 'SHUTDOWN'].includes(first ?? '');
    // SQL PREPARE/EXECUTE could hide an implicit commit in the statement body.
    const dynamicSql = first === 'PREPARE' || first === 'EXECUTE' || first === 'DEALLOCATE';
    // MariaDB's SET STATEMENT can wrap commands that commit the enclosing transaction.
    const modeSetting = first === 'SET' && (words[1] === 'STATEMENT' || words[1] === 'PASSWORD' || (words[1] === 'DEFAULT' && words[2] === 'ROLE')
        || words.some(word => ['TRANSACTION', 'TRANSACTION_READ_ONLY', 'TX_READ_ONLY', 'AUTOCOMMIT', 'SQL_MODE'].includes(word)));
    if (transaction || implicitCommit || dynamicSql || modeSetting) throw new DatabaseStatementError('mysql_transaction_control');
    if (mode === 'read' && selfCommitting.has(first)) throw new DatabaseStatementError('statement_changes_database');
    return { text: sql.slice(ranges[0]!.start, ranges[0]!.end), tokens };
}
