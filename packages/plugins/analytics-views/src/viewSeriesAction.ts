import type { DatabaseStatementReadSavedQueryInputV1 } from '@happier-dev/database-protocol/v1';
import type { PluginContributionRef } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionsService, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { DatabaseOperationResultV1, DatabaseStatementCostV1 } from '@happier-dev/plugin-sdk/database';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';

import { isDatabaseQueryAnalyticsViewV1, type AnalyticsViewSeriesInputV1, type AnalyticsViewSourceEstimateV1 } from './viewContract.js';
import { projectFailedViewSourceResult, retainViewSourceBillingOperand } from './viewSourceBilling.js';
import { projectAnalyticsViewSeries, type AnalyticsViewSeriesResult } from './viewSeries.js';
import { readProductAnalyticsSeries } from './viewProductAnalytics.js';
import { readAnalyticsView } from './viewStorage.js';

type SeriesReadContext = Pick<PluginAccountActionContext, 'signal' | 'invokedAtMs' | 'caller'> & {
    services: { actions: Pick<ActionsService, 'execute'> };
};

export async function readAnalyticsViewSeriesDefinition(
    context: SeriesReadContext, viewRef: AnalyticsViewSeriesInputV1['viewRef'],
) {
    const view = await readAnalyticsView(context, viewRef.artifactId);
    if (!pluginJsonValuesEqual(view.revision, viewRef.revision)) {
        throw new PluginError({ code: 'version_mismatch' });
    }
    return view;
}

export async function readAnalyticsViewSeries(
    context: SeriesReadContext,
    input: AnalyticsViewSeriesInputV1,
    runStatement: PluginContributionRef,
): Promise<AnalyticsViewSourceEstimateV1 | (AnalyticsViewSeriesResult & Readonly<{
    sourceCost?: DatabaseStatementCostV1;
    sourceBillingOperand?: DatabaseStatementReadSavedQueryInputV1;
}>)> {
    const { viewRef, range, pricing } = input;
    const view = await readAnalyticsViewSeriesDefinition(context, viewRef);
    if (!isDatabaseQueryAnalyticsViewV1(view)) {
        if (pricing?.kind === 'estimate') return { kind: 'source-estimate' };
        return readProductAnalyticsSeries(view, input, context);
    }
    const { parameters, presentation: { series: mapping }, source: { savedQuery: queryRef } } = view;
    const provenance = { queryRef };
    if (!mapping) return pricing?.kind === 'estimate' ? { kind: 'source-estimate' }
        : { unavailable: 'period_measure_mapping_required', provenance };
    let operand: DatabaseStatementReadSavedQueryInputV1 = {
        operation: 'statement.run', mode: 'read', savedQuery: queryRef, parameters: [...(parameters ?? [])], range,
        ...(pricing === undefined ? {} : { pricing }),
    };
    const read = () => context.services.actions.execute(runStatement, operand, { signal: context.signal });
    let output: unknown;
    try {
        output = await read().catch((error: unknown) => {
            if (!isPluginError(error) || error.code !== 'range_parameters_not_declared') throw error;
            // The query has no `from` and `to` to fill in: it runs as saved, and the projection keeps the range's periods.
            const { range: _range, ...saved } = operand;
            operand = saved;
            return read();
        });
    } catch (error) {
        if (isPluginError(error) && pricing?.kind !== 'estimate') {
            if (error.code === 'range_out_of_bounds') {
                return { unavailable: error.code, provenance };
            }
            if (error.code === 'database_saved_query_parameter_missing') {
                return { unavailable: 'series_unavailable', provenance };
            }
        }
        throw error;
    }
    if (isPluginActionApprovalRequestCreated(output)) {
        throw new PluginError({ code: 'analytics_view_source_approval_required', details: output });
    }
    const statement = output as DatabaseOperationResultV1;
    if (!statement.ok) {
        throw new PluginError({ code: statement.code, details: projectFailedViewSourceResult(statement, context.caller, operand) });
    }
    if (statement.operation !== 'statement.run') throw new PluginError({ code: 'analytics_view_invalid_source_result' });
    if (pricing?.kind === 'estimate') return { kind: 'source-estimate', ...(statement.cost === undefined ? {} : { cost: statement.cost }) };
    const sourceCost = statement.cost === undefined ? {} : { sourceCost: statement.cost,
        ...retainViewSourceBillingOperand(context.caller, statement.cost, operand) };
    const [result, other] = statement.results;
    if (!result || other) {
        const { completeness } = statement;
        return {
            unavailable: 'series_unavailable', ...sourceCost,
            provenance: { ...provenance, ...(completeness === undefined ? {} : { completeness }) },
        };
    }
    const completeness = result.completeness.complete && statement.completeness?.complete === false
        ? statement.completeness : result.completeness;
    const series = projectAnalyticsViewSeries({ queryRef, range, mapping, observedAtMs: context.invokedAtMs,
        result: { ...result, completeness } });
    return Object.assign(series, sourceCost);
}
