import { describe, expect, it, vi } from 'vitest';
import { scanSqlStatements } from './lexer.js';
import { psqlInputScanner } from './postgresql/input.js';
import { databaseConsoleStatementsV1, databaseStatementRangesV1 } from './statements.js';

describe('Console parameter slots', () => {
    it.each(['postgresql', 'mysql', 'sqlite'] as const)('scans long %s token runs without copying their suffixes', engine => {
        const written = engine === 'postgresql' ? '123e-4, $5, $body$long text$body$' : '123e-4, 0xF, ?';
        const sql = `SELECT ${Array.from({ length: 250 }, () => written).join(', ')}`;
        const original = String.prototype.slice;
        let copied = 0;
        const slice = vi.spyOn(String.prototype, 'slice').mockImplementation(function (this: string, start, end) {
            const value = original.call(this, start, end);
            if (this === sql) copied += value.length;
            return value;
        });
        let parameters = 0;
        try {
            if (engine === 'postgresql') {
                const scanner = psqlInputScanner('statements', { token: t => { if (t.kind === 'parameter') parameters += 1; } });
                scanner.write(sql, true);
            } else parameters = scanSqlStatements(sql, engine).tokens.filter(t => t.kind === 'parameter').length;
        } finally { slice.mockRestore(); }
        expect(parameters).toBe(250);
        expect(copied).toBeLessThanOrEqual(sql.length);
    });

    it('orders PostgreSQL positional binds and ignores quoted text, identifiers and comments', () => {
        const sql = `SELECT $2::text, '$3', "$4", $$ $5 $$, $body$ $6 $body$, value$7, /* $8 /* $9 */ */ $1, $2;
-- $10
SELECT $1`;
        const statements = databaseConsoleStatementsV1(sql, 'postgresql');
        expect(statements.map(({ start, end }) => ({ start, end }))).toEqual(databaseStatementRangesV1(sql, 'postgresql'));
        expect(statements.map(statement => statement.parameterSlots)).toEqual([
            [{ index: 1, placeholder: '$1' }, { index: 2, placeholder: '$2' }],
            [{ index: 1, placeholder: '$1' }],
        ]);
    });

    it('counts MySQL question marks per statement and ignores user variables and comments', () => {
        const sql = "SELECT ?, '?', `?`, @name, /* ? */ ? # comment\r, ?\n; SELECT ?";
        expect(databaseConsoleStatementsV1(sql, 'mysql').map(statement => statement.parameterSlots)).toEqual([
            [{ index: 1, placeholder: '?' }, { index: 2, placeholder: '?' }],
            [{ index: 1, placeholder: '?' }],
        ]);
    });

    it('uses SQLite native indices across mixed, repeated and aliased placeholders', () => {
        const sql = "SELECT ?3, :name$part, :name$part, @name, ?, ?1, ?4, $path::value(suffix), ':ignored', [@ignored] -- comment\r, ?\n; SELECT ?";
        expect(databaseConsoleStatementsV1(sql, 'sqlite').map(statement => statement.parameterSlots)).toEqual([
            [{ index: 1, placeholder: '?1' }, { index: 3, placeholder: '?3' }, { index: 4, placeholder: ':name$part' },
                { index: 5, placeholder: '@name' }, { index: 6, placeholder: '?' }, { index: 7, placeholder: '$path::value(suffix)' }],
            [{ index: 1, placeholder: '?' }],
        ]);
    });
});
