import { PluginError } from '@happier-dev/plugin-sdk';
import { DatabaseStatsCounterSampleV1Schema, DatabaseTargetV1Schema } from '@happier-dev/plugin-sdk/database';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString,
    projectNativeJsonValueForTransport, type WorkflowReadingV1 } from '@happier-dev/plugin-sdk/protocol';
import { canRetainDatabaseStatsCounterSampleV1, compareDatabaseStatsCountersV1,
    isDatabaseStatsCoverageComparableV1, projectDatabaseStatsCounterSampleV1 } from '@happier-dev/databases';
import type { DatabaseActionProducers } from '../actions.js';
import { statementByKey } from './presentation.js';

import { DATABASE_STATEMENT_MEAN_TIME } from './statementCheckSource.js';

export const StatementMeanTimeInput = defineProtocolObject({
    operation: defineProtocolLiteral('statement.mean_time'),
    target: DatabaseTargetV1Schema,
    statementKey: defineProtocolString({ minLength: 1 }),
    previousSample: DatabaseStatsCounterSampleV1Schema.optional(),
}, { policy: 'closed' });

export async function readDatabaseStatementMeanTime(
    { target, statementKey, previousSample }: ReturnType<typeof StatementMeanTimeInput.parse>,
    context: Parameters<NonNullable<DatabaseActionProducers['executeOperation']>>[1],
    execute: NonNullable<DatabaseActionProducers['executeOperation']>,
): Promise<WorkflowReadingV1> {
    const read = await execute({ operation: 'stats.read', target, request: statementByKey(statementKey) }, context);
    if (!read.ok) throw new PluginError({ code: read.code });
    if (read.operation !== 'stats.read' || read.observation.status !== 'available' || read.observation.group !== 'statements') {
        return { kind: 'unavailable', reason: 'series_unavailable' };
    }
    const sample = projectDatabaseStatsCounterSampleV1(read.observation, [statementKey]);
    const rejectedLook = !read.observation.completeness.complete ? 'truncated_report'
        : !isDatabaseStatsCoverageComparableV1(sample.coverage) ? 'series_unavailable'
        : previousSample && sample.observedAtMs <= previousSample.observedAtMs ? 'comparison_unavailable'
        : undefined;
    if (rejectedLook) {
        const retained = previousSample && canRetainDatabaseStatsCounterSampleV1(previousSample, sample)
            ? { nextSample: projectNativeJsonValueForTransport(previousSample) }
            : {};
        return { kind: 'unavailable', reason: rejectedLook, ...retained };
    }
    const nextSample = projectNativeJsonValueForTransport(sample);
    const comparison = compareDatabaseStatsCountersV1(previousSample, sample);
    if (comparison.status === 'unavailable') {
        const { reason } = comparison;
        return { kind: 'unavailable', reason: reason === 'previous_sample_required' || reason === 'counter_reset'
            || reason === 'comparison_unavailable' ? reason : 'series_unavailable', nextSample };
    }
    const row = comparison.rows[0];
    if (!row || row.meanTimeMs === null) return { kind: 'unavailable', reason: 'no_calls', nextSample };
    const period = { from: comparison.fromMs, to: comparison.toMs };
    const calls = Number(row.calls);
    return {
        kind: 'series', ...DATABASE_STATEMENT_MEAN_TIME, subject: statementKey,
        period, nextSample,
        series: {
            periods: [{ period, value: row.meanTimeMs, ...(Number.isSafeInteger(calls) ? { sampleCount: calls } : {}) }],
            provenance: { queryRef: { statementKey }, completeness: { complete: true } },
        },
    };
}
