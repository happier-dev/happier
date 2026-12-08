import { SessionAgentTransitionRequestV1Schema, SessionAgentTransitionResultV1Schema, type SessionAgentTransitionRequestV1, type SessionAgentTransitionResultV1 } from '@happier-dev/protocol/sessions/agentTransition';
import { projectUnexpectedActionFailureV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { beginSessionAgentTransitionEffects } from '@happier-dev/protocol/sessions/agentTransitionEffectStage';

export type RunSessionAgentTransitionInput = Readonly<{
    machineId: string;
    serverId: string | null;
    expectedAccountId?: string;
    request: SessionAgentTransitionRequestV1;
    signal?: AbortSignal;
}>;

/** Switching is an admitted Account Action; the raw machine mutation is retired. */
export async function runSessionAgentTransitionOnMachine(
    input: RunSessionAgentTransitionInput,
): Promise<SessionAgentTransitionResultV1 | ActionExecuteFailure> {
    const { v: _version, ...payload } = SessionAgentTransitionRequestV1Schema.parse(input.request);
    const effects = payload.input ? beginSessionAgentTransitionEffects({ localId: payload.input.localId }) : null;
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const outcome = await createDefaultActionExecutor().executeConfirmed('session.agent.transition', payload, {
        surface: 'ui',
        authority: 'present_user',
        actionCaller: { kind: 'host' },
        defaultSessionId: payload.sessionId,
        ...(input.expectedAccountId ? { expectedAccountId: input.expectedAccountId } : {}),
        ...(input.serverId ? { serverId: input.serverId } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
    });
    // Keep admission/transport failures in the Action owner's vocabulary. They
    // do not establish one of the coordinator's effect-depth results.
    if (!outcome.ok) return outcome;
    const parsed = SessionAgentTransitionResultV1Schema.safeParse(outcome.result);
    if (parsed.success) return parsed.data;
    return effects?.outcomeUnknown() ?? projectUnexpectedActionFailureV1(null);
}
