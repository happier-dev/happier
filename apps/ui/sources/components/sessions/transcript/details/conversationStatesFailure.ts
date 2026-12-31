import type { Message } from '@happier-dev/session-core/messages';

import { isRuntimeIssueMessageMeta } from '@/components/sessions/transcript/events/runtimeIssueMessage';
import { resolveTranscriptMessageDisplayText } from '@/components/sessions/transcript/messageDisplayText';

/** Whether a conversation on screen ends in the same sentence; a failure row may name the Agent before it. */
export function conversationStatesFailure(messages: readonly Message[], failure: string | null): boolean {
    const last = messages.at(-1);
    if (failure === null || last?.kind !== 'agent-text') return false;
    const text = resolveTranscriptMessageDisplayText(last, { ownerAccountId: undefined }).text;
    return text === failure || isRuntimeIssueMessageMeta(last.meta) && text?.includes(failure) === true;
}
