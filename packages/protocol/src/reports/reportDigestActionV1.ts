import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import type { NotificationsNotifyMeInputV1 } from '../account/notifications/notifyMeV1.js';
import { HealthCheckAlertChannelV1Schema } from '../deployments/healthCheckSourceV1.js';

export const REPORTS_BOARD_DIGEST_ACTION_ID_V1 = 'reports.board.digest' as const;

export const ReportsBoardDigestInputV1Schema = lazyZodSchema(() => z.strictObject({
  boardId: z.string().check(z.trim(), z.minLength(1)),
  /** Standalone callers address the same Machine that a Workflow chooses for its Run. */
  machineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  channels: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
  channelDestinations: z.optional(z.array(HealthCheckAlertChannelV1Schema)),
  /** An E2EE digest needs this consent before its frozen content crosses to Home for rendering. */
  discloseSnapshotToHomeForRender: z.optional(z.boolean()),
}).check(z.superRefine((input, context) => {
  if (input.channels && new Set(input.channels).size !== input.channels.length) {
    context.addIssue({ code: 'custom', path: ['channels'], message: 'Channel ids must be unique' });
  }
})));
export type ReportsBoardDigestInputV1 = z.infer<typeof ReportsBoardDigestInputV1Schema>;

export const ReportsBoardDigestResultV1Schema = lazyZodSchema(() => z.strictObject({
  artifactId: z.string().check(z.trim(), z.minLength(1)),
  attemptedChannels: z.number().check(z.int(), z.nonnegative()),
  deliveredChannels: z.number().check(z.int(), z.nonnegative()),
}));
export type ReportsBoardDigestResultV1 = z.infer<typeof ReportsBoardDigestResultV1Schema>;

/** Internal Action-executor handoff: capture owns the immutable Artifact; notification owns delivery. */
export type ReportsBoardDigestPreparedV1 = Readonly<{
  artifactId: string;
  notification: NotificationsNotifyMeInputV1;
}>;
