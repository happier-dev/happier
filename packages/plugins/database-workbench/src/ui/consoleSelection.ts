import {
    databaseConsoleStatementsV1, DatabaseStatementError, PostgresqlInputError,
    type DatabaseConsoleStatementV1, type DatabaseStatementParameterSlotV1,
} from '@happier-dev/databases/statements';
import type { ConsoleParameterInput } from './consoleParameters.js';

export type ConsoleSelection = Readonly<{ start: number; end: number }>;
export type SelectedStatement = Readonly<{ sql: string; range: ConsoleSelection; statementIndex: number }>;
/** Ranges are supplied by P1's dialect lexer. This function only applies editor selection. */
export function selectConsoleStatements(text: string, selection: ConsoleSelection, mode: 'read' | 'write', readRanges: () => readonly ConsoleSelection[]): readonly SelectedStatement[] {
    const ranges = readRanges();
    const operand = (range: ConsoleSelection, statementIndex: number): SelectedStatement =>
        ({ sql: text.slice(range.start, range.end), range, statementIndex });
    if (selection.start !== selection.end) {
        const overlaps = (range: ConsoleSelection) => range.end > selection.start && range.start < selection.end;
        if (mode === 'read') {
            const first = ranges.findIndex(overlaps);
            const only = first >= 0 && (!ranges[first + 1] || !overlaps(ranges[first + 1]!));
            return [operand(selection, only ? first : -1)];
        }
        return ranges.flatMap((range, index) => overlaps(range)
            ? [operand({ start: Math.max(range.start, selection.start), end: Math.min(range.end, selection.end) }, index)]
            : []);
    }
    if (mode === 'write') return ranges.map(operand);
    let at = ranges.findIndex(range => selection.start <= range.end);
    if (at < 0) at = ranges.length - 1;
    return at < 0 ? [] : [operand(ranges[at]!, at)];
}

/** Where a statement stands in the editor and how it begins: what tells its values from another statement's. */
export type ConsoleStatementPlace = Readonly<{ line: number; beginning: string }>;
export function consoleStatementPlace(text: string, { sql, range }: SelectedStatement): ConsoleStatementPlace {
    const start = range.start + (sql.length - sql.trimStart().length);
    return { line: text.slice(0, start).split('\n').length, beginning: sql.trim().replace(/\s+/gu, ' ') };
}

export type ConsoleParameterSlot = DatabaseStatementParameterSlotV1 & Readonly<{ defaultInput: ConsoleParameterInput }>;

export function readConsoleStatementLayout(text: string, engine: string): readonly DatabaseConsoleStatementV1[] {
    return tryReadConsoleStatementLayout(text, engine) ?? [];
}

export function tryReadConsoleStatementLayout(text: string, engine: string): readonly DatabaseConsoleStatementV1[] | undefined {
    try {
        return databaseConsoleStatementsV1(text, engine);
    } catch (error) {
        // Draft SQL may be incomplete. Run still uses its ordinary execution and error path.
        if (error instanceof DatabaseStatementError || error instanceof PostgresqlInputError) return undefined;
        throw error;
    }
}

export function consoleParameterSlots(statement: DatabaseConsoleStatementV1): readonly ConsoleParameterSlot[] {
    return statement.parameterSlots.map(slot => ({ ...slot, defaultInput: { type: 'text', text: '' } }));
}

export type ConsoleBindSlot = ConsoleParameterSlot & Readonly<{ bindIndex: number }>;

export function projectConsoleBindSlots(statement: SelectedStatement, engine: string,
    layout: readonly DatabaseConsoleStatementV1[]): Readonly<{ slots: readonly ConsoleBindSlot[]; unmatched: boolean }> {
    const whole = layout[statement.statementIndex];
    if (!whole) return { slots: [], unmatched: false };
    const wholeSlots = consoleParameterSlots(whole);
    if (whole.start === statement.range.start && whole.end === statement.range.end) {
        return { slots: wholeSlots.map(slot => ({ ...slot, bindIndex: slot.index })), unmatched: false };
    }
    const [fragment, extra] = readConsoleStatementLayout(statement.sql, engine);
    if (!fragment || extra) return { slots: [], unmatched: false };
    // An anonymous placeholder inside a clipped prefix can be renumbered to another anonymous slot.
    const keepsAnonymousOrder = statement.range.start <= whole.start
        || fragment.parameterSlots.filter(slot => slot.placeholder === '?').length
            === wholeSlots.filter(slot => slot.placeholder === '?').length;
    const slots = fragment.parameterSlots.flatMap(bind => {
        const slot = bind.placeholder === '?'
            ? keepsAnonymousOrder && wholeSlots.find(slot => slot.index === bind.index && slot.placeholder === '?')
            : wholeSlots.find(slot => slot.placeholder === bind.placeholder);
        return slot ? [{ ...slot, bindIndex: bind.index }] : [];
    });
    return { slots, unmatched: slots.length !== fragment.parameterSlots.length };
}
