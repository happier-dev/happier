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
  const earlierMessages: { id: string | null; text: string; commentary: boolean }[] = [];
  let earlierHasCommentary = false;
  let currentIsCommentary = false;
  let retainedPrefix = '';
  let hasAnonymousDraft = false;
  let completedAssistantPrefix = '';
  let currentAssistantText = '';
  let transcriptText = '';
  return {
    read() {
      const current = isRetained(currentMessageId) ? currentAssistantText : '';
      const transcript = withdrawnMessageIds.size === 0 ? transcriptText : joinAssistantMessages(retainedPrefix, current);
      if (!currentIsCommentary && !earlierHasCommentary) return transcript;
      const answers = earlierMessages
        .filter(({ id, commentary, text }) => !commentary && text && isRetained(id))
        .map(({ text }) => text).join(ASSISTANT_MESSAGE_GAP);
      return joinAssistantMessages(answers, currentIsCommentary ? '' : current) || transcript;
    },
    readFinal,
    retract(messageIds: readonly string[]) {
      for (const id of messageIds) withdrawnMessageIds.add(id);
      retainedPrefix = joinEarlierMessages(true);
    },
    push(message: ModelOutputMessage) {
      // A native commit is authoritative even when a pending draft event arrives later.
      if (message.messageId) {
        if (withdrawnMessageIds.has(message.messageId)) return;
        if (typeof message.fullText === 'string') {
          committedMessageIds.add(message.messageId);
          if (message.messageId !== currentMessageId) {
            // A history snapshot may arrive after a later message has started.
            const earlier = earlierMessages.find(({ id }) => id === message.messageId);
            if (earlier) {
              earlier.text = message.fullText;
              if (message.phase !== undefined) earlier.commentary = message.phase === 'commentary';
              earlierHasCommentary = earlierMessages.some(({ commentary, text }) => commentary && text.length > 0);
              completedAssistantPrefix = joinEarlierMessages(false);
              if (withdrawnMessageIds.size > 0) retainedPrefix = joinEarlierMessages(true);
              transcriptText = joinAssistantMessages(completedAssistantPrefix, currentAssistantText);
              return { revisedEarlierMessage: true, transcriptText } as const;
            }
          }
        } else if (committedMessageIds.has(message.messageId)) return;
      }
      // A stable id learned at commit replaces its anonymous draft.
      const startsMessage = Boolean(message.messageId && message.messageId !== currentMessageId && !hasAnonymousDraft)
        || (!message.messageId && typeof message.fullText !== 'string' && currentMessageId !== null);
      if (startsMessage) {
        earlierMessages.push({ id: currentMessageId, text: currentAssistantText, commentary: currentIsCommentary });
        earlierHasCommentary ||= currentIsCommentary && currentAssistantText.length > 0;
        completedAssistantPrefix = joinAssistantMessages(completedAssistantPrefix, currentAssistantText);
        if (withdrawnMessageIds.size > 0 && (!currentMessageId || !withdrawnMessageIds.has(currentMessageId))) {
          retainedPrefix = joinAssistantMessages(retainedPrefix, currentAssistantText);
        }
      }
      currentAssistantText = typeof message.fullText === 'string'
        ? message.fullText : (startsMessage ? '' : currentAssistantText) + (message.textDelta ?? '');
      // A completed snapshot with no phase can still finish a draft that
      // already carried a phase. A distinct message always decides afresh.
      if (startsMessage || message.phase !== undefined) currentIsCommentary = message.phase === 'commentary';
      currentMessageId = message.messageId ?? null;
      hasAnonymousDraft = !message.messageId && typeof message.fullText !== 'string';
      if (!message.messageId && typeof message.fullText === 'string') {
        earlierMessages.length = 0;
        earlierHasCommentary = false;
        currentIsCommentary = message.phase === 'commentary';
        completedAssistantPrefix = '';
        retainedPrefix = '';
      }
      transcriptText = joinAssistantMessages(completedAssistantPrefix, currentAssistantText);
      return { startsMessage, transcriptText, currentAssistantText, currentIsCommentary };
    },
  };

  function joinEarlierMessages(retainedOnly: boolean): string {
    return earlierMessages
      .filter(({ id, text }) => text && (!retainedOnly || isRetained(id)))
      .map(({ text }) => text).join(ASSISTANT_MESSAGE_GAP);
  }

  function isRetained(id: string | null): boolean {
    return !id || !withdrawnMessageIds.has(id);
  }

  function readFinal(): string {
    if (!currentMessageId || !withdrawnMessageIds.has(currentMessageId)) return currentAssistantText;
    return earlierMessages.findLast(({ id, text }) => text && (!id || !withdrawnMessageIds.has(id)))?.text ?? '';
  }
}
