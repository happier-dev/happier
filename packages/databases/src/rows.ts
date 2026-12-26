import type { DatabaseNamedCellV1, DatabaseRowsBindingV1, DatabaseRowV1 } from '@happier-dev/plugin-sdk/database';

/** Project both request and continuation through the same wire-field order. */
export function databaseRowsBindingV1(input: DatabaseRowsBindingV1): DatabaseRowsBindingV1 {
    return {
        target: input.target,
        relation: input.relation,
        columns: input.columns,
        ...(input.filter ? { filter: input.filter } : {}),
        order: input.order,
    };
}

/** Dialects order native columns once and reuse their ordinals for every row. */
export function databaseRowProjectionV1(output: readonly string[], selected: readonly string[], primaryKey: readonly string[], order: readonly string[]) {
    const indices = new Map<string, number>();
    for (let index = output.length - 1; index >= 0; index--) indices.set(output[index]!, index);
    const ordinals = (columns: readonly string[]) => columns.map(column => ({ column, index: indices.get(column)! }));
    const display = ordinals(selected);
    const key = ordinals(primaryKey);
    const cursor = ordinals(order);
    const named = (row: DatabaseRowV1, columns: readonly { column: string; index: number }[]): DatabaseNamedCellV1[] => columns.map(({ column, index }) => {
        const value = row.cells[index]!;
        if (value.type === 'partial') throw new Error('Unexpected partial native cell');
        return { column, value };
    });
    // SQLite allows NULL in a declared key; such a row can't be told from another one.
    const identified = (native: DatabaseRowV1) => key.length > 0 && key.every(({ index }) => native.cells[index]!.type !== 'null');
    return {
        row: (native: DatabaseRowV1): DatabaseRowV1 => ({ cells: display.map(({ index }) => native.cells[index]!),
            ...(identified(native) ? { identity: { key: named(native, key) } } : {}) }),
        cursor: (native: DatabaseRowV1) => named(native, cursor),
    };
}
