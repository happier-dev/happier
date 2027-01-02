import { DiscussionAddressV1Schema } from '../discussions/references.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { asProtocolZod, projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { PluginLocalizedStringV2Schema } from '../plugins/contributions/publicTypes.js';
import { WorkflowMetricGranularityV1Schema, WorkflowMetricPeriodV1Schema, WorkflowMetricSeriesV1Schema,
  WorkflowMetricSeriesUnavailableReasonV1Schema } from './workflowMetricSeriesV1.js';
import { WorkflowMetricNoticeCurveV1Schema } from './workflowMetricAnomalyV1.js';
import { WorkflowAcceptedInvocationAddressV1Schema } from './workflowIdsV1.js';

const name = z.string().check(z.minLength(1));
const measurement = { measure: name, unit: name, subject: name };
export const WorkflowReadingBasisV1Schema = lazyZodSchema(() => z.strictObject(measurement));
export type WorkflowReadingBasisV1 = z.infer<typeof WorkflowReadingBasisV1Schema>;

const qualifiedReadingFields = {
  measure: measurement.measure,
  unit: measurement.unit,
  granularity: WorkflowMetricGranularityV1Schema,
};
const readingRange = { rangeInput: name };
const readingSample = { previousSampleInput: name };
const readingInputs = z.record(z.string(), StrictJsonValueSchema);

const bindingFields = () => ({
  action: asProtocolZod(PluginContributionIdentityV1Schema),
  inputs: readingInputs,
  ...qualifiedReadingFields,
  subject: measurement.subject,
});

/** A source which can read an explicit historical range. */
export const WorkflowRangedReadingBindingV1Schema = lazyZodSchema(() => z.strictObject({
  ...bindingFields(), ...readingRange,
}).check(z.refine(binding => !Object.hasOwn(binding.inputs, binding.rangeInput),
  { path: ['rangeInput'], message: 'A requested range must have its own Action input' })));
type WorkflowRangedReadingBindingV1 = z.infer<typeof WorkflowRangedReadingBindingV1Schema>;

/** Saved source operands which can be replayed for each look. */
export const WorkflowReadingBindingV1Schema = lazyZodSchema(() => z.union([
  WorkflowRangedReadingBindingV1Schema,
  z.strictObject({ ...bindingFields(), ...readingSample })
    .check(z.refine(binding => !Object.hasOwn(binding.inputs, binding.previousSampleInput), {
      path: ['previousSampleInput'], message: 'The previous sample comes from Workflow history',
    })),
]));
export type WorkflowReadingBindingV1 = z.infer<typeof WorkflowReadingBindingV1Schema>;

/** How an existing Action's selected arguments become a check source. */
export const WorkflowReadingDeclarationV1Schema = lazyZodSchema(() => {
  const shape = {
    /** What a person watches, where the numbers to check are listed. Display only; without it the Action's title is shown. */
    title: z.optional(PluginLocalizedStringV2Schema),
    ...qualifiedReadingFields,
    subjectInput: name,
    fixedInputs: z.optional(readingInputs),
  };
  return z.union([
    z.strictObject({ ...shape, ...readingRange }),
    z.strictObject({ ...shape, ...readingSample }),
  ]);
});
export type WorkflowReadingDeclarationV1 = z.infer<typeof WorkflowReadingDeclarationV1Schema>;

export function bindWorkflowReadingV1(
  action: WorkflowReadingBindingV1['action'],
  declaration: WorkflowReadingDeclarationV1,
  selectedInputs: WorkflowReadingBindingV1['inputs'],
): WorkflowReadingBindingV1 | undefined {
  const { title: _title, subjectInput, fixedInputs, ...reading } = declaration;
  const inputs = { ...selectedInputs, ...fixedInputs };
  const binding = WorkflowReadingBindingV1Schema.safeParse({ ...reading, action, inputs, subject: inputs[subjectInput] });
  return binding.success ? binding.data : undefined;
}

const readingMetadata = { ...measurement, period: WorkflowMetricPeriodV1Schema };
export const WorkflowReadingMetadataV1Schema = lazyZodSchema(() => z.strictObject(readingMetadata));

export const WorkflowReadingUnavailableReasonV1Schema = lazyZodSchema(() => z.union([
  WorkflowMetricSeriesUnavailableReasonV1Schema,
  z.enum(['unit_changed', 'measure_changed', 'subject_changed', 'estimate', 'missing_report',
    'malformed_report', 'truncated_report', 'command_failed', 'revision_unavailable', 'report_unreadable',
    'previous_sample_required', 'comparison_unavailable', 'counter_reset', 'no_calls']),
]));

const sampleCount = z.number().check(z.int(), z.nonnegative());
const reportedContext = {
  workload: z.optional(name),
  harness: z.optional(name),
  fixtures: z.optional(name),
  samples: z.optional(z.strictObject({ observed: sampleCount, expected: sampleCount })
    .check(z.refine(samples => samples.observed <= samples.expected))),
};

/** A producer reports its measurement. The containing invocation owns custody and execution facts. */
const nextLook = { nextSample: z.optional(StrictJsonValueSchema) };

export const WorkflowReadingV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('value'), ...readingMetadata, ...reportedContext, value: z.number(),
    caseValues: z.optional(z.record(name, z.number())), coverage: z.enum(['complete', 'partial']) }),
  z.strictObject({ kind: z.literal('series'), ...readingMetadata, ...reportedContext, ...nextLook, series: WorkflowMetricSeriesV1Schema }),
  z.strictObject({ kind: z.literal('unavailable'), reason: WorkflowReadingUnavailableReasonV1Schema, ...nextLook }),
]));
export type WorkflowReadingV1 = z.infer<typeof WorkflowReadingV1Schema>;
export const WorkflowReadingV1ProtocolSchema = projectZodProtocolSchema(WorkflowReadingV1Schema);

const revisionReadingSource = z.strictObject({
  invocation: WorkflowAcceptedInvocationAddressV1Schema,
  revision: z.optional(name),
  environment: name,
  runner: name,
});

export const WorkflowRevisionAddressedReadingV1Schema = lazyZodSchema(() => z.strictObject({
  reading: WorkflowReadingV1Schema,
  source: revisionReadingSource,
}));
export type WorkflowRevisionAddressedReadingV1 = z.infer<typeof WorkflowRevisionAddressedReadingV1Schema>;

/** The Workflow host attaches these facts from the invocation which actually ran. */
export const WorkflowAddressedReadingV1Schema = lazyZodSchema(() => z.extend(WorkflowRevisionAddressedReadingV1Schema, {
  source: z.union([revisionReadingSource, z.strictObject({
    kind: z.literal('catalog'),
    invocation: WorkflowAcceptedInvocationAddressV1Schema,
    action: asProtocolZod(PluginContributionIdentityV1Schema),
  })]),
}));
export type WorkflowAddressedReadingV1 = z.infer<typeof WorkflowAddressedReadingV1Schema>;

export function prepareWorkflowReadingInvocationV1(
  binding: WorkflowRangedReadingBindingV1,
  range: z.infer<typeof WorkflowMetricPeriodV1Schema>,
) {
  return {
    action: binding.action,
    input: { ...binding.inputs, [binding.rangeInput]: range },
    requiredReadOnly: true as const,
  };
}

export function resolveWorkflowReadingV1(
  reading: WorkflowReadingV1,
  binding: WorkflowReadingBasisV1,
  range?: z.infer<typeof WorkflowMetricPeriodV1Schema>,
): WorkflowReadingV1 {
  if (reading.kind === 'unavailable') return reading;
  if (reading.measure !== binding.measure) return { kind: 'unavailable', reason: 'measure_changed' };
  if (reading.unit !== binding.unit) return { kind: 'unavailable', reason: 'unit_changed' };
  if (reading.subject !== binding.subject) return { kind: 'unavailable', reason: 'subject_changed' };
  if (range && (reading.period.from !== range.from || reading.period.to !== range.to))
    return { kind: 'unavailable', reason: 'range_out_of_bounds' };
  return reading;
}

const publicCheckReading = {
  at: z.number().check(z.int(), z.nonnegative()),
  period: z.optional(WorkflowMetricPeriodV1Schema),
  outcome: z.enum(['good', 'crossed', 'failed']),
  told: z.optional(z.boolean()),
};
export const WorkflowPublicCheckReadingV1Schema = lazyZodSchema(() => z.strictObject(publicCheckReading));
export type WorkflowPublicCheckReadingV1 = z.infer<typeof WorkflowPublicCheckReadingV1Schema>;

const WorkflowCheckToldNoticeV1Schema = lazyZodSchema(() => z.strictObject({
  title: name,
  body: z.optional(z.string()),
  curve: z.optional(WorkflowMetricNoticeCurveV1Schema),
}));
export type WorkflowCheckToldNoticeV1 = z.infer<typeof WorkflowCheckToldNoticeV1Schema>;

/** One settled view of a check, scoped to the Run that performed the look. */
export const WorkflowCheckReadingV1Schema = lazyZodSchema(() => z.strictObject({
  ...publicCheckReading,
  /** A retained Inbox write, redacted to true where only public facts are visible. */
  told: z.optional(z.union([z.boolean(), WorkflowCheckToldNoticeV1Schema])),
  value: z.optional(z.number()),
  limits: z.optional(z.array(z.number())),
  reason: z.optional(name),
}).check(z.superRefine((reading, context) => {
  if ((reading.value === undefined) !== (reading.limits === undefined)) {
    context.addIssue({ code: 'custom', path: ['limits'], message: 'A measured value carries its compared limits' });
  }
  if (reading.outcome === 'failed' && reading.value !== undefined) {
    context.addIssue({ code: 'custom', path: ['value'], message: 'A failed check has no value' });
  }
  if (reading.outcome !== 'failed' && reading.reason !== undefined) {
    context.addIssue({ code: 'custom', path: ['reason'], message: 'A failure reason belongs to a failed check' });
  }
})));
export type WorkflowCheckReadingV1 = z.infer<typeof WorkflowCheckReadingV1Schema>;

/** A source selects scalar display fields. Null answered means the source could not establish the answer state. */
export const WorkflowListReadingRowV1Schema = lazyZodSchema(() => z.strictObject({
  id: name,
  fields: z.record(name, z.union([z.string(), z.number(), z.boolean(), z.null()])),
  answered: z.nullable(z.boolean()),
}));
export type WorkflowListReadingRowV1 = z.infer<typeof WorkflowListReadingRowV1Schema>;

export const WorkflowListReadingV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('list'),
  /** Stable identity of the selected list, including any membership filters. */
  subject: name,
  /** Whether an omitted row is known to be absent from the selected list. */
  complete: z.boolean(),
  rows: z.array(WorkflowListReadingRowV1Schema).check(z.refine(
    rows => new Set(rows.map(row => row.id)).size === rows.length,
    { message: 'A list reading has one entry per row id' },
  )),
}));
export type WorkflowListReadingV1 = z.infer<typeof WorkflowListReadingV1Schema>;

export const WorkflowAddressedListReadingV1Schema = lazyZodSchema(() => z.strictObject({
  reading: WorkflowListReadingV1Schema,
  source: z.strictObject({
    kind: z.literal('discussion'),
    invocation: WorkflowAcceptedInvocationAddressV1Schema,
    discussion: DiscussionAddressV1Schema,
  }),
}));
export type WorkflowAddressedListReadingV1 = z.infer<typeof WorkflowAddressedListReadingV1Schema>;

export type WorkflowListComparisonV1 =
  | Readonly<{ kind: 'incomparable'; reason: 'subject_changed' }>
  | Readonly<{
    kind: 'compared';
    newRows: readonly WorkflowListReadingRowV1[];
    goneRows: readonly WorkflowListReadingRowV1[];
    newUnansweredRows: readonly WorkflowListReadingRowV1[];
  }>;

export function compareWorkflowListReadingsV1(
  prior: WorkflowAddressedListReadingV1,
  current: WorkflowAddressedListReadingV1,
): WorkflowListComparisonV1 {
  if (prior.reading.subject !== current.reading.subject || prior.source.discussion.serverId !== current.source.discussion.serverId
    || prior.source.discussion.discussionId !== current.source.discussion.discussionId) {
    return { kind: 'incomparable', reason: 'subject_changed' };
  }

  const added = (before: WorkflowListReadingV1, after: WorkflowListReadingV1) => {
    if (!before.complete) return [];
    const known = new Set(before.rows.map(row => row.id));
    return after.rows.filter(row => !known.has(row.id));
  };
  const newRows = added(prior.reading, current.reading);
  return {
    kind: 'compared',
    newRows,
    goneRows: added(current.reading, prior.reading),
    newUnansweredRows: newRows.filter(row => row.answered === false),
  };
}
