import type { DatabaseCellV1 } from '@happier-dev/plugin-sdk/database';
import type {
    DatabaseSelectedRowsExportInputV1,
    DatabaseSelectedRowsExportResultV1,
} from '@happier-dev/database-protocol';

const CSV_SPECIAL = /[",\r\n]/;

/** Quoted empty text differs from the SQL NULL marker; exact numbers and JSON retain their text. */
function csvCell(cell: DatabaseCellV1): string {
    switch (cell.type) {
        case 'null':
            return '\\N';
        case 'boolean':
            return cell.value ? 'true' : 'false';
        case 'float':
            return String(cell.value);
        case 'integer':
        case 'decimal':
            return cell.value.length === 0 ? '""' : cell.value;
        case 'binary':
            return cell.value.length === 0 ? '""' : cell.value;
        default: {
            const value = cell.value;
            return value.length === 0 || value === '\\N' || CSV_SPECIAL.test(value)
                ? `"${value.replaceAll('"', '""')}"`
                : value;
        }
    }
}
const csvName = (name: string): string => CSV_SPECIAL.test(name) ? `"${name.replaceAll('"', '""')}"` : name;

/** One serialization owner shared by UI and agent Action callers; no database operation or storage. */
export function exportSelectedRows(input: DatabaseSelectedRowsExportInputV1): DatabaseSelectedRowsExportResultV1 {
    const { result, format } = input;
    const { columns, rows, completeness } = result;
    const partialCells: DatabaseSelectedRowsExportResultV1['partialCells'][number][] = [];
    if (format === 'json') {
        const jsonRows = new Array<{ cells: DatabaseCellV1[] }>(rows.length);
        for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
            const cells = rows[rowIndex]!.cells;
            jsonRows[rowIndex] = { cells };
            for (let column = 0; column < cells.length; column += 1) {
                const cell = cells[column]!;
                if (cell.type === 'partial') partialCells.push({ row: rowIndex, column, range: cell.range });
            }
        }
        return {
            format,
            mediaType: 'application/json',
            content: JSON.stringify({ columns, rows: jsonRows, completeness }, null, 2),
            rowCount: rows.length,
            completeness,
            partialCells,
        };
    }
    const lines = new Array<string>(rows.length + 1);
    const headerCells = new Array<string>(columns.length);
    for (let column = 0; column < columns.length; column += 1) headerCells[column] = csvName(columns[column]!.name);
    lines[0] = headerCells.join(',');
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
        const cells = rows[rowIndex]!.cells;
        const formatted = new Array<string>(cells.length);
        for (let column = 0; column < cells.length; column += 1) {
            const cell = cells[column]!;
            if (cell.type === 'partial') partialCells.push({ row: rowIndex, column, range: cell.range });
            formatted[column] = csvCell(cell);
        }
        lines[rowIndex + 1] = formatted.join(',');
    }
    return {
        format,
        mediaType: 'text/csv',
        content: lines.join('\r\n'),
        rowCount: rows.length,
        completeness,
        partialCells,
    };
}
