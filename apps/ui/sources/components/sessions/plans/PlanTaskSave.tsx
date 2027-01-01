import * as React from 'react';
import { getSessionInputFailureLabelKey } from '@/components/sessions/pending/sessionInputFailureLabel';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { PlanCardRule } from './PlanCardRule';
import { canCopyPlanTasks, type PlanTaskSaveState } from './planTaskSaveState';

type Line = Readonly<{ icon: IconName; title: string; detail?: string }>;

export function refusalWords(reason: string): string {
    switch (reason) {
        case 'task_plan_batch_too_large': return t('session.planOutput.saveTooMany');
        case 'task_conflict': return t('session.planOutput.saveConflict');
        case 'task_blocker_added_after_start': return t('session.planOutput.saveBegunWaits');
        default: return t('session.planOutput.saveRefused');
    }
}

function lineFor(state: PlanTaskSaveState, count: number, titles: readonly string[], of: 'plan' | 'work'): Line {
    switch (state.kind) {
        case 'unsaved': return { icon: 'check-square', title: t('session.planOutput.tasksPreview', { names: titles }) };
        case 'saving': return { icon: 'check-square', title: t('session.planOutput.savingTasks', { count }) };
        case 'choosing': return { icon: 'check-square', title: state.title, detail: t('plugins.triage.tasks.job.moveWhichIssue') };
        case 'unsure': return { icon: 'warning-circle', title: t('session.planOutput.saveUnsure'), detail: t('session.planOutput.saveUnsureDetail') };
        case 'checking': return { icon: 'check-square', title: t('session.planOutput.checkingSave') };
        case 'absent': return { icon: 'warning-circle', title: t('session.planOutput.notSaved'), detail: t('session.planOutput.notSavedDetail') };
        case 'refused': return { icon: 'warning-circle', title: t('session.planOutput.nothingAdded'), detail: refusalWords(state.reason) };
        case 'saved': return { icon: 'check-square', title: t('session.planOutput.tasksSaved', { count: state.count }), ...(state.fromEarlierPlan ? { detail: t('session.planOutput.savedFromEarlier') } : {}) };
        case 'changed': return { icon: 'warning-circle', title: t('session.planOutput.savedPlanChanged'),
            ...(state.look === 'reading' ? { detail: t('session.planOutput.comparingVersions') } : state.look === 'failed' ? { detail: t('session.planOutput.changesUnavailable') } : {}) };
        case 'deleted': return { icon: 'warning-circle', title: t(of === 'work' ? 'session.planOutput.savedWorkJobDeleted' : 'session.planOutput.savedJobDeleted'), detail: t('session.planOutput.nothingAdded') };
    }
}

/** What saving makes of this plan or running work, and how that went. */
export function PlanTaskSave(props: Readonly<{
    state: PlanTaskSaveState;
    /** What is saved: an agent's plan, or work already under way. */
    of?: 'plan' | 'work';
    /** How many Tasks it becomes. */
    count: number;
    /** A confirmed save can still be shown while the outcome of taking the Tasks is checked. */
    savedCount?: number;
    /** Their titles, named before they are saved. */
    titles?: readonly string[];
    /** The place around it draws the edge. */
    flat?: boolean;
    /** Saves again after a save that added nothing. */
    onSave?: () => void | Promise<unknown>;
    onCheck?: () => void | Promise<void>;
    onOpen?: () => void;
    onSaveAsNew?: () => void | Promise<void>;
    /** Shows what this plan would do to the saved job. Changes nothing. */
    onCompare?: () => void;
    /** Which of the person's Tasks comes into the job, and the way back out of the question. */
    choices?: React.ReactNode;
    onCancelChoice?: () => void;
    testID?: string;
}>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const { state } = props;
    const testID = props.testID ?? 'plan-task-save';
    const line: Line = props.savedCount !== undefined && (state.kind === 'unsure' || state.kind === 'checking')
        ? { icon: 'check-square', title: t('session.planOutput.tasksSavedSentence', { count: props.savedCount }) }
        : lineFor(state, props.count, props.titles ?? [], props.of ?? 'plan');
    const comparing = state.kind === 'changed' && state.look === 'reading';
    // Starting is the card's one main button, so these stay quieter.
    const check = state.kind === 'unsure' && props.onCheck
        ? <RoundButton testID={`${testID}-check`} size="small" display="secondary" title={t('session.planOutput.checkSave')} action={async () => props.onCheck?.()} /> : null;
    const compare = state.kind === 'changed' && props.onCompare
        ? <RoundButton testID={`${testID}-compare`} size="small" display="secondary" loading={comparing} disabled={comparing} title={t('session.planOutput.seeChanges')} onPress={props.onCompare} /> : null;
    const saveAsNew = !comparing && canCopyPlanTasks(state) && props.onSaveAsNew
        ? <RoundButton testID={`${testID}-new`} size="small" display="secondary" title={t('session.planOutput.saveAsNewTasks')} action={async () => props.onSaveAsNew?.()} /> : null;
    const open = (state.kind === 'saved' || state.kind === 'changed') && props.onOpen
        ? <RoundButton testID={`${testID}-open`} size="small" display="secondary" title={t('session.planOutput.openSavedTasks')} onPress={props.onOpen} /> : null;
    const again = (state.kind === 'absent' || state.kind === 'refused') && props.onSave
        ? <RoundButton testID={`${testID}-again`} size="small" display="secondary" title={t('session.planOutput.saveTasks')} action={async () => { await props.onSave?.(); }} /> : null;
    const cancel = state.kind === 'choosing' && props.onCancelChoice
        ? <RoundButton testID={`${testID}-cancel`} size="small" display="secondary" title={t('common.cancel')} onPress={props.onCancelChoice} /> : null;
    const Row = props.flat ? View : PlanCardRule;
    return (
        <Row testID={testID} style={styles.row}>
            <View style={styles.words}>
                <View style={styles.mark}><Icon name={line.icon} size={16} color={theme.colors.text.secondary} /></View>
                <View accessibilityLiveRegion="polite" style={styles.text}>
                    {state.kind === 'unsaved' ? <Text style={styles.quiet} numberOfLines={2}>{line.title}</Text> : <Text style={styles.title}>{line.title}</Text>}
                    {line.detail ? <Text style={styles.quiet}>{line.detail}</Text> : null}
                </View>
            </View>
            {state.kind === 'choosing' && props.choices ? <View style={styles.choices}>{props.choices}</View> : null}
            {cancel || check || again || compare || saveAsNew || open ? <View style={styles.actions}>{cancel}{check}{again}{compare}{saveAsNew}{open}</View> : null}
        </Row>
    );
}

/** The plan started, but its Agent was never told which saved Tasks belong to it. */
export function PlanTasksNotSent({ onSendAgain, error }: Readonly<{ onSendAgain: () => void; error: unknown }>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const failure = getSessionInputFailureLabelKey(error);
    return (
        <PlanCardRule testID="plan-task-links" style={styles.row}>
            <View style={styles.words}>
                <View style={styles.mark}><Icon name="warning-circle" size={16} color={theme.colors.text.secondary} /></View>
                <View accessibilityLiveRegion="polite" style={styles.text}>
                    <Text style={styles.title}>{t('session.planOutput.tasksNotSent')}</Text>
                    {failure ? <Text style={styles.quiet}>{t(failure)}</Text> : null}
                </View>
            </View>
            <View style={styles.actions}>
                <RoundButton testID="plan-task-links-retry" size="small" display="secondary" title={t('session.pendingMessages.actions.sendAgain')} onPress={onSendAgain} />
            </View>
        </PlanCardRule>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    // Buttons stand beside the words and move below them where the card is narrow.
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s10 },
    words: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10, flexGrow: 1, flexShrink: 1, flexBasis: 220 },
    mark: { width: 16, minHeight: 20, alignItems: 'center', justifyContent: 'center' },
    text: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    title: { color: theme.colors.text.primary, ...Typography.variant('body', 'semiBold') },
    quiet: { color: theme.colors.text.secondary, ...Typography.variant('body') },
    choices: { flexBasis: '100%', minWidth: 0 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, marginLeft: 'auto' },
}));
