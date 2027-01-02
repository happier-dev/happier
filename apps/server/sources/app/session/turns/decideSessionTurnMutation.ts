import { isSessionRuntimeIssueSignInFailure, type PrimaryTurnStatusV1, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionTurnMutationDecisionV1, SessionTurnMutationV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { isExactSessionTurnEndMutationV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';

import { isSessionUsageLimitIssueCurrentV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

type Turn = Readonly<{ status: string; startedAt: bigint | number; updatedAt: bigint | number }>;
type Refusal = Readonly<{
    ok: false;
    reason: 'terminal-turn' | 'no-current-turn' | 'stale-in-progress';
    decision: SessionTurnMutationDecisionV1;
}>;

export function isSessionCredentialRefusal(issue: SessionRuntimeIssueV1 | null | undefined): boolean {
    return issue?.failureCause?.phase === 'authentication'
        && issue.failureCause.httpStatus === 401
        && issue.failureCause.failureReason === 'authentication_required';
}

export function isSessionStopCredentialRefusal(issue: SessionRuntimeIssueV1 | null | undefined): boolean {
    return isSessionCredentialRefusal(issue)
        || (issue?.usageLimit?.limitCategory === 'auth_invalid'
            && Boolean(issue.usageLimit.connectedService?.profileId)
            && isSessionRuntimeIssueSignInFailure(issue));
}

export function isSessionStopEligibleRefusal(issue: SessionRuntimeIssueV1 | null): boolean {
    return isSessionUsageLimitIssueCurrentV1({ issue }) || isSessionStopCredentialRefusal(issue);
}

function isTerminal(status: string): boolean {
    return status === 'completed' || status === 'cancelled' || status === 'failed' || status === 'waiting';
}

export function resolveSessionTurnTerminalStatus(mutation: SessionTurnMutationV1): PrimaryTurnStatusV1 | null {
    if (mutation.action === 'wait') return 'waiting';
    if (mutation.action === 'complete') return 'completed';
    if (mutation.action === 'fail') return 'failed';
    if (mutation.action === 'cancel' || mutation.action === 'end_session') return 'cancelled';
    return null;
}

/** One transition decision over the captured turn; the caller owns its atomic receipt/write. */
export async function decideSessionTurnMutation(params: Readonly<{
    mutation: SessionTurnMutationV1;
    currentTurn: Turn | null;
    readCurrentTurnIssue: () => SessionRuntimeIssueV1 | null;
    targetTurnId: string;
    requestedTurnId: string | undefined;
    latestTurnId: string | null;
    terminalStatus: PrimaryTurnStatusV1 | null;
    /** Home Archive settles lifecycle only; this is never selected by a client mutation. */
    archiveWaitingTurn?: true;
    loadLatestTurn: (turnId: string) => Promise<Readonly<{ status: string; continuesTurnId?: string }> | null>;
    readWaitingAncestors: (continuesTurnId: string) => Promise<ReadonlyMap<string, readonly number[]>>;
}>): Promise<Refusal | Readonly<{ ok: true; updatesRollbackFacet: boolean; stoppedRefusalIssue: SessionRuntimeIssueV1 | null; completesWaitingTurn: boolean }>> {
    const { mutation, currentTurn, targetTurnId, requestedTurnId, latestTurnId, terminalStatus } = params;
    const terminal = (): Refusal => ({ ok: false, reason: 'terminal-turn', decision: 'stale-terminal' });
    if (mutation.action === 'begin' && currentTurn && isTerminal(currentTurn.status)) return terminal();
    const settlesRefusedBegin = mutation.action === 'fail'
        && mutation.issue.failureCause?.code === 'concurrent_interactive_runs_limit';
    if (mutation.action !== 'begin' && !currentTurn && !settlesRefusedBegin) {
        return { ok: false, reason: 'no-current-turn', decision: 'missing-turn' };
    }
    const isExitSettlement = mutation.action === 'end_session'
        || (mutation.action === 'fail' && isExactSessionTurnEndMutationV1(mutation));
    const isExplicitStop = mutation.action === 'cancel' && mutation.reason === 'explicit_stop';
    const personStopsWaitingTurn = currentTurn?.status === 'waiting'
        && mutation.action === 'cancel' && mutation.reason === 'user';
    const withdrawsQuestion = mutation.action === 'cancel' && mutation.reason === 'question_withdrawn';
    if (withdrawsQuestion && currentTurn?.status !== 'waiting') return terminal();
    // A delayed exit or Stop cannot settle a turn begun after the request.
    if (currentTurn && ((isExitSettlement && currentTurn.status === 'in_progress') || isExplicitStop || personStopsWaitingTurn)) {
        const startedAt = typeof currentTurn.startedAt === 'bigint'
            ? Number(currentTurn.startedAt) : currentTurn.startedAt;
        if (Number.isFinite(startedAt) && startedAt > mutation.observedAt) return terminal();
    }
    const updatesRollbackFacet = mutation.action === 'mark_rollback_eligible' || mutation.action === 'mark_rolled_back';
    const completesWaitingTurn = currentTurn?.status === 'waiting' && mutation.action === 'complete';
    const cancelsWaitingTurn = currentTurn?.status === 'waiting'
        && mutation.action === 'cancel'
        && (isExplicitStop || personStopsWaitingTurn || withdrawsQuestion || params.archiveWaitingTurn === true);
    // A refusal and a person's Stop can reach Home in either order. The Stop
    // settles the exact current turn, so a late refusal cannot make it current again.
    let stoppedRefusalIssue: SessionRuntimeIssueV1 | null = null;
    if (isExplicitStop && targetTurnId === latestTurnId) {
        if (currentTurn?.status === 'failed') {
            const issue = params.readCurrentTurnIssue();
            if (issue && isSessionStopEligibleRefusal(issue)) stoppedRefusalIssue = issue;
        } else if (currentTurn?.status === 'in_progress') {
            const issue = mutation.credentialRefusal;
            if (issue && isSessionStopCredentialRefusal(issue)) stoppedRefusalIssue = issue;
        }
    }
    // Late anchors may annotate a cancelled turn without reopening its lifecycle.
    const appendsCancelledTurnAnchors = currentTurn?.status === 'cancelled' && mutation.action === 'append_transcript_anchors';
    if (currentTurn && isTerminal(currentTurn.status)
        && !updatesRollbackFacet && !cancelsWaitingTurn && !completesWaitingTurn && !stoppedRefusalIssue && !appendsCancelledTurnAnchors) {
        return { ...terminal(), decision: isExitSettlement
            && requestedTurnId === targetTurnId && latestTurnId === targetTurnId
                ? 'duplicate-terminal' : 'stale-terminal' };
    }
    if (!params.archiveWaitingTurn && terminalStatus && requestedTurnId && latestTurnId && requestedTurnId !== latestTurnId) {
        const latest = await params.loadLatestTurn(latestTurnId);
        const settlesPreviousWait = withdrawsQuestion || completesWaitingTurn;
        if (latest?.status === 'in_progress' && (!settlesPreviousWait || (
            latest.continuesTurnId !== undefined && (await params.readWaitingAncestors(latest.continuesTurnId)).has(targetTurnId)
        ))) return terminal();
    }
    if (mutation.action === 'touch_active' && latestTurnId && targetTurnId !== latestTurnId) return terminal();
    const rollbackTargetStatus = currentTurn?.status;
    const marksInterruptedTurn = mutation.action === 'mark_rolled_back'
        && (rollbackTargetStatus === 'cancelled' || rollbackTargetStatus === 'failed');
    if (updatesRollbackFacet && rollbackTargetStatus !== 'completed' && !marksInterruptedTurn) return terminal();
    if (mutation.action === 'touch_active' && currentTurn
        && BigInt(Math.max(0, Math.floor(mutation.observedAt))) <= currentTurn.updatedAt) {
        return { ok: false, reason: 'stale-in-progress', decision: 'stale-in-progress' };
    }
    return { ok: true, updatesRollbackFacet, stoppedRefusalIssue, completesWaitingTurn };
}
