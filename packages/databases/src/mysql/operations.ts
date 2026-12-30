import type {
    DatabaseCellReadInputV1,
    DatabaseEditV1,
    DatabaseFailureCauseV1,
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
    DatabaseStatementV1,
    DatabaseStatementResultV1,
    DatabaseValueV1,
} from '@happier-dev/plugin-sdk/database';
import { readMysqlWorkbenchStatement, type MysqlLexicalOptions } from './statement.js';
import { fitDatabaseRowsRead, relationCatalogueContinuation } from '../resultEnvelope.js';
import { projectDatabaseCellRange } from '../cellRange.js';
import { databaseRowsBindingV1 } from '../rows.js';
import { compileMysqlStatsV1, compileMysqlStatsVisibilityFallbackV1, decodeMysqlTableEstimates, mysqlTableEstimateHint, mysqlTableEstimateColumns } from './stats.js';
import { statsNativeRowsV1, statsOperationResultV1, type DatabaseStatsExecutionContextV1, type DatabaseStatsSqlPlanV1 } from '../stats.js';

export interface MysqlNativeField { name: string; columnType: number; characterSet: number }
export type MysqlNativeValue = string | number | Buffer | null;
export interface MysqlNativeResult {
    fields: ReadonlyArray<MysqlNativeField>;
    rows: ReadonlyArray<ReadonlyArray<MysqlNativeValue>>;
    affectedRows?: number | string;
    command?: string;
}
export interface MysqlCompiledStatement { text: string; values: Array<string | number | boolean | Buffer | null> }
export type MysqlQuery = (statement: MysqlCompiledStatement) => Promise<MysqlNativeResult>;
export interface MysqlExecutionOptions extends MysqlLexicalOptions { performanceSchema?: boolean; stats?: DatabaseStatsExecutionContextV1 }

// Stable MySQL wire protocol column types. BOOL is a TINYINT on this boundary, not a distinct boolean type.
const wireTypes: Readonly<Record<number, string>> = {
    0: 'DECIMAL', 1: 'TINYINT', 2: 'SMALLINT', 3: 'INT', 4: 'FLOAT', 5: 'DOUBLE', 6: 'NULL',
    7: 'TIMESTAMP', 8: 'BIGINT', 9: 'MEDIUMINT', 10: 'DATE', 11: 'TIME', 12: 'DATETIME', 13: 'YEAR',
    14: 'DATE', 16: 'BIT', 17: 'TIMESTAMP', 18: 'DATETIME', 19: 'TIME', 245: 'JSON',
    246: 'DECIMAL', 247: 'ENUM', 248: 'SET', 249: 'TINYBLOB', 250: 'MEDIUMBLOB', 251: 'LONGBLOB',
    252: 'BLOB', 253: 'VARCHAR', 254: 'CHAR', 255: 'GEOMETRY',
};
const semanticTypes: Readonly<Record<string, DatabaseSemanticTypeV1>> = {
    TINYINT: 'integer', SMALLINT: 'integer', MEDIUMINT: 'integer', INT: 'integer', INTEGER: 'integer', BIGINT: 'integer', YEAR: 'integer',
    DECIMAL: 'decimal', NUMERIC: 'decimal', FLOAT: 'float', DOUBLE: 'float', REAL: 'float', JSON: 'json',
    TIMESTAMP: 'temporal', DATETIME: 'temporal', DATE: 'temporal', TIME: 'temporal',
    BIT: 'binary', BINARY: 'binary', VARBINARY: 'binary', GEOMETRY: 'binary',
    CHAR: 'text', VARCHAR: 'text', ENUM: 'text', SET: 'text', TEXT: 'text', TINYTEXT: 'text', MEDIUMTEXT: 'text', LONGTEXT: 'text',
    BLOB: 'binary', TINYBLOB: 'binary', MEDIUMBLOB: 'binary', LONGBLOB: 'binary',
};
export function mysqlSemanticType(nativeType: string): DatabaseSemanticTypeV1 { return semanticTypes[nativeType.toUpperCase()] ?? 'unknown'; }
function fieldType(field: MysqlNativeField): DatabaseSemanticTypeV1 {
    // TEXT and BLOB share a protocol type; the binary character set distinguishes their bytes.
    if ([249, 250, 251, 252, 253, 254].includes(field.columnType)) return field.characterSet === 63 ? 'binary' : 'text';
    return mysqlSemanticType(wireTypes[field.columnType] ?? '');
}
export function quoteMysqlIdentifier(value: string): string { return `\`${value.replaceAll('`', '``')}\``; }
export function mysqlGrantDatabaseName(database: string, partialRevokes: boolean): string {
    return partialRevokes ? database : database.replace(/[\\_%]/gu, '\\$&');
}
function qualified(relation: DatabaseRelationV1): string { return `${quoteMysqlIdentifier(relation.schema)}.${quoteMysqlIdentifier(relation.name)}`; }
function compileMysqlStatement(statement: DatabaseStatementV1, options: MysqlLexicalOptions, mode: 'read' | 'write'): MysqlCompiledStatement {
    const { text, tokens } = readMysqlWorkbenchStatement(statement.sql, options, mode);
    const parameterCount = tokens.filter(token => token.kind === 'parameter').length;
    if (statement.parameters.length < parameterCount) {
        throw new MysqlOperationError({ ok: false, status: 'failed', code: 'invalid_parameters', reason: 'missing_parameter_value' });
    }
    return { text, values: statement.parameters.map(mysqlParameter) };
}

export function mysqlParameter(value: DatabaseValueV1): string | number | boolean | Buffer | null {
    switch (value.type) {
        case 'null': return null;
        case 'binary': return Buffer.from(value.value, 'base64');
        default: return value.value;
    }
}
export function decodeMysqlValue(value: MysqlNativeValue, field: MysqlNativeField): DatabaseValueV1 {
    if (value === null) return { type: 'null' };
    const semantic = fieldType(field);
    if (semantic === 'binary') {
        if (!Buffer.isBuffer(value)) throw new Error('MySQL returned a nonbinary value for binary metadata');
        return { type: 'binary', encoding: 'base64', value: value.toString('base64') };
    }
    const text = Buffer.isBuffer(value) ? value.toString('utf8') : String(value);
    switch (semantic) {
        case 'integer':
            if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new Error('MySQL returned an inexact integer');
            return { type: 'integer', value: text };
        case 'decimal': return { type: 'decimal', value: text };
        case 'float': return { type: 'float', value: text === 'NaN' || text === 'Infinity' || text === '-Infinity' ? text : Number(value) };
        case 'json': return { type: 'json', value: text };
        case 'temporal': return { type: 'temporal', nativeType: wireTypes[field.columnType]!, value: text };
        default: return { type: 'text', value: text };
    }
}
export function decodeMysqlResult(native: MysqlNativeResult): DatabaseStatementResultV1 {
    return { columns: native.fields.map(field => ({ name: field.name, nativeType: wireTypes[field.columnType] ?? `mysql:${field.columnType}`, semanticType: fieldType(field) })),
        rows: native.rows.map(row => ({ cells: row.map((value, index) => decodeMysqlValue(value, native.fields[index]!)) })),
        ...(native.command ? { command: native.command } : {}), ...(native.affectedRows === undefined ? {} : { affectedRows: String(native.affectedRows) }), completeness: { complete: true } };
}
export class MysqlOperationError extends Error {
    constructor(readonly failure: DatabaseFailureV1) { super('reason' in failure ? failure.reason : failure.code); this.name = 'MysqlOperationError'; }
}
export function mysqlFailureCause(error: unknown): DatabaseFailureCauseV1 {
    const object = typeof error === 'object' && error !== null ? error : undefined;
    const code = object && 'code' in object && typeof object.code === 'string' ? object.code : 'action_failed';
    const native = object && 'sqlState' in object && typeof object.sqlState === 'string' && /^[0-9A-Z]{5}$/u.test(object.sqlState);
    return { source: native || code.startsWith('ER_') ? 'engine' : 'transport', code,
        message: error instanceof Error ? error.message : 'The database operation failed' };
}
function unavailable(reason: string): never { throw new MysqlOperationError({ ok: false, status: 'unavailable', code: 'database_operation_unavailable', reason }); }
function invalid(reason: string): never { throw new MysqlOperationError({ ok: false, status: 'failed', code: 'invalid_action_input', reason }); }
function scalar(row: ReadonlyArray<MysqlNativeValue>, index: number): string {
    const value = row[index];
    if (typeof value !== 'string' && typeof value !== 'number') throw new Error('MySQL returned invalid catalog metadata');
    return String(value);
}
function bind(statement: MysqlCompiledStatement, value: DatabaseValueV1): string {
    statement.values.push(mysqlParameter(value));
    return value.type === 'json' ? 'CAST(? AS JSON)' : '?';
}
export function compileMysqlFilter(filter: DatabaseFilterV1, statement: MysqlCompiledStatement): string {
    switch (filter.kind) {
        case 'null': return `${quoteMysqlIdentifier(filter.column)} IS ${filter.isNull ? '' : 'NOT '}NULL`;
        case 'not': return `(NOT ${compileMysqlFilter(filter.filter, statement)})`;
        case 'and': case 'or': return filter.filters.length ? `(${filter.filters.map(child => compileMysqlFilter(child, statement)).join(filter.kind === 'and' ? ' AND ' : ' OR ')})` : filter.kind === 'and' ? 'TRUE' : 'FALSE';
        case 'comparison': {
            const column = quoteMysqlIdentifier(filter.column); const value = bind(statement, filter.value);
            if (filter.operator === 'contains') return `(LOCATE(${value}, CAST(${column} AS CHAR)) > 0)`;
            const operators = { eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' } as const;
            return `${column} ${operators[filter.operator]} ${value}`;
        }
    }
}

// COLUMN_TYPE uses the server's catalog quoting even when the session uses NO_BACKSLASH_ESCAPES.
const enumCatalogEscapes: Readonly<Record<string, string>> = { "''": "'", '\\0': '\0', '\\n': '\n', '\\r': '\r', '\\\\': '\\' };
function mysqlEnumLabels(nativeType: string): string[] | undefined {
    if (!nativeType.startsWith('enum(') || !nativeType.endsWith(')')) return undefined;
    const list = nativeType.slice(5, -1);
    const label = /'((?:[^'\\]|''|\\[0nr\\])*)'(,|$)/gy;
    const values = new Set<string>();
    for (const match of list.matchAll(label)) {
        values.add(match[1]!.replace(/''|\\[0nr\\]/gu, escaped => enumCatalogEscapes[escaped]!));
        if (match[2] === '') return [...values];
    }
    // A MySQL binary enum can include a hex literal that has no text representation.
    return undefined;
}

async function structure(query: MysqlQuery, relation: DatabaseRelationV1, options: MysqlExecutionOptions, full = false): Promise<DatabaseRelationStructureV1> {
    const details = full ? `
        UNION ALL
        SELECT 3,k.CONSTRAINT_NAME,k.REFERENCED_TABLE_SCHEMA,k.REFERENCED_TABLE_NAME,
            k.COLUMN_NAME,k.REFERENCED_COLUMN_NAME,NULL,k.ORDINAL_POSITION
        FROM selected t JOIN information_schema.KEY_COLUMN_USAGE k USING (TABLE_SCHEMA,TABLE_NAME)
        WHERE k.REFERENCED_TABLE_NAME IS NOT NULL
        UNION ALL
        SELECT 4,k.CONSTRAINT_NAME,k.TABLE_SCHEMA,k.TABLE_NAME,k.COLUMN_NAME,k.REFERENCED_COLUMN_NAME,NULL,k.ORDINAL_POSITION
        FROM selected t JOIN information_schema.KEY_COLUMN_USAGE k
            ON k.REFERENCED_TABLE_SCHEMA=t.TABLE_SCHEMA AND k.REFERENCED_TABLE_NAME=t.TABLE_NAME
        WHERE t.TABLE_TYPE<>'VIEW'
        UNION ALL
        SELECT 5,v.VIEW_DEFINITION,NULL,NULL,NULL,NULL,NULL,0
        FROM selected t JOIN information_schema.VIEWS v USING (TABLE_SCHEMA,TABLE_NAME)` : '';
    const { rows } = await query({ text: `WITH selected AS (
        SELECT TABLE_SCHEMA,TABLE_NAME,TABLE_TYPE,ENGINE FROM information_schema.TABLES
        WHERE TABLE_SCHEMA=? AND TABLE_NAME=?
    )
    SELECT * FROM (
        SELECT 0 AS section,t.TABLE_TYPE AS a,e.TRANSACTIONS AS b,NULL AS c,NULL AS d,NULL AS e,NULL AS f,0 AS ordinal
        FROM selected t LEFT JOIN information_schema.ENGINES e ON e.ENGINE=t.ENGINE
        UNION ALL
        SELECT 1,c.COLUMN_NAME,c.DATA_TYPE,c.COLUMN_TYPE,c.IS_NULLABLE,c.COLUMN_DEFAULT,c.EXTRA,c.ORDINAL_POSITION
        FROM selected t JOIN information_schema.COLUMNS c USING (TABLE_SCHEMA,TABLE_NAME)
        UNION ALL
        SELECT 2,i.INDEX_NAME,CAST(i.NON_UNIQUE AS CHAR),i.COLUMN_NAME,i.COLLATION,${options.dialect === 'mariadb' ? 'NULL' : 'i.EXPRESSION'},NULL,i.SEQ_IN_INDEX
        FROM selected t JOIN information_schema.STATISTICS i USING (TABLE_SCHEMA,TABLE_NAME)
        ${full ? '' : "WHERE i.INDEX_NAME='PRIMARY'"}
        ${details}
    ) catalog
    ORDER BY section,CASE WHEN section BETWEEN 2 AND 4 THEN a END,
        CASE WHEN section IN (3,4) THEN b END,CASE WHEN section IN (3,4) THEN c END,ordinal`,
    values: [relation.schema, relation.name] });
    const [identity, ...metadata] = rows;
    if (!identity) unavailable('relation_missing');
    const kind = scalar(identity, 1) === 'VIEW' ? 'view' : 'table';
    const transactional = identity[2] === 'YES';
    const columns: Array<DatabaseRelationStructureV1['columns'][number]> = [];
    const primaryKey: string[] = [];
    const structureIndexes: Array<Omit<DatabaseRelationStructureV1['indexes'][number], 'columns'> & {
        columns: Array<DatabaseRelationStructureV1['indexes'][number]['columns'][number]>;
    }> = [];
    const foreignKeys: Array<Omit<DatabaseRelationStructureV1['foreignKeys'][number], 'columns' | 'targetColumns'> & {
        columns: string[]; targetColumns: string[];
    }> = [];
    const incomingForeignKeys: DatabaseIncomingForeignKeyV1[] = [];
    const keyColumns = new Map<string, { sourceColumns: string[]; targetColumns: string[] }>();
    let viewDefinition: string | undefined;
    for (const row of metadata) {
        const section = Number(row[0]);
        if (section === 1) {
            const dataType = scalar(row, 2);
            const nativeType = scalar(row, 3);
            const allowedValues = full && dataType === 'enum' ? mysqlEnumLabels(nativeType) : undefined;
            columns.push({ name: scalar(row, 1), nativeType, semanticType: mysqlSemanticType(dataType),
                nullable: row[4] === 'YES', defaultExpression: row[5] === null ? null : scalar(row, 5),
                generated: /(?:VIRTUAL|STORED) GENERATED/iu.test(scalar(row, 6)),
                ...(allowedValues === undefined ? {} : { allowedValues }) });
            continue;
        }
        if (section === 2) {
            const name = scalar(row, 1);
            const primary = name === 'PRIMARY';
            if (primary && row[3] !== null) primaryKey.push(scalar(row, 3));
            if (full) {
                let index = structureIndexes.at(-1);
                if (index?.name !== name) {
                    index = { name, unique: scalar(row, 2) === '0', primary, columns: [] };
                    structureIndexes.push(index);
                }
                const direction = row[4] === 'D' ? 'desc' : 'asc';
                index.columns.push(row[3] === null ? { kind: 'expression', expression: scalar(row, 5), direction }
                    : { kind: 'column', column: scalar(row, 3), direction });
            }
            continue;
        }
        if (section === 5) {
            if (row[1] != null) viewDefinition = scalar(row, 1);
            continue;
        }
        const incoming = section === 4;
        const name = scalar(row, 1);
        const peer = { schema: scalar(row, 2), name: scalar(row, 3) };
        const identity = JSON.stringify([incoming, peer.schema, peer.name, name]);
        let key = keyColumns.get(identity);
        if (!key) {
            key = { sourceColumns: [], targetColumns: [] };
            keyColumns.set(identity, key);
            if (incoming) incomingForeignKeys.push({ name, source: peer, ...key });
            else foreignKeys.push({ name, target: peer, columns: key.sourceColumns, targetColumns: key.targetColumns });
        }
        key.sourceColumns.push(scalar(row, 4));
        key.targetColumns.push(scalar(row, 5));
    }
    return { relation, kind, columns, primaryKey, indexes: structureIndexes, foreignKeys,
        ...(full ? { incomingForeignKeys } : {}), ...(viewDefinition === undefined ? {} : { viewDefinition }),
        capabilities: [{ operation: 'rows.read', available: true },
            kind !== 'table' ? { operation: 'edits.apply', available: false, code: 'database_relation_read_only', reason: 'relation_read_only' }
                : transactional ? { operation: 'edits.apply', available: true }
                    : { operation: 'edits.apply', available: false, code: 'database_operation_unavailable', reason: 'nontransactional_storage_engine' }] };
}
function nullsFirst(order: DatabaseOrderV1): boolean { return order.nulls ? order.nulls === 'first' : order.direction === 'asc'; }
function keysetPredicate(order: readonly DatabaseOrderV1[], cells: readonly DatabaseNamedCellV1[], statement: MysqlCompiledStatement, backward: boolean): string {
    return `(${order.map((item, index) => {
        const prior = order.slice(0, index).map(previous => {
            const cell = cells.find(value => value.column === previous.column)?.value;
            if (!cell) invalid('invalid_page_continuation');
            return `${quoteMysqlIdentifier(previous.column)} <=> ${bind(statement, cell)}`;
        });
        const cell = cells.find(value => value.column === item.column)?.value;
        if (!cell) invalid('invalid_page_continuation');
        const column = quoteMysqlIdentifier(item.column); const first = nullsFirst(item) !== backward;
        const after = cell.type === 'null' ? first ? `${column} IS NOT NULL` : 'FALSE'
            : `(${column} ${(item.direction === 'asc') !== backward ? '>' : '<'} ${bind(statement, cell)}${first ? '' : ` OR ${column} IS NULL`})`;
        return `(${[...prior, after].join(' AND ')})`;
    }).join(' OR ')})`;
}
export interface MysqlRowsReadPlan { statement: MysqlCompiledStatement; selected: string[]; output: string[]; order: DatabaseOrderV1[]; backward: boolean }
export function compileMysqlRowsRead(input: DatabaseRowsReadInputV1, metadata: DatabaseRelationStructureV1): MysqlRowsReadPlan {
    const selected = input.columns.length ? input.columns : metadata.columns.map(column => column.name);
    const order = [...input.order];
    for (const column of metadata.primaryKey) if (!order.some(item => item.column === column)) order.push({ column, direction: 'asc' });
    const output = [...selected];
    for (const column of [...metadata.primaryKey, ...order.map(item => item.column)]) if (!output.includes(column)) output.push(column);
    if (output.some(column => !metadata.columns.some(item => item.name === column))) invalid('unknown_column');
    const statement: MysqlCompiledStatement = { text: '', values: [] };
    const where = input.filter ? [compileMysqlFilter(input.filter, statement)] : [];
    const continuation = input.page.continuation;
    if (continuation && JSON.stringify(databaseRowsBindingV1(continuation.binding)) !== JSON.stringify(databaseRowsBindingV1(input))) invalid('invalid_page_continuation');
    if (continuation?.kind === 'keyset' && !metadata.primaryKey.length) invalid('invalid_page_continuation');
    const backward = continuation?.kind === 'keyset' && continuation.direction === 'backward';
    if (continuation?.kind === 'keyset') where.push(keysetPredicate(order, continuation.values, statement, backward));
    statement.text = `SELECT ${output.map(quoteMysqlIdentifier).join(',')} FROM ${qualified(input.relation)}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`;
    if (order.length) statement.text += ` ORDER BY ${order.map(item => {
        const column = quoteMysqlIdentifier(item.column);
        const ascending = (item.direction === 'asc') !== backward;
        const first = nullsFirst(item) !== backward;
        const needsNullOrder = first !== ascending && metadata.columns.find(definition => definition.name === item.column)?.nullable;
        return `${needsNullOrder ? `(${column} IS NULL) ${first ? 'DESC' : 'ASC'},` : ''}${column} ${ascending ? 'ASC' : 'DESC'}`;
    }).join(',')}`;
    statement.text += ' LIMIT ?'; statement.values.push(input.page.rows + 1);
    if (continuation?.kind === 'offset') { statement.text += ' OFFSET ?'; statement.values.push(continuation.offset); }
    return { statement, selected, output, order, backward };
}
export function decodeMysqlRowsRead(input: DatabaseRowsReadInputV1, metadata: DatabaseRelationStructureV1, plan: MysqlRowsReadPlan, native: MysqlNativeResult): DatabaseOperationResultV1 {
    const decoded = decodeMysqlResult(native);
    return fitDatabaseRowsRead(input, decoded.rows, { output: plan.output, primaryKey: metadata.primaryKey, order: plan.order.map(item => item.column), backward: plan.backward,
        columns: plan.selected.map(column => metadata.columns.find(item => item.name === column)!),
    });
}
const textBytes = (expression: string) => `CAST(CONVERT(${expression} USING utf8mb4) AS BINARY)`;
export function compileMysqlEdit(relation: DatabaseRelationV1, change: DatabaseEditV1, metadata: DatabaseRelationStructureV1): MysqlCompiledStatement {
    if (metadata.kind !== 'table') unavailable('relation_read_only');
    const capability = metadata.capabilities.find(item => item.operation === 'edits.apply');
    if (!capability?.available) unavailable(capability && !capability.available ? capability.reason : 'transactional_edit_unavailable');
    if (change.kind !== 'insert') {
        if (!metadata.primaryKey.length) unavailable('primary_key_required');
        if (change.key.length !== metadata.primaryKey.length || metadata.primaryKey.some(column => !change.key.some(item => item.column === column))) invalid('invalid_row_identity');
    }
    const statement: MysqlCompiledStatement = { text: '', values: [] };
    const write = (column: string, value: Extract<DatabaseEditV1, { kind: 'insert' }>['values'][number]['value']) => {
        const definition = metadata.columns.find(item => item.name === column);
        if (!definition || definition.generated) invalid('column_not_writable');
        return value.kind === 'default' ? 'DEFAULT' : bind(statement, value.cell);
    };
    if (change.kind === 'insert') {
        statement.text = change.values.length ? `INSERT INTO ${qualified(relation)} (${change.values.map(item => quoteMysqlIdentifier(item.column)).join(',')}) VALUES (${change.values.map(item => write(item.column, item.value)).join(',')})` : `INSERT INTO ${qualified(relation)} () VALUES ()`;
    } else {
        // Positional placeholders must be bound in text order: SET occurs before WHERE.
        const assignments = change.kind === 'update' ? change.values.map(item => `${quoteMysqlIdentifier(item.column)}=${write(item.column, item.value)}`) : [];
        const predicates = change.key.map(item => `${quoteMysqlIdentifier(item.column)} <=> ${bind(statement, item.value)}`);
        if (change.kind === 'update') for (const item of change.values) {
            const original = change.original.find(value => value.column === item.column);
            if (!original) invalid('missing_original_value');
            const column = quoteMysqlIdentifier(item.column); const value = bind(statement, original.value);
            // The column's collation may ignore case, accents or trailing spaces; somebody else's change must not.
            predicates.push(original.value.type === 'text' ? `${textBytes(column)} <=> ${textBytes(value)}` : `${column} <=> ${value}`);
        }
        statement.text = change.kind === 'update' ? `UPDATE ${qualified(relation)} SET ${assignments.join(',')} WHERE ${predicates.join(' AND ')}` : `DELETE FROM ${qualified(relation)} WHERE ${predicates.join(' AND ')}`;
    }
    return statement;
}
async function readCell(query: MysqlQuery, input: DatabaseCellReadInputV1, options: MysqlExecutionOptions): Promise<DatabaseOperationResultV1> {
    const metadata = await structure(query, input.relation, options);
    if (!metadata.primaryKey.length || input.key.length !== metadata.primaryKey.length || metadata.primaryKey.some(column => !input.key.some(item => item.column === column))) invalid('primary_key_required');
    const definition = metadata.columns.find(column => column.name === input.column);
    if (!definition) invalid('unknown_column');
    const binary = definition.semanticType === 'binary';
    if (input.range.unit !== (binary ? 'bytes' : 'utf8_bytes')) invalid('invalid_cell_range_unit');
    const column = quoteMysqlIdentifier(input.column);
    const bytes = binary ? `CAST(${column} AS BINARY)` : textBytes(column);
    const statement: MysqlCompiledStatement = { text: '', values: [input.range.offset + 1, input.range.length] };
    const predicates = input.key.map(item => `${quoteMysqlIdentifier(item.column)} <=> ${bind(statement, item.value)}`);
    statement.text = `SELECT /*+ NO_MERGE(cell) */ SUBSTRING(bytes,?,?),OCTET_LENGTH(bytes)
        FROM (SELECT ${bytes} AS bytes FROM ${qualified(input.relation)} WHERE ${predicates.join(' AND ')}) cell`;
    const native = await query(statement); const row = native.rows[0];
    if (!row) unavailable('row_missing');
    if (row[0] === null) return { ok: true, operation: 'cell.read', value: { type: 'null' }, completeness: { complete: true } };
    if (!Buffer.isBuffer(row[0])) throw new Error('MySQL returned invalid byte-range data');
    return projectDatabaseCellRange(input, row[0], Number(scalar(row, 1)),
        binary ? 'binary' : definition.semanticType === 'json' ? 'json' : 'text', invalid);
}

const visibleSchema = (column: 'SCHEMA_NAME' | 'TABLE_SCHEMA') =>
    `${column} NOT IN ('information_schema','mysql','performance_schema','sys')`;

/** Transport owns one enclosing transaction, cancellation and disposal. This owner compiles and decodes. */
export async function executeMysqlOperation(input: DatabaseOperationInputV1, query: MysqlQuery, options: MysqlExecutionOptions = {}): Promise<DatabaseOperationResultV1> {
    switch (input.operation) {
        case 'describe': return unavailable('Target descriptions belong to the selected-target resolver');
        case 'schemas.list': {
            const native = await query({ text: `SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE ${visibleSchema('SCHEMA_NAME')} AND (? IS NULL OR LOCATE(?,SCHEMA_NAME)>0) AND (? IS NULL OR SCHEMA_NAME>?) ORDER BY SCHEMA_NAME LIMIT ?`, values: [input.search ?? null, input.search ?? null, input.page.after ?? null, input.page.after ?? null, input.page.rows + 1] });
            const rows = native.rows.slice(0, input.page.rows);
            return { ok: true, operation: input.operation, schemas: rows.map(row => ({ name: scalar(row, 0) })), completeness: native.rows.length > rows.length ? { complete: false, reason: 'page', continuation: { kind: 'catalog', operation: input.operation, target: input.target, ...(input.database ? { database: input.database } : {}), ...(input.search ? { search: input.search } : {}), after: scalar(rows.at(-1)!, 0) } } : { complete: true } };
        }
        case 'relations.list': {
            const conditions = [input.schema === undefined ? visibleSchema('TABLE_SCHEMA') : 'TABLE_SCHEMA=?'];
            const values: MysqlCompiledStatement['values'] = input.schema === undefined ? [] : [input.schema];
            if (input.search !== undefined) {
                conditions.push('LOCATE(CAST(LOWER(?) AS BINARY),CAST(LOWER(TABLE_NAME) AS BINARY))>0');
                values.push(input.search);
            }
            if (input.exactName !== undefined) {
                conditions.push('TABLE_NAME=? AND CAST(TABLE_NAME AS BINARY)=CAST(? AS BINARY)');
                values.push(input.exactName, input.exactName);
            }
            if (input.page.after !== undefined) {
                conditions.push('(CAST(TABLE_SCHEMA AS BINARY),CAST(TABLE_NAME AS BINARY))>(CAST(? AS BINARY),CAST(? AS BINARY))');
                values.push(input.page.after.schema, input.page.after.name);
            }
            // A search across schemas needs names only. Within one schema an uncached
            // estimate opens its table; the hint bounds the wait behind DDL there.
            const estimates = input.schema !== undefined;
            const native = await query({ text: `SELECT ${estimates ? mysqlTableEstimateHint : ''}
                TABLE_NAME,TABLE_TYPE,TABLE_SCHEMA${estimates ? `,${mysqlTableEstimateColumns}` : ''} FROM information_schema.TABLES t
                WHERE ${conditions.join(' AND ')} ORDER BY CAST(TABLE_SCHEMA AS BINARY),CAST(TABLE_NAME AS BINARY) LIMIT ?`,
                values: [...values, input.page.rows + 1] });
            const statistics = estimates ? statsNativeRowsV1(native.fields, native.rows) : [];
            const relations = native.rows.slice(0, input.page.rows).map((row, index) => ({
                relation: { schema: scalar(row, 2), name: scalar(row, 0) }, kind: row[1] === 'VIEW' ? 'view' as const : 'table' as const,
                ...(statistics[index] ? decodeMysqlTableEstimates(statistics[index]) : {}),
            }));
            return { ok: true, operation: input.operation, relations, completeness: native.rows.length > relations.length
                ? { complete: false, reason: 'page', continuation: relationCatalogueContinuation(input, relations.at(-1)!.relation) }
                : { complete: true } };
        }
        case 'relation.structure': return { ok: true, operation: input.operation, structure: await structure(query, input.relation, options, true) };
        case 'rows.read': {
            const metadata = await structure(query, input.relation, options); const plan = compileMysqlRowsRead(input, metadata);
            return decodeMysqlRowsRead(input, metadata, plan, await query(plan.statement));
        }
        case 'statement.run': {
            const statements = (input.mode === 'read' ? [input.statement] : input.statements)
                .map(statement => compileMysqlStatement(statement, options, input.mode));
            const results: DatabaseStatementResultV1[] = [];
            for (const [statementIndex, statement] of statements.entries()) {
                try {
                    const startedAt = performance.now();
                    const native = await query(statement);
                    const durationMs = performance.now() - startedAt;
                    results.push({ ...decodeMysqlResult(native), durationMs });
                } catch (error) {
                    const cause = { ...mysqlFailureCause(error), statementIndex };
                    throw new MysqlOperationError({ ok: false, status: 'failed',
                        code: cause.source === 'engine' ? 'database_engine_error' : 'database_transport_error', cause });
                }
            }
            return { ok: true, operation: input.operation, results };
        }
        case 'statement.explain': {
            const textPlan = input.mode === 'analyze' && options.dialect !== 'mariadb';
            const prefix = input.mode === 'plan' ? 'EXPLAIN FORMAT=JSON' : textPlan ? 'EXPLAIN ANALYZE' : 'ANALYZE FORMAT=JSON';
            const statement = compileMysqlStatement(input.statement, options, 'read');
            const native = await query({ ...statement, text: `${prefix} ${statement.text}` });
            return { ok: true, operation: input.operation, format: textPlan ? 'text' : 'json', plan: native.rows.map(row => scalar(row, 0)).join('\n'), completeness: { complete: true } };
        }
        case 'edits.apply': {
            const metadata = await structure(query, input.relation, options).catch((error: unknown) => {
                if (error instanceof MysqlOperationError && 'reason' in error.failure && error.failure.reason === 'relation_missing') {
                    throw new MysqlOperationError({ ok: false, status: 'conflict', code: 'database_edit_conflict', changeIndex: 0, reason: 'relation_changed' });
                }
                throw error;
            });
            // Compile every change before the first mutation, using the one metadata result.
            const statements = input.changes.map(change => compileMysqlEdit(input.relation, change, metadata));
            let inserted = 0n; let updated = 0n; let deleted = 0n;
            for (const [index, statement] of statements.entries()) {
                const result = await query(statement).catch((error: unknown) => {
                    const cause = mysqlFailureCause(error);
                    if (cause.source !== 'engine') throw error;
                    if (cause.code !== 'ER_DUP_ENTRY') {
                        throw new MysqlOperationError({ ok: false, status: 'failed', code: 'database_engine_error',
                            cause: { ...cause, statementIndex: index } });
                    }
                    // MySQL's duplicate-entry sentence includes the conflicting value. Keep only the key.
                    const key = /^Duplicate entry .* for key '([^']+)'$/su.exec(cause.message)?.[1];
                    const tablePrefix = input.relation.name + '.';
                    const constraint = key?.startsWith(tablePrefix) ? key.slice(tablePrefix.length) : key;
                    throw new MysqlOperationError({ ok: false, status: 'failed', code: 'database_engine_error',
                        cause: { ...cause, statementIndex: index, ...(constraint && { constraint }),
                            message: key ? `Duplicate entry for key '${key}'` : 'Duplicate entry' } });
                });
                const change = input.changes[index]!;
                if (String(result.affectedRows) !== '1') {
                    if (String(result.affectedRows) === '0' && change.kind === 'update') {
                        const keyStatement: MysqlCompiledStatement = { text: '', values: [] };
                        const key = change.key.map(item => `${quoteMysqlIdentifier(item.column)} <=> ${bind(keyStatement, item.value)}`);
                        keyStatement.text = `SELECT 1 FROM ${qualified(input.relation)} WHERE ${key.join(' AND ')} LIMIT 1`;
                        const keyResult = await query(keyStatement);
                        throw new MysqlOperationError({ ok: false, status: 'conflict', code: 'database_edit_conflict', changeIndex: index,
                            reason: keyResult.rows.length === 0 ? 'row_missing' : 'row_changed' });
                    }
                    throw new MysqlOperationError(String(result.affectedRows) === '0'
                        ? { ok: false, status: 'conflict', code: 'database_edit_conflict', changeIndex: index, reason: change.kind === 'delete' ? 'row_missing' : 'row_changed' }
                        : { ok: false, status: 'failed', code: 'database_edit_row_count', reason: 'The edit did not affect exactly one row' });
                }
                if (change.kind === 'insert') inserted++; else if (change.kind === 'update') updated++; else deleted++;
            }
            return { ok: true, operation: input.operation, status: 'committed', inserted: String(inserted), updated: String(updated), deleted: String(deleted) };
        }
        case 'cell.read': return readCell(query, input, options);
        case 'activity.cancel':
        case 'stats.enable': return unavailable('unsupported_engine');
        case 'stats.read': {
            const context = options.stats ?? unavailable('Statistics require native connection setup facts');
            const read = async (plan: DatabaseStatsSqlPlanV1) => {
                const resultSets = [];
                if (plan.status === 'compiled') for (const statement of plan.statements) {
                    const native = await query({ text: statement.sql, values: [...statement.parameters] });
                    resultSets.push(statsNativeRowsV1(native.fields, native.rows));
                }
                return statsOperationResultV1('mysql', input.request, plan, resultSets, context);
            };
            try {
                return await read(compileMysqlStatsV1(input.request, options));
            } catch (error) {
                const fallback = compileMysqlStatsVisibilityFallbackV1(input.request, options, mysqlFailureCause(error).code);
                if (!fallback) throw error;
                return read(fallback);
            }
        }
    }
}
