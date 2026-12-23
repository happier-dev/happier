import {
  DEFAULT_SESSION_PENDING_QUEUE_DELIVERY_TIMING,
  SessionPendingQueueDeliveryTimingSchema,
  type AccountSettings,
  type SessionPendingQueueDeliveryTiming,
} from '@happier-dev/protocol';
import type { SessionRuntimeActivityProjectionBoundary } from '@/api/session/runtimeActivityProjection';
import type { PendingForegroundSteerability } from './types';

export function resolveRuntimeAwarePendingForegroundSteerability(params: Readonly<{
  hasActiveProviderTurn: boolean;
  canSteerPrompt: boolean;
}>): PendingForegroundSteerability {
  return params.hasActiveProviderTurn && !params.canSteerPrompt
    ? 'unsteerable'
    : 'steerable';
}

export type PendingQueueRuntimeActivityProjection = SessionRuntimeActivityProjectionBoundary;

export function resolveSessionPendingQueueDeliveryTiming(
  settings: Pick<AccountSettings, 'sessionPendingQueueDeliveryTiming'> | null | undefined,
): SessionPendingQueueDeliveryTiming {
  const parsed = SessionPendingQueueDeliveryTimingSchema.safeParse(settings?.sessionPendingQueueDeliveryTiming);
  return parsed.success ? parsed.data : DEFAULT_SESSION_PENDING_QUEUE_DELIVERY_TIMING;
}
