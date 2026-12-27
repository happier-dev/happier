import { expect, it } from 'vitest';
import { projectConsoleBindSlots, readConsoleStatementLayout, selectConsoleStatements } from './consoleSelection.js';

it('uses supplied dialect ranges at the caret and keeps an explicit write batch ordered', () => {
    const text = "select ';'; select 2;";
    const ranges = [{ start: 0, end: 11 }, { start: 12, end: 21 }];
    expect(selectConsoleStatements(text, { start: 14, end: 14 }, 'read', () => ranges)).toEqual([{ sql: 'select 2;', range: ranges[1], statementIndex: 1 }]);
    expect(selectConsoleStatements(text, { start: 0, end: 0 }, 'write', () => ranges).map(item => item.sql)).toEqual(["select ';';", 'select 2;']);
    expect(selectConsoleStatements(text, { start: 12, end: 20 }, 'read', () => ranges)).toEqual([{ sql: 'select 2', range: { start: 12, end: 20 }, statementIndex: 1 }]);
});

it('projects text-defaulted slots for the caret statement and exact read selection', () => {
    const sql = "select $1; select '$1', $2, $1, $2;";
    const second = sql.indexOf('select', 1);
    const layout = readConsoleStatementLayout(sql, 'postgresql');
    const slots = (start: number, end = start) => selectConsoleStatements(sql, { start, end }, 'read', () => layout)
        .map(statement => projectConsoleBindSlots(statement, 'postgresql', layout).slots);
    expect(slots(second)).toEqual([[
        { index: 1, bindIndex: 1, placeholder: '$1', defaultInput: { type: 'text', text: '' } },
        { index: 2, bindIndex: 2, placeholder: '$2', defaultInput: { type: 'text', text: '' } },
    ]]);
    expect(slots(0, sql.indexOf(';'))).toEqual([[
        { index: 1, bindIndex: 1, placeholder: '$1', defaultInput: { type: 'text', text: '' } },
    ]]);
    expect(slots(0, sql.length)).toEqual([[]]);
});

it('preserves a named bind that is renumbered by a fragment and withdraws ambiguous anonymous binds', () => {
    const sql = 'select ?, :first, :second, ?';
    const layout = readConsoleStatementLayout(sql, 'sqlite');
    const start = sql.indexOf(':second');
    const [fragment] = selectConsoleStatements(sql, { start, end: sql.length }, 'read', () => layout);
    expect(projectConsoleBindSlots(fragment!, 'sqlite', layout)).toEqual({ unmatched: true, slots: [
        { index: 3, bindIndex: 1, placeholder: ':second', defaultInput: { type: 'text', text: '' } },
    ] });
});
