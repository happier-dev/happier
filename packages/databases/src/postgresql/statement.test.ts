import { describe, expect, it } from 'vitest';
import { databaseConsoleStatementsV1 } from '../statements.js';
import { admitPsqlInput } from './input.js';
import { admitPostgresqlWorkbenchStatement, normalizePostgresqlStatement, postgresqlStatementRanges } from './statement.js';

describe('PostgreSQL lexical contract', () => {
    it('selects statements without splitting quoted strings, identifiers, nested comments or dollar bodies', () => {
        const sql = ` -- lead\n SELECT 'a;secret', "semi;colon", $$body;secret$$ /* outer /* ; */ */; SELECT E'it\\\'s;secret'; -- end`;
        expect(postgresqlStatementRanges(sql).map(({start, end}) => sql.slice(start, end))).toEqual([
            `SELECT 'a;secret', "semi;colon", $$body;secret$$ /* outer /* ; */ */`,
            `SELECT E'it\\\'s;secret'`,
        ]);
    });
    it('accepts named slice bounds in the Console and still refuses psql interpolation', async () => {
        const statement = 'SELECT items[lo:hi] FROM inventory';
        const batch = `SELECT 1; ${statement};`;
        const ranges = databaseConsoleStatementsV1(batch, 'postgresql');
        expect(ranges.map(({ start, end }) => batch.slice(start, end))).toEqual(['SELECT 1', statement]);
        expect(admitPostgresqlWorkbenchStatement(batch.slice(ranges[1]!.start, ranges[1]!.end))).toBe(statement);
        expect(admitPostgresqlWorkbenchStatement(statement)).toBe(statement);

        async function* chunks() {
            const encoder = new TextEncoder();
            yield encoder.encode('SELECT :');
            yield encoder.encode('lo;');
        }
        await expect(admitPsqlInput(chunks(), 'dump')).rejects.toMatchObject({ reason: 'unquoted_query_parameter' });
    });

    it('admits an atomic routine as one statement and rejects a trailing statement', async () => {
        const routine = `CREATE OR REPLACE FUNCTION "sample;routine"() RETURNS text LANGUAGE SQL
            BEGIN /* END; */ ATOMIC
                SELECT 'BEGIN ATOMIC;' AS end;
                RETURN CASE WHEN true THEN CASE WHEN false THEN 'x' ELSE 'END;' END ELSE 'y' END;
            -- END;
            END`;
        const batch = `${routine}; SELECT 2;`;
        expect(admitPostgresqlWorkbenchStatement(`${routine};`)).toBe(routine);
        expect(admitPsqlInput(`${routine};`, 'query')).toBe(routine);
        expect(normalizePostgresqlStatement(routine).shape).toContain(' as end ; return case ');
        expect(() => admitPsqlInput(batch, 'query')).toThrow(expect.objectContaining({
            code: 'unsupported_action', reason: 'unsupported_multi_result',
        }));
        async function* chunks() {
            const encoder = new TextEncoder();
            for (const char of batch) yield encoder.encode(char);
        }
        await expect(admitPsqlInput(chunks(), 'dump')).resolves.toBeUndefined();
    });
    it('masks literal text, comments, dollar strings, numeric values and bind positions into one stable shape', () => {
        const a = normalizePostgresqlStatement(`SELECT 'private', E'other', $$body$$, 123.45, $1 FROM "CaseSensitive" WHERE id=42 -- private`);
        const b = normalizePostgresqlStatement(` select 'different', E'changed', $$other$$, 8.99, $7 from "CaseSensitive" where id=11;`);
        expect(a.shape).toBe('select ? , ? , ? , ? , ? from "CaseSensitive" where id = ?');
        expect(a).toEqual(b);
        expect(a.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    });
    it('retains native query and streamed dump refusal codes', async () => {
        expect(admitPsqlInput('SELECT 1; -- end', 'query')).toBe('SELECT 1');
        expect(() => admitPsqlInput('SELECT 1; SELECT 2', 'query')).toThrow(expect.objectContaining({ code: 'unsupported_action', reason: 'unsupported_multi_result' }));
        async function* chunks() { yield new TextEncoder().encode('COPY t FROM stdin;\nsecret\n\\.\n'); }
        await expect(admitPsqlInput(chunks(), 'dump')).resolves.toBeUndefined();
    });
});

describe('workbench transaction boundary', () => {
    it.each([
        'BEGIN', 'COMMIT', 'ROLLBACK', 'END', 'ABORT', 'SAVEPOINT s', 'RELEASE SAVEPOINT s',
        'START /* comment */ TRANSACTION', "PREPARE TRANSACTION 'secret'", 'SET TRANSACTION READ WRITE',
        'SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE', 'SET LOCAL transaction_read_only = off',
        'RESET ALL', 'RESET default_transaction_read_only', 'SET "TRANSACTION_READ_ONLY" = off',
        String.raw`SET U&"transaction\005fread_only" = off`,
        String.raw`SET U&"transaction!005fread_only" UESCAPE '!' = off`,
    ])('refuses a transaction or session-mode escape: %s', sql => {
        expect(() => admitPostgresqlWorkbenchStatement(sql)).toThrow(expect.objectContaining({ code: 'unsupported_action', reason: 'postgresql_transaction_control' }));
    });
    it('lets the engine enforce read/write effects and preserves non-mode session statements', () => {
        for (const sql of ["EXPLAIN ANALYZE SELECT 1", "SELECT 'COMMIT; SET transaction_read_only=off'", 'SET application_name = \'workbench\'', 'RESET application_name']) {
            expect(admitPostgresqlWorkbenchStatement(sql)).toBe(sql);
        }
    });
});

it.each(['SET standard_conforming_strings = off', 'RESET standard_conforming_strings'])('refuses a lexical-mode change %s', sql => {
    expect(() => admitPostgresqlWorkbenchStatement(sql)).toThrow(expect.objectContaining({ reason: 'postgresql_transaction_control' }));
});
