import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { NotificationChannelsNotReachedV1Schema, type NotificationsNotifyMeInputV1 } from '../account/notifications/notifyMeV1.js';
import { HealthCheckAlertChannelV1Schema } from '../deployments/healthCheckSourceV1.js';
import { PluginDeclarativeDataFieldV1Schema } from '../plugins/contributions/ui/declarativeDataV1.js';
import { WidgetInstanceRefV1Schema } from '../widgets/widgetInstanceV1.js';

export { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '../actions/actionIds.js';

export const ReportsBoardDigestDeliveryInputV1Schema = lazyZodSchema(() => z.strictObject({
  boardId: z.string().check(z.trim(), z.minLength(1)),
  /** Standalone callers address the same Machine that a Workflow chooses for its Run. */
  machineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  channels: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
  channelDestinations: z.optional(z.array(HealthCheckAlertChannelV1Schema)),
  /** The text sent with the report. Omitted or blank sends `boardDigestDefaultMessageV1`. */
  message: z.optional(z.string()),
  /** Omission captures the Board's available Widgets. An explicit selection uses Board instance ids. */
  widgets: z.optional(z.array(z.strictObject({
    widgetId: WidgetInstanceRefV1Schema.shape.instanceId,
    excludeFields: z.optional(z.array(PluginDeclarativeDataFieldV1Schema.shape.path)),
  }))),
  /** Attaches the report as a PDF file too. */
  attachPdf: z.optional(z.boolean()),
  /** An E2EE digest needs this consent before its frozen content crosses to Home for rendering. */
  discloseSnapshotToHomeForRender: z.optional(z.boolean()),
  /** Retained Workflow admission for the exact resource launch operands. */
  admittedSources: z.optional(z.array(z.strictObject({
    slot: z.string().check(z.minLength(1)), input: z.record(z.string(), StrictJsonValueSchema),
    pricing: z.record(z.string(), StrictJsonValueSchema),
  }))),
}).check(z.superRefine((input, context) => {
  if (input.channels && new Set(input.channels).size !== input.channels.length) {
    context.addIssue({ code: 'custom', path: ['channels'], message: 'Channel ids must be unique' });
  }
  if (input.widgets && new Set(input.widgets.map((widget) => widget.widgetId)).size !== input.widgets.length) {
    context.addIssue({ code: 'custom', path: ['widgets'], message: 'Widget ids must be unique' });
  }
})));
export const ReportsBoardDigestInputV1Schema = lazyZodSchema(() => z.safeExtend(ReportsBoardDigestDeliveryInputV1Schema, {
  pricing: z.optional(z.strictObject({ kind: z.literal('estimate') })),
}));
export type ReportsBoardDigestInputV1 = z.infer<typeof ReportsBoardDigestInputV1Schema>;

/** What a digest says when no message was written: the sender's fallback and the sheet's placeholder. */
export function boardDigestDefaultMessageV1(boardName: string): string {
  return `${boardName} digest is ready.`;
}

export const ReportsBoardDigestResultV1Schema = lazyZodSchema(() => z.strictObject({
  artifactId: z.string().check(z.trim(), z.minLength(1)),
  attemptedChannels: z.number().check(z.int(), z.nonnegative()),
  deliveredChannels: z.number().check(z.int(), z.nonnegative()),
  notReached: z.optional(NotificationChannelsNotReachedV1Schema),
  /** Chosen widgets the report shows as unavailable. Left out when every one was read. */
  unavailableWidgets: z.optional(z.number().check(z.int(), z.positive())),
}));
export type ReportsBoardDigestResultV1 = z.infer<typeof ReportsBoardDigestResultV1Schema>;

export const ReportsBoardDigestEstimateResultV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('estimate'),
  estimate: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('amount'), amountUsd: z.number().check(z.nonnegative()) }),
    z.strictObject({ kind: z.literal('upper_bound'), amountUsd: z.number().check(z.nonnegative()) }),
    z.strictObject({ kind: z.literal('free') }),
    z.strictObject({ kind: z.literal('unavailable') }),
  ]),
}));
export type ReportsBoardDigestEstimateResultV1 = z.infer<typeof ReportsBoardDigestEstimateResultV1Schema>;

/** Internal quote for the exact source operands used by unattended spending admission. */
export const ReportsBoardDigestSourceEstimatesV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('board-source-estimates'),
  sources: z.array(z.strictObject({ slot: z.string().check(z.minLength(1)),
    input: z.record(z.string(), StrictJsonValueSchema), cost: z.optional(z.record(z.string(), StrictJsonValueSchema)) })),
}));
export type ReportsBoardDigestSourceEstimatesV1 = z.infer<typeof ReportsBoardDigestSourceEstimatesV1Schema>;

/** Capture owns the immutable Artifact; notification owns delivery. */
export type ReportsBoardDigestPreparedV1 = Readonly<{
  artifactId: string;
  unavailableWidgets?: ReportsBoardDigestResultV1['unavailableWidgets'];
  notification: NotificationsNotifyMeInputV1;
}>;
