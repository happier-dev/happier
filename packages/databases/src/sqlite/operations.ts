import type {
    DatabaseCellReadInputV1,
    DatabaseEditV1,
    DatabaseFailureV1,
    DatabaseFilterV1,
    DatabaseNamedCellV1,
    DatabaseIncomingForeignKeyV1,
    DatabaseOperationInputV1,
    DatabaseOperationResultV1,
    DatabaseOrderV1,
    DatabaseRelationStructureV1,
    DatabaseRelationV1,
    DatabaseRowsReadInputV1,
    DatabaseSemanticTypeV1,
    DatabaseStatementResultV1,
    DatabaseStatementV1,
    DatabaseValueV1,
} from '@happier-dev/plugin-sdk/database';
import type { SqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { scanSqliteStatements, sqliteStatementBindings } from './statement.js';
import { quoteSqliteIdentifier, SQLITE_INTERNAL_OBJECT_NAME_GLOB } from './identifiers.js';
import { fitDatabaseRowsRead, relationCatalogueContinuation } from '../resultEnvelope.js';
import { projectDatabaseCellRange } from '../cellRange.js';
import { databaseRowsBindingV1 } from '../rows.js';
import { compileSqliteStatsV1, type SqliteStatsCompilationV1 } from './stats.js';
import { statsNativeRowsV1, statsOperationResultV1, type DatabaseStatsExecutionContextV1, type DatabaseStatsNativeRowV1 } from '../stats.js';
export { quoteSqliteIdentifier } from './identifiers.js';
export { DatabaseStatementError } from '../lexer.js';

export type SqliteNativeValue = string | number | bigint | Uint8Array | null;
export interface SqliteNativeResult {
    columns: Array<{ name: string; type: string | null }>;
    rows: SqliteNativeValue[][];
    changes: bigint | null;
}
export interface SqliteCompiledStatement { text: string; values: SqliteNativeValue[]; namedParameters?: ReadonlyMap<number, string> }
export type SqliteQuery = (statement: SqliteCompiledStatement) => SqliteNativeResult;
export type SqliteExecutionOptions = Readonly<{
    utf16Encoding?: 'UTF-16le' | 'UTF-16be' | undefined;
    stats?: DatabaseStatsExecutionContextV1 & SqliteStatsCompilationV1;
}>;

export class SqliteOperationError extends Error {
    constructor(readonly failure: DatabaseFailureV1) { super(failure.code); this.name = 'SqliteOperationError'; }
}
function unavailable(reason: string): never {
    throw new SqliteOperationError({ ok: false, status: 'unavailable', code: 'database_operation_unavailable', reason });
}
function invalid(reason: string): never {
    throw new SqliteOperationError({ ok: false, status: 'failed', code: 'invalid_action_input', reason });
}
function qualified(relation: DatabaseRelationV1): string {
    return `${quoteSqliteIdentifier(relation.schema)}.${quoteSqliteIdentifier(relation.name)}`;
}
export function sqliteParameter(value: DatabaseValueV1): SqliteNativeValue {
    switch (value.type) {
        case 'null': return null;
        case 'binary': return Buffer.from(value.value, 'base64');
        case 'integer': return BigInt(value.value);
        case 'boolean': return value.value ? 1n : 0n;
        case 'float': return typeof value.value === 'number' ? value.value : Number(value.value);
        default: return value.value;
    }
}
function compileStatement(statement: DatabaseStatementV1): SqliteCompiledStatement {
    const { parameterCount, ...binding } = sqliteStatementBindings(statement.sql);
    if (statement.parameters.length < parameterCount) {
        throw new SqliteOperationError({ ok: false, status: 'failed', code: 'invalid_parameters', reason: 'missing_parameter_value' });
    }
    return { ...binding, values: statement.parameters.map(sqliteParameter) };
}
export function sqliteSemanticType(nativeType: string | null): DatabaseSemanticTypeV1 {
    const type = nativeType?.toUpperCase() ?? '';
    if (type.includes('JSON')) return 'json';
    if (type.includes('BOOL')) return 'boolean';
    if (type.includes('INT')) return 'integer';
    if (type.includes('CHAR') || type.includes('CLOB') || type.includes('TEXT')) return 'text';
    if (type.includes('BLOB')) return 'binary';
    if (type.includes('REAL') || type.includes('FLOA') || type.includes('DOUB')) return 'float';
    if (type.includes('DATE') || type.includes('TIME')) return 'temporal';
    // SQLite NUMERIC affinity can store INTEGER, REAL or TEXT, with no fixed decimal precision.
    return 'unknown';
}
function decodeSqliteValueWithSemantic(
    value: SqliteNativeValue,
    nativeType: string | null,
    semantic: DatabaseSemanticTypeV1,
): DatabaseValueV1 {
    if (value === null) return { type: 'null' };
    if (value instanceof Uint8Array) {
        return { type: 'binary', encoding: 'base64', value: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') };
    }
    if (semantic === 'boolean' && (value === 0n || value === 1n)) return { type: 'boolean', value: value === 1n };
    if (typeof value === 'bigint') return { type: 'integer', value: String(value) };
    if (typeof value === 'number') return { type: 'float', value: Number.isFinite(value) ? value : value === Infinity ? 'Infinity' : value === -Infinity ? '-Infinity' : 'NaN' };
    if (semantic === 'json') return { type: 'json', value };
    if (semantic === 'temporal') return { type: 'temporal', nativeType: nativeType!, value };
    return { type: 'text', value };
}
export function decodeSqliteValue(value: SqliteNativeValue, nativeType: string | null): DatabaseValueV1 {
    if (value === null) return { type: 'null' };
    if (value instanceof Uint8Array) {
        return { type: 'binary', encoding: 'base64', value: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') };
    }
    return decodeSqliteValueWithSemantic(value, nativeType, sqliteSemanticType(nativeType));
}
export function decodeSqliteResult(result: SqliteNativeResult): DatabaseStatementResultV1 {
    const colCount = result.columns.length;
    const columns = new Array<DatabaseStatementResultV1['columns'][number]>(colCount);
    const rawTypes = new Array<string | null>(colCount);
    const semantics = new Array<DatabaseSemanticTypeV1>(colCount);
    for (let c = 0; c < colCount; c += 1) {
        const col = result.columns[c]!;
        const semantic = sqliteSemanticType(col.type);
        rawTypes[c] = col.type;
        semantics[c] = semantic;
        columns[c] = { name: col.name, nativeType: col.type || 'unknown', semanticType: semantic };
    }
    const rowCount = result.rows.length;
    const rows = new Array<DatabaseStatementResultV1['rows'][number]>(rowCount);
    for (let r = 0; r < rowCount; r += 1) {
        const nativeRow = result.rows[r]!;
        const cells = new Array<DatabaseValueV1>(nativeRow.length);
        for (let c = 0; c < nativeRow.length; c += 1) {
            cells[c] = decodeSqliteValueWithSemantic(nativeRow[c]!, rawTypes[c]!, semantics[c]!);
        }
        rows[r] = { cells };
    }
    return { columns, rows, ...(result.changes === null ? {} : { affectedRows: String(result.changes) }), completeness: { complete: true } };
}
function bind(statement: SqliteCompiledStatement, value: DatabaseValueV1): string {
    statement.values.push(sqliteParameter(value)); return `?${statement.values.length}`;
}
export function compileSqliteFilter(filter: DatabaseFilterV1, statement: SqliteCompiledStatement): string {
    switch (filter.kind) {
        case 'null': return `${quoteSqliteIdentifier(filter.column)} IS ${filter.isNull ? '' : 'NOT '}NULL`;
        case 'not': return `(NOT ${compileSqliteFilter(filter.filter, statement)})`;
        case 'and': case 'or': return filter.filters.length ? `(${filter.filters.map(child => compileSqliteFilter(child, statement)).join(filter.kind === 'and' ? ' AND ' : ' OR ')})` : filter.kind === 'and' ? '1' : '0';
        case 'comparison': {
            const column = quoteSqliteIdentifier(filter.column); const value = bind(statement, filter.value);
            if (filter.operator === 'contains') return `(instr(CAST(${column} AS TEXT),CAST(${value} AS TEXT))>0)`;
            const operators = { eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' } as const;
            return `${column} ${operators[filter.operator]} ${value}`;
        }
    }
}
function text(row: readonly SqliteNativeValue[], index: number): string { return String(row[index] ?? ''); }
function catalog(query: SqliteQuery, sql: string, values: SqliteNativeValue[]): SqliteNativeValue[][] { return query({ text: sql, values }).rows; }
function indexDefinition(sql: string): { expressions: string[]; predicate?: string } {
    const { tokens } = scanSqliteStatements(sql);
    const expressions: string[] = []; let depth = 0; let start: number | undefined; let ended = false;
    for (const token of tokens) {
        const raw = sql.slice(token.start, token.end);
        if (ended) {
            if (token.kind === 'word' && raw.toUpperCase() === 'WHERE') return { expressions, predicate: sql.slice(token.end).trim().replace(/;\s*$/u, '') };
            continue;
        }
        if (token.kind !== 'symbol') continue;
        if (raw === '(') { if (depth++ === 0) start = token.end; }
        else if (raw === ')') { if (--depth === 0 && start !== undefined) { expressions.push(sql.slice(start, token.start).trim()); ended = true; } }
        else if (raw === ',' && depth === 1 && start !== undefined) { expressions.push(sql.slice(start, token.start).trim()); start = token.end; }
    }
    return { expressions };
}
function readRelationMetadata(query: SqliteQuery, relation: DatabaseRelationV1, primaryOnly = false, cellColumn?: string) {
    const master = `${quoteSqliteIdentifier(relation.schema)}.sqlite_schema`;
    const identity = catalog(query, `SELECT type,sql FROM ${master} WHERE name=? AND type IN ('table','view')`, [relation.name])[0];
    if (!identity) unavailable('relation_missing');
    const kind: DatabaseRelationStructureV1['kind'] = identity[0] === 'view' ? 'view' : 'table';
    const columns = catalog(query, `SELECT cid,name,type,"notnull",dflt_value,pk,hidden FROM pragma_table_xinfo(?,?)
        ${cellColumn === undefined ? '' : 'WHERE pk > 0 OR name=?'} ORDER BY cid`,
        cellColumn === undefined ? [relation.name, relation.schema] : [relation.name, relation.schema, cellColumn]);
    const primaryKey = columns.filter(row => Number(row[5]) > 0).sort((a, b) => Number(a[5]) - Number(b[5])).map(row => text(row, 1));
    const indexes = primaryOnly && primaryKey.length === 0
        ? []
        : catalog(query, `SELECT indexes.name,indexes."unique",indexes.origin,indexes.partial,
            ${primaryOnly ? 'NULL' : 'definition.sql'},parts.cid,parts.name,parts."desc",parts.coll
            FROM pragma_index_list(?,?) indexes
            ${primaryOnly ? '' : `LEFT JOIN ${master} definition ON definition.type='index' AND definition.name=indexes.name`}
            LEFT JOIN pragma_index_xinfo(indexes.name,?) parts ON parts.key=1
            ${primaryOnly ? "WHERE indexes.origin='pk'" : ''}
            ORDER BY indexes.seq,parts.seqno`, [relation.name, relation.schema, relation.schema]);
    // A single INTEGER PK without a separate PK index aliases the nonnullable
    // rowid. INTEGER PRIMARY KEY DESC is the SQLite exception and has an index.
    const hasPrimaryIndex = indexes.some(row => row[2] === 'pk');
    const rowidAlias = primaryKey.length === 1 && !hasPrimaryIndex
        && columns.find(row => text(row, 1) === primaryKey[0])?.[2]?.toString().toUpperCase() === 'INTEGER' ? primaryKey[0] : undefined;
    const definitions = columns.filter(row => Number(row[6]) !== 1).map(row => ({
        name: text(row, 1), nativeType: text(row, 2) || 'unknown', semanticType: sqliteSemanticType(text(row, 2)),
        nullable: Number(row[3]) === 0 && text(row, 1) !== rowidAlias, defaultExpression: row[4] === null ? null : text(row, 4),
        generated: Number(row[6]) === 2 || Number(row[6]) === 3,
    }));
    // SQLite can repeat NULL in a key declared without NOT NULL, so such a key can't page rows.
    const stableKey = primaryKey.every(name => definitions.some(column => column.name === name && !column.nullable))
        ? primaryKey : [];
    // Indexed keys can override a column's collation, including multiple
    // collation terms for one column. Rowid aliases use the column directly.
    const primaryKeyExpressions = new Map<string, string[]>();
    for (const row of indexes) {
        const name = row[6];
        const collation = row[8];
        if (row[2] !== 'pk' || typeof name !== 'string' || typeof collation !== 'string') continue;
        const expression = `${quoteSqliteIdentifier(name)} COLLATE ${quoteSqliteIdentifier(collation)}`;
        const expressions = primaryKeyExpressions.get(name);
        if (expressions) expressions.push(expression);
        else primaryKeyExpressions.set(name, [expression]);
    }
    return { master, identity, kind, columnRows: columns, primaryKey, stableKey, primaryKeyExpressions, indexes, columns: definitions };
}
function structure(query: SqliteQuery, relation: DatabaseRelationV1, includeIncoming = false): DatabaseRelationStructureV1 {
    const { master, identity, kind, columnRows, columns, primaryKey, indexes } = readRelationMetadata(query, relation);
    // SQLite exposes foreign keys per source table, so the reverse lookup walks this schema's tables in one statement.
    const incoming = includeIncoming && kind === 'table' ? `
        UNION ALL
        SELECT 1,source.name,fk.id,fk.seq,fk."table",fk."from",fk."to"
        FROM selected CROSS JOIN ${master} source
        CROSS JOIN pragma_foreign_key_list(source.name,selected.schema_name) fk
        WHERE source.type='table' AND fk."table"=selected.name COLLATE NOCASE` : '';
    const foreign = catalog(query, `WITH selected(name,schema_name) AS (VALUES (?,?))
        SELECT 0,selected.name,fk.id,fk.seq,coalesce(target.name,fk."table"),fk."from",
            coalesce(fk."to",(SELECT name FROM pragma_table_xinfo(fk."table",selected.schema_name) WHERE pk=fk.seq+1))
        FROM selected CROSS JOIN pragma_foreign_key_list(selected.name,selected.schema_name) fk
        LEFT JOIN ${master} target ON target.type='table' AND fk."table"=target.name COLLATE NOCASE
        ${incoming}
        ORDER BY 1,2,3,4`, [relation.name, relation.schema]);
    const outgoing = new Map<string, { name: string; target: DatabaseRelationV1; columns: string[]; targetColumns: string[] }>();
    const incomingByName = new Map<string, { name: string; source: DatabaseRelationV1; sourceColumns: string[]; targetColumns: Array<string | null> }>();
    for (const row of foreign) {
        const source = { schema: relation.schema, name: text(row, 1) };
        const name = `${source.name}_fk_${text(row, 2)}`;
        const destination = row[6];
        if (Number(row[0]) === 0) {
            if (typeof destination !== 'string') unavailable('foreign_key_destination_unavailable');
            let key = outgoing.get(name);
            if (!key) {
                key = { name, target: { schema: relation.schema, name: text(row, 4) }, columns: [], targetColumns: [] };
                outgoing.set(name, key);
            }
            key.columns.push(text(row, 5));
            key.targetColumns.push(destination);
        } else {
            let key = incomingByName.get(name);
            if (!key) {
                key = { name, source, sourceColumns: [], targetColumns: [] };
                incomingByName.set(name, key);
            }
            key.sourceColumns.push(text(row, 5));
            key.targetColumns.push(typeof destination === 'string' ? destination : null);
        }
    }
    const incomingForeignKeys: DatabaseIncomingForeignKeyV1[] = [];
    if (incomingByName.size > 0) {
        // The pragma preserves destination spelling. SQLite matches identifiers case-insensitively for ASCII.
        const foldIdentifier = (name: string) => name.replace(/[A-Z]/g, letter => letter.toLowerCase());
        const columnNames = new Map(columnRows.map(row => {
            const name = text(row, 1);
            return [foldIdentifier(name), name] as const;
        }));
        for (const key of incomingByName.values()) {
            // An omitted destination uses the entire ordered parent PK.
            const targetColumns = key.targetColumns[0] === null ? primaryKey
                : key.targetColumns.map(name => name === null ? undefined : columnNames.get(foldIdentifier(name)));
            if (targetColumns.length === key.sourceColumns.length && targetColumns.every(name => name !== undefined)) {
                incomingForeignKeys.push({ ...key, targetColumns });
            }
        }
    }
    const indexRows = new Map<string, SqliteNativeValue[][]>();
    for (const row of indexes) {
        const name = text(row, 0);
        let parts = indexRows.get(name);
        if (!parts) indexRows.set(name, parts = []);
        parts.push(row);
    }
    return { relation, kind, columns, primaryKey,
        indexes: Array.from(indexRows, ([name, rows]) => {
            const first = rows[0]!;
            const definition = first[4];
            const parsed = typeof definition === 'string' && (Number(first[3]) === 1 || rows.some(row => Number(row[5]) === -2))
                ? indexDefinition(definition) : { expressions: [] };
            return { name, unique: Number(first[1]) === 1, primary: first[2] === 'pk',
                columns: rows.filter(row => row[5] != null).map((row, position) => ({
                    ...(Number(row[5]) === -2 ? { kind: 'expression' as const, expression: parsed.expressions[position] ?? '' } : { kind: 'column' as const, column: text(row, 6) }),
                    direction: Number(row[7]) ? 'desc' as const : 'asc' as const })),
                ...(parsed.predicate ? { predicate: parsed.predicate } : {}) };
        }),
        foreignKeys: [...outgoing.values()], ...(includeIncoming ? { incomingForeignKeys } : {}),
        ...(kind === 'view' ? { viewDefinition: text(identity, 1) } : {}),
        capabilities: [{ operation: 'rows.read', available: true }, kind === 'table' ? { operation: 'edits.apply', available: true } : { operation: 'edits.apply', available: false, code: 'database_relation_read_only', reason: 'Views are read-only in the workbench' }] };
}
function keyExpressions(column: string, primaryKey: ReadonlyMap<string, readonly string[]>): readonly string[] {
    return primaryKey.get(column) ?? [quoteSqliteIdentifier(column)];
}

/** A key is unique unless one of its values is NULL. */
function hasEmptyKey(key: readonly DatabaseNamedCellV1[]): boolean {
    return key.some(item => item.value.type === 'null');
}

function keyedPredicates(
    key: readonly DatabaseNamedCellV1[],
    statement: SqliteCompiledStatement,
    primaryKey: ReadonlyMap<string, readonly string[]>,
): string[] {
    return key.flatMap(item => {
        const value = bind(statement, item.value);
        return keyExpressions(item.column, primaryKey).map(expression => `${expression} IS ${value}`);
    });
}

function keyset(
    order: readonly (DatabaseOrderV1 & { expression: string })[],
    values: readonly DatabaseNamedCellV1[],
    statement: SqliteCompiledStatement,
    backward: boolean,
): string {
    const prior: string[] = []; const alternatives: string[] = [];
    for (const item of order) {
        const cell = values.find(value => value.column === item.column)?.value;
        if (!cell) invalid('invalid_page_continuation');
        const column = item.expression; const value = bind(statement, cell);
        const ascending = (item.direction === 'asc') !== backward;
        const nullsFirst = (item.nulls === 'first' || (!item.nulls && item.direction === 'asc')) !== backward;
        const after = cell.type === 'null' ? nullsFirst ? `${column} IS NOT NULL` : '0'
            : `(${column} ${ascending ? '>' : '<'} ${value}${nullsFirst ? '' : ` OR ${column} IS NULL`})`;
        alternatives.push(`(${[...prior, after].join(' AND ')})`); prior.push(`${column} IS ${value}`);
    }
    return `(${alternatives.join(' OR ')})`;
}
function readRows(query: SqliteQuery, input: DatabaseRowsReadInputV1): DatabaseOperationResultV1 {
    const metadata = readRelationMetadata(query, input.relation, true);
    const columnByName = new Map(metadata.columns.map(column => [column.name, column] as const));
    const pageKey = metadata.stableKey;
    const selected = input.columns.length ? input.columns : metadata.columns.map(column => column.name);
    const order = [...input.order];
    const requestedOrder = new Map(input.order.map(item => [item.column, item] as const));
    const sort = input.order.map(item => ({ ...item, expression: quoteSqliteIdentifier(item.column) }));
    // Keep the requested column ordering. Append the paging key's native
    // comparison terms to resolve ties under the column's default collation.
    for (const column of pageKey) {
        const requested = requestedOrder.get(column);
        const item = requested ?? { column, direction: 'asc' as const };
        if (!requested) order.push(item);
        if (!requested || metadata.primaryKeyExpressions.has(column)) {
            sort.push(...keyExpressions(column, metadata.primaryKeyExpressions).map(expression => ({ ...item, expression })));
        }
    }
    const output = [...selected];
    const outputSet = new Set(output);
    for (const column of metadata.primaryKey) {
        if (!outputSet.has(column)) { output.push(column); outputSet.add(column); }
    }
    for (const item of order) {
        if (!outputSet.has(item.column)) { output.push(item.column); outputSet.add(item.column); }
    }
    for (const column of output) if (!columnByName.has(column)) invalid('unknown_column');
    const statement: SqliteCompiledStatement = { text: '', values: [] };
    const where = input.filter ? [compileSqliteFilter(input.filter, statement)] : [];
    const continuation = input.page.continuation;
    if (continuation && JSON.stringify(databaseRowsBindingV1(continuation.binding)) !== JSON.stringify(databaseRowsBindingV1(input))) invalid('invalid_page_continuation');
    if (continuation?.kind === 'keyset' && !pageKey.length) invalid('invalid_page_continuation');
    const backward = continuation?.kind === 'keyset' && continuation.direction === 'backward';
    if (continuation?.kind === 'keyset') where.push(keyset(sort, continuation.values, statement, backward));
    statement.text = `SELECT ${output.map(quoteSqliteIdentifier).join(',')} FROM ${qualified(input.relation)}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`;
    if (sort.length) statement.text += ` ORDER BY ${sort.map(item => `${item.expression} ${(item.direction === 'asc') !== backward ? 'ASC' : 'DESC'} NULLS ${(item.nulls === 'first' || (!item.nulls && item.direction === 'asc')) !== backward ? 'FIRST' : 'LAST'}`).join(',')}`;
    statement.values.push(input.page.rows + 1); statement.text += ` LIMIT ?${statement.values.length}`;
    if (continuation?.kind === 'offset') { statement.values.push(continuation.offset); statement.text += ` OFFSET ?${statement.values.length}`; }
    const decoded = decodeSqliteResult(query(statement));
    return fitDatabaseRowsRead(input, decoded.rows, { output, primaryKey: metadata.primaryKey, pageKey, order: order.map(item => item.column), backward,
        columns: selected.map(column => columnByName.get(column)!),
    });
}
function compileEdit(relation: DatabaseRelationV1, change: DatabaseEditV1, metadata: Pick<ReturnType<typeof readRelationMetadata>, 'columns' | 'primaryKey' | 'primaryKeyExpressions'>): SqliteCompiledStatement {
    const statement: SqliteCompiledStatement = { text: '', values: [] };
    if (change.kind !== 'insert') {
        if (!metadata.primaryKey.length || hasEmptyKey(change.key)) unavailable('primary_key_required');
        if (change.key.length !== metadata.primaryKey.length || metadata.primaryKey.some(column => !change.key.some(item => item.column === column))) invalid('invalid_row_identity');
    }
    const columnByName = new Map(metadata.columns.map(item => [item.name, item] as const));
    const expression = (column: string, value: Extract<DatabaseEditV1, { kind: 'insert' }>['values'][number]['value']) => {
        const definition = columnByName.get(column);
        if (!definition || definition.generated) invalid('column_not_writable');
        return value.kind === 'default' ? definition.defaultExpression ?? 'NULL' : bind(statement, value.cell);
    };
    if (change.kind === 'insert') {
        // SQLite supports DEFAULT VALUES but not DEFAULT as an individual VALUES expression.
        for (const item of change.values) expression(item.column, { kind: 'default' });
        const values = change.values.filter(item => item.value.kind !== 'default');
        statement.text = values.length ? `INSERT INTO ${qualified(relation)} (${values.map(item => quoteSqliteIdentifier(item.column)).join(',')}) VALUES (${values.map(item => expression(item.column, item.value)).join(',')})` : `INSERT INTO ${qualified(relation)} DEFAULT VALUES`;
    } else {
        const predicates = keyedPredicates(change.key, statement, metadata.primaryKeyExpressions);
        if (change.kind === 'update') {
            const originalByColumn = new Map(change.original.map(value => [value.column, value] as const));
            for (const item of change.values) {
                const original = originalByColumn.get(item.column);
                if (!original) invalid('missing_original_value');
                const column = quoteSqliteIdentifier(item.column); const value = bind(statement, original.value);
                const equality = original.value.type === 'text' || original.value.type === 'json' || original.value.type === 'temporal'
                    ? `CAST(${column} AS BLOB) IS CAST(${value} AS BLOB)` : `${column} IS ${value}`;
                predicates.push(`(typeof(${column}) = typeof(${value}) AND ${equality})`);
            }
            statement.text = `UPDATE ${qualified(relation)} SET ${change.values.map(item => `${quoteSqliteIdentifier(item.column)}=${expression(item.column, item.value)}`).join(',')} WHERE ${predicates.join(' AND ')}`;
        } else statement.text = `DELETE FROM ${qualified(relation)} WHERE ${predicates.join(' AND ')}`;
    }
    return statement;
}
function readCell(
    query: SqliteQuery,
    input: DatabaseCellReadInputV1,
    utf16Encoding: SqliteExecutionOptions['utf16Encoding'],
): DatabaseOperationResultV1 {
    const metadata = readRelationMetadata(query, input.relation, true, input.column);
    if (!metadata.primaryKey.length || hasEmptyKey(input.key) || input.key.length !== metadata.primaryKey.length || metadata.primaryKey.some(column => !input.key.some(item => item.column === column))) invalid('primary_key_required');
    const definition = metadata.columns.find(column => column.name === input.column); if (!definition) invalid('unknown_column');
    const statement: SqliteCompiledStatement = { text: '', values: [] };
    const key = keyedPredicates(input.key, statement, metadata.primaryKeyExpressions);
    const column = quoteSqliteIdentifier(input.column);
    const storage = `typeof(${column})`;
    const { offset, length } = input.range;
    statement.values.push(offset + 1, length);
    const slice = `substr(bytes,?${statement.values.length - 1},?${statement.values.length})`;
    // Fetch UTF-16 text as bytes to preserve embedded NULs at the native boundary.
    // UTF-8 text and actual BLOB values can be sliced in SQLite as usual.
    const page = utf16Encoding ? `CASE WHEN storage='blob' THEN ${slice} ELSE bytes END` : slice;
    statement.text = `WITH cell(bytes, storage) AS MATERIALIZED (
        SELECT CAST(${column} AS BLOB),${storage} FROM ${qualified(input.relation)} WHERE ${key.join(' AND ')}
    ) SELECT ${page},length(bytes),storage FROM cell`;
    const row = query(statement).rows[0]; if (!row) unavailable('row_missing');
    if (row[0] === null) return { ok: true, operation: input.operation, value: { type: 'null' }, completeness: { complete: true } };
    // SQLite's actual storage class can differ from the declared affinity.
    const binary = row[2] === 'blob';
    if (input.range.unit !== (binary ? 'bytes' : 'utf8_bytes')) invalid('invalid_cell_range_unit');
    if (!(row[0] instanceof Uint8Array)) throw new Error('SQLite returned invalid binary data');
    const valueType = binary ? 'binary' : definition.semanticType === 'json' ? 'json' : 'text';
    if (!binary && utf16Encoding) {
        const text = new TextDecoder(utf16Encoding, { ignoreBOM: true }).decode(row[0]);
        const utf8 = Buffer.from(text);
        return projectDatabaseCellRange(input, utf8.subarray(offset, offset + length), utf8.length, valueType, invalid);
    }
    return projectDatabaseCellRange(input, Buffer.from(row[0]), Number(row[1]), valueType, invalid);
}

export function registerSqliteOperationFunctions(database: Pick<SqliteDatabaseSync, 'registerTextFunction'>) {
    // Match catalog names with the same Unicode casing used for the search term.
    database.registerTextFunction('happier_catalog_lower', name => name.toLowerCase());
}

/** Pure dialect semantics; the transport owns the containing atomic transaction. */
export function executeSqliteOperation(input: DatabaseOperationInputV1, query: SqliteQuery, options: SqliteExecutionOptions = {}): DatabaseOperationResultV1 {
    switch (input.operation) {
        case 'describe': return unavailable('Target descriptions belong to the selected-target resolver');
        case 'schemas.list': {
            const names = catalog(query, 'SELECT name FROM pragma_database_list WHERE (? IS NULL OR instr(name,?)>0) AND (? IS NULL OR name>?) ORDER BY name LIMIT ?', [input.search ?? null, input.search ?? null, input.page.after ?? null, input.page.after ?? null, input.page.rows + 1]);
            const rows = names.slice(0, input.page.rows);
            return { ok: true, operation: input.operation, schemas: rows.map(row => ({ name: text(row, 0) })), completeness: names.length > rows.length ? { complete: false, reason: 'page', continuation: { kind: 'catalog', operation: input.operation, target: input.target, ...(input.search ? { search: input.search } : {}), after: text(rows.at(-1)!, 0) } } : { complete: true } };
        }
        case 'relations.list': {
            const { schema = null, search = null, exactName = null, page } = input;
            const native = catalog(query, `SELECT name,type,schema FROM pragma_table_list(?)
                WHERE name NOT GLOB '${SQLITE_INTERNAL_OBJECT_NAME_GLOB}' AND (? IS NULL OR schema=?)
                AND (? IS NULL OR instr(happier_catalog_lower(name),?)>0) AND (? IS NULL OR name=?)
                AND (? IS NULL OR (schema,name)>(?,?)) ORDER BY schema,name LIMIT ?`,
                [exactName, schema, schema, search, search?.toLowerCase() ?? null, exactName, exactName, page.after?.schema ?? null,
                    page.after?.schema ?? null, page.after?.name ?? null, page.rows + 1]);
            const relations = native.slice(0, page.rows).map(row => ({
                relation: { schema: text(row, 2), name: text(row, 0) }, kind: row[1] === 'view' ? 'view' as const : 'table' as const,
            }));
            return { ok: true, operation: input.operation, relations, completeness: native.length > relations.length
                ? { complete: false, reason: 'page', continuation: relationCatalogueContinuation(input, relations.at(-1)!.relation) }
                : { complete: true } };
        }
        case 'relation.structure': return { ok: true, operation: input.operation, structure: structure(query, input.relation, true) };
        case 'rows.read': return readRows(query, input);
        case 'cell.read': return readCell(query, input, options.utf16Encoding);
        case 'statement.run': {
            const statements = (input.mode === 'read' ? [input.statement] : input.statements).map(compileStatement);
            const results: DatabaseStatementResultV1[] = [];
            for (const [statementIndex, compiled] of statements.entries()) {
                try {
                    const startedAt = performance.now();
                    const native = query(compiled);
                    const durationMs = performance.now() - startedAt;
                    results.push({ ...decodeSqliteResult(native), durationMs });
                } catch (error) { if (error instanceof Error) Object.assign(error, { statementIndex }); throw error; }
            }
            return { ok: true, operation: input.operation, results };
        }
        case 'statement.explain': {
            if (input.mode === 'analyze') unavailable('SQLite does not support EXPLAIN ANALYZE');
            const statement = compileStatement(input.statement);
            const result = query({ ...statement, text: `EXPLAIN QUERY PLAN ${statement.text}` });
            return { ok: true, operation: input.operation, format: 'text', plan: result.rows.map(row => text(row, 3)).join('\n'), completeness: { complete: true } };
        }
        case 'edits.apply': {
            let metadata: ReturnType<typeof readRelationMetadata>;
            try { metadata = readRelationMetadata(query, input.relation, true); }
            catch (error) { if (error instanceof SqliteOperationError && error.failure.status === 'unavailable' && error.failure.reason === 'relation_missing') throw new SqliteOperationError({ ok: false, status: 'conflict', code: 'database_edit_conflict', changeIndex: 0, reason: 'relation_changed' }); throw error; }
            if (metadata.kind !== 'table') unavailable('relation_read_only');
            let inserted = 0n; let updated = 0n; let deleted = 0n;
            for (const [changeIndex, change] of input.changes.entries()) {
                const statement = compileEdit(input.relation, change, metadata);
                let result: SqliteNativeResult;
                try { result = query(statement); }
                catch (error) {
                    if (error instanceof Error) Object.assign(error, { statementIndex: changeIndex });
                    throw error;
                }
                if (result.changes !== 1n) {
                    if (result.changes === 0n && change.kind === 'update') {
                        const keyStatement: SqliteCompiledStatement = { text: '', values: [] };
                        const key = keyedPredicates(change.key, keyStatement, metadata.primaryKeyExpressions);
                        keyStatement.text = `SELECT 1 FROM ${qualified(input.relation)} WHERE ${key.join(' AND ')} LIMIT 1`;
                        const keyResult = query(keyStatement);
                        throw new SqliteOperationError({ ok: false, status: 'conflict', code: 'database_edit_conflict', changeIndex,
                            reason: keyResult.rows.length === 0 ? 'row_missing' : 'row_changed' });
                    }
                    throw new SqliteOperationError(result.changes === 0n
                        ? { ok: false, status: 'conflict', code: 'database_edit_conflict', changeIndex, reason: change.kind === 'delete' ? 'row_missing' : 'row_changed' }
                        : { ok: false, status: 'failed', code: 'database_edit_row_count', reason: 'The edit did not affect exactly one row' });
                }
                if (change.kind === 'insert') inserted++; else if (change.kind === 'update') updated++; else deleted++;
            }
            return { ok: true, operation: input.operation, status: 'committed', inserted: String(inserted), updated: String(updated), deleted: String(deleted) };
        }
        case 'activity.cancel':
        case 'stats.enable': return unavailable('unsupported_engine');
        case 'stats.read': {
            if (!options.stats) return unavailable('Statistics require native connection setup facts');
            const plan = compileSqliteStatsV1(input.request, options.stats);
            const resultSets: (readonly DatabaseStatsNativeRowV1[])[] = [];
            if (plan.status === 'compiled') for (const statement of plan.statements) {
                const native = query({ text: statement.sql, values: [...statement.parameters] });
                resultSets.push(statsNativeRowsV1(native.columns, native.rows));
            }
            return statsOperationResultV1('sqlite', input.request, plan, resultSets, options.stats);
        }
    }
}
