import type { AnalyticsViewChartPreviewV1 } from '@happier-dev/database-protocol/v1';
import type { DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';

import { projectDatabaseViewChartRows } from './viewSeries.js';

type ChartInput = Omit<Parameters<typeof projectDatabaseViewChartRows>[0], 'result'> & {
    result: Extract<DatabaseOperationResultV1, { ok: true; operation: 'statement.run' }>;
};

export function projectDatabaseViewChart({ mapping, range, observedAtMs, result }: ChartInput) {
    const [statement, other] = result.results.filter(item => item.columns.length > 0);
    if (!statement || other) return { chartUnavailable: 'invalid_statement_count' as const };
    const points = projectDatabaseViewChartRows({ mapping, range, observedAtMs, result: statement });
    if ('unavailable' in points) return { chartUnavailable: points.unavailable };
    return { ...(!statement.completeness.complete ? {
        statementCompleteness: { complete: false as const, reason: statement.completeness.reason },
    } : {}), chart: {
        style: 'line',
        rows: points.rows,
        hasMore: !statement.completeness.complete && result.completeness?.complete !== false,
    } satisfies AnalyticsViewChartPreviewV1 };
}
