import * as React from 'react';
import type { DatabaseCellV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginTranslate } from '@happier-dev/plugin-ui';
import type { CollectionAnatomy, CollectionField } from '@happier-dev/plugin-ui/components';
import type { projectColumn } from '../projections.js';
import { presentCell } from './cells.js';

export type GridColumn = Pick<ReturnType<typeof projectColumn>, 'name' | 'typeLabel' | 'kind'>
    & Partial<Pick<ReturnType<typeof projectColumn>, 'primaryKey' | 'foreignKey' | 'identifierLabel'>>;

/** A key or reference column names rows rather than counting anything. */
export function isIdentifierColumn(column: GridColumn | undefined): boolean {
    return column?.primaryKey === true || column?.foreignKey !== undefined || column?.identifierLabel === true;
}
export type GridRow = Readonly<{ rowKey: string; cells: readonly DatabaseCellV1[] }>;
export const gridRowKey = (row: GridRow) => row.rowKey;

/**
 * The narrowest and widest a column of each kind of value stands at normal text size; between them it fits its
 * header and the values on screen (lab dbBrowse/grid: a five-digit key column is no wider than "48212"). A wider
 * value ends in an ellipsis and stays whole in the row detail.
 */
const KIND_WIDTH: Readonly<Record<GridColumn['kind'], Readonly<{ min: number; max: number }>>> = {
    number: { min: 48, max: 160 }, bool: { min: 56, max: 72 }, time: { min: 96, max: 200 },
    json: { min: 120, max: 320 }, bytes: { min: 80, max: 200 }, text: { min: 72, max: 320 },
};

/** How many values a narrow row says under its lead: enough to tell rows apart on one line. */
const BYLINE_VALUES = 3;

/**
 * A character of a header or a value at the table's text size, at the width of its digits and capitals so a code
 * such as "INV-2026-04808" stands whole (7.5 cut it by two pixels), a little more in the mono face keys are drawn in,
 * plus the sort arrow's room beside a header (lab dbBrowse/grid shows every header and value whole).
 */
const CHARACTER_WIDTH = 8;
const IDENTIFIER_CHARACTER_WIDTH = 8.4;
const HEADER_SORT_ROOM = 20;
function gridColumnWidth(column: GridColumn, longestValue: number): number {
    const bounds = KIND_WIDTH[column.kind];
    const header = Math.max(column.name.length, column.typeLabel.length) * CHARACTER_WIDTH + HEADER_SORT_ROOM;
    const values = longestValue * (isIdentifierColumn(column) ? IDENTIFIER_CHARACTER_WIDTH : CHARACTER_WIDTH);
    return Math.ceil(Math.max(header, Math.min(bounds.max, Math.max(bounds.min, values))));
}

/**
 * The column that names a row (lab dbBrowse/gridp "label column"): a text column a unique index covers, so its value
 * tells rows apart. -1 where none does; the row's key names it then.
 */
export function namingColumnIndex(columns: readonly GridColumn[], uniqueColumns: readonly string[]): number {
    return columns.findIndex(column => column.kind === 'text' && uniqueColumns.includes(column.name));
}

const NO_UNIQUE: readonly string[] = [];

/**
 * One anatomy for every database result table (browse and Console): a data grid. Every column stays, each as wide as
 * its header and the values on screen need within its kind's bounds (the first, the row's identity, no wider), the
 * type under each name, and a table wider than its room scrolls sideways. A phone's row is named by the column that
 * names rows (`uniqueColumns`, else its key) and says the next few values under it.
 */
export function useGridAnatomy<Row extends GridRow, Column extends GridColumn = GridColumn>(columns: readonly Column[], translate: PluginTranslate,
    renderCell: (row: Row, column: Column, index: number) => React.ReactNode, sortable: boolean,
    content: Readonly<{ rows: readonly Row[]; uniqueColumns?: readonly string[] }>,
    /** Names each row for tests and perf journeys: `<prefix>:<rowKey>`. */
    testIDPrefix?: string): CollectionAnatomy<Row> {
    const { rows, uniqueColumns = NO_UNIQUE } = content;
    // The longest value each column shows on screen, in characters, as the table draws it.
    const longest = React.useMemo(() => columns.map((column, index) => {
        const identifier = isIdentifierColumn(column);
        let length = 0;
        for (const row of rows) length = Math.max(length, presentCell(row.cells[index], translate, { identifier }).text.length);
        return length;
    }), [columns, rows, translate]);
    return React.useMemo(() => {
        const [lead, ...rest] = columns;
        const named = namingColumnIndex(columns, uniqueColumns);
        const leadTitle = (row: Row) => presentCell(row.cells[0], translate, { identifier: isIdentifierColumn(lead) }).text;
        const namedTitle = (row: Row) => named > 0 && row.cells[named]?.type === 'text' ? presentCell(row.cells[named], translate).text : null;
        const fields: CollectionField<Row>[] = rest.map((column, index) => ({
            key: column.name, title: column.name, subtitle: column.typeLabel, minWidth: gridColumnWidth(column, longest[index + 1] ?? 0), priority: rest.length - index,
            align: column.kind === 'number' ? 'end' as const : 'start' as const, sortable,
            render: (row: Row) => renderCell(row, column, index + 1),
        }));
        return {
            // A result row has no mark: the grid reserves no glyph column for it.
            glyph: () => null,
            loadingGlyph: false,
            ...(testIDPrefix === undefined ? {} : { testID: (row: Row) => `${testIDPrefix}:${row.rowKey}` }),
            columnsOverflow: 'scroll',
            ...(lead ? { titleMinWidth: gridColumnWidth(lead, longest[0] ?? 0), titleSubtitle: lead.typeLabel } : {}),
            title: leadTitle,
            // Narrow (phone), the row is a record named by the value that tells rows apart, not by its key (lab
            // dbBrowse/gridp "INV-2026-04812"); the table keeps the key as its first column.
            listTitle: row => namedTitle(row) ?? leadTitle(row),
            // Narrow (phone), the fields drop: the first few values that are not keys, and not the row's name, say
            // what the row is under it (lab dbBrowse/gridp). Partial values stay in the row detail.
            byline: (row, layout) => layout?.fieldColumns ? null : rest
                .map((column, index) => ({ column, cell: row.cells[index + 1], at: index + 1 }))
                .filter(({ column, cell, at }) => (column.primaryKey === undefined || !isIdentifierColumn(column))
                    && !(at === named && namedTitle(row) !== null)
                    && cell !== undefined && cell.type !== 'null' && cell.type !== 'partial')
                .slice(0, BYLINE_VALUES)
                .map(({ column, cell }) => presentCell(cell, translate, { identifier: isIdentifierColumn(column) }).text)
                .join(' · ') || null,
            titleIdentifier: true,
            fields,
            // The name and the key, in every geometry: the table leads with the key, the phone row with the name.
            accessibilityLabel: row => [namedTitle(row), leadTitle(row)].filter(Boolean).join(', '),
            columnTitles: { title: lead ? lead.name : '' },
        } satisfies CollectionAnatomy<Row>;
    }, [columns, translate, renderCell, sortable, uniqueColumns, longest, testIDPrefix]);
}
