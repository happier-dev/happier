import type { AnalyticsViewChartPreviewV1 } from '@happier-dev/database-protocol/v1';
import type { DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { projectDatabaseViewChartRows } from './viewSeries.js';

type ChartInput = Omit<Parameters<typeof projectDatabaseViewChartRows>[0], 'result'> & {
    result: Extract<DatabaseOperationResultV1, { ok: true; operation: 'statement.run' }>;
};

export function projectDatabaseViewChart({ mapping, range, observedAtMs, result }: ChartInput): AnalyticsViewChartPreviewV1 {
    const [statement, other] = result.results.filter(item => item.columns.length > 0);
    if (!statement || other) throw new PluginError({ code: 'analytics_view_invalid_source_result' });
    const points = projectDatabaseViewChartRows({ mapping, range, observedAtMs, result: statement });
    if ('unavailable' in points) {
        throw new PluginError({ code: 'analytics_view_invalid_source_result', details: { reason: points.unavailable } });
    }
    return {
        style: 'line',
        rows: points.rows,
        hasMore: !statement.completeness.complete && result.completeness?.complete !== false,
    };
}
