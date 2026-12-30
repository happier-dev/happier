import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '../actions/actionIds.js';
import type { ActionExecuteResult } from '../actions/actionExecutionResult.js';
import type { ActionInvokeInput } from '../actions/actionInvokeInput.js';
import { backtestMetricAnomaly, deriveMetricSeriesRange, WorkflowMetricEvaluationKindV1Schema, workflowMetricAnomalyPolicyShape,
  workflowPercentChangePolicyShape, workflowThresholdPolicyShape, isWorkflowMetricSevereThresholdStricter,
  readWorkflowMetricAlertSeries, usesOrderedWorkflowMetricAlert } from './workflowMetricAnomalyV1.js';
import { WorkflowMetricGranularityV1Schema, WorkflowMetricSeriesV1Schema, WorkflowMetricSeriesUnavailableV1Schema } from './workflowMetricSeriesV1.js';
import { prepareWorkflowReadingInvocationV1, resolveWorkflowReadingV1, WorkflowReadingBindingV1Schema,
  WorkflowReadingMetadataV1Schema, WorkflowReadingUnavailableReasonV1Schema, WorkflowReadingV1Schema } from './workflowReadingV1.js';
import type { WorkflowSeriesCondition } from './workflowReferenceV1.js';

export function workflowSeriesConditionBacktestPolicy(condition: WorkflowSeriesCondition) {
  const { series: _series, cooldownMs: _cooldown, ...policy } = condition;
  if (policy.kind !== 'anomaly') return policy;
  const { kind: _kind, ...anomalyPolicy } = policy;
  return anomalyPolicy;
}

const extent = z.strictObject({ from: z.number().check(z.int(), z.nonnegative()), to: z.number().check(z.int(), z.nonnegative()) });
const common = {
  machineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  previewTo: z.number().check(z.int(), z.nonnegative()),
};
const analytics = {
  ...common, viewRef: StrictJsonValueSchema,
  granularity: WorkflowMetricGranularityV1Schema,
};
const selected = { ...common, source: WorkflowReadingBindingV1Schema };

export const WorkflowAnomalyBacktestInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...analytics, ...workflowMetricAnomalyPolicyShape }),
  z.strictObject({ ...analytics, ...workflowPercentChangePolicyShape }),
  z.strictObject({ ...analytics, ...workflowThresholdPolicyShape }).check(
    z.refine(isWorkflowMetricSevereThresholdStricter, { path: ['severeThreshold'], message: 'The second limit must be stricter' }),
  ),
  z.strictObject({ ...selected, ...workflowMetricAnomalyPolicyShape }),
  z.strictObject({ ...selected, ...workflowPercentChangePolicyShape }),
  z.strictObject({ ...selected, ...workflowThresholdPolicyShape }).check(
    z.refine(isWorkflowMetricSevereThresholdStricter, { path: ['severeThreshold'], message: 'The second limit must be stricter' }),
  ),
]));
export type WorkflowAnomalyBacktestInputV1 = z.infer<typeof WorkflowAnomalyBacktestInputV1Schema>;

export const WorkflowAnomalyBacktestResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('available'), previewRange: extent,
    points: z.array(z.strictObject({ period: extent,
      notice: z.optional(z.enum(['breach', 'severe', 'recovery'])), evaluation: z.strictObject({
      kind: WorkflowMetricEvaluationKindV1Schema,
      score: z.optional(z.union([z.number(), z.literal('infinite')])),
      comparableSamples: z.optional(z.number().check(z.int(), z.nonnegative())),
      severe: z.optional(z.literal(true)),
    }) })),
    source: WorkflowMetricSeriesV1Schema, reading: z.optional(WorkflowReadingMetadataV1Schema) }),
  z.strictObject({ kind: z.literal('unavailable'), reason: WorkflowReadingUnavailableReasonV1Schema }),
]));

export async function executeWorkflowAnomalyBacktestV1(
  input: WorkflowAnomalyBacktestInputV1,
  invoke: (invocation: ActionInvokeInput) => Promise<ActionExecuteResult>,
): Promise<ActionExecuteResult> {
  const unavailable = (reason: z.infer<typeof WorkflowReadingUnavailableReasonV1Schema>) =>
    ({ ok: true, result: { kind: 'unavailable', reason } } as const);
  const previewRange = { from: input.previewTo - 30 * 86_400_000, to: input.previewTo };
  const range = deriveMetricSeriesRange(input.previewTo,
    'source' in input ? input.source.granularity : input.granularity, input.seasonality);
  let invocation: ActionInvokeInput;
  if ('source' in input) {
    const { source } = input;
    if (!('rangeInput' in source)) return unavailable('previous_sample_required');
    invocation = prepareWorkflowReadingInvocationV1(source, range);
  } else {
    invocation = { action: WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1, input: { viewRef: input.viewRef, range } };
  }
  const response = await invoke(invocation);
  if (!response.ok) return response;

  const invalid = { ok: false, errorCode: 'invalid_action_result', error: 'invalid_action_result' } as const;
  if ('source' in input) {
    const parsed = WorkflowReadingV1Schema.safeParse(response.result);
    if (!parsed.success) return invalid;
    const reading = resolveWorkflowReadingV1(parsed.data, input.source, range);
    if (reading.kind === 'unavailable') return unavailable(reading.reason);
    if (reading.kind !== 'series') return unavailable('series_unavailable');
    const { measure, unit, period, subject, series } = reading;
    return { ok: true, result: backtest(series, { measure, unit, period, subject }) };
  }
  const refusal = WorkflowMetricSeriesUnavailableV1Schema.safeParse(response.result);
  if (refusal.success) return unavailable(refusal.data.unavailable);
  const series = WorkflowMetricSeriesV1Schema.safeParse(response.result);
  return series.success ? { ok: true, result: backtest(series.data) } : invalid;

  function backtest(
    series: z.infer<typeof WorkflowMetricSeriesV1Schema>,
    reading?: z.infer<typeof WorkflowReadingMetadataV1Schema>,
  ): z.infer<typeof WorkflowAnomalyBacktestResultV1Schema> {
    if (usesOrderedWorkflowMetricAlert(input)) {
      const points = readWorkflowMetricAlertSeries({
        series, condition: { ...input, cooldownMs: 0 }, prior: null, now: input.previewTo, previewRange,
      }).map(({ period, evaluation, decision }) => ({
        period, evaluation,
        ...(decision.kind === 'deliver' ? { notice: evaluation.severe ? 'severe' as const : 'breach' as const }
          : decision.kind === 'deliverRecovery' ? { notice: 'recovery' as const } : {}),
      }));
      return { kind: 'available', previewRange, points, source: series, ...(reading ? { reading } : {}) };
    }
    const points = backtestMetricAnomaly(series.periods, input, previewRange).map(point => ({
      ...point,
      evaluation: !series.provenance.completeness.complete
        || (series.truncatedTail && series.truncatedTail.from < point.period.to)
        ? { kind: 'incomplete' as const } : point.evaluation,
    }));
    return { kind: 'available', previewRange, points, source: series, ...(reading ? { reading } : {}) };
  }
}
