import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { PlanTaskSaveState } from './planTaskSaveState';
import { PlanVersionChangeView } from './PlanVersionChangeView';

type Line = Readonly<{ icon: IconName; title: string; detail?: string }>;

function refusalWords(reason: string): string {
    switch (reason) {
        case 'task_plan_batch_too_large': return t('session.planOutput.saveTooMany');
        case 'task_conflict': return t('session.planOutput.saveConflict');
        default: return t('session.planOutput.saveRefused');
    }
}

function lineFor(state: PlanTaskSaveState, count: number, titles: readonly string[], of: 'plan' | 'work'): Line {
    switch (state.kind) {
        case 'unsaved': return { icon: 'check-square', title: t('session.planOutput.tasksPreview', { names: titles }) };
        case 'saving': return { icon: 'check-square', title: t('session.planOutput.savingTasks', { count }) };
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
    /** Their titles, named before they are saved. */
    titles?: readonly string[];
    /** The place around it draws the edge. */
    flat?: boolean;
    /** Saves again after a save that added nothing. */
    onSave?: () => void | Promise<unknown>;
    onCheck?: () => void | Promise<void>;
    onOpen?: () => void;
    onSaveAsNew?: () => void | Promise<void>;
    /** Compares this plan with the saved job. Changes nothing. */
    onCompare?: () => void | Promise<void>;
    onUseNewVersion?: () => void | Promise<void>;
    onLeaveChange?: () => void;
    testID?: string;
}>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const { state } = props;
    const testID = props.testID ?? 'plan-task-save';
    const line = lineFor(state, props.count, props.titles ?? [], props.of ?? 'plan');
    const change = state.kind === 'changed' ? state.change : undefined;
    const comparing = state.kind === 'changed' && state.look === 'reading';
    // Starting is the card's one main button, so these stay quieter.
    const check = state.kind === 'unsure' && props.onCheck
        ? <RoundButton testID={`${testID}-check`} size="small" display="secondary" title={t('session.planOutput.checkSave')} action={async () => props.onCheck?.()} /> : null;
    const compare = state.kind === 'changed' && !change && props.onCompare
        ? <RoundButton testID={`${testID}-compare`} size="small" display="secondary" loading={comparing} disabled={comparing} title={t('session.planOutput.seeChanges')} action={async () => props.onCompare?.()} /> : null;
    const saveAsNew = !change && !comparing && (state.kind === 'changed' || state.kind === 'deleted') && props.onSaveAsNew
        ? <RoundButton testID={`${testID}-new`} size="small" display="secondary" title={t('session.planOutput.saveAsNewTasks')} action={async () => props.onSaveAsNew?.()} /> : null;
    const open = !change && (state.kind === 'saved' || state.kind === 'changed') && props.onOpen
        ? <RoundButton testID={`${testID}-open`} size="small" display="secondary" title={t('session.planOutput.openSavedTasks')} onPress={props.onOpen} /> : null;
    const again = (state.kind === 'absent' || state.kind === 'refused') && props.onSave
        ? <RoundButton testID={`${testID}-again`} size="small" display="secondary" title={t('session.planOutput.saveTasks')} action={async () => { await props.onSave?.(); }} /> : null;
    return (
        <View testID={testID} style={[styles.row, props.flat ? styles.flat : null]}>
            <View style={styles.words}>
                <View style={styles.mark}><Icon name={line.icon} size={16} color={theme.colors.text.secondary} /></View>
                <View accessibilityLiveRegion="polite" style={styles.text}>
                    <Text style={state.kind === 'unsaved' ? styles.quiet : styles.title}>{line.title}</Text>
                    {line.detail ? <Text style={styles.quiet}>{line.detail}</Text> : null}
                </View>
            </View>
            {check || again || compare || saveAsNew || open ? <View style={styles.actions}>{check}{again}{compare}{saveAsNew}{open}</View> : null}
            {change ? <PlanVersionChangeView change={change} onUse={props.onUseNewVersion} onLeave={props.onLeaveChange} testID={`${testID}-change`} /> : null}
        </View>
    );
}

/** The plan started, but its Agent was never told which saved Tasks belong to it. */
export function PlanTasksNotSent({ onSendAgain }: Readonly<{ onSendAgain: () => void }>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    return (
        <View testID="plan-task-links" style={styles.row}>
            <View style={styles.words}>
                <View style={styles.mark}><Icon name="warning-circle" size={16} color={theme.colors.text.secondary} /></View>
                <View accessibilityLiveRegion="polite" style={styles.text}>
                    <Text style={styles.title}>{t('session.planOutput.tasksNotSent')}</Text>
                </View>
            </View>
            <View style={styles.actions}>
                <RoundButton testID="plan-task-links-retry" size="small" display="secondary" title={t('session.pendingMessages.actions.sendAgain')} onPress={onSendAgain} />
            </View>
        </View>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    // Buttons stand beside the words and move below them where the card is narrow.
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s10, paddingTop: theme.space.s10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    flat: { paddingTop: 0, borderTopWidth: 0 },
    words: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10, flexGrow: 1, flexShrink: 1, flexBasis: 220 },
    mark: { width: 16, minHeight: 20, alignItems: 'center', justifyContent: 'center' },
    text: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    title: { color: theme.colors.text.primary, ...Typography.variant('body', 'semiBold') },
    quiet: { color: theme.colors.text.secondary, ...Typography.variant('body') },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, marginLeft: 'auto' },
}));
