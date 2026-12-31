import { describe, expect, it } from 'vitest';
import { databaseConsoleStatementsV1, databaseStatementRangesV1 } from './statements.js';

describe('Console statement boundaries', () => {
    it.each([
        ['postgresql', "SELECT $$a;b$$; /* ; */ SELECT 'c;d'"],
        ['mysql', "SELECT 'a;b'; # ;\nSELECT `c;d`"],
        ['sqlite', "SELECT 'a;b'; -- ;\nSELECT [c;d]"],
    ] as const)('keeps quoted and commented separators inside %s statements', (engine, sql) => {
        expect(databaseStatementRangesV1(sql, engine).map(range => sql.slice(range.start, range.end)))
            .toEqual(engine === 'postgresql' ? ['SELECT $$a;b$$', "SELECT 'c;d'"]
                : engine === 'mysql' ? ["SELECT 'a;b'", 'SELECT `c;d`']
                    : ["SELECT 'a;b'", 'SELECT [c;d]']);
    });

    it.each([
        ['mysql', 'CREATE TRIGGER t BEFORE UPDATE ON a FOR EACH ROW BEGIN IF NEW.x IS NULL THEN SET NEW.x = 1; END IF; SET NEW.y = CASE WHEN NEW.x > 1 THEN 2 ELSE 3 END; END'],
        ['mysql', 'CREATE DEFINER = `a`@`%` PROCEDURE p() BEGIN l: LOOP CASE 1 WHEN 1 THEN LEAVE l; END CASE; END LOOP l; BEGIN SELECT 1; END; END'],
        ['mysql', 'CREATE TRIGGER t AFTER INSERT ON a FOR EACH ROW SET NEW.x = 1'],
        ['sqlite', 'CREATE TEMP TRIGGER t AFTER INSERT ON a BEGIN UPDATE b SET n = CASE WHEN n > 1 THEN 2 ELSE 3 END; DELETE FROM c; END'],
        ['mysql', 'CREATE TABLE event (`procedure` int, begin datetime)'],
    ] as const)('keeps the body of a %s program in one statement: %s', (engine, program) => {
        const sql = `${program};\nSELECT 1;`;
        expect(databaseStatementRangesV1(sql, engine).map(range => sql.slice(range.start, range.end))).toEqual([program, 'SELECT 1']);
    });

    it('passes the full contributed-engine draft to the native parser without inventing parameter slots', () => {
        const sql = "SELECT number, 'a;b', '?' FROM numbers(2)";
        expect(() => databaseStatementRangesV1(sql, 'clickhouse')).not.toThrow();
        expect(databaseStatementRangesV1(sql, 'clickhouse')).toEqual([{ start: 0, end: sql.length }]);
        expect(databaseConsoleStatementsV1(sql, 'clickhouse')).toEqual([{ start: 0, end: sql.length, parameterSlots: [] }]);
        expect(databaseConsoleStatementsV1(' \n ', 'clickhouse')).toEqual([]);
    });

    it('keeps whitespace-only editor content empty', () => {
        for (const engine of ['postgresql', 'mysql', 'sqlite'] as const) {
            expect(databaseStatementRangesV1(' \n ', engine)).toEqual([]);
        }
    });
});

it.each([
    ['bigquery', 'SELECT @day AS d, @day AS e', ['@day']],
    ['bigquery', 'SELECT @from, @from, ?', ['@from', '?']],
    ['bigquery', `SELECT '?' , "a@b", \`x?@y\``, []],
    ['duckdb', 'SELECT $1, $1', ['$1']],
    ['duckdb', 'SELECT ?, ?', ['?', '?']],
    ['duckdb', 'SELECT ?1, ?1', ['?1']],
    ['duckdb', 'SELECT $day, $DAY', ['$day']],
    ['duckdb', 'SELECT $2, ?1', ['?1', '$2']],
    ['duckdb', 'SELECT /* outer /* ? */ $inside */ $1', ['$1']],
    ['duckdb', 'SELECT $tag$ ? $name $tag$', []],
    ['bigquery', "SELECT @day, 'incomplete", []],
    ['duckdb', "SELECT $day, 'incomplete", []],
    ['clickhouse', 'SELECT ?', []],
    ['other-plugin-engine', 'SELECT ?', []],
] as const)('projects %s fields without rewriting %s', (engine, sql, placeholders) => {
    const [statement, extra] = databaseConsoleStatementsV1(sql, engine);
    expect(extra).toBeUndefined();
    expect(statement).toMatchObject({ start: 0, end: sql.length });
    expect(statement?.parameterSlots.map(slot => slot.placeholder)).toEqual(placeholders);
});
