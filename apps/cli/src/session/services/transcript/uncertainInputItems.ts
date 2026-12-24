import type { PendingQueueV2DeliveryStatusEntry } from '@/api/session/pendingQueueV2Transport';

import type { SemanticTranscriptItem } from './semanticTranscriptItem';

/**
 * A message whose Agent died may or may not have been received, so it waits for the person's choice
 * (the App shows the same choices beside it). It is not in the transcript, so it follows the newest message.
 */
export function projectUncertainInputItems(params: Readonly<{
  sessionId: string;
  pending: readonly PendingQueueV2DeliveryStatusEntry[];
  includeRaw: boolean;
}>): readonly SemanticTranscriptItem[] {
  return params.pending.flatMap(({ localId, deliveryStatus, canSendAsNew, createdAt }) => {
    if (deliveryStatus.status !== 'blocked' || deliveryStatus.reason !== 'delivery_outcome_uncertain') return [];
    const command = (name: string) => `happier session pending ${name} --session-id ${params.sessionId} --local-id ${localId}`;
    const text = [
      'A message may already have reached the agent. Later messages wait until you choose:',
      ...(canSendAsNew ? [`  Send as new: ${command('send-as-new')}`] : []),
      `  Mark handled: ${command('mark-handled')}`,
      `  Dismiss: ${command('dismiss')}`,
    ].join('\n');
    return [{
      id: `uncertain-input:${localId}`,
      createdAt: createdAt ?? 0,
      semanticRole: 'event' as const,
      role: 'event' as const,
      kind: 'text',
      text,
      ...(params.includeRaw ? { raw: { role: 'event', content: { type: 'text', text }, meta: { source: 'runtime' } } } : {}),
    }];
  });
}
