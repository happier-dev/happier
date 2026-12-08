import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const LiveActivityRemoteTransportModeSchema = lazyZodSchema(() => z.enum([
  'hosted_happier_relay',
  'direct_apns',
  'background_wake_best_effort',
]));
export type LiveActivityRemoteTransportMode = z.infer<typeof LiveActivityRemoteTransportModeSchema>;

export const LiveActivityRemoteTargetKindSchema = lazyZodSchema(() => z.enum([
  'expo_push_token',
  'activitykit_update_token',
  'activitykit_push_to_start_token',
]));
export type LiveActivityRemoteTargetKind = z.infer<typeof LiveActivityRemoteTargetKindSchema>;

export const LiveActivityRemoteUpdateEventSchema = lazyZodSchema(() => z.enum(['update', 'end']));
export type LiveActivityRemoteUpdateEvent = z.infer<typeof LiveActivityRemoteUpdateEventSchema>;
