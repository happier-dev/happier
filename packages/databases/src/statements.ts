import { DatabaseStatementError, projectDatabaseParameterSlots, scanSqlStatements, type DatabaseLexicalToken,
    type DatabaseStatementParameterSlotV1, type DatabaseStatementRange, type MysqlLexicalOptions } from './lexer.js';
import { psqlInputScanner } from './postgresql/input.js';

export { DatabaseStatementError, type DatabaseStatementParameterSlotV1 };
export { PostgresqlInputError } from './postgresql/input.js';
export type DatabaseConsoleStatementV1 = DatabaseStatementRange & Readonly<{
    parameterSlots: readonly DatabaseStatementParameterSlotV1[];
}>;

export { databaseStatementDiagnostic } from '@happier-dev/plugin-sdk/database';

/** Browser-safe Console projection of the native operation lexers. */
export function databaseStatementRangesV1(sql: string, engine: string, options?: MysqlLexicalOptions): readonly DatabaseStatementRange[] {
    if (!sql.trim()) return [];
    if (engine === 'postgresql') return postgresqlStatementRanges(sql);
    if (engine === 'mysql' || engine === 'sqlite') return scanSqlStatements(sql, engine, options).ranges;
    return [providerStatementRange(sql)];
}

/** Statement boundaries and parameter slots from the same lexical pass. */
export function databaseConsoleStatementsV1(sql: string, engine: string, options?: MysqlLexicalOptions): readonly DatabaseConsoleStatementV1[] {
    if (!sql.trim()) return [];
    if (engine === 'postgresql') {
        const statements: DatabaseConsoleStatementV1[] = [];
        const parameters: DatabaseLexicalToken[] = [];
        psqlInputScanner('statements', {
            token(token) { if (token.kind === 'parameter') parameters.push(token); },
            statement(range) {
                statements.push({ ...range, parameterSlots: projectDatabaseParameterSlots(sql, engine, parameters) });
                parameters.length = 0;
            },
        }).write(sql, true);
        return statements;
    }
    if (engine === 'mysql' || engine === 'sqlite') {
        const { tokens, ranges } = scanSqlStatements(sql, engine, options);
        let cursor = 0;
        return ranges.map(range => {
            const start = cursor;
            while (cursor < tokens.length && tokens[cursor]!.end <= range.end) cursor++;
            return { ...range, parameterSlots: projectDatabaseParameterSlots(sql, engine, tokens, start, cursor) };
        });
    }
    const range = providerStatementRange(sql);
    if (engine === 'bigquery' || engine === 'duckdb') {
        try {
            const { tokens } = scanSqlStatements(sql, engine);
            return [{ ...range, parameterSlots: projectDatabaseParameterSlots(sql, engine, tokens) }];
        } catch (error) {
            if (!(error instanceof DatabaseStatementError)) throw error;
            // A provider can still read syntax this Console projection does not understand.
        }
    }
    return [{ ...range, parameterSlots: [] }];
}

export function postgresqlStatementRanges(sql: string): readonly DatabaseStatementRange[] {
    const ranges: DatabaseStatementRange[] = [];
    psqlInputScanner('statements', { statement: range => ranges.push(range) }).write(sql, true);
    return ranges;
}

/** Contributed engines own their parser. Keep the editor draft intact for that parser. */
function providerStatementRange(sql: string): DatabaseStatementRange {
    return { start: 0, end: sql.length };
}
