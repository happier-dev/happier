import { ActionFailureCauseV1AnswerSchema } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionGoalControlFailureV1Schema, SessionWorkStateGetResponseV1Schema,
    type SessionGoalControlFailureV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';

import { t } from '@/text';

export type SessionGoalOperationResult =
    /** `agentGoalFailure`: a person's Finish is saved, but the Agent couldn't be told. */
    | Readonly<{ ok: true; agentGoalFailure?: string }>
    | Readonly<{
        ok: false;
        error: string;
        errorCode?: string;
        goalControlFailure?: SessionGoalControlFailureV1;
        failureCause?: ActionFailureCauseV1;
        /** The refusal's own typed facts, for example which computer doesn't answer. */
        details?: unknown;
    }>;

/** Read the Goal operation itself, including when an Action has already accepted its envelope. */
export function readGoalOperationResult(response: unknown): SessionGoalOperationResult {
    if (response && typeof response === 'object') {
        const raw = response as Record<string, unknown>;
        if (raw.ok === true) return { ok: true };
        if (typeof raw.error === 'string') {
            const goalControlFailure = SessionGoalControlFailureV1Schema.safeParse(raw.goalControlFailure);
            const failureCause = ActionFailureCauseV1AnswerSchema.safeParse(raw.failureCause);
            return { ok: false, error: raw.error, ...(typeof raw.errorCode === 'string' ? { errorCode: raw.errorCode } : {}),
                ...(goalControlFailure.success ? { goalControlFailure: goalControlFailure.data } : {}),
                ...(failureCause.success ? { failureCause: failureCause.data } : {}),
                ...(raw.details === undefined ? {} : { details: raw.details }) };
        }
        if (SessionWorkStateGetResponseV1Schema.safeParse(raw).success) return { ok: true,
            ...(typeof raw.agentGoalFailure === 'string' ? { agentGoalFailure: raw.agentGoalFailure } : {}) };
    }
    return { ok: false, error: t('session.workState.goal.errorUnsupportedResponse') };
}
