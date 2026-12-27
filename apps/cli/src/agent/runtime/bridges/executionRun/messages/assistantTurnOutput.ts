import type { ModelOutputMessage } from '@/agent/core/AgentMessage';

export const ASSISTANT_MESSAGE_GAP = '\n\n';

function joinAssistantMessages(earlier: string, next: string): string {
  return earlier && next ? earlier + ASSISTANT_MESSAGE_GAP + next : earlier + next;
}

/** Fold snapshots and drafts belonging to one turn, in provider event order. */
export function createAssistantTurnOutput() {
  let currentMessageId: string | null = null;
  const committedMessageIds = new Set<string>();
  const withdrawnMessageIds = new Set<string>();
  const earlierMessages: { id: string | null; text: string }[] = [];
  let retainedPrefix = '';
  let hasAnonymousDraft = false;
  let completedAssistantPrefix = '';
  let currentAssistantText = '';
  let transcriptText = '';
  return {
    read: () => withdrawnMessageIds.size === 0 ? transcriptText
      : joinAssistantMessages(retainedPrefix, currentMessageId && withdrawnMessageIds.has(currentMessageId) ? '' : currentAssistantText),
    readFinal,
    retract(messageIds: readonly string[]) {
      for (const id of messageIds) withdrawnMessageIds.add(id);
      retainedPrefix = earlierMessages
        .filter(({ id }) => !id || !withdrawnMessageIds.has(id))
        .map(({ text }) => text).filter(Boolean).join(ASSISTANT_MESSAGE_GAP);
    },
    push(message: ModelOutputMessage) {
      // A native commit is authoritative even when a pending draft event arrives later.
      if (message.messageId) {
        if (withdrawnMessageIds.has(message.messageId)) return;
        if (typeof message.fullText === 'string') committedMessageIds.add(message.messageId);
        else if (committedMessageIds.has(message.messageId)) return;
      }
      // A stable id learned at commit replaces its anonymous draft.
      const startsMessage = Boolean(message.messageId && message.messageId !== currentMessageId && !hasAnonymousDraft)
        || (!message.messageId && typeof message.fullText !== 'string' && currentMessageId !== null);
      if (startsMessage) {
        earlierMessages.push({ id: currentMessageId, text: currentAssistantText });
        completedAssistantPrefix = joinAssistantMessages(completedAssistantPrefix, currentAssistantText);
        if (withdrawnMessageIds.size > 0 && (!currentMessageId || !withdrawnMessageIds.has(currentMessageId))) {
          retainedPrefix = joinAssistantMessages(retainedPrefix, currentAssistantText);
        }
      }
      currentAssistantText = typeof message.fullText === 'string'
        ? message.fullText : (startsMessage ? '' : currentAssistantText) + (message.textDelta ?? '');
      currentMessageId = message.messageId ?? null;
      hasAnonymousDraft = !message.messageId && typeof message.fullText !== 'string';
      if (!message.messageId && typeof message.fullText === 'string') {
        earlierMessages.length = 0;
        completedAssistantPrefix = '';
        retainedPrefix = '';
      }
      transcriptText = joinAssistantMessages(completedAssistantPrefix, currentAssistantText);
      return { startsMessage, transcriptText };
    },
  };

  function readFinal(): string {
    if (!currentMessageId || !withdrawnMessageIds.has(currentMessageId)) return currentAssistantText;
    return earlierMessages.findLast(({ id, text }) => text && (!id || !withdrawnMessageIds.has(id)))?.text ?? '';
  }
}
