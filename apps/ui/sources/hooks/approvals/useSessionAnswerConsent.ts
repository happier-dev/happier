import { useCallback } from 'react';
import { SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { readCredentialAuthorityKind } from '@/auth/context/credentialAuthority';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { readServerAccountScopeOwnerLifetime } from '@/sync/domains/scope/serverAccountScope';
import { serverFetch } from '@/sync/http/client';
import { readSessionSnapshotForAuthority, SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { sessionInstructionsActions } from '@/sync/ops/promptLibrary/sessionInstructions';
import { executeSessionApprovalConsentRow } from './useSessionApprovalConsents';

type ConsentQuestionIdentity = Readonly<{ requestId: string; requestCreatedAt: number }>;

export type SessionAnswerConsentChoice =
    | Readonly<{ mode: 'allowed' } & ConsentQuestionIdentity>
    | Readonly<{ mode: 'ask_first' } & (ConsentQuestionIdentity | { requestId?: never; requestCreatedAt?: never })>;

type ConsentMode = SessionAnswerConsentChoice['mode'];

export type SessionAnswerConsentResult =
    | Readonly<{ ok: true; mode: ConsentMode; sentence: string | null }>
    | Readonly<{ ok: false; stage: 'consent'; failure: ActionExecuteFailure }>
    | Readonly<{ ok: false; stage: 'instructions' | 'answer'; mode: ConsentMode; failure: ActionExecuteFailure }>;

function consentFailure(errorCode: string): SessionAnswerConsentResult {
    return { ok: false, stage: 'consent', failure: { ok: false, errorCode, error: errorCode, effectAttempted: false } };
}

/** The screen supplies the rendered question's existing identity. The authenticated Session supplies the proposal. */
export function useSessionAnswerConsent(target: SessionAddress) {
    const { binding, executeCaptured, isCurrent, ready } = useMountedActionExecution(target.serverId);
    const press = useCallback(async (choice: SessionAnswerConsentChoice): Promise<SessionAnswerConsentResult> => {
        if (!binding || !isCurrent()) return consentFailure('present_user_required');
        const account = readServerAccountScopeOwnerLifetime(binding);
        const sessionId = target.sessionId;
        let sentence: string | null;
        let question: (ConsentQuestionIdentity & { turnId?: string }) | undefined;
        try {
            const proposal = await runWithServerRequestAuthorityForServerAccountScope({ scope: account.scope, activeRequest: serverFetch }, async authority => {
                if (readCredentialAuthorityKind(authority.context.credentials?.token) !== 'account') return { kind: 'forbidden' } as const;
                const { session } = await readSessionSnapshotForAuthority({ authority, sessionId, includeTurns: false,
                    includeMetadataTupleMutationSnapshot: false, claimUnopenedStepSession: false, isCurrent });
                if (session.access?.role !== 'owner') return { kind: 'forbidden' } as const;
                if (choice.requestId === undefined) return { kind: 'ready', sentence: null } as const;
                const request = session.agentState?.requests?.[choice.requestId];
                const proposal = request?.questionV1?.proposal;
                if (!request || request.createdAt !== choice.requestCreatedAt || proposal?.actionRef !== SEND_CHANNEL_ANSWER_ACTION_REF) {
                    return { kind: 'stale' } as const;
                }
                return {
                    kind: 'ready',
                    sentence: choice.mode === 'allowed' ? proposal.sentence : null,
                    scope: choice.mode === 'allowed' ? proposal.scope : undefined,
                    question: { requestId: choice.requestId, requestCreatedAt: request.createdAt,
                        ...(request.turnId ? { turnId: request.turnId } : {}) },
                } as const;
            });
            if (proposal.kind === 'forbidden') return consentFailure('forbidden');
            if (proposal.kind === 'stale') return consentFailure('permission_request_not_found');
            if (!isCurrent()) return consentFailure('present_user_required');
            sentence = proposal.sentence;
            question = 'question' in proposal ? proposal.question : undefined;
            const row = await executeSessionApprovalConsentRow(executeCaptured, account, sessionId, {
                actionId: SEND_CHANNEL_ANSWER_ACTION_REF, audience: 'agent', mode: choice.mode,
                ...('scope' in proposal && proposal.scope ? { scope: proposal.scope } : {}),
            });
            if (!row.ok) return { ok: false, stage: 'consent', failure: row };
            if (ActionApprovalRequestCreatedResultSchema.safeParse(row.result).success) return consentFailure('approval_request_created');
        } catch (error) {
            if (error instanceof SessionSnapshotReadError && !error.cause) return consentFailure(error.errorCode);
            return { ok: false, stage: 'consent', failure: { ok: false, ...normalizeActionExecutorThrownError(error) } };
        }
        const saved = await sessionInstructionsActions.setAnswerConsentSentence(sessionId, sentence, account);
        if (!saved.ok) return { ok: false, stage: 'instructions', mode: choice.mode, failure: saved };
        if (question) {
            const answer = await executeCaptured(account, SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, {
                sessionId, ...question, answerConsentOutcome: choice.mode === 'allowed' ? 'allowed' : 'keep_asking',
            }, { retainEffectResult: true });
            if (!answer.ok) return { ok: false, stage: 'answer', mode: choice.mode, failure: answer };
            if (ActionApprovalRequestCreatedResultSchema.safeParse(answer.result).success) {
                return { ok: false, stage: 'answer', mode: choice.mode,
                    failure: { ok: false, errorCode: 'approval_request_created', error: 'approval_request_created', effectAttempted: false } };
            }
        }
        return { ok: true, mode: choice.mode, sentence };
    }, [binding, executeCaptured, isCurrent, target.sessionId]);
    return { ready, press };
}
