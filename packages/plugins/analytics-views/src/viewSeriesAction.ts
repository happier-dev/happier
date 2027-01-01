import { AnalyticsViewReadAdmissionV1Schema, SAVED_DATABASE_QUERY_READ_ADMISSION_ACTION_V1, type DatabaseStatementReadSavedQueryInputV1 } from '@happier-dev/database-protocol/v1';
import type { PluginContributionRef } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionsService, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { DatabaseOperationResultV1, DatabaseStatementCostV1 } from '@happier-dev/plugin-sdk/database';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';

import { isDatabaseQueryAnalyticsViewV1, type AnalyticsViewSeriesInputV1, type AnalyticsViewSourceEstimateV1 } from './viewContract.js';
import { projectFailedViewSourceResult, retainViewSourceBillingOperand } from './viewSourceBilling.js';
import { projectAnalyticsViewSeries, type AnalyticsViewSeriesResult } from './viewSeries.js';
import { readProductAnalyticsSeries, readProductAnalyticsSeriesAdmission } from './viewProductAnalytics.js';
import { readPinnedAnalyticsView } from './viewStorage.js';

type SeriesReadContext = Pick<PluginAccountActionContext, 'signal' | 'invokedAtMs' | 'caller'> & {
    services: { actions: Pick<ActionsService, 'execute'> };
};

function viewSavedQueryOperand(
    view: Extract<Awaited<ReturnType<typeof readPinnedAnalyticsView>>, { source: { kind: 'database-query' } }>,
    range: AnalyticsViewSeriesInputV1['range'],
    pricing: AnalyticsViewSeriesInputV1['pricing'],
): DatabaseStatementReadSavedQueryInputV1 {
    return {
        operation: 'statement.run', mode: 'read', savedQuery: view.source.savedQuery, parameters: [...(view.parameters ?? [])],
        range: { ...range, binding: 'if-declared' },
        ...(pricing === undefined ? {} : { pricing }),
    };
}

export async function readAnalyticsViewSeriesAdmission(
    context: SeriesReadContext & Pick<PluginAccountActionContext, 'accountScope'>,
    { viewRef, range }: AnalyticsViewSeriesInputV1,
) {
    const view = await readPinnedAnalyticsView(context, viewRef);
    if (!isDatabaseQueryAnalyticsViewV1(view)) return readProductAnalyticsSeriesAdmission(view, range, context);
    if (!view.presentation.series) return { kind: 'view-only', refusal: 'period_measure_mapping_required' } as const;
    return AnalyticsViewReadAdmissionV1Schema.parse(await context.services.actions.execute(
        SAVED_DATABASE_QUERY_READ_ADMISSION_ACTION_V1, viewSavedQueryOperand(view, range, undefined), { signal: context.signal },
    ));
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
    const view = await readPinnedAnalyticsView(context, viewRef);
    if (!isDatabaseQueryAnalyticsViewV1(view)) {
        if (pricing?.kind === 'estimate') return { kind: 'source-estimate' };
        return readProductAnalyticsSeries(view, input, context);
    }
    const { presentation: { series: mapping }, source: { savedQuery: queryRef } } = view;
    const provenance = { queryRef };
    if (!mapping) return pricing?.kind === 'estimate' ? { kind: 'source-estimate' }
        : { unavailable: 'period_measure_mapping_required', provenance };
    const operand = viewSavedQueryOperand(view, range, pricing);
    let output: unknown;
    try {
        output = await context.services.actions.execute(runStatement, operand, { signal: context.signal });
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
