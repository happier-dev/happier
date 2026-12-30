import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { GoalConditionFields, GoalConditionLine, type GoalConditionLineState } from './GoalConditionLines';

export type SessionGoalConditionView = Readonly<{
    id: string;
    name: string;
    target: string;
    state: GoalConditionLineState;
    /** Opens the step of the run that gave this answer; absent where nothing has looked yet. */
    onOpen?: () => void;
    /** It was looked at and nobody could say: the person may leave it out. */
    stuck?: true;
}>;

export type SessionGoalPastAnswerView = Readonly<{
    id: string;
    name: string;
    target: string;
    /** Absent for a condition that was taken out before anything had answered it. */
    state?: GoalConditionLineState;
    /** When it stopped counting, in the words people read elsewhere. */
    changed: string;
    /** It isn't a condition of this Goal any more. */
    leftOut?: true;
    /** Why it was changed, where somebody said so. */
    reason?: string;
    onOpen?: () => void;
}>;

export type SessionGoalConditionDraft = Readonly<{ id: string; name: string; target: string }>;

/** A Goal's own "How we'll know it worked": one line per condition, and what earlier wording was told. */
export function SessionGoalConditions(props: Readonly<{
    conditions: readonly SessionGoalConditionView[];
    past: readonly SessionGoalPastAnswerView[];
    /** Opens the editor at this line. Null for somebody who can only read this Goal, and for a Goal that is done. */
    onEdit?: ((conditionId: string) => void) | null;
    /** Takes one condition out of the Goal, once the person has read what that means. */
    onLeaveOut?: ((conditionId: string) => void) | null;
    disabled?: boolean;
}>) {
    const { onEdit, onLeaveOut } = props;
    const [pastOpen, setPastOpen] = React.useState(false);
    const [asked, setAsked] = React.useState<string | null>(null);
    if (props.conditions.length === 0 && props.past.length === 0) return null;
    // What was taken out stays in sight, so the Goal never looks fuller than it is.
    const leftOut = props.past.filter(answer => answer.leftOut);
    const past = props.past.filter(answer => !answer.leftOut);
    return (
        <View testID="session-goal-conditions" style={styles.root}>
            <Heading />
            <View style={styles.lines}>
                {props.conditions.map((condition, index) => (
                    <View key={condition.id} style={index > 0 ? styles.ruled : null}>
                        <GoalConditionLine
                            testID={`session-goal-condition-${condition.id}`}
                            name={condition.name}
                            target={condition.target}
                            state={condition.state}
                            onEdit={onEdit ? () => onEdit(condition.id) : undefined}
                            onOpen={condition.onOpen}
                        />
                        {onLeaveOut && condition.stuck && asked !== condition.id ? (
                            <View style={styles.ways}>
                                <RoundButton
                                    testID={`session-goal-condition-${condition.id}-leave-out`}
                                    size="small" display="ghost" disabled={props.disabled}
                                    title={t('goalControl.conditions.leaveOut')}
                                    onPress={() => setAsked(condition.id)}
                                />
                            </View>
                        ) : null}
                        {onLeaveOut && asked === condition.id ? (
                            <View testID={`session-goal-condition-${condition.id}-leave-out-ask`} style={styles.ask}>
                                <Text style={styles.askTitle}>{t('goalControl.conditions.saysLess')}</Text>
                                <Text style={styles.askBody}>{props.conditions.length > 1
                                    ? t('goalControl.conditions.saysLessKeeps', { names: props.conditions.filter(item => item.id !== condition.id).map(item => item.name).join(', ') })
                                    : t('goalControl.conditions.saysLessNothing')}</Text>
                                <View style={styles.askWays}>
                                    <RoundButton
                                        testID={`session-goal-condition-${condition.id}-leave-out-yes`}
                                        size="small" disabled={props.disabled}
                                        title={t('goalControl.conditions.leaveOut')}
                                        onPress={() => { setAsked(null); onLeaveOut(condition.id); }}
                                    />
                                    <RoundButton
                                        testID={`session-goal-condition-${condition.id}-leave-out-no`}
                                        size="small" display="ghost"
                                        title={t('goalControl.conditions.keepIn')}
                                        onPress={() => setAsked(null)}
                                    />
                                </View>
                            </View>
                        ) : null}
                    </View>
                ))}
                {leftOut.map((answer, index) => (
                    <View key={answer.id} style={index > 0 || props.conditions.length > 0 ? styles.ruled : null}>
                        <GoalConditionLine
                            testID={`session-goal-left-out-${answer.id}`}
                            leftOut
                            name={answer.name}
                            target={answer.target}
                            state={{ kind: 'notKnown', label: [answer.changed, answer.state?.label].filter(Boolean).join('. ') }}
                            onOpen={answer.onOpen}
                        />
                        {answer.reason ? <Text testID={`session-goal-left-out-${answer.id}-reason`} style={styles.quiet}>{answer.reason}</Text> : null}
                    </View>
                ))}
            </View>
            {past.length > 0 ? (
                <View style={styles.link}>
                    <TextLinkButton
                        testID="session-goal-conditions-past"
                        size="meta"
                        label={pastOpen ? t('goalControl.conditions.hidePast') : t('goalControl.conditions.showPast', { count: past.length })}
                        onPress={() => setPastOpen(open => !open)}
                    />
                </View>
            ) : null}
            {pastOpen ? past.map(answer => (
                <View key={answer.id} style={styles.lines}>
                    <GoalConditionLine
                        testID={`session-goal-past-${answer.id}`}
                        name={answer.name}
                        target={answer.target}
                        state={answer.state}
                        onOpen={answer.onOpen}
                    />
                    <Text style={styles.quiet}>{answer.changed}</Text>
                    {answer.reason ? <Text testID={`session-goal-past-${answer.id}-reason`} style={styles.quiet}>{answer.reason}</Text> : null}
                </View>
            )) : null}
        </View>
    );
}

/** The same list while the goal is edited. Nothing is asked for until the person wants a first line. */
export function SessionGoalConditionsEditor(props: Readonly<{
    drafts: readonly SessionGoalConditionDraft[];
    onChange: (drafts: readonly SessionGoalConditionDraft[]) => void;
    /** The line the person pressed to get here. */
    focusId?: string | null;
    disabled?: boolean;
}>) {
    const { drafts, onChange } = props;
    const add = () => {
        const taken = new Set(drafts.map(draft => draft.id));
        let next = drafts.length + 1;
        while (taken.has(`condition-${next}`)) next += 1;
        onChange([...drafts, { id: `condition-${next}`, name: '', target: '' }]);
    };
    return (
        <View testID="session-goal-conditions-editor" style={styles.root}>
            {drafts.length > 0 ? <Heading /> : null}
            {drafts.map(draft => (
                <GoalConditionFields
                    key={draft.id}
                    testID={`session-goal-condition-edit-${draft.id}`}
                    name={draft.name}
                    target={draft.target}
                    autoFocus={props.focusId === draft.id}
                    disabled={props.disabled}
                    onChange={patch => onChange(drafts.map(item => item.id === draft.id ? { ...item, ...patch } : item))}
                    onRemove={() => onChange(drafts.filter(item => item.id !== draft.id))}
                />
            ))}
            <View style={styles.link}>
                <TextLinkButton
                    testID="session-goal-condition-add"
                    size="meta"
                    icon="plus"
                    label={t(drafts.length > 0 ? 'session.planOutput.addCheck' : 'goalControl.conditions.addFirst')}
                    disabled={props.disabled}
                    onPress={add}
                />
            </View>
        </View>
    );
}

function Heading() {
    const { theme } = useUnistyles();
    return (
        <View style={styles.heading}>
            <Icon name="target" size={14} color={theme.colors.text.secondary} />
            <Text accessibilityRole="header" style={styles.quiet}>{t('session.planOutput.howWeKnow')}</Text>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s6, minWidth: 0 },
    heading: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    // On the edge the heading's and the goal's words stand on.
    lines: { paddingLeft: 14 + theme.space.s8 },
    ways: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8, paddingBottom: theme.space.s8 },
    ask: { marginHorizontal: -theme.space.s8, marginBottom: theme.space.s8, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 11, backgroundColor: theme.colors.surface.inset, gap: 2 },
    askTitle: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary },
    askBody: { ...Typography.variant('body'), color: theme.colors.text.secondary },
    askWays: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8, paddingTop: theme.space.s8 },
    quiet: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flexShrink: 1 },
    ruled: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    link: { alignSelf: 'flex-start' },
}));
