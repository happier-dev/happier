import type { DatabaseStatsReadV1 } from '@happier-dev/plugin-sdk/database';
import { compileMariaDbActivityStatsV1, compileMysqlActivityStatsV1 } from './activity.js';
import { normalizeMysqlStatement } from './statement.js';
import type { DatabaseStatsNativeRowV1, DatabaseStatsSqlPlanV1 } from '../stats.js';
import { statsSqlPlan, statsText, statsCounter, statsNumber, statsBoolean, statsOptional, statsShape, statsRelation, statsSize, statsJsonObject } from '../stats.js';
const mysqlTableTotalBytes = 't.DATA_LENGTH+t.INDEX_LENGTH';

// These INFORMATION_SCHEMA columns may acquire metadata locks on a cache miss.
export const mysqlTableEstimateColumns = `CAST(t.TABLE_ROWS AS CHAR) AS estimated_rows,
    CAST(${mysqlTableTotalBytes} AS CHAR) AS size_bytes,
    CAST(t.DATA_LENGTH AS CHAR) AS table_bytes,CAST(t.INDEX_LENGTH AS CHAR) AS index_bytes`;

// MySQL's minimum metadata-lock wait, scoped to the selected statement.
export const mysqlSelectedTableEstimateHint = '/*+ SET_VAR(lock_wait_timeout=1) */';

export function decodeMysqlTableEstimates(row: DatabaseStatsNativeRowV1) {
    const estimatedRows = statsCounter(row, 'estimated_rows');
    const bytes = statsCounter(row, 'size_bytes');
    // MySQL 8.4 returns uint(-1) from read_stat_from_SE on a metadata-lock
    // timeout. Subsequent stats for the same table then return zero.
    if (bytes === '0' && (estimatedRows === '4294967295' || estimatedRows === undefined)) return {};
    return {
        ...statsOptional('estimatedRows', estimatedRows),
        ...(bytes === undefined ? {} : { size: statsSize(row, 'table_bytes_estimate') }),
    };
}

type MysqlStatsOptions = Readonly<{
    dialect?: 'mysql' | 'mariadb'; performanceSchema?: boolean;
}>;

function hasMysqlPerformanceSchemaCounters(options: MysqlStatsOptions): boolean {
    // In MariaDB the tables can exist while instrumentation is globally disabled.
    return options.dialect !== 'mariadb' || options.performanceSchema !== false;
}

export function compileMysqlStatsV1(operation: DatabaseStatsReadV1, options: MysqlStatsOptions = {}): DatabaseStatsSqlPlanV1 {
    return compileMysqlStats(operation, options);
}

function compileMysqlStats(operation: DatabaseStatsReadV1, options: MysqlStatsOptions,
    catalogOnlyReason?: 'visibility_restricted'): DatabaseStatsSqlPlanV1 {
    const instrumented = catalogOnlyReason === undefined && hasMysqlPerformanceSchemaCounters(options);
    const counterCoverage = [catalogOnlyReason ?? (instrumented ? 'reset_marker_unavailable' : 'instrumentation_disabled')] as const;
    const parameters: (string | number)[] = [];
    const bind = (value: string | number) => { parameters.push(value); return '?'; };
    const page = () => 'page' in operation.selection ? ` LIMIT ${bind(operation.selection.page.rows + 1)} OFFSET ${bind(operation.selection.page.offset ?? 0)}` : '';
    const relation = (schema: string, table: string) => {
        const selection = operation.selection;
        if ('relation' in selection && selection.relation) return `${schema} = ${bind(selection.relation.schema)} AND ${table} = ${bind(selection.relation.name)}`;
        if ('schema' in selection) return `${schema} = ${bind(selection.schema)}` + (selection.search === undefined ? '' : ` AND LOCATE(${bind(selection.search)}, ${table}) > 0`);
        return `${schema} = DATABASE()`;
    };
    if (operation.group === 'indexAdvice') return { status: 'unavailable', reason: 'unsupported_group' };
    if (operation.group === 'size') {
        const selected = operation.selection.relation;
        const predicate = selected ? `TABLE_SCHEMA = ${bind(selected.schema)} AND TABLE_NAME = ${bind(selected.name)}` : 'TABLE_SCHEMA = DATABASE()';
        return statsSqlPlan('mysql', operation, { sql: `SELECT CAST(COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH),0) AS CHAR) AS size_bytes,
            CAST(COALESCE(SUM(DATA_LENGTH),0) AS CHAR) AS table_bytes, CAST(COALESCE(SUM(INDEX_LENGTH),0) AS CHAR) AS index_bytes
            FROM information_schema.tables WHERE ${predicate}`, parameters }, rows => statsSize(rows[0] ?? {}, 'table_bytes_estimate'));
    }
    if (operation.group === 'statements') {
        if (!instrumented) return { status: 'unavailable', reason: 'instrumentation_disabled' };
        const key = "CONCAT(s.SCHEMA_NAME, ':', s.DIGEST)";
        const predicate = operation.selection.statementKey === undefined ? '' : ` AND ${key} = ${bind(operation.selection.statementKey)}`;
        const order = { totalTime: 's.SUM_TIMER_WAIT', calls: 's.COUNT_STAR', rows: 's.SUM_ROWS_SENT' }[operation.selection.order];
        const pagination = page();
        // MySQL recreates the digest row on reset. Keep FIRST_SEEN's native microsecond precision.
        const hasDigestGeneration = options.dialect !== 'mariadb';
        const digestGeneration = hasDigestGeneration ? ',CAST(UNIX_TIMESTAMP(s.FIRST_SEEN) AS CHAR) AS stats_started_at' : '';
        return statsSqlPlan('mysql',operation,{sql:`WITH requested AS (SELECT ${key} AS \`key\`,s.SCHEMA_NAME AS \`database\`,
            CAST(s.COUNT_STAR AS CHAR) AS calls,CAST(s.SUM_TIMER_WAIT AS CHAR) AS total_time_ps,
            CAST(s.SUM_ROWS_SENT AS CHAR) AS \`rows\`,CAST(s.SUM_ROWS_EXAMINED AS CHAR) AS rows_examined,
            s.DIGEST_TEXT AS query${digestGeneration}
            FROM performance_schema.events_statements_summary_by_digest s WHERE s.SCHEMA_NAME=DATABASE() AND s.DIGEST IS NOT NULL${predicate}
            ORDER BY ${order} DESC,s.SCHEMA_NAME,s.DIGEST${pagination}) SELECT r.*,
            EXISTS(SELECT 1 FROM performance_schema.events_statements_summary_by_digest overflow_row WHERE overflow_row.DIGEST IS NULL AND overflow_row.COUNT_STAR > 0) AS digest_overflow,
            EXISTS(SELECT 1 FROM performance_schema.setup_consumers WHERE NAME='statements_digest' AND ENABLED='YES') AS instrumentation_enabled
            FROM (SELECT 1) metadata LEFT JOIN requested r ON TRUE`,parameters},rows=>rows.map(row=>({
            key:statsText(row,'key'),database:statsText(row,'database'),...statsShape(statsText(row,'query'), sql => normalizeMysqlStatement(sql, options)),calls:statsCounter(row,'calls'),
            totalTimeMs: statsNumber(row,'total_time_ps')===undefined?undefined:statsNumber(row,'total_time_ps')!/1_000_000_000,rows:statsCounter(row,'rows'),nativeTimeUnit:'picoseconds',
            ...statsOptional('rowsExamined',statsCounter(row,'rows_examined')),
        })), hasDigestGeneration ? [] : ['reset_marker_unavailable']);
    }
    if(operation.group==='tables') {
        const predicate=relation('t.TABLE_SCHEMA','t.TABLE_NAME'); const pagination=page();
        return statsSqlPlan('mysql',operation,{sql:`SELECT CONCAT(t.TABLE_SCHEMA,':',t.TABLE_NAME) AS \`key\`,
            t.TABLE_SCHEMA AS schema_name,t.TABLE_NAME AS relation_name,${mysqlTableEstimateColumns}
            ${instrumented ? `,CAST(io.COUNT_READ AS CHAR) AS rows_read,CAST(io.COUNT_INSERT AS CHAR) AS inserted,
            CAST(io.COUNT_UPDATE AS CHAR) AS updated,CAST(io.COUNT_DELETE AS CHAR) AS deleted` : ''}
            FROM information_schema.tables t ${instrumented ? `LEFT JOIN performance_schema.table_io_waits_summary_by_table io
            ON io.OBJECT_SCHEMA=t.TABLE_SCHEMA AND io.OBJECT_NAME=t.TABLE_NAME` : ''} WHERE ${predicate}
            ORDER BY COALESCE(${mysqlTableTotalBytes},0) DESC,CAST(t.TABLE_SCHEMA AS BINARY),CAST(t.TABLE_NAME AS BINARY)${pagination}`,parameters},rows=>rows.map(row=>({
            relation:statsRelation(row),...decodeMysqlTableEstimates(row),
            ...statsOptional('rowsRead',statsCounter(row,'rows_read')),...statsOptional('inserted',statsCounter(row,'inserted')),
            ...statsOptional('updated',statsCounter(row,'updated')),...statsOptional('deleted',statsCounter(row,'deleted')),
        })),counterCoverage);
    }
    if(operation.group==='indexes') {
        const predicate=relation('s.TABLE_SCHEMA','s.TABLE_NAME'); const pagination=page();
        // Page index identities before loading column definitions and per-index instrumentation.
        const index = pagination ? 'selected_index' : 's';
        const indexSource = pagination ? `(SELECT DISTINCT s.TABLE_SCHEMA,s.TABLE_NAME,s.INDEX_NAME
            FROM information_schema.statistics s WHERE ${predicate}
            ORDER BY s.TABLE_SCHEMA,s.TABLE_NAME,s.INDEX_NAME${pagination}) ${index}
            JOIN information_schema.statistics s ON s.TABLE_SCHEMA=${index}.TABLE_SCHEMA
                AND s.TABLE_NAME=${index}.TABLE_NAME AND s.INDEX_NAME=${index}.INDEX_NAME` : 'information_schema.statistics s';
        const identity = `${index}.TABLE_SCHEMA,${index}.TABLE_NAME,${index}.INDEX_NAME`;
        return statsSqlPlan('mysql',operation,{sql:`SELECT CONCAT(${index}.TABLE_SCHEMA,':',${index}.TABLE_NAME,':',${index}.INDEX_NAME) AS \`key\`,
            ${index}.TABLE_SCHEMA AS schema_name,${index}.TABLE_NAME AS relation_name,${index}.INDEX_NAME AS index_name,
            JSON_OBJECTAGG(s.SEQ_IN_INDEX,s.COLUMN_NAME) AS columns_json,MIN(s.NON_UNIQUE)=0 AS is_unique,${index}.INDEX_NAME='PRIMARY' AS is_primary,
            EXISTS(SELECT 1 FROM information_schema.table_constraints c WHERE c.TABLE_SCHEMA=${index}.TABLE_SCHEMA AND c.TABLE_NAME=${index}.TABLE_NAME AND c.CONSTRAINT_NAME=${index}.INDEX_NAME) AS is_constraint
            ${instrumented ? ',CAST(MAX(io.COUNT_READ) AS CHAR) AS scans' : ''}
            FROM ${indexSource} ${instrumented ? `LEFT JOIN performance_schema.table_io_waits_summary_by_index_usage io
            ON io.OBJECT_SCHEMA=${index}.TABLE_SCHEMA AND io.OBJECT_NAME=${index}.TABLE_NAME AND io.INDEX_NAME=${index}.INDEX_NAME` : ''}
            ${pagination ? '' : `WHERE ${predicate}`} GROUP BY ${identity} ORDER BY ${identity}`,parameters},rows=>rows.map(row=>({
            relation:statsRelation(row),name:statsText(row,'index_name'),columns:Object.entries(statsJsonObject(row.columns_json)).sort(([a],[b])=>Number(a)-Number(b)).map(([,column])=>column),
            unique:statsBoolean(row,'is_unique'),primary:statsBoolean(row,'is_primary'),constraint:statsBoolean(row,'is_constraint'),
            ...statsOptional('scans',statsCounter(row,'scans')),
        })),counterCoverage);
    }
    return options.dialect === 'mariadb' ? compileMariaDbActivityStatsV1(operation) : compileMysqlActivityStatsV1(operation);
}

export function mysqlStatsVisibilityRestricted(code: string): boolean {
    return code === 'ER_TABLEACCESS_DENIED_ERROR' || code === 'ER_COLUMNACCESS_DENIED_ERROR';
}

export function compileMysqlStatsVisibilityFallbackV1(operation: DatabaseStatsReadV1, options: MysqlStatsOptions,
    code: string): DatabaseStatsSqlPlanV1 | undefined {
    if (operation.group === 'activity' && options.dialect === 'mariadb') {
        // PROCESS is required for InnoDB lock tables. PROCESSLIST still shows the login's sessions.
        return code === 'ER_SPECIFIC_ACCESS_DENIED_ERROR' ? compileMariaDbActivityStatsV1(operation, false) : undefined;
    }
    if (!mysqlStatsVisibilityRestricted(code)) return undefined;
    if (operation.group === 'activity') {
        // The metadata_locks and setup_instruments tables are optional for MySQL Activity.
        return compileMysqlActivityStatsV1(operation, false);
    }
    if ((operation.group === 'tables' || operation.group === 'indexes') && hasMysqlPerformanceSchemaCounters(options)) {
        return compileMysqlStats(operation, options, 'visibility_restricted');
    }
    return undefined;
}
