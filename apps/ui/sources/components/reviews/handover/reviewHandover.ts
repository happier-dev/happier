import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import type { PluginUiNewSessionSeedV1 } from '@happier-dev/protocol/plugins/ui';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { SessionCreationKeyV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import type { SessionRecordRefV1 } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';

import { executeWithInPlaceApprovalReview } from '@/components/approvals/executeWithInPlaceApprovalReview';
import { preserveCreatedSessionDraftAfterUnacceptedFirstTurn } from '@/components/sessions/new/modules/newSessionDraftLifecycle';
import { confirmNewSessionFirstTurn, getFirstTurnRefusalLabelKey } from '@/components/sessions/new/navigation/presentCreatedNewSession';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveSessionRecordAssociationKey } from '@/sync/domains/session/listing/recordHistory';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readSessionSpawnNewFailure, resolveSessionSpawnNewActionFailureMessage,
    resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { executeSessionSpawnNewAction } from '@/sync/ops/actions/sessionSpawnNewAction';
import { t } from '@/text';

/** What whoever goes on starts from: the saved Review, checks and open findings, and where the code is. */
export type ReviewHandover = Readonly<{
    seed: Pick<PluginUiNewSessionSeedV1, 'placement' | 'checkoutIntent'> & Readonly<{ prompt: string }>;
    originalRequest?: string;
    openTitles: readonly string[];
    /** The reviewed branch, where one was reviewed; otherwise the reviewed folder. */
    branch: string | null;
}>;

/** The Session that goes on after a round is recorded with it at its birth, so the Review can say who has it. */
export function reviewHandoverRecord(reviewId: string, roundOrdinal: number): SessionRecordRefV1 {
    return { kind: 'reviewHandover', id: `${reviewId}:${roundOrdinal}` };
}

/** In how many rounds this Agent finished its review of the change. */
export function countRoundsReviewedBy(agentId: string, rounds: ReviewArtifactV1['rounds']): number {
    return rounds.filter(round => round.reviewerIds.some(reviewerId => {
        const outcome = round.reviewerOutcomes?.find(candidate => candidate.reviewerId === reviewerId);
        const reviewer = outcome?.agentId ?? round.reviewerAgentIds?.[reviewerId];
        return reviewer !== undefined && (outcome ? outcome.outcome === 'completed' : round.state === 'completed')
            && areSameAgentRoutingIdentity(reviewer, agentId);
    })).length;
}

type Place = Extract<NonNullable<PluginUiNewSessionSeedV1['placement']>, { kind: 'exactTarget' }> & Readonly<{ directory: string }>;

/** The reviewed folder on its computer, when the person can start there. */
export function readHandoverPlace(handover: ReviewHandover): Place | null {
    const { placement } = handover.seed;
    return placement?.kind === 'exactTarget' && placement.directory ? { ...placement, directory: placement.directory } : null;
}

/** Mounted Review state for a Start with an unconfirmed outcome. */
export type ReviewHandoverAttempt = Readonly<{ work: string; creationKey: SessionCreationKeyV1 }>;

export type ReviewHandoverStart =
    | Readonly<{ kind: 'given' }>
    /** The Session is there, but its message isn't: the message waits in its composer. */
    | Readonly<{ kind: 'messageWaits'; sessionId: string; reason: string }>
    | Readonly<{ kind: 'dismissed' }>
    | Readonly<{ kind: 'associationRefused'; cause: unknown }>
    | Readonly<{ kind: 'machineOffline'; code: 'machine_offline' }>
    /** `settled`: nothing was created, so another try is a new start. */
    | Readonly<{ kind: 'failed'; reason: string; settled: boolean }>;

/** Starts the Session that goes on, with the message and all that was tried. */
export async function startReviewHandover(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    record: SessionRecordRefV1;
    place: Place;
    agentTarget: AgentExecutionTargetV1;
    text: string;
    creationKey: SessionCreationKeyV1;
}>): Promise<ReviewHandoverStart> {
    const { scope } = input.lifetime;
    let recordAssociationKey: Awaited<ReturnType<typeof resolveSessionRecordAssociationKey>>;
    try {
        recordAssociationKey = await resolveSessionRecordAssociationKey({ scope, record: input.record });
    } catch (cause) {
        return { kind: 'associationRefused', cause };
    }
    let dismissed = false;
    try {
        const result = await executeWithInPlaceApprovalReview({
            actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
            onDismissed: () => { dismissed = true; },
            execute: (executor, signal) => executeSessionSpawnNewAction({
                creationKey: input.creationKey, recordAssociationKey, agentTarget: input.agentTarget,
                executionTarget: { serverId: input.place.serverId, machineId: input.place.machineId },
                directory: { kind: 'path', path: input.place.directory },
                initialInput: { text: input.text },
            }, { surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId, actionRequestId: input.creationKey, signal }, executor),
        });
        if (dismissed) return { kind: 'dismissed' };
        const refusal = readSessionSpawnNewFailure(result);
        if (refusal?.code === 'machine_offline') return { kind: 'machineOffline', code: refusal.code };
        if (!result.ok) return { kind: 'failed', reason: resolveSessionSpawnNewActionFailureMessage(result), settled: refusal !== null };
        const spawn = result.result;
        if (spawn.type !== 'success') return { kind: 'failed', reason: resolveSessionSpawnNewResultFailureMessage(spawn), settled: spawn.type !== 'pending' };
        const message = await confirmNewSessionFirstTurn({ sessionId: spawn.sessionId, authorScope: scope, text: input.text }, spawn.initialInput);
        if (message.status === 'accepted' || message.status === 'alreadyAccepted') return { kind: 'given' };
        preserveCreatedSessionDraftAfterUnacceptedFirstTurn({ scope, sessionId: spawn.sessionId, draftText: input.text });
        return { kind: 'messageWaits', sessionId: spawn.sessionId, reason: t(getFirstTurnRefusalLabelKey(message) ?? 'newSession.initialInputNotConfirmed') };
    } catch (error) {
        if (dismissed) return { kind: 'dismissed' };
        return { kind: 'failed', reason: resolveActionExecutionFailureMessage(error, t('common.requestFailed')) ?? t('common.requestFailed'), settled: false };
    }
}
