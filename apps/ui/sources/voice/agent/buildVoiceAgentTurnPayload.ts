import { formatVoiceToolResultsFollowUp, formatVoiceTurnContext, parseVoiceToolResultsFollowUp } from '@happier-dev/protocol/voice/toolResultsChannel';

export function buildVoiceAgentTurnPayload(params: Readonly<{
    sessionId: string;
    voiceAgentId?: string;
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
            : formatVoiceTurnContext(params.userText, projectAttemptContext(params.pendingContext, params.voiceAgentId));
    }

    return { payloadText: nextPayloadText };
}

function projectAttemptContext(updates: readonly string[], voiceAgentId: string | undefined): readonly string[] {
    const context: string[] = [];
    let interruptedResults: Readonly<{ toolResults: unknown; interruptedEffectId: string }> | undefined;
    for (const update of updates) {
        const payload = parseVoiceToolResultsFollowUp(update);
        if (typeof payload !== 'object' || payload === null
            || !('interruptedEffectId' in payload) || !('voiceAgentId' in payload) || !('toolResults' in payload)) {
            context.push(update);
            continue;
        }
        const { toolResults, interruptedEffectId } = payload;
        if (payload.voiceAgentId === voiceAgentId && typeof interruptedEffectId === 'string') {
            if (interruptedResults) {
                context.push(formatVoiceToolResultsFollowUp({ toolResults: interruptedResults.toolResults }));
            }
            interruptedResults = { toolResults, interruptedEffectId };
        } else {
            // A replacement Run never emitted these calls. Give it the same
            // completed outcomes as ordinary conversation context.
            context.push(formatVoiceToolResultsFollowUp({ toolResults }));
        }
    }
    return interruptedResults ? [formatVoiceToolResultsFollowUp(interruptedResults), ...context] : context;
}
