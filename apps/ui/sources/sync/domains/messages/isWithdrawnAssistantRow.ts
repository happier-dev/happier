import type { Message } from '@happier-dev/session-core/messages';
import { readStreamSegmentMetaV1 } from '@happier-dev/session-core/reducer';

export function isWithdrawnAssistantRow(message: Message | undefined): boolean {
  if (message?.kind !== 'agent-text' || message.text !== '' || message.structuredPresentation) return false;
  if (message.meta?.runtimeEventKind === 'transcript-message-retracted') return true;
  const segment = readStreamSegmentMetaV1(message.meta);
  return segment?.segmentKind === 'assistant' && segment.segmentState === 'complete' && segment.textGeneration > 0;
}
