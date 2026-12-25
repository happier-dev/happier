import { SessionTurnFactsV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import type { SessionMessageProvenance, SessionTurnFactsV1 } from '@happier-dev/protocol';

/**
 * Host input facts, never inferred from prompt prose or mutable manager edges. A stored message without its depth
 * runs at its Session's own depth: a missing note must not stop the turn and every message behind it.
 */
export function stampTurnFacts(input: Readonly<{
    sessionWorkDepth: number;
    provenance?: SessionMessageProvenance;
    hostContextOnly?: boolean;
    workflowInvocation?: Readonly<{ runId: string; invocationRecordId: string }>;
    workflowWorkDepth?: number;
}>): SessionTurnFactsV1 {
    const provenance = input.provenance;
    const invocation = input.workflowInvocation ?? (provenance?.kind === 'workflow_invocation'
        ? { runId: provenance.runId, invocationRecordId: provenance.invocationRecordId }
        : undefined);
    if (invocation) {
        return SessionTurnFactsV1Schema.parse({
            initiator: 'workflow', workDepth: input.workflowWorkDepth
                ?? (provenance?.kind === 'workflow_invocation' ? provenance.workDepth : undefined) ?? input.sessionWorkDepth,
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
