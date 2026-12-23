import { z } from 'zod';
import { lazySchema } from '../lazySchema.js';
import type { PendingProviderAction } from './pendingProviderAction.js';

/**
 * The single server-owned action persisted on one Pending row.
 *
 * The row already owns sessionId + localId, so this value deliberately carries no selector.
 */
export const PendingRequestedActionV1Schema = lazySchema(() => z.object({
  v: z.literal(1),
  kind: z.enum(['enqueue', 'steer_if_active', 'steer_now', 'send_now']),
}).strict());

export type PendingRequestedActionV1 = z.infer<typeof PendingRequestedActionV1Schema>;

export const PENDING_FOREGROUND_STATES = ['ready', 'active_steerable', 'active_unsteerable'] as const;
export type PendingForegroundState = (typeof PENDING_FOREGROUND_STATES)[number];

export function isPendingForegroundState(value: unknown): value is PendingForegroundState {
    return PENDING_FOREGROUND_STATES.some(state => state === value);
}

/** Returns the invocation that may take priority over ordinary FIFO delivery. */
export function resolvePendingPriorityInvocation(
    kind: PendingRequestedActionV1['kind'],
    foregroundState: PendingForegroundState,
    ordinaryDeliveryWaitsForRuntimeIdle: boolean,
): PendingProviderAction | null {
    if (kind === 'send_now') return foregroundState === 'ready' ? 'send' : 'interrupt_and_send';
    if (kind === 'steer_now') return foregroundState === 'ready' ? 'send' : 'steer';
    if (kind === 'steer_if_active') {
        if (foregroundState === 'active_steerable') return 'steer';
        if (foregroundState === 'ready' && ordinaryDeliveryWaitsForRuntimeIdle) return 'send';
    }
    return null;
}
