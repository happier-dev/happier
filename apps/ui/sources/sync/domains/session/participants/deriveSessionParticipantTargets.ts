import type { ParticipantRecipientV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';

import type { Message, ToolCall } from '@happier-dev/session-core/messages';
import { readEndedOwnWorkStatus, readToolCallObservedAtMs, readToolCallStartedAtMs } from '@happier-dev/session-core/transcript';
import type { Session } from '@/sync/domains/state/storageTypes';
import { applyExecutionRunControlCapabilities } from '@/sync/domains/session/subagents/executionRuns/applyExecutionRunControlCapabilities';
import { resolveSessionSubagentAutoRecipient } from '@/sync/domains/session/subagents/autoRecipient/resolveSessionSubagentAutoRecipient';
import { deriveSessionSubagentRecipients } from '@/sync/domains/session/subagents/deriveSessionSubagentRecipients';
import { deriveSessionSubagents } from '@/sync/domains/session/subagents/deriveSessionSubagents';
import type { SessionSubagentActiveExecutionRunState } from '@/sync/domains/session/subagents/types';
import { readSessionOwnWorkEnd } from '@/sync/domains/session/control/sessionStopHold';
import { deriveProviderParticipantTargets } from '@/sync/domains/session/providers/sessionProviderBehaviorRegistry';

import type { SessionParticipantTarget } from './participantTargets';

export function deriveSessionParticipantTargets(params: Readonly<{
    accountScope?: import('@/sync/domains/scope/serverAccountScope').ServerAccountScope | null;
    session: Session;
    messages: readonly Message[];
    activeExecutionRuns?: readonly SessionSubagentActiveExecutionRunState[];
    canControlExecutionRuns?: boolean;
}>): ReadonlyArray<SessionParticipantTarget> {
    const ownWorkEnd = readSessionOwnWorkEnd(params.session, Date.now());
    const subagents = applyExecutionRunControlCapabilities(deriveSessionSubagents({ ...params, ownWorkEnd }), {
        canControlExecutionRuns: params.canControlExecutionRuns !== false,
    });
    const targets = [...deriveSessionSubagentRecipients(subagents)];
    // A whole team lives in the Session's own process, as its members do. Only evidence
    // from the running process can establish the team available to receive a broadcast.
    if (ownWorkEnd && ownWorkEnd.unlessObservedAfterMs === undefined) return targets;
    const providerMessages = ownWorkEnd === null ? params.messages : params.messages.filter((message) => message.kind === 'tool-call'
        ? readEndedOwnWorkStatus(ownWorkEnd, readToolCallObservedAtMs(message), readToolCallStartedAtMs(message)) === null
        : readEndedOwnWorkStatus(ownWorkEnd, message.createdAt) === null);
    return [
        ...deriveProviderParticipantTargets({
            accountScope: params.accountScope,
            session: params.session,
            messages: providerMessages,
            currentTargets: targets,
        }),
        ...targets,
    ];
}

export function deriveAutoRecipientFromFocusedToolTranscript(params: Readonly<{
    accountScope?: import('@/sync/domains/scope/serverAccountScope').ServerAccountScope | null;
    session: Session;
    tool: ToolCall;
    messages: readonly Message[];
    activeExecutionRuns?: readonly SessionSubagentActiveExecutionRunState[];
    focusedMessages?: readonly Message[];
    canControlExecutionRuns?: boolean;
}>): ParticipantRecipientV1 | null {
    return resolveSessionSubagentAutoRecipient({
        accountScope: params.accountScope,
        session: params.session,
        tool: params.tool,
        messages: params.messages,
        activeExecutionRuns: params.activeExecutionRuns,
        focusedMessages: params.focusedMessages,
        canControlExecutionRuns: params.canControlExecutionRuns,
    });
}
