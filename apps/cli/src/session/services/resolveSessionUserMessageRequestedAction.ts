import type { PendingMessageRequestedActionV1 } from '@happier-dev/protocol';

type SessionUserMessageDeliveryIntent = 'ordinary' | 'runtime_bootstrap';

/**
 * Owns the mapping from CLI lifecycle intent to Pending delivery action.
 *
 * A first prompt for a new Session or a freshly switched Agent goes in at
 * once unless its sender queued it. Sending to an existing Session preserves
 * its delivery action, even when the caller also asks for startup.
 */
export function resolveSessionUserMessageRequestedAction(params: Readonly<{
  deliveryIntent?: SessionUserMessageDeliveryIntent;
  requestedAction?: PendingMessageRequestedActionV1;
}>): PendingMessageRequestedActionV1 {
  if (params.requestedAction?.kind === 'recover_execution_run') return params.requestedAction;
  if (params.deliveryIntent === 'runtime_bootstrap' && params.requestedAction?.kind !== 'enqueue') {
    return { v: 1, kind: 'send_now' };
  }
  return params.requestedAction ?? { v: 1, kind: 'steer_if_active' };
}
