import { SessionTurnFactsV1Schema, type SessionTurnWorkflowInvocationV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import type { SessionInputReturnedAnswerV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { SessionMessageProvenance, SessionTurnFactsV1 } from '@happier-dev/protocol';

/**
 * Host input facts, never inferred from prompt prose or mutable manager edges. A stored message without its depth
 * runs at its Session's own depth: a missing note must not stop the turn and every message behind it.
 */
export function stampTurnFacts(input: Readonly<{
    sessionWorkDepth: number;
    provenance?: SessionMessageProvenance;
    returnedAnswer?: SessionInputReturnedAnswerV1;
    hostContextOnly?: boolean;
    workflowInvocation?: Readonly<SessionTurnWorkflowInvocationV1>;
    workflowWorkDepth?: number;
}>): SessionTurnFactsV1 {
    const { provenance, returnedAnswer } = input;
    const workflow = provenance?.kind === 'workflow_invocation' ? provenance
        : returnedAnswer?.delivery === 'wake' && returnedAnswer.outcome === 'answer'
            && returnedAnswer.answeredBy?.kind === 'workflow_invocation' ? returnedAnswer.answeredBy : undefined;
    const invocation = input.workflowInvocation ?? (workflow
        ? { runId: workflow.runId, invocationRecordId: workflow.invocationRecordId } : undefined);
    if (invocation) {
        return SessionTurnFactsV1Schema.parse({
            initiator: 'workflow', workDepth: input.workflowWorkDepth
                ?? workflow?.workDepth ?? input.sessionWorkDepth,
            workflowInvocation: invocation,
        });
    }
    if (input.hostContextOnly) {
        return SessionTurnFactsV1Schema.parse({ initiator: 'host', workDepth: input.sessionWorkDepth });
    }
    if (provenance?.kind === 'happierSession') {
        return SessionTurnFactsV1Schema.parse({ initiator: 'agent_session', workDepth: (provenance.callerDepth ?? input.sessionWorkDepth) + 1 });
    }
    return { initiator: 'user', workDepth: 0 };
}
