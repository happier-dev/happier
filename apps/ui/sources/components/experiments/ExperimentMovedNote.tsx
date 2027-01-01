import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useWorkflowRun } from '@/sync/domains/state/storage';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { t } from '@/text';

import { describeExperimentConfirmation } from './experimentCopy';
import { readExperimentBestValue, type ExperimentView } from './experimentView';
import { useExperimentRunView } from './useExperimentRunView';

/** What the round before kept, and how it was measured there: null when it kept nothing. */
export type ExperimentRoundBefore = Readonly<{ kept: Readonly<{ value: number | null }> | null }>;

/**
 * This round runs on another computer, so what the round before kept was measured here first. The number from there
 * stands only in this note: nothing on the page is compared with it.
 */
export function ExperimentMovedNote(props: Readonly<{ view: ExperimentView; before: ExperimentRoundBefore | null }>) {
    const { view: { moved, measure, end }, before } = props;
    const { theme } = useUnistyles();
    if (!moved) return null;
    const going = end === null;
    const fromStart = before === null ? moved.sameAsToday : before.kept === null;
    const value = moved.value === null ? null : measure.format(moved.value);
    const there = before?.kept?.value == null ? null : measure.format(before.kept.value);
    const status = moved.confirmationStatus;
    const couldNotMeasure = t('experiments.moved.unmeasuredLine', { reason: moved.reason?.replace(/[.。]$/u, '') ?? null });
    const [title, line] = status !== undefined && status !== 'held'
        ? [describeExperimentConfirmation(status, false), value === null ? couldNotMeasure : t('experiments.moved.otherLine', { value })]
        : value === null
        ? [t(fromStart ? 'experiments.moved.startUnmeasured' : 'experiments.moved.unmeasured'), couldNotMeasure]
        : fromStart ? [t('experiments.moved.start', { going }), t('experiments.moved.startLine', { value })]
        : value === there ? [t('experiments.moved.same', { value, going }), t('experiments.moved.sameLine')]
        : [t('experiments.moved.other', { value, there, going }), t('experiments.moved.otherLine', { value })];
    return (
        <View testID="experiment-moved" accessibilityLiveRegion="polite" style={styles.note}>
            <Icon name="arrows-clockwise" size={ICON_SIZE.sm} color={theme.colors.text.primary} />
            <View style={styles.words}>
                <Text variant="body" emphasis="semiBold">{title}</Text>
                <Text variant="body" style={styles.quiet}>{line}</Text>
            </View>
        </View>
    );
}

/** The same note over the round before, as far as this Account may still read it; until then it says only what was measured here. */
export function ExperimentRunMovedNote(props: Readonly<{ view: ExperimentView; runId: string; accountLifetime: ServerAccountScopeLifetime }>) {
    const { view, runId, accountLifetime } = props;
    const run = useWorkflowRun(runId, { scope: accountLifetime.scope })?.summary;
    return run ? <ReadRoundBefore view={view} run={run} accountLifetime={accountLifetime} /> : <ExperimentMovedNote view={view} before={null} />;
}

function ReadRoundBefore(props: Readonly<{ view: ExperimentView; run: WorkflowRunSummaryV1; accountLifetime: ServerAccountScopeLifetime }>) {
    const { view: there, experiment } = useExperimentRunView({ run: props.run, accountLifetime: props.accountLifetime, title: '', maxTries: null });
    const before = there === null || experiment === null ? null
        : { kept: experiment.keptVersion.status === 'kept' ? { value: readExperimentBestValue(there) ?? there.before.value } : null };
    return <ExperimentMovedNote view={props.view} before={before} />;
}

const styles = StyleSheet.create((theme) => ({
    note: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingVertical: theme.space.s10, paddingHorizontal: theme.space.s14, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    words: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
