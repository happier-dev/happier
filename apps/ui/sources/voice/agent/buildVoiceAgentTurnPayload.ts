import { parseVoiceToolResultsFollowUp } from '@happier-dev/protocol/voice/toolResultsChannel';

export function buildVoiceAgentTurnPayload(params: Readonly<{
    sessionId: string;
    userText: string;
    pendingContext: readonly string[];
}>): Readonly<{
    payloadText: string;
}> {
    let nextPayloadText = params.userText;
    if (params.pendingContext.length > 0) {
        // The results stay first: that is how the Run finds the calls they answer.
        nextPayloadText = parseVoiceToolResultsFollowUp(params.userText) !== null
            ? `${params.userText}\n\nContext now:\n\n${params.pendingContext.join('\n\n')}`
            : `Context updates since your last voice turn:\n\n${params.pendingContext.join('\n\n---\n\n')}\n\nUser said:\n${params.userText}`;
    }

    return { payloadText: nextPayloadText };
}
