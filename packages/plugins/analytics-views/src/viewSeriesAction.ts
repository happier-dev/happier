import {
    type DatabaseStatementReadSavedQueryInputV1,
    type SavedDatabaseQueryReadResultV1,
} from '@happier-dev/database-protocol/v1';
import type { PluginContributionRef, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { DatabaseOperationResultV1Schema, type DatabaseValueV1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';

import type { AnalyticsViewSeriesInputV1, SavedAnalyticsViewV1 } from './viewContract.js';
import { projectAnalyticsViewSeries, type AnalyticsViewSeriesResult } from './viewSeries.js';
import { readAnalyticsView, readAnalyticsViewSourceDefinition } from './viewStorage.js';

type Range = AnalyticsViewSeriesInputV1['range'];
type ParameterDefinitions = SavedDatabaseQueryReadResultV1['parameters'];

function rangeParameter(defaultValue: DatabaseValueV1 | undefined, instant: number): DatabaseValueV1 | undefined {
    if (defaultValue?.type === 'integer') return { type: 'integer', value: String(instant) };
    if (defaultValue?.type === 'temporal') {
        return { type: 'temporal', nativeType: defaultValue.nativeType, value: new Date(instant).toISOString() };
    }
    return undefined;
}

function bindRangeParameters(definitions: ParameterDefinitions, range: Range, values: SavedAnalyticsViewV1['parameters']) {
    const from = definitions.filter(parameter => parameter.name === 'from');
    const to = definitions.filter(parameter => parameter.name === 'to');
    const start = rangeParameter(from[0]?.defaultValue, range.from);
    const end = rangeParameter(to[0]?.defaultValue, range.to);
    if (from.length !== 1 || to.length !== 1 || !start || !end) {
        return { unavailable: 'range_parameters_not_declared' } as const;
    }
    const parameters = definitions.map(({ name, defaultValue }, index) => {
        if (name === 'from') return start;
        if (name === 'to') return end;
        return values?.[index] ?? defaultValue;
    });
    if (parameters.some(value => value === undefined)) return { unavailable: 'series_unavailable' } as const;
    return { parameters: parameters.filter(value => value !== undefined) };
}

export async function readAnalyticsViewSeries(
    context: PluginInvocationContext,
    { viewRef, range }: AnalyticsViewSeriesInputV1,
    queryReadAction: PluginContributionRef,
    runStatement: PluginContributionRef,
): Promise<AnalyticsViewSeriesResult> {
    const view = await readAnalyticsView(context, viewRef.artifactId);
    if (!pluginJsonValuesEqual(view.revision, viewRef.revision)) {
        throw new PluginError({ code: 'version_mismatch' });
    }
    const queryRef = view.source.savedQuery;
    const provenance = { queryRef };
    const mapping = view.presentation.series;
    if (!mapping) return { unavailable: 'period_measure_mapping_required', provenance } as const;
    if (range.from >= range.to || !Number.isFinite(new Date(range.to).getTime())) {
        return { unavailable: 'range_out_of_bounds', provenance } as const;
    }

    const definition = await readAnalyticsViewSourceDefinition(context, queryReadAction, queryRef);
    if (isPluginActionApprovalRequestCreated(definition)) {
        throw new PluginError({ code: 'analytics_view_source_approval_required', details: definition });
    }
    const bound = bindRangeParameters(definition.parameters, range, view.parameters);
    if (bound.unavailable) return { unavailable: bound.unavailable, provenance };
    const operand: DatabaseStatementReadSavedQueryInputV1 = {
        operation: 'statement.run', mode: 'read', savedQuery: queryRef, parameters: bound.parameters,
    };
    const output = await context.services.actions.execute(runStatement, operand, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(output)) {
        throw new PluginError({ code: 'analytics_view_source_approval_required', details: output });
    }
    const statement = DatabaseOperationResultV1Schema.parse(output);
    if (!statement.ok) throw new PluginError({ code: statement.code, details: statement });
    if (statement.operation !== 'statement.run') throw new PluginError({ code: 'analytics_view_invalid_source_result' });
    const [result, other] = statement.results;
    if (!result || other) {
        const { completeness } = statement;
        return {
            unavailable: 'series_unavailable',
            provenance: { ...provenance, ...(completeness === undefined ? {} : { completeness }) },
        };
    }
    const completeness = result.completeness.complete && statement.completeness?.complete === false
        ? statement.completeness : result.completeness;
    return projectAnalyticsViewSeries({ queryRef, range, mapping, observedAtMs: context.invokedAtMs, result: { ...result, completeness } });
}
