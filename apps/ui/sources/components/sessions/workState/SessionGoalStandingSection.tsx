import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { formatWorkflowProblemMessage, resolveWorkflowRunProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Typography } from '@/constants/Typography';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { resolveSessionGoalFailurePresentation } from '@/sync/ops/sessionGoalOperationFailure';
import { t } from '@/text';

import type { SessionGoalStanding, SessionGoalStopReason } from './useSessionGoalStanding';

/** Why the work toward a goal ended, in a few words. */
export function describeSessionGoalStopReason(reason: SessionGoalStopReason): string {
    switch (reason.code) {
        case 'rounds': return t('goalControl.standing.rounds', { count: reason.rounds });
        case 'noProgress': return t('goalControl.standing.checks', { count: reason.checks });
        case 'budget': return t('goalControl.standing.budget');
        case 'secondOpinion': return t('goalControl.standing.secondOpinion');
        case 'goalChanged': return t('goalControl.standing.goalChanged');
        case 'notTaken': return describeSessionGoalRefusal(reason).title;
        case 'agentFinished': return t('goalControl.standing.agentFinished');
        case 'interrupted': return t('goalControl.standing.interrupted');
        case 'failed': return t('goalControl.standing.failed');
        case 'notChecked': return t('goalControl.standing.notChecked');
    }
}

/** A Run names its failure by a code alone, which only the Run's own presentation words. */
function describeStopCause(cause: unknown): string {
    const run = typeof cause === 'string' ? resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode: cause }) : null;
    return run?.message ?? formatWorkflowProblemMessage(cause);
}

/**
 * Why a goal kept for the agent didn't go through, as a refused save says it. The agent may have taken it all the
 * same, when only Happier's record of it failed.
 */
function describeSessionGoalRefusal(reason: Extract<SessionGoalStopReason, { code: 'notTaken' }>): Readonly<{ title: string; message: string | null }> {
    const { title, message } = resolveSessionGoalFailurePresentation({
        ok: false, error: reason.cause, errorCode: reason.cause, ...(reason.failure ? { goalControlFailure: reason.failure } : {}),
    });
    const settled = reason.failure !== undefined && title !== t('common.error') && title !== t('session.workState.notChangedTitle');
    return { title: settled ? title : t('goalControl.standing.notTaken'), message: message === t('errors.unknownError') ? null : message };
}

/**
 * Where the saved goal stands when nobody is working on it, and the one way on: Start now, Resume, or
 * Continue beneath the reason it stopped. A goal that is being worked on, is reached or isn't read yet
 * says nothing here; the control's own status word covers those.
 */
export const SessionGoalStandingSection = React.memo(function SessionGoalStandingSection(props: Readonly<{
    standing: SessionGoalStanding;
    paused: boolean;
    /** Null where this person can't start work in the Session. */
    onStart: (() => void) | null;
    /** Null where the agent has no resume of its own. */
    onResume: (() => void) | null;
    /** Gives the agent the same goal again. Null where this person can't change it. */
    onSetAgain: (() => void) | null;
    /** Null where this goal has no budget to change. */
    onChangeBudget: (() => void) | null;
    onOpenRun: ((runId: string) => void) | null;
    /** The conditions that aren't met or known yet, by name. */
    missing?: readonly string[];
    /** A condition still shows an answer from before the Goal was changed; the next check gives a new one. */
    checkedAgain?: boolean;
    starting: boolean;
    disabled: boolean;
    error: string | null;
}>) {
    const { standing } = props;
    if (!props.paused && standing.kind !== 'notStarted' && standing.kind !== 'stopped') return null;
    const reason = !props.paused && standing.kind === 'stopped' ? standing.reason : null;
    const runId = reason?.runId;
    const onOpenRun = props.onOpenRun;
    const refusal = reason?.code === 'notTaken' ? describeSessionGoalRefusal(reason).message : null;
    // A spent budget stops the next round at once, so the way on is the budget, not another start.
    const action = props.paused
        ? { id: 'resume', label: t('session.workState.goal.resume'), run: props.onResume }
        : reason?.code === 'budget'
            ? { id: 'budget', label: t('goalControl.standing.changeBudget'), run: props.onChangeBudget }
            : reason?.code === 'notTaken'
                ? { id: 'set-again', label: t('common.retry'), run: props.onSetAgain }
                : { id: 'start', label: reason ? t('common.continue') : t('goalControl.standing.start'), run: props.onStart };
    return (
        <View testID="session-goal-standing" style={styles.root}>
            <View style={styles.row}>
                <View style={styles.words}>
                    {reason ? (
                        <>
                            <Text testID="session-goal-standing-reason" style={styles.reason}>{describeSessionGoalStopReason(reason)}</Text>
                            <Text testID="session-goal-standing-open" style={styles.detail}>
                                {t('goalControl.standing.stillOpen')}
                                {props.checkedAgain && !props.missing?.length ? ` · ${t('goalControl.standing.checkedAgain')}` : null}
                            </Text>
                        </>
                    ) : (
                        <Text style={styles.detail}>
                            {t(props.paused ? 'goalControl.standing.paused'
                                : standing.kind === 'notStarted' && standing.waitsForStart ? 'goalControl.standing.waitsForStart'
                                    : 'goalControl.standing.notStarted')}
                        </Text>
                    )}
                </View>
                {action.run ? (
                    <RoundButton
                        testID={`session-goal-standing-${action.id}`}
                        size="small"
                        title={action.label}
                        disabled={props.disabled}
                        loading={props.starting}
                        onPress={action.run}
                    />
                ) : null}
            </View>
            {reason && props.missing?.length ? (
                <Text testID="session-goal-standing-missing" style={styles.detail}>
                    {t('goalControl.conditions.missing', { names: props.missing.join(', ') })}
                </Text>
            ) : null}
            {reason?.code === 'failed' || reason?.code === 'notChecked' ? (
                <Text testID="session-goal-standing-cause" style={styles.detail}>{describeStopCause(reason.cause)}</Text>
            ) : null}
            {reason?.code === 'notChecked' ? (
                <Text testID="session-goal-standing-next" style={styles.detail}>{t('goalControl.standing.notCheckedNext')}</Text>
            ) : null}
            {refusal ? <Text testID="session-goal-standing-refusal" style={styles.detail}>{refusal}</Text> : null}
            {runId && onOpenRun ? (
                <View style={styles.link}>
                    <TextLinkButton
                        testID="session-goal-standing-open-run"
                        size="meta"
                        label={t('goalControl.standing.openRun')}
                        onPress={() => onOpenRun(runId)}
                    />
                </View>
            ) : null}
            {props.error ? (
                <Text testID="session-goal-standing-error" accessibilityRole="alert" style={styles.error}>{props.error}</Text>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s6, minWidth: 0 },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    words: { flex: 1, minWidth: 0, gap: 2 },
    reason: { ...Typography.variant('label', 'semiBold'), color: theme.colors.text.primary },
    detail: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    link: { alignSelf: 'flex-start' },
    error: { ...Typography.variant('meta'), color: theme.colors.state.danger.textForeground },
}));
