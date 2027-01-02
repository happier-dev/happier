import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { formatBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { parseWorkflowLiteralEngineSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';

import { useRoleRailItems } from '@/components/roles/rail/useRoleRailItems';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { SelectableRow } from '@/components/ui/lists/SelectableRow';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { leadStepAgents } from './leadStepAgents';
import type { PlanSharedStep, PlanSharedStepAssignment, PlanSharedWorkflowEdit, PlanSharedWorkflowModel } from './planSharedWorkflow';
import { usePlanMachineAgentOptions } from './usePlanMachineAgentOptions';
import type { PlanSharedStepWho } from './usePlanSharedStepWho';

type Home = NonNullable<PlanSharedWorkflowModel['home']>;

export function describePlanSharedStepWhen(when: PlanSharedStep['when']): string {
    if (when.kind === 'pieces') return when.pieces.length === 1 ? when.pieces[0]!.title : t('session.planOutput.sharedSteps.pieces', { count: when.pieces.length });
    return t(when.kind === 'always' ? 'session.planOutput.sharedSteps.always' : 'session.planOutput.sharedSteps.setInWorkflow');
}

/** What one step is called, who does it and for which parts; every change counts at once. */
export function PlanSharedStepWindow(props: Readonly<{
    step: PlanSharedStep;
    pieces: PlanSharedWorkflowModel['pieces'];
    home?: Home;
    who: PlanSharedStepWho | null;
    sheet: boolean;
    /** The steps stand under each other, so a move goes up or down. */
    vertical: boolean;
    testID: string;
    onEdit: (command: PlanSharedWorkflowEdit) => void;
    onMoreAgents: () => void;
    onOpenAsWorkflow?: () => void;
    /** Missing at the end of the row, and where the step has to stay. */
    onMoveEarlier?: () => void;
    onMoveLater?: () => void;
    onLeaveOut?: () => void;
}>) {
    const { step, pieces, testID, sheet, home, onEdit } = props;
    const { theme } = useUnistyles();
    const [name, setName] = React.useState(step.name);
    const [open, setOpen] = React.useState<'who' | 'when' | null>(null);
    const toggle = (fold: 'who' | 'when') => setOpen(shown => shown === fold ? null : fold);
    const choose = (assignment: PlanSharedStepAssignment) => {
        onEdit({ kind: 'who', blockId: step.id, assignment });
        setOpen(null);
    };
    const chosen = step.when.kind === 'pieces' ? step.when.pieces.map(({ id }) => id) : [];
    return (
        <>
            <Text style={styles.label}>{t('common.name')}</Text>
            <FieldTextInput testID={`${testID}-name`} value={name} accessibilityLabel={t('common.name')} onChangeText={next => {
                setName(next);
                if (next.trim()) onEdit({ kind: 'rename', blockId: step.id, name: next });
            }} />
            <View style={styles.folds}>
                {step.who ? <Fold title={t('session.planOutput.sharedSteps.who')} value={props.who?.label ?? null} icon={props.who?.icon} sheet={sheet} testID={`${testID}-who`}
                    open={open === 'who'} onPress={home ? () => toggle('who') : undefined}>
                    {open === 'who' && home ? <WhoChoices who={step.who} home={home} testID={testID} onChoose={choose} onMore={props.onMoreAgents} /> : null}
                </Fold> : null}
                {step.required ? <View style={styles.required}>
                    <View style={styles.requiredMark}><Icon name="lock" size={14} color={theme.colors.text.secondary} /></View>
                    <Text style={styles.requiredText}>{step.required.reason}</Text>
                </View> : step.when.kind === 'editor' ? <Fold title={t('session.planOutput.sharedSteps.when')} value={describePlanSharedStepWhen(step.when)} sheet={sheet} testID={`${testID}-when`}
                    onPress={props.onOpenAsWorkflow} />
                : pieces.length ? <Fold title={t('session.planOutput.sharedSteps.when')} value={describePlanSharedStepWhen(step.when)} sheet={sheet} testID={`${testID}-when`}
                    open={open === 'when'} onPress={() => toggle('when')}>
                    {open === 'when' ? <>
                        <Choice testID={`${testID}-when-always`} title={t('session.planOutput.sharedSteps.always')} chosen={step.when.kind === 'always'}
                            onPress={() => { onEdit({ kind: 'when', blockId: step.id }); setOpen(null); }} />
                        <Choice testID={`${testID}-when-pieces`} title={t('session.planOutput.sharedSteps.choosePieces')} chosen={chosen.length > 0}
                            onPress={() => { if (!chosen.length) onEdit({ kind: 'when', blockId: step.id, pieceIds: [pieces[0]!.id] }); }} />
                        {chosen.length ? <View style={styles.chips}>{pieces.map(piece => {
                            const on = chosen.includes(piece.id);
                            return (
                                <HappierPressable key={piece.id} testID={`${testID}-piece-${piece.id}`} accessibilityRole="checkbox" checked={on} accessibilityLabel={piece.title}
                                    // The last one stays: a step for no part at all is one to leave out.
                                    onPress={() => {
                                        const next = pieces.map(({ id }) => id).filter(id => id === piece.id ? !on : chosen.includes(id));
                                        if (next.length) onEdit({ kind: 'when', blockId: step.id, pieceIds: next });
                                    }}
                                    style={state => [styles.chip, sheet ? styles.chipTouch : null, on ? styles.chipOn : state.hovered ? styles.chipHover : null,
                                        focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
                                    <Text style={[styles.chipText, on ? styles.chipTextOn : null]}>{piece.title}</Text>
                                </HappierPressable>
                            );
                        })}</View> : null}
                    </> : null}
                </Fold> : null}
            </View>
            <View style={styles.footer}>
                <IconButton testID={`${testID}-earlier`} iconName={props.vertical ? 'arrow-up' : 'arrow-left'} variant="plain" size={28} accessibilityLabel={t('session.planOutput.sharedSteps.moveEarlier')} disabled={!props.onMoveEarlier} onPress={() => props.onMoveEarlier?.()} />
                <IconButton testID={`${testID}-later`} iconName={props.vertical ? 'arrow-down' : 'arrow-right'} variant="plain" size={28} accessibilityLabel={t('session.planOutput.sharedSteps.moveLater')} disabled={!props.onMoveLater} onPress={() => props.onMoveLater?.()} />
                <View style={styles.grow} />
                {props.onLeaveOut ? <RoundButton testID={`${testID}-leave-out`} size="small" display="ghost" title={t('session.planOutput.sharedSteps.leaveOut')} onPress={props.onLeaveOut} /> : null}
            </View>
        </>
    );
}

/** One fact of the step; pressed, its choices open in place. */
function Fold(props: Readonly<{ title: string; value: string | null; icon?: React.ReactNode; open?: boolean; sheet: boolean; testID: string; onPress?: () => void; children?: React.ReactNode }>) {
    const { theme } = useUnistyles();
    const line = <>
        <Text style={styles.foldTitle}>{props.title}</Text>
        <View style={styles.foldValue}>
            {props.icon}
            <Text numberOfLines={1} style={styles.foldValueText}>{props.value ?? ''}</Text>
        </View>
        {props.onPress ? <Icon name={props.open ? 'caret-down' : 'caret-right'} size={13} color={theme.colors.text.tertiary} /> : null}
    </>;
    const frame = [styles.fold, props.sheet ? styles.foldTouch : null];
    return (
        <>
            {props.onPress ? <HappierPressable testID={props.testID} accessibilityRole="button" accessibilityLabel={[props.title, props.value].filter(Boolean).join(': ')}
                expanded={props.open} onPress={props.onPress} style={state => [frame, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>{line}</HappierPressable>
                : <View testID={props.testID} style={frame}>{line}</View>}
            {props.children ? <View style={styles.choices}>{props.children}</View> : null}
        </>
    );
}

function Choice(props: Readonly<{ testID: string; title: string; subtitle?: React.ReactNode; icon?: React.ReactNode; right?: React.ReactNode; chosen: boolean; disabled?: boolean; onPress: () => void }>) {
    const { theme } = useUnistyles();
    return <SelectableRow testID={props.testID} presentation="menu" title={props.title} subtitle={props.subtitle} left={props.icon} disabled={props.disabled}
        right={props.chosen ? <Icon name="check" size={16} color={theme.colors.text.primary} /> : props.right} accessibilityRole="radio" accessibilityChecked={props.chosen} onPress={props.onPress} />;
}

/** The Agents and roles of the plan's computer, read only while they are looked at. */
function WhoChoices({ who, home, testID, onChoose, onMore }: Readonly<{ who: PlanSharedStepAssignment; home: Home; testID: string; onChoose: (who: PlanSharedStepAssignment) => void; onMore: () => void }>) {
    const { theme } = useUnistyles();
    const key = who.agentTarget ? formatBackendTargetKeyV2(who.agentTarget) : '';
    const { options, status, refresh } = usePlanMachineAgentOptions(home.scope, home.sessionId, key, true);
    const { leading } = leadStepAgents(options, [key]);
    const roles = useRoleRailItems(undefined, home.scope.serverId);
    return (
        <>
            {leading.map(option => (
                <Choice key={option.id} testID={`${testID}-agent-${option.id}`} title={option.label} subtitle={option.subtitle} icon={option.icon} right={option.statusMarker}
                    chosen={option.id === key} disabled={option.disabled} onPress={() => {
                        const engine = parseWorkflowLiteralEngineSelectionV1(option.id);
                        // The Agent it already has keeps its model.
                        onChoose(option.id !== key && engine.success && 'agentTarget' in engine.data ? { agentTarget: engine.data.agentTarget } : who);
                    }} />
            ))}
            {status?.modelSummary ? <SelectableRow presentation="menu" title={status.modelSummary} disabled />
                : status?.refreshProbe?.refreshErrorMessage ? <SelectableRow testID={`${testID}-agents-retry`} presentation="menu" title={t('common.retry')} subtitle={status.refreshProbe.refreshErrorMessage} onPress={() => void refresh()} /> : null}
            <SelectableRow testID={`${testID}-agents-more`} presentation="menu" title={t('walkthroughSettings.moreAgents')} left={<Icon name="dots-three" size={16} color={theme.colors.text.secondary} />} onPress={onMore} />
            {roles.length ? <Text accessibilityRole="header" style={styles.heading}>{t('roles.rail.title')}</Text> : null}
            {roles.map(role => (
                <Choice key={role.roleId} testID={`${testID}-role-${role.roleId}`} title={role.name} subtitle={role.purpose || undefined} icon={role.engineIcon ?? <Icon name="sparkle" size={16} color={theme.colors.text.secondary} />}
                    chosen={role.roleId === who.roleId} disabled={role.unavailable !== undefined} onPress={() => onChoose({ roleId: role.roleId })} />
            ))}
        </>
    );
}

const styles = StyleSheet.create(theme => ({
    grow: { flex: 1 },
    label: { color: theme.colors.text.secondary, ...Typography.variant('meta'), paddingHorizontal: theme.space.s4, paddingBottom: theme.space.s4 },
    folds: { marginTop: theme.space.s6 },
    fold: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 37, paddingHorizontal: theme.space.s4, borderTopWidth: 1, borderTopColor: theme.colors.border.default },
    foldTouch: { minHeight: 48 },
    foldTitle: { color: theme.colors.text.secondary, ...Typography.variant('body') },
    foldValue: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: theme.space.s6 },
    foldValueText: { flexShrink: 1, color: theme.colors.text.primary, ...Typography.variant('body', 'medium') },
    choices: { marginHorizontal: -theme.space.s8, paddingBottom: theme.space.s6 },
    heading: { color: theme.colors.text.secondary, ...Typography.variant('meta', 'medium'), paddingHorizontal: theme.space.s12, paddingTop: theme.space.s8, paddingBottom: theme.space.s4 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6, paddingHorizontal: theme.space.s12, paddingTop: theme.space.s4, paddingBottom: theme.space.s4 },
    chip: { justifyContent: 'center', maxWidth: '100%', minHeight: 28, paddingHorizontal: 11, borderRadius: 14, borderWidth: 1, borderColor: theme.colors.edge.default },
    chipTouch: { minHeight: 38, paddingHorizontal: theme.space.s14, borderRadius: 19 },
    chipOn: { backgroundColor: theme.colors.text.primary, borderColor: theme.colors.text.primary },
    chipHover: { backgroundColor: theme.colors.surface.selected },
    chipText: { color: theme.colors.text.secondary, ...Typography.variant('body') },
    chipTextOn: { color: theme.colors.surface.base },
    required: { flexDirection: 'row', gap: theme.space.s8, paddingHorizontal: theme.space.s4, paddingTop: theme.space.s10, paddingBottom: theme.space.s8, borderTopWidth: 1, borderTopColor: theme.colors.border.default },
    requiredMark: { marginTop: theme.space.s2 },
    requiredText: { flex: 1, color: theme.colors.text.secondary, ...Typography.variant('body') },
    footer: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, paddingTop: theme.space.s6, borderTopWidth: 1, borderTopColor: theme.colors.border.default },
}));
