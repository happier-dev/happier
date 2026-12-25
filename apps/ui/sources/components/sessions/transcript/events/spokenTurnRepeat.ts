import type { Message } from '@happier-dev/session-core/messages';
import { readConversationTurnOriginV1FromMessageMeta } from '@happier-dev/protocol/messages/structured/conversationTurnOriginV1';

function readWords(text: string): string {
  return text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * Voice writes what it heard and said into the Session. Words it also sent as a message, or read out from the
 * answer above, are there already: the message and the answer keep their row, and Voice's repeat isn't drawn.
 * Give it the rows in order; it names the row that a row makes needless.
 */
export function createSpokenTurnRepeatReader(): (message: Message | undefined) => string | null {
  let heard: Readonly<{ id: string; text: string }> | null = null;
  let answer: string | null = null;
  return (message) => {
    if (message?.kind !== 'user-text' && message?.kind !== 'agent-text') return null;
    const isVoiceTurn = readConversationTurnOriginV1FromMessageMeta(message.meta)?.channel === 'realtime_conversation';
    if (message.kind === 'user-text') {
      answer = null;
      const repeated = !isVoiceTurn && heard !== null && readWords(heard.text) === readWords(message.text) ? heard.id : null;
      heard = isVoiceTurn ? message : null;
      return repeated;
    }
    if (message.isThinking === true) return null;
    if (isVoiceTurn) return answer !== null && readWords(answer) === readWords(message.text) ? message.id : null;
    answer = message.text;
    return null;
  };
}
