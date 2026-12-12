import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { WorkflowMetricEvaluationKindV1Schema, workflowMetricAnomalyPolicyShape,
  workflowPercentChangePolicyShape, workflowThresholdPolicyShape } from './workflowMetricAnomalyV1.js';
import { WorkflowMetricSeriesV1Schema, WorkflowMetricSeriesUnavailableReasonV1Schema } from './workflowMetricSeriesV1.js';

const extent = z.strictObject({ from: z.number().check(z.int(), z.nonnegative()), to: z.number().check(z.int(), z.nonnegative()) });
const backtest = {
  viewRef: StrictJsonValueSchema,
  machineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  previewTo: z.number().check(z.int(), z.nonnegative()),
  granularity: z.union([z.enum(['hour', 'day', 'week']), z.number().check(z.int(), z.positive())]),
};

export const WorkflowAnomalyBacktestInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...backtest, ...workflowMetricAnomalyPolicyShape }),
  z.strictObject({ ...backtest, ...workflowPercentChangePolicyShape }),
  z.strictObject({ ...backtest, ...workflowThresholdPolicyShape }),
]));
export type WorkflowAnomalyBacktestInputV1 = z.infer<typeof WorkflowAnomalyBacktestInputV1Schema>;

export const WorkflowAnomalyBacktestResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('available'), previewRange: extent,
    points: z.array(z.strictObject({ period: extent, evaluation: z.strictObject({
      kind: WorkflowMetricEvaluationKindV1Schema,
      score: z.optional(z.union([z.number(), z.literal('infinite')])),
      comparableSamples: z.optional(z.number().check(z.int(), z.nonnegative())),
    }) })),
    source: WorkflowMetricSeriesV1Schema }),
  z.strictObject({ kind: z.literal('unavailable'), reason: WorkflowMetricSeriesUnavailableReasonV1Schema }),
]));
