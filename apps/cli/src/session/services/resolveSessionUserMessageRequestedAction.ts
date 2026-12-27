import type { PendingMessageRequestedActionV1 } from '@happier-dev/protocol';

type SessionUserMessageDeliveryIntent = 'ordinary' | 'runtime_bootstrap';

/**
 * Owns the mapping from CLI lifecycle intent to Pending delivery action.
 *
 * A prompt that starts an inactive runtime goes in at once, unless its sender
 * queued it: then it keeps its turn behind the messages that already wait, and
 * the send asks for the start beside it. Callers that only take durable custody
 * remain ordinary and preserve the requested queue/steer action.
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
