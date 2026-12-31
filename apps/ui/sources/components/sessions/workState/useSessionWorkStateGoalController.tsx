import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Modal } from '@/modal';
import { Text } from '@/components/ui/text/Text';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { t } from '@/text';
import { resolveSessionGoalFailurePresentation } from '@/sync/ops/sessionGoalOperationFailure';

import type { GoalActionCapabilities } from './goalActionVisibility';
import { SessionGoalControlContent } from './SessionGoalControlContent';
import {
    GOAL_CONFIRMATION_TIMEOUT_MS,
    IDLE_GOAL_CONFIRMATION,
    beginGoalConfirmation,
    goalSignature,
    isNoOpGoalMutation,
    markGoalConfirmationSlow,
    resolveGoalConfirmation,
    type SessionWorkStateGoalOperationResult,
    type SessionWorkStateGoalSetRequest,
} from './sessionGoalMutationModel';
import {
    omitGoalItemFromSnapshot,
    resolveEditableGoalItem,
    resolveGoalCreationControlsVisible,
    resolveGoalManagementControlsVisible,
} from './sessionGoalSelectors';
import { SessionTaskListContent } from './SessionTaskListContent';
import { groupSessionWorkStateItems } from './sessionWorkStatePresentation';
import type { SessionWorkStateSnapshot } from './sessionWorkStateTypes';

// Re-exported for the chip/popover/content surfaces that consume these contracts through the
// controller barrel (single import site preserved; the definitions now live in the mutation model).
export type { SessionWorkStateGoalOperationResult, SessionWorkStateGoalSetRequest };

/**
 * Single owner of the session goal/work-state popover behavior (draft, busy, mutations, dirty-close
 * guard, and content render). Both the above-input work-state badge popover and the AgentInput goal
 * chip popover consume this controller so there is exactly one editable-goal implementation (D4 —
 * single goal read/edit seam in the UI).
 */
export function useSessionWorkStateGoalController(params: Readonly<{
    open: boolean;
    snapshot: SessionWorkStateSnapshot | null;
    editableGoal: boolean;
    /**
     * Provider capability profile for the set-first-goal form (no goal item yet). Restricts the
     * control surface (e.g. Claude: edit/clear only, no budget). Ignored once a goal item carries
     * its own `goalCapabilities`.
     */
    goalActionCapabilityFallback?: GoalActionCapabilities | null;
    /**
     * Live agent activity, rendered between the goal controls and the task list, or `null` when
     * this session has nothing running.
     *
     * Owned by `useSessionWorkStateActivitySection` — every kind, from the one unified model — so
     * the goal controller only slots it and stays focused on goal editing. The key is `activity`
     * and not `workflow` because it carries subagents and background commands too.
     *
     * **`null` means absent, and that is load-bearing.** A section that renders nothing must not
     * reach this list: a React element is truthy whether or not it paints, so an always-supplied
     * slot earned a divider and suppressed nothing, which is precisely the pair of defects r4.2
     * removed. The host decides presence during its own render; there is no "…but it was empty"
     * correction, because a correction can only arrive after a frame has already been shown.
     */
    activitySection?: React.ReactNode;
    /**
     * Whether this surface is allowed to show the set-first-goal form when no goal exists yet.
     * The AgentInput goal chip is the creation affordance; the above-composer work-state popover
     * should only show goal controls once there is an actual goal to inspect/edit.
     */
    showEmptyGoalControls?: boolean;
    onRequestClose: () => void;
    onSetGoal?: (request: SessionWorkStateGoalSetRequest) => Promise<SessionWorkStateGoalOperationResult>;
    onClearGoal?: () => Promise<SessionWorkStateGoalOperationResult>;
}>): Readonly<{
    content: React.ReactNode;
    guardedRequestClose: () => Promise<void>;
    dirty: boolean;
    /** Whether the content includes the goal controls, and with them a text field to focus. */
    showsGoalControls: boolean;
}> {
    const { theme } = useUnistyles();
    const goal = resolveEditableGoalItem(params.snapshot);
    const allowEmptyGoalControls = params.showEmptyGoalControls ?? true;
    const renderGoalControls = allowEmptyGoalControls
        ? resolveGoalCreationControlsVisible({ editableGoal: params.editableGoal })
        : resolveGoalManagementControlsVisible({ editableGoal: params.editableGoal, snapshot: params.snapshot });
    const taskListSnapshot = renderGoalControls ? omitGoalItemFromSnapshot(params.snapshot, goal?.id ?? null) : params.snapshot;
    const [draftObjective, setDraftObjective] = React.useState(goal?.title ?? '');
    const [busy, setBusy] = React.useState(false);
    // After an acknowledged set, hold a "setting goal…" pending confirmation keyed by the goal
    // signature at request time, so we can detect when the work-state actually reflects the change
    // (H4). If the confirmation is slow (G-5: the /goal inject is often queued behind an in-flight
    // turn) the pending state stays and only its copy softens — it never becomes an error.
    const [confirmation, setConfirmation] = React.useState(IDLE_GOAL_CONFIRMATION);
    const currentSignature = goalSignature(goal);

    React.useEffect(() => {
        if (!params.open) return;
        setDraftObjective(goal?.title ?? '');
    }, [goal?.title, params.open]);

    const open = params.open;
    const onRequestClose = params.onRequestClose;
    const onSetGoal = params.onSetGoal;
    const onClearGoal = params.onClearGoal;

    // Confirmation: once the work-state signature moves off the captured baseline, the mutation has
    // been observed natively — close the popover and drop the pending state.
    React.useEffect(() => {
        if (!open || confirmation.phase !== 'pending') return;
        if (resolveGoalConfirmation(confirmation, currentSignature).phase === 'idle') {
            setConfirmation(IDLE_GOAL_CONFIRMATION);
            onRequestClose();
        }
    }, [confirmation, currentSignature, onRequestClose, open]);

    // Timeout: if confirmation is slow (commonly the /goal inject is queued behind an in-flight turn),
    // do NOT tear the pending state down or raise an error — soften the copy and keep waiting. It
    // auto-resolves the moment the native work-state confirms.
    React.useEffect(() => {
        if (confirmation.phase !== 'pending' || confirmation.slow) return;
        const timer = setTimeout(() => {
            setConfirmation((prev) => markGoalConfirmationSlow(prev));
        }, GOAL_CONFIRMATION_TIMEOUT_MS);
        return () => clearTimeout(timer);
    }, [confirmation]);

    const pending = confirmation.phase === 'pending';
    const confirmationSlow = pending && confirmation.slow;
    const mutating = busy || pending;
    // While a mutation is in flight or pending confirmation the draft is committed; do not treat it
    // as unsaved work for the dirty-close guard.
    const dirty = !mutating && draftObjective.trim() !== (goal?.title ?? '').trim();

    const guardedRequestClose = React.useCallback(async () => {
        if (dirty) {
            const discard = await Modal.confirm(
                t('session.workState.dirtyCloseTitle'),
                t('session.workState.dirtyCloseBody'),
                { confirmText: t('common.discard'), destructive: true },
            );
            if (!discard) return;
        }
        onRequestClose();
    }, [dirty, onRequestClose]);

    const runGoalMutation = React.useCallback(async (request: SessionWorkStateGoalSetRequest) => {
        if (!onSetGoal) return;
        const baseline = goalSignature(goal);
        setBusy(true);
        const noOp = isNoOpGoalMutation(goal, request);
        try {
            const result = await onSetGoal(request);
            if (result.ok) {
                if (noOp) {
                    // No native work-state change will arrive (the source dedupes), so do not
                    // strand the popover in "setting goal…" — the request is already satisfied.
                    onRequestClose();
                } else {
                    // Keep the popover open in a pending state until the native work-state confirms.
                    setConfirmation(beginGoalConfirmation(baseline));
                }
            } else {
                onRequestClose();
                const presentation = resolveSessionGoalFailurePresentation(result);
                Modal.alert(presentation.title, presentation.message);
            }
        } finally {
            setBusy(false);
        }
    }, [goal, onRequestClose, onSetGoal]);

    const clearGoal = React.useCallback(async () => {
        if (!onClearGoal) return;
        // U-2: confirm BEFORE closing the popover so declining the destructive prompt keeps the
        // surface open instead of dismissing it out from under the user.
        const confirmed = await Modal.confirm(
            t('session.workState.goal.clearTitle'),
            t('session.workState.goal.clearBody'),
            { confirmText: t('session.workState.goal.clear'), destructive: true },
        );
        if (!confirmed) return;
        onRequestClose();
        setBusy(true);
        try {
            const result = await onClearGoal();
            if (!result.ok) {
                const presentation = resolveSessionGoalFailurePresentation(result);
                Modal.alert(presentation.title, presentation.message);
            }
        } finally {
            setBusy(false);
        }
    }, [onClearGoal, onRequestClose]);

    const resumeGoal = React.useCallback(async () => {
        if (goal?.statusReason !== 'budgetLimited') {
            await runGoalMutation({ status: 'active' });
            return;
        }

        const confirmed = await Modal.confirm(
            t('session.workState.goal.statusBudgetLimited'),
            t('session.workState.goal.budgetReachedBody'),
            {
                cancelText: t('common.cancel'),
                confirmText: t('session.workState.goal.removeBudgetAndResume'),
            },
        );
        if (!confirmed) return;

        await runGoalMutation({ status: 'active', tokenBudget: null });
    }, [goal?.statusReason, runGoalMutation]);

    // U-7: goal / workflow / tasks stack with a hairline divider between present sections instead of
    // one uniform gap, so a busy popover reads as distinct landmarks rather than "soup".
    const taskGroups = groupSessionWorkStateItems(taskListSnapshot);
    const hasTasks =
        taskGroups.active.length > 0
        || taskGroups.pending.length > 0
        || taskGroups.blockedPaused.length > 0
        || taskGroups.done.length > 0;
    const mainSections: { key: string; node: React.ReactNode }[] = [];
    if (renderGoalControls) {
        mainSections.push({
            key: 'goal',
            node: (
                <SessionGoalControlContent
                    goal={goal}
                    capabilityFallback={params.goalActionCapabilityFallback ?? null}
                    draftObjective={draftObjective}
                    onDraftObjectiveChange={setDraftObjective}
                    onSave={(budgetDraft) => {
                        const objective = draftObjective.trim();
                        if (!objective) return;
                        const request: {
                            objective: string;
                            status?: 'active';
                            tokenBudget?: number | null;
                            resumeInactiveWithInitialGoal: false;
                        } = { objective, resumeInactiveWithInitialGoal: false };
                        if (goal?.status === 'complete' || goal?.statusReason === 'budgetLimited') {
                            request.status = 'active';
                        }
                        if (budgetDraft.tokenBudgetChanged) {
                            request.tokenBudget = budgetDraft.tokenBudget;
                        }
                        void runGoalMutation(request);
                    }}
                    onPause={() => { void runGoalMutation({ status: 'paused' }); }}
                    onResume={() => { void resumeGoal(); }}
                    onComplete={() => { void runGoalMutation({ status: 'complete' }); }}
                    onClear={clearGoal}
                    onCancel={() => { void guardedRequestClose(); }}
                    busy={mutating}
                />
            ),
        });
    }
    const hasActivity = params.activitySection != null;
    if (hasActivity) {
        mainSections.push({ key: 'activity', node: params.activitySection });
    }
    if (hasTasks) {
        mainSections.push({
            key: 'tasks',
            node: (
                <SessionTaskListContent
                    snapshot={taskListSnapshot}
                    primaryItemId={taskListSnapshot?.primaryItemId ?? null}
                />
            ),
        });
    }
    // U-15: nothing to show (no goal, no activity, no tasks) renders a muted placeholder instead of
    // an empty padded box. Transient status rows (pending/slow) do not count as content. Every term
    // is known during this render, so the placeholder and the content it contradicts can never be
    // committed in the same frame.
    const showEmptyPlaceholder =
        !renderGoalControls && !hasTasks && !hasActivity && !pending && !confirmationSlow;

    const content = (
        <View
            testID="session-work-state-popover"
            style={styles.content}
        >
            {pending ? (
                <View testID="session-goal-pending" style={styles.statusRow}>
                    <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                    <Text style={[styles.pendingText, { color: theme.colors.text.secondary }]}>
                        {t('session.workState.goal.pending')}
                    </Text>
                </View>
            ) : null}
            {confirmationSlow ? (
                <View testID="session-goal-pending-slow" style={styles.statusRow}>
                    <Text style={[styles.slowText, { color: theme.colors.text.secondary }]}>
                        {t('session.workState.goal.stillWaiting')}
                    </Text>
                </View>
            ) : null}
            {mainSections.map((section, index) => (
                <React.Fragment key={section.key}>
                    {index > 0 ? (
                        <View
                            testID={`session-work-state-divider-${section.key}`}
                            style={[styles.sectionDivider, { backgroundColor: theme.colors.border.default }]}
                        />
                    ) : null}
                    {section.node}
                </React.Fragment>
            ))}
            {showEmptyPlaceholder ? (
                <Text
                    testID="session-work-state-empty"
                    style={[styles.emptyText, { color: theme.colors.text.tertiary }]}
                >
                    {t('session.workState.emptyPlaceholder')}
                </Text>
            ) : null}
        </View>
    );

    return { content, guardedRequestClose, dirty, showsGoalControls: renderGoalControls };
}

const styles = StyleSheet.create(() => ({
    content: {
        gap: 16,
        minWidth: 0,
        maxWidth: '100%',
        paddingHorizontal: 14,
        paddingTop: 12,
        paddingBottom: 14,
    },
    statusRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    pendingText: {
        fontSize: 13,
        fontWeight: '600',
    },
    slowText: {
        fontSize: 12,
        fontWeight: '500',
    },
    sectionDivider: {
        height: StyleSheet.hairlineWidth,
        marginVertical: 2,
    },
    emptyText: {
        fontSize: 13,
        fontWeight: '500',
        paddingVertical: 8,
    },
}));
