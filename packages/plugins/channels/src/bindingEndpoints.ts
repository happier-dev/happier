import {
  areConversationEndpointIdentitiesEqual,
  type ConversationDeliveryReplyContextV1,
  type ConversationResolvedEndpointV1,
} from '@happier-dev/channels-protocol/v1';

/** A thread belongs to its exact endpoint or its same-audience parent conversation. */
export function matchesConversationBindingEndpoint(binding: ConversationResolvedEndpointV1, observed: ConversationResolvedEndpointV1): boolean {
  return areConversationEndpointIdentitiesEqual(binding, observed)
    || (observed.kind === 'thread' && observed.parentId === binding.id && observed.audience === binding.audience);
}

export function resolveConversationReplyEndpoint(
  binding: ConversationResolvedEndpointV1,
  replyContext: ConversationDeliveryReplyContextV1 | undefined,
): ConversationResolvedEndpointV1 {
  return replyContext !== undefined && 'threadId' in replyContext && binding.kind !== 'thread'
    ? { kind: 'thread', audience: binding.audience, id: replyContext.threadId, parentId: binding.id }
    : binding;
}
