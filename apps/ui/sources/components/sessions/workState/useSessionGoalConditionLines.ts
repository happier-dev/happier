import * as React from 'react';
import { readWorkflowGoalReviewSourceV1 } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';
import { readWorkflowGoalReviewVerdictsV1 } from '@happier-dev/protocol/workflows/workflowGoalEvaluationV1';

import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { useHomeAccountProfiles } from '@/components/account/useHomeAccountProfiles';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { Modal } from '@/modal';
import { readAppReviewRoundEvidence } from '@/sync/api/reviews/detail';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import { createWorkflowInvocationRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { resolveSessionGoalFailurePresentation } from '@/sync/ops/sessionGoalOperationFailure';
import { t } from '@/text';
import { getErrorMessage } from '@/utils/errors/getErrorMessage';

import type { GoalPersonAnswer } from './SessionGoalConditions';
import { buildSessionGoalConditionViews, readGoalConditionPeople } from './sessionGoalConditionViews';
import type { SessionWorkStateGoalOperationResult, SessionWorkStateGoalSetRequest } from './sessionGoalMutationModel';

const NONE: ReturnType<typeof buildSessionGoalConditionViews> = { items: [], past: [] };

type ReviewVerdicts = Awaited<ReturnType<typeof readWorkflowGoalReviewVerdictsV1>>;

/** What the Reviews a Goal names say to whoever looks, read when the lines show and again when the Goal changes. */
function useGoalReviewVerdicts(goal: SessionWorkStateItem | null, serverId: string | null, accountId: string | undefined): ReviewVerdicts | undefined {
    const [read, setRead] = React.useState<Readonly<{ asked: string; verdicts: ReviewVerdicts }> | null>(null);
    const conditions = goal?.conditions?.filter(condition => readWorkflowGoalReviewSourceV1(condition)) ?? [];
    const asked = goal?.revision && serverId && accountId && conditions.length > 0
        ? JSON.stringify([serverId, accountId, goal.revision, goal.status, conditions]) : null;
    React.useEffect(() => {
        if (asked === null || !goal?.revision || !serverId || !accountId) return;
        const controller = new AbortController();
        void readWorkflowGoalReviewVerdictsV1({ revision: goal.revision, conditions },
            round => readAppReviewRoundEvidence({ serverId, accountId }, round, controller.signal)
        ).then(verdicts => { if (!controller.signal.aborted) setRead({ asked, verdicts }); }, () => {
            // The reader settles its own refusals. Without its answer the lines keep saying that it isn't known.
        });
        return () => controller.abort();
        // `asked` holds everything the read depends on.
    }, [asked]);
    return read?.asked === asked ? read?.verdicts : undefined;
}

/** A Goal's conditions as the Goal control and the conversation show them, with the names of who answered. */
export function useSessionGoalConditionLines(params: Readonly<{
    goal: SessionWorkStateItem | null;
    serverId: string | null;
    viewerAccountId: string | undefined;
    /** Before the run that gave an answer opens. */
    onOpening?: () => void;
}>): ReturnType<typeof buildSessionGoalConditionViews> {
    const { goal, onOpening, serverId, viewerAccountId } = params;
    const router = useRouter();
    // Only somebody else's answer needs a name looked up.
    const others = React.useMemo(
        () => readGoalConditionPeople(goal).filter(accountId => accountId !== viewerAccountId), [goal, viewerAccountId]);
    const people = useHomeAccountProfiles(serverId, others, viewerAccountId);
    const reviews = useGoalReviewVerdicts(goal, serverId, viewerAccountId);
    if (goal === null) return NONE;
    return buildSessionGoalConditionViews(goal, invocation => {
        onOpening?.();
        router.push(createWorkflowInvocationRoute(
            invocation.runId, invocation.invocationRecordId, serverId, invocation.invocationAttempt,
        ) as Href);
    }, { now: Date.now(), isYou: accountId => accountId === viewerAccountId, nameOf: accountId => {
        if (accountId === viewerAccountId) return t('session.collaboration.pane.you');
        const profile = people.get(accountId)?.profile;
        return profile ? formatAccountDisplayName(profile) : null;
    } }, round => {
        onOpening?.();
        router.push(reviewViewRoute(round.reviewId, {
            roundOrdinal: round.roundOrdinal, ...(serverId === null ? {} : { serverId }),
        }) as Href);
    }, reviews);
}

/** A press on one line changes that line where it stands: the person's answer, or taking the condition out. */
export function useSessionGoalLineChanges(params: Readonly<{
    goal: SessionWorkStateItem | null;
    /** While the surface is shown; what it started stops with it. */
    active: boolean;
    onSetGoal: ((request: SessionWorkStateGoalSetRequest, signal?: AbortSignal) => Promise<SessionWorkStateGoalOperationResult>) | undefined;
}>): Readonly<{
    busy: boolean;
    /** Whether it was saved; a refusal is said here, and the caller keeps the person's words. */
    save: (request: SessionWorkStateGoalSetRequest) => Promise<boolean>;
    leaveOut: (conditionId: string, reason?: string) => void;
    answer: (conditionId: string, answer: GoalPersonAnswer) => void;
}> {
    const { active, goal, onSetGoal } = params;
    const [busy, setBusy] = React.useState(false);
    const cancellation = React.useRef<AbortController | null>(null);
    React.useEffect(() => {
        if (!active) return;
        const controller = new AbortController();
        cancellation.current = controller;
        return () => {
            controller.abort();
            cancellation.current = null;
            setBusy(false);
        };
    }, [active]);
    const change = React.useCallback(async (request: SessionWorkStateGoalSetRequest, changedMeanwhile = t('goalControl.conditions.changedMeanwhile')): Promise<boolean> => {
        const signal = cancellation.current?.signal;
        if (!onSetGoal || !signal) return false;
        setBusy(true);
        const result = await onSetGoal(request, signal)
            .catch((error: unknown) => ({ ok: false as const, error: getErrorMessage(error) || t('session.workState.goal.errorUnknown') }));
        if (signal.aborted) return result.ok;
        setBusy(false);
        if (result.ok) return true;
        const presentation = resolveSessionGoalFailurePresentation(result, { conditionEdit: true });
        Modal.alert(presentation.title, 'errorCode' in result && result.errorCode === 'goal_revision_conflict' ? changedMeanwhile : presentation.message);
        return false;
    }, [onSetGoal]);
    const leaveOut = React.useCallback((conditionId: string, reason?: string) => {
        void change({
            conditions: (goal?.conditions ?? []).filter(condition => condition.id !== conditionId),
            ...(reason ? { conditionChangeReason: reason } : {}),
            expectedRevision: goal?.revision ?? null,
            resumeInactiveWithInitialGoal: false,
        }, t('goalControl.conditions.leaveOutNotSaved'));
    }, [change, goal]);
    const answer = React.useCallback((conditionId: string, said: GoalPersonAnswer) => {
        if (goal?.revision) void change({ conditionAnswer: { conditionId, revision: goal.revision, answer: said } }, t('goalControl.conditions.answerNotSaved'));
    }, [change, goal?.revision]);
    return { busy, save: change, leaveOut, answer };
}
