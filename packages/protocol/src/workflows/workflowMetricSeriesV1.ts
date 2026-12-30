import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '../actions/actionIds.js';
import { formatQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

export const WorkflowMetricPeriodV1Schema = z.strictObject({
  from: z.number().check(z.int(), z.nonnegative()),
  to: z.number().check(z.int(), z.nonnegative()),
}).check(z.refine(period => period.to > period.from, { message: 'A period must end after it starts' }));

export const WorkflowMetricPeriodV1ProtocolSchema = projectZodProtocolSchema(WorkflowMetricPeriodV1Schema);

export const WorkflowMetricGranularityV1Schema = z.union([
  z.enum(['hour', 'day', 'week']), z.number().check(z.int(), z.positive()),
]);
export type WorkflowMetricGranularityV1 = z.infer<typeof WorkflowMetricGranularityV1Schema>;

const CompletePeriodsSchema = z.array(z.strictObject({
  period: WorkflowMetricPeriodV1Schema,
  value: z.number(),
  sampleCount: z.optional(z.number().check(z.int(), z.nonnegative())),
})).check(z.superRefine((periods, context) => {
  for (let index = 1; index < periods.length; index += 1) {
    if (periods[index]!.period.to <= periods[index - 1]!.period.to) context.addIssue({
      code: 'custom', path: [index], message: 'Measured period closing times must be strictly increasing',
    });
  }
}));

/** Values are complete UTC periods; source Action composes its provenance and completeness. */
export const WorkflowMetricSeriesV1Schema = lazyZodSchema(() => z.looseObject({
  periods: CompletePeriodsSchema,
  missingPeriods: z.optional(z.array(WorkflowMetricPeriodV1Schema)),
  incompleteCurrentPeriod: z.optional(WorkflowMetricPeriodV1Schema),
  truncatedTail: z.optional(WorkflowMetricPeriodV1Schema),
  provenance: z.looseObject({ queryRef: StrictJsonValueSchema,
    completeness: z.looseObject({ complete: z.boolean() }) }),
}));
export type WorkflowMetricSeriesV1 = z.infer<typeof WorkflowMetricSeriesV1Schema>;

export function readWorkflowMetricSeriesValueTypeV1(actionId: string, path: readonly (string | number)[]): 'number' | undefined {
  if (path.length === 3 && path[0] === 'periods' && (typeof path[1] === 'number' || path[1] === 'last')
    && path[2] === 'value' && actionId === formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1)) {
    return CompletePeriodsSchema.def.element.shape.value.type;
  }
  return undefined;
}

export const WorkflowMetricSeriesUnavailableReasonV1Schema = z.enum([
  'range_out_of_bounds', 'range_parameters_not_declared', 'period_measure_mapping_required',
  'mapped_columns_missing', 'measure_not_numeric', 'period_start_unaligned', 'series_unavailable',
]);
export const WorkflowMetricSeriesUnavailableV1Schema = lazyZodSchema(() => z.looseObject({
  unavailable: WorkflowMetricSeriesUnavailableReasonV1Schema,
  provenance: z.looseObject({ queryRef: StrictJsonValueSchema,
    completeness: z.optional(z.looseObject({ complete: z.boolean() })) }),
}));
export type WorkflowMetricSeriesUnavailableV1 = z.infer<typeof WorkflowMetricSeriesUnavailableV1Schema>;

/** Project the same result grammar for contributed Actions and their manifests. */
export const WorkflowMetricSeriesResultV1ProtocolSchema = projectZodProtocolSchema(lazyZodSchema(() =>
  z.union([WorkflowMetricSeriesV1Schema, WorkflowMetricSeriesUnavailableV1Schema]),
));
