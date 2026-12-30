import type { storageSql } from '@/storage/storageSql';

type Sql = ReturnType<typeof storageSql>['sql']['empty'];
type AmountDialect = Pick<ReturnType<typeof storageSql>, 'sql' | 'dialect'> & { col: (name: string) => Sql };

export const usageCountedPicoColumns = ['reportedPicoUsd', 'estimatedPicoUsd', 'invoicePicoUsd'] as const;
const picoColumns: ReadonlySet<string> = new Set(usageCountedPicoColumns);
const limbBits = [0, 16, 32, 48] as const;
const limbName = (column: string, bits: number) => `${column}_${bits}`;

/** Transport exact integers as text. Keep the first grouping numeric for the second grouping. */
export function countedAmountSelections(selection: AmountDialect, columns: readonly string[], stage: 'facts' | 'regroup',
    field: (name: string) => Sql, transfer: boolean): Sql[] {
    const { sql, dialect, col } = selection;
    const integerText = sql.raw(dialect === 'mysql' ? 'CHAR' : 'TEXT');
    const sum = (name: string, value: Sql, exact: boolean) => {
        const total = sql.sql`SUM(${value})`;
        return sql.sql`${transfer && exact ? sql.sql`CAST(${total} AS ${integerText})` : total} AS ${col(name)}`;
    };
    return columns.flatMap(column => {
        const exact = picoColumns.has(column);
        if (dialect !== 'sqlite' || !exact) return [sum(column, field(column), exact)];
        // SQLite SUM uses signed 64-bit integers. Add four base-65536 limbs independently,
        // with a signed top limb. Any feasible table fits in that sum, including negative values.
        return limbBits.map(bits => {
            const name = limbName(column, bits);
            if (stage === 'regroup') return sum(name, field(name), true);
            const shifted = sql.sql`(${field(column)} >> ${sql.raw(String(bits))})`;
            return sum(name, bits === 48 ? shifted : sql.sql`(${shifted} & 65535)`, true);
        });
    });
}

export function readCountedAmount(selection: Pick<AmountDialect, 'dialect'>, row: Record<string, unknown>, column: string): bigint | null {
    const integer = (name: string) => row[name] == null ? null : BigInt(row[name] as string | number | bigint);
    if (selection.dialect !== 'sqlite' || !picoColumns.has(column)) return integer(column);
    if (row[limbName(column, 0)] == null) return null;
    return limbBits.reduce((total, bits) => total + ((integer(limbName(column, bits)) ?? 0n) << BigInt(bits)), 0n);
}
