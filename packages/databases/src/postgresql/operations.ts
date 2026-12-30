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
import { projectDatabaseParameterSlots } from '../lexer.js';
import { readPostgresqlWorkbenchStatement } from './statement.js';
import { fitDatabaseOperationResult, fitDatabaseRowsRead, relationCatalogueContinuation } from '../resultEnvelope.js';
import { projectDatabaseCellRange } from '../cellRange.js';
import { databaseRowsBindingV1 } from '../rows.js';
import { quotePostgresqlIdentifier } from './identifiers.js';
import { POSTGRESQL_STATISTICS_ENABLE_SQL_V1 } from './setup.js';
import { readPostgresqlIndexAdvice } from './indexAdvice.js';
import { compilePostgresqlStatsV1, type PostgresqlStatsCompilationV1 } from './stats.js';
import { postgresqlWorkbenchReadSql } from './workbenchIdentity.js';
import { postgresqlUserSchemaPredicate } from './schemaVisibility.js';
import { postgresqlRelationSizeColumns, postgresqlRelationSizeJoin } from './relationSize.js';
import { statsNativeRowsV1, statsOperationResultV1, statsSize, type DatabaseStatsExecutionContextV1, type DatabaseStatsNativeRowV1 } from '../stats.js';
export { quotePostgresqlIdentifier } from './identifiers.js';

export interface PostgresqlNativeResult {
    fields: ReadonlyArray<{ name: string; dataTypeID: number }>;
    rows: ReadonlyArray<ReadonlyArray<string | null>>;
    command: string;
    rowCount: number | null;
}
export interface PostgresqlCompiledStatement {
    text: string;
    values: Array<string | boolean | Buffer | null>;
    /** PostgreSQL 16 handles unbound EXPLAIN GENERIC_PLAN placeholders in the simple protocol. */
    simpleProtocol?: true;
    /** Ordered projection for catalog transports that return records instead of positional rows. */
    resultFields?: PostgresqlNativeResult['fields'];
}
export type PostgresqlQuery = (statement: PostgresqlCompiledStatement) => Promise<PostgresqlNativeResult>;
export type PostgresqlExecutionOptions = Readonly<{
    stats?: DatabaseStatsExecutionContextV1 & PostgresqlStatsCompilationV1 & Readonly<{
        /** One session runs the whole operation. A transport that sends each statement on its own leaves this out. */
        holdsSession?: true;
        serverVersion?: string;
    }>;
}>;

const schemaCatalogFields = [{ name: 'nspname', dataTypeID: 19 }] as const;
const relationCatalogFields = [
    { name: 'relname', dataTypeID: 19 },
    { name: 'relkind', dataTypeID: 18 },
    ...schemaCatalogFields,
    ...['estimated_rows', 'relation_bytes', 'table_bytes', 'index_bytes', 'size_bytes'].map(name => ({ name, dataTypeID: 25 })),
] as const;

export function postgresqlFailureCause(error: unknown): DatabaseFailureCauseV1 {
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'action_failed';
    const position = error instanceof Error && 'position' in error && typeof error.position === 'string' ? Number(error.position) : undefined;
    // Every SQLSTATE has a digit; a five-letter code such as EPIPE is the socket's own.
    const source = /^(?=.*[0-9])[0-9A-Z]{5}$/.test(code) ? 'engine' : 'transport';
    const hint = source === 'engine' && error instanceof Error && 'hint' in error && typeof error.hint === 'string'
        ? error.hint : undefined;
    return { source, code,
        ...(hint ? { hint } : {}),
        message: error instanceof Error ? error.message : 'The database operation failed',
        ...(position !== undefined && Number.isSafeInteger(position) && position > 0 ? { position } : {}) };
}

/** PostgreSQL's stable built-in pg_type OIDs. Other types keep their text representation. */
const builtinTypes: Readonly<Record<number, readonly [string, DatabaseSemanticTypeV1]>> = {
    16: ['bool', 'boolean'], 17: ['bytea', 'binary'], 18: ['char', 'text'], 19: ['name', 'text'],
    20: ['int8', 'integer'], 21: ['int2', 'integer'], 23: ['int4', 'integer'], 25: ['text', 'text'],
    26: ['oid', 'integer'], 114: ['json', 'json'], 700: ['float4', 'float'], 701: ['float8', 'float'],
    1042: ['bpchar', 'text'], 1043: ['varchar', 'text'], 1082: ['date', 'temporal'],
    1083: ['time', 'temporal'], 1114: ['timestamp', 'temporal'], 1184: ['timestamptz', 'temporal'],
    1186: ['interval', 'temporal'], 1266: ['timetz', 'temporal'], 1700: ['numeric', 'decimal'],
    2950: ['uuid', 'text'], 3802: ['jsonb', 'json'],
    // Keep the catalogue's display names and text decoding for built-in arrays.
    199: ['json[]', 'unknown'],
    1000: ['boolean[]', 'unknown'], 1001: ['bytea[]', 'unknown'], 1002: ['"char"[]', 'unknown'],
    1003: ['name[]', 'unknown'], 1005: ['smallint[]', 'unknown'], 1007: ['integer[]', 'unknown'], 1009: ['text[]', 'unknown'],
    1014: ['character[]', 'unknown'], 1015: ['character varying[]', 'unknown'], 1016: ['bigint[]', 'unknown'],
    1021: ['real[]', 'unknown'], 1022: ['double precision[]', 'unknown'], 1028: ['oid[]', 'unknown'],
    1115: ['timestamp without time zone[]', 'unknown'], 1182: ['date[]', 'unknown'],
    1183: ['time without time zone[]', 'unknown'], 1185: ['timestamp with time zone[]', 'unknown'],
    1187: ['interval[]', 'unknown'], 1231: ['numeric[]', 'unknown'], 1270: ['time with time zone[]', 'unknown'],
    2951: ['uuid[]', 'unknown'], 3807: ['jsonb[]', 'unknown'],
};

function qualified(relation: DatabaseRelationV1): string {
    return `${quotePostgresqlIdentifier(relation.schema)}.${quotePostgresqlIdentifier(relation.name)}`;
}
function compilePostgresqlStatement(statement: DatabaseStatementV1): PostgresqlCompiledStatement {
    const { text, tokens } = readPostgresqlWorkbenchStatement(statement.sql);
    if (projectDatabaseParameterSlots(text, 'postgresql', tokens).some(({ index }) => index > statement.parameters.length)) {
        throw new PostgresqlOperationError({ ok: false, status: 'failed', code: 'invalid_parameters', reason: 'missing_parameter_value' });
    }
    return { text, values: statement.parameters.map(postgresqlParameter) };
}

export function postgresqlParameter(value: DatabaseValueV1): string | boolean | Buffer | null {
    switch (value.type) {
        case 'null': return null;
        case 'binary': return Buffer.from(value.value, 'base64');
        case 'float': return String(value.value);
        default: return value.value;
    }
}
export function postgresqlSemanticType(oid: number): DatabaseSemanticTypeV1 {
    return builtinTypes[oid]?.[1] ?? 'unknown';
}
function postgresqlBytea(value: string): Buffer {
    if (value.startsWith('\\x')) return Buffer.from(value.slice(2), 'hex');
    const decoded: number[] = [];
    for (let index = 0; index < value.length; index++) {
        if (value[index] !== '\\') decoded.push(value.charCodeAt(index));
        else if (value[index + 1] === '\\') { decoded.push(92); index++; }
        else { decoded.push(Number.parseInt(value.slice(index + 1, index + 4), 8)); index += 3; }
    }
    return Buffer.from(decoded);
}
function decodePostgresqlValueWithType(value: string | null, native: string, semantic: DatabaseSemanticTypeV1): DatabaseValueV1 {
    if (value === null) return { type: 'null' };
    switch (semantic) {
        case 'integer': return { type: 'integer', value };
        case 'decimal': return value === 'NaN' || value === 'Infinity' || value === '-Infinity'
            ? { type: 'float', value } : { type: 'decimal', value };
        case 'float': return { type: 'float', value: value === 'NaN' || value === 'Infinity' || value === '-Infinity' ? value : Number(value) };
        case 'boolean': return { type: 'boolean', value: value === 't' };
        case 'json': return { type: 'json', value };
        case 'binary': return { type: 'binary', encoding: 'base64', value: postgresqlBytea(value).toString('base64') };
        case 'temporal': return { type: 'temporal', nativeType: native, value };
        default: return { type: 'text', value };
    }
}
export function decodePostgresqlValue(value: string | null, oid: number, nativeType?: string): DatabaseValueV1 {
    if (value === null) return { type: 'null' };
    const builtin = builtinTypes[oid];
    const native = nativeType ?? builtin?.[0] ?? `oid:${oid}`;
    const semantic = builtin?.[1] ?? 'unknown';
    return decodePostgresqlValueWithType(value, native, semantic);
}
export function decodePostgresqlResult(
    result: PostgresqlNativeResult,
    nativeTypeNames?: ReadonlyMap<number, string>,
): DatabaseStatementResultV1 {
    const colCount = result.fields.length;
    const columns = new Array<DatabaseStatementResultV1['columns'][number]>(colCount);
    const natives = new Array<string>(colCount);
    const semantics = new Array<DatabaseSemanticTypeV1>(colCount);
    for (let c = 0; c < colCount; c += 1) {
        const field = result.fields[c]!;
        const oid = field.dataTypeID;
        const builtin = builtinTypes[oid];
        const native = builtin?.[0] ?? nativeTypeNames?.get(oid) ?? `oid:${oid}`;
        const semantic: DatabaseSemanticTypeV1 = builtin ? builtin[1] : 'unknown';
        natives[c] = native;
        semantics[c] = semantic;
        columns[c] = { name: field.name, nativeType: native, semanticType: semantic };
    }
    const rowCount = result.rows.length;
    const rows = new Array<DatabaseStatementResultV1['rows'][number]>(rowCount);
    for (let r = 0; r < rowCount; r += 1) {
        const nativeRow = result.rows[r]!;
        const cells = new Array<DatabaseValueV1>(nativeRow.length);
        for (let c = 0; c < nativeRow.length; c += 1) {
            cells[c] = decodePostgresqlValueWithType(nativeRow[c]!, natives[c]!, semantics[c]!);
        }
        rows[r] = { cells };
    }
    return {
        columns,
        rows,
        command: result.command,
        ...(result.rowCount === null ? {} : { affectedRows: String(result.rowCount) }),
        completeness: { complete: true },
    };
}

export class PostgresqlOperationError extends Error {
    constructor(readonly failure: DatabaseFailureV1) { super(failure.code); this.name = 'PostgresqlOperationError'; }
}
function unavailable(reason: string): never {
    throw new PostgresqlOperationError({ ok: false, status: 'unavailable', code: 'database_operation_unavailable', reason });
}
function invalid(reason: string): never {
    throw new PostgresqlOperationError({ ok: false, status: 'failed', code: 'invalid_action_input', reason });
}
function scalar(row: ReadonlyArray<string | null>, index: number): string {
    const value = row[index];
    if (typeof value !== 'string') throw new Error('PostgreSQL returned invalid catalog metadata');
    return value;
}
async function readResultTypeNames(query: PostgresqlQuery, fields: PostgresqlNativeResult['fields']) {
    const oids = new Set<number>();
    for (const { dataTypeID } of fields) {
        if (!builtinTypes[dataTypeID]) oids.add(dataTypeID);
    }
    if (!oids.size) return undefined;
    const { rows } = await query({
        text: postgresqlWorkbenchReadSql(`SELECT t.oid::text AS oid, pg_catalog.format_type(t.oid,NULL) AS native_type
            FROM pg_catalog.pg_type t WHERE t.oid = ANY($1::oid[])`),
        values: [`{${[...oids].join(',')}}`],
        resultFields: [{ name: 'oid', dataTypeID: 25 }, { name: 'native_type', dataTypeID: 25 }],
    });
    return new Map(rows.map(row => [Number(scalar(row, 0)), scalar(row, 1)]));
}
function stringArray(value: string): string[] {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || !parsed.every(item => typeof item === 'string')) throw new Error('PostgreSQL returned invalid catalog columns');
    return parsed;
}
function bind(statement: PostgresqlCompiledStatement, value: DatabaseValueV1): string {
    statement.values.push(postgresqlParameter(value));
    return `$${statement.values.length}`;
}
function matchValue(column: string, parameter: string | null, cast = ''): string {
    return parameter === null ? `${column} IS NULL` : `${column}${cast} = ${parameter}${cast}`;
}
function matchKey(statement: PostgresqlCompiledStatement, key: DatabaseNamedCellV1): string {
    return matchValue(quotePostgresqlIdentifier(key.column), key.value.type === 'null' ? null : bind(statement, key.value));
}
export function compilePostgresqlFilter(filter: DatabaseFilterV1, statement: PostgresqlCompiledStatement): string {
    switch (filter.kind) {
        case 'null': return `${quotePostgresqlIdentifier(filter.column)} IS ${filter.isNull ? '' : 'NOT '}NULL`;
        case 'not': return `(NOT ${compilePostgresqlFilter(filter.filter, statement)})`;
        case 'and': case 'or': return filter.filters.length
            ? `(${filter.filters.map(child => compilePostgresqlFilter(child, statement)).join(filter.kind === 'and' ? ' AND ' : ' OR ')})`
            : filter.kind === 'and' ? 'TRUE' : 'FALSE';
        case 'comparison': {
            const column = quotePostgresqlIdentifier(filter.column);
            const value = bind(statement, filter.value);
            if (filter.operator === 'contains') return `(strpos(${column}::text, ${value}::text) > 0)`;
            const operators = { eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' } as const;
            return `${column} ${operators[filter.operator]} ${value}`;
        }
    }
}

function catalogRows(value: string | null | undefined): Array<Array<string | null>> {
    if (value == null) return [];
    const rows: unknown = JSON.parse(value);
    if (!Array.isArray(rows) || !rows.every(row => Array.isArray(row)
        && row.every(cell => typeof cell === 'string' || cell === null))) {
        throw new Error('PostgreSQL returned invalid catalog metadata');
    }
    return rows;
}

async function readRelationMetadata(query: PostgresqlQuery, relation: DatabaseRelationV1, options: {
    full?: boolean; missing?: DatabaseFailureV1;
} = {}) {
    const primaryColumns = `(SELECT pg_catalog.json_agg(COALESCE(a.attname,'') ORDER BY u.ord)::text
        FROM pg_catalog.unnest(i.indkey::smallint[]) WITH ORDINALITY u(num,ord)
        LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=u.num
        WHERE u.ord<=i.indnkeyatts)`;
    const fullIndexes = `(SELECT pg_catalog.json_agg(pg_catalog.json_build_array(ci.relname,i.indisunique::text,i.indisprimary::text,
            (SELECT pg_catalog.json_agg(pg_catalog.pg_get_indexdef(i.indexrelid,k,true) ORDER BY k)::text
                FROM pg_catalog.generate_series(1,i.indnkeyatts) k),
            pg_catalog.pg_get_expr(i.indpred,i.indrelid),${primaryColumns},
            (SELECT pg_catalog.json_agg(CASE WHEN (i.indoption[k-1] & 1)=1 THEN 'desc' ELSE 'asc' END ORDER BY k)::text
                FROM pg_catalog.generate_series(1,i.indnkeyatts) k)) ORDER BY ci.relname)
        FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class ci ON ci.oid=i.indexrelid WHERE i.indrelid=selected.oid)`;
    // A source partition's copy describes the same rows as its parent's key.
    const fullForeign = `(SELECT pg_catalog.json_agg(pg_catalog.json_build_array(f.conname,n.nspname,c.relname,
            (SELECT pg_catalog.json_agg(a.attname ORDER BY u.ord)::text FROM pg_catalog.unnest(f.conkey) WITH ORDINALITY u(num,ord)
                JOIN pg_catalog.pg_attribute a ON a.attrelid=f.conrelid AND a.attnum=u.num),
            (SELECT pg_catalog.json_agg(a.attname ORDER BY u.ord)::text FROM pg_catalog.unnest(f.confkey) WITH ORDINALITY u(num,ord)
                JOIN pg_catalog.pg_attribute a ON a.attrelid=f.confrelid AND a.attnum=u.num),
            f.outgoing::text) ORDER BY f.conname,n.nspname,c.relname)
        FROM (
            SELECT f.*,true AS outgoing FROM pg_catalog.pg_constraint f WHERE f.contype='f' AND f.conrelid=selected.oid
            UNION ALL
            SELECT f.*,false FROM pg_catalog.pg_constraint f
            LEFT JOIN pg_catalog.pg_constraint parent ON parent.oid=f.conparentid
            WHERE selected.relkind IN ('r','p') AND f.contype='f' AND f.confrelid=selected.oid AND parent.confrelid IS DISTINCT FROM f.confrelid
        ) f
        JOIN pg_catalog.pg_class c ON c.oid=CASE WHEN f.outgoing THEN f.confrelid ELSE f.conrelid END
        JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace)`;
    const enumLabels = options.full ? `, CASE WHEN t.typtype='e' THEN COALESCE(
            (SELECT pg_catalog.json_agg(e.enumlabel ORDER BY e.enumsortorder)::text
             FROM pg_catalog.pg_enum e WHERE e.enumtypid=a.atttypid), '[]') END` : '';
    const enumType = options.full ? 'LEFT JOIN pg_catalog.pg_type t ON t.oid=a.atttypid' : '';
    const native = await query({ text: postgresqlWorkbenchReadSql(`SELECT selected.relkind,
        (SELECT pg_catalog.json_agg(pg_catalog.json_build_array(a.attname,a.atttypid::text,pg_catalog.format_type(a.atttypid,a.atttypmod),
            a.attnotnull::text,pg_catalog.pg_get_expr(d.adbin,d.adrelid),(a.attgenerated<>'' OR a.attidentity='a')::text${enumLabels}) ORDER BY a.attnum)
         FROM pg_catalog.pg_attribute a LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum ${enumType}
         WHERE a.attrelid=selected.oid AND a.attnum>0 AND NOT a.attisdropped),
        (SELECT ${primaryColumns} FROM pg_catalog.pg_index i WHERE i.indrelid=selected.oid AND i.indisprimary)
        ${options.full ? `,${fullIndexes},${fullForeign},
            CASE WHEN selected.relkind IN ('v','m') THEN pg_catalog.pg_get_viewdef(selected.oid,true) END` : `,
            (selected.relkind='r' AND selected.relhassubclass AND EXISTS (
                SELECT 1 FROM pg_catalog.pg_inherits h WHERE h.inhparent=selected.oid
            ))::text`}
        FROM pg_catalog.pg_class selected JOIN pg_catalog.pg_namespace ns ON ns.oid=selected.relnamespace
        WHERE ns.nspname=$1 AND selected.relname=$2 AND selected.relkind IN ('r','p','v','m')`), values: [relation.schema, relation.name] });
    const row = native.rows[0];
    if (!row) {
        if (options.missing) throw new PostgresqlOperationError(options.missing);
        unavailable('relation_missing');
    }
    const nativeKind = scalar(row, 0);
    const kind: DatabaseRelationStructureV1['kind'] = nativeKind === 'v' ? 'view' : nativeKind === 'm' ? 'materialized_view' : 'table';
    const primaryKey = row[2] == null ? [] : stringArray(row[2]);
    // An ordinary inheritance parent's index covers only its own rows. A partitioned index covers its partitions.
    const hasInheritedRows = !options.full && row[3] === 'true';
    return {
        kind,
        columns: catalogRows(row[1]).map(row => ({ name: scalar(row, 0), nativeType: scalar(row, 2),
            semanticType: postgresqlSemanticType(Number(scalar(row, 1))), nullable: scalar(row, 3) !== 'true',
            defaultExpression: row[4] ?? null, generated: scalar(row, 5) === 'true',
            ...(row[6] == null ? {} : { allowedValues: stringArray(row[6]) }) })),
        primaryKey,
        rowKey: hasInheritedRows ? [] : primaryKey,
        hasInheritedRows,
        indexes: options.full ? catalogRows(row[3]) : [],
        foreign: catalogRows(row[4]),
        viewDefinition: row[5],
    };
}

async function structure(query: PostgresqlQuery, relation: DatabaseRelationV1): Promise<DatabaseRelationStructureV1> {
    const { kind, columns, primaryKey, indexes, foreign, viewDefinition } = await readRelationMetadata(query, relation, { full: true });
    const foreignKeys: Array<DatabaseRelationStructureV1['foreignKeys'][number]> = [];
    const incomingForeignKeys: DatabaseIncomingForeignKeyV1[] = [];
    for (const row of foreign) {
        const name = scalar(row, 0);
        const peer = { schema: scalar(row, 1), name: scalar(row, 2) };
        const sourceColumns = stringArray(scalar(row, 3));
        const targetColumns = stringArray(scalar(row, 4));
        if (row[5] === 'true') foreignKeys.push({ name, target: peer, columns: sourceColumns, targetColumns });
        else incomingForeignKeys.push({ name, source: peer, sourceColumns, targetColumns });
    }
    return {
        relation, kind, columns, primaryKey,
        indexes: indexes.map(row => {
            const expressions = stringArray(scalar(row, 3)); const names = stringArray(scalar(row, 5)); const directions = stringArray(scalar(row, 6));
            return { name: scalar(row, 0), unique: scalar(row, 1) === 'true', primary: scalar(row, 2) === 'true',
                columns: expressions.map((expression, index) => ({ ...(names[index] ? { kind: 'column' as const, column: names[index]! } : { kind: 'expression' as const, expression }), direction: directions[index] === 'desc' ? 'desc' as const : 'asc' as const })),
                ...(row[4] === null ? {} : { predicate: scalar(row, 4) }) };
        }),
        foreignKeys, incomingForeignKeys, ...(viewDefinition == null ? {} : { viewDefinition }),
        capabilities: [{ operation: 'rows.read', available: true },
            kind === 'table' ? { operation: 'edits.apply', available: true } : { operation: 'edits.apply', available: false, code: 'database_relation_read_only', reason: 'Views are read-only in the workbench' }],
    };
}

function keysetPredicate(order: readonly DatabaseOrderV1[], values: readonly DatabaseNamedCellV1[], statement: PostgresqlCompiledStatement, backward: boolean): string {
    const prior: string[] = [];
    const alternatives: string[] = [];
    for (const item of order) {
        const cell = values.find(value => value.column === item.column)?.value;
        if (!cell) invalid('invalid_page_continuation');
        const column = quotePostgresqlIdentifier(item.column);
        const value = cell.type === 'null' ? null : bind(statement, cell);
        const ascending = (item.direction === 'asc') !== backward;
        const nullsFirst = (item.nulls === 'first' || (!item.nulls && item.direction === 'desc')) !== backward;
        const after = value === null ? (nullsFirst ? `${column} IS NOT NULL` : 'FALSE')
            : `(${column} ${ascending ? '>' : '<'} ${value}${nullsFirst ? '' : ` OR ${column} IS NULL`})`;
        alternatives.push(`(${[...prior, after].join(' AND ')})`);
        prior.push(matchValue(column, value));
    }
    return `(${alternatives.join(' OR ')})`;
}
async function readRows(query: PostgresqlQuery, input: DatabaseRowsReadInputV1): Promise<DatabaseOperationResultV1> {
    const metadata = await readRelationMetadata(query, input.relation);
    const columnByName = new Map(metadata.columns.map(column => [column.name, column] as const));
    const selected = input.columns.length ? input.columns : metadata.columns.map(column => column.name);
    const order = [...input.order];
    const orderColumns = new Set(order.map(item => item.column));
    for (const column of metadata.primaryKey) {
        if (!orderColumns.has(column)) {
            order.push({ column, direction: 'asc' });
            orderColumns.add(column);
        }
    }
    const output = [...selected];
    const outputSet = new Set(output);
    for (const column of metadata.rowKey) {
        if (!outputSet.has(column)) { output.push(column); outputSet.add(column); }
    }
    for (const item of order) {
        if (!outputSet.has(item.column)) { output.push(item.column); outputSet.add(item.column); }
    }
    for (const column of output) if (!columnByName.has(column)) invalid('unknown_column');
    const statement: PostgresqlCompiledStatement = { text: '', values: [] };
    const where: string[] = input.filter ? [compilePostgresqlFilter(input.filter, statement)] : [];
    const continuation = input.page.continuation;
    if (continuation && JSON.stringify(databaseRowsBindingV1(continuation.binding)) !== JSON.stringify(databaseRowsBindingV1(input))) invalid('invalid_page_continuation');
    const backward = continuation?.kind === 'keyset' && continuation.direction === 'backward';
    if (continuation?.kind === 'keyset') {
        if (metadata.hasInheritedRows) invalid('invalid_page_continuation');
        where.push(keysetPredicate(order, continuation.values, statement, backward));
    }
    statement.text = `SELECT ${output.map(quotePostgresqlIdentifier).join(',')} FROM ${qualified(input.relation)}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`;
    const sort = order.map(item => `${quotePostgresqlIdentifier(item.column)} ${(item.direction === 'asc') !== backward ? 'ASC' : 'DESC'} NULLS ${(item.nulls === 'first' || (!item.nulls && item.direction === 'desc')) !== backward ? 'FIRST' : 'LAST'}`);
    // Break ties across and within physical tables for repeatable offsets on static rows.
    if (metadata.hasInheritedRows) sort.push('tableoid', 'ctid');
    if (sort.length) statement.text += ` ORDER BY ${sort.join(',')}`;
    statement.values.push(String(input.page.rows + 1)); statement.text += ` LIMIT $${statement.values.length}`;
    if (continuation?.kind === 'offset') { statement.values.push(String(continuation.offset)); statement.text += ` OFFSET $${statement.values.length}`; }
    const native = await query({ ...statement, text: postgresqlWorkbenchReadSql(statement.text) });
    const decoded = decodePostgresqlResult(native);
    return fitDatabaseRowsRead(input, decoded.rows, { output, primaryKey: metadata.rowKey, order: order.map(item => item.column), backward,
        columns: selected.map(column => columnByName.get(column)!),
    });
}

async function readCell(query: PostgresqlQuery, input: DatabaseCellReadInputV1): Promise<DatabaseOperationResultV1> {
    const metadata = await readRelationMetadata(query, input.relation);
    if (!metadata.rowKey.length || input.key.length !== metadata.rowKey.length
        || metadata.rowKey.some(column => !input.key.some(item => item.column === column))) invalid('primary_key_required');
    const definition = metadata.columns.find(column => column.name === input.column);
    if (!definition) invalid('unknown_column');
    const binary = definition.semanticType === 'binary';
    if (input.range.unit !== (binary ? 'bytes' : 'utf8_bytes')) invalid('invalid_cell_range_unit');
    const statement: PostgresqlCompiledStatement = { text: '', values: [] };
    const key = input.key.map(item => matchKey(statement, item));
    const column = quotePostgresqlIdentifier(input.column);
    const bytes = binary ? column : `pg_catalog.convert_to(${column}::text,'UTF8')`;
    statement.values.push(String(BigInt(input.range.offset) + 1n)); const offset = `$${statement.values.length}`;
    statement.values.push(String(input.range.length)); const length = `$${statement.values.length}`;
    // Clamp to substring's int32 range. OFFSET 0 keeps the byte expression from being inlined at each use.
    statement.text = `SELECT substring(bytes FROM LEAST(${offset}::numeric,pg_catalog.octet_length(bytes)::numeric+1)::integer FOR LEAST(${length}::numeric,pg_catalog.octet_length(bytes))::integer),pg_catalog.octet_length(bytes)::text
        FROM (SELECT ${bytes} AS bytes FROM ${qualified(input.relation)} WHERE ${key.join(' AND ')} OFFSET 0) cell`;
    const result = await query({ ...statement, text: postgresqlWorkbenchReadSql(statement.text) });
    if (!result.rows[0]) unavailable('row_missing');
    const raw = result.rows[0][0];
    if (raw === null) return { ok: true, operation: 'cell.read', value: { type: 'null' }, completeness: { complete: true } };
    return projectDatabaseCellRange(input, postgresqlBytea(scalar(result.rows[0], 0)), Number(scalar(result.rows[0], 1)),
        binary ? 'binary' : definition.semanticType === 'json' ? 'json' : 'text', invalid);
}

function compileEdit(relation: DatabaseRelationV1, change: DatabaseEditV1, metadata: Pick<Awaited<ReturnType<typeof readRelationMetadata>>, 'columns' | 'rowKey'>): PostgresqlCompiledStatement {
    const statement: PostgresqlCompiledStatement = { text: '', values: [] };
    if (change.kind !== 'insert') {
        if (!metadata.rowKey.length) unavailable('primary_key_required');
        if (change.key.length !== metadata.rowKey.length || metadata.rowKey.some(column => !change.key.some(item => item.column === column))) invalid('invalid_row_identity');
    }
    const columnByName = new Map(metadata.columns.map(item => [item.name, item] as const));
    const write = (column: string, value: Extract<DatabaseEditV1, { kind: 'insert' }>['values'][number]['value']) => {
        const definition = columnByName.get(column);
        if (!definition || definition.generated) invalid('column_not_writable');
        return value.kind === 'default' ? 'DEFAULT' : bind(statement, value.cell);
    };
    if (change.kind === 'insert') {
        statement.text = change.values.length ? `INSERT INTO ${qualified(relation)} (${change.values.map(item => quotePostgresqlIdentifier(item.column)).join(',')}) VALUES (${change.values.map(item => write(item.column, item.value)).join(',')})` : `INSERT INTO ${qualified(relation)} DEFAULT VALUES`;
    } else {
        const predicates = change.key.map(item => matchKey(statement, item));
        if (change.kind === 'update') {
            const originalByColumn = new Map(change.original.map(value => [value.column, value] as const));
            for (const item of change.values) {
                const original = originalByColumn.get(item.column);
                if (!original) invalid('missing_original_value');
                const definition = columnByName.get(item.column);
                const column = quotePostgresqlIdentifier(item.column);
                // JSON and unsupported native types (for example XML) may lack equality; compare their original native text.
                const cast = definition?.nativeType === 'json' || definition?.semanticType === 'unknown' ? '::text' : '';
                // A column's collation may ignore case or accents; somebody else's change must not be ignored with it.
                const exact = /^(?:text|character)\b/u.test(definition?.nativeType ?? '') ? ' COLLATE "C"' : cast;
                predicates.push(matchValue(column, original.value.type === 'null' ? null : bind(statement, original.value), exact));
            }
            statement.text = `UPDATE ${qualified(relation)} SET ${change.values.map(item => `${quotePostgresqlIdentifier(item.column)}=${write(item.column, item.value)}`).join(',')} WHERE ${predicates.join(' AND ')}`;
        } else statement.text = `DELETE FROM ${qualified(relation)} WHERE ${predicates.join(' AND ')}`;
    }
    return statement;
}

/** Dialect semantics operate on native frames, independent of network/container transport. */
async function executeDialectOperation(input: DatabaseOperationInputV1, query: PostgresqlQuery, options: PostgresqlExecutionOptions): Promise<DatabaseOperationResultV1> {
    switch (input.operation) {
        case 'describe': return unavailable('Target descriptions belong to the selected-target resolver');
        case 'activity.cancel': {
            // Select the same query on the same database before sending the signal. A PID alone can be reused.
            const result = await query({ text: postgresqlWorkbenchReadSql(`SELECT pg_catalog.pg_cancel_backend(a.pid) AS signalled
                FROM pg_catalog.pg_stat_activity a
                WHERE a.datname = current_database() AND a.pid = $1::integer
                    AND a.query_start = $2::timestamptz AND a.state = 'active' AND a.pid <> pg_catalog.pg_backend_pid()`),
                values: [input.activityKey, input.queryStartedAt] });
            const row = result.rows[0];
            return { ok: true, operation: input.operation, status: !row ? 'activity_ended' : row[0] === 't' ? 'signal_sent' : 'signal_failed' };
        }
        case 'stats.enable': {
            if (input.target.kind !== 'managed_deployment' && input.target.kind !== 'connection') {
                return unavailable('statistics_setup_requires_target_support');
            }
            const setup = (await query({ text: POSTGRESQL_STATISTICS_ENABLE_SQL_V1.probe, values: [] })).rows[0];
            if (setup?.[0] !== 't') return { ok: true, operation: input.operation, status: 'restart_required' };
            if (setup[1] !== 't') await query({ text: POSTGRESQL_STATISTICS_ENABLE_SQL_V1.install, values: [] });
            return { ok: true, operation: input.operation, status: 'enabled' };
        }
        case 'stats.read': {
            if (!options.stats) return unavailable('Statistics require native connection setup facts');
            if (input.request.group === 'indexAdvice') return readPostgresqlIndexAdvice(input.request, query, options.stats);
            const plan = compilePostgresqlStatsV1(input.request, options.stats);
            const resultSets: (readonly DatabaseStatsNativeRowV1[])[] = [];
            if (plan.status === 'compiled') for (const statement of plan.statements) {
                const native = await query({ text: statement.sql, values: statement.parameters.map(String) });
                resultSets.push(statsNativeRowsV1(native.fields, native.rows));
            }
            return statsOperationResultV1('postgresql', input.request, plan, resultSets, options.stats);
        }
        case 'schemas.list': {
            // The connection's own schema leads the first page (the Workbench opens the first schema); the rest stay
            // alphabetical, and later pages skip it. A one-row page keeps plain order so its cursor never skips a name.
            const native = await query({ text: postgresqlWorkbenchReadSql(`SELECT nspname FROM pg_catalog.pg_namespace WHERE ${postgresqlUserSchemaPredicate('nspname')} AND ($1::text IS NULL OR strpos(nspname,$1)>0)
                AND ($2::text IS NULL OR (nspname>$2 AND NOT ($4::boolean AND nspname IS NOT DISTINCT FROM current_schema())))
                ORDER BY ($4::boolean AND $2::text IS NULL AND nspname IS NOT DISTINCT FROM current_schema()) DESC, nspname LIMIT $3`),
                values: [input.search ?? null, input.page.after ?? null, String(input.page.rows + 1), String(input.page.rows > 1)],
                resultFields: schemaCatalogFields });
            const rows = native.rows.slice(0, input.page.rows);
            return { ok: true, operation: input.operation, schemas: rows.map(row => ({ name: scalar(row, 0) })), completeness: native.rows.length > rows.length
                ? { complete: false, reason: 'page', continuation: { kind: 'catalog', operation: input.operation, target: input.target, ...(input.database ? { database: input.database } : {}), ...(input.search ? { search: input.search } : {}), after: scalar(rows.at(-1)!, 0) } } : { complete: true } };
        }
        case 'relations.list': {
            const native = await query({ text: postgresqlWorkbenchReadSql(`SELECT c.relname,c.relkind,c.nspname,
                CASE WHEN c.reltuples>=0 THEN c.reltuples::bigint::text END AS estimated_rows,
                ${postgresqlRelationSizeColumns}
                FROM (
                    SELECT c.oid,c.relname,c.relkind,c.relpages,c.reltuples,c.reltoastrelid,n.nspname
                    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
                    WHERE c.relkind IN ('r','p','v','m')
                    AND CASE WHEN $1::text IS NULL THEN ${postgresqlUserSchemaPredicate('n.nspname')} ELSE n.nspname=$1 END
                    AND ($2::text IS NULL OR strpos(lower(c.relname COLLATE "default"),lower($2))>0)
                    AND ($3::text IS NULL OR c.relname=$3)
                    AND ($4::text IS NULL OR (n.nspname,c.relname)>($4,$5::text))
                    ORDER BY n.nspname,c.relname LIMIT $6
                ) c ${postgresqlRelationSizeJoin}
                ORDER BY c.nspname,c.relname`),
                values: [input.schema ?? null, input.search ?? null, input.exactName ?? null,
                    input.page.after?.schema ?? null, input.page.after?.name ?? null, String(input.page.rows + 1)],
                resultFields: relationCatalogFields });
            const relations = native.rows.slice(0, input.page.rows).map(row => ({
                relation: { schema: scalar(row, 2), name: scalar(row, 0) },
                kind: row[1] === 'v' ? 'view' as const : row[1] === 'm' ? 'materialized_view' as const : 'table' as const,
                ...(row[3] == null ? {} : { estimatedRows: scalar(row, 3) }),
                ...(row[1] === 'v' ? {} : { size: statsSize({ relation_bytes: row[4], table_bytes: row[5], index_bytes: row[6],
                    size_bytes: row[7] }, 'table_bytes_estimate') }),
            }));
            return { ok: true, operation: input.operation, relations, completeness: native.rows.length > relations.length
                ? { complete: false, reason: 'page', continuation: relationCatalogueContinuation(input, relations.at(-1)!.relation) }
                : { complete: true } };
        }
        case 'relation.structure': return { ok: true, operation: input.operation, structure: await structure(query, input.relation) };
        case 'rows.read': return readRows(query, input);
        case 'statement.run': {
            const statements = (input.mode === 'read' ? [input.statement] : input.statements).map(compilePostgresqlStatement);
            const results: DatabaseStatementResultV1[] = [];
            for (const [statementIndex, statement] of statements.entries()) {
                try {
                    const startedAt = performance.now();
                    const native = await query(statement);
                    const durationMs = performance.now() - startedAt;
                    results.push({ ...decodePostgresqlResult(native, await readResultTypeNames(query, native.fields)), durationMs });
                } catch (error) {
                    if (error instanceof PostgresqlOperationError) throw error;
                    const cause = { ...postgresqlFailureCause(error), statementIndex };
                    throw new PostgresqlOperationError({ ok: false, status: 'failed',
                        code: cause.source === 'engine' ? 'database_engine_error' : 'database_transport_error', cause });
                }
            }
            return { ok: true, operation: input.operation, results };
        }
        case 'statement.explain': {
            const statement = compilePostgresqlStatement(input.statement);
            const text = `EXPLAIN (${input.mode === 'analyze' ? 'ANALYZE, ' : ''}FORMAT TEXT) ${statement.text}`;
            const plan = await query({ ...statement, text });
            return { ok: true, operation: input.operation, format: 'text', plan: plan.rows.map(row => scalar(row, 0)).join('\n'), completeness: { complete: true } };
        }
        case 'edits.apply': {
            const metadata = await readRelationMetadata(query, input.relation, { missing: { ok: false, status: 'conflict', code: 'database_edit_conflict', changeIndex: 0, reason: 'relation_changed' } });
            if (metadata.kind !== 'table') unavailable('relation_read_only');
            let inserted = 0n; let updated = 0n; let deleted = 0n;
            for (const [changeIndex, change] of input.changes.entries()) {
                const statement = compileEdit(input.relation, change, metadata);
                const result = await query(statement).catch((error: unknown) => {
                    const cause = postgresqlFailureCause(error);
                    if (cause.source !== 'engine') throw error;
                    const constraint = error instanceof Error && 'constraint' in error && typeof error.constraint === 'string'
                        ? error.constraint : undefined;
                    throw new PostgresqlOperationError({ ok: false, status: 'failed', code: 'database_engine_error',
                        cause: { ...cause, statementIndex: changeIndex, ...(constraint && { constraint }) } });
                });
                if (result.rowCount !== 1) {
                    if (result.rowCount === 0 && change.kind === 'update') {
                        const keyStatement: PostgresqlCompiledStatement = { text: '', values: [] };
                        const key = change.key.map(item => matchKey(keyStatement, item));
                        keyStatement.text = `SELECT 1 FROM ${qualified(input.relation)} WHERE ${key.join(' AND ')} LIMIT 1`;
                        const keyResult = await query({ ...keyStatement, text: postgresqlWorkbenchReadSql(keyStatement.text) });
                        throw new PostgresqlOperationError({ ok: false, status: 'conflict', code: 'database_edit_conflict', changeIndex,
                            reason: keyResult.rows.length === 0 ? 'row_missing' : 'row_changed' });
                    }
                    throw new PostgresqlOperationError(result.rowCount === 0
                        ? { ok: false, status: 'conflict', code: 'database_edit_conflict', changeIndex, reason: change.kind === 'delete' ? 'row_missing' : 'row_changed' }
                        : { ok: false, status: 'failed', code: 'database_edit_row_count', reason: 'The edit did not affect exactly one row' });
                }
                if (change.kind === 'insert') inserted++; else if (change.kind === 'update') updated++; else deleted++;
            }
            return { ok: true, operation: input.operation, status: 'committed', inserted: String(inserted), updated: String(updated), deleted: String(deleted) };
        }
        case 'cell.read': return readCell(query, input);
    }
}

export async function executePostgresqlOperation(input: DatabaseOperationInputV1, query: PostgresqlQuery, options: PostgresqlExecutionOptions = {}): Promise<DatabaseOperationResultV1> {
    const result = await executeDialectOperation(input, query, options);
    return input.operation === 'rows.read' ? result : fitDatabaseOperationResult(input, result);
}
