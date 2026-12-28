import type { PendingQueueV2DeliveryStatusEntry } from '@/api/session/pendingQueueV2Transport';

import type { SemanticTranscriptItem } from './semanticTranscriptItem';

export function describeUncertainInputChoices(params: Readonly<{
  sessionId: string;
  localId: string;
  canSendAsNew?: true;
}>): string {
  const command = (name: string) => `happier session pending ${name} --session-id ${params.sessionId} --local-id ${params.localId}`;
  return [
    'A message may already have reached the agent. Later messages wait until you choose:',
    ...(params.canSendAsNew ? [`  Send as new: ${command('send-as-new')}`] : []),
    `  Mark handled: ${command('mark-handled')}`,
    `  Dismiss: ${command('dismiss')}`,
  ].join('\n');
}

/** Pending uncertainty follows the newest transcript message until the person resolves it. */
export function projectUncertainInputItems(params: Readonly<{
  sessionId: string;
  pending: readonly PendingQueueV2DeliveryStatusEntry[];
  includeRaw: boolean;
}>): readonly SemanticTranscriptItem[] {
  return params.pending.flatMap(({ localId, deliveryStatus, canSendAsNew, createdAt }) => {
    if (deliveryStatus.status !== 'blocked' || deliveryStatus.reason !== 'delivery_outcome_uncertain') return [];
    const text = describeUncertainInputChoices({ sessionId: params.sessionId, localId, canSendAsNew });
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
