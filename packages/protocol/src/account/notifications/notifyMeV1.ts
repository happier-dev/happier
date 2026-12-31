import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { readCanonicalPaddedBase64DecodedLength } from '../../crypto/base64.js';
import { AccountNoticeAllowTaskWorkV1Schema } from '../../activity/accountNoticeRecoveryV1.js';
import { HealthCheckAlertChannelV1Schema } from '../../deployments/healthCheckSourceV1.js';

/** Explicit private Inbox route for `notifications.notify_me`. */
export const BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID = 'builtin:inbox';

const notifyMeDataViewFields = {
  artifactId: z.string().check(z.minLength(1)),
  revision: z.number().check(z.int(), z.positive()),
};
export const NotificationsNotifyMeDataViewV1Schema = lazyZodSchema(() => z.strictObject(notifyMeDataViewFields));

export const NotificationsDataViewOpenV1Schema = lazyZodSchema(() =>
  z.strictObject({ kind: z.literal('data_view'), ...notifyMeDataViewFields }));

export const NotificationsNotifyMeOpenV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('session'), sessionId: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('workflow_run'), runId: z.string().check(z.minLength(1)) }),
  NotificationsDataViewOpenV1Schema,
]));
export type NotificationsNotifyMeOpenV1 = z.infer<typeof NotificationsNotifyMeOpenV1Schema>;

/** JSON-safe notification attachment bytes; the host decodes them into the SDK attachment contract. */
export const NotificationsNotifyMeAttachmentV1Schema = lazyZodSchema(() => z.strictObject({
  cid: z.optional(z.string().check(z.minLength(1))),
  filename: z.string().check(z.minLength(1)),
  mime: z.string().check(z.minLength(1)),
  bytesBase64: z.string().check(z.refine(value => readCanonicalPaddedBase64DecodedLength(value) !== null)),
}));

export const NotificationsNotifyMeInputV1Schema = lazyZodSchema(() => z.strictObject({
  message: z.string(),
  title: z.optional(z.string()),
  html: z.optional(z.string()),
  attachments: z.optional(z.array(NotificationsNotifyMeAttachmentV1Schema)),
  open: z.optional(NotificationsNotifyMeOpenV1Schema),
  allowTaskWork: z.optional(AccountNoticeAllowTaskWorkV1Schema),
  channels: z.optional(z.array(z.string().check(z.minLength(1)))),
  channelDestinations: z.optional(z.array(HealthCheckAlertChannelV1Schema)),
}).check(z.superRefine((value, context) => {
  if (value.channels && new Set(value.channels).size !== value.channels.length) {
    context.addIssue({ code: 'custom', path: ['channels'], message: 'Channel ids must be unique' });
  }
})));

/** Channels that took nothing, and why. Left out when every one was reached. */
export const NotificationChannelsNotReachedV1Schema = lazyZodSchema(() => z.array(z.strictObject({
  channelId: z.string().check(z.minLength(1)),
  reason: z.string().check(z.minLength(1)),
})));

export const NotificationsNotifyMeResultV1Schema = lazyZodSchema(() => z.strictObject({
  attemptedChannels: z.number().check(z.int(), z.nonnegative()),
  deliveredChannels: z.number().check(z.int(), z.nonnegative()),
  notReached: z.optional(NotificationChannelsNotReachedV1Schema),
  /** Which of the chosen destinations took it. Left out when none were chosen. */
  reached: z.optional(z.array(HealthCheckAlertChannelV1Schema)),
}));

export type NotificationsNotifyMeInputV1 = z.infer<typeof NotificationsNotifyMeInputV1Schema>;
export type NotificationsNotifyMeResultV1 = z.infer<typeof NotificationsNotifyMeResultV1Schema>;
export type NotificationsNotifyMeAttachmentV1 = z.infer<typeof NotificationsNotifyMeAttachmentV1Schema>;
