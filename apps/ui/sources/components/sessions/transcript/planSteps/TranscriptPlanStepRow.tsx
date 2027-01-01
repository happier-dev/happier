import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { ToolCallMessage } from '@happier-dev/session-core/messages';

import { TranscriptFoldHeader } from '@/components/sessions/transcript/fold/TranscriptFoldHeader';
import { formatTranscriptNavigationDuration } from '@/components/sessions/transcript/navigation/transcriptNavigationTimeFormat';
import {
    resolveGroupFailureLabel,
    resolveToolCallsGroupSummary,
} from '@/components/sessions/transcript/toolCalls/units/toolCallsGroupChrome';
import type { TranscriptPlanStepUnitItem } from '@/components/sessions/transcript/turnGrouping/buildTranscriptTurnUnits';
import { ToolOutcomeStatus } from '@/components/tools/shell/presentation/ToolOutcomeStatus';
import { ActivitySpinner, iconMatchedSpinnerSize } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { WordCrossFade } from '@/components/ui/motion/WordCrossFade';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import { workStatusGlyphColor, workStatusWordStyle } from '@/components/work/status/workStatusTreatment';
import { Typography } from '@/constants/Typography';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import { t } from '@/text';
import type { TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';

import { resolveTranscriptPlanStepMark, toolMessageAwaitsApproval } from './transcriptPlanSteps';

const MARK_SIZE_PX = 16;
const NEEDS_YOU_DOT_PX = 8;

/**
 * One plan step's fold row (`by_plan_step`): the state mark, the step's title, its facts and the caret, on the
 * transcript's one fold header. Facts are a call failure, what the step needs from the person, or its duration
 * while the turn runs; never a count of calls.
 */
export const TranscriptPlanStepRow = React.memo(function TranscriptPlanStepRow(props: Readonly<{
    step: TranscriptPlanStepUnitItem;
    toolMessages: readonly ToolCallMessage[];
    sessionId: string;
    approvalRequests?: readonly OpenApprovalArtifactForSession[];
    onSetExpanded: (stepId: string, expanded: boolean) => void;
}> & Pick<TranscriptInteraction, 'permissionDisabledReason' | 'machineOffline' | 'processLost' | 'ownWorkEnd'>) {
    const { theme } = useUnistyles();
    const { step, onSetExpanded } = props;
    const summary = resolveToolCallsGroupSummary({
        toolMessages: props.toolMessages,
        permissionDisabledReason: props.permissionDisabledReason,
        machineOffline: props.machineOffline,
        processLost: props.processLost,
        ownWorkEnd: props.ownWorkEnd,
        approvalRequests: props.approvalRequests,
        sessionId: props.sessionId,
    });
    const awaitsApproval = props.toolMessages.some(toolMessageAwaitsApproval);
    const mark = resolveTranscriptPlanStepMark({
        status: step.status,
        turnRunning: step.turnRunning,
        awaitsApproval,
        failed: summary.status === 'error',
    });
    const onToggle = React.useCallback(() => {
        if (step.foldable) onSetExpanded(step.stepId, !step.expanded);
    }, [onSetExpanded, step.expanded, step.foldable, step.stepId]);

    const needsYouWords = awaitsApproval
        ? t('sessionAgentActivity.attention.permission')
        : mark === 'needsYou' ? t('session.transcriptNavigation.waitingForYou') : null;
    const duration = step.durationMs === null ? null : formatTranscriptNavigationDuration(step.durationMs);
    const trailing = summary.status === 'error' ? (
        <ToolOutcomeStatus testID="transcript-plan-step-failure" label={resolveGroupFailureLabel(summary)}
            glyph="warning-circle" tone="danger" />
    ) : summary.status === 'refused' ? (
        <ToolOutcomeStatus testID="transcript-plan-step-refusal"
            label={summary.refusalLabel ?? t('toolView.actionOutcome.refused')} glyph="minus-circle" tone="quiet" />
    ) : needsYouWords ? (
        <Text style={[styles.fact, workStatusWordStyle('attention')]} numberOfLines={1}>{needsYouWords}</Text>
    ) : duration ? (
        <Text style={styles.fact} numberOfLines={1}>{duration}</Text>
    ) : null;

    return (
        <TranscriptFoldHeader
            testID={`transcript-plan-step:${step.stepId}`}
            caretTestID="transcript-plan-step-caret"
            accessibilityLabel={needsYouWords ? `${step.title}, ${needsYouWords}` : step.title}
            expanded={step.expanded}
            foldable={step.foldable}
            onToggle={onToggle}
            pressFeedback="fill"
            leading={(
                <WordCrossFade wordKey={mark} style={styles.mark}>
                    {mark === 'running' ? (
                        <ActivitySpinner size={iconMatchedSpinnerSize(MARK_SIZE_PX)} color={workStatusGlyphColor(theme.colors, 'neutral')} />
                    ) : mark === 'needsYou' ? (
                        <StatusDot color={workStatusGlyphColor(theme.colors, 'attention')} size={NEEDS_YOU_DOT_PX} />
                    ) : (
                        <Icon
                            name={mark === 'failed' ? 'warning-circle' : mark === 'stopped' ? 'minus-circle' : 'check-circle'}
                            size={MARK_SIZE_PX}
                            color={workStatusGlyphColor(theme.colors, mark === 'failed' ? 'danger' : 'neutral')}
                        />
                    )}
                </WordCrossFade>
            )}
            title={(
                <WordCrossFade wordKey={step.title} style={styles.titleSlot}>
                    <Text style={styles.title} numberOfLines={1}>{step.title}</Text>
                </WordCrossFade>
            )}
            trailing={trailing}
        />
    );
});

const styles = StyleSheet.create((theme) => ({
    mark: {
        width: MARK_SIZE_PX,
        height: MARK_SIZE_PX,
        alignItems: 'center',
        justifyContent: 'center',
    },
    titleSlot: {
        flex: 1,
        minWidth: 0,
    },
    // A step holds Tool calls and thinking rows, which use body semi-bold: the step title is not smaller than them.
    title: {
        color: theme.colors.text.primary,
        ...Typography.variant('body', 'semiBold'),
    },
    fact: {
        color: theme.colors.text.tertiary,
        ...Typography.variant('meta'),
        ...Typography.tabular(),
    },
}));
