import type { Message } from '@happier-dev/session-core/messages';

export function isThinkingTranscriptMessage(message: Message | null | undefined): boolean {
    return message?.kind === 'agent-text' && message.isThinking === true;
}
