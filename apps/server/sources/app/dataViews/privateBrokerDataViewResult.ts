import { z } from 'zod/mini';
import { DatabaseStatementResultV1Schema, TELEMETRY_ANALYTICS_SCHEMAS_V1 as analytics, TelemetryAnalyticsVisitMetricsV1Schema } from '@happier-dev/plugin-sdk/database';
import { asProtocolZod } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import { WorkflowMetricSeriesResultV1ProtocolSchema } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';

const boundedRows = {
    rowCount: z.number().check(z.int(), z.nonnegative()),
    metricSeries: z.optional(asProtocolZod(WorkflowMetricSeriesResultV1ProtocolSchema)),
    cleanupCode: z.optional(z.literal('database_cleanup_failed')),
};
export const PrivateBrokerDataViewResultSchema = z.strictObject({
    ok: z.literal(true),
    result: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('refusal'), code: z.string(), cleanupCode: boundedRows.cleanupCode }),
        z.strictObject({
            kind: z.literal('database_query'), projection: asProtocolZod(DatabaseStatementResultV1Schema),
            sourceRevision: z.optional(z.number().check(z.int(), z.positive())), ...boundedRows,
        }),
        z.strictObject({ kind: z.literal('analytics_view'), projection: z.union([
            asProtocolZod(analytics.trend.result), asProtocolZod(analytics.breakdown.result),
            asProtocolZod(analytics.retention.result), asProtocolZod(analytics.funnelRead.hostedResult),
            asProtocolZod(TelemetryAnalyticsVisitMetricsV1Schema),
        ]), ...boundedRows }),
    ]),
});
