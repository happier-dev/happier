import type { DaemonDatabaseMigration, DaemonDatabaseRow, DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits } from '@happier-dev/plugin-sdk/storage';
import { DATABASE_CAPTURE_COST_TOKEN_FIELDS_V1, type DatabaseCaptureCostOperandV1,
    type DatabaseCaptureCostsReadInputV1 } from '@happier-dev/database-protocol';
import { resolveUsageBucketBounds } from '@happier-dev/plugin-sdk/usage';
import { REQUEST_ANCESTRY_SQL_CTE, REQUEST_SPANS_SQL_CTES } from '../analysis/requests.js';

/** Numeric GenAI operands share span identity, partition and retention; no cost ledger or price snapshot. */
export const costMigration: DaemonDatabaseMigration = { version: 5, id: 'gen-ai-operands', async up(tx) {
    await tx.execute('ALTER TABLE captureSummaries ADD COLUMN serviceVersion TEXT');
    await tx.execute('ALTER TABLE captureSummaries ADD COLUMN genAi TEXT');
} };
export type CostOperandsInput = Omit<DatabaseCaptureCostsReadInputV1, 'source'> & Readonly<{ worktree: string }>;
type CostProducer = Readonly<{ serviceName?: string; serviceVersion?: string }>;

/** Resolve the nearest retained server span using the same trace ancestry as endpoint evidence. */
const selectedCallRoutes = `
selectedTraceIds AS MATERIALIZED (SELECT DISTINCT traceId FROM selectedCalls WHERE traceId IS NOT NULL AND traceId <> ''),
captureEvidence AS MATERIALIZED (
 SELECT s.id,s.at,s.traceId,s.spanId,s.parentSpanId,s.spanKind,s.endpointMethod,s.endpointRoute
 FROM selectedTraceIds t CROSS JOIN captureSummaries s
 WHERE s.worktree = ? AND s.traceId = t.traceId
),
${REQUEST_SPANS_SQL_CTES}
logicalExecutions AS (SELECT id,traceId,spanId,parentSpanId AS knownParentSpanId,0 AS durationMs FROM selectedCalls),
${REQUEST_ANCESTRY_SQL_CTE}
requestRoutes AS (
 SELECT ancestry.executionId, evidence.endpointMethod, evidence.endpointRoute
 FROM requestAncestry ancestry
 JOIN captureEvidence evidence ON evidence.id = ancestry.requestEvidenceId
 WHERE evidence.endpointMethod IS NOT NULL AND evidence.endpointRoute IS NOT NULL
),
selected AS (
 SELECT call.*, route.endpointMethod, route.endpointRoute FROM selectedCalls call
 LEFT JOIN requestRoutes route ON route.executionId = call.id
)`;

export function createCostStore(queryPage: <T extends DaemonDatabaseRow>(statement: string, params: readonly DaemonDatabaseValue[], requested: number)
    => Promise<{ rows: readonly T[]; pageSize: number }>) {
    async function readOperands(input: CostOperandsInput, includeProducers: boolean) {
        const filters = ['worktree=?', 'at>=?', 'at<?', 'genAi IS NOT NULL'];
        const params: DaemonDatabaseValue[] = [input.worktree, input.since, input.until];
        for (const [field, value] of [['serviceName', input.serviceName], ['serviceVersion', input.serviceVersion]] as const) {
            if (value !== undefined) { filters.push(`${field}=?`); params.push(value); }
        }
        let bucket = String(input.since);
        if (input.granularity !== undefined) {
            const { bucketStartMs: origin, bucketEndMs } = resolveUsageBucketBounds(
                input.granularity, input.since, input.timeZoneOffsetMinutes ?? 0);
            const width = bucketEndMs - origin;
            // Selected timestamps are at or after this grid origin, so SQLite's integer division floors.
            bucket = `MAX(0,${origin} + CAST((at - (${origin})) / ${width} AS INTEGER) * ${width})`;
        }
        const metadata = ['provider', 'modelId', 'requestedModel', 'operation'] as const;
        const field = (path: string) => `json_extract(genAi,'$.${path}')`;
        const categoriesKnown = "json_type(genAi,'$.tokenCategories')='object'";
        const routeDimensions = input.groupByRoute ? 'endpointMethod,endpointRoute,' : '';
        const routeProjection = input.groupByRoute
            ? "'route',CASE WHEN endpointRoute IS NULL THEN NULL ELSE json_object('method',endpointMethod,'path',endpointRoute) END,"
            : '';
        const group = `json_array(bucketStartMs,${routeDimensions}${metadata.map(key => field(key)).join(',')},${field('reportedCost.currency')},${categoriesKnown},${DATABASE_CAPTURE_COST_TOKEN_FIELDS_V1.map(key => `json_type(genAi,'$.tokens.${key}')`).join(',')})`;
        const summedTokens = (path: string) => `json_object(${DATABASE_CAPTURE_COST_TOKEN_FIELDS_V1.map(key => `'${key}',SUM(${field(`${path}.${key}`)})`).join(',')})`;
        const projection = `json_object('bucketStartMs',bucketStartMs,${routeProjection}${metadata.map(key => `'${key}',${field(key)}`).join(',')},
            'callCount',COUNT(*),'tokens',${summedTokens('tokens')},
            'tokenCategories',CASE WHEN ${categoriesKnown} THEN ${summedTokens('tokenCategories')} ELSE NULL END,
            'reportedCost',CASE WHEN ${field('reportedCost.currency')} IS NULL THEN NULL ELSE json_object('currency',${field('reportedCost.currency')},'amount',SUM(${field('reportedCost.amount')})) END,
            'firstSeenMs',MIN(at),'lastSeenMs',MAX(at))`;
        const from = `FROM captureSummaries WHERE ${filters.join(' AND ')}`;
        const columns = `at,genAi,${includeProducers ? 'serviceName,serviceVersion,' : ''}${bucket} AS bucketStartMs`;
        const selected = input.groupByRoute
            ? `selectedCalls AS MATERIALIZED (SELECT id,traceId,spanId,parentSpanId,${columns} ${from}),${selectedCallRoutes}`
            : `selected AS (SELECT ${columns} ${from})`;
        if (input.groupByRoute) params.push(input.worktree);
        const items: DatabaseCaptureCostOperandV1[] = [];
        const producers: CostProducer[] = [];
        // Page distinct producers beside the operands so a window with many versions can use the existing row and byte bounds.
        const producerRows = includeProducers ? `UNION ALL
            SELECT 'producer:' || json_array(serviceName,serviceVersion),
                json_object('serviceName',serviceName,'serviceVersion',serviceVersion), 1
            FROM selected GROUP BY serviceName,serviceVersion` : '';
        let after = '';
        while (true) {
            const { rows, pageSize } = await queryPage(`WITH RECURSIVE ${selected},
                operands AS (SELECT ${group} AS groupKey,${projection} AS body${includeProducers ? ',0 AS producer' : ''} FROM selected GROUP BY groupKey
                    ${producerRows})
                SELECT groupKey,body${includeProducers ? ',producer' : ''} FROM operands WHERE groupKey>? ORDER BY groupKey LIMIT ?`, [...params, after], limits.maximumResultRows);
            for (const row of rows) {
                if (row.producer === 1) {
                    const { serviceName, serviceVersion } = JSON.parse(String(row.body)) as {
                        serviceName: string | null; serviceVersion: string | null;
                    };
                    producers.push({ ...(serviceName === null ? {} : { serviceName }), ...(serviceVersion === null ? {} : { serviceVersion }) });
                } else {
                    items.push(JSON.parse(String(row.body)) as DatabaseCaptureCostOperandV1);
                }
            }
            if (rows.length < pageSize) return { items, producers };
            after = String(rows.at(-1)!.groupKey);
        }
    }
    return {
        async costOperands(input: CostOperandsInput) { return (await readOperands(input, false)).items; },
        async costOperandsWithProducers(input: CostOperandsInput) { return readOperands(input, true); },
    };
}
