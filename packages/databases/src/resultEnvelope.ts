import type {
    DatabaseCellV1,
    DatabaseColumnV1,
    DatabaseCompletenessV1,
    DatabaseContinuationV1,
    DatabaseOperationInputV1,
    DatabaseOperationResultV1,
    DatabasePartialCellV1,
    DatabaseRowV1,
    DatabaseRelationsListInputV1,
    DatabaseRowsReadInputV1,
    DatabaseRowsResultV1,
    DatabaseReadStatementInputV1,
    DatabaseValueRangeV1,
} from '@happier-dev/plugin-sdk/database';
import { databaseStatementTable, databaseStatementTableRow, measureDatabaseStatementTableJson } from '@happier-dev/plugin-sdk/database/statement-table';
import {
    EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
    isExternalActionResultWithinResponseEnvelopeLimitV1,
    measureExternalActionResultResponseEnvelopeUtf8BytesV1,
} from '@happier-dev/plugin-sdk/actions/external-action-limits';
import { databaseRowProjectionV1, databaseRowsBindingV1 } from './rows.js';

// Entries are typed JSON; measure their spelling without rebuilding the whole
// Action framing for each item. The canonical owner still measures acceptance.
const serializedBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const unavailable: DatabaseOperationResultV1 = {
    ok: false, status: 'failed', code: 'database_response_envelope',
    reason: 'The result metadata exceeds the Action response envelope. Request fewer columns or a smaller value range.',
};

function incomplete(continuation?: DatabaseContinuationV1): DatabaseCompletenessV1 {
    return continuation ? { complete: false, reason: 'response_envelope', continuation }
        : { complete: false, reason: 'response_envelope' };
}

type ReadWindow = NonNullable<NonNullable<DatabaseReadStatementInputV1['demand']>['window']>;

function rerun(input: DatabaseReadStatementInputV1, window: ReadWindow, rows = 0): Extract<DatabaseContinuationV1, { kind: 'rerun' }> {
    return { kind: 'rerun', snapshot: false, input: 'original', demand: {
        rows: Math.max(input.demand?.rows ?? 0, rows) + 1, window,
    } };
}

function readRowOffset(input: DatabaseReadStatementInputV1): number {
    const window = input.demand?.window;
    return window?.kind === 'rows' ? window.offset : window?.kind === 'cell' ? window.row : 0;
}

/** Native readers can discard rows beyond an explicit read window. Keep one
 * lookahead so either window can tell whether there are more rows. */
export function databaseStatementReadPrefix(input: DatabaseOperationInputV1): number | undefined {
    if (input.operation !== 'statement.run' || input.mode !== 'read' || !input.demand) return undefined;
    return readRowOffset(input) + (input.demand.window?.kind === 'cell' ? 2 : input.demand.rows + 1);
}

function readCellContinuation(input: DatabaseReadStatementInputV1, cell: DatabasePartialCellV1, column: number): DatabaseContinuationV1 | undefined {
    const offset = cell.range.offset + cell.range.length;
    if (cell.range.total === undefined || offset >= cell.range.total) return undefined;
    const window = input.demand?.window;
    return rerun(input, { kind: 'cell', row: readRowOffset(input), column: window?.kind === 'cell' ? window.column : column,
        range: { offset, length: cell.range.total - offset, unit: cell.range.unit } });
}

function sliceReadCell(cell: DatabaseCellV1, range: DatabaseValueRangeV1): DatabaseCellV1 | string {
    const kind = cell.type === 'partial' ? cell.valueType : cell.type;
    if (kind !== 'text' && kind !== 'json' && kind !== 'binary') return cell;
    if (!('value' in cell) || typeof cell.value !== 'string') return cell;
    const binary = kind === 'binary';
    if (range.unit !== (binary ? 'bytes' : 'utf8_bytes')) return 'invalid_cell_range_unit';
    const bytes = Buffer.from(cell.value, binary ? 'base64' : 'utf8');
    const offset = Math.min(range.offset, bytes.length);
    let end = Math.min(offset + range.length, bytes.length);
    if (!binary) {
        if (offset < bytes.length && (bytes[offset]! & 0xc0) === 0x80) return 'invalid_cell_range_boundary';
        while (end > offset && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end -= 1;
    }
    const retained = bytes.subarray(offset, end);
    const span = { offset, length: retained.length, total: bytes.length };
    return binary
        ? { type: 'partial', valueType: 'binary', encoding: 'base64', value: retained.toString('base64'), range: { ...span, unit: 'bytes' } }
        : kind === 'json'
            ? { type: 'partial', valueType: 'json', encoding: 'utf8', value: retained.toString('utf8'), range: { ...span, unit: 'utf8_bytes' } }
            : { type: 'partial', valueType: 'text', encoding: 'utf8', value: retained.toString('utf8'), range: { ...span, unit: 'utf8_bytes' } };
}

/** Window projection precedes the transport check, including for small replies. */
function projectRead(input: DatabaseReadStatementInputV1,
    result: Extract<DatabaseOperationResultV1, { ok: true; operation: 'statement.run' }>): DatabaseOperationResultV1 {
    if (!input.demand) return result;
    const projected: Array<(typeof result.results)[number]> = [];
    for (const native of result.results) {
        const window = input.demand.window;
        if (window?.kind === 'cell') {
            const column = native.columns[window.column];
            const original = native.rows[window.row]?.cells[window.column];
            if (!column || !original) return { ok: false, status: 'failed', code: 'invalid_action_input', reason: column ? 'row_missing' : 'unknown_column' };
            const cell = sliceReadCell(original, window.range);
            if (typeof cell === 'string') return { ok: false, status: 'failed', code: 'invalid_action_input', reason: cell };
            const nextCell = cell.type === 'partial' ? readCellContinuation(input, cell, window.column) : undefined;
            const nextRow = window.row + 1;
            const next = nextCell ?? (nextRow < native.rows.length ? rerun(input, { kind: 'rows', offset: nextRow }) : undefined);
            projected.push({ ...native, columns: [column], rows: [{ cells: [cell] }],
                completeness: { complete: false, reason: 'page', ...(next ? { continuation: next } : {}) } });
        } else {
            const offset = window?.offset ?? 0;
            const rows = native.rows.slice(offset, offset + input.demand.rows);
            projected.push({ ...native, rows, completeness: offset + rows.length < native.rows.length
                ? { complete: false, reason: 'page', continuation: rerun(input, { kind: 'rows', offset: offset + rows.length }) }
                : native.completeness });
        }
    }
    return { ...result, results: projected };
}

/** Ranges use native bytes; JSON escaping is measured separately by the envelope owner. */
function cellSlicer(cell: DatabaseCellV1): { length: number; bytes: number; slice: (length: number) => DatabasePartialCellV1 } | undefined {
    const kind = cell.type === 'partial' ? cell.valueType : cell.type;
    if (kind !== 'text' && kind !== 'json' && kind !== 'binary') return undefined;
    if (!('value' in cell) || typeof cell.value !== 'string') return undefined;
    const originalRange = cell.type === 'partial' ? cell.range : undefined;
    const offset = originalRange?.offset ?? 0;
    if (kind === 'binary') {
        const bytes = Buffer.from(cell.value, 'base64');
        const total = originalRange ? originalRange.total : offset + bytes.byteLength;
        return { length: bytes.byteLength, bytes: serializedBytes(cell.value) - 2, slice: length => {
            const retained = bytes.subarray(0, length);
            return { type: 'partial', valueType: 'binary', encoding: 'base64', value: retained.toString('base64'),
                range: { offset, length: retained.byteLength, unit: 'bytes', ...(total !== undefined ? { total } : {}) } };
        } };
    }
    // Search is in UTF-16 units but never split a surrogate pair.
    const source = cell.value;
    const total = originalRange ? originalRange.total : offset + Buffer.byteLength(source);
    return { length: source.length, bytes: serializedBytes(source) - 2, slice: length => {
        let end = Math.min(length, source.length);
        if (end > 0 && end < source.length && source.charCodeAt(end - 1) >= 0xD800 && source.charCodeAt(end - 1) <= 0xDBFF) end -= 1;
        const value = source.slice(0, end);
        return { type: 'partial', valueType: kind, encoding: 'utf8', value,
            range: { offset, length: Buffer.byteLength(value), unit: 'utf8_bytes', ...(total !== undefined ? { total } : {}) } };
    } };
}

function remainingCell(input: DatabaseOperationInputV1, cell: DatabasePartialCellV1, row?: DatabaseRowV1, column?: string,
    source?: DatabaseCellV1, columnIndex?: number): DatabaseContinuationV1 | undefined {
    const end = cell.range.total ?? (source?.type === 'partial' ? source.range.offset + source.range.length : cell.range.offset + cell.range.length);
    const range = { ...cell.range, offset: cell.range.offset + cell.range.length,
        length: end - cell.range.offset - cell.range.length };
    if (input.operation === 'cell.read') {
        const { operation: _operation, range: _range, ...operand } = input;
        return { kind: 'cell', input: operand, range };
    }
    if (input.operation === 'rows.read' && row?.identity && column) {
        return { kind: 'cell', input: { target: input.target, relation: input.relation, key: row.identity.key, column,
            ...(input.subscriptionId ? { subscriptionId: input.subscriptionId } : {}) }, range };
    }
    if (input.operation === 'statement.run' && input.mode === 'read' && columnIndex !== undefined) return readCellContinuation(input, cell, columnIndex);
    return undefined;
}

function fitCell(cell: DatabaseCellV1, build: (cell: DatabasePartialCellV1) => DatabaseOperationResultV1): DatabaseOperationResultV1 | undefined {
    const slicer = cellSlicer(cell);
    if (!slicer) return undefined;
    const empty = build(slicer.slice(0));
    const available = EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES - measureExternalActionResultResponseEnvelopeUtf8BytesV1(empty);
    if (available < 0) return undefined;
    // Estimate from the actual escaped value. A strongly escaped prefix halves
    // before the measured overage could discard the whole slice. The canonical
    // envelope measurement decides acceptance.
    let length = Math.min(slicer.length, Math.floor(slicer.length * available / Math.max(1, slicer.bytes)));
    for (;;) {
        const candidate = build(slicer.slice(length));
        const overage = measureExternalActionResultResponseEnvelopeUtf8BytesV1(candidate) - EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES;
        if (overage <= 0) return candidate;
        if (length === 0) return undefined;
        length -= Math.min(overage, Math.ceil(length / 2));
    }
}

const incompleteBytes = serializedBytes(incomplete());
function continuationBytes(next: DatabaseContinuationV1 | undefined): number {
    return next ? serializedBytes(incomplete(next)) - incompleteBytes : 0;
}

function fitList<T>(items: readonly T[], build: (items: T[], completeness: DatabaseCompletenessV1) => DatabaseOperationResultV1,
    next?: (item: T) => DatabaseContinuationV1): DatabaseOperationResultV1 {
    const framingBytes = measureExternalActionResultResponseEnvelopeUtf8BytesV1(build([], incomplete()));
    let bytes = 0;
    let retained = 0;
    for (const item of items) {
        const nextBytes = bytes + serializedBytes(item) + (retained > 0 ? 1 : 0);
        if (framingBytes + nextBytes + continuationBytes(next?.(item)) > EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES) break;
        bytes = nextBytes;
        retained += 1;
    }
    if (retained === 0 && items.length > 0) return unavailable;
    const result = build(items.slice(0, retained), incomplete(retained > 0 ? next?.(items[retained - 1]!) : undefined));
    return isExternalActionResultWithinResponseEnvelopeLimitV1(result) ? result : unavailable;
}

function fitPartialRow(input: DatabaseOperationInputV1, result: DatabaseRowsResultV1, row: DatabaseRowV1,
    build: (result: DatabaseRowsResultV1) => DatabaseOperationResultV1,
    continuation: (count: number) => DatabaseContinuationV1 | undefined): DatabaseOperationResultV1 | undefined {
    // The returned identity and cell range already let the caller inspect the
    // value. Use the page continuation when there are more rows to browse.
    const nextPage = input.operation === 'rows.read' && (result.rows.length > 1 || !result.completeness.complete)
        ? continuation(1) : undefined;
    const rerunPage = input.operation === 'statement.run' ? continuation(0) : undefined;
    const candidates = row.cells.flatMap((cell, index) => {
        const slicer = cellSlicer(cell);
        return slicer ? [{ index, slicer }] : [];
    }).sort((left, right) => right.slicer.bytes - left.slicer.bytes);
    const selected: typeof candidates = [];
    const lengths = new Map<number, number>();
    const render = () => {
        const cells = [...row.cells];
        for (const { index, slicer } of selected) cells[index] = slicer.slice(lengths.get(index) ?? 0);
        const first = selected[0];
        const cell = first ? cells[first.index] : undefined;
        const next = nextPage ?? (cell?.type === 'partial'
            ? remainingCell(input, cell, row, result.columns[first!.index]!.name, row.cells[first!.index], first!.index)
            : undefined);
        return build({ ...result, rows: [{ ...row, cells }],
            completeness: incomplete(next ?? rerunPage) });
    };
    for (const candidate of candidates) {
        selected.push(candidate);
        const framingBytes = measureExternalActionResultResponseEnvelopeUtf8BytesV1(render());
        if (framingBytes > EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES) continue;
        const available = EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES - framingBytes;
        const totalBytes = selected.reduce((sum, value) => sum + value.slicer.bytes, 0);
        for (const { index, slicer } of selected) lengths.set(index, Math.min(slicer.length, Math.floor(slicer.length * available / Math.max(1, totalBytes))));
        for (;;) {
            const value = render();
            const overage = measureExternalActionResultResponseEnvelopeUtf8BytesV1(value) - EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES;
            if (overage <= 0) return value;
            const largest = selected.reduce((left, right) => (lengths.get(left.index) ?? 0) >= (lengths.get(right.index) ?? 0) ? left : right);
            const length = lengths.get(largest.index) ?? 0;
            if (length === 0) return undefined;
            lengths.set(largest.index, length - Math.min(overage, Math.ceil(length / 2)));
        }
    }
    return undefined;
}

function fitRows(input: DatabaseOperationInputV1, result: DatabaseRowsResultV1,
    build: (result: DatabaseRowsResultV1) => DatabaseOperationResultV1,
    continuation: (count: number) => DatabaseContinuationV1 | undefined, providerPage = false): DatabaseOperationResultV1 {
    const framingBytes = measureExternalActionResultResponseEnvelopeUtf8BytesV1(build({ ...result, rows: [], completeness: incomplete() }));
    let bytes = 0;
    let retained = 0;
    for (const row of result.rows) {
        const nextBytes = bytes + serializedBytes(row) + (retained > 0 ? 1 : 0);
        const next = continuation(retained + 1);
        if (framingBytes + nextBytes + continuationBytes(next) > EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES) break;
        bytes = nextBytes;
        retained += 1;
    }
    // Preserve the complete prefix. A separate cell request retains an oversized
    // first row without reclassifying its partial value as a complete SQL cell.
    if (retained === 0 && result.rows[0]) {
        if (providerPage) return unavailable;
        const fitted = fitPartialRow(input, result, result.rows[0], build, continuation);
        if (fitted) return fitted;
    }
    const rows = result.rows.slice(0, retained);
    const fitted = build({ ...result, rows, completeness: incomplete(continuation(retained)) });
    return isExternalActionResultWithinResponseEnvelopeLimitV1(fitted) ? fitted : unavailable;
}

/** Fit rows while native sort values are still available in scan order. */
export function fitDatabaseRowsRead(input: DatabaseRowsReadInputV1, nativeRows: readonly DatabaseRowV1[], plan: {
    output: readonly string[];
    columns: DatabaseColumnV1[];
    primaryKey: readonly string[];
    /** The key that can page the rows, when it isn't the primary key itself. */
    pageKey?: readonly string[];
    order: readonly string[];
    backward: boolean;
}): DatabaseOperationResultV1 {
    const previous = input.page.continuation;
    const binding = databaseRowsBindingV1(input);
    const projection = databaseRowProjectionV1(plan.output, plan.columns.map(column => column.name), plan.primaryKey, plan.order);
    const rows = nativeRows.slice(0, input.page.rows).map(projection.row);
    const continuation = (count: number): DatabaseContinuationV1 => {
        if ((plan.pageKey ?? plan.primaryKey).length && count > 0) {
            return { kind: 'keyset', binding, values: projection.cursor(nativeRows[count - 1]!), direction: plan.backward ? 'backward' : 'forward' };
        }
        return previous?.kind === 'keyset' ? previous
            : { kind: 'offset', binding, offset: (previous?.offset ?? 0) + count };
    };
    const build = (result: DatabaseRowsResultV1): DatabaseOperationResultV1 => ({
        ok: true, operation: 'rows.read', result: plan.backward ? { ...result, rows: [...result.rows].reverse() } : result,
    });
    const result: DatabaseRowsResultV1 = { columns: plan.columns, rows,
        completeness: nativeRows.length > rows.length ? { complete: false, reason: 'page', continuation: continuation(rows.length) } : { complete: true } };
    const complete = build(result);
    return isExternalActionResultWithinResponseEnvelopeLimitV1(complete) ? complete : fitRows(input, result, build, continuation);
}

/** Native paging and envelope truncation resume the same ordered, filtered catalogue. */
export function relationCatalogueContinuation(
    { operation, target, database, schema, search, exactName }: DatabaseRelationsListInputV1,
    after: NonNullable<DatabaseRelationsListInputV1['page']['after']>,
): DatabaseContinuationV1 {
    return { kind: 'catalog', operation, target, after,
        ...(database !== undefined ? { database } : {}), ...(schema !== undefined ? { schema } : {}),
        ...(search !== undefined ? { search } : {}), ...(exactName !== undefined ? { exactName } : {}),
    };
}

/** The statement owner issues its normal continuation for the prefix that the document can show. */
function fitStatementTable(
    input: DatabaseReadStatementInputV1,
    result: Extract<DatabaseOperationResultV1, { ok: true; operation: 'statement.run' }>,
    budget: NonNullable<NonNullable<DatabaseReadStatementInputV1['demand']>['table']>,
    providerContinuation?: (count: number) => DatabaseContinuationV1,
): DatabaseOperationResultV1 {
    const [page, other] = result.results;
    if (!page || other || page.columns.length === 0) return result;
    const build = (rows: DatabaseRowV1[], completeness: DatabaseCompletenessV1) => ({
        ...result, results: [{ ...page, rows, completeness }],
    });
    const framing = measureDatabaseStatementTableJson({ ...databaseStatementTable(page.columns, []), incomplete: true });
    const initial = {
        ...framing,
        actionBytes: measureExternalActionResultResponseEnvelopeUtf8BytesV1(build([], incomplete())),
    };
    const prefix = [initial];
    for (const row of page.rows) {
        const current = prefix[prefix.length - 1]!;
        const tableRow = measureDatabaseStatementTableJson(databaseStatementTableRow(row));
        const comma = Number(prefix.length > 1);
        const bytes = current.bytes + tableRow.bytes + comma;
        const values = current.values + tableRow.values;
        const actionBytes = current.actionBytes + serializedBytes(row) + comma;
        if (bytes > budget.bytes || values > budget.values || actionBytes > EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES) break;
        prefix.push({ bytes, values, actionBytes });
    }
    const resumeAt = providerContinuation ?? (count => rerun(input, { kind: 'rows', offset: readRowOffset(input) + count }));
    // A nonempty page must advance. With zero native rows we can still surface a provider's next token.
    for (let count = prefix.length - 1; count >= Number(page.rows.length > 0); count -= 1) {
        const kept = prefix[count]!;
        if (kept.bytes > budget.bytes || kept.values > budget.values
            || kept.actionBytes > EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES) break;
        const original = count === page.rows.length;
        if (original && page.completeness.complete) return result;
        const cursor = original ? (page.completeness.complete ? undefined : page.completeness.continuation) : resumeAt(count);
        if (!cursor) return result;
        // The document reserves the binding around the cursor. The Action also reserves its continuation field.
        const cursorSize = measureDatabaseStatementTableJson(cursor);
        if (kept.bytes + cursorSize.bytes <= budget.bytes && kept.values + cursorSize.values <= budget.values
            && kept.actionBytes + continuationBytes(cursor) <= EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES) {
            return build(page.rows.slice(0, count), { complete: false, reason: 'page', continuation: cursor });
        }
    }
    return unavailable;
}

/** Fit typed database data to the canonical Action transport response envelope. */
export function fitDatabaseOperationResult(input: DatabaseOperationInputV1, result: DatabaseOperationResultV1,
    options?: { providerContinuation: (returnedRows: number) => DatabaseContinuationV1 }): DatabaseOperationResultV1 {
    if (!options && input.operation === 'statement.run' && input.mode === 'read' && result.ok && result.operation === 'statement.run') {
        result = projectRead(input, result);
    }
    if (input.operation === 'statement.run' && input.mode === 'read' && input.demand?.table
        && input.demand.window?.kind !== 'cell' && result.ok && result.operation === 'statement.run') {
        result = fitStatementTable(input, result, input.demand.table, options?.providerContinuation);
    }
    if (isExternalActionResultWithinResponseEnvelopeLimitV1(result)) return result;
    if (!result.ok) return unavailable;
    if (result.operation === 'schemas.list' && input.operation === 'schemas.list') {
        return fitList(result.schemas, (schemas, completeness) => ({ ...result, schemas, completeness }), last => ({
            kind: 'catalog', operation: input.operation, target: input.target, after: last.name,
            ...(input.database ? { database: input.database } : {}), ...(input.search !== undefined ? { search: input.search } : {}),
        }));
    }
    if (result.operation === 'relations.list' && input.operation === 'relations.list') {
        return fitList(result.relations, (relations, completeness) => ({ ...result, relations, completeness }), last =>
            relationCatalogueContinuation(input, { schema: last.relation.schema, name: last.relation.name }));
    }
    if (result.operation === 'cell.read') {
        return fitCell(result.value, cell => ({ ...result, value: cell, completeness: incomplete(remainingCell(input, cell, undefined, undefined, result.value)) })) ?? unavailable;
    }
    if (result.operation === 'statement.run') {
        const summaries = result.results.map(value => ({ columns: [], rows: [], completeness: incomplete(),
            ...(value.command !== undefined ? { command: value.command } : {}),
            ...(value.affectedRows !== undefined ? { affectedRows: value.affectedRows } : {}),
            ...(value.durationMs !== undefined ? { durationMs: value.durationMs } : {}) }));
        // Admit acknowledgements first. If even their ordered list must be
        // shortened, do not traverse all original row/column metadata again.
        const summaryPrefix = fitList(summaries, (entries, completeness) => ({ ...result, results: entries, completeness }));
        if (!summaryPrefix.ok || summaryPrefix.operation !== 'statement.run' || summaryPrefix.results.length < summaries.length) return summaryPrefix;
        // Reserve each later statement's metadata and incompleteness before rows.
        const results = result.results.map(value => ({ ...value, rows: [], completeness: incomplete() }));
        let fitted = result;
        fitted = { ...result, results };
        if (!isExternalActionResultWithinResponseEnvelopeLimitV1(fitted)) {
            fitted = { ...result, results: summaries };
        }
        for (let index = 0; index < result.results.length; index += 1) {
            const original = result.results[index]!;
            const complete = { ...fitted, results: fitted.results.map((value, position) => position === index ? original : value) };
            if (isExternalActionResultWithinResponseEnvelopeLimitV1(complete)) { fitted = complete; continue; }
            const next = fitRows(input, original,
                value => ({ ...fitted, results: fitted.results.map((old, position) => position === index ? { ...original, ...value } : old) }),
                options?.providerContinuation ?? (count => input.operation === 'statement.run' && input.mode === 'read'
                    ? rerun(input, { kind: 'rows', offset: readRowOffset(input) + count }, original.rows.length)
                    : undefined), options !== undefined);
            if (!next.ok || next.operation !== 'statement.run') {
                // Delivery must not relabel a successful native mutation as a
                // failed operation merely because RETURNING metadata is large.
                fitted = { ...fitted, results: fitted.results.map((value, position) => position === index ? summaries[index]! : value) };
                continue;
            }
            fitted = next;
        }
        return isExternalActionResultWithinResponseEnvelopeLimitV1(fitted) ? fitted : unavailable;
    }
    return unavailable;
}
