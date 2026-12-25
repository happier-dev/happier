import * as React from 'react';
import type { DatabaseCellV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginTranslate } from '@happier-dev/plugin-ui';
import type { CollectionAnatomy, CollectionField } from '@happier-dev/plugin-ui/components';
import type { projectColumn } from '../projections.js';
import { presentCell, presentGridCell } from './cells.js';
import { countLabel } from './sizes.js';

export type GridColumn = Pick<ReturnType<typeof projectColumn>, 'name' | 'typeLabel' | 'kind'>
    & Partial<Pick<ReturnType<typeof projectColumn>, 'primaryKey' | 'foreignKey' | 'identifierLabel' | 'allowedValues'>>;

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
export const BYLINE_VALUES = 3;

/**
 * A character of a value at the table's text size, at the width of its digits and capitals so a code such as
 * "INV-2026-04808" stands whole (7.5 cut it by two pixels), a little more in the mono face keys are drawn in. A header
 * is set smaller (its name in the 12 px meta role, its type in the 11 px code face), so its characters are narrower,
 * plus the sort arrow's room beside the name (lab dbBrowse/grid: "customer_id" over four-digit keys, every header and
 * value whole). Measuring a header at the values' width made each key column about 50% wider than its name
 * (DESIGN-ACCEPT-DBW-1213 D-3b: six of twelve columns fit).
 */
const CHARACTER_WIDTH = 8;
const IDENTIFIER_CHARACTER_WIDTH = 8.4;
const HEADER_CHARACTER_WIDTH = 6.6;
const HEADER_SORT_ROOM = 12;
/** The reference arrow after a foreign key's name. */
const HEADER_REFERENCE_ROOM = 9;
function headerWidth(column: GridColumn): number {
    return Math.max(column.name.length, column.typeLabel.length) * HEADER_CHARACTER_WIDTH + HEADER_SORT_ROOM
        + (column.foreignKey === undefined ? 0 : HEADER_REFERENCE_ROOM);
}
function gridColumnWidth(column: GridColumn, longestValue: number): number {
    const bounds = KIND_WIDTH[column.kind];
    const header = headerWidth(column);
    const values = longestValue * (isIdentifierColumn(column) ? IDENTIFIER_CHARACTER_WIDTH : CHARACTER_WIDTH);
    return Math.ceil(Math.max(header, Math.min(bounds.max, Math.max(bounds.min, values))));
}

function measureColumnWidth<Row extends GridRow>(
    column: GridColumn,
    index: number,
    rows: readonly Row[],
    translate: PluginTranslate,
): number {
    const bounds = KIND_WIDTH[column.kind];
    const header = headerWidth(column);
    if (header >= bounds.max) return Math.ceil(header);
    const identifier = isIdentifierColumn(column);
    const charWidth = identifier ? IDENTIFIER_CHARACTER_WIDTH : CHARACTER_WIDTH;
    const floorChars = Math.floor(Math.max(header, bounds.min) / charWidth);
    const saturationChars = Math.ceil(bounds.max / charWidth);
    let bestLength = floorChars;
    let emptyTextLength: number | undefined;
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
        const cell = rows[rowIndex]!.cells[index];
        if (!cell) continue;
        let len: number;
        switch (cell.type) {
            case 'null':
                len = 4;
                break;
            case 'boolean':
                len = cell.value ? 4 : 5;
                break;
            case 'text':
                if (cell.value.length === 0) {
                    emptyTextLength ??= translate('plugins.database.cell.empty', 'empty').length;
                    len = emptyTextLength;
                } else {
                    len = cell.value.length;
                }
                break;
            case 'integer': {
                const rawLen = cell.value.length;
                if (identifier) {
                    len = rawLen;
                } else {
                    const maxFormattedLen = rawLen <= 3 ? rawLen : rawLen + Math.floor(rawLen / 3);
                    if (maxFormattedLen <= bestLength) continue;
                    len = countLabel(cell.value).length;
                }
                break;
            }
            case 'decimal':
            case 'json':
            case 'temporal':
                len = cell.value.length;
                break;
            case 'float':
                len = String(cell.value).length;
                break;
            case 'partial':
                len = cell.valueType === 'binary'
                    ? presentCell(cell, translate, { identifier }).text.length
                    : cell.value.length;
                break;
            case 'binary':
                len = presentCell(cell, translate, { identifier }).text.length;
                break;
        }
        if (len > bestLength) {
            bestLength = len;
            if (bestLength >= saturationChars) break;
        }
    }
    return gridColumnWidth(column, bestLength);
}

/**
 * The column that names a row (lab dbBrowse/gridp "label column"): a text column a unique index covers, so its value
 * tells rows apart. -1 where none does; the row's key names it then.
 */
export function namingColumnIndex(columns: readonly GridColumn[], uniqueColumns: readonly string[]): number {
    if (uniqueColumns.length === 0) return -1;
    if (uniqueColumns.length <= 4) {
        return columns.findIndex(column => column.kind === 'text' && uniqueColumns.includes(column.name));
    }
    const uniqueSet = new Set(uniqueColumns);
    return columns.findIndex(column => column.kind === 'text' && uniqueSet.has(column.name));
}

const NO_UNIQUE: readonly string[] = [];

/**
 * Every result table (browse and Console) reads as named records below a phone's widest page (430 px less its
 * gutters) and in a narrow Session details pane (lab dbBrowse/gridp, dbConsole/consolep); wider, the grid scrolls
 * sideways. The Collection's `minListWidth`.
 */
export const GRID_MIN_TABLE_WIDTH = 400;

/**
 * One anatomy for every database result table (browse and Console): a data grid. Every column stays, each as wide as
 * its header and the values on screen need within its kind's bounds (the first, the row's identity, no wider), the
 * type under each name, and a table wider than its room scrolls sideways. A phone's row is named by the column that
 * names rows (`uniqueColumns`, else its key) and says the next few values under it.
 */
export function useGridAnatomy<Row extends GridRow, Column extends GridColumn = GridColumn>(columns: readonly Column[], translate: PluginTranslate,
    renderCell: (row: Row, column: Column, index: number) => React.ReactNode, sortable: boolean,
    content: Readonly<{
        rows: readonly Row[];
        uniqueColumns?: readonly string[];
        /** Per column, the length of its longest staged value, so a value typed longer than the loaded ones reads whole. */
        stagedLengths?: readonly number[];
    }>,
    /** Names each row for tests and perf journeys: `<prefix>:<rowKey>`. */
    testIDPrefix?: string): CollectionAnatomy<Row> {
    const { rows, uniqueColumns = NO_UNIQUE, stagedLengths } = content;
    // Measure only until a column hits its kind's upper width bound; header-dominated columns scan 0 rows.
    const columnWidths = React.useMemo(
        () => columns.map((column, index) => Math.max(
            measureColumnWidth(column, index, rows, translate), gridColumnWidth(column, stagedLengths?.[index] ?? 0))),
        [columns, rows, stagedLengths, translate],
    );
    return React.useMemo(() => {
        const [lead, ...rest] = columns;
        const named = namingColumnIndex(columns, uniqueColumns);
        const leadIsIdentifier = isIdentifierColumn(lead);
        const restIsIdentifier = rest.map((column) => isIdentifierColumn(column));
        const leadTitle = (row: Row) => presentGridCell(row.cells[0], translate, { identifier: leadIsIdentifier }).text;
        const namedTitle = (row: Row) => named > 0 && row.cells[named]?.type === 'text' ? presentGridCell(row.cells[named], translate).text : null;
        const fields: CollectionField<Row>[] = rest.map((column, index) => ({
            key: column.name, title: column.name, subtitle: column.typeLabel, minWidth: columnWidths[index + 1] ?? gridColumnWidth(column, 0), priority: rest.length - index,
            align: column.kind === 'number' ? 'end' as const : 'start' as const, sortable,
            ...(column.foreignKey === undefined ? {} : { reference: true }),
            render: (row: Row) => renderCell(row, column, index + 1),
        }));
        return {
            // A result row has no mark: the grid reserves no glyph column for it.
            glyph: () => null,
            loadingGlyph: false,
            ...(testIDPrefix === undefined ? {} : { testID: (row: Row) => `${testIDPrefix}:${row.rowKey}` }),
            columnsOverflow: 'scroll',
            ...(lead ? { titleMinWidth: columnWidths[0] ?? gridColumnWidth(lead, 0), titleSubtitle: lead.typeLabel } : {}),
            title: leadTitle,
            // The table's first column reads like every other value (lab dbBrowse/grid: the key "48212" is a figure
            // like customer_id, end-aligned); the phone row keeps the record-name title.
            ...(lead ? { titleCell: { render: (row: Row) => renderCell(row, lead, 0), align: lead.kind === 'number' ? 'end' as const : 'start' as const } } : {}),
            // Narrow (phone), the row is a record named by the value that tells rows apart, not by its key (lab
            // dbBrowse/gridp "INV-2026-04812"); the table keeps the key as its first column.
            listTitle: row => namedTitle(row) ?? leadTitle(row),
            // Narrow (phone), the fields drop: the first few values that are not keys, and not the row's name, say
            // what the row is under it (lab dbBrowse/gridp). Partial values stay in the row detail.
            byline: (row, layout) => {
                if (layout?.fieldColumns) return null;
                let hasNamedTitle: boolean | undefined;
                let out = '';
                let count = 0;
                for (let index = 0; index < rest.length; index += 1) {
                    const column = rest[index]!;
                    const isId = restIsIdentifier[index]!;
                    if (column.primaryKey !== undefined && isId) continue;
                    const at = index + 1;
                    if (at === named) {
                        hasNamedTitle ??= named > 0 && row.cells[named]?.type === 'text';
                        if (hasNamedTitle) continue;
                    }
                    const cell = row.cells[at];
                    if (cell === undefined || cell.type === 'null' || cell.type === 'partial') continue;
                    const text = presentGridCell(cell, translate, { identifier: isId, brief: true }).text;
                    out = count === 0 ? text : `${out} · ${text}`;
                    count += 1;
                    if (count >= BYLINE_VALUES) break;
                }
                return out || null;
            },
            titleIdentifier: true,
            fields,
            // The name and the key, in every geometry: the table leads with the key, the phone row with the name.
            accessibilityLabel: row => [namedTitle(row), leadTitle(row)].filter(Boolean).join(', '),
            columnTitles: { title: lead ? lead.name : '' },
        } satisfies CollectionAnatomy<Row>;
    }, [columns, translate, renderCell, sortable, uniqueColumns, columnWidths, testIDPrefix]);
}
