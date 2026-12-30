import type { DatabaseCellV1, DatabaseColumnV1, DatabaseRowV1 } from './schemaTypes.js';

export function databaseStatementTableColumns(columns: readonly DatabaseColumnV1[]) {
    return columns.map((column, index) => ({
        label: column.name || `Column ${index + 1}`,
        field: { path: [`c${index}`], type: 'string' as const },
    }));
}

function displayCell(cell: DatabaseCellV1): string {
    if (cell.type === 'null') return 'NULL';
    if (cell.type === 'binary' || (cell.type === 'partial' && cell.valueType === 'binary')) return 'Binary value';
    return String(cell.value);
}

export function databaseStatementTableRow(row: DatabaseRowV1): Record<string, string> {
    return Object.fromEntries(row.cells.map((cell, index) => [`c${index}`, displayCell(cell)]));
}

const encoder = new TextEncoder();
export function measureDatabaseStatementTableJson(value: unknown) {
    let values = 0;
    const json = JSON.stringify(value, (_key, child: unknown) => {
        values += 1;
        return child;
    });
    return { bytes: encoder.encode(json).byteLength, values };
}

export function databaseStatementTable(columns: readonly DatabaseColumnV1[], rows: Record<string, string>[]) {
    return {
        kind: 'table' as const, data: { kind: 'value' as const, value: { rows } },
        rows: ['rows'], columns: databaseStatementTableColumns(columns),
    };
}
