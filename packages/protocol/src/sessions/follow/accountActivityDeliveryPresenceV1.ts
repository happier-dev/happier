import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { FollowDeliveryMuteScopesV1Schema } from './sessionDeliveryMuteV1.js';

export const ACCOUNT_ACTIVITY_DELIVERY_PRESENCE_HTTP_PATH_V1 = '/v2/account/activity-delivery-presence';
export const ACCOUNT_PUSH_REGISTRATIONS_CHANGE_ENTITY_ID = 'push-registrations';
export const ACCOUNT_WORKFLOW_FOLLOW_RECEIVERS_CHANGE_ENTITY_ID = 'workflow-follow-receivers';

export const AccountActivityDeliveryPresenceV1Schema = lazyZodSchema(() => z.strictObject({
  workflowReceivers: z.boolean(),
  personalSources: z.boolean(),
  pushTokens: z.boolean(),
  emptyNotificationChannelCatalogRevision: z.nullable(z.int().check(z.nonnegative())),
  muteScopes: z.nullable(FollowDeliveryMuteScopesV1Schema),
}));
export type AccountActivityDeliveryPresenceV1 = z.infer<typeof AccountActivityDeliveryPresenceV1Schema>;
