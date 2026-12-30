import * as React from 'react';

import { useHomeAccountProfiles } from '@/components/account/useHomeAccountProfiles';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { Modal } from '@/modal';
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
    } });
}

/** A press on one line changes that line where it stands: the person's answer, or taking the condition out. */
export function useSessionGoalLineChanges(params: Readonly<{
    goal: SessionWorkStateItem | null;
    /** While the surface is shown; what it started stops with it. */
    active: boolean;
    onSetGoal: ((request: SessionWorkStateGoalSetRequest, signal?: AbortSignal) => Promise<SessionWorkStateGoalOperationResult>) | undefined;
}>): Readonly<{
    busy: boolean;
    leaveOut: (conditionId: string) => void;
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
    const change = React.useCallback(async (request: SessionWorkStateGoalSetRequest, changedMeanwhile: string) => {
        const signal = cancellation.current?.signal;
        if (!onSetGoal || !signal) return;
        setBusy(true);
        const result = await onSetGoal(request, signal)
            .catch((error: unknown) => ({ ok: false as const, error: getErrorMessage(error) || t('session.workState.goal.errorUnknown') }));
        if (signal.aborted) return;
        setBusy(false);
        if (result.ok) return;
        const presentation = resolveSessionGoalFailurePresentation(result, { conditionEdit: true });
        Modal.alert(presentation.title, 'errorCode' in result && result.errorCode === 'goal_revision_conflict' ? changedMeanwhile : presentation.message);
    }, [onSetGoal]);
    const leaveOut = React.useCallback((conditionId: string) => {
        void change({
            conditions: (goal?.conditions ?? []).filter(condition => condition.id !== conditionId),
            expectedRevision: goal?.revision ?? null,
            resumeInactiveWithInitialGoal: false,
        }, t('goalControl.conditions.leaveOutNotSaved'));
    }, [change, goal]);
    const answer = React.useCallback((conditionId: string, said: GoalPersonAnswer) => {
        if (goal?.revision) void change({ conditionAnswer: { conditionId, revision: goal.revision, answer: said } }, t('goalControl.conditions.answerNotSaved'));
    }, [change, goal?.revision]);
    return { busy, leaveOut, answer };
}
